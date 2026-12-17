// M4 分析（服务端模块，零第三方依赖）
// - 阈值告警：规则化（设备 / 测点 / 条件 / 持续时间 forMs / 回差 hysteresis / 级别），状态机 idle → pending → firing → (resolved) idle
// - 趋势与统计：消费 gov_* 与原始遥测（只读），滑动窗口（锚定最新点）均值 / 最值 / 标准差 / 斜率 / 变化率
// - 简易异常检测与预测：z-score（总体标准差）+ 末次跳变（突变）+ 窗口跳变计数；线性回归外推（点数不足时保持最新值）与 MA5
// - 事件编排：告警状态迁移产生事件（alarm.triggered / alarm.resolved）→ 匹配钩子 → notify（通知记录）/ webhook（仅回环地址）/ script（node:vm 沙箱）
// - 边界：只读 TB 遥测，不回写 TB、不修改 data/governance；所有分析产物写入 data/analysis/（default 租户工作区）
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { createTbClient } from './governance.mjs';

export const ANALYSIS_SCHEMA_VERSION = 1;
const DEFAULT_TENANT = 'default';
const MAX_ALARMS = 500;
const MAX_EVENTS = 200;
const MAX_NOTIFICATIONS = 200;
const MAX_SCRIPT_LEN = 4000;
const SCRIPT_TIMEOUT_MS = 500;
const WEBHOOK_TIMEOUT_MS = 3000;
const MAX_MESSAGE_LEN = 500;

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const KEY_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
// 分析层的设备必须是具体 TB 设备名（不支持 * 通配，避免一次分析扫描全部设备）
const DEVICE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const CONDITIONS = ['gt', 'gte', 'lt', 'lte', 'outside', 'inside'];
const LEVELS = ['info', 'warning', 'critical'];
const EVENT_TYPES = ['alarm.triggered', 'alarm.resolved'];
const ACTION_TYPES = ['notify', 'webhook', 'script'];
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost']);

export const DEFAULT_ALARM_DEFAULTS = { forMs: 0, hysteresis: 0 };
export const DEFAULT_WATCH_DEFAULTS = {
  windowMs: 60000, expectedIntervalMs: 2000, zThreshold: 3, spikePct: 20, forecastHorizonMs: 10000, minSamples: 5,
};

function nowIso() { return new Date().toISOString(); }
function round6(v) { return Math.round(v * 1e6) / 1e6; }
function isPlainObject(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function isFiniteNum(v) { return typeof v === 'number' && Number.isFinite(v); }

function nextId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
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

// 原子写：先写临时文件再 rename。Windows 上目标文件可能被杀毒/索引器/并发读短暂占用导致
// rename 抛 EPERM/EACCES/EBUSY，这里短暂重试若干次；仍失败则清理临时文件并抛出原错误。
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
// 种子（provision-analysis 幂等合并；正常数据下不会误触发）
// ============================================================
// 量程参考：Modbus-Motor-01 rpm 1000..1400 / temp 42..54；Opcua-Pump-01 rpm 1500..1900 / temp 45..60；
// Tank-01 level 25..85 / temp 20..28（governance 死区后的 gov_* 也落在此范围附近）
export const SEED_ALARM_RULES = [
  {
    id: 'a-demo-pressure-high', name: '演示传感器压力过高', enabled: true,
    device: 'Gov-Demo-01', key: 'pressure', condition: 'gt', threshold: 80, threshold2: null,
    level: 'critical', forMs: 3000, hysteresis: 5,
  },
  {
    id: 'a-motor-rpm-high', name: 'Modbus 电机转速过高', enabled: true,
    device: 'Modbus-Motor-01', key: 'gov_rpm', condition: 'gt', threshold: 1600, threshold2: null,
    level: 'info', forMs: 5000, hysteresis: 20,
  },
  {
    id: 'a-motor-temp-high', name: 'Modbus 电机温度过高', enabled: true,
    device: 'Modbus-Motor-01', key: 'gov_temperature', condition: 'gt', threshold: 70, threshold2: null,
    level: 'warning', forMs: 5000, hysteresis: 2,
  },
  {
    id: 'a-pump-rpm-high', name: 'OPC UA 泵转速过高', enabled: true,
    device: 'Opcua-Pump-01', key: 'gov_rpm', condition: 'gt', threshold: 2000, threshold2: null,
    level: 'info', forMs: 5000, hysteresis: 20,
  },
  {
    id: 'a-pump-temp-high', name: 'OPC UA 泵温度过高', enabled: true,
    device: 'Opcua-Pump-01', key: 'gov_temperature', condition: 'gt', threshold: 70, threshold2: null,
    level: 'warning', forMs: 5000, hysteresis: 2,
  },
  {
    id: 'a-tank-level-low', name: '储罐液位过低', enabled: true,
    device: 'Tank-01', key: 'gov_level', condition: 'lt', threshold: 18, threshold2: null,
    level: 'warning', forMs: 5000, hysteresis: 2,
  },
  {
    id: 'a-tank-level-high', name: '储罐液位过高', enabled: true,
    device: 'Tank-01', key: 'gov_level', condition: 'gt', threshold: 92, threshold2: null,
    level: 'critical', forMs: 5000, hysteresis: 2,
  },
];

export const SEED_WATCHES = [
  {
    id: 'w-motor-rpm', name: 'Modbus 电机转速', enabled: true, device: 'Modbus-Motor-01', key: 'gov_rpm',
    windowMs: 60000, expectedIntervalMs: 2000, zThreshold: 3, spikePct: 10, forecastHorizonMs: 10000, minSamples: 5,
  },
  {
    id: 'w-motor-temp', name: 'Modbus 电机温度', enabled: true, device: 'Modbus-Motor-01', key: 'gov_temperature',
    windowMs: 60000, expectedIntervalMs: 2000, zThreshold: 3, spikePct: 10, forecastHorizonMs: 10000, minSamples: 5,
  },
  {
    id: 'w-pump-rpm', name: 'OPC UA 泵转速', enabled: true, device: 'Opcua-Pump-01', key: 'gov_rpm',
    windowMs: 60000, expectedIntervalMs: 1000, zThreshold: 3, spikePct: 10, forecastHorizonMs: 10000, minSamples: 5,
  },
  {
    id: 'w-pump-temp', name: 'OPC UA 泵温度', enabled: true, device: 'Opcua-Pump-01', key: 'gov_temperature',
    windowMs: 60000, expectedIntervalMs: 1000, zThreshold: 3, spikePct: 10, forecastHorizonMs: 10000, minSamples: 5,
  },
  {
    id: 'w-tank-level', name: '储罐液位', enabled: true, device: 'Tank-01', key: 'gov_level',
    windowMs: 60000, expectedIntervalMs: 2000, zThreshold: 3, spikePct: 10, forecastHorizonMs: 10000, minSamples: 5,
  },
  {
    id: 'w-tank-temp', name: '储罐温度', enabled: true, device: 'Tank-01', key: 'gov_temperature',
    windowMs: 60000, expectedIntervalMs: 2000, zThreshold: 3, spikePct: 10, forecastHorizonMs: 10000, minSamples: 5,
  },
  {
    id: 'w-demo-gov-temp', name: '演示传感器治理后温度', enabled: true, device: 'Gov-Demo-01', key: 'gov_temperature',
    windowMs: 20000, expectedIntervalMs: 10000, zThreshold: 2, spikePct: 15, forecastHorizonMs: 10000, minSamples: 5,
  },
];

export const SEED_HOOKS = [
  {
    id: 'h-demo-notify', name: '演示：严重告警记通知', enabled: true,
    on: ['alarm.triggered', 'alarm.resolved'], levels: ['critical'], devices: [], rules: ['a-demo-pressure-high'],
    action: { type: 'notify', message: '[{{level}}] {{device}} {{key}}={{value}}（{{ruleName}}）· {{type}}' },
  },
];

// ============================================================
// 校验 / 归一化
// ============================================================
export function normalizeAlarmRulesDoc(doc) {
  const errors = [];
  const defaults = { ...DEFAULT_ALARM_DEFAULTS };
  if (!isPlainObject(doc)) return { errors: ['告警规则文档必须是 JSON 对象'], defaults, rules: [] };
  if (doc.schemaVersion !== undefined && doc.schemaVersion !== ANALYSIS_SCHEMA_VERSION) errors.push(`schemaVersion 仅支持 ${ANALYSIS_SCHEMA_VERSION}`);
  if (doc.defaults !== undefined) {
    if (!isPlainObject(doc.defaults)) errors.push('defaults 必须是对象');
    else {
      if (doc.defaults.forMs !== undefined) {
        if (!Number.isInteger(doc.defaults.forMs) || doc.defaults.forMs < 0 || doc.defaults.forMs > 3600000) errors.push('defaults.forMs 必须是 0~3600000 的整数');
        else defaults.forMs = doc.defaults.forMs;
      }
      if (doc.defaults.hysteresis !== undefined) {
        if (!isFiniteNum(doc.defaults.hysteresis) || doc.defaults.hysteresis < 0 || doc.defaults.hysteresis > 1e9) errors.push('defaults.hysteresis 必须是 ≥0 的有限数值');
        else defaults.hysteresis = doc.defaults.hysteresis;
      }
    }
  }
  if (!Array.isArray(doc.rules)) {
    errors.push('rules 必须是数组');
    return { errors, defaults, rules: [] };
  }
  if (doc.rules.length > 100) errors.push('告警规则数量上限 100');
  const rules = [];
  const seen = new Set();
  doc.rules.forEach((raw, i) => {
    const at = `rules[${i}]`;
    if (!isPlainObject(raw)) { errors.push(`${at} 必须是对象`); return; }
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!ID_RE.test(id)) errors.push(`${at}.id 非法（字母数字开头，仅字母数字 . _ -，≤64）`);
    else if (seen.has(id)) errors.push(`${at}.id 重复：${id}`);
    else seen.add(id);
    const device = typeof raw.device === 'string' ? raw.device.trim() : '';
    if (!DEVICE_RE.test(device)) errors.push(`${at}.device 非法（必须是具体 TB 设备名：字母数字开头，仅字母数字 . _ -，≤64）`);
    const key = typeof raw.key === 'string' ? raw.key.trim() : '';
    if (!KEY_RE.test(key)) errors.push(`${at}.key 非法（测点键，仅字母数字 _ . : -，≤64）`);
    const condition = typeof raw.condition === 'string' ? raw.condition.trim() : '';
    if (!CONDITIONS.includes(condition)) errors.push(`${at}.condition 必须是 ${CONDITIONS.join(' / ')} 之一`);
    if (!isFiniteNum(raw.threshold)) errors.push(`${at}.threshold 必须是有限数值`);
    let threshold2 = null;
    if (condition === 'outside' || condition === 'inside') {
      if (!isFiniteNum(raw.threshold2)) errors.push(`${at}.threshold2 必填（${condition} 需要区间 [threshold, threshold2]）`);
      else if (isFiniteNum(raw.threshold) && !(raw.threshold < raw.threshold2)) errors.push(`${at} 需要 threshold < threshold2`);
      else threshold2 = raw.threshold2;
    }
    const level = raw.level === undefined ? 'warning' : String(raw.level);
    if (!LEVELS.includes(level)) errors.push(`${at}.level 必须是 ${LEVELS.join(' / ')} 之一`);
    const forMs = raw.forMs === undefined ? defaults.forMs : raw.forMs;
    if (!Number.isInteger(forMs) || forMs < 0 || forMs > 3600000) errors.push(`${at}.forMs 必须是 0~3600000 的整数（毫秒）`);
    const hysteresis = raw.hysteresis === undefined ? defaults.hysteresis : raw.hysteresis;
    if (!isFiniteNum(hysteresis) || hysteresis < 0 || hysteresis > 1e9) errors.push(`${at}.hysteresis 必须是 ≥0 的有限数值`);
    rules.push({
      id,
      name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 80) : (id || `rule-${i}`),
      enabled: raw.enabled !== false,
      device, key, condition,
      threshold: isFiniteNum(raw.threshold) ? raw.threshold : 0,
      threshold2,
      level,
      forMs: Number.isInteger(forMs) ? forMs : 0,
      hysteresis: isFiniteNum(hysteresis) ? hysteresis : 0,
    });
  });
  return { errors, defaults, rules };
}

