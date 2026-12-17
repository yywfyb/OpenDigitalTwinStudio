// 动画时间线引擎（scene.json animations，schema v1.7；v2 扩展：interp spline / 新缓动 / blend / layer / markers）
// Studio 预览与 Runtime 共用：
// - 轨道：node position/rotation/scaling、material color/alpha、camera alpha/beta/radius/target、
//   gltf（复用实例化 AnimationGroup，按动画时长线性映射到组进度）
// - 关键帧插值 + 缓动（easing 属于「进入该关键帧」的一段；step=保持前一帧直到跳变）
// - v2：interp=spline（Catmull-Rom 平滑，颜色/step 退化）；blend=replace/additive；layer 合成层；
//   markers（播放头向前穿过标记时间时触发动作，循环每圈触发，seek 不触发）
// - 触发器：load（加载即播）/ click / select / script（脚本或 playAnimation 事件动作）
// - play/pause/stop/seek（支持 weight/speed/layer）；stop 恢复目标静息值（按属性通道还原）
import { Color3, Vector3, Quaternion } from '@babylonjs/core';
import { matchPattern } from './util.js';
import { collectMeshes } from './materials.js';
import { componentEnabled } from './componentGate.js';

const EASINGS = {
  linear: (t) => t,
  easeIn: (t) => t * t * t,
  easeOut: (t) => 1 - Math.pow(1 - t, 3),
  easeInOut: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  step: () => 0,
  sineInOut: (t) => 0.5 - 0.5 * Math.cos(Math.PI * t),
  backOut: (t) => {
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
  },
  bounceOut: (t) => {
    const n1 = 7.5625;
    const d1 = 2.75;
    let x = t;
    if (x < 1 / d1) return n1 * x * x;
    if (x < 2 / d1) { x -= 1.5 / d1; return n1 * x * x + 0.75; }
    if (x < 2.5 / d1) { x -= 2.25 / d1; return n1 * x * x + 0.9375; }
    x -= 2.625 / d1;
    return n1 * x * x + 0.984375;
  },
  elasticOut: (t) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    const c4 = (2 * Math.PI) / 3;
    return Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * c4) + 1;
  },
};

function clamp01(v) {
  return Math.max(0, Math.min(1, Number(v) || 0));
}

function round3(v) {
  return Math.round(v * 1000) / 1000;
}

function cloneValue(v) {
  if (Array.isArray(v)) return v.slice();
  return v;
}

function lerpColor(a, b, u) {
  let ca;
  let cb;
  try {
    ca = Color3.FromHexString(a);
    cb = Color3.FromHexString(b);
  } catch {
    return b;
  }
  const k = clamp01(u);
  const c = new Color3(
    ca.r + (cb.r - ca.r) * k,
    ca.g + (cb.g - ca.g) * k,
    ca.b + (cb.b - ca.b) * k,
  );
  return c.toHexString();
}

function lerpValue(a, b, u) {
  if (typeof a === 'number' && typeof b === 'number') return a + (b - a) * u;
  if (Array.isArray(a) && Array.isArray(b)) {
    return [0, 1, 2].map((i) => (Number(a[i]) || 0) + ((Number(b[i]) || 0) - (Number(a[i]) || 0)) * u);
  }
  if (typeof a === 'string' && typeof b === 'string') return lerpColor(a, b, u);
  return b;
}

// v2：additive 叠加（cur + (v - ref) * w）；颜色或不匹配返回 null 由调用方回退 replace
function addDelta(cur, v, ref, w) {
  if (typeof cur === 'number' && typeof v === 'number' && typeof ref === 'number') {
    return cur + (v - ref) * w;
  }
  if (Array.isArray(cur) && Array.isArray(v) && Array.isArray(ref)) {
    return [0, 1, 2].map((i) => {
      const c = Number(cur[i]) || 0;
      const b = Number(v[i]) || 0;
      const a = Number(ref[i]) || 0;
      return c + (b - a) * w;
    });
  }
  return null;
}

function isNumberOrVec(v) {
  if (typeof v === 'number') return true;
  return Array.isArray(v) && typeof v[0] === 'number' && typeof v[1] === 'number';
}

