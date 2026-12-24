// 后处理（schema v1.6 起，③ 扩展）：Bloom / 暗角 / 色调映射 / MSAA / FXAA / 锐化 / 对比度。
// Runtime 与 Studio 共用；未启用时完全不创建 pipeline，避免额外渲染开销。
import {
  Color4,
  DefaultRenderingPipeline,
  ImageProcessingConfiguration,
} from '@babylonjs/core';

const TONE_TYPES = {
  standard: ImageProcessingConfiguration.TONEMAPPING_STANDARD,
  aces: ImageProcessingConfiguration.TONEMAPPING_ACES,
  neutral: ImageProcessingConfiguration.TONEMAPPING_KHR_PBR_NEUTRAL,
};

export function defaultPostProcessing() {
  return {
    enabled: false,
    samples: 1,
    fxaa: true,
    bloom: { enabled: true, intensity: 0.55, threshold: 0.85, weight: 0.3, kernel: 64 },
    vignette: { enabled: true, weight: 1.2, color: '#000000' },
    toneMapping: { enabled: true, type: 'aces', exposure: 1.0 },
    sharpen: { enabled: false, edgeAmount: 0.3, colorAmount: 0.3 },
    imageProcessing: { enabled: true, contrast: 1 },
  };
}

function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(v, min, max, fallback) {
  return Math.max(min, Math.min(max, num(v, fallback)));
}

function color4(hex, fallback = '#000000') {
  try {
    return Color4.FromHexString(hex || fallback);
  } catch {
    return Color4.FromHexString(fallback);
  }
}

export class PostFxEngine {
  constructor(scene) {
    this.scene = scene;
    this.pipeline = null;
    this.cfg = null;
    this.quality = 'high'; // ③：'high' | 'medium' | 'low'（低档位强制 MSAA=1，中档位 MSAA 上限 2）
  }

  apply(cfg = {}) {
    // schema：postProcessing.enabled 默认 false（总开关）；缺省/未启用时不创建 pipeline
    const enabled = !!cfg && cfg.enabled === true;
    if (!enabled) {
      this.dispose();
      this.cfg = cfg || null;
      return null;
    }
    if (!this.pipeline) this.ensurePipeline();
    if (!this.pipeline) return null;
    this.cfg = cfg;

    const p = this.pipeline;
    // ③ 抗锯齿：MSAA 采样数（1/2/4）+ FXAA 开关
    const samples = [1, 2, 4].includes(Number(cfg.samples)) ? Number(cfg.samples) : 1;
    p.samples = this.quality === 'low' ? 1 : (this.quality === 'medium' ? Math.min(samples, 2) : samples);
    p.fxaaEnabled = cfg.fxaa !== false;

    const bloom = cfg.bloom || {};
    p.bloomEnabled = bloom.enabled !== false;
    if (p.bloomEnabled) {
      p.bloomWeight = clamp(bloom.weight, 0, 3, 0.3);
      p.bloomThreshold = clamp(bloom.threshold, 0, 2, 0.85);
      p.bloomKernel = Math.max(32, Math.min(256, Math.round(num(bloom.kernel, 64))));
      p.bloomScale = clamp(bloom.intensity, 0.1, 1, 0.55);
    }

    // ③ 图像处理：必须先设置开关再访问 p.imageProcessing——
    // 关闭期间 Babylon 会释放该后处理（getter 返回 null），反之开启后才会重建
    const ipc = cfg.imageProcessing || {};
    p.imageProcessingEnabled = ipc.enabled !== false;
    const ip = p.imageProcessing;
    if (ip) {
      const tone = cfg.toneMapping || {};
      ip.toneMappingEnabled = tone.enabled !== false;
      ip.toneMappingType = TONE_TYPES[tone.type] ?? TONE_TYPES.aces;
      ip.exposure = clamp(tone.exposure, 0.05, 4, 1);

      const vg = cfg.vignette || {};
      ip.vignetteEnabled = vg.enabled !== false;
      ip.vignetteWeight = clamp(vg.weight, 0, 6, 1.2);
      ip.vignetteColor = color4(vg.color, '#000000');
      // 暗角在屏幕空间的衰减范围；保持默认相机 FOV 由 ImageProcessing 计算
      ip.vignetteStretch = clamp(vg.stretch, 0, 1, 0);

      ip.contrast = clamp(ipc.contrast, 0, 4, 1);
    }

    // ③ 锐化（默认关闭，避免额外一遍全屏 pass）
    const sh = cfg.sharpen || {};
    p.sharpenEnabled = sh.enabled === true;
    if (p.sharpenEnabled) {
      p.sharpen.edgeAmount = clamp(sh.edgeAmount, 0, 1, 0.3);
      p.sharpen.colorAmount = clamp(sh.colorAmount, 0, 1, 0.3);
    }
    return p;
  }

  // ③ 渲染质量档位：低档位关闭 MSAA（保留 FXAA），中档位 MSAA 上限 2，不修改场景配置
  setQuality(quality) {
    this.quality = quality === 'low' || quality === 'medium' ? quality : 'high';
    if (this.cfg && this.cfg.enabled === true) this.apply(this.cfg);
    else if (this.pipeline) this.pipeline.samples = 1;
    return this.state();
  }

  ensurePipeline() {
    const cameras = (this.scene?.cameras || []).filter((c) => c && c.isDisposed?.() !== true);
    if (!cameras.length) return null;
    try {
      this.pipeline = new DefaultRenderingPipeline('studio-postfx', true, this.scene, cameras);
      this.pipeline.samples = 1;
      this.pipeline.fxaaEnabled = true;
      // 默认只使用 bloom + imageProcessing，关闭其余开销较大的后处理（③ 起锐化可按需开启）
      this.pipeline.depthOfFieldEnabled = false;
      this.pipeline.grainEnabled = false;
      this.pipeline.chromaticAberrationEnabled = false;
      this.pipeline.sharpenEnabled = false;
      this.pipeline.imageProcessingEnabled = true;
      this.pipeline.imageProcessing.toneMappingEnabled = true;
      if (this.scene?.activeCamera && !cameras.includes(this.scene.activeCamera)) {
        this.pipeline.addCamera(this.scene.activeCamera);
      }
    } catch (e) {
      console.warn('[runtime] 后处理 pipeline 创建失败:', e && e.message ? e.message : e);
      this.pipeline = null;
    }
    return this.pipeline;
  }

  state() {
    if (!this.pipeline) return { active: false, quality: this.quality };
    const p = this.pipeline;
    const ip = p.imageProcessing;
    return {
      active: true,
      quality: this.quality,
      samples: p.samples,
      fxaa: p.fxaaEnabled,
      bloom: p.bloomEnabled,
      vignette: ip ? ip.vignetteEnabled : false,
      toneMapping: ip ? ip.toneMappingEnabled : false,
      toneMappingType: ip ? ip.toneMappingType : null,
      exposure: ip ? ip.exposure : null,
      contrast: ip ? ip.contrast : null,
      imageProcessing: p.imageProcessingEnabled,
      sharpen: p.sharpenEnabled,
      sharpenEdge: p.sharpenEnabled && p.sharpen ? p.sharpen.edgeAmount : 0,
    };
  }

  dispose() {
    if (this.pipeline) {
      try { this.pipeline.dispose(); } catch { /* 已释放 */ }
      this.pipeline = null;
    }
  }
}