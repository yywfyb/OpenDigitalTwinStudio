// M3 数据治理（服务端模块，零第三方依赖）
// - 遥测质量规则引擎：单位换算 → 时间戳对齐（分桶 + 时钟偏移 + 同桶去重）→ 异常值过滤（min/max + maxDelta）→ 死区过滤（abs/pct）
// - 服务端预处理层：轮询 TB 原始遥测 → 管线 → 回写同设备 gov_<key> 遥测（原始遥测保持不动，可溯源）
// - 质量统计：缺失率 / 异常率 / 死区率 / 最后更新时间 / 陈旧标记（数据时间窗口，锚定该测点最新原始点）
// - 资产注册表：设备 ↔ TB Asset（原生实体 + Contains 关系）↔ 场景文件/节点 ↔ 模型
// - 版本快照：scene / rules / registry 变更快照（sha256 去重，保留最近 100 条）；scene 与 rules 支持恢复
// 分工：TB 原生负责设备/资产实体与关系、遥测时序存储；规则引擎、统计、模型/场景映射与版本由本模块自建。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const GOV_SCHEMA_VERSION = 1;
const DEFAULT_TENANT = 'default';
const MAX_VERSIONS = 100;
const DEFAULT_WINDOW_MS = 60000;
const DEFAULT_INTERVAL_MS = 2000;
const DEFAULT_PREFIX = 'gov_';

const KEY_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const DEVICE_RE = /^\*$|^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const CODE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,47}$/;

function nowIso() { return new Date().toISOString(); }
function round6(v) { return Math.round(v * 1e6) / 1e6; }
function isPlainObject(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function isFiniteNum(v) { return typeof v === 'number' && Number.isFinite(v); }
function sha256(text) { return crypto.createHash('sha256').update(text, 'utf8').digest('hex'); }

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

function writeJsonFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = JSON.stringify(data, null, 2) + '\n';
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
  return text;
}