// Catmull-Rom（v2 spline）
function catmull(p0, p1, p2, p3, u) {
  const u2 = u * u;
  const u3 = u2 * u;
  return 0.5 * (2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 + (-p0 + 3 * p1 - 3 * p2 + p3) * u3);
}

// 关键帧序列取值：kfs 已按 t 升序
export function valueAtTime(kfs, t) {
  if (!kfs || !kfs.length) return undefined;
  if (t <= kfs[0].t) return cloneValue(kfs[0].v);
  const last = kfs[kfs.length - 1];
  if (t >= last.t) return cloneValue(last.v);
  for (let i = 1; i < kfs.length; i += 1) {
    const b = kfs[i];
    if (t > b.t) continue;
    const a = kfs[i - 1];
    const span = b.t - a.t;
    if (span <= 0) return cloneValue(b.v);
    const raw = (t - a.t) / span;
    if (b.easing === 'step') return cloneValue(a.v);
    if (b.interp === 'spline' && isNumberOrVec(a.v) && isNumberOrVec(b.v)) {
      const p0 = kfs[i - 2] ? kfs[i - 2].v : a.v;
      const p3 = kfs[i + 1] ? kfs[i + 1].v : b.v;
      const uu = clamp01(raw);
      if (typeof a.v === 'number' && typeof b.v === 'number') {
        const p0n = typeof p0 === 'number' ? p0 : a.v;
        const p3n = typeof p3 === 'number' ? p3 : b.v;
        return catmull(p0n, a.v, b.v, p3n, uu);
      }
      return [0, 1, 2].map((k) => catmull(
        Number(p0[k] ?? a.v[k]) || 0,
        Number(a.v[k]) || 0,
        Number(b.v[k]) || 0,
        Number(p3[k] ?? b.v[k]) || 0,
        uu,
      ));
    }
    const ease = EASINGS[b.easing] || EASINGS.linear;
    const u = ease(clamp01(raw));
    return lerpValue(a.v, b.v, u);
  }
  return cloneValue(last.v);
}

// 材质颜色通道统一读写（PBR=albedoColor / Standard=diffuseColor）
function materialColorHex(mat) {
  const c = mat.albedoColor || mat.diffuseColor;
  return c && c.toHexString ? c.toHexString() : null;
}

function setMaterialColor(mat, hex) {
  let c;
  try {
    c = Color3.FromHexString(String(hex));
  } catch {
    return;
  }
  if ('albedoColor' in mat) mat.albedoColor = c;
  else if ('diffuseColor' in mat) mat.diffuseColor = c;
}

export class TimelineEngine {
  constructor({ scene, sceneJson, roots, nodeDefs, camera, onEvent } = {}) {
    this.scene = scene;
    this.sceneJson = sceneJson || {};
    this.roots = roots || new Map();
    this.nodeDefs = nodeDefs || new Map((this.sceneJson.nodes || []).map((n) => [n.id, n]));
    this.camera = camera || null;
    this.onEvent = onEvent || null;
    this.animations = (Array.isArray(this.sceneJson.animations) ? this.sceneJson.animations : [])
      .filter((a) => a && a.id)
      .map((a) => ({
        ...a,
        duration: Math.max(0.01, Number(a.duration) || 1),
        loop: !!a.loop,
        trigger: a.trigger || { type: 'script' },
        // v2：合成属性与标记
        blend: a.blend === 'additive' ? 'additive' : 'replace',
        layer: Math.max(0, Math.min(100, Math.round(Number(a.layer) || 0))),
        markers: (Array.isArray(a.markers) ? a.markers : [])
          .filter((m) => m && Number(m.t) > 0 && Array.isArray(m.actions))
          .map((m) => ({ t: Number(m.t), name: m.name || '', actions: m.actions }))
          .sort((x, y) => x.t - y.t),
        tracks: (Array.isArray(a.tracks) ? a.tracks : []).map((tr) => ({
          ...tr,
          keyframes: (Array.isArray(tr.keyframes) ? tr.keyframes : [])
            .slice()
            .sort((x, y) => (Number(x.t) || 0) - (Number(y.t) || 0)),
        })),
      }));
    this.states = new Map();
    this.nodeCache = new Map();
    this.runs = 0;
    this.finishes = 0;
    this.markerRuns = 0;
    this.markersFired = [];
    this._pendingMarkers = [];
    this._draining = false;
    this.lastRun = null;
    this.lastError = null;
    // v2：按属性通道记录的静息基线（停止/结束时按通道还原）
    this.nodeBase = new Map();
    this.matBase = new Map();
    this.camBase = null;
    this.gltfTouched = new Set();
  }

