const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

const { createServerApp } = require('../server.js');
const { AuthManager, ROLES } = require('../auth.js');

async function reqJson(baseUrl, pathname, opts = {}) {
  const res = await fetch(baseUrl + pathname, opts);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}

test('MCP Streamable HTTP (/mcp) Integration & RBAC Suite', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wekeepit-mcp-'));
  const dataFile = path.join(tmpDir, 'cards.json');
  const schemaFile = path.join(tmpDir, 'schema.json');
  const dbPath = path.join(tmpDir, 'index.db');
  const usersFile = path.join(tmpDir, 'users.json');
  const sessionsFile = path.join(tmpDir, 'sessions.json');

  fs.writeFileSync(dataFile, JSON.stringify([
    {
      id: 'card-seed-1',
      title: 'AMS Dev Reference',
      status: null,
      priority: 'High',
      content: 'Port 8081 uses ams_ptr',
      tags: ['ams', 'dev'],
      metadata: {},
      checklist: [],
      attachments: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    }
  ], null, 2));
  fs.writeFileSync(schemaFile, JSON.stringify({ fields: [], tagPalette: {} }));

  const authManager = new AuthManager({ authEnabled: true, usersFile, sessionsFile });
  authManager.createUser({ username: 'editor1', password: 'EditorPass123!', role: ROLES.EDITOR, displayName: 'Editor Satu' });
  authManager.createUser({ username: 'viewer1', password: 'ViewerPass123!', role: ROLES.VIEWER, displayName: 'Viewer Satu' });

  const app = createServerApp({
    dataFile,
    schemaFile,
    dbPath,
    authManager,
    disableBackgroundWatchers: true
  });

  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  t.after(async () => {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const editorLogin = await reqJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'editor1', password: 'EditorPass123!' })
  });
  const editorToken = editorLogin.json.token;

  const viewerLogin = await reqJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'viewer1', password: 'ViewerPass123!' })
  });
  const viewerToken = viewerLogin.json.token;

  await t.test('rejects unauthenticated /mcp requests with 401', async () => {
    const res = await reqJson(baseUrl, '/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' })
    });
    assert.equal(res.status, 401);
  });

  await t.test('supports initialize and tools/list with valid Bearer token', async () => {
    const initRes = await reqJson(baseUrl, '/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${viewerToken}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' })
    });
    assert.equal(initRes.status, 200);
    assert.equal(initRes.json.result.serverInfo.name, 'wekeepit');
    assert.equal(initRes.json.result.serverInfo.version, '2.7.0');

    const listRes = await reqJson(baseUrl, '/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${viewerToken}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    });
    assert.equal(listRes.status, 200);
    const names = listRes.json.result.tools.map(x => x.name);
    assert.ok(names.includes('search_wekeepit'));
    assert.ok(names.includes('create_card'));
    assert.ok(names.includes('update_card'));
  });

  await t.test('Viewer can search/list cards but is blocked from create_card & update_card', async () => {
    const searchRes = await reqJson(baseUrl, '/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${viewerToken}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'search_wekeepit', arguments: { query: '#ams', scope: 'board' } }
      })
    });
    assert.equal(searchRes.status, 200);
    const parsedSearch = JSON.parse(searchRes.json.result.content[0].text);
    assert.equal(parsedSearch.board.count, 1);

    const writeAttempt = await reqJson(baseUrl, '/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${viewerToken}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'create_card', arguments: { title: 'Blocked Note' } }
      })
    });
    assert.equal(writeAttempt.status, 200);
    assert.equal(writeAttempt.json.result.isError, true);
    assert.match(writeAttempt.json.result.content[0].text, /403 Forbidden/);
  });

  await t.test('Editor can create_card and update_card via MCP and persists to dataFile', async () => {
    const createRes = await reqJson(baseUrl, '/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${editorToken}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'create_card',
          arguments: {
            title: 'MCP Created Task',
            board: 'kanban',
            priority: 'Urgent',
            tags: ['mcp', 'ams'],
            checklist: ['Verify endpoint']
          }
        }
      })
    });
    assert.equal(createRes.status, 200);
    assert.ok(!createRes.json.result.isError);
    const created = JSON.parse(createRes.json.result.content[0].text);
    assert.equal(created.card.title, 'MCP Created Task');
    assert.equal(created.card.board, 'kanban');

    const updateRes = await reqJson(baseUrl, '/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${editorToken}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: {
          name: 'update_card',
          arguments: { id: created.card.id, status: 'done', pinned: true }
        }
      })
    });
    assert.equal(updateRes.status, 200);
    const updated = JSON.parse(updateRes.json.result.content[0].text);
    assert.equal(updated.card.status, 'done');
    assert.equal(updated.card.pinned, true);
  });

  await t.test('/api/auth/mcp-config returns ready-to-copy config with user Bearer token', async () => {
    const cfgRes = await reqJson(baseUrl, '/api/auth/mcp-config', {
      headers: { Authorization: `Bearer ${editorToken}` }
    });
    assert.equal(cfgRes.status, 200);
    assert.ok(cfgRes.json.mcpServers.wekeepit.serverUrl.endsWith('/mcp'));
    assert.equal(cfgRes.json.mcpServers.wekeepit.headers.Authorization, `Bearer ${editorToken}`);
  });

  await t.test('/api/auth/antigravity-skill-install returns short one-liner and script endpoint serves installer', async () => {
    const unauthRes = await reqJson(baseUrl, '/api/auth/antigravity-skill-install');
    assert.equal(unauthRes.status, 401);

    const res = await reqJson(baseUrl, '/api/auth/antigravity-skill-install', {
      headers: { Authorization: `Bearer ${editorToken}` }
    });
    assert.equal(res.status, 200);
    assert.ok(res.json.serverUrl.endsWith('/mcp'));
    assert.match(res.json.installCommand, /antigravity-skill-script/);
    assert.ok(res.json.installCommand.length < 400);

    const scriptRes = await fetch(`${baseUrl}/api/auth/antigravity-skill-script`, {
      headers: { Authorization: `Bearer ${editorToken}` }
    });
    assert.equal(scriptRes.status, 200);
    const scriptText = await scriptRes.text();
    assert.match(scriptText, /wekeepit\.ps1/);
    assert.match(scriptText, /SKILL\.md/);
    assert.match(scriptText, /FromBase64String/);
  });
});
