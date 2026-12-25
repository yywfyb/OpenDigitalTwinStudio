// M5 仿真 E2E。
// 运行：node tools/verify/verify-simulation.mjs
// 前置：Studio 5190 + ThingsBoard 8080 可用；data/simulation 已 provision（脚本开头会幂等执行 provision-simulation）。
// 覆盖：未登录 401、provision 幂等、种子配置/钩子核对、配置与钩子校验负例、
//       What-if 推演（内置一阶惯性模型：停机 / 无调整 / 基线同步越限 / 起点已满足阈值 / 断电 / 种子场景 live / 外接 HTTP 适配器契约与失败）、
//       阈值越限与 sim.alert 判定、事件钩子（notify 记通知 / 回环 webhook 成功与失败）、
//       只读边界（不改 data/governance、data/analysis，不回写 TB）、离线回放 API（窗口 / 抽稀 / 绑定 / 负例）、
//       多租户隔离（非 default 只读）与 viewer 只读角色、Studio「仿真」面板 UI（推演 / 回放 3D 联动 / 配置 3 子页签 + 截图）。
// 清理：开头调用治理层 POST /api/governance/run 刷新 gov_*（仅治理层回写 TB）；finally 恢复 data/simulation、data/governance、data/analysis 备份，
//       并清理临时租户/用户、本地回环 stub 服务与无头 Chrome。
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { setupStudioAuth, setCdpCookie, loginStudio, resolveCredentials, studioBase } from './lib/studio-auth.mjs';
import { createGovernanceApi } from '../../studio/server/governance.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOGS = path.join(ROOT, 'logs');
const STUDIO_BASE = studioBase();
const SIM_DIR = path.join(ROOT, 'data', 'simulation');
const GOV_DIR = path.join(ROOT, 'data', 'governance');
const ANA_DIR = path.join(ROOT, 'data', 'analysis');
const SIM_BACKUP = path.join(LOGS, 'verify-simulation-backup');
const GOV_BACKUP = path.join(LOGS, 'verify-simulation-gov-backup');
const ANA_BACKUP = path.join(LOGS, 'verify-simulation-ana-backup');
const CONFIG_FILE = path.join(SIM_DIR, 'config.json');
const HOOKS_FILE = path.join(SIM_DIR, 'hooks.json');
const RUNS_FILE = path.join(SIM_DIR, 'runs.json');
const NOTIF_FILE = path.join(SIM_DIR, 'notifications.json');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PROFILE = path.join(LOGS, 'chrome-m5');
const CDP_PORT = 9225;
const STAMP = Date.now().toString(36);
const T1 = `sim-t1-${STAMP}`.slice(0, 32);
const T1_EMAIL = `sim-editor-${STAMP}@local`;
const T1_PW = 'Sim-Editor-Pass-123';

const results = [];
let failures = 0;
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok });
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  · ' + String(detail).slice(0, 300) : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const clone = (o) => JSON.parse(JSON.stringify(o));
const round6 = (v) => Math.round(v * 1e6) / 1e6;
const deepEq = (a, b) => {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((x, i) => deepEq(x, b[i]));
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a); const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    return ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEq(a[k], b[k]));
  }
  return false;
};
function eqNum(a, b, eps = 1e-6) {
  const an = a === null || a === undefined ? null : a;
  const bn = b === null || b === undefined ? null : b;
  if (an === null || bn === null) return an === bn;
  if (typeof an === 'number' || typeof bn === 'number') {
    return typeof an === 'number' && typeof bn === 'number' && Number.isFinite(an) && Number.isFinite(bn) && Math.abs(an - bn) <= eps;
  }
  return an === bn;
}
const isoOk = (s) => typeof s === 'string' && s.length >= 10 && Number.isFinite(Date.parse(s));
function fileHash(f) {
  return fs.existsSync(f) ? crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex') : '';
}
// 目录内容哈希（相对路径 + 文件内容，用于“只读/不落盘”断言）
function hashDir(dir) {
  if (!fs.existsSync(dir)) return '';
  const files = [];
  const walk = (d, rel) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const r = rel ? rel + '/' + ent.name : ent.name;
      if (ent.isDirectory()) walk(path.join(d, ent.name), r);
      else files.push(r);
    }
  };
  walk(dir, '');
  files.sort();
  const h = crypto.createHash('sha256');
  for (const rel of files) {
    h.update(rel + '\0');
    h.update(fs.readFileSync(path.join(dir, rel)));
    h.update('\0');
  }
  return h.digest('hex');
}
function restoreDir(dir, backup) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.cpSync(backup, dir, { recursive: true });
  fs.rmSync(backup, { recursive: true, force: true });
}

// ============================================================
// 独立参考实现（逐字镜像 studio/server/simulation.mjs 的纯函数，仅用于计算期望值）
// ============================================================
const MODEL_DEFAULTS = {
  thermal: { tau: 120, gain: 0.6, bias: 24, min: -20, max: 150, unit: '°C' },
  speed: { tau: 10, gain: 20, bias: 0, min: 0, max: 3000, unit: 'rpm' },
  pressure: { tau: 60, gain: 1, bias: 0, min: 0, max: 150, unit: 'kPa' },
};
const pick = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