export function normalizeWatchesDoc(doc) {
  const errors = [];
  const defaults = { ...DEFAULT_WATCH_DEFAULTS };
  if (!isPlainObject(doc)) return { errors: ['关注测点文档必须是 JSON 对象'], defaults, watches: [] };
  if (doc.schemaVersion !== undefined && doc.schemaVersion !== ANALYSIS_SCHEMA_VERSION) errors.push(`schemaVersion 仅支持 ${ANALYSIS_SCHEMA_VERSION}`);
  const checkDefaults = (obj, at) => {
    const out = {};
    if (obj.windowMs !== undefined) {
      if (!Number.isInteger(obj.windowMs) || obj.windowMs < 1000 || obj.windowMs > 86400000) errors.push(`${at}.windowMs 必须是 1000~86400000 的整数`);
      else out.windowMs = obj.windowMs;
    }
    if (obj.expectedIntervalMs !== undefined) {
      if (!Number.isInteger(obj.expectedIntervalMs) || obj.expectedIntervalMs < 100 || obj.expectedIntervalMs > 3600000) errors.push(`${at}.expectedIntervalMs 必须是 100~3600000 的整数`);
      else out.expectedIntervalMs = obj.expectedIntervalMs;
    }
    if (obj.zThreshold !== undefined) {
      if (!isFiniteNum(obj.zThreshold) || obj.zThreshold <= 0 || obj.zThreshold > 100) errors.push(`${at}.zThreshold 必须是 (0, 100] 的数值`);
      else out.zThreshold = obj.zThreshold;
    }
    if (obj.spikePct !== undefined) {
      if (!isFiniteNum(obj.spikePct) || obj.spikePct <= 0 || obj.spikePct > 100000) errors.push(`${at}.spikePct 必须是 (0, 100000] 的数值（百分比）`);
      else out.spikePct = obj.spikePct;
    }
    if (obj.forecastHorizonMs !== undefined) {
      if (!Number.isInteger(obj.forecastHorizonMs) || obj.forecastHorizonMs < 1000 || obj.forecastHorizonMs > 3600000) errors.push(`${at}.forecastHorizonMs 必须是 1000~3600000 的整数`);
      else out.forecastHorizonMs = obj.forecastHorizonMs;
    }
    if (obj.minSamples !== undefined) {
      if (!Number.isInteger(obj.minSamples) || obj.minSamples < 2 || obj.minSamples > 1000) errors.push(`${at}.minSamples 必须是 2~1000 的整数`);
      else out.minSamples = obj.minSamples;
    }
    return out;
  };
  if (doc.defaults !== undefined) {
    if (!isPlainObject(doc.defaults)) errors.push('defaults 必须是对象');
    else Object.assign(defaults, checkDefaults(doc.defaults, 'defaults'));
  }
  if (!Array.isArray(doc.watches)) {
    errors.push('watches 必须是数组');
    return { errors, defaults, watches: [] };
  }
  if (doc.watches.length > 100) errors.push('关注测点数量上限 100');
  const watches = [];
  const seen = new Set();
  doc.watches.forEach((raw, i) => {
    const at = `watches[${i}]`;
    if (!isPlainObject(raw)) { errors.push(`${at} 必须是对象`); return; }
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!ID_RE.test(id)) errors.push(`${at}.id 非法（字母数字开头，仅字母数字 . _ -，≤64）`);
    else if (seen.has(id)) errors.push(`${at}.id 重复：${id}`);
    else seen.add(id);
    const device = typeof raw.device === 'string' ? raw.device.trim() : '';
    if (!DEVICE_RE.test(device)) errors.push(`${at}.device 非法（必须是具体 TB 设备名：字母数字开头，仅字母数字 . _ -，≤64）`);
    const key = typeof raw.key === 'string' ? raw.key.trim() : '';
    if (!KEY_RE.test(key)) errors.push(`${at}.key 非法（测点键，仅字母数字 _ . : -，≤64）`);
    checkDefaults(raw, at); // 仅校验该条字段，不修改全局默认
    const merged = {
      windowMs: raw.windowMs === undefined ? defaults.windowMs : raw.windowMs,
      expectedIntervalMs: raw.expectedIntervalMs === undefined ? defaults.expectedIntervalMs : raw.expectedIntervalMs,
      zThreshold: raw.zThreshold === undefined ? defaults.zThreshold : raw.zThreshold,
      spikePct: raw.spikePct === undefined ? defaults.spikePct : raw.spikePct,
      forecastHorizonMs: raw.forecastHorizonMs === undefined ? defaults.forecastHorizonMs : raw.forecastHorizonMs,
      minSamples: raw.minSamples === undefined ? defaults.minSamples : raw.minSamples,
    };
    watches.push({
      id,
      name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 80) : (id || `watch-${i}`),
      enabled: raw.enabled !== false,
      device, key,
      windowMs: Number.isInteger(merged.windowMs) && merged.windowMs >= 1000 && merged.windowMs <= 86400000 ? merged.windowMs : 60000,
      expectedIntervalMs: Number.isInteger(merged.expectedIntervalMs) && merged.expectedIntervalMs >= 100 && merged.expectedIntervalMs <= 3600000 ? merged.expectedIntervalMs : 2000,
      zThreshold: isFiniteNum(merged.zThreshold) && merged.zThreshold > 0 && merged.zThreshold <= 100 ? merged.zThreshold : 3,
      spikePct: isFiniteNum(merged.spikePct) && merged.spikePct > 0 && merged.spikePct <= 100000 ? merged.spikePct : 20,
      forecastHorizonMs: Number.isInteger(merged.forecastHorizonMs) && merged.forecastHorizonMs >= 1000 && merged.forecastHorizonMs <= 3600000 ? merged.forecastHorizonMs : 10000,
      minSamples: Number.isInteger(merged.minSamples) && merged.minSamples >= 2 && merged.minSamples <= 1000 ? merged.minSamples : 5,
    });
  });
  return { errors, defaults, watches };
}

