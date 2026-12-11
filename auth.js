const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_USERS_FILE = path.join(__dirname, 'users.json');
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

const ROLES = {
  ADMIN: 'admin',
  LEAD: 'lead',
  EDITOR: 'editor',
  VIEWER: 'viewer'
};

const TAB_KEYS = ['board', 'myboard', 'kanban', 'documents', 'search', 'wedocit', 'werecordit'];
const DEFAULT_PROJECTS = ['General', 'AMS', 'WATCH', 'RMIS', 'CIMS', 'WIC'];

const ROLE_TABS = {
  [ROLES.ADMIN]: [...TAB_KEYS],
  [ROLES.LEAD]: [...TAB_KEYS],
  [ROLES.EDITOR]: ['board', 'myboard', 'kanban', 'documents', 'search'],
  [ROLES.VIEWER]: ['board', 'kanban', 'documents', 'search']
};

const PERMISSIONS = {
  READ: 'read',
  WRITE_CARDS: 'write_cards',
  WRITE_SCHEMA: 'write_schema',
  MANAGE_FOLDERS: 'manage_folders',
  MANAGE_INDEXER: 'manage_indexer',
  OPEN_FILES: 'open_files',
  ACCESS_STUDIO_TABS: 'access_studio_tabs',
  MANAGE_USERS: 'manage_users'
};

const ROLE_PERMISSIONS = {
  [ROLES.ADMIN]: [
    PERMISSIONS.READ,
    PERMISSIONS.WRITE_CARDS,
    PERMISSIONS.WRITE_SCHEMA,
    PERMISSIONS.MANAGE_FOLDERS,
    PERMISSIONS.MANAGE_INDEXER,
    PERMISSIONS.OPEN_FILES,
    PERMISSIONS.ACCESS_STUDIO_TABS,
    PERMISSIONS.MANAGE_USERS
  ],
  [ROLES.LEAD]: [
    PERMISSIONS.READ,
    PERMISSIONS.WRITE_CARDS,
    PERMISSIONS.OPEN_FILES,
    PERMISSIONS.ACCESS_STUDIO_TABS
  ],
  [ROLES.EDITOR]: [
    PERMISSIONS.READ,
    PERMISSIONS.WRITE_CARDS
  ],
  [ROLES.VIEWER]: [
    PERMISSIONS.READ
  ]
};

class AuthManager {
  constructor(options = {}) {
    this.usersFile = options.usersFile || process.env.USERS_FILE_PATH || DEFAULT_USERS_FILE;
    this.sessionsFile = options.sessionsFile
      || process.env.SESSIONS_FILE_PATH
      || path.join(path.dirname(path.resolve(this.usersFile)), 'sessions.json');
    this.authEnabled = options.authEnabled !== undefined
      ? Boolean(options.authEnabled)
      : (process.env.AUTH_ENABLED === 'true' || process.env.AUTH_ENABLED === '1');
    this.sessions = new Map(); // token -> { username, role, displayName, statusText, expiresAt }
    this.ensureUsersStore();
    this.loadSessions();
  }

  loadSessions() {
    try {
      if (!fs.existsSync(this.sessionsFile)) return;
      const raw = fs.readFileSync(this.sessionsFile, 'utf-8');
      if (!raw || !raw.trim()) return;
      const parsed = JSON.parse(raw);
      const now = Date.now();
      if (Array.isArray(parsed)) {
        for (const s of parsed) {
          if (s && s.token && s.expiresAt > now) {
            this.sessions.set(s.token, s);
          }
        }
      }
    } catch (err) {
      console.warn('[AuthManager] Gagal memuat sesi tersimpan:', err.message);
    }
  }

