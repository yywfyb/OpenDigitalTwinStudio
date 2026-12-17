// P4-M6 运行时配置：发布包内 runtime-config.json 或宿主注入的 window.__DT_CONFIG__。
// 开发态没有配置文件时回退现有 localhost 默认值，行为不变。
const DEFAULTS = {
  schema: 'dt-runtime-config@1',
  title: '',
  defaultScene: 'scenes/factory.scene.json',
  demo: false,
  tbRest: 'http://localhost:8080',
  tbWs: 'ws://localhost:8080/api/ws',
  mqttWs: '',
  studioBase: '',
  aiBase: '',
  releaseId: '',
  version: '',
  buildTime: '',
};

const URL_KEYS = ['tbRest', 'tbWs', 'mqttWs', 'studioBase', 'aiBase'];

function isObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function cleanScenePath(value, fallback) {
  const text = String(value || '').trim();
  if (!text) return fallback;
  if (/^(?:[a-z]+:)?\/\//i.test(text) || text.startsWith('javascript:')) return fallback;
  if (text.includes('..') || text.startsWith('/')) return fallback;
  if (!/^[A-Za-z0-9._/-]+\.scene\.json$/i.test(text)) return fallback;
  return text;
}

function cleanUrl(value) {
  return typeof value === 'string' ? value.trim().slice(0, 300) : '';
}

function pick(source) {
  const out = {};
  if (!isObject(source)) return out;
  if (typeof source.title === 'string') out.title = source.title.trim().slice(0, 120);
  if (source.defaultScene !== undefined) out.defaultScene = cleanScenePath(source.defaultScene, DEFAULTS.defaultScene);
  if (typeof source.demo === 'boolean') out.demo = source.demo;
  if (typeof source.releaseId === 'string') out.releaseId = source.releaseId.slice(0, 80);
  if (typeof source.version === 'string') out.version = source.version.slice(0, 40);
  if (typeof source.buildTime === 'string') out.buildTime = source.buildTime.slice(0, 40);
  for (const key of URL_KEYS) {
    if (source[key] !== undefined) out[key] = cleanUrl(source[key]);
  }
  return out;
}

export async function loadRuntimeConfig() {
  let fileConfig = null;
  try {
    const res = await fetch('runtime-config.json', { cache: 'no-store' });
    if (res.ok) {
      const type = String(res.headers.get('content-type') || '');
      if (type.includes('json') || /^\s*\{/.test(await res.clone().text().catch(() => ''))) {
        fileConfig = await res.json();
      }
    }
  } catch (_) { /* 开发态无配置文件，走默认值 */ }

  const inline = typeof window !== 'undefined' ? window.__DT_CONFIG__ : null;
  const config = {
    ...DEFAULTS,
    ...pick(fileConfig),
    ...pick(inline),
  };
  if (typeof window !== 'undefined') {
    window.__DT_CONFIG_RESOLVED__ = config;
  }
  if (config.title && typeof document !== 'undefined') document.title = config.title;
  return config;
}

export { DEFAULTS as RUNTIME_CONFIG_DEFAULTS };
