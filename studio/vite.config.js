// Studio 开发服务器（127.0.0.1:5190）
// - 复用 viewer 的 scene.schema.json / scenes/*.scene.json / models 资源目录
// - 提供本地 API：读取场景、Ajv 校验后写回 viewer/public/scenes 与 viewer/dist/scenes
// - 模型 API（P2-M2）：GET /api/models 列表、POST /api/models?file=xxx.glb 上传（写 public+dist）
// - GET /models/* 静态服务 viewer/public/models，供 Studio 视口加载 glTF
// - P2-M3：保存前对 events[].actions[].script 与 scripts 表做语法校验（轻量 parser，不执行）
// - P3-M1：孪生体 CRUD（data/twins → Ajv 校验 → 同步 viewer/public|dist/twins/twins.json）
//           以及 GET /api/tb/devices（服务端代理 ThingsBoard REST，供实例一键绑定设备）
// - P3-AI：/api/ai/* 服务端代理（Key 仅存 data/ai/config.json 或环境变量，不出服务端）
// - 仅用于编辑态，不参与 Runtime 与开机自启
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { checkScriptSyntax, resolveScriptCode } from '../viewer/src/runtime/scriptSandbox.js';
import { validateCustomShader } from '../viewer/src/runtime/shaderSource.js';
import {
  normalizeTwinType,
  normalizeTwinInstance,
  validateTwinType,
  validateTwinInstance,
} from '../viewer/src/runtime/twins.js';
import { createAiApi } from './server/ai.mjs';
import { createReleaseApi } from './server/releases.mjs';
import { createAuthApi, DEFAULT_TENANT } from './server/auth.mjs';
import { createGovernanceApi } from './server/governance.mjs';
import { createAnalysisApi } from './server/analysis.mjs';
import { createSimulationApi } from './server/simulation.mjs';

const STUDIO = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = path.resolve(STUDIO, '..');
const VIEWER = path.join(PROJECT, 'viewer');
const PUBLIC_SCENES = path.join(VIEWER, 'public', 'scenes');
const DIST_SCENES = path.join(VIEWER, 'dist', 'scenes');
const PUBLIC_MODELS = path.join(VIEWER, 'public', 'models');
const DIST_MODELS = path.join(VIEWER, 'dist', 'models');
const SCHEMA_PATH = path.join(VIEWER, 'public', 'schemas', 'scene.schema.json');
const TWIN_TYPE_SCHEMA_PATH = path.join(VIEWER, 'public', 'schemas', 'twin-type.schema.json');
const TWIN_INSTANCE_SCHEMA_PATH = path.join(VIEWER, 'public', 'schemas', 'twin-instance.schema.json');
const TWIN_DATA = path.join(PROJECT, 'data', 'twins');
const TWIN_DIRS = {
  type: path.join(TWIN_DATA, 'types'),
  instance: path.join(TWIN_DATA, 'instances'),
};
const PUBLIC_TWINS = path.join(VIEWER, 'public', 'twins');
const DIST_TWINS = path.join(VIEWER, 'dist', 'twins');

const MAX_MODEL_BYTES = 20 * 1024 * 1024;
const MAX_POINTCLOUD_BYTES = 50 * 1024 * 1024;
// M2 模型格式扩展：glb/gltf 网格 + obj/stl/fbx 网格 + ply/pcd/las 点云
const MODEL_EXTS_RE = /\.(glb|gltf|obj|stl|fbx|ply|pcd|las)$/i;
const MODEL_CONTENT_TYPES = {
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.obj': 'text/plain; charset=utf-8',
  '.stl': 'model/stl',
  '.fbx': 'application/octet-stream',
  '.ply': 'application/octet-stream',
  '.pcd': 'application/octet-stream',
  '.las': 'application/octet-stream',
};
function modelExtOf(name) {
  const m = /\.[a-z0-9]+$/i.exec(String(name || ''));
  return m ? m[0].toLowerCase() : '';
}
// 点云文件上限 50MB；其余网格模型 20MB
function modelLimitFor(name) {
  const ext = modelExtOf(name);
  return (ext === '.ply' || ext === '.pcd' || ext === '.las') ? MAX_POINTCLOUD_BYTES : MAX_MODEL_BYTES;
}

// P2.6-M1：2D 资源库（内置资源在 studio/src/editor/assetCatalog.js，这里只处理上传图片）
const PUBLIC_ASSETS = path.join(VIEWER, 'public', 'assets', 'library');
const DIST_ASSETS = path.join(VIEWER, 'dist', 'assets', 'library');
const ASSET_UPLOAD_DIR = 'uploads';
const ASSET_MANIFEST = path.join(PROJECT, 'data', 'library', 'manifest.json');
const MAX_ASSET_BYTES = 5 * 1024 * 1024;
const ASSET_CONTENT_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

// P4-M1：3D 材质纹理库（PNG/JPG/WebP，≤10MB，存 viewer/public/assets/textures）
const PUBLIC_TEXTURES = path.join(VIEWER, 'public', 'assets', 'textures');
const DIST_TEXTURES = path.join(VIEWER, 'dist', 'assets', 'textures');
const TEXTURE_MANIFEST = path.join(PROJECT, 'data', 'textures', 'manifest.json');
const MAX_TEXTURE_BYTES = 10 * 1024 * 1024;
const TEXTURE_CONTENT_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

// P4-M4：Prefab / 模板库（data/prefabs：JSON + manifest + 缩略图；内置模板只读）
const PREFAB_DATA = path.join(PROJECT, 'data', 'prefabs');
const PREFAB_MANIFEST = path.join(PREFAB_DATA, 'manifest.json');
const MAX_PREFAB_BYTES = 2 * 1024 * 1024;
const MAX_PREFAB_THUMB_BYTES = 800 * 1024;
const PREFAB_KINDS = new Set(['node', 'ui']);

const ajv = new Ajv2020({ allErrors: true, strict: false });
// schema 校验器按文件 mtime 热加载：修改 scene.schema.json 后无需重启 Studio dev 即可生效
let __sceneAjv = null;
let __sceneSchemaMtime = 0;
function validateScene(scene) {
  try {
    const mtime = fs.statSync(SCHEMA_PATH).mtimeMs;
    if (!__sceneAjv || mtime !== __sceneSchemaMtime) {
      __sceneAjv = ajv.compile(JSON.parse(fs.readFileSync(SCHEMA_PATH, 'utf8')));
      __sceneSchemaMtime = mtime;
    }
  } catch (e) {
    if (__sceneAjv) {
      validateScene.errors = [{ instancePath: '/', message: `schema 读取失败：${e.message}` }];
      return false;
    }
  }
  if (!__sceneAjv) {
    validateScene.errors = [{ instancePath: '/', message: 'schema 不可用' }];
    return false;
  }
  const ok = __sceneAjv(scene);
  validateScene.errors = __sceneAjv.errors || null;
  return ok;
}
const validateTwinTypeSchema = ajv.compile(JSON.parse(fs.readFileSync(TWIN_TYPE_SCHEMA_PATH, 'utf8')));
const validateTwinInstanceSchema = ajv.compile(JSON.parse(fs.readFileSync(TWIN_INSTANCE_SCHEMA_PATH, 'utf8')));
const aiApi = createAiApi({ projectDir: PROJECT });
// P4-M6：发布中心（任务队列 + Web 静态导出）
const releaseApi = createReleaseApi({ projectDir: PROJECT });
// 权限与多租户 v1：本地账号库 / 会话 / RBAC（见 studio/server/auth.mjs）
const authApi = createAuthApi({ projectDir: PROJECT });
// M3：数据治理（规则引擎 / 质量统计 / 资产注册表 / 版本快照）
const governanceApi = createGovernanceApi({
  projectDir: PROJECT,
  scenes: {
    dirsFor: (tid) => scenesDirsFor(tid),
    validate: (scene) => validateSceneReport(scene),
  },
});
// M4：分析（告警状态机 / 趋势统计 / 异常检测与预测 / 事件钩子；只读 TB 遥测，不改治理数据）
const analysisApi = createAnalysisApi({ projectDir: PROJECT });
// M5：仿真（What-if 推演 / 离线回放 / 外接适配 / 事件钩子；只读 TB gov_* 与 registry，产物写入 data/simulation）
const simulationApi = createSimulationApi({ projectDir: PROJECT });

// ---------------- 多租户目录策略 ----------------
// default 租户沿用历史扁平目录（向后兼容，老数据自动归入默认租户）；
// 其它租户统一落到 tenants/<tenantId>/ 子目录，各模块按需引用以下辅助函数。
function scenesDirsFor(tenantId) {
  if (!tenantId || tenantId === DEFAULT_TENANT) {
    return { publicDir: PUBLIC_SCENES, distDir: DIST_SCENES };
  }
  return {
    publicDir: path.join(PUBLIC_SCENES, 'tenants', tenantId),
    distDir: path.join(DIST_SCENES, 'tenants', tenantId),
  };
}

function twinDirsFor(tenantId) {
  if (!tenantId || tenantId === DEFAULT_TENANT) {
    return { type: TWIN_DIRS.type, instance: TWIN_DIRS.instance, publicBundle: PUBLIC_TWINS, distBundle: DIST_TWINS };
  }
  const base = path.join(TWIN_DATA, 'tenants', tenantId);
  return {
    type: path.join(base, 'types'),
    instance: path.join(base, 'instances'),
    publicBundle: path.join(PUBLIC_TWINS, 'tenants', tenantId),
    distBundle: path.join(DIST_TWINS, 'tenants', tenantId),
  };
}

function modelsDirFor(tenantId) {
  if (!tenantId || tenantId === DEFAULT_TENANT) return { publicDir: PUBLIC_MODELS, distDir: DIST_MODELS, urlPrefix: '/models/' };
  const rel = path.posix.join('tenants', tenantId);
  return {
    publicDir: path.join(PUBLIC_MODELS, 'tenants', tenantId),
    distDir: path.join(DIST_MODELS, 'tenants', tenantId),
    urlPrefix: `/models/${rel}/`,
  };
}

function assetTenantRel(tenantId, file) {
  return tenantId === DEFAULT_TENANT ? file : path.posix.join('tenants', tenantId, file);
}

function assetsDirsFor(tenantId) {
  const rel = assetTenantRel(tenantId, ASSET_UPLOAD_DIR);
  return {
    publicDir: path.join(PUBLIC_ASSETS, rel),
    distDir: path.join(DIST_ASSETS, rel),
    urlPrefix: '/assets/library/' + rel + '/',
    rel,
  };
}

function texturesDirsFor(tenantId) {
  if (!tenantId || tenantId === DEFAULT_TENANT) {
    return { publicDir: PUBLIC_TEXTURES, distDir: DIST_TEXTURES, relPrefix: '', urlPrefix: '/assets/textures/' };
  }
  const rel = path.posix.join('tenants', tenantId);
  return {
    publicDir: path.join(PUBLIC_TEXTURES, 'tenants', tenantId),
    distDir: path.join(DIST_TEXTURES, 'tenants', tenantId),
    relPrefix: rel + '/',
    urlPrefix: '/assets/textures/' + rel + '/',
  };
}

function prefabDirFor(tenantId) {
  if (!tenantId || tenantId === DEFAULT_TENANT) return PREFAB_DATA;
  return path.join(PREFAB_DATA, 'tenants', tenantId);
}

