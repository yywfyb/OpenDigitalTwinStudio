// 视觉轨 ③：光照 / 阴影 / IBL / 渲染质量。Runtime 与 Studio 共用。
// 设计原则：零外部资源（IBL 全景图由 canvas 程序化生成后转 dataURL），全部字段可选、向后兼容。
import {
  Color3,
  EquiRectangularCubeTexture,
  HDRCubeTexture,
  ShadowGenerator,
} from '@babylonjs/core';

export const IBL_PRESETS = ['studio', 'sky', 'night', 'warm', 'neutral'];
export const SHADOW_FILTERS = ['none', 'pcf', 'pcss', 'blurredExponential', 'closeExponential'];
export const SHADOW_QUALITIES = ['low', 'medium', 'high'];
export const RENDER_QUALITIES = ['low', 'medium', 'high'];
export const RENDER_QUALITY_VALUES = ['auto', 'low', 'medium', 'high'];

export function normalizeRenderQuality(q, fallback = 'high') {
  const v = String(q || '').toLowerCase();
  if (v === 'auto') return 'auto';
  if (RENDER_QUALITIES.includes(v)) return v;
  return fallback;
}

// 设备自适应评分（纯函数，可在 Node 中单测）：由 CPU 核数 / 内存 / GPU 型号 / DPR 推断档位
export function resolveRenderQuality(requested, caps = {}) {
  const req = normalizeRenderQuality(requested, 'high');
  if (req !== 'auto') return req;
  const gpu = String(caps.gpu || '').toLowerCase();
  // 软件渲染（SwiftShader / llvmpipe / Microsoft Basic Render）直接低档
  if (/swiftshader|llvmpipe|software|basic render|mesa offscreen/.test(gpu)) return 'low';
  let score = 0;
  const cores = Number(caps.cores) || 0;
  if (cores >= 8) score += 2;
  else if (cores >= 4) score += 1;
  const mem = Number(caps.memory) || 0;
  if (mem >= 8) score += 2;
  else if (mem >= 4) score += 1;
  // 独立/高性能 GPU 关键词
  if (/rtx|radeon rx|radeon pro|apple m\d|arc a\d|geforce (gtx )?(1[6-9]|[2-5]\d)\d|adreno 7\d\d|mali-g7\d/.test(gpu)) score += 2;
  const dpr = Number(caps.dpr) || 1;
  if (dpr >= 2) score -= 1;
  const touch = caps.mobile === true;
  if (touch) score -= 1;
  if (score >= 4) return 'high';
  if (score >= 2) return 'medium';
  return 'low';
}

// 浏览器端采集设备能力（无头 / 隐私模式下取不到 GPU 时按核数与内存评分）
export function detectDeviceCaps() {
  const caps = { cores: 0, memory: 0, gpu: '', dpr: 1, mobile: false };
  try {
    if (typeof navigator !== 'undefined') {
      caps.cores = Number(navigator.hardwareConcurrency) || 0;
      caps.memory = Number(navigator.deviceMemory) || 0;
      caps.mobile = /android|iphone|ipad|mobile/i.test(navigator.userAgent || '');
    }
    if (typeof window !== 'undefined') caps.dpr = Number(window.devicePixelRatio) || 1;
    if (typeof document !== 'undefined') {
      const c = document.createElement('canvas');
      const gl = c.getContext('webgl2') || c.getContext('webgl');
      if (gl) {
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        if (ext) caps.gpu = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '');
      }
    }
  } catch { /* 忽略探测失败，使用默认评分 */ }
  return caps;
}

export function detectRenderQuality(caps = null) {
  const c = caps || detectDeviceCaps();
  return { quality: resolveRenderQuality('auto', c), caps: c };
}

