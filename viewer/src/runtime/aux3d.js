// 3D 辅助能力（P2-M2）：剖切 / 标注 / 相机漫游 / 粒子特效。
// Studio 编辑视口与 Runtime 共用本模块，保证编辑所见即运行所见。
import {
  Mesh,
  Plane,
  Vector3,
  Matrix,
  Color3,
  Color4,
  ParticleSystem,
  DynamicTexture,
} from '@babylonjs/core';
import { targetComponentEnabled } from './componentGate.js';

// ================= 剖切 =================
function axisVector(axis) {
  if (axis === 'y') return new Vector3(0, 1, 0);
  if (axis === 'z') return new Vector3(0, 0, 1);
  return new Vector3(1, 0, 0);
}

export class ClipEngine {
  constructor(scene) {
    this.scene = scene;
    this.local = []; // { mesh, orig }
    this.active = null;
  }

  apply(cfg = {}, roots = null) {
    this.reset();
    if (!cfg || !cfg.enabled) return this.state();
    const axis = cfg.axis === 'y' || cfg.axis === 'z' ? cfg.axis : 'x';
    const pos = Number(cfg.position) || 0;
    const normal = axisVector(axis);
    if (cfg.flip) normal.scaleInPlace(-1);
    const point = axisVector(axis).scaleInPlace(pos);
    const plane = Plane.FromPositionAndNormal(point, normal);

    if (!cfg.scope || cfg.scope === 'global') {
      this.scene.clipPlane = plane;
      this.active = { axis, position: pos, flip: !!cfg.flip, scope: 'global' };
      return this.state();
    }

    const root = roots && roots.get(cfg.scope);
    if (!root) {
      console.warn('[runtime] 剖切范围节点不存在:', cfg.scope);
      return this.state();
    }
    const meshes = [];
    if (root instanceof Mesh) meshes.push(root);
    for (const m of root.getChildMeshes()) if (m instanceof Mesh) meshes.push(m);
    for (const mesh of meshes) {
      const orig = mesh.material;
      if (!orig) continue;
      const clone = orig.clone(`${orig.name}_${mesh.name}_clip`);
      clone.clipPlane = plane;
      mesh.material = clone;
      this.local.push({ mesh, orig });
    }
    this.active = { axis, position: pos, flip: !!cfg.flip, scope: cfg.scope };
    return this.state();
  }

  reset() {
    this.scene.clipPlane = null;
    for (const { mesh, orig } of this.local) {
      if (mesh && !mesh.isDisposed()) mesh.material = orig;
    }
    this.local.length = 0;
    this.active = null;
  }

  state() {
    return this.active ? { ...this.active } : null;
  }
}

// ================= 标注 =================
const ANNO_ICONS = { dot: '', warn: '⚠', info: 'i' };

export class AnnotationLayer {
  constructor(scene, roots, host, json, camera) {
    this.scene = scene;
    this.roots = roots;
    this.host = host;
    this.camera = camera;
    this.items = [];
    this.observer = null;
    this.build(json);
    this.observer = scene.onBeforeRenderObservable.add(() => this.tick());
  }

  build(json = {}, roots = null) {
    if (roots) this.roots = roots;
    for (const item of this.items) item.el.remove();
    this.items = [];
    const list = json.annotations || [];
    for (const cfg of list) {
      const root = this.roots.get(cfg.anchor);
      if (!root) {
        console.warn('[runtime] 标注锚点不存在:', cfg.id, '->', cfg.anchor);
        continue;
      }
      const el = document.createElement('div');
      el.className = `anno-marker anno-icon-${cfg.icon || 'dot'}`;
      el.dataset.annoId = cfg.id;
      if (cfg.color) el.style.setProperty('--anno-color', cfg.color);
      const icon = ANNO_ICONS[cfg.icon || 'dot'] || '';
      const dot = document.createElement('span');
      dot.className = 'anno-dot';
      dot.textContent = icon;
      const text = document.createElement('span');
      text.className = 'anno-text';
      text.textContent = cfg.text || '';
      el.appendChild(dot);
      el.appendChild(text);
      if (!cfg.text) text.style.display = 'none';
      if (cfg.visible === false) el.style.display = 'none';
      this.host.appendChild(el);
      this.items.push({ cfg, el, pos: null });
    }
  }

  tick() {
    if (!this.items.length) return;
    const w = this.host.clientWidth || 1;
    const h = this.host.clientHeight || 1;
    const transform = this.scene.getTransformMatrix();
    const viewport = this.camera.viewport.toGlobal(w, h);
    for (const item of this.items) {
      if (item.cfg.visible === false) continue;
      const root = this.roots.get(item.cfg.anchor);
      if (!root) continue;
      root.computeWorldMatrix(true);
      const off = item.cfg.offset || [0, 0, 0];
      const world = root.getAbsolutePosition().add(new Vector3(off[0] || 0, off[1] || 0, off[2] || 0));
      const p = Vector3.Project(world, Matrix.Identity(), transform, viewport);
      const behind = p.z < 0 || p.z > 1;
      if (behind) {
        item.el.style.display = 'none';
        continue;
      }
      item.el.style.display = '';
      // 圆点中心对准锚点：水平回退半个圆点直径，垂直居中整行
      item.el.style.transform = `translate(${Math.round(p.x)}px, ${Math.round(p.y)}px) translate(-7px, -50%)`;
    }
  }

  dispose() {
    if (this.observer) this.scene.onBeforeRenderObservable.remove(this.observer);
    for (const item of this.items) item.el.remove();
    this.items = [];
  }
}

// ================= 相机漫游 =================
function easeInOut(t) {
  const k = Math.min(1, Math.max(0, t));
  return k * k * (3 - 2 * k);
}

function validPoints(cfg) {
  return ((cfg && cfg.points) || []).filter((p) => p
    && Number.isFinite(p.alpha) && Number.isFinite(p.beta)
    && Number.isFinite(p.radius) && Array.isArray(p.target));
}

