// M4 分析 E2E。
// 运行：node tools/verify/verify-analysis.mjs
// 前置：Studio 5190 + ThingsBoard 8080 可用；data/analysis 已 provision（脚本开头会幂等执行 provision-analysis）。
// 覆盖：provision 幂等、配置校验（规则/关注测点/钩子）、确定性告警状态机（pending → firing → 回差保持 → resolved → 幂等）、
//      过滤查询、只读边界（不改 data/governance / 不回写 TB）、趋势统计 + z-score/突变/线性外推、
//      事件钩子（notify / 回环 webhook / vm 沙箱脚本 / 失败与超时）、worker --once、多租户与只读角色、
//      Studio「分析」面板 UI（告警/趋势/规则/事件 4 个子页签 + 截图）。
// 清理：finally 恢复 data/analysis 与 data/governance 备份，并把 a-demo-pressure-high 的水位推进到测试注入的最新时间戳（避免后续重放）。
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
const TB_URL = (process.env.TB_URL || 'http://localhost:8080').replace(/\/$/, '');
const ANA_DIR = path.join(ROOT, 'data', 'analysis');
const GOV_DIR = path.join(ROOT, 'data', 'governance');
const ANA_BACKUP = path.join(LOGS, 'verify-analysis-backup');
const GOV_BACKUP = path.join(LOGS, 'verify-analysis-gov-backup');
const DEMO_DEVICE = 'Gov-Demo-01';
const PRESSURE_RULE = 'a-demo-pressure-high';
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PROFILE = path.join(LOGS, 'chrome-m4');
const CDP_PORT = 9224;
const STAMP = Date.now().toString(36);
const T1 = `ana-t1-${STAMP}`.slice(0, 32);
const T1_EMAIL = `ana-editor-${STAMP}@local`;
const T1_PW = 'Ana-Editor-Pass-123';

const results = [];
let failures = 0;
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok });
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  · ' + String(detail).slice(0, 300) : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const approx = (a, b, eps = 1e-6) => Math.abs(Number(a) - Number(b)) <= eps;
const close = (a, b, eps = 1e-3) => a !== null && a !== undefined && b !== null && b !== undefined && Number.isFinite(Number(a)) && Math.abs(Number(a) - Number(b)) <= eps;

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

// 独立参考实现：滑动窗口统计 / 异常 / 预测（只用于计算期望值）
function refStats(points, windowMs, horizonMs, minSamples, zThreshold, spikePct) {
  if (!points.length) return null;
  const sorted = [...points].sort((a, b) => a.ts - b.ts);
  const anchor = sorted[sorted.length - 1].ts;
  const win = sorted.filter((p) => p.ts >= anchor - windowMs && p.ts <= anchor);
  const n = win.length;
  const vals = win.map((p) => p.v);
  const mean = vals.reduce((a, b) => a + b, 0) / n;
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const std = Math.sqrt(vals.reduce((a, b) => a + (b - mean) * (b - mean), 0) / n);
  let slope = 0;
  let intercept = mean;
  if (n >= 2) {
    let sx = 0; let sy = 0; let sxx = 0; let sxy = 0;
    for (const p of win) {
      const x = (p.ts - anchor) / 1000;
      sx += x; sy += p.v; sxx += x * x; sxy += x * p.v;
    }
    const d = n * sxx - sx * sx;
    slope = d > 1e-12 ? (n * sxy - sx * sy) / d : 0;
    intercept = (sy - slope * sx) / n;
  }
  const first = win[0];
  const last = win[n - 1];
  const changePct = Math.abs(first.v) > 0 ? ((last.v - first.v) / Math.abs(first.v)) * 100 : null;
  const zScore = n >= minSamples && std > 0 ? (last.v - mean) / std : null;
  const jumpOf = (a, b) => (Math.abs(a) > 0 ? (Math.abs(b - a) / Math.abs(a)) * 100 : (b === 0 ? 0 : null));
  let spikes = 0;
  for (let i = 1; i < n; i += 1) {
    const j = jumpOf(win[i - 1].v, win[i].v);
    if (j !== null && j >= spikePct) spikes += 1;
  }
  const lastJumpPct = n >= 2 ? jumpOf(win[n - 2].v, last.v) : null;
  const maW = win.slice(Math.max(0, n - 5));
  const ma = maW.reduce((a, p) => a + p.v, 0) / maW.length;
  const forecast = n >= 2 ? intercept + slope * (horizonMs / 1000) : last.v;
  const forecastDeltaPct = Math.abs(last.v) > 0 ? ((forecast - last.v) / Math.abs(last.v)) * 100 : null;
  return {
    n, firstValue: first.v, lastValue: last.v, mean, min, max, std, slope,
    changePct, zScore, zAnomaly: zScore !== null && Math.abs(zScore) > zThreshold,
    lastJumpPct, spike: lastJumpPct !== null && lastJumpPct >= spikePct, spikes,
    anomaly: (zScore !== null && Math.abs(zScore) > zThreshold) || (lastJumpPct !== null && lastJumpPct >= spikePct),
    trend: n < 2 || Math.abs(slope) <= 1e-9 ? 'flat' : (slope > 0 ? 'rising' : 'falling'),
    forecast, forecastDeltaPct, forecastTs: anchor + horizonMs, ma, lastTs: anchor,
  };
}

function restoreDir(dir, backup) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.cpSync(backup, dir, { recursive: true });
  fs.rmSync(backup, { recursive: true, force: true });
}

fs.mkdirSync(LOGS, { recursive: true });

// ---------------- 未登录 401（原生 fetch，尚未包装会话） ----------------
const unauthAlarms = await fetch(`${STUDIO_BASE}/api/analysis/alarms`);
const unauthRun = await fetch(`${STUDIO_BASE}/api/analysis/run`, { method: 'POST' });
check('未登录访问 /api/analysis/alarms 与 POST /api/analysis/run → 401', unauthAlarms.status === 401 && unauthRun.status === 401, `alarms=${unauthAlarms.status} run=${unauthRun.status}`);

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
async function pollApi(fn, timeoutMs = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { if (await fn()) return true; } catch { /* retry */ }
    await sleep(200);
  }
  return false;
}
async function tbIngest(token, values) {
  const res = await fetch(`${TB_URL}/api/v1/${token}/telemetry`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(values),
  });
  return res.status;
}

const gov = createGovernanceApi({ projectDir: ROOT });
const tb = gov.tb;
await tb.login();

// ---------------- 备份 data/analysis + data/governance，finally 恢复 ----------------
let anaBackupDone = false;
let govBackupDone = false;
let chrome = null;
let cdp = null;
let hookServer = null;
let demo = null;
let createdT1 = false;
let b = 0; // 告警状态机阶段基准时间戳
let b2 = 0; // 趋势阶段基准时间戳
let o = 0; // 钩子阶段基准时间戳
let oLast = 0; // 钩子阶段最后一个 pressure 点时间戳
let tbPressureMaxTs = 0;
const emptyRuntime = {
  'state.json': { schemaVersion: 1, updatedAt: null, rules: {} },
  'alarms.json': { schemaVersion: 1, updatedAt: null, records: [] },
  'events.json': { schemaVersion: 1, updatedAt: null, items: [] },
  'notifications.json': { schemaVersion: 1, updatedAt: null, items: [] },
  'metrics.json': { schemaVersion: 1, updatedAt: null, lastRun: null, items: [] },
};

