// 模型加载与实例化（M2 统一入口；gltf.js 保留为兼容层）
// - 网格模型：gltf/GLB（Babylon glTF loader）、OBJ（@babylonjs/loaders/OBJ）、STL（@babylonjs/loaders/STL）、
//   FBX（@babylonjs/loaders/FBX，Babylon 9 内置纯 TS 加载器，Apache-2.0）→ LoadAssetContainerAsync 统一加载，
//   按 scene 维度缓存容器（同 URL 只下载/解析一次），多节点复用同一容器实例化
// - 点云：PLY/PCD/LAS 走轻量自研解析（pointcloudParse.js，纯 JS）+ 抽样（maxPoints，默认 15 万）→ pointcloud.js 渲染
// - 失败兜底：渲染红色线框占位盒 + console.warn，不阻断场景
// 约定：网格作者单位为米，与场景单位一致；节点 <kind>.unitScale 是额外统一倍率。
// 节点参数：gltf/obj/stl/fbx → { url, unitScale? }；pointcloud → { url, format?, pointSize?, maxPoints?, unitScale? }
import {
  MeshBuilder,
  StandardMaterial,
  Color3,
  Mesh,
} from '@babylonjs/core';
import { LoadAssetContainerAsync } from '@babylonjs/core/Loading/sceneLoader';
import '@babylonjs/loaders/glTF';
import '@babylonjs/loaders/OBJ';
import '@babylonjs/loaders/STL';
import '@babylonjs/loaders/FBX';
import { parsePointCloud, normalizeMaxPoints, POINTCLOUD_FORMATS } from './pointcloudParse.js';
import { buildPointCloudMesh } from './pointcloud.js';

export const MESH_MODEL_KINDS = ['gltf', 'obj', 'stl', 'fbx'];
export const MODEL_KINDS = [...MESH_MODEL_KINDS, 'pointcloud'];

export function isModelKind(kind) {
  return MODEL_KINDS.includes(kind);
}

// 节点上该 kind 的配置对象（如 def.obj / def.pointcloud）
export function modelParam(def) {
  if (!def || !isModelKind(def.kind)) return null;
  const cfg = def[def.kind];
  return cfg && typeof cfg === 'object' ? cfg : null;
}

export function modelUrlOf(def) {
  const cfg = modelParam(def);
  return cfg && cfg.url ? String(cfg.url) : '';
}

export function modelDefsOf(json) {
  return (json?.nodes || []).filter((n) => isModelKind(n.kind));
}

// 去重后的模型 URL（包含所有模型 kind）
export function modelUrlsOf(json) {
  return [...new Set(modelDefsOf(json).map((n) => modelUrlOf(n)).filter(Boolean))];
}

// 仅网格模型 URL（不含点云）
export function meshUrlsOf(json) {
  return [...new Set(
    modelDefsOf(json)
      .filter((n) => MESH_MODEL_KINDS.includes(n.kind))
      .map((n) => modelUrlOf(n))
      .filter(Boolean),
  )];
}

export function gltfUrlsOf(json) {
  return [...new Set(
    (json?.nodes || [])
      .filter((n) => n.kind === 'gltf' && n.gltf && n.gltf.url)
      .map((n) => String(n.gltf.url)),
  )];
}

function getCache(scene) {
  let c = sceneCaches.get(scene);
  if (!c) {
    c = {
      containers: new Map(), // url -> AssetContainer
      inflight: new Map(), // url -> Promise<AssetContainer>
      failed: new Map(), // url -> Error
      cloud: new Map(), // pcKey -> parsed data
      cloudErr: new Map(), // pcKey -> Error
    };
    sceneCaches.set(scene, c);
  }
  return c;
}
const sceneCaches = new WeakMap();

function normCloudFormat(format) {
  const f = String(format || '').toLowerCase();
  return POINTCLOUD_FORMATS.includes(f) ? f : '';
}

function cloudKey(url, format, maxPoints) {
  return `pc:${url}:${normCloudFormat(format)}:${normalizeMaxPoints(maxPoints)}`;
}

function cloudOptsOf(def) {
  const cfg = (def && def.pointcloud) || {};
  return {
    url: cfg.url ? String(cfg.url) : '',
    format: normCloudFormat(cfg.format),
    maxPoints: normalizeMaxPoints(cfg.maxPoints),
  };
}

