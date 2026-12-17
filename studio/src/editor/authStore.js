// 权限与多租户 v1：Studio 登录态、角色权限、租户切换。
// 服务端是唯一裁决方（auth.mjs authorize）；这里只做 UI 状态与门禁呈现。
import { reactive } from 'vue';

export const authState = reactive({
  ready: false, // /api/auth/me 探测完成
  user: null,
  activeTenantId: null,
  tenant: null,
  tenants: [],
  permissions: null,
  authKind: null,
  error: '',
  busy: false,
  showAdmin: false,
});

function applyMe(data) {
  authState.user = data.user || null;
  authState.activeTenantId = data.activeTenantId || null;
  authState.tenant = data.tenant || null;
  authState.tenants = Array.isArray(data.tenants) ? data.tenants : [];
  authState.permissions = data.permissions || null;
  authState.authKind = data.authKind || null;
  authState.error = '';
  syncBodyDataset();
}

function applyLoggedOut() {
  authState.user = null;
  authState.activeTenantId = null;
  authState.tenant = null;
  authState.tenants = [];
  authState.permissions = null;
  authState.authKind = null;
  authState.showAdmin = false;
  syncBodyDataset();
}

function syncBodyDataset() {
  if (typeof document === 'undefined') return;
  document.body.dataset.authReady = authState.ready ? '1' : '0';
  document.body.dataset.authUser = authState.user ? (authState.user.email || authState.user.name || '') : '';
  document.body.dataset.authRole = authState.user?.role || '';
  document.body.dataset.authTenant = authState.activeTenantId || '';
  document.body.dataset.authLoggedIn = authState.user ? '1' : '0';
}

export function isLoggedIn() {
  return Boolean(authState.user);
}

export function can(action) {
  if (!authState.permissions) return false;
  return Boolean(authState.permissions[action]);
}

async function parseResponse(res) {
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return data || {};
}

// 启动时探测会话；401 表示未登录（显示登录页）
export async function bootstrapAuth() {
  try {
    const res = await fetch('/api/auth/me', { cache: 'no-store' });
    if (res.status === 401) {
      applyLoggedOut();
    } else if (res.ok) {
      applyMe(await res.json());
    } else {
      applyLoggedOut();
    }
  } catch {
    applyLoggedOut();
  }
  authState.ready = true;
  syncBodyDataset();
  window.__DT_AUTH__ = {
    state: authState,
    isLoggedIn,
    can,
    login,
    logout,
    refresh: bootstrapAuth,
    switchTenant,
  };
  return isLoggedIn();
}

export async function login(email, password) {
  authState.busy = true;
  authState.error = '';
  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    const data = await parseResponse(res);
    if (!res.ok) {
      authState.error = data.error || (res.status === 429 ? '尝试过于频繁，请稍后再试' : `登录失败（HTTP ${res.status}）`);
      return false;
    }
    applyMe(data);
    return true;
  } catch (err) {
    authState.error = err && err.message ? err.message : String(err);
    return false;
  } finally {
    authState.busy = false;
  }
}

export async function logout() {
  try {
    await fetch('/api/auth/logout', { method: 'POST' });
  } catch {
    // 网络失败也按退出处理：本地状态清空
  }
  applyLoggedOut();
}

export async function changePassword(currentPassword, newPassword) {
  const res = await fetch('/api/auth/password', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ currentPassword, newPassword }),
  });
  const data = await parseResponse(res);
  if (!res.ok) throw new Error(data.error || `修改失败（HTTP ${res.status}）`);
  return true;
}

export async function switchTenant(tenantId) {
  const res = await fetch('/api/auth/switch-tenant', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tenantId }),
  });
  const data = await parseResponse(res);
  if (!res.ok) throw new Error(data.error || `切换租户失败（HTTP ${res.status}）`);
  applyMe(data);
  return true;
}

// 会话过期兜底：任何 API 401 都退回登录页（整页刷新，确保 Babylon 引擎干净重建）
let authRequiredInstalled = false;
export function installAuthRequiredListener() {
  if (authRequiredInstalled) return;
  authRequiredInstalled = true;
  window.addEventListener('dt-auth-required', () => {
    if (!authState.user) return;
    applyLoggedOut();
    window.location.reload();
  });
}
