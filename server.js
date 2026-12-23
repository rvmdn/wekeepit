const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const IndexDB = require('./indexer/db.js');
const { FolderManager } = require('./indexer/folder-manager.js');
const DocumentIndexer = require('./indexer/document-indexer.js');
const SearchEngine = require('./indexer/search-engine.js');
const MetadataEngine = require('./metadata-engine.js');
const { AuthManager, PERMISSIONS, ROLES } = require('./auth.js');
const { createMcpHandler } = require('./mcp-handler.js');

const PORT = process.env.PORT !== undefined ? Number(process.env.PORT) : 4321;

// Loopback Host Resolution and Enforcement (Temuan 1 & Phase 6.2)
const ALLOWED_LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

function isLoopbackHost(host) {
  if (!host || typeof host !== 'string') return false;
  const clean = host.trim().toLowerCase();
  return ALLOWED_LOOPBACK_HOSTS.has(clean);
}

function resolveLoopbackHost(candidate, strict = false) {
  if (process.env.ALLOW_REMOTE_HOST === 'true' && candidate) {
    return candidate;
  }
  if (isLoopbackHost(candidate)) {
    const clean = candidate.trim().toLowerCase();
    // Prioritize 127.0.0.1 for desktop app reliability unless IPv6 loopback is explicitly requested
    return clean === '::1' ? '::1' : '127.0.0.1';
  }
  if (strict) {
    const err = new Error(`Host '${candidate}' tidak diizinkan: hanya alamat loopback (127.0.0.1, localhost, ::1) yang diterima.`);
    err.code = 'ERR_INVALID_HOST';
    throw err;
  }
  return '127.0.0.1';
}

function validateLoopbackHost(host) {
  if (!isLoopbackHost(host)) {
    const err = new Error(`Host '${host}' tidak diizinkan: hanya alamat loopback (127.0.0.1, localhost, ::1) yang diterima.`);
    err.code = 'ERR_INVALID_HOST';
    throw err;
  }
  return true;
}

const HOST = resolveLoopbackHost(process.env.HOST);
const DATA_FILE = process.env.DATA_FILE_PATH || path.join(__dirname, 'wekeepit-data.json');
const SCHEMA_FILE = process.env.SCHEMA_FILE_PATH || path.join(__dirname, 'metadata-schema.json');

// Security policy constants (Temuan 2 & Temuan 3)
const BLOCKED_EXTENSIONS = new Set([
  '.exe', '.bat', '.cmd', '.ps1', '.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh',
  '.msc', '.msi', '.msp', '.com', '.scr', '.pif', '.reg', '.dll', '.sys',
  '.json', '.db', '.db-wal', '.db-shm', '.log', '.env', '.key', '.config', '.ini'
]);

const ALLOWED_DOC_EXTENSIONS = new Set(['.md', '.pdf', '.docx', '.xlsx']);
const ALLOWED_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

const ALLOWED_LOOPBACK_ORIGIN_REGEX = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
const ALLOWED_EXACT_ORIGINS = new Set([
  'https://wekeepit.local',
  'http://wekeepit.local'
]);

function isAllowedOrigin(origin, reqHost = '') {
  if (!origin || typeof origin !== 'string') return false;
  const clean = origin.trim();
  if (clean === 'null' || clean === '') return false; // Strictly reject null origin (Temuan 2)
  if (ALLOWED_EXACT_ORIGINS.has(clean)) return true;
  if (ALLOWED_LOOPBACK_ORIGIN_REGEX.test(clean)) return true;
  if (process.env.ALLOW_REMOTE_HOST === 'true' && reqHost) {
    // Allow strictly same-origin requests when remote host mode is enabled
    return clean === `http://${reqHost}` || clean === `https://${reqHost}`;
  }
  return false;
}

function launchTarget(executable, args) {
  if (process.env.NODE_ENV === 'test' || process.env.TEST_MODE === '1' || process.argv.some(arg => typeof arg === 'string' && (arg.includes('test') || arg === '--test'))) {
    return;
  }
  spawn(executable, args, { detached: true, stdio: 'ignore' });
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function readJsonFile(filePath, fallback = {}) {
  // Try primary file first, then .bak if primary is corrupt
  const candidates = [filePath, filePath + '.bak'];
  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(candidate)) continue;
      const raw = fs.readFileSync(candidate, 'utf-8');
      if (!raw || !raw.trim()) continue; // empty file → try next
      const parsed = JSON.parse(raw);
      if (candidate !== filePath) {
        // Recovered from backup — log warning
        console.warn(`[RECOVERY] Primary file corrupt or empty, restored from ${candidate}`);
      }
      return parsed;
    } catch (err) {
      console.error(`Error reading ${candidate}:`, err.message);
    }
  }
  // Fallback to sample data for cards file
  if (filePath === DATA_FILE) {
    try {
      const samplePath = path.join(__dirname, 'wekeepit-data.sample.json');
      if (fs.existsSync(samplePath)) {
        return JSON.parse(fs.readFileSync(samplePath, 'utf-8'));
      }
    } catch (_) {}
  }
  return fallback;
}

/**
 * Atomic write: write to <filePath>.tmp first, then fs.rename() — which is
 * a single syscall on Linux (POSIX rename(2) guarantee: atomic, no partial
 * state visible to readers). Also keeps a .bak of the previous good version.
 */
function writeJsonFile(filePath, data) {
  try {
    const resolved = path.resolve(filePath);
    const dir = path.dirname(resolved);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    const tmpPath = resolved + '.tmp';
    const bakPath = resolved + '.bak';
    const payload = JSON.stringify(data, null, 2);

    // 1. Write to temp file
    fs.writeFileSync(tmpPath, payload, 'utf-8');

    // 2. Rotate: current → .bak (best-effort, non-fatal if it fails)
    try {
      if (fs.existsSync(resolved)) {
        fs.renameSync(resolved, bakPath);
      }
    } catch (bakErr) {
      console.warn(`[WARN] Could not rotate backup for ${resolved}:`, bakErr.message);
    }

    // 3. Atomic promote: .tmp → primary (POSIX atomic rename)
    fs.renameSync(tmpPath, resolved);

    return true;
  } catch (err) {
    console.error(`Error writing ${filePath}:`, err.message);
    return false;
  }
}

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

const MAX_BODY_SIZE = 10 * 1024 * 1024; // 10MB limit (SEC-04)
const MAX_VAULT_UPLOAD_BODY_SIZE = 25 * 1024 * 1024; // 25MB base64 JSON (~18MB raw file)
const MAX_VAULT_FILE_SIZE = 18 * 1024 * 1024; // 18MB raw file limit

function parseBody(req, maxBytes = MAX_BODY_SIZE) {
  return new Promise((resolve, reject) => {
    let body = '';
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > maxBytes) {
        req.destroy();
        const mb = Math.round(maxBytes / (1024 * 1024));
        const err = new Error(`Ukuran payload melebihi batas maksimum (${mb}MB)`);
        err.statusCode = 413;
        reject(err);
        return;
      }
      body += chunk;
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (err) {
        reject(new Error('Format JSON tidak valid'));
      }
    });
    req.on('error', reject);
  });
}

function remoteHttpRequest(targetUrl, options = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch {
      return reject(new Error('URL server tidak valid.'));
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return reject(new Error('Protokol server harus http:// atau https://.'));
    }
    const lib = parsed.protocol === 'https:' ? https : http;
    const reqOpts = {
      method: options.method || 'GET',
      hostname: parsed.hostname,
      port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
      path: parsed.pathname + parsed.search,
      headers: { ...(options.headers || {}) },
      timeout: options.timeoutMs || 15000
    };
    if (parsed.protocol === 'https:') {
      reqOpts.rejectUnauthorized = !options.allowSelfSigned;
    }

    let bodyStr = null;
    if (options.body !== undefined && options.body !== null) {
      bodyStr = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
      if (!reqOpts.headers['Content-Type']) {
        reqOpts.headers['Content-Type'] = 'application/json';
      }
      reqOpts.headers['Content-Length'] = Buffer.byteLength(bodyStr);
    }

    const r = lib.request(reqOpts, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const buffer = Buffer.concat(chunks);
        resolve({
          statusCode: res.statusCode || 0,
          headers: res.headers,
          buffer,
          json() {
            try {
              return JSON.parse(buffer.toString('utf8'));
            } catch {
              return null;
            }
          }
        });
      });
    });
    r.on('timeout', () => {
      r.destroy();
      reject(new Error('Koneksi ke server remote timeout.'));
    });
    r.on('error', reject);
    if (bodyStr) r.write(bodyStr);
    r.end();
  });
}

/**
 * Build PowerShell skill files and a one-line installer command for Antigravity clients.
 */