function refSlope(points) {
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

function refSimLag({ y0, baseTs, dtMs, steps, params, drive }) {
  const pts = [{ ts: baseTs, v: round6(y0) }];
  const dtSec = dtMs / 1000;
  let y = y0;
  for (let k = 1; k <= steps; k += 1) {
    const target = params.bias + params.gain * drive;
    y += (dtSec / params.tau) * (target - y);
    if (y > params.max) y = params.max;
    if (y < params.min) y = params.min;
    pts.push({ ts: baseTs + k * dtMs, v: round6(y) });
  }
  return pts;
}

function refCompare(target, baseline, scenario, baseTs, dtMs) {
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

// 只读 TB 取 gov_* 序列（与 doWhatIf 相同过滤/窗口口径）
async function refSeries(tb, dev, key, anchorTsVal = null, lookbackMs = 60000, fetchWindowMs = 900000) {
  const fetchEnd = anchorTsVal !== null ? anchorTsVal + 1 : Date.now() + 5000;
  const seriesMap = await tb.getTimeseries(dev.id, [key], fetchEnd - fetchWindowMs, fetchEnd, 5000);
  const rawPts = Array.isArray(seriesMap && seriesMap[key]) ? seriesMap[key] : [];
  const pts = rawPts
    .map((p) => ({ ts: Number(p.ts), v: Number(p.value) }))
    .filter((p) => Number.isFinite(p.ts) && Number.isFinite(p.v) && p.ts <= fetchEnd && (anchorTsVal === null || p.ts <= anchorTsVal))
    .sort((a, b) => a.ts - b.ts);
  if (!pts.length) return null;
  const anchor = pts[pts.length - 1];
  let win = pts.filter((p) => p.ts >= anchor.ts - lookbackMs);
  if (win.length > 240) win = win.slice(win.length - 240);
  const slope = refSlope(win);
  return { pts, anchor, win, y0: anchor.v, slope, baseTs: anchor.ts };
}

function refTarget(ref, target, dtMs, steps) {
  const y0 = ref.anchor.v;
  const baseTs = ref.anchor.ts;
  const md = MODEL_DEFAULTS[target.model] || MODEL_DEFAULTS.thermal;
  const baseParams = {
    tau: pick(target.params.tau, md.tau), gain: pick(target.params.gain, md.gain), bias: pick(target.params.bias, md.bias),
    min: pick(target.params.min, md.min), max: pick(target.params.max, md.max),
  };
  const adj = target.adjustments || {};
  const scnParams = { ...baseParams, ...(adj.params || {}) };
  let baseDrive = baseParams.gain > 0 ? (y0 - baseParams.bias + baseParams.tau * ref.slope) / baseParams.gain : 0;
  baseDrive = Math.min(100, Math.max(0, baseDrive));
  let scnDrive;
  if (adj.drive !== undefined) scnDrive = adj.drive;
  else if (adj.state === 'off') scnDrive = 0;
  else scnDrive = baseDrive * (adj.driveScale === undefined ? 1 : adj.driveScale) + (adj.driveDelta === undefined ? 0 : adj.driveDelta);
  scnDrive = Math.min(100, Math.max(0, scnDrive));
  const baseline = refSimLag({ y0, baseTs, dtMs, steps, params: baseParams, drive: baseDrive });
  const scenario = refSimLag({ y0, baseTs, dtMs, steps, params: scnParams, drive: scnDrive });
  const compare = refCompare(target, baseline, scenario, baseTs, dtMs);
  return {
    initial: round6(y0), anchorTs: baseTs, slopePerSec: round6(ref.slope), windowPoints: ref.win.length,
    baseParams, scenarioParams: scnParams, adjustments: adj,
    baseDrive: round6(baseDrive), scenarioDrive: round6(scnDrive),
    baseline, scenario, compare,
  };
}

function trajOk(got, exp) {
  if (!Array.isArray(got) || !Array.isArray(exp) || got.length !== exp.length) return false;
  return got.every((p, i) => p && p.ts === exp[i].ts && typeof p.v === 'number' && Math.abs(p.v - exp[i].v) <= 1e-9);
}
function compareOk(got, exp) {
  if (!got || !exp) return false;
  const numKeys = ['initial', 'finalBaseline', 'finalScenario', 'finalDelta', 'finalDeltaPct', 'maxAbsDelta', 'maxAbsDeltaIndex', 'baselineMin', 'baselineMax', 'scenarioMin', 'scenarioMax', 'alertCount'];
  if (!numKeys.every((k) => eqNum(got[k], exp[k]))) return false;
  if (got.alert !== exp.alert) return false;
  if (!Array.isArray(got.thresholds) || !Array.isArray(exp.thresholds) || got.thresholds.length !== exp.thresholds.length) return false;
  if (!Array.isArray(got.crossings) || !Array.isArray(exp.crossings) || got.crossings.length !== exp.crossings.length) return false;
  const thNum = ['value', 'scenarioIndex', 'scenarioTs', 'scenarioValue', 'baselineIndex', 'baselineFirstIdx', 'baselineValue', 'deltaVsBaseline'];
  for (let i = 0; i < exp.thresholds.length; i += 1) {
    const g = got.thresholds[i]; const e = exp.thresholds[i];
    if (g.op !== e.op || g.level !== e.level || g.label !== e.label) return false;
    if (g.scenarioCrossed !== e.scenarioCrossed || g.baselineCrossed !== e.baselineCrossed || g.alert !== e.alert) return false;
    if (!thNum.every((k) => eqNum(g[k], e[k]))) return false;
  }
  const crNum = ['threshold', 'index', 'ts', 'value', 'baselineValue', 'deltaVsBaseline'];
  for (let i = 0; i < exp.crossings.length; i += 1) {
    const g = got.crossings[i]; const e = exp.crossings[i];
    if (g.op !== e.op || g.level !== e.level || g.label !== e.label || g.alert !== e.alert) return false;
    if (!crNum.every((k) => eqNum(g[k], e[k]))) return false;
  }
  return true;
}
function targetCoreOk(got, exp) {
  if (!got || !exp) return false;
  return eqNum(got.initial, exp.initial) && eqNum(got.anchorTs, exp.anchorTs) && eqNum(got.slopePerSec, exp.slopePerSec) &&
    eqNum(got.windowPoints, exp.windowPoints) && deepEq(got.baseParams, exp.baseParams) && deepEq(got.scenarioParams, exp.scenarioParams) &&
    deepEq(got.adjustments, exp.adjustments) && eqNum(got.baseDrive, exp.baseDrive) && eqNum(got.scenarioDrive, exp.scenarioDrive) &&
    trajOk(got.baseline, exp.baseline) && trajOk(got.scenario, exp.scenario) && compareOk(got.compare, exp.compare);
}
async function replayRef(tb, dev, key, from, to, maxPoints = 2000) {
  const seriesMap = await tb.getTimeseries(dev.id, [key], from, to, 5000);
  const rawPts = Array.isArray(seriesMap && seriesMap[key]) ? seriesMap[key] : [];
  const pts = rawPts
    .map((p) => ({ ts: Number(p.ts), v: Number(p.value) }))
    .filter((p) => Number.isFinite(p.ts) && Number.isFinite(p.v) && p.ts >= from && p.ts <= to)
    .sort((a, b) => a.ts - b.ts);
  const total = pts.length;
  let sampled = pts;
  if (total > maxPoints) {
    sampled = [];
    for (let i = 0; i < maxPoints; i += 1) sampled.push(pts[Math.round((i * (total - 1)) / (maxPoints - 1))]);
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
  return { total, count: sampled.length, limited: total > sampled.length, stepMs, points: sampled.map((p) => ({ ts: p.ts, v: round6(p.v) })), stats };
}
function replayOk(got, ref) {
  if (!got || !ref) return false;
  if (got.count !== ref.count || got.total !== ref.total || got.limited !== ref.limited || got.stepMs !== ref.stepMs) return false;
  if (!trajOk(got.points, ref.points)) return false;
  if (ref.stats === null) return got.stats === null;
  if (!got.stats) return false;
  return ['first', 'last', 'min', 'max', 'mean', 'firstTs', 'lastTs', 'durationMs'].every((k) => eqNum(got.stats[k], ref.stats[k]));
}
const HOOK_TPL = '[仿真][{{level}}] {{name}} · {{device}} {{key}} 推演越限 {{value}}（阈值 {{threshold}}，基线 {{baselineValue}}）· {{type}}';
const seedTemplate = (ev) => `[仿真][${ev.level}] ${ev.name} · ${ev.device} ${ev.key} 推演越限 ${ev.value}（阈值 ${ev.threshold}，基线 ${ev.baselineValue}）· ${ev.type}`;
function notifOk(n, ev, run) {
  if (!n || !ev || !run) return false;
  return /^snt-/.test(n.id) && isoOk(n.at) && n.type === 'sim.alert' && n.level === ev.level && n.device === ev.device && n.key === ev.key &&
    n.scenarioId === run.scenarioId && n.scenarioName === run.name && n.hookId === 'h-sim-alert-notify' && n.hookName === '推演预警记通知' &&
    n.source === 'notify' && n.eventId === ev.id && n.message === seedTemplate(ev);
}

const mkTarget = (over = {}) => ({
  id: 't-rpm', device: 'Modbus-Motor-01', key: 'gov_rpm', model: 'speed', unit: 'rpm',
  params: { tau: 8, gain: 20, bias: 0, min: 0, max: 2000 }, adjustments: {}, thresholds: [], ...over,
});
const mkScenario = (over = {}) => ({ id: 'e2e-inline', name: 'E2E 内联场景', dtMs: 1000, steps: 5, targets: [mkTarget()], ...over });

fs.mkdirSync(LOGS, { recursive: true });

// ============================================================
// 种子期望（完整 deepEqual）
// ============================================================
const SEED_DEFAULTS = { dtMs: 2000, steps: 30, provider: 'builtin', lookbackMs: 60000, fetchWindowMs: 900000, replayWindowMs: 900000, replayMaxPoints: 2000 };
const SEED_PROVIDERS = [
  { id: 'builtin', kind: 'builtin', name: '内置轻量模型（一阶惯性）', enabled: true },
  { id: 'http', kind: 'http', name: '外接 HTTP 仿真适配器（dt-simulation-adapter/v1，FMU 可经 HTTP 网关接入）', enabled: false, url: 'http://127.0.0.1:8099/simulate', timeoutMs: 3000 },
];
const SEED_IDS = ['s-motor-load-half', 's-pump-stop', 's-tank-level-high', 's-tank-temp-ambient'];
const SEED_SCENARIOS_EXP = [
  {
    id: 's-motor-load-half', name: '电机降载 50%（转速 / 温度推演）',
    description: 'Modbus-Motor-01 负荷降至当前 50%：转速向新稳态衰减、绕组温度回落（与基线对比）',
    enabled: true, provider: 'builtin', dtMs: 2000, steps: 20,
    targets: [
      { id: 't-motor-rpm', device: 'Modbus-Motor-01', key: 'gov_rpm', model: 'speed', unit: 'rpm', params: { tau: 8, gain: 20, bias: 0, min: 0, max: 2000 }, adjustments: { driveScale: 0.5 }, thresholds: [] },
      { id: 't-motor-temp', device: 'Modbus-Motor-01', key: 'gov_temperature', model: 'thermal', unit: '°C', params: { tau: 120, gain: 0.6, bias: 24, min: -20, max: 150 }, adjustments: { driveScale: 0.5 }, thresholds: [] },
    ],
  },
  {
    id: 's-pump-stop', name: '泵停机（转速衰减 / 温度回落）',
    description: 'Opcua-Pump-01 停机（state=off → 驱动 0）：转速惯性衰减至 0（低于 500 rpm 预警），温度向环境回落',
    enabled: true, provider: 'builtin', dtMs: 1000, steps: 30,
    targets: [
      { id: 't-pump-rpm', device: 'Opcua-Pump-01', key: 'gov_rpm', model: 'speed', unit: 'rpm', params: { tau: 6, gain: 22, bias: 0, min: 0, max: 2500 }, adjustments: { state: 'off' }, thresholds: [{ op: 'lt', value: 500, level: 'warning', label: '转速过低' }] },
      { id: 't-pump-temp', device: 'Opcua-Pump-01', key: 'gov_temperature', model: 'thermal', unit: '°C', params: { tau: 90, gain: 0.5, bias: 23, min: -20, max: 150 }, adjustments: { state: 'off' }, thresholds: [] },
    ],
  },
  {
    id: 's-tank-level-high', name: '储罐进液 +50（液位越限演练）',
    description: 'Tank-01 进液驱动上调：液位按一阶积放向新稳态上升，越过 90% 预警阈值（场景越限而基线未越限时记 sim.alert）',
    enabled: true, provider: 'builtin', dtMs: 2000, steps: 30,
    targets: [
      { id: 't-tank-level', device: 'Tank-01', key: 'gov_level', model: 'pressure', unit: '%', params: { tau: 20, gain: 1, bias: 0, min: 0, max: 100 }, adjustments: { driveDelta: 50 }, thresholds: [{ op: 'gt', value: 90, level: 'warning', label: '液位过高' }] },
    ],
  },
  {
    id: 's-tank-temp-ambient', name: '储罐环境升温 +8°C',
    description: 'Tank-01 环境温度（bias）上调 8°C：罐温按一阶热平衡缓慢上升',
    enabled: true, provider: 'builtin', dtMs: 5000, steps: 24,
    targets: [
      { id: 't-tank-temp', device: 'Tank-01', key: 'gov_temperature', model: 'thermal', unit: '°C', params: { tau: 300, gain: 0.5, bias: 24, min: -20, max: 150 }, adjustments: { params: { bias: 32 } }, thresholds: [] },
    ],
  },
];
const SEED_HOOKS_EXP = [{
  id: 'h-sim-alert-notify', name: '推演预警记通知', enabled: true, on: ['sim.alert'], levels: ['warning', 'critical'],
  devices: [], scenarios: [], action: { type: 'notify', message: HOOK_TPL },
}];
const BINDING_KEYS = ['assetId', 'name', 'sceneFile', 'nodeId'];
const bindOf = (assetId, name, nodeId) => ({ assetId, name, sceneFile: 'gateway-lab.scene.json', nodeId });

// ---------------- 未登录 401（原生 fetch，尚未包装会话） ----------------
const uCfg = await fetch(`${STUDIO_BASE}/api/simulation/config`);
const uWhatIf = await fetch(`${STUDIO_BASE}/api/simulation/whatif`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
const uReplay = await fetch(`${STUDIO_BASE}/api/simulation/replay?device=Modbus-Motor-01&key=gov_rpm`);
const uRuns = await fetch(`${STUDIO_BASE}/api/simulation/runs`);
const uHooks = await fetch(`${STUDIO_BASE}/api/simulation/hooks`);
check('未登录访问 /api/simulation/*（config / whatif / replay / runs / hooks）→ 401',
  [uCfg, uWhatIf, uReplay, uRuns, uHooks].every((r) => r.status === 401),
  `config=${uCfg.status} whatif=${uWhatIf.status} replay=${uReplay.status} runs=${uRuns.status} hooks=${uHooks.status}`);

// ---------------- 鉴权（宿主 fetch 自动带会话 + x-dt-studio） ----------------
const AUTH = await setupStudioAuth();
async function api(pathname, opts = {}) {
  const res = await fetch(STUDIO_BASE + pathname, { cache: 'no-store', ...opts });
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  if (!res.ok || (body && body.ok === false)) {
    const err = new Error((body && (body.error || (body.errors && body.errors[0]))) || `HTTP ${res.status}`);
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body;
}
const jsonReq = (method, payload) => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: typeof payload === 'string' ? payload : JSON.stringify(payload),
});
async function apiRaw(pathname, opts = {}) {
  const res = await fetch(STUDIO_BASE + pathname, { cache: 'no-store', ...opts });
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  return { status: res.status, body };
}
// 以显式会话执行（指定 sid 的 Cookie + CSRF 头）
async function rawAs(sid, pathname, { method = 'GET', body } = {}) {
  const headers = { cookie: `dt_studio_sid=${sid}`, 'x-dt-studio': '1' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(STUDIO_BASE + pathname, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, cache: 'no-store' });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

let cdp = null;
let chrome = null;
let stubServer = null;
let simBackupDone = false;
let govBackupDone = false;
let anaBackupDone = false;
let createdT1 = false;

try {
  // ======== 0) 备份 + provision（幂等） ========
  fs.rmSync(SIM_BACKUP, { recursive: true, force: true });
  fs.rmSync(GOV_BACKUP, { recursive: true, force: true });
  fs.rmSync(ANA_BACKUP, { recursive: true, force: true });
  if (fs.existsSync(SIM_DIR)) { fs.cpSync(SIM_DIR, SIM_BACKUP, { recursive: true }); simBackupDone = true; }
  if (fs.existsSync(GOV_DIR)) { fs.cpSync(GOV_DIR, GOV_BACKUP, { recursive: true }); govBackupDone = true; }
  if (fs.existsSync(ANA_DIR)) { fs.cpSync(ANA_DIR, ANA_BACKUP, { recursive: true }); anaBackupDone = true; }

  const gov = createGovernanceApi({ projectDir: ROOT });
  const tb = gov.tb;
  await tb.login();

  const provRun = () => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'provision-simulation.mjs')], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
  const prov1 = provRun();
  let p1 = null; try { p1 = JSON.parse(prov1.stdout); } catch { p1 = null; }
  check('simulation:provision 首次运行成功（4 场景 / 1 钩子 / 2 provider，builtin 启用、http 默认停用）',
    prov1.status === 0 && p1?.ok === true && p1.scenarios?.total === 4 && p1.hooks?.total === 1 && p1.providers?.length === 2 &&
    p1.providers[0]?.id === 'builtin' && p1.providers[0]?.enabled === true && p1.providers[1]?.id === 'http' && p1.providers[1]?.enabled === false,
    `status=${prov1.status} out=${String(prov1.stdout || '').slice(0, 160)} err=${String(prov1.stderr || '').slice(0, 120)}`);
  const prov2 = provRun();
  let p2 = null; try { p2 = JSON.parse(prov2.stdout); } catch { p2 = null; }
  check('simulation:provision 幂等（第二次 added 为空、unchanged=true）',
    prov2.status === 0 && p2?.ok === true && Array.isArray(p2.scenarios?.added) && p2.scenarios.added.length === 0 &&
    Array.isArray(p2.hooks?.added) && p2.hooks.added.length === 0 && p2.scenarios?.unchanged === true && p2.hooks?.unchanged === true,
    `status=${prov2.status} out=${String(prov2.stdout || '').slice(0, 160)}`);
  if (!simBackupDone && fs.existsSync(SIM_DIR)) { fs.cpSync(SIM_DIR, SIM_BACKUP, { recursive: true }); simBackupDone = true; }

  const cfg0 = await api('/api/simulation/config');
  check('GET /api/simulation/config：种子 4 场景 / 2 provider / defaults 完整且顺序一致，errors=[]',
    cfg0.ok === true && deepEq(cfg0.defaults, SEED_DEFAULTS) && deepEq(cfg0.providers, SEED_PROVIDERS) &&
    Array.isArray(cfg0.scenarios) && cfg0.scenarios.length === 4 && deepEq(cfg0.scenarios, SEED_SCENARIOS_EXP) &&
    Array.isArray(cfg0.errors) && cfg0.errors.length === 0 && cfg0.file === 'data/simulation/config.json' && cfg0.config?.schemaVersion === 1,
    JSON.stringify({ ids: (cfg0.scenarios || []).map((s) => s.id), providers: (cfg0.providers || []).map((p) => p.id), errs: cfg0.errors }));
  const models = cfg0.models || [];
  const modelExtraOk = (kind, keys) => models.some((m) => m.kind === kind && keys.every((k) => typeof m.defaults[k] === 'number'));
  check('GET config 的 models：6 种（thermal / speed / pressure + secondOrder / fopdt / pid；unit 为字符串 / defaults / description 非空，新模型含 zeta / delayMs / kp·ki·kd）',
    models.length === 6 && deepEq(models.map((m) => m.kind), ['thermal', 'speed', 'pressure', 'secondOrder', 'fopdt', 'pid']) &&
    models.every((m) => typeof m.unit === 'string' && m.defaults && ['tau', 'gain', 'bias', 'min', 'max'].every((k) => typeof m.defaults[k] === 'number') && typeof m.description === 'string' && m.description.length > 0) &&
    modelExtraOk('secondOrder', ['zeta']) && modelExtraOk('fopdt', ['delayMs']) && modelExtraOk('pid', ['kp', 'ki', 'kd']),
    JSON.stringify(models.map((m) => m.kind)));
  const hk0 = await api('/api/simulation/hooks');
  check('GET /api/simulation/hooks：种子 1 条 notify 钩子（完整匹配），errors=[]',
    hk0.ok === true && Array.isArray(hk0.hooks) && hk0.hooks.length === 1 && deepEq(hk0.hooks, SEED_HOOKS_EXP) &&
    Array.isArray(hk0.errors) && hk0.errors.length === 0 && hk0.file === 'data/simulation/hooks.json',
    JSON.stringify(hk0.hooks).slice(0, 200));
  const seedDoc = { schemaVersion: 1, defaults: clone(cfg0.defaults), providers: clone(cfg0.providers), scenarios: clone(cfg0.scenarios) };
  const hooksDoc0 = { schemaVersion: 1, hooks: clone(hk0.hooks) };

  // 清空推演/通知文件，作为计数基线（结尾备份恢复会还原）
  const emptyDoc = { schemaVersion: 1, updatedAt: null, items: [] };
  fs.writeFileSync(RUNS_FILE, JSON.stringify(emptyDoc, null, 2) + '\n', 'utf8');
  fs.writeFileSync(NOTIF_FILE, JSON.stringify(emptyDoc, null, 2) + '\n', 'utf8');
  const runsZero = await api('/api/simulation/runs');
  const notifZero = await api('/api/simulation/notifications');
  check('空 runs.json / notifications.json 基线：total=0、items=[]、updatedAt=null',
    runsZero.total === 0 && runsZero.updatedAt === null && Array.isArray(runsZero.items) && runsZero.items.length === 0 &&
    notifZero.total === 0 && notifZero.updatedAt === null && Array.isArray(notifZero.items) && notifZero.items.length === 0,
    JSON.stringify({ runs: runsZero.total, notifs: notifZero.total }));

  // 开头调用治理层刷新 gov_*（仅治理层回写 TB）
  const govPrep = await api('/api/governance/run', jsonReq('POST', { trigger: 'e2e-sim-prep' }));
  check('开头治理层运行（trigger=e2e-sim-prep）刷新 gov_* 成功', govPrep.ok === true && govPrep.run?.ok === true, `ok=${govPrep.run?.ok}`);

  const cfgFileHash0 = fileHash(CONFIG_FILE);
  const hooksFileHash0 = fileHash(HOOKS_FILE);
  const govHash0 = hashDir(GOV_DIR);
  const anaHash0 = hashDir(ANA_DIR);
  const devs = await tb.listDevices();
  const devByName = new Map(devs.map((d) => [d.name, d]));
  const motorDev = devByName.get('Modbus-Motor-01');
  const pumpDev = devByName.get('Opcua-Pump-01');
  const tankDev = devByName.get('Tank-01');
  check('TB 设备存在：Modbus-Motor-01 / Opcua-Pump-01 / Tank-01', !!motorDev && !!pumpDev && !!tankDev,
    JSON.stringify({ motor: !!motorDev, pump: !!pumpDev, tank: !!tankDev }));

  const anchorProbe = await tb.getTimeseries(motorDev.id, ['gov_rpm'], Date.now() - 600000, Date.now() + 5000, 5000);
  const anchorTs = Math.max(0, ...(anchorProbe.gov_rpm || []).map((p) => Number(p.ts)).filter(Number.isFinite));
  check('治理刷新后 gov_rpm 新鲜（存在 10 分钟内新点，作为推演锚点）', anchorTs > 0 && Date.now() - anchorTs < 600000, `anchorTs=${anchorTs} age=${Date.now() - anchorTs}ms`);
  const rpmPts = await refSeries(tb, motorDev, 'gov_rpm', anchorTs);
  const tempPts = await refSeries(tb, motorDev, 'gov_temperature', anchorTs);
  check('参考序列：Modbus-Motor-01 gov_rpm / gov_temperature 在 anchorTs 及之前均有数据',
    !!rpmPts && !!tempPts && rpmPts.anchor.ts === anchorTs && rpmPts.y0 === rpmPts.anchor.v && rpmPts.win.length >= 1 && tempPts.win.length >= 1,
    JSON.stringify({ anchorTs, rpmAnchor: rpmPts?.anchor.ts, rpmWin: rpmPts?.win.length, tempAnchor: tempPts?.anchor.ts, tempWin: tempPts?.win.length }));

  // ======== 2) 配置校验负例（PUT /api/simulation/config → 400 + errors；文件不变） ========
  async function expectCfgReject(label, mutate, substr) {
    const doc = clone(seedDoc);
    mutate(doc);
    const r = await apiRaw('/api/simulation/config', jsonReq('PUT', doc));
    const errs = Array.isArray(r.body?.errors) ? r.body.errors : [];
    const text = errs.join(' | ');
    check(`配置负例：${label} → 400`, r.status === 400 && r.body?.ok === false && r.body?.error === '仿真配置校验失败' && errs.length > 0 && text.includes(substr),
      `status=${r.status} err=${String(r.body?.error || '').slice(0, 60)} errs=${text.slice(0, 160)}`);
  }
  await expectCfgReject('场景 id 非法', (d) => { d.scenarios[0].id = 'bad id!'; }, 'id 非法');
  await expectCfgReject('测点不是 gov_* 前缀', (d) => { d.scenarios[0].targets[0].key = 'rpm'; }, 'key 必须是治理后测点');
  await expectCfgReject('未知模型', (d) => { d.scenarios[0].targets[0].model = 'quantum'; }, 'model 仅支持');
  await expectCfgReject('steps=0', (d) => { d.scenarios[0].steps = 0; }, 'steps 必须是 1..240 的整数');
  await expectCfgReject('steps=241', (d) => { d.scenarios[0].steps = 241; }, 'steps 必须是 1..240 的整数');
  await expectCfgReject('dtMs=100（过小）', (d) => { d.scenarios[0].dtMs = 100; }, 'dtMs 必须是 500..60000 的整数');
  await expectCfgReject('dtMs=70000（过大）', (d) => { d.scenarios[0].dtMs = 70000; }, 'dtMs 必须是 500..60000 的整数');
  await expectCfgReject('dtMs=1500.5（非整数）', (d) => { d.scenarios[0].dtMs = 1500.5; }, 'dtMs 必须是 500..60000 的整数');
  await expectCfgReject('targets 为空', (d) => { d.scenarios[0].targets = []; }, 'targets 必须是非空数组');
  await expectCfgReject('targets 超过 4 个', (d) => { d.scenarios[0].targets = Array.from({ length: 5 }, (_, i) => ({ ...clone(d.scenarios[0].targets[0]), id: `t-x-${i}` })); }, 'targets 数量上限 4');
  await expectCfgReject('未知参数 flux', (d) => { d.scenarios[0].targets[0].params.flux = 1; }, 'flux 是未知参数');
  await expectCfgReject('tau 超范围（0）', (d) => { d.scenarios[0].targets[0].params.tau = 0; }, 'tau 超出范围 [1, 3600]');
  await expectCfgReject('min >= max', (d) => { d.scenarios[0].targets[0].params.min = 100; d.scenarios[0].targets[0].params.max = 50; }, 'max 必须大于 min');
  await expectCfgReject('state=off 同时设 driveDelta', (d) => { d.scenarios[1].targets[0].adjustments = { state: 'off', driveDelta: 10 }; }, 'state=off 时不能同时设置');
  await expectCfgReject('drive 与 driveScale 同时设', (d) => { d.scenarios[0].targets[0].adjustments = { drive: 10, driveScale: 2 }; }, 'drive 与 driveDelta / driveScale 不能同时设置');
  await expectCfgReject('未知调整项 turbo', (d) => { d.scenarios[0].targets[0].adjustments = { turbo: 1 }; }, 'turbo 是未知调整项');
  await expectCfgReject('阈值 op 非法', (d) => { d.scenarios[1].targets[0].thresholds = [{ op: 'between', value: 1 }]; }, 'op 仅支持 gt / lt');
  await expectCfgReject('阈值 value 非数字', (d) => { d.scenarios[1].targets[0].thresholds = [{ op: 'gt', value: '90' }]; }, 'value 必须是数字');
  await expectCfgReject('阈值 level 非法', (d) => { d.scenarios[1].targets[0].thresholds = [{ op: 'gt', value: 90, level: 'fatal' }]; }, 'level 仅支持 info / warning / critical');
  await expectCfgReject('阈值超过 4 个', (d) => { d.scenarios[1].targets[0].thresholds = Array.from({ length: 5 }, (_, i) => ({ op: 'gt', value: i + 1, level: 'info', label: `t${i}` })); }, 'thresholds 数量上限 4');
  await expectCfgReject('http provider 外部主机', (d) => { d.providers[1].url = 'http://evil.example/x'; }, '回环');
  await expectCfgReject('http provider 含凭据', (d) => { d.providers[1].url = 'http://user:pw@127.0.0.1:8099/x'; }, '不允许包含凭据');
  await expectCfgReject('builtin 被停用', (d) => { d.providers[0].enabled = false; }, 'builtin 必须启用');
  await expectCfgReject('缺少 builtin provider', (d) => { d.providers = [d.providers[1]]; }, '必须包含 builtin');
  await expectCfgReject('provider kind 非法', (d) => { d.providers[1].kind = 'fmu'; }, 'kind 仅支持 builtin / http');
  await expectCfgReject('provider timeoutMs 过小', (d) => { d.providers[1].timeoutMs = 50; }, 'timeoutMs 必须是 200..10000 的整数');
  await expectCfgReject('场景引用未配置 provider', (d) => { d.scenarios[0].provider = 'ghost'; }, '未配置的 provider');
  await expectCfgReject('场景 id 重复', (d) => { d.scenarios[1].id = d.scenarios[0].id; }, 'id 重复');
  await expectCfgReject('schemaVersion=2', (d) => { d.schemaVersion = 2; }, 'schemaVersion 仅支持 1');
  await expectCfgReject('defaults.replayMaxPoints=1', (d) => { d.defaults.replayMaxPoints = 1; }, 'defaults.replayMaxPoints 必须是 2..5000 的整数');

  const cfgArr = await apiRaw('/api/simulation/config', jsonReq('PUT', []));
  check('配置负例：请求体为数组 → 400（仿真配置必须是 JSON 对象）',
    cfgArr.status === 400 && cfgArr.body?.ok === false && cfgArr.body?.error === '仿真配置校验失败' && Array.isArray(cfgArr.body?.errors) && cfgArr.body.errors.some((e) => String(e).includes('仿真配置必须是 JSON 对象')),
    JSON.stringify(cfgArr.body).slice(0, 160));
  const cfgBadJson = await apiRaw('/api/simulation/config', jsonReq('PUT', '{oops'));
  check('配置负例：非法 JSON → 400（请求体不是合法 JSON）', cfgBadJson.status === 400 && cfgBadJson.body?.ok === false && cfgBadJson.body?.error === '请求体不是合法 JSON', JSON.stringify(cfgBadJson.body).slice(0, 120));
  const cfgAfterNeg = await api('/api/simulation/config');
  check('配置负例后 config.json 哈希不变且 GET config 仍为种子 4 场景 / 2 provider',
    fileHash(CONFIG_FILE) === cfgFileHash0 && cfgAfterNeg.scenarios.length === 4 && cfgAfterNeg.providers.length === 2 && deepEq(cfgAfterNeg.scenarios, SEED_SCENARIOS_EXP));

  // ======== 3) 钩子校验负例（PUT /api/simulation/hooks → 400 + errors；文件不变） ========
  async function expectHooksReject(label, mutate, substr) {
    const doc = clone(hooksDoc0);
    mutate(doc);
    const r = await apiRaw('/api/simulation/hooks', jsonReq('PUT', doc));
    const errs = Array.isArray(r.body?.errors) ? r.body.errors : [];
    const text = errs.join(' | ');
    check(`钩子负例：${label} → 400`, r.status === 400 && r.body?.ok === false && r.body?.error === '仿真钩子校验失败' && errs.length > 0 && text.includes(substr),
      `status=${r.status} errs=${text.slice(0, 160)}`);
  }
  await expectHooksReject('on 含未知事件', (d) => { d.hooks[0].on = ['foo.event']; }, 'on 仅支持 sim.alert / sim.run.completed');
  await expectHooksReject('on 为空', (d) => { d.hooks[0].on = []; }, 'on 必须是非空数组');
  await expectHooksReject('notify message 为空', (d) => { d.hooks[0].action.message = ''; }, 'action.message 必填');
  await expectHooksReject('action.type 非法', (d) => { d.hooks[0].action = { type: 'script' }; }, 'action.type 必须是 notify / webhook 之一');
  await expectHooksReject('action 非对象', (d) => { d.hooks[0].action = null; }, 'action 必须是对象');
  await expectHooksReject('webhook 外部主机', (d) => { d.hooks[0].action = { type: 'webhook', url: 'http://evil.example/hook' }; }, '回环');
  await expectHooksReject('levels 非法', (d) => { d.hooks[0].levels = ['fatal']; }, 'levels 仅支持 info / warning / critical');
  await expectHooksReject('devices 含非法设备名', (d) => { d.hooks[0].devices = ['bad device!']; }, '含非法设备名');
  await expectHooksReject('钩子 id 重复', (d) => { d.hooks.push(clone(d.hooks[0])); }, 'id 重复');
  await expectHooksReject('hooks 不是数组', (d) => { d.hooks = {}; }, 'hooks 必须是数组');
  const hkBadJson = await apiRaw('/api/simulation/hooks', jsonReq('PUT', '{oops'));
  check('钩子负例：非法 JSON → 400（请求体不是合法 JSON）', hkBadJson.status === 400 && hkBadJson.body?.error === '请求体不是合法 JSON', JSON.stringify(hkBadJson.body).slice(0, 120));
  const hkAfterNeg = await api('/api/simulation/hooks');
  check('钩子负例后 hooks.json 哈希不变且 GET hooks 仍 1 条', fileHash(HOOKS_FILE) === hooksFileHash0 && hkAfterNeg.hooks.length === 1 && hkAfterNeg.errors.length === 0);

  // ======== 4) What-if 负例与停用场景（不改 runs/notifications/config） ========
  const runsHash0 = fileHash(RUNS_FILE);
  const notifHash0 = fileHash(NOTIF_FILE);
  async function expectWhatIfFail(label, body, status, substr) {
    const r = await apiRaw('/api/simulation/whatif', jsonReq('POST', body));
    const parts = [String(r.body?.error || '')];
    if (Array.isArray(r.body?.errors)) parts.push(...r.body.errors.map(String));
    const text = parts.join(' | ');
    const subs = Array.isArray(substr) ? substr : [substr];
    check(`whatif 负例：${label} → ${status}`, r.status === status && r.body?.ok === false && subs.every((s) => text.includes(s)),
      `status=${r.status} body=${JSON.stringify(r.body).slice(0, 200)}`);
  }
  await expectWhatIfFail('不存在的场景 id', { scenarioId: 's-nope' }, 404, '仿真场景不存在');
  await expectWhatIfFail('缺少 scenarioId 与 scenario', {}, 400, '缺少 scenarioId 或 scenario');
  await expectWhatIfFail('provider 未启用（http）', { scenario: mkScenario({ provider: 'http' }), anchorTs }, 400, '未启用');
  await expectWhatIfFail('未知 provider', { scenario: mkScenario({ provider: 'ghost' }), anchorTs }, 400, '未知仿真 provider');
  await expectWhatIfFail('anchorTs 为负', { scenario: mkScenario(), anchorTs: -5 }, 400, 'anchorTs 必须是正整数');
  await expectWhatIfFail('anchorTs 非数字', { scenario: mkScenario(), anchorTs: 'abc' }, 400, 'anchorTs 必须是正整数');
  await expectWhatIfFail('目标设备不存在', { scenario: mkScenario({ targets: [mkTarget({ device: 'Nope-Device-9' })] }), anchorTs }, 400, '推演目标设备不存在：Nope-Device-9');
  await expectWhatIfFail('内联场景校验失败（key 非 gov_*）', { scenario: mkScenario({ targets: [mkTarget({ key: 'rpm' })] }), anchorTs }, 400, ['推演场景校验失败', 'key 必须是治理后测点']);
  await expectWhatIfFail('内联场景校验失败（model 非法）', { scenario: mkScenario({ targets: [mkTarget({ model: 'bogus' })] }), anchorTs }, 400, ['推演场景校验失败', 'model 仅支持']);
  await expectWhatIfFail('内联场景校验失败（targets 为空）', { scenario: mkScenario({ targets: [] }), anchorTs }, 400, ['推演场景校验失败', 'targets 必须是非空数组']);
  await expectWhatIfFail('目标测点无 gov_* 数据', { scenario: mkScenario({ targets: [mkTarget({ key: 'gov_nonexistent_x' })] }), anchorTs }, 400, '推演目标无 gov_* 遥测数据');
  await expectWhatIfFail('非法 JSON', '{oops', 400, '请求体不是合法 JSON');
  const apiNope = await apiRaw('/api/simulation/nope');
  check('未知仿真 API → 404（未知仿真 API）', apiNope.status === 404 && apiNope.body?.ok === false && apiNope.body?.error === '未知仿真 API', JSON.stringify(apiNope.body).slice(0, 120));
  const runNope = await apiRaw('/api/simulation/runs/nope');
  check('GET /api/simulation/runs/nope → 404（推演记录不存在：nope）', runNope.status === 404 && runNope.body?.ok === false && runNope.body?.error === '推演记录不存在：nope', JSON.stringify(runNope.body).slice(0, 120));
  check('whatif 负例后 runs.json / notifications.json 哈希不变', fileHash(RUNS_FILE) === runsHash0 && fileHash(NOTIF_FILE) === notifHash0);

  const disabledDoc = clone(seedDoc);
  disabledDoc.scenarios.push({ ...clone(seedDoc.scenarios[3]), id: 's-e2e-disabled', name: '停用场景（E2E）', enabled: false });
  const putDisabled = await apiRaw('/api/simulation/config', jsonReq('PUT', disabledDoc));
  check('PUT config 新增 enabled=false 场景 → 200（5 场景，末项停用）',
    putDisabled.status === 200 && putDisabled.body?.ok === true && putDisabled.body.scenarios?.length === 5 && putDisabled.body.scenarios[4]?.enabled === false && putDisabled.body.scenarios[4]?.id === 's-e2e-disabled',
    JSON.stringify({ status: putDisabled.status, n: putDisabled.body?.scenarios?.length, last: putDisabled.body?.scenarios?.[4]?.id }));
  await expectWhatIfFail('停用场景', { scenarioId: 's-e2e-disabled' }, 400, '仿真场景已停用：s-e2e-disabled');
  const putSeedBack = await apiRaw('/api/simulation/config', jsonReq('PUT', clone(seedDoc)));
  const cfgAfterRestore = await api('/api/simulation/config');
  check('PUT config 还原种子（4 场景）→ 200，GET config 与种子一致',
    putSeedBack.status === 200 && putSeedBack.body?.ok === true && putSeedBack.body.scenarios?.length === 4 &&
    deepEq(cfgAfterRestore.scenarios, SEED_SCENARIOS_EXP) && deepEq(cfgAfterRestore.providers, SEED_PROVIDERS),
    `status=${putSeedBack.status} n=${putSeedBack.body?.scenarios?.length}`);

  // ======== 5) e2e-shutdown（run #1）：内置模型 state=off + 阈值越限 → 2 个 sim.alert + 2 条通知 ========
  const shutdownRpm = { id: 't-rpm', device: 'Modbus-Motor-01', key: 'gov_rpm', model: 'speed', unit: 'rpm', params: { tau: 8, gain: 20, bias: 0, min: 0, max: 2000 }, adjustments: { state: 'off' }, thresholds: [] };
  const expRpm0 = refTarget(rpmPts, shutdownRpm, 1000, 12);
  const rpmOp = expRpm0.compare.finalBaseline >= expRpm0.compare.finalScenario ? 'lt' : 'gt';
  const rpmThVal = round6((expRpm0.compare.finalBaseline + expRpm0.compare.finalScenario) / 2);
  shutdownRpm.thresholds = [{ op: rpmOp, value: rpmThVal, level: 'warning', label: '转速骤降' }];
  const expRpm = refTarget(rpmPts, shutdownRpm, 1000, 12);
  const shutdownTemp = { id: 't-temp', device: 'Modbus-Motor-01', key: 'gov_temperature', model: 'thermal', unit: '°C', params: { tau: 30, gain: 0.6, bias: 24, min: -20, max: 150 }, adjustments: { state: 'off', params: { tau: 10 } }, thresholds: [] };
  const expTemp0 = refTarget(tempPts, shutdownTemp, 1000, 12);
  const tempOp = expTemp0.compare.finalBaseline >= expTemp0.compare.finalScenario ? 'lt' : 'gt';
  const tempThVal = round6((expTemp0.compare.finalBaseline + expTemp0.compare.finalScenario) / 2);
  shutdownTemp.thresholds = [{ op: tempOp, value: tempThVal, level: 'critical', label: '温度骤降' }];
  const expTemp = refTarget(tempPts, shutdownTemp, 1000, 12);
  check('前置：e2e-shutdown 两个目标在场景曲线穿越阈值且基线未提前越限（alert=true）',
    expRpm.compare.thresholds[0].scenarioCrossed === true && expRpm.compare.thresholds[0].alert === true &&
    expTemp.compare.thresholds[0].scenarioCrossed === true && expTemp.compare.thresholds[0].alert === true,
    JSON.stringify({ rpm: expRpm.compare.thresholds[0], temp: expTemp.compare.thresholds[0] }).slice(0, 240));

  const shutdownScenario = {
    id: 'e2e-shutdown', name: 'E2E 停机推演（转速骤降 / 温度骤降）',
    description: 'E2E 确定性场景：state=off 使转速与温度向 bias 衰减，阈值取基线与场景终值中点',
    dtMs: 1000, steps: 12, targets: [shutdownRpm, shutdownTemp],
  };
  const r1res = await apiRaw('/api/simulation/whatif', jsonReq('POST', { scenario: shutdownScenario, anchorTs, trigger: 'e2e-main' }));
  const run1 = r1res.body?.run;
  check('e2e-shutdown（run #1）：POST whatif → 200，run 元数据正确（srun- / trigger=e2e-main / builtin / dt 1000 × 12 / alerts 2 / hooks 执行 2 失败 0 / 2 targets / 3 events）',
    r1res.status === 200 && r1res.body?.ok === true && !!run1 && /^srun-/.test(run1.id) && isoOk(run1.createdAt) && run1.trigger === 'e2e-main' &&
    run1.scenarioId === 'e2e-shutdown' && run1.name === shutdownScenario.name && run1.description === shutdownScenario.description &&
    run1.provider === 'builtin' && run1.model === 'speed' && run1.dtMs === 1000 && run1.steps === 12 && run1.baseTs === anchorTs && run1.anchorTs === anchorTs &&
    run1.alerts === 2 && run1.hooksExecuted === 2 && run1.hookFailures === 0 && run1.targets?.length === 2 && run1.events?.length === 3 && typeof run1.durationMs === 'number',
    JSON.stringify({ status: r1res.status, id: run1?.id, alerts: run1?.alerts, hooks: run1?.hooksExecuted, events: run1?.events?.length, baseTs: run1?.baseTs, anchorTs }));
  const t1r0 = run1?.targets?.[0]; const t1r1 = run1?.targets?.[1];
  check('e2e-shutdown t0（rpm）：逐点曲线 / 对比 / 驱动与参考实现一致（state=off → 场景驱动 0，基线驱动 > 0），绑定 motor01',
    !!t1r0 && targetCoreOk(t1r0, expRpm) && t1r0.id === 't-rpm' && t1r0.device === 'Modbus-Motor-01' && t1r0.key === 'gov_rpm' && t1r0.model === 'speed' && t1r0.unit === 'rpm' &&
    deepEq(t1r0.binding, bindOf('ast-motor-01', '1# 电机', 'motor01')) && t1r0.scenarioDrive === 0 && t1r0.baseDrive > 0,
    JSON.stringify({ got: { fb: t1r0?.compare?.finalBaseline, fs: t1r0?.compare?.finalScenario, bd: t1r0?.baseDrive, sd: t1r0?.scenarioDrive }, exp: { fb: expRpm.compare.finalBaseline, fs: expRpm.compare.finalScenario, bd: expRpm.baseDrive } }));
  check('e2e-shutdown t1（temp）：逐点曲线 / 对比 / 驱动与参考实现一致（state=off + params.tau=10），绑定 motor01',
    !!t1r1 && targetCoreOk(t1r1, expTemp) && t1r1.id === 't-temp' && t1r1.device === 'Modbus-Motor-01' && t1r1.key === 'gov_temperature' && t1r1.model === 'thermal' && t1r1.unit === '°C' &&
    deepEq(t1r1.binding, bindOf('ast-motor-01', '1# 电机', 'motor01')) && t1r1.scenarioDrive === 0,
    JSON.stringify({ got: { fb: t1r1?.compare?.finalBaseline, fs: t1r1?.compare?.finalScenario, bd: t1r1?.baseDrive }, exp: { fb: expTemp.compare.finalBaseline, fs: expTemp.compare.finalScenario, bd: expTemp.baseDrive } }));
  const ev1 = run1?.events?.[0]; const ev2 = run1?.events?.[1]; const ev3 = run1?.events?.[2];
  const hrOk = (hr) => !!hr && hr.hookId === 'h-sim-alert-notify' && hr.hookName === '推演预警记通知' && hr.action === 'notify' && hr.ok === true && hr.detail === '已记录通知' && typeof hr.ms === 'number';
  check('e2e-shutdown events[0]：sim.run.completed（ts=baseTs+steps*dtMs，value=2，targets=2，provider builtin，未匹配钩子）',
    !!ev1 && /^sev-/.test(ev1.id) && ev1.type === 'sim.run.completed' && ev1.level === 'info' && isoOk(ev1.at) && ev1.ts === anchorTs + 12000 && ev1.runId === run1.id &&
    ev1.scenarioId === 'e2e-shutdown' && ev1.name === shutdownScenario.name && ev1.provider === 'builtin' && ev1.device === 'Modbus-Motor-01' && ev1.key === 'gov_rpm' &&
    ev1.value === 2 && ev1.targets === 2 && Array.isArray(ev1.hookResults) && ev1.hookResults.length === 0,
    JSON.stringify({ type: ev1?.type, ts: ev1?.ts, value: ev1?.value, hooks: ev1?.hookResults?.length }));
  const exRpm = expRpm.compare.thresholds[0]; const exTmp = expTemp.compare.thresholds[0];
  check('e2e-shutdown events[1]：sim.alert（warning · t-rpm · op/阈值/值/索引/时间戳与参考一致 · notify 钩子成功）',
    !!ev2 && /^sev-/.test(ev2.id) && ev2.type === 'sim.alert' && ev2.level === 'warning' && ev2.targetId === 't-rpm' && ev2.device === 'Modbus-Motor-01' && ev2.key === 'gov_rpm' &&
    ev2.unit === 'rpm' && ev2.model === 'speed' && ev2.op === rpmOp && ev2.threshold === rpmThVal && ev2.label === '转速骤降' &&
    eqNum(ev2.value, exRpm.scenarioValue) && eqNum(ev2.baselineValue, exRpm.baselineValue) && ev2.index === exRpm.scenarioIndex && ev2.ts === exRpm.scenarioTs &&
    ev2.runId === run1.id && ev2.scenarioId === 'e2e-shutdown' && ev2.name === shutdownScenario.name && isoOk(ev2.at) &&
    Array.isArray(ev2.hookResults) && ev2.hookResults.length === 1 && hrOk(ev2.hookResults[0]),
    JSON.stringify({ got: { v: ev2?.value, b: ev2?.baselineValue, i: ev2?.index, ts: ev2?.ts }, exp: exRpm }));
  check('e2e-shutdown events[2]：sim.alert（critical · t-temp · gov_temperature · op/阈值/值/索引/时间戳与参考一致 · notify 钩子成功）',
    !!ev3 && /^sev-/.test(ev3.id) && ev3.type === 'sim.alert' && ev3.level === 'critical' && ev3.targetId === 't-temp' && ev3.device === 'Modbus-Motor-01' && ev3.key === 'gov_temperature' &&
    ev3.unit === '°C' && ev3.model === 'thermal' && ev3.op === tempOp && ev3.threshold === tempThVal && ev3.label === '温度骤降' &&
    eqNum(ev3.value, exTmp.scenarioValue) && eqNum(ev3.baselineValue, exTmp.baselineValue) && ev3.index === exTmp.scenarioIndex && ev3.ts === exTmp.scenarioTs &&
    ev3.runId === run1.id && ev3.scenarioId === 'e2e-shutdown' && ev3.name === shutdownScenario.name && isoOk(ev3.at) &&
    Array.isArray(ev3.hookResults) && ev3.hookResults.length === 1 && hrOk(ev3.hookResults[0]),
    JSON.stringify({ got: { v: ev3?.value, b: ev3?.baselineValue, i: ev3?.index, ts: ev3?.ts }, exp: exTmp }));
  const runs1 = await api('/api/simulation/runs');
  const run1Get = await api(`/api/simulation/runs/${encodeURIComponent(run1.id)}`);
  const runs1ById = await api('/api/simulation/runs?scenarioId=e2e-shutdown');
  const runs1Pump = await api('/api/simulation/runs?scenarioId=s-pump-stop');
  check('推演历史查询：total=1、items[0]=run1、GET runs/<id> 一致、按 scenarioId 过滤（e2e-shutdown=1 / s-pump-stop=0）',
    runs1.total === 1 && runs1.items.length === 1 && runs1.items[0].id === run1.id && isoOk(runs1.updatedAt) &&
    run1Get.run?.id === run1.id && deepEq(run1Get.run, runs1.items[0]) && runs1ById.total === 1 && runs1ById.items[0].id === run1.id && runs1Pump.total === 0,
    JSON.stringify({ total: runs1.total, byId: runs1ById.total, pump: runs1Pump.total }));
  const notifs1 = await api('/api/simulation/notifications');
  check('仿真通知：total=2，最新在上（items[0]=温度 critical、items[1]=转速 warning），内容与模板渲染一致',
    notifs1.total === 2 && notifs1.items.length === 2 && notifOk(notifs1.items[0], ev3, run1) && notifOk(notifs1.items[1], ev2, run1),
    JSON.stringify(notifs1.items.map((n) => n.message)).slice(0, 260));

  // ======== 6) e2e-noop（run #2）：无调整 → 场景曲线与基线逐点一致，无预警 ========
  const noopRpm = { ...mkTarget(), id: 't-noop-rpm' };
  const noopScenario = { id: 'e2e-noop', name: 'E2E 无调整基线对照', dtMs: 1000, steps: 10, targets: [noopRpm] };
  const expNoop = refTarget(rpmPts, noopRpm, 1000, 10);
  const r2res = await apiRaw('/api/simulation/whatif', jsonReq('POST', { scenario: noopScenario, anchorTs, trigger: 'e2e-noop' }));
  const run2 = r2res.body?.run; const n0 = run2?.targets?.[0];
  check('e2e-noop（run #2）：无调整场景与基线逐点一致（finalDelta=0 / maxAbsDelta=0 / 无越限 / 仅 1 个 run.completed 事件）',
    r2res.status === 200 && run2?.provider === 'builtin' && run2.alerts === 0 && run2.hooksExecuted === 0 && run2.hookFailures === 0 && run2.events?.length === 1 &&
    run2.events[0].type === 'sim.run.completed' && run2.events[0].value === 0 && run2.events[0].targets === 1 && run2.events[0].hookResults.length === 0 &&
    !!n0 && targetCoreOk(n0, expNoop) && trajOk(n0.baseline, n0.scenario) && n0.compare.finalDelta === 0 && n0.compare.finalDeltaPct === 0 && n0.compare.maxAbsDelta === 0 && n0.compare.maxAbsDeltaIndex === 0 &&
    n0.compare.thresholds.length === 0 && n0.compare.crossings.length === 0 && n0.compare.alertCount === 0 && n0.compare.alert === false,
    JSON.stringify({ status: r2res.status, alerts: run2?.alerts, delta: n0?.compare?.finalDelta }).slice(0, 200));
  const runs2 = await api('/api/simulation/runs'); const notifs2 = await api('/api/simulation/notifications');
  check('e2e-noop 后：runs total=2、notifications 仍 2', runs2.total === 2 && runs2.items[0].id === run2.id && notifs2.total === 2, JSON.stringify({ runs: runs2.total, notifs: notifs2.total }));

  // ======== 7) e2e-base-cross（run #3）：基线与场景同步越限 → 不告警（alert=false） ========
  const crossCands = [
    { key: 'rpm', dtMs: 1000, steps: 10, target: { id: 't-cross-rpm', device: 'Modbus-Motor-01', key: 'gov_rpm', model: 'speed', unit: 'rpm', params: { tau: 8, gain: 20, bias: 0, min: 0, max: 2000 }, adjustments: {}, thresholds: [] }, ref: rpmPts },
    { key: 'temp', dtMs: 2000, steps: 12, target: { id: 't-cross-temp', device: 'Modbus-Motor-01', key: 'gov_temperature', model: 'thermal', unit: '°C', params: { tau: 120, gain: 0.6, bias: 24, min: -20, max: 150 }, adjustments: {}, thresholds: [] }, ref: tempPts },
  ];
  let crossPick = null;
  // 基线前向变化取决于锚点前 60s 的回归斜率；锚点若碰巧落在 Modbus 正弦遥测的峰值附近，斜率≈0 会导致基线几乎不动。
  // 因此在最近数据点中回溯，选取一个能让基线在推演窗口内变化 ≥ 1 的历史锚点（仍在同一 gov_* 序列上）。
  for (const c of crossCands) {
    const pts = c.ref?.pts || [];
    const seen = new Set(); const anchors = [];
    for (const a of [c.ref?.anchor, ...pts.slice().reverse()]) { if (a && !seen.has(a.ts)) { seen.add(a.ts); anchors.push(a); } }
    for (const anc of anchors) {
      let win = pts.filter((p) => p.ts >= anc.ts - 60000 && p.ts <= anc.ts);
      if (win.length > 240) win = win.slice(win.length - 240);
      const ref = { pts, anchor: anc, win, y0: anc.v, slope: refSlope(win), baseTs: anc.ts };
      const e0 = refTarget(ref, c.target, c.dtMs, c.steps);
      if (Math.abs(e0.compare.finalBaseline - e0.initial) >= 1) { crossPick = { ...c, ref, exp0: e0, anchorTs: anc.ts }; break; }
    }
    if (crossPick) break;
  }
  check('前置：e2e-base-cross 候选（rpm 优先，其次 temp）存在历史锚点使基线在推演窗口内变化 ≥ 1', !!crossPick,
    JSON.stringify({ picked: crossPick ? { key: crossPick.key, anchorTs: crossPick.anchorTs, change: Math.abs(crossPick.exp0.compare.finalBaseline - crossPick.exp0.initial) } : null,
      cands: crossCands.map((c) => { const e0 = refTarget(c.ref, c.target, c.dtMs, c.steps); return { key: c.key, change: Math.abs(e0.compare.finalBaseline - e0.initial) }; }) }));
  let expCross = null; let crossScenario = null;
  if (crossPick) {
    const t = crossPick.target;
    t.thresholds = [{ op: crossPick.exp0.compare.finalBaseline > crossPick.exp0.initial ? 'gt' : 'lt', value: round6((crossPick.exp0.initial + crossPick.exp0.compare.finalBaseline) / 2), level: 'warning', label: '基线同步越限' }];
    expCross = refTarget(crossPick.ref, t, crossPick.dtMs, crossPick.steps);
    crossScenario = { id: 'e2e-base-cross', name: 'E2E 基线同步越限（不告警）', dtMs: crossPick.dtMs, steps: crossPick.steps, targets: [t] };
  }
  check('前置：e2e-base-cross 期望为场景与基线在同一索引越限（scenarioCrossed & baselineCrossed，alert=false）',
    !!expCross && expCross.compare.thresholds[0].scenarioCrossed === true && expCross.compare.thresholds[0].baselineCrossed === true &&
    expCross.compare.thresholds[0].scenarioIndex === expCross.compare.thresholds[0].baselineIndex && expCross.compare.thresholds[0].alert === false,
    JSON.stringify(expCross?.compare?.thresholds?.[0]));
  let run3 = null; let resp3 = null;
  if (crossScenario) {
    resp3 = await apiRaw('/api/simulation/whatif', jsonReq('POST', { scenario: crossScenario, anchorTs: crossPick.anchorTs, trigger: 'e2e-base-cross' }));
    run3 = resp3.body?.run;
  }
  const c0 = run3?.targets?.[0]; const cth = c0?.compare?.thresholds?.[0]; const ccr = c0?.compare?.crossings?.[0];
  check('e2e-base-cross（run #3）：alerts=0、hooks 未执行、仅 run.completed 事件；阈值项与 crossings[0] 标记基线同步越限不告警',
    !!run3 && resp3.status === 200 && run3.alerts === 0 && run3.hooksExecuted === 0 && run3.events?.length === 1 && run3.events[0].type === 'sim.run.completed' &&
    targetCoreOk(c0, expCross) && !!cth && cth.scenarioCrossed === true && cth.baselineCrossed === true && cth.baselineIndex === cth.scenarioIndex && cth.scenarioIndex !== null &&
    cth.alert === false && eqNum(cth.scenarioValue, cth.baselineValue) && eqNum(cth.deltaVsBaseline, 0) &&
    c0.compare.crossings.length === 1 && !!ccr && ccr.op === crossPick.target.thresholds[0].op && eqNum(ccr.threshold, round6(crossPick.target.thresholds[0].value)) &&
    ccr.level === 'warning' && ccr.label === '基线同步越限' && ccr.alert === false && ccr.index === cth.scenarioIndex && eqNum(ccr.ts, cth.scenarioTs) &&
    eqNum(ccr.value, cth.scenarioValue) && eqNum(ccr.baselineValue, cth.scenarioValue) && eqNum(ccr.deltaVsBaseline, 0),
    JSON.stringify({ status: resp3?.status, alerts: run3?.alerts, th: cth, cr: ccr }).slice(0, 280));
  const runs3 = await api('/api/simulation/runs'); const notifs3 = await api('/api/simulation/notifications');
  check('e2e-base-cross 后：runs total=3、notifications 仍 2', runs3.total === 3 && runs3.items[0].id === run3?.id && notifs3.total === 2, JSON.stringify({ runs: runs3.total, notifs: notifs3.total }));

  // ======== 8) e2e-already（run #4）：起点已满足阈值条件 → 不构成“穿越”越限 ========
  const alreadyRpm = mkTarget({ id: 't-already-rpm', thresholds: [{ op: 'gt', value: -20, level: 'info', label: '起点已高于 -20' }, { op: 'lt', value: 5000, level: 'warning', label: '起点已低于 5000' }] });
  const alreadyScenario = { id: 'e2e-already', name: 'E2E 起点已满足阈值（不越限）', dtMs: 1000, steps: 6, targets: [alreadyRpm] };
  const expAlready = refTarget(rpmPts, alreadyRpm, 1000, 6);
  check('前置：e2e-already 两项阈值均 scenarioCrossed=false / alert=false',
    expAlready.compare.thresholds.length === 2 && expAlready.compare.thresholds.every((x) => x.scenarioCrossed === false && x.alert === false),
    JSON.stringify(expAlready.compare.thresholds.map((x) => ({ op: x.op, crossed: x.scenarioCrossed }))));
  const r4res = await apiRaw('/api/simulation/whatif', jsonReq('POST', { scenario: alreadyScenario, anchorTs, trigger: 'e2e-already' }));
  const run4 = r4res.body?.run; const a0 = run4?.targets?.[0]; const ath = a0?.compare?.thresholds || [];
  const nullFields = ['scenarioIndex', 'scenarioTs', 'scenarioValue', 'baselineIndex', 'baselineValue', 'deltaVsBaseline'];
  check('e2e-already（run #4）：两项阈值均未穿越（crossings=[]，所有越限字段为 null，alert=false）',
    r4res.status === 200 && run4?.alerts === 0 && run4.hooksExecuted === 0 && run4.events?.length === 1 && targetCoreOk(a0, expAlready) &&
    ath.length === 2 && ath.every((x) => x.scenarioCrossed === false && x.baselineCrossed === false && x.alert === false && nullFields.every((k) => x[k] === null)) &&
    a0.compare.crossings.length === 0 && a0.compare.alertCount === 0 && a0.compare.alert === false,
    JSON.stringify({ status: r4res.status, th: ath }).slice(0, 280));
  const runs4 = await api('/api/simulation/runs'); const notifs4 = await api('/api/simulation/notifications');
  check('e2e-already 后：runs total=4、notifications 仍 2', runs4.total === 4 && runs4.items[0].id === run4?.id && notifs4.total === 2, JSON.stringify({ runs: runs4.total, notifs: notifs4.total }));

  // ======== 9) e2e-power-off（run #5）：state=off 驱动归零，场景终值低于初值与基线 ========
  const offRpm = mkTarget({ id: 't-off-rpm', adjustments: { state: 'off' } });
  const offScenario = { id: 'e2e-power-off', name: 'E2E 断电停机（驱动归零）', dtMs: 1000, steps: 8, targets: [offRpm] };
  const expOff = refTarget(rpmPts, offRpm, 1000, 8);
  const r5res = await apiRaw('/api/simulation/whatif', jsonReq('POST', { scenario: offScenario, anchorTs, trigger: 'e2e-power-off' }));
  const run5 = r5res.body?.run; const o0 = run5?.targets?.[0];
  check('e2e-power-off（run #5）：scenarioDrive=0、baseDrive>0，终值 finalScenario < initial 且 < finalBaseline（finalDelta<0），无阈值/无钩子',
    r5res.status === 200 && run5?.alerts === 0 && run5.hooksExecuted === 0 && run5.events?.length === 1 && run5.events[0].value === 0 && run5.events[0].targets === 1 &&
    !!o0 && targetCoreOk(o0, expOff) && o0.scenarioDrive === 0 && o0.baseDrive > 0 &&
    o0.compare.finalScenario < o0.initial && o0.compare.finalScenario < o0.compare.finalBaseline && o0.compare.finalDelta < 0,
    JSON.stringify({ status: r5res.status, initial: o0?.initial, fb: o0?.compare?.finalBaseline, fs: o0?.compare?.finalScenario, delta: o0?.compare?.finalDelta }));
  const runs5 = await api('/api/simulation/runs'); const notifs5 = await api('/api/simulation/notifications');
  check('e2e-power-off 后：runs total=5、notifications 仍 2', runs5.total === 5 && runs5.items[0].id === run5?.id && notifs5.total === 2, JSON.stringify({ runs: runs5.total, notifs: notifs5.total }));

  // ======== 10) 种子场景 live（anchorTs 省略 → 服务端取最新 gov_*）：s-pump-stop（run #6）与 s-motor-load-half（run #7） ========
  const pumpRefRpm = await refSeries(tb, pumpDev, 'gov_rpm', null);
  const pumpRefTemp = await refSeries(tb, pumpDev, 'gov_temperature', null);
  const seedPump = cfg0.scenarios.find((s) => s.id === 's-pump-stop');
  const expPump0 = pumpRefRpm ? refTarget(pumpRefRpm, seedPump.targets[0], seedPump.dtMs, seedPump.steps) : null;
  const expPump1 = pumpRefTemp ? refTarget(pumpRefTemp, seedPump.targets[1], seedPump.dtMs, seedPump.steps) : null;
  check('前置：s-pump-stop 期望转速场景越过 500 rpm 且基线未越限（alert=true，1 个告警）',
    !!expPump0 && !!expPump1 && expPump0.compare.alertCount === 1 && expPump0.compare.thresholds[0].scenarioCrossed === true &&
    expPump0.compare.thresholds[0].baselineCrossed === false && expPump0.compare.thresholds[0].alert === true,
    JSON.stringify({ pumpRpm: pumpRefRpm?.anchor, th: expPump0?.compare?.thresholds?.[0] }).slice(0, 240));
  const r6res = await apiRaw('/api/simulation/whatif', jsonReq('POST', { scenarioId: 's-pump-stop', trigger: 'e2e-seed-pump' }));
  const run6 = r6res.body?.run; const p0 = run6?.targets?.[0]; const p1t = run6?.targets?.[1]; const pev0 = run6?.events?.[0]; const pev1 = run6?.events?.[1];
  check('s-pump-stop（run #6）：种子场景 live 推演（provider=builtin / dt 1000 × 30 / 2 targets / anchorTs=null / alerts 1 / hooks 执行 1 失败 0 / 2 events / baseTs=max(目标锚点)）',
    r6res.status === 200 && !!run6 && run6.scenarioId === 's-pump-stop' && run6.provider === 'builtin' && run6.model === 'speed' && run6.dtMs === 1000 && run6.steps === 30 &&
    run6.anchorTs === null && run6.alerts === 1 && run6.hooksExecuted === 1 && run6.hookFailures === 0 && run6.targets?.length === 2 && run6.events?.length === 2 &&
    !!p0 && !!p1t && run6.baseTs === Math.max(p0.anchorTs, p1t.anchorTs),
    JSON.stringify({ status: r6res.status, alerts: run6?.alerts, baseTs: run6?.baseTs, a0: p0?.anchorTs, a1: p1t?.anchorTs }));
  const pth = p0?.compare?.thresholds?.[0];
  check('s-pump-stop t0（rpm）：state=off 场景驱动 0 / 基线驱动 > 0，阈值 lt 500 warning“转速过低”场景越限而基线未越限 → 1 个 alert，绑定 pump01',
    !!p0 && !!pth && targetCoreOk(p0, expPump0) && p0.device === 'Opcua-Pump-01' && p0.key === 'gov_rpm' && p0.model === 'speed' && p0.unit === 'rpm' &&
    deepEq(p0.binding, bindOf('ast-pump-01', '2# 循环泵', 'pump01')) && p0.scenarioDrive === 0 && p0.baseDrive > 0 && p0.anchorTs === pumpRefRpm.baseTs &&
    p0.compare.alertCount === 1 && p0.compare.thresholds.length === 1 && pth.op === 'lt' && pth.value === 500 && pth.level === 'warning' && pth.label === '转速过低' &&
    pth.scenarioCrossed === true && pth.baselineCrossed === false && pth.baselineIndex === null && pth.alert === true && pth.deltaVsBaseline < 0 &&
    pth.scenarioValue < 500 && pth.baselineValue >= 500 &&
    p0.compare.crossings.length === 1 && p0.compare.crossings[0].value === pth.scenarioValue && p0.compare.crossings[0].baselineValue === pth.baselineValue && p0.compare.crossings[0].alert === true,
    JSON.stringify({ th: pth, anchor: p0?.anchorTs }).slice(0, 260));
  check('s-pump-stop t1（temp）：thermal state=off 曲线一致，无阈值 / 无告警，绑定 pump01',
    !!p1t && targetCoreOk(p1t, expPump1) && p1t.device === 'Opcua-Pump-01' && p1t.key === 'gov_temperature' && p1t.model === 'thermal' && p1t.unit === '°C' &&
    deepEq(p1t.binding, bindOf('ast-pump-01', '2# 循环泵', 'pump01')) && p1t.compare.alertCount === 0 && p1t.compare.thresholds.length === 0 && p1t.compare.crossings.length === 0,
    JSON.stringify({ delta: p1t?.compare?.finalDelta, alerts: p1t?.compare?.alertCount }));
  check('s-pump-stop events[0]：sim.run.completed（value=1 个预警、targets=2、device=Opcua-Pump-01、key=gov_rpm、provider=builtin、未匹配钩子）',
    !!pev0 && pev0.type === 'sim.run.completed' && pev0.level === 'info' && pev0.value === 1 && pev0.targets === 2 && pev0.device === 'Opcua-Pump-01' && pev0.key === 'gov_rpm' &&
    pev0.provider === 'builtin' && pev0.runId === run6.id && pev0.ts === run6.baseTs + 30000 && pev0.hookResults.length === 0,
    JSON.stringify({ type: pev0?.type, value: pev0?.value, ts: pev0?.ts }));
  check('s-pump-stop events[1]：sim.alert（warning · lt 500 · 转速过低 · 值与阈值项一致 · notify 钩子成功）',
    !!pev1 && pev1.type === 'sim.alert' && pev1.level === 'warning' && pev1.label === '转速过低' && pev1.op === 'lt' && pev1.threshold === 500 &&
    pev1.value < 500 && pev1.baselineValue >= 500 && pev1.device === 'Opcua-Pump-01' && pev1.key === 'gov_rpm' && pev1.targetId === 't-pump-rpm' && pev1.unit === 'rpm' && pev1.model === 'speed' &&
    pev1.index === pth.scenarioIndex && pev1.ts === pth.scenarioTs && pev1.value === pth.scenarioValue &&
    pev1.runId === run6.id && pev1.scenarioId === 's-pump-stop' && pev1.name === seedPump.name && Array.isArray(pev1.hookResults) && pev1.hookResults.length === 1 && hrOk(pev1.hookResults[0]),
    JSON.stringify({ ev: { v: pev1?.value, b: pev1?.baselineValue, i: pev1?.index, ts: pev1?.ts, hooks: pev1?.hookResults?.length } }));
  const runs6 = await api('/api/simulation/runs'); const notifs6 = await api('/api/simulation/notifications');
  check('s-pump-stop 后：runs total=6；notifications total=3，items[0]=该次 sim.alert 通知（模板渲染一致）',
    runs6.total === 6 && runs6.items[0].id === run6.id && notifs6.total === 3 && notifOk(notifs6.items[0], pev1, run6) && notifs6.items[0].scenarioId === 's-pump-stop' && notifs6.items[0].scenarioName === seedPump.name,
    JSON.stringify({ runs: runs6.total, notifs: notifs6.total, msg: notifs6.items[0]?.message }).slice(0, 240));

  const motorRefRpm = await refSeries(tb, motorDev, 'gov_rpm', null);
  const motorRefTemp = await refSeries(tb, motorDev, 'gov_temperature', null);
  const seedMotor = cfg0.scenarios.find((s) => s.id === 's-motor-load-half');
  const expHalf0 = motorRefRpm ? refTarget(motorRefRpm, seedMotor.targets[0], seedMotor.dtMs, seedMotor.steps) : null;
  const expHalf1 = motorRefTemp ? refTarget(motorRefTemp, seedMotor.targets[1], seedMotor.dtMs, seedMotor.steps) : null;
  const r7res = await apiRaw('/api/simulation/whatif', jsonReq('POST', { scenarioId: 's-motor-load-half', trigger: 'e2e-seed-motor' }));
  const run7 = r7res.body?.run; const h0 = run7?.targets?.[0]; const h1 = run7?.targets?.[1];
  check('s-motor-load-half（run #7）：种子场景 live 推演（dt 2000 × 20 / 2 targets / anchorTs=null / alerts 0 / hooks 未执行 / 1 event）',
    r7res.status === 200 && !!run7 && run7.scenarioId === 's-motor-load-half' && run7.provider === 'builtin' && run7.dtMs === 2000 && run7.steps === 20 && run7.anchorTs === null &&
    run7.alerts === 0 && run7.hooksExecuted === 0 && run7.hookFailures === 0 && run7.targets?.length === 2 && run7.events?.length === 1 &&
    run7.events[0].type === 'sim.run.completed' && run7.events[0].value === 0 && run7.events[0].targets === 2 && run7.events[0].provider === 'builtin' && run7.events[0].hookResults.length === 0,
    JSON.stringify({ status: r7res.status, alerts: run7?.alerts, anchors: [h0?.anchorTs, h1?.anchorTs], baseTs: run7?.baseTs }));
  check('s-motor-load-half t0（rpm）：driveScale=0.5 → 曲线与参考一致、场景终值低于基线（finalDelta<0），绑定 motor01',
    !!h0 && targetCoreOk(h0, expHalf0) && deepEq(h0.adjustments, { driveScale: 0.5 }) && h0.compare.finalDelta < 0 && deepEq(h0.binding, bindOf('ast-motor-01', '1# 电机', 'motor01')),
    JSON.stringify({ delta: h0?.compare?.finalDelta, fb: h0?.compare?.finalBaseline, fs: h0?.compare?.finalScenario }));
  check('s-motor-load-half t1（temp）：driveScale=0.5 → 曲线与参考一致、场景终值不高于基线（finalDelta<=0）',
    !!h1 && targetCoreOk(h1, expHalf1) && deepEq(h1.adjustments, { driveScale: 0.5 }) && h1.compare.finalDelta <= 0,
    JSON.stringify({ delta: h1?.compare?.finalDelta, fb: h1?.compare?.finalBaseline, fs: h1?.compare?.finalScenario }));
  const runs7 = await api('/api/simulation/runs'); const notifs7 = await api('/api/simulation/notifications');
  check('s-motor-load-half 后：runs total=7、notifications 仍 3', runs7.total === 7 && runs7.items[0].id === run7.id && notifs7.total === 3, JSON.stringify({ runs: runs7.total, notifs: notifs7.total }));

  // ======== 11) 只读边界：不改 data/governance、data/analysis；不回写 TB；runs/notifications 落盘计数 ========
  const tbRe = await tb.getTimeseries(motorDev.id, ['gov_rpm'], anchorTs - 4000, anchorTs + 5000, 200);
  const tbReHit = (tbRe.gov_rpm || []).find((p) => Number(p.ts) === anchorTs);
  check('不回写 TB（只读）：锚点 gov_rpm 实测值未被改写', !!tbReHit && eqNum(Number(tbReHit.value), rpmPts.y0), JSON.stringify({ hit: tbReHit }));
  const tbSimKeys = await tb.getTimeseries(motorDev.id, ['sim_scenario', 'sim_baseline', 'sim_run'], anchorTs - 60000, Date.now() + 60000, 100);
  check('不回写 TB（只读）：未向 TB 写入 sim_* 时序（sim_scenario / sim_baseline / sim_run 均为空）',
    ['sim_scenario', 'sim_baseline', 'sim_run'].every((k) => Array.isArray(tbSimKeys[k]) && tbSimKeys[k].length === 0),
    JSON.stringify(Object.fromEntries(['sim_scenario', 'sim_baseline', 'sim_run'].map((k) => [k, tbSimKeys[k]?.length]))));
  const runsDocNow = readJson(RUNS_FILE); const notifDocNow = readJson(NOTIF_FILE);
  check('只读边界：data/governance、data/analysis 哈希不变；data/simulation 仅 runs.json（7 条）与 notifications.json（3 条）落盘，schemaVersion=1',
    hashDir(GOV_DIR) === govHash0 && hashDir(ANA_DIR) === anaHash0 && runsDocNow.schemaVersion === 1 && runsDocNow.items.length === 7 && notifDocNow.schemaVersion === 1 && notifDocNow.items.length === 3,
    JSON.stringify({ gov: hashDir(GOV_DIR) === govHash0, ana: hashDir(ANA_DIR) === anaHash0, runs: runsDocNow.items.length, notifs: notifDocNow.items.length }));

  // ======== 12) 外接 HTTP 仿真适配器（回环 stub，契约 dt-simulation-adapter/v1） ========
  const hookHits = []; const adapterHits = [];
  stubServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const rawText = Buffer.concat(chunks).toString('utf8');
      let body = null;
      try { body = rawText ? JSON.parse(rawText) : null; } catch { body = null; }
      const send = (code, obj, type = 'application/json') => {
        try {
          res.writeHead(code, { 'content-type': type });
          res.end(type === 'application/json' ? Buffer.from(JSON.stringify(obj), 'utf8') : Buffer.from(String(obj), 'utf8'));
        } catch { /* 连接已关闭 */ }
      };
      const pathname = String(req.url || '').split('?')[0];
      if (pathname === '/hook' || pathname === '/hook-fail') {
        hookHits.push({ path: pathname, method: req.method, headers: req.headers, body });
        if (pathname === '/hook') return send(200, { ok: true });
        return send(500, 'hook-boom', 'text/plain');
      }
      adapterHits.push({ path: pathname, method: req.method, headers: req.headers, body });
      const baseline = Array.isArray(body && body.baseline) ? body.baseline : [];
      if (pathname === '/simulate') return send(200, { ok: true, scenario: baseline.map((v, i) => round6(v + i * 0.5)), meta: { adapter: 'e2e-stub', steps: body && body.steps } });
      if (pathname === '/bad-len') return send(200, { ok: true, scenario: baseline.slice(0, -1) });
      if (pathname === '/bad-first') { const sc = baseline.map((v, i) => round6(v + i * 0.5)); if (sc.length) sc[0] = round6(sc[0] + 5); return send(200, { ok: true, scenario: sc }); }
      if (pathname === '/fail') return send(500, 'boom-adapter', 'text/plain');
      if (pathname === '/slow') { setTimeout(() => { try { send(200, { ok: true, scenario: baseline }); } catch { /* ignore */ } }, 1500); return undefined; }
      return send(404, { ok: false, error: 'stub unknown path' });
    });
  });
  await new Promise((resolve, reject) => { stubServer.once('error', reject); stubServer.listen(0, '127.0.0.1', resolve); });
  const STUB = 'http://127.0.0.1:' + stubServer.address().port;
  const httpCfgOn = clone(seedDoc);
  httpCfgOn.providers[1] = { id: 'http', kind: 'http', name: '外接 HTTP 仿真适配器', enabled: true, url: STUB + '/simulate', timeoutMs: 2000 };
  const putHttp = await apiRaw('/api/simulation/config', jsonReq('PUT', httpCfgOn));
  const cfgHttp = await api('/api/simulation/config');
  check('启用外接 HTTP 适配器：PUT config → 200，provider http enabled=true / url=<stub>/simulate / timeoutMs=2000，场景仍 4 个',
    putHttp.status === 200 && putHttp.body?.ok === true && cfgHttp.ok === true && cfgHttp.providers[1].id === 'http' && cfgHttp.providers[1].enabled === true &&
    cfgHttp.providers[1].url === STUB + '/simulate' && cfgHttp.providers[1].timeoutMs === 2000 && cfgHttp.scenarios.length === 4,
    JSON.stringify({ status: putHttp.status, p: cfgHttp.providers?.[1], errors: putHttp.body?.errors }));

  const httpScenario = { id: 'e2e-http-inline', name: 'E2E 外接适配器推演', provider: 'http', dtMs: 1000, steps: 5, targets: [mkTarget({ id: 't-rpm', adjustments: { driveScale: 0.5 } })] };
  const expHttp = refTarget(rpmPts, httpScenario.targets[0], 1000, 5);
  const expExternal = expHttp.baseline.map((p, i) => ({ ts: p.ts, v: round6(p.v + i * 0.5) }));
  const expHttpCmp = refCompare(httpScenario.targets[0], expHttp.baseline, expExternal, anchorTs, 1000);
  const r8res = await apiRaw('/api/simulation/whatif', jsonReq('POST', { scenario: httpScenario, anchorTs, trigger: 'e2e-http' }));
  const run8 = r8res.body?.run; const x0 = run8?.targets?.[0];
  check('外接适配器成功用例（run #8）：provider=http、alerts=0、hooks 未执行、仅 run.completed 事件（provider=http）',
    r8res.status === 200 && !!run8 && run8.provider === 'http' && run8.scenarioId === 'e2e-http-inline' && run8.model === 'speed' && run8.alerts === 0 && run8.hooksExecuted === 0 && run8.hookFailures === 0 &&
    run8.events?.length === 1 && run8.events[0].type === 'sim.run.completed' && run8.events[0].provider === 'http' && run8.events[0].value === 0 && run8.events[0].targets === 1 && run8.events[0].hookResults.length === 0,
    JSON.stringify({ status: r8res.status, provider: run8?.provider, events: run8?.events?.length }).slice(0, 200));
  check('外接适配器成功用例：baseline 由内置模型生成、scenario 采用适配器返回曲线并逐点对比一致，adapterMeta 透传',
    !!x0 && trajOk(x0.baseline, expHttp.baseline) && trajOk(x0.scenario, expExternal) && deepEq(x0.adapterMeta, { adapter: 'e2e-stub', steps: 5 }) &&
    compareOk(x0.compare, expHttpCmp) && eqNum(x0.initial, expHttp.initial) && eqNum(x0.slopePerSec, expHttp.slopePerSec) && x0.windowPoints === expHttp.windowPoints &&
    eqNum(x0.baseDrive, expHttp.baseDrive) && eqNum(x0.scenarioDrive, expHttp.scenarioDrive) && eqNum(x0.anchorTs, anchorTs),
    JSON.stringify({ meta: x0?.adapterMeta, fb: x0?.compare?.finalBaseline, fs: x0?.compare?.finalScenario, efb: expHttpCmp.finalBaseline, efs: expHttpCmp.finalScenario }));
  const ahit = adapterHits[adapterHits.length - 1];
  check('外接适配器请求契约：POST /simulate · header x-dt-simulation-adapter: v1 · body（contract/runId=null/scenario/target/baseTs/dtMs/steps/initial/slope/baseParams/params/adjustments/drive/baseline）符合',
    !!ahit && ahit.path === '/simulate' && ahit.method === 'POST' && ahit.headers['x-dt-simulation-adapter'] === 'v1' && String(ahit.headers['content-type'] || '').includes('application/json') &&
    ahit.body.contract === 'dt-simulation-adapter/v1' && ahit.body.runId === null && ahit.body.scenarioId === 'e2e-http-inline' && ahit.body.scenarioName === 'E2E 外接适配器推演' &&
    deepEq(ahit.body.target, { id: 't-rpm', device: 'Modbus-Motor-01', key: 'gov_rpm', model: 'speed', unit: 'rpm' }) &&
    ahit.body.baseTs === anchorTs && ahit.body.dtMs === 1000 && ahit.body.steps === 5 && eqNum(ahit.body.initial, expHttp.initial) && eqNum(ahit.body.slopePerSec, expHttp.slopePerSec) &&
    deepEq(ahit.body.baseParams, { tau: 8, gain: 20, bias: 0, min: 0, max: 2000 }) && deepEq(ahit.body.params, { tau: 8, gain: 20, bias: 0, min: 0, max: 2000 }) &&
    deepEq(ahit.body.adjustments, { driveScale: 0.5 }) && eqNum(ahit.body.baseDrive, expHttp.baseDrive) && eqNum(ahit.body.scenarioDrive, expHttp.scenarioDrive) &&
    deepEq(ahit.body.baseline, expHttp.baseline.map((p) => p.v)),
    JSON.stringify({ path: ahit?.path, hdr: ahit?.headers?.['x-dt-simulation-adapter'], keys: ahit?.body ? Object.keys(ahit.body) : null }).slice(0, 300));
  const runs8 = await api('/api/simulation/runs'); const notifs8 = await api('/api/simulation/notifications');
  check('外接适配器成功用例后：runs total=8、notifications 仍 3', runs8.total === 8 && runs8.items[0].id === run8.id && notifs8.total === 3, JSON.stringify({ runs: runs8.total, notifs: notifs8.total }));

  const testAdapterFail = async (label, pathname, timeoutMs, errSubstrs, maxMs) => {
    const cfg = clone(httpCfgOn);
    cfg.providers[1].url = STUB + pathname;
    cfg.providers[1].timeoutMs = timeoutMs;
    const put = await apiRaw('/api/simulation/config', jsonReq('PUT', cfg));
    const hitsBefore = adapterHits.length;
    const t0 = Date.now();
    const res = await apiRaw('/api/simulation/whatif', jsonReq('POST', { scenario: httpScenario, anchorTs, trigger: 'e2e-http-fail' }));
    const ms = Date.now() - t0;
    const b = res.body || {};
    const hit = adapterHits[adapterHits.length - 1];
    check(`外接适配器失败用例 ${label}：502 PROVIDER_ERROR，error 含「${errSubstrs.join(' / ')}」，stub 收到 1 次请求，耗时 ${ms}ms < ${maxMs}ms`,
      put.status === 200 && res.status === 502 && b.ok === false && b.code === 'PROVIDER_ERROR' && b.provider === 'http' &&
      typeof b.error === 'string' && errSubstrs.every((s) => b.error.includes(s)) &&
      adapterHits.length === hitsBefore + 1 && hit?.path === pathname && ms < maxMs,
      JSON.stringify({ status: res.status, code: b.code, error: b.error, hits: adapterHits.length - hitsBefore, ms }));
  };
  await testAdapterFail('/bad-len', '/bad-len', 2000, ['长度', 'steps+1=6'], 5000);
  await testAdapterFail('/bad-first', '/bad-first', 2000, ['必须等于 initial'], 5000);
  await testAdapterFail('/fail', '/fail', 2000, ['HTTP 500'], 5000);
  await testAdapterFail('/slow', '/slow', 300, ['调用失败'], 2500);
  const runs8b = await api('/api/simulation/runs'); const notifs8b = await api('/api/simulation/notifications');
  check('外接适配器失败用例后：runs 仍 8（失败推演不落盘）、notifications 仍 3', runs8b.total === 8 && notifs8b.total === 3, JSON.stringify({ runs: runs8b.total, notifs: notifs8b.total }));

  const putBackCfg = await apiRaw('/api/simulation/config', jsonReq('PUT', clone(seedDoc)));
  const cfgBack = await api('/api/simulation/config');
  check('还原仿真配置为种子：http provider 回到 enabled=false / url=http://127.0.0.1:8099/simulate / timeoutMs=3000，providers 与 4 场景均与种子一致',
    putBackCfg.status === 200 && putBackCfg.body?.ok === true && cfgBack.providers[1].enabled === false && cfgBack.providers[1].url === 'http://127.0.0.1:8099/simulate' && cfgBack.providers[1].timeoutMs === 3000 &&
    cfgBack.scenarios.length === 4 && deepEq(cfgBack.scenarios, SEED_SCENARIOS_EXP) && deepEq(cfgBack.providers, SEED_PROVIDERS),
    JSON.stringify({ status: putBackCfg.status, p: cfgBack.providers?.[1], n: cfgBack.scenarios?.length }));

  // ======== 13) 事件钩子 webhook（仅回环）：成功记 ok、失败记 hookFailures，notify 不受影响 ========
  const webHook = { id: 'h-e2e-sim-webhook', name: 'E2E 回环 Webhook', enabled: true, on: ['sim.alert'], levels: [], devices: [], scenarios: [], action: { type: 'webhook', url: STUB + '/hook' } };
  const hooksTwo = { schemaVersion: 1, hooks: [clone(hk0.hooks[0]), webHook] };
  const putHooks2 = await apiRaw('/api/simulation/hooks', jsonReq('PUT', hooksTwo));
  const hkTwo = await api('/api/simulation/hooks');
  check('写入两条钩子（notify + 回环 webhook）：PUT hooks → 200，hooks 2 条，webhook action 归一化为 {type,url}，种子钩子保持不变',
    putHooks2.status === 200 && putHooks2.body?.ok === true && hkTwo.hooks.length === 2 && hkTwo.errors.length === 0 &&
    hkTwo.hooks[1].id === 'h-e2e-sim-webhook' && hkTwo.hooks[1].name === 'E2E 回环 Webhook' && deepEq(hkTwo.hooks[1].action, { type: 'webhook', url: STUB + '/hook' }) &&
    deepEq(hkTwo.hooks[0], SEED_HOOKS_EXP[0]),
    JSON.stringify({ status: putHooks2.status, n: hkTwo.hooks?.length, h1: hkTwo.hooks?.[1] }).slice(0, 240));
  const r9res = await apiRaw('/api/simulation/whatif', jsonReq('POST', { scenarioId: 's-pump-stop', trigger: 'e2e-hook-webhook' }));
  const run9 = r9res.body?.run; const w0 = run9?.events?.[0]; const w1 = run9?.events?.[1]; const w1hr = w1?.hookResults || [];
  check('webhook 成功（run #9）：alerts=1、hooks 执行 2 失败 0；sim.alert 的 hookResults=[notify ok, webhook ok(HTTP 200)]',
    r9res.status === 200 && !!run9 && run9.alerts === 1 && run9.hooksExecuted === 2 && run9.hookFailures === 0 && run9.events?.length === 2 &&
    w0?.type === 'sim.run.completed' && w0.hookResults.length === 0 && w1?.type === 'sim.alert' && w1.hookResults.length === 2 &&
    hrOk(w1hr[0]) && w1hr[1]?.hookId === 'h-e2e-sim-webhook' && w1hr[1]?.hookName === 'E2E 回环 Webhook' && w1hr[1]?.action === 'webhook' && w1hr[1]?.ok === true &&
    typeof w1hr[1]?.detail === 'string' && w1hr[1].detail.startsWith('HTTP 200') && typeof w1hr[1]?.ms === 'number',
    JSON.stringify({ status: r9res.status, hk: [run9?.hooksExecuted, run9?.hookFailures], hr: w1hr }));
  const hhit = hookHits[hookHits.length - 1];
  check('webhook 请求契约：POST /hook · header x-dt-simulation-event: sim.alert + application/json · body=事件核心字段（runId/scenarioId/level/device/key/targetId/threshold/value/op/index/ts）',
    !!hhit && hhit.path === '/hook' && hhit.method === 'POST' && hhit.headers['x-dt-simulation-event'] === 'sim.alert' && String(hhit.headers['content-type'] || '').includes('application/json') &&
    hhit.body.type === 'sim.alert' && hhit.body.level === 'warning' && hhit.body.device === 'Opcua-Pump-01' && hhit.body.key === 'gov_rpm' && hhit.body.scenarioId === 's-pump-stop' && hhit.body.runId === run9.id &&
    hhit.body.threshold === 500 && hhit.body.op === 'lt' && hhit.body.targetId === 't-pump-rpm' && eqNum(hhit.body.value, w1.value) && eqNum(hhit.body.index, w1.index) && eqNum(hhit.body.ts, w1.ts) &&
    eqNum(hhit.body.baselineValue, w1.baselineValue) && hhit.body.hookResults === undefined,
    JSON.stringify({ path: hhit?.path, evt: hhit?.headers?.['x-dt-simulation-event'], b: { type: hhit?.body?.type, runId: hhit?.body?.runId } }));
  const runs9 = await api('/api/simulation/runs'); const notifs9 = await api('/api/simulation/notifications');
  check('webhook 成功后：runs total=9、notifications total=4（notify 与 webhook 钩子共存时通知仍正常写入）',
    runs9.total === 9 && runs9.items[0].id === run9.id && notifs9.total === 4 && notifOk(notifs9.items[0], w1, run9),
    JSON.stringify({ runs: runs9.total, notifs: notifs9.total }).slice(0, 200));

  const hooksFailDoc = { schemaVersion: 1, hooks: [clone(hk0.hooks[0]), { ...clone(webHook), action: { type: 'webhook', url: STUB + '/hook-fail' } }] };
  const putHooksFail = await apiRaw('/api/simulation/hooks', jsonReq('PUT', hooksFailDoc));
  const hkFail = await api('/api/simulation/hooks');
  check('webhook 改为失败端点 /hook-fail：PUT hooks → 200，url 通过回环校验', putHooksFail.status === 200 && hkFail.hooks[1]?.action?.url === STUB + '/hook-fail', JSON.stringify({ status: putHooksFail.status, a: hkFail.hooks?.[1]?.action }));
  const hitsBeforeFail = hookHits.length;
  const r10res = await apiRaw('/api/simulation/whatif', jsonReq('POST', { scenarioId: 's-pump-stop', trigger: 'e2e-hook-fail' }));
  const run10 = r10res.body?.run; const f1 = run10?.events?.[1]; const fhr = f1?.hookResults || [];
  check('webhook 失败（run #10）：alerts=1、hooks 执行 2 失败 1；hookResults[1].ok=false、detail 含 HTTP 500，notify 结果仍 ok',
    r10res.status === 200 && !!run10 && run10.alerts === 1 && run10.hooksExecuted === 2 && run10.hookFailures === 1 && run10.events?.length === 2 &&
    fhr.length === 2 && hrOk(fhr[0]) && fhr[1]?.hookId === 'h-e2e-sim-webhook' && fhr[1]?.action === 'webhook' && fhr[1]?.ok === false &&
    typeof fhr[1]?.detail === 'string' && fhr[1].detail.includes('HTTP 500') && hookHits.length === hitsBeforeFail + 1 && hookHits[hookHits.length - 1].path === '/hook-fail',
    JSON.stringify({ status: r10res.status, hk: [run10?.hooksExecuted, run10?.hookFailures], hr: fhr }));
  const runs10 = await api('/api/simulation/runs'); const notifs10 = await api('/api/simulation/notifications');
  const run10Get = await api(`/api/simulation/runs/${encodeURIComponent(run10?.id || 'none')}`);
  check('webhook 失败后：runs total=10、GET runs/<id> 一致、notifications total=5（失败不影响 notify 落通知与 run 落盘）',
    runs10.total === 10 && runs10.items[0].id === run10?.id && run10Get.run?.id === run10?.id && notifs10.total === 5 && notifOk(notifs10.items[0], f1, run10),
    JSON.stringify({ runs: runs10.total, notifs: notifs10.total, get: run10Get.run?.id }).slice(0, 200));

  const putHooksBack = await apiRaw('/api/simulation/hooks', jsonReq('PUT', clone(hooksDoc0)));
  const hkBack = await api('/api/simulation/hooks');
  const notifs10b = await api('/api/simulation/notifications');
  check('还原仿真钩子为种子：hooks 1 条（deepEq 种子）、errors=[]、notifications 仍 5',
    putHooksBack.status === 200 && hkBack.hooks.length === 1 && hkBack.errors.length === 0 && deepEq(hkBack.hooks, SEED_HOOKS_EXP) && notifs10b.total === 5,
    JSON.stringify({ status: putHooksBack.status, n: hkBack.hooks?.length, errs: hkBack.errors }));

  // ======== 14) 离线回放 API（只读，不落盘） ========
  const simHashPreReplay = hashDir(SIM_DIR);
  const bind = await api('/api/simulation/bindings');
  check('回放绑定：GET bindings → source=data/governance/registry.json，3 个资产（motor/pump/tank）字段与注册表一致',
    bind.ok === true && bind.source === 'data/governance/registry.json' && Array.isArray(bind.assets) && bind.assets.length === 3 &&
    deepEq(bind.assets[0], { assetId: 'ast-motor-01', code: 'AST-MOTOR-01', name: '1# 电机', category: 'motor', deviceName: 'Modbus-Motor-01', sceneFile: 'gateway-lab.scene.json', nodeId: 'motor01', tags: ['gateway', 'modbus'] }) &&
    deepEq(bind.assets[1], { assetId: 'ast-pump-01', code: 'AST-PUMP-01', name: '2# 循环泵', category: 'pump', deviceName: 'Opcua-Pump-01', sceneFile: 'gateway-lab.scene.json', nodeId: 'pump01', tags: ['gateway', 'opcua'] }) &&
    deepEq(bind.assets[2], { assetId: 'ast-tank-01', code: 'AST-TANK-01', name: '3# 储罐', category: 'tank', deviceName: 'Tank-01', sceneFile: 'gateway-lab.scene.json', nodeId: 'tank01', tags: ['mqtt'] }),
    JSON.stringify(bind.assets).slice(0, 260));

  const fromA = anchorTs - 1800000; const toA = anchorTs + 1000;
  const refA = await replayRef(tb, motorDev, 'gov_rpm', fromA, toA, 2000);
  check('前置：回放参考窗口 30 分钟内有 gov_rpm 数据（total>0）', refA.total > 0, JSON.stringify({ total: refA.total, count: refA.count }));
  const repA = await api(`/api/simulation/replay?device=Modbus-Motor-01&key=gov_rpm&from=${fromA}&to=${toA}`);
  check('回放（显式 from/to）：回显 device/key/from/to，count=total=参考值>0，points/stats/stepMs 与参考逐点一致，binding=motor01，时间戳严格升序',
    repA.ok === true && repA.device === 'Modbus-Motor-01' && repA.key === 'gov_rpm' && repA.from === fromA && repA.to === toA &&
    repA.count === repA.total && repA.count === refA.total && replayOk(repA, refA) && deepEq(repA.binding, bindOf('ast-motor-01', '1# 电机', 'motor01')) &&
    repA.points.every((p, i) => i === 0 || p.ts > repA.points[i - 1].ts),
    JSON.stringify({ c: repA.count, t: repA.total, rc: refA.count, stepMs: repA.stepMs, rst: refA.stepMs }));
  const tBefore = Date.now();
  const repD = await api('/api/simulation/replay?device=Modbus-Motor-01&key=gov_rpm&windowMs=1800000');
  const tAfter = Date.now();
  const refD = await replayRef(tb, motorDev, 'gov_rpm', repD.from, repD.to, 2000);
  check('回放（默认窗口 windowMs=1800000）：from=to-1800000、to≈now、count>0 且与参考一致、limited=total>count、binding=motor01',
    repD.ok === true && repD.from === repD.to - 1800000 && repD.to >= tBefore && repD.to <= tAfter && repD.count > 0 && repD.count === repD.points.length &&
    repD.total >= repD.count && repD.limited === (repD.total > repD.count) && (repD.count < 2 || repD.stepMs >= 1) &&
    repD.binding?.nodeId === 'motor01' && replayOk(repD, refD),
    JSON.stringify({ from: repD.from, to: repD.to, c: repD.count, t: repD.total, stepMs: repD.stepMs }));
  check('前置：参考窗口原始点数 > 5（可验证抽稀 limit=5）', refA.total > 5, JSON.stringify({ total: refA.total }));
  const repL = await api(`/api/simulation/replay?device=Modbus-Motor-01&key=gov_rpm&from=${fromA}&to=${toA}&limit=5`);
  const refL = await replayRef(tb, motorDev, 'gov_rpm', fromA, toA, 5);
  check('回放抽稀（limit=5）：count=5、limited=true、total=原始点数，抽稀点/步距/stats 与参考一致',
    repL.ok === true && repL.count === 5 && repL.total === refA.total && repL.limited === true && replayOk(repL, refL),
    JSON.stringify({ c: repL.count, t: repL.total, lim: repL.limited, rc: refL.count }));
  const f0 = Date.now() + 600000;
  const repF = await api(`/api/simulation/replay?device=Tank-01&key=gov_level&from=${f0}&to=${f0 + 60000}`);
  check('回放（未来时间窗）：count=0 / total=0 / limited=false / stepMs=0 / points=[] / stats=null，binding=tank01',
    repF.ok === true && repF.count === 0 && repF.total === 0 && repF.limited === false && repF.stepMs === 0 && Array.isArray(repF.points) && repF.points.length === 0 && repF.stats === null && repF.binding?.nodeId === 'tank01',
    JSON.stringify({ c: repF.count, t: repF.total, b: repF.binding }));

  const expectReplayFail = async (label, qs, status, substr) => {
    const res = await apiRaw(`/api/simulation/replay?${qs}`);
    const b = res.body || {};
    check(`回放负例 ${label}：HTTP ${status}，error 含「${substr}」`, res.status === status && b.ok === false && typeof b.error === 'string' && b.error.includes(substr), JSON.stringify({ status: res.status, err: b.error }));
  };
  await expectReplayFail('key 非 gov_ 前缀', 'device=Modbus-Motor-01&key=rpm', 400, 'key 必须是治理后测点');
  await expectReplayFail('device 非法', `device=${encodeURIComponent('bad device!')}&key=gov_rpm`, 400, 'device 非法');
  await expectReplayFail('缺 to', `device=Modbus-Motor-01&key=gov_rpm&from=${fromA}`, 400, 'from 与 to 必须同时提供');
  await expectReplayFail('to<=from', `device=Modbus-Motor-01&key=gov_rpm&from=${toA}&to=${fromA}`, 400, 'to 必须大于 from');
  await expectReplayFail('窗口过短', 'device=Modbus-Motor-01&key=gov_rpm&from=1000&to=1500', 400, '回放窗口至少 1000ms');
  await expectReplayFail('窗口超 7 天', `device=Modbus-Motor-01&key=gov_rpm&from=1000&to=${1000 + 604800001}`, 400, '回放窗口上限 7 天');
  await expectReplayFail('windowMs 过小', 'device=Modbus-Motor-01&key=gov_rpm&windowMs=500', 400, 'windowMs 必须在 1000..604800000 之间');
  await expectReplayFail('limit 过小', 'device=Modbus-Motor-01&key=gov_rpm&limit=1', 400, 'limit 必须是 2..5000 的整数');
  await expectReplayFail('limit 非整数', 'device=Modbus-Motor-01&key=gov_rpm&limit=2.5', 400, 'limit 必须是 2..5000 的整数');
  await expectReplayFail('未知设备', 'device=No-Such-Device-9&key=gov_rpm', 404, '设备不存在：No-Such-Device-9');

  const allRuns = await api('/api/simulation/runs?limit=30');
  const lim3 = await api('/api/simulation/runs?limit=3');
  const byPump = await api('/api/simulation/runs?scenarioId=s-pump-stop');
  const badLim = await api('/api/simulation/runs?limit=abc');
  check('推演历史列表：total=10；limit=3 取最新 3 条（顺序一致）；scenarioId=s-pump-stop 共 3 条且全部为该场景；limit=abc 回退默认（10 条）',
    allRuns.total === 10 && allRuns.items.length === 10 && lim3.total === 10 && lim3.items.length === 3 && deepEq(lim3.items.map((r) => r.id), allRuns.items.slice(0, 3).map((r) => r.id)) &&
    byPump.total === 3 && byPump.items.length === 3 && byPump.items.every((r) => r.scenarioId === 's-pump-stop') &&
    badLim.total === 10 && badLim.items.length === 10,
    JSON.stringify({ all: allRuns.total, lim3: lim3.items?.length, pump: byPump.total, bad: badLim.items?.length }));
  check('回放全程只读：data/simulation 目录哈希不变（无新文件/无改写）', hashDir(SIM_DIR) === simHashPreReplay, JSON.stringify({ same: hashDir(SIM_DIR) === simHashPreReplay }));

  // ======== 15) 多租户与角色隔离：viewer 只读；非 default 租户（编辑器）只读且空集；superadmin 切租户后同样受限 ========
  const V = await loginStudio(resolveCredentials('viewer'));
  const vGet = (p) => rawAs(V.sid, p);
  const vSend = (p, method, body) => rawAs(V.sid, p, { method, body });
  const vCfg = await vGet('/api/simulation/config'); const vRuns = await vGet('/api/simulation/runs'); const vHooks = await vGet('/api/simulation/hooks');
  const vRep = await vGet('/api/simulation/replay?device=Modbus-Motor-01&key=gov_rpm&windowMs=1800000');
  check('viewer 角色可读取仿真资源：config（4 场景）/ hooks（1 条）/ runs（total=10）/ replay（count>=1 且与 points 一致）均为 200',
    vCfg.status === 200 && vCfg.data?.ok === true && vCfg.data.scenarios?.length === 4 && vHooks.status === 200 && vHooks.data?.hooks?.length === 1 &&
    vRuns.status === 200 && vRuns.data?.total === 10 && vRep.status === 200 && vRep.data?.ok === true && vRep.data.count >= 1 && vRep.data.count === vRep.data.points?.length,
    JSON.stringify({ cfg: vCfg.status, hooks: vHooks.status, runs: vRuns.data?.total, rep: vRep.data?.count }));
  const vWhatIf = await vSend('/api/simulation/whatif', 'POST', { scenarioId: 's-motor-load-half' });
  const vPutCfg = await vSend('/api/simulation/config', 'PUT', clone(seedDoc));
  const vPutHooks = await vSend('/api/simulation/hooks', 'PUT', clone(hooksDoc0));
  const forb = (r) => r.status === 403 && r.data?.ok === false && r.data?.code === 'FORBIDDEN' && typeof r.data?.error === 'string' && r.data.error.includes('viewer');
  check('viewer 角色写仿真资源被拒（403 FORBIDDEN：whatif / PUT config / PUT hooks），错误信息说明需要 editor',
    forb(vWhatIf) && forb(vPutCfg) && forb(vPutHooks),
    JSON.stringify({ w: [vWhatIf.status, vWhatIf.data?.code, vWhatIf.data?.error], c: vPutCfg.status, h: vPutHooks.status }).slice(0, 260));
  check('viewer 写尝试后 data/simulation 哈希不变', hashDir(SIM_DIR) === simHashPreReplay, JSON.stringify({ same: hashDir(SIM_DIR) === simHashPreReplay }));

  const cT1 = await apiRaw('/api/admin/tenants', jsonReq('POST', { id: T1, name: `仿真验证租户 ${STAMP}` }));
  if (cT1.status === 200) createdT1 = true;
  const uT1 = await apiRaw('/api/admin/users', jsonReq('POST', { email: T1_EMAIL, name: '仿真租户编辑', role: 'editor', tenantId: T1, password: T1_PW }));
  check('准备临时租户 T1 + editor 账号（superadmin 管理 API）', createdT1 && cT1.body?.tenant?.id === T1 && uT1.status === 200 && !!uT1.body?.user?.id, JSON.stringify({ tenant: cT1.status, user: uT1.status, err: uT1.body?.error }));
  const t1 = await loginStudio({ email: T1_EMAIL, password: T1_PW });
  const t1Get = (p) => rawAs(t1.sid, p);
  const t1Send = (p, method, body) => rawAs(t1.sid, p, { method, body });
  const gCfg = await t1Get('/api/simulation/config'); const gHooks = await t1Get('/api/simulation/hooks'); const gBind = await t1Get('/api/simulation/bindings');
  const gRuns = await t1Get('/api/simulation/runs'); const gNotif = await t1Get('/api/simulation/notifications'); const gRunOne = await t1Get('/api/simulation/runs/srun-x');
  const gRep = await t1Get('/api/simulation/replay?device=Modbus-Motor-01&key=gov_rpm');
  const restOk = (r) => r.status === 200 && r.data?.ok === true && r.data?.restricted === true && r.data?.tenant === T1;
  check('T1 租户读取仿真数据（editor）：8 个 GET 均 200 + restricted=true + tenant=T1 + 空集（config/hooks/bindings/runs/notifications/run 单条/replay 不泄露 default 数据）',
    restOk(gCfg) && gCfg.data.scenarios?.length === 0 && gCfg.data.providers?.length === 0 && gCfg.data.defaults?.replayMaxPoints === 2000 && gCfg.data.config?.scenarios?.length === 0 && gCfg.data.errors?.length === 0 &&
    restOk(gHooks) && gHooks.data.hooks?.length === 0 && gHooks.data.doc?.hooks?.length === 0 &&
    restOk(gBind) && gBind.data.assets?.length === 0 &&
    restOk(gRuns) && gRuns.data.total === 0 && gRuns.data.items?.length === 0 && gRuns.data.updatedAt === null &&
    restOk(gNotif) && gNotif.data.total === 0 && gNotif.data.items?.length === 0 && gNotif.data.updatedAt === null &&
    restOk(gRunOne) && gRunOne.data.run === null &&
    restOk(gRep) && gRep.data.device === 'Modbus-Motor-01' && gRep.data.key === 'gov_rpm' && gRep.data.count === 0 && gRep.data.total === 0 && gRep.data.limited === false &&
    gRep.data.stepMs === 0 && gRep.data.points?.length === 0 && gRep.data.stats === null && gRep.data.binding === null,
    JSON.stringify({ cfg: gCfg.data?.restricted, hooks: gHooks.data?.hooks?.length, bind: gBind.data?.assets?.length, runs: gRuns.data?.total, notif: gNotif.data?.total, rep: gRep.data?.count, run: gRunOne.data?.run }));
  const dCfg = await t1Send('/api/simulation/config', 'PUT', clone(seedDoc));
  const dHooks = await t1Send('/api/simulation/hooks', 'PUT', clone(hooksDoc0));
  const dWhatIf = await t1Send('/api/simulation/whatif', 'POST', { scenarioId: 's-motor-load-half' });
  const tenantForb = (r) => r.status === 403 && r.data?.ok === false && r.data?.code === 'FORBIDDEN_TENANT' && /仅属于默认租户/.test(r.data?.error || '') && String(r.data?.error || '').includes(T1);
  check('T1 租户（editor）写仿真接口：PUT config / PUT hooks / POST whatif 全部 403 FORBIDDEN_TENANT（中文说明含当前租户），且 data/simulation 哈希不变',
    tenantForb(dCfg) && tenantForb(dHooks) && tenantForb(dWhatIf) && hashDir(SIM_DIR) === simHashPreReplay,
    JSON.stringify({ c: [dCfg.status, dCfg.data?.code], h: dHooks.status, w: dWhatIf.status, err: dWhatIf.data?.error }));

  const swT1 = await apiRaw('/api/auth/switch-tenant', jsonReq('POST', { tenantId: T1 }));
  const swCfg = await rawAs(AUTH.sid, '/api/simulation/config');
  const swRuns = await rawAs(AUTH.sid, '/api/simulation/runs');
  const swRep = await rawAs(AUTH.sid, '/api/simulation/replay?device=Modbus-Motor-01&key=gov_rpm');
  const swWhatIf = await rawAs(AUTH.sid, '/api/simulation/whatif', { method: 'POST', body: { scenarioId: 's-motor-load-half' } });
  const swBack = await apiRaw('/api/auth/switch-tenant', jsonReq('POST', { tenantId: 'default' }));
  const swBackCfg = await rawAs(AUTH.sid, '/api/simulation/config');
  const swBackRuns = await rawAs(AUTH.sid, '/api/simulation/runs');
  check('superadmin 切到 T1：仿真读取同样受限（restricted 空集，写 whatif 403 FORBIDDEN_TENANT）；切回 default 恢复 4 场景与 10 条推演记录',
    swT1.status === 200 && swCfg.status === 200 && swCfg.data?.restricted === true && swCfg.data?.tenant === T1 && swCfg.data?.scenarios?.length === 0 &&
    swRuns.data?.restricted === true && swRuns.data?.total === 0 && swRep.data?.restricted === true && swRep.data?.count === 0 &&
    swWhatIf.status === 403 && swWhatIf.data?.code === 'FORBIDDEN_TENANT' &&
    swBack.status === 200 && swBackCfg.status === 200 && swBackCfg.data?.restricted !== true && swBackCfg.data?.scenarios?.length === 4 &&
    swBackRuns.data?.total === 10 && hashDir(SIM_DIR) === simHashPreReplay,
    JSON.stringify({ sw: swT1.status, cfg: swCfg.data?.scenarios?.length, wi: swWhatIf.status, back: swBack.status, backCfg: swBackCfg.data?.scenarios?.length, backRuns: swBackRuns.data?.total }));

  // ======== 16) Studio UI（无头 Chrome + CDP）：仿真面板 推演 / 配置 / 回放 + 3D 联动 ========
  const runsBeforeUi = await api('/api/simulation/runs?limit=30');
  const firstRunId = runsBeforeUi.items[0]?.id;
  check('UI 前基线：runs total=10（items[0]=run #10）、notifications total=5', runsBeforeUi.total === 10 && !!firstRunId && runsBeforeUi.items[0].scenarioId === 's-pump-stop', JSON.stringify({ total: runsBeforeUi.total, id: firstRunId }));

  fs.rmSync(PROFILE, { recursive: true, force: true });
  chrome = spawn(CHROME, [
    '--headless=new',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${PROFILE}`,
    '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--hide-scrollbars', '--window-size=1600,1000', 'about:blank',
  ], { stdio: 'ignore' });

  async function waitJson(url, tries = 80) {
    for (let i = 0; i < tries; i += 1) {
      try { const res = await fetch(url); if (res.ok) return await res.json(); } catch { /* chrome booting */ }
      await sleep(250);
    }
    throw new Error('Chrome DevTools 未就绪: ' + url);
  }
  class CDP {
    constructor(ws) {
      this.ws = ws; this.id = 0; this.pending = new Map(); this.errors = []; this.netFails = [];
      ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(ev.data);
        if (!msg.id && msg.method === 'Runtime.exceptionThrown') {
          this.errors.push(String(msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || '').slice(0, 400));
          if (this.errors.length > 40) this.errors.shift();
        }
        if (!msg.id && msg.method === 'Page.javascriptDialogOpening') {
          this.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
        }
        if (!msg.id && msg.method === 'Network.responseReceived') {
          const r = msg.params?.response || {};
          const url = String(r.url || '');
          if (r.status >= 400 && !/\/favicon\.ico/i.test(url)) {
            this.netFails.push({ url, status: r.status });
            if (this.netFails.length > 40) this.netFails.shift();
          }
        }
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve, reject } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) reject(new Error(msg.error.message));
          else resolve(msg.result);
        }
      });
    }
    send(method, params = {}) {
      const id = (this.id += 1);
      return new Promise((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        this.ws.send(JSON.stringify({ id, method, params }));
        setTimeout(() => {
          if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP 超时: ' + method)); }
        }, 30000);
      });
    }
  }
  const evalExpr = async (c, expr) => {
    const res = await c.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true });
    if (res.exceptionDetails) throw new Error('页面脚本异常: ' + (res.exceptionDetails.exception?.description || res.exceptionDetails.text));
    return res.result?.value;
  };
  const waitFor = async (c, expr, timeoutMs = 20000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      try { if (await evalExpr(c, expr)) return true; } catch { /* navigating */ }
      await sleep(250);
    }
    return false;
  };
  const screenshot = async (c, name) => {
    const { data } = await c.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    const file = path.join(LOGS, name);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    console.log('SHOT  ' + file);
    return file;
  };
  const click = (selector) => `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`;
  const setValue = (selector, value, proto = 'HTMLInputElement') => `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    Object.getOwnPropertyDescriptor(${proto}.prototype, 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`;

  const targets = await waitJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
  const page = targets.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
  cdp = new CDP(ws);
  await cdp.send('Page.enable');
  await setCdpCookie(cdp, AUTH.sid, STUDIO_BASE);
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');
  await cdp.send('Page.navigate', { url: `${STUDIO_BASE}/?scene=gateway-lab.scene.json` });
  const uiReady = await waitFor(cdp, `document.body.dataset.studioReady === '1' && !!window.__DT_STUDIO__`, 45000);
  check('Studio 载入（gateway-lab 场景，__DT_STUDIO__ 就绪）', uiReady);

  const tabClicked = await evalExpr(cdp, `(() => {
    const btns = [...document.querySelectorAll('nav.tabs button')];
    const b = btns.find((x) => x.textContent.trim().startsWith('仿真'));
    if (!b) return false;
    b.click();
    return true;
  })()`);
  const simSettled = await waitFor(cdp, `(() => {
    const d = document.body.dataset;
    return !!document.querySelector('[data-testid=sim-panel]') && d.simSub === 'whatif' && d.simScenarios === '4' && d.simProviders === '2' &&
      d.simHooks === '1' && d.simRuns === '10' && d.simNotifications === '5' && document.querySelectorAll('[data-testid=sim-run-item]').length === 10;
  })()`, 20000);
  check('点击「仿真」页签：面板挂载，并行加载 config（4 场景 / 2 provider）/ hooks（1）/ runs（10）/ notifications（5），默认子页=推演', tabClicked && simSettled);

  const ui0 = await evalExpr(cdp, `(() => {
    const q = (s) => document.querySelector(s);
    const subCount = (id) => { const el = q('[data-testid=sim-sub-' + id + '] .count'); return el ? el.textContent.trim() : null; };
    const sel = q('[data-testid=sim-scenario-select]');
    const opts = sel ? [...sel.options].map((o) => ({ v: o.value, disabled: o.disabled })) : [];
    const res = q('[data-testid=sim-result]');
    const cards = [...document.querySelectorAll('.sim-target')].map((el) => ({ key: el.dataset.key, node: el.dataset.node, alerts: el.dataset.alerts, crossings: el.dataset.crossings }));
    const evs = [...document.querySelectorAll('[data-testid=sim-event]')].map((el) => ({ type: el.dataset.type, level: el.dataset.level, device: el.dataset.device, key: el.dataset.key, ok: el.dataset.hooksOk, failed: el.dataset.hooksFailed }));
    const cr = q('[data-testid=sim-crossing-0-0]');
    const runsDom = [...document.querySelectorAll('[data-testid=sim-run-item]')].map((el) => el.dataset.id);
    const d = document.body.dataset;
    return {
      subs: ['whatif', 'replay', 'config'].map((id) => !!q('[data-testid=sim-sub-' + id + ']')),
      counts: { whatif: subCount('whatif'), replay: subCount('replay'), config: subCount('config') },
      hasRun: !!q('[data-testid=sim-run]'), hasRefresh: !!q('[data-testid=sim-refresh]'),
      opts, selected: sel ? sel.value : null,
      res: res ? { run: res.dataset.run, scenario: res.dataset.scenario, provider: res.dataset.provider, alerts: res.dataset.alerts, targets: res.dataset.targets, steps: res.dataset.steps, dt: res.dataset.dt, hooksOk: res.dataset.hooksOk, hooksFailed: res.dataset.hooksFailed } : null,
      cards, evs,
      crossing: cr ? { op: cr.dataset.op, threshold: cr.dataset.threshold, alert: cr.dataset.alert, level: cr.dataset.level } : null,
      runsDom,
      ds: { lastRun: d.simLastRun, provider: d.simLastProvider, alerts: d.simLastAlerts, runs: d.simRuns, notifs: d.simNotifications },
    };
  })()`);
  check('推演子页概览：3 个子页签 + 计数（4 / 0 / 1）；场景下拉 4 个种子场景（顺序 SEED_IDS）均可用且默认选中 s-motor-load-half；运行/刷新按钮存在',
    ui0.subs.every(Boolean) && ui0.counts.whatif === '4' && ui0.counts.replay === '0' && ui0.counts.config === '1' && ui0.hasRun && ui0.hasRefresh &&
    ui0.opts.length === 4 && deepEq(ui0.opts.map((o) => o.v), SEED_IDS) && ui0.opts.every((o) => !o.disabled) && ui0.selected === 's-motor-load-half',
    JSON.stringify({ counts: ui0.counts, opts: ui0.opts, selected: ui0.selected }).slice(0, 280));
  check('推演子页默认展示最新历史 run（run #10 · s-pump-stop · builtin · alerts 1 · 2 targets · 30 步 × 1000ms · hooksOk 1 / hooksFailed 1），历史列表 10 条且首项一致',
    !!ui0.res && ui0.res.run === firstRunId && ui0.res.scenario === 's-pump-stop' && ui0.res.provider === 'builtin' && ui0.res.alerts === '1' && ui0.res.targets === '2' &&
    ui0.res.steps === '30' && ui0.res.dt === '1000' && ui0.res.hooksOk === '1' && ui0.res.hooksFailed === '1' &&
    ui0.runsDom.length === 10 && ui0.runsDom[0] === firstRunId && ui0.ds.lastRun === firstRunId && ui0.ds.provider === 'builtin' && ui0.ds.alerts === '1',
    JSON.stringify({ res: ui0.res, firstRunId, runs: ui0.runsDom?.length }).slice(0, 280));
  check('推演子页默认事件/越限：2 个事件（run.completed 无钩子；sim.alert warning · Opcua-Pump-01 · gov_rpm · hooksOk 1 / hooksFailed 1）；越限条 lt 500 warning alert=1；2 个目标卡（rpm 有越限 / temperature 无）',
    ui0.evs.length === 2 && ui0.evs[0].type === 'sim.run.completed' && ui0.evs[0].ok === '0' && ui0.evs[0].failed === '0' &&
    ui0.evs[1].type === 'sim.alert' && ui0.evs[1].level === 'warning' && ui0.evs[1].device === 'Opcua-Pump-01' && ui0.evs[1].key === 'gov_rpm' && ui0.evs[1].ok === '1' && ui0.evs[1].failed === '1' &&
    !!ui0.crossing && ui0.crossing.op === 'lt' && ui0.crossing.threshold === '500' && ui0.crossing.alert === '1' && ui0.crossing.level === 'warning' &&
    ui0.cards.length === 2 && ui0.cards[0].key === 'gov_rpm' && ui0.cards[1].key === 'gov_temperature' && ui0.cards[0].alerts === '1' && ui0.cards[1].alerts === '0' && ui0.cards[0].crossings === '1' && ui0.cards[1].crossings === '0',
    JSON.stringify({ evs: ui0.evs, cr: ui0.crossing, cards: ui0.cards }).slice(0, 300));

  const clickedRun = await evalExpr(cdp, click('[data-testid=sim-run]'));
  const runDone = await waitFor(cdp, `(() => {
    const d = document.body.dataset;
    const res = document.querySelector('[data-testid=sim-result]');
    const msg = document.querySelector('[data-testid=sim-message]');
    return d.simRuns === '11' && !!res && res.dataset.run !== ${JSON.stringify(firstRunId)} && res.dataset.scenario === 's-motor-load-half' && !!msg && /推演完成/.test(msg.textContent) && d.simLastRun === res.dataset.run;
  })()`, 20000);
  const ui1 = await evalExpr(cdp, `(() => {
    const q = (s) => document.querySelector(s);
    const res = q('[data-testid=sim-result]');
    const msg = q('[data-testid=sim-message]');
    const cards = [...document.querySelectorAll('.sim-target')].map((el) => ({ key: el.dataset.key, node: el.dataset.node, fb: el.dataset.finalBaseline, fs: el.dataset.finalScenario, fd: el.dataset.finalDelta, bd: el.dataset.baseDrive, sd: el.dataset.scenarioDrive, alerts: el.dataset.alerts, crossings: el.dataset.crossings }));
    const charts = [0, 1].map((ti) => {
      const svg = q('[data-testid=sim-chart-' + ti + ']');
      const b = q('[data-testid=sim-chart-baseline-' + ti + ']');
      const s = q('[data-testid=sim-chart-scenario-' + ti + ']');
      return { points: svg ? svg.dataset.points : null, base: b ? b.getAttribute('points') : null, scn: s ? s.getAttribute('points') : null };
    });
    const evs = [...document.querySelectorAll('[data-testid=sim-event]')].map((el) => ({ type: el.dataset.type, ok: el.dataset.hooksOk, failed: el.dataset.hooksFailed }));
    const runsDom = [...document.querySelectorAll('[data-testid=sim-run-item]')].map((el) => el.dataset.id);
    const d = document.body.dataset;
    return {
      res: res ? { run: res.dataset.run, scenario: res.dataset.scenario, provider: res.dataset.provider, alerts: res.dataset.alerts, targets: res.dataset.targets, steps: res.dataset.steps, dt: res.dataset.dt, hooksOk: res.dataset.hooksOk, hooksFailed: res.dataset.hooksFailed } : null,
      msg: msg ? msg.textContent : '', cards, charts, evs, runsDom,
      ds: { lastRun: d.simLastRun, provider: d.simLastProvider, alerts: d.simLastAlerts, runs: d.simRuns, notifs: d.simNotifications },
    };
  })()`);
  check('点击「运行推演」（s-motor-load-half，trigger=studio）：新 run 成为当前结果，消息“推演完成…”（预警 0），历史 11 条且首项=新 run，通知仍 5',
    clickedRun === true && runDone && !!ui1.res && ui1.res.run !== firstRunId && ui1.res.scenario === 's-motor-load-half' && ui1.res.provider === 'builtin' && ui1.res.alerts === '0' &&
    ui1.res.targets === '2' && ui1.res.steps === '20' && ui1.res.dt === '2000' && ui1.res.hooksOk === '0' && ui1.res.hooksFailed === '0' &&
    /推演完成/.test(ui1.msg) && ui1.runsDom.length === 11 && ui1.runsDom[0] === ui1.res.run && ui1.ds.lastRun === ui1.res.run && ui1.ds.provider === 'builtin' && ui1.ds.alerts === '0' &&
    ui1.ds.runs === '11' && ui1.ds.notifs === '5',
    JSON.stringify({ res: ui1.res, msg: ui1.msg, runs: ui1.runsDom?.length, ds: ui1.ds }).slice(0, 300));
  const ptsOk = (s, n) => typeof s === 'string' && s.trim().split(/\s+/).length === n;
  // 驱动是否不同：转速驱动恒 > 0（降载后 50% 仍不同）；温度驱动由近 60s 斜率反推并钳制在 [0,100]，
  // 当遥测处于强降温相位时基线驱动被钳为 0 → 场景驱动也为 0 → 两线重合、终值相等（模型正确行为，非缺陷）
  const driveDiff = ui1.cards.map((c) => Number(c.sd) !== Number(c.bd));
  const finalsOk = ui1.cards.every((c, ti) => (driveDiff[ti] ? Number(c.fs) < Number(c.fb) && Number(c.fd) < 0 : Number(c.fs) === Number(c.fb) && Number(c.fd) === 0));
  check('推演结果曲线与数值对比：2 个目标（gov_rpm / gov_temperature，节点 motor01，均无越限）；两张 SVG 各 21 点，基线/场景 polyline 各 21 坐标；驱动不同则两线不同且场景终值低于基线，驱动相同（温度强降温钳制为 0）则两线重合、终值相等',
    ui1.cards.length === 2 && ui1.cards[0].key === 'gov_rpm' && ui1.cards[1].key === 'gov_temperature' && ui1.cards.every((c) => c.node === 'motor01' && c.alerts === '0' && c.crossings === '0') &&
    driveDiff[0] === true && finalsOk && Number(ui1.cards[1].fd) <= 0 &&
    ui1.charts.every((c, ti) => c.points === '21' && ptsOk(c.base, 21) && ptsOk(c.scn, 21) && (c.base !== c.scn) === driveDiff[ti]),
    JSON.stringify({ cards: ui1.cards, charts: ui1.charts.map((c) => ({ p: c.points, n: c.base ? c.base.trim().split(/\s+/).length : 0, diff: c.base !== c.scn })) }).slice(0, 360));
  check('推演结果事件区：仅 1 个 run.completed 事件且未匹配钩子（hooksOk 0 / failed 0）',
    ui1.evs.length === 1 && ui1.evs[0].type === 'sim.run.completed' && ui1.evs[0].ok === '0' && ui1.evs[0].failed === '0', JSON.stringify(ui1.evs));
  const runsAfterUi = await api('/api/simulation/runs?limit=30');
  const notifsAfterUi = await api('/api/simulation/notifications');
  const topRun = runsAfterUi.items[0];
  check('UI 推演落盘：GET runs total=11、items[0]=UI 新 run（trigger=studio / scenarioId=s-motor-load-half / provider=builtin / targets 2 / alerts 0 / dt 2000 × 20）；notifications 仍 5',
    runsAfterUi.total === 11 && topRun.id === ui1.res.run && topRun.trigger === 'studio' && topRun.scenarioId === 's-motor-load-half' && topRun.provider === 'builtin' && topRun.targets?.length === 2 && topRun.alerts === 0 && topRun.dtMs === 2000 && topRun.steps === 20 &&
    notifsAfterUi.total === 5,
    JSON.stringify({ total: runsAfterUi.total, top: { id: topRun?.id, trigger: topRun?.trigger, sc: topRun?.scenarioId, alerts: topRun?.alerts }, notifs: notifsAfterUi.total }).slice(0, 240));
  await screenshot(cdp, 'verify-simulation-whatif.png');

  // ---- 配置子页：providers / 场景 / 钩子 / 通知 / 适配器契约 + 非法 JSON 校验与重置 ----
  const clickCfg = await evalExpr(cdp, click('[data-testid=sim-sub-config]'));
  const cfgSettled = await waitFor(cdp, `(() => {
    const d = document.body.dataset;
    return d.simSub === 'config' && document.querySelectorAll('[data-testid=sim-scenario-card]').length === 4 && document.querySelectorAll('[data-testid=sim-notif]').length === 5 &&
      !!document.querySelector('[data-testid=sim-provider-builtin]') && !!document.querySelector('[data-testid=sim-provider-http]') &&
      (document.querySelector('[data-testid=sim-config-json]')?.value || '').includes('http://127.0.0.1:8099/simulate') &&
      (document.querySelector('[data-testid=sim-hooks-json]')?.value || '').includes('h-sim-alert-notify');
  })()`, 10000);
  check('配置子页：点击后加载 config/hooks/notifications，4 张场景卡、5 条通知、2 个 provider、配置与钩子 JSON 就绪', clickCfg === true && cfgSettled);
  const uiCfg = await evalExpr(cdp, `(() => {
    const q = (s) => document.querySelector(s);
    const pb = q('[data-testid=sim-provider-builtin]'); const ph = q('[data-testid=sim-provider-http]');
    const cards = [...document.querySelectorAll('[data-testid=sim-scenario-card]')].map((el) => ({ id: el.dataset.id, provider: el.dataset.provider, enabled: el.dataset.enabled, targets: el.dataset.targets, dt: el.dataset.dt, steps: el.dataset.steps }));
    const hook = q('[data-testid=sim-hook-h-sim-alert-notify]');
    const notifs = [...document.querySelectorAll('[data-testid=sim-notif]')].map((el) => ({ type: el.dataset.type, level: el.dataset.level, device: el.dataset.device, source: el.dataset.source, hook: el.dataset.hook }));
    const doc = q('[data-testid=sim-adapter-doc]');
    return {
      pb: pb ? { kind: pb.dataset.kind, enabled: pb.dataset.enabled, url: pb.dataset.url } : null,
      ph: ph ? { kind: ph.dataset.kind, enabled: ph.dataset.enabled, url: ph.dataset.url } : null,
      cards,
      hook: hook ? { enabled: hook.dataset.enabled, type: hook.dataset.type, on: hook.dataset.on } : null,
      notifs,
      docText: doc ? doc.textContent : '',
    };
  })()`);
  check('配置子页 provider：builtin（enabled=1）与 http（kind=http / enabled=0 / url=http://127.0.0.1:8099/simulate）',
    deepEq(uiCfg.pb, { kind: 'builtin', enabled: '1', url: '' }) && deepEq(uiCfg.ph, { kind: 'http', enabled: '0', url: 'http://127.0.0.1:8099/simulate' }),
    JSON.stringify({ pb: uiCfg.pb, ph: uiCfg.ph }));
  check('配置子页场景卡 4 张（顺序=SEED_IDS，均 builtin 且启用；dt / steps / targets 与种子一致）',
    deepEq(uiCfg.cards, [
      { id: 's-motor-load-half', provider: 'builtin', enabled: '1', targets: '2', dt: '2000', steps: '20' },
      { id: 's-pump-stop', provider: 'builtin', enabled: '1', targets: '2', dt: '1000', steps: '30' },
      { id: 's-tank-level-high', provider: 'builtin', enabled: '1', targets: '1', dt: '2000', steps: '30' },
      { id: 's-tank-temp-ambient', provider: 'builtin', enabled: '1', targets: '1', dt: '5000', steps: '24' },
    ]), JSON.stringify(uiCfg.cards));
  check('配置子页钩子与通知：h-sim-alert-notify（notify / on=sim.alert / enabled=1）；5 条通知且首条=sim.alert · warning · Opcua-Pump-01 · source=notify · hook=h-sim-alert-notify；适配器契约文档含 dt-simulation-adapter/v1 与 scenario[0] 约束',
    deepEq(uiCfg.hook, { enabled: '1', type: 'notify', on: 'sim.alert' }) &&
    uiCfg.notifs.length === 5 && uiCfg.notifs[0].type === 'sim.alert' && uiCfg.notifs[0].level === 'warning' && uiCfg.notifs[0].device === 'Opcua-Pump-01' && uiCfg.notifs[0].source === 'notify' && uiCfg.notifs[0].hook === 'h-sim-alert-notify' &&
    uiCfg.docText.includes('dt-simulation-adapter/v1') && uiCfg.docText.includes('scenario[0] 必须等于 initial'),
    JSON.stringify({ hook: uiCfg.hook, n0: uiCfg.notifs?.[0], docLen: uiCfg.docText?.length }).slice(0, 280));

  await evalExpr(cdp, `(() => { const d = document.querySelector('[data-testid=sim-config-box]'); if (d) d.open = true; return !!d; })()`);
  const badCfgText = await evalExpr(cdp, `(() => {
    const ta = document.querySelector('[data-testid=sim-config-json]');
    if (!ta) return null;
    const doc = JSON.parse(ta.value);
    doc.providers[1].enabled = true;
    doc.providers[1].url = 'http://evil.example/x';
    return JSON.stringify(doc, null, 2);
  })()`);
  const setBadCfg = await evalExpr(cdp, setValue('[data-testid=sim-config-json]', badCfgText, 'HTMLTextAreaElement'));
  const clickApplyCfg = await evalExpr(cdp, click('[data-testid=sim-config-apply]'));
  const badCfgShown = await waitFor(cdp, `(() => {
    const m = document.querySelector('[data-testid=sim-message]'); const e = document.querySelector('[data-testid=sim-config-errors]');
    return !!m && /仿真配置校验失败/.test(m.textContent) && !!e && /回环/.test(e.textContent);
  })()`, 8000);
  const cfgAfterBad = await api('/api/simulation/config');
  check('配置 JSON 非法（http url=外部主机 + enabled=true）→ 前端显示“仿真配置校验失败”与含「回环」的错误列表；服务端配置不变（4 场景、http 未启用、默认 url）',
    setBadCfg === true && clickApplyCfg === true && badCfgShown && cfgAfterBad.scenarios.length === 4 && cfgAfterBad.providers[1].enabled === false && cfgAfterBad.providers[1].url === 'http://127.0.0.1:8099/simulate',
    JSON.stringify({ set: setBadCfg, click: clickApplyCfg, shown: badCfgShown, p: cfgAfterBad.providers?.[1] }).slice(0, 240));
  const clickResetCfg = await evalExpr(cdp, click('[data-testid=sim-config-reset]'));
  const cfgResetOk = await waitFor(cdp, `(() => {
    const ta = document.querySelector('[data-testid=sim-config-json]');
    return !!ta && ta.value.includes('http://127.0.0.1:8099/simulate') && !ta.value.includes('evil.example') && !document.querySelector('[data-testid=sim-config-errors]');
  })()`, 5000);
  check('点击「重置为当前配置」：textarea 恢复为服务端配置（含默认 8099 url、无 evil.example）且错误列表消失', clickResetCfg === true && cfgResetOk);

  await evalExpr(cdp, `(() => { const d = document.querySelector('[data-testid=sim-hooks-box]'); if (d) d.open = true; return !!d; })()`);
  const badHooksText = await evalExpr(cdp, `(() => {
    const ta = document.querySelector('[data-testid=sim-hooks-json]');
    if (!ta) return null;
    const doc = JSON.parse(ta.value);
    doc.hooks.push({ id: 'h-e2e-bad', name: '非法钩子', enabled: true, on: ['bad.event'], action: { type: 'notify', message: 'x' } });
    return JSON.stringify(doc, null, 2);
  })()`);
  const setBadHooks = await evalExpr(cdp, setValue('[data-testid=sim-hooks-json]', badHooksText, 'HTMLTextAreaElement'));
  const clickApplyHooks = await evalExpr(cdp, click('[data-testid=sim-hooks-apply]'));
  const badHooksShown = await waitFor(cdp, `(() => {
    const m = document.querySelector('[data-testid=sim-message]'); const e = document.querySelector('[data-testid=sim-hooks-errors]');
    return !!m && /仿真钩子校验失败/.test(m.textContent) && !!e && /on 仅支持/.test(e.textContent);
  })()`, 8000);
  const hooksAfterBad = await api('/api/simulation/hooks');
  check('钩子 JSON 非法（on: bad.event）→ 前端显示“仿真钩子校验失败”与含「on 仅支持」的错误列表；服务端钩子仍 1 条（种子 h-sim-alert-notify）',
    setBadHooks === true && clickApplyHooks === true && badHooksShown && hooksAfterBad.hooks.length === 1 && hooksAfterBad.hooks[0].id === 'h-sim-alert-notify',
    JSON.stringify({ set: setBadHooks, click: clickApplyHooks, shown: badHooksShown, hooks: hooksAfterBad.hooks?.length }));
  const clickResetHooks = await evalExpr(cdp, click('[data-testid=sim-hooks-reset]'));
  const hooksResetOk = await waitFor(cdp, `(() => {
    const ta = document.querySelector('[data-testid=sim-hooks-json]');
    return !!ta && ta.value.includes('h-sim-alert-notify') && !ta.value.includes('h-e2e-bad') && !document.querySelector('[data-testid=sim-hooks-errors]');
  })()`, 5000);
  check('点击「重置为当前钩子」：textarea 恢复为 1 条种子钩子（无 h-e2e-bad）且错误列表消失', clickResetHooks === true && hooksResetOk);
  await screenshot(cdp, 'verify-simulation-config.png');

  // ---- 回放子页：加载 / 3D 高亮 / 浮动标签 / 倍速 / 播放 / 暂停 / seek / 停止 ----
  const clickReplay = await evalExpr(cdp, click('[data-testid=sim-sub-replay]'));
  const replaySettled = await waitFor(cdp, `(() => {
    const d = document.body.dataset;
    const q = (s) => document.querySelector(s);
    return d.simSub === 'replay' && q('[data-testid=sim-replay-device]')?.value === 'Modbus-Motor-01' && q('[data-testid=sim-replay-key]')?.value === 'gov_rpm' &&
      String(q('[data-testid=sim-replay-window]')?.value) === '1800000' && q('[data-testid=sim-replay-3d]')?.checked === true;
  })()`, 10000);
  check('回放子页：切到回放并加载绑定，默认 设备=Modbus-Motor-01 / 测点=gov_rpm / 时间窗=30 分钟（1800000ms）/ 3D 联动勾选', clickReplay === true && replaySettled);

  const clickLoadReplay = await evalExpr(cdp, click('[data-testid=sim-replay-load]'));
  const replayReady = await waitFor(cdp, `(() => {
    const d = document.body.dataset;
    return d.simReplayState === 'ready' && Number(d.simReplayCount) > 0 && d.simReplayNode === 'motor01' && d.simReplayHighlight === '1';
  })()`, 20000);
  const uiRep = await evalExpr(cdp, `(() => {
    const q = (s) => document.querySelector(s);
    const d = document.body.dataset;
    const box = q('[data-testid=sim-replay-box]');
    const chart = q('[data-testid=sim-replay-chart]');
    const ro = q('[data-testid=sim-replay-readout]');
    const st = q('[data-testid=sim-replay-state]');
    const tag = q('[data-testid=sim-replay-tag]');
    const ed = window.__DT_STUDIO__ && window.__DT_STUDIO__.editor;
    const msg = q('[data-testid=sim-message]');
    const s = window.__DT_STUDIO__;
    return {
      box: box ? { device: box.dataset.device, key: box.dataset.key, count: box.dataset.count, total: box.dataset.total, stepMs: box.dataset.stepMs, node: box.dataset.node, scene: box.dataset.scene, mismatch: box.dataset.sceneMismatch } : null,
      chartPoints: chart ? chart.dataset.points : null,
      ro: ro ? { index: ro.dataset.index, ts: ro.dataset.ts, value: ro.dataset.value, cursorTs: ro.dataset.cursorTs, state: ro.dataset.state, text: ro.textContent } : null,
      st: st ? st.dataset.state : null,
      tag: tag ? { node: tag.dataset.node, index: tag.dataset.index, ts: tag.dataset.ts, value: tag.dataset.value, highlight: tag.dataset.highlight, text: tag.textContent } : null,
      ed: ed ? { replayNodeId: ed.replayNodeId, meshes: ed.replayHighlightMeshes, color: ed.replayColor } : null,
      checked: q('[data-testid=sim-replay-3d]') ? q('[data-testid=sim-replay-3d]').checked : null,
      msg: msg ? msg.textContent : '',
      file: s && s.state ? s.state.file : '',
      ds: { state: d.simReplayState, index: d.simReplayIndex, count: d.simReplayCount, total: d.simReplayTotal, speed: d.simReplaySpeed, device: d.simReplayDevice, key: d.simReplayKey, node: d.simReplayNode, scene: d.simReplayScene, ts: d.simReplayTs, pointTs: d.simReplayPointTs, value: d.simReplayValue, highlight: d.simReplayHighlight, link: d.simReplayLink, tagVisible: d.simReplayTagVisible },
    };
  })()`);
  check('回放加载（30 分钟窗口）：count=总点数>0、total>=count、步距>=1、节点 motor01、场景 gateway-lab.scene.json、无场景不匹配；图表点数=count；读数 #1/count 且游标=首点时间',
    clickLoadReplay === true && replayReady && !!uiRep.box && uiRep.box.device === 'Modbus-Motor-01' && uiRep.box.key === 'gov_rpm' &&
    uiRep.box.count === uiRep.ds.count && Number(uiRep.ds.count) > 0 && Number(uiRep.box.total) >= Number(uiRep.box.count) && Number(uiRep.box.stepMs) >= 1 &&
    uiRep.box.node === 'motor01' && uiRep.box.scene === 'gateway-lab.scene.json' && uiRep.box.mismatch === '0' &&
    uiRep.chartPoints === uiRep.ds.count && !!uiRep.ro && uiRep.ro.index === '0' && uiRep.ro.state === 'ready' && uiRep.ro.ts === uiRep.ds.pointTs && uiRep.ro.cursorTs === uiRep.ds.ts && uiRep.ro.value === uiRep.ds.value &&
    uiRep.ro.text.includes('1/') && uiRep.ro.text.includes('Modbus-Motor-01') && uiRep.ro.text.includes('gov_rpm') &&
    uiRep.st === 'ready' && uiRep.ds.state === 'ready' && uiRep.ds.link === '1' && uiRep.ds.speed === '1' && uiRep.ds.device === 'Modbus-Motor-01' && uiRep.ds.key === 'gov_rpm' && uiRep.ds.node === 'motor01' && uiRep.ds.scene === 'gateway-lab.scene.json' && uiRep.checked === true && uiRep.ds.highlight === '1',
    JSON.stringify({ box: uiRep.box, ro: uiRep.ro ? { i: uiRep.ro.index, ts: uiRep.ro.ts, cur: uiRep.ro.cursorTs } : null, ds: uiRep.ds }).slice(0, 320));
  check('3D 联动（回放高亮 + 浮动标签）：editor.replayNodeId=motor01、replayHighlightMeshes>0、replayColor=#ffb347；标签指向 motor01 且 highlight=1 / index=0 / ts=首点；消息“回放已加载…节点 motor01”；当前场景 gateway-lab.scene.json',
    !!uiRep.ed && uiRep.ed.replayNodeId === 'motor01' && uiRep.ed.meshes > 0 && uiRep.ed.color === '#ffb347' &&
    !!uiRep.tag && uiRep.tag.node === 'motor01' && uiRep.tag.highlight === '1' && uiRep.tag.index === '0' && uiRep.tag.ts === uiRep.ds.pointTs && uiRep.tag.text.includes('motor01') && uiRep.tag.text.includes('gov_rpm') &&
    uiRep.msg.includes('回放已加载') && uiRep.msg.includes('节点 motor01') && String(uiRep.file).split(/[\\/]/).pop() === 'gateway-lab.scene.json',
    JSON.stringify({ ed: uiRep.ed, tag: uiRep.tag ? { node: uiRep.tag.node, idx: uiRep.tag.index, hl: uiRep.tag.highlight } : null, msg: uiRep.msg, file: uiRep.file }).slice(0, 280));

  const clickSpeed4 = await evalExpr(cdp, click('[data-testid=sim-replay-speed-4]'));
  const speed4Ok = await waitFor(cdp, `document.body.dataset.simReplaySpeed === '4'`, 4000);
  check('倍速按钮 4×：simReplaySpeed=4', clickSpeed4 === true && speed4Ok);
  const beforePlay = await evalExpr(cdp, `({ ts: Number(document.body.dataset.simReplayTs), index: Number(document.body.dataset.simReplayIndex) })`);
  const clickPlay = await evalExpr(cdp, click('[data-testid=sim-replay-play]'));
  const playStarted = await waitFor(cdp, `['playing','ended'].includes(document.body.dataset.simReplayState)`, 5000);
  await sleep(900);
  const afterPlay = await evalExpr(cdp, `(() => { const d = document.body.dataset; const ro = document.querySelector('[data-testid=sim-replay-readout]'); return { state: d.simReplayState, ts: Number(d.simReplayTs), index: Number(d.simReplayIndex), pointTs: Number(d.simReplayPointTs), cursor: ro ? Number(ro.dataset.cursorTs) : null, roState: ro ? ro.dataset.state : null }; })()`);
  check('点击播放（4×）：进入 playing/ended；约 0.9s 后游标前进或到达末尾',
    clickPlay === true && playStarted && ['playing', 'ended'].includes(afterPlay.state) && (afterPlay.ts > beforePlay.ts || afterPlay.index > beforePlay.index || afterPlay.state === 'ended'),
    JSON.stringify({ beforePlay, afterPlay }));
  if (afterPlay.state === 'playing') {
    const clickPause = await evalExpr(cdp, click('[data-testid=sim-replay-pause]'));
    const pauseOk = clickPause === true && await waitFor(cdp, `document.body.dataset.simReplayState === 'paused'`, 5000);
    const snapExpr = `(() => { const d = document.body.dataset; const ro = document.querySelector('[data-testid=sim-replay-readout]'); return { state: d.simReplayState, ts: Number(d.simReplayTs), index: Number(d.simReplayIndex), pointTs: Number(d.simReplayPointTs), cursor: ro ? Number(ro.dataset.cursorTs) : null, roState: ro ? ro.dataset.state : null, roIndex: ro ? ro.dataset.index : null }; })()`;
    const p1 = await evalExpr(cdp, snapExpr);
    await sleep(800);
    const p2 = await evalExpr(cdp, snapExpr);
    check('点击暂停：state=paused；约 0.8s 后游标 / 索引 / 读数完全冻结（ts、index、cursor、pointTs 均不变，cursor>=pointTs，读数 #index+1）',
      pauseOk && !!p1 && !!p2 && p1.state === 'paused' && p2.state === 'paused' && p1.ts === p2.ts && p1.index === p2.index && p1.cursor === p2.cursor && p1.pointTs === p2.pointTs &&
      p1.cursor >= p1.pointTs && p1.ts === p1.cursor && p1.roState === 'paused' && p1.roIndex === String(p1.index),
      JSON.stringify({ p1, p2 }));
  } else {
    check('点击暂停：state=paused；约 0.8s 后游标 / 索引 / 读数完全冻结（ts、index、cursor、pointTs 均不变，cursor>=pointTs，读数 #index+1）', false, '回放在 0.9s 内已到达末尾，未进入暂停分支：' + JSON.stringify(afterPlay));
  }

  const seekTo = await evalExpr(cdp, `(() => {
    const el = document.querySelector('[data-testid=sim-replay-seek]');
    if (!el) return -1;
    const to = Math.min(2, Number(el.max));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(to));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    window.__simSeekTo = to;
    return to;
  })()`);
  const seekOk = await waitFor(cdp, `document.body.dataset.simReplayIndex === String(window.__simSeekTo) && document.body.dataset.simReplayState === 'paused'`, 4000);
  const uiSeek = await evalExpr(cdp, `(() => {
    const d = document.body.dataset;
    const ro = document.querySelector('[data-testid=sim-replay-readout]');
    const tag = document.querySelector('[data-testid=sim-replay-tag]');
    const seek = document.querySelector('[data-testid=sim-replay-seek]');
    return {
      to: String(window.__simSeekTo),
      index: d.simReplayIndex, pointTs: d.simReplayPointTs, ts: d.simReplayTs, value: d.simReplayValue, state: d.simReplayState,
      ro: ro ? { index: ro.dataset.index, ts: ro.dataset.ts, value: ro.dataset.value, cursorTs: ro.dataset.cursorTs, text: ro.textContent } : null,
      tag: tag ? { index: tag.dataset.index, ts: tag.dataset.ts, value: tag.dataset.value, highlight: tag.dataset.highlight } : null,
      seekVal: seek ? seek.value : null,
    };
  })()`);
  check('拖动进度条 seek（input 事件，目标=min(2,max)）：索引与游标对齐到目标点；数据集 / 读数 / 浮动标签三处 index、ts、value 完全一致（cursor=ts=pointTs）',
    typeof seekTo === 'number' && seekTo >= 0 && seekOk && uiSeek.to === String(seekTo) && uiSeek.index === String(seekTo) && uiSeek.seekVal === String(seekTo) &&
    !!uiSeek.ro && uiSeek.ro.index === String(seekTo) && !!uiSeek.tag && uiSeek.tag.index === String(seekTo) &&
    uiSeek.pointTs === uiSeek.ro.ts && uiSeek.ts === uiSeek.ro.ts && uiSeek.ro.cursorTs === uiSeek.ro.ts && uiSeek.value === uiSeek.ro.value &&
    uiSeek.tag.ts === uiSeek.ro.ts && uiSeek.tag.value === uiSeek.ro.value && uiSeek.tag.highlight === '1' &&
    uiSeek.state === 'paused' && uiSeek.ro.text.includes('/' + uiRep.ds.count) && uiSeek.ro.text.includes('Modbus-Motor-01 · gov_rpm'),
    JSON.stringify({ seekTo, index: uiSeek.index, ro: uiSeek.ro ? { i: uiSeek.ro.index, ts: uiSeek.ro.ts, cur: uiSeek.ro.cursorTs, v: uiSeek.ro.value } : null, tag: uiSeek.tag }).slice(0, 320));
  const shotReplay = await screenshot(cdp, 'verify-simulation-replay.png');
  check('回放截图已产出（verify-simulation-replay.png）', fs.existsSync(shotReplay) && fs.statSync(shotReplay).size > 5000, String(shotReplay));

  const clickStop = await evalExpr(cdp, click('[data-testid=sim-replay-stop]'));
  const stopOk = await waitFor(cdp, `(() => {
    const d = document.body.dataset;
    const ed = window.__DT_STUDIO__ && window.__DT_STUDIO__.editor;
    return d.simReplayState === 'stopped' && d.simReplayIndex === '0' && d.simReplayHighlight === '0' && d.simReplayTagVisible === '0' &&
      !document.querySelector('[data-testid=sim-replay-tag]') && !!ed && ed.replayNodeId === null && ed.replayHighlightMeshes === 0;
  })()`, 8000);
  const uiStop = await evalExpr(cdp, `(() => { const d = document.body.dataset; const ro = document.querySelector('[data-testid=sim-replay-readout]'); const ed = window.__DT_STUDIO__ && window.__DT_STUDIO__.editor; return { ts: d.simReplayTs, pointTs: d.simReplayPointTs, index: d.simReplayIndex, state: d.simReplayState, highlight: d.simReplayHighlight, roState: ro ? ro.dataset.state : null, roIndex: ro ? ro.dataset.index : null, ed: ed ? { n: ed.replayNodeId, m: ed.replayHighlightMeshes } : null }; })()`);
  check('点击停止：state=stopped、索引回 0、游标回首点；3D 回放高亮清除（editor.replayNodeId=null、replayHighlightMeshes=0）；浮动标签移除',
    clickStop === true && stopOk && uiStop.ts === uiStop.pointTs && uiStop.index === '0' && uiStop.state === 'stopped' && uiStop.highlight === '0' && uiStop.roState === 'stopped' && uiStop.roIndex === '0' && !!uiStop.ed && uiStop.ed.n === null && uiStop.ed.m === 0,
    JSON.stringify({ clickStop, stopOk, uiStop }).slice(0, 300));

  check('Studio 页面无未捕获运行时异常（Runtime.exceptionThrown = 0）', cdp.errors.length === 0, cdp.errors.slice(0, 3).join(' | ').slice(0, 400));
  const fiveXx = cdp.netFails.filter((f) => typeof f.status === 'number' && f.status >= 500);
  check('Studio 页面无 5xx 网络响应（全程仅预期内的 2 次非法 JSON 400 校验响应）', fiveXx.length === 0 && cdp.netFails.every((f) => f.status < 500), JSON.stringify(cdp.netFails.slice(0, 8)).slice(0, 320));
  check('UI 全程后只读边界仍成立：data/governance、data/analysis 哈希与测试前一致', hashDir(GOV_DIR) === govHash0 && hashDir(ANA_DIR) === anaHash0, JSON.stringify({ gov: hashDir(GOV_DIR) === govHash0, ana: hashDir(ANA_DIR) === anaHash0 }));

} catch (e) {
  check('E2E 执行未抛出异常', false, e && e.stack ? e.stack.split('\n').slice(0, 4).join(' | ') : String(e));
} finally {
  try { if (cdp?.ws) cdp.ws.close(); } catch { /* ignore */ }
  try { if (chrome) chrome.kill(); } catch { /* ignore */ }
  try { if (stubServer) { stubServer.closeAllConnections?.(); stubServer.close(); } } catch { /* ignore */ }
  try {
    if (createdT1 || T1_EMAIL) {
      const swBack = await apiRaw('/api/auth/switch-tenant', jsonReq('POST', { tenantId: 'default' }));
      const ul = await apiRaw('/api/admin/users');
      const u = (ul.body?.users || []).find((x) => x.email === T1_EMAIL);
      if (u) await apiRaw(`/api/admin/users?id=${encodeURIComponent(u.id)}`, { method: 'DELETE' });
      if (createdT1) await apiRaw(`/api/admin/tenants?id=${encodeURIComponent(T1)}`, { method: 'DELETE' });
      if (u || createdT1) console.log(`CLEANUP  临时租户/用户已清理（${T1} / ${T1_EMAIL}，switchBack=${swBack.status}）`);
    }
  } catch (e) { console.log('CLEANUP-WARN  临时租户/用户清理失败：' + (e && e.message ? e.message : e)); }
  try {
    if (govBackupDone) restoreDir(GOV_DIR, GOV_BACKUP);
    if (anaBackupDone) restoreDir(ANA_DIR, ANA_BACKUP);
    if (simBackupDone) restoreDir(SIM_DIR, SIM_BACKUP);
    console.log('CLEANUP  已恢复 data/governance、data/analysis、data/simulation 备份');
  } catch (e) { console.log('CLEANUP-WARN  恢复数据备份失败：' + (e && e.message ? e.message : e)); }
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch { /* ignore */ }
}
const passed = results.filter((r) => r.ok).length;
console.log(`\n== verify-simulation：${passed}/${results.length} PASS ==`);
process.exit(failures ? 1 : 0);








