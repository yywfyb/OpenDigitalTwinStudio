// 权限管理与多租户 v1（本机、无外部 IdP）
// - 账号库：data/auth/db.json（JSON 单文件 + 原子写；密码只存 scrypt 哈希）
// - 会话：HttpOnly + SameSite=Strict Cookie（dt_studio_sid），服务端仅存令牌 SHA-256
// - RBAC：superadmin / admin / editor / viewer；所有 /api/* 服务端强制校验
// - 多租户：tenant 默认 'default'；其他租户的数据按租户子目录隔离（由各模块解析）
// - MCP：data/auth/mcp-service.key 自动生成（绑定 default 租户、editor 角色）；管理员可另建 apiToken 绑定任意租户
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const COOKIE_NAME = 'dt_studio_sid';
export const DEFAULT_TENANT = 'default';
const SESSION_TTL_MS = 7 * 24 * 3600 * 1000;
const PASSWORD_MIN = 8;
const MAX_TENANTS = 32;
const MAX_USERS = 500;
const MAX_TOKENS = 200;
const STUDIO_ORIGINS = new Set(['http://127.0.0.1:5190', 'http://localhost:5190']);
const ROLE_RANK = { viewer: 1, editor: 2, admin: 3, superadmin: 4 };
const ASSIGNABLE_ROLES = new Set(['viewer', 'editor', 'admin', 'superadmin']);
const TENANT_ROLES = new Set(['viewer', 'editor', 'admin']);
export const PERMISSIONS = {
  viewer: { canRead: true, canEdit: false, canPublish: false, canManageAi: false, canManage: false, canSwitchTenant: false },
  editor: { canRead: true, canEdit: true, canPublish: true, canManageAi: false, canManage: false, canSwitchTenant: false },
  admin: { canRead: true, canEdit: true, canPublish: true, canManageAi: true, canManage: true, canSwitchTenant: false },
  superadmin: { canRead: true, canEdit: true, canPublish: true, canManageAi: true, canManage: true, canSwitchTenant: true },
};

