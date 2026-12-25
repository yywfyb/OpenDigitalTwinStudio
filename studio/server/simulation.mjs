// M5 仿真（服务端模块，零第三方依赖）
// - What-if 推演：读取 gov_* 当前值 + 近期斜率（只读 TB）→ 内置轻量一阶惯性模型（thermal 温度 / speed 转速 / pressure 压力液位）；
//   基线与场景从同一当前值出发，按参数 / 阈值 / 设备状态（drive / driveDelta / driveScale / state=off）推演 N 步，
//   输出逐点曲线、数值对比（终值 / Δ / Δ% / 最大偏差 / 越限）与预警事件
// - 离线回放：按时间窗口只读拉取历史 gov_* 序列（超上限均匀抽稀），附带 governance registry（只读）中的场景/节点映射，供 Studio 回放驱动 3D
// - 外接仿真适配接口：provider 抽象（builtin / http）；http 适配器按 dt-simulation-adapter/v1 契约 POST 到回环地址
//   （FMU 可经 FMPy 等 HTTP 网关封装后接入），校验响应长度与初值，超时/错误统一 502 PROVIDER_ERROR
// - 事件钩子：推演产生 sim.alert / sim.run.completed 事件 → 匹配钩子 → notify（data/simulation/notifications.json）/ webhook（仅回环地址）
// - 边界：只读 TB 遥测与 data/governance/registry.json；不回写 TB、不改 data/governance / data/analysis；仿真产物只写入 data/simulation/
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createTbClient } from './governance.mjs';

export const SIMULATION_SCHEMA_VERSION = 1;
const DEFAULT_TENANT = 'default';
const MAX_RUNS = 30;
const MAX_NOTIFICATIONS = 200;
const MAX_SCENARIOS = 50;
const MAX_TARGETS = 4;
const MAX_STEPS = 240;
const MAX_MESSAGE_LEN = 500;
const WEBHOOK_TIMEOUT_MS = 3000;
const ADAPTER_TIMEOUT_DEFAULT_MS = 3000;
const LOOKBACK_MAX_MS = 600000;
const WINDOW_MAX_MS = 7 * 24 * 3600 * 1000;

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
// 推演 / 回放只消费治理后测点（gov_ 前缀），保证「基于 gov_* 现状」
const GOV_KEY_RE = /^gov_[a-z0-9_]{1,48}$/;
const DEVICE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const LEVELS = ['info', 'warning', 'critical'];
const EVENT_TYPES = ['sim.alert', 'sim.run.completed'];
const ACTION_TYPES = ['notify', 'webhook'];
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost']);
const MODEL_KINDS = ['thermal', 'speed', 'pressure', 'secondOrder', 'fopdt', 'pid'];

// 内置轻量模型默认参数
// - 一阶惯性（thermal / speed / pressure）：y' = y + dt/τ · (bias + gain·drive − y)
// - 二阶惯性（secondOrder）：τ²y'' + 2ζτy' + (y − target) = 0（可振荡/超调，半隐式欧拉 8 子步）
// - 一阶纯滞后（fopdt）：一阶惯性 + 纯传输滞后 delayMs（驱动变化 delayMs 后才作用于输出）
// - 闭环 PID（pid）：设定值 sp = bias + gain·drive；PID 输出执行量 u∈[0,100] 驱动一阶执行器
// 所有模型输出均夹在 [min, max]
export const MODEL_DEFAULTS = {
  thermal: { tau: 120, gain: 0.6, bias: 24, min: -20, max: 150, unit: '°C' },
  speed: { tau: 10, gain: 20, bias: 0, min: 0, max: 3000, unit: 'rpm' },
  pressure: { tau: 60, gain: 1, bias: 0, min: 0, max: 150, unit: 'kPa' },
  secondOrder: { tau: 30, zeta: 0.4, gain: 1, bias: 0, min: 0, max: 100, unit: '' },
  fopdt: { tau: 30, delayMs: 10000, gain: 1, bias: 0, min: 0, max: 100, unit: '' },
  pid: { tau: 10, kp: 1.5, ki: 0.1, kd: 0.2, gain: 1, bias: 0, min: 0, max: 100, unit: '' },
};
const MODEL_DESC = {
  thermal: '一阶热平衡：目标温度 = ambient(bias) + gain × 驱动(%)，按时间常数 tau 趋近',
  speed: '一阶转速惯性：目标转速 = bias + gain × 驱动(%)，按时间常数 tau 趋近',
  pressure: '一阶压力/液位积放：目标 = bias + gain × 驱动(%)，按时间常数 tau 趋近',
  secondOrder: '二阶惯性：τ²y\'\' + 2ζτy\' + (y − target) = 0，可产生超调/振荡（zeta 为阻尼比，<1 欠阻尼）',
  fopdt: '一阶纯滞后：输出在驱动变化 delayMs 毫秒后才开始按 tau 趋近目标（纯传输延迟）',
  pid: '闭环 PID：设定值 sp = bias + gain × 驱动(%)，控制器 kp/ki/kd 输出执行量 u∈[0,100] 经一阶执行器（tau）驱动被控对象',
};
export const MODEL_INFO = MODEL_KINDS.map((kind) => {
  const defaults = {};
  for (const [k, v] of Object.entries(MODEL_DEFAULTS[kind])) if (k !== 'unit') defaults[k] = v;
  return { kind, unit: MODEL_DEFAULTS[kind].unit, defaults, description: MODEL_DESC[kind] || '' };
});

export const DEFAULT_SIM_DEFAULTS = {
  dtMs: 2000,
  steps: 30,
  provider: 'builtin',
  lookbackMs: 60000,
  fetchWindowMs: 900000,
  replayWindowMs: 900000,
  replayMaxPoints: 2000,
};

export const DEFAULT_SIM_PROVIDERS = [
  { id: 'builtin', kind: 'builtin', name: '内置轻量模型（一阶惯性）', enabled: true },
  {
    id: 'http', kind: 'http', name: '外接 HTTP 仿真适配器（dt-simulation-adapter/v1，FMU 可经 HTTP 网关接入）',
    enabled: false, url: 'http://127.0.0.1:8099/simulate', timeoutMs: ADAPTER_TIMEOUT_DEFAULT_MS,
  },
];

// 种子场景（provision-simulation 幂等合并；量程参考各设备 gov_* 正常范围）
export const SEED_SCENARIOS = [
  {
    id: 's-motor-load-half', name: '电机降载 50%（转速 / 温度推演）',
    description: 'Modbus-Motor-01 负荷降至当前 50%：转速向新稳态衰减、绕组温度回落（与基线对比）',
    enabled: true, provider: 'builtin', dtMs: 2000, steps: 20,
    targets: [
      {
        id: 't-motor-rpm', device: 'Modbus-Motor-01', key: 'gov_rpm', model: 'speed', unit: 'rpm',
        params: { tau: 8, gain: 20, bias: 0, min: 0, max: 2000 },
        adjustments: { driveScale: 0.5 },
        thresholds: [],
      },
      {
        id: 't-motor-temp', device: 'Modbus-Motor-01', key: 'gov_temperature', model: 'thermal', unit: '°C',
        params: { tau: 120, gain: 0.6, bias: 24, min: -20, max: 150 },
        adjustments: { driveScale: 0.5 },
        thresholds: [],
      },
    ],
  },
  {
    id: 's-pump-stop', name: '泵停机（转速衰减 / 温度回落）',
    description: 'Opcua-Pump-01 停机（state=off → 驱动 0）：转速惯性衰减至 0（低于 500 rpm 预警），温度向环境回落',
    enabled: true, provider: 'builtin', dtMs: 1000, steps: 30,
    targets: [
      {
        id: 't-pump-rpm', device: 'Opcua-Pump-01', key: 'gov_rpm', model: 'speed', unit: 'rpm',
        params: { tau: 6, gain: 22, bias: 0, min: 0, max: 2500 },
        adjustments: { state: 'off' },
        thresholds: [{ op: 'lt', value: 500, level: 'warning', label: '转速过低' }],
      },
      {
        id: 't-pump-temp', device: 'Opcua-Pump-01', key: 'gov_temperature', model: 'thermal', unit: '°C',
        params: { tau: 90, gain: 0.5, bias: 23, min: -20, max: 150 },
        adjustments: { state: 'off' },
        thresholds: [],
      },
    ],
  },
  {
    id: 's-tank-level-high', name: '储罐进液 +50（液位越限演练）',
    description: 'Tank-01 进液驱动上调：液位按一阶积放向新稳态上升，越过 90% 预警阈值（场景越限而基线未越限时记 sim.alert）',
    enabled: true, provider: 'builtin', dtMs: 2000, steps: 30,
    targets: [
      {
        id: 't-tank-level', device: 'Tank-01', key: 'gov_level', model: 'pressure', unit: '%',
        params: { tau: 20, gain: 1, bias: 0, min: 0, max: 100 },
        adjustments: { driveDelta: 50 },
        thresholds: [{ op: 'gt', value: 90, level: 'warning', label: '液位过高' }],
      },
    ],
  },
  {
    id: 's-tank-temp-ambient', name: '储罐环境升温 +8°C',
    description: 'Tank-01 环境温度（bias）上调 8°C：罐温按一阶热平衡缓慢上升',
    enabled: true, provider: 'builtin', dtMs: 5000, steps: 24,
    targets: [
      {
        id: 't-tank-temp', device: 'Tank-01', key: 'gov_temperature', model: 'thermal', unit: '°C',
        params: { tau: 300, gain: 0.5, bias: 24, min: -20, max: 150 },
        adjustments: { params: { bias: 32 } },
        thresholds: [],
      },
    ],
  },
];

