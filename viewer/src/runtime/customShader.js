// 视觉轨 ④ 自定义片段着色器运行时（Babylon ShaderMaterial）。
// 由 materials.js 的 createMaterialFromDef 在 material.shader 启用时调用；
// 校验/预设/源码拼接在纯函数模块 shaderSource.js（Studio 与服务端共用同一套规则）。
import {
  Color3,
  RawTexture,
  ShaderMaterial,
  Texture,
  Vector2,
  Vector3,
  Vector4,
} from '@babylonjs/core';
import {
  buildFragmentSource,
  normalizeUniformValue,
  resolveShaderUniforms,
  SHADER_VERTEX_SOURCE,
  validateCustomShader,
} from './shaderSource.js';

function hexToColor3(hex, fallback = '#000000') {
  try {
    return Color3.FromHexString(hex || fallback);
  } catch {
    return Color3.FromHexString(fallback);
  }
}

function clamp01(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
}

/** material.shader 是否处于启用状态（启用后覆盖默认 PBR / Standard / NodeMaterial 渲染） */
export function isShaderActive(def) {
  const s = def && def.shader;
  return !!(s && typeof s === 'object' && typeof s.fragment === 'string' && s.fragment.trim() && s.enabled !== false);
}

// 1x1 白色占位贴图（无 albedo 纹理时绑定到 uAlbedo，避免 sampler 为空）。
// 每个材质独立创建：编辑态重建材质会 dispose 旧材质及其纹理（forceDisposeTextures），
// 若共享同一张占位贴图，重建一个材质会把其它着色器材质的 uAlbedo 一起释放掉。
function fallbackAlbedoTexture(scene) {
  const data = new Uint8Array([255, 255, 255, 255]);
  const tex = RawTexture.CreateRGBATexture(data, 1, 1, scene, false, false, Texture.BILINEAR_SAMPLINGMODE);
  tex.name = 'dt_shader_fallback_white';
  return tex;
}

function toVector2(v) {
  const [x, y] = normalizeUniformValue('vec2', v);
  return new Vector2(x, y);
}

function toVector3(v) {
  const [x, y, z] = normalizeUniformValue('vec3', v);
  return new Vector3(x, y, z);
}

function toVector4(v) {
  const [x, y, z, w] = normalizeUniformValue('vec4', v);
  return new Vector4(x, y, z, w);
}

function setCustomUniform(mat, type, name, value) {
  if (type === 'vec2') mat.setVector2(name, toVector2(value));
  else if (type === 'vec3') mat.setVector3(name, toVector3(value));
  else if (type === 'vec4') mat.setVector4(name, toVector4(value));
  else mat.setFloat(name, normalizeUniformValue('float', value));
}

// 逐帧推进 uTime 并同步 uCameraPos；每个 scene 只注册一个 beforeRender 观察者
function registerShaderTick(scene, mat) {
  if (!scene.__dtShaderMats) {
    scene.__dtShaderMats = [];
    scene.onBeforeRenderObservable.add(() => {
      const list = scene.__dtShaderMats;
      if (!list || !list.length) return;
      let dt = 0;
      try {
        dt = Math.min(0.1, (scene.getEngine()?.getDeltaTime?.() || 0) / 1000);
      } catch { dt = 0; }
      const cam = scene.activeCamera;
      const camPos = (cam && (cam.globalPosition || cam.position)) || null;
      for (let i = list.length - 1; i >= 0; i -= 1) {
        const m = list[i];
        if (!m || m.isDisposed?.()) {
          list.splice(i, 1);
          continue;
        }
        m.__dtTime = (m.__dtTime || 0) + dt;
        try {
          m.setFloat('uTime', m.__dtTime);
          if (camPos) m.setVector3('uCameraPos', camPos);
        } catch { /* 场景释放过程中忽略 */ }
      }
    });
  }
  mat.__dtTime = 0;
  scene.__dtShaderMats.push(mat);
}

/**
 * 构建自定义 ShaderMaterial；shader 校验不通过或构建异常时返回 null（调用方回退默认材质）。
 * @param {object} opts { params: 归一化后的材质参数, textureUrl: albedo 纹理 URL }
 */
export function createCustomShaderMaterial(scene, def, matName, opts = {}) {
  if (!scene || !def || !def.shader) return null;
  const shader = def.shader;
  const check = validateCustomShader(shader);
  if (check.errors.length) {
    console.warn(
      '[runtime] 自定义 shader 校验未通过，回退默认材质:',
      def.id,
      check.errors.map((e) => e.message).join('；'),
    );
    return null;
  }
  const fragmentSource = buildFragmentSource(shader.fragment);
  const resolved = resolveShaderUniforms(shader);
  const p = opts.params || {};
  const alpha = clamp01(p.alpha ?? 1);
  const metallic = clamp01(p.metallic ?? 0);
  const roughness = clamp01(p.roughness ?? 0.7);

  const uniforms = [
    'worldViewProjection', 'world',
    'uTime', 'uCameraPos', 'uBaseColor', 'uEmissiveColor', 'uAlpha', 'uMetallic', 'uRoughness', 'uHasAlbedo',
    ...resolved.map((u) => u.name),
  ];
  const mat = new ShaderMaterial(
    matName,
    scene,
    { vertexSource: SHADER_VERTEX_SOURCE, fragmentSource },
    {
      attributes: ['position', 'normal', 'uv'],
      uniforms,
      samplers: ['uAlbedo'],
      needAlphaBlending: false,
      needAlphaTesting: false,
    },
  );
  mat.name = matName;
  mat.alpha = alpha;
  mat.backFaceCulling = alpha >= 1;

  const emissiveIntensity = Number.isFinite(Number(p.emissiveIntensity)) ? Math.max(0, Math.min(10, Number(p.emissiveIntensity))) : 1;
  mat.setColor3('uBaseColor', hexToColor3(p.baseColor, '#8b949e'));
  mat.setColor3('uEmissiveColor', hexToColor3(p.emissiveColor, '#000000').scale(emissiveIntensity));
  mat.setFloat('uAlpha', alpha);
  mat.setFloat('uMetallic', metallic);
  mat.setFloat('uRoughness', roughness);
  mat.setFloat('uTime', 0);
  mat.setVector3('uCameraPos', new Vector3(0, 0, 10));

  if (opts.textureUrl) {
    const tex = new Texture(opts.textureUrl, scene, false, false, Texture.TRILINEAR_SAMPLINGMODE);
    tex.name = `${matName}_albedo`;
    mat.setTexture('uAlbedo', tex);
    mat.setFloat('uHasAlbedo', 1);
  } else {
    mat.setTexture('uAlbedo', fallbackAlbedoTexture(scene));
    mat.setFloat('uHasAlbedo', 0);
  }

  const uniformSnapshot = {};
  for (const u of resolved) {
    setCustomUniform(mat, u.type, u.name, u.value);
    uniformSnapshot[u.name] = { type: u.type, value: Array.isArray(u.value) ? u.value.slice() : u.value };
  }
  mat.__dtUniforms = uniformSnapshot;
  mat.metadata = {
    ...(mat.metadata && typeof mat.metadata === 'object' ? mat.metadata : {}),
    dtShader: true,
    dtShaderPreset: shader.preset || 'custom',
  };

  registerShaderTick(scene, mat);
  return mat;
}
