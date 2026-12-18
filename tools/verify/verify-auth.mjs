// 权限管理 + 多租户 v1 端到端验证：
// 1) 未鉴权基线（401）；静态场景匿名可读（已知限制）
// 2) 登录/会话/CSRF；角色矩阵（viewer 只读 / editor 读写 / admin 管理 / superadmin 跨租户）
// 3) 多租户：租户 CRUD、场景目录隔离（跨租户 404）、发布中心列表隔离、superadmin switch-tenant
// 4) MCP 服务密钥与 API 令牌（Bearer）身份与越权
// 5) 修改密码流程；UI 登录门禁与角色可见性
// 6) 清理临时用户/租户/场景
import puppeteer from 'puppeteer-core';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

// Chrome 可执行文件：CI 或非默认安装路径可用 CHROME_PATH 覆盖
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

// 仓库根目录（由脚本自身位置推导，兼容 Windows / Linux CI）
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
import {
  setupStudioAuth, loginStudio, resolveCredentials,
} from './lib/studio-auth.mjs';

const STUDIO = process.env.STUDIO_URL || 'http://127.0.0.1:5190';
const PROJECT = REPO_ROOT;
const STAMP = Date.now().toString(36);
const T1 = `verify-t1-${STAMP}`.slice(0, 32);
const T2 = `verify-t2-${STAMP}`.slice(0, 32);
const SCENE_T1 = `auth-t1-${STAMP}.scene.json`;
const PW_T1_EDITOR = 'T1-Editor-Pass-123';
const PW_T1_ADMIN = 'T1-Admin-Pass-123';
const PW_V = 'Verify-Viewer-Pass-1';

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, pass: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  · ' + detail : ''}`);
  if (!cond) process.exitCode = 1;
}

// 未包装的原生 fetch（用于未鉴权/裸请求断言）
const nativeFetch = globalThis.fetch.bind(globalThis);

