<script setup>
// 登录页：本地账号（scrypt 哈希存储），会话 Cookie；默认初始密码见 logs/.auth-initial-passwords.json
import { ref } from 'vue';
import { authState, login } from '../editor/authStore.js';

const email = ref('admin@local');
const password = ref('');
const showPwd = ref(false);

async function submit() {
  if (authState.busy) return;
  await login(email.value.trim(), password.value);
}
</script>

<template>
  <div class="login-mask">
    <form class="login-card" data-testid="login-form" @submit.prevent="submit">
      <div class="login-brand">
        <div class="brand-title">OpenDigitalTwinStudio <span>数字孪生平台</span></div>
        <div class="login-sub">权限与多租户 v1 · 请登录后使用管理端</div>
      </div>

      <label class="login-field">
        <span>邮箱</span>
        <input v-model="email" data-testid="login-email" type="text" autocomplete="username" spellcheck="false" placeholder="admin@local" />
      </label>

      <label class="login-field">
        <span>密码</span>
        <div class="login-pwd-row">
          <input
            v-model="password"
            data-testid="login-password"
            :type="showPwd ? 'text' : 'password'"
            autocomplete="current-password"
            placeholder="初始密码见 logs/.auth-initial-passwords.json"
          />
          <button type="button" class="ghost mini" @click="showPwd = !showPwd">{{ showPwd ? '隐藏' : '显示' }}</button>
        </div>
      </label>

      <div v-if="authState.error" class="login-error" data-testid="login-error">{{ authState.error }}</div>

      <button type="submit" class="primary login-submit" data-testid="login-submit" :disabled="authState.busy || !password">
        {{ authState.busy ? '登录中…' : '登录' }}
      </button>

      <div class="login-note">
        默认账号：<b class="mono">admin@local</b>（超级管理员）、<b class="mono">editor@local</b>、<b class="mono">viewer@local</b>。
        首次启动生成的随机密码在项目 <span class="mono">logs/.auth-initial-passwords.json</span>；
        忘记密码可停止 Studio 后运行 <span class="mono">node studio/server/auth-cli.mjs list</span>。
      </div>
    </form>
  </div>
</template>

<style scoped>
.login-mask {
  position: fixed;
  inset: 0;
  z-index: 2000;
  display: flex;
  align-items: center;
  justify-content: center;
  background: radial-gradient(circle at 30% 20%, #0d1c2c, #05090f 70%);
}
.login-card {
  width: min(420px, 92vw);
  display: flex;
  flex-direction: column;
  gap: 14px;
  background: var(--panel);
  border: 1px solid #274866;
  border-radius: 12px;
  box-shadow: 0 24px 80px rgba(0, 0, 0, .55);
  padding: 26px 26px 20px;
}
.login-brand { display: flex; flex-direction: column; gap: 4px; margin-bottom: 4px; }
.login-sub { color: var(--dim); font-size: 11.5px; }
.login-field { display: flex; flex-direction: column; gap: 5px; font-size: 11.5px; color: var(--muted); }
.login-field input { width: 100%; padding: 8px 10px; font-size: 13px; }
.login-pwd-row { display: flex; gap: 6px; }
.login-pwd-row input { flex: 1; }
.login-error {
  color: #ff9a9a;
  background: rgba(120, 20, 20, .25);
  border: 1px solid rgba(255, 110, 110, .35);
  border-radius: 6px;
  padding: 7px 10px;
  font-size: 12px;
}
.login-submit { width: 100%; padding: 9px; font-size: 13.5px; }
.login-note {
  color: var(--dim);
  font-size: 10.5px;
  line-height: 1.7;
  border-top: 1px solid var(--line-soft);
  padding-top: 10px;
}
</style>