function sendJson(res, code, data) {
  if (res.writableEnded) return;
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

function nowIso() {
  return new Date().toISOString();
}

function sha256(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex');
}

function timingSafeEqualText(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

// scrypt$N$r$p$saltB64$hashB64
export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(String(password), salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$8$1$${salt.toString('base64')}$${key.toString('base64')}`;
}

export function verifyPassword(stored, password) {
  const text = String(stored || '');
  const parts = text.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, ns, rs, ps, saltB64, hashB64] = parts;
  try {
    const N = Number(ns);
    const r = Number(rs);
    const p = Number(ps);
    if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
    const salt = Buffer.from(saltB64, 'base64');
    const expected = Buffer.from(hashB64, 'base64');
    const derived = crypto.scryptSync(String(password), salt, expected.length, { N, r, p });
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function newId(prefix) {
  return `${prefix}-${crypto.randomBytes(6).toString('hex')}`;
}

function randomPassword(length = 14) {
  // 去掉易混淆字符，保证可手抄
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function validTenantId(id) {
  return /^[a-z0-9][a-z0-9-]{1,31}$/.test(String(id || ''));
}

function publicUser(user) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    tenantId: user.tenantId || null,
    disabled: !!user.disabled,
    superadmin: user.role === 'superadmin',
    createdAt: user.createdAt || '',
    updatedAt: user.updatedAt || '',
  };
}

function publicTenant(tenant) {
  return { id: tenant.id, name: tenant.name, disabled: !!tenant.disabled, createdAt: tenant.createdAt || '' };
}

function parseCookie(header) {
  const out = {};
  const text = String(header || '');
  if (!text) return out;
  for (const part of text.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    if (!key) continue;
    let value = part.slice(idx + 1).trim();
    try { value = decodeURIComponent(value); } catch { /* 保留原值 */ }
    out[key] = value;
  }
  return out;
}

export function createAuthApi({ projectDir }) {
  const authDir = path.join(projectDir, 'data', 'auth');
  const dbFile = path.join(authDir, 'db.json');
  const serviceKeyFile = path.join(authDir, 'mcp-service.key');
  const initialCredFile = path.join(projectDir, 'logs', '.auth-initial-passwords.json');
  fs.mkdirSync(authDir, { recursive: true });

  let db = loadDb();

  function emptyDb() {
    return {
      schemaVersion: 1,
      createdAt: nowIso(),
      tenants: [],
      users: [],
      sessions: [],
      apiTokens: [],
      serviceKey: null,
    };
  }

  function loadDb() {
    let data = null;
    try {
      data = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
    } catch (err) {
      if (err && err.code !== 'ENOENT') {
        throw new Error(`data/auth/db.json 无法解析：${err.message}（请修复或删除该文件重建）`);
      }
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) data = emptyDb();
    data.schemaVersion = data.schemaVersion || 1;
    data.tenants = Array.isArray(data.tenants) ? data.tenants.filter((t) => t && validTenantId(t.id)) : [];
    data.users = Array.isArray(data.users) ? data.users.filter((u) => u && u.id && u.email && u.passwordHash && ROLE_RANK[u.role]) : [];
    data.sessions = Array.isArray(data.sessions) ? data.sessions.filter((s) => s && s.id && s.tokenHash && s.userId) : [];
    data.apiTokens = Array.isArray(data.apiTokens) ? data.apiTokens.filter((t) => t && t.id && t.tokenHash && validTenantId(t.tenantId) && ROLE_RANK[t.role]) : [];
    if (!data.tenants.some((t) => t.id === DEFAULT_TENANT)) {
      data.tenants.unshift({ id: DEFAULT_TENANT, name: '默认租户', disabled: false, createdAt: nowIso() });
    }
    return data;
  }

  function save() {
    const text = JSON.stringify(db, null, 2) + '\n';
    const tmp = `${dbFile}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, text, 'utf8');
    // Windows 下目标文件可能被杀毒/索引程序短暂占用，rename 报 EPERM/EBUSY/EACCES，做小步重试
    for (let attempt = 0; ; attempt += 1) {
      try {
        fs.renameSync(tmp, dbFile);
        break;
      } catch (err) {
        const transient = err && ['EPERM', 'EBUSY', 'EACCES'].includes(err.code);
        if (!transient || attempt >= 5) throw err;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40 * (attempt + 1));
      }
    }
    try { fs.chmodSync(dbFile, 0o600); } catch { /* Windows 上可能不支持，忽略 */ }
  }

  function tenantOf(id) {
    return db.tenants.find((t) => t.id === id) || null;
  }

  function userById(id) {
    return db.users.find((u) => u.id === id) || null;
  }

  function userByEmail(email) {
    const key = normalizeEmail(email);
    return db.users.find((u) => u.email === key) || null;
  }

  function purgeExpiredSessions() {
    const now = Date.now();
    const before = db.sessions.length;
    db.sessions = db.sessions.filter((s) => Date.parse(s.expiresAt || '') > now);
    return before !== db.sessions.length;
  }

  // ---------------- 引导：默认租户 + 默认账号 + MCP 服务密钥 ----------------
  function bootstrap() {
    let changed = false;
    if (!db.users.length) {
      const generated = [];
      const specs = [
        { email: 'admin@local', name: '系统管理员', role: 'superadmin', tenantId: null, env: 'DT_AUTH_ADMIN_PASSWORD' },
        { email: 'editor@local', name: '默认编辑者', role: 'editor', tenantId: DEFAULT_TENANT, env: 'DT_AUTH_EDITOR_PASSWORD' },
        { email: 'viewer@local', name: '默认查看者', role: 'viewer', tenantId: DEFAULT_TENANT, env: 'DT_AUTH_VIEWER_PASSWORD' },
      ];
      for (const spec of specs) {
        const envPw = String(process.env[spec.env] || '').trim();
        const password = envPw || randomPassword(14);
        db.users.push({
          id: newId('u'),
          email: spec.email,
          name: spec.name,
          role: spec.role,
          tenantId: spec.tenantId,
          passwordHash: hashPassword(password),
          disabled: false,
          createdAt: nowIso(),
          updatedAt: nowIso(),
        });
        generated.push({ email: spec.email, role: spec.role, password: envPw ? '(由环境变量提供)' : password });
      }
      try {
        fs.mkdirSync(path.dirname(initialCredFile), { recursive: true });
        fs.writeFileSync(initialCredFile, JSON.stringify({
          createdAt: nowIso(),
          note: '首次初始化生成的一次性账号密码（仅本机）。登录并修改密码后建议删除本文件；也可用 npm run auth:reset 重置。',
          accounts: generated,
        }, null, 2) + '\n', 'utf8');
        try { fs.chmodSync(initialCredFile, 0o600); } catch { /* Windows 忽略 */ }
      } catch (err) {
        console.warn('[auth] 初始账号文件写入失败：' + err.message);
      }
      console.log('[auth] 已创建默认账号：' + generated.map((g) => `${g.email}（${g.role}）`).join('、'));
      console.log('[auth] 初始密码见 logs/.auth-initial-passwords.json（首次登录后请尽快修改）');
      changed = true;
    }

    // MCP 服务密钥：明文只存在 data/auth/mcp-service.key（0600），库中只存哈希
    let serviceKeyPlain = '';
    try {
      serviceKeyPlain = fs.readFileSync(serviceKeyFile, 'utf8').trim();
    } catch { /* 首次或已删除 */ }
    if (!serviceKeyPlain || serviceKeyPlain.length < 24) {
      serviceKeyPlain = 'mcp_' + crypto.randomBytes(24).toString('hex');
      fs.writeFileSync(serviceKeyFile, serviceKeyPlain + '\n', 'utf8');
      try { fs.chmodSync(serviceKeyFile, 0o600); } catch { /* Windows 忽略 */ }
    }
    const hash = sha256(serviceKeyPlain);
    if (!db.serviceKey || db.serviceKey.tokenHash !== hash) {
      db.serviceKey = {
        name: 'mcp-service',
        tokenHash: hash,
        tenantId: DEFAULT_TENANT,
        role: 'editor',
        createdAt: nowIso(),
      };
      changed = true;
    }
    if (purgeExpiredSessions()) changed = true;
    if (changed) save();
    return { serviceKeyPlain };
  }

  // ---------------- 认证 / 授权 ----------------
  function ctxFromUser(user, session) {
    const superadmin = user.role === 'superadmin';
    let activeTenantId = superadmin ? (session && session.activeTenantId) || DEFAULT_TENANT : (user.tenantId || DEFAULT_TENANT);
    const tenant = tenantOf(activeTenantId);
    if (!tenant || tenant.disabled) activeTenantId = DEFAULT_TENANT;
    return {
      kind: 'session',
      role: user.role,
      superadmin,
      tenantId: activeTenantId,
      sessionId: session ? session.id : null,
      user,
      actor: user.email,
    };
  }

  function ctxFromToken(tokenRecord, kind) {
    return {
      kind,
      role: tokenRecord.role,
      superadmin: false,
      tenantId: tokenRecord.tenantId,
      sessionId: null,
      user: null,
      actor: `${tokenRecord.name || tokenRecord.id}@${kind}`,
      tokenId: tokenRecord.id,
    };
  }

  function authenticate(req) {
    const header = String(req.headers.authorization || '');
    const bearer = /^Bearer\s+(.+)$/i.exec(header);
    if (bearer) {
      const token = bearer[1].trim();
      const hash = sha256(token);
      if (db.serviceKey && db.serviceKey.tokenHash === hash) {
        return ctxFromToken({ ...db.serviceKey, id: 'mcp-service' }, 'service');
      }
      const record = db.apiTokens.find((t) => t.tokenHash === hash && !t.disabled);
      if (record) return ctxFromToken(record, 'apikey');
      return null;
    }
    const cookies = parseCookie(req.headers.cookie);
    const sid = cookies[COOKIE_NAME];
    if (!sid) return null;
    const hash = sha256(sid);
    const session = db.sessions.find((s) => s.tokenHash === hash);
    if (!session) return null;
    if (!(Date.parse(session.expiresAt || '') > Date.now())) {
      db.sessions = db.sessions.filter((s) => s.id !== session.id);
      save();
      return null;
    }
    const user = userById(session.userId);
    if (!user || user.disabled) return null;
    return ctxFromUser(user, session);
  }

  function checkCsrf(req) {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(String(req.method || 'GET').toUpperCase())) return true;
    if (String(req.headers['x-dt-studio'] || '') === '1') return true;
    const origin = String(req.headers.origin || '');
    if (origin && STUDIO_ORIGINS.has(origin)) return true;
    const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (site === 'same-origin' || site === 'none') return true;
    return false;
  }

  // 返回 null 表示放行；否则返回 { status, code, error }
  function authorize(ctx, method, pathname, req) {
    if (!ctx) return { status: 401, code: 'UNAUTHENTICATED', error: '未登录或会话已过期' };
    if (!pathname.startsWith('/api/')) return null;
    const unsafe = !['GET', 'HEAD', 'OPTIONS'].includes(String(method || 'GET').toUpperCase());
    let need = unsafe ? 'editor' : 'viewer';
    if (pathname === '/api/ai/config' && unsafe) need = 'admin';
    if (pathname === '/api/ai/diagnose' && unsafe) need = 'viewer';
    if (ROLE_RANK[ctx.role] < ROLE_RANK[need]) {
      return {
        status: 403,
        code: 'FORBIDDEN',
        error: `当前角色（${ctx.role}）无权执行该操作（需要 ${need}）`,
      };
    }
    if (ctx.kind === 'session' && unsafe && !checkCsrf(req)) {
      return {
        status: 403,
        code: 'CSRF_BLOCKED',
        error: '请求缺少同源校验：请携带 X-DT-Studio: 1 头（或用 Studio 页面内调用）',
      };
    }
    return null;
  }

  function listVisibleTenants(ctx) {
    if (ctx.superadmin) return db.tenants.map(publicTenant);
    const own = tenantOf(ctx.tenantId);
    return own ? [publicTenant(own)] : [];
  }

  function mePayload(ctx) {
    const tenant = tenantOf(ctx.tenantId);
    return {
      ok: true,
      user: ctx.user ? publicUser(ctx.user) : {
        id: ctx.tokenId || 'api-token',
        email: '',
        name: ctx.actor,
        role: ctx.role,
        tenantId: ctx.tenantId,
        superadmin: false,
      },
      activeTenantId: ctx.tenantId,
      tenant: tenant ? publicTenant(tenant) : null,
      tenants: listVisibleTenants(ctx),
      permissions: PERMISSIONS[ctx.role] || PERMISSIONS.viewer,
      authKind: ctx.kind,
    };
  }

  // ---------------- 会话 ----------------
  function createSession(user, activeTenantId) {
    purgeExpiredSessions();
    const token = 'st_' + crypto.randomBytes(32).toString('hex');
    const session = {
      id: newId('s'),
      tokenHash: sha256(token),
      userId: user.id,
      activeTenantId: activeTenantId || (user.role === 'superadmin' ? DEFAULT_TENANT : user.tenantId),
      createdAt: nowIso(),
      expiresAt: new Date(Date.now() + SESSION_TTL_MS).toISOString(),
    };
    db.sessions.push(session);
    // 单用户并发会话上限，避免本地库无限增长
    const mine = db.sessions.filter((s) => s.userId === user.id);
    if (mine.length > 20) {
      const drop = new Set(mine.slice(0, mine.length - 20).map((s) => s.id));
      db.sessions = db.sessions.filter((s) => !drop.has(s.id));
    }
    save();
    return { token, session };
  }

  function setSessionCookie(res, token) {
    const maxAge = Math.floor(SESSION_TTL_MS / 1000);
    res.setHeader('Set-Cookie', `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}`);
  }

  function clearSessionCookie(res) {
    res.setHeader('Set-Cookie', `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
  }

  // 登录失败限速（内存级，本机场景足够）
  const loginFails = new Map();
  function loginBlocked(key) {
    const now = Date.now();
    const list = (loginFails.get(key) || []).filter((ts) => now - ts < 10 * 60 * 1000);
    loginFails.set(key, list);
    return list.length >= 8;
  }
  function recordLoginFail(key) {
    const list = loginFails.get(key) || [];
    list.push(Date.now());
    loginFails.set(key, list.slice(-20));
  }

  function readBody(req, limit = 256 * 1024) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > limit) {
          reject(new Error('请求体过大'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  async function readJson(req) {
    const text = await readBody(req);
    if (!text.trim()) return {};
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('请求体必须是 JSON 对象');
    return parsed;
  }

  // ---------------- /api/auth/* 与 /api/admin/* ----------------
  async function handleAuth(req, res, url) {
    const p = url.pathname;
    const method = String(req.method || 'GET').toUpperCase();

    if (p === '/api/auth/login' && method === 'POST') {
      const ip = String(req.socket && req.socket.remoteAddress || '');
      let body;
      try { body = await readJson(req); } catch { return sendJson(res, 400, { ok: false, code: 'BAD_JSON', error: '请求体不是合法 JSON' }), true; }
      const email = normalizeEmail(body.email);
      const password = String(body.password || '');
      const key = `${ip}|${email}`;
      if (loginBlocked(key)) {
        return sendJson(res, 429, { ok: false, code: 'TOO_MANY_ATTEMPTS', error: '失败次数过多，请 10 分钟后再试' }), true;
      }
      const user = userByEmail(email);
      if (!user || user.disabled || !verifyPassword(user.passwordHash, password)) {
        recordLoginFail(key);
        return sendJson(res, 401, { ok: false, code: 'BAD_CREDENTIALS', error: '邮箱或密码错误' }), true;
      }
      if (user.role !== 'superadmin') {
        const tenant = tenantOf(user.tenantId);
        if (!tenant || tenant.disabled) {
          return sendJson(res, 403, { ok: false, code: 'TENANT_DISABLED', error: '所属租户已停用，请联系管理员' }), true;
        }
      }
      loginFails.delete(key);
      const { token, session } = createSession(user, user.role === 'superadmin' ? DEFAULT_TENANT : user.tenantId);
      setSessionCookie(res, token);
      const ctx = ctxFromUser(user, session);
      return sendJson(res, 200, mePayload(ctx)), true;
    }

    const ctx = authenticate(req);
    if (!ctx) return sendJson(res, 401, { ok: false, code: 'UNAUTHENTICATED', error: '未登录或会话已过期' }), true;
    if (ctx.kind === 'session' && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && !checkCsrf(req)) {
      return sendJson(res, 403, { ok: false, code: 'CSRF_BLOCKED', error: '请求缺少同源校验：请携带 X-DT-Studio: 1 头' }), true;
    }

    if (p === '/api/auth/me' && method === 'GET') {
      return sendJson(res, 200, mePayload(ctx)), true;
    }

    if (p === '/api/auth/logout' && method === 'POST') {
      if (ctx.kind === 'session') {
        db.sessions = db.sessions.filter((s) => s.id !== ctx.sessionId);
        save();
      }
      clearSessionCookie(res);
      return sendJson(res, 200, { ok: true }), true;
    }

    if (p === '/api/auth/password' && method === 'POST') {
      if (!ctx.user) return sendJson(res, 403, { ok: false, error: '该凭证不支持修改密码（API Token 请由管理员重建）' }), true;
      let body;
      try { body = await readJson(req); } catch { return sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' }), true; }
      if (!verifyPassword(ctx.user.passwordHash, String(body.currentPassword || ''))) {
        return sendJson(res, 400, { ok: false, code: 'BAD_CURRENT_PASSWORD', error: '当前密码不正确' }), true;
      }
      const next = String(body.newPassword || '');
      if (next.length < PASSWORD_MIN) {
        return sendJson(res, 400, { ok: false, error: `新密码至少 ${PASSWORD_MIN} 位` }), true;
      }
      ctx.user.passwordHash = hashPassword(next);
      ctx.user.updatedAt = nowIso();
      // 保留当前会话，注销该用户其它会话
      db.sessions = db.sessions.filter((s) => s.userId !== ctx.user.id || s.id === ctx.sessionId);
      save();
      return sendJson(res, 200, { ok: true }), true;
    }

    if (p === '/api/auth/switch-tenant' && method === 'POST') {
      if (!ctx.superadmin || !ctx.user) {
        return sendJson(res, 403, { ok: false, code: 'FORBIDDEN', error: '仅超级管理员可切换租户' }), true;
      }
      let body;
      try { body = await readJson(req); } catch { return sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' }), true; }
      const target = tenantOf(String(body.tenantId || ''));
      if (!target) return sendJson(res, 404, { ok: false, error: '租户不存在' }), true;
      if (target.disabled) return sendJson(res, 409, { ok: false, error: '租户已停用' }), true;
      const session = db.sessions.find((s) => s.id === ctx.sessionId);
      if (session) {
        session.activeTenantId = target.id;
        save();
      }
      const nextCtx = ctxFromUser(ctx.user, session || { activeTenantId: target.id });
      return sendJson(res, 200, mePayload(nextCtx)), true;
    }

    // ---------------- 管理接口（admin / superadmin） ----------------
    if (p.startsWith('/api/admin/')) {
      if (ROLE_RANK[ctx.role] < ROLE_RANK.admin) {
        return sendJson(res, 403, { ok: false, code: 'FORBIDDEN', error: '需要管理员权限' }), true;
      }
      const route = p.slice('/api/admin/'.length).replace(/\/+$/, '');

      if (route === 'users') {
        if (method === 'GET') {
          purgeExpiredSessions();
          const filterTenant = String(url.searchParams.get('tenant') || '').trim();
          let users = db.users;
          if (!ctx.superadmin) users = users.filter((u) => u.tenantId === ctx.tenantId && u.role !== 'superadmin');
          else if (filterTenant) users = users.filter((u) => (u.tenantId || '') === filterTenant);
          return sendJson(res, 200, {
            ok: true,
            users: users.map(publicUser).sort((a, b) => String(a.email).localeCompare(String(b.email))),
            total: users.length,
          }), true;
        }
        if (method === 'POST') {
          let body;
          try { body = await readJson(req); } catch { return sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' }), true; }
          if (db.users.length >= MAX_USERS) return sendJson(res, 409, { ok: false, error: `用户数已达上限 ${MAX_USERS}` }), true;
          const email = normalizeEmail(body.email);
          // 本机部署：允许 admin@local 这类无 TLD 的本地邮箱（与默认账号风格一致）
          if (!/^[^\s@]+@[^\s@]+$/.test(email)) return sendJson(res, 400, { ok: false, error: '邮箱格式不正确（形如 user@local 或 user@example.com）' }), true;
          if (userByEmail(email)) return sendJson(res, 409, { ok: false, error: '邮箱已存在' }), true;
          const role = String(body.role || 'viewer');
          if (!ASSIGNABLE_ROLES.has(role)) return sendJson(res, 400, { ok: false, error: '角色只能是 viewer / editor / admin / superadmin' }), true;
          if (!ctx.superadmin && !['viewer', 'editor'].includes(role)) {
            return sendJson(res, 403, { ok: false, error: '租户管理员只能创建 viewer / editor 账号' }), true;
          }
          let tenantId = role === 'superadmin' ? null : String(body.tenantId || (ctx.superadmin ? '' : ctx.tenantId));
          if (role !== 'superadmin') {
            if (!ctx.superadmin) tenantId = ctx.tenantId;
            const tenant = tenantOf(tenantId);
            if (!tenant) return sendJson(res, 400, { ok: false, error: '租户不存在（superadmin 账号无需租户）' }), true;
            if (tenant.disabled) return sendJson(res, 409, { ok: false, error: '租户已停用' }), true;
          }
          const envPw = String(body.password || '').trim();
          if (envPw && envPw.length < PASSWORD_MIN) return sendJson(res, 400, { ok: false, error: `密码至少 ${PASSWORD_MIN} 位` }), true;
          const initialPassword = envPw || randomPassword(14);
          const user = {
            id: newId('u'),
            email,
            name: String(body.name || email.split('@')[0]).slice(0, 60),
            role,
            tenantId,
            passwordHash: hashPassword(initialPassword),
            disabled: false,
            createdAt: nowIso(),
            updatedAt: nowIso(),
          };
          db.users.push(user);
          save();
          return sendJson(res, 200, { ok: true, user: publicUser(user), initialPassword: envPw ? undefined : initialPassword }), true;
        }
        if (method === 'PATCH') {
          const id = String(url.searchParams.get('id') || '');
          const user = userById(id);
          if (!user) return sendJson(res, 404, { ok: false, error: '用户不存在' }), true;
          if (!ctx.superadmin && (user.tenantId !== ctx.tenantId || user.role === 'superadmin')) {
            return sendJson(res, 403, { ok: false, error: '无权修改该用户' }), true;
          }
          let body;
          try { body = await readJson(req); } catch { return sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' }), true; }
          if (body.name !== undefined) user.name = String(body.name || '').slice(0, 60) || user.name;
          if (body.role !== undefined) {
            const role = String(body.role);
            if (!ASSIGNABLE_ROLES.has(role)) return sendJson(res, 400, { ok: false, error: '非法角色' }), true;
            if (!ctx.superadmin && (role === 'superadmin' || user.role === 'superadmin')) {
              return sendJson(res, 403, { ok: false, error: '无权变更超级管理员角色' }), true;
            }
            if (user.role === 'superadmin' && role !== 'superadmin') {
              const others = db.users.filter((u) => u.role === 'superadmin' && u.id !== user.id && !u.disabled);
              if (!others.length) return sendJson(res, 409, { ok: false, error: '至少保留一个超级管理员' }), true;
            }
            user.role = role;
            if (role === 'superadmin') user.tenantId = null;
          }
          if (body.disabled !== undefined) {
            if (user.id === (ctx.user && ctx.user.id) && body.disabled) {
              return sendJson(res, 409, { ok: false, error: '不能停用当前登录账号' }), true;
            }
            user.disabled = !!body.disabled;
            if (user.disabled) db.sessions = db.sessions.filter((s) => s.userId !== user.id);
          }
          if (body.password !== undefined) {
            const pw = String(body.password);
            if (pw.length < PASSWORD_MIN) return sendJson(res, 400, { ok: false, error: `密码至少 ${PASSWORD_MIN} 位` }), true;
            user.passwordHash = hashPassword(pw);
            db.sessions = db.sessions.filter((s) => s.userId !== user.id);
          }
          user.updatedAt = nowIso();
          save();
          return sendJson(res, 200, { ok: true, user: publicUser(user) }), true;
        }
        if (method === 'DELETE') {
          if (!ctx.superadmin) return sendJson(res, 403, { ok: false, error: '只有超级管理员可以删除用户' }), true;
          const id = String(url.searchParams.get('id') || '');
          const user = userById(id);
          if (!user) return sendJson(res, 404, { ok: false, error: '用户不存在' }), true;
          if (ctx.user && ctx.user.id === user.id) return sendJson(res, 409, { ok: false, error: '不能删除当前登录账号' }), true;
          if (user.role === 'superadmin') {
            const others = db.users.filter((u) => u.role === 'superadmin' && u.id !== user.id && !u.disabled);
            if (!others.length) return sendJson(res, 409, { ok: false, error: '至少保留一个超级管理员' }), true;
          }
          db.users = db.users.filter((u) => u.id !== user.id);
          db.sessions = db.sessions.filter((s) => s.userId !== user.id);
          save();
          return sendJson(res, 200, { ok: true, id }), true;
        }
        return sendJson(res, 405, { ok: false, error: '只支持 GET/POST/PATCH/DELETE' }), true;
      }

      if (route === 'tenants') {
        if (method === 'GET') {
          const tenants = ctx.superadmin
            ? db.tenants.map((t) => ({
              ...publicTenant(t),
              users: db.users.filter((u) => u.tenantId === t.id).length,
            }))
            : db.tenants.filter((t) => t.id === ctx.tenantId).map(publicTenant);
          return sendJson(res, 200, { ok: true, tenants }), true;
        }
        if (!ctx.superadmin) return sendJson(res, 403, { ok: false, error: '只有超级管理员可以管理租户' }), true;
        if (method === 'POST') {
          let body;
          try { body = await readJson(req); } catch { return sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' }), true; }
          if (db.tenants.length >= MAX_TENANTS) return sendJson(res, 409, { ok: false, error: `租户数已达上限 ${MAX_TENANTS}` }), true;
          let id = String(body.id || '').trim().toLowerCase();
          if (!id) {
            id = String(body.name || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
          }
          if (!validTenantId(id)) {
            return sendJson(res, 400, { ok: false, error: '租户 id 需为 2~32 位小写字母/数字/连字符（以字母或数字开头），可留空自动生成' }), true;
          }
          if (tenantOf(id)) return sendJson(res, 409, { ok: false, error: '租户 id 已存在' }), true;
          const name = String(body.name || id).trim().slice(0, 40) || id;
          const tenant = { id, name, disabled: false, createdAt: nowIso() };
          db.tenants.push(tenant);
          save();
          return sendJson(res, 200, { ok: true, tenant: publicTenant(tenant) }), true;
        }
        if (method === 'PATCH') {
          const id = String(url.searchParams.get('id') || '');
          const tenant = tenantOf(id);
          if (!tenant) return sendJson(res, 404, { ok: false, error: '租户不存在' }), true;
          let body;
          try { body = await readJson(req); } catch { return sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' }), true; }
          if (body.name !== undefined) tenant.name = String(body.name || '').trim().slice(0, 40) || tenant.name;
          if (body.disabled !== undefined) {
            if (tenant.id === DEFAULT_TENANT && body.disabled) {
              return sendJson(res, 409, { ok: false, error: '默认租户不能停用' }), true;
            }
            tenant.disabled = !!body.disabled;
            if (tenant.disabled) {
              const ids = new Set(db.users.filter((u) => u.tenantId === tenant.id).map((u) => u.id));
              db.sessions = db.sessions.filter((s) => !ids.has(s.userId));
            }
          }
          save();
          return sendJson(res, 200, { ok: true, tenant: publicTenant(tenant) }), true;
        }
        if (method === 'DELETE') {
          const id = String(url.searchParams.get('id') || '');
          if (id === DEFAULT_TENANT) return sendJson(res, 409, { ok: false, error: '默认租户不能删除' }), true;
          const tenant = tenantOf(id);
          if (!tenant) return sendJson(res, 404, { ok: false, error: '租户不存在' }), true;
          const users = db.users.filter((u) => u.tenantId === id);
          if (users.length) {
            return sendJson(res, 409, { ok: false, error: `租户下仍有 ${users.length} 个用户，请先删除或迁移用户` }), true;
          }
          db.tenants = db.tenants.filter((t) => t.id !== id);
          db.apiTokens = db.apiTokens.filter((t) => t.tenantId !== id);
          save();
          return sendJson(res, 200, { ok: true, id }), true;
        }
        return sendJson(res, 405, { ok: false, error: '只支持 GET/POST/PATCH/DELETE' }), true;
      }

      if (route === 'tokens') {
        if (method === 'GET') {
          let tokens = db.apiTokens;
          if (!ctx.superadmin) tokens = tokens.filter((t) => t.tenantId === ctx.tenantId);
          return sendJson(res, 200, {
            ok: true,
            tokens: tokens.map((t) => ({
              id: t.id, name: t.name, role: t.role, tenantId: t.tenantId,
              disabled: !!t.disabled, createdAt: t.createdAt || '',
            })),
          }), true;
        }
        if (method === 'POST') {
          let body;
          try { body = await readJson(req); } catch { return sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' }), true; }
          if (db.apiTokens.length >= MAX_TOKENS) return sendJson(res, 409, { ok: false, error: `Token 数已达上限 ${MAX_TOKENS}` }), true;
          const name = String(body.name || '').trim().slice(0, 40);
          if (!name) return sendJson(res, 400, { ok: false, error: '请填写 Token 名称（如 mcp-tenant-a）' }), true;
          const role = String(body.role || 'editor');
          if (!['viewer', 'editor'].includes(role)) return sendJson(res, 400, { ok: false, error: 'API Token 角色仅支持 viewer / editor' }), true;
          const tenantId = ctx.superadmin ? String(body.tenantId || DEFAULT_TENANT) : ctx.tenantId;
          const tenant = tenantOf(tenantId);
          if (!tenant) return sendJson(res, 400, { ok: false, error: '租户不存在' }), true;
          if (tenant.disabled) return sendJson(res, 409, { ok: false, error: '租户已停用' }), true;
          const plaintext = 'at_' + crypto.randomBytes(24).toString('hex');
          const record = {
            id: newId('t'),
            name,
            role,
            tenantId,
            tokenHash: sha256(plaintext),
            disabled: false,
            createdAt: nowIso(),
            createdBy: ctx.actor,
          };
          db.apiTokens.push(record);
          save();
          return sendJson(res, 200, {
            ok: true,
            token: { id: record.id, name, role, tenantId, createdAt: record.createdAt },
            plaintext,
            note: '明文 Token 只显示这一次，请立即保存',
          }), true;
        }
        if (method === 'DELETE') {
          const id = String(url.searchParams.get('id') || '');
          const record = db.apiTokens.find((t) => t.id === id);
          if (!record) return sendJson(res, 404, { ok: false, error: 'Token 不存在' }), true;
          if (!ctx.superadmin && record.tenantId !== ctx.tenantId) {
            return sendJson(res, 403, { ok: false, error: '无权删除其它租户的 Token' }), true;
          }
          db.apiTokens = db.apiTokens.filter((t) => t.id !== id);
          save();
          return sendJson(res, 200, { ok: true, id }), true;
        }
        return sendJson(res, 405, { ok: false, error: '只支持 GET/POST/DELETE' }), true;
      }

      return sendJson(res, 404, { ok: false, error: '未知管理接口' }), true;
    }

    return sendJson(res, 404, { ok: false, error: '未知认证接口' }), true;
  }

  async function handle(req, res, url) {
    const p = url.pathname;
    if (!(p.startsWith('/api/auth/') || p.startsWith('/api/admin/'))) return false;
    try {
      return await handleAuth(req, res, url);
    } catch (err) {
      sendJson(res, 500, { ok: false, code: 'AUTH_INTERNAL', error: err && err.message ? err.message : String(err) });
      return true;
    }
  }

  const boot = bootstrap();

  return {
    handle,
    authenticate,
    authorize,
    permissionsFor: (role) => PERMISSIONS[role] || PERMISSIONS.viewer,
    listVisibleTenants,
    authDir,
    dbFile,
    serviceKeyFile,
    initialCredFile,
    serviceKeyPlain: boot.serviceKeyPlain,
    getSummary: () => ({
      tenants: db.tenants.length,
      users: db.users.length,
      sessions: db.sessions.length,
      tokens: db.apiTokens.length,
    }),
  };
}