export class TourPlayer {
  constructor(scene, camera, cfg = {}) {
    this.scene = scene;
    this.camera = camera;
    this.cfg = cfg || {};
    this.playing = false;
    this.seg = 0;
    this.elapsed = 0;
    this.lastAt = 0;
    this.observer = scene.onBeforeRenderObservable.add(() => this.tick());
  }

  configure(cfg = {}) {
    this.stop();
    this.cfg = cfg || {};
  }

  get points() {
    return validPoints(this.cfg);
  }

  get canPlay() {
    return this.cfg?.enabled !== false && this.points.length >= 2;
  }

  applyPoint(p) {
    const c = this.camera;
    // 注意：ArcRotateCamera.setTarget 会从当前位置反推 alpha/beta/radius，
    // 必须先 setTarget 再赋值角度，否则旧位置会把新角度覆盖回去。
    c.setTarget(Vector3.FromArray(p.target));
    c.alpha = p.alpha;
    c.beta = p.beta;
    c.radius = p.radius;
  }

  play() {
    if (!this.canPlay) return false;
    this.applyPoint(this.points[0]);
    this.seg = 0;
    this.elapsed = 0;
    this.lastAt = performance.now();
    this.playing = true;
    return true;
  }

  stop() {
    this.playing = false;
  }

  tick() {
    if (!this.playing) return;
    const pts = this.points;
    if (pts.length < 2) { this.playing = false; return; }
    const now = performance.now();
    const dt = Math.min(100, now - this.lastAt);
    this.lastAt = now;
    const dur = Math.max(0.1, Number(this.cfg.segmentSeconds) || 4) * 1000;
    this.elapsed += dt;
    while (this.elapsed >= dur) {
      this.elapsed -= dur;
      this.seg += 1;
      if (this.seg >= pts.length - 1) {
        if (this.cfg.loop) {
          this.seg = 0;
        } else {
          this.applyPoint(pts[pts.length - 1]);
          this.playing = false;
          return;
        }
      }
    }
    const a = pts[this.seg];
    const b = pts[this.seg + 1];
    const k = easeInOut(this.elapsed / dur);
    const lerp = (x, y) => x + (y - x) * k;
    const c = this.camera;
    c.setTarget(Vector3.Lerp(Vector3.FromArray(a.target), Vector3.FromArray(b.target), k));
    c.alpha = lerp(a.alpha, b.alpha);
    c.beta = lerp(a.beta, b.beta);
    c.radius = lerp(a.radius, b.radius);
  }

  dispose() {
    this.scene.onBeforeRenderObservable.remove(this.observer);
  }
}

// ================= 粒子特效（烟 / 火 / 雨 / 蒸汽 / 火花 / NPE 自定义） =================
// ================= 粒子特效（烟 / 火 / 雨 / 蒸汽 / 火花 / ②增强预设 / NPE 自定义） =================
function blobTexture(scene, key, stops) {
  const size = 128;
  const dt = new DynamicTexture(`fx.${key}`, { width: size, height: size }, scene, false);
  dt.hasAlpha = true;
  const ctx = dt.getContext();
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  for (const [at, color] of stops) g.addColorStop(at, color);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  dt.update(false);
  return dt;
}