// ============================================================
// ThingsBoard REST 客户端（登录 + 30 分钟内存 token；不落盘）
// ============================================================
export function createTbClient({ projectDir, baseUrl } = {}) {
  const ROOT = projectDir || process.cwd();
  const BASE = (baseUrl || process.env.TB_URL || 'http://localhost:8080').replace(/\/$/, '');
  let cache = { token: '', expires: 0 };

  function readPassword() {
    try {
      const t = fs.readFileSync(path.join(ROOT, 'logs', '.tenant-password'), 'utf8').trim();
      if (t) return t;
    } catch { /* fallback */ }
    return process.env.TB_ADMIN_PASSWORD || 'DigitalTwin2026';
  }

  async function request(method, pathname, { body, token, timeoutMs = 8000 } = {}) {
    const res = await fetch(BASE + pathname, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { 'X-Authorization': 'Bearer ' + token } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let json = null;
    if (text) { try { json = JSON.parse(text); } catch { /* keep text */ } }
    return { status: res.status, ok: res.ok, json, text };
  }

  async function login(force = false) {
    if (!force && cache.token && Date.now() < cache.expires) return cache.token;
    const r = await request('POST', '/api/auth/login', {
      body: { username: process.env.TB_TENANT_EMAIL || 'tenant@thingsboard.org', password: readPassword() },
      timeoutMs: 6000,
    });
    if (!r.ok || !r.json || !r.json.token) throw new Error(`TB 登录失败（HTTP ${r.status}）`);
    cache = { token: r.json.token, expires: Date.now() + 30 * 60 * 1000 };
    return cache.token;
  }

  async function api(method, pathname, body) {
    let token = await login();
    let r = await request(method, pathname, { body, token });
    if (r.status === 401) {
      token = await login(true);
      r = await request(method, pathname, { body, token });
    }
    if (!r.ok) {
      const msg = r.json && (r.json.message || r.json.error) ? (r.json.message || r.json.error) : `HTTP ${r.status}`;
      const err = new Error(`${method} ${pathname} → ${msg}`);
      err.status = r.status;
      throw err;
    }
    return r.json;
  }

  return {
    baseUrl: BASE,
    login,
    api,
    async listDevices() {
      const data = await api('GET', '/api/tenant/devices?pageSize=200&page=0');
      return ((data && data.data) || []).map((d) => ({
        id: d.id && d.id.id ? d.id.id : '',
        name: d.name,
        label: d.label || '',
        type: d.type || '',
      }));
    },
    async createDevice({ name, type = 'default', label = '' }) {
      const d = await api('POST', '/api/device', { name, type, label });
      return { id: d.id.id, name: d.name, label: d.label || '', type: d.type || '' };
    },
    async getDeviceCredentials(deviceId) {
      const c = await api('GET', `/api/device/${deviceId}/credentials`);
      return { credentialsType: c.credentialsType, credentialsId: c.credentialsId };
    },
    // 返回 { key: [{ ts, value }] }（按 ts 升序）
    async getTimeseries(deviceId, keys, startTs, endTs, limit = 5000) {
      const qs = new URLSearchParams({
        keys: keys.join(','),
        startTs: String(Math.trunc(startTs)),
        endTs: String(Math.trunc(endTs)),
        limit: String(limit),
      });
      const data = await api('GET', `/api/plugins/telemetry/DEVICE/${deviceId}/values/timeseries?${qs.toString()}`);
      const out = {};
      for (const k of keys) {
        const arr = Array.isArray(data && data[k]) ? data[k] : [];
        out[k] = arr
          .map((p) => ({ ts: Number(p.ts), value: p.value }))
          .filter((p) => Number.isFinite(p.ts))
          .sort((a, b) => a.ts - b.ts);
      }
      return out;
    },
    // points: [{ ts, values: { key: value } }]；TB 3.x 实测 {ts, values} 数组格式可写入指定时间戳
    async writeTimeseries(deviceId, points) {
      for (let i = 0; i < points.length; i += 200) {
        await api('POST', `/api/plugins/telemetry/DEVICE/${deviceId}/timeseries/ANY`, points.slice(i, i + 200));
      }
    },
    async listAssets(textSearch = '') {
      const data = await api('GET', `/api/tenant/assets?pageSize=100&page=0&textSearch=${encodeURIComponent(textSearch)}`);
      return ((data && data.data) || []).map((a) => ({
        id: a.id && a.id.id ? a.id.id : '',
        name: a.name,
        label: a.label || '',
        type: a.type || '',
      }));
    },
    async createAsset({ name, type = 'equipment', label = '' }) {
      const a = await api('POST', '/api/asset', { name, type, label });
      return { id: a.id.id, name: a.name, label: a.label || '', type: a.type || '' };
    },
    async deleteAsset(assetId) {
      await api('DELETE', `/api/asset/${assetId}`);
    },
    async listRelations(fromId, fromType = 'ASSET') {
      const data = await api('GET', `/api/relations?fromId=${encodeURIComponent(fromId)}&fromType=${encodeURIComponent(fromType)}`);
      return Array.isArray(data) ? data : [];
    },
    async createRelation(fromId, fromType, toId, toType, type = 'Contains') {
      await api('POST', '/api/relation', {
        from: { entityType: fromType, id: fromId },
        to: { entityType: toType, id: toId },
        type,
        typeGroup: 'COMMON',
      });
    },
    async deleteRelation(fromId, fromType, toId, toType, type = 'Contains') {
      await api('DELETE', `/api/relation?fromId=${encodeURIComponent(fromId)}&fromType=${encodeURIComponent(fromType)}&toId=${encodeURIComponent(toId)}&toType=${encodeURIComponent(toType)}&relationType=${encodeURIComponent(type)}`);
    },
  };
}

// ============================================================
// 规则校验 / 归一化
// ============================================================
export function normalizeRulesDoc(doc) {
  const errors = [];
  const defaults = { windowMs: DEFAULT_WINDOW_MS, expectedIntervalMs: DEFAULT_INTERVAL_MS, outputPrefix: DEFAULT_PREFIX };
  if (!isPlainObject(doc)) return { errors: ['规则文档必须是 JSON 对象'], defaults, rules: [] };
  if (doc.schemaVersion !== undefined && doc.schemaVersion !== GOV_SCHEMA_VERSION) errors.push(`schemaVersion 仅支持 ${GOV_SCHEMA_VERSION}`);
  if (doc.defaults !== undefined) {
    if (!isPlainObject(doc.defaults)) errors.push('defaults 必须是对象');
    else {
      if (doc.defaults.windowMs !== undefined) {
        if (!Number.isInteger(doc.defaults.windowMs) || doc.defaults.windowMs < 1000 || doc.defaults.windowMs > 86400000) errors.push('defaults.windowMs 必须是 1000~86400000 的整数');
        else defaults.windowMs = doc.defaults.windowMs;
      }
      if (doc.defaults.expectedIntervalMs !== undefined) {
        if (!Number.isInteger(doc.defaults.expectedIntervalMs) || doc.defaults.expectedIntervalMs < 100 || doc.defaults.expectedIntervalMs > 3600000) errors.push('defaults.expectedIntervalMs 必须是 100~3600000 的整数');
        else defaults.expectedIntervalMs = doc.defaults.expectedIntervalMs;
      }
      if (doc.defaults.outputPrefix !== undefined) {
        if (typeof doc.defaults.outputPrefix !== 'string' || !/^[A-Za-z0-9_.-]{0,24}$/.test(doc.defaults.outputPrefix)) errors.push('defaults.outputPrefix 仅允许字母数字 _ . -（≤24 字符）');
        else defaults.outputPrefix = doc.defaults.outputPrefix;
      }
    }
  }
  if (!Array.isArray(doc.rules)) {
    errors.push('rules 必须是数组');
    return { errors, defaults, rules: [] };
  }
  if (doc.rules.length > 100) errors.push('规则数量上限 100');
  const rules = [];
  const seen = new Set();
  doc.rules.forEach((raw, i) => {
    const at = `rules[${i}]`;
    const before = errors.length;
    if (!isPlainObject(raw)) { errors.push(`${at} 必须是对象`); return; }
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!ID_RE.test(id)) errors.push(`${at}.id 非法（字母数字开头，仅字母数字 . _ -，≤64）`);
    else if (seen.has(id)) errors.push(`${at}.id 重复：${id}`);
    else seen.add(id);
    const key = typeof raw.key === 'string' ? raw.key.trim() : '';
    if (!KEY_RE.test(key)) errors.push(`${at}.key 非法（测点键，仅字母数字 _ . : -，≤64）`);
    const device = typeof raw.device === 'string' ? raw.device.trim() : '';
    if (!DEVICE_RE.test(device)) errors.push(`${at}.device 非法（TB 设备名或 * 通配）`);
    const rule = {
      id,
      name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 80) : id,
      enabled: raw.enabled !== false,
      device,
      key,
      outputKey: '',
      unit: null,
      timestamp: null,
      outlier: null,
      deadband: null,
      windowMs: defaults.windowMs,
      expectedIntervalMs: defaults.expectedIntervalMs,
    };
    const outputKey = raw.outputKey === undefined || raw.outputKey === null || raw.outputKey === '' ? defaults.outputPrefix + key : String(raw.outputKey).trim();
    if (!KEY_RE.test(outputKey)) errors.push(`${at}.outputKey 非法（仅字母数字 _ . : -，≤64）`);
    else if (outputKey === key) errors.push(`${at}.outputKey 不能与 key 相同（避免覆盖原始遥测）`);
    rule.outputKey = outputKey;

    if (raw.unit !== undefined && raw.unit !== null) {
      if (!isPlainObject(raw.unit)) errors.push(`${at}.unit 必须是对象`);
      else {
        const scale = raw.unit.scale === undefined ? 1 : raw.unit.scale;
        const offset = raw.unit.offset === undefined ? 0 : raw.unit.offset;
        if (!isFiniteNum(scale) || scale === 0) errors.push(`${at}.unit.scale 必须是非 0 有限数字`);
        if (!isFiniteNum(offset)) errors.push(`${at}.unit.offset 必须是有限数字`);
        const from = raw.unit.from === undefined || raw.unit.from === null ? '' : String(raw.unit.from).slice(0, 24);
        const to = raw.unit.to === undefined || raw.unit.to === null ? '' : String(raw.unit.to).slice(0, 24);
        rule.unit = { scale, offset, from, to };
      }
    }
    if (raw.timestamp !== undefined && raw.timestamp !== null) {
      if (!isPlainObject(raw.timestamp)) errors.push(`${at}.timestamp 必须是对象`);
      else {
        const bucketMs = raw.timestamp.bucketMs === undefined ? 1000 : raw.timestamp.bucketMs;
        const skewMs = raw.timestamp.skewMs === undefined ? 0 : raw.timestamp.skewMs;
        if (!Number.isInteger(bucketMs) || bucketMs < 1 || bucketMs > 3600000) errors.push(`${at}.timestamp.bucketMs 必须是 1~3600000 的整数`);
        if (!isFiniteNum(skewMs) || Math.abs(skewMs) > 86400000) errors.push(`${at}.timestamp.skewMs 必须是 ±86400000 内的数字`);
        rule.timestamp = { bucketMs, skewMs };
      }
    }
    if (raw.outlier !== undefined && raw.outlier !== null) {
      if (!isPlainObject(raw.outlier)) errors.push(`${at}.outlier 必须是对象`);
      else {
        const min = raw.outlier.min === undefined ? null : raw.outlier.min;
        const max = raw.outlier.max === undefined ? null : raw.outlier.max;
        const maxDelta = raw.outlier.maxDelta === undefined ? null : raw.outlier.maxDelta;
        if (min === null && max === null && maxDelta === null) errors.push(`${at}.outlier 至少配置 min / max / maxDelta 之一`);
        if (min !== null && !isFiniteNum(min)) errors.push(`${at}.outlier.min 必须是有限数字`);
        if (max !== null && !isFiniteNum(max)) errors.push(`${at}.outlier.max 必须是有限数字`);
        if (min !== null && max !== null && isFiniteNum(min) && isFiniteNum(max) && min >= max) errors.push(`${at}.outlier.min 必须小于 max`);
        if (maxDelta !== null && (!isFiniteNum(maxDelta) || maxDelta <= 0)) errors.push(`${at}.outlier.maxDelta 必须是正数`);
        rule.outlier = { min, max, maxDelta };
      }
    }
    if (raw.deadband !== undefined && raw.deadband !== null) {
      if (!isPlainObject(raw.deadband)) errors.push(`${at}.deadband 必须是对象`);
      else {
        const abs = raw.deadband.abs === undefined ? null : raw.deadband.abs;
        const pct = raw.deadband.pct === undefined ? null : raw.deadband.pct;
        if (abs === null && pct === null) errors.push(`${at}.deadband 至少配置 abs 或 pct`);
        if (abs !== null && (!isFiniteNum(abs) || abs < 0)) errors.push(`${at}.deadband.abs 必须是非负有限数字`);
        if (pct !== null && (!isFiniteNum(pct) || pct < 0 || pct > 100)) errors.push(`${at}.deadband.pct 必须在 0~100 之间`);
        rule.deadband = { abs, pct };
      }
    }
    if (raw.windowMs !== undefined) {
      if (!Number.isInteger(raw.windowMs) || raw.windowMs < 1000 || raw.windowMs > 86400000) errors.push(`${at}.windowMs 必须是 1000~86400000 的整数`);
      else rule.windowMs = raw.windowMs;
    }
    if (raw.expectedIntervalMs !== undefined) {
      if (!Number.isInteger(raw.expectedIntervalMs) || raw.expectedIntervalMs < 100 || raw.expectedIntervalMs > 3600000) errors.push(`${at}.expectedIntervalMs 必须是 100~3600000 的整数`);
      else rule.expectedIntervalMs = raw.expectedIntervalMs;
    }
    if (errors.length === before) rules.push(rule);
  });
  return { errors, defaults, rules };
}

