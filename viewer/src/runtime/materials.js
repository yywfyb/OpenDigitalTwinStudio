// 材质库运行时（schema v1.6）：PBR / Standard / NodeMaterial 的统一构建与回填。
// Studio 编辑视口与 Runtime 共用本模块，保证材质参数在编辑态与运行态一致。
import {
  Color3,
  Color4,
  Material,
  Matrix,
  NodeMaterial,
  PBRMaterial,
  StandardMaterial,
  Texture,
  Vector2,
  Vector3,
  Vector4,
} from '@babylonjs/core';
// 注册全部官方 NodeMaterial 块：NME 产物可能引用任意块，Parse 时按 customType 查找注册表。
// 这是 Babylon 核心运行时模块，不是编辑器包；编辑器（NME UI）仍然只在 Studio 懒加载。
import '@babylonjs/core/Materials/Node/Blocks/allBlocks.js';
// 视觉轨 ④ 自定义片段着色器（schema v2.0 material.shader）
import { createCustomShaderMaterial, isShaderActive } from './customShader.js';

const DEFAULT_PARAMS = {
  baseColor: '#8b949e',
  metallic: 0,
  roughness: 0.7,
  emissiveColor: '#000000',
  emissiveIntensity: 1,
  alpha: 1,
  specularColor: '#5c6675',
};

export function normalizeMaterialParams(params = {}) {
  const p = { ...DEFAULT_PARAMS, ...(params || {}) };
  p.metallic = clamp01(p.metallic);
  p.roughness = clamp01(p.roughness);
  p.alpha = clamp01(p.alpha);
  p.emissiveIntensity = Number.isFinite(Number(p.emissiveIntensity))
    ? Math.max(0, Math.min(10, Number(p.emissiveIntensity)))
    : 1;
  return p;
}

function clamp01(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
}

function color(hex, fallback = '#000000') {
  try {
    return Color3.FromHexString(hex || fallback);
  } catch {
    return Color3.FromHexString(fallback);
  }
}

function hasAlphaTexture(def) {
  const t = def?.textures || {};
  return !!(t.albedo && /\.(png|webp)$/i.test(t.albedo));
}

function makeTexture(scene, url, name, scale = 1, uScale, vScale) {
  if (!url) return null;
  const tex = new Texture(url, scene, false, false, Texture.TRILINEAR_SAMPLINGMODE);
  tex.name = name;
  tex.hasAlpha = true;
  const s = Number.isFinite(Number(scale)) && Number(scale) > 0 ? Number(scale) : 1;
  tex.uScale = Number.isFinite(Number(uScale)) && Number(uScale) > 0 ? Number(uScale) : s;
  tex.vScale = Number.isFinite(Number(vScale)) && Number(vScale) > 0 ? Number(vScale) : s;
  return tex;
}

function applyTextures(mat, def, scene, name) {
  const textures = def.textures || {};
  const scale = textures.scale;
  const uScale = textures.uScale;
  const vScale = textures.vScale;
  const isPbr = mat instanceof PBRMaterial;
  if (textures.albedo) {
    mat.albedoTexture = null;
    const t = makeTexture(scene, textures.albedo, `${name}_albedo`, scale, uScale, vScale);
    if (isPbr) mat.albedoTexture = t;
    else mat.diffuseTexture = t;
    if (mat.alpha < 1 || hasAlphaTexture(def)) {
      t.hasAlpha = true;
      mat.useAlphaFromAlbedoTexture = true;
    }
  }
  if (textures.normal) {
    const t = makeTexture(scene, textures.normal, `${name}_normal`, scale, uScale, vScale);
    mat.bumpTexture = t;
  }
  if (textures.emissive) {
    const t = makeTexture(scene, textures.emissive, `${name}_emissive`, scale, uScale, vScale);
    mat.emissiveTexture = t;
    if (isPbr) mat.emissiveIntensity = normalizeMaterialParams(def.params).emissiveIntensity;
  }
}

export function applyMaterialParams(mat, def) {
  const p = normalizeMaterialParams(def?.params);
  if (mat instanceof PBRMaterial) {
    mat.albedoColor = color(p.baseColor);
    mat.metallic = p.metallic;
    mat.roughness = p.roughness;
    mat.emissiveColor = color(p.emissiveColor);
    mat.emissiveIntensity = p.emissiveIntensity;
    mat.alpha = p.alpha;
    mat.backFaceCulling = p.alpha >= 1;
    if (p.alpha < 1) mat.transparencyMode = Material.MATERIAL_ALPHABLEND;
    return mat;
  }
  if (mat instanceof StandardMaterial) {
    mat.diffuseColor = color(p.baseColor);
    mat.specularColor = color(p.specularColor);
    const emissive = color(p.emissiveColor);
    mat.emissiveColor = emissive.scale(Math.max(0.0001, p.emissiveIntensity));
    mat.alpha = p.alpha;
    mat.backFaceCulling = p.alpha >= 1;
    if (p.alpha < 1) mat.alphaMode = Material.MATERIAL_ALPHABLEND;
    return mat;
  }
  return mat;
}