function buildAntigravitySkillInstall(serverUrl, token) {
  const escPs = (v) => String(v || '').replace(/'/g, "''");
  const ps1Content = [
    'param(',
    '    [Parameter(Mandatory = $true)]',
    '    [ValidateSet("search_wekeepit", "list_cards", "get_card", "list_documents", "get_document_text", "create_card", "update_card")]',
    '    [string]$Tool,',
    '    [string]$ArgsJson = "{}",',
    '    [string]$ArgsBase64 = "",',
    `    [string]$Url = $(if ($env:WEKEEPIT_URL) { $env:WEKEEPIT_URL } else { '${escPs(serverUrl)}' }),`,
    `    [string]$Token = $(if ($env:WEKEEPIT_TOKEN) { $env:WEKEEPIT_TOKEN } else { '${escPs(token)}' })`,
    ')',
    '$ErrorActionPreference = "Stop"',
    'if ($ArgsBase64) { $ArgsJson = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($ArgsBase64)) }',
    '$argsObj = $ArgsJson | ConvertFrom-Json',
    '$payload = @{ jsonrpc = "2.0"; id = 1; method = "tools/call"; params = @{ name = $Tool; arguments = $argsObj } } | ConvertTo-Json -Depth 15 -Compress',
    '$headers = @("-H", "Content-Type: application/json", "-H", "Accept: application/json, text/event-stream")',
    'if ($Token) { $headers += @("-H", "Authorization: Bearer $Token") }',
    '$raw = $payload | curl.exe -sS --max-time 15 -X POST $Url @headers --data-binary "@-"',
    'if ($LASTEXITCODE -ne 0) { throw "curl.exe failed with exit code $LASTEXITCODE" }',
    '$resp = $raw | ConvertFrom-Json',
    'if ($resp.error) { Write-Error ($resp.error | ConvertTo-Json -Depth 10); exit 1 }',
    'if ($resp.result -and $resp.result.content) { foreach ($item in $resp.result.content) { if ($item.text) { Write-Output $item.text } } } else { Write-Output $raw }',
    ''
  ].join('\r\n');

  const skillMdContent = [
    '---',
    'name: wekeepit',
    'description: Query and manage WeKeepIt Notice Board cards, Kanban tasks, and Vault documents via local HTTP/JSON-RPC CLI wrapper without using mcp_config.json. Activate when the user asks to check, search, read, create, or update anything in WeKeepIt.',
    '---',
    '',
    '# WeKeepIt CLI Skill',
    '',
    'Invoke `$env:USERPROFILE\\.gemini\\config\\skills\\wekeepit\\wekeepit.ps1` directly in PowerShell:',
    '',
    '```powershell',
    '$args = @{ query = "ams" } | ConvertTo-Json -Compress',
    '& "$env:USERPROFILE\\.gemini\\config\\skills\\wekeepit\\wekeepit.ps1" -Tool search_wekeepit -ArgsJson $args',
    '```',
    '',
    'Available tools: `search_wekeepit`, `list_cards`, `get_card`, `list_documents`, `get_document_text`, `create_card`, `update_card`.',
    ''
  ].join('\n');

  const ps1B64 = Buffer.from(ps1Content, 'utf8').toString('base64');
  const skillB64 = Buffer.from(skillMdContent, 'utf8').toString('base64');

  const steps = [
    '$d = "$env:USERPROFILE\\.gemini\\config\\skills\\wekeepit"',
    'New-Item -ItemType Directory -Force -Path $d | Out-Null',
    `[IO.File]::WriteAllBytes("$d\\wekeepit.ps1", [Convert]::FromBase64String('${ps1B64}'))`,
    `[IO.File]::WriteAllBytes("$d\\SKILL.md", [Convert]::FromBase64String('${skillB64}'))`
  ];

  let isHttps = false;
  try {
    const parsed = new URL(serverUrl);
    isHttps = parsed.protocol === 'https:';
    if (isHttps) {
      const certHost = parsed.hostname;
      const certPort = Number(parsed.port || 443);
      steps.push(
        `try { $t = New-Object Net.Sockets.TcpClient('${escPs(certHost)}', ${certPort}); $s = New-Object Net.Security.SslStream($t.GetStream(), $false, { $true }); $s.AuthenticateAsClient('${escPs(certHost)}'); $c = New-Object Security.Cryptography.X509Certificates.X509Certificate2($s.RemoteCertificate); $s.Close(); $t.Close(); $installed = Get-ChildItem Cert:\\CurrentUser\\Root, Cert:\\LocalMachine\\Root | Where-Object { $_.Thumbprint -eq $c.Thumbprint }; if (-not $installed) { [IO.File]::WriteAllBytes("$d\\wekeepit.cer", $c.Export([Security.Cryptography.X509Certificates.X509ContentType]::Cert)); Import-Certificate -FilePath "$d\\wekeepit.cer" -CertStoreLocation Cert:\\CurrentUser\\Root | Out-Null } } catch { Write-Warning "Cert import skipped: $_" }`
      );
    }
  } catch {
    // Ignore malformed URL; file install still succeeds
  }

  steps.push('Write-Host "WeKeepIt Antigravity Skill terpasang di $d" -ForegroundColor Green');

  const scriptUrl = serverUrl.replace(/\/mcp$/, '/api/auth/antigravity-skill-script');
  const authHeader = token ? ` -H 'Authorization: Bearer ${escPs(token)}'` : '';
  const installCommand = `$s = curl.exe -fsSk --max-time 15 '${escPs(scriptUrl)}'${authHeader} | Out-String; if ($LASTEXITCODE -eq 0 -and $s) { iex $s }`;

  return {
    serverUrl,
    installCommand,
    installScript: steps.join('\r\n')
  };
}

function buildStdioMcpInstall(serverUrl, token, target = 'all') {
  const escPs = (v) => String(v || '').replace(/'/g, "''");
  const bridgeSource = `#!/usr/bin/env node
'use strict';
const http = require('http');
const https = require('https');
const readline = require('readline');

const TARGET_URL = process.env.WEKEEPIT_URL || ${JSON.stringify(serverUrl)};
const BEARER_TOKEN = process.env.WEKEEPIT_TOKEN || ${JSON.stringify(token || '')};
const ALLOW_INSECURE_TLS = process.env.WEKEEPIT_INSECURE_TLS !== '0';
let sessionId = null;

function sendResponse(msg) { process.stdout.write(JSON.stringify(msg) + '\\n'); }
function sendError(id, code, message) { sendResponse({ jsonrpc: '2.0', id, error: { code, message } }); }

function postJsonRpc(msg) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(TARGET_URL);
    const isHttps = parsed.protocol === 'https:';
    const lib = isHttps ? https : http;
    const body = JSON.stringify(msg);
    const headers = {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/event-stream',
      'Content-Length': Buffer.byteLength(body)
    };
    if (BEARER_TOKEN) headers['Authorization'] = 'Bearer ' + BEARER_TOKEN;
    if (sessionId) headers['Mcp-Session-Id'] = sessionId;

    const req = lib.request({
      method: 'POST',
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: parsed.pathname + parsed.search,
      headers,
      timeout: 15000,
      ...(isHttps && ALLOW_INSECURE_TLS ? { rejectUnauthorized: false } : {})
    }, (res) => {
      const sid = res.headers['mcp-session-id'];
      if (sid) sessionId = Array.isArray(sid) ? sid[0] : sid;
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, raw: Buffer.concat(chunks).toString('utf8').trim() }));
    });
    req.on('timeout', () => req.destroy(new Error('WeKeepIt MCP request timed out')));
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

function extractPayloads(raw) {
  if (!raw) return [];
  if (raw.startsWith('{') || raw.startsWith('[')) {
    try { const p = JSON.parse(raw); return Array.isArray(p) ? p : [p]; } catch {}
  }
  const out = [];
  for (const line of raw.split(/\\r?\\n/)) {
    const t = line.trim();
    if (t.startsWith('data:')) {
      const jp = t.slice(5).trim();
      if (jp && jp !== '[DONE]') { try { out.push(JSON.parse(jp)); } catch {} }
    }
  }
  return out;
}

const FALLBACK_TOOLS = [
  { name: 'search_wekeepit', description: 'Search Notice Board cards, Kanban tasks, and Vault documents in WeKeepIt.', inputSchema: { type: 'object', properties: { query: { type: 'string' }, scope: { type: 'string' }, mode: { type: 'string' }, limit: { type: 'number' } }, required: ['query'] } },
  { name: 'list_cards', description: 'List active Notice Board notes and Kanban tasks in WeKeepIt.', inputSchema: { type: 'object', properties: { board: { type: 'string' }, tag: { type: 'string' }, status: { type: 'string' }, priority: { type: 'string' }, pinnedOnly: { type: 'boolean' }, limit: { type: 'number' } } } },
  { name: 'get_card', description: 'Get full details of a WeKeepIt card by ID.', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
  { name: 'list_documents', description: 'List indexed Vault documents in WeKeepIt.', inputSchema: { type: 'object', properties: { extension: { type: 'string' }, limit: { type: 'number' } } } },
  { name: 'get_document_text', description: 'Read extracted text from an indexed Vault document in WeKeepIt.', inputSchema: { type: 'object', properties: { id: { type: 'string' }, path: { type: 'string' }, maxChars: { type: 'number' } } } },
  { name: 'create_card', description: 'Create a Notice Board note or Kanban task in WeKeepIt.', inputSchema: { type: 'object', properties: { title: { type: 'string' }, board: { type: 'string' }, content: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } }, priority: { type: 'string' }, status: { type: 'string' }, pinned: { type: 'boolean' } }, required: ['title'] } },
  { name: 'update_card', description: 'Update an existing WeKeepIt card by ID.', inputSchema: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' }, content: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } }, priority: { type: 'string' }, status: { type: 'string' }, pinned: { type: 'boolean' } }, required: ['id'] } }
];

async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;
  const isNotif = id === undefined || id === null;
  try {
    const res = await postJsonRpc(msg);
    if (isNotif) return;
    const payloads = extractPayloads(res.raw);
    if (payloads.length > 0) { payloads.forEach(sendResponse); return; }
    if (res.status >= 400) return sendError(id, -32000, 'WeKeepIt HTTP ' + res.status);
    return sendError(id, -32603, 'Empty response from WeKeepIt');
  } catch (err) {
    if (isNotif) return;
    if (method === 'initialize') return sendResponse({ jsonrpc: '2.0', id, result: { protocolVersion: params?.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'wekeepit', version: '1.0.0' } } });
    if (method === 'ping') return sendResponse({ jsonrpc: '2.0', id, result: {} });
    if (method === 'tools/list') return sendResponse({ jsonrpc: '2.0', id, result: { tools: FALLBACK_TOOLS } });
    if (method === 'tools/call') return sendResponse({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'WeKeepIt unreachable at ' + TARGET_URL + ': ' + err.message }], isError: true } });
    return sendError(id, -32000, err.message);
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const t = line.trim();
  if (!t) return;
  try { Promise.resolve(handleMessage(JSON.parse(t))).catch(e => console.error('[wekeepit-mcp]', e)); } catch (e) { console.error('[wekeepit-mcp]', e.message); }
});
`;

  const cleanTarget = ['antigravity', 'claude-code', 'claude-desktop', 'all'].includes(String(target || '').toLowerCase())
    ? String(target).toLowerCase()
    : 'all';

  const bridgeB64 = Buffer.from(bridgeSource, 'utf8').toString('base64');
  const targetSteps = [];
  if (cleanTarget === 'antigravity' || cleanTarget === 'all') {
    targetSteps.push('Upsert-WeKeepItMcp "$env:USERPROFILE\\.gemini\\config\\mcp_config.json" "Antigravity"');
  }
  if (cleanTarget === 'claude-code' || cleanTarget === 'all') {
    targetSteps.push('Upsert-WeKeepItMcp "$env:USERPROFILE\\.claude.json" "Claude Code"');
  }
  if (cleanTarget === 'claude-desktop') {
    targetSteps.push('Upsert-WeKeepItMcp "$env:APPDATA\\Claude\\claude_desktop_config.json" "Claude Desktop"');
  } else if (cleanTarget === 'all') {
    targetSteps.push('if (Test-Path "$env:APPDATA\\Claude") { Upsert-WeKeepItMcp "$env:APPDATA\\Claude\\claude_desktop_config.json" "Claude Desktop" }');
  }

  const steps = [
    '$ErrorActionPreference = "Stop"',
    '$d = "$env:USERPROFILE\\.gemini\\wekeepit-mcp"',
    'New-Item -ItemType Directory -Force -Path $d | Out-Null',
    `[IO.File]::WriteAllBytes("$d\\mcp-server.js", [Convert]::FromBase64String('${bridgeB64}'))`,
    '$scriptPath = ("$d\\mcp-server.js") -replace "\\\\", "/"',
    `$envMap = @{ WEKEEPIT_URL = '${escPs(serverUrl)}' }`,
    ...(token ? [`$envMap.WEKEEPIT_TOKEN = '${escPs(token)}'`] : []),
    '$mcpEntry = @{ command = "node"; args = @($scriptPath); env = $envMap }',
    'function Upsert-WeKeepItMcp([string]$cfgPath, [string]$label) {',
    '  $cfgDir = Split-Path -Parent $cfgPath',
    '  if ($cfgDir -and -not (Test-Path $cfgDir)) { New-Item -ItemType Directory -Force -Path $cfgDir | Out-Null }',
    '  $cfg = @{ mcpServers = @{} }',
    '  if (Test-Path $cfgPath) { $raw = Get-Content $cfgPath -Raw; if ($raw -and $raw.Trim()) { try { $parsed = $raw | ConvertFrom-Json; $rootHt = @{}; $parsed.PSObject.Properties | ForEach-Object { $rootHt[$_.Name] = $_.Value }; $cfg = $rootHt; if ($parsed.mcpServers) { $ht = @{}; $parsed.mcpServers.PSObject.Properties | ForEach-Object { $ht[$_.Name] = $_.Value }; $cfg.mcpServers = $ht } else { $cfg.mcpServers = @{} } } catch {} } }',
    '  $cfg.mcpServers["wekeepit"] = $mcpEntry',
    '  [IO.File]::WriteAllText($cfgPath, ($cfg | ConvertTo-Json -Depth 10), [Text.UTF8Encoding]::new($false))',
    '  Write-Host "WeKeepIt Stdio MCP terpasang ($label) di $cfgPath" -ForegroundColor Green',
    '}',
    ...targetSteps
  ];

  const baseScriptUrl = serverUrl.replace(/\/mcp$/, '/api/auth/mcp-stdio-script');
  const scriptUrl = cleanTarget === 'all' ? baseScriptUrl : `${baseScriptUrl}?target=${encodeURIComponent(cleanTarget)}`;
  const authHeader = token ? ` -H 'Authorization: Bearer ${escPs(token)}'` : '';
  const installCommand = `$s = curl.exe -fsSk --max-time 15 '${escPs(scriptUrl)}'${authHeader} | Out-String; if ($LASTEXITCODE -eq 0 -and $s) { iex $s }`;

  return {
    serverUrl,
    target: cleanTarget,
    installCommand,
    installScript: steps.join('\r\n')
  };
}

function createServerApp(options = {}) {
  const isTest = process.env.NODE_ENV === 'test' ||
    process.env.TEST_MODE === '1' ||
    process.argv.some(arg => typeof arg === 'string' && (arg.includes('test') || arg === '--test'));

  let dbPath = options.dbPath;
  if (dbPath === undefined) {
    if (process.env.INDEX_DB_PATH) {
      dbPath = process.env.INDEX_DB_PATH;
    } else if (isTest) {
      dbPath = ':memory:';
    } else {
      dbPath = undefined;
    }
  }

  const db = options.db || new IndexDB(dbPath);
  const folderManager = options.folderManager || new FolderManager(db);
  const documentIndexer = options.documentIndexer || new DocumentIndexer(db, folderManager);
  const searchEngine = options.searchEngine || new SearchEngine(db);
  const metaEngine = options.metaEngine || new MetadataEngine();
  const authManager = options.authManager || new AuthManager({
    usersFile: options.usersFile,
    authEnabled: options.authEnabled !== undefined ? options.authEnabled : (process.env.AUTH_ENABLED === 'true' || process.env.AUTH_ENABLED === '1')
  });
  const dataFile = options.dataFile || process.env.DATA_FILE_PATH || DATA_FILE;
  const schemaFile = options.schemaFile || process.env.SCHEMA_FILE_PATH || SCHEMA_FILE;
  const launcher = options.launchTarget || launchTarget;
  const baseDir = options.baseDir || __dirname;
  const defaultVaultDir = options.vaultDir
    || process.env.VAULT_STORAGE_DIR
    || (options.dataFile
      ? path.join(path.dirname(path.resolve(dataFile)), 'vault-storage')
      : (process.platform === 'win32' && fs.existsSync('D:\\') ? 'D:\\WeKeepIt-Vault' : path.join(baseDir, 'vault-storage')));
  const vaultImagesDir = path.join(defaultVaultDir, '_images');
  const myBoardsDir = options.myBoardsDir
    || process.env.MY_BOARDS_DIR
    || path.join(path.dirname(path.resolve(dataFile)), 'my-boards');

  function getUserBoardFile(username) {
    const clean = String(username || 'local-owner').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    if (!clean) throw new Error('Username tidak valid untuk My Board.');
    const resolvedDir = path.resolve(myBoardsDir);
    const target = path.resolve(resolvedDir, `${clean}.json`);
    const prefix = resolvedDir.endsWith(path.sep) ? resolvedDir : resolvedDir + path.sep;
    if (!target.startsWith(prefix)) throw new Error('Path My Board tidak valid.');
    return target;
  }

  function collectReferencedImageNames() {
    const names = new Set();
    const scanCardsList = (list) => {
      if (!Array.isArray(list)) return;
      for (const card of list) {
        if (!card || !Array.isArray(card.images)) continue;
        for (const img of card.images) {
          if (!img || typeof img.url !== 'string') continue;
          const m = img.url.match(/[?&]name=([^&]+)/);
          if (m && m[1]) {
            try { names.add(path.basename(decodeURIComponent(m[1]))); } catch {}
          }
        }
      }
    };

    scanCardsList(readJsonFile(dataFile, []));
    try {
      if (fs.existsSync(myBoardsDir)) {
        for (const f of fs.readdirSync(myBoardsDir)) {
          if (f.endsWith('.json')) {
            scanCardsList(readJsonFile(path.join(myBoardsDir, f), []));
          }
        }
      }
    } catch (_) {}
    return names;
  }

  function cleanupOrphanVaultImages(graceMs = 10 * 60 * 1000) {
    try {
      if (!fs.existsSync(vaultImagesDir)) return 0;
      const referenced = collectReferencedImageNames();
      const now = Date.now();
      let removed = 0;
      for (const fname of fs.readdirSync(vaultImagesDir)) {
        if (referenced.has(fname)) continue;
        const full = path.join(vaultImagesDir, fname);
        try {
          const stat = fs.statSync(full);
          if (stat.isFile() && (now - stat.mtimeMs) > graceMs) {
            fs.unlinkSync(full);
            removed++;
          }
        } catch (_) {}
      }
      return removed;
    } catch (_) {
      return 0;
    }
  }

  const sseClients = new Map(); // res -> { username, displayName, role, view, editingTitle }
  const LOGIN_MAX_ATTEMPTS = options.loginMaxAttempts || 5;
  const LOGIN_WINDOW_MS = options.loginWindowMs || 5 * 60 * 1000;
  const LOGIN_LOCKOUT_MS = options.loginLockoutMs || 3 * 60 * 1000;
  const loginAttempts = new Map(); // key: ip::username -> { count, firstAttemptAt, lockedUntil }

  function getActivePresenceList() {
    const byUser = new Map();
    for (const info of sseClients.values()) {
      if (!info || !info.username) continue;
      byUser.set(info.username, {
        username: info.username,
        displayName: info.displayName || info.username,
        role: info.role || 'viewer',
        view: info.view || 'Notice Board',
        statusText: info.statusText || '',
        editingTitle: info.editingTitle || null
      });
    }
    return Array.from(byUser.values());
  }

  function broadcastEvent(eventName, payload = {}) {
    if (sseClients.size === 0) return;
    const frame = `event: ${eventName}\ndata: ${JSON.stringify({ ...payload, ts: Date.now() })}\n\n`;
    for (const clientRes of sseClients.keys()) {
      try {
        clientRes.write(frame);
      } catch {
        sseClients.delete(clientRes);
      }
    }
  }

  const mcpHandler = createMcpHandler({
    readCards: () => readJsonFile(dataFile, []),
    writeCards: (cards) => {
      writeJsonFile(dataFile, cards);
      cleanupOrphanVaultImages();
    },
    readMyCards: (username) => {
      const userFile = getUserBoardFile(username || 'local-owner');
      const arr = readJsonFile(userFile, []);
      return Array.isArray(arr) ? arr : [];
    },
    writeMyCards: (username, cards) => {
      const userFile = getUserBoardFile(username || 'local-owner');
      writeJsonFile(userFile, cards);
      cleanupOrphanVaultImages();
    },
    readSchema: () => readJsonFile(schemaFile, { fields: [], tagPalette: {} }),
    metaEngine,
    searchEngine,
    db,
    authManager,
    PERMISSIONS,
    broadcastEvent,
    broadcastToUser
  });

  function broadcastToUser(username, eventName, payload = {}) {
    if (sseClients.size === 0 || !username) return;
    const clean = String(username).trim().toLowerCase();
    const frame = `event: ${eventName}\ndata: ${JSON.stringify({ ...payload, ts: Date.now() })}\n\n`;
    for (const [clientRes, info] of sseClients.entries()) {
      if (info && info.username && info.username.toLowerCase() === clean) {
        try {
          clientRes.write(frame);
        } catch {
          sseClients.delete(clientRes);
        }
      }
    }
  }

  function initWatchers() {
    try {
      const folders = folderManager.listFolders();
      for (const f of folders) {
        if (f.enabled) {
          folderManager.startWatcher(f.id, (folderId, eventType, filename) => {
            console.log(`[Watcher] Deteksi perubahan (${eventType}) pada ${filename} di folder ${folderId}`);
            documentIndexer.reindexFolder(folderId).catch(err => {
              console.warn(`[Watcher] Auto-reindex error:`, err.message);
            });
          });
        }
      }
    } catch (err) {
      console.warn('[Watcher] Gagal menginisialisasi folder watchers:', err.message);
    }
  }

  function proxyStudioRequest(req, res, pathname, reqUrl, authUser) {
    const targets = {
      wedocit: { port: Number(process.env.WEDOCIT_PORT || 4400), label: 'WeDocIt Studio' },
      werecordit: { port: Number(process.env.WERECORDIT_PORT || 4500), label: 'WeRecordIt Studio' }
    };
    const match = pathname.match(/^\/(wedocit|werecordit)(\/.*)?$/);
    if (!match) return false;

    const studioKey = match[1];
    const subPath = match[2];
    if (!subPath) {
      res.writeHead(302, { Location: `/${studioKey}/${reqUrl.search || ''}` });
      res.end();
      return true;
    }

    if (authManager.isAuthEnabled()) {
      if (!authUser) {
        res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<h3>401 Unauthorized</h3><p>Silakan login di WeKeepIt terlebih dahulu.</p>');
        return true;
      }
      const allowedTabs = authManager.resolveAllowedTabs(authUser);
      if (!allowedTabs.includes(studioKey)) {
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<h3>403 Forbidden</h3><p>Akun Anda tidak memiliki akses tab <strong>${studioKey}</strong> di UAM.</p>`);
        return true;
      }
    }

    const target = targets[studioKey];
    const targetPath = subPath + (reqUrl.search || '');
    const fwdHeaders = { ...req.headers, host: `127.0.0.1:${target.port}` };
    delete fwdHeaders['accept-encoding']; // ensure plain text for HTML/JS path rewriting

    const proxyReq = http.request({
      hostname: '127.0.0.1',
      port: target.port,
      path: targetPath,
      method: req.method,
      headers: fwdHeaders
    }, (proxyRes) => {
      const ct = String(proxyRes.headers['content-type'] || '').toLowerCase();
      const isHtml = ct.includes('text/html');
      const isJs = ct.includes('javascript');

      if (!isHtml && !isJs) {
        res.writeHead(proxyRes.statusCode || 200, proxyRes.headers);
        proxyRes.pipe(res);
        return;
      }

      const chunks = [];
      proxyRes.on('data', c => chunks.push(c));
      proxyRes.on('end', () => {
        let text = Buffer.concat(chunks).toString('utf8');
        const prefix = `/${studioKey}`;
        text = text
          .replace(/(['"`])\/(api|output)\//g, `$1${prefix}/$2/`)
          .replace(/(src|href)=(['"])\/(?!\/)/g, `$1=$2${prefix}/`);
        if (isHtml && !/<base\b/i.test(text)) {
          text = text.replace(/<head([^>]*)>/i, `<head$1><base href="${prefix}/">`);
        }
        const outHeaders = { ...proxyRes.headers };
        delete outHeaders['content-length'];
        outHeaders['content-length'] = Buffer.byteLength(text, 'utf8');
        res.writeHead(proxyRes.statusCode || 200, outHeaders);
        res.end(text);
      });
    });

    proxyReq.on('error', (err) => {
      if (!res.headersSent) {
        res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<div style="font-family:sans-serif;padding:24px;color:#e2e8f0;background:#0f172a;min-height:100vh;"><h3>⚠️ ${target.label} sedang tidak aktif</h3><p>Server lokal di port <code>${target.port}</code> belum menyala (${err.code || err.message}).</p><button onclick="location.reload()" style="padding:8px 14px;border-radius:6px;border:none;background:#6366f1;color:#fff;cursor:pointer;">🔄 Coba Lagi</button></div>`);
      }
    });

    req.pipe(proxyReq);
    return true;
  }

  const requestHandler = async (req, res) => {
    // 1. Host Header Validation (Prevent DNS Rebinding attacks)
    const host = req.headers.host || '';
    const isHostValid = !host || /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host) || (process.env.ALLOW_REMOTE_HOST === 'true');
    if (!isHostValid) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('403 Forbidden: Host header tidak diizinkan');
      return;
    }

    // 2. Strict CORS policy (Temuan 2: Reject null Origin, block foreign origins, allowlist desktop/loopback)
    const origin = req.headers.origin;

    if (origin !== undefined) {
      if (isAllowedOrigin(origin, host)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
        res.setHeader('Vary', 'Origin');

        if (req.method === 'OPTIONS') {
          res.writeHead(204);
          res.end();
          return;
        }
      } else {
        // Disallowed Origin (e.g. null, https://malicious.com, or arbitrary foreign scheme)
        if (req.method === 'OPTIONS') {
          res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('403 Forbidden: Origin tidak diizinkan');
          return;
        }

        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: '403 Forbidden: Origin cross-origin tidak diizinkan' }));
        return;
      }
    } else {
      // No Origin header: direct same-origin browser navigation, internal curl/PowerShell, or native app
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }
    }

    // 3. Path Traversal Protection on raw request path (SEC-01)
    const rawPath = (req.url || '').split('?')[0];
    if (rawPath.includes('..') || /%2e%2e/i.test(rawPath) || rawPath.includes('\\')) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('403 Forbidden: Akses path traversal ditolak');
      return;
    }

    const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = reqUrl.pathname;

    // Authentication & Session Context
    const authUser = authManager.authenticateRequest(req);

    // Reverse proxy to WeDocIt (:4400) & WeRecordIt (:4500) under WeKeepIt URL
    if (proxyStudioRequest(req, res, pathname, reqUrl, authUser)) {
      return;
    }

    // --- Authentication & Session API ---
    if (pathname === '/api/auth/config') {
      sendJson(res, 200, {
        authEnabled: authManager.isAuthEnabled()
      });
      return;
    }

    if (pathname === '/api/auth/me') {
      if (!authManager.isAuthEnabled()) {
        sendJson(res, 200, {
          authenticated: true,
          authEnabled: false,
          user: {
            username: 'local-owner',
            role: ROLES.ADMIN,
            displayName: 'Local Owner',
            allowedTabs: authManager.resolveAllowedTabs({ role: ROLES.ADMIN }),
            projects: ['*']
          }
        });
        return;
      }

      if (authUser) {
        sendJson(res, 200, {
          authenticated: true,
          authEnabled: true,
          user: {
            username: authUser.username,
            role: authUser.role,
            displayName: authUser.displayName,
            statusText: authUser.statusText || '',
            allowedTabs: authUser.allowedTabs || authManager.resolveAllowedTabs(authUser),
            projects: authUser.projects || authManager.resolveProjects(authUser)
          }
        });
      } else {
        sendJson(res, 200, {
          authenticated: false,
          authEnabled: true,
          user: null
        });
      }
      return;
    }

    if (pathname === '/api/auth/mcp-config') {
      if (req.method === 'GET') {
        if (authManager.isAuthEnabled() && !authUser) {
          sendJson(res, 401, { error: '401 Unauthorized' });
          return;
        }
        const token = authManager.isAuthEnabled() ? authManager.extractToken(req) : null;
        const proto = (req.socket && req.socket.encrypted) ? 'https' : 'http';
        const hostHeader = req.headers.host || `127.0.0.1:${PORT}`;
        const serverUrl = `${proto}://${hostHeader}/mcp`;
        const mcpEntry = token
          ? { serverUrl, headers: { Authorization: `Bearer ${token}` } }
          : { serverUrl };
        sendJson(res, 200, {
          mcpServers: {
            wekeepit: mcpEntry
          }
        });
        return;
      }
    }

    if (pathname === '/api/auth/antigravity-skill-install' || pathname === '/api/auth/antigravity-skill-script') {
      if (req.method === 'GET') {
        if (authManager.isAuthEnabled() && !authUser) {
          sendJson(res, 401, { error: '401 Unauthorized' });
          return;
        }
        const token = authManager.isAuthEnabled() ? (authManager.extractToken(req) || '') : '';
        const proto = (req.socket && req.socket.encrypted) ? 'https' : 'http';
        const hostHeader = req.headers.host || `127.0.0.1:${PORT}`;
        const serverUrl = `${proto}://${hostHeader}/mcp`;
        const bundle = buildAntigravitySkillInstall(serverUrl, token);
        if (pathname === '/api/auth/antigravity-skill-script') {
          res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(bundle.installScript);
          return;
        }
        sendJson(res, 200, { serverUrl: bundle.serverUrl, installCommand: bundle.installCommand });
        return;
      }
    }

    if (pathname === '/api/auth/mcp-stdio-install' || pathname === '/api/auth/mcp-stdio-script' || pathname === '/api/auth/mcp-stdio-download') {
      if (req.method === 'GET') {
        if (authManager.isAuthEnabled() && !authUser) {
          sendJson(res, 401, { error: '401 Unauthorized' });
          return;
        }
        const token = authManager.isAuthEnabled()
          ? (authManager.getOrCreateMcpToken(authUser.username) || authManager.extractToken(req) || '')
          : '';
        const proto = (req.socket && req.socket.encrypted) ? 'https' : 'http';
        const hostHeader = req.headers.host || `127.0.0.1:${PORT}`;
        const serverUrl = `${proto}://${hostHeader}/mcp`;
        const reqUrl = new URL(req.url, 'http://localhost');
        const target = reqUrl.searchParams.get('target') || 'all';
        const bundle = buildStdioMcpInstall(serverUrl, token, target);
        if (pathname === '/api/auth/mcp-stdio-download') {
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': 'attachment; filename="install-wekeepit-mcp.ps1"'
          });
          res.end(bundle.installScript);
          return;
        }
        if (pathname === '/api/auth/mcp-stdio-script') {
          res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(bundle.installScript);
          return;
        }
        sendJson(res, 200, { serverUrl: bundle.serverUrl, installCommand: bundle.installCommand });
        return;
      }
    }

    if (pathname === '/api/auth/mcp-token/rotate' && req.method === 'POST') {
      if (authManager.isAuthEnabled() && !authUser) {
        sendJson(res, 401, { error: '401 Unauthorized' });
        return;
      }
      try {
        const newToken = authManager.rotateMcpToken(authUser ? authUser.username : 'local-owner');
        sendJson(res, 200, { success: true, rotated: Boolean(newToken) });
      } catch (err) {
        sendJson(res, 400, { error: err.message });
      }
      return;
    }

    if (pathname === '/api/auth/login') {
      if (req.method === 'POST') {
        try {
          const body = await parseBody(req);
          const { username, password } = body;
          const clientIp = (req.headers['x-forwarded-for'] ? String(req.headers['x-forwarded-for']).split(',')[0].trim() : '')
            || (req.socket && req.socket.remoteAddress)
            || 'unknown';
          const attemptKey = `${clientIp}::${String(username || '').trim().toLowerCase()}`;
          const now = Date.now();

          if (loginAttempts.size > 1000) {
            for (const [k, v] of loginAttempts.entries()) {
              if ((!v.lockedUntil || v.lockedUntil <= now) && now - v.firstAttemptAt > LOGIN_WINDOW_MS) {
                loginAttempts.delete(k);
              }
            }
          }

          const existingAttempt = loginAttempts.get(attemptKey);
          if (existingAttempt && existingAttempt.lockedUntil && existingAttempt.lockedUntil > now) {
            const waitSec = Math.ceil((existingAttempt.lockedUntil - now) / 1000);
            res.setHeader('Retry-After', String(waitSec));
            sendJson(res, 429, { error: `Terlalu banyak percobaan login gagal. Coba lagi dalam ${waitSec} detik.` });
            return;
          }

          const result = authManager.login(username, password);
          if (!result.success) {
            let rec = existingAttempt;
            if (!rec || (now - rec.firstAttemptAt > LOGIN_WINDOW_MS) || (rec.lockedUntil && rec.lockedUntil <= now)) {
              rec = { count: 1, firstAttemptAt: now, lockedUntil: 0 };
            } else {
              rec.count += 1;
            }
            if (rec.count >= LOGIN_MAX_ATTEMPTS) {
              rec.lockedUntil = now + LOGIN_LOCKOUT_MS;
              loginAttempts.set(attemptKey, rec);
              const waitSec = Math.ceil(LOGIN_LOCKOUT_MS / 1000);
              res.setHeader('Retry-After', String(waitSec));
              sendJson(res, 429, { error: `Terlalu banyak percobaan login gagal. Akun dikunci sementara selama ${waitSec} detik.` });
              return;
            }
            loginAttempts.set(attemptKey, rec);
            sendJson(res, 401, { error: result.error });
            return;
          }

          loginAttempts.delete(attemptKey);

          const secureFlag = req.socket && req.socket.encrypted ? '; Secure' : '';
          res.setHeader('Set-Cookie', `wekeepit_token=${result.token}; Path=/; HttpOnly; SameSite=Lax${secureFlag}; Max-Age=${7 * 24 * 3600}`);
          sendJson(res, 200, {
            success: true,
            token: result.token,
            user: result.user
          });
          return;
        } catch (err) {
          sendJson(res, 400, { error: err.message });
          return;
        }
      }
    }

    if (pathname === '/api/auth/logout') {
      if (req.method === 'POST') {
        const token = authManager.extractToken(req);
        if (token) {
          authManager.logout(token);
        }
        const secureFlag = req.socket && req.socket.encrypted ? '; Secure' : '';
        res.setHeader('Set-Cookie', `wekeepit_token=; Path=/; HttpOnly; SameSite=Lax${secureFlag}; Max-Age=0`);
        sendJson(res, 200, { success: true });
        return;
      }
    }

    // Self-service profile & password update (any authenticated user)
    if (pathname === '/api/auth/profile') {
      if (req.method === 'PUT') {
        if (authManager.isAuthEnabled() && !authUser) {
          sendJson(res, 401, { error: '401 Unauthorized: Otentikasi diperlukan.', authRequired: true });
          return;
        }
        if (!authManager.isAuthEnabled()) {
          sendJson(res, 400, { error: 'Profil pengguna hanya tersedia pada mode server (AUTH_ENABLED=true).' });
          return;
        }
        try {
          const body = await parseBody(req);
          const updated = authManager.updateOwnProfile(authUser.username, body);
          for (const info of sseClients.values()) {
            if (info.username === updated.username) {
              info.displayName = updated.displayName;
              info.statusText = updated.statusText || '';
            }
          }
          broadcastEvent('presence_updated', { users: getActivePresenceList() });
          sendJson(res, 200, { success: true, user: updated });
          return;
        } catch (err) {
          sendJson(res, 400, { error: err.message });
          return;
        }
      }
    }

    // User management (Roster read for all authenticated users, mutations for Admin only)
    if (pathname === '/api/auth/users') {
      if (req.method === 'GET') {
        if (authManager.isAuthEnabled() && !authUser) {
          sendJson(res, 401, { error: '401 Unauthorized: Otentikasi diperlukan.', authRequired: true });
          return;
        }
        sendJson(res, 200, authManager.listUsers());
        return;
      }

      if (req.method === 'POST') {
        if (authManager.isAuthEnabled() && (!authUser || !authManager.can(authUser, PERMISSIONS.MANAGE_USERS))) {
          sendJson(res, 403, { error: '403 Forbidden: Hanya Administrator yang dapat mengelola pengguna.' });
          return;
        }
        try {
          const body = await parseBody(req);
          const newUser = authManager.createUser(body);
          sendJson(res, 201, { success: true, user: newUser });
          return;
        } catch (err) {
          sendJson(res, 400, { error: err.message });
          return;
        }
      }
    }

    if (pathname.startsWith('/api/auth/users/')) {
      if (authManager.isAuthEnabled() && (!authUser || !authManager.can(authUser, PERMISSIONS.MANAGE_USERS))) {
        sendJson(res, 403, { error: '403 Forbidden: Hanya Administrator yang dapat mengelola pengguna.' });
        return;
      }

      const targetUsername = decodeURIComponent(pathname.substring('/api/auth/users/'.length));

      if (req.method === 'PUT') {
        try {
          const body = await parseBody(req);
          const updated = authManager.updateUser(targetUsername, body);
          for (const info of sseClients.values()) {
            if (info.username === updated.username) {
              info.role = updated.role;
              info.displayName = updated.displayName;
            }
          }
          broadcastEvent('presence_updated', { users: getActivePresenceList() });
          broadcastToUser(updated.username, 'uam_updated', { user: updated });
          sendJson(res, 200, { success: true, user: updated });
          return;
        } catch (err) {
          sendJson(res, 400, { error: err.message });
          return;
        }
      }

      if (req.method === 'DELETE') {
        try {
          authManager.deleteUser(targetUsername, authUser ? authUser.username : null);
          sendJson(res, 200, { success: true });
          return;
        } catch (err) {
          sendJson(res, 400, { error: err.message });
          return;
        }
      }
    }

    // MCP Streamable HTTP Endpoint (/mcp)
    if (pathname === '/mcp') {
      if (authManager.isAuthEnabled() && !authUser) {
        sendJson(res, 401, {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32001, message: '401 Unauthorized: Token Bearer WeKeepIt diperlukan.' }
        });
        return;
      }
      if (req.method === 'GET') {
        sendJson(res, 200, {
          name: 'wekeepit',
          version: '2.7.0',
          protocol: 'mcp-streamable-http',
          tools: mcpHandler.TOOLS.map(t => t.name),
          user: authUser ? authUser.username : 'local-owner'
        });
        return;
      }
      if (req.method === 'POST') {
        try {
          const payload = await parseBody(req);
          if (Array.isArray(payload)) {
            const responses = [];
            for (const msg of payload) {
              const r = await mcpHandler.handleRpcMessage(msg, authUser);
              if (r !== null) responses.push(r);
            }
            if (responses.length === 0) {
              res.writeHead(202);
              res.end();
              return;
            }
            sendJson(res, 200, responses);
            return;
          }
          const response = await mcpHandler.handleRpcMessage(payload, authUser);
          if (response === null) {
            res.writeHead(202);
            res.end();
            return;
          }
          sendJson(res, 200, response);
          return;
        } catch (err) {
          sendJson(res, err.statusCode || 400, {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: err.message || 'Parse error' }
          });
          return;
        }
      }
      sendJson(res, 405, { error: 'Method Not Allowed' });
      return;
    }

    // Gate all other /api/* endpoints when authentication is enabled:
    if (pathname.startsWith('/api/') && pathname !== '/api/ping') {
      if (authManager.isAuthEnabled() && !authUser) {
        sendJson(res, 401, {
          error: '401 Unauthorized: Otentikasi diperlukan. Silakan login terlebih dahulu.',
          authRequired: true
        });
        return;
      }
    }

    // Private per-user My Board cards (any authenticated user may read/write their OWN board only)
    if (pathname === '/api/my-cards') {
      const ownerUsername = authUser ? authUser.username : 'local-owner';
      if (req.method === 'GET') {
        try {
          const userFile = getUserBoardFile(ownerUsername);
          const myCards = readJsonFile(userFile, []);
          sendJson(res, 200, Array.isArray(myCards) ? myCards : []);
        } catch (err) {
          sendJson(res, 400, { error: err.message });
        }
        return;
      }

      if (req.method === 'POST') {
        try {
          const myCards = await parseBody(req);
          if (!Array.isArray(myCards)) {
            sendJson(res, 400, { error: 'Payload harus berupa array kartu.' });
            return;
          }
          const userFile = getUserBoardFile(ownerUsername);
          writeJsonFile(userFile, myCards);
          cleanupOrphanVaultImages();
          broadcastToUser(ownerUsername, 'my_cards_updated', { count: myCards.length });
          sendJson(res, 200, { success: true, count: myCards.length });
          return;
        } catch (err) {
          sendJson(res, 400, { error: err.message });
          return;
        }
      }
    }

    // --- API V1 Endpoints (Preserved 100%) ---
    if (pathname === '/api/cards') {
      if (req.method === 'GET') {
        const cards = readJsonFile(dataFile, []);
        const visible = (authManager.isAuthEnabled() && authUser)
          ? cards.filter(c => authManager.canAccessProject(authUser, c.project))
          : cards;
        sendJson(res, 200, visible);
        return;
      }

      if (req.method === 'POST') {
        if (authManager.isAuthEnabled() && !authManager.can(authUser, PERMISSIONS.WRITE_CARDS)) {
          sendJson(res, 403, { error: '403 Forbidden: Peran Anda (Viewer) tidak memiliki izin menambah atau mengubah kartu.' });
          return;
        }
        try {
          const cards = await parseBody(req);
          if (Array.isArray(cards)) {
            const existingCards = readJsonFile(dataFile, []);
            const hiddenOtherProjectCards = (authManager.isAuthEnabled() && authUser)
              ? existingCards.filter(ec => !authManager.canAccessProject(authUser, ec.project))
              : [];
            const merged = [...cards, ...hiddenOtherProjectCards];
            writeJsonFile(dataFile, merged);
            cleanupOrphanVaultImages();
            broadcastEvent('cards_updated', {
              count: merged.length,
              by: authUser ? authUser.username : 'local'
            });
            sendJson(res, 200, { success: true, count: merged.length });
            return;
          }
          throw new Error('Cards payload must be an array');
        } catch (err) {
          sendJson(res, 400, { error: err.message });
          return;
        }
      }
    }

    // Conflict-free per-card upsert & delete (prevents concurrent users from overwriting other cards)
    if (pathname.startsWith('/api/cards/')) {
      const targetCardId = decodeURIComponent(pathname.substring('/api/cards/'.length));
      if (!targetCardId) {
        sendJson(res, 400, { error: 'ID kartu diperlukan.' });
        return;
      }

      if (req.method === 'PUT') {
        if (authManager.isAuthEnabled() && !authManager.can(authUser, PERMISSIONS.WRITE_CARDS)) {
          sendJson(res, 403, { error: '403 Forbidden: Peran Anda (Viewer) tidak memiliki izin mengubah kartu.' });
          return;
        }
        try {
          const cardPayload = await parseBody(req);
          if (!cardPayload || typeof cardPayload !== 'object' || Array.isArray(cardPayload)) {
            sendJson(res, 400, { error: 'Payload kartu tidak valid.' });
            return;
          }
          cardPayload.id = targetCardId;
          const cards = readJsonFile(dataFile, []);
          const idx = cards.findIndex(c => String(c.id) === String(targetCardId));
          if (idx !== -1) {
            if (!cardPayload.createdAt && cards[idx].createdAt) {
              cardPayload.createdAt = cards[idx].createdAt;
            }
            cards[idx] = cardPayload;
          } else {
            cards.unshift(cardPayload);
          }
          writeJsonFile(dataFile, cards);
          cleanupOrphanVaultImages();
          broadcastEvent('cards_updated', {
            count: cards.length,
            cardId: targetCardId,
            by: authUser ? authUser.username : 'local'
          });
          sendJson(res, 200, { success: true, card: cardPayload });
          return;
        } catch (err) {
          sendJson(res, 400, { error: err.message });
          return;
        }
      }

      if (req.method === 'DELETE') {
        if (authManager.isAuthEnabled() && !authManager.can(authUser, PERMISSIONS.WRITE_CARDS)) {
          sendJson(res, 403, { error: '403 Forbidden: Peran Anda (Viewer) tidak memiliki izin menghapus kartu.' });
          return;
        }
        try {
          const cards = readJsonFile(dataFile, []);
          const nextCards = cards.filter(c => String(c.id) !== String(targetCardId));
          writeJsonFile(dataFile, nextCards);
          cleanupOrphanVaultImages();
          broadcastEvent('cards_updated', {
            count: nextCards.length,
            cardId: targetCardId,
            by: authUser ? authUser.username : 'local'
          });
          sendJson(res, 200, { success: true, count: nextCards.length });
          return;
        } catch (err) {
          sendJson(res, 400, { error: err.message });
          return;
        }
      }
    }

    if (pathname === '/api/schema') {
      if (req.method === 'GET') {
        const schema = readJsonFile(schemaFile, { fields: [], tagPalette: {} });
        sendJson(res, 200, schema);
        return;
      }

      if (req.method === 'POST') {
        if (authManager.isAuthEnabled() && !authManager.can(authUser, PERMISSIONS.WRITE_SCHEMA)) {
          sendJson(res, 403, { error: '403 Forbidden: Peran Anda tidak memiliki izin memodifikasi skema metadata.' });
          return;
        }
        try {
          const schema = await parseBody(req);
          writeJsonFile(schemaFile, schema);
          broadcastEvent('schema_updated', { by: authUser ? authUser.username : 'local' });
          sendJson(res, 200, { success: true });
          return;
        } catch (err) {
          sendJson(res, 400, { error: err.message });
          return;
        }
      }
    }

    if (pathname === '/api/ping') {
      sendJson(res, 200, {
        status: 'ok',
        version: '2.0.0',
        time: new Date().toISOString(),
        stats: db.getStats()
      });
      return;
    }

    // Real-time Server-Sent Events (SSE) stream for live multi-user sync & presence
    if (pathname === '/api/events') {
      if (req.method === 'GET') {
        const viewParam = reqUrl.searchParams.get('view') || 'Notice Board';
        const clientInfo = {
          username: authUser ? authUser.username : 'local-owner',
          displayName: authUser ? (authUser.displayName || authUser.username) : 'Pemilik Lokal',
          role: authUser ? authUser.role : 'admin',
          view: String(viewParam).slice(0, 60),
          statusText: authUser ? (authUser.statusText || '') : '',
          editingTitle: null
        };

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          'Connection': 'keep-alive',
          'X-Accel-Buffering': 'no'
        });
        sseClients.set(res, clientInfo);
        res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, ts: Date.now() })}\n\n`);
        broadcastEvent('presence_updated', { users: getActivePresenceList() });

        const heartbeat = setInterval(() => {
          try {
            res.write(': heartbeat\n\n');
          } catch {
            clearInterval(heartbeat);
            sseClients.delete(res);
            broadcastEvent('presence_updated', { users: getActivePresenceList() });
          }
        }, 25000);
        if (typeof heartbeat.unref === 'function') heartbeat.unref();

        req.on('close', () => {
          clearInterval(heartbeat);
          sseClients.delete(res);
          broadcastEvent('presence_updated', { users: getActivePresenceList() });
        });
        return;
      }
    }

    // Update current user's active view / editing status for presence bar
    if (pathname === '/api/presence') {
      if (req.method === 'POST') {
        try {
          const payload = await parseBody(req);
          const uname = authUser ? authUser.username : 'local-owner';
          for (const info of sseClients.values()) {
            if (info.username === uname) {
              if (payload.view !== undefined) info.view = String(payload.view || 'Notice Board').slice(0, 60);
              if (payload.editingTitle !== undefined) {
                info.editingTitle = payload.editingTitle ? String(payload.editingTitle).slice(0, 80) : null;
              }
            }
          }
          broadcastEvent('presence_updated', { users: getActivePresenceList() });
          sendJson(res, 200, { success: true });
          return;
        } catch (err) {
          sendJson(res, 400, { error: err.message });
          return;
        }
      }
    }

    if (pathname === '/api/browse-folder') {
      if (req.method === 'GET' || req.method === 'POST') {
        if (process.env.NODE_ENV === 'test') {
          sendJson(res, 200, { path: 'C:\\fake-test-folder' });
          return;
        }
        if (process.platform === 'win32') {
          const { execFile } = require('child_process');
          const psScript = `
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
$form = New-Object System.Windows.Forms.Form
$form.TopMost = $true
$form.StartPosition = 'CenterScreen'
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = 'Pilih Folder Dokumen untuk Diindeks'
$dialog.UseDescriptionForTitle = $true
$dialog.ShowNewFolderButton = $true
$res = $dialog.ShowDialog($form)
if ($res -eq [System.Windows.Forms.DialogResult]::OK) {
  Write-Output $dialog.SelectedPath
}
`;
          const b64 = Buffer.from(psScript, 'utf16le').toString('base64');
          execFile('powershell', ['-NoProfile', '-STA', '-EncodedCommand', b64], (err, stdout) => {
            const selected = (stdout || '').trim();
            sendJson(res, 200, { path: selected || null });
          });
          return;
        }
        sendJson(res, 400, { error: 'Folder picker dialog hanya didukung di Windows.' });
        return;
      }
    }

    // --- API V2 Endpoints (Document Library, Indexing, and Search) ---

    // Folders management
    if (pathname === '/api/folders') {
      if (req.method === 'GET') {
        const folders = folderManager.listFolders();
        // Attach doc counts for each folder
        const foldersWithMeta = folders.map(f => {
          const docs = db.getDocumentsByFolder(f.id);
          return {
            ...f,
            totalDocs: docs.length,
            readyDocs: docs.filter(d => d.status === 'ready').length,
            failedDocs: docs.filter(d => d.status === 'failed').length
          };
        });
        sendJson(res, 200, foldersWithMeta);
        return;
      }

      if (req.method === 'POST') {
        if (authManager.isAuthEnabled() && !authManager.can(authUser, PERMISSIONS.MANAGE_FOLDERS)) {
          sendJson(res, 403, { error: '403 Forbidden: Peran Anda tidak memiliki izin mengelola folder dokumen.' });
          return;
        }
        try {
          const payload = await parseBody(req);
          const folder = folderManager.addFolder(payload.path, payload);
          // Start watcher
          folderManager.startWatcher(folder.id, (folderId) => {
            documentIndexer.reindexFolder(folderId).catch(() => {});
          });
          // Trigger initial index in background
          setImmediate(() => {
            documentIndexer.reindexFolder(folder.id).catch(err => {
              console.warn(`Initial indexing error for ${folder.path}:`, err.message);
            });
          });
          sendJson(res, 201, folder);
          return;
        } catch (err) {
          sendJson(res, 400, { error: err.message });
          return;
        }
      }

      if (req.method === 'PUT') {
        if (authManager.isAuthEnabled() && !authManager.can(authUser, PERMISSIONS.MANAGE_FOLDERS)) {
          sendJson(res, 403, { error: '403 Forbidden: Peran Anda tidak memiliki izin mengelola folder dokumen.' });
          return;
        }
        try {
          const payload = await parseBody(req);
          const id = payload.id || reqUrl.searchParams.get('id');
          if (!id) throw new Error('ID folder wajib diberikan');

          if (payload.enabled !== undefined) {
            folderManager.toggleFolder(id, payload.enabled);
          }
          if (payload.excluded_patterns !== undefined) {
            folderManager.updateFolderExclusions(id, payload.excluded_patterns);
          }
          sendJson(res, 200, { success: true });
          return;
        } catch (err) {
          sendJson(res, 400, { error: err.message });
          return;
        }
      }

      if (req.method === 'DELETE') {
        if (authManager.isAuthEnabled() && !authManager.can(authUser, PERMISSIONS.MANAGE_FOLDERS)) {
          sendJson(res, 403, { error: '403 Forbidden: Peran Anda tidak memiliki izin mengelola folder dokumen.' });
          return;
        }
        try {
          const id = reqUrl.searchParams.get('id');
          if (!id) throw new Error('ID folder wajib disertakan');
          folderManager.removeFolder(id);
          sendJson(res, 200, { success: true });
          return;
        } catch (err) {
          sendJson(res, 400, { error: err.message });
          return;
        }
      }
    }

    // Indexer status & control
    if (pathname === '/api/indexer/status') {
      if (req.method === 'GET') {
        sendJson(res, 200, documentIndexer.getStatus());
        return;
      }
    }

    if (pathname === '/api/indexer/scan') {
      if (req.method === 'POST') {
        if (authManager.isAuthEnabled() && !authManager.can(authUser, PERMISSIONS.MANAGE_INDEXER)) {
          sendJson(res, 403, { error: '403 Forbidden: Peran Anda tidak memiliki izin memicu indexing dokumen.' });
          return;
        }
        try {
          const payload = await parseBody(req);
          const folderId = payload.folderId;
          
          if (documentIndexer.isIndexing) {
            sendJson(res, 409, { error: 'Proses indexing sudah berjalan' });
            return;
          }

          // Run asynchronously in background
          setImmediate(() => {
            if (folderId) {
              documentIndexer.reindexFolder(folderId).catch(err => console.warn('Scan error:', err.message));
            } else {
              documentIndexer.reindexAll().catch(err => console.warn('Scan all error:', err.message));
            }
          });

          sendJson(res, 202, { message: 'Indexing telah dimulai di latar belakang' });
          return;
        } catch (err) {
          sendJson(res, 400, { error: err.message });
          return;
        }
      }
    }

    if (pathname === '/api/indexer/cancel') {
      if (req.method === 'POST') {
        if (authManager.isAuthEnabled() && !authManager.can(authUser, PERMISSIONS.MANAGE_INDEXER)) {
          sendJson(res, 403, { error: '403 Forbidden: Peran Anda tidak memiliki izin menghentikan proses indexing.' });
          return;
        }
        const cancelled = documentIndexer.cancel();
        sendJson(res, 200, { cancelled });
        return;
      }
    }

    // Documents listing
    if (pathname === '/api/documents') {
      if (req.method === 'GET') {
        const folderId = reqUrl.searchParams.get('folderId');
        const docs = folderId ? db.getDocumentsByFolder(folderId) : db.getAllDocuments();
        sendJson(res, 200, docs);
        return;
      }
    }

    if (pathname === '/api/documents/text') {
      if (req.method === 'GET') {
        const docId = reqUrl.searchParams.get('id');
        const filePathParam = reqUrl.searchParams.get('path');
        let doc = null;
        if (docId) {
          doc = db.getAllDocuments().find(d => String(d.id) === String(docId));
        } else if (filePathParam) {
          doc = db.getDocumentByPath(path.resolve(filePathParam)) || db.getDocumentByPath(filePathParam);
        }
        if (!doc) {
          sendJson(res, 404, { error: 'Dokumen tidak ditemukan dalam indeks.' });
          return;
        }
        const chunks = db.getDocumentChunks(doc.id) || [];
        const text = chunks.map(c => c.content || '').filter(Boolean).join('\n');
        sendJson(res, 200, {
          id: doc.id,
          filename: doc.filename,
          text
        });
        return;
      }
    }

    // Vault Document Upload (stores file on server storage, auto-registers D:\WeKeepIt-Vault, & indexes)
    if (pathname === '/api/vault/upload') {
      if (req.method === 'POST') {
        if (authManager.isAuthEnabled() && (!authUser || !authManager.can(authUser, PERMISSIONS.WRITE_CARDS))) {
          sendJson(res, 403, { error: '403 Forbidden: Peran Anda (Viewer) tidak memiliki izin mengunggah dokumen.' });
          return;
        }
        try {
          const payload = await parseBody(req, MAX_VAULT_UPLOAD_BODY_SIZE);
          const rawName = typeof payload.fileName === 'string' ? payload.fileName : '';
          const baseName = path.basename(rawName).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
          if (!baseName) {
            sendJson(res, 400, { error: 'Nama berkas tidak valid.' });
            return;
          }
          const ext = path.extname(baseName).toLowerCase();
          if (!ALLOWED_DOC_EXTENSIONS.has(ext)) {
            sendJson(res, 400, { error: `Tipe berkas '${ext || '(tanpa ekstensi)'}' tidak didukung. Gunakan: .md, .pdf, .docx, .xlsx` });
            return;
          }
          if (typeof payload.contentBase64 !== 'string' || !payload.contentBase64) {
            sendJson(res, 400, { error: 'Isi berkas (contentBase64) tidak boleh kosong.' });
            return;
          }
          const fileBuffer = Buffer.from(payload.contentBase64, 'base64');
          if (fileBuffer.length === 0) {
            sendJson(res, 400, { error: 'Berkas kosong atau format base64 tidak valid.' });
            return;
          }
          if (fileBuffer.length > MAX_VAULT_FILE_SIZE) {
            sendJson(res, 413, { error: 'Ukuran berkas melebihi batas maksimum (18MB).' });
            return;
          }

          // Resolve target folder (explicit folderId or defaultVaultDir on D:\WeKeepIt-Vault)
          let targetFolder = null;
          if (payload.folderId) {
            targetFolder = db.getFolderById(String(payload.folderId));
            if (!targetFolder || !targetFolder.path) {
              sendJson(res, 404, { error: 'Folder tujuan tidak ditemukan.' });
              return;
            }
          } else {
            if (!fs.existsSync(defaultVaultDir)) {
              fs.mkdirSync(defaultVaultDir, { recursive: true });
            }
            const resolvedVault = path.resolve(defaultVaultDir);
            const existing = folderManager.listFolders().find(f => {
              try {
                return path.resolve(f.path).toLowerCase() === resolvedVault.toLowerCase();
              } catch {
                return false;
              }
            });
            targetFolder = existing || await folderManager.addFolder(resolvedVault, { name: 'WeKeepIt Vault (Server)' });
          }

          const resolvedFolder = fs.realpathSync(targetFolder.path);
          let targetSubDir = resolvedFolder;
          if (!payload.folderId && typeof payload.subPath === 'string' && payload.subPath.trim()) {
            const relParts = payload.subPath.split(/[/\\]+/).map(s => s.trim()).filter(Boolean);
            for (const seg of relParts) {
              if (seg === '.' || seg === '..' || /[<>:"/\\|?*\x00-\x1f]/.test(seg)) {
                sendJson(res, 400, { error: 'Nama subfolder tidak valid.' });
                return;
              }
            }
            targetSubDir = path.resolve(resolvedFolder, ...relParts);
            const rootPrefix = resolvedFolder.endsWith(path.sep) ? resolvedFolder : resolvedFolder + path.sep;
            if (!targetSubDir.startsWith(rootPrefix) && targetSubDir !== resolvedFolder) {
              sendJson(res, 403, { error: '403 Forbidden: Subfolder di luar Vault.' });
              return;
            }
            if (!fs.existsSync(targetSubDir)) {
              fs.mkdirSync(targetSubDir, { recursive: true });
            }
          }

          let finalName = baseName;
          let destPath = path.resolve(targetSubDir, finalName);

          // Avoid silent overwrite on filename collision
          if (fs.existsSync(destPath)) {
            const stem = path.basename(baseName, ext);
            finalName = `${stem}-${Date.now()}${ext}`;
            destPath = path.resolve(targetSubDir, finalName);
          }

          // Strict path boundary check
          const folderPrefix = resolvedFolder.endsWith(path.sep) ? resolvedFolder : resolvedFolder + path.sep;
          if (!destPath.startsWith(folderPrefix)) {
            sendJson(res, 403, { error: '403 Forbidden: Lokasi tujuan tidak valid.' });
            return;
          }

          const tmpDest = destPath + '.tmp';
          fs.writeFileSync(tmpDest, fileBuffer);
          fs.renameSync(tmpDest, destPath);

          // Trigger indexing for this folder so the file is immediately searchable
          await documentIndexer.reindexFolder(targetFolder.id);
          broadcastEvent('vault_updated', {
            fileName: finalName,
            folderId: targetFolder.id,
            by: authUser ? authUser.username : 'local'
          });

          sendJson(res, 201, {
            success: true,
            fileName: finalName,
            size: fileBuffer.length,
            path: destPath,
            folderId: targetFolder.id,
            folderPath: targetFolder.path
          });
          return;
        } catch (err) {
          sendJson(res, err.statusCode || 400, { error: err.message });
          return;
        }
      }
    }

    // Vault File Explorer: list subfolders & files inside defaultVaultDir
    if (pathname === '/api/vault/list') {
      if (req.method === 'GET') {
        try {
          if (!fs.existsSync(defaultVaultDir)) {
            fs.mkdirSync(defaultVaultDir, { recursive: true });
          }
          const resolvedVault = fs.realpathSync(defaultVaultDir);
          const subParam = reqUrl.searchParams.get('subPath') || '';
          const relParts = subParam.split(/[/\\]+/).map(s => s.trim()).filter(Boolean);
          for (const seg of relParts) {
            if (seg === '.' || seg === '..' || /[<>:"/\\|?*\x00-\x1f]/.test(seg)) {
              sendJson(res, 400, { error: 'Path subfolder tidak valid.' });
              return;
            }
          }
          const currentDir = relParts.length > 0 ? path.resolve(resolvedVault, ...relParts) : resolvedVault;
          const rootPrefix = resolvedVault.endsWith(path.sep) ? resolvedVault : resolvedVault + path.sep;
          if (currentDir !== resolvedVault && !currentDir.startsWith(rootPrefix)) {
            sendJson(res, 403, { error: '403 Forbidden: Akses di luar Vault ditolak.' });
            return;
          }
          if (!fs.existsSync(currentDir)) {
            sendJson(res, 200, { rootPath: resolvedVault, subPath: relParts.join('/'), folders: [], files: [] });
            return;
          }

          const entries = fs.readdirSync(currentDir, { withFileTypes: true });
          const allDbDocs = db.getAllDocuments();
          const docByPath = new Map();
          for (const d of allDbDocs) {
            if (d && d.path) docByPath.set(path.resolve(d.path).toLowerCase(), d);
          }

          const folders = [];
          const files = [];
          for (const ent of entries) {
            if (ent.name.startsWith('.') || ent.name === '_images') continue;
            const full = path.resolve(currentDir, ent.name);
            if (ent.isDirectory()) {
              folders.push({
                name: ent.name,
                subPath: [...relParts, ent.name].join('/'),
                path: full
              });
            } else if (ent.isFile()) {
              const ext = path.extname(ent.name).toLowerCase();
              if (!ALLOWED_DOC_EXTENSIONS.has(ext)) continue;
              const stat = fs.statSync(full);
              const dbDoc = docByPath.get(full.toLowerCase());
              files.push({
                id: dbDoc ? dbDoc.id : null,
                file_name: ent.name,
                extension: ext,
                size: stat.size,
                chunk_count: dbDoc ? (dbDoc.chunk_count || 0) : 0,
                status: dbDoc ? dbDoc.status : 'pending',
                path: full
              });
            }
          }
          folders.sort((a, b) => a.name.localeCompare(b.name));
          files.sort((a, b) => a.file_name.localeCompare(b.file_name));

          sendJson(res, 200, {
            rootPath: resolvedVault,
            subPath: relParts.join('/'),
            folders,
            files
          });
          return;
        } catch (err) {
          sendJson(res, 500, { error: err.message });
          return;
        }
      }
    }

    // Vault Create Subfolder
    if (pathname === '/api/vault/mkdir') {
      if (req.method === 'POST') {
        if (authManager.isAuthEnabled() && (!authUser || !authManager.can(authUser, PERMISSIONS.WRITE_CARDS))) {
          sendJson(res, 403, { error: '403 Forbidden: Peran Anda (Viewer) tidak memiliki izin membuat folder.' });
          return;
        }
        try {
          const payload = await parseBody(req);
          const rawName = String(payload.folderName || '').trim();
          const cleanName = rawName.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
          if (!cleanName || cleanName === '.' || cleanName === '..') {
            sendJson(res, 400, { error: 'Nama folder tidak valid.' });
            return;
          }

          if (!fs.existsSync(defaultVaultDir)) {
            fs.mkdirSync(defaultVaultDir, { recursive: true });
          }
          const resolvedVault = fs.realpathSync(defaultVaultDir);
          const parentSub = String(payload.parentSubPath || '').trim();
          const relParts = parentSub.split(/[/\\]+/).map(s => s.trim()).filter(Boolean);
          for (const seg of relParts) {
            if (seg === '.' || seg === '..' || /[<>:"/\\|?*\x00-\x1f]/.test(seg)) {
              sendJson(res, 400, { error: 'Path induk tidak valid.' });
              return;
            }
          }
          const targetDir = path.resolve(resolvedVault, ...relParts, cleanName);
          const rootPrefix = resolvedVault.endsWith(path.sep) ? resolvedVault : resolvedVault + path.sep;
          if (!targetDir.startsWith(rootPrefix)) {
            sendJson(res, 403, { error: '403 Forbidden: Lokasi folder di luar Vault.' });
            return;
          }
          if (!fs.existsSync(targetDir)) {
            fs.mkdirSync(targetDir, { recursive: true });
          }

          // Ensure root vault is registered
          const existing = folderManager.listFolders().find(f => {
            try { return path.resolve(f.path).toLowerCase() === resolvedVault.toLowerCase(); } catch { return false; }
          });
          if (!existing) {
            await folderManager.addFolder(resolvedVault, { name: 'WeKeepIt Vault (Server)' });
          }

          broadcastEvent('vault_updated', { by: authUser ? authUser.username : 'local' });
          sendJson(res, 201, { success: true, folderName: cleanName, subPath: [...relParts, cleanName].join('/') });
          return;
        } catch (err) {
          sendJson(res, 400, { error: err.message });
          return;
        }
      }
    }

    // Vault Delete File (Admin & Editor only, restricted to defaultVaultDir)
    if (pathname === '/api/vault/file') {
      if (req.method === 'DELETE') {
        if (authManager.isAuthEnabled() && (!authUser || !authManager.can(authUser, PERMISSIONS.WRITE_CARDS))) {
          sendJson(res, 403, { error: '403 Forbidden: Peran Anda (Viewer) tidak memiliki izin menghapus berkas.' });
          return;
        }
        try {
          const docId = reqUrl.searchParams.get('id');
          const filePathParam = reqUrl.searchParams.get('path');
          let targetPath = '';
          let folderId = null;

          if (docId) {
            const doc = db.getAllDocuments().find(d => String(d.id) === String(docId));
            if (doc) {
              targetPath = doc.path;
              folderId = doc.folder_id || doc.folderId;
            }
          } else if (filePathParam) {
            targetPath = filePathParam;
          }

          if (!targetPath || !fs.existsSync(targetPath)) {
            sendJson(res, 404, { error: 'Berkas tidak ditemukan.' });
            return;
          }

          const resolvedVault = fs.existsSync(defaultVaultDir) ? fs.realpathSync(defaultVaultDir) : path.resolve(defaultVaultDir);
          const canonicalTarget = fs.realpathSync(targetPath);
          const rootPrefix = resolvedVault.endsWith(path.sep) ? resolvedVault : resolvedVault + path.sep;
          if (!canonicalTarget.toLowerCase().startsWith(rootPrefix.toLowerCase())) {
            sendJson(res, 403, { error: '403 Forbidden: Hanya berkas di dalam WeKeepIt Vault yang dapat dihapus.' });
            return;
          }

          fs.unlinkSync(canonicalTarget);
          if (folderId) {
            await documentIndexer.reindexFolder(folderId);
          }
          broadcastEvent('vault_updated', { by: authUser ? authUser.username : 'local' });
          sendJson(res, 200, { success: true });
          return;
        } catch (err) {
          sendJson(res, 400, { error: err.message });
          return;
        }
      }
    }

    // Card Screenshot / Image Storage (stored on server disk under _images, not in JSON)
    if (pathname === '/api/vault/image') {
      if (req.method === 'POST') {
        try {
          const payload = await parseBody(req, MAX_VAULT_UPLOAD_BODY_SIZE);
          const rawName = typeof payload.fileName === 'string' ? payload.fileName : 'screenshot.png';
          const ext = path.extname(path.basename(rawName)).toLowerCase() || '.png';
          if (!ALLOWED_IMAGE_EXTENSIONS.has(ext)) {
            sendJson(res, 400, { error: 'Format gambar tidak didukung. Gunakan: .png, .jpg, .jpeg, .webp, .gif' });
            return;
          }
          if (typeof payload.contentBase64 !== 'string' || !payload.contentBase64) {
            sendJson(res, 400, { error: 'Data gambar kosong.' });
            return;
          }
          const imgBuf = Buffer.from(payload.contentBase64, 'base64');
          if (imgBuf.length === 0 || imgBuf.length > 8 * 1024 * 1024) {
            sendJson(res, 400, { error: 'Ukuran gambar harus antara 1 byte s.d. 8MB.' });
            return;
          }
          if (!fs.existsSync(vaultImagesDir)) {
            fs.mkdirSync(vaultImagesDir, { recursive: true });
          }
          const resolvedImgDir = fs.realpathSync(vaultImagesDir);
          const safeFileName = `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}${ext}`;
          const destPath = path.resolve(resolvedImgDir, safeFileName);
          const tmpPath = destPath + '.tmp';
          fs.writeFileSync(tmpPath, imgBuf);
          fs.renameSync(tmpPath, destPath);

          sendJson(res, 201, {
            success: true,
            fileName: safeFileName,
            url: `/api/vault/image?name=${encodeURIComponent(safeFileName)}`
          });
          return;
        } catch (err) {
          sendJson(res, err.statusCode || 400, { error: err.message });
          return;
        }
      }

      if (req.method === 'GET') {
        const nameParam = reqUrl.searchParams.get('name') || '';
        const safeName = path.basename(nameParam);
        const ext = path.extname(safeName).toLowerCase();
        if (!safeName || !ALLOWED_IMAGE_EXTENSIONS.has(ext)) {
          sendJson(res, 400, { error: 'Nama gambar tidak valid.' });
          return;
        }
        if (!fs.existsSync(vaultImagesDir)) {
          sendJson(res, 404, { error: 'Gambar tidak ditemukan.' });
          return;
        }
        const resolvedImgDir = fs.realpathSync(vaultImagesDir);
        const targetPath = path.resolve(resolvedImgDir, safeName);
        const prefix = resolvedImgDir.endsWith(path.sep) ? resolvedImgDir : resolvedImgDir + path.sep;
        if (!targetPath.startsWith(prefix) || !fs.existsSync(targetPath)) {
          sendJson(res, 404, { error: 'Gambar tidak ditemukan.' });
          return;
        }
        const content = fs.readFileSync(targetPath);
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] || 'image/png',
          'Content-Length': content.length,
          'Cache-Control': 'public, max-age=86400'
        });
        res.end(content);
        return;
      }
    }

    // Vault Document Download / Client Open (remote-safe by indexed document id or path)
    if (pathname === '/api/vault/download') {
      if (req.method === 'GET') {
        const docId = reqUrl.searchParams.get('id');
        const filePathParam = reqUrl.searchParams.get('path');
        const inlineMode = reqUrl.searchParams.get('inline') === '1' || reqUrl.searchParams.get('inline') === 'true';
        if (!docId && !filePathParam) {
          sendJson(res, 400, { error: 'Parameter id atau path dokumen diperlukan.' });
          return;
        }
        let doc = null;
        if (docId) {
          doc = db.getAllDocuments().find(d => String(d.id) === String(docId));
        } else if (filePathParam) {
          const resolvedParam = path.resolve(filePathParam);
          doc = db.getDocumentByPath(resolvedParam) || db.getDocumentByPath(filePathParam);
          if (!doc && fs.existsSync(resolvedParam)) {
            try {
              doc = db.getDocumentByPath(fs.realpathSync(resolvedParam));
            } catch (e) {}
          }
        }
        if (!doc || !doc.path || !fs.existsSync(doc.path)) {
          sendJson(res, 404, { error: 'Dokumen tidak ditemukan pada penyimpanan server.' });
          return;
        }
        try {
          const canonicalTarget = fs.realpathSync(doc.path);
          const ext = path.extname(canonicalTarget).toLowerCase();
          if (!ALLOWED_DOC_EXTENSIONS.has(ext)) {
            sendJson(res, 403, { error: 'Tipe berkas tidak diizinkan untuk diunduh.' });
            return;
          }
          // Verify file sits inside a registered folder
          const registeredFolders = folderManager.listFolders();
          const inRegistered = registeredFolders.some(f => {
            try {
              if (!f.path || !fs.existsSync(f.path)) return false;
              const cf = fs.realpathSync(f.path);
              const prefix = cf.endsWith(path.sep) ? cf : cf + path.sep;
              return canonicalTarget.toLowerCase().startsWith(prefix.toLowerCase());
            } catch {
              return false;
            }
          });
          if (!inRegistered) {
            sendJson(res, 403, { error: '403 Forbidden: Berkas berada di luar folder terdaftar.' });
            return;
          }

          const downloadName = path.basename(canonicalTarget).replace(/["\r\n]/g, '_');
          const content = fs.readFileSync(canonicalTarget);
          const docMimeTypes = {
            '.pdf': 'application/pdf',
            '.md': 'text/plain; charset=utf-8',
            '.txt': 'text/plain; charset=utf-8',
            '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          };
          const canInline = inlineMode && (ext === '.pdf' || ext === '.md' || ext === '.txt');
          const contentType = inlineMode ? (docMimeTypes[ext] || 'application/octet-stream') : 'application/octet-stream';
          const disposition = canInline ? 'inline' : 'attachment';
          res.writeHead(200, {
            'Content-Type': contentType,
            'Content-Disposition': `${disposition}; filename="${downloadName}"`,
            'Content-Length': content.length
          });
          res.end(content);
          return;
        } catch (err) {
          sendJson(res, 500, { error: 'Gagal membaca berkas: ' + err.message });
          return;
        }
      }
    }

    // Universal Search Endpoint
    if (pathname === '/api/search') {
      if (req.method === 'GET') {
        const q = reqUrl.searchParams.get('q') || '';
        const mode = reqUrl.searchParams.get('mode') || null; // 'exact' | 'all_terms'
        const scope = (reqUrl.searchParams.get('scope') || 'all').toLowerCase(); // 'board' | 'documents' | 'all'
        const page = parseInt(reqUrl.searchParams.get('page'), 10) || 1;
        const limit = parseInt(reqUrl.searchParams.get('limit'), 10) || 20;

        let boardResults = [];
        let docSearchResults = { results: [], total: 0, totalPages: 0 };

        // Search documents
        if (scope === 'documents' || scope === 'all') {
          docSearchResults = searchEngine.searchDocuments(q, { mode, page, limit });
        }

        // Search board cards
        if (scope === 'board' || scope === 'all') {
          const cards = readJsonFile(dataFile, []);
          const schema = readJsonFile(schemaFile, { fields: [], tagPalette: {} });
          metaEngine.setSchema(schema);
          boardResults = searchEngine.searchBoardCards(cards, q, metaEngine);
        }

        sendJson(res, 200, {
          query: q,
          scope,
          mode: docSearchResults.mode || mode || 'all_terms',
          board: {
            count: boardResults.length,
            cards: boardResults
          },
          documents: docSearchResults
        });
        return;
      }
    }

    // Native Open File or Show in Folder (Temuan 3: Strict security boundaries)
    if (pathname === '/api/open-file') {
      if (req.method === 'POST') {
        if (authManager.isAuthEnabled() && !authManager.can(authUser, PERMISSIONS.OPEN_FILES)) {
          sendJson(res, 403, { error: '403 Forbidden: Peran Anda tidak memiliki izin membuka berkas pada sistem host.' });
          return;
        }
        try {
          const payload = await parseBody(req);
          const folderOnly = Boolean(payload.folderOnly);
          const folderId = payload.folderId;
          const targetPath = payload.path;

          // --- Action A: Open registered folder by folderId ---
          if (folderId) {
            if (typeof folderId !== 'string') {
              throw new Error('ID folder tidak valid');
            }
            const folder = folderManager.db.getFolderById(folderId);
            if (!folder || !folder.path || !fs.existsSync(folder.path)) {
              sendJson(res, 404, { error: 'Folder terdaftar tidak ditemukan pada disk' });
              return;
            }
            const canonicalFolder = fs.realpathSync(folder.path);

            if (process.platform === 'win32') {
              launcher('explorer.exe', [path.normalize(canonicalFolder)]);
            } else {
              const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
              launcher(cmd, [canonicalFolder]);
            }
            sendJson(res, 200, { success: true, ok: true });
            return;
          }

          // Target path is required for file actions
          if (!targetPath || typeof targetPath !== 'string') {
            throw new Error('Path berkas atau folder tidak valid');
          }

          const resolvedPath = path.resolve(targetPath);
          if (!fs.existsSync(resolvedPath)) {
            throw new Error('Path berkas atau folder tidak ditemukan di komputer');
          }

          let canonicalTarget = resolvedPath;
          try {
            canonicalTarget = fs.realpathSync(resolvedPath);
          } catch (e) {
            canonicalTarget = resolvedPath;
          }

          const normTarget = canonicalTarget.toLowerCase();
          const ext = path.extname(canonicalTarget).toLowerCase();

          // Strictly disallow executable, script, or configuration files under any circumstance
          if (BLOCKED_EXTENSIONS.has(ext)) {
            sendJson(res, 403, { error: 'Akses ditolak: tipe berkas berbahaya tidak diizinkan untuk dibuka' });
            return;
          }

          // --- Action B: Show in folder / Open containing folder (folderOnly: true) ---
          if (folderOnly) {
            // Check if target is directly a registered folder path
            const registeredFolders = folderManager.listFolders();
            const matchedFolder = registeredFolders.find(f => {
              try {
                return fs.existsSync(f.path) && fs.realpathSync(f.path).toLowerCase() === normTarget;
              } catch {
                return false;
              }
            });

            if (matchedFolder) {
              if (process.platform === 'win32') {
                launcher('explorer.exe', [path.normalize(canonicalTarget)]);
              } else {
                const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
                launcher(cmd, [canonicalTarget]);
              }
              sendJson(res, 200, { success: true, ok: true });
              return;
            }

            // Otherwise, target must be a registered indexed document
            const doc = db.getDocumentByPath(canonicalTarget) || db.getDocumentByPath(resolvedPath);
            if (!doc) {
              sendJson(res, 403, { error: 'Akses ditolak: berkas berada di luar folder yang diizinkan atau tidak terdaftar dalam indeks' });
              return;
            }

            // Verify document parent folder & symlink containment
            const parentFolder = folderManager.db.getFolderById(doc.folder_id);
            if (!parentFolder || !fs.existsSync(parentFolder.path)) {
              sendJson(res, 403, { error: 'Akses ditolak: folder induk dokumen tidak ditemukan' });
              return;
            }

            const canonicalParent = fs.realpathSync(parentFolder.path).toLowerCase();
            if (!normTarget.startsWith(canonicalParent + path.sep) && normTarget !== canonicalParent) {
              sendJson(res, 403, { error: 'Akses ditolak: berkas berada di luar batas folder terdaftar (symlink escape terdeteksi)' });
              return;
            }

            if (process.platform === 'win32') {
              launcher('explorer.exe', ['/select,', path.normalize(canonicalTarget)]);
            } else {
              const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
              launcher(cmd, [path.dirname(canonicalTarget)]);
            }
            sendJson(res, 200, { success: true, ok: true });
            return;
          }

          // --- Action C: Open regular document (folderOnly: false) ---
          // 1. Must have an allowed document extension (.md, .pdf, .docx, .xlsx)
          if (!ALLOWED_DOC_EXTENSIONS.has(ext)) {
            sendJson(res, 403, { error: 'Akses ditolak: hanya berkas dokumen (.md, .pdf, .docx, .xlsx) yang diizinkan untuk dibuka' });
            return;
          }

          // 2. Must be an active indexed document in the database
          const doc = db.getDocumentByPath(canonicalTarget) || db.getDocumentByPath(resolvedPath);
          if (!doc) {
            sendJson(res, 403, { error: 'Akses ditolak: berkas berada di luar folder yang diizinkan atau tidak terdaftar dalam indeks' });
            return;
          }

          // 3. Document status must be ready
          if (doc.status !== 'ready') {
            sendJson(res, 400, { error: 'Akses ditolak: dokumen belum siap atau gagal diindeks' });
            return;
          }

          // 4. Verify canonical path matches registered document canonical path
          let registeredCanonical = doc.path;
          try {
            if (fs.existsSync(doc.path)) {
              registeredCanonical = fs.realpathSync(doc.path);
            }
          } catch (e) {}

          if (registeredCanonical.toLowerCase() !== canonicalTarget.toLowerCase()) {
            sendJson(res, 403, { error: 'Akses ditolak: path berkas tidak cocok dengan path kanonikal yang terdaftar' });
            return;
          }

          // 5. Verify parent folder and symlink containment
          const parentFolder = folderManager.db.getFolderById(doc.folder_id);
          if (!parentFolder || !fs.existsSync(parentFolder.path)) {
            sendJson(res, 403, { error: 'Akses ditolak: folder induk dokumen tidak ditemukan' });
            return;
          }

          const canonicalParent = fs.realpathSync(parentFolder.path).toLowerCase();
          if (!normTarget.startsWith(canonicalParent + path.sep) && normTarget !== canonicalParent) {
            sendJson(res, 403, { error: 'Akses ditolak: berkas berada di luar batas folder terdaftar (symlink escape terdeteksi)' });
            return;
          }

          // 6. Must not be inside application internal directory (baseDir)
          const appDir = fs.realpathSync(baseDir).toLowerCase();
          if (normTarget.startsWith(appDir + path.sep) || normTarget === appDir) {
            sendJson(res, 403, { error: 'Akses ditolak: berkas internal aplikasi tidak dapat dibuka' });
            return;
          }

          // Launch document safely
          if (process.platform === 'win32') {
            launcher('explorer.exe', [path.normalize(canonicalTarget)]);
          } else {
            const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
            launcher(cmd, [canonicalTarget]);
          }

          sendJson(res, 200, { success: true, ok: true });
          return;
        } catch (err) {
          const status = err.statusCode || 400;
          sendJson(res, status, { error: err.message });
          return;
        }
      }
    }

    // --- Selective Server -> Local Sync Endpoints ---
    if (pathname === '/api/sync/preview' || pathname === '/api/sync/pull') {
      if (req.method === 'POST') {
        if (authManager.isAuthEnabled() && (!authUser || !authManager.can(authUser, PERMISSIONS.WRITE_CARDS))) {
          sendJson(res, 403, { error: '403 Forbidden: Peran Anda tidak memiliki izin melakukan sinkronisasi data.' });
          return;
        }
        try {
          const payload = await parseBody(req);
          const rawUrl = typeof payload.serverUrl === 'string' ? payload.serverUrl.trim() : '';
          if (!rawUrl) {
            sendJson(res, 400, { error: 'URL server tujuan wajib diisi.' });
            return;
          }
          const baseUrl = rawUrl.replace(/\/+$/, '');
          const allowSelfSigned = Boolean(payload.allowSelfSigned);
          const remoteUsername = typeof payload.username === 'string' ? payload.username.trim() : '';
          const remotePassword = typeof payload.password === 'string' ? payload.password : '';

          const remoteHeaders = {};
          if (remoteUsername || remotePassword) {
            const loginRes = await remoteHttpRequest(`${baseUrl}/api/auth/login`, {
              method: 'POST',
              body: { username: remoteUsername, password: remotePassword },
              allowSelfSigned
            });
            const loginJson = loginRes.json();
            if (loginRes.statusCode !== 200 || !loginJson || !loginJson.token) {
              const errMsg = (loginJson && loginJson.error) ? loginJson.error : `Gagal login ke server remote (HTTP ${loginRes.statusCode}).`;
              sendJson(res, loginRes.statusCode === 429 ? 429 : 401, { error: errMsg });
              return;
            }
            remoteHeaders['Authorization'] = `Bearer ${loginJson.token}`;
          }

          if (pathname === '/api/sync/preview') {
            const cardsRes = await remoteHttpRequest(`${baseUrl}/api/cards`, { headers: remoteHeaders, allowSelfSigned });
            if (cardsRes.statusCode === 401 || cardsRes.statusCode === 403) {
              sendJson(res, 401, { error: 'Server remote memerlukan login (username & password).' });
              return;
            }
            if (cardsRes.statusCode !== 200) {
              sendJson(res, 502, { error: `Gagal mengambil data kartu dari server (HTTP ${cardsRes.statusCode}).` });
              return;
            }
            const remoteCards = Array.isArray(cardsRes.json()) ? cardsRes.json() : [];

            let remoteMyCards = [];
            try {
              const myRes = await remoteHttpRequest(`${baseUrl}/api/my-cards`, { headers: remoteHeaders, allowSelfSigned });
              if (myRes.statusCode === 200 && Array.isArray(myRes.json())) {
                remoteMyCards = myRes.json();
              }
            } catch (_) {}

            // Recursively collect vault files across subfolders (depth <= 6)
            const vaultFiles = [];
            const walkVault = async (subPath, depth) => {
              if (depth > 6) return;
              const qs = subPath ? `?subPath=${encodeURIComponent(subPath)}` : '';
              const listRes = await remoteHttpRequest(`${baseUrl}/api/vault/list${qs}`, { headers: remoteHeaders, allowSelfSigned });
              if (listRes.statusCode !== 200) return;
              const listData = listRes.json();
              if (!listData) return;
              const files = Array.isArray(listData.files) ? listData.files : [];
              for (const f of files) {
                vaultFiles.push({
                  id: f.id || null,
                  fileName: f.file_name,
                  subPath: subPath || '',
                  size: Number(f.size) || 0,
                  extension: f.extension || ''
                });
              }
              const folders = Array.isArray(listData.folders) ? listData.folders : [];
              for (const folder of folders) {
                if (folder && folder.subPath) {
                  await walkVault(folder.subPath, depth + 1);
                }
              }
            };
            try {
              await walkVault('', 0);
            } catch (_) {}

            const cardSummaries = remoteCards.map(c => ({
              id: c.id,
              title: c.title || '(Tanpa Judul)',
              isKanban: Boolean(c.status),
              status: c.status || '',
              archived: Boolean(c.archived),
              updatedAt: c.updatedAt || c.createdAt || '',
              size: Buffer.byteLength(JSON.stringify(c), 'utf8')
            }));
            const myCardSummaries = remoteMyCards.map(c => ({
              id: c.id,
              title: c.title || '(Tanpa Judul)',
              archived: Boolean(c.archived),
              updatedAt: c.updatedAt || c.createdAt || '',
              size: Buffer.byteLength(JSON.stringify(c), 'utf8')
            }));

            sendJson(res, 200, {
              success: true,
              cards: cardSummaries,
              myCards: myCardSummaries,
              vaultFiles
            });
            return;
          }

          // POST /api/sync/pull
          const selectedCardIds = new Set(Array.isArray(payload.selectedCardIds) ? payload.selectedCardIds.map(String) : []);
          const selectedMyCardIds = new Set(Array.isArray(payload.selectedMyCardIds) ? payload.selectedMyCardIds.map(String) : []);
          const selectedVaultFiles = Array.isArray(payload.selectedVaultFiles) ? payload.selectedVaultFiles : [];

          let syncedCards = 0;
          let syncedMyCards = 0;
          let syncedVaultFiles = 0;
          let syncedImages = 0;
          let totalBytes = 0;
          const failedFiles = [];
          const referencedImages = new Set();

          const collectImages = (card) => {
            if (card && Array.isArray(card.images)) {
              for (const img of card.images) {
                if (typeof img === 'string' && img.trim()) referencedImages.add(img.trim());
              }
            }
          };

          if (selectedCardIds.size > 0) {
            const cardsRes = await remoteHttpRequest(`${baseUrl}/api/cards`, { headers: remoteHeaders, allowSelfSigned });
            if (cardsRes.statusCode !== 200) {
              sendJson(res, 502, { error: `Gagal mengunduh kartu dari server (HTTP ${cardsRes.statusCode}).` });
              return;
            }
            const remoteCards = Array.isArray(cardsRes.json()) ? cardsRes.json() : [];
            const localCards = readJsonFile(dataFile, []);
            const mergedMap = new Map();
            if (Array.isArray(localCards)) {
              for (const lc of localCards) {
                if (lc && lc.id) mergedMap.set(String(lc.id), lc);
              }
            }
            for (const rc of remoteCards) {
              if (rc && rc.id && selectedCardIds.has(String(rc.id))) {
                mergedMap.set(String(rc.id), rc);
                collectImages(rc);
                syncedCards++;
                totalBytes += Buffer.byteLength(JSON.stringify(rc), 'utf8');
              }
            }
            writeJsonFile(dataFile, Array.from(mergedMap.values()));
            broadcastEvent('cards_updated', { by: authUser ? authUser.username : 'sync', count: syncedCards });
          }

          if (selectedMyCardIds.size > 0) {
            const myRes = await remoteHttpRequest(`${baseUrl}/api/my-cards`, { headers: remoteHeaders, allowSelfSigned });
            if (myRes.statusCode === 200 && Array.isArray(myRes.json())) {
              const remoteMyCards = myRes.json();
              const ownerUsername = authUser ? authUser.username : 'local-owner';
              const userFile = getUserBoardFile(ownerUsername);
              const localMyCards = readJsonFile(userFile, []);
              const myMap = new Map();
              if (Array.isArray(localMyCards)) {
                for (const lc of localMyCards) {
                  if (lc && lc.id) myMap.set(String(lc.id), lc);
                }
              }
              for (const rc of remoteMyCards) {
                if (rc && rc.id && selectedMyCardIds.has(String(rc.id))) {
                  myMap.set(String(rc.id), rc);
                  collectImages(rc);
                  syncedMyCards++;
                  totalBytes += Buffer.byteLength(JSON.stringify(rc), 'utf8');
                }
              }
              writeJsonFile(userFile, Array.from(myMap.values()));
              broadcastToUser(ownerUsername, 'my_cards_updated', { count: myMap.size });
            }
          }

          // Download referenced card images into vaultImagesDir
          if (referencedImages.size > 0) {
            if (!fs.existsSync(vaultImagesDir)) {
              fs.mkdirSync(vaultImagesDir, { recursive: true });
            }
            const resolvedImgDir = fs.realpathSync(vaultImagesDir);
            const imgPrefix = resolvedImgDir.endsWith(path.sep) ? resolvedImgDir : resolvedImgDir + path.sep;
            for (const rawImg of referencedImages) {
              const safeImg = path.basename(rawImg).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
              const ext = path.extname(safeImg).toLowerCase();
              if (!safeImg || !ALLOWED_IMAGE_EXTENSIONS.has(ext)) continue;
              const destImg = path.resolve(resolvedImgDir, safeImg);
              if (!destImg.startsWith(imgPrefix)) continue;
              if (fs.existsSync(destImg)) continue;
              try {
                const imgRes = await remoteHttpRequest(`${baseUrl}/api/vault/image?name=${encodeURIComponent(safeImg)}`, {
                  headers: remoteHeaders,
                  allowSelfSigned
                });
                if (imgRes.statusCode === 200 && imgRes.buffer && imgRes.buffer.length > 0) {
                  const tmpImg = destImg + '.tmp';
                  fs.writeFileSync(tmpImg, imgRes.buffer);
                  fs.renameSync(tmpImg, destImg);
                  syncedImages++;
                  totalBytes += imgRes.buffer.length;
                }
              } catch (_) {}
            }
          }

          // Download selected Vault documents into local defaultVaultDir + reindex
          if (selectedVaultFiles.length > 0) {
            if (!fs.existsSync(defaultVaultDir)) {
              fs.mkdirSync(defaultVaultDir, { recursive: true });
            }
            const resolvedVault = fs.realpathSync(defaultVaultDir);
            const existingFolder = folderManager.listFolders().find(f => {
              try {
                return path.resolve(f.path).toLowerCase() === resolvedVault.toLowerCase();
              } catch {
                return false;
              }
            });
            const targetFolder = existingFolder || await folderManager.addFolder(resolvedVault, { name: 'WeKeepIt Vault (Server)' });
            const vaultPrefix = resolvedVault.endsWith(path.sep) ? resolvedVault : resolvedVault + path.sep;

            for (const vf of selectedVaultFiles) {
              if (!vf || !vf.id || !vf.fileName) {
                failedFiles.push({ fileName: (vf && vf.fileName) || 'unknown', reason: 'ID dokumen tidak tersedia di server' });
                continue;
              }
              const safeName = path.basename(String(vf.fileName)).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
              const ext = path.extname(safeName).toLowerCase();
              if (!safeName || !ALLOWED_DOC_EXTENSIONS.has(ext)) {
                failedFiles.push({ fileName: safeName || 'unknown', reason: 'Ekstensi berkas tidak didukung' });
                continue;
              }

              let targetDir = resolvedVault;
              if (typeof vf.subPath === 'string' && vf.subPath.trim()) {
                const relParts = vf.subPath.split(/[/\\]+/).map(s => s.trim()).filter(Boolean);
                let invalidSeg = false;
                for (const seg of relParts) {
                  if (seg === '.' || seg === '..' || /[<>:"/\\|?*\x00-\x1f]/.test(seg)) {
                    invalidSeg = true;
                    break;
                  }
                }
                if (invalidSeg) {
                  failedFiles.push({ fileName: safeName, reason: 'Subfolder tidak valid' });
                  continue;
                }
                targetDir = path.resolve(resolvedVault, ...relParts);
                if (targetDir !== resolvedVault && !targetDir.startsWith(vaultPrefix)) {
                  failedFiles.push({ fileName: safeName, reason: 'Path subfolder di luar Vault' });
                  continue;
                }
                if (!fs.existsSync(targetDir)) {
                  fs.mkdirSync(targetDir, { recursive: true });
                }
              }

              const destPath = path.resolve(targetDir, safeName);
              if (!destPath.startsWith(vaultPrefix)) {
                failedFiles.push({ fileName: safeName, reason: 'Path berkas di luar Vault' });
                continue;
              }

              try {
                const dlRes = await remoteHttpRequest(`${baseUrl}/api/vault/download?id=${encodeURIComponent(vf.id)}`, {
                  headers: remoteHeaders,
                  allowSelfSigned,
                  timeoutMs: 60000
                });
                if (dlRes.statusCode !== 200 || !dlRes.buffer) {
                  failedFiles.push({ fileName: safeName, reason: `HTTP ${dlRes.statusCode}` });
                  continue;
                }
                const tmpPath = destPath + '.tmp';
                fs.writeFileSync(tmpPath, dlRes.buffer);
                fs.renameSync(tmpPath, destPath);
                syncedVaultFiles++;
                totalBytes += dlRes.buffer.length;
              } catch (dlErr) {
                failedFiles.push({ fileName: safeName, reason: dlErr.message });
              }
            }

            await documentIndexer.reindexFolder(targetFolder.id);
            broadcastEvent('vault_updated', { by: authUser ? authUser.username : 'sync', count: syncedVaultFiles });
          }

          sendJson(res, 200, {
            success: true,
            syncedCards,
            syncedMyCards,
            syncedVaultFiles,
            syncedImages,
            totalBytes,
            failedFiles
          });
          return;
        } catch (err) {
          sendJson(res, err.statusCode || 400, { error: err.message });
          return;
        }
      }
    }

    // --- Static File Serving (SEC-01: Prevent Path Traversal) ---
    const safeBase = path.resolve(baseDir);
    let requestedPath = pathname === '/' ? '/index.html' : pathname;
    try {
      requestedPath = decodeURIComponent(requestedPath);
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('400 Bad Request');
      return;
    }

    const cleanRelative = requestedPath.replace(/^(\/|\\)+/, '');
    const filePath = path.resolve(safeBase, cleanRelative);

    // Containment check: must stay within safeBase
    if (!filePath.startsWith(safeBase + path.sep) && filePath !== safeBase) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('403 Forbidden: Akses di luar direktori ditolak');
      return;
    }
    
    fs.stat(filePath, (err, stats) => {
      let finalPath = filePath;
      if (err || !stats.isFile()) {
        finalPath = path.join(safeBase, 'index.html');
      }

      const ext = path.extname(finalPath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';

      fs.readFile(finalPath, (readErr, content) => {
        if (readErr) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('404 Not Found');
        } else {
          res.writeHead(200, { 'Content-Type': contentType });
          res.end(content);
        }
      });
    });
  };

  const sslPfxPath = options.sslPfxPath || process.env.SSL_PFX_PATH || '';
  const sslKeyPath = options.sslKeyPath || process.env.SSL_KEY_PATH || '';
  const sslCertPath = options.sslCertPath || process.env.SSL_CERT_PATH || '';
  const sslPassphrase = options.sslPassphrase || process.env.SSL_PASSPHRASE || '';

  let isHttps = false;
  let server;
  if (sslPfxPath) {
    server = https.createServer({
      pfx: fs.readFileSync(sslPfxPath),
      passphrase: sslPassphrase
    }, requestHandler);
    isHttps = true;
  } else if (sslKeyPath && sslCertPath) {
    server = https.createServer({
      key: fs.readFileSync(sslKeyPath),
      cert: fs.readFileSync(sslCertPath),
      ...(sslPassphrase ? { passphrase: sslPassphrase } : {})
    }, requestHandler);
    isHttps = true;
  } else {
    server = http.createServer(requestHandler);
  }

  // Wrap server.listen to strictly enforce loopback binding unless ALLOW_REMOTE_HOST=true
  const originalListen = server.listen.bind(server);

  function sanitizeListenHost(candidate) {
    if (process.env.ALLOW_REMOTE_HOST === 'true') {
      return resolveLoopbackHost(candidate);
    }
    if (!isLoopbackHost(candidate)) {
      console.warn(`[Security] Host '${candidate}' bukan loopback. Mengabaikan secara aman dan menggunakan fallback loopback '127.0.0.1'.`);
      return '127.0.0.1';
    }
    return resolveLoopbackHost(candidate);
  }

  server.listen = function (...args) {
    // Support options object signature: server.listen(options[, callback])
    if (args[0] && typeof args[0] === 'object') {
      const opts = { ...args[0] };
      opts.host = opts.host ? sanitizeListenHost(opts.host) : HOST;
      return originalListen(opts, args[1]);
    }

    // Positional signature: server.listen(port[, host[, backlog]][, callback])
    const port = args[0] !== undefined ? args[0] : PORT;
    let host = HOST;
    let callback;

    if (typeof args[1] === 'string') {
      host = sanitizeListenHost(args[1]);
      callback = typeof args[2] === 'function' ? args[2] : (typeof args[3] === 'function' ? args[3] : undefined);
    } else if (typeof args[1] === 'function') {
      callback = args[1];
    } else if (typeof args[2] === 'function') {
      callback = args[2];
    }

    return originalListen(port, host, callback);
  };

  const originalClose = server.close.bind(server);
  let closePromise = null;
  let isClosed = false;
  let lastCloseError = null;

  function close(callback) {
    if (isClosed) {
      if (lastCloseError) {
        if (typeof callback === 'function') {
          process.nextTick(() => callback(lastCloseError));
        }
        return Promise.reject(lastCloseError);
      }
      if (typeof callback === 'function') {
        process.nextTick(() => callback(null));
      }
      return Promise.resolve();
    }

    if (closePromise) {
      if (typeof callback === 'function') {
        closePromise.then(
          () => callback(null),
          (err) => callback(err)
        );
      }
      return closePromise;
    }

    closePromise = new Promise((resolve, reject) => {
      // Close any active SSE streams immediately so server.close() never hangs
      for (const clientRes of sseClients.keys()) {
        try {
          clientRes.end();
        } catch {}
      }
      sseClients.clear();

      const closeHttpServer = (done) => {
        if (server.listening) {
          originalClose((err) => {
            if (err) return done(err);
            done(null);
          });
        } else {
          done(null);
        }
      };

      closeHttpServer((serverErr) => {
        const shutdownErrors = [];
        if (serverErr) {
          shutdownErrors.push(serverErr);
        }

        // 2. File-system watchers dihentikan (tetap dijalankan meski serverErr terjadi)
        try {
          if (folderManager && typeof folderManager.stopAllWatchers === 'function') {
            folderManager.stopAllWatchers();
          }
        } catch (watcherErr) {
          shutdownErrors.push(watcherErr);
        }

        // 3. Database ditutup (tetap dijalankan meski watcherErr terjadi)
        try {
          if (db && typeof db.close === 'function') {
            db.close();
          }
        } catch (dbErr) {
          shutdownErrors.push(dbErr);
        }

        isClosed = true;

        if (shutdownErrors.length > 0) {
          const combinedError = shutdownErrors.length === 1
            ? shutdownErrors[0]
            : (typeof AggregateError === 'function'
                ? new AggregateError(shutdownErrors, `Shutdown encountered ${shutdownErrors.length} errors: ${shutdownErrors.map(e => e.message || String(e)).join('; ')}`)
                : Object.assign(new Error(`Shutdown errors: ${shutdownErrors.map(e => e.message || String(e)).join('; ')}`), { errors: shutdownErrors }));

          lastCloseError = combinedError;
          if (typeof callback === 'function') {
            callback(combinedError);
          }
          return reject(combinedError);
        }

        if (typeof callback === 'function') {
          callback(null);
        }
        resolve();
      });
    });

    return closePromise;
  }

  server.close = function (callback) {
    close(callback);
    return server;
  };

  if (options.autoWatch) {
    initWatchers();
  }

  return {
    server,
    db,
    folderManager,
    documentIndexer,
    searchEngine,
    metaEngine,
    authManager,
    initWatchers,
    close,
    get isClosed() { return isClosed; }
  };
}

let defaultApp = null;
function getDefaultApp() {
  if (!defaultApp || defaultApp.isClosed) {
    defaultApp = createServerApp({
      autoWatch: false // Never start background watchers on passive module access
    });
  }
  return defaultApp;
}

if (require.main === module) {
  const app = getDefaultApp();
  app.initWatchers();
  app.server.listen(PORT, HOST, () => {
    const actualPort = app.server.address() ? app.server.address().port : PORT;
    const proto = (process.env.SSL_PFX_PATH || (process.env.SSL_KEY_PATH && process.env.SSL_CERT_PATH)) ? 'https' : 'http';
    console.log(`WeKeepIt V2 running at: ${proto}://${HOST}:${actualPort}`);
    if (process.send) {
      process.send({ event: 'listening', port: actualPort, host: HOST, protocol: proto, address: app.server.address() });
    }
  });

  const cleanup = () => {
    try {
      app.close();
    } catch (e) {}
  };
  process.on('SIGTERM', cleanup);
  process.on('SIGINT', cleanup);
}

module.exports = {
  createServerApp,
  PORT,
  HOST,
  isLoopbackHost,
  resolveLoopbackHost,
  validateLoopbackHost,
  get server() {
    return getDefaultApp().server;
  },
  get db() {
    return getDefaultApp().db;
  },
  get folderManager() {
    return getDefaultApp().folderManager;
  },
  get documentIndexer() {
    return getDefaultApp().documentIndexer;
  },
  get searchEngine() {
    return getDefaultApp().searchEngine;
  },
  get authManager() {
    return getDefaultApp().authManager;
  },
  AuthManager,
  ROLES,
  PERMISSIONS,
  initWatchers: () => {
    return getDefaultApp().initWatchers();
  },
  close: (cb) => {
    if (defaultApp) {
      const p = defaultApp.close(cb);
      defaultApp = null;
      return p;
    }
    if (cb) cb();
    return Promise.resolve();
  }
};