export function validateRulesDoc(doc) {
  const r = normalizeRulesDoc(doc);
  if (r.errors.length) return { ok: false, errors: r.errors };
  return { ok: true, errors: [], defaults: r.defaults, rules: r.rules };
}

// ============================================================
// 规则管线（纯函数，可单测）
// 输入：rawPoints [{ ts, value }]（任意顺序 / 字符串数值）、归一化 rule、baseline { value } | null
// 输出：计数 + emitted（窗口内通过全部阶段的治理点，按 ts 升序）+ 最后发出值
// ============================================================
export function applyPipeline(rawPoints, rule, baseline = null) {
  const result = { observed: 0, aligned: 0, deduped: 0, anomaly: 0, deadband: 0, governed: 0, emitted: [], lastEmittedValue: null, lastEmittedTs: null };
  // 1) 数值归一化 + 单位换算（value' = value * scale + offset）
  let pts = [];
  for (const p of rawPoints || []) {
    const ts = Number(p && p.ts);
    const num = p && p.value !== null && p.value !== undefined && p.value !== '' ? Number(p.value) : NaN;
    result.observed++;
    if (!Number.isFinite(ts) || !Number.isFinite(num)) { result.anomaly++; continue; }
    const v = rule.unit ? round6(num * rule.unit.scale + rule.unit.offset) : num;
    pts.push({ ts, rawTs: ts, value: v });
  }
  // 2) 时间升序 + 时间戳对齐：ts' = floor((ts + skewMs) / bucketMs) * bucketMs
  pts.sort((a, b) => a.ts - b.ts);
  if (rule.timestamp) {
    const { bucketMs, skewMs } = rule.timestamp;
    for (const p of pts) {
      const alignedTs = Math.floor((p.ts + skewMs) / bucketMs) * bucketMs;
      if (alignedTs !== p.ts) result.aligned++;
      p.ts = alignedTs;
    }
    pts.sort((a, b) => a.ts - b.ts);
  }
  // 3) 同一时间戳去重（保留最后到达的一条）
  const deduped = [];
  for (const p of pts) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.ts === p.ts) { deduped[deduped.length - 1] = p; result.deduped++; }
    else deduped.push(p);
  }
  // 4) 异常值过滤：范围（min/max）+ 变化率（|v - 上一个有效值| > maxDelta）
  const accepted = [];
  let lastValid = null;
  for (const p of deduped) {
    const o = rule.outlier;
    if (o) {
      if (o.min !== null && p.value < o.min) { result.anomaly++; continue; }
      if (o.max !== null && p.value > o.max) { result.anomaly++; continue; }
      if (o.maxDelta !== null && lastValid !== null && Math.abs(p.value - lastValid) > o.maxDelta) { result.anomaly++; continue; }
    }
    lastValid = p.value;
    accepted.push(p);
  }
  // 5) 死区过滤：|v - 上次发出值| <= 阈值（abs 优先，否则 pct 相对上次发出值）时抑制
  let lastEmitted = baseline && Number.isFinite(baseline.value) ? baseline.value : null;
  for (const p of accepted) {
    const d = rule.deadband;
    if (d && lastEmitted !== null) {
      const threshold = d.abs !== null ? d.abs : Math.abs(lastEmitted) * (d.pct / 100);
      if (Math.abs(p.value - lastEmitted) <= threshold) { result.deadband++; continue; }
    }
    result.emitted.push({ ts: p.ts, rawTs: p.rawTs, value: p.value });
    lastEmitted = p.value;
    result.lastEmittedTs = p.ts;
  }
  result.governed = result.emitted.length;
  result.lastEmittedValue = lastEmitted;
  return result;
}

function sceneHasNode(scene, nodeId) {
  const visit = (n) => {
    if (!n || typeof n !== 'object') return false;
    if (n.id === nodeId) return true;
    for (const c of Array.isArray(n.children) ? n.children : []) if (visit(c)) return true;
    return false;
  };
  for (const n of Array.isArray(scene && scene.nodes) ? scene.nodes : []) if (visit(n)) return true;
  return false;
}

function actorOf(ctx) {
  if (!ctx) return 'system';
  return (ctx.user && ctx.user.email) || ctx.actor || ctx.kind || 'unknown';
}