  findAnimation(id) {
    return this.animations.find((a) => a.id === id) || null;
  }

  // v1.8：Animation 组件禁用 → 该节点的 node/gltf 轨道一律不应用
  _trackEnabled(tr) {
    if (!tr || (tr.kind !== 'node' && tr.kind !== 'gltf')) return true;
    const target = String(tr.node || '');
    const def = this.nodeDefs.get(target)
      || ((this.sceneJson.nodes || []).find((n) => target.startsWith(n.id + '.')));
    return !def || componentEnabled(def, 'animation');
  }

  list() {
    return this.animations.map((a) => ({
      id: a.id,
      name: a.name || a.id,
      duration: a.duration,
      loop: a.loop,
      trigger: (a.trigger && a.trigger.type) || 'script',
      tracks: a.tracks.length,
      blend: a.blend,
      layer: a.layer,
      markers: a.markers.length,
    }));
  }

  _state(anim) {
    let s = this.states.get(anim.id);
    if (!s) {
      s = {
        id: anim.id,
        time: 0,
        playing: false,
        finished: false,
        active: false,
        weight: 1,
        speed: 1,
        layer: anim.layer || 0,
        blend: anim.blend || 'replace',
        base: null,
      };
      this.states.set(anim.id, s);
    }
    return s;
  }

  _emit(type, payload = {}) {
    if (typeof this.onEvent !== 'function') return;
    try {
      this.onEvent(type, payload);
    } catch { /* 事件回调异常不影响播放 */ }
  }

  // ---- 目标解析 ----
  resolveNode(name) {
    const key = String(name || '');
    if (!key) return null;
    if (this.nodeCache.has(key)) return this.nodeCache.get(key);
    const node = this.roots.get(key)
      || this.scene?.getTransformNodeByName?.(key)
      || this.scene?.getMeshByName?.(key)
      || null;
    this.nodeCache.set(key, node);
    return node;
  }

  // 材质库 id → 当前场景内实际材质实例列表（materialRef 节点下的全部网格材质）
  materialTargets(materialId, out = []) {
    if (!materialId) return out;
    for (const [nodeId, root] of this.roots) {
      const def = this.nodeDefs.get(nodeId);
      if (!def || def.materialRef !== materialId) continue;
      for (const mesh of collectMeshes(root)) {
        if (mesh.material && !out.includes(mesh.material)) out.push(mesh.material);
      }
    }
    return out;
  }

  gltfGroups(nodeId) {
    const root = this.roots.get(nodeId);
    const groups = root && root.metadata && root.metadata.animationGroups;
    return Array.isArray(groups) ? groups : [];
  }

  findGroup(nodeId, name) {
    const groups = this.gltfGroups(nodeId);
    if (!groups.length) return null;
    const wanted = String(name || '');
    if (!wanted) return groups[0] || null;
    return groups.find((g) => String(g.name || '') === wanted)
      || groups.find((g) => String(g.name || '').endsWith(`.${wanted}`))
      || groups.find((g) => String(g.name || '').includes(wanted))
      || null;
  }

  // ---- v2：按属性通道的静息基线 ----
  _ensureNodeBase(node, channel) {
    let rec = this.nodeBase.get(node);
    if (!rec) { rec = {}; this.nodeBase.set(node, rec); }
    if (channel === 'position' && rec.position === undefined) {
      rec.position = [node.position.x, node.position.y, node.position.z];
    } else if (channel === 'rotation' && rec.rotation === undefined) {
      rec.rotation = [node.rotation.x, node.rotation.y, node.rotation.z];
      rec.rotationQuaternion = node.rotationQuaternion ? node.rotationQuaternion.clone() : null;
    } else if (channel === 'scaling' && rec.scaling === undefined) {
      rec.scaling = [node.scaling.x, node.scaling.y, node.scaling.z];
    }
    return rec;
  }