// P2-M3：脚本语法与长度校验（与 Studio 前端 validateNow 共用同一实现）
function validateSceneScripts(scene) {
  const errors = [];
  const scripts = scene && scene.scripts && typeof scene.scripts === 'object' ? scene.scripts : {};
  for (const [id, code] of Object.entries(scripts)) {
    const msg = checkScriptSyntax(code);
    if (msg) errors.push({ path: `/scripts/${id}`, message: msg });
  }
  for (const evt of (scene && scene.events) || []) {
    const actions = Array.isArray(evt.actions) ? evt.actions : [];
    actions.forEach((action, i) => {
      if (!action || action.type !== 'script') return;
      const code = resolveScriptCode(scene, action);
      const msg = checkScriptSyntax(code);
      if (msg) errors.push({ path: `/events/${evt.id}/actions/${i}`, message: msg });
    });
  }
  // v1.5：2D 组件事件中的脚本动作同样做语法校验（MCP 直写 API 时不能绕过 Studio 前端校验）
  for (const comp of (scene && scene.ui && Array.isArray(scene.ui.components)) ? scene.ui.components : []) {
    for (const evt of comp.events || []) {
      const actions = Array.isArray(evt.actions) ? evt.actions : [];
      actions.forEach((action, i) => {
        if (!action || action.type !== 'script') return;
        const code = resolveScriptCode(scene, action);
        const msg = checkScriptSyntax(code);
        if (msg) errors.push({ path: `/ui/components/${comp.id}/events/${evt.id}/actions/${i}`, message: msg });
      });
    }
  }
  return errors.slice(0, 20);
}

// v1.5：保存/校验共用的轻量语义检查（MCP 直写 API 时与 Studio 前端保持同一底线）
function validateSceneSemantics(scene) {
  const errors = [];
  const warnings = [];
  if (!scene || typeof scene !== 'object' || Array.isArray(scene)) return { errors, warnings };
  const nodeIds = new Set();
  const entityRefs = new Set();
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.id) {
      if (nodeIds.has(node.id)) errors.push({ path: `/nodes/${node.id}`, message: `节点 id 重复：${node.id}` });
      nodeIds.add(node.id);
    }
    if (node.entityRef) entityRefs.add(String(node.entityRef));
    for (const child of Array.isArray(node.children) ? node.children : []) visit(child);
  };
  for (const node of Array.isArray(scene.nodes) ? scene.nodes : []) visit(node);

  const componentIds = new Set();
  for (const comp of (scene.ui && Array.isArray(scene.ui.components)) ? scene.ui.components : []) {
    if (comp.id) {
      if (componentIds.has(comp.id)) errors.push({ path: `/ui/components/${comp.id}`, message: `2D 组件 id 重复：${comp.id}` });
      componentIds.add(comp.id);
    }
    const eventIds = new Set();
    for (const evt of comp.events || []) {
      const evtPath = `/ui/components/${comp.id}/events/${evt.id || '?'}`;
      if (!evt.id || eventIds.has(evt.id)) errors.push({ path: evtPath, message: `组件事件 id 为空或重复：${evt.id || '（空）'}` });
      eventIds.add(evt.id);
      if (!['click', 'hover'].includes(evt.trigger && evt.trigger.type)) {
        errors.push({ path: evtPath, message: `组件事件 trigger 仅支持 click / hover：${(evt.trigger && evt.trigger.type) || '（空）'}` });
      }
      for (const action of evt.actions || []) {
        if (!['selectNode', 'highlightNode', 'flyTo'].includes(action.type)) continue;
        const target = action.node || action.entity;
        if (!target || target === '$selection') continue;
        if (target === '$binding') {
          if (!(comp.bindings || []).length) warnings.push({ path: evtPath, message: `${action.type} 使用 $binding，但组件没有数据绑定` });
          continue;
        }
        if (!nodeIds.has(target) && !entityRefs.has(target)) warnings.push({ path: evtPath, message: `${action.type} 目标不存在：${target}` });
      }
    }
    for (const binding of comp.bindings || []) {
      if (!binding.entity || !binding.key) warnings.push({ path: `/ui/components/${comp.id}/bindings`, message: '数据绑定缺少 entity/key' });
      else if (binding.entity !== '$selection' && !binding.entity.startsWith('twin://') && !entityRefs.has(binding.entity)) {
        warnings.push({ path: `/ui/components/${comp.id}/bindings`, message: `绑定实体在场景中没有 entityRef：${binding.entity}` });
      }
    }
  }

  // P4-M1：材质库（v1.6）引用完整性 + 纹理文件存在性 + custom 粒子数据
  const materialIds = new Set();
  for (const mat of Array.isArray(scene.materials) ? scene.materials : []) {
    if (!mat || !mat.id) continue;
    if (materialIds.has(mat.id)) errors.push({ path: `/materials/${mat.id}`, message: `材质 id 重复：${mat.id}` });
    materialIds.add(mat.id);
    for (const [role, url] of Object.entries(mat.textures || {})) {
      if (!url || typeof url !== 'string') continue;
      const rel = textureRelPath(url);
      if (!rel) {
        errors.push({ path: `/materials/${mat.id}/textures/${role}`, message: `纹理路径不合法：${url}` });
      } else if (!fs.existsSync(path.join(PUBLIC_TEXTURES, rel))) {
        errors.push({ path: `/materials/${mat.id}/textures/${role}`, message: `纹理文件不存在：${url}` });
      }
    }
    if (mat.shader) {
      const check = validateCustomShader(mat.shader);
      for (const e of check.errors) errors.push({ path: `/materials/${mat.id}/shader${e.path || ''}`, message: e.message });
      for (const w of check.warnings) warnings.push({ path: `/materials/${mat.id}/shader${w.path || ''}`, message: w.message });
    }
  }
  const allNodes = [];
  const collect = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.id) allNodes.push(node);
    for (const child of Array.isArray(node.children) ? node.children : []) collect(child);
  };
  for (const node of Array.isArray(scene.nodes) ? scene.nodes : []) collect(node);
  for (const node of allNodes) {
    if (node.materialRef && !materialIds.has(node.materialRef)) {
      errors.push({ path: `/nodes/${node.id}`, message: `materialRef 指向不存在的材质：${node.materialRef}` });
    }
  }
  const fxIds = new Set();
  for (const fx of Array.isArray(scene.effects) ? scene.effects : []) {
    if (!fx || !fx.id) continue;
    if (fxIds.has(fx.id)) errors.push({ path: `/effects/${fx.id}`, message: `特效 id 重复：${fx.id}` });
    fxIds.add(fx.id);
    if (fx.node && !nodeIds.has(fx.node)) {
      errors.push({ path: `/effects/${fx.id}`, message: `特效挂载节点不存在：${fx.node}` });
    }
    if (fx.type === 'custom' && (!fx.nodeParticleSystemSet || typeof fx.nodeParticleSystemSet !== 'object')) {
      errors.push({ path: `/effects/${fx.id}`, message: 'custom 特效缺少 nodeParticleSystemSet' });
    }
    // ②粒子增强：参数组合语义
    if (fx.type !== 'custom') {
      if (Array.isArray(fx.lifetime) && fx.lifetime.length === 2 && Number(fx.lifetime[0]) > Number(fx.lifetime[1])) {
        errors.push({ path: `/effects/${fx.id}/lifetime`, message: `lifetime 最小值不能大于最大值（${fx.lifetime[0]} > ${fx.lifetime[1]}）` });
      }
      if (Array.isArray(fx.size) && fx.size.length === 2 && Number(fx.size[0]) > Number(fx.size[1])) {
        errors.push({ path: `/effects/${fx.id}/size`, message: `size 最小值不能大于最大值（${fx.size[0]} > ${fx.size[1]}）` });
      }
      if (Array.isArray(fx.direction) && fx.direction.length === 3) {
        const mag = fx.direction.reduce((s, v) => s + (Number(v) || 0) ** 2, 0);
        if (mag < 1e-8) errors.push({ path: `/effects/${fx.id}/direction`, message: 'direction 不能为零向量 [0,0,0]' });
      }
    }
  }
  const checkEffectActions = (evt, evtPath) => {
    for (const action of (evt && evt.actions) || []) {
      if (!action || action.type !== 'effect') continue;
      if (!action.effect) errors.push({ path: evtPath, message: 'effect 动作缺少 effect（粒子特效 id）' });
      else if (!fxIds.has(action.effect)) errors.push({ path: evtPath, message: `effect 动作引用的粒子特效不存在：${action.effect}` });
    }
  };
  for (const evt of Array.isArray(scene.events) ? scene.events : []) checkEffectActions(evt, `/events/${evt.id}`);
  for (const comp of (scene.ui && Array.isArray(scene.ui.components)) ? scene.ui.components : []) {
    for (const evt of comp.events || []) checkEffectActions(evt, `/ui/components/${comp.id}/events/${evt.id}`);
  }
  for (const anim of Array.isArray(scene.animations) ? scene.animations : []) {
    if (!anim || !anim.id) continue;
    (Array.isArray(anim.markers) ? anim.markers : []).forEach((m, i) => {
      checkEffectActions(m, `/animations/${anim.id}/markers/${i}`);
    });
  }

  // P4-M2：动画时间线（v1.7）轨道目标 / 关键帧值类型 / playAnimation 引用
  const nodeById = new Map(allNodes.map((n) => [n.id, n]));
  const animationIds = new Set();
  for (const anim of Array.isArray(scene.animations) ? scene.animations : []) {
    if (!anim || !anim.id) continue;
    if (animationIds.has(anim.id)) errors.push({ path: `/animations/${anim.id}`, message: `动画 id 重复：${anim.id}` });
    animationIds.add(anim.id);
    const trackIds = new Set();
    for (const tr of Array.isArray(anim.tracks) ? anim.tracks : []) {
      const tp = `/animations/${anim.id}/tracks/${(tr && tr.id) || '?'}`;
      if (!tr || !tr.id || trackIds.has(tr.id)) errors.push({ path: tp, message: `轨道 id 为空或重复：${(tr && tr.id) || '（空）'}` });
      if (!tr) continue;
      trackIds.add(tr.id);
      if (tr.kind === 'node' || tr.kind === 'gltf') {
        // 轨道目标支持 id.child（glTF 实例的子网格），按根节点 id 校验
        const baseNode = String(tr.node || '').split('.')[0];
        if (!nodeIds.has(tr.node) && !nodeIds.has(baseNode)) {
          errors.push({ path: tp, message: `目标节点不存在：${tr.node}` });
        } else if (tr.kind === 'gltf' && nodeById.get(tr.node)?.kind !== 'gltf') {
          errors.push({ path: tp, message: `gltf 轨道目标必须是 gltf 节点：${tr.node}` });
        }
      }
      if (tr.kind === 'material' && !materialIds.has(tr.material)) {
        errors.push({ path: tp, message: `材质不存在：${tr.material}` });
      }
      const kfs = Array.isArray(tr.keyframes) ? tr.keyframes : [];
      if (tr.kind !== 'gltf' && !kfs.length) errors.push({ path: tp, message: '轨道缺少关键帧' });
      const isVec = ['position', 'rotation', 'scaling', 'target'].includes(tr.channel);
      const isColor = tr.channel === 'color';
      kfs.forEach((kf, i) => {
        const kp = `${tp}/keyframes/${i}`;
        if (isVec && !(Array.isArray(kf?.v) && kf.v.length === 3 && kf.v.every((x) => Number.isFinite(Number(x))))) {
          errors.push({ path: kp, message: `关键帧值必须是 [x,y,z]（${tr.channel}）` });
        } else if (isColor && !/^#[0-9a-fA-F]{6}$/.test(String(kf?.v))) {
          errors.push({ path: kp, message: `关键帧值必须是 #RRGGBB（${kf?.v}）` });
        } else if (!isVec && !isColor && !Number.isFinite(Number(kf?.v))) {
          errors.push({ path: kp, message: `关键帧值必须是数字（${tr.channel}）` });
        }
      });
    }
    // v2：标记（markers）时间合法性（t>0，超时长仅警告）
    (Array.isArray(anim.markers) ? anim.markers : []).forEach((m, i) => {
      const mp = `/animations/${anim.id}/markers/${i}`;
      if (!m || typeof m !== 'object') return;
      const mt = Number(m.t);
      if (!(mt > 0)) errors.push({ path: mp, message: '标记时间必须大于 0' });
      else if (mt > (Number(anim.duration) || 0) + 1e-6) {
        warnings.push({ path: mp, message: `标记 ${mt}s 超出动画时长 ${anim.duration}s（播放时不会触发）` });
      }
    });
  }
  const checkAnimActions = (evt, evtPath) => {
    for (const action of (evt && evt.actions) || []) {
      if (!action || action.type !== 'playAnimation') continue;
      if (!action.animation) errors.push({ path: evtPath, message: 'playAnimation 缺少 animation id' });
      else if (!animationIds.has(action.animation)) errors.push({ path: evtPath, message: `playAnimation 引用的动画不存在：${action.animation}` });
    }
  };
  for (const evt of Array.isArray(scene.events) ? scene.events : []) checkAnimActions(evt, `/events/${evt.id}`);
  for (const comp of (scene.ui && Array.isArray(scene.ui.components)) ? scene.ui.components : []) {
    for (const evt of comp.events || []) checkAnimActions(evt, `/ui/components/${comp.id}/events/${evt.id}`);
  }
  // v2：标记动作中的 playAnimation 引用（须在 animationIds 收集完整后校验，允许引用后声明的动画）
  for (const anim of Array.isArray(scene.animations) ? scene.animations : []) {
    if (!anim || !anim.id) continue;
    (Array.isArray(anim.markers) ? anim.markers : []).forEach((m, i) => {
      checkAnimActions(m, `/animations/${anim.id}/markers/${i}`);
    });
  }
  // ③ 光照/阴影/渲染质量：依赖关系与无效配置
  {
    const env = scene.environment || {};
    const sh = env.shadows || {};
    const dir = env.directionalLight;
    if (sh.enabled === true && (!dir || dir.enabled === false)) {
      errors.push({ path: '/environment/shadows', message: '阴影依赖平行光：environment.directionalLight 缺失或已禁用' });
    }
    if (sh.enabled === true && sh.filter === 'pcss' && Number(sh.mapSize) >= 4096) {
      warnings.push({ path: '/environment/shadows', message: 'PCSS + 4096 贴图开销较大，建议降低贴图或使用低质量档位' });
    }
    const ibl = env.ibl || {};
    if (ibl.enabled === true && Number(ibl.intensity) === 0) {
      warnings.push({ path: '/environment/ibl', message: 'IBL 强度为 0，环境反射与漫反射不可见' });
    }
    const pp = scene.postProcessing || {};
    if (pp.enabled !== true) {
      if (Number(pp.samples) > 1 || (pp.sharpen && pp.sharpen.enabled === true) || Number(pp.imageProcessing?.contrast ?? 1) !== 1) {
        warnings.push({ path: '/postProcessing', message: '后处理未启用，MSAA / 锐化 / 对比度不会生效' });
      }
    } else if (pp.imageProcessing && pp.imageProcessing.enabled === false) {
      if (!pp.toneMapping || pp.toneMapping.enabled !== false || !pp.vignette || pp.vignette.enabled !== false) {
        warnings.push({ path: '/postProcessing/imageProcessing', message: '图像处理已关闭，色调映射与暗角不会生效' });
      }
    }
  }
  return { errors, warnings };
}