// 构建材质实例。NodeMaterial 直接使用 scene 内序列化数据还原，不依赖任何编辑器包。
const NODE_VALUE_CLASSES = {
  'BABYLON.Color3': Color3,
  'BABYLON.Color4': Color4,
  'BABYLON.Vector2': Vector2,
  'BABYLON.Vector3': Vector3,
  'BABYLON.Vector4': Vector4,
  'BABYLON.Matrix': Matrix,
};

// Babylon 9.39：InputBlock 反序列化依赖全局 GetClass 查找值类型，生产分包下
// 可能拿不到注册表（例如 Color4），表现为 value 为 undefined、渲染时整帧抛错。
// Parse 后按序列化数据回填一次输入值，保证编辑态与 Runtime 一致。
function restoreNodeMaterialInputValues(material, data) {
  const blocks = Array.isArray(data?.blocks) ? data.blocks : [];
  if (!blocks.length) return;
  for (const src of blocks) {
    if (!('valueType' in src) || src.value === undefined) continue;
    const target = material.getBlockByName?.(src.name);
    if (!target || !('value' in target)) continue;
    try {
      if (src.valueType === 'number') target.value = Number(src.value);
      else if (NODE_VALUE_CLASSES[src.valueType]?.FromArray) {
        target.value = NODE_VALUE_CLASSES[src.valueType].FromArray(src.value);
      }
    } catch { /* 回填失败时保留 Parse 结果 */ }
  }
}

export function createMaterialFromDef(scene, def, name) {
  if (!scene || !def) return null;
  const matName = name || `mat_${def.id || 'inline'}`;
  // 视觉轨 ④：material.shader 启用时用自定义 ShaderMaterial 覆盖渲染；
  // 校验不通过 / 构建异常时返回 null，继续走下方的 PBR / Standard / NodeMaterial。
  if (isShaderActive(def)) {
    try {
      const sm = createCustomShaderMaterial(scene, def, matName, {
        params: normalizeMaterialParams(def.params),
        textureUrl: (def.textures && def.textures.albedo) || '',
      });
      if (sm) return sm;
    } catch (e) {
      console.warn('[runtime] 自定义 shader 构建失败，回退默认材质:', def.id, e && e.message ? e.message : e);
    }
  }
  if (def.type === 'node') {
    if (!def.nodeMaterial || typeof def.nodeMaterial !== 'object') return null;
    try {
      const parsed = NodeMaterial.Parse(def.nodeMaterial, scene, '');
      if (!parsed) return null;
      restoreNodeMaterialInputValues(parsed, def.nodeMaterial);
      parsed.name = matName;
      const p = normalizeMaterialParams(def.params);
      parsed.alpha = p.alpha;
      parsed.backFaceCulling = p.alpha >= 1;
      return parsed;
    } catch (e) {
      console.warn('[runtime] NodeMaterial 解析失败:', def.id, e && e.message ? e.message : e);
      return null;
    }
  }

  const Pbr = def.type !== 'standard';
  const mat = Pbr ? new PBRMaterial(matName, scene) : new StandardMaterial(matName, scene);
  mat.name = matName;
  applyMaterialParams(mat, def);
  applyTextures(mat, def, scene, matName);
  return mat;
}

// 把材质应用到节点下的全部网格（materialRef 的语义：整个节点统一材质）。
// 每个网格单独构建材质，避免同材质在多个网格之间共享后被绑定规则交叉改写。
export function applyMaterialToMeshes(scene, meshes, def, nodeId, created) {
  if (!scene || !def || !Array.isArray(meshes) || !meshes.length) return [];
  const out = [];
  for (const mesh of meshes) {
    if (!mesh || mesh.isDisposed?.()) continue;
    const mat = createMaterialFromDef(scene, def, `${nodeId}_${def.id || 'mat'}_${mesh.uniqueId}`);
    if (!mat) continue;
    mesh.material = mat;
    out.push(mat);
    if (Array.isArray(created)) created.push(mat);
  }
  return out;
}

export function disposeMaterialSafe(mat) {
  try {
    if (mat && !mat.isDisposed?.()) mat.dispose();
  } catch {
    /* 已释放的材质忽略 */
  }
}

export function collectMeshes(root) {
  const list = [];
  if (!root) return list;
  if (root.getClassName?.() === 'Mesh') list.push(root);
  for (const child of root.getChildMeshes?.() || []) list.push(child);
  return list;
}