  _ensureMatBase(mat, channel) {
    let rec = this.matBase.get(mat);
    if (!rec) { rec = {}; this.matBase.set(mat, rec); }
    if (channel === 'color' && rec.color === undefined) {
      rec.color = materialColorHex(mat);
    } else if (channel === 'alpha') {
      if (rec.alpha === undefined) rec.alpha = typeof mat.alpha === 'number' ? mat.alpha : 1;
      if (rec.cull === undefined) rec.cull = mat.backFaceCulling;
    }
    return rec;
  }

  _ensureCamBase(channel) {
    if (!this.camBase || typeof this.camBase !== 'object') this.camBase = {};
    const c = this.camera;
    if (!c) return this.camBase;
    if (channel === 'target' && this.camBase.target === undefined) {
      this.camBase.target = [c.target.x, c.target.y, c.target.z];
    } else if ((channel === 'alpha' || channel === 'beta' || channel === 'radius') && this.camBase[channel] === undefined) {
      this.camBase[channel] = c[channel];
    }
    return this.camBase;
  }

  _nodeRest(node, channel) {
    const rec = this.nodeBase.get(node);
    if (!rec || rec[channel] === undefined) return undefined;
    return cloneValue(rec[channel]);
  }

  _matRest(mat, channel) {
    const rec = this.matBase.get(mat);
    if (!rec) return undefined;
    if (channel === 'color') return rec.color === null || rec.color === undefined ? undefined : rec.color;
    if (channel === 'alpha') return typeof rec.alpha === 'number' ? rec.alpha : 1;
    return undefined;
  }

  _camRest(channel) {
    if (!this.camBase || this.camBase[channel] === undefined) return undefined;
    return cloneValue(this.camBase[channel]);
  }

  // 轨道 → 合成描述（非 gltf）；key 标识被写入的属性
  _describeTrack(tr) {
    if (!tr) return null;
    if (tr.kind === 'node') {
      if (!tr.node || !tr.channel) return null;
      return { key: `node|${tr.node}|${tr.channel}`, kind: 'node', target: tr.node, channel: tr.channel };
    }
    if (tr.kind === 'material') {
      if (!tr.material || !tr.channel) return null;
      return { key: `material|${tr.material}|${tr.channel}`, kind: 'material', target: tr.material, channel: tr.channel };
    }
    if (tr.kind === 'camera') {
      if (!tr.channel || !this.camera) return null;
      return { key: `camera|${tr.channel}`, kind: 'camera', target: null, channel: tr.channel };
    }
    return null;
  }

  _ensureBase(def) {
    if (def.kind === 'node') {
      const node = this.resolveNode(def.target);
      if (!node || node.isDisposed?.()) return null;
      this._ensureNodeBase(node, def.channel);
      def.node = node;
      return node;
    }
    if (def.kind === 'material') {
      const mats = this.materialTargets(def.target).filter((m) => m && !m.isDisposed?.());
      if (!mats.length) return null;
      for (const m of mats) this._ensureMatBase(m, def.channel);
      def.mats = mats;
      return mats;
    }
    if (def.kind === 'camera' && this.camera) {
      this._ensureCamBase(def.channel);
      return this.camera;
    }
    return null;
  }

  _restValue(def) {
    if (def.kind === 'node') return def.node ? this._nodeRest(def.node, def.channel) : undefined;
    if (def.kind === 'material') {
      const m = def.mats && def.mats[0];
      return m ? this._matRest(m, def.channel) : undefined;
    }
    if (def.kind === 'camera') return this._camRest(def.channel);
    return undefined;
  }