try {
  // ======== 0) 备份 + provision（幂等） ========
  fs.rmSync(ANA_BACKUP, { recursive: true, force: true });
  fs.rmSync(GOV_BACKUP, { recursive: true, force: true });
  if (fs.existsSync(ANA_DIR)) { fs.cpSync(ANA_DIR, ANA_BACKUP, { recursive: true }); anaBackupDone = true; }
  if (fs.existsSync(GOV_DIR)) { fs.cpSync(GOV_DIR, GOV_BACKUP, { recursive: true }); govBackupDone = true; }

  const prov1 = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'provision-analysis.mjs')], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
  let prov1Json = null;
  try { prov1Json = JSON.parse(prov1.stdout); } catch { prov1Json = null; }
  check('provision-analysis 执行成功并输出种子摘要（规则 7 / 关注测点 7 / 钩子 1）',
    prov1.status === 0 && !!prov1Json && prov1Json.ok === true && prov1Json.alarmRules?.total === 7 && prov1Json.watches?.total === 7 && prov1Json.hooks?.total === 1,
    prov1Json ? `rules=${prov1Json.alarmRules?.total} watches=${prov1Json.watches?.total} hooks=${prov1Json.hooks?.total}` : (prov1.stderr || prov1.stdout || '').slice(0, 200));

  // 首次运行 provision 前 data/analysis 不存在时，补一次备份（保证 finally 恢复出种子态）
  if (!anaBackupDone && fs.existsSync(ANA_DIR)) { fs.cpSync(ANA_DIR, ANA_BACKUP, { recursive: true }); anaBackupDone = true; }

  const prov2 = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'provision-analysis.mjs')], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
  let prov2Json = null;
  try { prov2Json = JSON.parse(prov2.stdout); } catch { prov2Json = null; }
  check('provision-analysis 幂等：二次执行 added 为空且 unchanged=true',
    prov2.status === 0 && !!prov2Json && prov2Json.alarmRules?.added?.length === 0 && prov2Json.watches?.added?.length === 0 && prov2Json.hooks?.added?.length === 0 &&
    prov2Json.alarmRules?.unchanged === true && prov2Json.watches?.unchanged === true && prov2Json.hooks?.unchanged === true,
    prov2Json ? JSON.stringify({ r: prov2Json.alarmRules, w: prov2Json.watches, h: prov2Json.hooks }).slice(0, 200) : 'parse fail');

  const tokenFile = path.join(LOGS, '.gov-demo-device.json');
  demo = fs.existsSync(tokenFile) ? readJson(tokenFile) : null;
  check('演示设备令牌文件 logs/.gov-demo-device.json 存在（含 name/id/token）', !!demo && demo.name === DEMO_DEVICE && !!demo.id && !!demo.token, demo ? `id=${demo.id}` : 'missing');

  const rules0 = await api('/api/analysis/alarm-rules');
  const watches0 = await api('/api/analysis/watches');
  const hooks0 = await api('/api/analysis/hooks');
  check('种子配置可读：告警规则 7 / 关注测点 7 / 事件钩子 1，errors 均为空',
    rules0.ok && rules0.rules.length === 7 && rules0.errors.length === 0 && rules0.file === 'data/analysis/alarm-rules.json' &&
    watches0.ok && watches0.watches.length === 7 && watches0.errors.length === 0 &&
    hooks0.ok && hooks0.hooks.length === 1 && hooks0.errors.length === 0 && hooks0.hooks[0].id === 'h-demo-notify',
    `rules=${rules0.rules?.length} watches=${watches0.watches?.length} hooks=${hooks0.hooks?.length}`);

  // 清空输出类运行时文件（配置保留），并把告警状态机水位推进到 TB 现有最新点（状态全部归零为 idle）：
  // 这样重跑脚本时不会重放历史数据点（例如上一次运行注入的 pressure 点），后续计数完全确定；finally 会从备份恢复
  for (const [f, content] of Object.entries(emptyRuntime)) {
    if (f === 'state.json') continue;
    fs.writeFileSync(path.join(ANA_DIR, f), JSON.stringify(content, null, 2) + '\n', 'utf8');
  }
  let demoPriorMaxTs = 0;
  {
    const baselineNow = Date.now();
    const iso = new Date().toISOString();
    const baselineState = { schemaVersion: 1, updatedAt: iso, rules: {} };
    const statePath = path.join(ANA_DIR, 'state.json');
    const prevStateDoc = fs.existsSync(statePath) ? readJson(statePath) : { rules: {} };
    const devs = await tb.listDevices();
    const idByName = new Map(devs.map((d) => [d.name, d.id]));
    const keysByDev = new Map();
    for (const r of rules0.rules) {
      if (!idByName.has(r.device)) continue;
      if (!keysByDev.has(r.device)) keysByDev.set(r.device, new Set());
      keysByDev.get(r.device).add(r.key);
    }
    const seriesMax = new Map();
    for (const [dev, keys] of keysByDev) {
      const m = await tb.getTimeseries(idByName.get(dev), [...keys], baselineNow - 125000, baselineNow + 5000, 5000);
      for (const [k, arr] of Object.entries(m || {})) {
        const tsList = (arr || []).map((p) => Number(p.ts)).filter(Number.isFinite);
        seriesMax.set(`${dev}|${k}`, tsList.length ? Math.max(...tsList) : 0);
      }
    }
    for (const r of rules0.rules) {
      const stateKey = `${r.id}@${r.device}`;
      const prevEntry = prevStateDoc.rules?.[stateKey] || {};
      const lastTs = Math.max(Number(prevEntry.lastTs) || 0, seriesMax.get(`${r.device}|${r.key}`) || 0);
      baselineState.rules[stateKey] = {
        ruleId: r.id, device: r.device, key: r.key, status: 'idle', pendingSinceTs: null,
        lastTs: lastTs > 0 ? lastTs : null, firingAlarmId: null, updatedAt: iso,
      };
    }
    demoPriorMaxTs = Number(baselineState.rules[`${PRESSURE_RULE}@${DEMO_DEVICE}`]?.lastTs) || 0;
    fs.writeFileSync(statePath, JSON.stringify(baselineState, null, 2) + '\n', 'utf8');
  }
  const baseAlarms = await api('/api/analysis/alarms');
  const baseTrends = await api('/api/analysis/trends');
  check('运行时状态清空基线：alarms 0 条 / pending 0 / trends 0 条 / updatedAt=null',
    baseAlarms.active === 0 && baseAlarms.total === 0 && baseAlarms.pending.length === 0 && baseAlarms.items.length === 0 && baseAlarms.updatedAt === null &&
    baseTrends.items.length === 0 && baseTrends.updatedAt === null,
    JSON.stringify({ active: baseAlarms.active, total: baseAlarms.total, pending: baseAlarms.pending.length, trends: baseTrends.items.length }));

  const govHash0 = hashDir(GOV_DIR);

  // ======== 1) 配置校验：非法输入 → 400 中文原因，不落盘 ========
  const badRuleDocs = {
    badId: { schemaVersion: 1, rules: [{ id: 'bad id', device: DEMO_DEVICE, key: 'pressure', condition: 'gt', threshold: 1 }] },
    dupId: { schemaVersion: 1, rules: [{ id: 'dup-1', device: DEMO_DEVICE, key: 'a', condition: 'gt', threshold: 1 }, { id: 'dup-1', device: DEMO_DEVICE, key: 'b', condition: 'gt', threshold: 1 }] },
    badCondition: { schemaVersion: 1, rules: [{ id: 'r-bad-cond', device: DEMO_DEVICE, key: 'a', condition: 'between', threshold: 1 }] },
    badLevel: { schemaVersion: 1, rules: [{ id: 'r-bad-level', device: DEMO_DEVICE, key: 'a', condition: 'gt', threshold: 1, level: 'fatal' }] },
    negForMs: { schemaVersion: 1, rules: [{ id: 'r-neg-for', device: DEMO_DEVICE, key: 'a', condition: 'gt', threshold: 1, forMs: -1 }] },
    floatForMs: { schemaVersion: 1, rules: [{ id: 'r-flt-for', device: DEMO_DEVICE, key: 'a', condition: 'gt', threshold: 1, forMs: 1.5 }] },
    outsideNoT2: { schemaVersion: 1, rules: [{ id: 'r-out-1', device: DEMO_DEVICE, key: 'a', condition: 'outside', threshold: 10 }] },
    outsideOrder: { schemaVersion: 1, rules: [{ id: 'r-out-2', device: DEMO_DEVICE, key: 'a', condition: 'outside', threshold: 20, threshold2: 20 }] },
    starDevice: { schemaVersion: 1, rules: [{ id: 'r-star', device: '*', key: 'a', condition: 'gt', threshold: 1 }] },
    badThreshold: { schemaVersion: 1, rules: [{ id: 'r-bad-th', device: DEMO_DEVICE, key: 'a', condition: 'gt', threshold: '80' }] },
    notArray: { schemaVersion: 1, rules: {} },
    notObject: [],
  };
  const badRuleRes = {};
  for (const [k, doc] of Object.entries(badRuleDocs)) {
    const r = await apiRaw('/api/analysis/alarm-rules', jsonReq('PUT', doc));
    badRuleRes[k] = { status: r.status, err: r.body?.errors?.[0] || r.body?.error || '' };
  }
  const badRulesJson = await apiRaw('/api/analysis/alarm-rules', jsonReq('PUT', '{oops'));
  check('告警规则校验：12 类非法文档 + 坏 JSON 全部 400 且返回中文原因',
    Object.values(badRuleRes).every((r) => r.status === 400 && r.err) && badRulesJson.status === 400 && badRulesJson.body?.error === '请求体不是合法 JSON',
    JSON.stringify(badRuleRes).slice(0, 300));

  const badWatchDocs = {
    badId: { schemaVersion: 1, watches: [{ id: 'bad id', device: DEMO_DEVICE, key: 'pressure' }] },
    dupId: { schemaVersion: 1, watches: [{ id: 'dup-w', device: DEMO_DEVICE, key: 'a' }, { id: 'dup-w', device: DEMO_DEVICE, key: 'b' }] },
    smallWindow: { schemaVersion: 1, watches: [{ id: 'w-1', device: DEMO_DEVICE, key: 'a', windowMs: 500 }] },
    zeroInterval: { schemaVersion: 1, watches: [{ id: 'w-2', device: DEMO_DEVICE, key: 'a', expectedIntervalMs: 0 }] },
    zeroZ: { schemaVersion: 1, watches: [{ id: 'w-3', device: DEMO_DEVICE, key: 'a', zThreshold: 0 }] },
    zeroSpike: { schemaVersion: 1, watches: [{ id: 'w-4', device: DEMO_DEVICE, key: 'a', spikePct: 0 }] },
    smallHorizon: { schemaVersion: 1, watches: [{ id: 'w-5', device: DEMO_DEVICE, key: 'a', forecastHorizonMs: 500 }] },
    smallMinSamples: { schemaVersion: 1, watches: [{ id: 'w-6', device: DEMO_DEVICE, key: 'a', minSamples: 1 }] },
    starDevice: { schemaVersion: 1, watches: [{ id: 'w-7', device: '*', key: 'a' }] },
    badKey: { schemaVersion: 1, watches: [{ id: 'w-8', device: DEMO_DEVICE, key: 'bad key!' }] },
    notArray: { schemaVersion: 1, watches: {} },
  };
  const badWatchRes = {};
  for (const [k, doc] of Object.entries(badWatchDocs)) {
    const r = await apiRaw('/api/analysis/watches', jsonReq('PUT', doc));
    badWatchRes[k] = { status: r.status, err: r.body?.errors?.[0] || r.body?.error || '' };
  }
  check('关注测点校验：11 类非法文档全部 400 且返回中文原因',
    Object.values(badWatchRes).every((r) => r.status === 400 && r.err), JSON.stringify(badWatchRes).slice(0, 300));

  const hBase = { id: 'h-bad', name: 'x', on: ['alarm.triggered'], action: { type: 'notify', message: 'm' } };
  const badHookDocs = {
    emptyOn: { schemaVersion: 1, hooks: [{ ...hBase, on: [] }] },
    badOn: { schemaVersion: 1, hooks: [{ ...hBase, on: ['alarm.fired'] }] },
    badLevel: { schemaVersion: 1, hooks: [{ ...hBase, levels: ['fatal'] }] },
    externalWebhook: { schemaVersion: 1, hooks: [{ ...hBase, action: { type: 'webhook', url: 'http://evil.example/x' } }] },
    badProtocol: { schemaVersion: 1, hooks: [{ ...hBase, action: { type: 'webhook', url: 'ftp://127.0.0.1/x' } }] },
    webhookCred: { schemaVersion: 1, hooks: [{ ...hBase, action: { type: 'webhook', url: 'http://user:pw@127.0.0.1/x' } }] },
    emptyNotify: { schemaVersion: 1, hooks: [{ ...hBase, action: { type: 'notify', message: '   ' } }] },
    emptyScript: { schemaVersion: 1, hooks: [{ ...hBase, action: { type: 'script', source: '   ' } }] },
    longScript: { schemaVersion: 1, hooks: [{ ...hBase, action: { type: 'script', source: 'x'.repeat(4001) } }] },
    badActionType: { schemaVersion: 1, hooks: [{ ...hBase, action: { type: 'shell', command: 'ls' } }] },
    dupId: { schemaVersion: 1, hooks: [hBase, { ...hBase, on: ['alarm.resolved'] }] },
    notArray: { schemaVersion: 1, hooks: {} },
  };
  const badHookRes = {};
  for (const [k, doc] of Object.entries(badHookDocs)) {
    const r = await apiRaw('/api/analysis/hooks', jsonReq('PUT', doc));
    badHookRes[k] = { status: r.status, err: r.body?.errors?.[0] || r.body?.error || '' };
  }
  const extErr = badHookRes.externalWebhook.err || '';
  check('事件钩子校验：12 类非法文档全部 400 且返回中文原因（外部/非 http/带凭据 webhook 被拒）',
    Object.values(badHookRes).every((r) => r.status === 400 && r.err) && /回环/.test(extErr) && /http \/ https/.test(badHookRes.badProtocol.err || '') && /凭据/.test(badHookRes.webhookCred.err || ''),
    JSON.stringify(badHookRes).slice(0, 300));

  const rulesAfterBad = await api('/api/analysis/alarm-rules');
  const watchesAfterBadCfg = await api('/api/analysis/watches');
  const hooksAfterBad = await api('/api/analysis/hooks');
  check('校验失败不落盘：配置仍为 7 规则 / 7 关注测点 / 1 钩子',
    rulesAfterBad.rules.length === 7 && watchesAfterBadCfg.watches.length === 7 && hooksAfterBad.hooks.length === 1,
    `rules=${rulesAfterBad.rules.length} watches=${watchesAfterBadCfg.watches.length} hooks=${hooksAfterBad.hooks.length}`);

  const unknownAna = await apiRaw('/api/analysis/nope');
  check('未知分析路径 → 404（未知分析 API）', unknownAna.status === 404 && /未知分析 API/.test(unknownAna.body?.error || ''), `HTTP ${unknownAna.status}`);

  // ======== 2) 确定性告警状态机（a-demo-pressure-high：gt 80, forMs 3000, hysteresis 5, critical） ========
  // 基准时间戳必须晚于历史水位（上一次运行残留的 pressure 点），保证旧点被水位跳过、新点全部落在过去
  b = Math.max(Math.floor((Date.now() - 18500) / 1000) * 1000, demoPriorMaxTs + 1000);
  if (b + 8500 > Date.now() - 500) await sleep(b + 8500 - (Date.now() - 500));
  const waitPressure = async (expectPairs, fromTs, toTs, timeoutMs = 12000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      const m = await tb.getTimeseries(demo.id, ['pressure'], fromTs, toTs, 500);
      const arr = (m.pressure || []).map((p) => ({ ts: Number(p.ts), v: Number(p.value) }));
      if (expectPairs.every(([ts, v]) => arr.some((p) => p.ts === ts && approx(p.v, v, 1e-6)))) return arr;
      await sleep(250);
    }
    return null;
  };

  const st1 = await tbIngest(demo.token, [[b, 30], [b + 1000, 85], [b + 3000, 88]].map(([ts, v]) => ({ ts, values: { pressure: v } })));
  const pv1 = await waitPressure([[b + 1000, 85], [b + 3000, 88]], b, b + 4000);
  check('TB HTTP 入库：Gov-Demo-01 pressure 3 点（30 / 85 / 88）且原始遥测可见', st1 === 200 && !!pv1, `HTTP ${st1}`);

  // ---- 阶段 1：pending ----
  const runP1 = await api('/api/analysis/run', jsonReq('POST', { trigger: 'e2e-pending' }));
  const alP1 = await api('/api/analysis/alarms?ruleId=' + PRESSURE_RULE);
  const pend = alP1.pending.find((p) => p.ruleId === PRESSURE_RULE);
  check('状态机 idle→pending：条件满足（85/88 > 80）但未满 forMs=3000 → 进入持续中，不产生告警记录',
    runP1.run.ok === true && runP1.run.trigger === 'e2e-pending' && runP1.run.evaluatedPoints === 3 && runP1.run.pending === 1 && runP1.run.triggered === 0 && runP1.run.activeAlarms === 0 &&
    !!pend && pend.pendingSinceTs === b + 1000 && pend.lastTs === b + 3000 && pend.elapsedMs === 2000 && pend.level === 'critical' && pend.device === DEMO_DEVICE && pend.key === 'pressure' &&
    alP1.total === 0 && alP1.active === 0 && alP1.pendingCount === 1,
    JSON.stringify({ run: { pending: runP1.run.pending, triggered: runP1.run.triggered, eval: runP1.run.evaluatedPoints }, pend: pend ? { since: pend.pendingSinceTs - b, elapsed: pend.elapsedMs } : null }));

  // ---- 阶段 2：pending → firing（b+4500=90，距 pendingSinceTs 3500ms ≥ 3000ms） ----
  await tbIngest(demo.token, [{ ts: b + 4500, values: { pressure: 90 } }]);
  const pv2 = await waitPressure([[b + 4500, 90]], b + 3500, b + 5500);
  const runP2 = await api('/api/analysis/run', jsonReq('POST', { trigger: 'e2e-trigger' }));
  const alP2 = await api('/api/analysis/alarms?ruleId=' + PRESSURE_RULE);
  const rec1 = alP2.items[0];
  check('状态机 pending→firing：持续满 3000ms → 创建 active 告警（triggeredAt=b+4500, conditionSinceTs=b+1000, 触发值 90, critical）',
    !!pv2 && runP2.run.triggered === 1 && runP2.run.firing === 1 && runP2.run.pending === 0 && runP2.run.activeAlarms === 1 && runP2.run.events === 1 && runP2.run.evaluatedPoints === 1 &&
    alP2.total === 1 && alP2.active === 1 && alP2.pendingCount === 0 && alP2.pending.length === 0 &&
    !!rec1 && rec1.status === 'active' && rec1.ruleId === PRESSURE_RULE && rec1.ruleName === '演示传感器压力过高' && rec1.device === DEMO_DEVICE && rec1.key === 'pressure' &&
    rec1.level === 'critical' && rec1.condition === 'gt' && rec1.threshold === 80 && rec1.hysteresis === 5 && rec1.forMs === 3000 &&
    rec1.triggeredAt === b + 4500 && rec1.conditionSinceTs === b + 1000 && rec1.triggeredValue === 90 && rec1.lastValue === 90 && rec1.peakValue === 90 && rec1.minValue === 90 && rec1.samples === 1 &&
    rec1.resolvedAt === null && rec1.resolvedValue === null && rec1.durationMs === null,
    JSON.stringify({ run: { trig: runP2.run.triggered, firing: runP2.run.firing, events: runP2.run.events }, rec: rec1 ? { id: rec1.id, at: rec1.triggeredAt - b, since: rec1.conditionSinceTs - b, v: rec1.triggeredValue } : null }));

  const evP2 = await api('/api/analysis/events?ruleId=' + PRESSURE_RULE);
  const evTrig1 = evP2.items[0];
  const ntP2 = await api('/api/analysis/notifications');
  const ntTrig1 = ntP2.items[0];
  check('触发事件 alarm.triggered + 种子钩子 h-demo-notify：事件携带 hookResults(notify ok)，通知模板已渲染',
    evP2.total === 1 && !!evTrig1 && evTrig1.type === 'alarm.triggered' && evTrig1.ts === b + 4500 && evTrig1.value === 90 && evTrig1.level === 'critical' && evTrig1.ruleId === PRESSURE_RULE && evTrig1.device === DEMO_DEVICE && evTrig1.key === 'pressure' && evTrig1.alarmId === rec1.id &&
    Array.isArray(evTrig1.hookResults) && evTrig1.hookResults.length === 1 && evTrig1.hookResults[0].hookId === 'h-demo-notify' && evTrig1.hookResults[0].action === 'notify' && evTrig1.hookResults[0].ok === true && evTrig1.hookResults[0].detail === '已记录通知' &&
    ntP2.total === 1 && !!ntTrig1 && ntTrig1.message === '[critical] Gov-Demo-01 pressure=90（演示传感器压力过高）· alarm.triggered' && ntTrig1.source === 'notify' && ntTrig1.hookId === 'h-demo-notify' && ntTrig1.eventId === evTrig1.id && ntTrig1.type === 'alarm.triggered',
    ntTrig1 ? ntTrig1.message : 'no notif');

  // ---- 阶段 3：firing 持续（b+6500=87 仍 > 80） ----
  await tbIngest(demo.token, [{ ts: b + 6500, values: { pressure: 87 } }]);
  const pv3 = await waitPressure([[b + 6500, 87]], b + 5500, b + 7500);
  const runP3 = await api('/api/analysis/run', jsonReq('POST', { trigger: 'e2e-firing' }));
  const alP3 = await api('/api/analysis/alarms?ruleId=' + PRESSURE_RULE);
  const rec3 = alP3.items[0];
  check('状态机 firing 持续：同一条告警 lastValue=87 / samples=2 / peak=90 / min=87，不产生新事件',
    !!pv3 && runP3.run.triggered === 0 && runP3.run.resolved === 0 && runP3.run.firing === 1 && runP3.run.activeAlarms === 1 && runP3.run.events === 0 && runP3.run.hooksExecuted === 0 &&
    alP3.total === 1 && !!rec3 && rec3.id === rec1.id && rec3.status === 'active' && rec3.lastValue === 87 && rec3.samples === 2 && rec3.peakValue === 90 && rec3.minValue === 87 && rec3.resolvedAt === null,
    JSON.stringify({ trig: runP3.run.triggered, resolved: runP3.run.resolved, rec: rec3 ? { last: rec3.lastValue, samples: rec3.samples } : null }));

  // ---- 阶段 3b：firing 回差带内（b+7500=78：不满足 >80，但 78 > 80-5=75 → 不恢复，保持 firing） ----
  await tbIngest(demo.token, [{ ts: b + 7500, values: { pressure: 78 } }]);
  const pv3b = await waitPressure([[b + 7500, 78]], b + 6500, b + 8500);
  const runP3b = await api('/api/analysis/run', jsonReq('POST', { trigger: 'e2e-hysteresis' }));
  const alP3b = await api('/api/analysis/alarms?ruleId=' + PRESSURE_RULE);
  const rec3b = alP3b.items[0];
  check('回差 hysteresis=5：78 落在 (75, 80] 带内 → 不恢复（仍 active），lastValue=78 / samples=3 / min=78',
    !!pv3b && runP3b.run.triggered === 0 && runP3b.run.resolved === 0 && runP3b.run.firing === 1 && runP3b.run.events === 0 &&
    alP3b.total === 1 && !!rec3b && rec3b.id === rec1.id && rec3b.status === 'active' && rec3b.lastValue === 78 && rec3b.samples === 3 && rec3b.minValue === 78 && rec3b.peakValue === 90 && rec3b.resolvedAt === null,
    JSON.stringify({ resolved: runP3b.run.resolved, firing: runP3b.run.firing, rec: rec3b ? { last: rec3b.lastValue, samples: rec3b.samples } : null }));

  // ---- 阶段 4：firing → resolved（b+8500=50 ≤ 75） ----
  await tbIngest(demo.token, [{ ts: b + 8500, values: { pressure: 50 } }]);
  const pv4 = await waitPressure([[b + 8500, 50]], b + 7500, b + 9500);
  const runP4 = await api('/api/analysis/run', jsonReq('POST', { trigger: 'e2e-resolve' }));
  const alP4 = await api('/api/analysis/alarms?ruleId=' + PRESSURE_RULE);
  const rec4 = alP4.items[0];
  check('状态机 firing→resolved：50 ≤ 75（threshold - hysteresis）→ 恢复（resolvedAt=b+8500, resolvedValue=50, durationMs=4000）',
    !!pv4 && runP4.run.triggered === 0 && runP4.run.resolved === 1 && runP4.run.firing === 0 && runP4.run.activeAlarms === 0 && runP4.run.pending === 0 && runP4.run.events === 1 && runP4.run.hooksExecuted === 1 && runP4.run.hookFailures === 0 &&
    alP4.total === 1 && alP4.active === 0 && alP4.pendingCount === 0 && !!rec4 && rec4.id === rec1.id && rec4.status === 'resolved' &&
    rec4.resolvedAt === b + 8500 && rec4.resolvedValue === 50 && rec4.durationMs === 4000 && rec4.lastValue === 78 && rec4.samples === 3 && rec4.peakValue === 90 && rec4.minValue === 78,
    JSON.stringify({ run: { resolved: runP4.run.resolved, events: runP4.run.events, hooks: runP4.run.hooksExecuted }, rec: rec4 ? { dur: rec4.durationMs, rv: rec4.resolvedValue } : null }));

  const evP4 = await api('/api/analysis/events?ruleId=' + PRESSURE_RULE);
  const evRes1 = evP4.items[0];
  const ntP4 = await api('/api/analysis/notifications');
  check('恢复事件 alarm.resolved + 通知：ts=b+8500 / value=50 / hookResults(notify ok)，通知 2 条',
    evP4.total === 2 && !!evRes1 && evRes1.type === 'alarm.resolved' && evRes1.ts === b + 8500 && evRes1.value === 50 && evRes1.alarmId === rec1.id && evRes1.level === 'critical' &&
    evRes1.hookResults.length === 1 && evRes1.hookResults[0].hookId === 'h-demo-notify' && evRes1.hookResults[0].ok === true &&
    ntP4.total === 2 && ntP4.items[0].message === '[critical] Gov-Demo-01 pressure=50（演示传感器压力过高）· alarm.resolved' && ntP4.items[0].source === 'notify' && ntP4.items[0].type === 'alarm.resolved' && ntP4.items[0].eventId === evRes1.id,
    ntP4.items[0]?.message || '');

  // ---- 阶段 5：幂等（水位后无新点 → 不重复触发/不重复写事件） ----
  const runP5 = await api('/api/analysis/run', jsonReq('POST', { trigger: 'e2e-repeat' }));
  const alP5 = await api('/api/analysis/alarms?ruleId=' + PRESSURE_RULE);
  const evP5 = await api('/api/analysis/events?ruleId=' + PRESSURE_RULE);
  const ntP5 = await api('/api/analysis/notifications');
  check('重复分析幂等：水位（lastTs=b+8500）后 evaluatedPoints=0 / 无新事件，告警记录与通知数量不变（1 / 2 / 2）',
    runP5.run.ok === true && runP5.run.evaluatedPoints === 0 && runP5.run.triggered === 0 && runP5.run.resolved === 0 && runP5.run.events === 0 && runP5.run.hooksExecuted === 0 && runP5.run.activeAlarms === 0 &&
    alP5.total === 1 && alP5.items[0].id === rec1.id && alP5.items[0].durationMs === 4000 && evP5.total === 2 && ntP5.total === 2,
    JSON.stringify({ eval: runP5.run.evaluatedPoints, alarms: alP5.total, events: evP5.total, notifs: ntP5.total }));

  const stDoc1 = readJson(path.join(ANA_DIR, 'state.json'));
  const stEntry = stDoc1.rules?.[`${PRESSURE_RULE}@${DEMO_DEVICE}`];
  check('状态机水位持久化：data/analysis/state.json 中该规则 status=idle / lastTs=b+8500 / firingAlarmId=null',
    !!stEntry && stEntry.status === 'idle' && stEntry.lastTs === b + 8500 && stEntry.firingAlarmId === null && stEntry.pendingSinceTs === null,
    stEntry ? JSON.stringify({ status: stEntry.status, lastTs: stEntry.lastTs - b }) : 'missing');

  // ---- 告警查询过滤 ----
  const fActiveA = await api(`/api/analysis/alarms?status=active&ruleId=${PRESSURE_RULE}`);
  const fResolvedA = await api(`/api/analysis/alarms?status=resolved&ruleId=${PRESSURE_RULE}`);
  const fLevelA = await api(`/api/analysis/alarms?level=critical&ruleId=${PRESSURE_RULE}`);
  const fInfoA = await api(`/api/analysis/alarms?level=info&ruleId=${PRESSURE_RULE}`);
  const fDeviceA = await api(`/api/analysis/alarms?device=${DEMO_DEVICE}&ruleId=${PRESSURE_RULE}`);
  const fNoneA = await api('/api/analysis/alarms?ruleId=no-such-rule');
  check('告警列表过滤：status=active 0 / status=resolved 1 / level=critical 1 / level=info 0 / device 命中 1 / 未知规则 0',
    fActiveA.total === 0 && fActiveA.items.length === 0 && fResolvedA.total === 1 && fResolvedA.items[0].id === rec1.id && fLevelA.total === 1 && fInfoA.total === 0 &&
    fDeviceA.total === 1 && fNoneA.total === 0 && fNoneA.items.length === 0,
    JSON.stringify({ active: fActiveA.total, resolved: fResolvedA.total, critical: fLevelA.total, info: fInfoA.total, none: fNoneA.total }));

  // ---- 只读边界 1：分析运行不修改 data/governance ----
  const govHash1 = hashDir(GOV_DIR);
  check('只读边界：5 轮分析运行后 data/governance 目录内容哈希与测试前完全一致（未改治理数据）', govHash1 === govHash0, `${govHash0.slice(0, 12)} → ${govHash1.slice(0, 12)}`);

  // ======== 3) 多租户隔离 + 只读角色 ========
  try {
    const viewer = await loginStudio(resolveCredentials('viewer'));
    const vAlarms = await rawAs(viewer.sid, '/api/analysis/alarms');
    const vRules = await rawAs(viewer.sid, '/api/analysis/alarm-rules');
    const vPut = await rawAs(viewer.sid, '/api/analysis/alarm-rules', { method: 'PUT', body: { schemaVersion: 1, rules: [] } });
    const vRun = await rawAs(viewer.sid, '/api/analysis/run', { method: 'POST', body: { trigger: 'e2e-viewer' } });
    check('viewer 只读：GET alarms / alarm-rules 200，PUT 规则 403，POST run 403',
      vAlarms.status === 200 && vAlarms.data?.ok === true && Array.isArray(vAlarms.data.items) && vAlarms.data.total === 1 &&
      vRules.status === 200 && vRules.data?.rules?.length === 7 && vPut.status === 403 && vRun.status === 403,
      `GET=${vAlarms.status}/${vRules.status} PUT=${vPut.status} run=${vRun.status}`);
  } catch (e) {
    check('viewer 只读：GET alarms / alarm-rules 200，PUT 规则 403，POST run 403', false, e.message);
  }

  const cT1 = await apiRaw('/api/admin/tenants', jsonReq('POST', { id: T1, name: `分析验证租户 ${STAMP}` }));
  if (cT1.status === 200) createdT1 = true;
  const uT1 = await apiRaw('/api/admin/users', jsonReq('POST', { email: T1_EMAIL, name: '分析租户编辑', role: 'editor', tenantId: T1, password: T1_PW }));
  check('准备临时租户 T1 + editor 账号（superadmin 管理 API）', createdT1 && cT1.body?.tenant?.id === T1 && uT1.status === 200 && !!uT1.body?.user?.id, `tenant=${cT1.status} user=${uT1.status}`);

  let t1 = null;
  try { t1 = await loginStudio({ email: T1_EMAIL, password: T1_PW }); } catch (e) { check('T1 编辑者登录', false, e.message); }
  if (t1) {
    const g1 = await rawAs(t1.sid, '/api/analysis/alarm-rules');
    const g2 = await rawAs(t1.sid, '/api/analysis/watches');
    const g3 = await rawAs(t1.sid, '/api/analysis/hooks');
    const g4 = await rawAs(t1.sid, '/api/analysis/alarms');
    const g5 = await rawAs(t1.sid, '/api/analysis/trends');
    const g6 = await rawAs(t1.sid, '/api/analysis/events');
    const g7 = await rawAs(t1.sid, '/api/analysis/notifications');
    const restrictedAll = [
      [g1, 'rules'], [g2, 'watches'], [g3, 'hooks'], [g4, 'items'], [g5, 'items'], [g6, 'items'], [g7, 'items'],
    ].every(([r, key]) => r.status === 200 && r.data?.ok === true && r.data?.restricted === true && r.data?.tenant === T1 && Array.isArray(r.data?.[key]) && r.data[key].length === 0);
    check('T1 租户读取分析数据：7 个 GET 均 200 + restricted=true + tenant=T1 + 空列表（不泄露 default 数据）',
      restrictedAll && g4.data.active === 0 && g4.data.pending.length === 0 && g4.data.total === 0 && g5.data.total === 0 && g6.data.total === 0 && g7.data.total === 0 &&
      g1.data.doc?.rules?.length === 0 && g2.data.doc?.watches?.length === 0 && g3.data.doc?.hooks?.length === 0,
      JSON.stringify({ rules: g1.data?.restricted, alarms: g4.data?.tenant, trends: g5.data?.items?.length, events: g6.data?.items?.length }));

    const anaHashBeforeDeny = hashDir(ANA_DIR);
    const d1 = await rawAs(t1.sid, '/api/analysis/alarm-rules', { method: 'PUT', body: { schemaVersion: 1, rules: [] } });
    const d2 = await rawAs(t1.sid, '/api/analysis/watches', { method: 'PUT', body: { schemaVersion: 1, watches: [] } });
    const d3 = await rawAs(t1.sid, '/api/analysis/hooks', { method: 'PUT', body: { schemaVersion: 1, hooks: [] } });
    const d4 = await rawAs(t1.sid, '/api/analysis/run', { method: 'POST', body: { trigger: 'e2e-t1' } });
    check('T1 租户写分析接口：PUT 规则/关注测点/钩子 + POST run 全部 403 FORBIDDEN_TENANT（中文说明含当前租户）',
      [d1, d2, d3, d4].every((r) => r.status === 403 && r.data?.code === 'FORBIDDEN_TENANT' && /仅属于默认租户/.test(r.data?.error || '') && String(r.data?.error || '').includes(T1)),
      `PUT=${d1.status}/${d2.status}/${d3.status} run=${d4.status} code=${d4.data?.code}`);
    check('T1 越权写未落盘（data/analysis 目录哈希不变）', hashDir(ANA_DIR) === anaHashBeforeDeny);
  }

  const swT1 = await apiRaw('/api/auth/switch-tenant', jsonReq('POST', { tenantId: T1 }));
  const swGetAlarms = await rawAs(AUTH.sid, '/api/analysis/alarms');
  const swGetRules = await rawAs(AUTH.sid, '/api/analysis/alarm-rules');
  const swPut = await rawAs(AUTH.sid, '/api/analysis/alarm-rules', { method: 'PUT', body: { schemaVersion: 1, rules: [] } });
  const swBack = await apiRaw('/api/auth/switch-tenant', jsonReq('POST', { tenantId: 'default' }));
  const swBackRules = await rawAs(AUTH.sid, '/api/analysis/alarm-rules');
  check('superadmin 切到 T1：分析读取同样受限（restricted 空集，写 403 FORBIDDEN_TENANT）；切回 default 恢复 7 条规则',
    swT1.status === 200 && swGetAlarms.status === 200 && swGetAlarms.data?.restricted === true && swGetAlarms.data?.tenant === T1 && swGetAlarms.data?.items?.length === 0 &&
    swGetRules.data?.rules?.length === 0 && swPut.status === 403 && swPut.data?.code === 'FORBIDDEN_TENANT' &&
    swBack.status === 200 && swBackRules.status === 200 && swBackRules.data?.restricted !== true && swBackRules.data?.rules?.length === 7,
    JSON.stringify({ sw: swT1.status, restricted: swGetAlarms.data?.restricted, put: swPut.status }));

  // ======== 4) 趋势统计 + z-score/突变 + 线性外推 ========
  const W_PRESSURE = { id: 'w-e2e-pressure', name: 'E2E 压力（告警注入序列）', enabled: true, device: DEMO_DEVICE, key: 'pressure', windowMs: 9000, expectedIntervalMs: 600000, zThreshold: 2, spikePct: 15, forecastHorizonMs: 10000, minSamples: 5 };
  const W_VIB = { id: 'w-e2e-vib', name: 'E2E 振动（突变+z-score）', enabled: true, device: DEMO_DEVICE, key: 'vibration', windowMs: 30000, expectedIntervalMs: 600000, zThreshold: 2, spikePct: 15, forecastHorizonMs: 10000, minSamples: 5 };
  const W_EMPTY = { id: 'w-e2e-empty', name: 'E2E 空测点', enabled: true, device: DEMO_DEVICE, key: 'e2e_missing', windowMs: 60000, expectedIntervalMs: 2000, zThreshold: 3, spikePct: 20, forecastHorizonMs: 10000, minSamples: 5 };
  const seedWatches = watchesAfterBadCfg.watches;
  const putW = await api('/api/analysis/watches', jsonReq('PUT', { schemaVersion: 1, defaults: watchesAfterBadCfg.defaults, watches: [...seedWatches, W_PRESSURE, W_VIB, W_EMPTY] }));
  const putWIds = putW.watches.map((w) => w.id);
  check('关注测点 PUT：7 种子 + 3 个 E2E（w-e2e-pressure / w-e2e-vib / w-e2e-empty）= 10 条，字段归一化保留',
    putW.ok === true && putW.watches.length === 10 && ['w-e2e-pressure', 'w-e2e-vib', 'w-e2e-empty'].every((id) => putWIds.includes(id)) &&
    putW.watches.find((w) => w.id === 'w-e2e-vib')?.zThreshold === 2 && putW.watches.find((w) => w.id === 'w-e2e-vib')?.minSamples === 5,
    `n=${putW.watches?.length}`);

  // 4.1 治理层：演示设备原始 temperature 10 点 → 治理 → gov_temperature 5 点（与 verify-governance 同一确定性输入）
  const govStatePath = path.join(GOV_DIR, 'state.json');
  if (fs.existsSync(govStatePath)) {
    const gs = readJson(govStatePath);
    if (gs.rules && gs.rules[`r-demo-temp@${DEMO_DEVICE}`]) {
      delete gs.rules[`r-demo-temp@${DEMO_DEVICE}`];
      fs.writeFileSync(govStatePath, JSON.stringify(gs, null, 2) + '\n', 'utf8');
    }
  }
  // 基准时间戳必须晚于 TB 中 Gov-Demo-01 近期 temperature / gov_temperature 的最大时间戳 + 4500ms：
  // 删除治理水位后治理层会重算 lookback 内的原始点；若旧原始点（如回归中刚跑完的 verify-governance 注入）落入本轮
  // 治理窗口 [b2-1700, b2+18300] 或关注测点窗口 [b2-4000, b2+16000]，会多产出/混入 gov_temperature 点，使确定性断言失败
  let priorTempMaxTs = 0;
  {
    const priorTemp = await tb.getTimeseries(demo.id, ['temperature', 'gov_temperature'], Date.now() - 140000, Date.now() + 6000, 500);
    for (const arr of Object.values(priorTemp || {})) {
      for (const p of arr || []) { const ts = Number(p.ts); if (Number.isFinite(ts) && ts > priorTempMaxTs) priorTempMaxTs = ts; }
    }
  }
  b2 = Math.max(Math.floor((Date.now() - 18500) / 1000) * 1000, Math.ceil((priorTempMaxTs + 4500) / 1000) * 1000);
  if (b2 + 18500 > Date.now() - 500) await sleep(b2 + 18500 - (Date.now() - 500));
  const rawTemp = [[b2, 235], [b2 + 2400, 236], [b2 + 4000, 250], [b2 + 6000, 9999], [b2 + 8000, 262], [b2 + 12000, 500], [b2 + 14000, 251], [b2 + 16100, 245], [b2 + 18000, 240], [b2 + 18300, 246]];
  const rawVib = [[b2, 50], [b2 + 1000, 50], [b2 + 2000, 50], [b2 + 3000, 50], [b2 + 4000, 50], [b2 + 5000, 50], [b2 + 6500, 95]];
  const ingestBatch = [
    ...rawTemp.map(([ts, v]) => ({ ts, values: { temperature: v } })),
    ...rawVib.map(([ts, v]) => ({ ts, values: { vibration: v } })),
  ];
  const st2 = await tbIngest(demo.token, ingestBatch);
  const rawVisible = await (async () => {
    const t0 = Date.now();
    while (Date.now() - t0 < 12000) {
      const m = await tb.getTimeseries(demo.id, ['temperature', 'vibration'], b2, b2 + 19000, 500);
      const temps = (m.temperature || []).map((p) => ({ ts: Number(p.ts), v: Number(p.value) }));
      const vibs = (m.vibration || []).map((p) => ({ ts: Number(p.ts), v: Number(p.value) }));
      const tOk = rawTemp.every(([ts, v]) => temps.some((p) => p.ts === ts && approx(p.v, v)));
      const vOk = rawVib.every(([ts, v]) => vibs.some((p) => p.ts === ts && approx(p.v, v)));
      if (tOk && vOk) return { temps, vibs };
      await sleep(250);
    }
    return null;
  })();
  check('TB HTTP 入库：Gov-Demo-01 原始 temperature 10 点 + vibration 7 点（50×6 → 95）且可见', st2 === 200 && !!rawVisible,
    rawVisible ? `temp=${rawVisible.temps.length} vib=${rawVisible.vibs.length}` : 'timeout');

  const govRun = await api('/api/governance/run', jsonReq('POST', { trigger: 'e2e-analysis-trends' }));
  const govVisible = await (async () => {
    const t0 = Date.now();
    while (Date.now() - t0 < 12000) {
      const m = await tb.getTimeseries(demo.id, ['gov_temperature'], b2, b2 + 20000, 200);
      const arr = (m.gov_temperature || []).filter((p) => Number(p.ts) >= b2 && Number(p.ts) < b2 + 20000).map((p) => ({ ts: Number(p.ts), v: Number(p.value) })).sort((a, b) => a.ts - b.ts);
      if (arr.length === 5) return arr;
      await sleep(300);
    }
    return null;
  })();
  const govExpTs = [b2, b2 + 4000, b2 + 8000, b2 + 14000, b2 + 16000];
  const govExpVals = [23.5, 25, 26.2, 25.1, 24.5];
  check('治理层产出 gov_temperature：5 点（ts=b2,+4000,+8000,+14000,+16000；值 23.5/25/26.2/25.1/24.5）',
    govRun.ok === true && !!govVisible && govExpectedOk(govVisible, govExpTs, govExpVals),
    govVisible ? govVisible.map((p) => `${p.ts - b2}:${p.v}`).join(' ') : 'timeout');

  function govExpectedOk(arr, tsList, valList) {
    return arr.length === tsList.length && tsList.every((ts, i) => arr[i].ts === ts && approx(arr[i].v, valList[i]));
  }

  // 实时关注测点 w-motor-rpm 消费的是 gov_rpm：r-motor-rpm 死区为 abs=5 rpm，转速在波谷附近每 2s 变化 <5 rpm 时，
  // 治理层会连续 ~6s 不产出新的 gov_rpm（如 1002→1000→1006 均被抑制），刚治理完最新点也可能已有 ~6.0s，
  // 恰好越过 w-motor-rpm 的 stale 阈值（max(3×2000, 5000)=6000ms）→ 断言偶发 stale=true（实测 ageMs=6020）。
  // 因此跑分析前循环治理，直到 TB 中出现 ≤3s 的新鲜 gov_rpm 再采样（最多约 25s；断言本身不变，仍要求 stale=false）。
  {
    const motorDev = (await tb.listDevices()).find((d) => d.name === 'Modbus-Motor-01');
    let govRpmAgeMs = null;
    let rounds = 0;
    if (motorDev) {
      for (let i = 0; i < 12; i += 1) {
        if (i > 0) {
          rounds += 1;
          await api('/api/governance/run', jsonReq('POST', { trigger: 'e2e-analysis-trends' }));
          await sleep(300);
        }
        const mm = await tb.getTimeseries(motorDev.id, ['gov_rpm'], Date.now() - 30000, Date.now() + 5000, 100);
        const lastTs = Math.max(0, ...((mm.gov_rpm || []).map((p) => Number(p.ts))));
        govRpmAgeMs = lastTs > 0 ? Date.now() - lastTs : null;
        if (lastTs > 0 && govRpmAgeMs <= 3000) break;
        await sleep(900);
      }
    }
    console.log(`INFO  实时测点新鲜度对齐：gov_rpm 最新点 ageMs=${govRpmAgeMs}（分析前额外治理 ${rounds} 轮，等待 ≤3s 的新点）`);
  }

  const govHash2 = hashDir(GOV_DIR);

  // 4.2 分析一次
  const runT = await api('/api/analysis/run', jsonReq('POST', { trigger: 'e2e-trends' }));
  const rt = runT.run;
  check('趋势分析运行成功：10 关注测点 / 7 规则全启用 / 无缺失设备与抓取错误 / 无告警触发 / ok=true',
    rt.ok === true && rt.trigger === 'e2e-trends' && rt.devices === 4 && rt.watches === 10 && rt.watchItems === 10 && rt.alarmRules === 7 && rt.enabledAlarmRules === 7 &&
    rt.missingKeys.length === 0 && rt.fetchErrors.length === 0 && rt.triggered === 0 && rt.resolved === 0 && rt.activeAlarms === 0 && rt.events === 0 && rt.hooksExecuted === 0 && rt.evaluatedPoints > 0,
    JSON.stringify({ devices: rt.devices, watches: rt.watches, items: rt.watchItems, eval: rt.evaluatedPoints, ms: rt.durationMs }));

  const trendsAll = await api('/api/analysis/trends');
  const tById = Object.fromEntries(trendsAll.items.map((i) => [i.watchId, i]));
  const demoItem = tById['w-demo-gov-temp'];
  const demoPts = govExpTs.map((ts, i) => ({ ts, v: govExpVals[i] }));
  const demoExp = refStats(demoPts, 20000, 10000, 5, 2, 15);
  check('趋势 w-demo-gov-temp（治理后温度）：count=5 / first=23.5 / last=24.5 / min=23.5 / max=26.2 / mean=24.86 / std≈0.877724（与独立参考实现一致）',
    !!demoItem && demoItem.count === 5 && demoItem.firstValue === 23.5 && demoItem.lastValue === 24.5 && demoItem.min === 23.5 && demoItem.max === 26.2 && close(demoItem.mean, 24.86, 1e-6) &&
    close(demoItem.std, 0.877724, 1e-5) && close(demoItem.std, demoExp.std) && close(demoItem.mean, demoExp.mean) && close(demoItem.range, 2.7, 1e-6),
    demoItem ? JSON.stringify({ n: demoItem.count, mean: demoItem.mean, std: demoItem.std, min: demoItem.min, max: demoItem.max }) : 'missing');
  check('趋势 w-demo-gov-temp：斜率/变化率/MA5 与参考一致（rising，change≈+4.255%），z-score≈-0.41 不异常、末次跳变≈2.39% 非突变、anomaly=false、stale=false',
    !!demoItem && close(demoItem.slopePerSec, demoExp.slope, 1e-5) && approx(demoItem.slopePerSec, 0.049554, 1e-5) && demoItem.trend === 'rising' && close(demoItem.changePct, 4.255319, 1e-4) &&
    close(demoItem.zScore, -0.410152, 1e-4) && demoItem.zAnomaly === false && close(demoItem.lastJumpPct, 2.390438, 1e-4) && demoItem.spike === false && demoItem.spikes === 0 && demoItem.anomaly === false && demoItem.stale === false &&
    close(demoItem.forecast?.ma, 24.86, 1e-6),
    demoItem ? JSON.stringify({ slope: demoItem.slopePerSec, expSlope: demoExp.slope, change: demoItem.changePct, z: demoItem.zScore, jump: demoItem.lastJumpPct, stale: demoItem.stale }) : 'missing');
  check('预测 w-demo-gov-temp：method=linear、ts=lastTs+10000=b2+26000、value≈25.732143（intercept+slope×10s）、deltaPct 与参考一致',
    !!demoItem && demoItem.forecast && demoItem.forecast.method === 'linear' && demoItem.forecast.ts === b2 + 26000 && demoItem.forecast.horizonMs === 10000 &&
    close(demoItem.forecast.value, demoExp.forecast, 1e-5) && approx(demoItem.forecast.value, 25.732143, 1e-5) && close(demoItem.forecast.deltaPct, demoExp.forecastDeltaPct, 1e-3) && demoItem.lastTs === b2 + 16000,
    demoItem?.forecast ? JSON.stringify(demoItem.forecast) : 'missing');

  const vibPts = rawVib.map(([ts, v]) => ({ ts, v }));
  const vibExp = refStats(vibPts, 30000, 10000, 5, 2, 15);
  const vibItem = tById['w-e2e-vib'];
  check('异常检测 w-e2e-vib：count=7 / mean≈56.428571 / std≈15.74672 / z-score≈2.44949>2 → zAnomaly=true',
    !!vibItem && vibItem.count === 7 && vibItem.lastValue === 95 && close(vibItem.mean, 56.428571, 1e-5) && close(vibItem.std, 15.74672, 1e-4) && close(vibItem.std, vibExp.std) &&
    close(vibItem.zScore, 2.44949, 1e-4) && vibItem.zThreshold === 2 && vibItem.zAnomaly === true,
    vibItem ? JSON.stringify({ n: vibItem.count, mean: vibItem.mean, std: vibItem.std, z: vibItem.zScore, zAnomaly: vibItem.zAnomaly }) : 'missing');
  check('突变 + 预测 w-e2e-vib：lastJumpPct=90 ≥ 15 → spike=true / spikes=1 / anomaly=true / trend=rising / MA5=59 / forecast≈122.803223 / stale=false',
    !!vibItem && close(vibItem.lastJumpPct, 90, 1e-6) && vibItem.spike === true && vibItem.spikes === 1 && vibItem.anomaly === true && vibItem.trend === 'rising' && vibItem.stale === false &&
    close(vibItem.range, 45, 1e-6) && close(vibItem.slopePerSec, vibExp.slope, 1e-5) && close(vibItem.forecast?.ma, 59, 1e-6) && close(vibItem.forecast?.value, vibExp.forecast, 1e-5) &&
    close(vibItem.forecast?.value, 122.803204, 1e-5) && vibItem.forecast?.method === 'linear' && vibItem.forecast?.ts === b2 + 16500,
    vibItem ? JSON.stringify({ jump: vibItem.lastJumpPct, spikes: vibItem.spikes, trend: vibItem.trend, ma: vibItem.forecast?.ma, fc: vibItem.forecast?.value, expFc: vibExp.forecast }) : 'missing');

  const prPts = [[b, 30], [b + 1000, 85], [b + 3000, 88], [b + 4500, 90], [b + 6500, 87], [b + 7500, 78], [b + 8500, 50]].map(([ts, v]) => ({ ts, v }));
  const prExp = refStats(prPts, 9000, 10000, 5, 2, 15);
  const prItem = tById['w-e2e-pressure'];
  check('w-e2e-pressure（原始测点 7 点）：count=7 / last=50 / mean≈72.571429 / lastJumpPct≈35.897% ≥ 15 → spike=true / spikes=2 / anomaly=true（z-score≈-1.047 不超 2）',
    !!prItem && prItem.count === 7 && prItem.lastValue === 50 && close(prItem.mean, 72.571429, 1e-5) && close(prItem.mean, prExp.mean) && close(prItem.std, prExp.std) &&
    close(prItem.lastJumpPct, 35.897436, 1e-4) && prItem.spike === true && prItem.spikes === 2 && prItem.zAnomaly === false && prItem.anomaly === true && prItem.stale === false && prItem.trend === prExp.trend,
    prItem ? JSON.stringify({ n: prItem.count, mean: prItem.mean, z: prItem.zScore, jump: prItem.lastJumpPct, spikes: prItem.spikes, anomaly: prItem.anomaly }) : 'missing');

  const emptyItem = tById['w-e2e-empty'];
  check('空测点 w-e2e-empty：count=0 / 各统计 null / trend=flat / forecast=null / anomaly=false / stale=true',
    !!emptyItem && emptyItem.count === 0 && emptyItem.lastValue === null && emptyItem.mean === null && emptyItem.min === null && emptyItem.max === null && emptyItem.std === null && emptyItem.slopePerSec === null &&
    emptyItem.changePct === null && emptyItem.trend === 'flat' && emptyItem.zScore === null && emptyItem.zAnomaly === false && emptyItem.spike === false && emptyItem.spikes === 0 && emptyItem.anomaly === false && emptyItem.forecast === null && emptyItem.stale === true,
    emptyItem ? JSON.stringify({ n: emptyItem.count, stale: emptyItem.stale }) : 'missing');

  const motorItem = tById['w-motor-rpm'];
  check('实时关注测点 w-motor-rpm（gov_rpm）：count>0、数值有限、stale=false（治理层刚产出）',
    !!motorItem && motorItem.count > 0 && Number.isFinite(motorItem.mean) && Number.isFinite(motorItem.slopePerSec) && Number.isFinite(motorItem.forecast?.value) && motorItem.stale === false,
    motorItem ? JSON.stringify({ n: motorItem.count, mean: motorItem.mean, last: motorItem.lastValue, stale: motorItem.stale, ageMs: motorItem.ageMs }) : 'missing');

  const trByDevice = await api(`/api/analysis/trends?device=${DEMO_DEVICE}`);
  const trByWatch = await api('/api/analysis/trends?watchId=w-e2e-vib');
  const trByKey = await api(`/api/analysis/trends?device=${DEMO_DEVICE}&key=vibration`);
  const trNone = await api('/api/analysis/trends?watchId=w-no-such');
  check('趋势查询过滤：device=Gov-Demo-01 → 4 条；watchId=w-e2e-vib → 1；device+key=vibration → 1；未知 watchId → 0；total 与 items 一致',
    trendsAll.items.length === 10 && trendsAll.total === 10 && trByDevice.items.length === 4 && trByDevice.items.every((i) => i.device === DEMO_DEVICE) &&
    trByWatch.items.length === 1 && trByWatch.items[0].watchId === 'w-e2e-vib' && trByKey.items.length === 1 && trByKey.items[0].key === 'vibration' && trNone.items.length === 0 && trNone.total === 0,
    JSON.stringify({ all: trendsAll.items.length, demo: trByDevice.items.length, vib: trByWatch.items.length, none: trNone.total }));

  const alAfterTrends = await api('/api/analysis/alarms?ruleId=' + PRESSURE_RULE);
  check('趋势运行未产生新告警：a-demo-pressure-high 仍 1 条 resolved、active=0', alAfterTrends.total === 1 && alAfterTrends.active === 0 && alAfterTrends.pending.length === 0 && alAfterTrends.items[0].id === rec1.id, `total=${alAfterTrends.total}`);

  // ======== 5) 事件钩子：notify + 回环 webhook + vm 沙箱脚本 + 失败/超时 ========
  const hookHits = [];
  hookServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let parsed = null;
      try { parsed = JSON.parse(body); } catch { parsed = null; }
      hookHits.push({ method: req.method, url: req.url, eventHeader: req.headers['x-dt-analysis-event'] || '', contentType: req.headers['content-type'] || '', body: parsed });
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('ok');
    });
  });
  await new Promise((resolve, reject) => { hookServer.once('error', reject); hookServer.listen(0, '127.0.0.1', resolve); });
  const hookPort = hookServer.address().port;
  const hookUrl = `http://127.0.0.1:${hookPort}/hook`;

  const seedHook = hooksAfterBad.hooks[0];
  const e2eHooks = [
    { id: 'h-e2e-webhook', name: 'E2E 回环 Webhook', enabled: true, on: ['alarm.triggered', 'alarm.resolved'], levels: [], devices: [], rules: [PRESSURE_RULE], action: { type: 'webhook', url: hookUrl } },
    { id: 'h-e2e-script', name: 'E2E 沙箱脚本', enabled: true, on: ['alarm.triggered'], levels: [], devices: [], rules: [PRESSURE_RULE], action: { type: 'script', source: "log('script-ok:' + event.device + ':' + typeof process + ':' + typeof require + ':' + typeof fetch); notify('sandbox:' + event.key + '=' + event.value);" } },
    { id: 'h-e2e-fail', name: 'E2E 失败 Webhook', enabled: true, on: ['alarm.triggered'], levels: [], devices: [], rules: [PRESSURE_RULE], action: { type: 'webhook', url: 'http://127.0.0.1:1/e2e-fail' } },
    { id: 'h-e2e-loop', name: 'E2E 超时脚本', enabled: true, on: ['alarm.triggered'], levels: [], devices: [], rules: [PRESSURE_RULE], action: { type: 'script', source: 'while (true) {}' } },
  ];
  const putH = await api('/api/analysis/hooks', jsonReq('PUT', { schemaVersion: 1, hooks: [seedHook, ...e2eHooks] }));
  check('事件钩子 PUT：种子 h-demo-notify + 4 个 E2E 钩子（webhook/script/webhook-fail/script-loop）= 5 条', putH.ok === true && putH.hooks.length === 5, `n=${putH.hooks?.length}`);

  // 新一轮 pressure（o 晚于 b+8500，且与上一轮点留出足够间隔以保证 9s 滑动窗口不混入旧点）：
  // (o,85) 触发 pending → (o+3200,90) firing（3200ms≥3000）→ (o+5200,40) resolved
  o = Math.max(Math.floor((Date.now() - 6500) / 1000) * 1000, b + 13500);
  oLast = o + 5200;
  if (oLast > Date.now() + 3500) await sleep(oLast - (Date.now() + 3500));
  const st3 = await tbIngest(demo.token, [[o, 85], [o + 3200, 90], [o + 5200, 40]].map(([ts, v]) => ({ ts, values: { pressure: v } })));
  const pv5 = await waitPressure([[o, 85], [o + 3200, 90], [o + 5200, 40]], o, o + 5300);
  check('TB HTTP 入库：第二轮 pressure 3 点（85 → 90 → 40，时间戳晚于上一轮水位）', st3 === 200 && !!pv5 && o > b + 8500, `o-b=${o - b}`);

  const runH = await api('/api/analysis/run', jsonReq('POST', { trigger: 'e2e-hooks' }));
  const rh = runH.run;
  check('钩子轮分析：触发 1 / 恢复 1 / 事件 2 / 钩子执行 7（失败 2：webhook 拒连 + 脚本超时）/ activeAlarms=0 / run.ok=true（钩子失败不影响运行成功）',
    rh.ok === true && rh.trigger === 'e2e-hooks' && rh.evaluatedPoints === 3 && rh.triggered === 1 && rh.resolved === 1 && rh.events === 2 && rh.hooksExecuted === 7 && rh.hookFailures === 2 && rh.activeAlarms === 0 && rh.firing === 0 && rh.pending === 0 && rh.missingKeys.length === 0 && rh.fetchErrors.length === 0,
    JSON.stringify({ trig: rh.triggered, res: rh.resolved, events: rh.events, hooks: rh.hooksExecuted, fail: rh.hookFailures }));

  await pollApi(() => hookHits.length >= 2, 3000);
  const hitTrig = hookHits.find((h) => h.body?.type === 'alarm.triggered');
  const hitRes = hookHits.find((h) => h.body?.type === 'alarm.resolved');
  check('回环 Webhook：本地 HTTP 收到 triggered / resolved 两次 POST（携带 x-dt-analysis-event 头与事件核心字段）',
    hookHits.length === 2 && !!hitTrig && hitTrig.method === 'POST' && hitTrig.url === '/hook' && hitTrig.eventHeader === 'alarm.triggered' && /application\/json/.test(hitTrig.contentType) &&
    hitTrig.body.device === DEMO_DEVICE && hitTrig.body.key === 'pressure' && hitTrig.body.value === 90 && hitTrig.body.ruleId === PRESSURE_RULE && hitTrig.body.ts === o + 3200 && hitTrig.body.level === 'critical' &&
    !!hitRes && hitRes.eventHeader === 'alarm.resolved' && hitRes.body.ts === o + 5200 && hitRes.body.value === 40 && hitRes.body.alarmId === hitTrig.body.alarmId,
    JSON.stringify(hookHits.map((h) => ({ t: h.body?.type, v: h.body?.value, ts: h.body?.ts ? h.body.ts - o : null }))));

  const evH = await api('/api/analysis/events?ruleId=' + PRESSURE_RULE);
  const evTrigH = evH.items.find((e) => e.type === 'alarm.triggered' && e.ts === o + 3200);
  const evResH = evH.items.find((e) => e.type === 'alarm.resolved' && e.ts === o + 5200);
  const hr = (ev, id) => (ev?.hookResults || []).find((r) => r.hookId === id);
  check('事件 hookResults（triggered）：notify ok / webhook ok(HTTP 200 · ok) / script ok（沙箱无 process/require/fetch，日志+通知各 1 条）/ fail webhook 失败 / loop 脚本超时失败',
    evH.total === 4 && !!evTrigH && evTrigH.alarmId === hitTrig?.body?.alarmId && evTrigH.hookResults.length === 5 &&
    hr(evTrigH, 'h-demo-notify')?.ok === true && hr(evTrigH, 'h-e2e-webhook')?.ok === true && hr(evTrigH, 'h-e2e-webhook')?.detail === 'HTTP 200 · ok' &&
    hr(evTrigH, 'h-e2e-script')?.ok === true && hr(evTrigH, 'h-e2e-script')?.output === 'script-ok:Gov-Demo-01:undefined:undefined:undefined' &&
    /日志 1 条/.test(hr(evTrigH, 'h-e2e-script')?.detail || '') && /通知 1 条/.test(hr(evTrigH, 'h-e2e-script')?.detail || '') &&
    hr(evTrigH, 'h-e2e-fail')?.ok === false && !!hr(evTrigH, 'h-e2e-fail')?.detail &&
    hr(evTrigH, 'h-e2e-loop')?.ok === false && /timed?\s*out|timeout/i.test(hr(evTrigH, 'h-e2e-loop')?.detail || '') && hr(evTrigH, 'h-e2e-loop')?.ms >= 400,
    evTrigH ? JSON.stringify(evTrigH.hookResults.map((r) => ({ id: r.hookId, ok: r.ok, detail: r.detail, out: r.output }))).slice(0, 300) : 'missing');
  check('事件 hookResults（resolved）：仅匹配 on 含 alarm.resolved 的钩子 → notify ok + webhook ok（2 个），不执行 script/fail/loop',
    !!evResH && evResH.hookResults.length === 2 && hr(evResH, 'h-demo-notify')?.ok === true && hr(evResH, 'h-e2e-webhook')?.ok === true && hr(evResH, 'h-e2e-webhook')?.detail === 'HTTP 200 · ok' &&
    !hr(evResH, 'h-e2e-script') && !hr(evResH, 'h-e2e-fail') && !hr(evResH, 'h-e2e-loop'),
    evResH ? JSON.stringify(evResH.hookResults.map((r) => r.hookId)) : 'missing');

  const ntH = await api('/api/analysis/notifications?limit=100');
  const ntScript = ntH.items.find((n) => n.source === 'script');
  const ntResNotify = ntH.items.find((n) => n.type === 'alarm.resolved' && n.message.includes('pressure=40'));
  check('通知：共 5 条（notify 4 + script 1）；脚本 notify() 产生 sandbox:pressure=90；恢复通知 pressure=40 置顶',
    ntH.total === 5 && ntH.items.length === 5 && ntH.items.filter((n) => n.source === 'notify').length === 4 && ntH.items.filter((n) => n.source === 'script').length === 1 &&
    !!ntScript && ntScript.message === 'sandbox:pressure=90' && ntScript.hookId === 'h-e2e-script' && ntScript.eventId === evTrigH?.id && ntScript.type === 'alarm.triggered' &&
    ntH.items[0].id === ntResNotify?.id && ntResNotify?.hookId === 'h-demo-notify' && ntResNotify?.eventId === evResH?.id,
    `total=${ntH.total} script=${ntScript?.message || '-'}`);

  // 事件 / 通知 / 告警 API 过滤
  const evTrigList = await api('/api/analysis/events?type=alarm.triggered');
  const evResLim = await api('/api/analysis/events?type=alarm.resolved&limit=1');
  const evCrit = await api(`/api/analysis/events?level=critical&device=${DEMO_DEVICE}&ruleId=${PRESSURE_RULE}`);
  const evNone = await api('/api/analysis/events?device=No-Such-Device');
  const ntLim = await api('/api/analysis/notifications?limit=2');
  check('事件查询过滤：type=alarm.triggered 2；resolved+limit=1 → total 2/items 1；level+device+ruleId 4；未知设备 0；通知 limit=2 → total 5/items 2',
    evTrigList.total === 2 && evTrigList.items.length === 2 && evTrigList.items.every((e) => e.type === 'alarm.triggered') &&
    evResLim.total === 2 && evResLim.items.length === 1 && evResLim.items[0].type === 'alarm.resolved' &&
    evCrit.total === 4 && evCrit.items.every((e) => e.level === 'critical' && e.device === DEMO_DEVICE && e.ruleId === PRESSURE_RULE) &&
    evNone.total === 0 && evNone.items.length === 0 && ntLim.total === 5 && ntLim.items.length === 2,
    JSON.stringify({ trig: evTrigList.total, resLim: evResLim.items.length, crit: evCrit.total, none: evNone.total, ntLim: ntLim.items.length }));

  const alH = await api('/api/analysis/alarms?ruleId=' + PRESSURE_RULE);
  const rec2 = alH.items.find((a) => a.triggeredAt === o + 3200);
  const alLim = await api('/api/analysis/alarms?ruleId=' + PRESSURE_RULE + '&limit=1');
  check('告警记录（钩子轮）：2 条均 resolved；新记录 triggeredAt=o+3200 / conditionSinceTs=o / resolvedAt=o+5200 / duration=2000 / triggeredValue=90 / resolvedValue=40 / samples=1；limit=1 → items 1 / total 2',
    alH.total === 2 && alH.active === 0 && alH.pendingCount === 0 && alH.items.every((a) => a.status === 'resolved') && !!rec2 &&
    rec2.conditionSinceTs === o && rec2.resolvedAt === o + 5200 && rec2.durationMs === 2000 && rec2.triggeredValue === 90 && rec2.resolvedValue === 40 && rec2.lastValue === 90 && rec2.samples === 1 && rec2.peakValue === 90 && rec2.minValue === 90 &&
    alLim.total === 2 && alLim.items.length === 1,
    rec2 ? JSON.stringify({ at: rec2.triggeredAt - o, dur: rec2.durationMs, rv: rec2.resolvedValue }) : 'missing');

  // ======== 6) worker --once + 水位持久化 ========
  const workerRes = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'analysis-worker.mjs'), '--once'], { cwd: ROOT, encoding: 'utf8', timeout: 90000 });
  let workerRun = null;
  try { workerRun = JSON.parse(String(workerRes.stdout || '').trim().split('\n').pop()); } catch { workerRun = null; }
  check('worker CLI（--once）：退出码 0，输出 JSON 摘要（ok=true / trigger=worker-once / watches=10 / enabledAlarmRules=7 / 无新事件）',
    workerRes.status === 0 && !!workerRun && workerRun.ok === true && workerRun.trigger === 'worker-once' && workerRun.watches === 10 && workerRun.watchItems === 10 && workerRun.alarmRules === 7 && workerRun.enabledAlarmRules === 7 &&
    workerRun.triggered === 0 && workerRun.resolved === 0 && workerRun.events === 0 && workerRun.hooksExecuted === 0 && workerRun.evaluatedPoints === 0,
    workerRun ? `status=${workerRes.status} ok=${workerRun.ok} trigger=${workerRun.trigger} watches=${workerRun.watches} watchItems=${workerRun.watchItems} rules=${workerRun.alarmRules} enabled=${workerRun.enabledAlarmRules} trig=${workerRun.triggered} res=${workerRun.resolved} hooks=${workerRun.hooksExecuted} events=${workerRun.events} eval=${workerRun.evaluatedPoints} ms=${workerRun.durationMs}` : (workerRes.stderr || '').slice(0, 200));

  const stDoc2 = readJson(path.join(ANA_DIR, 'state.json'));
  const stEntry2 = stDoc2.rules?.[`${PRESSURE_RULE}@${DEMO_DEVICE}`];
  const alW = await api('/api/analysis/alarms?ruleId=' + PRESSURE_RULE);
  const evW = await api('/api/analysis/events');
  check('worker 运行后状态水位 lastTs=o+5200 / idle，告警 2 条与事件 4 条均无重放',
    !!stEntry2 && stEntry2.status === 'idle' && stEntry2.lastTs === o + 5200 && stEntry2.firingAlarmId === null && alW.total === 2 && alW.active === 0 && evW.total === 4,
    stEntry2 ? JSON.stringify({ status: stEntry2.status, deltaTs: stEntry2.lastTs - o }) : 'missing');

  // ---- 只读边界 2：治理运行之后的全部分析轮次（趋势/钩子/worker）不修改 data/governance ----
  const govHash3 = hashDir(GOV_DIR);
  check('只读边界：趋势/钩子/worker 分析轮次后 data/governance 哈希不变（分析不写治理目录）', govHash3 === govHash2, `${govHash2.slice(0, 12)} → ${govHash3.slice(0, 12)}`);

  // ---- 不回写 TB：原始 pressure 10 点完好、gov_temperature 仍 5 点（分析未新增/覆盖 TB 时序） ----
  const tbPressureAll = await tb.getTimeseries(demo.id, ['pressure'], b, o + 5300, 500);
  const pArr = (tbPressureAll.pressure || []).map((p) => ({ ts: Number(p.ts), v: Number(p.value) }));
  const expPressure = [[b, 30], [b + 1000, 85], [b + 3000, 88], [b + 4500, 90], [b + 6500, 87], [b + 7500, 78], [b + 8500, 50], [o, 85], [o + 3200, 90], [o + 5200, 40]];
  const tbGovTemp = await tb.getTimeseries(demo.id, ['gov_temperature'], b2, b2 + 20000, 200);
  const govTempIn = (tbGovTemp.gov_temperature || []).filter((p) => Number(p.ts) >= b2 && Number(p.ts) < b2 + 20000);
  check('不回写 TB（只读）：Gov-Demo-01 原始 pressure 窗口内仍为注入的 10 点（值未被分析改写），gov_temperature 仍 5 点',
    pArr.length === 10 && expPressure.every(([ts, v]) => pArr.some((p) => p.ts === ts && approx(p.v, v, 1e-6))) && govTempIn.length === 5,
    `pressure=${pArr.length} govTemp=${govTempIn.length}`);

  // ======== 7) UI 前准备：治理层补一次实时数据（让实时测点新鲜） ========
  const govPrep = await api('/api/governance/run', jsonReq('POST', { trigger: 'e2e-ui-prep' }));
  check('UI 前治理准备运行成功（trigger=e2e-ui-prep）', govPrep.ok === true && govPrep.run?.ok === true, `ok=${govPrep.run?.ok}`);

  // ======== 8) Studio UI（无头 Chrome + CDP） ========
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
  const scrollPanelTop = `(() => { const p = document.querySelector('[data-testid=ana-panel]'); if (p) p.scrollIntoView({ block: 'start' }); window.scrollTo(0, 0); return true; })()`;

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
  const ready = await waitFor(cdp, `document.body.dataset.studioReady === '1' && !!window.__DT_STUDIO__`, 45000);
  check('Studio 载入（gateway-lab 场景）', ready);

  const tabClicked = await evalExpr(cdp, `(() => {
    const btns = [...document.querySelectorAll('nav.tabs button')];
    const b = btns.find((x) => x.textContent.trim().startsWith('分析'));
    if (!b) return false;
    b.click();
    return true;
  })()`);
  const panelReady = await waitFor(cdp, `!!document.querySelector('[data-testid=ana-panel]')`, 10000);
  const dsSettled = await waitFor(cdp, `(() => {
    const d = document.body.dataset;
    return d.anaTrends === '10' && d.anaAlarmRules === '7' && d.anaWatches === '10' && d.anaHooks === '5' && d.anaEvents === '4' && d.anaNotifications === '5' &&
      d.anaAlarmsTotal === '2' && d.anaAlarms === '0' && d.anaPending === '0' && !!d.anaLastRun && document.querySelectorAll('.ana-alarm').length === 2;
  })()`, 20000);
  const ds = await evalExpr(cdp, `(() => {
    const d = document.body.dataset;
    const subCounts = {};
    for (const s of ['alarms', 'trends', 'rules', 'events']) {
      const el = document.querySelector('[data-testid=ana-sub-' + s + '] .count');
      subCounts[s] = el ? el.textContent.trim() : null;
    }
    return {
      trends: d.anaTrends, rules: d.anaAlarmRules, watches: d.anaWatches, hooks: d.anaHooks, events: d.anaEvents, notifications: d.anaNotifications,
      total: d.anaAlarmsTotal, active: d.anaAlarms, pending: d.anaPending, lastRun: d.anaLastRun, subCounts,
      subs: ['alarms', 'trends', 'rules', 'events'].filter((s) => !!document.querySelector('[data-testid=ana-sub-' + s + ']')).length,
      alarmCards: document.querySelectorAll('.ana-alarm').length,
      hasRun: !!document.querySelector('[data-testid=ana-run]'), hasRefresh: !!document.querySelector('[data-testid=ana-refresh]'),
      lastRunText: document.querySelector('[data-testid=ana-last-run]')?.textContent || '',
      hasStatusFilter: !!document.querySelector('[data-testid=ana-alarm-status-filter]'), hasLevelFilter: !!document.querySelector('[data-testid=ana-alarm-level-filter]'),
    };
  })()`);
  check('分析面板：页签可见、4 个子页签；dataset 计数（趋势 10 / 规则 7 / 关注测点 10 / 钩子 5 / 事件 4 / 通知 5 / 告警 2 条全部 resolved / 活跃 0 / pending 0）',
    tabClicked && panelReady && dsSettled && ds.subs === 4 && ds.trends === '10' && ds.rules === '7' && ds.watches === '10' && ds.hooks === '5' && ds.events === '4' && ds.notifications === '5' &&
    ds.total === '2' && ds.active === '0' && ds.pending === '0' && ds.alarmCards === 2 && !!ds.lastRun && ds.hasRun && ds.hasRefresh && ds.hasStatusFilter && ds.hasLevelFilter &&
    ds.subCounts.alarms === '0' && ds.subCounts.trends === '10' && ds.subCounts.rules === '7' && ds.subCounts.events === '4',
    JSON.stringify({ subCounts: ds.subCounts, total: ds.total, active: ds.active, lastRunText: ds.lastRunText.slice(0, 80) }));

  // ---- 告警页：记录行 + 状态/级别过滤 ----
  const readAlarmsUi = `(() => {
    const rows = [...document.querySelectorAll('[data-testid=ana-alarm]')];
    return {
      n: rows.length,
      rows: rows.map((el) => ({
        rule: el.dataset.rule, device: el.dataset.device, key: el.dataset.key, status: el.dataset.status, level: el.dataset.level,
        triggeredAt: el.dataset.triggeredAt, conditionSince: el.dataset.conditionSince, resolvedAt: el.dataset.resolvedAt, duration: el.dataset.duration,
        samples: el.dataset.samples, triggeredValue: el.dataset.triggeredValue, lastValue: el.dataset.lastValue, resolvedValue: el.dataset.resolvedValue, peak: el.dataset.peak, min: el.dataset.min,
        text: el.textContent.replace(/\\s+/g, ' ').trim().slice(0, 500),
      })),
      pendingArea: !!document.querySelector('.ana-pending-list'),
      pendingCount: document.querySelectorAll('[data-testid=ana-alarm-pending]').length,
      lastRun: document.querySelector('[data-testid=ana-last-run]')?.textContent || '',
    };
  })()`;
  const alarmUi = await evalExpr(cdp, readAlarmsUi);
  const rowA = alarmUi.rows.find((r) => r.duration === '4000');
  const rowB = alarmUi.rows.find((r) => r.duration === '2000');
  check('告警页·记录行：2 条 resolved critical；第一条触发值 90 → 持续 4000ms → 恢复值 50（last=78/samples=3/peak=90/min=78）',
    !!rowA && rowA.rule === PRESSURE_RULE && rowA.device === DEMO_DEVICE && rowA.key === 'pressure' && rowA.status === 'resolved' && rowA.level === 'critical' &&
    rowA.triggeredAt === String(b + 4500) && rowA.conditionSince === String(b + 1000) && rowA.resolvedAt === String(b + 8500) && rowA.samples === '3' &&
    rowA.triggeredValue === '90' && rowA.lastValue === '78' && rowA.resolvedValue === '50' && rowA.peak === '90' && rowA.min === '78' &&
    /已恢复 resolved/.test(rowA.text) && /> 80/.test(rowA.text) && /恢复值 50/.test(rowA.text) && /持续 4\.0s/.test(rowA.text) && /触发值 90/.test(rowA.text),
    rowA ? JSON.stringify({ dur: rowA.duration, rv: rowA.resolvedValue, last: rowA.lastValue, samples: rowA.samples }) : 'missing');
  check('告警页·记录行：钩子轮告警（triggeredAt=o+3200 / conditionSince=o / resolvedAt=o+5200 / duration=2000 / 恢复值 40 / last=90 / samples=1）',
    !!rowB && rowB.status === 'resolved' && rowB.triggeredAt === String(o + 3200) && rowB.conditionSince === String(o) && rowB.resolvedAt === String(o + 5200) &&
    rowB.triggeredValue === '90' && rowB.lastValue === '90' && rowB.resolvedValue === '40' && rowB.samples === '1' && /恢复值 40/.test(rowB.text) && /持续 2\.0s/.test(rowB.text),
    rowB ? JSON.stringify({ dur: rowB.duration, rv: rowB.resolvedValue }) : 'missing');
  check('告警页·布局：持续中（pending）区域存在且为空；「上次运行」摘要显示评估点数/触发/恢复/钩子',
    alarmUi.pendingArea && alarmUi.pendingCount === 0 && /上次/.test(alarmUi.lastRun) && /评估/.test(alarmUi.lastRun) && /触发 0 \/ 恢复 0/.test(alarmUi.lastRun),
    alarmUi.lastRun.slice(0, 120));

  // 状态过滤：active → 空；resolved → 2；级别过滤 warning → 空；恢复 all
  await evalExpr(cdp, setValue('[data-testid=ana-alarm-status-filter]', 'active', 'HTMLSelectElement'));
  const fUiActive = await waitFor(cdp, `(() => { const sel = document.querySelector('[data-testid=ana-alarm-status-filter]'); return sel?.value === 'active' && document.body.dataset.anaAlarmsTotal === '0' && document.querySelectorAll('.ana-alarm').length === 0 && !!document.querySelector('[data-testid=ana-alarms-empty]'); })()`, 8000);
  await evalExpr(cdp, setValue('[data-testid=ana-alarm-status-filter]', 'resolved', 'HTMLSelectElement'));
  const fUiResolved = await waitFor(cdp, `(() => { const sel = document.querySelector('[data-testid=ana-alarm-status-filter]'); return sel?.value === 'resolved' && document.body.dataset.anaAlarmsTotal === '2' && document.querySelectorAll('.ana-alarm').length === 2; })()`, 8000);
  await evalExpr(cdp, setValue('[data-testid=ana-alarm-level-filter]', 'warning', 'HTMLSelectElement'));
  const fUiWarn = await waitFor(cdp, `(() => { const sel = document.querySelector('[data-testid=ana-alarm-level-filter]'); return sel?.value === 'warning' && document.body.dataset.anaAlarmsTotal === '0' && document.querySelectorAll('.ana-alarm').length === 0; })()`, 8000);
  await evalExpr(cdp, setValue('[data-testid=ana-alarm-level-filter]', '', 'HTMLSelectElement'));
  const fUiLevelBack = await waitFor(cdp, `(() => { const sel = document.querySelector('[data-testid=ana-alarm-level-filter]'); return sel?.value === '' && document.body.dataset.anaAlarmsTotal === '2' && document.querySelectorAll('.ana-alarm').length === 2; })()`, 8000);
  await evalExpr(cdp, setValue('[data-testid=ana-alarm-status-filter]', 'all', 'HTMLSelectElement'));
  const fUiAll = await waitFor(cdp, `(() => { const sel = document.querySelector('[data-testid=ana-alarm-status-filter]'); return sel?.value === 'all' && document.body.dataset.anaAlarmsTotal === '2' && document.querySelectorAll('.ana-alarm').length === 2; })()`, 8000);
  check('告警页·过滤：status=active → 0 条空提示；status=resolved → 2 条；+level=warning → 0 条；清空级别 → 2 条；恢复 all → 2 条',
    fUiActive && fUiResolved && fUiWarn && fUiLevelBack && fUiAll,
    JSON.stringify({ active: fUiActive, resolved: fUiResolved, warn: fUiWarn, levelBack: fUiLevelBack, all: fUiAll }));

  await evalExpr(cdp, scrollPanelTop);
  await screenshot(cdp, 'verify-analysis-alarms.png');

  // ---- 趋势页 ----
  await evalExpr(cdp, click('[data-testid=ana-sub-trends]'));
  const trendsReady = await waitFor(cdp, `document.querySelectorAll('.ana-trend').length === 10 && !!document.querySelector('[data-testid=ana-trend-w-demo-gov-temp]')`, 10000);
  const trendUi = await evalExpr(cdp, `(() => {
    const keys = ['watch', 'device', 'key', 'count', 'last', 'mean', 'min', 'max', 'std', 'slope', 'change', 'trend', 'z', 'zAnomaly', 'spike', 'spikes', 'anomaly', 'stale', 'forecast', 'forecastTs', 'forecastMethod', 'forecastMa', 'windowMs'];
    const grab = (id) => {
      const el = document.querySelector('[data-testid="ana-trend-' + id + '"]');
      if (!el) return null;
      const ds = {};
      for (const k of keys) ds[k] = el.dataset[k] ?? null;
      ds.text = el.textContent.replace(/\\s+/g, ' ').trim().slice(0, 600);
      return ds;
    };
    return { cards: document.querySelectorAll('.ana-trend').length, demo: grab('w-demo-gov-temp'), vib: grab('w-e2e-vib'), pressure: grab('w-e2e-pressure'), empty: grab('w-e2e-empty'), motor: grab('w-motor-rpm'),
      watchesBox: !!document.querySelector('[data-testid=ana-watches-box]'), hasRefresh: !!document.querySelector('[data-testid=ana-trends-refresh]') };
  })()`);
  const apiTrendsNow = await api('/api/analysis/trends');
  const apiT = Object.fromEntries(apiTrendsNow.items.map((i) => [i.watchId, i]));
  check('趋势页：10 张卡片；w-demo-gov-temp count=5 / mean=24.86 / 无异常 / 线性外推，与 API 一致',
    trendsReady && trendUi.cards === 10 && trendUi.watchesBox && trendUi.hasRefresh && !!trendUi.demo &&
    trendUi.demo.watch === 'w-demo-gov-temp' && trendUi.demo.device === DEMO_DEVICE && trendUi.demo.key === 'gov_temperature' && trendUi.demo.count === '5' &&
    close(Number(trendUi.demo.mean), apiT['w-demo-gov-temp'].mean, 1e-6) && close(Number(trendUi.demo.mean), 24.86, 1e-6) && trendUi.demo.anomaly === '0' && trendUi.demo.zAnomaly === '0' && trendUi.demo.spike === '0' &&
    trendUi.demo.forecastMethod === 'linear' && trendUi.demo.forecastTs === String(b2 + 26000) && trendUi.demo.windowMs === '20000' && trendUi.demo.stale === (apiT['w-demo-gov-temp'].stale ? '1' : '0') &&
    /线性外推/.test(trendUi.demo.text) && /新鲜|陈旧/.test(trendUi.demo.text),
    JSON.stringify({ cards: trendUi.cards, demo: trendUi.demo ? { count: trendUi.demo.count, mean: trendUi.demo.mean, stale: trendUi.demo.stale, fcMethod: trendUi.demo.forecastMethod, fcTs: trendUi.demo.forecastTs } : null }));
  check('趋势页·异常/预测徽标：w-e2e-vib → 异常 + z-score + 突变 + 上升 + stale=0；w-e2e-pressure → 异常 + 突变（与 API 当前计数一致）；w-e2e-empty → 无数据 + 陈旧（stale=1）',
    !!trendUi.vib && trendUi.vib.anomaly === '1' && trendUi.vib.zAnomaly === '1' && trendUi.vib.spike === '1' && trendUi.vib.trend === 'rising' && trendUi.vib.count === '7' && trendUi.vib.stale === '0' && trendUi.vib.forecastMethod === 'linear' &&
    /异常/.test(trendUi.vib.text) && /z-score/.test(trendUi.vib.text) && /突变/.test(trendUi.vib.text) && /上升/.test(trendUi.vib.text) &&
    !!trendUi.pressure && trendUi.pressure.anomaly === '1' && trendUi.pressure.spike === '1' && Number(trendUi.pressure.count) >= 3 && trendUi.pressure.count === String(apiT['w-e2e-pressure'].count) && trendUi.pressure.zAnomaly === (apiT['w-e2e-pressure'].zAnomaly ? '1' : '0') &&
    trendUi.pressure.anomaly === (apiT['w-e2e-pressure'].anomaly ? '1' : '0') &&
    !!trendUi.empty && trendUi.empty.count === '0' && trendUi.empty.stale === '1' && trendUi.empty.anomaly === '0' && trendUi.empty.forecast === '' && /无数据/.test(trendUi.empty.text) &&
    !!trendUi.motor && Number(trendUi.motor.count) > 0,
    JSON.stringify({ vib: trendUi.vib ? { a: trendUi.vib.anomaly, z: trendUi.vib.zAnomaly, s: trendUi.vib.spike, tr: trendUi.vib.trend, stale: trendUi.vib.stale } : null, pressure: trendUi.pressure ? { c: trendUi.pressure.count, apiC: apiT['w-e2e-pressure']?.count, a: trendUi.pressure.anomaly, s: trendUi.pressure.spike, z: trendUi.pressure.zAnomaly } : null, empty: trendUi.empty ? { c: trendUi.empty.count, st: trendUi.empty.stale } : null, motor: trendUi.motor ? { c: trendUi.motor.count, stale: trendUi.motor.stale } : null }));

  await evalExpr(cdp, scrollPanelTop);
  await screenshot(cdp, 'verify-analysis-trends.png');

  // 关注测点 JSON 编辑器：非法 → 400 提示；重置
  await evalExpr(cdp, `(() => { const d = document.querySelector('[data-testid=ana-watches-box]'); if (d) d.open = true; return !!d; })()`);
  await evalExpr(cdp, setValue('[data-testid=ana-watches-json]', JSON.stringify({ schemaVersion: 1, watches: [{ id: 'bad id', device: 'Gov-Demo-01', key: 'pressure' }] }), 'HTMLTextAreaElement'));
  await evalExpr(cdp, click('[data-testid=ana-watches-apply]'));
  const wBadShown = await waitFor(cdp, `(() => { const m = document.querySelector('[data-testid=ana-message]'); const errs = document.querySelector('[data-testid=ana-watches-errors]'); return !!m && /关注测点校验失败/.test(m.textContent) && !!errs; })()`, 8000);
  const watchesAfterUiBad = await api('/api/analysis/watches');
  check('关注测点 JSON 编辑器：非法文档 → 校验失败提示 + 错误列表，磁盘仍 10 条', wBadShown && watchesAfterUiBad.watches.length === 10, `watches=${watchesAfterUiBad.watches.length}`);
  await evalExpr(cdp, click('[data-testid=ana-watches-reset]'));
  const wResetOk = await waitFor(cdp, `!document.querySelector('[data-testid=ana-watches-errors]')`, 5000);
  const wResetVal = await evalExpr(cdp, `(() => { try { const v = JSON.parse(document.querySelector('[data-testid=ana-watches-json]').value); return Array.isArray(v.watches) ? v.watches.length : -1; } catch { return -1; } })()`);
  check('关注测点 JSON 编辑器：重置为当前关注测点 → 错误清空、文本域恢复 10 条', wResetOk && wResetVal === 10, `watches=${wResetVal}`);
  await evalExpr(cdp, `(() => { const d = document.querySelector('[data-testid=ana-watches-box]'); if (d) d.open = false; return true; })()`);

  // ---- 规则页 ----
  await evalExpr(cdp, click('[data-testid=ana-sub-rules]'));
  const rulesReady = await waitFor(cdp, `document.querySelectorAll('.ana-rule').length === 7 && !!document.querySelector('[data-testid=ana-rule-a-demo-pressure-high]')`, 10000);
  const rulesUi = await evalExpr(cdp, `(() => {
    const grab = (el) => (el ? { enabled: el.dataset.enabled, level: el.dataset.level, condition: el.dataset.condition, device: el.dataset.device, key: el.dataset.key, forMs: el.dataset.forMs, hysteresis: el.dataset.hysteresis, threshold: el.dataset.threshold, text: el.textContent.replace(/\\s+/g, ' ').trim().slice(0, 300) } : null);
    return {
      n: document.querySelectorAll('.ana-rule').length,
      demo: grab(document.querySelector('[data-testid=ana-rule-a-demo-pressure-high]')),
      tankLow: grab(document.querySelector('[data-testid=ana-rule-a-tank-level-low]')),
      tankHigh: grab(document.querySelector('[data-testid=ana-rule-a-tank-level-high]')),
      motorRpm: grab(document.querySelector('[data-testid=ana-rule-a-motor-rpm-high]')),
      hasBox: !!document.querySelector('[data-testid=ana-rules-box]'), hasSave: !!document.querySelector('[data-testid=ana-rules-save]'),
    };
  })()`);
  check('规则页：7 张规则卡；演示规则（critical / gt / > 80 / forMs 3000ms / 回差 5）；液位低（warning / lt / < 18）；液位高（critical / > 92）；转速高（info）',
    rulesReady && rulesUi.n === 7 && rulesUi.hasBox && rulesUi.hasSave &&
    !!rulesUi.demo && rulesUi.demo.enabled === '1' && rulesUi.demo.level === 'critical' && rulesUi.demo.condition === 'gt' && rulesUi.demo.device === DEMO_DEVICE && rulesUi.demo.key === 'pressure' &&
    rulesUi.demo.forMs === '3000' && rulesUi.demo.hysteresis === '5' && rulesUi.demo.threshold === '80' && /> 80/.test(rulesUi.demo.text) && /forMs 3000ms/.test(rulesUi.demo.text) && /回差 5/.test(rulesUi.demo.text) &&
    !!rulesUi.tankLow && rulesUi.tankLow.condition === 'lt' && rulesUi.tankLow.threshold === '18' && rulesUi.tankLow.level === 'warning' && /< 18/.test(rulesUi.tankLow.text) &&
    !!rulesUi.tankHigh && rulesUi.tankHigh.condition === 'gt' && rulesUi.tankHigh.threshold === '92' && rulesUi.tankHigh.level === 'critical' &&
    !!rulesUi.motorRpm && rulesUi.motorRpm.level === 'info' && rulesUi.motorRpm.condition === 'gt' && rulesUi.motorRpm.threshold === '1600',
    JSON.stringify({ demo: rulesUi.demo ? { c: rulesUi.demo.condition, th: rulesUi.demo.threshold, forMs: rulesUi.demo.forMs, h: rulesUi.demo.hysteresis } : null, tankLow: rulesUi.tankLow?.condition }));

  // 规则开关：停用 → 保存 → 再启用 → 保存
  await evalExpr(cdp, click('[data-testid=ana-rule-toggle-a-tank-level-high]'));
  await evalExpr(cdp, click('[data-testid=ana-rules-save]'));
  const offSaved = await pollApi(async () => (await api('/api/analysis/alarm-rules')).rules.find((r) => r.id === 'a-tank-level-high')?.enabled === false, 8000);
  // pollApi 只看磁盘（PUT 已在服务端落盘），前端可能还没收到响应 / 重渲染：第 4 轮回归曾在此读到上一步残留的
  // 「关注测点校验失败」旧消息而误报；先等 UI 消息变为「告警规则已保存」且卡片状态跟上（最多 6s），再取值校验
  await waitFor(cdp, `(() => { const m = document.querySelector('[data-testid=ana-message]'); const c = document.querySelector('[data-testid=ana-rule-a-tank-level-high]'); return !!m && /告警规则已保存/.test(m.textContent || '') && c?.dataset.enabled === '0'; })()`, 6000);
  const offUi = await evalExpr(cdp, `(() => { const c = document.querySelector('[data-testid=ana-rule-a-tank-level-high]'); const m = document.querySelector('[data-testid=ana-message]'); return { enabled: c?.dataset.enabled, msg: m?.textContent || '' }; })()`);
  const rulesOffApi = await api('/api/analysis/alarm-rules');
  await evalExpr(cdp, click('[data-testid=ana-rule-toggle-a-tank-level-high]'));
  await evalExpr(cdp, click('[data-testid=ana-rules-save]'));
  const onSaved = await pollApi(async () => (await api('/api/analysis/alarm-rules')).rules.find((r) => r.id === 'a-tank-level-high')?.enabled === true, 8000);
  await waitFor(cdp, `(() => { const m = document.querySelector('[data-testid=ana-message]'); const c = document.querySelector('[data-testid=ana-rule-a-tank-level-high]'); return !!m && /告警规则已保存/.test(m.textContent || '') && c?.dataset.enabled === '1'; })()`, 6000);
  const onUi = await evalExpr(cdp, `(() => { const c = document.querySelector('[data-testid=ana-rule-a-tank-level-high]'); const m = document.querySelector('[data-testid=ana-message]'); return { enabled: c?.dataset.enabled, msg: m?.textContent || '' }; })()`);
  const rulesOnApi = await api('/api/analysis/alarm-rules');
  check('规则开关 + 保存：停用 → PUT 落盘 enabled=false（提示“告警规则已保存”，卡片 off）；再启用 → enabled=true（7 条仍在）',
    offSaved && offUi.enabled === '0' && /告警规则已保存/.test(offUi.msg) && rulesOffApi.rules.length === 7 && rulesOffApi.rules.filter((r) => r.enabled).length === 6 &&
    onSaved && onUi.enabled === '1' && /告警规则已保存/.test(onUi.msg) && rulesOnApi.rules.length === 7 && rulesOnApi.rules.every((r) => r.enabled),
    JSON.stringify({ off: offUi, on: onUi }));

  await evalExpr(cdp, scrollPanelTop);
  await screenshot(cdp, 'verify-analysis-rules.png');

  // 规则 JSON 编辑器：非法 → 400 提示 + 错误列表
  await evalExpr(cdp, `(() => { const d = document.querySelector('[data-testid=ana-rules-box]'); if (d) d.open = true; return !!d; })()`);
  await evalExpr(cdp, setValue('[data-testid=ana-rules-json]', JSON.stringify({ schemaVersion: 1, rules: [{ id: 'bad id', device: '*', key: 'x' }] }), 'HTMLTextAreaElement'));
  await evalExpr(cdp, click('[data-testid=ana-rules-apply]'));
  const rBadShown = await waitFor(cdp, `(() => { const m = document.querySelector('[data-testid=ana-message]'); const errs = document.querySelector('[data-testid=ana-rules-errors]'); return !!m && /告警规则校验失败/.test(m.textContent) && !!errs; })()`, 8000);
  const rulesErrText = await evalExpr(cdp, `document.querySelector('[data-testid=ana-rules-errors]')?.textContent || ''`);
  const rulesStill7 = await api('/api/analysis/alarm-rules');
  check('规则 JSON 编辑器：非法规则（bad id / device *）→ 校验失败提示 + 错误列表（含 device 非法），磁盘仍 7 条且全部启用',
    rBadShown && rulesStill7.rules.length === 7 && rulesStill7.rules.every((r) => r.enabled) && /device 非法/.test(rulesErrText) && /id 非法/.test(rulesErrText),
    rulesErrText.replace(/\s+/g, ' ').slice(0, 160));
  await evalExpr(cdp, click('[data-testid=ana-rules-reset]'));
  const rResetOk = await waitFor(cdp, `!document.querySelector('[data-testid=ana-rules-errors]')`, 4000);
  const rResetVal = await evalExpr(cdp, `(() => { try { const v = JSON.parse(document.querySelector('[data-testid=ana-rules-json]').value); return Array.isArray(v.rules) ? v.rules.length : -1; } catch { return -1; } })()`);
  check('规则 JSON 编辑器：重置为当前规则 → 错误清空、文本域恢复 7 条', rResetOk && rResetVal === 7, `rules=${rResetVal}`);
  await evalExpr(cdp, `(() => { const d = document.querySelector('[data-testid=ana-rules-box]'); if (d) d.open = false; return true; })()`);

  // ---- 事件页 ----
  await evalExpr(cdp, click('[data-testid=ana-sub-events]'));
  const evReady = await waitFor(cdp, `document.querySelectorAll('.ana-event').length === 4 && document.querySelectorAll('.ana-notif').length === 5 && document.querySelectorAll('.ana-hook').length === 5`, 10000);
  const evUi = await evalExpr(cdp, `(() => {
    const hooks = {};
    for (const el of document.querySelectorAll('.ana-hook')) hooks[el.getAttribute('data-testid')] = { enabled: el.dataset.enabled, type: el.dataset.type, on: el.dataset.on };
    const events = [...document.querySelectorAll('[data-testid=ana-event]')].map((el) => ({
      type: el.dataset.type, level: el.dataset.level, rule: el.dataset.rule, device: el.dataset.device, value: el.dataset.value,
      hooksOk: el.dataset.hooksOk, hooksFailed: el.dataset.hooksFailed, text: el.textContent.replace(/\\s+/g, ' ').trim().slice(0, 1200),
    }));
    const notifs = [...document.querySelectorAll('[data-testid=ana-notif]')].map((el) => ({
      type: el.dataset.type, device: el.dataset.device, rule: el.dataset.rule, source: el.dataset.source, text: el.textContent.replace(/\\s+/g, ' ').trim().slice(0, 300),
    }));
    return { hooks, events, notifs, hooksBox: !!document.querySelector('[data-testid=ana-hooks-box]'), hasRefresh: !!document.querySelector('[data-testid=ana-events-refresh]'),
      dataset: { events: document.body.dataset.anaEvents, notifs: document.body.dataset.anaNotifications, hooks: document.body.dataset.anaHooks } };
  })()`);
  check('事件页·钩子卡（5 张）：h-demo-notify(notify, on=triggered+resolved) / h-e2e-webhook / h-e2e-script / h-e2e-fail / h-e2e-loop',
    evReady && evUi.hooksBox && evUi.hasRefresh && evUi.dataset.events === '4' && evUi.dataset.notifs === '5' && evUi.dataset.hooks === '5' &&
    evUi.hooks['ana-hook-h-demo-notify']?.enabled === '1' && evUi.hooks['ana-hook-h-demo-notify']?.type === 'notify' && evUi.hooks['ana-hook-h-demo-notify']?.on === 'alarm.triggered,alarm.resolved' &&
    evUi.hooks['ana-hook-h-e2e-webhook']?.type === 'webhook' && evUi.hooks['ana-hook-h-e2e-webhook']?.on === 'alarm.triggered,alarm.resolved' &&
    evUi.hooks['ana-hook-h-e2e-script']?.type === 'script' && evUi.hooks['ana-hook-h-e2e-script']?.on === 'alarm.triggered' &&
    evUi.hooks['ana-hook-h-e2e-fail']?.type === 'webhook' && evUi.hooks['ana-hook-h-e2e-loop']?.type === 'script',
    JSON.stringify(Object.keys(evUi.hooks).map((k) => [k, evUi.hooks[k].type, evUi.hooks[k].on])));

  const trigHookEv = evUi.events.find((e) => e.type === 'alarm.triggered' && e.hooksOk === '3' && e.hooksFailed === '2');
  const resHookEv = evUi.events.find((e) => e.type === 'alarm.resolved' && e.hooksOk === '2' && e.hooksFailed === '0' && e.value === '40');
  const trigFirstEv = evUi.events.find((e) => e.type === 'alarm.triggered' && e.hooksOk === '1' && e.hooksFailed === '0' && e.value === '90');
  const resFirstEv = evUi.events.find((e) => e.type === 'alarm.resolved' && e.hooksOk === '1' && e.hooksFailed === '0' && e.value === '50');
  check('事件页·事件行（4 条）：首轮 triggered(ok1/fail0, 90) / resolved(ok1/fail0, 50)；钩子轮 triggered(ok3/fail2) / resolved(ok2/fail0, 40)',
    evUi.events.length === 4 && evUi.events.every((e) => e.rule === PRESSURE_RULE && e.device === DEMO_DEVICE && e.level === 'critical') &&
    !!trigHookEv && !!resHookEv && !!trigFirstEv && !!resFirstEv,
    JSON.stringify(evUi.events.map((e) => [e.type, e.value, e.hooksOk, e.hooksFailed])));
  check('事件页·钩子结果展示：triggered 行含 notify 成功 / E2E 回环 Webhook（HTTP 200）/ 沙箱脚本输出 script-ok:Gov-Demo-01:undefined:undefined:undefined / E2E 失败 Webhook 失败 / E2E 超时脚本 失败',
    !!trigHookEv && /演示：严重告警记通知/.test(trigHookEv.text) && /E2E 回环 Webhook/.test(trigHookEv.text) && /HTTP 200/.test(trigHookEv.text) && /成功/.test(trigHookEv.text) &&
    /script-ok:Gov-Demo-01:undefined:undefined:undefined/.test(trigHookEv.text) && /沙箱执行完成/.test(trigHookEv.text) && /E2E 失败 Webhook/.test(trigHookEv.text) && /E2E 超时脚本/.test(trigHookEv.text) && /失败/.test(trigHookEv.text) &&
    !!resHookEv && /演示：严重告警记通知/.test(resHookEv.text) && /E2E 回环 Webhook/.test(resHookEv.text) && !/E2E 沙箱脚本/.test(resHookEv.text) && !/E2E 失败 Webhook/.test(resHookEv.text),
    trigHookEv ? trigHookEv.text.slice(0, 300) : 'missing');
  const scriptNotif = evUi.notifs.find((n) => n.source === 'script');
  const notifyNotifs = evUi.notifs.filter((n) => n.source === 'notify');
  check('事件页·通知（5 条）：notify 4 + script 1；脚本通知 sandbox:pressure=90；含 [critical] Gov-Demo-01 pressure=40 与 pressure=90 通知',
    evUi.notifs.length === 5 && notifyNotifs.length === 4 && !!scriptNotif && /sandbox:pressure=90/.test(scriptNotif.text) &&
    notifyNotifs.some((n) => /\[critical\] Gov-Demo-01 pressure=40/.test(n.text) && n.type === 'alarm.resolved') && notifyNotifs.some((n) => /\[critical\] Gov-Demo-01 pressure=90/.test(n.text) && n.type === 'alarm.triggered'),
    scriptNotif ? scriptNotif.text.slice(0, 120) : 'no script notif');

  await evalExpr(cdp, scrollPanelTop);
  await screenshot(cdp, 'verify-analysis-events.png');

  // 钩子 JSON 编辑器：外部 webhook → 校验失败（仅回环）
  await evalExpr(cdp, `(() => { const d = document.querySelector('[data-testid=ana-hooks-box]'); if (d) d.open = true; return !!d; })()`);
  await evalExpr(cdp, setValue('[data-testid=ana-hooks-json]', JSON.stringify({ schemaVersion: 1, hooks: [{ id: 'h-bad', name: '外部地址', on: ['alarm.triggered'], action: { type: 'webhook', url: 'http://evil.example/x' } }] }), 'HTMLTextAreaElement'));
  await evalExpr(cdp, click('[data-testid=ana-hooks-apply]'));
  const hBadShown = await waitFor(cdp, `(() => { const m = document.querySelector('[data-testid=ana-message]'); const errs = document.querySelector('[data-testid=ana-hooks-errors]'); return !!m && /事件钩子校验失败/.test(m.textContent) && !!errs; })()`, 8000);
  const hErrText = await evalExpr(cdp, `document.querySelector('[data-testid=ana-hooks-errors]')?.textContent || ''`);
  const hooksStill5 = await api('/api/analysis/hooks');
  check('钩子 JSON 编辑器：外部 Webhook → 校验失败提示 + 错误列表（仅允许回环地址），磁盘仍 5 条',
    hBadShown && hooksStill5.hooks.length === 5 && /回环/.test(hErrText), hErrText.replace(/\s+/g, ' ').slice(0, 160));
  await evalExpr(cdp, click('[data-testid=ana-hooks-reset]'));
  const hResetOk = await waitFor(cdp, `!document.querySelector('[data-testid=ana-hooks-errors]')`, 5000);
  const hResetVal = await evalExpr(cdp, `(() => { try { const v = JSON.parse(document.querySelector('[data-testid=ana-hooks-json]').value); return Array.isArray(v.hooks) ? v.hooks.length : -1; } catch { return -1; } })()`);
  check('钩子 JSON 编辑器：重置为当前钩子 → 错误清空、文本域恢复 5 条', hResetOk && hResetVal === 5, `hooks=${hResetVal}`);
  await evalExpr(cdp, `(() => { const d = document.querySelector('[data-testid=ana-hooks-box]'); if (d) d.open = false; return true; })()`);

  // ---- 回到告警页：面板「分析一次」 ----
  await evalExpr(cdp, click('[data-testid=ana-sub-alarms]'));
  await waitFor(cdp, `document.querySelectorAll('.ana-alarm').length === 2 && !!document.querySelector('[data-testid=ana-run]')`, 8000);
  const hitsBeforeRun = hookHits.length;
  await evalExpr(cdp, click('[data-testid=ana-run]'));
  const runUiOk = await waitFor(cdp, `(() => { const m = document.querySelector('[data-testid=ana-message]'); return !!m && /分析完成/.test(m.textContent); })()`, 25000);
  const uiMsg = await evalExpr(cdp, `document.querySelector('[data-testid=ana-message]')?.textContent || ''`);
  const studioRunOk = await pollApi(async () => {
    const t = await api('/api/analysis/trends');
    return t.lastRun?.trigger === 'studio' && t.lastRun?.ok === true;
  }, 5000);
  const trendsAfterUiRun = await api('/api/analysis/trends');
  const alarmsAfterUiRun = await api('/api/analysis/alarms');
  const eventsAfterUiRun = await api('/api/analysis/events');
  check('面板「分析一次」：POST /api/analysis/run（trigger=studio）成功，提示“分析完成”，lastRun.trigger=studio / ok=true',
    runUiOk && studioRunOk && trendsAfterUiRun.lastRun?.trigger === 'studio' && trendsAfterUiRun.lastRun?.ok === true && /分析完成/.test(uiMsg),
    uiMsg.slice(0, 140));
  check('面板「分析一次」后无重放：趋势仍 10 条、告警 2 条（active=0）、事件仍 4 条、webhook 未收到新请求',
    trendsAfterUiRun.items.length === 10 && alarmsAfterUiRun.items.length === 2 && alarmsAfterUiRun.active === 0 && eventsAfterUiRun.total === 4 && hookHits.length === hitsBeforeRun,
    JSON.stringify({ trends: trendsAfterUiRun.items.length, alarms: alarmsAfterUiRun.items.length, events: eventsAfterUiRun.total, hits: hookHits.length - hitsBeforeRun }));

  const pageErrors = cdp.errors.slice();
  const serverFails = cdp.netFails.filter((f) => typeof f.status === 'number' && f.status >= 500);
  check('Studio 页面无 JS 异常、无 5xx 响应', pageErrors.length === 0 && serverFails.length === 0, JSON.stringify({ errors: pageErrors.slice(0, 3), serverFails: serverFails.slice(0, 3) }));
} catch (e) {
  check('E2E 执行未抛出异常', false, e && e.stack ? e.stack.split('\n').slice(0, 4).join(' | ') : String(e));
} finally {
  // 清理：Chrome、本地 webhook 服务、临时租户/用户、data/analysis 与 data/governance 回滚、推进水位
  try { if (cdp?.ws) cdp.ws.close(); } catch { /* ignore */ }
  try { if (chrome) chrome.kill(); } catch { /* ignore */ }
  try { if (hookServer) { hookServer.closeAllConnections?.(); hookServer.close(); } } catch { /* ignore */ }

  try {
    if (createdT1 || T1_EMAIL) {
      const swBack = await apiRaw('/api/auth/switch-tenant', jsonReq('POST', { tenantId: 'default' }));
      const ul = await apiRaw('/api/admin/users');
      const u = (ul.body?.users || []).find((x) => x.email === T1_EMAIL);
      if (u) await apiRaw(`/api/admin/users?id=${encodeURIComponent(u.id)}`, { method: 'DELETE' });
      if (createdT1) await apiRaw(`/api/admin/tenants?id=${encodeURIComponent(T1)}`, { method: 'DELETE' });
      if (u || createdT1) console.log(`CLEANUP  临时租户/用户已清理（${T1} / ${T1_EMAIL}，switchBack=${swBack.status}）`);
    }
  } catch (e) {
    console.log('CLEANUP-WARN  临时租户/用户清理失败：' + (e && e.message ? e.message : e));
  }

  try {
    if (demo) {
      const m = await tb.getTimeseries(demo.id, ['pressure'], Date.now() - 15 * 60 * 1000, Date.now() + 5000, 2000);
      tbPressureMaxTs = Math.max(0, ...(m.pressure || []).map((p) => Number(p.ts)).filter(Number.isFinite));
    }
  } catch (e) {
    console.log('CLEANUP-WARN  查询 TB pressure 水位失败：' + (e && e.message ? e.message : e));
  }

  try {
    if (govBackupDone) restoreDir(GOV_DIR, GOV_BACKUP);
    if (anaBackupDone) restoreDir(ANA_DIR, ANA_BACKUP);
    else if (b > 0) { for (const f of Object.keys(emptyRuntime)) fs.rmSync(path.join(ANA_DIR, f), { force: true }); }
    // 推进 a-demo-pressure-high 的水位到 TB 中测试注入的最新 pressure 时间戳，避免后续 analysis:once / worker 重放测试点
    if (b > 0 && fs.existsSync(ANA_DIR)) {
      const sp = path.join(ANA_DIR, 'state.json');
      const stDoc = fs.existsSync(sp) ? readJson(sp) : { schemaVersion: 1, updatedAt: null, rules: {} };
      if (!stDoc.rules || typeof stDoc.rules !== 'object' || Array.isArray(stDoc.rules)) stDoc.rules = {};
      const maxTs = Math.max(tbPressureMaxTs || 0, oLast || 0, b + 8500);
      const stateKey = `${PRESSURE_RULE}@${DEMO_DEVICE}`;
      const prev = stDoc.rules[stateKey] || {};
      stDoc.rules[stateKey] = {
        ruleId: PRESSURE_RULE, device: DEMO_DEVICE, key: 'pressure', status: 'idle',
        pendingSinceTs: null, lastTs: Math.max(maxTs, Number(prev.lastTs) || 0), firingAlarmId: null,
        updatedAt: new Date().toISOString(),
      };
      stDoc.schemaVersion = 1;
      stDoc.updatedAt = new Date().toISOString();
      fs.writeFileSync(sp, JSON.stringify(stDoc, null, 2) + '\n', 'utf8');
      console.log(`CLEANUP  已推进水位 ${stateKey}.lastTs=${stDoc.rules[stateKey].lastTs}（tbMax=${tbPressureMaxTs} oLast=${oLast}）`);
    }
  } catch (e) {
    console.log('CLEANUP-WARN  恢复分析数据/推进水位失败：' + (e && e.message ? e.message : e));
  }
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch { /* ignore */ }
}

const passed = results.filter((r) => r.ok).length;
console.log(`\n== verify-analysis：${passed}/${results.length} PASS ==`);
process.exit(failures ? 1 : 0);
