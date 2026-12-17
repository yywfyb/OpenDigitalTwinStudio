<script setup>
// 管理面板（admin / superadmin）：用户、租户、API 令牌、修改自己的密码。
// 所有操作都走 /api/admin/*，权限由服务端 auth.mjs 强制校验，这里只是界面。
import { computed, ref, watch } from 'vue';
import { authState, changePassword } from '../editor/authStore.js';

const emit = defineEmits(['close']);

const tab = ref('users');
const error = ref('');
const notice = ref('');
const users = ref([]);
const tenants = ref([]);
const tokens = ref([]);
const loading = ref(false);

// 新用户表单
const newUser = ref({ email: '', name: '', role: 'editor', tenantId: '', password: '' });
// 新租户表单
const newTenant = ref({ id: '', name: '' });
// 新令牌表单
const newToken = ref({ name: '', role: 'editor', tenantId: '' });
const createdToken = ref(''); // 明文只显示一次
const createdPassword = ref('');
// 改密表单
const pwd = ref({ current: '', next: '', confirm: '' });

const isSuper = computed(() => authState.user?.role === 'superadmin');
const myId = computed(() => authState.user?.id || '');
const assignableRoles = computed(() => (
  isSuper.value ? ['viewer', 'editor', 'admin', 'superadmin'] : ['viewer', 'editor']
));

async function api(path, options = {}) {
  const res = await fetch(path, options);
  let data = {};
  try { data = await res.json(); } catch { data = {}; }
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function fail(err) {
  error.value = err && err.message ? err.message : String(err);
  notice.value = '';
}
function ok(text) {
  notice.value = text;
  error.value = '';
}

async function refreshAll() {
  loading.value = true;
  error.value = '';
  try {
    const [u, t, k] = await Promise.all([
      api('/api/admin/users'),
      api('/api/admin/tenants'),
      api('/api/admin/tokens'),
    ]);
    users.value = u.users || [];
    tenants.value = t.tenants || [];
    tokens.value = k.tokens || [];
  } catch (err) {
    fail(err);
  } finally {
    loading.value = false;
  }
}

watch(tab, () => { error.value = ''; notice.value = ''; });
refreshAll();

async function createUser() {
  try {
    const body = {
      email: newUser.value.email.trim(),
      name: newUser.value.name.trim(),
      role: newUser.value.role,
    };
    if (isSuper.value && newUser.value.role !== 'superadmin') {
      body.tenantId = newUser.value.tenantId || authState.activeTenantId || 'default';
    }
    if (newUser.value.password) body.password = newUser.value.password;
    const data = await api('/api/admin/users', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    createdPassword.value = data.initialPassword || '';
    newUser.value = { email: '', name: '', role: 'editor', tenantId: '', password: '' };
    ok(`用户已创建：${data.user?.email || body.email}${data.initialPassword ? '（初始密码见上方，仅显示一次）' : ''}`);
    await refreshAll();
  } catch (err) {
    fail(err);
  }
}

async function patchUser(user, patch) {
  try {
    await api(`/api/admin/users?id=${encodeURIComponent(user.id)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    });
    ok(`已更新：${user.email}`);
    await refreshAll();
  } catch (err) {
    fail(err);
  }
}

async function resetPassword(user) {
  const next = window.prompt(`为 ${user.email} 设置新密码（至少 8 位，将注销其所有会话）：`, '');
  if (!next) return;
  await patchUser(user, { password: next });
}

async function toggleDisabled(user) {
  await patchUser(user, { disabled: !user.disabled });
}

async function deleteUser(user) {
  if (!window.confirm(`删除用户 ${user.email}？该操作不可撤销。`)) return;
  try {
    await api(`/api/admin/users?id=${encodeURIComponent(user.id)}`, { method: 'DELETE' });
    ok(`已删除：${user.email}`);
    await refreshAll();
  } catch (err) {
    fail(err);
  }
}

async function createTenant() {
  try {
    const body = { name: newTenant.value.name.trim() };
    if (newTenant.value.id.trim()) body.id = newTenant.value.id.trim();
    const data = await api('/api/admin/tenants', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    newTenant.value = { id: '', name: '' };
    ok(`租户已创建：${data.tenant?.id}`);
    await refreshAll();
  } catch (err) {
    fail(err);
  }
}

async function toggleTenantDisabled(t) {
  try {
    await api(`/api/admin/tenants?id=${encodeURIComponent(t.id)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ disabled: !t.disabled }),
    });
    ok(`${t.disabled ? '已启用' : '已停用'}租户：${t.id}`);
    await refreshAll();
  } catch (err) {
    fail(err);
  }
}

