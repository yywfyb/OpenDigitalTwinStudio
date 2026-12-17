// 孪生体语义层（P3-M1）：类型模型校验 + Runtime 计算引擎。
// 纯 JS（无 Babylon / DOM 依赖），Studio（保存前校验）与 Runtime（实时求值）共用。
//
// 模型分层：
//   常数属性 constant —— 类型固有信息（型号、额定参数），可被实例 constantOverrides 覆盖；
//   感知属性 sensed   —— 映射 ThingsBoard 遥测 key（telemetryKey 默认同名），只读；
//   业务属性 business —— 本地表达式派生（安全表达式，白名单函数，无副作用）。
// 事件 events 在感知/业务属性上做阈值判断（上升沿 + cooldown 冷却）；
// 行为 behaviors 当前为模型定义（控制/通知/脚本三类），执行接入留待 P3-M2 编排。
import { compileExpression, exprIdentifiers } from './twinExpr.js';

export const TWIN_SCHEMA_VERSION = 1;

export const TWIN_ATTR_GROUPS = [
  { id: 'constant', label: '常数属性', hint: '型号 / 额定参数等固有信息，可被实例覆盖' },
  { id: 'sensed', label: '感知属性', hint: '映射 ThingsBoard 遥测 key（telemetryKey 默认同名）' },
  { id: 'business', label: '业务属性', hint: '本地表达式派生（白名单函数、无副作用）' },
];

export const TWIN_DATA_TYPES = ['number', 'string', 'boolean'];
export const TWIN_EVENT_OPS = ['gt', 'gte', 'lt', 'lte', 'eq', 'ne'];
export const TWIN_EVENT_OPS_LABEL = {
  gt: '> 大于',
  gte: '≥ 大于等于',
  lt: '< 小于',
  lte: '≤ 小于等于',
  eq: '= 等于',
  ne: '≠ 不等于',
};
export const TWIN_EVENT_LEVELS = ['info', 'warning', 'error'];
export const TWIN_BEHAVIOR_TYPES = ['control', 'notify', 'script'];

export const TWIN_ID_RE = /^[a-z][a-z0-9-]{1,63}$/;
export const TWIN_INSTANCE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const TWIN_ATTR_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;