export const SEED_SIM_HOOKS = [
  {
    id: 'h-sim-alert-notify', name: '推演预警记通知', enabled: true,
    on: ['sim.alert'], levels: ['warning', 'critical'], devices: [], scenarios: [],
    action: {
      type: 'notify',
      message: '[仿真][{{level}}] {{name}} · {{device}} {{key}} 推演越限 {{value}}（阈值 {{threshold}}，基线 {{baselineValue}}）· {{type}}',
    },
  },
];

function nowIso() { return new Date().toISOString(); }
function round6(v) { return Math.round(v * 1e6) / 1e6; }
function isPlainObject(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function isFiniteNum(v) { return typeof v === 'number' && Number.isFinite(v); }
function pick(v, d) { return isFiniteNum(v) ? v : d; }

function nextId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}
function httpError(status, message, extra) {
  const err = new Error(message);
  err.status = status;
  err.extra = extra || null;
  return err;
}

function sendJson(res, code, data) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function readJsonFile(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function sleepSyncMs(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* ignore */ }
}

// 原子写（tmp + rename）；Windows 上目标文件被杀毒/索引器/并发读短暂占用时对 EPERM/EACCES/EBUSY 短暂重试
function writeJsonFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = JSON.stringify(data, null, 2) + '\n';
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, text, 'utf8');
  let lastErr = null;
  for (let i = 0; i < 10; i += 1) {
    try {
      fs.renameSync(tmp, file);
      lastErr = null;
      break;
    } catch (e) {
      lastErr = e;
      if (!e || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) break;
      sleepSyncMs(15 + i * 20);
    }
  }
  if (lastErr) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw lastErr;
  }
  return text;
}

// ============================================================
// 校验与归一化（纯函数，导出便于核对语义 / provision 复用）
// ============================================================
const PARAM_BOUNDS = {
  tau: [1, 3600], gain: [0.0001, 1000], bias: [-500, 1000], min: [-1000, 5000], max: [-1000, 5000],
  zeta: [0.05, 5], delayMs: [0, 600000], kp: [0, 50], ki: [0, 10], kd: [0, 10],
};

function normalizeParams(raw, at, errors) {
  const out = {};
  if (raw === undefined || raw === null) return out;
  if (!isPlainObject(raw)) { errors.push(`${at} 必须是对象`); return out; }
  for (const [k, v] of Object.entries(raw)) {
    if (!(k in PARAM_BOUNDS)) { errors.push(`${at}.${k} 是未知参数（支持 tau / gain / bias / min / max / zeta / delayMs / kp / ki / kd）`); continue; }
    if (!isFiniteNum(v)) { errors.push(`${at}.${k} 必须是数字`); continue; }
    const [lo, hi] = PARAM_BOUNDS[k];
    if (v < lo || v > hi) { errors.push(`${at}.${k} 超出范围 [${lo}, ${hi}]`); continue; }
    out[k] = v;
  }
  if (out.min !== undefined && out.max !== undefined && out.max <= out.min) errors.push(`${at} 的 max 必须大于 min`);
  return out;
}

function normalizeAdjustments(raw, at, errors) {
  const out = {};
  if (raw === undefined || raw === null) return out;
  if (!isPlainObject(raw)) { errors.push(`${at} 必须是对象`); return out; }
  const allowed = ['state', 'drive', 'driveDelta', 'driveScale', 'params'];
  for (const k of Object.keys(raw)) {
    if (!allowed.includes(k)) errors.push(`${at}.${k} 是未知调整项（支持 state / drive / driveDelta / driveScale / params）`);
  }
  if (raw.state !== undefined) {
    if (raw.state !== 'on' && raw.state !== 'off') errors.push(`${at}.state 仅支持 on / off`);
    else out.state = raw.state;
  }
  if (raw.drive !== undefined) {
    if (!isFiniteNum(raw.drive) || raw.drive < 0 || raw.drive > 100) errors.push(`${at}.drive 必须是 0..100 的数字`);
    else out.drive = raw.drive;
  }
  if (raw.driveDelta !== undefined) {
    if (!isFiniteNum(raw.driveDelta) || raw.driveDelta < -100 || raw.driveDelta > 100) errors.push(`${at}.driveDelta 必须是 -100..100 的数字`);
    else out.driveDelta = raw.driveDelta;
  }
  if (raw.driveScale !== undefined) {
    if (!isFiniteNum(raw.driveScale) || raw.driveScale < 0 || raw.driveScale > 3) errors.push(`${at}.driveScale 必须是 0..3 的数字`);
    else out.driveScale = raw.driveScale;
  }
  if (raw.params !== undefined) {
    const p = normalizeParams(raw.params, `${at}.params`, errors);
    if (Object.keys(p).length) out.params = p;
  }
  const hasScaleOrDelta = out.driveDelta !== undefined || out.driveScale !== undefined;
  if (out.drive !== undefined && hasScaleOrDelta) errors.push(`${at}：drive 与 driveDelta / driveScale 不能同时设置`);
  if (out.state === 'off' && (out.drive !== undefined || hasScaleOrDelta)) {
    errors.push(`${at}：state=off 时不能同时设置 drive / driveDelta / driveScale`);
  }
  return out;
}

function normalizeThresholds(raw, at, errors) {
  const out = [];
  if (raw === undefined || raw === null) return out;
  if (!Array.isArray(raw)) { errors.push(`${at} 必须是数组`); return out; }
  if (raw.length > 4) errors.push(`${at} 数量上限 4`);
  raw.slice(0, 4).forEach((t, i) => {
    const tip = `${at}[${i}]`;
    if (!isPlainObject(t)) { errors.push(`${tip} 必须是对象`); return; }
    if (t.op !== 'gt' && t.op !== 'lt') { errors.push(`${tip}.op 仅支持 gt / lt`); return; }
    if (!isFiniteNum(t.value)) { errors.push(`${tip}.value 必须是数字`); return; }
    if (t.value < -1000 || t.value > 5000) { errors.push(`${tip}.value 超出范围 [-1000, 5000]`); return; }
    const level = t.level === undefined ? 'warning' : t.level;
    if (!LEVELS.includes(level)) { errors.push(`${tip}.level 仅支持 ${LEVELS.join(' / ')}`); return; }
    const label = typeof t.label === 'string' ? t.label.trim().slice(0, 60) : '';
    out.push({ op: t.op, value: t.value, level, label });
  });
  return out;
}

function normalizeTarget(raw, at, errors, defaultId) {
  if (!isPlainObject(raw)) { errors.push(`${at} 必须是对象`); return null; }
  const id = raw.id === undefined ? defaultId : String(raw.id).trim();
  if (!ID_RE.test(id)) errors.push(`${at}.id 非法（字母数字开头，仅字母数字 . _ -，≤64）`);
  const device = typeof raw.device === 'string' ? raw.device.trim() : '';
  if (!DEVICE_RE.test(device)) errors.push(`${at}.device 非法（TB 设备名，字母数字开头，≤64）`);
  const key = typeof raw.key === 'string' ? raw.key.trim() : '';
  if (!GOV_KEY_RE.test(key)) errors.push(`${at}.key 必须是治理后测点（gov_ 前缀 + 小写字母数字下划线，≤52）`);
  const model = typeof raw.model === 'string' ? raw.model.trim() : '';
  if (!MODEL_KINDS.includes(model)) errors.push(`${at}.model 仅支持 ${MODEL_KINDS.join(' / ')}`);
  const unit = raw.unit === undefined
    ? (MODEL_DEFAULTS[model]?.unit || '')
    : String(raw.unit).trim().slice(0, 16);
  const params = normalizeParams(raw.params, `${at}.params`, errors);
  if (model === 'secondOrder' && params.zeta !== undefined && !(params.zeta > 0)) errors.push(`${at}.params.zeta 必须为正（阻尼比）`);
  if (model === 'fopdt' && params.delayMs !== undefined && !(params.delayMs >= 0)) errors.push(`${at}.params.delayMs 必须 ≥ 0`);
  if (model === 'pid') {
    for (const k of ['kp', 'ki', 'kd']) if (params[k] !== undefined && !(params[k] >= 0)) errors.push(`${at}.params.${k} 必须 ≥ 0`);
  }
  const adjustments = normalizeAdjustments(raw.adjustments, `${at}.adjustments`, errors);
  const thresholds = normalizeThresholds(raw.thresholds, `${at}.thresholds`, errors);
  return { id, device, key, model: MODEL_KINDS.includes(model) ? model : 'thermal', unit, params, adjustments, thresholds };
}