async function deleteTenant(t) {
  if (!window.confirm(`删除租户 ${t.id}？租户必须无用户。`)) return;
  try {
    await api(`/api/admin/tenants?id=${encodeURIComponent(t.id)}`, { method: 'DELETE' });
    ok(`已删除租户：${t.id}`);
    await refreshAll();
  } catch (err) {
    fail(err);
  }
}

async function createToken() {
  try {
    const body = {
      name: newToken.value.name.trim(),
      role: newToken.value.role,
    };
    if (isSuper.value) body.tenantId = newToken.value.tenantId || authState.activeTenantId || 'default';
    const data = await api('/api/admin/tokens', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    createdToken.value = data.plaintext || '';
    newToken.value = { name: '', role: 'editor', tenantId: '' };
    ok('API 令牌已创建（明文仅显示一次）');
    await refreshAll();
  } catch (err) {
    fail(err);
  }
}

async function deleteToken(t) {
  if (!window.confirm(`删除令牌 ${t.name}（${t.id}）？使用该令牌的 MCP 客户端将立即失去访问权。`)) return;
  try {
    await api(`/api/admin/tokens?id=${encodeURIComponent(t.id)}`, { method: 'DELETE' });
    ok(`已删除令牌：${t.name}`);
    await refreshAll();
  } catch (err) {
    fail(err);
  }
}

async function submitPassword() {
  if (pwd.value.next !== pwd.value.confirm) {
    error.value = '两次输入的新密码不一致';
    return;
  }
  try {
    await changePassword(pwd.value.current, pwd.value.next);
    pwd.value = { current: '', next: '', confirm: '' };
    ok('密码已修改（其它设备的会话已注销）');
  } catch (err) {
    fail(err);
  }
}
</script>

<template>
  <div class="script-modal-mask" data-testid="admin-panel">
    <div class="script-modal admin-modal">
      <div class="script-modal-head">
        <strong>权限管理</strong>
        <span class="hint dim">
          {{ authState.user?.email }} · {{ authState.user?.role }} · 租户 {{ authState.activeTenantId || '—' }}
        </span>
        <button class="ghost mini" data-testid="admin-close" @click="emit('close')">关闭</button>
      </div>

      <nav class="tabs tabs-mini admin-tabs">
        <button data-testid="admin-tab-users" :class="{ active: tab === 'users' }" @click="tab = 'users'">用户</button>
        <button v-if="isSuper" data-testid="admin-tab-tenants" :class="{ active: tab === 'tenants' }" @click="tab = 'tenants'">租户</button>
        <button data-testid="admin-tab-tokens" :class="{ active: tab === 'tokens' }" @click="tab = 'tokens'">API 令牌</button>
        <button data-testid="admin-tab-password" :class="{ active: tab === 'password' }" @click="tab = 'password'">我的密码</button>
        <span class="grow"></span>
        <button class="ghost mini" :disabled="loading" @click="refreshAll">{{ loading ? '刷新中…' : '刷新' }}</button>
      </nav>

      <div class="admin-body">
        <div v-if="error" class="login-error" data-testid="admin-error">{{ error }}</div>
        <div v-if="notice" class="admin-notice" data-testid="admin-notice">{{ notice }}</div>
        <div v-if="createdPassword" class="admin-secret">
          新用户初始密码（仅显示一次）：<b class="mono" data-testid="admin-created-password">{{ createdPassword }}</b>
        </div>
        <div v-if="createdToken" class="admin-secret">
          API 令牌明文（仅显示一次，请保存到 mcp/config.json 的 apiToken 或环境变量 DT_MCP_API_TOKEN）：
          <b class="mono" data-testid="admin-created-token">{{ createdToken }}</b>
        </div>

        <!-- 用户 -->
        <template v-if="tab === 'users'">
          <div class="admin-form">
            <input v-model="newUser.email" data-testid="admin-new-email" placeholder="邮箱，如 alice@local" class="mono" spellcheck="false" />
            <input v-model="newUser.name" placeholder="显示名（可选）" />
            <select v-model="newUser.role" data-testid="admin-new-role">
              <option v-for="r in assignableRoles" :key="r" :value="r">{{ r }}</option>
            </select>
            <select v-if="isSuper && newUser.role !== 'superadmin'" v-model="newUser.tenantId" data-testid="admin-new-tenant">
              <option value="">当前租户（{{ authState.activeTenantId }}）</option>
              <option v-for="t in tenants" :key="t.id" :value="t.id">{{ t.id }}</option>
            </select>
            <input v-model="newUser.password" placeholder="初始密码（留空自动生成）" />
            <button class="primary" data-testid="admin-create-user" @click="createUser">创建用户</button>
          </div>

          <table class="admin-table">
            <thead>
              <tr><th>邮箱</th><th>名称</th><th>角色</th><th>租户</th><th>状态</th><th>操作</th></tr>
            </thead>
            <tbody>
              <tr v-for="u in users" :key="u.id" :data-testid="`admin-user-${u.email}`">
                <td class="mono">{{ u.email }}<span v-if="u.id === myId" class="dim">（我）</span></td>
                <td>{{ u.name }}</td>
                <td>
                  <select
                    :value="u.role"
                    :disabled="u.role === 'superadmin' && !isSuper"
                    @change="patchUser(u, { role: $event.target.value })"
                  >
                    <option v-for="r in assignableRoles" :key="r" :value="r">{{ r }}</option>
                  </select>
                </td>
                <td class="mono">{{ u.tenantId || '—' }}</td>
                <td>{{ u.disabled ? '已停用' : '正常' }}</td>
                <td class="admin-actions">
                  <button class="ghost mini" @click="resetPassword(u)">重置密码</button>
                  <button class="ghost mini" @click="toggleDisabled(u)">{{ u.disabled ? '启用' : '停用' }}</button>
                  <button v-if="isSuper" class="ghost mini danger" @click="deleteUser(u)">删除</button>
                </td>
              </tr>
            </tbody>
          </table>
          <div class="script-note">
            admin 可管理本租户的 viewer/editor；superadmin 可跨租户管理全部用户与租户。
          </div>
        </template>

        <!-- 租户 -->
        <template v-else-if="tab === 'tenants'">
          <div class="admin-form">
            <input v-model="newTenant.id" placeholder="租户 id（可选，小写字母/数字/连字符）" class="mono" spellcheck="false" />
            <input v-model="newTenant.name" placeholder="租户名称" />
            <button class="primary" data-testid="admin-create-tenant" @click="createTenant">创建租户</button>
          </div>
          <table class="admin-table">
            <thead><tr><th>id</th><th>名称</th><th>用户数</th><th>状态</th><th>操作</th></tr></thead>
            <tbody>
              <tr v-for="t in tenants" :key="t.id" :data-testid="`admin-tenant-${t.id}`">
                <td class="mono">{{ t.id }}</td>
                <td>{{ t.name }}</td>
                <td>{{ t.users ?? '—' }}</td>
                <td>{{ t.disabled ? '已停用' : '正常' }}</td>
                <td class="admin-actions">
                  <button v-if="t.id !== 'default'" class="ghost mini" @click="toggleTenantDisabled(t)">{{ t.disabled ? '启用' : '停用' }}</button>
                  <button v-if="t.id !== 'default'" class="ghost mini danger" @click="deleteTenant(t)">删除</button>
                </td>
              </tr>
            </tbody>
          </table>
          <div class="script-note">默认租户 default 承载历史数据（扁平路径），不可停用或删除。</div>
        </template>

        <!-- API 令牌 -->
        <template v-else-if="tab === 'tokens'">
          <div class="admin-form">
            <input v-model="newToken.name" data-testid="admin-token-name" placeholder="令牌名称，如 mcp-tenant-a" />
            <select v-model="newToken.role">
              <option value="viewer">viewer（只读）</option>
              <option value="editor">editor（读写）</option>
            </select>
            <select v-if="isSuper" v-model="newToken.tenantId">
              <option value="">当前租户（{{ authState.activeTenantId }}）</option>
              <option v-for="t in tenants" :key="t.id" :value="t.id">{{ t.id }}</option>
            </select>
            <button class="primary" data-testid="admin-create-token" @click="createToken">创建令牌</button>
          </div>
          <table class="admin-table">
            <thead><tr><th>名称</th><th>角色</th><th>租户</th><th>创建时间</th><th>操作</th></tr></thead>
            <tbody>
              <tr v-for="t in tokens" :key="t.id">
                <td>{{ t.name }}</td>
                <td>{{ t.role }}</td>
                <td class="mono">{{ t.tenantId }}</td>
                <td class="dim">{{ t.createdAt }}</td>
                <td class="admin-actions">
                  <button class="ghost mini danger" @click="deleteToken(t)">删除</button>
                </td>
              </tr>
            </tbody>
          </table>
          <div class="script-note">MCP 写操作使用 default 租户的服务密钥（data/auth/mcp-service.key）或这里创建的租户令牌。</div>
        </template>

        <!-- 我的密码 -->
        <template v-else-if="tab === 'password'">
          <div class="admin-form vertical">
            <input v-model="pwd.current" type="password" autocomplete="current-password" placeholder="当前密码" />
            <input v-model="pwd.next" type="password" autocomplete="new-password" placeholder="新密码（至少 8 位）" />
            <input v-model="pwd.confirm" type="password" autocomplete="new-password" placeholder="重复新密码" />
            <button class="primary" data-testid="admin-change-password" @click="submitPassword">修改密码</button>
          </div>
          <div class="script-note">修改后其它设备的会话会被注销；当前会话保持有效。</div>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.admin-modal { width: min(980px, 94vw); height: min(720px, 90vh); }
.admin-tabs { flex: none; padding: 4px 10px 0; }
.admin-body {
  flex: 1;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
}
.admin-form { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.admin-form.vertical { flex-direction: column; align-items: stretch; max-width: 360px; }
.admin-form input { min-width: 150px; padding: 6px 8px; font-size: 12px; }
.admin-form select { padding: 6px 8px; font-size: 12px; }
.admin-table { width: 100%; border-collapse: collapse; font-size: 12px; }
.admin-table th {
  text-align: left;
  color: var(--muted);
  font-size: 11px;
  padding: 5px 8px;
  border-bottom: 1px solid var(--line);
}
.admin-table td { padding: 5px 8px; border-bottom: 1px solid var(--line-soft); }
.admin-table select { font-size: 11.5px; padding: 3px 5px; }
.admin-actions { display: flex; gap: 5px; flex-wrap: wrap; }
.admin-notice {
  color: #9fe0b0;
  background: rgba(20, 90, 40, .22);
  border: 1px solid rgba(120, 220, 150, .3);
  border-radius: 6px;
  padding: 6px 10px;
  font-size: 12px;
}
.admin-secret {
  color: #ffd479;
  background: rgba(120, 90, 10, .22);
  border: 1px solid rgba(255, 200, 90, .35);
  border-radius: 6px;
  padding: 7px 10px;
  font-size: 12px;
  word-break: break-all;
}
.danger { color: #ff9a9a; }
</style>