  _setValue(def, value) {
    if (value === undefined) return;
    if (def.kind === 'node') {
      const node = def.node;
      if (!node || node.isDisposed?.()) return;
      if (def.channel === 'position' && Array.isArray(value)) node.position.set(value[0], value[1], value[2]);
      else if (def.channel === 'rotation' && Array.isArray(value)) {
        // glTF 节点通常带 rotationQuaternion，直接写 rotation 不生效
        if (node.rotationQuaternion) node.rotationQuaternion.copyFrom(Quaternion.RotationYawPitchRoll(value[1], value[0], value[2]));
        else node.rotation.set(value[0], value[1], value[2]);
      } else if (def.channel === 'scaling' && Array.isArray(value)) node.scaling.set(value[0], value[1], value[2]);
      return;
    }
    if (def.kind === 'material') {
      for (const mat of def.mats || []) {
        if (!mat || mat.isDisposed?.()) continue;
        if (def.channel === 'color') setMaterialColor(mat, value);
        else if (def.channel === 'alpha' && typeof value === 'number') {
          mat.alpha = clamp01(value);
          mat.backFaceCulling = mat.alpha >= 1;
        }
      }
      return;
    }
    if (def.kind === 'camera' && this.camera) {
      const c = this.camera;
      if (def.channel === 'alpha' && typeof value === 'number') c.alpha = value;
      else if (def.channel === 'beta' && typeof value === 'number') c.beta = value;
      else if (def.channel === 'radius' && typeof value === 'number') c.radius = Math.max(0.1, value);
      else if (def.channel === 'target' && Array.isArray(value)) c.setTarget(new Vector3(value[0], value[1], value[2]));
    }
  }

  // v2：逐帧合成渲染（同属性多条活动动画按 layer 升序、声明顺序依次合成）
  _render({ restore = true } = {}) {
    const active = [];
    for (const anim of this.animations) {
      const s = this.states.get(anim.id);
      if (s && s.active) active.push({ anim, state: s, order: active.length });
    }
    active.sort((x, y) => (x.state.layer - y.state.layer) || (x.order - y.order));

    const composed = new Map();
    const keep = { node: new Map(), mat: new Map(), cam: new Set(), gltf: new Set() };

    for (const { anim, state } of active) {
      for (const tr of anim.tracks) {
        if (!this._trackEnabled(tr)) continue;
        if (tr.kind === 'gltf') {
          const ag = this.findGroup(tr.node, tr.group);
          if (!ag) {
            this.lastError = `AnimationGroup 不存在：${tr.node} / ${tr.group}`;
            continue;
          }
          try {
            if (!ag.isStarted) {
              if (!ag.targetedAnimations || !ag.targetedAnimations.length) continue;
              ag.start(false, 1);
              ag.pause();
            }
            this.gltfTouched.add(ag);
            keep.gltf.add(ag);
            const progress = clamp01(state.time / anim.duration);
            ag.goToFrame(ag.from + (ag.to - ag.from) * progress);
          } catch (e) {
            this.lastError = e && e.message ? e.message : String(e);
          }
          continue;
        }
        const def = this._describeTrack(tr);
        if (!def) continue;
        const v = valueAtTime(tr.keyframes, state.time);
        if (v === undefined) continue;
        const baseTarget = this._ensureBase(def);
        if (!baseTarget) continue;

        if (def.kind === 'node') {
          let set = keep.node.get(def.node);
          if (!set) { set = new Set(); keep.node.set(def.node, set); }
          set.add(def.channel);
        } else if (def.kind === 'material') {
          for (const m of def.mats) {
            let set = keep.mat.get(m);
            if (!set) { set = new Set(); keep.mat.set(m, set); }
            set.add(def.channel);
          }
        } else if (def.kind === 'camera') {
          keep.cam.add(def.channel);
        }

        const prev = composed.get(def.key);
        const cur = prev ? prev.value : this._restValue(def);
        const w = clamp01(state.weight);
        let next;
        if (anim.blend === 'additive' && cur !== undefined) {
          const ref = tr.keyframes[0] ? tr.keyframes[0].v : v;
          const added = addDelta(cur, v, ref, w);
          if (added !== null) next = added;
        }
        if (next === undefined) next = w >= 1 ? cloneValue(v) : lerpValue(cur, v, w);
        composed.set(def.key, { def, value: next });
      }
    }

    for (const { def, value } of composed.values()) this._setValue(def, value);
    this._sweepBaselines(keep, restore);
    return active.length;
  }