function validateSceneReport(scene) {
  const schemaOk = validateScene(scene);
  const errors = schemaOk ? [] : (validateScene.errors || []).map((e) => ({
    path: e.instancePath || '/',
    message: e.message || 'schema 校验失败',
  }));
  errors.push(...validateSceneScripts(scene));
  const semantic = validateSceneSemantics(scene);
  errors.push(...semantic.errors);
  const seen = new Set();
  const uniqErrors = errors.filter((e) => {
    const key = `${e.path}|${e.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return {
    valid: uniqErrors.length === 0,
    errors: uniqErrors.slice(0, 50),
    warnings: semantic.warnings.slice(0, 50),
    version: scene && typeof scene === 'object' ? scene.version ?? null : null,
    stats: {
      nodes: Array.isArray(scene?.nodes) ? scene.nodes.length : 0,
      components: Array.isArray(scene?.ui?.components) ? scene.ui.components.length : 0,
      events: Array.isArray(scene?.events) ? scene.events.length : 0,
      componentEvents: Array.isArray(scene?.ui?.components)
        ? scene.ui.components.reduce((n, c) => n + (Array.isArray(c.events) ? c.events.length : 0), 0)
        : 0,
      animations: Array.isArray(scene?.animations) ? scene.animations.length : 0,
    },
  };
}

function sendJson(res, code, data) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

function listScenes(tenantId = DEFAULT_TENANT) {
  const dir = scenesDirsFor(tenantId).publicDir;
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    // __ 前缀为 Studio 内部临时文件（如 Play 草稿），不进入场景列表
    .filter((f) => !f.startsWith('__'))
    .sort();
}

function safeName(file) {
  const name = String(file || '').trim();
  if (!name || name !== path.basename(name) || !/^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/.test(name)) {
    return null;
  }
  return name;
}

function safeModelName(file) {
  const name = String(file || '').trim();
  if (!name || name !== path.basename(name) || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/i.test(name.replace(MODEL_EXTS_RE, '')) || !MODEL_EXTS_RE.test(name)) {
    return null;
  }
  return name;
}

// /models/* 静态服务：允许基础库与 tenants/<id>/ 上传子目录
function safeModelRelPath(rest) {
  let rel = String(rest || '');
  try { rel = decodeURIComponent(rel); } catch { return null; }
  if (!rel || rel.includes('..') || rel.includes('\\') || rel.includes('\0')) return null;
  if (!/^(tenants\/[a-z0-9][a-z0-9-]{1,31}\/)?[A-Za-z0-9][A-Za-z0-9._-]*$/i.test(rel.replace(MODEL_EXTS_RE, '')) || !MODEL_EXTS_RE.test(rel)) return null;
  return rel;
}

function listModels(tenantId = DEFAULT_TENANT) {
  // 基础模型库为平台共享资产（只读引用）；空产出即返回空数组
  const out = [];
  if (fs.existsSync(PUBLIC_MODELS)) {
    for (const f of fs.readdirSync(PUBLIC_MODELS)) {
      if (!MODEL_EXTS_RE.test(f)) continue;
      const st = fs.statSync(path.join(PUBLIC_MODELS, f));
      out.push({ name: f, size: st.size, url: `/models/${f}`, tenantId: DEFAULT_TENANT, format: modelExtOf(f).slice(1) });
    }
  }
  if (tenantId && tenantId !== DEFAULT_TENANT) {
    const dir = modelsDirFor(tenantId).publicDir;
    if (fs.existsSync(dir)) {
      for (const f of fs.readdirSync(dir)) {
        if (!MODEL_EXTS_RE.test(f)) continue;
        const st = fs.statSync(path.join(dir, f));
        out.push({ name: f, size: st.size, url: modelsDirFor(tenantId).urlPrefix + f, tenantId, format: modelExtOf(f).slice(1) });
      }
    }
  }
  return out.sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

// ---------------- P3-M1：孪生体存储 / bundle / TB 设备代理 ----------------
function safeTwinId(id) {
  const s = String(id ?? '').trim();
  if (!s || s !== path.basename(s)) return null;
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(s) ? s : null;
}

function twinKind(value) {
  return value === 'type' || value === 'instance' ? value : null;
}

function readTwinList(tenantId, kind) {
  const dir = twinDirsFor(tenantId)[kind];
  if (!dir || !fs.existsSync(dir)) return [];
  const out = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (data && typeof data === 'object') out.push(data);
    } catch (e) {
      console.warn('[twins] 跳过无法解析的文件:', f, e.message);
    }
  }
  return out;
}

function readTwinData(tenantId, kind, id) {
  const dir = twinDirsFor(tenantId)[kind];
  if (!dir || !id) return null;
  const file = path.join(dir, id + '.json');
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// 生成 Runtime 可静态加载的 twins.json（public + dist 双写，与场景保存策略一致）
// 非默认租户写入 twins/tenants/<id>/twins.json，与其它租户互不影响
function writeTwinBundle(tenantId = DEFAULT_TENANT) {
  const dirs = twinDirsFor(tenantId);
  const bundle = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    tenantId,
    types: readTwinList(tenantId, 'type').sort((a, b) => String(a.id).localeCompare(String(b.id))),
    instances: readTwinList(tenantId, 'instance').sort((a, b) => String(a.id).localeCompare(String(b.id))),
  };
  const text = JSON.stringify(bundle, null, 2) + '\n';
  const written = [];
  const targets = [dirs.publicBundle];
  if (fs.existsSync(path.join(VIEWER, 'dist'))) targets.push(dirs.distBundle);
  for (const dir of targets) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'twins.json'), text, 'utf8');
    written.push(path.join(dir, 'twins.json'));
  }
  return { bundle, written };
}

// ----- ThingsBoard REST（只读设备列表；token 仅内存缓存，不落盘） -----
const TB_URL = (process.env.TB_URL || 'http://localhost:8080').replace(/\/$/, '');
const TB_TENANT_EMAIL = process.env.TB_TENANT_EMAIL || 'tenant@thingsboard.org';
let tbToken = { value: '', expires: 0 };

function readTbPassword() {
  try {
    const file = path.join(PROJECT, 'logs', '.tenant-password');
    const text = fs.readFileSync(file, 'utf8').trim();
    if (text) return text;
  } catch { /* fallback */ }
  return process.env.TB_ADMIN_PASSWORD || 'DigitalTwin2026';
}

async function tbLogin(force = false) {
  if (!force && tbToken.value && Date.now() < tbToken.expires) return tbToken.value;
  const res = await fetch(TB_URL + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: TB_TENANT_EMAIL, password: readTbPassword() }),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`登录 HTTP ${res.status}`);
  const data = await res.json();
  if (!data || !data.token) throw new Error('登录响应缺少 token');
  tbToken = { value: data.token, expires: Date.now() + 30 * 60 * 1000 };
  return data.token;
}

async function tbGet(pathname) {
  let token = await tbLogin();
  let res = await fetch(TB_URL + pathname, {
    headers: { 'X-Authorization': 'Bearer ' + token },
    signal: AbortSignal.timeout(6000),
  });
  if (res.status === 401) {
    token = await tbLogin(true);
    res = await fetch(TB_URL + pathname, {
      headers: { 'X-Authorization': 'Bearer ' + token },
      signal: AbortSignal.timeout(6000),
    });
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function readBodyBuffer(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error(`文件过大（上限 ${(limit / 1024 / 1024).toFixed(0)} MB）`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// 模型/点云内容校验（M2）：按扩展名做最小结构校验，拒绝伪造/损坏文件
function validateModelBytes(name, buf) {
  if (!buf.length) return '文件为空';
  const ext = path.extname(name).toLowerCase();
  if (ext === '.glb') {
    if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'glTF') return '不是合法 GLB（缺少 glTF 魔数）';
    return null;
  }
  if (ext === '.gltf') {
    try {
      const json = JSON.parse(buf.toString('utf8'));
      if (!json || !json.asset || !json.asset.version) return '不是合法 glTF（缺少 asset.version）';
      return null;
    } catch {
      return '不是合法 glTF JSON';
    }
  }
  if (ext === '.obj') {
    const text = buf.toString('utf8', 0, Math.min(buf.length, 2 * 1024 * 1024));
    if (!/^[ \t]*v[ \t]+-?(?:\d|\.\d)[^\r\n]*$/m.test(text)) return '不是合法 OBJ（缺少 v 顶点行）';
    if (!/^[ \t]*f[ \t]+\S+/m.test(text)) return '不是合法 OBJ（缺少 f 面行）';
    return null;
  }
  if (ext === '.stl') {
    // 二进制 STL：80 字节头 + uint32 三角数 + 50 字节/三角，长度需精确匹配
    if (buf.length >= 84) {
      const n = buf.readUInt32LE(80);
      if (n > 0 && n <= 20000000 && 84 + n * 50 === buf.length) return null;
    }
    const head = buf.toString('utf8', 0, Math.min(buf.length, 4096)).trimStart().toLowerCase();
    const tail = buf.toString('utf8', Math.max(0, buf.length - 2048)).toLowerCase();
    if (head.startsWith('solid') && /facet\s+normal/.test(head) && /endsolid/.test(tail)) return null;
    return '不是合法 STL（既非标准二进制 STL，也非 ASCII solid/facet/endsolid）';
  }
  if (ext === '.fbx') {
    if (buf.length >= 23 && buf.toString('ascii', 0, 18) === 'Kaydara FBX Binary') return null;
    const head = buf.toString('utf8', 0, Math.min(buf.length, 65536)).replace(/^\uFEFF/, '');
    if (/^\s*;\s*FBX\b/.test(head.split(/\r?\n/)[0] || '') && /FBXHeaderExtension\s*:/.test(head)) return null;
    return '不是合法 FBX（既非 Kaydara FBX Binary 头，也非 ASCII FBX 头）';
  }
  if (ext === '.ply') {
    const head = buf.toString('latin1', 0, Math.min(buf.length, 8192));
    if (!/^ply\r?\n/.test(head)) return '不是合法 PLY（缺少 ply 魔数）';
    if (!/end_header[ \t]*\r?\n/.test(head)) return '不是合法 PLY（缺少 end_header）';
    return null;
  }
  if (ext === '.pcd') {
    const head = buf.toString('latin1', 0, Math.min(buf.length, 8192));
    if (!/^[ \t]*VERSION\b/m.test(head) || !/^[ \t]*FIELDS\b/m.test(head)
      || !/^[ \t]*(POINTS|WIDTH)\b/m.test(head) || !/^[ \t]*DATA\b/m.test(head)) {
      return '不是合法 PCD（缺少 VERSION/FIELDS/POINTS/DATA 头）';
    }
    return null;
  }
  if (ext === '.las') {
    if (buf.length < 227) return '不是合法 LAS（文件小于 227 字节头）';
    if (buf[0] !== 0x4c || buf[1] !== 0x41 || buf[2] !== 0x53 || buf[3] !== 0x46) return '不是合法 LAS（缺少 LASF 魔数）';
    return null;
  }
  return '不支持的模型格式';
}

// ---------------- P2.6-M1：2D 资源库上传 ----------------
function readAssetManifest() {
  try {
    const data = JSON.parse(fs.readFileSync(ASSET_MANIFEST, 'utf8'));
    if (data && Array.isArray(data.assets)) {
      return { version: 1, assets: data.assets.filter((a) => a && typeof a === 'object' && a.id && a.file) };
    }
  } catch { /* 首次运行时 manifest 不存在 */ }
  return { version: 1, assets: [] };
}

function writeAssetManifest(manifest) {
  fs.mkdirSync(path.dirname(ASSET_MANIFEST), { recursive: true });
  fs.writeFileSync(ASSET_MANIFEST, JSON.stringify({ version: 1, assets: manifest.assets }, null, 2) + '\n', 'utf8');
}

function assetPublicUrl(file, tenantId = DEFAULT_TENANT) {
  return '/assets/library/' + assetTenantRel(tenantId, ASSET_UPLOAD_DIR) + '/' + file;
}

function assetVisibleTo(entry, tenantId) {
  return (entry.tenantId || DEFAULT_TENANT) === (tenantId || DEFAULT_TENANT);
}

function listAssets(tenantId = DEFAULT_TENANT) {
  return readAssetManifest().assets
    .filter((a) => assetVisibleTo(a, tenantId))
    .map((a) => ({
      id: a.id,
      name: a.name || a.originalName || a.file,
      originalName: a.originalName || a.name || a.file,
      format: a.format || path.extname(a.file).slice(1),
      size: Number(a.size) || 0,
      w: Number(a.w) || 320,
      h: Number(a.h) || 200,
      file: a.file,
      url: a.url || assetPublicUrl(a.file, a.tenantId || DEFAULT_TENANT),
      createdAt: a.createdAt || '',
    }))
    .filter((a) => fs.existsSync(path.join(PUBLIC_ASSETS, assetTenantRel(tenantId, ASSET_UPLOAD_DIR), a.file)))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

function cleanAssetName(name) {
  const raw = String(name || '').trim();
  const base = raw.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  return (base || '上传图片').slice(0, 120);
}

function sniffAssetFormat(buf) {
  if (buf.length >= 8
    && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
    && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
    return { format: 'png', ext: '.png' };
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { format: 'jpeg', ext: '.jpg' };
  }
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    return { format: 'webp', ext: '.webp' };
  }
  const text = buf.toString('utf8').replace(/^\uFEFF/, '').trimStart();
  if (/^<svg[\s>]/i.test(text) || (/^<\?xml/i.test(text) && /<svg[\s>]/i.test(text.slice(0, 4096)))) {
    return { format: 'svg', ext: '.svg', text };
  }
  return null;
}

// SVG 仅允许作为 <img> 引用；这里仍做静态检查，阻断脚本/事件/外链等危险内容。
function validateSvgText(text) {
  const low = text.toLowerCase();
  if (/<script\b/.test(low)) return 'SVG 不允许包含 <script>';
  if (/<foreignobject\b/.test(low)) return 'SVG 不允许包含 <foreignObject>';
  if (/<!doctype|<!entity/.test(low)) return 'SVG 不允许包含 DOCTYPE / ENTITY';
  if (/\son[a-z]+\s*=/.test(low)) return 'SVG 不允许包含事件属性（on*）';
  if (/javascript\s*:/.test(low)) return 'SVG 不允许包含 javascript: URL';
  if (/<(iframe|object|embed|audio|video|canvas)\b/.test(low)) return 'SVG 包含不允许的嵌入元素';
  return null;
}

function imageDimensions(buf, format, text) {
  try {
    if (format === 'png' && buf.length >= 24) {
      return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
    }
    if (format === 'jpeg') {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) { i++; continue; }
        const marker = buf[i + 1];
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
          const h = buf.readUInt16BE(i + 5);
          const w = buf.readUInt16BE(i + 7);
          if (w > 0 && h > 0) return { w, h };
        }
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
        const len = buf.readUInt16BE(i + 2);
        if (!len || len < 2) break;
        i += 2 + len;
      }
    }
    if (format === 'webp' && buf.length >= 30) {
      const fourcc = buf.toString('ascii', 12, 16);
      if (fourcc === 'VP8X') {
        return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) };
      }
      if (fourcc === 'VP8 ') {
        return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
      }
      if (fourcc === 'VP8L' && buf.length >= 25) {
        const b = buf;
        const w = 1 + (((b[22] & 0x3f) << 8) | b[21]);
        const h = 1 + (((b[24] & 0x0f) << 10) | (b[23] << 2) | ((b[22] >> 6) & 0x03));
        return { w, h };
      }
    }
    if (format === 'svg' && text) {
      const wm = /<svg[^>]*\bwidth\s*=\s*["']?\s*([\d.]+)/i.exec(text);
      const hm = /<svg[^>]*\bheight\s*=\s*["']?\s*([\d.]+)/i.exec(text);
      if (wm && hm) return { w: Number(wm[1]), h: Number(hm[1]) };
      const vb = /<svg[^>]*\bviewbox\s*=\s*["']([^"']+)/i.exec(text);
      if (vb) {
        const parts = vb[1].trim().split(/[\s,]+/).map(Number);
        if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) return { w: parts[2], h: parts[3] };
      }
    }
  } catch { /* 尺寸解析失败时使用默认尺寸 */ }
  return { w: 320, h: 200 };
}

function fitAssetSize(w, h, maxW = 640, maxH = 480) {
  const width = Number(w) > 0 ? Number(w) : 320;
  const height = Number(h) > 0 ? Number(h) : 200;
  const s = Math.min(1, maxW / width, maxH / height);
  return { w: Math.max(24, Math.round(width * s)), h: Math.max(24, Math.round(height * s)) };
}

function safeAssetUploadPath(rest) {
  let rel = String(rest || '');
  try { rel = decodeURIComponent(rel); } catch { return null; }
  if (!rel || rel.includes('..') || rel.includes('\\') || rel.includes('\0')) return null;
  // 注意：Windows 上 path.normalize 会把 / 转成 \，这里保持 URL 风格并直接做白名单校验
  // 允许 uploads/<file>（默认租户）与 uploads/tenants/<tenantId>/<file>（其它租户）
  if (!/^uploads\/(tenants\/[a-z0-9][a-z0-9-]{1,31}\/)?[A-Za-z0-9][A-Za-z0-9._-]*\.(png|jpe?g|webp|svg)$/i.test(rel)) return null;
  return rel;
}

// ---------------- P4-M1：3D 材质纹理库 ----------------
function readTextureManifest() {
  try {
    const data = JSON.parse(fs.readFileSync(TEXTURE_MANIFEST, 'utf8'));
    if (data && Array.isArray(data.textures)) {
      return { version: 1, textures: data.textures.filter((t) => t && typeof t === 'object' && t.id && t.file) };
    }
  } catch { /* 首次运行时 manifest 不存在 */ }
  return { version: 1, textures: [] };
}

function writeTextureManifest(manifest) {
  fs.mkdirSync(path.dirname(TEXTURE_MANIFEST), { recursive: true });
  fs.writeFileSync(TEXTURE_MANIFEST, JSON.stringify({ version: 1, textures: manifest.textures }, null, 2) + '\n', 'utf8');
}

function texturePublicUrl(file, tenantId = DEFAULT_TENANT) {
  return texturesDirsFor(tenantId).urlPrefix + file;
}

function textureVisibleTo(entry, tenantId) {
  return (entry.tenantId || DEFAULT_TENANT) === (tenantId || DEFAULT_TENANT);
}

function listTextures(tenantId = DEFAULT_TENANT) {
  const dir = texturesDirsFor(tenantId).publicDir;
  return readTextureManifest().textures
    .filter((t) => textureVisibleTo(t, tenantId))
    .map((t) => ({
      id: t.id,
      name: t.name || t.originalName || t.file,
      originalName: t.originalName || t.name || t.file,
      format: t.format || path.extname(t.file).slice(1),
      size: Number(t.size) || 0,
      w: Number(t.w) || 0,
      h: Number(t.h) || 0,
      file: t.file,
      url: t.url || texturePublicUrl(t.file, t.tenantId || DEFAULT_TENANT),
      createdAt: t.createdAt || '',
    }))
    .filter((t) => fs.existsSync(path.join(dir, t.file)))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

function cleanTextureName(name) {
  const raw = String(name || '').trim();
  const base = raw.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  return (base || '纹理').slice(0, 120);
}

// 场景里的纹理路径（白名单 + 文件存在性校验共用；支持 tenants/<id>/ 子目录）
function textureRelPath(url) {
  const s = String(url || '');
  if (!s.startsWith('/assets/textures/')) return null;
  let rel = s.slice('/assets/textures/'.length);
  try { rel = decodeURIComponent(rel); } catch { return null; }
  if (!rel || rel.includes('..') || rel.includes('\\') || rel.includes('\0')) return null;
  if (!/^(tenants\/[a-z0-9][a-z0-9-]{1,31}\/)?[A-Za-z0-9][A-Za-z0-9._-]*\.(png|jpe?g|webp)$/i.test(rel)) return null;
  return rel;
}

// ---------------- P4-M4：Prefab / 模板库存储 ----------------
function safePrefabId(id) {
  const s = String(id ?? '').trim();
  if (!s || s !== path.basename(s)) return null;
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(s) ? s : null;
}

function readPrefabManifest() {
  try {
    const data = JSON.parse(fs.readFileSync(PREFAB_MANIFEST, 'utf8'));
    if (data && Array.isArray(data.prefabs)) {
      return { version: 1, prefabs: data.prefabs.filter((p) => p && p.id && p.file) };
    }
  } catch { /* 首次运行 / 文件缺失 */ }
  return { version: 1, prefabs: [] };
}

function writePrefabManifest(manifest) {
  fs.mkdirSync(PREFAB_DATA, { recursive: true });
  fs.writeFileSync(PREFAB_MANIFEST, JSON.stringify({ version: 1, prefabs: manifest.prefabs }, null, 2) + '\n', 'utf8');
}

function prefabThumbUrl(id) {
  return '/api/prefabs/thumb?id=' + encodeURIComponent(id);
}

// 内置模板为平台共享（只读）；用户模板按 tenantId 归属，文件在租户子目录
function prefabVisibleTo(entry, tenantId) {
  if (entry.builtin) return true;
  return (entry.tenantId || DEFAULT_TENANT) === (tenantId || DEFAULT_TENANT);
}

function prefabFileDir(entry) {
  const tid = entry.tenantId || DEFAULT_TENANT;
  return tid === DEFAULT_TENANT ? PREFAB_DATA : path.join(PREFAB_DATA, 'tenants', tid);
}

function listPrefabs(tenantId = DEFAULT_TENANT) {
  const manifest = readPrefabManifest();
  return manifest.prefabs
    .filter((p) => prefabVisibleTo(p, tenantId))
    .filter((p) => fs.existsSync(path.join(prefabFileDir(p), path.basename(p.file))))
    .map((p) => ({
      id: p.id,
      name: p.name || p.id,
      kind: p.kind === 'ui' ? 'ui' : 'node',
      builtin: !!p.builtin,
      tenantId: p.tenantId || DEFAULT_TENANT,
      file: p.file,
      thumb: p.thumb || '',
      thumbnail: prefabThumbUrl(p.id),
      counts: p.counts || null,
      description: p.description || '',
      createdAt: p.createdAt || '',
      updatedAt: p.updatedAt || '',
    }))
    .sort((a, b) => {
      if (a.builtin !== b.builtin) return a.builtin ? -1 : 1;
      return String(a.name).localeCompare(String(b.name));
    });
}

function readPrefabData(entry) {
  if (!entry) return null;
  const file = path.join(prefabFileDir(entry), path.basename(entry.file));
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function cleanPrefabName(name) {
  const raw = String(name || '').trim();
  const base = raw.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  return (base || '未命名模板').slice(0, 80);
}

function normalizePrefabData(kind, data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('模板数据必须是对象');
  if (kind === 'ui') {
    const components = Array.isArray(data.components) ? data.components.filter((c) => c && c.id && c.type) : [];
    if (!components.length) throw new Error('2D 模板至少需要 1 个组件');
    return { components };
  }
  const nodes = Array.isArray(data.nodes) ? data.nodes.filter((n) => n && n.id && n.kind) : [];
  if (!nodes.length) throw new Error('3D 模板至少需要 1 个节点');
  return {
    nodes,
    effects: Array.isArray(data.effects) ? data.effects : [],
    events: Array.isArray(data.events) ? data.events : [],
    animations: Array.isArray(data.animations) ? data.animations : [],
    rules: Array.isArray(data.rules) ? data.rules : [],
    overlays: Array.isArray(data.overlays) ? data.overlays : [],
    scripts: data.scripts && typeof data.scripts === 'object' ? data.scripts : {},
  };
}

function prefabCounts(kind, data) {
  if (kind === 'ui') return { components: data.components.length };
  return {
    nodes: data.nodes.length,
    effects: data.effects.length,
    events: data.events.length,
    animations: data.animations.length,
    rules: data.rules.length,
    overlays: data.overlays.length,
  };
}

function writePrefabThumb(id, dataUrl, dir = PREFAB_DATA) {
  const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl || '').trim());
  if (!m) return null;
  const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
  if (!buf.length || buf.length > MAX_PREFAB_THUMB_BYTES) throw new Error('缩略图过大（≤800KB）');
  const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
  const file = `${id}.thumb.${ext}`;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, file), buf);
  return file;
}

function prefabFallbackSvg(entry) {
  const name = String(entry.name || entry.id || 'Prefab').replace(/[<>&"]/g, (c) => ({
    '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;',
  }[c]));
  const kind = entry.kind === 'ui' ? '2D 组件模板' : '3D 节点模板';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180">
  <rect width="320" height="180" fill="#0b1422"/>
  <rect x="10" y="10" width="300" height="160" rx="10" fill="none" stroke="#1f3b57"/>
  <path d="M40 130 L110 70 L170 110 L235 55 L285 95" fill="none" stroke="#2b6f97" stroke-width="2"/>
  <circle cx="110" cy="70" r="4" fill="#4fd1ff"/><circle cx="235" cy="55" r="4" fill="#4fd1ff"/>
  <text x="24" y="38" fill="#eaf6ff" font-family="Microsoft YaHei, sans-serif" font-size="16">${name}</text>
  <text x="24" y="158" fill="#7d93aa" font-family="Microsoft YaHei, sans-serif" font-size="12">${kind}</text>
</svg>`;
}

function readBody(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sceneApiPlugin() {
  return {
    name: 'studio-scene-api',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url || '/', 'http://127.0.0.1');

        // 2D 资源库图片静态服务（仅 uploads 下的 png/jpg/webp/svg）
        if (url.pathname.startsWith('/assets/library/') && (req.method === 'GET' || req.method === 'HEAD')) {
          const rel = safeAssetUploadPath(url.pathname.slice('/assets/library/'.length));
          if (!rel) { res.statusCode = 404; return res.end('not found'); }
          const full = path.join(PUBLIC_ASSETS, rel);
          if (!fs.existsSync(full)) { res.statusCode = 404; return res.end('asset not found'); }
          const ext = path.extname(full).toLowerCase();
          res.setHeader('Content-Type', ASSET_CONTENT_TYPES[ext] || 'application/octet-stream');
          res.setHeader('Cache-Control', 'no-store');
          res.setHeader('X-Content-Type-Options', 'nosniff');
          if (ext === '.svg') {
            res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
          }
          if (req.method === 'HEAD') return res.end();
          return res.end(fs.readFileSync(full));
        }

        // 材质纹理静态服务（仅 /assets/textures 下的 png/jpg/webp）
        if (url.pathname.startsWith('/assets/textures/') && (req.method === 'GET' || req.method === 'HEAD')) {
          const rel = textureRelPath(url.pathname);
          if (!rel) { res.statusCode = 404; return res.end('not found'); }
          const full = path.join(PUBLIC_TEXTURES, rel);
          if (!fs.existsSync(full)) { res.statusCode = 404; return res.end('texture not found'); }
          res.setHeader('Content-Type', TEXTURE_CONTENT_TYPES[path.extname(full).toLowerCase()] || 'application/octet-stream');
          res.setHeader('Cache-Control', 'no-store');
          res.setHeader('X-Content-Type-Options', 'nosniff');
          if (req.method === 'HEAD') return res.end();
          return res.end(fs.readFileSync(full));
        }

        // ③ IBL 全景资源静态服务（viewer/public/textures/*：.hdr / 等距柱状图片）
        if (url.pathname.startsWith('/textures/') && (req.method === 'GET' || req.method === 'HEAD')) {
          let rel = String(url.pathname.slice('/textures/'.length));
          try { rel = decodeURIComponent(rel); } catch { return res.status(404).end('not found'); }
          if (!rel || rel.includes('..') || rel.includes('\\') || rel.includes('\0') || !/^[A-Za-z0-9][A-Za-z0-9._/-]*\.(hdr|png|jpe?g|webp)$/i.test(rel)) {
            res.statusCode = 404; return res.end('not found');
          }
          const full = path.join(VIEWER, 'public', 'textures', rel);
          if (!fs.existsSync(full)) { res.statusCode = 404; return res.end('texture not found'); }
          const ext = path.extname(full).toLowerCase();
          const types = { '.hdr': 'application/octet-stream', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
          res.setHeader('Content-Type', types[ext] || 'application/octet-stream');
          res.setHeader('Cache-Control', 'no-store');
          res.setHeader('X-Content-Type-Options', 'nosniff');
          if (req.method === 'HEAD') return res.end();
          return res.end(fs.readFileSync(full));
        }

        // glTF 资源静态服务（Studio 视口直接加载 /models/*.glb；Runtime 侧由 viewer 自己托管）
        if (url.pathname.startsWith('/models/') && (req.method === 'GET' || req.method === 'HEAD')) {
          const rel = safeModelRelPath(url.pathname.slice('/models/'.length));
          if (!rel) { res.statusCode = 404; return res.end('not found'); }
          const full = path.join(PUBLIC_MODELS, rel);
          if (!fs.existsSync(full)) { res.statusCode = 404; return res.end('model not found'); }
          res.setHeader('Content-Type', MODEL_CONTENT_TYPES[path.extname(rel).toLowerCase()] || 'application/octet-stream');
          res.setHeader('Cache-Control', 'no-store');
          if (req.method === 'HEAD') return res.end();
          return res.end(fs.readFileSync(full));
        }

        // HA：匿名健康检查（只读、不含凭据；供网关 / 负载均衡探活；Studio 为单写实例，会话与 CSRF 在进程内存）
        if (url.pathname === '/api/health' && (req.method === 'GET' || req.method === 'HEAD')) {
          const body = JSON.stringify({
            ok: true, status: 'ok', role: 'studio', mode: 'single-writer',
            instance: process.env.DT_INSTANCE_ID || 'studio-1', pid: process.pid,
            uptimeSec: Math.round(process.uptime()), tbUrl: TB_URL,
          });
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.setHeader('X-Content-Type-Options', 'nosniff');
          res.setHeader('X-DT-Instance', process.env.DT_INSTANCE_ID || 'studio-1');
          res.setHeader('X-DT-Role', 'studio');
          return res.end(req.method === 'HEAD' ? undefined : body);
        }

        if (!url.pathname.startsWith('/api/')) return next();

        try {
          // ---------------- 权限与多租户 v1 ----------------
          // 登录/会话/管理接口先于统一鉴权（登录本身必须匿名可达）；
          // 其余 /api/* 全部要求有效会话或 Bearer Token，并按角色/方法校验。
          if (url.pathname.startsWith('/api/auth/') || url.pathname.startsWith('/api/admin/')) {
            const handled = await authApi.handle(req, res, url);
            if (handled) return;
          }
          const ctx = authApi.authenticate(req);
          const denied = authApi.authorize(ctx, req.method || 'GET', url.pathname, req);
          if (denied) {
            return sendJson(res, denied.status, { ok: false, code: denied.code, error: denied.error });
          }
          const tenantId = ctx.tenantId;

          // P4-M6：发布中心（/api/releases*，仅本机回环可调用；该前缀由发布模块独占）
          if (url.pathname === '/api/releases' || url.pathname.startsWith('/api/releases/')) {
            await releaseApi.handle(req, res, url, ctx);
            return;
          }

          // M3：数据治理（/api/governance/*，由治理模块独占；鉴权已在上面统一完成）
          if (url.pathname === '/api/governance' || url.pathname.startsWith('/api/governance/')) {
            await governanceApi.handle(req, res, url, ctx);
            return;
          }

          // M4：分析（/api/analysis/*，只读 TB 遥测与 gov_*，由分析模块独占；鉴权已在上面统一完成）
          if (url.pathname === '/api/analysis' || url.pathname.startsWith('/api/analysis/')) {
            await analysisApi.handle(req, res, url, ctx);
            return;
          }

          // M5：仿真（/api/simulation/*，只读 TB gov_* 与遥测，由仿真模块独占；鉴权已在上面统一完成）
          if (url.pathname === '/api/simulation' || url.pathname.startsWith('/api/simulation/')) {
            await simulationApi.handle(req, res, url, ctx);
            return;
          }

          if (url.pathname.startsWith('/api/ai/')) {
            const handled = await aiApi.handle(req, res, url);
            if (handled) return;
          }

          if (url.pathname === '/api/models' && req.method === 'GET') {
            return sendJson(res, 200, { ok: true, models: listModels(tenantId) });
          }

          if (url.pathname === '/api/models' && req.method === 'POST') {
            const file = safeModelName(url.searchParams.get('file'));
            if (!file) return sendJson(res, 400, { ok: false, error: '非法模型文件名（仅允许字母数字._-，且以 .glb/.gltf/.obj/.stl/.fbx/.ply/.pcd/.las 结尾）' });
            let buf;
            try {
              buf = await readBodyBuffer(req, modelLimitFor(file));
            } catch (e) {
              return sendJson(res, 400, { ok: false, error: (e && e.message) || '读取上传内容失败' });
            }
            const invalid = validateModelBytes(file, buf);
            if (invalid) return sendJson(res, 400, { ok: false, error: invalid });
            const dirs = modelsDirFor(tenantId);
            fs.mkdirSync(dirs.publicDir, { recursive: true });
            fs.writeFileSync(path.join(dirs.publicDir, file), buf);
            const written = [path.join(dirs.publicDir, file)];
            if (fs.existsSync(path.join(VIEWER, 'dist'))) {
              fs.mkdirSync(dirs.distDir, { recursive: true });
              fs.writeFileSync(path.join(dirs.distDir, file), buf);
              written.push(path.join(dirs.distDir, file));
            }
            return sendJson(res, 200, { ok: true, file, url: dirs.urlPrefix + file, format: modelExtOf(file).slice(1), size: buf.length, written, models: listModels(tenantId) });
          }

          // P2.6-M1：2D 资源库上传资产（list / upload / delete；按租户隔离）
          if (url.pathname === '/api/assets' && req.method === 'GET') {
            return sendJson(res, 200, { ok: true, assets: listAssets(tenantId) });
          }

          if (url.pathname === '/api/assets' && req.method === 'POST') {
            const buf = await readBodyBuffer(req, MAX_ASSET_BYTES);
            if (!buf.length) return sendJson(res, 400, { ok: false, error: '文件为空' });
            const sniffed = sniffAssetFormat(buf);
            if (!sniffed) {
              return sendJson(res, 400, { ok: false, error: '仅支持 PNG / JPG / WebP / SVG 图片（按文件内容识别）' });
            }
            if (sniffed.format === 'svg') {
              const invalid = validateSvgText(sniffed.text);
              if (invalid) return sendJson(res, 400, { ok: false, error: invalid });
            }
            const id = `up-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
            const file = id + sniffed.ext;
            const dirs = assetsDirsFor(tenantId);
            fs.mkdirSync(dirs.publicDir, { recursive: true });
            fs.writeFileSync(path.join(dirs.publicDir, file), buf);
            const written = [path.join(dirs.publicDir, file)];
            if (fs.existsSync(path.join(VIEWER, 'dist'))) {
              fs.mkdirSync(dirs.distDir, { recursive: true });
              fs.writeFileSync(path.join(dirs.distDir, file), buf);
              written.push(path.join(dirs.distDir, file));
            }
            const dims = imageDimensions(buf, sniffed.format, sniffed.text);
            const size = fitAssetSize(dims.w, dims.h);
            const name = cleanAssetName(url.searchParams.get('name'));
            const asset = {
              id,
              name,
              originalName: String(url.searchParams.get('name') || name).slice(0, 200),
              format: sniffed.format,
              size: buf.length,
              w: size.w,
              h: size.h,
              file,
              tenantId,
              url: assetPublicUrl(file, tenantId),
              createdAt: new Date().toISOString(),
            };
            const manifest = readAssetManifest();
            manifest.assets = [asset, ...manifest.assets.filter((a) => a.id !== id)];
            writeAssetManifest(manifest);
            return sendJson(res, 200, { ok: true, asset, assets: listAssets(tenantId), written });
          }

          if (url.pathname === '/api/assets' && req.method === 'DELETE') {
            const id = String(url.searchParams.get('id') || '').trim();
            if (!/^up-[a-z0-9-]{4,80}$/.test(id)) {
              return sendJson(res, 400, { ok: false, error: '非法资源 id' });
            }
            const manifest = readAssetManifest();
            const asset = manifest.assets.find((a) => a.id === id);
            if (!asset || !assetVisibleTo(asset, tenantId)) {
              return sendJson(res, 404, { ok: false, error: `资源不存在或为内置资源：${id}` });
            }
            const removed = [];
            for (const root of [PUBLIC_ASSETS, DIST_ASSETS]) {
              const full = path.join(root, assetTenantRel(asset.tenantId || DEFAULT_TENANT, ASSET_UPLOAD_DIR), asset.file);
              if (fs.existsSync(full)) {
                fs.unlinkSync(full);
                removed.push(full);
              }
            }
            manifest.assets = manifest.assets.filter((a) => a.id !== id);
            writeAssetManifest(manifest);
            return sendJson(res, 200, { ok: true, id, removed, assets: listAssets(tenantId) });
          }

          // P4-M1：3D 材质纹理库（list / upload / delete；按租户隔离）
          if (url.pathname === '/api/textures' && req.method === 'GET') {
            return sendJson(res, 200, { ok: true, textures: listTextures(tenantId) });
          }

          if (url.pathname === '/api/textures' && req.method === 'POST') {
            const buf = await readBodyBuffer(req, MAX_TEXTURE_BYTES);
            if (!buf.length) return sendJson(res, 400, { ok: false, error: '文件为空' });
            const sniffed = sniffAssetFormat(buf);
            if (!sniffed || sniffed.format === 'svg') {
              return sendJson(res, 400, { ok: false, error: '纹理仅支持 PNG / JPG / WebP（按文件内容识别）' });
            }
            const id = `tex-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
            const file = id + sniffed.ext;
            const dirs = texturesDirsFor(tenantId);
            fs.mkdirSync(dirs.publicDir, { recursive: true });
            fs.writeFileSync(path.join(dirs.publicDir, file), buf);
            const written = [path.join(dirs.publicDir, file)];
            if (fs.existsSync(path.join(VIEWER, 'dist'))) {
              fs.mkdirSync(dirs.distDir, { recursive: true });
              fs.writeFileSync(path.join(dirs.distDir, file), buf);
              written.push(path.join(dirs.distDir, file));
            }
            const dims = imageDimensions(buf, sniffed.format);
            const name = cleanTextureName(url.searchParams.get('name'));
            const texture = {
              id,
              name,
              originalName: String(url.searchParams.get('name') || name).slice(0, 200),
              format: sniffed.format,
              size: buf.length,
              w: Number(dims.w) || 0,
              h: Number(dims.h) || 0,
              file,
              tenantId,
              url: texturePublicUrl(file, tenantId),
              createdAt: new Date().toISOString(),
            };
            const manifest = readTextureManifest();
            manifest.textures = [texture, ...manifest.textures.filter((t) => t.id !== id)];
            writeTextureManifest(manifest);
            return sendJson(res, 200, { ok: true, texture, textures: listTextures(tenantId), written });
          }

          if (url.pathname === '/api/textures' && req.method === 'DELETE') {
            const id = String(url.searchParams.get('id') || '').trim();
            if (!/^tex-[a-z0-9-]{4,80}$/.test(id)) {
              return sendJson(res, 400, { ok: false, error: '非法纹理 id' });
            }
            const manifest = readTextureManifest();
            const texture = manifest.textures.find((t) => t.id === id);
            if (!texture || !textureVisibleTo(texture, tenantId)) {
              return sendJson(res, 404, { ok: false, error: `纹理不存在：${id}` });
            }
            const removed = [];
            const rel = texturesDirsFor(texture.tenantId || DEFAULT_TENANT).relPrefix;
            for (const root of [PUBLIC_TEXTURES, DIST_TEXTURES]) {
              const full = path.join(root, rel, texture.file);
              if (fs.existsSync(full)) {
                fs.unlinkSync(full);
                removed.push(full);
              }
            }
            manifest.textures = manifest.textures.filter((t) => t.id !== id);
            writeTextureManifest(manifest);
            return sendJson(res, 200, { ok: true, id, removed, textures: listTextures(tenantId) });
          }

          if (url.pathname === '/api/scenes' && req.method === 'GET') {
            return sendJson(res, 200, { ok: true, scenes: listScenes(tenantId), tenantId });
          }

          if (url.pathname === '/api/scene' && req.method === 'GET') {
            const file = safeName(url.searchParams.get('file') || 'factory.scene.json');
            if (!file) return sendJson(res, 400, { ok: false, error: '非法文件名' });
            const dirs = scenesDirsFor(tenantId);
            const full = path.join(dirs.publicDir, file);
            if (!fs.existsSync(full)) return sendJson(res, 404, { ok: false, error: `场景不存在: ${file}` });
            const scene = JSON.parse(fs.readFileSync(full, 'utf8'));
            return sendJson(res, 200, { ok: true, file, scene, scenes: listScenes(tenantId) });
          }

          // MCP v1：纯校验（不写盘），dryRun 与 Agent 预检共用
          if (url.pathname === '/api/scene/validate' && req.method === 'POST') {
            const body = JSON.parse(await readBody(req));
            const scene = body.scene;
            if (!scene || typeof scene !== 'object' || Array.isArray(scene)) {
              return sendJson(res, 400, { ok: false, error: '缺少场景 JSON（scene 必须为对象）' });
            }
            return sendJson(res, 200, { ok: true, ...validateSceneReport(scene) });
          }

          // MCP v1：把已保存的 public 场景校验后发布到 dist（不重新编辑场景）
          if (url.pathname === '/api/scene/publish' && req.method === 'POST') {
            const body = JSON.parse(await readBody(req));
            const file = safeName(body.file);
            if (!file) return sendJson(res, 400, { ok: false, error: '非法文件名（仅允许字母数字._-，且以 .json 结尾）' });
            const dirs = scenesDirsFor(tenantId);
            const src = path.join(dirs.publicDir, file);
            if (!fs.existsSync(src)) return sendJson(res, 404, { ok: false, error: `场景不存在: ${file}` });
            let scene;
            try {
              scene = JSON.parse(fs.readFileSync(src, 'utf8'));
            } catch {
              return sendJson(res, 400, { ok: false, error: `场景 JSON 无法解析: ${file}` });
            }
            const report = validateSceneReport(scene);
            if (!report.valid) return sendJson(res, 400, { ok: false, error: '场景校验失败，未发布', ...report });
            const text = JSON.stringify(scene, null, 2) + '\n';
            fs.mkdirSync(dirs.distDir, { recursive: true });
            const dist = path.join(dirs.distDir, file);
            fs.writeFileSync(dist, text, 'utf8');
            return sendJson(res, 200, { ok: true, file, tenantId, written: [dist], bytes: Buffer.byteLength(text), publishedAt: new Date().toISOString() });
          }

          if (url.pathname === '/api/scene' && req.method === 'POST') {
            const body = JSON.parse(await readBody(req));
            const file = safeName(body.file);
            if (!file) return sendJson(res, 400, { ok: false, error: '非法文件名（仅允许字母数字._-，且以 .json 结尾）' });
            const scene = body.scene;
            if (!validateScene(scene)) {
              const errors = (validateScene.errors || []).slice(0, 20).map((e) => ({
                path: e.instancePath || '/',
                message: e.message,
              }));
              return sendJson(res, 400, { ok: false, error: 'schema 校验失败', errors });
            }
            // P2-M3 / P2.5-M1：脚本语法 + v1.5 组件事件语义校验（MCP 直写也不能绕过）
            const scriptErrors = validateSceneScripts(scene);
            if (scriptErrors.length) {
              return sendJson(res, 400, { ok: false, error: '脚本校验失败', errors: scriptErrors });
            }
            const semantics = validateSceneSemantics(scene);
            if (semantics.errors.length) {
              return sendJson(res, 400, { ok: false, error: '场景语义校验失败', errors: semantics.errors.slice(0, 20) });
            }
            const text = JSON.stringify(scene, null, 2) + '\n';
            const dirs = scenesDirsFor(tenantId);
            fs.mkdirSync(dirs.publicDir, { recursive: true });
            fs.writeFileSync(path.join(dirs.publicDir, file), text, 'utf8');
            const written = [path.join(dirs.publicDir, file)];
            // 若 viewer 已构建，同步写入 dist，让 5180 运行时无需重新构建即可预览
            if (fs.existsSync(path.join(VIEWER, 'dist'))) {
              fs.mkdirSync(dirs.distDir, { recursive: true });
              fs.writeFileSync(path.join(dirs.distDir, file), text, 'utf8');
              written.push(path.join(dirs.distDir, file));
            }
            // M3：场景保存即记录版本快照（内容未变时自动跳过）
            let sceneVersion = null;
            try {
              const snap = governanceApi.snapshotScene({ file, scene, tenantId, actor: (ctx && ctx.user && ctx.user.email) || (ctx && ctx.actor) || 'unknown' });
              sceneVersion = snap && snap.version ? snap.version.id : null;
            } catch { /* 快照失败不阻塞场景保存 */ }
            return sendJson(res, 200, { ok: true, file, tenantId, written, scenes: listScenes(tenantId), version: sceneVersion });
          }

          // P4-M3：Play 模式临时草稿（__play-draft.json，不写正式场景，不影响 validate:scene）
          if (url.pathname === '/api/play-draft' && req.method === 'POST') {
            let body;
            try {
              body = JSON.parse(await readBody(req));
            } catch {
              return sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' });
            }
            const scene = body && body.scene ? body.scene : body;
            if (!scene || typeof scene !== 'object' || Array.isArray(scene)) {
              return sendJson(res, 400, { ok: false, error: '缺少场景 JSON（scene 必须为对象）' });
            }
            if (!validateScene(scene)) {
              const errors = (validateScene.errors || []).slice(0, 20).map((e) => ({
                path: e.instancePath || '/',
                message: e.message,
              }));
              return sendJson(res, 400, { ok: false, error: 'schema 校验失败', errors });
            }
            const scriptErrors = validateSceneScripts(scene);
            if (scriptErrors.length) {
              return sendJson(res, 400, { ok: false, error: '脚本校验失败', errors: scriptErrors });
            }
            const semantics = validateSceneSemantics(scene);
            if (semantics.errors.length) {
              return sendJson(res, 400, { ok: false, error: '场景语义校验失败', errors: semantics.errors.slice(0, 20) });
            }
            const file = '__play-draft.json';
            const text = JSON.stringify(scene, null, 2) + '\n';
            const dirs = scenesDirsFor(tenantId);
            fs.mkdirSync(dirs.publicDir, { recursive: true });
            fs.writeFileSync(path.join(dirs.publicDir, file), text, 'utf8');
            const written = [path.join(dirs.publicDir, file)];
            let viewerBuilt = false;
            if (fs.existsSync(path.join(VIEWER, 'dist'))) {
              viewerBuilt = true;
              fs.mkdirSync(dirs.distDir, { recursive: true });
              fs.writeFileSync(path.join(dirs.distDir, file), text, 'utf8');
              written.push(path.join(dirs.distDir, file));
            }
            return sendJson(res, 200, { ok: true, file, written, viewerBuilt, bytes: Buffer.byteLength(text) });
          }

          if (url.pathname === '/api/play-draft' && req.method === 'DELETE') {
            const removed = [];
            const dirs = scenesDirsFor(tenantId);
            for (const dir of [dirs.publicDir, dirs.distDir]) {
              const full = path.join(dir, '__play-draft.json');
              if (fs.existsSync(full)) {
                fs.unlinkSync(full);
                removed.push(full);
              }
            }
            return sendJson(res, 200, { ok: true, removed });
          }

          // ---------------- P4-M4：Prefab / 模板库（按租户隔离；内置共享只读） ----------------
          if (url.pathname === '/api/prefabs' && req.method === 'GET' && url.searchParams.get('id')) {
            const id = safePrefabId(url.searchParams.get('id'));
            const entry = id ? readPrefabManifest().prefabs.find((p) => p.id === id && prefabVisibleTo(p, tenantId)) : null;
            const record = readPrefabData(entry);
            if (!record) return sendJson(res, 404, { ok: false, error: '模板不存在' });
            return sendJson(res, 200, { ok: true, prefab: record });
          }

          if (url.pathname === '/api/prefabs' && req.method === 'GET') {
            fs.mkdirSync(prefabDirFor(tenantId), { recursive: true });
            return sendJson(res, 200, { ok: true, prefabs: listPrefabs(tenantId) });
          }

          if (url.pathname === '/api/prefabs/thumb' && (req.method === 'GET' || req.method === 'HEAD')) {
            const id = safePrefabId(url.searchParams.get('id'));
            const entry = id ? readPrefabManifest().prefabs.find((p) => p.id === id && prefabVisibleTo(p, tenantId)) : null;
            if (!entry) return sendJson(res, 404, { ok: false, error: '模板不存在' });
            const thumbFile = entry.thumb ? path.basename(entry.thumb) : '';
            const full = thumbFile ? path.join(prefabFileDir(entry), thumbFile) : '';
            const ext = thumbFile ? path.extname(thumbFile).toLowerCase() : '';
            const types = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
            res.setHeader('Cache-Control', 'no-store');
            res.setHeader('X-Content-Type-Options', 'nosniff');
            if (full && fs.existsSync(full) && types[ext]) {
              res.setHeader('Content-Type', types[ext]);
              if (ext === '.svg') res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
              return res.end(req.method === 'HEAD' ? undefined : fs.readFileSync(full));
            }
            res.setHeader('Content-Type', 'image/svg+xml');
            res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
            return res.end(req.method === 'HEAD' ? undefined : prefabFallbackSvg(entry));
          }

          if (url.pathname === '/api/prefabs' && req.method === 'POST') {
            let body;
            try { body = JSON.parse(await readBody(req, MAX_PREFAB_BYTES)); } catch (e) {
              return sendJson(res, 400, { ok: false, error: '模板请求体不是有效 JSON 或超过 2MB' });
            }
            const kind = PREFAB_KINDS.has(body.kind) ? body.kind : 'node';
            const requestedId = body.id ? safePrefabId(body.id) : null;
            if (body.id && !requestedId) return sendJson(res, 400, { ok: false, error: '非法模板 id' });
            const manifest = readPrefabManifest();
            const entry = requestedId
              ? manifest.prefabs.find((p) => p.id === requestedId && prefabVisibleTo(p, tenantId))
              : null;
            if (entry && entry.builtin) return sendJson(res, 403, { ok: false, error: '内置模板只读，请另存为新模板' });
            let data;
            try { data = normalizePrefabData(kind, body.data); } catch (e) {
              return sendJson(res, 400, { ok: false, error: e.message });
            }
            const name = cleanPrefabName(body.name || entry?.name || '');
            const now = new Date().toISOString();
            let id = entry?.id;
            if (!id) {
              const stem = name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 24) || 'prefab';
              id = `pf-${stem}-${Date.now().toString(36).slice(-6)}${Math.random().toString(36).slice(2, 5)}`;
              while (manifest.prefabs.some((p) => p.id === id)) id += 'x';
            }
            const dir = prefabDirFor(tenantId);
            const file = `${id}.json`;
            const record = {
              schema: 'dt-prefab@1',
              id,
              name,
              kind,
              builtin: false,
              tenantId,
              description: String(body.description || entry?.description || '').slice(0, 200),
              createdAt: entry?.createdAt || now,
              updatedAt: now,
              data,
            };
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, file), JSON.stringify(record, null, 2) + '\n', 'utf8');
            let thumb = entry?.thumb || '';
            if (body.thumbnail) {
              try {
                const next = writePrefabThumb(id, body.thumbnail, dir);
                if (next) {
                  if (thumb && thumb !== next) {
                    const old = path.join(prefabFileDir(entry), path.basename(thumb));
                    if (fs.existsSync(old)) fs.unlinkSync(old);
                  }
                  thumb = next;
                }
              } catch (e) {
                return sendJson(res, 400, { ok: false, error: '缩略图无效：' + e.message });
              }
            }
            const counts = prefabCounts(kind, data);
            if (entry) {
              Object.assign(entry, {
                name, kind, file, thumb, counts, updatedAt: now,
                description: record.description,
              });
            } else {
              manifest.prefabs.push({
                id, name, kind, builtin: false, tenantId, file, thumb, counts,
                description: record.description, createdAt: now, updatedAt: now,
              });
            }
            writePrefabManifest(manifest);
            const item = listPrefabs(tenantId).find((p) => p.id === id) || null;
            return sendJson(res, 200, { ok: true, prefab: item });
          }

          if (url.pathname === '/api/prefabs' && req.method === 'PATCH') {
            const id = safePrefabId(url.searchParams.get('id'));
            if (!id) return sendJson(res, 400, { ok: false, error: '非法模板 id' });
            let body;
            try { body = JSON.parse(await readBody(req, 64 * 1024)); } catch {
              return sendJson(res, 400, { ok: false, error: '请求体不是有效 JSON' });
            }
            const manifest = readPrefabManifest();
            const entry = manifest.prefabs.find((p) => p.id === id && prefabVisibleTo(p, tenantId));
            if (!entry) return sendJson(res, 404, { ok: false, error: '模板不存在' });
            if (entry.builtin) return sendJson(res, 403, { ok: false, error: '内置模板只读' });
            if (body.name !== undefined) entry.name = cleanPrefabName(body.name);
            entry.updatedAt = new Date().toISOString();
            writePrefabManifest(manifest);
            return sendJson(res, 200, { ok: true, prefab: listPrefabs(tenantId).find((p) => p.id === id) || null });
          }

          if (url.pathname === '/api/prefabs' && req.method === 'DELETE') {
            const id = safePrefabId(url.searchParams.get('id'));
            if (!id) return sendJson(res, 400, { ok: false, error: '非法模板 id' });
            const manifest = readPrefabManifest();
            const entry = manifest.prefabs.find((p) => p.id === id && prefabVisibleTo(p, tenantId));
            if (!entry) return sendJson(res, 404, { ok: false, error: '模板不存在' });
            if (entry.builtin) return sendJson(res, 403, { ok: false, error: '内置模板只读，不能删除' });
            manifest.prefabs = manifest.prefabs.filter((p) => p.id !== id);
            writePrefabManifest(manifest);
            const removed = [];
            const dir = prefabFileDir(entry);
            for (const f of [entry.file, entry.thumb].filter(Boolean)) {
              const full = path.join(dir, path.basename(f));
              if (fs.existsSync(full)) { fs.unlinkSync(full); removed.push(full); }
            }
            return sendJson(res, 200, { ok: true, removed });
          }

          if (url.pathname === '/api/twins' && req.method === 'GET') {
            const dirs = twinDirsFor(tenantId);
            fs.mkdirSync(dirs.type, { recursive: true });
            fs.mkdirSync(dirs.instance, { recursive: true });
            const { bundle, written } = writeTwinBundle(tenantId);
            return sendJson(res, 200, {
              ok: true,
              tenantId,
              types: bundle.types,
              instances: bundle.instances,
              bundle: tenantId === DEFAULT_TENANT ? 'twins/twins.json' : `twins/tenants/${tenantId}/twins.json`,
              written,
            });
          }

          if (url.pathname === '/api/twin' && req.method === 'GET') {
            const kind = twinKind(url.searchParams.get('kind'));
            if (!kind) return sendJson(res, 400, { ok: false, error: 'kind 仅支持 type / instance' });
            const id = safeTwinId(url.searchParams.get('id'));
            if (!id) return sendJson(res, 400, { ok: false, error: '非法孪生体 id' });
            const data = readTwinData(tenantId, kind, id);
            if (!data) return sendJson(res, 404, { ok: false, error: `孪生体不存在：${kind}/${id}` });
            return sendJson(res, 200, { ok: true, kind, id, data });
          }

          if (url.pathname === '/api/twin' && req.method === 'POST') {
            const body = JSON.parse(await readBody(req));
            const kind = twinKind(body.kind);
            if (!kind) return sendJson(res, 400, { ok: false, error: 'kind 仅支持 type / instance' });
            const data = body.data;
            const errors = [];
            const schemaValidator = kind === 'type' ? validateTwinTypeSchema : validateTwinInstanceSchema;
            if (!schemaValidator(data)) {
              for (const e of (schemaValidator.errors || []).slice(0, 20)) {
                errors.push({ path: e.instancePath || '/', message: e.message || 'schema 错误' });
              }
            }
            if (data && typeof data === 'object' && !Array.isArray(data)) {
              if (kind === 'type') {
                errors.push(...validateTwinType(data));
              } else {
                const type = data.typeId ? readTwinData(tenantId, 'type', data.typeId) : null;
                if (!type) {
                  errors.push({ path: '/typeId', message: `类型不存在：${data.typeId || '（空）'}` });
                } else {
                  errors.push(...validateTwinInstance(data, type));
                }
              }
            }
            if (errors.length) {
              const seen = new Set();
              const uniq = [];
              for (const e of errors) {
                const k = `${e.path}|${e.message}`;
                if (seen.has(k)) continue;
                seen.add(k);
                uniq.push(e);
              }
              return sendJson(res, 400, { ok: false, error: '孪生体校验失败', errors: uniq.slice(0, 30) });
            }
            const saved = kind === 'type' ? normalizeTwinType(data) : normalizeTwinInstance(data);
            const id = safeTwinId(saved.id);
            if (!id) return sendJson(res, 400, { ok: false, error: '非法孪生体 id' });
            const dir = twinDirsFor(tenantId)[kind];
            fs.mkdirSync(dir, { recursive: true });
            const file = path.join(dir, id + '.json');
            fs.writeFileSync(file, JSON.stringify(saved, null, 2) + '\n', 'utf8');
            const { bundle, written } = writeTwinBundle(tenantId);
            return sendJson(res, 200, {
              ok: true,
              kind,
              id,
              written: [file, ...written],
              types: bundle.types,
              instances: bundle.instances,
            });
          }

          if (url.pathname === '/api/twin' && req.method === 'DELETE') {
            const kind = twinKind(url.searchParams.get('kind'));
            if (!kind) return sendJson(res, 400, { ok: false, error: 'kind 仅支持 type / instance' });
            const id = safeTwinId(url.searchParams.get('id'));
            if (!id) return sendJson(res, 400, { ok: false, error: '非法孪生体 id' });
            const file = path.join(twinDirsFor(tenantId)[kind], id + '.json');
            if (!fs.existsSync(file)) return sendJson(res, 404, { ok: false, error: `孪生体不存在：${kind}/${id}` });
            if (kind === 'type') {
              const users = readTwinList(tenantId, 'instance').filter((i) => i && i.typeId === id);
              if (users.length) {
                return sendJson(res, 409, {
                  ok: false,
                  error: `类型仍被 ${users.length} 个实例引用，请先删除实例：${users.map((i) => i.id).join(', ')}`,
                });
              }
            }
            fs.unlinkSync(file);
            const { bundle, written } = writeTwinBundle(tenantId);
            return sendJson(res, 200, {
              ok: true,
              kind,
              id,
              deleted: file,
              written,
              types: bundle.types,
              instances: bundle.instances,
            });
          }

          if (url.pathname === '/api/tb/devices' && req.method === 'GET') {
            try {
              const data = await tbGet('/api/tenant/devices?pageSize=100&page=0');
              const devices = ((data && data.data) || []).map((d) => ({
                id: d.id && d.id.id ? d.id.id : '',
                name: d.name,
                label: d.label || '',
                type: d.type || '',
              })).sort((a, b) => String(a.name).localeCompare(String(b.name)));
              return sendJson(res, 200, {
                ok: true,
                devices,
                total: data && data.totalElements !== undefined ? data.totalElements : devices.length,
                source: TB_URL,
              });
            } catch (e) {
              return sendJson(res, 502, {
                ok: false,
                error: 'ThingsBoard 设备拉取失败：' + (e && e.message ? e.message : String(e)),
                source: TB_URL,
              });
            }
          }

          // MCP v1：设备遥测查询（复用 Studio 的 TB 登录与 30 分钟内存 token）
          if (url.pathname === '/api/tb/telemetry' && req.method === 'GET') {
            try {
              const deviceName = String(url.searchParams.get('device') || '').trim();
              const deviceIdParam = String(url.searchParams.get('deviceId') || '').trim();
              const keysRaw = String(url.searchParams.get('keys') || '').trim();
              const keys = keysRaw.split(',').map((k) => k.trim()).filter(Boolean);
              if (!keys.length) return sendJson(res, 400, { ok: false, error: '缺少 keys（逗号分隔的测点，如 rpm,temperature）' });
              if (keys.length > 20) return sendJson(res, 400, { ok: false, error: 'keys 最多 20 个' });
              if (keys.some((k) => !/^[A-Za-z0-9_.:-]{1,64}$/.test(k))) {
                return sendJson(res, 400, { ok: false, error: 'keys 含非法字符（仅字母数字 _ . : -）' });
              }
              let device = null;
              if (deviceIdParam) {
                if (!/^[0-9a-fA-F-]{36}$/.test(deviceIdParam)) return sendJson(res, 400, { ok: false, error: 'deviceId 必须是 UUID' });
                device = { id: deviceIdParam, name: deviceName || deviceIdParam };
              } else if (deviceName) {
                const data = await tbGet('/api/tenant/devices?pageSize=100&page=0');
                const hit = ((data && data.data) || []).find((d) => String(d.name).toLowerCase() === deviceName.toLowerCase());
                if (!hit) return sendJson(res, 404, { ok: false, error: `TB 设备不存在：${deviceName}` });
                device = { id: hit.id && hit.id.id ? hit.id.id : '', name: hit.name };
              } else {
                return sendJson(res, 400, { ok: false, error: '缺少 device 或 deviceId' });
              }
              if (!device.id) return sendJson(res, 404, { ok: false, error: `无法解析设备 id：${deviceName || deviceIdParam}` });
              const now = Date.now();
              const endTs = url.searchParams.get('endTs') !== null ? Number(url.searchParams.get('endTs')) : now;
              const startTs = url.searchParams.get('startTs') !== null ? Number(url.searchParams.get('startTs')) : endTs - 3600000;
              const limit = url.searchParams.get('limit') !== null ? Number(url.searchParams.get('limit')) : 200;
              if (!Number.isFinite(startTs) || !Number.isFinite(endTs) || startTs < 0 || endTs <= 0 || startTs >= endTs) {
                return sendJson(res, 400, { ok: false, error: 'startTs/endTs 必须是毫秒时间戳且 startTs < endTs' });
              }
              if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
                return sendJson(res, 400, { ok: false, error: 'limit 必须是 1~1000 的整数' });
              }
              const qs = new URLSearchParams({
                keys: keys.join(','),
                startTs: String(Math.trunc(startTs)),
                endTs: String(Math.trunc(endTs)),
                limit: String(limit),
              });
              const telemetry = await tbGet(`/api/plugins/telemetry/DEVICE/${device.id}/values/timeseries?${qs.toString()}`);
              const counts = {};
              for (const key of keys) counts[key] = Array.isArray(telemetry[key]) ? telemetry[key].length : 0;
              return sendJson(res, 200, {
                ok: true,
                device,
                keys,
                startTs: Math.trunc(startTs),
                endTs: Math.trunc(endTs),
                limit,
                counts,
                telemetry,
                source: TB_URL,
              });
            } catch (e) {
              return sendJson(res, 502, {
                ok: false,
                error: 'ThingsBoard 遥测查询失败：' + (e && e.message ? e.message : String(e)),
                source: TB_URL,
              });
            }
          }

          return sendJson(res, 404, { ok: false, error: '未知 API' });
        } catch (err) {
          return sendJson(res, 500, { ok: false, error: err && err.message ? err.message : String(err) });
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [vue(), sceneApiPlugin()],
  // 本地完整版：__DT_DEMO__ = false（静态演示版见 vite.demo.config.js）
  define: { __DT_DEMO__: 'false' },
  resolve: {
    alias: { '@viewer': VIEWER },
    dedupe: ['@babylonjs/core', '@babylonjs/loaders', 'vue'],
  },
  server: {
    host: '127.0.0.1',
    port: 5190,
    strictPort: true,
    fs: { allow: [PROJECT] },
  },
  build: { target: 'esnext', outDir: 'dist', emptyOutDir: true },
});