  persistSessions() {
    try {
      const now = Date.now();
      const active = [];
      for (const [token, s] of this.sessions.entries()) {
        if (s && s.expiresAt > now) {
          active.push({ ...s, token });
        } else {
          this.sessions.delete(token);
        }
      }
      const resolved = path.resolve(this.sessionsFile);
      const dir = path.dirname(resolved);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const tmp = resolved + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(active, null, 2), 'utf-8');
      fs.renameSync(tmp, resolved);
    } catch (err) {
      console.warn('[AuthManager] Gagal menyimpan sesi:', err.message);
    }
  }

  isAuthEnabled() {
    return this.authEnabled;
  }

  setAuthEnabled(enabled) {
    this.authEnabled = Boolean(enabled);
  }

  hashPassword(password) {
    if (!password || typeof password !== 'string') {
      throw new Error('Password harus berupa string non-kosong.');
    }
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.pbkdf2Sync(password, salt, 100000, 64, 'sha512').toString('hex');
    return `${salt}:${hash}`;
  }

  verifyPassword(password, storedHash) {
    if (!password || !storedHash || typeof storedHash !== 'string') return false;
    const parts = storedHash.split(':');
    if (parts.length !== 2) return false;
    const [salt, expectedHash] = parts;
    const actualHash = crypto.pbkdf2Sync(password, salt, 100000, 64, 'sha512').toString('hex');
    try {
      return crypto.timingSafeEqual(Buffer.from(actualHash, 'utf8'), Buffer.from(expectedHash, 'utf8'));
    } catch {
      return false;
    }
  }

  ensureUsersStore() {
    try {
      if (!fs.existsSync(this.usersFile)) {
        const defaultUsers = [
          {
            username: 'admin',
            passwordHash: this.hashPassword('admin123'),
            role: ROLES.ADMIN,
            displayName: 'Administrator',
            createdAt: new Date().toISOString()
          }
        ];
        this._atomicWriteUsers(defaultUsers);
      }
    } catch (err) {
      console.warn('[AuthManager] Gagal inisialisasi berkas pengguna:', err.message);
    }
  }

  loadUsers() {
    // Try primary, then .bak if primary is corrupt
    const candidates = [this.usersFile, this.usersFile + '.bak'];
    for (const candidate of candidates) {
      try {
        if (!fs.existsSync(candidate)) continue;
        const raw = fs.readFileSync(candidate, 'utf-8');
        if (!raw || !raw.trim()) continue;
        const parsed = JSON.parse(raw);
        if (candidate !== this.usersFile) {
          console.warn('[AuthManager][RECOVERY] File pengguna utama corrupt, dipulihkan dari .bak');
        }
        return parsed;
      } catch (err) {
        console.error('[AuthManager] Gagal membaca berkas pengguna:', err.message);
      }
    }
    return [];
  }

  /**
   * Atomic write for users.json — write to .tmp then rename (POSIX atomic).
   * Keeps previous file as .bak for recovery.
   */
  _atomicWriteUsers(users) {
    const resolved = path.resolve(this.usersFile);
    const dir = path.dirname(resolved);
    const tmpPath = resolved + '.tmp';
    const bakPath = resolved + '.bak';

    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    fs.writeFileSync(tmpPath, JSON.stringify(users, null, 2), 'utf-8');

    try {
      if (fs.existsSync(resolved)) {
        fs.renameSync(resolved, bakPath);
      }
    } catch (bakErr) {
      console.warn('[AuthManager][WARN] Tidak bisa buat backup pengguna:', bakErr.message);
    }

    fs.renameSync(tmpPath, resolved);
    return true;
  }

  saveUsers(users) {
    try {
      return this._atomicWriteUsers(users);
    } catch (err) {
      console.error('[AuthManager] Gagal menyimpan berkas pengguna:', err.message);
      return false;
    }
  }

  normalizeAllowedTabs(tabs) {
    if (!Array.isArray(tabs)) return null;
    const cleaned = [...new Set(tabs.map(t => String(t).trim()).filter(t => TAB_KEYS.includes(t)))];
    return cleaned;
  }

  resolveAllowedTabs(user) {
    if (!user) return [...(ROLE_TABS[ROLES.VIEWER] || [])];
    if (Array.isArray(user.allowedTabs)) {
      return this.normalizeAllowedTabs(user.allowedTabs);
    }
    return [...(ROLE_TABS[user.role] || ROLE_TABS[ROLES.VIEWER] || [])];
  }

  normalizeProjects(projects) {
    if (projects === null) return null;
    if (!Array.isArray(projects)) return null;
    const cleaned = [...new Set(projects.map(p => String(p || '').trim()).filter(Boolean))];
    if (cleaned.includes('*')) return ['*'];
    return cleaned.length > 0 ? cleaned : ['General'];
  }

  resolveProjects(user) {
    if (!user || user.role === ROLES.ADMIN) return ['*'];
    if (Array.isArray(user.projects) && user.projects.length > 0) {
      return this.normalizeProjects(user.projects);
    }
    // Safe default for existing users without explicit project restrictions
    return ['*'];
  }

  canAccessProject(user, cardProject) {
    if (!this.authEnabled || !user || user.role === ROLES.ADMIN) return true;
    const allowed = this.resolveProjects(user);
    if (allowed.includes('*')) return true;
    const target = String(cardProject || '').trim();
    if (!target || target.toLowerCase() === 'general') return true;
    return allowed.some(p => p.toLowerCase() === target.toLowerCase());
  }

  listUsers() {
    return this.loadUsers().map(u => ({
      username: u.username,
      role: u.role,
      displayName: u.displayName || u.username,
      statusText: u.statusText || '',
      allowedTabs: this.resolveAllowedTabs(u),
      hasCustomTabs: Array.isArray(u.allowedTabs),
      projects: this.resolveProjects(u),
      hasCustomProjects: Array.isArray(u.projects) && !u.projects.includes('*'),
      createdAt: u.createdAt
    }));
  }

  getUser(username) {
    if (!username) return null;
    const clean = String(username).trim().toLowerCase();
    const users = this.loadUsers();
    return users.find(u => u.username.toLowerCase() === clean) || null;
  }

  createUser({ username, password, role = ROLES.VIEWER, displayName, allowedTabs, projects }) {
    if (!username || typeof username !== 'string' || username.trim().length < 3) {
      throw new Error('Username minimal 3 karakter alfanumerik.');
    }
    const cleanUser = username.trim().toLowerCase();
    if (!/^[a-z0-9_-]+$/.test(cleanUser)) {
      throw new Error('Username hanya boleh berisi huruf kecil, angka, tanda strip, atau garis bawah.');
    }
    if (!password || typeof password !== 'string' || password.length < 6) {
      throw new Error('Password minimal 6 karakter.');
    }
    const validRoles = [ROLES.ADMIN, ROLES.LEAD, ROLES.EDITOR, ROLES.VIEWER];
    if (!validRoles.includes(role)) {
      throw new Error(`Role tidak valid. Pilihan: ${validRoles.join(', ')}`);
    }

    const users = this.loadUsers();
    if (users.some(u => u.username.toLowerCase() === cleanUser)) {
      throw new Error(`Pengguna dengan username '${cleanUser}' sudah terdaftar.`);
    }

    const normalizedTabs = this.normalizeAllowedTabs(allowedTabs);
    const normalizedProjects = this.normalizeProjects(projects);
    const newUser = {
      username: cleanUser,
      passwordHash: this.hashPassword(password),
      role,
      displayName: displayName ? String(displayName).trim() : cleanUser,
      ...(normalizedTabs ? { allowedTabs: normalizedTabs } : {}),
      ...(normalizedProjects ? { projects: normalizedProjects } : {}),
      createdAt: new Date().toISOString()
    };

    users.push(newUser);
    this.saveUsers(users);
    return {
      username: newUser.username,
      role: newUser.role,
      displayName: newUser.displayName,
      allowedTabs: this.resolveAllowedTabs(newUser),
      hasCustomTabs: Array.isArray(newUser.allowedTabs),
      projects: this.resolveProjects(newUser),
      hasCustomProjects: Array.isArray(newUser.projects) && !newUser.projects.includes('*'),
      createdAt: newUser.createdAt
    };
  }

  updateUser(username, updates = {}) {
    const cleanUser = String(username).trim().toLowerCase();
    const users = this.loadUsers();
    const idx = users.findIndex(u => u.username.toLowerCase() === cleanUser);
    if (idx === -1) {
      throw new Error(`Pengguna '${cleanUser}' tidak ditemukan.`);
    }

    const user = users[idx];
    if (updates.password) {
      if (typeof updates.password !== 'string' || updates.password.length < 6) {
        throw new Error('Password baru minimal 6 karakter.');
      }
      user.passwordHash = this.hashPassword(updates.password);
    }

    if (updates.role) {
      const validRoles = [ROLES.ADMIN, ROLES.LEAD, ROLES.EDITOR, ROLES.VIEWER];
      if (!validRoles.includes(updates.role)) {
        throw new Error(`Role tidak valid. Pilihan: ${validRoles.join(', ')}`);
      }
      if (user.role === ROLES.ADMIN && updates.role !== ROLES.ADMIN) {
        const otherAdmins = users.filter(u => u.username.toLowerCase() !== cleanUser && u.role === ROLES.ADMIN);
        if (otherAdmins.length === 0) {
          throw new Error('Tidak dapat menurunkan peran satu-satunya akun Admin yang tersisa.');
        }
      }
      user.role = updates.role;
    }

    if (updates.allowedTabs !== undefined) {
      if (updates.allowedTabs === null) {
        delete user.allowedTabs;
      } else {
        const normalizedTabs = this.normalizeAllowedTabs(updates.allowedTabs);
        if (normalizedTabs) user.allowedTabs = normalizedTabs;
      }
    }

    if (updates.projects !== undefined) {
      if (updates.projects === null) {
        delete user.projects;
      } else {
        const normalizedProjects = this.normalizeProjects(updates.projects);
        if (normalizedProjects) user.projects = normalizedProjects;
      }
    }

    if (updates.displayName !== undefined) {
      user.displayName = String(updates.displayName).trim() || user.username;
    }

    this.saveUsers(users);

    // Sync active sessions (or revoke if password was reset by Admin)
    const resolvedTabs = this.resolveAllowedTabs(user);
    const resolvedProjects = this.resolveProjects(user);
    for (const [token, session] of this.sessions.entries()) {
      if (session.username.toLowerCase() === cleanUser) {
        if (updates.password) {
          this.sessions.delete(token);
        } else {
          session.role = user.role;
          session.displayName = user.displayName;
          session.allowedTabs = resolvedTabs;
          session.projects = resolvedProjects;
        }
      }
    }
    this.persistSessions();

    return {
      username: user.username,
      role: user.role,
      displayName: user.displayName,
      statusText: user.statusText || '',
      allowedTabs: resolvedTabs,
      hasCustomTabs: Array.isArray(user.allowedTabs),
      projects: resolvedProjects,
      hasCustomProjects: Array.isArray(user.projects) && !user.projects.includes('*'),
      createdAt: user.createdAt
    };
  }

  updateOwnProfile(username, { displayName, statusText, currentPassword, newPassword } = {}) {
    const cleanUser = String(username || '').trim().toLowerCase();
    const users = this.loadUsers();
    const idx = users.findIndex(u => u.username.toLowerCase() === cleanUser);
    if (idx === -1) {
      throw new Error(`Pengguna '${cleanUser}' tidak ditemukan.`);
    }

    const user = users[idx];

    if (newPassword !== undefined && newPassword !== '') {
      if (!currentPassword || !this.verifyPassword(currentPassword, user.passwordHash)) {
        throw new Error('Password lama tidak sesuai.');
      }
      if (typeof newPassword !== 'string' || newPassword.length < 6) {
        throw new Error('Password baru minimal 6 karakter.');
      }
      user.passwordHash = this.hashPassword(newPassword);
    }

    if (displayName !== undefined) {
      user.displayName = String(displayName).trim().slice(0, 60) || user.username;
    }

    if (statusText !== undefined) {
      user.statusText = String(statusText).trim().slice(0, 60);
    }

    this.saveUsers(users);

    // Sync active in-memory sessions for this user
    for (const session of this.sessions.values()) {
      if (session.username.toLowerCase() === cleanUser) {
        session.displayName = user.displayName;
        session.statusText = user.statusText || '';
      }
    }
    this.persistSessions();

    return {
      username: user.username,
      role: user.role,
      displayName: user.displayName,
      statusText: user.statusText || ''
    };
  }

  deleteUser(username, currentAdminUsername) {
    const cleanUser = String(username).trim().toLowerCase();
    if (currentAdminUsername && cleanUser === String(currentAdminUsername).trim().toLowerCase()) {
      throw new Error('Tidak dapat menghapus akun admin Anda sendiri.');
    }

    const users = this.loadUsers();
    const filtered = users.filter(u => u.username.toLowerCase() !== cleanUser);
    if (filtered.length === users.length) {
      throw new Error(`Pengguna '${cleanUser}' tidak ditemukan.`);
    }

    // Pastikan setidaknya masih ada 1 akun admin
    const remainingAdmins = filtered.filter(u => u.role === ROLES.ADMIN);
    if (remainingAdmins.length === 0) {
      throw new Error('Tidak dapat menghapus admin terakhir. Sistem harus memiliki minimal 1 Administrator.');
    }

    this.saveUsers(filtered);
    for (const [token, session] of this.sessions.entries()) {
      if (session.username.toLowerCase() === cleanUser) {
        this.sessions.delete(token);
      }
    }
    this.persistSessions();
    return true;
  }

  login(username, password) {
    const user = this.getUser(username);
    if (!user) {
      return { success: false, error: 'Username atau password tidak sesuai.' };
    }

    if (!this.verifyPassword(password, user.passwordHash)) {
      return { success: false, error: 'Username atau password tidak sesuai.' };
    }

    const token = crypto.randomBytes(32).toString('hex');
    const allowedTabs = this.resolveAllowedTabs(user);
    const projects = this.resolveProjects(user);
    const session = {
      token,
      username: user.username,
      role: user.role,
      displayName: user.displayName || user.username,
      statusText: user.statusText || '',
      allowedTabs,
      projects,
      expiresAt: Date.now() + SESSION_TTL_MS
    };

    this.sessions.set(token, session);
    this.persistSessions();

    return {
      success: true,
      token,
      user: {
        username: user.username,
        role: user.role,
        displayName: user.displayName || user.username,
        statusText: user.statusText || '',
        allowedTabs,
        projects
      }
    };
  }

  logout(token) {
    if (token && this.sessions.has(token)) {
      this.sessions.delete(token);
      this.persistSessions();
      return true;
    }
    return false;
  }

  extractToken(req) {
    // 1. Authorization header: "Bearer <token>"
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      return authHeader.substring(7).trim();
    }

    // 2. Cookie header: "token=<token>"
    const cookieHeader = req.headers.cookie;
    if (cookieHeader) {
      const match = cookieHeader.match(/(?:^|;\s*)wekeepit_token=([^;]+)/);
      if (match) {
        return decodeURIComponent(match[1].trim());
      }
      const legacyMatch = cookieHeader.match(/(?:^|;\s*)token=([^;]+)/);
      if (legacyMatch) {
        return decodeURIComponent(legacyMatch[1].trim());
      }
    }

    return null;
  }

  getOrCreateMcpToken(username) {
    if (!username) return null;
    const cleanUser = String(username).trim().toLowerCase();
    const users = this.loadUsers();
    const idx = users.findIndex(u => u.username.toLowerCase() === cleanUser);
    if (idx === -1) return null;
    if (users[idx].mcpToken && typeof users[idx].mcpToken === 'string') {
      return users[idx].mcpToken;
    }
    const token = 'wkp_' + crypto.randomBytes(32).toString('hex');
    users[idx].mcpToken = token;
    this.saveUsers(users);
    return token;
  }

  rotateMcpToken(username) {
    if (!username) return null;
    const cleanUser = String(username).trim().toLowerCase();
    const users = this.loadUsers();
    const idx = users.findIndex(u => u.username.toLowerCase() === cleanUser);
    if (idx === -1) throw new Error(`Pengguna '${cleanUser}' tidak ditemukan.`);
    const token = 'wkp_' + crypto.randomBytes(32).toString('hex');
    users[idx].mcpToken = token;
    this.saveUsers(users);
    return token;
  }

  authenticateRequest(req) {
    // Desktop / Local Mode: bypass authentication if auth is disabled
    if (!this.authEnabled) {
      return {
        username: 'local-owner',
        role: ROLES.ADMIN,
        displayName: 'Local Owner',
        allowedTabs: [...TAB_KEYS],
        projects: ['*'],
        authEnabled: false
      };
    }

    const token = this.extractToken(req);
    if (!token) return null;

    const session = this.sessions.get(token);
    if (!session) {
      if (token.startsWith('wkp_')) {
        const users = this.loadUsers();
        const mcpUser = users.find(u => u.mcpToken && u.mcpToken === token);
        if (mcpUser) {
          return {
            username: mcpUser.username,
            role: mcpUser.role,
            displayName: mcpUser.displayName || mcpUser.username,
            allowedTabs: this.resolveAllowedTabs(mcpUser),
            projects: this.resolveProjects(mcpUser),
            authEnabled: true,
            isMcpToken: true
          };
        }
      }
      return null;
    }

    if (Date.now() > session.expiresAt) {
      this.sessions.delete(token);
      return null;
    }

    const userRecord = this.getUser(session.username);
    const allowedTabs = Array.isArray(session.allowedTabs)
      ? session.allowedTabs
      : this.resolveAllowedTabs(userRecord || { role: session.role });
    const projects = Array.isArray(session.projects)
      ? session.projects
      : this.resolveProjects(userRecord || { role: session.role });

    return {
      username: session.username,
      role: session.role,
      displayName: session.displayName,
      allowedTabs,
      projects,
      authEnabled: true
    };
  }

  hasPermission(role, permission) {
    const permissions = ROLE_PERMISSIONS[role] || [];
    return permissions.includes(permission);
  }

  can(user, permission) {
    if (!this.authEnabled) return true; // Full access on desktop
    if (!user || !user.role) return false;
    return this.hasPermission(user.role, permission);
  }
}

module.exports = {
  AuthManager,
  ROLES,
  TAB_KEYS,
  ROLE_TABS,
  DEFAULT_PROJECTS,
  PERMISSIONS,
  ROLE_PERMISSIONS
};
