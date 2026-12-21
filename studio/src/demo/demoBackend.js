// 静态演示版 Studio 的浏览器内「后端」（仅在 __DT_DEMO__ === true 的演示构建中按需加载）。
// 设计：
// - 拦截同源 /api/* 请求并在浏览器内应答，不依赖任何服务端、不发送任何网络请求；
// - 场景：内置精选示例场景（打包进演示构建，不含内部/个人场景），用户修改后保存到
//   localStorage（键 odts-demo:scene:<file>），刷新后仍保留；导出 JSON / 导入 JSON 仍可用；
// - Play 草稿：POST /api/play-draft 写入 odts-demo:scene:__play-draft.json，
//   Runtime 以 ?scene=demo-local:__play-draft.json 读取（viewer/src/runtime/loadScene.js）；
// - 需要真实服务端的能力（治理 / 分析 / 仿真 / 发布中心 / AI / 孪生体持久化 / TB 遥测 / 管理写操作等）
//   统一返回 { ok:false, error } 明确提示「静态演示版不包含该服务端能力」，由前端按既有错误通道展示。
import { mapAssetUrls } from '../editor/demoEnv.js';

const LOCAL_KEY_PREFIX = 'odts-demo:scene:';
const DRAFT_FILE = '__play-draft.json';
const TENANT = { id: 'default', name: '默认租户', disabled: false, createdAt: '' };
const DEMO_USER = {
  id: 'demo-admin',
  email: 'demo@local',
  name: '演示管理员',
  role: 'admin',
  tenantId: 'default',
  disabled: false,
  superadmin: false,
  createdAt: '',
  updatedAt: '',
};
const DEMO_PERMISSIONS = {
  canRead: true,
  canEdit: true,
  canPublish: true,
  canManageAi: true,
  canManage: true,
  canSwitchTenant: false,
};
const DEMO_MSG = '当前为静态演示版（无后端服务）：该功能需要本地部署 Studio 完整体验（见仓库 README 快速开始）';

// ---- 内置演示场景（构建时只打包以下白名单文件；与 Pages 站点 scenes/ 下公开场景一致） ----
const RAW_SCENES = import.meta.glob([
  '../../../viewer/public/scenes/factory.scene.json',
  '../../../viewer/public/scenes/plant-factory-demo.scene.json',
  '../../../viewer/public/scenes/waterplant.scene.json',
  '../../../viewer/public/scenes/gateway-lab.scene.json',
  '../../../viewer/public/scenes/render-demo.scene.json',
  '../../../viewer/public/scenes/screen-2d-demo.scene.json',
  '../../../viewer/public/scenes/animation-v2-demo.scene.json',
  '../../../viewer/public/scenes/effects-demo.scene.json',
  '../../../viewer/public/scenes/model-formats.scene.json',
  '../../../viewer/public/scenes/shader-demo.scene.json',
], { eager: true, import: 'default' });

