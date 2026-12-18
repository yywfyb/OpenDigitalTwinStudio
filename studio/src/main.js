import { createApp } from 'vue';
import App from './App.vue';
import './styles.css';
import { IS_DEMO } from './editor/demoEnv.js';

const nativeFetch = window.fetch.bind(window);

if (!IS_DEMO) {
  // 统一给同源 /api/ 请求附加 X-DT-Studio 头（会话 Cookie 的 CSRF 同源校验）；
  // 任何 API 返回 401 时广播事件，App 退回登录页。
  window.fetch = (input, init = {}) => {
    const url = typeof input === 'string' ? input : (input instanceof URL ? input.href : input && input.url);
    const isApi = typeof url === 'string' && url.startsWith('/api/');
    if (isApi) {
      const headers = new Headers(init.headers || {});
      if (!headers.has('x-dt-studio')) headers.set('x-dt-studio', '1');
      init = { ...init, headers };
    }
    const promise = nativeFetch(input, init);
    if (isApi) {
      promise.then((res) => {
        if (res.status === 401) window.dispatchEvent(new CustomEvent('dt-auth-required'));
      }).catch(() => {});
    }
    return promise;
  };
} else {
  // 静态演示版（GitHub Pages 演示构建）：按需加载浏览器内演示后端，拦截同源 /api/* 请求。
  // 本地完整版（__DT_DEMO__ === false）不会加载 demoBackend 模块，也不改变任何既有行为。
  let interceptPromise = null;
  const getIntercept = () => {
    if (!interceptPromise) interceptPromise = import('./demo/demoBackend.js').then((m) => m.createDemoIntercept());
    return interceptPromise;
  };
  const apiPathOf = (input) => {
    const raw = typeof input === 'string' ? input : (input instanceof URL ? input.href : input && input.url);
    if (typeof raw !== 'string') return '';
    if (raw.startsWith('/api/')) return raw;
    try {
      const u = new URL(raw, location.href);
      if (u.origin === location.origin && u.pathname.startsWith('/api/')) return u.pathname + u.search;
    } catch (_) { /* 非法 URL 交给原生 fetch */ }
    return '';
  };
  window.fetch = (input, init = {}) => {
    const apiPath = apiPathOf(input);
    if (apiPath) return getIntercept().then((intercept) => intercept(apiPath, init));
    return nativeFetch(input, init);
  };
}

createApp(App).mount('#app');