function normalizeScenario(raw, at, errors, defaultId) {
  if (!isPlainObject(raw)) { errors.push(`${at} 必须是对象`); return null; }
  const id = raw.id === undefined ? defaultId : String(raw.id).trim();
  if (!ID_RE.test(id)) errors.push(`${at}.id 非法（字母数字开头，仅字母数字 . _ -，≤64）`);
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 80) : `场景 ${id}`;
  const description = typeof raw.description === 'string' ? raw.description.trim().slice(0, 200) : '';
  const provider = raw.provider === undefined ? 'builtin' : String(raw.provider).trim();
  if (!ID_RE.test(provider)) errors.push(`${at}.provider 非法（provider id）`);
  const dtMs = raw.dtMs === undefined ? DEFAULT_SIM_DEFAULTS.dtMs : raw.dtMs;
  if (!Number.isInteger(dtMs) || dtMs < 500 || dtMs > 60000) errors.push(`${at}.dtMs 必须是 500..60000 的整数（毫秒）`);
  const steps = raw.steps === undefined ? DEFAULT_SIM_DEFAULTS.steps : raw.steps;
  if (!Number.isInteger(steps) || steps < 1 || steps > MAX_STEPS) errors.push(`${at}.steps 必须是 1..${MAX_STEPS} 的整数`);
  let targets = [];
  if (!Array.isArray(raw.targets) || !raw.targets.length) {
    errors.push(`${at}.targets 必须是非空数组（1..${MAX_TARGETS} 个推演目标）`);
  } else {
    if (raw.targets.length > MAX_TARGETS) errors.push(`${at}.targets 数量上限 ${MAX_TARGETS}`);
    targets = raw.targets.slice(0, MAX_TARGETS).map((t, i) => normalizeTarget(t, `${at}.targets[${i}]`, errors, `${id}-t${i + 1}`)).filter(Boolean);
    const seenT = new Set();
    for (const t of targets) {
      if (seenT.has(t.id)) errors.push(`${at}.targets id 重复：${t.id}`);
      seenT.add(t.id);
    }
  }
  return {
    id, name, description, enabled: raw.enabled !== false, provider,
    dtMs: Number.isInteger(dtMs) ? dtMs : DEFAULT_SIM_DEFAULTS.dtMs,
    steps: Number.isInteger(steps) ? steps : DEFAULT_SIM_DEFAULTS.steps,
    targets,
  };
}

function validateWebhookUrl(raw, what = 'webhook') {
  const url = typeof raw === 'string' ? raw.trim() : '';
  let u;
  try { u = new URL(url); } catch { return { error: `${what} url 不是合法 URL` }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { error: `${what} url 仅支持 http / https` };
  if (!LOOPBACK_HOSTS.has(u.hostname)) return { error: `${what} 仅允许回环地址 http://127.0.0.1 或 http://localhost（不允许外部主机）` };
  if (u.username || u.password) return { error: `${what} url 不允许包含凭据` };
  return { url: u.toString() };
}

function normalizeProvider(raw, at, errors) {
  if (!isPlainObject(raw)) { errors.push(`${at} 必须是对象`); return null; }
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!ID_RE.test(id)) { errors.push(`${at}.id 非法`); return null; }
  const kind = raw.kind === 'builtin' || raw.kind === 'http' ? raw.kind : '';
  if (!kind) { errors.push(`${at}.kind 仅支持 builtin / http`); return null; }
  const name = typeof raw.name === 'string' && raw.name.trim()
    ? raw.name.trim().slice(0, 100)
    : (kind === 'builtin' ? '内置轻量模型（一阶惯性）' : '外接 HTTP 仿真适配器');
  if (kind === 'builtin') {
    if (id !== 'builtin') errors.push(`${at}: builtin 类型的 provider id 必须为 builtin`);
    if (raw.enabled === false) errors.push(`${at}: builtin 必须启用（提供基线模型）`);
    return { id: 'builtin', kind: 'builtin', name, enabled: true };
  }
  const v = validateWebhookUrl(raw.url, '适配器');
  if (v.error) errors.push(`${at}.${v.error}`);
  const timeoutMs = raw.timeoutMs === undefined ? ADAPTER_TIMEOUT_DEFAULT_MS : raw.timeoutMs;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 200 || timeoutMs > 10000) errors.push(`${at}.timeoutMs 必须是 200..10000 的整数`);
  return {
    id, kind: 'http', name,
    enabled: raw.enabled === true,
    url: v.url || '',
    timeoutMs: Number.isInteger(timeoutMs) ? timeoutMs : ADAPTER_TIMEOUT_DEFAULT_MS,
  };
}

function normalizeProviders(raw, errors) {
  if (raw === undefined) return DEFAULT_SIM_PROVIDERS.map((p) => ({ ...p }));
  if (!Array.isArray(raw)) {
    errors.push('providers 必须是数组');
    return DEFAULT_SIM_PROVIDERS.map((p) => ({ ...p }));
  }
  if (raw.length > 10) errors.push('providers 数量上限 10');
  const list = [];
  const seen = new Set();
  raw.slice(0, 10).forEach((r, i) => {
    const p = normalizeProvider(r, `providers[${i}]`, errors);
    if (!p) return;
    if (seen.has(p.id)) errors.push(`providers[${i}].id 重复：${p.id}`);
    seen.add(p.id);
    list.push(p);
  });
  if (!seen.has('builtin')) errors.push('providers 必须包含 builtin（内置基线模型，enabled 必须为 true）');
  return list;
}

function normalizeDefaults(raw, errors) {
  const out = { ...DEFAULT_SIM_DEFAULTS };
  if (raw === undefined) return out;
  if (!isPlainObject(raw)) { errors.push('defaults 必须是对象'); return out; }
  const ints = {
    dtMs: [500, 60000], steps: [1, MAX_STEPS], lookbackMs: [5000, LOOKBACK_MAX_MS],
    fetchWindowMs: [60000, WINDOW_MAX_MS], replayWindowMs: [1000, WINDOW_MAX_MS], replayMaxPoints: [2, 5000],
  };
  for (const [k, [lo, hi]] of Object.entries(ints)) {
    if (raw[k] === undefined) continue;
    if (!Number.isInteger(raw[k]) || raw[k] < lo || raw[k] > hi) {
      errors.push(`defaults.${k} 必须是 ${lo}..${hi} 的整数`);
      continue;
    }
    out[k] = raw[k];
  }
  if (raw.provider !== undefined) {
    if (typeof raw.provider !== 'string' || !ID_RE.test(raw.provider.trim())) errors.push('defaults.provider 非法（provider id）');
    else out.provider = raw.provider.trim();
  }
  return out;
}

export function normalizeConfigDoc(doc) {
  const errors = [];
  if (!isPlainObject(doc)) {
    return { errors: ['仿真配置必须是 JSON 对象'], defaults: { ...DEFAULT_SIM_DEFAULTS }, providers: DEFAULT_SIM_PROVIDERS.map((p) => ({ ...p })), scenarios: [] };
  }
  if (doc.schemaVersion !== undefined && doc.schemaVersion !== SIMULATION_SCHEMA_VERSION) errors.push(`schemaVersion 仅支持 ${SIMULATION_SCHEMA_VERSION}`);
  const defaults = normalizeDefaults(doc.defaults, errors);
  const providers = normalizeProviders(doc.providers, errors);
  const scenarios = [];
  if (doc.scenarios !== undefined) {
    if (!Array.isArray(doc.scenarios)) errors.push('scenarios 必须是数组');
    else {
      if (doc.scenarios.length > MAX_SCENARIOS) errors.push(`scenarios 数量上限 ${MAX_SCENARIOS}`);
      const seen = new Set();
      doc.scenarios.slice(0, MAX_SCENARIOS).forEach((raw, i) => {
        const s = normalizeScenario(raw, `scenarios[${i}]`, errors, `scenario-${i + 1}`);
        if (!s) return;
        if (seen.has(s.id)) errors.push(`scenarios[${i}].id 重复：${s.id}`);
        seen.add(s.id);
        scenarios.push(s);
      });
    }
  }
  const providerIds = new Set(providers.map((p) => p.id));
  for (const s of scenarios) {
    if (!providerIds.has(s.provider)) errors.push(`场景 ${s.id} 引用了未配置的 provider：${s.provider}`);
  }
  if (scenarios.length) {
    const ids = scenarios.map((s) => s.id);
    for (const s of scenarios) if (ids.filter((x) => x === s.id).length > 1) errors.push(`场景 id 重复：${s.id}`);
  }
  return { errors: [...new Set(errors)], defaults, providers, scenarios };
}