function validateWebhookUrl(raw) {
  const url = typeof raw === 'string' ? raw.trim() : '';
  let u;
  try { u = new URL(url); } catch { return { error: 'webhook url 不是合法 URL' }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { error: 'webhook url 仅支持 http / https' };
  if (!LOOPBACK_HOSTS.has(u.hostname)) return { error: 'webhook 仅允许回环地址 http://127.0.0.1 或 http://localhost（不允许外部主机）' };
  if (u.username || u.password) return { error: 'webhook url 不允许包含凭据' };
  return { url: u.toString() };
}

export function normalizeHooksDoc(doc) {
  const errors = [];
  if (!isPlainObject(doc)) return { errors: ['事件钩子文档必须是 JSON 对象'], hooks: [] };
  if (doc.schemaVersion !== undefined && doc.schemaVersion !== ANALYSIS_SCHEMA_VERSION) errors.push(`schemaVersion 仅支持 ${ANALYSIS_SCHEMA_VERSION}`);
  if (!Array.isArray(doc.hooks)) {
    errors.push('hooks 必须是数组');
    return { errors, hooks: [] };
  }
  if (doc.hooks.length > 100) errors.push('事件钩子数量上限 100');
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
    if (!on.length) errors.push(`${at}.on 必须是非空数组（alarm.triggered / alarm.resolved）`);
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
    const rules = normList('rules', ID_RE, '规则 id');
    const actionRaw = isPlainObject(raw.action) ? raw.action : null;
    let action = null;
    if (!actionRaw) errors.push(`${at}.action 必须是对象`);
    else if (!ACTION_TYPES.includes(actionRaw.type)) errors.push(`${at}.action.type 必须是 ${ACTION_TYPES.join(' / ')} 之一`);
    else if (actionRaw.type === 'notify') {
      const message = typeof actionRaw.message === 'string' ? actionRaw.message.trim() : '';
      if (!message) errors.push(`${at}.action.message 必填（通知文本模板，≤500 字符）`);
      else if (message.length > MAX_MESSAGE_LEN) errors.push(`${at}.action.message 过长（≤${MAX_MESSAGE_LEN} 字符）`);
      else action = { type: 'notify', message };
    } else if (actionRaw.type === 'webhook') {
      const v = validateWebhookUrl(actionRaw.url);
      if (v.error) errors.push(`${at}.action.${v.error}`);
      else action = { type: 'webhook', url: v.url };
    } else if (actionRaw.type === 'script') {
      const source = typeof actionRaw.source === 'string' ? actionRaw.source : '';
      if (!source.trim()) errors.push(`${at}.action.source 必填（沙箱脚本源码，≤${MAX_SCRIPT_LEN} 字符）`);
      else if (source.length > MAX_SCRIPT_LEN) errors.push(`${at}.action.source 过长（≤${MAX_SCRIPT_LEN} 字符）`);
      else action = { type: 'script', source };
    }
    hooks.push({
      id,
      name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 80) : (id || `hook-${i}`),
      enabled: raw.enabled !== false,
      on, levels, devices, rules,
      action: action || { type: 'notify', message: '' },
    });
  });
  return { errors, hooks };
}

// ============================================================
// 告警条件与回差（纯函数，导出便于核对语义）
// ============================================================
export function conditionActive(rule, v) {
  const t = rule.threshold; const t2 = rule.threshold2;
  switch (rule.condition) {
    case 'gt': return v > t;
    case 'gte': return v >= t;
    case 'lt': return v < t;
    case 'lte': return v <= t;
    case 'outside': return v < t || v > t2;
    case 'inside': return v >= t && v <= t2;
    default: return false;
  }
}