// 全景图配方：天空/地面渐变 + 若干径向光斑（面光/太阳/月亮）。
// rgb 为光斑颜色分量，a 为中心不透明度；边缘统一衰减到同色 0 透明，避免黑色描边。
const PANORAMA = {
  studio: {
    top: '#3d4d68', horizon: '#c9d9ef', groundTop: '#2a3242', groundBottom: '#141a26',
    band: { rgb: '214,230,250', a: 0.65 },
    lights: [
      { u: 0.24, v: 0.3, r: 0.22, rgb: '255,255,255', a: 1 },
      { u: 0.72, v: 0.34, r: 0.16, rgb: '232,242,255', a: 0.9 },
    ],
  },
  sky: {
    top: '#2f7fd6', horizon: '#cfe6ff', groundTop: '#4a5a41', groundBottom: '#22291d',
    band: { rgb: '235,245,255', a: 0.45 },
    lights: [{ u: 0.62, v: 0.2, r: 0.1, rgb: '255,246,216', a: 1 }],
  },
  night: {
    top: '#05070f', horizon: '#1b2740', groundTop: '#0a0f18', groundBottom: '#04060b',
    band: { rgb: '255,176,92', a: 0.28 },
    lights: [{ u: 0.3, v: 0.18, r: 0.055, rgb: '207,224,255', a: 0.95 }],
  },
  warm: {
    top: '#4a2a18', horizon: '#ffb469', groundTop: '#33200f', groundBottom: '#160d06',
    band: { rgb: '255,206,140', a: 0.5 },
    lights: [{ u: 0.5, v: 0.3, r: 0.13, rgb: '255,240,192', a: 1 }],
  },
  neutral: {
    top: '#9a9a9a', horizon: '#808080', groundTop: '#6a6a6a', groundBottom: '#4a4a4a',
    band: null, lights: [],
  },
};

export function defaultIbl() {
  return { enabled: false, source: 'procedural', preset: 'studio', url: '', intensity: 1, rotationY: 0, blur: 0.25, size: 128 };
}

export function defaultShadows() {
  return {
    enabled: false, mapSize: 2048, darkness: 0.35, filter: 'pcf', quality: 'medium',
    bias: 0.004, normalBias: 0.05, blurScale: 2, blurBoxOffset: 1,
    frustumEdgeFalloff: 0, transparencyShadow: false,
    cascades: 0, cascadeLambda: 0.5, pointEnabled: false,
  };
}