// ---- 演示模型库（与仓库公开的 viewer/public/models 一致，不含内部脱敏排除项；size 为该文件字节数） ----
const MODEL_TABLE = [
  ['duck.glb', 120484], ['m2-cabinet.fbx', 12064], ['m2-cad-iges.glb', 1732], ['m2-cad-step.glb', 1740],
  ['m2-impeller.stl', 14084], ['m2-scan.las', 364227], ['m2-scan.pcd', 192256], ['m2-scan.ply', 541710],
  ['m2-valve.obj', 90949], ['plant-floor-f1.glb', 137308], ['plant-floor-f2.glb', 149400],
  ['plant-floor-f3.glb', 6601244], ['plant-floor-f4.glb', 3068236], ['plant-floor-f5.glb', 2602472],
  ['plant-floor-f6.glb', 2718060], ['plant-roof.glb', 42496], ['pulse.gltf', 4446], ['robot.glb', 19976],
  ['wp-basin.glb', 18048], ['wp-building-blue.glb', 12460], ['wp-building-control.glb', 191816],
  ['wp-building-lab.glb', 147728], ['wp-building-orange.glb', 12476], ['wp-building-power.glb', 121820],
  ['wp-building-teal.glb', 12492], ['wp-campus-admin.glb', 225492], ['wp-campus-canteen.glb', 59044],
  ['wp-campus-dormitory.glb', 267204], ['wp-campus-round_hall.glb', 56348], ['wp-campus-site.glb', 2455020],
  ['wp-campus-workshop1.glb', 340584], ['wp-campus-workshop2.glb', 115424],
  ['wp-campus-workshop3f.glb', 179092], ['wp-campus.glb', 3684816], ['wp-filter.glb', 204964],
  ['wp-floc.glb', 213976], ['wp-mixer.glb', 14860], ['wp-person.glb', 44492], ['wp-pump.glb', 450360],
  ['wp-pumphouse.glb', 113428], ['wp-sed.glb', 283428], ['wp-sky.glb', 107020], ['wp-tank.glb', 475264],
  ['wp-tree.glb', 107632], ['wp-water.glb', 1976],
];

// ---- 演示纹理库（仅平台自带的 5 张公共纹理；用户上传的纹理不随静态演示发布） ----
const TEXTURE_TABLE = [
  ['asphalt', 'asphalt.png', 84037], ['concrete', 'concrete.png', 82997], ['flow', 'flow.png', 528],
  ['grass', 'grass.png', 97032], ['sky', 'sky.png', 557],
];

const SAFE_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function builtinScenes() {
  const map = {};
  for (const [key, scene] of Object.entries(RAW_SCENES)) {
    const name = String(key).replace(/\\/g, '/').split('/').pop();
    if (name && SAFE_FILE_RE.test(name)) map[name] = scene;
  }
  return map;
}
const BUILTIN = builtinScenes();

function savedNames() {
  const out = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i) || '';
      if (!key.startsWith(LOCAL_KEY_PREFIX)) continue;
      const name = key.slice(LOCAL_KEY_PREFIX.length);
      if (!name.startsWith('__') && SAFE_FILE_RE.test(name)) out.push(name);
    }
  } catch (_) { /* localStorage 不可用时视为空 */ }
  return out;
}

function listScenes() {
  return [...new Set([...Object.keys(BUILTIN), ...savedNames()])].sort();
}