// 恢复条件：带回差 hysteresis（真 → 恢复之间留出 h 的缓冲带，避免阈值附近抖动）
export function conditionRecovered(rule, v) {
  const t = rule.threshold; const t2 = rule.threshold2; const h = Number(rule.hysteresis) || 0;
  switch (rule.condition) {
    case 'gt': return v <= t - h;
    case 'gte': return v < t - h;
    case 'lt': return v >= t + h;
    case 'lte': return v > t + h;
    case 'outside': return v >= t + h && v <= t2 - h;
    case 'inside': return v < t - h || v > t2 + h;
    default: return true;
  }
}

// ============================================================
// 关注测点指标（滑动窗口锚定最新点）
// ============================================================
export function computeWatchMetrics(watch, points, nowMs) {
  const now = isFiniteNum(nowMs) ? nowMs : Date.now();
  const pts = (Array.isArray(points) ? points : [])
    .map((p) => ({ ts: Number(p.ts), v: Number(p.v) }))
    .filter((p) => Number.isFinite(p.ts) && Number.isFinite(p.v))
    .sort((a, b) => a.ts - b.ts);
  const base = {
    watchId: watch.id, name: watch.name, device: watch.device, key: watch.key, enabled: watch.enabled !== false,
    windowMs: watch.windowMs, expectedIntervalMs: watch.expectedIntervalMs, zThreshold: watch.zThreshold,
    spikePct: watch.spikePct, forecastHorizonMs: watch.forecastHorizonMs, minSamples: watch.minSamples,
    count: 0, firstTs: null, firstValue: null, lastTs: null, lastValue: null,
    mean: null, min: null, max: null, std: null, range: null,
    slopePerSec: null, changePct: null, trend: 'flat',
    zScore: null, zAnomaly: false, lastJumpPct: null, spike: false, spikes: 0, anomaly: false,
    forecast: null, ageMs: null, stale: true, updatedAt: new Date(now).toISOString(),
  };
  if (!pts.length) return base;
  const anchor = pts[pts.length - 1].ts;
  const from = anchor - watch.windowMs;
  const win = pts.filter((p) => p.ts >= from && p.ts <= anchor);
  const n = win.length;
  if (!n) return base;
  const vals = win.map((p) => p.v);
  const sum = vals.reduce((a, b) => a + b, 0);
  const mean = sum / n;
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const variance = vals.reduce((a, b) => a + (b - mean) * (b - mean), 0) / n;
  const std = Math.sqrt(variance);
  // 线性回归：x = (ts - anchor) / 1000（秒），y = 值；x=0 位于窗口锚点
  let slope = 0; let intercept = mean;
  if (n >= 2) {
    let sx = 0; let sy = 0; let sxx = 0; let sxy = 0;
    for (const p of win) {
      const x = (p.ts - anchor) / 1000;
      sx += x; sy += p.v; sxx += x * x; sxy += x * p.v;
    }
    const denom = n * sxx - sx * sx;
    slope = denom > 1e-12 ? (n * sxy - sx * sy) / denom : 0;
    intercept = (sy - slope * sx) / n;
  }
  const first = win[0]; const last = win[n - 1];
  const changePct = Math.abs(first.v) > 0 ? ((last.v - first.v) / Math.abs(first.v)) * 100 : null;
  const trend = n < 2 || Math.abs(slope) <= 1e-9 ? 'flat' : (slope > 0 ? 'rising' : 'falling');
  const zScore = n >= watch.minSamples && std > 0 ? (last.v - mean) / std : null;
  const zAnomaly = zScore !== null && Math.abs(zScore) > watch.zThreshold;
  const jumpOf = (prev, cur) => {
    if (Math.abs(prev) > 0) return (Math.abs(cur - prev) / Math.abs(prev)) * 100;
    return cur === 0 ? 0 : null;
  };
  let spikes = 0;
  for (let i = 1; i < n; i += 1) {
    const j = jumpOf(win[i - 1].v, win[i].v);
    if (j !== null && j >= watch.spikePct) spikes += 1;
  }
  const lastJumpPct = n >= 2 ? jumpOf(win[n - 2].v, last.v) : null;
  const spike = lastJumpPct !== null && lastJumpPct >= watch.spikePct;
  const anomaly = zAnomaly || spike;
  const horizonSec = watch.forecastHorizonMs / 1000;
  const forecastValue = n >= 2 ? intercept + slope * horizonSec : last.v;
  const forecastMethod = n >= 2 ? 'linear' : 'naive';
  const maWindow = win.slice(Math.max(0, n - 5));
  const ma = maWindow.reduce((a, p) => a + p.v, 0) / maWindow.length;
  const deltaPct = Math.abs(last.v) > 0 ? ((forecastValue - last.v) / Math.abs(last.v)) * 100 : null;
  const ageMs = now - anchor;
  const stale = ageMs > Math.max(3 * watch.expectedIntervalMs, 5000);
  const r6 = (x) => (x === null ? null : round6(x));
  return {
    ...base,
    count: n,
    firstTs: first.ts, firstValue: round6(first.v),
    lastTs: last.ts, lastValue: round6(last.v),
    mean: round6(mean), min: round6(min), max: round6(max), std: round6(std), range: round6(max - min),
    slopePerSec: r6(slope), changePct: r6(changePct), trend,
    zScore: r6(zScore), zAnomaly, lastJumpPct: r6(lastJumpPct), spike, spikes, anomaly,
    forecast: {
      ts: last.ts + watch.forecastHorizonMs,
      horizonMs: watch.forecastHorizonMs,
      value: round6(forecastValue),
      deltaPct: r6(deltaPct),
      ma: round6(ma),
      method: forecastMethod,
    },
    ageMs, stale,
    updatedAt: new Date(now).toISOString(),
  };
}

// ============================================================
// 通知模板 / 事件钩子
// ============================================================
function renderTemplate(template, vars) {
  return String(template || '').replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (m, k) => {
    const v = vars[k];
    return v === undefined || v === null ? '' : String(v);
  }).slice(0, MAX_MESSAGE_LEN);
}

function deepFreeze(obj) {
  if (obj && typeof obj === 'object') {
    for (const k of Object.keys(obj)) deepFreeze(obj[k]);
    Object.freeze(obj);
  }
  return obj;
}

