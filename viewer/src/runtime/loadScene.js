// 场景加载：fetch scene.json + JSON Schema v1，Ajv 运行时校验。
// 校验失败会抛出带 instancePath 的错误，由 main.js 显示在页面上。
import Ajv2020 from 'ajv/dist/2020.js';

const SCHEMA_URL = 'schemas/scene.schema.json';
const LOCAL_PREFIX = 'demo-local:';
const LOCAL_KEY_PREFIX = 'odts-demo:scene:';
let schemaPromise = null;

// 场景里的资产路径（/models/xxx.glb、/assets/...）统一改为「相对文档根」，
// 这样同一份 scene.json 在本机根路径、GitHub Pages 子路径（/OpenDigitalTwinStudio/）、
// 发布包（发布中心导出）中都能正确解析
export function toBaseRelative(url) {
  if (typeof url !== 'string') return url;
  return url.startsWith('/') ? url.slice(1) : url;
}

const ASSET_PREFIXES = ['/models/', '/assets/'];

function normalizeAssetUrls(json) {
  const keys = ['gltf', 'obj', 'stl', 'fbx', 'pointcloud'];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    for (const key of keys) {
      const cfg = node[key];
      if (cfg && typeof cfg.url === 'string') cfg.url = toBaseRelative(cfg.url);
    }
    if (Array.isArray(node.nodes)) node.nodes.forEach(walk);
  };
  if (json && Array.isArray(json.nodes)) json.nodes.forEach(walk);
  // 其它资产引用（材质纹理 /assets/textures/...、2D 组件图片 src 等）同样按「相对文档根」解析，
  // 否则部署在子路径下时根绝对路径会指向域名根目录而 404。
  const walkValues = (value) => {
    if (typeof value === 'string') {
      return ASSET_PREFIXES.some((p) => value.startsWith(p)) ? toBaseRelative(value) : value;
    }
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) value[i] = walkValues(value[i]);
      return value;
    }
    if (value && typeof value === 'object') {
      for (const k of Object.keys(value)) value[k] = walkValues(value[k]);
    }
    return value;
  };
  if (json && typeof json === 'object') walkValues(json);
  return json;
}

function loadSchema() {
  if (!schemaPromise) {
    schemaPromise = fetch(SCHEMA_URL, { cache: 'no-cache' }).then((res) => {
      if (!res.ok) throw new Error(`schema 加载失败: ${SCHEMA_URL} HTTP ${res.status}`);
      return res.json();
    });
  }
  return schemaPromise;
}

function validateSceneJson(schema, json, label) {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  const validate = ajv.compile(schema);
  if (!validate(json)) {
    const detail = (validate.errors || [])
      .slice(0, 8)
      .map((e) => `${e.instancePath || '/'} ${e.message}`)
      .join('; ');
    throw new Error(`scene 校验失败（${label}）：${detail}`);
  }
  console.info('[runtime] scene.json 通过 v1 schema 校验:', label);
  return { json, schemaUrl: SCHEMA_URL };
}

export async function loadScene(url) {
  // 静态演示版（GitHub Pages）Studio 把用户保存的场景放在浏览器 localStorage，
  // 通过 ?scene=demo-local:<file> 传给 Runtime；本地不存在时回退到同目录静态 scenes/<file>。
  // 普通 URL（scenes/xxx.scene.json 等）不进入此分支，行为与之前完全一致。
  if (typeof url === 'string' && url.startsWith(LOCAL_PREFIX)) {
    const file = url.slice(LOCAL_PREFIX.length).split('/').pop();
    const schema = await loadSchema();
    let raw = null;
    try {
      raw = localStorage.getItem(LOCAL_KEY_PREFIX + file);
    } catch (_) { /* localStorage 不可用（隐私模式等）按未保存处理 */ }
    if (raw) {
      let json;
      try {
        json = JSON.parse(raw);
      } catch (e) {
        throw new Error(`本地场景解析失败（${url}）：${e.message}`);
      }
      // 先按规范形态（/models/、/assets/ 绝对路径）做 schema 校验，再转成相对文档根
      // （schema 的纹理 pattern 只认 /assets/... 形态）
      const validated = validateSceneJson(schema, json, url);
      normalizeAssetUrls(validated.json);
      return validated;
    }
    if (/^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/.test(file) && !file.startsWith('__')) {
      return loadScene('scenes/' + file);
    }
    throw new Error(`本地场景不存在：${url}（请先在 Studio 静态演示版中点击「保存」或「保存并应用 Runtime」，并确认浏览器未禁用本地存储）`);
  }

  const [schema, res] = await Promise.all([
    loadSchema(),
    fetch(url, { cache: 'no-cache' }),
  ]);
  if (!res.ok) throw new Error(`scene 加载失败: ${url} HTTP ${res.status}`);
  const json = await res.json();
  // 先校验（规范路径）再相对化，理由同 demo-local 分支
  const validated = validateSceneJson(schema, json, url);
  normalizeAssetUrls(validated.json);
  return validated;
}