// 预加载场景中所有模型（网格容器 + 点云解析）；失败记录到 failed 表（后续实例化走占位兜底）
export async function preloadModels(scene, json) {
  const cache = getCache(scene);
  let loaded = 0;
  let failCount = 0;

  // ---- 网格模型 ----
  const meshUrls = meshUrlsOf(json);
  await Promise.all(meshUrls.map(async (url) => {
    if (cache.containers.has(url)) { loaded++; return; }
    if (cache.failed.has(url)) { failCount++; return; }
    try {
      let p = cache.inflight.get(url);
      if (!p) {
        p = LoadAssetContainerAsync(url, scene).then((container) => {
          cache.containers.set(url, container);
          return container;
        });
        cache.inflight.set(url, p);
      }
      const container = await p;
      cache.inflight.delete(url);
      loaded++;
      console.info('[runtime] 模型已加载:', url, '· meshes', container.meshes.length);
    } catch (e) {
      cache.inflight.delete(url);
      cache.failed.set(url, e);
      failCount++;
      console.error('[runtime] 模型加载失败:', url, (e && e.message) || e);
    }
  }));

  // ---- 点云 ----
  const byUrl = new Map(); // url -> Map<key, {format, maxPoints}>
  for (const def of modelDefsOf(json)) {
    if (def.kind !== 'pointcloud') continue;
    const o = cloudOptsOf(def);
    if (!o.url) continue;
    if (!byUrl.has(o.url)) byUrl.set(o.url, new Map());
    byUrl.get(o.url).set(cloudKey(o.url, o.format, o.maxPoints), { format: o.format, maxPoints: o.maxPoints });
  }
  await Promise.all([...byUrl.entries()].map(async ([url, keyMap]) => {
    const entries = [...keyMap.entries()];
    const pending = entries.filter(([k]) => !cache.cloud.has(k) && !cache.cloudErr.has(k));
    let bytes = null;
    let fetchErr = null;
    if (pending.length) {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        bytes = new Uint8Array(await res.arrayBuffer());
      } catch (e) {
        fetchErr = e;
      }
    }
    for (const [k, opt] of entries) {
      if (cache.cloud.has(k)) { loaded++; continue; }
      if (cache.cloudErr.has(k)) { failCount++; continue; }
      try {
        if (fetchErr) throw fetchErr;
        const data = parsePointCloud(bytes, { format: opt.format, url, maxPoints: opt.maxPoints });
        cache.cloud.set(k, data);
        loaded++;
        console.info(
          `[runtime] 点云已加载: ${url} · 格式 ${data.format.toUpperCase()} · 点数 ${data.total} → 抽样 ${data.sampled} (stride ${data.stride})`
          + (data.hasRgb ? '' : ' · 无 RGB，按高程色带着色'),
        );
      } catch (e) {
        cache.cloudErr.set(k, e);
        failCount++;
        console.error('[runtime] 点云加载失败:', url, (e && e.message) || e);
      }
    }
  }));

  return { loaded, failed: failCount };
}

export function hasModel(scene, url) {
  return getCache(scene).containers.has(url);
}

export function modelError(scene, url) {
  return getCache(scene).failed.get(url) || null;
}

export function hasGltf(scene, url) {
  return hasModel(scene, url);
}

export function gltfFailed(scene, url) {
  return modelError(scene, url);
}

export function hasPointCloud(scene, def) {
  const o = cloudOptsOf(def);
  return getCache(scene).cloud.has(cloudKey(o.url, o.format, o.maxPoints));
}

export function pointCloudError(scene, def) {
  const o = cloudOptsOf(def);
  return getCache(scene).cloudErr.get(cloudKey(o.url, o.format, o.maxPoints)) || null;
}

function buildFallback(scene, def, root, url, err) {
  const box = MeshBuilder.CreateBox(`${def.id}.fallback`, { size: 1 }, scene);
  const mat = new StandardMaterial(`${def.id}.fallbackMat`, scene);
  mat.diffuseColor = new Color3(0.35, 0.02, 0.03);
  mat.emissiveColor = new Color3(0.45, 0.02, 0.02);
  mat.wireframe = true;
  box.material = mat;
  box.parent = root;
  box.position.y = 0.5;
  box.isPickable = true;
  const errMsg = (err && err.message) || '未加载';
  if (def.kind === 'gltf') console.warn(`[runtime] glTF 占位兜底: ${def.id} -> ${url}`, errMsg);
  else console.warn(`[runtime] 模型占位兜底: ${def.id} (${def.kind}) -> ${url}`, errMsg);
  return box;
}