  // v2：未被任何活动轨道占用的基线通道 → 还原静息值并移除记录
  _sweepBaselines(keep, restore) {
    for (const [node, rec] of [...this.nodeBase]) {
      if (!node || node.isDisposed?.()) { this.nodeBase.delete(node); continue; }
      const kept = keep.node.get(node);
      for (const ch of ['position', 'rotation', 'scaling']) {
        if (rec[ch] === undefined) continue;
        if (kept && kept.has(ch)) continue;
        if (restore) {
          if (ch === 'position') node.position.set(rec[ch][0], rec[ch][1], rec[ch][2]);
          else if (ch === 'scaling') node.scaling.set(rec[ch][0], rec[ch][1], rec[ch][2]);
          else if (ch === 'rotation') {
            if (rec.rotationQuaternion && node.rotationQuaternion) node.rotationQuaternion.copyFrom(rec.rotationQuaternion);
            else node.rotation.set(rec[ch][0], rec[ch][1], rec[ch][2]);
          }
        }
        delete rec[ch];
        if (ch === 'rotation') delete rec.rotationQuaternion;
      }
      if (rec.position === undefined && rec.rotation === undefined && rec.scaling === undefined) {
        this.nodeBase.delete(node);
      }
    }
    for (const [mat, rec] of [...this.matBase]) {
      if (!mat || mat.isDisposed?.()) { this.matBase.delete(mat); continue; }
      const kept = keep.mat.get(mat);
      if (rec.color !== undefined && !(kept && kept.has('color'))) {
        if (restore && rec.color) setMaterialColor(mat, rec.color);
        delete rec.color;
      }
      if ((rec.alpha !== undefined || rec.cull !== undefined) && !(kept && kept.has('alpha'))) {
        if (restore) {
          if (typeof rec.alpha === 'number') mat.alpha = rec.alpha;
          if (rec.cull !== undefined) mat.backFaceCulling = rec.cull;
        }
        delete rec.alpha;
        delete rec.cull;
      }
      if (rec.color === undefined && rec.alpha === undefined && rec.cull === undefined) {
        this.matBase.delete(mat);
      }
    }
    if (this.camBase && this.camera) {
      const c = this.camera;
      for (const ch of ['alpha', 'beta', 'radius', 'target']) {
        if (this.camBase[ch] === undefined || keep.cam.has(ch)) continue;
        if (restore) {
          if (ch === 'target') c.setTarget(new Vector3(this.camBase[ch][0], this.camBase[ch][1], this.camBase[ch][2]));
          else c[ch] = this.camBase[ch];
        }
        delete this.camBase[ch];
      }
      if (!Object.keys(this.camBase).length) this.camBase = null;
    } else if (!this.camera) {
      this.camBase = null;
    }
    for (const ag of [...this.gltfTouched]) {
      if (keep.gltf.has(ag)) continue;
      this.gltfTouched.delete(ag);
      if (!restore) continue;
      try {
        if (ag.isStarted) {
          ag.goToFrame(ag.from);
          ag.stop(true);
        }
      } catch { /* 组已释放 */ }
    }
  }

  applyAt(anim, t) {
    if (!anim) return;
    const time = Math.max(0, Math.min(anim.duration, Number(t) || 0));
    const state = this._state(anim);
    state.active = true;
    state.time = time;
    state.finished = time >= anim.duration;
    this._render();
  }

  // ---- 播放控制 ----
  play(id, { restart = true, weight, speed, layer } = {}) {
    const anim = this.findAnimation(id);
    if (!anim) {
      this.lastError = `动画不存在：${id}`;
      this._emit('error', { id, error: this.lastError });
      return false;
    }
    const state = this._state(anim);
    if (restart || state.finished || (!state.playing && state.time >= anim.duration)) state.time = 0;
    state.weight = (weight === undefined || weight === null || !Number.isFinite(Number(weight))) ? 1 : clamp01(weight);
    state.speed = (speed === undefined || speed === null || !Number.isFinite(Number(speed)))
      ? 1
      : Math.max(0.1, Math.min(8, Number(speed)));
    state.layer = (layer === undefined || layer === null || !Number.isFinite(Number(layer)))
      ? (anim.layer || 0)
      : Math.max(0, Math.min(100, Math.round(Number(layer))));
    state.blend = anim.blend || 'replace';
    state.active = true;
    state.finished = false;
    state.playing = true;
    this.runs += 1;
    this.lastRun = { id, at: Date.now() };
    this._render();
    this._emit('play', {
      id,
      loop: anim.loop,
      trigger: (anim.trigger && anim.trigger.type) || 'script',
      weight: state.weight,
      speed: state.speed,
      blend: state.blend,
    });
    return true;
  }