// ============================================================
// M3 种子：规则 + 注册表（provision 脚本、E2E、文档共用）
// ============================================================
export const SEED_RULES = [
  {
    id: 'r-demo-temp', name: '演示传感器温度（0.1°C→°C · 全管线）', enabled: true,
    device: 'Gov-Demo-01', key: 'temperature', outputKey: 'gov_temperature',
    unit: { scale: 0.1, offset: 0, from: '0.1°C', to: '°C' },
    timestamp: { bucketMs: 1000, skewMs: 0 },
    outlier: { min: -40, max: 120, maxDelta: 20 },
    deadband: { abs: 0.5 },
    windowMs: 20000, expectedIntervalMs: 2000,
  },
  {
    id: 'r-motor-rpm', name: 'Modbus 电机转速', enabled: true,
    device: 'Modbus-Motor-01', key: 'rpm', outputKey: 'gov_rpm',
    outlier: { min: 0, max: 2000 }, deadband: { abs: 5 }, windowMs: 60000, expectedIntervalMs: 2000,
  },
  {
    id: 'r-motor-temp', name: 'Modbus 电机温度', enabled: true,
    device: 'Modbus-Motor-01', key: 'temperature', outputKey: 'gov_temperature',
    outlier: { min: -20, max: 150 }, deadband: { abs: 1 }, windowMs: 60000, expectedIntervalMs: 2000,
  },
  {
    id: 'r-pump-rpm', name: 'OPC UA 泵转速', enabled: true,
    device: 'Opcua-Pump-01', key: 'rpm', outputKey: 'gov_rpm',
    outlier: { min: 0, max: 2500 }, deadband: { abs: 5 }, windowMs: 60000, expectedIntervalMs: 1000,
  },
  {
    id: 'r-pump-temp', name: 'OPC UA 泵温度', enabled: true,
    device: 'Opcua-Pump-01', key: 'temperature', outputKey: 'gov_temperature',
    outlier: { min: -20, max: 150 }, deadband: { abs: 0.5 }, windowMs: 60000, expectedIntervalMs: 1000,
  },
  {
    id: 'r-tank-level', name: '储罐液位', enabled: true,
    device: 'Tank-01', key: 'level', outputKey: 'gov_level',
    outlier: { min: -5, max: 105 }, deadband: { abs: 0.5 }, windowMs: 60000, expectedIntervalMs: 2000,
  },
  {
    id: 'r-tank-temp', name: '储罐温度', enabled: true,
    device: 'Tank-01', key: 'temperature', outputKey: 'gov_temperature',
    outlier: { min: -20, max: 120 }, deadband: { abs: 0.3 }, windowMs: 60000, expectedIntervalMs: 2000,
  },
];

export const SEED_REGISTRY = [
  { code: 'AST-MOTOR-01', name: '1# 电机', category: 'motor', deviceName: 'Modbus-Motor-01', scene: { file: 'gateway-lab.scene.json', nodeId: 'motor01' }, model: { url: '/models/m2-impeller.stl' }, tags: ['gateway', 'modbus'] },
  { code: 'AST-PUMP-01', name: '2# 循环泵', category: 'pump', deviceName: 'Opcua-Pump-01', scene: { file: 'gateway-lab.scene.json', nodeId: 'pump01' }, model: { url: '/models/m2-cad-iges.glb' }, tags: ['gateway', 'opcua'] },
  { code: 'AST-TANK-01', name: '3# 储罐', category: 'tank', deviceName: 'Tank-01', scene: { file: 'gateway-lab.scene.json', nodeId: 'tank01' }, model: { url: '/models/m2-scan.ply' }, tags: ['mqtt'] },
];