export function normalizeHooksDoc(doc) {
  const errors = [];
  if (!isPlainObject(doc)) return { errors: ['仿真钩子文档必须是 JSON 对象'], hooks: [] };
  if (doc.schemaVersion !== undefined && doc.schemaVersion !== SIMULATION_SCHEMA_VERSION) errors.push(`schemaVersion 仅支持 ${SIMULATION_SCHEMA_VERSION}`);
  if (!Array.isArray(doc.hooks)) { errors.push('hooks 必须是数组'); return { errors, hooks: [] }; }
  if (doc.hooks.length > 100) errors.push('钩子数量上限 100');
  const hooks = [];
  const seen = new Set();
  doc.hooks.forEach((raw, i) => {
    const at = `hooks[${i}]`;
    if (!isPlainObject(raw)) { errors.push(`${at} 必须是对象`); return; }
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!ID_RE.test(id)) errors.push(`${at}.id 非法（字母数字开头，仅字母数字 . _ -，≤64）`);
    else if (seen.has(id)) errors.push(`${at}.id 重复：${id}`);
    else seen.add(id);
    const on = Array.isArray(raw.on) ? [...new Set(raw.on.map((x) => String(x)))] : [];
    if (!on.length) errors.push(`${at}.on 必须是非空数组（${EVENT_TYPES.join(' / ')}）`);
    else if (on.some((x) => !EVENT_TYPES.includes(x))) errors.push(`${at}.on 仅支持 ${EVENT_TYPES.join(' / ')}`);
    const normList = (name, re, label) => {
      if (raw[name] === undefined) return [];
      if (!Array.isArray(raw[name])) { errors.push(`${at}.${name} 必须是数组`); return []; }
      const arr = [...new Set(raw[name].map((x) => String(x).trim()).filter(Boolean))];
      if (re && arr.some((x) => !re.test(x))) errors.push(`${at}.${name} 含非法${label}`);
      return arr;
    };
    const levels = normList('levels', null, '级别');
    if (levels.some((x) => !LEVELS.includes(x))) errors.push(`${at}.levels 仅支持 ${LEVELS.join(' / ')}`);
    const devices = normList('devices', DEVICE_RE, '设备名');
    const scenarios = normList('scenarios', ID_RE, '场景 id');
    const actionRaw = isPlainObject(raw.action) ? raw.action : null;
    let action = null;
    if (!actionRaw) errors.push(`${at}.action 必须是对象`);
    else if (!ACTION_TYPES.includes(actionRaw.type)) errors.push(`${at}.action.type 必须是 ${ACTION_TYPES.join(' / ')} 之一`);
    else if (actionRaw.type === 'notify') {
      const message = typeof actionRaw.message === 'string' ? actionRaw.message.trim() : '';
      if (!message) errors.push(`${at}.action.message 必填（通知文本模板，≤${MAX_MESSAGE_LEN} 字符）`);
      else if (message.length > MAX_MESSAGE_LEN) errors.push(`${at}.action.message 过长（≤${MAX_MESSAGE_LEN} 字符）`);
      else action = { type: 'notify', message };
    } else if (actionRaw.type === 'webhook') {
      const v = validateWebhookUrl(actionRaw.url);
      if (v.error) errors.push(`${at}.action.${v.error}`);
      else action = { type: 'webhook', url: v.url };
    }
    hooks.push({
      id,
      name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 80) : (id || `hook-${i}`),
      enabled: raw.enabled !== false,
      on, levels, devices, scenarios,
      action: action || { type: 'notify', message: '' },
    });
  });
  return { errors, hooks };
}

// ============================================================
// 内置轻量模型（纯函数）
// ============================================================
// 一阶惯性离散：y[k+1] = y[k] + dt/τ · (bias + gain·drive − y[k])，夹在 [min, max]
function clampToRange(y, params) {
  if (y > params.max) return params.max;
  if (y < params.min) return params.min;
  return y;
}

export function simulateLag({ y0, baseTs, dtMs, steps, params, drive }) {
  const pts = [{ ts: baseTs, v: round6(y0) }];
  const dtSec = dtMs / 1000;
  let y = y0;
  for (let k = 1; k <= steps; k += 1) {
    const target = params.bias + params.gain * drive;
    y += (dtSec / params.tau) * (target - y);
    y = clampToRange(y, params);
    pts.push({ ts: baseTs + k * dtMs, v: round6(y) });
  }
  return pts;
}

// 二阶惯性：τ² y'' + 2ζτ y' + (y − target) = 0；半隐式欧拉 + 每步 8 子步；触界时清零同向速度
export function simulateSecondOrder({ y0, baseTs, dtMs, steps, params, drive, y0Deriv = 0 }) {
  const tau = params.tau;
  const zeta = pick(params.zeta, 0.4);
  const target = params.bias + params.gain * drive;
  const pts = [{ ts: baseTs, v: round6(y0) }];
  const dtSec = dtMs / 1000;
  const sub = 8;
  const h = dtSec / sub;
  let y = y0;
  let v = y0Deriv;
  for (let k = 1; k <= steps; k += 1) {
    for (let i = 0; i < sub; i += 1) {
      const a = (target - y - 2 * zeta * tau * v) / (tau * tau);
      v += a * h;
      y += v * h;
      if (y > params.max) { y = params.max; if (v > 0) v = 0; }
      if (y < params.min) { y = params.min; if (v < 0) v = 0; }
    }
    y = clampToRange(y, params);
    pts.push({ ts: baseTs + k * dtMs, v: round6(y) });
  }
  return pts;
}

// 一阶纯滞后（FOPDT）：驱动阶跃在 delayMs 之前输出保持 y0，之后按一阶惯性趋近目标
export function simulateFopdt({ y0, baseTs, dtMs, steps, params, drive }) {
  const pts = [{ ts: baseTs, v: round6(y0) }];
  const dtSec = dtMs / 1000;
  const target = params.bias + params.gain * drive;
  const delaySteps = Math.max(0, pick(params.delayMs, 0) / dtMs);
  let y = y0;
  for (let k = 1; k <= steps; k += 1) {
    let tgt;
    if (delaySteps <= 0) tgt = target;
    else if (k <= delaySteps) tgt = y0;
    else if (k - 1 < delaySteps) tgt = y0 + (target - y0) * (k - delaySteps);
    else tgt = target;
    y += (dtSec / params.tau) * (tgt - y);
    y = clampToRange(y, params);
    pts.push({ ts: baseTs + k * dtMs, v: round6(y) });
  }
  return pts;
}

// 闭环 PID：设定值 sp = bias + gain·drive；误差按 gain 归一为「百分比当量」，积分限幅抗饱和
export function simulatePid({ y0, baseTs, dtMs, steps, params, drive }) {
  const pts = [{ ts: baseTs, v: round6(y0) }];
  const dtSec = dtMs / 1000;
  const tau = params.tau;
  const gain = params.gain;
  const kp = pick(params.kp, 1.5);
  const ki = pick(params.ki, 0.1);
  const kd = pick(params.kd, 0.2);
  const sp = params.bias + gain * drive;
  let y = y0;
  let integral = 0;
  let ePrev = (sp - y) / gain;
  for (let k = 1; k <= steps; k += 1) {
    const e = (sp - y) / gain; // 百分比当量误差
    integral += e * dtSec;
    if (integral > 500) integral = 500;
    if (integral < -500) integral = -500;
    const deriv = (e - ePrev) / dtSec;
    ePrev = e;
    const uRaw = kp * e + ki * integral + kd * deriv;
    const u = Math.min(100, Math.max(0, uRaw));
    // 抗积分饱和：输出饱和且误差同向时回退积分
    if ((uRaw > 100 && e > 0) || (uRaw < 0 && e < 0)) integral -= e * dtSec;
    const target = params.bias + gain * u;
    y += (dtSec / tau) * (target - y);
    y = clampToRange(y, params);
    pts.push({ ts: baseTs + k * dtMs, v: round6(y) });
  }
  return pts;
}

// 统一模型调度：thermal/speed/pressure → 一阶；secondOrder → 二阶；fopdt → 一阶纯滞后；pid → 闭环 PID
export function simulateModel(model, args) {
  if (model === 'secondOrder') return simulateSecondOrder(args);
  if (model === 'fopdt') return simulateFopdt(args);
  if (model === 'pid') return simulatePid(args);
  return simulateLag(args);
}

// 线性回归斜率（值/秒），锚定最新点（与 M4 分析趋势斜率口径一致）
export function linregSlope(points) {
  const n = points.length;
  if (n < 2) return 0;
  const t0 = points[n - 1].ts;
  let sx = 0; let sy = 0; let sxx = 0; let sxy = 0;
  for (const p of points) {
    const x = (p.ts - t0) / 1000;
    sx += x; sy += p.v; sxx += x * x; sxy += x * p.v;
  }
  const d = n * sxx - sx * sx;
  if (Math.abs(d) < 1e-12) return 0;
  return (n * sxy - sx * sy) / d;
}

function deepFreeze(obj) {
  if (obj && typeof obj === 'object') {
    for (const k of Object.keys(obj)) deepFreeze(obj[k]);
    Object.freeze(obj);
  }
  return obj;
}

function renderTemplate(tpl, ev) {
  return String(tpl || '').replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (_, k) => {
    const v = ev[k];
    if (v === undefined || v === null) return '';
    return typeof v === 'object' ? JSON.stringify(v) : String(v);
  });
}

function hookMatches(hook, event) {
  if (!hook || hook.enabled === false) return false;
  if (!Array.isArray(hook.on) || !hook.on.includes(event.type)) return false;
  if (hook.levels && hook.levels.length && event.level && !hook.levels.includes(event.level)) return false;
  if (hook.devices && hook.devices.length && (!event.device || !hook.devices.includes(event.device))) return false;
  if (hook.scenarios && hook.scenarios.length && !hook.scenarios.includes(event.scenarioId)) return false;
  return true;
}

function pushNotification(notifDoc, entry) {
  notifDoc.items.unshift(entry);
  if (notifDoc.items.length > MAX_NOTIFICATIONS) notifDoc.items.length = MAX_NOTIFICATIONS;
}

