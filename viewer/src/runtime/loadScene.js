// 场景加载：fetch scene.json + JSON Schema v1，Ajv 运行时校验。
// 校验失败会抛出带 instancePath 的错误，由 main.js 显示在页面上。
import Ajv2020 from 'ajv/dist/2020.js';

const SCHEMA_URL = 'schemas/scene.schema.json';
let schemaPromise = null;

// 场景里的资产路径（/models/xxx.glb、/assets/...）统一改为「相对文档根」，
// 这样同一份 scene.json 在本机根路径、GitHub Pages 子路径（/OpenDigitalTwinStudio/）、
// 发布包（发布中心导出）中都能正确解析
export function toBaseRelative(url) {
  if (typeof url !== 'string') return url;
  return url.startsWith('/') ? url.slice(1) : url;
}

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

export async function loadScene(url) {
  const [schema, res] = await Promise.all([
    loadSchema(),
    fetch(url, { cache: 'no-cache' }),
  ]);
  if (!res.ok) throw new Error(`scene 加载失败: ${url} HTTP ${res.status}`);
  const json = await res.json();
  normalizeAssetUrls(json);

  const ajv = new Ajv2020({ allErrors: true, strict: false });
  const validate = ajv.compile(schema);
  if (!validate(json)) {
    const detail = (validate.errors || [])
      .slice(0, 8)
      .map((e) => `${e.instancePath || '/'} ${e.message}`)
      .join('; ');
    throw new Error(`scene 校验失败（${url}）：${detail}`);
  }
  console.info('[runtime] scene.json 通过 v1 schema 校验:', url);
  return { json, schemaUrl: SCHEMA_URL };
}
