// 数据 → 3D 绑定引擎（scene.json bindings v1.4）。
// 支持规则：spin / heat / blink / level / property / color
// 支持批量规则：按 entityPattern 匹配实体根节点，用 {root}/{entity} 模板展开目标节点。
// v1.4：source 支持孪生体寻址 —— {twin, attr} 或 entity = twin://<实例id>[/attr]（运行时映射为 twin:<id> 伪实体）。
import { Color3, PBRMaterial, StandardMaterial, Mesh } from '@babylonjs/core';
import { clamp, matchPattern, toBool } from './util.js';
import { targetComponentEnabled, nodeComponentEnabled } from './componentGate.js';

const DEFAULT_COLD = '#1a4dd9';
const DEFAULT_HOT = '#ff3814';
const DEFAULT_ALARM = '#ff1a1a';

// 归一化绑定来源：设备 entity 或孪生体 twin
export function normalizeBindingSource(src) {
  if (!src || typeof src !== 'object') return { entity: '', key: '' };
  if (src.twin) return { entity: `twin:${src.twin}`, key: src.attr !== undefined ? src.attr : src.key };
  const text = String(src.entity || '');
  const full = /^twin:\/\/([^/]+)\/([^/]+)$/.exec(text);
  if (full) return { entity: `twin:${full[1]}`, key: src.key || full[2] };
  const short = /^twin:\/\/([^/]+)$/.exec(text);
  if (short) return { entity: `twin:${short[1]}`, key: src.key };
  return { entity: src.entity, key: src.key };
}

function nodeMeshes(node) {
  const list = [];
  if (node instanceof Mesh) list.push(node);
  for (const m of node.getChildMeshes()) {
    if (m instanceof Mesh) list.push(m);
  }
  return list;
}

function cloneMaterials(meshes, suffix, scene, fallbackFactory) {
  const mats = [];
  for (const m of meshes) {
    let mat = m.material;
    if (!mat && fallbackFactory) {
      mat = fallbackFactory(m.name);
      m.material = mat;
    }
    if (!(mat instanceof StandardMaterial) && !(mat instanceof PBRMaterial)) continue;
    const cloned = mat.clone(mat.name + '_' + suffix);
    m.material = cloned;
    mats.push(cloned);
  }
  return mats;
}

export function resolveBindingRules(sceneJson, scene) {
  const nodes = sceneJson.nodes || [];
  const entityRoots = nodes
    .filter((n) => n.entityRef)
    .map((n) => ({ entity: n.entityRef, nodeId: n.id }));
  const resolved = [];
  const bindings = sceneJson.bindings || {};

  const lookup = (id) => scene.getTransformNodeByName(id) || scene.getMeshByName(id) || null;

  for (const rule of bindings.rules || []) {
    if (rule.enabled === false) continue;
    const targetId = rule.target && rule.target.node;
    // v1.8：Bindings 组件禁用 → 规则不生效
    if (!targetComponentEnabled(sceneJson, targetId, 'bindings')) continue;
    const target = targetId ? lookup(targetId) : null;
    if (!target) {
      console.warn('[binding] 目标节点不存在，跳过规则:', rule.id, '->', targetId);
      continue;
    }
    resolved.push({
      id: rule.id,
      ...normalizeBindingSource(rule.source),
      type: rule.type,
      params: rule.params || {},
      path: rule.target.path || null,
      target,
    });
  }

  for (const rule of bindings.batchRules || []) {
    if (rule.enabled === false) continue;
    const pattern = rule.match && rule.match.entityPattern;
    const key = rule.match && rule.match.key;
    if (!pattern || !key) continue;
    for (const { entity, nodeId } of entityRoots) {
      if (!matchPattern(pattern, entity)) continue;
      // v1.8：批量规则的实体根节点禁用 Bindings → 跳过该节点展开
      if (!nodeComponentEnabled(sceneJson, nodeId, 'bindings')) continue;
      const targetId = (rule.target.nodeTemplate || '')
        .replaceAll('{root}', nodeId)
        .replaceAll('{entity}', entity);
      const target = lookup(targetId);
      if (!target) {
        console.warn('[binding] 批量规则目标不存在:', rule.id, '->', targetId);
        continue;
      }
      resolved.push({
        id: `${rule.id}:${entity}`,
        entity,
        key,
        type: rule.type,
        params: rule.params || {},
        path: null,
        target,
      });
    }
  }

  return resolved;
}

export class BindingEngine {
  constructor(scene, rules, options = {}) {
    this.scene = scene;
    this.rules = rules;
    this.runtime = new Map();
    this.onEntityData = options.onEntityData || null;
    this._resolveMaterials();
    this.entityMap = new Map();
    const names = options.entityNames || rules.map((r) => r.entity);
    for (const name of names) this.entityMap.set(String(name).toLowerCase(), name);
  }

  _resolveMaterials() {
    for (const rec of this.rules) {
      const meshes = nodeMeshes(rec.target);
      if (rec.type === 'heat' || rec.type === 'color') {
        rec.mats = cloneMaterials(meshes, `${rec.id}_color`, this.scene);
      } else if (rec.type === 'blink') {
        rec.mats = cloneMaterials(
          meshes,
          `${rec.id}_blink`,
          this.scene,
          (name) => new StandardMaterial(name + '_fallback', this.scene)
        );
      } else if (rec.type === 'property' && String(rec.params.path || rec.path || '').startsWith('material.')) {
        rec.mats = cloneMaterials(meshes, `${rec.id}_prop`, this.scene);
      }
    }
  }