export function clampNum(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function paintPanorama(ctx, w, h, preset) {
  const p = PANORAMA[preset] || PANORAMA.studio;
  const sky = ctx.createLinearGradient(0, 0, 0, h * 0.5);
  sky.addColorStop(0, p.top);
  sky.addColorStop(1, p.horizon);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h * 0.5);
  const gnd = ctx.createLinearGradient(0, h * 0.5, 0, h);
  gnd.addColorStop(0, p.groundTop);
  gnd.addColorStop(1, p.groundBottom);
  ctx.fillStyle = gnd;
  ctx.fillRect(0, h * 0.5, w, h * 0.5);
  if (p.band) {
    const band = ctx.createLinearGradient(0, h * 0.42, 0, h * 0.58);
    band.addColorStop(0, `rgba(${p.band.rgb},0)`);
    band.addColorStop(0.5, `rgba(${p.band.rgb},${p.band.a})`);
    band.addColorStop(1, `rgba(${p.band.rgb},0)`);
    ctx.fillStyle = band;
    ctx.fillRect(0, h * 0.42, w, h * 0.16);
  }
  for (const s of p.lights) {
    const cx = s.u * w;
    const cy = s.v * h;
    const r = Math.max(2, s.r * w);
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, `rgba(${s.rgb},${s.a})`);
    g.addColorStop(0.55, `rgba(${s.rgb},${s.a * 0.45})`);
    g.addColorStop(1, `rgba(${s.rgb},0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }
}

const urlCache = new Map();

// 生成等距柱状全景（2:1）dataURL；rotationY 通过水平环绕平移实现（EquiRectangularCubeTexture 无 rotationY）。
export function panoramaUrl(preset = 'studio', size = 128, rotationY = 0) {
  const key = `${preset}|${size}|${rotationY}`;
  if (urlCache.has(key)) return urlCache.get(key);
  const w = Math.max(64, size * 4);
  const h = Math.max(32, size * 2);
  const src = document.createElement('canvas');
  src.width = w;
  src.height = h;
  paintPanorama(src.getContext('2d'), w, h, preset);
  let out = src;
  const shift = Math.round((((Number(rotationY) || 0) % 360) + 360) % 360 / 360 * w);
  if (shift > 0) {
    out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    const ctx = out.getContext('2d');
    ctx.drawImage(src, -shift, 0);
    ctx.drawImage(src, w - shift, 0);
  }
  const url = out.toDataURL('image/png');
  if (urlCache.size > 24) urlCache.delete(urlCache.keys().next().value);
  urlCache.set(key, url);
  return url;
}

// 创建 IBL 环境贴图。返回 { texture, info }；info.ready 在贴图异步就绪后置真并触发 onChange。
// source='procedural'（默认）：内置配方程序化全景；
// source='file'：加载外部 HDRI 文件（.hdr → HDRCubeTexture 全景 RGBE；图片 → EquiRectangularCubeTexture 等距柱状全景）。
export function createEnvironmentTexture(scene, ibl = {}, quality = 'high', onChange = null) {
  const cfg = { ...defaultIbl(), ...(ibl || {}) };
  if (!cfg.enabled) return null;
  const preset = IBL_PRESETS.includes(cfg.preset) ? cfg.preset : 'studio';
  const baseSize = [64, 128, 256].includes(Number(cfg.size)) ? Number(cfg.size) : 128;
  const size = quality === 'low' ? Math.min(64, baseSize) : (quality === 'medium' ? Math.min(128, baseSize) : baseSize);
  const intensity = clampNum(cfg.intensity, 0, 3, 1);
  const rotationY = clampNum(cfg.rotationY, 0, 360, 0);
  const blur = clampNum(cfg.blur, 0, 1, 0.25);
  const source = cfg.source === 'file' ? 'file' : 'procedural';
  const fileUrl = typeof cfg.url === 'string' ? cfg.url.trim() : '';
  if (source === 'file' && !fileUrl) {
    const emptyInfo = { enabled: true, source, preset: null, url: '', size, baseSize, intensity, rotationY, blur, ready: false, error: 'IBL 文件地址为空（environment.ibl.url）' };
    return { texture: null, info: emptyInfo };
  }
  const info = {
    enabled: true, source, preset: source === 'procedural' ? preset : null, url: source === 'file' ? fileUrl : null,
    size, baseSize, intensity, rotationY, blur, ready: false, error: null,
  };
  let texture = null;
  try {
    const onLoad = () => { info.ready = true; if (onChange) onChange(); };
    const onError = (err) => { info.error = String((err && err.message) || err || 'load error'); if (onChange) onChange(); };
    if (source === 'file') {
      if (/\.hdr$/i.test(fileUrl)) {
        // Babylon HDRCubeTexture：读取 Radiance RGBE 全景 .hdr，并预过滤为 PBR 反射/环境漫反射可用格式
        texture = new HDRCubeTexture(fileUrl, scene, size, false, true, true, true, onLoad, onError);
        info.format = 'hdr';
        info.textureClass = 'HDRCubeTexture';
      } else {
        texture = new EquiRectangularCubeTexture(fileUrl, scene, size, false, false, onLoad, onError);
        info.format = 'equirect-image';
        info.textureClass = 'EquiRectangularCubeTexture';
      }
      texture.name = `ibl.file.${fileUrl.split('/').pop()}`;
    } else {
      const url = panoramaUrl(preset, size, rotationY);
      texture = new EquiRectangularCubeTexture(url, scene, size, false, false, onLoad, onError);
      info.format = 'procedural';
      info.textureClass = 'EquiRectangularCubeTexture';
      texture.name = `ibl.${preset}`;
    }
    // blur → LOD 偏移：值越大，粗糙表面的反射越模糊（0.4 ~ 2.0）
    texture.lodGenerationScale = 0.4 + blur * 1.6;
    scene.environmentTexture = texture;
    scene.environmentIntensity = intensity;
  } catch (e) {
    info.error = String((e && e.message) || e);
    texture = null;
  }
  return { texture, info };
}

export function disposeEnvironmentTexture(scene) {
  const tex = scene && scene.environmentTexture;
  if (tex) {
    try { tex.dispose(); } catch { /* 已释放 */ }
  }
  if (scene) {
    scene.environmentTexture = null;
    scene.environmentIntensity = 1;
  }
}

const FILTER_QUALITY = {
  low: ShadowGenerator.QUALITY_LOW,
  medium: ShadowGenerator.QUALITY_MEDIUM,
  high: ShadowGenerator.QUALITY_HIGH,
};

// 质量档位对阴影分辨率的影响：low 减半、medium 为 75%（均不低于 256）
export function shadowMapSize(cfg = {}, quality = 'high') {
  const base = Math.round(clampNum(cfg.mapSize, 256, 4096, 2048));
  if (quality === 'low') return Math.max(256, Math.round(base / 2));
  if (quality === 'medium') return Math.max(256, Math.round(base * 0.75));
  return base;
}

// 级联阴影层数：0/1 表示不使用 CSM（单张 shadow map）；2/3/4 返回对应级联数
export function shadowCascadeCount(cfg = {}) {
  const n = Math.round(Number(cfg && cfg.cascades) || 0);
  return n >= 2 ? Math.min(4, n) : 0;
}

export function configureShadowGenerator(generator, cfg = {}, quality = 'high') {
  const c = { ...defaultShadows(), ...(cfg || {}) };
  const low = quality === 'low';
  const mid = quality === 'medium';
  let filter = SHADOW_FILTERS.includes(c.filter) ? c.filter : 'pcf';
  if (low && filter === 'pcss') filter = 'pcf'; // PCSS 开销大，低档位退化为 PCF
  const configuredQuality = SHADOW_QUALITIES.includes(c.quality) ? c.quality : 'medium';
  const qualityKey = low ? 'low' : (mid ? (configuredQuality === 'low' ? 'low' : 'medium') : configuredQuality);
  // CSM 仅支持 none / pcf / pcss 三种过滤（ESM 系列在其 _validateFilter 中会报错），其余过滤在 CSM 下退化为 none
  const isCsm = typeof generator.getClassName === 'function' && generator.getClassName() === 'CascadedShadowGenerator';
  if (isCsm && !['none', 'pcf', 'pcss'].includes(filter)) filter = 'none';
  generator.usePercentageCloserFiltering = false;
  generator.useContactHardeningShadow = false;
  if (!isCsm) {
    generator.useBlurExponentialShadowMap = false;
    generator.useCloseExponentialShadowMap = false;
    generator.useExponentialShadowMap = false;
    generator.usePoissonSampling = false;
  }
  if (filter === 'pcf') generator.usePercentageCloserFiltering = true;
  else if (filter === 'pcss') generator.useContactHardeningShadow = true;
  else if (filter === 'blurredExponential') generator.useBlurExponentialShadowMap = true;
  else if (filter === 'closeExponential') generator.useCloseExponentialShadowMap = true;
  generator.filteringQuality = FILTER_QUALITY[qualityKey] ?? ShadowGenerator.QUALITY_MEDIUM;
  const darkness = clampNum(c.darkness, 0, 1, 0.35);
  const bias = clampNum(c.bias, 0, 0.05, 0.004);
  const normalBias = clampNum(c.normalBias, 0, 0.2, 0.05);
  const blurScale = clampNum(c.blurScale, 1, 8, 2);
  const blurBoxOffset = clampNum(c.blurBoxOffset, 1, 16, 1);
  const frustumEdgeFalloff = clampNum(c.frustumEdgeFalloff, 0, 1, 0);
  generator.darkness = darkness;
  generator.bias = bias;
  generator.normalBias = normalBias;
  generator.blurScale = blurScale;
  generator.blurBoxOffset = blurBoxOffset;
  generator.frustumEdgeFalloff = frustumEdgeFalloff;
  generator.transparencyShadow = !!c.transparencyShadow;
  return {
    enabled: true, filter, quality: qualityKey, mapSize: shadowMapSize(c, quality),
    darkness, bias, normalBias, blurScale, blurBoxOffset, frustumEdgeFalloff,
    transparencyShadow: !!c.transparencyShadow,
  };
}

// 灯光可选扩展：enabled / specular（点光另有 range）。未提供的字段保持 Babylon 默认，保证旧场景观感不变。
export function applyLightExtras(light, cfg = {}, kind = 'hemi') {
  const c = cfg || {};
  light.setEnabled(c.enabled !== false);
  if (typeof c.specular === 'string' && /^#[0-9a-fA-F]{6}$/.test(c.specular)) {
    light.specular = Color3.FromHexString(c.specular);
  }
  if (kind === 'point' && c.range !== undefined && c.range !== null) {
    light.range = clampNum(c.range, 1, 500, 80);
  }
  return {
    enabled: c.enabled !== false,
    intensity: Number(light.intensity) || 0,
    specular: typeof c.specular === 'string' ? c.specular : null,
    ...(kind === 'point' ? { range: light.range } : {}),
  };
}