async function executeHook(hook, core, notifDoc) {
  const t0 = Date.now();
  const base = { hookId: hook.id, hookName: hook.name, action: hook.action.type };
  const at = nowIso();
  const makeNotif = (message, source) => ({
    id: nextId('snt'), at, eventId: core.id, type: core.type, level: core.level,
    device: core.device, key: core.key, scenarioId: core.scenarioId, scenarioName: core.name,
    hookId: hook.id, hookName: hook.name, message: String(message).slice(0, MAX_MESSAGE_LEN), source,
  });
  try {
    if (hook.action.type === 'notify') {
      const message = renderTemplate(hook.action.message, core);
      pushNotification(notifDoc, makeNotif(message, 'notify'));
      return { ...base, ok: true, ms: Date.now() - t0, detail: '已记录通知' };
    }
    if (hook.action.type === 'webhook') {
      const res = await fetch(hook.action.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-dt-simulation-event': core.type },
        body: JSON.stringify(core),
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      });
      const text = await res.text().catch(() => '');
      return { ...base, ok: res.ok, ms: Date.now() - t0, detail: `HTTP ${res.status}${text ? ' · ' + text.slice(0, 80) : ''}` };
    }
    return { ...base, ok: false, ms: Date.now() - t0, detail: '未知 action 类型' };
  } catch (e) {
    return { ...base, ok: false, ms: Date.now() - t0, detail: (e && e.message ? e.message : String(e)).slice(0, 200) };
  }
}

async function executeHooks(core, hooks, notifDoc) {
  const results = [];
  for (const hook of hooks) {
    if (!hookMatches(hook, core)) continue;
    // eslint-disable-next-line no-await-in-loop
    results.push(await executeHook(hook, core, notifDoc));
  }
  return results;
}

// 外接 HTTP 适配器（dt-simulation-adapter/v1）：FMU/FMI 可通过本地 FMPy HTTP 网关等封装接入
async function callHttpAdapter(provider, payload) {
  const pname = provider.id;
  let res;
  try {
    res = await fetch(provider.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-dt-simulation-adapter': 'v1' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(provider.timeoutMs || ADAPTER_TIMEOUT_DEFAULT_MS),
    });
  } catch (e) {
    throw httpError(502, `外接仿真适配器 ${pname} 调用失败：${e && e.message ? e.message : String(e)}`, { code: 'PROVIDER_ERROR', provider: pname });
  }
  const text = await res.text().catch(() => '');
  if (!res.ok) {
    throw httpError(502, `外接仿真适配器 ${pname} 返回 HTTP ${res.status}${text ? '：' + text.slice(0, 120) : ''}`, { code: 'PROVIDER_ERROR', provider: pname });
  }
  let data;
  try { data = JSON.parse(text); } catch {
    throw httpError(502, `外接仿真适配器 ${pname} 响应不是合法 JSON`, { code: 'PROVIDER_ERROR', provider: pname });
  }
  if (!isPlainObject(data) || data.ok !== true || !Array.isArray(data.scenario)) {
    throw httpError(502, `外接仿真适配器 ${pname} 响应缺少 scenario 数组（契约 dt-simulation-adapter/v1）`, { code: 'PROVIDER_ERROR', provider: pname });
  }
  const { steps, dtMs, baseTs, initial } = payload;
  if (data.scenario.length !== steps + 1) {
    throw httpError(502, `外接仿真适配器 ${pname} 返回长度 ${data.scenario.length}，与契约要求的 steps+1=${steps + 1} 不符`, { code: 'PROVIDER_ERROR', provider: pname });
  }
  const pts = [];
  for (let k = 0; k <= steps; k += 1) {
    const raw = data.scenario[k];
    const v = isFiniteNum(raw) ? raw : (isPlainObject(raw) && isFiniteNum(raw.v) ? raw.v : NaN);
    if (!Number.isFinite(v)) {
      throw httpError(502, `外接仿真适配器 ${pname} 的 scenario[${k}] 不是有限数字`, { code: 'PROVIDER_ERROR', provider: pname });
    }
    pts.push({ ts: baseTs + k * dtMs, v: round6(v) });
  }
  if (Math.abs(pts[0].v - initial) > Math.max(1e-3, Math.abs(initial) * 1e-3)) {
    throw httpError(502, `外接仿真适配器 ${pname} 的 scenario[0]=${pts[0].v} 必须等于 initial=${initial}`, { code: 'PROVIDER_ERROR', provider: pname });
  }
  return { pts, meta: isPlainObject(data.meta) ? data.meta : null };
}

// ============================================================
// 比较 / 越限（纯函数）
// ============================================================
export function compareTrajectory(target, baseline, scenario, baseTs, dtMs) {
  const steps = baseline.length - 1;
  const finalBaseline = baseline[steps].v;
  const finalScenario = scenario[steps].v;
  const finalDelta = round6(finalScenario - finalBaseline);
  const finalDeltaPct = Math.abs(finalBaseline) > 0 ? round6((finalDelta / Math.abs(finalBaseline)) * 100) : null;
  let maxAbsDelta = -1;
  let maxAbsDeltaIndex = 0;
  for (let k = 0; k <= steps; k += 1) {
    const d = Math.abs(scenario[k].v - baseline[k].v);
    if (d > maxAbsDelta) { maxAbsDelta = d; maxAbsDeltaIndex = k; }
  }
  const firstCross = (series, th) => {
    for (let k = 1; k <= steps; k += 1) {
      const prev = series[k - 1].v;
      const cur = series[k].v;
      if (th.op === 'gt' ? (prev <= th.value && cur > th.value) : (prev >= th.value && cur < th.value)) return k;
    }
    return null;
  };
  const thresholds = (target.thresholds || []).map((th) => {
    const scnIdx = firstCross(scenario, th);
    const baseIdx = firstCross(baseline, th);
    const crossed = scnIdx !== null;
    // 仅当场景越限而基线尚未越限（基线未越限或更晚越限）时记预警，避免基线本来就越限的误报
    const alert = crossed && (baseIdx === null || scnIdx < baseIdx);
    const atIdx = crossed ? scnIdx : null;
    return {
      op: th.op, value: round6(th.value), level: th.level, label: th.label || '',
      scenarioCrossed: crossed, scenarioIndex: atIdx,
      scenarioTs: crossed ? baseTs + scnIdx * dtMs : null,
      scenarioValue: crossed ? scenario[scnIdx].v : null,
      baselineCrossed: baseIdx !== null, baselineIndex: baseIdx, baselineFirstIdx: baseIdx,
      baselineValue: crossed ? baseline[atIdx].v : null,
      deltaVsBaseline: crossed ? round6(scenario[atIdx].v - baseline[atIdx].v) : null,
      alert,
    };
  });
  const alerts = thresholds.filter((t) => t.alert).length;
  const crossings = thresholds.filter((t) => t.scenarioCrossed).map((t) => ({
    op: t.op, threshold: t.value, level: t.level, label: t.label, index: t.scenarioIndex, ts: t.scenarioTs,
    value: t.scenarioValue, baselineValue: t.baselineValue, deltaVsBaseline: t.deltaVsBaseline, alert: t.alert,
  }));
  return {
    initial: baseline[0].v,
    finalBaseline, finalScenario, finalDelta, finalDeltaPct,
    maxAbsDelta: round6(maxAbsDelta), maxAbsDeltaIndex,
    baselineMin: Math.min(...baseline.map((p) => p.v)), baselineMax: Math.max(...baseline.map((p) => p.v)),
    scenarioMin: Math.min(...scenario.map((p) => p.v)), scenarioMax: Math.max(...scenario.map((p) => p.v)),
    thresholds, crossings, alertCount: alerts, alert: alerts > 0,
  };
}