// 将 override 材质配置应用到模型实例的所有网格（clone 材质避免污染共享缓存）
function applyOverrideToMeshes(meshes, cfg) {
  const cloned = new Map();
  for (const mesh of meshes) {
    if (!mesh.material) continue;
    let mat = cloned.get(mesh.material);
    if (!mat) {
      mat = mesh.material.clone(`${mesh.material.name}_${mesh.name}_override`);
      cloned.set(mesh.material, mat);
    }
    if (cfg.baseColor && mat.diffuseColor) mat.diffuseColor = Color3.FromHexString(cfg.baseColor);
    if (cfg.emissiveColor && mat.emissiveColor) mat.emissiveColor = Color3.FromHexString(cfg.emissiveColor);
    if (cfg.specularColor && mat.specularColor) mat.specularColor = Color3.FromHexString(cfg.specularColor);
    if (typeof cfg.alpha === 'number') {
      mat.alpha = cfg.alpha;
      mat.backFaceCulling = cfg.alpha >= 1;
    } else if (mat.backFaceCulling !== undefined && mesh.material.backFaceCulling !== undefined) {
      mat.backFaceCulling = mesh.material.backFaceCulling;
    }
    mesh.material = mat;
  }
}

// 同步实例化（要求已 preloadModels）；返回 { primary, meshes, fallback }
export function instantiateModelNode(scene, def, root) {
  const cache = getCache(scene);
  const cfg = modelParam(def) || {};
  const url = cfg.url ? String(cfg.url) : '';

  if (def.kind === 'pointcloud') {
    if (!url) {
      return { primary: buildFallback(scene, def, root, '(未填写 url)', new Error('缺少 pointcloud.url')), meshes: [], fallback: true };
    }
    const key = cloudKey(url, cfg.format, cfg.maxPoints);
    const data = cache.cloud.get(key);
    if (!data) {
      const err = cache.cloudErr.get(key) || new Error('点云未预加载');
      return { primary: buildFallback(scene, def, root, url, err), meshes: [], fallback: true };
    }
    const { mesh } = buildPointCloudMesh(scene, def, root, data);
    const unitScale = Number(cfg.unitScale) || 1;
    if (unitScale !== 1) root.scaling.scaleInPlace(unitScale);
    root.metadata.pointCloud = {
      format: data.format,
      total: data.total,
      sampled: data.sampled,
      stride: data.stride,
      maxPoints: data.maxPoints,
      hasRgb: data.hasRgb,
    };
    return { primary: mesh, meshes: [mesh], fallback: false };
  }

  if (!url) {
    const label = def.kind === 'gltf' ? 'gltf.url' : `${def.kind}.url`;
    return { primary: buildFallback(scene, def, root, '(未填写 url)', new Error(`缺少 ${label}`)), meshes: [], fallback: true };
  }
  const container = cache.containers.get(url);
  if (!container) {
    const err = cache.failed.get(url) || new Error('模型未预加载');
    return { primary: buildFallback(scene, def, root, url, err), meshes: [], fallback: true };
  }
  const result = container.instantiateModelsToScene((name) => `${def.id}.${name}`, false);
  for (const node of result.rootNodes) node.parent = root;
  for (const ag of result.animationGroups) ag.stop();
  // v1.7：保留 AnimationGroup 供动画时间线 gltf 轨道复用（根 metadata 挂载，场景重建时随节点释放）
  if (root.metadata) root.metadata.animationGroups = result.animationGroups;
  const unitScale = Number(cfg.unitScale) || 1;
  if (unitScale !== 1) root.scaling.scaleInPlace(unitScale);
  // InstantiatedEntries 不含 meshes 列表（Babylon 9.x），从 rootNodes 子树收集
  const meshes = [];
  for (const node of result.rootNodes) {
    if (node instanceof Mesh) meshes.push(node);
    for (const m of node.getChildMeshes()) if (m instanceof Mesh) meshes.push(m);
  }
  if (def.material) applyOverrideToMeshes(meshes, def.material);
  const primary = def.material ? null : (meshes.find((m) => m.material) || meshes[0] || null);
  return { primary, meshes, fallback: false };
}