export function cloneJson(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

export function normalizeTwinType(input = {}) {
  const t = cloneJson(input) || {};
  t.schemaVersion = TWIN_SCHEMA_VERSION;
  t.version = Number.isFinite(Number(t.version)) && Number(t.version) > 0 ? Number(t.version) : 1;
  t.id = typeof t.id === 'string' ? t.id : '';
  t.name = typeof t.name === 'string' ? t.name : '';
  t.description = typeof t.description === 'string' ? t.description : '';
  const attrs = t.attributes && typeof t.attributes === 'object' ? t.attributes : {};
  t.attributes = {};
  for (const g of TWIN_ATTR_GROUPS) {
    t.attributes[g.id] = Array.isArray(attrs[g.id]) ? attrs[g.id].filter((a) => a && typeof a === 'object') : [];
  }
  t.events = Array.isArray(t.events) ? t.events : [];
  t.behaviors = Array.isArray(t.behaviors) ? t.behaviors : [];
  return t;
}

export function normalizeTwinInstance(input = {}) {
  const i = cloneJson(input) || {};
  i.schemaVersion = TWIN_SCHEMA_VERSION;
  i.id = typeof i.id === 'string' ? i.id : '';
  i.name = typeof i.name === 'string' ? i.name : '';
  i.typeId = typeof i.typeId === 'string' ? i.typeId : '';
  i.deviceName = typeof i.deviceName === 'string' ? i.deviceName : '';
  i.sceneNode = typeof i.sceneNode === 'string' ? i.sceneNode : '';
  i.enabled = i.enabled !== false;
  i.constantOverrides =
    i.constantOverrides && typeof i.constantOverrides === 'object' && !Array.isArray(i.constantOverrides)
      ? i.constantOverrides
      : {};
  if (typeof i.createdAt !== 'string' || !i.createdAt) i.createdAt = new Date().toISOString();
  return i;
}

export function allTwinAttrs(type) {
  const out = [];
  for (const g of TWIN_ATTR_GROUPS) {
    for (const a of (type && type.attributes && type.attributes[g.id]) || []) {
      if (a && a.key) out.push({ ...a, group: g.id });
    }
  }
  return out;
}

export function twinAttrMap(type) {
  const map = new Map();
  for (const a of allTwinAttrs(type)) map.set(a.key, a);
  return map;
}

// 业务属性的实际依赖：显式 deps（若填写）与表达式变量中属于模型属性的部分
export function businessDeps(type, attr) {
  const known = twinAttrMap(type);
  let deps = Array.isArray(attr && attr.deps) ? attr.deps.filter((d) => known.has(d)) : null;
  if (!deps || !deps.length) {
    try {
      deps = exprIdentifiers(attr.expr || '').filter((id) => known.has(id));
    } catch {
      deps = [];
    }
  }
  return [...new Set(deps)];
}

function isPrimitive(v) {
  return typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean';
}

// Studio 保存前 / API 侧语义校验（结构与类型仍由 Ajv schema 把守）
export function validateTwinType(type) {
  const errors = [];
  const push = (path, message) => {
    if (errors.length < 60) errors.push({ path, message });
  };
  if (!type || typeof type !== 'object' || Array.isArray(type)) {
    return [{ path: '/', message: '孪生体类型必须是对象' }];
  }
  if (type.schemaVersion !== TWIN_SCHEMA_VERSION) push('/schemaVersion', `schemaVersion 必须为 ${TWIN_SCHEMA_VERSION}`);
  if (!TWIN_ID_RE.test(String(type.id || ''))) {
    push('/id', 'id 需以小写字母开头，可含小写字母/数字/短横线（2~64 字符）');
  }
  if (!String(type.name || '').trim()) push('/name', '名称不能为空');

  const attrs = type.attributes && typeof type.attributes === 'object' ? type.attributes : {};
  const seen = new Set();
  for (const g of TWIN_ATTR_GROUPS) {
    const list = Array.isArray(attrs[g.id]) ? attrs[g.id] : [];
    list.forEach((a, i) => {
      const base = `/attributes/${g.id}/${i}`;
      if (!a || typeof a !== 'object') {
        push(base, '属性必须是对象');
        return;
      }
      if (!TWIN_ATTR_KEY_RE.test(String(a.key || ''))) {
        push(`${base}/key`, 'key 需为合法标识符（字母/下划线开头，≤40 字符）');
      } else if (seen.has(a.key)) {
        push(`${base}/key`, `属性 key 重复：${a.key}`);
      } else {
        seen.add(a.key);
      }
      if (!String(a.name || '').trim()) push(`${base}/name`, '属性名称不能为空');
      if (!TWIN_DATA_TYPES.includes(a.dataType)) push(`${base}/dataType`, `dataType 仅支持 ${TWIN_DATA_TYPES.join(' / ')}`);
      if (g.id === 'constant') {
        if (!('value' in a)) {
          push(`${base}/value`, '常数属性必须填写 value');
        } else if (a.dataType && isPrimitive(a.value)) {
          const actual = typeof a.value;
          if (actual !== a.dataType) push(`${base}/value`, `value 类型应为 ${a.dataType}`);
        } else if (!isPrimitive(a.value)) {
          push(`${base}/value`, 'value 仅支持数字 / 字符串 / 布尔');
        }
      }
      if (g.id === 'sensed' && a.telemetryKey && !TWIN_ATTR_KEY_RE.test(String(a.telemetryKey))) {
        push(`${base}/telemetryKey`, 'telemetryKey 需为合法标识符');
      }
      if (g.id === 'business') {
        if (!String(a.expr || '').trim()) {
          push(`${base}/expr`, '业务属性必须填写表达式 expr');
        } else {
          try {
            compileExpression(a.expr);
          } catch (e) {
            push(`${base}/expr`, `表达式无效：${e.message}`);
          }
        }
        if (a.deps !== undefined && (!Array.isArray(a.deps) || a.deps.some((d) => typeof d !== 'string'))) {
          push(`${base}/deps`, 'deps 必须是字符串数组');
        }
      }
    });
  }

  // 业务属性：变量必须来自模型属性；检测依赖环
  const known = new Set(seen);
  const bizDeps = new Map();
  const bizList = Array.isArray(attrs.business) ? attrs.business : [];
  bizList.forEach((a, i) => {
    if (!a || !a.key) return;
    const base = `/attributes/business/${i}`;
    let ids = [];
    try {
      ids = exprIdentifiers(a.expr || '');
    } catch {
      return;
    }
    for (const id of ids) {
      if (!known.has(id)) push(`${base}/expr`, `表达式引用了未知变量「${id}」（需为已有属性 key）`);
    }
    if (Array.isArray(a.deps)) {
      for (const d of a.deps) {
        if (!known.has(d)) push(`${base}/deps`, `依赖不存在：${d}`);
      }
    }
    bizDeps.set(a.key, (Array.isArray(a.deps) && a.deps.length ? a.deps : ids).filter((d) => known.has(d)));
  });
  const bizKeys = new Set(bizList.map((a) => a && a.key).filter(Boolean));
  const mark = new Map();
  function visit(key, trail) {
    if (!bizKeys.has(key)) return;
    const state = mark.get(key) || 0;
    if (state === 1) {
      push('/attributes/business', `业务属性存在循环依赖：${[...trail, key].join(' → ')}`);
      return;
    }
    if (state === 2) return;
    mark.set(key, 1);
    for (const dep of bizDeps.get(key) || []) visit(dep, [...trail, key]);
    mark.set(key, 2);
  }
  for (const key of bizKeys) visit(key, []);

  const events = Array.isArray(type.events) ? type.events : [];
  const eventIds = new Set();
  events.forEach((e, i) => {
    const base = `/events/${i}`;
    if (!e || typeof e !== 'object') return push(base, '事件必须是对象');
    if (!TWIN_ATTR_KEY_RE.test(String(e.id || '').replace(/-/g, '_'))) push(`${base}/id`, '事件 id 不合法');
    if (eventIds.has(e.id)) push(`${base}/id`, `事件 id 重复：${e.id}`);
    eventIds.add(e.id);
    if (!String(e.name || '').trim()) push(`${base}/name`, '事件名称不能为空');
    if (!known.has(e.attr)) push(`${base}/attr`, `事件监听的属性不存在：${e.attr || '（空）'}`);
    if (!TWIN_EVENT_OPS.includes(e.op)) push(`${base}/op`, `op 仅支持 ${TWIN_EVENT_OPS.join(' / ')}`);
    if (!('threshold' in (e || {}))) push(`${base}/threshold`, '事件阈值不能为空');
    if (!TWIN_EVENT_LEVELS.includes(e.level || 'warning')) push(`${base}/level`, 'level 仅支持 info / warning / error');
  });

  const behaviors = Array.isArray(type.behaviors) ? type.behaviors : [];
  const behaviorIds = new Set();
  behaviors.forEach((b, i) => {
    const base = `/behaviors/${i}`;
    if (!b || typeof b !== 'object') return push(base, '行为必须是对象');
    if (!String(b.id || '').trim()) push(`${base}/id`, '行为 id 不能为空');
    if (behaviorIds.has(b.id)) push(`${base}/id`, `行为 id 重复：${b.id}`);
    behaviorIds.add(b.id);
    if (!String(b.name || '').trim()) push(`${base}/name`, '行为名称不能为空');
    if (!TWIN_BEHAVIOR_TYPES.includes(b.type)) push(`${base}/type`, `type 仅支持 ${TWIN_BEHAVIOR_TYPES.join(' / ')}`);
  });

  return errors;
}

export function validateTwinInstance(instance, type) {
  const errors = [];
  const push = (path, message) => errors.push({ path, message });
  if (!instance || typeof instance !== 'object' || Array.isArray(instance)) {
    return [{ path: '/', message: '孪生体实例必须是对象' }];
  }
  if (instance.schemaVersion !== TWIN_SCHEMA_VERSION) push('/schemaVersion', `schemaVersion 必须为 ${TWIN_SCHEMA_VERSION}`);
  if (!TWIN_INSTANCE_ID_RE.test(String(instance.id || ''))) {
    push('/id', '实例 id 仅允许字母/数字开头，可含 ._-（≤64 字符）');
  }
  if (!String(instance.name || '').trim()) push('/name', '实例名称不能为空');
  if (!String(instance.deviceName || '').trim()) push('/deviceName', '必须绑定 ThingsBoard 设备名');
  if (type) {
    const constants = new Map(
      ((type.attributes && type.attributes.constant) || []).filter((a) => a && a.key).map((a) => [a.key, a])
    );
    const overrides = instance.constantOverrides || {};
    for (const [key, value] of Object.entries(overrides)) {
      if (!constants.has(key)) {
        push(`/constantOverrides/${key}`, `类型中不存在常数属性：${key}`);
        continue;
      }
      const def = constants.get(key);
      if (isPrimitive(value) && def.dataType && typeof value !== def.dataType) {
        push(`/constantOverrides/${key}`, `覆盖值类型应为 ${def.dataType}`);
      }
      if (!isPrimitive(value)) push(`/constantOverrides/${key}`, '覆盖值仅支持数字 / 字符串 / 布尔');
    }
  }
  return errors;
}

function compareValue(value, op, threshold) {
  switch (op) {
    case 'gt': return Number(value) > Number(threshold);
    case 'gte': return Number(value) >= Number(threshold);
    case 'lt': return Number(value) < Number(threshold);
    case 'lte': return Number(value) <= Number(threshold);
    case 'eq': return String(value) === String(threshold);
    case 'ne': return String(value) !== String(threshold);
    default: return false;
  }
}

function fmtEventValue(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return String(Math.round(v * 10) / 10);
  return String(v);
}

// Runtime 引擎：吃遥测 → 计算业务属性 → 产出“增强后的实体值” + twin: 伪实体
export class TwinEngine {
  constructor(bundle, options = {}) {
    this.onEvent = options.onEvent || null;
    this.types = new Map();
    for (const t of (bundle && bundle.types) || []) {
      if (t && t.id) this.types.set(t.id, t);
    }
    this.instances = [];
    for (const raw of (bundle && bundle.instances) || []) {
      if (!raw || !raw.id || raw.enabled === false) continue;
      const type = this.types.get(raw.typeId);
      if (!type) {
        console.warn('[twin] 实例类型不存在，跳过:', raw.id, '->', raw.typeId);
        continue;
      }
      const rec = {
        ...raw,
        type,
        business: [],
        values: {},
        ts: 0,
        eventState: new Map(),
        eventFiredAt: new Map(),
      };
      for (const attr of (type.attributes && type.attributes.business) || []) {
        try {
          rec.business.push({
            def: attr,
            run: compileExpression(attr.expr),
            deps: businessDeps(type, attr),
          });
        } catch (e) {
          console.warn('[twin] 业务属性表达式无效，跳过:', raw.id, attr.key, e.message);
        }
      }
      this.instances.push(rec);
    }
    this.byDevice = new Map();
    for (const rec of this.instances) {
      this.byDevice.set(String(rec.deviceName || '').toLowerCase(), rec);
    }
    // 事件仅在场景引用该孪生体实例时触发（避免对既有场景产生额外提示）
    this.activeIds = null;
  }

  get typeCount() { return this.types.size; }
  get instanceCount() { return this.instances.length; }

  setActiveIds(ids) {
    this.activeIds = ids instanceof Set ? ids : new Set(ids || []);
  }

  entityAliases() {
    const out = [];
    for (const rec of this.instances) {
      out.push(`twin:${rec.id}`);
      out.push(`twin://${rec.id}`);
    }
    return out;
  }

  getInstance(id) {
    return this.instances.find((r) => r.id === id) || null;
  }

  getValues(id) {
    const rec = this.instances.find((r) => r.id === id);
    return rec && rec.ts ? { ...rec.values } : null;
  }

  valuesSnapshot() {
    const out = {};
    for (const rec of this.instances) {
      if (rec.ts) out[rec.id] = { ...rec.values };
    }
    return out;
  }

  // 输入：{ [entityName]: {key:value} }；输出：增强副本（含业务属性 + twin: 伪实体）
  ingest(entities) {
    const source = entities || {};
    const out = { ...source };
    const lower = new Map();
    for (const key of Object.keys(source)) lower.set(key.toLowerCase(), key);

    for (const rec of this.instances) {
      const srcKey = lower.get(String(rec.deviceName || '').toLowerCase());
      if (!srcKey) continue;
      const srcValues = out[srcKey] || {};
      const scope = {};

      const typeAttrs = rec.type.attributes || {};
      for (const c of typeAttrs.constant || []) {
        if (!c || !c.key) continue;
        scope[c.key] = Object.prototype.hasOwnProperty.call(rec.constantOverrides || {}, c.key)
          ? rec.constantOverrides[c.key]
          : c.value;
      }
      for (const s of typeAttrs.sensed || []) {
        if (!s || !s.key) continue;
        const tk = s.telemetryKey || s.key;
        if (srcValues[tk] !== undefined) scope[s.key] = srcValues[tk];
      }

      let pending = rec.business.slice();
      for (let pass = 0; pass <= pending.length; pass++) {
        if (!pending.length) break;
        const remain = [];
        let progressed = false;
        for (const b of pending) {
          const ready = b.deps.every((d) => scope[d] !== undefined);
          if (!ready) {
            remain.push(b);
            continue;
          }
          try {
            scope[b.def.key] = b.run(scope);
            progressed = true;
          } catch (e) {
            console.warn('[twin] 业务属性求值失败:', rec.id, b.def.key, e.message);
            remain.push(b);
          }
        }
        pending = remain;
        if (!progressed) break;
      }

      const merged = { ...srcValues };
      for (const b of rec.business) {
        if (scope[b.def.key] !== undefined) merged[b.def.key] = scope[b.def.key];
      }
      out[srcKey] = merged;

      const twinValues = { ...scope };
      out[`twin:${rec.id}`] = twinValues;
      out[`twin://${rec.id}`] = twinValues;
      rec.values = twinValues;
      rec.ts = Date.now();

      this._evalEvents(rec, scope);
    }
    return out;
  }

  _evalEvents(rec, scope) {
    if (this.activeIds && !this.activeIds.has(rec.id)) return;
    for (const ev of rec.type.events || []) {
      if (!ev || !ev.attr) continue;
      const value = scope[ev.attr];
      if (value === undefined) continue;
      const active = compareValue(value, ev.op, ev.threshold);
      const prev = rec.eventState.get(ev.id) || false;
      rec.eventState.set(ev.id, active);
      if (!active || prev) continue;
      const now = Date.now();
      const last = rec.eventFiredAt.get(ev.id) || 0;
      if (now - last < (Number(ev.cooldownMs) || 0)) continue;
      rec.eventFiredAt.set(ev.id, now);
      const message = String(ev.message || '孪生体 {name} {attr}={value}（阈值 {threshold}）')
        .replaceAll('{name}', rec.name || rec.deviceName || rec.id)
        .replaceAll('{device}', rec.deviceName || '')
        .replaceAll('{type}', rec.type.name || rec.typeId)
        .replaceAll('{attr}', ev.attr)
        .replaceAll('{value}', fmtEventValue(value))
        .replaceAll('{threshold}', String(ev.threshold));
      if (this.onEvent) {
        this.onEvent({
          instanceId: rec.id,
          typeId: rec.typeId,
          event: ev,
          value,
          message,
          ts: now,
        });
      }
    }
  }
}