  normalizeName(name) {
    const lower = String(name || '').trim().toLowerCase();
    return this.entityMap.get(lower) || null;
  }

  ingest(entities) {
    const now = Date.now();
    let matched = 0;
    for (const [rawName, values] of Object.entries(entities || {})) {
      const entity = this.normalizeName(rawName);
      if (!entity) continue;
      matched++;
      const rt = this.runtime.get(entity) || { values: {} };
      Object.assign(rt.values, values || {});
      rt.ts = now;
      this.runtime.set(entity, rt);
      if (this.onEntityData) this.onEntityData(entity, rt.values, rt.ts);
    }
    return matched;
  }

  getValues(entity) {
    const rt = this.runtime.get(entity);
    return rt ? { ...rt.values } : {};
  }

  // 全实体最新值快照（脚本沙箱只读上下文用）
  allValues() {
    const out = {};
    for (const [entity, rt] of this.runtime) out[entity] = { ...rt.values };
    return out;
  }

  update(dtMs, nowMs) {
    const dt = dtMs / 1000;
    for (const rec of this.rules) {
      const rt = this.runtime.get(rec.entity);
      if (!rt) continue;
      const v = rt.values[rec.key];
      if (v === undefined) continue;
      const p = rec.params;

      switch (rec.type) {
        case 'spin': {
          const rpm = Number(v) || 0;
          const factor = p.factor ?? 0.02;
          const axis = p.axis || 'y';
          rec.target.rotation[axis] += (rpm / 60) * Math.PI * 2 * factor * dt;
          break;
        }
        case 'heat': {
          const min = p.min ?? 20;
          const max = p.max ?? 100;
          const t = clamp((Number(v) - min) / (max - min || 1), 0, 1);
          const cold = Color3.FromHexString(p.cold || DEFAULT_COLD);
          const hot = Color3.FromHexString(p.hot || DEFAULT_HOT);
          const target = Color3.Lerp(cold, hot, t).scale(0.12 + 0.6 * t);
          for (const mat of rec.mats || []) {
            mat.emissiveColor = Color3.Lerp(mat.emissiveColor, target, 0.08);
          }
          break;
        }
        case 'flow': {
          const from = p.from ?? 0;
          const to = p.to ?? 100;
          const min = p.min ?? 0.2;
          const max = p.max ?? 1.2;
          const t = clamp((Number(v) - from) / ((to - from) || 1), 0, 1);
          const speed = min + (max - min) * t;
          const targets = [rec.target, ...(rec.target.getChildMeshes ? rec.target.getChildMeshes() : [])];
          for (const t of targets) {
            if (!t.metadata) t.metadata = {};
            t.metadata.flowSpeed = speed;
          }
          break;
        }
        case 'blink': {
          const alarming = toBool(v);
          const red = Color3.FromHexString(p.color || DEFAULT_ALARM);
          for (const mat of rec.mats || []) {
            if (alarming) {
              const pulse = 0.25 + 0.75 * Math.abs(Math.sin(nowMs * 0.008));
              mat.emissiveColor = red.scale(0.25 + 0.9 * pulse);
            } else {
              mat.emissiveColor = red.scale(0.10);
            }
          }
          break;
        }
        case 'level': {
          const pct = clamp((Number(v) ?? 0) / 100, 0.02, 1);
          const H = p.height ?? 4.0;
          const baseY = p.baseY ?? 0;
          rec.target.scaling.y = pct;
          rec.target.position.y = baseY + (H * pct) / 2;
          break;
        }
        case 'property': {
          const path = p.path || rec.path;
          if (!path) break;
          const min = p.min ?? 0;
          const max = p.max ?? 100;
          const from = p.from ?? 0;
          const to = p.to ?? 1;
          const t = clamp((Number(v) - min) / (max - min || 1), 0, 1);
          const out = from + (to - from) * t;
          if (path.startsWith('material.')) {
            const channel = path.slice('material.'.length);
            for (const mat of rec.mats || []) {
              if (typeof mat[channel] === 'number') mat[channel] = out;
            }
          } else {
            const [group, axis] = path.split('.');
            if (axis && rec.target[group] && typeof rec.target[group][axis] === 'number') {
              rec.target[group][axis] = out;
            }
          }
          break;
        }
        case 'color': {
          const min = p.min ?? 0;
          const max = p.max ?? 100;
          const stops = (p.stops || [
            { at: 0, color: DEFAULT_COLD },
            { at: 1, color: DEFAULT_HOT },
          ]).slice().sort((a, b) => a.at - b.at);
          const t = clamp((Number(v) - min) / (max - min || 1), 0, 1);
          let color = Color3.FromHexString(stops[0].color);
          for (let i = 1; i < stops.length; i++) {
            if (t <= stops[i].at || i === stops.length - 1) {
              const prev = stops[i - 1];
              const span = (stops[i].at - prev.at) || 1;
              const k = clamp((t - prev.at) / span, 0, 1);
              color = Color3.Lerp(Color3.FromHexString(prev.color), Color3.FromHexString(stops[i].color), k);
              break;
            }
          }
          const useDiffuse = p.channel === 'diffuse';
          for (const mat of rec.mats || []) {
            // PBR 的基础色通道是 albedoColor；其余材质继续使用 diffuseColor
            const channel = useDiffuse && mat instanceof PBRMaterial ? 'albedoColor' : useDiffuse ? 'diffuseColor' : 'emissiveColor';
            if (mat[channel]) mat[channel] = Color3.Lerp(mat[channel], color, 0.15);
          }
          break;
        }
        default:
          break;
      }
    }
  }
}