  pause(id) {
    const anim = this.findAnimation(id);
    if (!anim) return false;
    const state = this._state(anim);
    if (!state.playing) return false;
    state.playing = false;
    this._emit('pause', { id, time: round3(state.time) });
    return true;
  }

  resume(id) {
    const anim = this.findAnimation(id);
    if (!anim) return false;
    const state = this._state(anim);
    if (state.playing) return true;
    if (state.time >= anim.duration) state.time = 0;
    state.active = true;
    state.finished = false;
    state.playing = true;
    this._render();
    this._emit('play', { id, resumed: true });
    return true;
  }

  seek(id, t) {
    const anim = this.findAnimation(id);
    if (!anim) return false;
    const state = this._state(anim);
    state.active = true;
    state.time = Math.max(0, Math.min(anim.duration, Number(t) || 0));
    state.finished = state.time >= anim.duration;
    this._render();
    this._emit('seek', { id, time: round3(state.time) });
    return true;
  }

  stop(id, { restore = true } = {}) {
    const anim = this.findAnimation(id);
    if (!anim) return false;
    const state = this._state(anim);
    const wasActive = state.active || state.playing || state.time > 0;
    state.playing = false;
    state.finished = false;
    state.active = false;
    state.time = 0;
    if (wasActive) {
      this._render({ restore });
      this._emit('stop', { id });
    }
    return wasActive;
  }

  stopAll(opts) {
    for (const anim of this.animations) this.stop(anim.id, opts);
  }

  // 编辑器销毁 / 场景重建：直接丢弃，不恢复
  destroy() {
    for (const anim of this.animations) {
      const state = this.states.get(anim.id);
      if (state) {
        state.playing = false;
        state.finished = false;
        state.active = false;
        state.time = 0;
        state.base = null;
      }
    }
    this.nodeBase.clear();
    this.matBase.clear();
    this.camBase = null;
    this.gltfTouched.clear();
    this._pendingMarkers = [];
  }

  // ---- v2：时间推进 + 标记收集/派发 ----
  _collectMarkers(anim, from, to) {
    if (!anim.markers || !anim.markers.length) return;
    for (let i = 0; i < anim.markers.length; i += 1) {
      const m = anim.markers[i];
      if (m.t > from + 1e-9 && m.t <= to + 1e-9) {
        this._pendingMarkers.push({
          id: anim.id,
          t: m.t,
          name: m.name || '',
          actions: m.actions,
          index: i,
        });
      }
    }
  }

  _drainMarkers() {
    if (this._draining || !this._pendingMarkers.length) return;
    this._draining = true;
    try {
      while (this._pendingMarkers.length) {
        const m = this._pendingMarkers.shift();
        this.markerRuns += 1;
        this.markersFired.push({ id: m.id, t: m.t, name: m.name, ts: Date.now() });
        if (this.markersFired.length > 20) this.markersFired.shift();
        this._emit('marker', m);
      }
    } finally {
      this._draining = false;
    }
  }

  _advance(anim, state, dt) {
    const speed = Math.max(0.1, Math.min(8, Number(state.speed) || 1));
    let remaining = dt * speed;
    let guard = 0;
    while (remaining > 1e-9 && guard < 64) {
      guard += 1;
      const prev = state.time;
      const toEnd = anim.duration - prev;
      if (remaining < toEnd - 1e-9) {
        const next = prev + remaining;
        this._collectMarkers(anim, prev, next);
        state.time = next;
        return;
      }
      this._collectMarkers(anim, prev, anim.duration);
      remaining -= Math.max(0, toEnd);
      if (anim.loop) {
        if (remaining >= anim.duration) remaining %= anim.duration;
        state.time = 0;
        if (remaining <= 1e-9) return;
      } else {
        state.time = anim.duration;
        state.playing = false;
        state.finished = true;
        this.finishes += 1;
        this._emit('finish', { id: anim.id });
        return;
      }
    }
    if (guard >= 64) state.time = Math.min(anim.duration, state.time + remaining);
  }