// ============================================================
// 服务端 API 工厂
// ============================================================
export function createSimulationApi({ projectDir, tb: injectedTb } = {}) {
  const ROOT = projectDir || process.cwd();
  const SIM_DIR = path.join(ROOT, 'data', 'simulation');
  const CONFIG_FILE = path.join(SIM_DIR, 'config.json');
  const HOOKS_FILE = path.join(SIM_DIR, 'hooks.json');
  const RUNS_FILE = path.join(SIM_DIR, 'runs.json');
  const NOTIFICATIONS_FILE = path.join(SIM_DIR, 'notifications.json');
  const REGISTRY_FILE = path.join(ROOT, 'data', 'governance', 'registry.json');
  const tb = injectedTb || createTbClient({ projectDir: ROOT });

  // ---------------- 文档读写 ----------------
  function loadConfigDoc() {
    const raw = readJsonFile(CONFIG_FILE, {
      schemaVersion: SIMULATION_SCHEMA_VERSION,
      defaults: { ...DEFAULT_SIM_DEFAULTS },
      providers: DEFAULT_SIM_PROVIDERS.map((p) => ({ ...p })),
      scenarios: [],
    });
    return isPlainObject(raw) ? raw : { schemaVersion: SIMULATION_SCHEMA_VERSION, defaults: { ...DEFAULT_SIM_DEFAULTS }, providers: DEFAULT_SIM_PROVIDERS.map((p) => ({ ...p })), scenarios: [] };
  }
  function loadConfigNormalized() {
    const n = normalizeConfigDoc(loadConfigDoc());
    return { errors: n.errors, defaults: n.defaults, providers: n.providers, scenarios: n.scenarios };
  }
  function saveConfigDoc(doc) {
    const n = normalizeConfigDoc(doc);
    if (n.errors.length) return { ok: false, errors: n.errors };
    const out = { schemaVersion: SIMULATION_SCHEMA_VERSION, defaults: n.defaults, providers: n.providers, scenarios: n.scenarios };
    writeJsonFile(CONFIG_FILE, out);
    return { ok: true, doc: out };
  }

  function loadHooksDoc() {
    const raw = readJsonFile(HOOKS_FILE, { schemaVersion: SIMULATION_SCHEMA_VERSION, hooks: [] });
    return isPlainObject(raw) ? raw : { schemaVersion: SIMULATION_SCHEMA_VERSION, hooks: [] };
  }
  function loadHooksNormalized() {
    const n = normalizeHooksDoc(loadHooksDoc());
    return { errors: n.errors, hooks: n.hooks };
  }
  function saveHooksDoc(doc) {
    const n = normalizeHooksDoc(doc);
    if (n.errors.length) return { ok: false, errors: n.errors };
    const out = { schemaVersion: SIMULATION_SCHEMA_VERSION, hooks: n.hooks };
    writeJsonFile(HOOKS_FILE, out);
    return { ok: true, doc: out };
  }

  function loadRuns() {
    const raw = readJsonFile(RUNS_FILE, { schemaVersion: SIMULATION_SCHEMA_VERSION, updatedAt: null, items: [] });
    return isPlainObject(raw) && Array.isArray(raw.items)
      ? { schemaVersion: SIMULATION_SCHEMA_VERSION, updatedAt: raw.updatedAt || null, items: raw.items }
      : { schemaVersion: SIMULATION_SCHEMA_VERSION, updatedAt: null, items: [] };
  }
  function loadNotifications() {
    const raw = readJsonFile(NOTIFICATIONS_FILE, { schemaVersion: SIMULATION_SCHEMA_VERSION, updatedAt: null, items: [] });
    return isPlainObject(raw) && Array.isArray(raw.items)
      ? { schemaVersion: SIMULATION_SCHEMA_VERSION, updatedAt: raw.updatedAt || null, items: raw.items }
      : { schemaVersion: SIMULATION_SCHEMA_VERSION, updatedAt: null, items: [] };
  }

  // 只读 governance registry.json（设备 → 场景 / 节点映射），不修改它
  function loadBindings() {
    const raw = readJsonFile(REGISTRY_FILE, { assets: [] });
    const assets = Array.isArray(raw && raw.assets) ? raw.assets : [];
    return assets
      .filter((a) => a && typeof a.deviceName === 'string' && a.deviceName)
      .map((a) => ({
        assetId: typeof a.id === 'string' ? a.id : '',
        code: typeof a.code === 'string' ? a.code : '',
        name: typeof a.name === 'string' ? a.name : '',
        category: typeof a.category === 'string' ? a.category : '',
        deviceName: a.deviceName,
        sceneFile: a.scene && typeof a.scene.file === 'string' ? a.scene.file : null,
        nodeId: a.scene && typeof a.scene.nodeId === 'string' ? a.scene.nodeId : null,
        tags: Array.isArray(a.tags) ? a.tags : [],
      }));
  }

  function bindingFor(device) {
    const b = loadBindings().find((a) => a.deviceName === device);
    return b ? { assetId: b.assetId, name: b.name, sceneFile: b.sceneFile, nodeId: b.nodeId } : null;
  }

  // ---------------- What-if 推演 ----------------
  async function doWhatIf(body, opts = {}) {
    const startedMs = Date.now();
    const now = Date.now();
    if (!isPlainObject(body)) throw httpError(400, '请求体必须是 JSON 对象');
    const cfg = loadConfigNormalized();
    const defaults = cfg.defaults;
    let scenario = null;
    if (body.scenarioId !== undefined && body.scenarioId !== null && body.scenarioId !== '') {
      const sid = String(body.scenarioId).trim();
      const found = cfg.scenarios.find((s) => s.id === sid);
      if (!found) throw httpError(404, `仿真场景不存在：${sid}`);
      scenario = found;
      if (found.enabled === false) throw httpError(400, `仿真场景已停用：${sid}`);
    } else if (body.scenario !== undefined) {
      const errors = [];
      scenario = normalizeScenario(body.scenario, 'scenario', errors, 'inline');
      if (!scenario || errors.length) throw httpError(400, '推演场景校验失败', { errors: errors.length ? errors : ['scenario 非法'] });
    } else {
      throw httpError(400, '缺少 scenarioId 或 scenario（推演场景定义）');
    }
    if (body.provider !== undefined) {
      const pid = String(body.provider).trim();
      if (!ID_RE.test(pid)) throw httpError(400, 'provider 非法');
      if (scenario.provider !== pid) scenario = { ...scenario, provider: pid };
    }
    const providerId = scenario.provider || defaults.provider || 'builtin';
    const provider = cfg.providers.find((p) => p.id === providerId)
      || (providerId === 'builtin' ? DEFAULT_SIM_PROVIDERS[0] : null);
    if (!provider) throw httpError(400, `未知仿真 provider：${providerId}`);
    if (providerId !== 'builtin' && provider.enabled !== true) throw httpError(400, `仿真 provider 未启用：${providerId}`);

    let anchorTs = null;
    if (body.anchorTs !== undefined && body.anchorTs !== null && body.anchorTs !== '') {
      if (!isFiniteNum(body.anchorTs) || body.anchorTs <= 0) throw httpError(400, 'anchorTs 必须是正整数（毫秒时间戳）');
      anchorTs = Math.trunc(body.anchorTs);
    }
    if (scenario.dtMs > 60000 || scenario.steps < 1) throw httpError(400, 'dtMs / steps 非法');

    // 只读 TB：设备列表 + gov_* 遥测
    let devs = [];
    try {
      await tb.login();
      devs = await tb.listDevices();
    } catch (e) {
      throw httpError(502, `TB 读取失败：${e && e.message ? e.message : String(e)}`, { code: 'TB_ERROR' });
    }
    const devByName = new Map(devs.map((d) => [d.name, d]));
    for (const t of scenario.targets) {
      if (!devByName.has(t.device)) throw httpError(400, `推演目标设备不存在：${t.device}`);
    }
    const fetchEnd = anchorTs !== null ? anchorTs + 1 : now + 5000;
    const fetchWindow = Math.max(defaults.fetchWindowMs, defaults.lookbackMs + 10000);

    const targetsOut = [];
    const warnings = [];
    for (const t of scenario.targets) {
      const dev = devByName.get(t.device);
      // eslint-disable-next-line no-await-in-loop
      let seriesMap;
      try {
        seriesMap = await tb.getTimeseries(dev.id, [t.key], fetchEnd - fetchWindow, fetchEnd, 5000);
      } catch (e) {
        throw httpError(502, `TB 读取失败（${t.device}.${t.key}）：${e && e.message ? e.message : String(e)}`, { code: 'TB_ERROR' });
      }
      const rawPts = Array.isArray(seriesMap && seriesMap[t.key]) ? seriesMap[t.key] : [];
      const pts = rawPts
        .map((p) => ({ ts: Number(p.ts), v: Number(p.value) }))
        .filter((p) => Number.isFinite(p.ts) && Number.isFinite(p.v) && p.ts <= fetchEnd && (anchorTs === null || p.ts <= anchorTs))
        .sort((a, b) => a.ts - b.ts);
      if (!pts.length) {
        throw httpError(400, `推演目标无 gov_* 遥测数据：${t.device}.${t.key}${anchorTs !== null ? `（anchorTs=${anchorTs} 及之前）` : ''}`);
      }
      const anchor = pts[pts.length - 1];
      const lookStart = anchor.ts - defaults.lookbackMs;
      let win = pts.filter((p) => p.ts >= lookStart);
      if (win.length > 240) win = win.slice(win.length - 240);
      const y0 = anchor.v;
      const slope = linregSlope(win);
      const baseTs = anchor.ts;
      const dtMs = scenario.dtMs;
      const steps = scenario.steps;

      const md = MODEL_DEFAULTS[t.model] || MODEL_DEFAULTS.thermal;
      const baseParams = {};
      for (const key of Object.keys(PARAM_BOUNDS)) {
        const v = pick(t.params[key], md[key]);
        if (v !== undefined) baseParams[key] = v;
      }
      const adj = t.adjustments || {};
      const scnParams = { ...baseParams, ...(adj.params || {}) };
      if (!(baseParams.max > baseParams.min)) throw httpError(400, `推演目标 ${t.id}：有效参数 max 必须大于 min`);
      if (!(scnParams.max > scnParams.min)) throw httpError(400, `推演目标 ${t.id}：调整后参数 max 必须大于 min`);
      if (!(baseParams.tau > 0) || !(baseParams.gain > 0)) throw httpError(400, `推演目标 ${t.id}：tau / gain 必须为正`);
      if (t.model === 'secondOrder' && !(baseParams.zeta > 0)) throw httpError(400, `推演目标 ${t.id}：zeta（阻尼比）必须为正`);
      if (t.model === 'fopdt' && !(baseParams.delayMs >= 0)) throw httpError(400, `推演目标 ${t.id}：delayMs 必须 ≥ 0`);
      if (t.model === 'pid' && !(baseParams.kp >= 0 && baseParams.ki >= 0 && baseParams.kd >= 0)) throw httpError(400, `推演目标 ${t.id}：kp / ki / kd 必须 ≥ 0`);

      // 基线驱动：由最近窗口斜率反推（使基线起点与 gov_* 现状一阶连续）
      let baseDrive = baseParams.gain > 0 ? (y0 - baseParams.bias + baseParams.tau * slope) / baseParams.gain : 0;
      baseDrive = Math.min(100, Math.max(0, baseDrive));
      let scnDrive;
      if (adj.drive !== undefined) scnDrive = adj.drive;
      else if (adj.state === 'off') scnDrive = 0;
      else scnDrive = baseDrive * (adj.driveScale === undefined ? 1 : adj.driveScale) + (adj.driveDelta === undefined ? 0 : adj.driveDelta);
      scnDrive = Math.min(100, Math.max(0, scnDrive));

      const baseline = simulateModel(t.model, { y0, baseTs, dtMs, steps, params: baseParams, drive: baseDrive });
      let scenarioPts;
      let adapterMeta = null;
      if (provider.kind === 'builtin') {
        scenarioPts = simulateModel(t.model, { y0, baseTs, dtMs, steps, params: scnParams, drive: scnDrive });
      } else {
        const payload = {
          contract: 'dt-simulation-adapter/v1', runId: opts.runId || null, scenarioId: scenario.id, scenarioName: scenario.name,
          target: { id: t.id, device: t.device, key: t.key, model: t.model, unit: t.unit },
          baseTs, dtMs, steps, initial: round6(y0), slopePerSec: round6(slope),
          baseParams, baseDrive: round6(baseDrive),
          params: scnParams, adjustments: adj, scenarioDrive: round6(scnDrive),
          baseline: baseline.map((p) => p.v),
        };
        // eslint-disable-next-line no-await-in-loop
        const r = await callHttpAdapter(provider, payload);
        scenarioPts = r.pts;
        adapterMeta = r.meta;
      }
      const compare = compareTrajectory(t, baseline, scenarioPts, baseTs, dtMs);
      targetsOut.push({
        id: t.id, device: t.device, key: t.key, model: t.model, unit: t.unit,
        binding: bindingFor(t.device),
        initial: round6(y0), anchorTs: baseTs, slopePerSec: round6(slope), windowPoints: win.length,
        baseParams, scenarioParams: scnParams, adjustments: adj,
        baseDrive: round6(baseDrive), scenarioDrive: round6(scnDrive),
        baseline, scenario: scenarioPts, compare,
        ...(adapterMeta ? { adapterMeta } : {}),
      });
    }

    const runId = opts.runId || nextId('srun');
    const baseTs = targetsOut.reduce((m, t) => Math.max(m, t.anchorTs), 0);
    const totalAlerts = targetsOut.reduce((n, t) => n + (t.compare.alertCount || 0), 0);

    // 事件：sim.run.completed + 每个越限预警（sim.alert）
    const events = [{
      id: nextId('sev'), type: 'sim.run.completed', ts: baseTs + scenario.steps * scenario.dtMs, at: nowIso(), level: 'info',
      runId, scenarioId: scenario.id, name: scenario.name, provider: providerId, device: scenario.targets[0]?.device || '',
      key: scenario.targets[0]?.key || '', value: totalAlerts, targets: targetsOut.length,
    }];
    for (const t of targetsOut) {
      for (const th of t.compare.thresholds) {
        if (!th.alert) continue;
        events.push({
          id: nextId('sev'), type: 'sim.alert', ts: th.scenarioTs, at: nowIso(), level: th.level,
          runId, scenarioId: scenario.id, name: scenario.name, targetId: t.id, device: t.device, key: t.key,
          unit: t.unit, model: t.model, value: th.scenarioValue, threshold: th.value, op: th.op,
          baselineValue: th.baselineValue, index: th.scenarioIndex, label: th.label,
        });
      }
    }

    // 钩子执行（notify 写 data/simulation/notifications.json；webhook 仅回环）
    const hooksNorm = loadHooksNormalized();
    const notifDoc = loadNotifications();
    let hooksExecuted = 0;
    let hookFailures = 0;
    const eventsOut = [];
    for (const core of events) {
      // eslint-disable-next-line no-await-in-loop
      const hookResults = await executeHooks(core, hooksNorm.hooks, notifDoc);
      for (const r of hookResults) {
        hooksExecuted += 1;
        if (!r.ok) hookFailures += 1;
      }
      eventsOut.push({ ...core, hookResults });
    }

    const durationMs = Date.now() - startedMs;
    const run = {
      id: runId, createdAt: nowIso(), trigger: opts.trigger || 'api',
      scenarioId: scenario.id, name: scenario.name, description: scenario.description || '',
      provider: providerId, model: targetsOut[0]?.model || '', dtMs: scenario.dtMs, steps: scenario.steps,
      baseTs, anchorTs, durationMs, alerts: totalAlerts,
      hooksExecuted, hookFailures,
      targets: targetsOut, events: eventsOut,
    };

    const runsDoc = loadRuns();
    runsDoc.items.unshift(run);
    if (runsDoc.items.length > MAX_RUNS) runsDoc.items.length = MAX_RUNS;
    runsDoc.updatedAt = nowIso();
    if (notifDoc.items.length) {
      notifDoc.items = notifDoc.items.slice(0, MAX_NOTIFICATIONS);
      writeJsonFile(NOTIFICATIONS_FILE, { schemaVersion: SIMULATION_SCHEMA_VERSION, updatedAt: nowIso(), items: notifDoc.items });
    }
    writeJsonFile(RUNS_FILE, { schemaVersion: SIMULATION_SCHEMA_VERSION, updatedAt: runsDoc.updatedAt, items: runsDoc.items });
    if (warnings.length) run.warnings = warnings;
    return run;
  }

  // 进程内串行：避免同进程并发写 runs.json / notifications.json 互相覆盖
  let runChain = Promise.resolve();
  function runWhatIf(body, opts = {}) {
    const next = runChain.then(() => doWhatIf(body, opts));
    runChain = next.catch(() => {});
    return next;
  }

  // ---------------- 离线回放（只读，不落盘） ----------------
  async function replaySeries(query) {
    const device = String(query.device || '').trim();
    const key = String(query.key || '').trim();
    if (!DEVICE_RE.test(device)) throw httpError(400, 'device 非法（TB 设备名）');
    if (!GOV_KEY_RE.test(key)) throw httpError(400, 'key 必须是治理后测点（gov_ 前缀 + 小写字母数字下划线）');
    const cfg = loadConfigNormalized();
    const defaults = cfg.defaults;
    const now = Date.now();
    let from; let to;
    const qFrom = query.from; const qTo = query.to;
    if (qFrom !== undefined || qTo !== undefined) {
      if (qFrom === undefined || qTo === undefined) throw httpError(400, 'from 与 to 必须同时提供');
      from = Number(qFrom); to = Number(qTo);
      if (!Number.isFinite(from) || !Number.isFinite(to) || from <= 0 || to <= 0) throw httpError(400, 'from / to 必须是正整数（毫秒时间戳）');
      from = Math.trunc(from); to = Math.trunc(to);
      if (to <= from) throw httpError(400, 'to 必须大于 from');
      if (to - from < 1000) throw httpError(400, '回放窗口至少 1000ms');
      if (to - from > WINDOW_MAX_MS) throw httpError(400, '回放窗口上限 7 天');
    } else {
      const windowMs = query.windowMs === undefined ? defaults.replayWindowMs : Number(query.windowMs);
      if (!Number.isFinite(windowMs) || windowMs < 1000 || windowMs > WINDOW_MAX_MS) throw httpError(400, 'windowMs 必须在 1000..604800000 之间');
      to = now;
      from = now - Math.trunc(windowMs);
    }
    let maxPoints = defaults.replayMaxPoints;
    if (query.limit !== undefined) {
      const lim = Number(query.limit);
      if (!Number.isInteger(lim) || lim < 2 || lim > 5000) throw httpError(400, 'limit 必须是 2..5000 的整数');
      maxPoints = lim;
    }

    let devs = [];
    try {
      await tb.login();
      devs = await tb.listDevices();
    } catch (e) {
      throw httpError(502, `TB 读取失败：${e && e.message ? e.message : String(e)}`, { code: 'TB_ERROR' });
    }
    const dev = devs.find((d) => d.name === device);
    if (!dev) throw httpError(404, `设备不存在：${device}`);
    let seriesMap;
    try {
      seriesMap = await tb.getTimeseries(dev.id, [key], from, to, 5000);
    } catch (e) {
      throw httpError(502, `TB 读取失败（${device}.${key}）：${e && e.message ? e.message : String(e)}`, { code: 'TB_ERROR' });
    }
    const rawPts = Array.isArray(seriesMap && seriesMap[key]) ? seriesMap[key] : [];
    const pts = rawPts
      .map((p) => ({ ts: Number(p.ts), v: Number(p.value) }))
      .filter((p) => Number.isFinite(p.ts) && Number.isFinite(p.v) && p.ts >= from && p.ts <= to)
      .sort((a, b) => a.ts - b.ts);
    const total = pts.length;
    let sampled = pts;
    if (total > maxPoints) {
      sampled = [];
      for (let i = 0; i < maxPoints; i += 1) {
        const idx = Math.round((i * (total - 1)) / (maxPoints - 1));
        sampled.push(pts[idx]);
      }
    }
    let stepMs = 0;
    if (sampled.length >= 2) {
      const diffs = [];
      for (let i = 1; i < sampled.length; i += 1) diffs.push(sampled[i].ts - sampled[i - 1].ts);
      diffs.sort((a, b) => a - b);
      stepMs = Math.round(diffs[Math.floor(diffs.length / 2)]);
    }
    let stats = null;
    if (sampled.length) {
      const vals = sampled.map((p) => p.v);
      stats = {
        first: round6(vals[0]), last: round6(vals[vals.length - 1]),
        min: round6(Math.min(...vals)), max: round6(Math.max(...vals)),
        mean: round6(vals.reduce((a, b) => a + b, 0) / vals.length),
        firstTs: sampled[0].ts, lastTs: sampled[sampled.length - 1].ts,
        durationMs: sampled[sampled.length - 1].ts - sampled[0].ts,
      };
    }
    return {
      device, key, from, to, count: sampled.length, total, limited: total > sampled.length, stepMs,
      points: sampled.map((p) => ({ ts: p.ts, v: round6(p.v) })),
      stats, binding: bindingFor(device),
    };
  }

  // ---------------- HTTP API ----------------
  const tenantAllowed = (ctx) => ((ctx && ctx.tenantId) || DEFAULT_TENANT) === DEFAULT_TENANT;
  const tenantLabel = (ctx) => (ctx && ctx.tenantId) || DEFAULT_TENANT;
  function denyTenantWrite(res, ctx) {
    sendJson(res, 403, {
      ok: false, code: 'FORBIDDEN_TENANT',
      error: `仿真数据仅属于默认租户（default），当前租户（${tenantLabel(ctx)}）只读`,
    });
  }
  async function parseBody(req, res) {
    try {
      const text = await readBody(req);
      return { ok: true, body: JSON.parse(text) };
    } catch {
      sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' });
      return { ok: false };
    }
  }

  async function handle(req, res, url, ctx) {
    const p = url.pathname;
    const method = String(req.method || 'GET').toUpperCase();
    const allowed = tenantAllowed(ctx);
    const tenant = tenantLabel(ctx);
    try {
      // ---------- 配置：默认参数 / providers / 场景 ----------
      if (p === '/api/simulation/config' && method === 'GET') {
        if (!allowed) {
          sendJson(res, 200, {
            ok: true, restricted: true, tenant,
            config: { schemaVersion: SIMULATION_SCHEMA_VERSION, defaults: { ...DEFAULT_SIM_DEFAULTS }, providers: [], scenarios: [] },
            defaults: { ...DEFAULT_SIM_DEFAULTS }, providers: [], scenarios: [], models: MODEL_INFO, errors: [],
            file: 'data/simulation/config.json',
          });
          return true;
        }
        const n = loadConfigNormalized();
        sendJson(res, 200, {
          ok: true,
          config: { schemaVersion: SIMULATION_SCHEMA_VERSION, defaults: n.defaults, providers: n.providers, scenarios: n.scenarios },
          defaults: n.defaults, providers: n.providers, scenarios: n.scenarios, models: MODEL_INFO, errors: n.errors,
          file: 'data/simulation/config.json',
        });
        return true;
      }
      if (p === '/api/simulation/config' && method === 'PUT') {
        if (!allowed) { denyTenantWrite(res, ctx); return true; }
        const parsed = await parseBody(req, res);
        if (!parsed.ok) return true;
        const doc = isPlainObject(parsed.body) && parsed.body.config ? parsed.body.config : parsed.body;
        const r = saveConfigDoc(doc);
        if (!r.ok) { sendJson(res, 400, { ok: false, error: '仿真配置校验失败', errors: r.errors }); return true; }
        sendJson(res, 200, {
          ok: true, config: r.doc, defaults: r.doc.defaults, providers: r.doc.providers, scenarios: r.doc.scenarios,
          savedAt: nowIso(),
        });
        return true;
      }
      // ---------- 配置：事件钩子 ----------
      if (p === '/api/simulation/hooks' && method === 'GET') {
        if (!allowed) {
          sendJson(res, 200, { ok: true, restricted: true, tenant, doc: { schemaVersion: SIMULATION_SCHEMA_VERSION, hooks: [] }, hooks: [], errors: [], file: 'data/simulation/hooks.json' });
          return true;
        }
        const n = loadHooksNormalized();
        sendJson(res, 200, { ok: true, doc: { schemaVersion: SIMULATION_SCHEMA_VERSION, hooks: n.hooks }, hooks: n.hooks, errors: n.errors, file: 'data/simulation/hooks.json' });
        return true;
      }
      if (p === '/api/simulation/hooks' && method === 'PUT') {
        if (!allowed) { denyTenantWrite(res, ctx); return true; }
        const parsed = await parseBody(req, res);
        if (!parsed.ok) return true;
        const doc = isPlainObject(parsed.body) && parsed.body.doc ? parsed.body.doc : parsed.body;
        const r = saveHooksDoc(doc);
        if (!r.ok) { sendJson(res, 400, { ok: false, error: '仿真钩子校验失败', errors: r.errors }); return true; }
        sendJson(res, 200, { ok: true, doc: r.doc, hooks: r.doc.hooks, savedAt: nowIso() });
        return true;
      }
      // ---------- 只读：设备 → 场景节点绑定（来源 data/governance/registry.json） ----------
      if (p === '/api/simulation/bindings' && method === 'GET') {
        if (!allowed) {
          sendJson(res, 200, { ok: true, restricted: true, tenant, source: 'data/governance/registry.json', assets: [] });
          return true;
        }
        sendJson(res, 200, { ok: true, source: 'data/governance/registry.json', assets: loadBindings() });
        return true;
      }
      // ---------- 查询：推演历史 ----------
      if (p === '/api/simulation/runs' && method === 'GET') {
        if (!allowed) {
          sendJson(res, 200, { ok: true, restricted: true, tenant, updatedAt: null, total: 0, items: [] });
          return true;
        }
        const runs = loadRuns();
        const scenarioId = String(url.searchParams.get('scenarioId') || '');
        const limit = Math.min(MAX_RUNS, Math.max(1, Number(url.searchParams.get('limit')) || 20));
        let items = runs.items;
        if (scenarioId) items = items.filter((r) => r && r.scenarioId === scenarioId);
        sendJson(res, 200, { ok: true, updatedAt: runs.updatedAt || null, total: items.length, items: items.slice(0, limit) });
        return true;
      }
      if (p.startsWith('/api/simulation/runs/') && method === 'GET') {
        if (!allowed) {
          sendJson(res, 200, { ok: true, restricted: true, tenant, run: null });
          return true;
        }
        const id = decodeURIComponent(p.slice('/api/simulation/runs/'.length));
        const run = loadRuns().items.find((r) => r && r.id === id);
        if (!run) { sendJson(res, 404, { ok: false, error: `推演记录不存在：${id}` }); return true; }
        sendJson(res, 200, { ok: true, run });
        return true;
      }
      // ---------- 查询：通知 ----------
      if (p === '/api/simulation/notifications' && method === 'GET') {
        if (!allowed) {
          sendJson(res, 200, { ok: true, restricted: true, tenant, updatedAt: null, total: 0, items: [] });
          return true;
        }
        const notif = loadNotifications();
        const limit = Math.min(MAX_NOTIFICATIONS, Math.max(1, Number(url.searchParams.get('limit')) || 100));
        const items = notif.items.slice(0, limit);
        sendJson(res, 200, { ok: true, updatedAt: notif.updatedAt || null, total: notif.items.length, items });
        return true;
      }
      // ---------- 计算：What-if 推演（写入 data/simulation/runs.json + notifications.json） ----------
      if (p === '/api/simulation/whatif' && method === 'POST') {
        if (!allowed) { denyTenantWrite(res, ctx); return true; }
        const parsed = await parseBody(req, res);
        if (!parsed.ok) return true;
        const run = await runWhatIf(parsed.body, { trigger: typeof parsed.body?.trigger === 'string' ? parsed.body.trigger.slice(0, 32) : 'api' });
        sendJson(res, 200, { ok: true, run });
        return true;
      }
      // ---------- 只读：离线回放序列 ----------
      if (p === '/api/simulation/replay' && method === 'GET') {
        const device = String(url.searchParams.get('device') || '').trim();
        const key = String(url.searchParams.get('key') || '').trim();
        if (!allowed) {
          sendJson(res, 200, { ok: true, restricted: true, tenant, device, key, count: 0, total: 0, limited: false, stepMs: 0, points: [], stats: null, binding: null });
          return true;
        }
        const q = {
          device, key,
          from: url.searchParams.get('from') ?? undefined,
          to: url.searchParams.get('to') ?? undefined,
          windowMs: url.searchParams.get('windowMs') ?? undefined,
          limit: url.searchParams.get('limit') ?? undefined,
        };
        const r = await replaySeries(q);
        sendJson(res, 200, { ok: true, ...r });
        return true;
      }
      sendJson(res, 404, { ok: false, error: '未知仿真 API' });
    } catch (err) {
      const status = isFiniteNum(err && err.status) ? err.status : 500;
      sendJson(res, status, { ok: false, error: err && err.message ? err.message : String(err), ...(err && err.extra ? err.extra : {}) });
    }
    return true;
  }

  return {
    handle, runWhatIf, replaySeries, loadBindings,
    loadConfigDoc, loadConfigNormalized, saveConfigDoc,
    loadHooksDoc, loadHooksNormalized, saveHooksDoc,
    loadRuns, loadNotifications,
    paths: { SIM_DIR, CONFIG_FILE, HOOKS_FILE, RUNS_FILE, NOTIFICATIONS_FILE, REGISTRY_FILE },
    tb,
  };
}