function readSaved(file) {
  try {
    const raw = localStorage.getItem(LOCAL_KEY_PREFIX + file);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch (_) {
    return null;
  }
}

function writeSaved(file, scene) {
  const text = JSON.stringify(scene, null, 2) + '\n';
  const bytes = new TextEncoder().encode(text).length;
  try {
    localStorage.setItem(LOCAL_KEY_PREFIX + file, text);
  } catch (e) {
    return { ok: false, error: '浏览器本地存储不可用或空间不足，无法保存（可改用「导出 JSON」保存到本地文件）' };
  }
  return { ok: true, bytes };
}

function removeSaved(file) {
  try {
    localStorage.removeItem(LOCAL_KEY_PREFIX + file);
    return true;
  } catch (_) {
    return false;
  }
}

function demoModels() {
  return MODEL_TABLE.map(([name, size]) => ({
    name,
    size,
    url: `../models/${name}`,
    tenantId: 'default',
    format: name.slice(name.lastIndexOf('.') + 1).toLowerCase(),
  }));
}

function demoTextures() {
  return TEXTURE_TABLE.map(([id, file, size]) => ({
    id: `demo-${id}`,
    name: file,
    originalName: file,
    format: 'png',
    size,
    w: 0,
    h: 0,
    file,
    url: `../assets/textures/${file}`,
    createdAt: '',
  }));
}

function mePayload() {
  return {
    ok: true,
    user: { ...DEMO_USER },
    activeTenantId: TENANT.id,
    tenant: { ...TENANT },
    tenants: [{ ...TENANT }],
    permissions: { ...DEMO_PERMISSIONS },
    authKind: 'demo',
  };
}

async function readJsonBody(init) {
  if (init && typeof init.body === 'string' && init.body) {
    try {
      return JSON.parse(init.body);
    } catch (_) {
      return undefined;
    }
  }
  return null;
}

async function handle(rawUrl, init) {
  const method = String((init && init.method) || 'GET').toUpperCase();
  const url = new URL(rawUrl, location.href);
  const path = url.pathname;
  const q = url.searchParams;

  // ---------------- 鉴权：演示版自动以演示管理员登录（不显示登录页） ----------------
  if (path === '/api/auth/me' && method === 'GET') return json(mePayload());
  if (path === '/api/auth/login' && method === 'POST') return json(mePayload());
  if (path === '/api/auth/logout' && method === 'POST') return json({ ok: true });
  if (path === '/api/auth/switch-tenant' && method === 'POST') return json(mePayload());
  if (path === '/api/auth/password' && method === 'POST') return json({ ok: false, error: DEMO_MSG });

  // ---------------- 场景 ----------------
  if (path === '/api/scenes' && method === 'GET') {
    return json({ ok: true, scenes: listScenes(), tenantId: 'default' });
  }

  if (path === '/api/scene' && method === 'GET') {
    const file = q.get('file') || 'factory.scene.json';
    if (!SAFE_FILE_RE.test(file)) return json({ ok: false, error: '非法文件名' }, 400);
    const scene = readSaved(file) || BUILTIN[file];
    if (!scene) return json({ ok: false, error: `场景不存在: ${file}` }, 404);
    // 规范路径 → 演示相对路径（Studio 位于 /studio/ 子路径，站点根才是 /models、/assets）
    return json({ ok: true, file, scene: mapAssetUrls(clone(scene), true), scenes: listScenes() });
  }

  if (path === '/api/scene' && method === 'POST') {
    const body = await readJsonBody(init);
    if (!body || typeof body !== 'object') return json({ ok: false, error: '请求体不是合法 JSON' }, 400);
    const file = String(body.file || '');
    if (!SAFE_FILE_RE.test(file)) return json({ ok: false, error: '非法文件名（仅允许字母数字._-，且以 .json 结尾）' }, 400);
    const scene = body.scene;
    if (!scene || typeof scene !== 'object' || Array.isArray(scene)) {
      return json({ ok: false, error: '缺少场景 JSON（scene 必须为对象）' }, 400);
    }
    // 演示相对路径 → 规范路径后落 localStorage（与导出的 scene.json 形态一致）
    const saved = writeSaved(file, mapAssetUrls(scene, false));
    if (!saved.ok) return json({ ok: false, error: saved.error });
    return json({ ok: true, file, tenantId: 'default', written: [], bytes: saved.bytes, scenes: listScenes(), version: null, demo: true });
  }

  if (path === '/api/scene/validate' && method === 'POST') {
    // 前端保存前已用内置 Ajv + scene.schema.json 做完整校验（validateNow），这里只需确认结构
    const body = await readJsonBody(init);
    const scene = body && body.scene;
    if (!scene || typeof scene !== 'object' || Array.isArray(scene)) {
      return json({ ok: false, error: '缺少场景 JSON（scene 必须为对象）' }, 400);
    }
    return json({ ok: true, valid: true, errors: [], warnings: [], demo: true });
  }

  if (path === '/api/scene/publish' && method === 'POST') {
    return json({ ok: false, error: '静态演示版没有 dist 发布目录：请使用「保存并应用 Runtime」在 Runtime 中预览当前修改' });
  }

  // ---------------- Play 草稿（Runtime 以 demo-local: 前缀读取 localStorage） ----------------
  if (path === '/api/play-draft' && method === 'POST') {
    const body = await readJsonBody(init);
    if (body === undefined) return json({ ok: false, error: '请求体不是合法 JSON' }, 400);
    const scene = body && body.scene ? body.scene : body;
    if (!scene || typeof scene !== 'object' || Array.isArray(scene)) {
      return json({ ok: false, error: '缺少场景 JSON（scene 必须为对象）' }, 400);
    }
    const saved = writeSaved(DRAFT_FILE, mapAssetUrls(scene, false));
    if (!saved.ok) return json({ ok: false, error: saved.error });
    return json({ ok: true, file: DRAFT_FILE, written: [], viewerBuilt: true, bytes: saved.bytes, demo: true });
  }

  if (path === '/api/play-draft' && method === 'DELETE') {
    removeSaved(DRAFT_FILE);
    return json({ ok: true, removed: [] });
  }

  // ---------------- 模型 / 纹理 / 2D 资源 / 模板 / 孪生体 ----------------
  if (path === '/api/models' && method === 'GET') return json({ ok: true, models: demoModels() });
  if (path === '/api/models' && method === 'POST') {
    return json({ ok: false, error: '静态演示版不支持上传模型（内置模型库可直接「+ 引用」使用）' });
  }

  if (path === '/api/textures' && method === 'GET') return json({ ok: true, textures: demoTextures() });
  if (path === '/api/textures' && (method === 'POST' || method === 'DELETE')) {
    return json({ ok: false, error: '静态演示版不支持上传/删除纹理（内置 5 张公共纹理可直接选用）' });
  }

  if (path === '/api/assets' && method === 'GET') return json({ ok: true, assets: [] });
  if (path === '/api/assets' && (method === 'POST' || method === 'DELETE')) {
    return json({ ok: false, error: '静态演示版不支持上传/删除 2D 资源（内置资源库可直接使用）' });
  }

  if (path === '/api/prefabs' && method === 'GET') {
    if (q.get('id')) return json({ ok: false, error: '静态演示版未内置模板库' }, 404);
    return json({ ok: true, prefabs: [] });
  }
  if (path.startsWith('/api/prefabs')) {
    return json({ ok: false, error: '静态演示版不支持保存/管理模板（可先「导出 JSON」保存片段）' });
  }

  if (path === '/api/twins' && method === 'GET') return json({ ok: true, types: [], instances: [] });
  if (path === '/api/twin') return json({ ok: false, error: '静态演示版不支持孪生体持久化（需服务端 data/twins + Ajv 校验）' });
  if (path === '/api/tb/devices') return json({ ok: true, devices: [], total: 0, source: 'demo', demo: true });

  // ---------------- 管理面板：只读返回演示账号 / 租户，写操作明确拒绝 ----------------
  if (path === '/api/admin/users' && method === 'GET') return json({ ok: true, users: [{ ...DEMO_USER }] });
  if (path === '/api/admin/tenants' && method === 'GET') return json({ ok: true, tenants: [{ ...TENANT }] });
  if (path === '/api/admin/tokens' && method === 'GET') return json({ ok: true, tokens: [] });
  if (path.startsWith('/api/admin/')) return json({ ok: false, error: DEMO_MSG });

  // ---------------- 其余能力（治理 / 分析 / 仿真 / 发布中心 / AI / TB 遥测…）：统一的清晰提示 ----------------
  return json({ ok: false, error: DEMO_MSG, demo: true });
}

// 返回 fetch 风格的拦截器：仅处理 /api/*，其它请求交由调用方走原生 fetch
export function createDemoIntercept() {
  return async function intercept(rawUrl, init = {}) {
    try {
      return await handle(rawUrl, init);
    } catch (e) {
      return json({ ok: false, error: '静态演示版内置后端异常：' + (e && e.message ? e.message : String(e)) });
    }
  };
}

// 供调试/验证脚本读取内置场景名（不参与业务逻辑）
export const DEMO_SCENE_FILES = Object.keys(BUILTIN).sort();