  update(dtMs) {
    const dt = Math.max(0, Math.min(250, Number(dtMs) || 0)) / 1000;
    if (dt <= 0) return;
    let changed = false;
    for (const anim of this.animations) {
      const state = this.states.get(anim.id);
      if (!state || !state.active || !state.playing) continue;
      this._advance(anim, state, dt);
      changed = true;
    }
    if (changed) this._render();
    this._drainMarkers();
  }

  // ---- 触发器 ----
  _triggerMatches(trigger, targets) {
    const pattern = (trigger && trigger.nodePattern) || '*';
    return targets.some((t) => t && matchPattern(pattern, t));
  }

  handleClick(meta = {}) {
    const targets = [meta.nodeId, meta.entity, meta.kind].filter(Boolean);
    let runs = 0;
    for (const anim of this.animations) {
      if (!anim.trigger || anim.trigger.type !== 'click') continue;
      if (!this._triggerMatches(anim.trigger, targets)) continue;
      if (this.play(anim.id)) runs += 1;
    }
    return runs;
  }

  handleSelect(sel = {}) {
    if (!sel) return 0;
    const targets = [sel.nodeId, sel.entity].filter(Boolean);
    let runs = 0;
    for (const anim of this.animations) {
      if (!anim.trigger || anim.trigger.type !== 'select') continue;
      if (!this._triggerMatches(anim.trigger, targets)) continue;
      if (this.play(anim.id)) runs += 1;
    }
    return runs;
  }

  playLoadTriggers() {
    let runs = 0;
    for (const anim of this.animations) {
      if (!anim.trigger || anim.trigger.type !== 'load') continue;
      if (this.play(anim.id)) runs += 1;
    }
    return runs;
  }

  // 事件动作 / 脚本动作入口（v2：透传 restart / weight / speed / layer）
  playByAction(animationId, opts = {}) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const args = { restart: o.restart !== false };
    if (o.weight !== undefined) args.weight = o.weight;
    if (o.speed !== undefined) args.speed = o.speed;
    if (o.layer !== undefined) args.layer = o.layer;
    return this.play(animationId, args);
  }

  // Studio：采样轨道当前值（捕获关键帧用）
  sampleTrackValue(tr) {
    if (!tr) return null;
    if (tr.kind === 'node') {
      const node = this.resolveNode(tr.node);
      if (!node) return null;
      if (tr.channel === 'position') return [round3(node.position.x), round3(node.position.y), round3(node.position.z)];
      if (tr.channel === 'rotation') return [round3(node.rotation.x), round3(node.rotation.y), round3(node.rotation.z)];
      if (tr.channel === 'scaling') return [round3(node.scaling.x), round3(node.scaling.y), round3(node.scaling.z)];
      return null;
    }
    if (tr.kind === 'material') {
      const mats = this.materialTargets(tr.material);
      const mat = mats[0];
      if (!mat) return null;
      if (tr.channel === 'color') return materialColorHex(mat) || '#ffffff';
      if (tr.channel === 'alpha') return typeof mat.alpha === 'number' ? round3(mat.alpha) : 1;
      return null;
    }
    if (tr.kind === 'camera' && this.camera) {
      const c = this.camera;
      if (tr.channel === 'alpha') return round3(c.alpha);
      if (tr.channel === 'beta') return round3(c.beta);
      if (tr.channel === 'radius') return round3(c.radius);
      if (tr.channel === 'target') return [round3(c.target.x), round3(c.target.y), round3(c.target.z)];
      return null;
    }
    if (tr.kind === 'gltf') {
      const ag = this.findGroup(tr.node, tr.group);
      return ag ? round3(ag.getCurrentFrame?.() || 0) : null;
    }
    return null;
  }

  debug() {
    return {
      count: this.animations.length,
      runs: this.runs,
      finishes: this.finishes,
      markerRuns: this.markerRuns,
      markersFired: this.markersFired.slice(-8),
      lastRun: this.lastRun,
      lastError: this.lastError,
      states: [...this.states.values()].map((s) => ({
        id: s.id,
        time: round3(s.time),
        playing: s.playing,
        finished: s.finished,
        active: !!s.active,
        weight: s.weight,
        speed: s.speed,
        layer: s.layer,
        blend: s.blend,
      })),
    };
  }
}
