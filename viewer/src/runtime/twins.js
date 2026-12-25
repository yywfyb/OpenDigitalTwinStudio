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

// 运动学（P3-M1 扩展）：固定步长半隐式欧拉（a = axis·(drive+offset)·scale − damping·v；v 限幅 maxSpeed；p 限幅 bounds）
// 派生数值（写入 twin 值 / 设备实体增强值，可供绑定与表达式引用）：posX/posY/posZ、velX/velY/velZ、speed、yaw、accelX/accelY/accelZ
export const TWIN_KINEMATICS_KEYS = ['posX', 'posY', 'posZ', 'velX', 'velY', 'velZ', 'speed', 'yaw', 'accelX', 'accelY', 'accelZ'];
export const TWIN_KINEMATICS_DEFAULTS = { damping: 0.2, maxSpeed: 50, accelScale: 0, yawRateScale: 1, syncNode: true };
function round6k(v) { return Math.round(v * 1e6) / 1e6; }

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

  if (type.kinematics !== undefined && type.kinematics !== null) {
    const k = type.kinematics;
    const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
    const vec3Ok = (v) => Array.isArray(v) && v.length === 3 && v.every(isNum);
    if (typeof k !== 'object' || Array.isArray(k)) {
      push('/kinematics', 'kinematics 必须是对象');
    } else {
      if (k.enabled !== undefined && typeof k.enabled !== 'boolean') push('/kinematics/enabled', 'enabled 必须是布尔值');
      if (k.syncNode !== undefined && typeof k.syncNode !== 'boolean') push('/kinematics/syncNode', 'syncNode 必须是布尔值');
      if (k.initial !== undefined) {
        if (!k.initial || typeof k.initial !== 'object' || Array.isArray(k.initial)) push('/kinematics/initial', 'initial 必须是对象');
        else {
          if (k.initial.position !== undefined && !vec3Ok(k.initial.position)) push('/kinematics/initial/position', 'position 必须是 [x, y, z] 数字数组');
          if (k.initial.velocity !== undefined && !vec3Ok(k.initial.velocity)) push('/kinematics/initial/velocity', 'velocity 必须是 [vx, vy, vz] 数字数组');
          for (const f of ['yaw', 'yawRate']) {
            if (k.initial[f] !== undefined && !isNum(k.initial[f])) push(`/kinematics/initial/${f}`, `${f} 必须是数字`);
          }
        }
      }
      if (k.accel !== undefined) {
        if (!k.accel || typeof k.accel !== 'object' || Array.isArray(k.accel)) push('/kinematics/accel', 'accel 必须是对象');
        else {
          if (k.accel.attr !== undefined && !known.has(k.accel.attr)) push('/kinematics/accel/attr', `加速度驱动属性不存在：${k.accel.attr || '（空）'}`);
          if (k.accel.axis !== undefined && !vec3Ok(k.accel.axis)) push('/kinematics/accel/axis', 'axis 必须是 [x, y, z] 数字数组');
          if (k.accel.axis !== undefined && vec3Ok(k.accel.axis) && k.accel.axis.every((n) => n === 0)) push('/kinematics/accel/axis', 'axis 不能为零向量');
          for (const f of ['scale', 'offset']) {
            if (k.accel[f] !== undefined && !isNum(k.accel[f])) push(`/kinematics/accel/${f}`, `${f} 必须是数字`);
          }
        }
      }
      if (k.yawRate !== undefined) {
        if (!k.yawRate || typeof k.yawRate !== 'object' || Array.isArray(k.yawRate)) push('/kinematics/yawRate', 'yawRate 必须是对象');
        else {
          if (k.yawRate.attr !== undefined && !known.has(k.yawRate.attr)) push('/kinematics/yawRate/attr', `偏航角速度驱动属性不存在：${k.yawRate.attr || '（空）'}`);
          if (k.yawRate.scale !== undefined && !isNum(k.yawRate.scale)) push('/kinematics/yawRate/scale', 'scale 必须是数字');
        }
      }
      for (const f of ['damping', 'maxSpeed']) {
        if (k[f] !== undefined && !(isNum(k[f]) && k[f] >= 0)) push(`/kinematics/${f}`, `${f} 必须是非负数字`);
      }
      if (k.bounds !== undefined) {
        if (!k.bounds || typeof k.bounds !== 'object' || Array.isArray(k.bounds)) push('/kinematics/bounds', 'bounds 必须是对象');
        else {
          const minOk = vec3Ok(k.bounds.min);
          const maxOk = vec3Ok(k.bounds.max);
          if (!minOk) push('/kinematics/bounds/min', 'min 必须是 [x, y, z] 数字数组');
          if (!maxOk) push('/kinematics/bounds/max', 'max 必须是 [x, y, z] 数字数组');
          if (minOk && maxOk) {
            for (let i = 0; i < 3; i += 1) {
              if (!(k.bounds.max[i] > k.bounds.min[i])) { push('/kinematics/bounds', `bounds.max[${i}] 必须大于 bounds.min[${i}]`); break; }
            }
          }
        }
      }
    }
  }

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
      const kinDef = type.kinematics && typeof type.kinematics === 'object' && type.kinematics.enabled !== false
        ? type.kinematics
        : null;
      const kin = kinDef ? {
        def: kinDef,
        pos: Array.isArray(kinDef.initial && kinDef.initial.position) ? [...kinDef.initial.position] : null,
        vel: Array.isArray(kinDef.initial && kinDef.initial.velocity) ? [...kinDef.initial.velocity] : [0, 0, 0],
        yaw: Number.isFinite(kinDef.initial && kinDef.initial.yaw) ? kinDef.initial.yaw : 0,
        accel: [0, 0, 0],
        lastTs: null,
        stepped: false,
      } : null;
      const rec = {
        ...raw,
        type,
        business: [],
        values: {},
        ts: 0,
        eventState: new Map(),
        eventFiredAt: new Map(),
        kin,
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

  // 类型未显式给出 initial.position 时，以场景节点当前位置作为运动学初始位置
  adoptNodePositions(getNode) {
    for (const rec of this.instances) {
      const kin = rec.kin;
      if (!kin || kin.pos) continue;
      const node = rec.sceneNode && typeof getNode === 'function' ? getNode(rec.sceneNode) : null;
      if (node && node.position) kin.pos = [node.position.x || 0, node.position.y || 0, node.position.z || 0];
      else kin.pos = [0, 0, 0];
    }
  }

  kinematicsSnapshot() {
    const out = {};
    for (const rec of this.instances) {
      if (!rec.kin) continue;
      const kin = rec.kin;
      const pos = kin.pos || [0, 0, 0];
      out[rec.id] = {
        sceneNode: rec.sceneNode || '',
        syncNode: kin.def.syncNode !== false,
        position: [...pos],
        velocity: [...kin.vel],
        accel: [...kin.accel],
        speed: round6k(Math.hypot(kin.vel[0], kin.vel[1], kin.vel[2])),
        yaw: round6k(kin.yaw),
      };
    }
    return out;
  }

  // 单步运动学积分（半隐式欧拉；dt 夹在 [0, 2] 秒；返回写入值的派生标量）
  _stepKinematics(rec, scope, meta) {
    const kin = rec.kin;
    if (!kin) return null;
    if (!kin.pos) kin.pos = [0, 0, 0];
    const k = kin.def;
    const m = meta || {};
    const now = Number.isFinite(m.now) ? m.now : Date.now();
    let dt;
    if (Number.isFinite(m.dtSec)) dt = Math.max(0, Math.min(2, Number(m.dtSec)));
    else if (kin.lastTs === null) dt = 0;
    else dt = Math.max(0, Math.min(2, (now - kin.lastTs) / 1000));
    kin.lastTs = now;

    const damping = Number.isFinite(k.damping) ? k.damping : TWIN_KINEMATICS_DEFAULTS.damping;
    const maxSpeed = Number.isFinite(k.maxSpeed) ? k.maxSpeed : TWIN_KINEMATICS_DEFAULTS.maxSpeed;
    const accelDef = k.accel || {};
    const axis = Array.isArray(accelDef.axis) && accelDef.axis.length === 3 ? accelDef.axis : [0, 0, 0];
    const scale = Number.isFinite(accelDef.scale) ? accelDef.scale : TWIN_KINEMATICS_DEFAULTS.accelScale;
    const offset = Number.isFinite(accelDef.offset) ? accelDef.offset : 0;
    const rawAttr = accelDef.attr && scope[accelDef.attr] !== undefined ? Number(scope[accelDef.attr]) : 0;
    const drive = Number.isFinite(rawAttr) ? rawAttr : 0;
    const mag = (drive + offset) * scale;

    const a = [0, 0, 0];
    for (let i = 0; i < 3; i += 1) {
      a[i] = axis[i] * mag - damping * kin.vel[i];
      kin.vel[i] += a[i] * dt;
    }
    const sp = Math.hypot(kin.vel[0], kin.vel[1], kin.vel[2]);
    if (maxSpeed >= 0 && sp > maxSpeed && sp > 0) {
      const f = maxSpeed / sp;
      for (let i = 0; i < 3; i += 1) kin.vel[i] *= f;
    }
    for (let i = 0; i < 3; i += 1) kin.pos[i] += kin.vel[i] * dt;
    const b = k.bounds;
    if (b && Array.isArray(b.min) && Array.isArray(b.max) && b.min.length === 3 && b.max.length === 3) {
      for (let i = 0; i < 3; i += 1) {
        if (kin.pos[i] < b.min[i]) { kin.pos[i] = b.min[i]; if (kin.vel[i] < 0) kin.vel[i] = 0; }
        if (kin.pos[i] > b.max[i]) { kin.pos[i] = b.max[i]; if (kin.vel[i] > 0) kin.vel[i] = 0; }
      }
    }
    const yawDef = k.yawRate || {};
    const yawScale = Number.isFinite(yawDef.scale) ? yawDef.scale : TWIN_KINEMATICS_DEFAULTS.yawRateScale;
    let yr = 0;
    if (yawDef.attr && scope[yawDef.attr] !== undefined && Number.isFinite(Number(scope[yawDef.attr]))) yr = Number(scope[yawDef.attr]) * yawScale;
    else if (Number.isFinite(k.initial && k.initial.yawRate)) yr = k.initial.yawRate;
    kin.yaw += yr * dt;
    if (kin.yaw > 180) kin.yaw -= 360;
    if (kin.yaw < -180) kin.yaw += 360;
    kin.accel = a;
    return {
      posX: round6k(kin.pos[0]), posY: round6k(kin.pos[1]), posZ: round6k(kin.pos[2]),
      velX: round6k(kin.vel[0]), velY: round6k(kin.vel[1]), velZ: round6k(kin.vel[2]),
      speed: round6k(Math.hypot(kin.vel[0], kin.vel[1], kin.vel[2])),
      yaw: round6k(kin.yaw),
      accelX: round6k(a[0]), accelY: round6k(a[1]), accelZ: round6k(a[2]),
    };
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

  // 输入：{ [entityName]: {key:value} }；meta 可选 { now, dtSec }（便于测试注入时间）
  // 输出：增强副本（含业务属性 + 运动学派生 + twin: 伪实体）
  ingest(entities, meta) {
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

      // 运动学仅对场景引用（activeIds）的实例求解，避免影响未启用的既有场景
      const kinActive = rec.kin && (!this.activeIds || this.activeIds.has(rec.id));
      const kinValues = kinActive ? this._stepKinematics(rec, scope, meta) : null;
      if (kinValues) rec.kin.stepped = true;
      const merged = { ...srcValues };
      for (const b of rec.business) {
        if (scope[b.def.key] !== undefined) merged[b.def.key] = scope[b.def.key];
      }
      if (kinValues) Object.assign(merged, kinValues);
      out[srcKey] = merged;

      const twinValues = { ...scope, ...(kinValues || {}) };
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