function streakTexture(scene) {
  const dt = new DynamicTexture('fx.rain', { width: 16, height: 64 }, scene, false);
  dt.hasAlpha = true;
  const ctx = dt.getContext();
  const g = ctx.createLinearGradient(0, 0, 0, 64);
  g.addColorStop(0, 'rgba(190,215,255,0)');
  g.addColorStop(0.35, 'rgba(190,215,255,0.95)');
  g.addColorStop(0.75, 'rgba(190,215,255,0.95)');
  g.addColorStop(1, 'rgba(190,215,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(6, 0, 4, 64);
  dt.update(false);
  return dt;
}

// ②粒子增强：内嵌生成环形贴图（告警脉冲环 / 中性环），零外部资源
function ringTexture(scene, key = 'alarmPulse', rgb = '255,90,60') {
  const size = 128;
  const dt = new DynamicTexture(`fx.${key}`, { width: size, height: size }, scene, false);
  dt.hasAlpha = true;
  const ctx = dt.getContext();
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, `rgba(${rgb},0)`);
  g.addColorStop(0.5, `rgba(${rgb},0.04)`);
  g.addColorStop(0.68, `rgba(${rgb},0.95)`);
  g.addColorStop(0.8, `rgba(${rgb},0.5)`);
  g.addColorStop(1, `rgba(${rgb},0)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  dt.update(false);
  return dt;
}

// ②粒子增强：发射器预设库（原有 5 个保持数值不变；新增 smokePlume / flow / alarmPulse）
const FX_PRESETS = {
  fire: {
    tex: 'fire', shape: 'soft', blend: 'additive', emitRate: 90, life: [0.4, 1.0],
    size: [0.3, 0.85], fireSizeByIntensity: true, box: [-0.15, 0, -0.15, 0.15, 0.1, 0.15],
    dir1: [-0.3, 1.4, -0.3], dir2: [0.3, 2.2, 0.3], gravity: [0, 1.4, 0],
    power: [0.4, 1.0], updateSpeed: 0.014,
    sizeGrads: [[0, 0.5], [0.4, 1.0], [1, 0.15]],
    colors: { start: '#ffc759', end: '#ff731f', dead: '#331a03' }, alpha: [0.9, 0.85],
  },
  rain: {
    tex: 'rain', shape: 'streak', blend: 'standard', emitRate: 380, life: [0.9, 1.25],
    size: [0.08, 0.12], box: [-7, 6, -7, 7, 8, 7],
    dir1: [0.05, -1, 0.05], dir2: [-0.05, -1, -0.05], gravity: [0.4, -26, 0.2],
    power: [2.2, 3.2], updateSpeed: 0.016, sizeGrads: [],
    colors: { start: '#9ec7ff', end: '#80a8ff', dead: '#668cff' }, alpha: [0.55, 0.45],
  },
  steam: {
    tex: 'steam', shape: 'soft', blend: 'standard', emitRate: 34, life: [1.4, 2.6],
    size: [0.35, 0.8], box: [-0.15, 0, -0.15, 0.15, 0.1, 0.15],
    dir1: [-0.12, 1.0, -0.12], dir2: [0.12, 1.7, 0.12], gravity: [0.08, 0.5, 0.04],
    power: [0.35, 0.75], updateSpeed: 0.01,
    sizeGrads: [[0, 0.5], [0.5, 1.5], [1, 2.6]],
    colors: { start: '#ebf5ff', end: '#c7dbf0', dead: '#b3cce6' }, alpha: [0.42, 0.3],
  },
  spark: {
    tex: 'spark', shape: 'soft', blend: 'additive', emitRate: 140, life: [0.25, 0.7],
    size: [0.025, 0.08], box: [-0.08, -0.05, -0.08, 0.08, 0.12, 0.08],
    dir1: [-0.9, 0.4, -0.9], dir2: [0.9, 1.4, 0.9], gravity: [0, -6, 0],
    power: [1.2, 2.6], updateSpeed: 0.012, sizeGrads: [],
    colors: { start: '#ffeb8c', end: '#ff9e2e', dead: '#b32e03' }, alpha: [0.95, 0.9],
  },
  smoke: {
    tex: 'smoke', shape: 'soft', blend: 'standard', emitRate: 26, life: [2.2, 3.8],
    size: [0.6, 1.2], box: [-0.15, 0, -0.15, 0.15, 0.1, 0.15],
    dir1: [-0.2, 0.7, -0.2], dir2: [0.2, 1.1, 0.2], gravity: [0.12, 0.18, 0.05],
    power: [0.3, 0.7], updateSpeed: 0.012,
    sizeGrads: [[0, 0.6], [0.5, 1.6], [1, 2.8]],
    colors: { start: '#9ea6b3', end: '#7a8594', dead: '#595f70' }, alpha: [0.32, 0.26],
  },
  // ②新增预设：浓烟柱（更高更密、上升更快、寿命更长）
  smokePlume: {
    tex: 'smokePlume', shape: 'soft', blend: 'standard', emitRate: 44, life: [2.8, 5.0],
    size: [0.55, 1.15], box: [-0.25, 0, -0.25, 0.25, 0.2, 0.25],
    dir1: [-0.18, 1.5, -0.18], dir2: [0.18, 2.2, 0.18], gravity: [0.1, 0.55, 0.06],
    power: [0.6, 1.1], updateSpeed: 0.011,
    sizeGrads: [[0, 0.45], [0.45, 1.5], [1, 3.2]],
    colors: { start: '#767d8b', end: '#4b515d', dead: '#2e323c' }, alpha: [0.55, 0.38],
  },
  // ②新增预设：定向气流 / 流量指示（+x 方向锥、叠加发光，可映射 rpm → 强度）
  flow: {
    tex: 'flow', shape: 'soft', blend: 'additive', emitRate: 72, life: [0.6, 1.1],
    size: [0.07, 0.15], box: [-0.2, 0, -0.2, 0.2, 0.2, 0.2],
    dir1: [0.88, 0.15, -0.12], dir2: [1.12, 0.25, 0.12], gravity: [0, 0, 0],
    power: [1.8, 2.8], updateSpeed: 0.012,
    sizeGrads: [[0, 0.7], [0.5, 1.1], [1, 0.4]],
    colors: { start: '#8feaff', end: '#2f9bff', dead: '#14509e' }, alpha: [0.8, 0.6],
  },
  // ②新增预设：告警脉冲环（内嵌环形贴图，叠加发光，向外扩张）
  alarmPulse: {
    tex: 'alarmPulse', shape: 'ring', blend: 'additive', emitRate: 18, life: [0.8, 1.2],
    size: [0.8, 1.2], box: [-0.15, 0, -0.15, 0.15, 0.1, 0.15],
    dir1: [-0.05, 0.35, -0.05], dir2: [0.05, 0.55, 0.05], gravity: [0, 0.3, 0],
    power: [0.3, 0.6], updateSpeed: 0.012,
    sizeGrads: [[0, 0.45], [0.5, 1.2], [1, 2.2]],
    colors: { start: '#ff6a4d', end: '#ff2a1a', dead: '#7a0d05' }, alpha: [0.9, 0.75],
  },
};
const FX_HARD_CAP = 4000;
const FX_DEFAULT_CAPACITY = 1200;

function fxClamp(value, lo, hi, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, n));
}

function fxHex(value) {
  const m = /^#([0-9a-fA-F]{6})$/.exec(String(value || ''));
  return m ? `#${m[1].toLowerCase()}` : null;
}

function fxColor4(hex, alpha, fallback) {
  const clean = fxHex(hex);
  if (!clean) return fallback;
  const c = Color3.FromHexString(clean);
  return new Color4(c.r, c.g, c.b, alpha);
}

function fxColor3(hex) {
  const clean = fxHex(hex);
  return clean ? Color3.FromHexString(clean) : null;
}

// 颜色 → 冷蓝/暖黄/热红 渐变（温度映射）
export function fxHeatColor(k) {
  const t = fxClamp(k, 0, 1, 0);
  const cold = [58, 160, 255];
  const mid = [255, 210, 74];
  const hot = [255, 59, 31];
  const lerp = (a, b, m) => Math.round(a + (b - a) * m);
  const from = t < 0.5 ? cold : mid;
  const to = t < 0.5 ? mid : hot;
  const m = t < 0.5 ? t / 0.5 : (t - 0.5) / 0.5;
  return '#' + [0, 1, 2].map((i) => lerp(from[i], to[i], m).toString(16).padStart(2, '0')).join('');
}

// effect 动作的 param 映射：原始值 → { key, value }
export function fxMapParam(param, raw, action = {}) {
  const input = raw !== undefined && raw !== null ? raw : action.value;
  if (param === 'color') {
    if (typeof input === 'string' && fxHex(input)) return { key: 'color', value: fxHex(input) };
    const n = Number(input);
    if (!Number.isFinite(n)) return null;
    const min = Number.isFinite(Number(action.min)) ? Number(action.min) : 0;
    const max = Number.isFinite(Number(action.max)) ? Number(action.max) : 100;
    const k = max === min ? 0 : (n - min) / (max - min);
    return { key: 'color', value: fxHeatColor(k) };
  }
  const n = Number(input);
  if (!Number.isFinite(n)) return null;
  const min = Number.isFinite(Number(action.min)) ? Number(action.min) : 0;
  const max = Number.isFinite(Number(action.max)) ? Number(action.max) : 1;
  const k = max === min ? 0 : Math.max(0, Math.min(1, (n - min) / (max - min)));
  if (param === 'intensity') {
    const lo = Number.isFinite(Number(action.outMin)) ? Number(action.outMin) : 0;
    const hi = Number.isFinite(Number(action.outMax)) ? Number(action.outMax) : 2;
    return { key: 'intensity', value: lo + (hi - lo) * k };
  }
  if (param === 'emitRate') {
    const lo = Number.isFinite(Number(action.outMin)) ? Number(action.outMin) : 0;
    const hi = Number.isFinite(Number(action.outMax)) ? Number(action.outMax) : 500;
    return { key: 'emitRate', value: lo + (hi - lo) * k };
  }
  return null;
}

// 方向锥：主轴 + 半角 → Babylon 的 direction1/direction2 盒式随机方向
function fxConeDirections(axisRaw, spreadDeg, magnitude) {
  let ax = axisRaw ? new Vector3(Number(axisRaw[0]) || 0, Number(axisRaw[1]) || 0, Number(axisRaw[2]) || 0) : new Vector3(0, 1, 0);
  if (ax.lengthSquared() < 1e-8) ax = new Vector3(0, 1, 0);
  ax.normalize();
  const mag = Math.max(0.05, magnitude || 1);
  const spread = fxClamp(spreadDeg, 0, 180, 20);
  if (spread >= 85) {
    // 近似全向：取立方体对角线范围
    const m = mag / Math.sqrt(3);
    return [new Vector3(-m, -m, -m), new Vector3(m, m, m)];
  }
  const helper = Math.abs(ax.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
  const helper2 = Math.abs(ax.z) < 0.9 ? new Vector3(0, 0, 1) : new Vector3(1, 0, 0);
  const u = Vector3.Cross(ax, helper).normalize();
  const v = u.clone().add(Vector3.Cross(ax, helper2).scale(1e-3)).normalize();
  const k = Math.tan((spread * Math.PI) / 180);
  const d1 = ax.add(u.scale(-k)).add(v.scale(-k)).scale(mag);
  const d2 = ax.add(u.scale(k)).add(v.scale(k)).scale(mag);
  return [d1, d2];
}

export class EffectsEngine {
  constructor(scene, roots = null, json = null) {
    this.scene = scene;
    this.roots = roots;
    this.active = []; // 已激活记录（dataset.effects 计数）
    this.records = []; // 全部记录（含 enabled:false 的延迟构建占位）
    this.textures = {};
    this.json = null;
    this.generation = 0;
    this.quality = 'high'; // ②：'high' | 'low'（低档位容量与发射率减半）
    this.bursts = 0;
    this.burstParticles = 0;
    this.observer = scene.onBeforeRenderObservable.add(() => this.tick());
    if (json) this.apply(json, roots);
  }

  tex(type) {
    if (this.textures[type]) return this.textures[type];
    let tex;
    if (type === 'fire') {
      tex = blobTexture(this.scene, 'fire', [
        [0, 'rgba(255,245,215,1)'],
        [0.35, 'rgba(255,176,64,0.95)'],
        [0.7, 'rgba(255,96,18,0.55)'],
        [1, 'rgba(255,60,0,0)'],
      ]);
    } else if (type === 'smoke') {
      tex = blobTexture(this.scene, 'smoke', [
        [0, 'rgba(200,205,212,0.7)'],
        [0.5, 'rgba(150,156,166,0.42)'],
        [1, 'rgba(110,116,126,0)'],
      ]);
    } else if (type === 'steam') {
      tex = blobTexture(this.scene, 'steam', [
        [0, 'rgba(245,250,255,0.85)'],
        [0.45, 'rgba(210,225,238,0.42)'],
        [1, 'rgba(185,205,222,0)'],
      ]);
    } else if (type === 'spark') {
      tex = blobTexture(this.scene, 'spark', [
        [0, 'rgba(255,248,210,1)'],
        [0.3, 'rgba(255,206,90,0.95)'],
        [0.72, 'rgba(255,120,30,0.55)'],
        [1, 'rgba(255,70,0,0)'],
      ]);
    } else if (type === 'smokePlume') {
      tex = blobTexture(this.scene, 'smokePlume', [
        [0, 'rgba(150,155,165,0.8)'],
        [0.5, 'rgba(95,100,112,0.5)'],
        [1, 'rgba(55,60,70,0)'],
      ]);
    } else if (type === 'flow') {
      tex = blobTexture(this.scene, 'flow', [
        [0, 'rgba(200,245,255,0.95)'],
        [0.5, 'rgba(90,190,255,0.55)'],
        [1, 'rgba(30,110,220,0)'],
      ]);
    } else if (type === 'alarmPulse') {
      tex = ringTexture(this.scene, 'alarmPulse');
    } else {
      tex = streakTexture(this.scene);
    }
    tex.hasAlpha = true;
    this.textures[type] = tex;
    return tex;
  }

  // ②：中性（白色）内嵌贴图 —— 颜色覆盖 / 运行时改色时使用，避免与原贴图颜色相乘偏色
  neutralTex(shape = 'soft') {
    const key = `neutral:${shape}`;
    if (this.textures[key]) return this.textures[key];
    let tex;
    if (shape === 'streak') {
      tex = new DynamicTexture('fx.neutral.streak', { width: 16, height: 64 }, this.scene, false);
      tex.hasAlpha = true;
      const ctx = tex.getContext();
      const g = ctx.createLinearGradient(0, 0, 0, 64);
      g.addColorStop(0, 'rgba(255,255,255,0)');
      g.addColorStop(0.35, 'rgba(255,255,255,0.95)');
      g.addColorStop(0.75, 'rgba(255,255,255,0.95)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(6, 0, 4, 64);
      tex.update(false);
    } else if (shape === 'ring') {
      tex = ringTexture(this.scene, 'neutral.ring', '255,255,255');
    } else {
      tex = blobTexture(this.scene, 'neutral.soft', [
        [0, 'rgba(255,255,255,1)'],
        [0.45, 'rgba(255,255,255,0.62)'],
        [1, 'rgba(255,255,255,0)'],
      ]);
    }
    tex.hasAlpha = true;
    this.textures[key] = tex;
    return tex;
  }

  apply(json = {}, roots = null) {
    this.clear();
    if (roots) this.roots = roots;
    this.json = json || {};
    const generation = this.generation;
    const effects = Array.isArray(json.effects) ? json.effects : [];
    for (const fx of effects) {
      if (!fx || !fx.id) continue;
      // v1.8：挂载节点的 Effects 组件禁用 → 该特效不构建
      if (fx.node && !targetComponentEnabled(this.json, fx.node, 'fx')) {
        console.warn('[runtime] 特效挂载节点的 Effects 组件已禁用，跳过:', fx.id, '->', fx.node);
        continue;
      }
      const anchorRoot = fx.node && this.roots ? this.roots.get(fx.node) : null;
      if (fx.node && !anchorRoot) console.warn('[runtime] 特效挂载节点不存在:', fx.id, '->', fx.node);
      const offset = new Vector3(...(fx.offset || [0, 0, 0]));

      // schema v1.6：NPE 产出的 NodeParticleSystemSet（异步 build，不阻塞首帧）
      if (fx.type === 'custom') {
        if (fx.enabled === false) {
          // ②：禁用的自定义粒子占位，运行时 setEnabled 再按需构建
          this.records.push({
            id: fx.id, type: 'custom', fx, anchorRoot, offset, enabled: false, isSet: true,
            pending: true, ps: null, meta: null, bursts: 0, burstParticles: 0, resetManualAtTick: 0, quality: this.quality,
          });
          continue;
        }
        this.buildCustom(fx, anchorRoot, offset, generation);
        continue;
      }

      const type = FX_PRESETS[fx.type] ? fx.type : 'smoke';
      if (fx.enabled === false) {
        // ②：关闭的特效延迟构建（不占渲染开销）；运行时 setEnabled(id, true) 可即时激活
        this.records.push({
          id: fx.id, type, fx, anchorRoot, offset, enabled: false, isSet: false,
          pending: true, ps: null, meta: null, bursts: 0, burstParticles: 0, resetManualAtTick: 0, quality: this.quality,
        });
        continue;
      }
      const rec = {
        id: fx.id, type, fx, anchorRoot, offset, enabled: true, isSet: false,
        pending: false, ps: null, meta: null, bursts: 0, burstParticles: 0, resetManualAtTick: 0,
      };
      Object.assign(rec, this._createBuiltIn(fx, type, anchorRoot, offset));
      rec.ps.start();
      this.records.push(rec);
      this.active.push(rec);
    }
    this._publish();
  }

  // 调试/无头验证：当前生效特效数量与类型（不参与渲染逻辑）
  _publish() {
    if (typeof document === 'undefined' || !document.body) return;
    const b = document.body.dataset;
    b.effects = String(this.active.length);
    b.effectTypes = this.active.map((r) => r.type).join(',');
    b.fxQuality = this.quality;
    b.fxBursts = String(this.bursts);
    b.fxBurstParticles = String(this.burstParticles);
    try { b.fxStates = JSON.stringify(this.states()); } catch { b.fxStates = '[]'; }
  }

  async buildCustom(fx, anchorRoot, offset, generation) {
    if (!fx.nodeParticleSystemSet || typeof fx.nodeParticleSystemSet !== 'object') {
      console.warn('[runtime] 自定义粒子缺少 nodeParticleSystemSet:', fx.id);
      return;
    }
    try {
      // 全量注册官方粒子块：NPE 产物可能使用任意块，只导入 set 模块会导致未注册块被跳过
      const { NodeParticleSystemSet } = await import('@babylonjs/core/Particles/Node/index.js');
      if (generation !== this.generation) return;
      const nodeSet = NodeParticleSystemSet.Parse(fx.nodeParticleSystemSet);
      const set = await nodeSet.buildAsync(this.scene);
      if (generation !== this.generation) {
        set.dispose();
        nodeSet.dispose();
        return;
      }
      set.emitterNode = this.emitterPoint(anchorRoot, offset);
      set.start();
      const recId = fx.id || `custom-${Math.random().toString(36).slice(2, 7)}`;
      let rec = this.records.find((r) => r.id === recId && r.isSet);
      if (!rec) {
        rec = {
          id: recId, type: 'custom', fx, ps: set, nodeSet, anchorRoot, offset, enabled: true,
          isSet: true, pending: false, bursts: 0, burstParticles: 0, resetManualAtTick: 0, quality: this.quality,
        };
        this.records.push(rec);
      } else {
        rec.ps = set;
        rec.nodeSet = nodeSet;
        rec.anchorRoot = anchorRoot;
        rec.offset = offset;
        rec.enabled = true;
        rec.pending = false;
      }
      if (!this.active.includes(rec)) this.active.push(rec);
      this._publish();
    } catch (e) {
      console.warn('[runtime] 自定义粒子构建失败:', fx.id, e && e.message ? e.message : e);
    }
  }

  emitterPoint(anchorRoot, offset) {
    if (anchorRoot) {
      anchorRoot.computeWorldMatrix(true);
      return anchorRoot.getAbsolutePosition().add(offset);
    }
    return offset.clone();
  }

  // ②：按预设库 + effects[] 参数覆盖构建内置粒子系统（不 start，由调用方决定）
  _createBuiltIn(fx, type, anchorRoot, offset) {
    const scene = this.scene;
    const preset = FX_PRESETS[type] || FX_PRESETS.smoke;
    const scale = fxClamp(fx.scale === undefined ? 1 : fx.scale, 0.1, 20, 1);
    const intensity = fxClamp(fx.intensity === undefined ? 1 : fx.intensity, 0.05, 2, 1);
    const qf = this.quality === 'low' ? 0.5 : 1;

    // 颜色（默认跟随预设；colors 覆盖时改用中性贴图按颜色着色）
    const customColors = !!(fx.colors && typeof fx.colors === 'object');
    const c = customColors ? fx.colors : {};
    const startHex = fxHex(c.start) || preset.colors.start;
    const endHex = fxHex(c.end) || fxHex(c.start) || preset.colors.end;
    const deadHex = fxHex(c.dead) || preset.colors.dead;
    const aStart = c.alphaStart !== undefined ? fxClamp(c.alphaStart, 0, 1, preset.alpha[0]) : preset.alpha[0];
    const aEnd = c.alphaEnd !== undefined ? fxClamp(c.alphaEnd, 0, 1, preset.alpha[1]) : preset.alpha[1];
    const color1 = fxColor4(startHex, aStart, new Color4(1, 1, 1, aStart));
    const color2 = fxColor4(endHex, aEnd, new Color4(1, 1, 1, aEnd));
    const colorDead = fxColor4(deadHex, 0, new Color4(0.2, 0.2, 0.2, 0));

    // 容量：maxParticles 覆盖 > 默认 1200×max(1,scale)；受质量档位与硬上限约束
    const capBase = fx.maxParticles !== undefined
      ? Math.round(fxClamp(fx.maxParticles, 1, FX_HARD_CAP, FX_DEFAULT_CAPACITY))
      : FX_DEFAULT_CAPACITY * Math.max(1, scale);
    const capacity = Math.max(8, Math.min(FX_HARD_CAP, Math.round(capBase * qf)));

    const ps = new ParticleSystem(`fx.${type}.${Math.random().toString(36).slice(2, 7)}`, capacity, scene);
    ps.particleTexture = customColors ? this.neutralTex(preset.shape) : this.tex(preset.tex);
    ps.emitter = this.emitterPoint(anchorRoot, offset);
    ps.minEmitBox = new Vector3(preset.box[0], preset.box[1], preset.box[2]);
    ps.maxEmitBox = new Vector3(preset.box[3], preset.box[4], preset.box[5]);

    // 寿命 / 发射率 / 尺寸（size 覆盖时直接使用；否则 fire 沿用强度尺寸公式）
    const life = Array.isArray(fx.lifetime) && fx.lifetime.length === 2
      ? [fxClamp(fx.lifetime[0], 0.05, 30, preset.life[0]), fxClamp(fx.lifetime[1], 0.05, 30, preset.life[1])]
      : [preset.life[0], preset.life[1]];
    const sizeOverride = Array.isArray(fx.size) && fx.size.length === 2
      ? [fxClamp(fx.size[0], 0.001, 10, preset.size[0]), fxClamp(fx.size[1], 0.001, 10, preset.size[1])]
      : null;
    const sizeFor = (it) => {
      if (sizeOverride) return sizeOverride;
      if (preset.fireSizeByIntensity) {
        return [0.3 * Math.min(1.4, it + 0.2), 0.85 * Math.min(1.4, it + 0.4)];
      }
      return preset.size;
    };
    const [baseMinSize, baseMaxSize] = sizeFor(intensity);
    const rateOverride = fx.emitRate !== undefined ? fxClamp(fx.emitRate, 0, 5000, preset.emitRate) : null;
    const baseRate = rateOverride != null ? rateOverride : preset.emitRate * intensity;
    ps.emitRate = Math.max(0, Math.min(5000, baseRate * scale)) * qf;
    ps.minLifeTime = life[0];
    ps.maxLifeTime = life[1];
    ps.minSize = baseMinSize * scale;
    ps.maxSize = baseMaxSize * scale;

    // 方向：direction + spread 覆盖为方向锥；否则沿用预设方向
    let d1 = new Vector3(...preset.dir1);
    let d2 = new Vector3(...preset.dir2);
    if (Array.isArray(fx.direction) || fx.spread !== undefined) {
      const presetMag = (d1.length() + d2.length()) / 2;
      const averaged = d1.add(d2).scale(0.5);
      const axis = Array.isArray(fx.direction) ? fx.direction : [averaged.x, averaged.y, averaged.z];
      const spread = fx.spread !== undefined ? fxClamp(fx.spread, 0, 180, 20) : 20;
      [d1, d2] = fxConeDirections(axis, spread, presetMag);
    }
    if (scale !== 1) {
      d1 = d1.scale(scale);
      d2 = d2.scale(scale);
    }
    ps.direction1 = d1;
    ps.direction2 = d2;

    // 重力 / 混合模式
    const gravArr = Array.isArray(fx.gravity) ? fx.gravity : preset.gravity;
    let gravity = new Vector3(Number(gravArr[0]) || 0, Number(gravArr[1]) || 0, Number(gravArr[2]) || 0);
    if (scale !== 1) gravity = gravity.scale(scale);
    ps.gravity = gravity;
    const blendName = fx.blendMode === 'additive' || fx.blendMode === 'standard' ? fx.blendMode : preset.blend;
    ps.blendMode = blendName === 'additive' ? ParticleSystem.BLENDMODE_ADD : ParticleSystem.BLENDMODE_STANDARD;

    ps.color1 = color1;
    ps.color2 = color2;
    ps.colorDead = colorDead;
    ps.minEmitPower = preset.power[0] * scale;
    ps.maxEmitPower = preset.power[1] * scale;
    ps.updateSpeed = preset.updateSpeed;
    for (const [at, factor] of preset.sizeGrads || []) ps.addSizeGradient(at, factor * scale);

    if (scale !== 1) {
      ps.minEmitBox = ps.minEmitBox.scale(scale);
      ps.maxEmitBox = ps.maxEmitBox.scale(scale);
    }

    const meta = {
      preset, scale, qualityFactor: qf, intensity,
      sizeOverride, rateOverride,
      startHex, endHex, deadHex, aStart, aEnd,
    };
    return { ps, meta, quality: this.quality };
  }

  _findFx(id) {
    return (this.json && Array.isArray(this.json.effects) ? this.json.effects : [])
      .find((f) => f && String(f.id) === String(id)) || null;
  }

  // ②：质量档位（high=默认；low=容量/发射率减半，用于低端设备或降级）
  setQuality(quality) {
    const next = quality === 'low' ? 'low' : 'high';
    if (next === this.quality) {
      this._publish();
      return this.quality;
    }
    this.quality = next;
    if (this.json) this.apply(this.json, this.roots);
    else this._publish();
    return this.quality;
  }

  // ②：激活开关 —— 运行时启用/停用指定特效（含 effects[].enabled=false 的延迟构建）
  setEnabled(id, enabled = true) {
    const fx = this._findFx(id);
    if (!fx) return false;
    const on = enabled !== false;
    let rec = this.records.find((r) => r.id === String(id));
    if (on) {
      if (!rec) {
        if (fx.node && !targetComponentEnabled(this.json, fx.node, 'fx')) return false;
        const anchorRoot = fx.node && this.roots ? this.roots.get(fx.node) : null;
        const offset = new Vector3(...(fx.offset || [0, 0, 0]));
        if (fx.type === 'custom') {
          rec = {
            id: fx.id, type: 'custom', fx, anchorRoot, offset, enabled: true, isSet: true,
            pending: true, ps: null, meta: null, bursts: 0, burstParticles: 0, resetManualAtTick: 0, quality: this.quality,
          };
          this.records.push(rec);
          this.buildCustom(fx, anchorRoot, offset, this.generation);
          this._publish();
          return true;
        }
        const type = FX_PRESETS[fx.type] ? fx.type : 'smoke';
        rec = {
          id: fx.id, type, fx, anchorRoot, offset, enabled: true, isSet: false,
          pending: false, ps: null, meta: null, bursts: 0, burstParticles: 0, resetManualAtTick: 0,
        };
        Object.assign(rec, this._createBuiltIn(fx, type, anchorRoot, offset));
        this.records.push(rec);
      } else if (!rec.ps) {
        if (rec.isSet) {
          rec.enabled = true;
          this.buildCustom(rec.fx, rec.anchorRoot, rec.offset, this.generation);
          this._publish();
          return true;
        }
        Object.assign(rec, this._createBuiltIn(rec.fx, rec.type, rec.anchorRoot, rec.offset));
        rec.pending = false;
      }
      rec.enabled = true;
      if (rec.isSet) {
        try { rec.ps?.start?.(); } catch (_) { /* NPE 启动异常忽略 */ }
      } else if (rec.ps && !rec.ps.isStarted()) {
        rec.ps.start();
      }
      if (!this.active.includes(rec)) this.active.push(rec);
    } else {
      if (!rec) return false;
      rec.enabled = false;
      if (rec.isSet) {
        try { rec.ps?.stop?.(); } catch (_) { /* ignore */ }
      } else if (rec.ps) {
        rec.ps.stop();
      }
      this.active = this.active.filter((r) => r !== rec);
    }
    this._publish();
    return true;
  }

  // ②：一次性 burst（瞬时发射 N 个粒子，随后恢复持续发射率；发射率 0 时也可单独 burst）
  burst(id, count = 30) {
    const rec = this.records.find((r) => r.id === String(id));
    if (!rec || !rec.ps || rec.isSet || !rec.enabled) return 0;
    const n = Math.max(1, Math.min(500, Math.round(Number(count) || 30)));
    if (!rec.ps.isStarted()) rec.ps.start();
    const pending = rec.ps.manualEmitCount > 0 ? rec.ps.manualEmitCount : 0;
    rec.ps.manualEmitCount = Math.min(1000, pending + n);
    rec.resetManualAtTick = 2; // 下一帧 animate 消费完 manualEmitCount 后由 tick 恢复 -1
    rec.bursts = (rec.bursts || 0) + 1;
    rec.burstParticles = (rec.burstParticles || 0) + n;
    this.bursts += 1;
    this.burstParticles += n;
    this._publish();
    return n;
  }

  // ②：运行时参数覆盖（intensity / emitRate / color / colorEnd / colors）
  setParam(id, key, value) {
    const rec = this.records.find((r) => r.id === String(id));
    if (!rec) return false;
    if (key === 'enabled') return this.setEnabled(id, value);
    if (!rec.ps || rec.isSet || !rec.meta) return false;
    const m = rec.meta;
    const ps = rec.ps;
    if (key === 'intensity') {
      const it = fxClamp(value, 0, 4, m.intensity);
      m.intensity = it;
      const rate = m.rateOverride != null ? m.rateOverride : m.preset.emitRate * Math.max(0, it);
      ps.emitRate = Math.max(0, Math.min(5000, rate * m.scale)) * m.qualityFactor;
      if (!m.sizeOverride && m.preset.fireSizeByIntensity) {
        ps.minSize = 0.3 * Math.min(1.4, it + 0.2) * m.scale;
        ps.maxSize = 0.85 * Math.min(1.4, it + 0.4) * m.scale;
      } else if (!m.sizeOverride) {
        ps.minSize = m.preset.size[0] * m.scale;
        ps.maxSize = m.preset.size[1] * m.scale;
      }
    } else if (key === 'emitRate') {
      m.rateOverride = fxClamp(value, 0, 5000, 0);
      ps.emitRate = m.rateOverride * m.scale * m.qualityFactor;
    } else if (key === 'color' || key === 'colorEnd') {
      const hex = fxHex(value);
      if (!hex) return false;
      const col = fxColor3(hex);
      ps.particleTexture = this.neutralTex(m.preset.shape);
      if (key === 'color') {
        m.startHex = hex;
        m.endHex = hex;
        ps.color1 = new Color4(col.r, col.g, col.b, m.aStart);
        ps.color2 = new Color4(col.r, col.g, col.b, m.aEnd);
      } else {
        m.endHex = hex;
        ps.color2 = new Color4(col.r, col.g, col.b, m.aEnd);
      }
    } else if (key === 'colors' && value && typeof value === 'object') {
      if (fxHex(value.start)) this.setParam(id, 'color', fxHex(value.start));
      if (fxHex(value.end)) this.setParam(id, 'colorEnd', fxHex(value.end));
    } else {
      return false;
    }
    this._publish();
    return true;
  }

  // ②：事件动作 / 脚本动作统一入口（{ type:'effect', effect, enabled?, burst?, param?, value?, ... }）
  runAction(action = {}, ctx = {}) {
    if (!action || !action.effect) return false;
    const id = String(action.effect);
    let ok = !!this._findFx(id);
    if (!ok) {
      console.warn('[runtime] effect 动作引用的特效不存在:', id);
      return false;
    }
    if (action.enabled !== undefined) ok = this.setEnabled(id, action.enabled !== false) && ok;
    if (action.param) {
      const raw = action.value !== undefined ? action.value : ctx.value;
      const mapped = fxMapParam(action.param, raw, action);
      if (mapped) ok = this.setParam(id, mapped.key, mapped.value) && ok;
    }
    if (action.intensity !== undefined) ok = this.setParam(id, 'intensity', action.intensity) && ok;
    if (action.emitRate !== undefined) ok = this.setParam(id, 'emitRate', action.emitRate) && ok;
    if (action.color !== undefined) ok = this.setParam(id, 'color', action.color) && ok;
    if (action.colorEnd !== undefined) ok = this.setParam(id, 'colorEnd', action.colorEnd) && ok;
    if (action.burst !== undefined) {
      const n = this.burst(id, action.burst);
      if (!n) ok = false;
    }
    return ok;
  }

  tick() {
    for (const rec of this.records) {
      if (rec.anchorRoot && rec.ps) {
        const point = this.emitterPoint(rec.anchorRoot, rec.offset);
        if (rec.isSet) rec.ps.emitterNode = point;
        else rec.ps.emitter = point;
      }
      // ②：burst 后下一帧恢复 manualEmitCount=-1（否则 Babylon 会停留在手动发射模式）
      if (!rec.isSet && rec.ps && rec.resetManualAtTick > 0) {
        rec.resetManualAtTick -= 1;
        if (rec.resetManualAtTick === 0) rec.ps.manualEmitCount = -1;
      }
    }
  }

  clear() {
    this.generation += 1; // 使进行中的 NPE 异步构建失效
    for (const rec of this.records) {
      if (!rec.ps) continue;
      if (rec.isSet) {
        try { rec.ps.dispose(); } catch (_) { /* ignore */ }
        try { rec.nodeSet?.dispose?.(); } catch (_) { /* ignore */ }
      } else {
        rec.ps.dispose(false);
      }
    }
    this.active = [];
    this.records = [];
    this._publish();
  }

  // 兼容既有接口：当前生效特效的类型列表
  list() {
    return this.active.map((r) => r.type);
  }

  // ②：调试/验证用状态快照（不参与渲染逻辑）
  states() {
    const hexOf = (c) => {
      if (!c) return null;
      const ch = (v) => Math.round(Math.max(0, Math.min(1, Number(v) || 0)) * 255).toString(16).padStart(2, '0');
      return `#${ch(c.r)}${ch(c.g)}${ch(c.b)}`;
    };
    const vec = (v) => (v ? [Math.round(v.x * 1000) / 1000, Math.round(v.y * 1000) / 1000, Math.round(v.z * 1000) / 1000] : null);
    return this.records.map((r) => {
      const ps = r.ps;
      const built = ps && !r.isSet;
      const texName = built && ps.particleTexture ? String(ps.particleTexture.name || '') : '';
      return {
        id: r.id,
        type: r.type,
        active: this.active.includes(r),
        enabled: !!r.enabled,
        pending: !!r.pending,
        isSet: !!r.isSet,
        started: built ? !!ps.isStarted?.() : (r.isSet ? !!ps : false),
        emitRate: built ? Math.round((ps.emitRate || 0) * 100) / 100 : null,
        blendMode: built ? (ps.blendMode === ParticleSystem.BLENDMODE_ADD ? 'additive' : 'standard') : null,
        intensity: r.meta ? Math.round(r.meta.intensity * 1000) / 1000 : null,
        capacity: built && typeof ps.getCapacity === 'function' ? ps.getCapacity() : null,
        quality: r.quality || this.quality,
        neutralTexture: !!texName.startsWith('fx.neutral'),
        color1: built ? hexOf(ps.color1) : null,
        color2: built ? hexOf(ps.color2) : null,
        gravity: built ? vec(ps.gravity) : null,
        direction1: built ? vec(ps.direction1) : null,
        direction2: built ? vec(ps.direction2) : null,
        minLifeTime: built ? ps.minLifeTime : null,
        maxLifeTime: built ? ps.maxLifeTime : null,
        minSize: built ? Math.round(ps.minSize * 10000) / 10000 : null,
        maxSize: built ? Math.round(ps.maxSize * 10000) / 10000 : null,
        bursts: r.bursts || 0,
        burstParticles: r.burstParticles || 0,
      };
    });
  }

  state(id) {
    return this.states().find((s) => String(s.id) === String(id)) || null;
  }

  dispose() {
    this.scene.onBeforeRenderObservable.remove(this.observer);
    this.clear();
    for (const key of Object.keys(this.textures)) {
      this.textures[key].dispose();
    }
    this.textures = {};
  }
}
