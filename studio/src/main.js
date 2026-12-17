import { createApp } from 'vue';
import App from './App.vue';
import './styles.css';

// 统一给同源 /api/ 请求附加 X-DT-Studio 头（会话 Cookie 的 CSRF 同源校验）；
// 任何 API 返回 401 时广播事件，App 退回登录页。
const nativeFetch = window.fetch.bind(window);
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

createApp(App).mount('#app');