// ============================================================
// 治理 API 工厂
// ============================================================
export function createGovernanceApi({ projectDir, tb: tbInjected, scenes } = {}) {
  const PROJECT = projectDir || process.cwd();
  const GOV_DIR = path.join(PROJECT, 'data', 'governance');
  const RULES_FILE = path.join(GOV_DIR, 'rules.json');
  const REGISTRY_FILE = path.join(GOV_DIR, 'registry.json');
  const QUALITY_FILE = path.join(GOV_DIR, 'quality.json');
  const STATE_FILE = path.join(GOV_DIR, 'state.json');
  const VERSIONS_DIR = path.join(GOV_DIR, 'versions');
  const VERSIONS_INDEX = path.join(VERSIONS_DIR, 'index.json');
  const tb = tbInjected || createTbClient({ projectDir: PROJECT });

  // ---------------- 规则存储 ----------------
  function loadRulesDoc() {
    const doc = readJsonFile(RULES_FILE, null);
    if (!isPlainObject(doc)) return { schemaVersion: GOV_SCHEMA_VERSION, defaults: { windowMs: DEFAULT_WINDOW_MS, expectedIntervalMs: DEFAULT_INTERVAL_MS, outputPrefix: DEFAULT_PREFIX }, rules: [] };
    return doc;
  }
  function loadRulesNormalized() {
    const doc = loadRulesDoc();
    const norm = normalizeRulesDoc(doc);
    if (norm.errors.length) console.warn('[governance] rules.json 存在无效配置（已跳过）:', norm.errors.slice(0, 5).join('；'));
    return { defaults: norm.defaults, rules: norm.rules };
  }
  function saveRulesDoc(doc, { actor = '', summary = '' } = {}) {
    const v = validateRulesDoc(doc);
    if (!v.ok) return { ok: false, errors: v.errors };
    const canonical = { schemaVersion: GOV_SCHEMA_VERSION, defaults: v.defaults, rules: v.rules };
    writeJsonFile(RULES_FILE, canonical);
    const snap = recordVersion({
      type: 'rules', target: 'rules', tenantId: DEFAULT_TENANT, content: canonical, actor,
      summary: summary || `规则 ${canonical.rules.length} 条（启用 ${canonical.rules.filter((r) => r.enabled).length}）`,
    });
    return { ok: true, doc: canonical, version: snap.skipped ? null : snap.version };
  }

  // ---------------- 注册表存储 ----------------
  function loadRegistryDoc() {
    const doc = readJsonFile(REGISTRY_FILE, null);
    if (isPlainObject(doc) && Array.isArray(doc.assets)) return { schemaVersion: GOV_SCHEMA_VERSION, assets: doc.assets };
    return { schemaVersion: GOV_SCHEMA_VERSION, assets: [] };
  }
  function saveRegistryDoc(doc, { actor = '', summary = '', snapshot = true } = {}) {
    const assets = (Array.isArray(doc.assets) ? doc.assets : []).filter(isPlainObject).slice().sort((a, b) => String(a.id).localeCompare(String(b.id)));
    const canonical = { schemaVersion: GOV_SCHEMA_VERSION, assets };
    writeJsonFile(REGISTRY_FILE, canonical);
    let version = null;
    if (snapshot) {
      const snap = recordVersion({
        type: 'registry', target: 'registry', tenantId: DEFAULT_TENANT, content: canonical, actor,
        summary: summary || `资产注册表 ${canonical.assets.length} 项`,
      });
      version = snap.skipped ? null : snap.version;
    }
    return { doc: canonical, version };
  }

  // ---------------- 质量 / 状态 ----------------
  function loadState() {
    const s = readJsonFile(STATE_FILE, null);
    if (isPlainObject(s) && isPlainObject(s.rules)) return s;
    return { schemaVersion: GOV_SCHEMA_VERSION, rules: {} };
  }
  function loadQuality() {
    const q = readJsonFile(QUALITY_FILE, null);
    if (isPlainObject(q) && Array.isArray(q.items)) return q;
    return { schemaVersion: GOV_SCHEMA_VERSION, updatedAt: null, lastRun: null, items: [] };
  }

  // ---------------- 版本快照 ----------------
  function loadVersionIndex() {
    const idx = readJsonFile(VERSIONS_INDEX, null);
    if (isPlainObject(idx) && Array.isArray(idx.items)) return idx;
    return { schemaVersion: 1, items: [] };
  }
  function versionFile(id) { return path.join(VERSIONS_DIR, id + '.json'); }
  function recordVersion({ type, target, tenantId = DEFAULT_TENANT, content, summary = '', actor = '' }) {
    fs.mkdirSync(VERSIONS_DIR, { recursive: true });
    const hash = sha256(JSON.stringify(content));
    const idx = loadVersionIndex();
    const latestSame = idx.items.find((v) => v.type === type && v.target === target && (v.tenantId || DEFAULT_TENANT) === tenantId);
    if (latestSame && latestSame.sha256 === hash) return { skipped: true, latest: latestSame };
    const id = 'v-' + Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex');
    const pretty = JSON.stringify(content, null, 2) + '\n';
    const meta = {
      id, type, target, tenantId, ts: nowIso(), sha256: hash,
      bytes: Buffer.byteLength(pretty, 'utf8'),
      summary: String(summary || '').slice(0, 160),
      actor: String(actor || '').slice(0, 80),
    };
    writeJsonFile(versionFile(id), { ...meta, content });
    idx.items.unshift(meta);
    while (idx.items.length > MAX_VERSIONS) {
      const old = idx.items.pop();
      try { fs.unlinkSync(versionFile(old.id)); } catch { /* ignore */ }
    }
    writeJsonFile(VERSIONS_INDEX, idx);
    return { skipped: false, version: meta };
  }
  function readVersion(id) {
    if (!/^v-[a-z0-9]+-[0-9a-f]{4,}$/.test(String(id || ''))) return null;
    return readJsonFile(versionFile(id), null);
  }
  function deleteVersion(id) {
    const idx = loadVersionIndex();
    const i = idx.items.findIndex((v) => v.id === id);
    if (i < 0) return false;
    idx.items.splice(i, 1);
    writeJsonFile(VERSIONS_INDEX, idx);
    try { fs.unlinkSync(versionFile(id)); } catch { /* ignore */ }
    return true;
  }
  function snapshotScene({ file, scene, tenantId = DEFAULT_TENANT, actor = '', summary = '' } = {}) {
    if (!file || String(file).startsWith('__')) return { skipped: true };
    const stats = {
      nodes: Array.isArray(scene && scene.nodes) ? scene.nodes.length : 0,
      ui: Array.isArray(scene && scene.ui && scene.ui.components) ? scene.ui.components.length : 0,
      version: scene && typeof scene === 'object' ? (scene.version ?? null) : null,
    };
    try {
      return recordVersion({
        type: 'scene', target: file, tenantId, content: scene, actor,
        summary: summary || `场景 ${file}：nodes ${stats.nodes} · ui ${stats.ui} · v${stats.version}`,
      });
    } catch (e) {
      console.warn('[governance] 场景快照失败:', e.message);
      return { skipped: true, error: e.message };
    }
  }

  // ---------------- 注册表：TB 资产同步 ----------------
  async function upsertRegistryAsset(body, { tenantId = DEFAULT_TENANT, actor = '' } = {}) {
    if (!isPlainObject(body)) return { ok: false, status: 400, error: '请求体必须是资产映射对象' };
    const code = String(body.code || '').trim();
    if (!CODE_RE.test(code)) return { ok: false, status: 400, error: 'code 非法（字母数字开头，仅字母数字 . _ -，2~48 位，如 AST-MOTOR-01）' };
    const id = code.toLowerCase();
    const name = String(body.name || '').trim();
    if (!name || name.length > 60) return { ok: false, status: 400, error: 'name 必填（≤60 字）' };
    const category = String(body.category || 'equipment').trim().slice(0, 24) || 'equipment';
    const deviceName = String(body.deviceName || '').trim();
    if (!deviceName) return { ok: false, status: 400, error: 'deviceName 必填（TB 设备名）' };

    let sceneRef = null;
    if (body.scene !== undefined && body.scene !== null) {
      if (!isPlainObject(body.scene)) return { ok: false, status: 400, error: 'scene 必须是 { file, nodeId }' };
      const file = String(body.scene.file || '').trim();
      const nodeId = String(body.scene.nodeId || '').trim();
      if (!file || file !== path.basename(file) || file.startsWith('__') || !/^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/.test(file)) {
        return { ok: false, status: 400, error: 'scene.file 非法（场景文件名）' };
      }
      if (!nodeId) return { ok: false, status: 400, error: 'scene.nodeId 必填' };
      const dirs = scenes && typeof scenes.dirsFor === 'function'
        ? scenes.dirsFor(tenantId)
        : { publicDir: path.join(PROJECT, 'viewer', 'public', 'scenes') };
      const full = path.join(dirs.publicDir, file);
      if (!fs.existsSync(full)) return { ok: false, status: 400, error: `场景文件不存在：${file}` };
      let sceneJson;
      try { sceneJson = JSON.parse(fs.readFileSync(full, 'utf8')); } catch { return { ok: false, status: 400, error: `场景 JSON 无法解析：${file}` }; }
      if (!sceneHasNode(sceneJson, nodeId)) return { ok: false, status: 400, error: `场景 ${file} 中不存在节点：${nodeId}` };
      sceneRef = { file, nodeId };
    }

    let modelRef = null;
    if (body.model !== undefined && body.model !== null) {
      const rawUrl = String(isPlainObject(body.model) ? body.model.url || '' : body.model).trim();
      if (!/^\/models\/[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(rawUrl) || rawUrl.includes('..') || rawUrl.includes('//')) {
        return { ok: false, status: 400, error: 'model.url 必须形如 /models/<文件名>' };
      }
      const rel = rawUrl.slice('/models/'.length);
      const full = path.join(PROJECT, 'viewer', 'public', 'models', rel);
      if (!fs.existsSync(full)) return { ok: false, status: 400, error: `模型文件不存在：${rawUrl}` };
      const format = (isPlainObject(body.model) && body.model.format ? String(body.model.format) : path.extname(rel).slice(1)).toLowerCase().slice(0, 12);
      modelRef = { url: rawUrl, format };
    }
    const tags = Array.isArray(body.tags) ? body.tags.map((t) => String(t).trim().slice(0, 24)).filter(Boolean).slice(0, 10) : [];

    const devices = await tb.listDevices();
    const device = devices.find((d) => d.name === deviceName);
    if (!device) return { ok: false, status: 400, error: `TB 设备不存在：${deviceName}` };
    const doc = loadRegistryDoc();
    const existing = doc.assets.find((a) => a.id === id) || null;
    const tbInfo = { deviceId: device.id, assetId: null, assetCreated: false, relationCreated: false, relationRemoved: false };

    // 设备变化时清理旧关系
    if (existing && existing.deviceName && existing.deviceName !== deviceName && existing.tbAssetId && existing.deviceId) {
      try {
        await tb.deleteRelation(existing.tbAssetId, 'ASSET', existing.deviceId, 'DEVICE', 'Contains');
        tbInfo.relationRemoved = true;
      } catch { /* 旧关系不存在时忽略 */ }
    }
    // 查找 / 创建 TB 资产（name = code，type 固定 equipment，label = name）
    let asset = null;
    const found = await tb.listAssets(code);
    asset = found.find((a) => a.name === code) || null;
    if (!asset) {
      asset = await tb.createAsset({ name: code, type: 'equipment', label: name });
      tbInfo.assetCreated = true;
    }
    tbInfo.assetId = asset.id;
    // 设备 ↔ 资产关系（Contains）
    const rels = await tb.listRelations(asset.id, 'ASSET');
    const hasRel = rels.some((r) => r && r.type === 'Contains' && r.to && r.to.entityType === 'DEVICE' && r.to.id === device.id);
    if (!hasRel) {
      await tb.createRelation(asset.id, 'ASSET', device.id, 'DEVICE', 'Contains');
      tbInfo.relationCreated = true;
    }
    const entry = {
      id, code, name, category, deviceName, deviceId: device.id, tbAssetId: asset.id,
      scene: sceneRef, model: modelRef, tags,
      updatedAt: nowIso(), createdAt: existing && existing.createdAt ? existing.createdAt : nowIso(),
    };
    // 内容完全一致时不重写文件 / 不产生新快照（幂等）
    const sameAsExisting = !!existing
      && existing.code === code && existing.name === name && existing.category === category
      && existing.deviceName === deviceName && existing.deviceId === device.id && existing.tbAssetId === asset.id
      && JSON.stringify(existing.scene || null) === JSON.stringify(sceneRef)
      && JSON.stringify(existing.model || null) === JSON.stringify(modelRef)
      && JSON.stringify(existing.tags || []) === JSON.stringify(tags);
    if (sameAsExisting) return { ok: true, asset: existing, tb: tbInfo, version: null, unchanged: true };
    const assets = doc.assets.filter((a) => a.id !== id).concat([entry]);
    const saved = saveRegistryDoc(
      { schemaVersion: GOV_SCHEMA_VERSION, assets },
      { actor, summary: `资产注册表：${existing ? '更新' : '新增'} ${code}（${name}）· 共 ${assets.length} 项` },
    );
    return { ok: true, asset: entry, tb: tbInfo, version: saved.version || null };
  }

  async function removeRegistryAsset(id, { actor = '' } = {}) {
    const doc = loadRegistryDoc();
    const entry = doc.assets.find((a) => a.id === id);
    if (!entry) return { ok: false, status: 404, error: `资产映射不存在：${id}` };
    const tbInfo = { assetDeleted: false, relationsRemoved: 0 };
    if (entry.tbAssetId) {
      try {
        const rels = await tb.listRelations(entry.tbAssetId, 'ASSET');
        for (const r of rels || []) {
          if (r.type === 'Contains' && r.to && r.to.entityType === 'DEVICE') {
            try {
              await tb.deleteRelation(entry.tbAssetId, 'ASSET', r.to.id, 'DEVICE', 'Contains');
              tbInfo.relationsRemoved++;
            } catch { /* ignore */ }
          }
        }
      } catch { /* 资产可能已被手工删除 */ }
      try {
        await tb.deleteAsset(entry.tbAssetId);
        tbInfo.assetDeleted = true;
      } catch (e) {
        if (e.status !== 404) tbInfo.assetDeleteError = e.message;
      }
    }
    const assets = doc.assets.filter((a) => a.id !== id);
    const saved = saveRegistryDoc(
      { schemaVersion: GOV_SCHEMA_VERSION, assets },
      { actor, summary: `资产注册表：删除 ${entry.code}（${entry.name}）· 共 ${assets.length} 项` },
    );
    return { ok: true, removed: entry, tb: tbInfo, version: saved.version || null };
  }

  // ---------------- 治理执行（一次全量扫描窗口） ----------------
  async function runOnce({ now = Date.now(), trigger = 'api' } = {}) {
    const startedMs = Date.now();
    const { rules: allRules } = loadRulesNormalized();
    const enabled = allRules.filter((r) => r.enabled);
    const state = loadState();
    const devices = await tb.listDevices();
    const devByName = new Map(devices.map((d) => [d.name, d]));
    const jobs = [];
    const missingRules = [];
    for (const rule of enabled) {
      const names = rule.device === '*' ? devices.map((d) => d.name) : (devByName.has(rule.device) ? [rule.device] : []);
      if (!names.length) { missingRules.push(rule.id); continue; }
      for (const n of names) jobs.push({ rule, device: devByName.get(n) });
    }
    // 同设备规则合并为一次时序查询
    const byDevice = new Map();
    for (const j of jobs) {
      let g = byDevice.get(j.device.name);
      if (!g) { g = { device: j.device, keys: new Set(), maxWindowMs: 0 }; byDevice.set(j.device.name, g); }
      g.keys.add(j.rule.key);
      g.maxWindowMs = Math.max(g.maxWindowMs, j.rule.windowMs);
    }
    const rawByDevice = new Map();
    const fetchErrors = [];
    for (const [name, g] of byDevice) {
      try {
        const startTs = Math.trunc(now - g.maxWindowMs - 60000);
        const endTs = Math.trunc(now + 5000);
        rawByDevice.set(name, await tb.getTimeseries(g.device.id, [...g.keys], startTs, endTs, 5000));
      } catch (e) {
        fetchErrors.push({ device: name, error: e && e.message ? e.message : String(e) });
      }
    }
    const failedFetch = new Set(fetchErrors.map((f) => f.device));

    const items = [];
    const writes = new Map(); // deviceName -> Map(ts -> { outputKey: value })
    const stateUpdates = new Map(); // deviceName -> { deviceKey: stateEntry }
    const jobKeys = new Set(jobs.map((j) => `${j.rule.id}@${j.device.name}`));
    const nextState = { schemaVersion: GOV_SCHEMA_VERSION, rules: {} };
    for (const [k, v] of Object.entries(state.rules)) if (jobKeys.has(k)) nextState.rules[k] = v;

    for (const j of jobs) {
      const { rule, device } = j;
      if (failedFetch.has(device.name)) continue;
      const rawMap = rawByDevice.get(device.name) || {};
      const keyPoints = (rawMap[rule.key] || [])
        .map((p) => ({ ts: Number(p.ts), value: p.value }))
        .filter((p) => Number.isFinite(p.ts))
        .sort((a, b) => a.ts - b.ts);
      const deviceKey = `${rule.id}@${device.name}`;
      const prev = state.rules[deviceKey] || null;
      const expected = Math.floor(rule.windowMs / rule.expectedIntervalMs) + 1;
      const item = {
        ruleId: rule.id, ruleName: rule.name, device: device.name, key: rule.key, outputKey: rule.outputKey,
        unit: rule.unit, windowMs: rule.windowMs, expectedIntervalMs: rule.expectedIntervalMs,
        expected, observed: 0, governed: 0, anomaly: 0, deadband: 0, aligned: 0, deduped: 0,
        missing: expected, missingRate: 1, anomalyRate: 0, deadbandRate: 0,
        windowStartTs: null, windowEndTs: null, lastRawTs: null,
        lastGovernedTs: prev && prev.lastEmittedTs != null ? prev.lastEmittedTs : null,
        lastGovernedValue: prev && prev.lastEmittedValue != null ? prev.lastEmittedValue : null,
        stale: true, ageMs: null, updatedAt: nowIso(),
      };
      if (keyPoints.length) {
        const anchor = keyPoints[keyPoints.length - 1].ts;
        const windowStart = anchor - rule.windowMs;
        const win = keyPoints.filter((p) => p.ts >= windowStart && p.ts <= anchor);
        const baseline = prev && prev.lastEmittedTs != null && prev.lastEmittedTs < windowStart ? { value: prev.lastEmittedValue } : null;
        const res = applyPipeline(win, rule, baseline);
        item.observed = res.observed;
        item.governed = res.governed;
        item.anomaly = res.anomaly;
        item.deadband = res.deadband;
        item.aligned = res.aligned;
        item.deduped = res.deduped;
        item.missing = Math.max(0, expected - res.observed);
        item.missingRate = round6(item.missing / expected);
        item.anomalyRate = res.observed ? round6(res.anomaly / res.observed) : 0;
        item.deadbandRate = res.observed ? round6(res.deadband / res.observed) : 0;
        item.windowStartTs = windowStart;
        item.windowEndTs = anchor;
        item.lastRawTs = anchor;
        item.ageMs = Math.max(0, now - anchor);
        item.stale = item.ageMs > Math.max(3 * rule.expectedIntervalMs, 5000);
        // 仅写入水印之后的新增治理点（水印在 state.json 持久化，重复运行不会重复写）
        const watermark = prev && prev.lastEmittedTs != null ? prev.lastEmittedTs : -Infinity;
        const fresh = res.emitted.filter((e) => e.ts > watermark);
        if (fresh.length) {
          let wm = writes.get(device.name);
          if (!wm) { wm = new Map(); writes.set(device.name, wm); }
          for (const e of fresh) {
            let vals = wm.get(e.ts);
            if (!vals) { vals = {}; wm.set(e.ts, vals); }
            vals[rule.outputKey] = e.value;
          }
        }
        const prevWm = prev && prev.lastEmittedTs != null ? prev.lastEmittedTs : null;
        const lastPointTs = res.lastEmittedTs != null ? res.lastEmittedTs : null;
        const wmTs = prevWm == null ? lastPointTs : (lastPointTs == null ? prevWm : Math.max(prevWm, lastPointTs));
        if (wmTs != null) {
          const entry = {
            lastEmittedTs: wmTs,
            lastEmittedValue: res.lastEmittedValue != null ? res.lastEmittedValue : item.lastGovernedValue,
            updatedAt: nowIso(),
          };
          let up = stateUpdates.get(device.name);
          if (!up) { up = {}; stateUpdates.set(device.name, up); }
          up[deviceKey] = entry;
          item.lastGovernedTs = wmTs;
          item.lastGovernedValue = entry.lastEmittedValue;
        }
      }
      items.push(item);
    }

    // 回写 TB（同设备同时间戳的多测点合并为一个 values 对象）
    const writeErrors = [];
    let written = 0;
    for (const [name, wmMap] of writes) {
      const dev = devByName.get(name);
      const arr = [...wmMap.entries()].sort((a, b) => a[0] - b[0]).map(([ts, values]) => ({ ts, values }));
      try {
        for (let i = 0; i < arr.length; i += 200) await tb.writeTimeseries(dev.id, arr.slice(i, i + 200));
        written += arr.reduce((n, e) => n + Object.keys(e.values).length, 0);
      } catch (e) {
        writeErrors.push({ device: name, error: e && e.message ? e.message : String(e) });
      }
    }
    const failedWrite = new Set(writeErrors.map((w) => w.device));
    for (const [name, updates] of stateUpdates) {
      if (failedWrite.has(name)) continue; // 回写失败不推进水印，下一轮重试
      Object.assign(nextState.rules, updates);
    }

    let durationMs = Date.now() - startedMs;
    const run = {
      ok: fetchErrors.length === 0 && writeErrors.length === 0,
      trigger, startedAt: new Date(startedMs).toISOString(), durationMs,
      devices: byDevice.size, rules: jobs.length, enabledRules: enabled.length,
      written,
      observed: items.reduce((n, i) => n + i.observed, 0),
      governed: items.reduce((n, i) => n + i.governed, 0),
      anomaly: items.reduce((n, i) => n + i.anomaly, 0),
      deadband: items.reduce((n, i) => n + i.deadband, 0),
      aligned: items.reduce((n, i) => n + i.aligned, 0),
      deduped: items.reduce((n, i) => n + i.deduped, 0),
      missingRules, fetchErrors, writeErrors,
    };
    writeJsonFile(STATE_FILE, nextState);
    writeJsonFile(QUALITY_FILE, { schemaVersion: GOV_SCHEMA_VERSION, updatedAt: nowIso(), lastRun: run, items });
    return run;
  }

  // ---------------- HTTP API ----------------
  async function handle(req, res, url, ctx) {
    const p = url.pathname;
    const method = String(req.method || 'GET').toUpperCase();
    const tenantId = (ctx && ctx.tenantId) || DEFAULT_TENANT;
    const actor = actorOf(ctx);
    try {
      if (p === '/api/governance/rules' && method === 'GET') {
        const doc = loadRulesDoc();
        const norm = normalizeRulesDoc(doc);
        sendJson(res, 200, { ok: true, doc, defaults: norm.defaults, rules: norm.rules, errors: norm.errors, file: 'data/governance/rules.json' });
        return true;
      }
      if (p === '/api/governance/rules' && method === 'PUT') {
        let body;
        try { body = JSON.parse(await readBody(req)); } catch { sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' }); return true; }
        const doc = isPlainObject(body) && body.doc ? body.doc : body;
        const r = saveRulesDoc(doc, { actor });
        if (!r.ok) { sendJson(res, 400, { ok: false, error: '规则校验失败', errors: r.errors }); return true; }
        sendJson(res, 200, { ok: true, doc: r.doc, rules: r.doc.rules, version: r.version });
        return true;
      }
      if (p === '/api/governance/run' && method === 'POST') {
        let body = {};
        try { const t = await readBody(req); if (t) body = JSON.parse(t); } catch { body = {}; }
        try {
          const run = await runOnce({ trigger: (body && body.trigger) || 'api' });
          sendJson(res, run.ok ? 200 : 502, run.ok ? { ok: true, run } : { ok: false, error: '部分设备治理失败，详见 run.fetchErrors / run.writeErrors', run });
        } catch (e) {
          sendJson(res, 502, { ok: false, error: '数据治理执行失败：' + (e && e.message ? e.message : String(e)) });
        }
        return true;
      }
      if (p === '/api/governance/quality' && method === 'GET') {
        const q = loadQuality();
        const device = url.searchParams.get('device') || '';
        const key = url.searchParams.get('key') || '';
        const ruleId = url.searchParams.get('ruleId') || '';
        let items = q.items || [];
        if (device) items = items.filter((i) => i.device === device);
        if (key) items = items.filter((i) => i.key === key);
        if (ruleId) items = items.filter((i) => i.ruleId === ruleId);
        sendJson(res, 200, { ok: true, updatedAt: q.updatedAt || null, lastRun: q.lastRun || null, total: items.length, items });
        return true;
      }
      if (p === '/api/governance/registry' && method === 'GET') {
        const doc = loadRegistryDoc();
        sendJson(res, 200, { ok: true, assets: doc.assets });
        return true;
      }
      if (p === '/api/governance/registry' && method === 'POST') {
        let body;
        try { body = JSON.parse(await readBody(req)); } catch { sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' }); return true; }
        try {
          const r = await upsertRegistryAsset(body, { tenantId, actor });
          if (!r.ok) { sendJson(res, r.status || 400, { ok: false, error: r.error }); return true; }
          sendJson(res, 200, { ok: true, asset: r.asset, tb: r.tb, version: r.version });
        } catch (e) {
          sendJson(res, 502, { ok: false, error: '注册表同步失败：' + (e && e.message ? e.message : String(e)) });
        }
        return true;
      }
      if (p === '/api/governance/registry' && method === 'DELETE') {
        const id = String(url.searchParams.get('id') || '').trim();
        if (!ID_RE.test(id)) { sendJson(res, 400, { ok: false, error: 'id 非法' }); return true; }
        try {
          const r = await removeRegistryAsset(id, { actor });
          if (!r.ok) { sendJson(res, r.status || 400, { ok: false, error: r.error }); return true; }
          sendJson(res, 200, { ok: true, removed: r.removed, tb: r.tb, version: r.version });
        } catch (e) {
          sendJson(res, 502, { ok: false, error: '注册表删除同步失败：' + (e && e.message ? e.message : String(e)) });
        }
        return true;
      }
      if (p === '/api/governance/versions' && method === 'GET') {
        const type = url.searchParams.get('type') || '';
        const target = url.searchParams.get('target') || '';
        const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 50));
        const idx = loadVersionIndex();
        let items = idx.items;
        if (ctx && !ctx.superadmin) items = items.filter((v) => (v.tenantId || DEFAULT_TENANT) === tenantId);
        if (type) items = items.filter((v) => v.type === type);
        if (target) items = items.filter((v) => v.target === target);
        sendJson(res, 200, { ok: true, total: items.length, items: items.slice(0, limit) });
        return true;
      }
      if (p === '/api/governance/versions/restore' && method === 'POST') {
        let body;
        try { body = JSON.parse(await readBody(req)); } catch { sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' }); return true; }
        const v = readVersion(String(body && body.id || ''));
        if (!v) { sendJson(res, 404, { ok: false, error: '版本快照不存在' }); return true; }
        if (v.type === 'scene') {
          const vTenant = v.tenantId || DEFAULT_TENANT;
          if (ctx && !ctx.superadmin && vTenant !== tenantId) { sendJson(res, 403, { ok: false, error: '无权恢复其它租户的场景快照' }); return true; }
          const report = scenes && typeof scenes.validate === 'function' ? scenes.validate(v.content) : { valid: true, errors: [] };
          if (!report.valid) {
            sendJson(res, 400, { ok: false, error: '快照内容未通过当前 schema 校验，未恢复', errors: (report.errors || []).slice(0, 20) });
            return true;
          }
          const dirs = scenes && typeof scenes.dirsFor === 'function' ? scenes.dirsFor(vTenant) : { publicDir: path.join(PROJECT, 'viewer', 'public', 'scenes'), distDir: path.join(PROJECT, 'viewer', 'dist', 'scenes') };
          const text = JSON.stringify(v.content, null, 2) + '\n';
          fs.mkdirSync(dirs.publicDir, { recursive: true });
          fs.writeFileSync(path.join(dirs.publicDir, v.target), text, 'utf8');
          const written = [path.join(dirs.publicDir, v.target)];
          if (fs.existsSync(path.join(PROJECT, 'viewer', 'dist'))) {
            fs.mkdirSync(dirs.distDir, { recursive: true });
            fs.writeFileSync(path.join(dirs.distDir, v.target), text, 'utf8');
            written.push(path.join(dirs.distDir, v.target));
          }
          const snap = recordVersion({ type: 'scene', target: v.target, tenantId: vTenant, content: v.content, summary: `恢复自 ${v.id}（原快照 ${v.ts}）`, actor });
          sendJson(res, 200, { ok: true, restored: { type: 'scene', file: v.target, tenantId: vTenant, written }, version: snap.skipped ? null : snap.version, skipped: !!snap.skipped });
          return true;
        }
        if (v.type === 'rules') {
          const r = saveRulesDoc(v.content, { actor, summary: `恢复自 ${v.id}（原快照 ${v.ts}）` });
          if (!r.ok) { sendJson(res, 400, { ok: false, error: '规则快照校验失败，未恢复', errors: r.errors }); return true; }
          sendJson(res, 200, { ok: true, restored: { type: 'rules', rules: r.doc.rules.length }, version: r.version });
          return true;
        }
        sendJson(res, 400, { ok: false, error: `${v.type} 快照仅支持查看，不支持恢复（注册表需与 TB 资产同步）` });
        return true;
      }
      const verMatch = /^\/api\/governance\/versions\/([^/]+)$/.exec(p);
      if (verMatch && method === 'GET') {
        const v = readVersion(decodeURIComponent(verMatch[1]));
        if (!v) { sendJson(res, 404, { ok: false, error: '版本快照不存在' }); return true; }
        sendJson(res, 200, { ok: true, version: v });
        return true;
      }
      if (verMatch && method === 'DELETE') {
        const id = decodeURIComponent(verMatch[1]);
        const ok = deleteVersion(id);
        if (!ok) { sendJson(res, 404, { ok: false, error: '版本快照不存在' }); return true; }
        sendJson(res, 200, { ok: true, deleted: id });
        return true;
      }
      sendJson(res, 404, { ok: false, error: '未知治理 API' });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err && err.message ? err.message : String(err) });
    }
    return true;
  }

  return {
    handle, runOnce, snapshotScene, saveRulesDoc, saveRegistryDoc,
    loadRulesDoc, loadRulesNormalized, loadRegistryDoc, loadQuality, loadState,
    loadVersionIndex, readVersion, deleteVersion, recordVersion,
    upsertRegistryAsset, removeRegistryAsset,
    paths: { GOV_DIR, RULES_FILE, REGISTRY_FILE, QUALITY_FILE, STATE_FILE, VERSIONS_DIR, VERSIONS_INDEX },
    tb,
  };
}