async function raw(pathname, { method = 'GET', cookie = '', bearer = '', headers = {}, body } = {}) {
  const h = { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers };
  if (cookie) h.cookie = cookie;
  if (bearer) h.authorization = `Bearer ${bearer}`;
  const res = await nativeFetch(STUDIO + pathname, {
    method,
    headers: h,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch { data = {}; }
  return { status: res.status, data, res };
}

// 以指定会话执行（显式 Cookie + CSRF 头）
function apiAs(sid, pathname, { method = 'GET', body } = {}) {
  return raw(pathname, { method, cookie: `dt_studio_sid=${sid}`, headers: { 'x-dt-studio': '1' }, body });
}

function unwrap(payload) {
  return payload && payload.scene ? payload.scene : payload;
}

const cleanup = {
  users: [], // 邮箱
  tenants: [], // id
  sceneFiles: [], // 绝对路径
};

async function main() {
  // ---------- 0. 初始登录（superadmin） ----------
  const AUTH = await setupStudioAuth();
  const ADMIN_SID = AUTH.sid;
  check('默认管理员登录成功', AUTH.me?.user?.role === 'superadmin' && AUTH.me?.activeTenantId === 'default',
    `${AUTH.me?.user?.email} @ ${AUTH.me?.activeTenantId}`);

  // ---------- 1. 未鉴权基线 ----------
  const noAuthScenes = await raw('/api/scenes');
  check('未登录 GET /api/scenes → 401', noAuthScenes.status === 401 && noAuthScenes.data.code === 'UNAUTHENTICATED',
    `HTTP ${noAuthScenes.status}`);
  const noAuthMe = await raw('/api/auth/me');
  check('未登录 GET /api/auth/me → 401', noAuthMe.status === 401);
  const staticScene = await nativeFetch(STUDIO + '/scenes/factory.scene.json');
  check('静态场景文件匿名可读（已记录的限制）', staticScene.status === 200, `HTTP ${staticScene.status}`);
  const badLogin = await raw('/api/auth/login', { method: 'POST', body: { email: 'admin@local', password: 'wrong-pass-xx' } });
  check('错误密码登录 → 401', badLogin.status === 401, badLogin.data.code || '');

  // ---------- 2. CSRF ----------
  const factory = (await apiAs(ADMIN_SID, '/api/scene?file=factory.scene.json')).data;
  const factoryScene = unwrap(factory);
  const csrfDenied = await raw('/api/scene/validate', {
    method: 'POST',
    cookie: `dt_studio_sid=${ADMIN_SID}`,
    body: { scene: factoryScene },
  });
  check('会话 POST 缺同源头 → 403 CSRF_BLOCKED', csrfDenied.status === 403 && csrfDenied.data.code === 'CSRF_BLOCKED');
  const csrfOk = await apiAs(ADMIN_SID, '/api/scene/validate', { method: 'POST', body: { scene: factoryScene } });
  check('补 X-DT-Studio 头后 → 200', csrfOk.status === 200 && csrfOk.data.valid === true);

  // ---------- 3. 角色矩阵 ----------
  const viewerCred = resolveCredentials('viewer');
  const editorCred = resolveCredentials('editor');
  const viewer = await loginStudio(viewerCred);
  const editor = await loginStudio(editorCred);

  const viewerRead = await apiAs(viewer.sid, '/api/scenes');
  check('viewer 可读场景列表', viewerRead.status === 200 && Array.isArray(viewerRead.data.scenes));
  const viewerWrite = await apiAs(viewer.sid, '/api/scene/validate', { method: 'POST', body: { scene: factoryScene } });
  check('viewer 写接口 → 403 FORBIDDEN', viewerWrite.status === 403 && viewerWrite.data.code === 'FORBIDDEN');
  const viewerAi = await apiAs(viewer.sid, '/api/ai/diagnose', { method: 'POST', body: { diagnostics: {} } });
  check('viewer 可调用 AI 诊断（读级）', viewerAi.status !== 403, `HTTP ${viewerAi.status}`);

  const editorWrite = await apiAs(editor.sid, '/api/scene/validate', { method: 'POST', body: { scene: factoryScene } });
  check('editor 可写（validate 200）', editorWrite.status === 200 && editorWrite.data.valid === true);
  const editorAdmin = await apiAs(editor.sid, '/api/admin/users');
  check('editor 访问管理接口 → 403', editorAdmin.status === 403);
  const editorAiConfig = await apiAs(editor.sid, '/api/ai/config', { method: 'POST', body: { enabled: false } });
  check('editor 改 AI 配置 → 403（需 admin）', editorAiConfig.status === 403);

  // ---------- 4. MCP 服务密钥（Bearer） ----------
  let serviceKey = '';
  try { serviceKey = fs.readFileSync(path.join(PROJECT, 'data/auth/mcp-service.key'), 'utf8').trim(); } catch { /* 缺失则跳过 */ }
  check('MCP 服务密钥文件存在', /^mcp_[a-f0-9]{48}$/.test(serviceKey));
  if (serviceKey) {
    const svcMe = await raw('/api/auth/me', { bearer: serviceKey });
    check('服务密钥身份 = mcp-service editor / default',
      svcMe.status === 200 && svcMe.data.user?.role === 'editor' && svcMe.data.activeTenantId === 'default'
      && svcMe.data.authKind === 'service',
      JSON.stringify({ role: svcMe.data.user?.role, tenant: svcMe.data.activeTenantId }));
    const svcWrite = await raw('/api/scene/validate', { method: 'POST', bearer: serviceKey, body: { scene: factoryScene } });
    check('服务密钥可写（Bearer 免 CSRF）', svcWrite.status === 200);
    const badBearer = await raw('/api/scenes', { bearer: 'mcp_000000000000000000000000000000000000000000000000' });
    check('伪造 Bearer → 401', badBearer.status === 401);
  }

  // ---------- 5. API 令牌（viewer / editor） ----------
  const tokV = await apiAs(ADMIN_SID, '/api/admin/tokens', { method: 'POST', body: { name: `verify-tok-v-${STAMP}`, role: 'viewer' } });
  check('创建 viewer API 令牌', tokV.status === 200 && /^at_[a-f0-9]{48}$/.test(tokV.data.plaintext || ''));
  const tokVId = tokV.data.token?.id;
  if (tokV.data.plaintext) {
    const tvRead = await raw('/api/scenes', { bearer: tokV.data.plaintext });
    check('viewer 令牌可读', tvRead.status === 200);
    const tvWrite = await raw('/api/scene/validate', { method: 'POST', bearer: tokV.data.plaintext, body: { scene: factoryScene } });
    check('viewer 令牌写 → 403', tvWrite.status === 403);
    // 跨租户令牌：default 的 admin 创建的令牌固定在 default 租户
    const tvMe = await raw('/api/auth/me', { bearer: tokV.data.plaintext });
    check('viewer 令牌绑定 default 租户', tvMe.data.activeTenantId === 'default' && tvMe.data.authKind === 'apikey');
  }
  if (tokVId) {
    const delTok = await apiAs(ADMIN_SID, `/api/admin/tokens?id=${encodeURIComponent(tokVId)}`, { method: 'DELETE' });
    check('删除 API 令牌', delTok.status === 200);
    if (tokV.data.plaintext) {
      const revoked = await raw('/api/scenes', { bearer: tokV.data.plaintext });
      check('删除后令牌立即失效（401）', revoked.status === 401);
    }
  }

  // ---------- 6. 租户 CRUD 与场景隔离 ----------
  const createT1 = await apiAs(ADMIN_SID, '/api/admin/tenants', { method: 'POST', body: { id: T1, name: `验证租户 ${STAMP}` } });
  check('superadmin 创建租户 T1', createT1.status === 200 && createT1.data.tenant?.id === T1);
  cleanup.tenants.push(T1);
  const dupT1 = await apiAs(ADMIN_SID, '/api/admin/tenants', { method: 'POST', body: { id: T1, name: 'dup' } });
  check('重复租户 id → 409', dupT1.status === 409);

  const uT1Editor = await apiAs(ADMIN_SID, '/api/admin/users', {
    method: 'POST',
    body: { email: `t1-editor-${STAMP}@local`, name: 'T1 编辑', role: 'editor', tenantId: T1, password: PW_T1_EDITOR },
  });
  check('创建 T1 editor 账号', uT1Editor.status === 200);
  cleanup.users.push(`t1-editor-${STAMP}@local`);
  const uT1Admin = await apiAs(ADMIN_SID, '/api/admin/users', {
    method: 'POST',
    body: { email: `t1-admin-${STAMP}@local`, name: 'T1 管理', role: 'admin', tenantId: T1, password: PW_T1_ADMIN },
  });
  check('创建 T1 admin 账号', uT1Admin.status === 200);
  cleanup.users.push(`t1-admin-${STAMP}@local`);

  const t1Editor = await loginStudio({ email: `t1-editor-${STAMP}@local`, password: PW_T1_EDITOR });
  const t1Admin = await loginStudio({ email: `t1-admin-${STAMP}@local`, password: PW_T1_ADMIN });

  const t1ListBefore = await apiAs(t1Editor.sid, '/api/scenes');
  check('T1 场景列表初始为空', t1ListBefore.status === 200 && (t1ListBefore.data.scenes || []).length === 0,
    JSON.stringify(t1ListBefore.data.scenes));
  const t1ReadFactory = await apiAs(t1Editor.sid, '/api/scene?file=factory.scene.json');
  check('T1 读取 default 场景 → 404（跨租户不可见）', t1ReadFactory.status === 404);

  const t1Save = await apiAs(t1Editor.sid, '/api/scene', { method: 'POST', body: { file: SCENE_T1, scene: { ...factoryScene, id: `auth-t1-${STAMP}` } } });
  check('T1 保存自己的场景', t1Save.status === 200);
  const t1Public = path.join(PROJECT, 'viewer/public/scenes/tenants', T1, SCENE_T1);
  const t1Dist = path.join(PROJECT, 'viewer/dist/scenes/tenants', T1, SCENE_T1);
  cleanup.sceneFiles.push(t1Public, t1Dist);
  check('T1 场景落在 tenants/<id>/ 目录（public + dist）', fs.existsSync(t1Public) && fs.existsSync(t1Dist));
  const t1ReadOwn = await apiAs(t1Editor.sid, `/api/scene?file=${encodeURIComponent(SCENE_T1)}`);
  check('T1 读回自己的场景', t1ReadOwn.status === 200 && t1ReadOwn.data.scene?.id === `auth-t1-${STAMP}`);

  const defaultReadT1 = await apiAs(ADMIN_SID, `/api/scene?file=${encodeURIComponent(SCENE_T1)}`);
  check('default 租户读取 T1 场景 → 404', defaultReadT1.status === 404);
  const defaultListT1 = await apiAs(ADMIN_SID, '/api/scenes');
  check('default 场景列表不含 T1 文件', !(defaultListT1.data.scenes || []).includes(SCENE_T1));

  // 发布中心列表隔离
  const t1Rel = await apiAs(t1Editor.sid, '/api/releases');
  check('T1 发布列表隔离（0 个任务 + 租户目录）',
    t1Rel.status === 200 && (t1Rel.data.jobs || []).length === 0 && t1Rel.data.releasesDir === `dist/releases/tenants/${T1}`,
    JSON.stringify({ dir: t1Rel.data.releasesDir, n: t1Rel.data.jobs?.length }));
  const t1RelCross = await apiAs(t1Editor.sid, '/api/releases/status?id=rel-0000000-xxxxx');
  check('T1 查询不存在/跨租户任务 → 404', t1RelCross.status === 404);

  // Tenant admin 边界
  const t1AdminUsers = await apiAs(t1Admin.sid, '/api/admin/users');
  const t1Emails = (t1AdminUsers.data.users || []).map((u) => u.email);
  check('T1 admin 仅见本租户用户', t1AdminUsers.status === 200 && !t1Emails.includes('admin@local') && t1Emails.length >= 2,
    JSON.stringify(t1Emails));
  const superId = (await apiAs(ADMIN_SID, '/api/admin/users')).data.users?.find((u) => u.email === 'admin@local')?.id;
  const patchSuper = await apiAs(t1Admin.sid, `/api/admin/users?id=${encodeURIComponent(superId)}`, { method: 'PATCH', body: { role: 'viewer' } });
  check('T1 admin 修改超管账号 → 403', patchSuper.status === 403);
  const t1AdminTenantCreate = await apiAs(t1Admin.sid, '/api/admin/tenants', { method: 'POST', body: { id: T2, name: 'x' } });
  check('T1 admin 创建租户 → 403', t1AdminTenantCreate.status === 403);

  // superadmin 跨租户：switch-tenant 后看见 T1 数据
  const switchT1 = await apiAs(ADMIN_SID, '/api/auth/switch-tenant', { method: 'POST', body: { tenantId: T1 } });
  check('superadmin 切换到 T1', switchT1.status === 200 && switchT1.data.activeTenantId === T1);
  const adminInT1 = await apiAs(ADMIN_SID, '/api/scenes');
  check('切换后场景列表为 T1 视图', (adminInT1.data.scenes || []).includes(SCENE_T1));
  const adminBack = await apiAs(ADMIN_SID, '/api/auth/switch-tenant', { method: 'POST', body: { tenantId: 'default' } });
  check('superadmin 切回 default', adminBack.status === 200 && adminBack.data.activeTenantId === 'default');
  const nonSuperSwitch = await apiAs(t1Editor.sid, '/api/auth/switch-tenant', { method: 'POST', body: { tenantId: 'default' } });
  check('非超管切换租户 → 403', nonSuperSwitch.status === 403);

  // 默认租户保护
  const delDefault = await apiAs(ADMIN_SID, '/api/admin/tenants?id=default', { method: 'DELETE' });
  check('默认租户不可删除 → 409', delDefault.status === 409);
  const disableDefault = await apiAs(ADMIN_SID, '/api/admin/tenants?id=default', { method: 'PATCH', body: { disabled: true } });
  check('默认租户不可停用 → 409', disableDefault.status === 409);

  // 租户删除保护（仍有用户）
  const delBusyT1 = await apiAs(ADMIN_SID, `/api/admin/tenants?id=${T1}`, { method: 'DELETE' });
  check('有用户的租户不可删除 → 409', delBusyT1.status === 409);

  // ---------- 7. 用户管理（创建/停用/删除） ----------
  const newViewer = await apiAs(ADMIN_SID, '/api/admin/users', {
    method: 'POST',
    body: { email: `verify-v-${STAMP}@local`, name: '临时查看者', role: 'viewer', tenantId: 'default' },
  });
  check('创建临时 viewer（返回一次性初始密码）', newViewer.status === 200 && typeof newViewer.data.initialPassword === 'string');
  cleanup.users.push(`verify-v-${STAMP}@local`);
  const nvLogin = await loginStudio({ email: `verify-v-${STAMP}@local`, password: newViewer.data.initialPassword });
  check('新账号可用初始密码登录', nvLogin.me?.user?.role === 'viewer');
  const nvId = newViewer.data.user?.id;
  await apiAs(ADMIN_SID, `/api/admin/users?id=${encodeURIComponent(nvId)}`, { method: 'PATCH', body: { disabled: true } });
  const disabledLogin = await raw('/api/auth/login', { method: 'POST', body: { email: `verify-v-${STAMP}@local`, password: newViewer.data.initialPassword } });
  check('停用账号无法登录（401）', disabledLogin.status === 401);
  const delNv = await apiAs(ADMIN_SID, `/api/admin/users?id=${encodeURIComponent(nvId)}`, { method: 'DELETE' });
  check('删除临时 viewer', delNv.status === 200);

  // ---------- 8. 修改密码 ----------
  const originalPw = resolveCredentials('admin').password;
  const tmpPw = 'Admin-Tmp-Pass-987';
  const chg = await apiAs(ADMIN_SID, '/api/auth/password', { method: 'POST', body: { currentPassword: originalPw, newPassword: tmpPw } });
  check('管理员修改密码', chg.status === 200);
  const oldPwLogin = await raw('/api/auth/login', { method: 'POST', body: { email: 'admin@local', password: originalPw } });
  check('旧密码登录失败（401）', oldPwLogin.status === 401);
  const newPwLogin = await loginStudio({ email: 'admin@local', password: tmpPw });
  check('新密码登录成功', newPwLogin.me?.user?.role === 'superadmin');
  const chgBack = await apiAs(newPwLogin.sid, '/api/auth/password', { method: 'POST', body: { currentPassword: tmpPw, newPassword: originalPw } });
  check('密码改回初始值（恢复测试环境）', chgBack.status === 200);
  const wrongCurrent = await apiAs(newPwLogin.sid, '/api/auth/password', { method: 'POST', body: { currentPassword: 'nope', newPassword: 'whatever-123' } });
  check('错误的当前密码 → 400', wrongCurrent.status === 400);

  // ---------- 9. UI 门禁（无头 Chrome） ----------
  await uiChecks({
    viewerEmail: viewerCred.email,
    viewerPassword: viewerCred.password,
    editorEmail: editorCred.email,
    editorPassword: editorCred.password,
    adminEmail: 'admin@local',
    adminPassword: originalPw,
    factoryScene,
  });

  // ---------- 10. 清理 ----------
  // 注意：第 8 步改密会失效旧会话，清理必须用全新登录（此时密码已恢复为初始值）
  const { auth: finAuth, errors: cleanupErrors } = await cleanupTempData();
  check('清理：临时数据删除请求成功', cleanupErrors.length === 0, cleanupErrors.join('; '));
  const tResp = await apiAs(finAuth.sid, '/api/admin/tenants');
  check('清理：临时租户已删除', tResp.status === 200 && !(tResp.data.tenants || []).some((t) => t.id === T1),
    `list HTTP ${tResp.status}`);
  const uResp = await apiAs(finAuth.sid, '/api/admin/users');
  check('清理：临时用户已删除', uResp.status === 200 && !(uResp.data.users || []).some((u) => u.email.includes(STAMP)),
    `list HTTP ${uResp.status}`);
}

// 用全新管理员会话清理临时用户/租户/场景文件（首次登录后密码已恢复为初始值）
async function cleanupTempData() {
  const auth = await loginStudio();
  const errors = [];
  for (const email of cleanup.users) {
    const list = (await apiAs(auth.sid, '/api/admin/users')).data.users || [];
    const u = list.find((x) => x.email === email);
    if (!u) continue;
    const res = await apiAs(auth.sid, `/api/admin/users?id=${encodeURIComponent(u.id)}`, { method: 'DELETE' });
    if (res.status !== 200 && res.status !== 404) errors.push(`user ${email} -> HTTP ${res.status}`);
  }
  for (const id of cleanup.tenants) {
    const res = await apiAs(auth.sid, `/api/admin/tenants?id=${id}`, { method: 'DELETE' });
    if (res.status !== 200 && res.status !== 404) errors.push(`tenant ${id} -> HTTP ${res.status}`);
  }
  for (const file of cleanup.sceneFiles) {
    try { fs.rmSync(file, { force: true }); } catch { /* ignore */ }
    // 场景位于 tenants/<id>/ 时，顺带删除空目录（非空会失败，忽略）
    const dir = path.dirname(file);
    if (dir.includes(`scenes${path.sep}tenants${path.sep}`)) {
      try { fs.rmdirSync(dir); } catch { /* 非空或已删，忽略 */ }
    }
  }
  return { auth, errors };
}

async function uiChecks({ viewerEmail, viewerPassword, editorEmail, editorPassword, adminEmail, adminPassword, factoryScene }) {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: [
      '--no-first-run',
      '--disable-extensions',
      '--enable-unsafe-swiftshader',
      '--use-angle=swiftshader',
      '--window-size=1680,1050',
    ],
    defaultViewport: { width: 1680, height: 1050 },
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 300)));

  async function uiLogin(email, password) {
    await page.waitForSelector('[data-testid=login-form]', { timeout: 20000 });
    const setInput = async (selector, value) => {
      await page.click(selector);
      await page.keyboard.down('Control');
      await page.keyboard.press('KeyA');
      await page.keyboard.up('Control');
      await page.keyboard.press('Backspace');
      await page.type(selector, value);
    };
    await setInput('[data-testid=login-email]', email);
    await setInput('[data-testid=login-password]', password);
    await page.click('[data-testid=login-submit]');
    // 登录失败时快速失败，而不是等满 90 秒
    await page.waitForFunction(
      () => document.body.dataset.studioReady === '1'
        || (document.querySelector('[data-testid=login-error]')?.textContent || '').trim() !== '',
      { timeout: 90000 },
    );
    const loginErr = await page.evaluate(
      () => (document.querySelector('[data-testid=login-error]')?.textContent || '').trim(),
    );
    if (loginErr) throw new Error(`UI 登录失败（${email}）：${loginErr}`);
    await page.waitForFunction(() => document.body.dataset.studioReady === '1', { timeout: 90000 });
  }

  async function uiLogout() {
    await page.click('[data-testid=logout]');
    await page.waitForFunction(
      () => document.body.dataset.authReady === '1' && document.body.dataset.authLoggedIn === '0',
      { timeout: 30000 },
    );
  }

  try {
    // 9.1 无会话 → 登录门禁
    await page.goto(STUDIO + '/', { waitUntil: 'networkidle2', timeout: 90000 });
    await page.waitForFunction(() => document.body.dataset.authReady === '1', { timeout: 30000 });
    const gate = await page.evaluate(() => ({
      form: Boolean(document.querySelector('[data-testid=login-form]')),
      loggedIn: document.body.dataset.authLoggedIn,
      studioReady: document.body.dataset.studioReady || '',
      shell: Boolean(document.querySelector('.studio-shell')),
    }));
    check('UI：未登录显示登录页且无编辑器', gate.form && gate.loggedIn === '0' && !gate.shell && gate.studioReady !== '1',
      JSON.stringify(gate));

    // 9.2 viewer 登录 → 只读 UI
    await uiLogin(viewerEmail, viewerPassword);
    const viewerUi = await page.evaluate(() => ({
      role: document.body.dataset.authRole,
      save: Boolean(document.querySelector('[data-testid=save]')),
      ai: Boolean(document.querySelector('[data-testid=ai-open]')),
      admin: Boolean(document.querySelector('[data-testid=open-admin]')),
      releaseTab: [...document.querySelectorAll('.right-panel .tabs button')].some((b) => b.textContent.includes('发布')),
      rolePill: document.querySelector('[data-testid=auth-role]')?.textContent?.trim(),
    }));
    check('UI：viewer 登录后进入编辑器', viewerUi.role === 'viewer' && viewerUi.rolePill === 'viewer');
    check('UI：viewer 无保存/AI/管理按钮与发布页签',
      !viewerUi.save && !viewerUi.ai && !viewerUi.admin && !viewerUi.releaseTab, JSON.stringify(viewerUi));
    const viewerUiWrite = await page.evaluate(async (scene) => {
      const res = await fetch('/api/scene/validate', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scene }),
      });
      return res.status;
    }, factoryScene);
    check('UI：viewer 页面内写请求被服务端 403', viewerUiWrite === 403);
    await uiLogout();

    // 9.3 editor 登录 → 可写 UI、无管理入口
    await uiLogin(editorEmail, editorPassword);
    const editorUi = await page.evaluate(() => ({
      role: document.body.dataset.authRole,
      save: Boolean(document.querySelector('[data-testid=save]')),
      admin: Boolean(document.querySelector('[data-testid=open-admin]')),
      releaseTab: [...document.querySelectorAll('.right-panel .tabs button')].some((b) => b.textContent.includes('发布')),
    }));
    check('UI：editor 有保存按钮与发布页签、无管理按钮',
      editorUi.role === 'editor' && editorUi.save && editorUi.releaseTab && !editorUi.admin, JSON.stringify(editorUi));
    await uiLogout();

    // 9.4 admin 登录 → 管理面板
    await uiLogin(adminEmail, adminPassword);
    const adminUi = await page.evaluate(() => ({
      role: document.body.dataset.authRole,
      admin: Boolean(document.querySelector('[data-testid=open-admin]')),
      tenantSelect: Boolean(document.querySelector('[data-testid=tenant-select]')),
    }));
    check('UI：superadmin 有管理按钮与租户切换器', adminUi.role === 'superadmin' && adminUi.admin && adminUi.tenantSelect,
      JSON.stringify(adminUi));
    await page.click('[data-testid=open-admin]');
    await page.waitForSelector('[data-testid=admin-panel]', { timeout: 15000 });
    await page.waitForFunction(
      () => Boolean(document.querySelector('[data-testid="admin-user-editor@local"]')),
      { timeout: 15000 },
    );
    const adminPanel = await page.evaluate(() => ({
      tenantsTab: Boolean(document.querySelector('[data-testid=admin-tab-tenants]')),
      hasEditor: Boolean(document.querySelector('[data-testid="admin-user-editor@local"]')),
    }));
    check('UI：管理面板列出用户且超管可见租户页签', adminPanel.tenantsTab && adminPanel.hasEditor);
    await page.click('[data-testid=admin-close]');
    await uiLogout();
    const gateAgain = await page.evaluate(() => Boolean(document.querySelector('[data-testid=login-form]')));
    check('UI：退出后回到登录页', gateAgain);
    check('UI：全程无页面脚本异常', errors.length === 0, errors.join(' | ').slice(0, 300));
  } finally {
    await browser.close();
  }
}

try {
  await main();
} catch (err) {
  console.error('verify-auth 运行失败：', err && err.stack ? err.stack : err);
  process.exitCode = 1;
  // 出错也尽力清理（全新登录，避免改密后旧会话失效）
  try {
    await cleanupTempData();
    console.error('（已尝试清理临时数据）');
  } catch { /* 忽略清理失败 */ }
}

const failed = results.filter((r) => !r.pass);
console.log(`\nverify-auth: PASS ${results.length - failed.length} / ${results.length}`);
if (failed.length) {
  console.log('失败项：');
  for (const f of failed) console.log(` - ${f.name}${f.detail ? `：${f.detail}` : ''}`);
  process.exit(1);
}
process.exit(0);
