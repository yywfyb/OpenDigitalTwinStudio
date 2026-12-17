// 共享鉴权辅助（P5 权限管理 v1）：
// - 从 logs/.auth-initial-passwords.json 读取默认账号（或环境变量 DT_VERIFY_EMAIL/DT_VERIFY_PASSWORD）
// - POST /api/auth/login 取会话 Cookie（dt_studio_sid）
// - wrapStudioFetch：给宿主机 fetch 的 5190 请求附加 Cookie + X-DT-Studio
// - setBrowserCookie（puppeteer）/ setCdpCookie（原生 CDP）：把会话注入浏览器
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const COOKIE_NAME = 'dt_studio_sid';

export function studioBase() {
  return process.env.STUDIO_URL || 'http://127.0.0.1:5190';
}

function readInitialAccounts() {
  const file = path.join(PROJECT_ROOT, 'logs', '.auth-initial-passwords.json');
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(data.accounts) ? data.accounts : [];
  } catch {
    return [];
  }
}

// 优先级：DT_VERIFY_EMAIL/DT_VERIFY_PASSWORD > 初始密码文件中的 admin@local > 初始密码文件第一个可用账号
export function resolveCredentials(role = 'admin') {
  const envEmail = String(process.env.DT_VERIFY_EMAIL || '').trim();
  const envPassword = String(process.env.DT_VERIFY_PASSWORD || '');
  if (envEmail && envPassword) return { email: envEmail, password: envPassword };

  const accounts = readInitialAccounts();
  const preferred = role === 'editor' ? 'editor@local' : role === 'viewer' ? 'viewer@local' : 'admin@local';
  const pick = accounts.find((a) => a.email === preferred && a.password && !a.password.startsWith('('))
    || accounts.find((a) => a.password && !a.password.startsWith('('));
  if (pick) return { email: pick.email, password: pick.password };

  // 环境变量提供过密码但文件里是占位符时，尝试对应的 DT_AUTH_*（同一进程一般没有，仅提示）
  throw new Error(
    '无法获得 Studio 测试账号密码：请确认 Studio 已启动过一次并生成 logs/.auth-initial-passwords.json，'
    + '或者设置环境变量 DT_VERIFY_EMAIL / DT_VERIFY_PASSWORD。',
  );
}

function cookieFromResponse(res) {
  const getSetCookie = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : null;
  const rawCookies = getSetCookie || [res.headers.get('set-cookie') || ''];
  for (const raw of rawCookies) {
    const match = new RegExp(`${COOKIE_NAME}=([^;\\s]+)`).exec(String(raw || ''));
    if (match) return match[1];
  }
  return '';
}

export async function loginStudio({ baseUrl = studioBase(), email, password } = {}) {
  const creds = email && password ? { email, password } : resolveCredentials();
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(creds),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Studio 登录失败（HTTP ${res.status}）：${data.error || 'unknown'}（账号 ${creds.email}）`);
  }
  const sid = cookieFromResponse(res);
  if (!sid) throw new Error('登录成功但响应未返回会话 Cookie');
  return { sid, me: data, baseUrl, email: creds.email };
}

// 给宿主机全局 fetch 附加会话（只影响指向 Studio 的请求），返回 restore()
export function wrapStudioFetch(sid, baseUrl = studioBase()) {
  const native = globalThis.fetch;
  globalThis.fetch = (input, init = {}) => {
    const url = typeof input === 'string' ? input : (input && input.url);
    if (typeof url === 'string' && url.startsWith(baseUrl)) {
      const headers = new Headers(init.headers || {});
      if (!headers.has('cookie')) headers.set('cookie', `${COOKIE_NAME}=${sid}`);
      if (!headers.has('x-dt-studio')) headers.set('x-dt-studio', '1');
      init = { ...init, headers };
    }
    return native(input, init);
  };
  return () => { globalThis.fetch = native; };
}

// puppeteer-core：注入会话 Cookie（在 page.goto 之前调用）
export async function setBrowserCookie(browser, sid, baseUrl = studioBase()) {
  await browser.setCookie({ name: COOKIE_NAME, value: sid, url: baseUrl + '/' });
  try {
    // 同时兼容 localhost 访问方式
    const u = new URL(baseUrl);
    if (u.hostname === '127.0.0.1') {
      await browser.setCookie({ name: COOKIE_NAME, value: sid, url: baseUrl.replace('127.0.0.1', 'localhost') + '/' });
    }
  } catch {
    // 忽略重复注入失败
  }
}

// 原生 CDP：注入会话 Cookie（Page.navigate 之前调用）
export async function setCdpCookie(cdp, sid, baseUrl = studioBase()) {
  await cdp.send('Network.setCookie', { name: COOKIE_NAME, value: sid, url: baseUrl + '/' });
}

// 一步到位：登录 + 返回 { sid, me }；供脚本顶部调用
export async function setupStudioAuth(options = {}) {
  const auth = await loginStudio(options);
  wrapStudioFetch(auth.sid, auth.baseUrl);
  return auth;
}