function hookMatches(hook, event) {
  if (!hook || hook.enabled === false) return false;
  if (!Array.isArray(hook.on) || !hook.on.includes(event.type)) return false;
  if (hook.levels && hook.levels.length && !hook.levels.includes(event.level)) return false;
  if (hook.devices && hook.devices.length && !hook.devices.includes(event.device)) return false;
  if (hook.rules && hook.rules.length && !hook.rules.includes(event.ruleId)) return false;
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
    id: nextId('nt'), at, eventId: core.id, type: core.type, level: core.level,
    device: core.device, key: core.key, ruleId: core.ruleId, ruleName: core.ruleName,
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
        headers: { 'content-type': 'application/json', 'x-dt-analysis-event': core.type },
        body: JSON.stringify(core),
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      });
      const text = await res.text().catch(() => '');
      return { ...base, ok: res.ok, ms: Date.now() - t0, detail: `HTTP ${res.status}${text ? ' · ' + text.slice(0, 80) : ''}` };
    }
    if (hook.action.type === 'script') {
      const logs = [];
      const notes = [];
      const frozen = deepFreeze(JSON.parse(JSON.stringify(core)));
      const sandbox = {
        event: frozen,
        alarm: frozen,
        log: (...args) => {
          if (logs.length >= 20) return;
          const line = args.map((a) => (typeof a === 'string' ? a : (() => { try { return JSON.stringify(a); } catch { return String(a); } })())).join(' ').slice(0, 200);
          logs.push(line);
        },
        notify: (message) => {
          const text = String(message === undefined || message === null ? '' : message).trim().slice(0, MAX_MESSAGE_LEN);
          if (text) notes.push(text);
        },
      };
      vm.runInNewContext(hook.action.source, sandbox, { timeout: SCRIPT_TIMEOUT_MS });
      for (const text of notes) pushNotification(notifDoc, makeNotif(text, 'script'));
      const out = {
        ...base, ok: true, ms: Date.now() - t0,
        detail: `沙箱执行完成（日志 ${logs.length} 条，通知 ${notes.length} 条）`,
      };
      if (logs.length) out.output = logs.join(' | ').slice(0, 400);
      return out;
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

// ============================================================
// 服务端 API 工厂
// ============================================================
export function createAnalysisApi({ projectDir, tb: injectedTb } = {}) {
  const ROOT = projectDir || process.cwd();
  const ANALYSIS_DIR = path.join(ROOT, 'data', 'analysis');
  const ALARM_RULES_FILE = path.join(ANALYSIS_DIR, 'alarm-rules.json');
  const WATCHES_FILE = path.join(ANALYSIS_DIR, 'watches.json');
  const HOOKS_FILE = path.join(ANALYSIS_DIR, 'hooks.json');
  const STATE_FILE = path.join(ANALYSIS_DIR, 'state.json');
  const ALARMS_FILE = path.join(ANALYSIS_DIR, 'alarms.json');
  const METRICS_FILE = path.join(ANALYSIS_DIR, 'metrics.json');
  const EVENTS_FILE = path.join(ANALYSIS_DIR, 'events.json');
  const NOTIFICATIONS_FILE = path.join(ANALYSIS_DIR, 'notifications.json');
  const tb = injectedTb || createTbClient({ projectDir: ROOT });

  // ---------------- 文档读写 ----------------
  function loadAlarmRulesDoc() {
    const raw = readJsonFile(ALARM_RULES_FILE, { schemaVersion: ANALYSIS_SCHEMA_VERSION, rules: [] });
    return isPlainObject(raw) ? raw : { schemaVersion: ANALYSIS_SCHEMA_VERSION, rules: [] };
  }
  function loadAlarmRulesNormalized() { return normalizeAlarmRulesDoc(loadAlarmRulesDoc()); }
  function saveAlarmRulesDoc(doc) {
    const n = normalizeAlarmRulesDoc(doc);
    if (n.errors.length) return { ok: false, errors: n.errors };
    const out = { schemaVersion: ANALYSIS_SCHEMA_VERSION, defaults: n.defaults, rules: n.rules };
    writeJsonFile(ALARM_RULES_FILE, out);
    return { ok: true, doc: out };
  }

  function loadWatchesDoc() {
    const raw = readJsonFile(WATCHES_FILE, { schemaVersion: ANALYSIS_SCHEMA_VERSION, watches: [] });
    return isPlainObject(raw) ? raw : { schemaVersion: ANALYSIS_SCHEMA_VERSION, watches: [] };
  }
  function loadWatchesNormalized() { return normalizeWatchesDoc(loadWatchesDoc()); }
  function saveWatchesDoc(doc) {
    const n = normalizeWatchesDoc(doc);
    if (n.errors.length) return { ok: false, errors: n.errors };
    const out = { schemaVersion: ANALYSIS_SCHEMA_VERSION, defaults: n.defaults, watches: n.watches };
    writeJsonFile(WATCHES_FILE, out);
    return { ok: true, doc: out };
  }

  function loadHooksDoc() {
    const raw = readJsonFile(HOOKS_FILE, { schemaVersion: ANALYSIS_SCHEMA_VERSION, hooks: [] });
    return isPlainObject(raw) ? raw : { schemaVersion: ANALYSIS_SCHEMA_VERSION, hooks: [] };
  }
  function loadHooksNormalized() { return normalizeHooksDoc(loadHooksDoc()); }
  function saveHooksDoc(doc) {
    const n = normalizeHooksDoc(doc);
    if (n.errors.length) return { ok: false, errors: n.errors };
    const out = { schemaVersion: ANALYSIS_SCHEMA_VERSION, hooks: n.hooks };
    writeJsonFile(HOOKS_FILE, out);
    return { ok: true, doc: out };
  }

  function loadState() {
    const raw = readJsonFile(STATE_FILE, { schemaVersion: ANALYSIS_SCHEMA_VERSION, rules: {} });
    return isPlainObject(raw) && isPlainObject(raw.rules) ? raw : { schemaVersion: ANALYSIS_SCHEMA_VERSION, rules: {} };
  }
  function loadAlarms() {
    const raw = readJsonFile(ALARMS_FILE, { schemaVersion: ANALYSIS_SCHEMA_VERSION, records: [] });
    return isPlainObject(raw) && Array.isArray(raw.records) ? raw : { schemaVersion: ANALYSIS_SCHEMA_VERSION, records: [] };
  }
  function loadMetrics() {
    const raw = readJsonFile(METRICS_FILE, { schemaVersion: ANALYSIS_SCHEMA_VERSION, updatedAt: null, lastRun: null, items: [] });
    return isPlainObject(raw) && Array.isArray(raw.items) ? raw : { schemaVersion: ANALYSIS_SCHEMA_VERSION, updatedAt: null, lastRun: null, items: [] };
  }
  function loadEvents() {
    const raw = readJsonFile(EVENTS_FILE, { schemaVersion: ANALYSIS_SCHEMA_VERSION, items: [] });
    return isPlainObject(raw) && Array.isArray(raw.items) ? raw : { schemaVersion: ANALYSIS_SCHEMA_VERSION, items: [] };
  }
  function loadNotifications() {
    const raw = readJsonFile(NOTIFICATIONS_FILE, { schemaVersion: ANALYSIS_SCHEMA_VERSION, items: [] });
    return isPlainObject(raw) && Array.isArray(raw.items) ? raw : { schemaVersion: ANALYSIS_SCHEMA_VERSION, items: [] };
  }

  // ---------------- 告警记录辅助 ----------------
  function trimAlarms(records) {
    while (records.length > MAX_ALARMS) {
      let idx = -1;
      for (let i = records.length - 1; i >= 0; i -= 1) {
        if (records[i] && records[i].status === 'resolved') { idx = i; break; }
      }
      if (idx < 0) idx = records.length - 1;
      records.splice(idx, 1);
    }
  }

  function makeEvent(type, rule, alarm, p) {
    return {
      id: nextId('ev'),
      type,
      ts: p.ts,
      at: nowIso(),
      level: rule.level,
      ruleId: rule.id,
      ruleName: rule.name,
      device: rule.device,
      key: rule.key,
      value: round6(p.v),
      threshold: rule.threshold,
      threshold2: rule.threshold2 === undefined ? null : rule.threshold2,
      condition: rule.condition,
      alarmId: alarm.id,
    };
  }

  // ---------------- 分析主流程 ----------------
  async function doRun({ trigger = 'manual' } = {}) {
    const startedMs = Date.now();
    const startedAt = new Date(startedMs).toISOString();
    const alarmDoc = loadAlarmRulesNormalized();
    const watchDoc = loadWatchesNormalized();
    const hooksDoc = loadHooksNormalized();
    const state = loadState();
    const alarmsDoc = loadAlarms();
    const eventsDoc = loadEvents();
    const notifDoc = loadNotifications();

    const now = Date.now();
    const enabledRules = alarmDoc.rules.filter((r) => r.enabled);
    const watchDefs = watchDoc.watches.filter((w) => w.enabled);
    const hooks = hooksDoc.hooks;

    let devices;
    try {
      devices = await tb.listDevices();
    } catch (e) {
      throw new Error('读取 TB 设备列表失败：' + (e && e.message ? e.message : String(e)));
    }
    const byName = new Map(devices.map((d) => [d.name, d]));

    const wanted = new Map(); // deviceName → Set(key)
    const addWanted = (device, key) => {
      if (!wanted.has(device)) wanted.set(device, new Set());
      wanted.get(device).add(key);
    };
    const missingKeys = [];
    const ruleJobs = [];
    for (const r of enabledRules) {
      const dev = byName.get(r.device);
      if (!dev) { missingKeys.push({ source: 'rule', id: r.id, device: r.device, key: r.key, reason: '未找到设备' }); continue; }
      ruleJobs.push({ rule: r, deviceId: dev.id });
      addWanted(r.device, r.key);
    }
    const watchJobs = [];
    for (const w of watchDefs) {
      const dev = byName.get(w.device);
      if (!dev) { missingKeys.push({ source: 'watch', id: w.id, device: w.device, key: w.key, reason: '未找到设备' }); continue; }
      watchJobs.push({ watch: w, deviceId: dev.id });
      addWanted(w.device, w.key);
    }

    const maxWatchWindowMs = watchDefs.reduce((m, w) => Math.max(m, w.windowMs), 0);
    const maxAlarmForMs = enabledRules.reduce((m, r) => Math.max(m, r.forMs), 0);
    const lookbackMs = Math.max(60000, maxWatchWindowMs, maxAlarmForMs + 30000) + 60000;
    const startTs = now - lookbackMs;
    const endTs = now + 5000;

    const series = new Map(); // deviceName → { key: [{ts, v}] }
    const fetchErrors = [];
    for (const [deviceName, keys] of wanted) {
      const dev = byName.get(deviceName);
      try {
        // eslint-disable-next-line no-await-in-loop
        const raw = await tb.getTimeseries(dev.id, [...keys], startTs, endTs, 5000);
        const clean = {};
        for (const k of keys) {
          const arr = Array.isArray(raw && raw[k]) ? raw[k] : [];
          clean[k] = arr
            .map((p) => ({ ts: Number(p.ts), v: Number(p.value) }))
            .filter((p) => Number.isFinite(p.ts) && Number.isFinite(p.v))
            .sort((a, b) => a.ts - b.ts);
        }
        series.set(deviceName, clean);
      } catch (e) {
        fetchErrors.push({ device: deviceName, keys: [...keys], error: e && e.message ? e.message : String(e) });
      }
    }

    // ---- 告警状态机 ----
    const stateRules = isPlainObject(state.rules) ? state.rules : {};
    const counts = { pending: 0, firing: 0, triggered: 0, resolved: 0 };
    const newEvents = [];
    let evaluatedPoints = 0;

    for (const { rule } of ruleJobs) {
      const stateKey = `${rule.id}@${rule.device}`;
      const prev = isPlainObject(stateRules[stateKey]) ? stateRules[stateKey] : null;
      const cur = {
        ruleId: rule.id,
        device: rule.device,
        key: rule.key,
        status: prev && ['idle', 'pending', 'firing'].includes(prev.status) ? prev.status : 'idle',
        pendingSinceTs: prev && isFiniteNum(prev.pendingSinceTs) ? prev.pendingSinceTs : null,
        lastTs: prev && isFiniteNum(prev.lastTs) ? prev.lastTs : null,
        firingAlarmId: prev && typeof prev.firingAlarmId === 'string' ? prev.firingAlarmId : null,
        updatedAt: prev && prev.updatedAt ? prev.updatedAt : null,
      };
      if (!prev) cur.lastTs = null;
      if (cur.status === 'firing' && !alarmsDoc.records.some((a) => a && a.id === cur.firingAlarmId && a.status === 'active')) {
        // 告警记录丢失（被截断/手工删除）：状态回 idle，避免 phantom firing
        cur.status = 'idle'; cur.firingAlarmId = null; cur.pendingSinceTs = null;
      }
      if (cur.status === 'pending' && cur.pendingSinceTs === null) cur.status = 'idle';
      if (cur.status !== 'firing') cur.firingAlarmId = null;

      const touched = !prev;
      let changed = touched;
      const pts = ((series.get(rule.device) || {})[rule.key]) || [];

      const createAlarm = (p, conditionSinceTs) => {
        const rec = {
          id: nextId('al'), ruleId: rule.id, ruleName: rule.name, device: rule.device, key: rule.key,
          level: rule.level, condition: rule.condition, threshold: rule.threshold,
          threshold2: rule.threshold2 === undefined ? null : rule.threshold2,
          hysteresis: rule.hysteresis, forMs: rule.forMs,
          status: 'active', triggeredAt: p.ts, conditionSinceTs,
          triggeredValue: round6(p.v), lastValue: round6(p.v), lastTs: p.ts,
          peakValue: round6(p.v), minValue: round6(p.v), samples: 1,
          resolvedAt: null, resolvedValue: null, durationMs: null, updatedAt: nowIso(),
        };
        alarmsDoc.records.unshift(rec);
        trimAlarms(alarmsDoc.records);
        return rec;
      };
      const updateFiring = (alarm, p) => {
        alarm.lastValue = round6(p.v);
        alarm.lastTs = p.ts;
        alarm.peakValue = Math.max(alarm.peakValue, round6(p.v));
        alarm.minValue = Math.min(alarm.minValue, round6(p.v));
        alarm.samples = (Number(alarm.samples) || 0) + 1;
        alarm.updatedAt = nowIso();
      };

      for (const p of pts) {
        if (cur.lastTs !== null && p.ts <= cur.lastTs) continue;
        evaluatedPoints += 1;
        changed = true;
        const active = conditionActive(rule, p.v);
        if (cur.status === 'idle') {
          if (active) {
            if (rule.forMs <= 0) {
              const alarm = createAlarm(p, p.ts);
              cur.status = 'firing'; cur.pendingSinceTs = null; cur.firingAlarmId = alarm.id;
              counts.triggered += 1;
              newEvents.push(makeEvent('alarm.triggered', rule, alarm, p));
            } else {
              cur.status = 'pending'; cur.pendingSinceTs = p.ts;
            }
          }
        } else if (cur.status === 'pending') {
          if (active) {
            if (p.ts - cur.pendingSinceTs >= rule.forMs) {
              const alarm = createAlarm(p, cur.pendingSinceTs);
              cur.status = 'firing'; cur.pendingSinceTs = null; cur.firingAlarmId = alarm.id;
              counts.triggered += 1;
              newEvents.push(makeEvent('alarm.triggered', rule, alarm, p));
            }
          } else {
            cur.status = 'idle'; cur.pendingSinceTs = null;
          }
        } else if (cur.status === 'firing') {
          const alarm = alarmsDoc.records.find((a) => a && a.id === cur.firingAlarmId);
          if (active) {
            if (alarm) updateFiring(alarm, p);
          } else if (conditionRecovered(rule, p.v)) {
            if (alarm) {
              alarm.status = 'resolved';
              alarm.resolvedAt = p.ts;
              alarm.resolvedValue = round6(p.v);
              alarm.durationMs = p.ts - alarm.triggeredAt;
              alarm.updatedAt = nowIso();
              newEvents.push(makeEvent('alarm.resolved', rule, alarm, p));
              counts.resolved += 1;
            }
            cur.status = 'idle'; cur.pendingSinceTs = null; cur.firingAlarmId = null;
          } else if (alarm) {
            // 回差带内：保持 firing，继续累计样本
            updateFiring(alarm, p);
          }
        }
        cur.lastTs = p.ts;
      }
      if (changed) {
        cur.updatedAt = nowIso();
        stateRules[stateKey] = cur;
      }
      if (cur.status === 'pending') counts.pending += 1;
      else if (cur.status === 'firing') counts.firing += 1;
    }

    // ---- 关注测点指标 ----
    const metricItems = [];
    for (const { watch } of watchJobs) {
      const pts = ((series.get(watch.device) || {})[watch.key]) || [];
      metricItems.push(computeWatchMetrics(watch, pts, now));
    }

    // ---- 事件钩子 ----
    let hooksExecuted = 0;
    let hookFailures = 0;
    for (const core of newEvents) {
      // eslint-disable-next-line no-await-in-loop
      const results = await executeHooks(core, hooks, notifDoc);
      for (const r of results) {
        hooksExecuted += 1;
        if (!r.ok) hookFailures += 1;
      }
      eventsDoc.items.unshift({ ...core, hookResults: results });
      if (eventsDoc.items.length > MAX_EVENTS) eventsDoc.items.length = MAX_EVENTS;
    }
    if (notifDoc.items.length > MAX_NOTIFICATIONS) notifDoc.items.length = MAX_NOTIFICATIONS;

    const durationMs = Date.now() - startedMs;
    const run = {
      ok: fetchErrors.length === 0 && missingKeys.length === 0,
      trigger, startedAt, durationMs,
      devices: wanted.size,
      watches: watchDefs.length, watchItems: metricItems.length,
      alarmRules: alarmDoc.rules.length, enabledAlarmRules: enabledRules.length,
      evaluatedPoints,
      pending: counts.pending, firing: counts.firing,
      triggered: counts.triggered, resolved: counts.resolved,
      activeAlarms: alarmsDoc.records.filter((a) => a && a.status === 'active').length,
      hooksExecuted, hookFailures,
      events: newEvents.length,
      missingKeys, fetchErrors,
    };

    const updatedAt = nowIso();
    writeJsonFile(STATE_FILE, { schemaVersion: ANALYSIS_SCHEMA_VERSION, updatedAt, rules: stateRules });
    writeJsonFile(ALARMS_FILE, { schemaVersion: ANALYSIS_SCHEMA_VERSION, updatedAt, records: alarmsDoc.records });
    writeJsonFile(EVENTS_FILE, { schemaVersion: ANALYSIS_SCHEMA_VERSION, updatedAt, items: eventsDoc.items });
    writeJsonFile(NOTIFICATIONS_FILE, { schemaVersion: ANALYSIS_SCHEMA_VERSION, updatedAt, items: notifDoc.items });
    writeJsonFile(METRICS_FILE, { schemaVersion: ANALYSIS_SCHEMA_VERSION, updatedAt, lastRun: run, items: metricItems });
    return run;
  }

  // 进程内串行：避免同一进程内 API 与 worker 同进程调用重叠（跨进程并发无锁，见 README 限制）
  let runChain = Promise.resolve();
  function runOnce(opts = {}) {
    const next = runChain.then(() => doRun(opts));
    runChain = next.catch(() => {});
    return next;
  }

  // ---------------- HTTP API ----------------
  const tenantAllowed = (ctx) => ((ctx && ctx.tenantId) || DEFAULT_TENANT) === DEFAULT_TENANT;
  const tenantLabel = (ctx) => (ctx && ctx.tenantId) || DEFAULT_TENANT;
  function denyTenantWrite(res, ctx) {
    sendJson(res, 403, {
      ok: false, code: 'FORBIDDEN_TENANT',
      error: `分析数据仅属于默认租户（default），当前租户（${tenantLabel(ctx)}）只读`,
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
      // ---------- 配置：告警规则 ----------
      if (p === '/api/analysis/alarm-rules' && method === 'GET') {
        if (!allowed) {
          sendJson(res, 200, { ok: true, restricted: true, tenant, doc: { schemaVersion: ANALYSIS_SCHEMA_VERSION, defaults: DEFAULT_ALARM_DEFAULTS, rules: [] }, defaults: DEFAULT_ALARM_DEFAULTS, rules: [], errors: [] });
          return true;
        }
        const doc = loadAlarmRulesDoc();
        const n = normalizeAlarmRulesDoc(doc);
        sendJson(res, 200, { ok: true, doc, defaults: n.defaults, rules: n.rules, errors: n.errors, file: 'data/analysis/alarm-rules.json' });
        return true;
      }
      if (p === '/api/analysis/alarm-rules' && method === 'PUT') {
        if (!allowed) { denyTenantWrite(res, ctx); return true; }
        const parsed = await parseBody(req, res);
        if (!parsed.ok) return true;
        const doc = isPlainObject(parsed.body) && parsed.body.doc ? parsed.body.doc : parsed.body;
        const r = saveAlarmRulesDoc(doc);
        if (!r.ok) { sendJson(res, 400, { ok: false, error: '告警规则校验失败', errors: r.errors }); return true; }
        sendJson(res, 200, { ok: true, doc: r.doc, rules: r.doc.rules, savedAt: nowIso() });
        return true;
      }
      // ---------- 配置：关注测点 ----------
      if (p === '/api/analysis/watches' && method === 'GET') {
        if (!allowed) {
          sendJson(res, 200, { ok: true, restricted: true, tenant, doc: { schemaVersion: ANALYSIS_SCHEMA_VERSION, defaults: DEFAULT_WATCH_DEFAULTS, watches: [] }, defaults: DEFAULT_WATCH_DEFAULTS, watches: [], errors: [] });
          return true;
        }
        const doc = loadWatchesDoc();
        const n = normalizeWatchesDoc(doc);
        sendJson(res, 200, { ok: true, doc, defaults: n.defaults, watches: n.watches, errors: n.errors, file: 'data/analysis/watches.json' });
        return true;
      }
      if (p === '/api/analysis/watches' && method === 'PUT') {
        if (!allowed) { denyTenantWrite(res, ctx); return true; }
        const parsed = await parseBody(req, res);
        if (!parsed.ok) return true;
        const doc = isPlainObject(parsed.body) && parsed.body.doc ? parsed.body.doc : parsed.body;
        const r = saveWatchesDoc(doc);
        if (!r.ok) { sendJson(res, 400, { ok: false, error: '关注测点校验失败', errors: r.errors }); return true; }
        sendJson(res, 200, { ok: true, doc: r.doc, watches: r.doc.watches, savedAt: nowIso() });
        return true;
      }
      // ---------- 配置：事件钩子 ----------
      if (p === '/api/analysis/hooks' && method === 'GET') {
        if (!allowed) {
          sendJson(res, 200, { ok: true, restricted: true, tenant, doc: { schemaVersion: ANALYSIS_SCHEMA_VERSION, hooks: [] }, hooks: [], errors: [] });
          return true;
        }
        const doc = loadHooksDoc();
        const n = normalizeHooksDoc(doc);
        sendJson(res, 200, { ok: true, doc, hooks: n.hooks, errors: n.errors, file: 'data/analysis/hooks.json' });
        return true;
      }
      if (p === '/api/analysis/hooks' && method === 'PUT') {
        if (!allowed) { denyTenantWrite(res, ctx); return true; }
        const parsed = await parseBody(req, res);
        if (!parsed.ok) return true;
        const doc = isPlainObject(parsed.body) && parsed.body.doc ? parsed.body.doc : parsed.body;
        const r = saveHooksDoc(doc);
        if (!r.ok) { sendJson(res, 400, { ok: false, error: '事件钩子校验失败', errors: r.errors }); return true; }
        sendJson(res, 200, { ok: true, doc: r.doc, hooks: r.doc.hooks, savedAt: nowIso() });
        return true;
      }
      // ---------- 执行一轮分析 ----------
      if (p === '/api/analysis/run' && method === 'POST') {
        if (!allowed) { denyTenantWrite(res, ctx); return true; }
        let body = {};
        try {
          const text = await readBody(req);
          if (text) body = JSON.parse(text);
        } catch { body = {}; }
        const trigger = String((body && body.trigger) || 'api').slice(0, 40) || 'api';
        try {
          const run = await runOnce({ trigger });
          if (run.ok) sendJson(res, 200, { ok: true, run });
          else sendJson(res, 502, { ok: false, error: '分析执行存在失败项（详见 run.missingKeys / run.fetchErrors）', run });
        } catch (e) {
          sendJson(res, 502, { ok: false, error: '分析执行失败：' + (e && e.message ? e.message : String(e)) });
        }
        return true;
      }
      // ---------- 查询：告警列表（含 pending 持续中） ----------
      if (p === '/api/analysis/alarms' && method === 'GET') {
        if (!allowed) {
          sendJson(res, 200, { ok: true, restricted: true, tenant, updatedAt: null, lastRun: null, active: 0, total: 0, pendingCount: 0, pending: [], items: [] });
          return true;
        }
        const alarms = loadAlarms();
        const metrics = loadMetrics();
        const status = String(url.searchParams.get('status') || 'all');
        const level = String(url.searchParams.get('level') || '');
        const device = String(url.searchParams.get('device') || '');
        const ruleId = String(url.searchParams.get('ruleId') || '');
        const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 200));
        const records = alarms.records || [];
        const active = records.filter((a) => a && a.status === 'active').length;
        let items = records;
        if (status === 'active' || status === 'resolved') items = items.filter((a) => a && a.status === status);
        if (level) items = items.filter((a) => a && a.level === level);
        if (device) items = items.filter((a) => a && a.device === device);
        if (ruleId) items = items.filter((a) => a && a.ruleId === ruleId);
        // 持续中（pending）来自状态机 state.json，关联当前告警规则的名称/级别等
        const rulesNorm = loadAlarmRulesNormalized();
        const rulesById = new Map(rulesNorm.rules.map((r) => [r.id, r]));
        const state = loadState();
        const pending = [];
        for (const st of Object.values(state.rules || {})) {
          if (!isPlainObject(st) || st.status !== 'pending') continue;
          const r = rulesById.get(st.ruleId);
          if (!r || !r.enabled) continue;
          if (ruleId && st.ruleId !== ruleId) continue;
          if (device && st.device !== device) continue;
          if (level && r.level !== level) continue;
          pending.push({
            ruleId: r.id, ruleName: r.name, device: r.device, key: r.key, level: r.level,
            condition: r.condition, threshold: r.threshold, threshold2: r.threshold2,
            forMs: r.forMs, hysteresis: r.hysteresis,
            pendingSinceTs: st.pendingSinceTs, lastTs: st.lastTs,
            elapsedMs: isFiniteNum(st.pendingSinceTs) && isFiniteNum(st.lastTs) ? st.lastTs - st.pendingSinceTs : null,
            updatedAt: st.updatedAt || null,
          });
        }
        pending.sort((a, b) => (b.pendingSinceTs || 0) - (a.pendingSinceTs || 0));
        sendJson(res, 200, {
          ok: true, updatedAt: alarms.updatedAt || null, lastRun: metrics.lastRun || null,
          active, total: items.length, pendingCount: pending.length, pending, items: items.slice(0, limit),
        });
        return true;
      }
      // ---------- 查询：趋势/统计/异常/预测 ----------
      if (p === '/api/analysis/trends' && method === 'GET') {
        if (!allowed) {
          sendJson(res, 200, { ok: true, restricted: true, tenant, updatedAt: null, lastRun: null, total: 0, items: [] });
          return true;
        }
        const metrics = loadMetrics();
        const device = String(url.searchParams.get('device') || '');
        const key = String(url.searchParams.get('key') || '');
        const watchId = String(url.searchParams.get('watchId') || '');
        let items = Array.isArray(metrics.items) ? metrics.items : [];
        if (device) items = items.filter((i) => i.device === device);
        if (key) items = items.filter((i) => i.key === key);
        if (watchId) items = items.filter((i) => i.watchId === watchId);
        sendJson(res, 200, { ok: true, updatedAt: metrics.updatedAt || null, lastRun: metrics.lastRun || null, total: items.length, items });
        return true;
      }
      // ---------- 查询：事件 ----------
      if (p === '/api/analysis/events' && method === 'GET') {
        if (!allowed) {
          sendJson(res, 200, { ok: true, restricted: true, tenant, total: 0, items: [] });
          return true;
        }
        const events = loadEvents();
        const type = String(url.searchParams.get('type') || '');
        const level = String(url.searchParams.get('level') || '');
        const device = String(url.searchParams.get('device') || '');
        const ruleId = String(url.searchParams.get('ruleId') || '');
        const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 100));
        let items = Array.isArray(events.items) ? events.items : [];
        if (type) items = items.filter((e) => e.type === type);
        if (level) items = items.filter((e) => e.level === level);
        if (device) items = items.filter((e) => e.device === device);
        if (ruleId) items = items.filter((e) => e.ruleId === ruleId);
        sendJson(res, 200, { ok: true, updatedAt: events.updatedAt || null, total: items.length, items: items.slice(0, limit) });
        return true;
      }
      // ---------- 查询：通知 ----------
      if (p === '/api/analysis/notifications' && method === 'GET') {
        if (!allowed) {
          sendJson(res, 200, { ok: true, restricted: true, tenant, total: 0, items: [] });
          return true;
        }
        const notif = loadNotifications();
        const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 100));
        const items = Array.isArray(notif.items) ? notif.items : [];
        sendJson(res, 200, { ok: true, updatedAt: notif.updatedAt || null, total: items.length, items: items.slice(0, limit) });
        return true;
      }
      sendJson(res, 404, { ok: false, error: '未知分析 API' });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err && err.message ? err.message : String(err) });
    }
    return true;
  }

  return {
    handle, runOnce,
    loadAlarmRulesDoc, loadAlarmRulesNormalized, saveAlarmRulesDoc,
    loadWatchesDoc, loadWatchesNormalized, saveWatchesDoc,
    loadHooksDoc, loadHooksNormalized, saveHooksDoc,
    loadState, loadAlarms, loadMetrics, loadEvents, loadNotifications,
    paths: {
      ANALYSIS_DIR, ALARM_RULES_FILE, WATCHES_FILE, HOOKS_FILE, STATE_FILE,
      ALARMS_FILE, METRICS_FILE, EVENTS_FILE, NOTIFICATIONS_FILE,
    },
    tb,
  };
}
