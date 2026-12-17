// M3 数据治理 E2E。
// 运行：node tools/verify/verify-governance.mjs
// 前置：Studio 5190 + ThingsBoard 8080 可用；provision 脚本幂等（脚本开头会执行一次）。
// 覆盖：provision/TB 资产+关系、规则校验、确定性管线（10 点 → 单位换算/对齐/去重/异常/死区）、
//      质量统计与过滤、TB gov_* 回写与原始遥测不变、水印幂等、实时设备规则、worker --once、
//      规则/场景版本快照与恢复、注册表 CRUD + 非法输入、Studio 数据治理面板 UI + 截图。
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setupStudioAuth, setCdpCookie, loginStudio, resolveCredentials, studioBase } from './lib/studio-auth.mjs';
import { createGovernanceApi } from '../../studio/server/governance.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOGS = path.join(ROOT, 'logs');
const STUDIO_BASE = studioBase();
const TB_URL = (process.env.TB_URL || 'http://localhost:8080').replace(/\/$/, '');
const GOV_DIR = path.join(ROOT, 'data', 'governance');
const BACKUP_DIR = path.join(LOGS, 'verify-governance-backup');
const PUBLIC_SCENES = path.join(ROOT, 'viewer', 'public', 'scenes');
const DIST_SCENES = path.join(ROOT, 'viewer', 'dist', 'scenes');
const TEMP_SCENE = 'gov-e2e.scene.json';
const DEMO_DEVICE = 'Gov-Demo-01';
const TEMP_RULE_ID = 'r-e2e-tmp';
const TEMP_ASSET_ID = 'ast-e2e-tmp';
const TEMP_ASSET_CODE = 'AST-E2E-TMP';
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PROFILE = path.join(LOGS, 'chrome-m3');
const CDP_PORT = 9224;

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

fs.mkdirSync(LOGS, { recursive: true });

// ---------------- 未登录 401（原生 fetch，尚未包装会话） ----------------
const unauth = await fetch(`${STUDIO_BASE}/api/governance/rules`);
check('未登录访问 /api/governance/rules → 401', unauth.status === 401, `HTTP ${unauth.status}`);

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

const gov = createGovernanceApi({ projectDir: ROOT });
const tb = gov.tb;
await tb.login();

// ---------------- 备份 data/governance，finally 恢复 ----------------
let backupDone = false;
function cleanupTempScenes() {
  for (const dir of [PUBLIC_SCENES, DIST_SCENES]) {
    const f = path.join(dir, TEMP_SCENE);
    if (fs.existsSync(f)) fs.rmSync(f, { force: true });
  }
}
function restoreBackup() {
  if (!backupDone) return;
  fs.rmSync(GOV_DIR, { recursive: true, force: true });
  fs.cpSync(BACKUP_DIR, GOV_DIR, { recursive: true });
  fs.rmSync(BACKUP_DIR, { recursive: true, force: true });
  backupDone = false;
}

let chrome = null;
let cdp = null;
const summary = { steps: [] };
try {
  // ======== 0) provision（幂等）+ 备份 ========
  fs.rmSync(BACKUP_DIR, { recursive: true, force: true });
  if (fs.existsSync(GOV_DIR)) {
    fs.cpSync(GOV_DIR, BACKUP_DIR, { recursive: true });
    backupDone = true;
  }
  cleanupTempScenes();

  const prov1 = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'provision-governance.mjs')], { cwd: ROOT, encoding: 'utf8', timeout: 120000 });
  check('provision-governance 执行成功', prov1.status === 0, (prov1.stderr || prov1.stdout || '').slice(0, 200));
  let prov1Json = null;
  try { prov1Json = JSON.parse(prov1.stdout); } catch { prov1Json = null; }
  check('provision 输出种子摘要（设备 / 7 条规则 / 3 条注册表）',
    !!prov1Json && prov1Json.ok === true && prov1Json.demoDevice?.name === DEMO_DEVICE && prov1Json.rules?.total === 7 && prov1Json.registry?.length === 3,
    prov1Json ? `rules=${prov1Json.rules?.total} registry=${prov1Json.registry?.length}` : 'stdout 非 JSON');

  // 若首次运行 provision 在备份之后才创建 data/governance，备份不存在种子 → 重新备份（保证 finally 恢复出“种子态”）
  if (!backupDone) {
    fs.cpSync(GOV_DIR, BACKUP_DIR, { recursive: true });
    backupDone = true;
  }

  const tokenFile = path.join(LOGS, '.gov-demo-device.json');
  const demo = fs.existsSync(tokenFile) ? readJson(tokenFile) : null;
  check('演示设备令牌文件 logs/.gov-demo-device.json 存在（含 name/id/token）',
    !!demo && demo.name === DEMO_DEVICE && !!demo.id && !!demo.token, demo ? `id=${demo.id}` : 'missing');

  // ======== 1) TB 状态：设备 / 资产 / 关系 / 幂等 ========
  const devices = await tb.listDevices();
  const demoDev = devices.find((d) => d.name === DEMO_DEVICE);
  check('TB 设备 Gov-Demo-01 存在（type=governance-demo）', !!demoDev && demoDev.type === 'governance-demo' && demoDev.id === demo.id, demoDev ? demoDev.id : 'missing');

  const registry0 = await api('/api/governance/registry');
  check('注册表含 3 条种子映射（motor/pump/tank）',
    registry0.ok && registry0.assets.length === 3 && ['ast-motor-01', 'ast-pump-01', 'ast-tank-01'].every((id) => registry0.assets.some((a) => a.id === id)),
    registry0.assets.map((a) => a.id).join(','));

  const tbAssets = await tb.listAssets('AST-');
  const astNamed = tbAssets.filter((a) => /^AST-(MOTOR|PUMP|TANK)-01$/.test(a.name));
  const tbCheck = [];
  for (const a of registry0.assets) {
    const tbA = tbAssets.find((x) => x.name === a.code);
    const rels = tbA ? await tb.listRelations(tbA.id, 'ASSET') : [];
    const relOk = rels.some((r) => r && r.type === 'Contains' && r.to && r.to.entityType === 'DEVICE' && r.to.id === a.deviceId);
    tbCheck.push({ code: a.code, asset: !!tbA, assetIdOk: !!tbA && tbA.id === a.tbAssetId, rel: relOk, type: tbA?.type });
  }
  check('TB 原生资产：3 个 Asset（type=equipment）且 id 与注册表一致',
    astNamed.length === 3 && tbCheck.every((c) => c.asset && c.assetIdOk && c.type === 'equipment'),
    JSON.stringify(tbCheck));
  check('TB 原生关系：每个 Asset --Contains--> 对应 Device（3/3）', tbCheck.every((c) => c.rel), JSON.stringify(tbCheck.map((c) => [c.code, c.rel])));

  const prov2 = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'provision-governance.mjs')], { cwd: ROOT, encoding: 'utf8', timeout: 120000 });
  let prov2Json = null;
  try { prov2Json = JSON.parse(prov2.stdout); } catch { prov2Json = null; }
  const tbAssetsAfter = (await tb.listAssets('AST-')).filter((a) => /^AST-(MOTOR|PUMP|TANK)-01$/.test(a.name));
  const registryAfterProv = await api('/api/governance/registry');
  check('provision 幂等：二次执行不新增规则/资产/关系/TB Asset',
    prov2.status === 0 && prov2Json && prov2Json.rules?.added?.length === 0 && prov2Json.registry?.every((r) => r.unchanged === true) &&
    tbAssetsAfter.length === 3 && registryAfterProv.assets.length === 3,
    prov2Json ? `added=${prov2Json.rules?.added?.length} tbAssets=${tbAssetsAfter.length}` : 'parse fail');

  // ======== 2) 规则校验（非法输入 → 400，不落盘） ========
  const rules0 = await api('/api/governance/rules');
  check('种子规则 7 条（GET /api/governance/rules）', rules0.ok && rules0.rules.length === 7 && rules0.errors.length === 0, `rules=${rules0.rules?.length}`);
  const badCases = {
    badId: { schemaVersion: 1, rules: [{ id: 'bad id!', device: '*', key: 'x' }] },
    dupId: { schemaVersion: 1, rules: [{ id: 'dup-1', device: '*', key: 'a' }, { id: 'dup-1', device: '*', key: 'b' }] },
    badPct: { schemaVersion: 1, rules: [{ id: 'r-bad-pct', device: '*', key: 'x', deadband: { pct: 150 } }] },
    badRange: { schemaVersion: 1, rules: [{ id: 'r-bad-range', device: '*', key: 'x', outlier: { min: 10, max: 10 } }] },
    sameOut: { schemaVersion: 1, rules: [{ id: 'r-same-out', device: '*', key: 'x', outputKey: 'x' }] },
    badDevice: { schemaVersion: 1, rules: [{ id: 'r-bad-dev', device: 'bad device', key: 'x' }] },
    badScale: { schemaVersion: 1, rules: [{ id: 'r-bad-scale', device: '*', key: 'x', unit: { scale: 0 } }] },
    notObject: [],
  };
  const badResults = {};
  for (const [k, doc] of Object.entries(badCases)) {
    const r = await apiRaw('/api/governance/rules', jsonReq('PUT', doc));
    badResults[k] = { status: r.status, err: r.body?.errors?.[0] || r.body?.error || '' };
  }
  const badJson = await apiRaw('/api/governance/rules', jsonReq('PUT', '{oops'));
  check('规则校验：8 类非法文档全部 400 且返回中文原因',
    Object.values(badResults).every((r) => r.status === 400 && r.err) && badJson.status === 400,
    JSON.stringify(badResults));
  const rulesAfterBad = await api('/api/governance/rules');
  check('规则校验失败不落盘（仍 7 条）', rulesAfterBad.rules.length === 7, `rules=${rulesAfterBad.rules.length}`);

  // ======== 3) 确定性管线：Gov-Demo-01 注入 10 个原始点 ========
  const statePath = path.join(GOV_DIR, 'state.json');
  if (fs.existsSync(statePath)) {
    const st = readJson(statePath);
    if (st.rules && st.rules[`r-demo-temp@${DEMO_DEVICE}`]) {
      delete st.rules[`r-demo-temp@${DEMO_DEVICE}`];
      fs.writeFileSync(statePath, JSON.stringify(st, null, 2) + '\n', 'utf8');
    }
  }
  // 基准时间戳需晚于 TB 中 Gov-Demo-01 近期 temperature / gov_temperature 的最大时间戳（如上一次运行/其他套件注入的残留点）：
  // 否则旧原始点会落入本轮 20s 治理窗口、旧治理点会落入断言窗口，使 observed/governed/gov_temperature 计数不确定
  let priorTempMaxTs = 0;
  if (demo && demo.id) {
    const priorTemp = await tb.getTimeseries(demo.id, ['temperature', 'gov_temperature'], Date.now() - 140000, Date.now() + 6000, 500);
    for (const arr of Object.values(priorTemp || {})) {
      for (const p of arr || []) { const ts = Number(p.ts); if (Number.isFinite(ts) && ts > priorTempMaxTs) priorTempMaxTs = ts; }
    }
  }
  const b = Math.max(Math.floor((Date.now() - 18500) / 1000) * 1000, Math.ceil((priorTempMaxTs + 4500) / 1000) * 1000);
  if (b + 18500 > Date.now() - 500) await sleep(b + 18500 - (Date.now() - 500));
  const rawPoints = [
    [b + 250, 235], [b + 2400, 236], [b + 4000, 250], [b + 6000, 9999], [b + 8000, 262],
    [b + 12000, 500], [b + 14000, 251], [b + 16100, 245], [b + 18000, 240], [b + 18300, 246],
  ];
  const ingestBody = rawPoints.map(([ts, v]) => ({ ts, values: { temperature: v } }));
  const ingestRes = await fetch(`${TB_URL}/api/v1/${demo.token}/telemetry`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(ingestBody),
  });
  check('TB HTTP 入库：Gov-Demo-01 注入 10 个原始 temperature 点', ingestRes.status === 200, `HTTP ${ingestRes.status}`);

  const rawVisible = await (async () => {
    const t0 = Date.now();
    while (Date.now() - t0 < 12000) {
      const m = await tb.getTimeseries(demo.id, ['temperature'], b, b + 19000, 200);
      const arr = (m.temperature || []).filter((p) => p.ts >= b && p.ts <= b + 18300);
      const hit = arr.length >= 10 && arr.some((p) => p.ts === b + 18300 && Number(p.value) === 246);
      if (hit) return arr;
      await sleep(300);
    }
    return null;
  })();
  check('TB 原始遥测可见（10 点，含 b+18300=246）', !!rawVisible && rawVisible.length === 10, rawVisible ? `n=${rawVisible.length}` : 'timeout');

  // ---- 第一次治理 ----
  const run1 = await api('/api/governance/run', jsonReq('POST', { trigger: 'e2e' }));
  check('治理执行成功（POST /api/governance/run，7 规则 / 4 设备）',
    run1.ok === true && run1.run.rules === 7 && run1.run.devices === 4 && run1.run.missingRules.length === 0, JSON.stringify({ rules: run1.run.rules, devices: run1.run.devices, ms: run1.run.durationMs }));

  const qRes = await api(`/api/governance/quality?device=${DEMO_DEVICE}&key=temperature&ruleId=r-demo-temp`);
  const item = qRes.items[0];
  summary.demo = { base: b, item };
  check('质量统计（演示规则）：observed=10 / aligned=4 / deduped=1 / anomaly=2 / deadband=2 / governed=5',
    !!item && item.observed === 10 && item.aligned === 4 && item.deduped === 1 && item.anomaly === 2 && item.deadband === 2 && item.governed === 5,
    item ? JSON.stringify({ observed: item.observed, aligned: item.aligned, deduped: item.deduped, anomaly: item.anomaly, deadband: item.deadband, governed: item.governed }) : 'no item');
  check('缺失率：expected=11 / missing=1 / missingRate=0.090909；异常率 0.2；死区率 0.2',
    !!item && item.expected === 11 && item.missing === 1 && approx(item.missingRate, 1 / 11) && approx(item.anomalyRate, 0.2) && approx(item.deadbandRate, 0.2),
    item ? JSON.stringify({ expected: item.expected, missing: item.missing, missingRate: item.missingRate, anomalyRate: item.anomalyRate, deadbandRate: item.deadbandRate }) : '');
  check('最后更新时间/值：lastRawTs=b+18300、lastGovernedTs=b+16000、lastGovernedValue=24.5、stale=false',
    !!item && item.lastRawTs === b + 18300 && item.lastGovernedTs === b + 16000 && approx(item.lastGovernedValue, 24.5) && item.stale === false,
    item ? JSON.stringify({ raw: item.lastRawTs - b, gov: item.lastGovernedTs - b, v: item.lastGovernedValue, stale: item.stale, age: item.ageMs }) : '');

  // TB 回写 gov_temperature：轮询可见
  const govExpectedTs = [b, b + 4000, b + 8000, b + 14000, b + 16000];
  const govExpectedVal = [23.5, 25, 26.2, 25.1, 24.5];
  const govVisible = await (async () => {
    const t0 = Date.now();
    while (Date.now() - t0 < 12000) {
      const m = await tb.getTimeseries(demo.id, ['gov_temperature'], b, b + 20000, 200);
      const arr = (m.gov_temperature || []).filter((p) => p.ts >= b && p.ts < b + 20000);
      if (arr.length >= 5) return arr;
      await sleep(300);
    }
    return null;
  })();
  check('TB 回写 gov_temperature：5 点，时间戳 = 对齐后 [b, +4000, +8000, +14000, +16000]',
    !!govVisible && govVisible.length === 5 && govExpectedTs.every((ts, i) => govVisible[i].ts === ts),
    govVisible ? govVisible.map((p) => (p.ts - b)).join(',') : 'timeout');
  check('TB 回写 gov_temperature：值 = [23.5, 25, 26.2, 25.1, 24.5]（0.1°C→°C + 异常过滤 + 死区抑制）',
    !!govVisible && govExpectedVal.every((v, i) => approx(govVisible[i].value, v)),
    govVisible ? govVisible.map((p) => p.value).join(',') : '');
  const rawAfter = await tb.getTimeseries(demo.id, ['temperature'], b, b + 19000, 200);
  const rawInWin = (rawAfter.temperature || []).filter((p) => p.ts >= b && p.ts <= b + 18300);
  check('原始遥测保持不动（窗口内仍 10 点，未覆盖/未删除）', rawInWin.length === 10, `n=${rawInWin.length}`);

  // ---- 第二次治理：水印生效，不重复回写 ----
  const run2 = await api('/api/governance/run', jsonReq('POST', { trigger: 'e2e-repeat' }));
  await sleep(600);
  const govAgain = await tb.getTimeseries(demo.id, ['gov_temperature'], b, b + 20000, 200);
  const govAgainInWin = (govAgain.gov_temperature || []).filter((p) => p.ts >= b && p.ts < b + 20000);
  const qRes2 = await api('/api/governance/quality?ruleId=r-demo-temp');
  const item2 = qRes2.items[0];
  check('重复治理幂等：水印后无新增写入，gov_temperature 仍 5 点，统计不变',
    run2.ok === true && govAgainInWin.length === 5 && item2.observed === 10 && item2.governed === 5 && item2.lastGovernedTs === b + 16000,
    JSON.stringify({ govPoints: govAgainInWin.length, observed: item2.observed, governed: item2.governed }));

  // ======== 4) 质量查询过滤 ========
  const qAll = await api('/api/governance/quality');
  check('质量列表 7 条（每条规则一条，含 updatedAt / lastRun）',
    qAll.ok && qAll.items.length === 7 && !!qAll.updatedAt && !!qAll.lastRun && qAll.lastRun.ok === true, `items=${qAll.items.length}`);
  const byRule = await api('/api/governance/quality?ruleId=r-motor-rpm');
  const byDevice = await api(`/api/governance/quality?device=Opcua-Pump-01`);
  const byNone = await api('/api/governance/quality?device=No-Such-Device');
  check('质量查询过滤：ruleId / device 命中，未知设备 0 条',
    byRule.items.length === 1 && byRule.items[0].ruleId === 'r-motor-rpm' && byDevice.items.length === 2 && byDevice.items.every((i) => i.device === 'Opcua-Pump-01') && byNone.items.length === 0,
    `rule=${byRule.items.length} dev=${byDevice.items.length} none=${byNone.items.length}`);

  // ======== 5) 实时设备规则（Modbus / OPC UA / Tank）+ worker --once ========
  const liveIds = ['r-motor-rpm', 'r-motor-temp', 'r-pump-rpm', 'r-pump-temp', 'r-tank-level', 'r-tank-temp'];
  const liveItems = qAll.items.filter((i) => liveIds.includes(i.ruleId));
  check('实时规则 6 条均有数据（observed>0、anomaly=0、missingRate≤0.25、stale=false）',
    liveItems.length === 6 && liveItems.every((i) => i.observed > 0 && i.anomaly === 0 && i.missingRate <= 0.25 && i.stale === false && i.governed > 0),
    liveItems.map((i) => `${i.ruleId}:${i.observed}/${i.governed}`).join(' '));

  const modbusDev = devices.find((d) => d.name === 'Modbus-Motor-01');
  const modbusGov = modbusDev ? await tb.getTimeseries(modbusDev.id, ['gov_rpm', 'gov_temperature'], Date.now() - 180000, Date.now() + 5000, 2000) : { gov_rpm: [], gov_temperature: [] };
  check('TB 实时设备已有治理遥测（Modbus-Motor-01 的 gov_rpm / gov_temperature 非空）',
    (modbusGov.gov_rpm || []).length > 0 && (modbusGov.gov_temperature || []).length > 0,
    `gov_rpm=${modbusGov.gov_rpm?.length} gov_temperature=${modbusGov.gov_temperature?.length}`);

  const workerRes = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'governance-worker.mjs'), '--once'], { cwd: ROOT, encoding: 'utf8', timeout: 90000 });
  let workerRun = null;
  try { workerRun = JSON.parse(String(workerRes.stdout || '').trim().split('\n').pop()); } catch { workerRun = null; }
  check('worker CLI（--once）：退出码 0，输出 JSON 摘要 ok/rules=7/devices=4',
    workerRes.status === 0 && !!workerRun && workerRun.ok === true && workerRun.rules === 7 && workerRun.devices === 4 && workerRun.trigger === 'worker-once',
    workerRun ? `ok=${workerRun.ok} written=${workerRun.written} ms=${workerRun.durationMs}` : (workerRes.stderr || '').slice(0, 200));

  // 只读角色：viewer GET 200 / PUT 403
  try {
    const viewer = await loginStudio(resolveCredentials('viewer'));
    const vGet = await fetch(`${STUDIO_BASE}/api/governance/rules`, { headers: { cookie: `dt_studio_sid=${viewer.sid}` } });
    const vPut = await fetch(`${STUDIO_BASE}/api/governance/rules`, {
      method: 'PUT',
      headers: { cookie: `dt_studio_sid=${viewer.sid}`, 'x-dt-studio': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ schemaVersion: 1, rules: [] }),
    });
    check('viewer 只读：GET 规则 200 / PUT 规则 403', vGet.status === 200 && vPut.status === 403, `GET=${vGet.status} PUT=${vPut.status}`);
  } catch (e) {
    check('viewer 只读：GET 规则 200 / PUT 规则 403', false, e.message);
  }

  // ======== 6) 规则版本：临时规则 → 快照 → 恢复 ========
  const rulesVerBefore = (await api('/api/governance/versions?type=rules&limit=1')).items[0];
  check('规则版本快照存在（provision 合并种子后自动记录）', !!rulesVerBefore && rulesVerBefore.target === 'rules', rulesVerBefore ? rulesVerBefore.id : 'none');

  const tempRule = { id: TEMP_RULE_ID, name: 'E2E 无数据测点', enabled: true, device: DEMO_DEVICE, key: 'humidity', outputKey: 'gov_humidity', windowMs: 60000, expectedIntervalMs: 2000 };
  const putTmp = await api('/api/governance/rules', jsonReq('PUT', { schemaVersion: 1, rules: [...rulesAfterBad.rules, tempRule] }));
  check('新增临时规则 → PUT 200 且产生规则快照', putTmp.ok === true && putTmp.rules.length === 8 && !!putTmp.version?.id, putTmp.version?.id || 'no version');
  const runTmp = await api('/api/governance/run', jsonReq('POST', { trigger: 'e2e-tmp-rule' }));
  const qTmp = await api(`/api/governance/quality?ruleId=${TEMP_RULE_ID}`);
  const tmpItem = qTmp.items[0];
  check('临时规则（无数据测点）：observed=0 / missingRate=1 / stale=true / lastRawTs=null',
    runTmp.ok === true && runTmp.run.rules === 8 && !!tmpItem && tmpItem.observed === 0 && tmpItem.missingRate === 1 && tmpItem.stale === true && tmpItem.lastRawTs === null && tmpItem.governed === 0,
    tmpItem ? JSON.stringify({ observed: tmpItem.observed, missingRate: tmpItem.missingRate, stale: tmpItem.stale }) : 'no item');

  const restoreRules = await api('/api/governance/versions/restore', jsonReq('POST', { id: rulesVerBefore.id }));
  const rulesRestored = await api('/api/governance/rules');
  check('恢复规则版本快照：回到 7 条、临时规则消失、生成“恢复自”新快照',
    restoreRules.ok === true && restoreRules.restored?.type === 'rules' && rulesRestored.rules.length === 7 && !rulesRestored.rules.some((r) => r.id === TEMP_RULE_ID) && !!restoreRules.version?.id,
    `rules=${rulesRestored.rules.length} newVersion=${restoreRules.version?.id || 'null'}`);
  const versAfterRestore = await api('/api/governance/versions?type=rules&limit=5');
  check('规则快照列表：最新一条为恢复记录（summary 含“恢复自”）',
    versAfterRestore.items[0]?.id === restoreRules.version?.id && /恢复自/.test(versAfterRestore.items[0]?.summary || ''),
    versAfterRestore.items[0]?.summary || '');

  const runAfterRestore = await api('/api/governance/run', jsonReq('POST', { trigger: 'e2e-after-restore' }));
  const qAfterRestore = await api('/api/governance/quality');
  check('恢复规则后再治理：质量列表回到 7 条（已移除规则的统计被清理）',
    runAfterRestore.ok === true && qAfterRestore.items.length === 7 && !qAfterRestore.items.some((i) => i.ruleId === TEMP_RULE_ID),
    `items=${qAfterRestore.items.length}`);

  // 恢复不存在的快照 / 路径穿越
  const restoreMissing = await apiRaw('/api/governance/versions/restore', jsonReq('POST', { id: 'v-zzzz-000000' }));
  const verTraversal = await apiRaw('/api/governance/versions/..%2F..%2Fpackage');
  const verMissing = await apiRaw('/api/governance/versions/v-zzzz-000000');
  check('版本 API 防御：不存在快照 404 / 路径穿越 404', restoreMissing.status === 404 && verTraversal.status === 404 && verMissing.status === 404,
    `restore=${restoreMissing.status} traversal=${verTraversal.status} get=${verMissing.status}`);

  const regVersions = await api('/api/governance/versions?type=registry&limit=10');
  check('注册表变更已记录版本快照（registry ≥ 1）', regVersions.items.length >= 1 && regVersions.items.every((v) => v.type === 'registry'), `n=${regVersions.items.length}`);
  const restoreRegistry = await apiRaw('/api/governance/versions/restore', jsonReq('POST', { id: regVersions.items[0].id }));
  check('注册表快照仅留痕，不支持恢复（400）', restoreRegistry.status === 400 && /不支持恢复/.test(restoreRegistry.body?.error || ''), `HTTP ${restoreRegistry.status}`);

  // ======== 7) 场景版本快照 / 恢复 ========
  const oldSceneVers = await api(`/api/governance/versions?type=scene&target=${encodeURIComponent(TEMP_SCENE)}&limit=50`);
  for (const v of oldSceneVers.items || []) {
    await fetch(`${STUDIO_BASE}/api/governance/versions/${encodeURIComponent(v.id)}`, { method: 'DELETE', headers: { 'x-dt-studio': '1' } });
  }
  const baseScene = await api('/api/scene?file=' + encodeURIComponent('model-formats.scene.json'));
  const sceneV1 = JSON.parse(JSON.stringify(baseScene.scene));
  sceneV1.id = 'gov-e2e-v1';
  const save1 = await api('/api/scene', jsonReq('POST', { file: TEMP_SCENE, scene: sceneV1 }));
  check('场景保存（v1）→ 自动记录场景快照（version 非空）', save1.ok === true && !!save1.version, save1.version || 'no version');

  const sceneV2 = JSON.parse(JSON.stringify(sceneV1));
  sceneV2.id = 'gov-e2e-v2';
  const save2 = await api('/api/scene', jsonReq('POST', { file: TEMP_SCENE, scene: sceneV2 }));
  check('场景保存（v2，内容变化）→ 新快照 id 与 v1 不同', save2.ok === true && !!save2.version && save2.version !== save1.version, `${save1.version} → ${save2.version}`);

  const save2b = await api('/api/scene', jsonReq('POST', { file: TEMP_SCENE, scene: sceneV2 }));
  check('场景重复保存相同内容 → 不产生新快照（version=null）', save2b.ok === true && save2b.version === null, `version=${save2b.version}`);

  const sceneVers = await api(`/api/governance/versions?type=scene&target=${encodeURIComponent(TEMP_SCENE)}`);
  check('场景版本列表：恰好 2 条（v2 在前，v1 在后）',
    sceneVers.items.length === 2 && sceneVers.items[0].id === save2.version && sceneVers.items[1].id === save1.version,
    sceneVers.items.map((v) => v.id).join(','));

  const verDetail = await api('/api/governance/versions/' + encodeURIComponent(save1.version));
  check('版本详情：包含完整场景内容（id=gov-e2e-v1）与摘要字段',
    verDetail.ok === true && verDetail.version?.content?.id === 'gov-e2e-v1' && verDetail.version.bytes > 0 && !!verDetail.version.sha256,
    `bytes=${verDetail.version?.bytes}`);

  const restoreScene = await api('/api/governance/versions/restore', jsonReq('POST', { id: save1.version }));
  const afterRestoreScene = await api('/api/scene?file=' + encodeURIComponent(TEMP_SCENE));
  const distFile = path.join(DIST_SCENES, TEMP_SCENE);
  const distScene = fs.existsSync(distFile) ? readJson(distFile) : null;
  check('恢复场景 v1：/api/scene 与 viewer/dist 同步回到 gov-e2e-v1',
    restoreScene.ok === true && restoreScene.restored?.type === 'scene' && afterRestoreScene.scene?.id === 'gov-e2e-v1' && distScene?.id === 'gov-e2e-v1',
    `api=${afterRestoreScene.scene?.id} dist=${distScene?.id}`);
  check('恢复场景生成新快照（“恢复自”）', !!restoreScene.version?.id && /恢复自/.test(restoreScene.version?.summary || ''), restoreScene.version?.summary || 'null');

  const sceneVers3 = await api(`/api/governance/versions?type=scene&target=${encodeURIComponent(TEMP_SCENE)}`);
  check('场景版本列表：2 条旧 + 1 条恢复 = 3 条', sceneVers3.items.length === 3 && sceneVers3.items[0].id === restoreScene.version.id, `n=${sceneVers3.items.length}`);

  const delVer = await apiRaw('/api/governance/versions/' + encodeURIComponent(restoreScene.version.id), { method: 'DELETE' });
  const sceneVers4 = await api(`/api/governance/versions?type=scene&target=${encodeURIComponent(TEMP_SCENE)}`);
  check('删除版本快照：DELETE 200，列表回到 2 条', delVer.status === 200 && sceneVers4.items.length === 2,
    `status=${delVer.status} n=${sceneVers4.items.length} ids=${sceneVers4.items.map((v) => v.id).join(',')}${delVer.body && delVer.body.error ? ' err=' + delVer.body.error : ''}`);

  const verLimit = await api('/api/governance/versions?limit=1');
  const verTypeFilter = await api('/api/governance/versions?type=scene&limit=50');
  check('版本列表：limit=1 生效；type 过滤只返回 scene',
    verLimit.items.length === 1 && verTypeFilter.items.length >= 1 && verTypeFilter.items.every((v) => v.type === 'scene'),
    `limit1=${verLimit.items.length} scenes=${verTypeFilter.items.length}`);

  // ======== 8) 注册表 CRUD + 非法输入 ========
  const addAsset = await api('/api/governance/registry', jsonReq('POST', {
    code: TEMP_ASSET_CODE, name: 'E2E 临时设备', category: 'equipment', deviceName: DEMO_DEVICE,
    scene: { file: 'gateway-lab.scene.json', nodeId: 'motor01' }, model: { url: '/models/m2-impeller.stl' }, tags: ['e2e'],
  }));
  const tmpTbAssetId = addAsset.tb?.assetId;
  const relsTmp = tmpTbAssetId ? await tb.listRelations(tmpTbAssetId, 'ASSET') : [];
  check('注册表新增临时资产：POST 200，TB 新建 Asset + Contains 关系（→ Gov-Demo-01）',
    addAsset.ok === true && addAsset.asset.id === TEMP_ASSET_ID && addAsset.tb.assetCreated === true && addAsset.tb.relationCreated === true &&
    !!tmpTbAssetId && relsTmp.some((r) => r.type === 'Contains' && r.to?.entityType === 'DEVICE' && r.to?.id === demo.id),
    JSON.stringify(addAsset.tb));

  const reg4 = await api('/api/governance/registry');
  check('注册表 4 条（3 种子 + 1 临时）', reg4.assets.length === 4 && reg4.assets.some((a) => a.id === TEMP_ASSET_ID), `n=${reg4.assets.length}`);

  const regBad = {
    noDevice: { code: 'AST-E2E-X1', name: 'x', deviceName: 'No-Such-Device-XYZ' },
    noNode: { code: 'AST-E2E-X2', name: 'x', deviceName: DEMO_DEVICE, scene: { file: 'gateway-lab.scene.json', nodeId: 'nope-node' } },
    badScenePath: { code: 'AST-E2E-X3', name: 'x', deviceName: DEMO_DEVICE, scene: { file: '../evil.json', nodeId: 'motor01' } },
    noSceneFile: { code: 'AST-E2E-X4', name: 'x', deviceName: DEMO_DEVICE, scene: { file: 'no-such.scene.json', nodeId: 'motor01' } },
    noModel: { code: 'AST-E2E-X5', name: 'x', deviceName: DEMO_DEVICE, model: { url: '/models/__missing__.glb' } },
    badModelUrl: { code: 'AST-E2E-X6', name: 'x', deviceName: DEMO_DEVICE, model: { url: 'http://evil.example/x.glb' } },
    shortCode: { code: 'x', name: 'x', deviceName: DEMO_DEVICE },
    noName: { code: 'AST-E2E-X7', name: '', deviceName: DEMO_DEVICE },
  };
  const regBadRes = {};
  for (const [k, payload] of Object.entries(regBad)) {
    const r = await apiRaw('/api/governance/registry', jsonReq('POST', payload));
    regBadRes[k] = { status: r.status, err: r.body?.error || '' };
  }
  check('注册表非法输入：设备/节点/场景文件/模型/编码/名称 8 类全部 400 且说明原因',
    Object.values(regBadRes).every((r) => r.status === 400 && r.err), JSON.stringify(regBadRes));
  const regAfterBad = await api('/api/governance/registry');
  const tbAstAfterBad = (await tb.listAssets('AST-')).filter((a) => a.name.startsWith('AST-'));
  check('非法注册表请求不落盘、不产生 TB 资产（仍 4 条 / 4 个 AST-* 资产）',
    regAfterBad.assets.length === 4 && tbAstAfterBad.length === 4, `registry=${regAfterBad.assets.length} tb=${tbAstAfterBad.map((a) => a.name).join(',')}`);

  const updAsset = await api('/api/governance/registry', jsonReq('POST', {
    code: TEMP_ASSET_CODE, name: 'E2E 临时设备（更新）', category: 'equipment', deviceName: DEMO_DEVICE,
    scene: { file: 'gateway-lab.scene.json', nodeId: 'pump01' }, model: { url: '/models/m2-cad-iges.glb' }, tags: ['e2e', 'updated'],
  }));
  const regAfterUpd = await api('/api/governance/registry');
  const tbAstAfterUpd = (await tb.listAssets('AST-')).filter((a) => a.name.startsWith('AST-'));
  check('注册表更新同一 code：复用 TB Asset 与关系，不产生重复资产',
    updAsset.ok === true && updAsset.tb.assetCreated === false && updAsset.tb.relationCreated === false && updAsset.asset.tbAssetId === tmpTbAssetId &&
    updAsset.asset.name === 'E2E 临时设备（更新）' && updAsset.asset.scene?.nodeId === 'pump01' && regAfterUpd.assets.length === 4 && tbAstAfterUpd.length === 4,
    JSON.stringify({ tb: updAsset.tb, tbCount: tbAstAfterUpd.length }));

  const delAsset = await apiRaw(`/api/governance/registry?id=${TEMP_ASSET_ID}`, { method: 'DELETE' });
  const tbAstAfterDel = (await tb.listAssets('AST-')).filter((a) => a.name === TEMP_ASSET_CODE);
  const regAfterDel = await api('/api/governance/registry');
  const delAssetAgain = await apiRaw(`/api/governance/registry?id=${TEMP_ASSET_ID}`, { method: 'DELETE' });
  check('注册表删除：DELETE 200，TB Asset 与关系被删除，注册表回 3 条；重复删除 404',
    delAsset.status === 200 && delAsset.body?.tb?.assetDeleted === true && (delAsset.body?.tb?.relationsRemoved || 0) >= 1 &&
    tbAstAfterDel.length === 0 && regAfterDel.assets.length === 3 && delAssetAgain.status === 404,
    JSON.stringify({ tb: delAsset.body?.tb, registry: regAfterDel.assets.length, again: delAssetAgain.status }));

  const unknownGov = await apiRaw('/api/governance/nope');
  check('未知治理路径 → 404', unknownGov.status === 404, `HTTP ${unknownGov.status}`);

  // ======== 9) Studio UI（无头 Chrome + CDP） ========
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
  const ready = await waitFor(cdp, `document.body.dataset.studioReady === '1' && !!window.__DT_STUDIO__`, 45000);
  check('Studio 载入（gateway-lab 场景）', ready);

  const tabClicked = await evalExpr(cdp, `(() => {
    const btns = [...document.querySelectorAll('nav.tabs button')];
    const b = btns.find((x) => x.textContent.trim().startsWith('数据治理'));
    if (!b) return false;
    b.click();
    return true;
  })()`);
  const panelReady = await waitFor(cdp, `!!document.querySelector('[data-testid=gov-panel]')`, 10000);
  // 面板 onMounted 并行加载规则/质量/注册表/版本，等四路数据落定后再读 dataset 与规则卡
  const dsSettled = await waitFor(cdp, `(() =>
    document.body.dataset.govRules === '7' && document.body.dataset.govQuality === '7' &&
    document.body.dataset.govAssets === '3' && Number(document.body.dataset.govVersions) >= 1 &&
    !!document.body.dataset.govLastRun && document.querySelectorAll('.gov-rule').length === 7
  )()`, 15000);
  const ds = await evalExpr(cdp, `(() => ({
    rules: document.body.dataset.govRules, quality: document.body.dataset.govQuality,
    assets: document.body.dataset.govAssets, versions: document.body.dataset.govVersions, lastRun: document.body.dataset.govLastRun,
    subs: ['rules','quality','registry','versions'].filter((s) => !!document.querySelector('[data-testid=gov-sub-' + s + ']')).length,
    ruleCards: document.querySelectorAll('.gov-rule').length,
  }))()`);
  check('数据治理面板：页签可见、4 个子页签、dataset 计数（规则 7 / 质量 7 / 注册表 3 / 版本 ≥1）',
    tabClicked && panelReady && dsSettled && ds.subs === 4 && ds.rules === '7' && ds.quality === '7' && ds.assets === '3' && ds.ruleCards === 7 && Number(ds.versions) >= 1 && !!ds.lastRun,
    JSON.stringify(ds));

  // 规则开关 → 保存 → 快照；再切回
  await evalExpr(cdp, click('[data-testid=gov-rule-toggle-r-tank-temp]'));
  await evalExpr(cdp, click('[data-testid=gov-rules-save]'));
  const savedOff = await waitFor(cdp, `(() => {
    const card = document.querySelector('[data-testid=gov-rule-r-tank-temp]');
    const msg = document.querySelector('[data-testid=gov-message]');
    return card?.dataset.enabled === '0' && !!msg && /规则已保存/.test(msg.textContent);
  })()`, 8000);
  const ruleVersAfterOff = await api('/api/governance/versions?type=rules&limit=1');
  await screenshot(cdp, 'verify-governance-rules.png');
  await evalExpr(cdp, click('[data-testid=gov-rule-toggle-r-tank-temp]'));
  await evalExpr(cdp, click('[data-testid=gov-rules-save]'));
  const savedOn = await waitFor(cdp, `(() => {
    const card = document.querySelector('[data-testid=gov-rule-r-tank-temp]');
    const msg = document.querySelector('[data-testid=gov-message]');
    return card?.dataset.enabled === '1' && !!msg && /规则已保存/.test(msg.textContent);
  })()`, 8000);
  const ruleVersAfterOn = await api('/api/governance/versions?type=rules&limit=2');
  check('规则开关 + 保存：停用/启用均 200，内容变化各产生一条规则快照',
    savedOff && savedOn && !!ruleVersAfterOff.items[0]?.id && ruleVersAfterOff.items[0].id !== rulesVerBefore.id &&
    !!ruleVersAfterOn.items[0]?.id && ruleVersAfterOn.items[0].id !== ruleVersAfterOff.items[0].id,
    `off=${ruleVersAfterOff.items[0]?.id} on=${ruleVersAfterOn.items[0]?.id}`);
  check('规则快照摘要：停用后“启用 6”，恢复启用后“启用 7”',
    /启用 6/.test(ruleVersAfterOff.items[0]?.summary || '') && /启用 7/.test(ruleVersAfterOn.items[0]?.summary || ''),
    `${ruleVersAfterOff.items[0]?.summary} | ${ruleVersAfterOn.items[0]?.summary}`);

  // 规则 JSON 编辑器：非法 JSON → 校验失败提示；重置
  await evalExpr(cdp, `document.querySelector('.gov-json-box').open = true`);
  await evalExpr(cdp, setValue('[data-testid=gov-rules-json]', '{"schemaVersion":1,"rules":[{"id":"bad id","device":"*","key":"x"}]}', 'HTMLTextAreaElement'));
  await evalExpr(cdp, click('[data-testid=gov-rules-apply]'));
  const badShown = await waitFor(cdp, `(() => {
    const m = document.querySelector('[data-testid=gov-message]');
    const errs = document.querySelector('[data-testid=gov-rules-errors]');
    return !!m && /规则校验失败/.test(m.textContent) && !!errs;
  })()`, 8000);
  const rulesStill7 = await api('/api/governance/rules');
  check('规则 JSON 编辑器：非法规则 → 400 中文错误提示 + 错误列表，磁盘仍 7 条', badShown && rulesStill7.rules.length === 7);
  await evalExpr(cdp, `(() => { const b = document.querySelectorAll('.gov-json-box .gov-actions button')[1]; if (b) b.click(); return !!b; })()`);
  const resetOk = await waitFor(cdp, `!document.querySelector('[data-testid=gov-rules-errors]')`, 4000);
  check('规则 JSON 编辑器：重置为当前规则后错误清空', resetOk);

  // 质量页签
  await evalExpr(cdp, click('[data-testid=gov-sub-quality]'));
  const qReady = await waitFor(cdp, `document.querySelectorAll('[data-testid=gov-quality-row]').length === 7`, 10000);
  const qUi = await evalExpr(cdp, `(() => {
    const rows = [...document.querySelectorAll('[data-testid=gov-quality-row]')];
    const demo = rows.find((r) => r.dataset.rule === 'r-demo-temp');
    const motor = rows.find((r) => r.dataset.rule === 'r-motor-rpm');
    return {
      demo: demo ? { observed: demo.dataset.observed, governed: demo.dataset.governed, anomalyRate: demo.dataset.anomalyRate, missingRate: demo.dataset.missingRate, stale: demo.dataset.stale, text: demo.textContent.slice(0, 400) } : null,
      motor: motor ? { stale: motor.dataset.stale, observed: motor.dataset.observed } : null,
      updated: document.querySelector('[data-testid=gov-quality-updated]')?.textContent || '',
    };
  })()`);
  check('质量页签：7 行；演示规则行显示 observed=10 / governed=5 / 异常率 20% / 缺失率 9.1%；实时规则行新鲜且有数据',
    qReady && !!qUi.demo && qUi.demo.observed === '10' && qUi.demo.governed === '5' &&
    /20%/.test(qUi.demo.text) && /9\.1%/.test(qUi.demo.text) && !!qUi.motor && qUi.motor.stale === '0' && Number(qUi.motor.observed) > 0,
    JSON.stringify({ demo: qUi.demo ? { observed: qUi.demo.observed, governed: qUi.demo.governed, stale: qUi.demo.stale } : null, motor: qUi.motor }));

  // 面板「治理一次」
  await evalExpr(cdp, click('[data-testid=gov-sub-rules]'));
  await waitFor(cdp, `document.querySelectorAll('.gov-rule').length === 7`, 6000);
  await evalExpr(cdp, click('[data-testid=gov-run]'));
  const runUiOk = await waitFor(cdp, `(() => { const m = document.querySelector('[data-testid=gov-message]'); return !!m && /治理完成/.test(m.textContent); })()`, 20000);
  const lastRunAuto = await api('/api/governance/quality');
  check('面板「治理一次」：POST /run 成功，提示“治理完成”，lastRun.trigger=studio',
    runUiOk && lastRunAuto.lastRun?.trigger === 'studio' && lastRunAuto.lastRun?.ok === true && lastRunAuto.items.length === 7,
    `trigger=${lastRunAuto.lastRun?.trigger} written=${lastRunAuto.lastRun?.written}`);

  // 质量页签截图
  await evalExpr(cdp, click('[data-testid=gov-sub-quality]'));
  await waitFor(cdp, `document.querySelectorAll('[data-testid=gov-quality-row]').length === 7`, 8000);
  await screenshot(cdp, 'verify-governance-studio.png');

  // 注册表页签
  await evalExpr(cdp, click('[data-testid=gov-sub-registry]'));
  const regUiOk = await waitFor(cdp, `document.querySelectorAll('.gov-asset').length === 3 && document.querySelector('[data-testid=gov-asset-ast-motor-01]')`, 10000);
  await waitFor(cdp, `(() => { const sel = document.querySelector('[data-testid=gov-asset-device]'); return sel && [...sel.options].some((o) => o.value === 'Gov-Demo-01'); })()`, 8000);
  // 设备与场景下拉由 loadRegistryMeta 先后异步加载（先 /api/tb/devices 再 /api/scenes），须等场景选项就绪再读取
  await waitFor(cdp, `(() => { const sf = document.querySelector('[data-testid=gov-asset-scene-file]'); return sf && [...sf.options].some((o) => o.value === 'gateway-lab.scene.json'); })()`, 8000);
  const regUi = await evalExpr(cdp, `(() => {
    const motor = document.querySelector('[data-testid=gov-asset-ast-motor-01]');
    const sel = document.querySelector('[data-testid=gov-asset-device]');
    const sf = document.querySelector('[data-testid=gov-asset-scene-file]');
    return {
      motor: motor ? { text: motor.textContent.replace(/\\s+/g, ' ').trim().slice(0, 300), tb: motor.dataset.tbAsset, device: motor.dataset.device } : null,
      deviceOptions: sel ? sel.options.length : 0,
      hasDemo: sel ? [...sel.options].some((o) => o.value === 'Gov-Demo-01') : false,
      hasScene: sf ? [...sf.options].some((o) => o.value === 'gateway-lab.scene.json') : false,
      hasAdd: !!document.querySelector('[data-testid=gov-asset-add]'),
    };
  })()`);
  check('注册表页签：3 条映射；motor 行含设备/场景节点/模型/TB 资产；设备与场景下拉已加载；新增表单存在',
    regUiOk && !!regUi.motor && regUi.motor.device === 'Modbus-Motor-01' && /gateway-lab\.scene\.json # motor01/.test(regUi.motor.text) && /m2-impeller\.stl/.test(regUi.motor.text) &&
    regUi.hasDemo && regUi.deviceOptions > 5 && regUi.hasScene && regUi.hasAdd,
    JSON.stringify({ deviceOptions: regUi.deviceOptions, hasDemo: regUi.hasDemo, hasScene: regUi.hasScene }));

  // 注册表 UI：通过表单新增（选设备 + 场景 + 模型）→ TB 出现 → 删除
  await evalExpr(cdp, setValue('[data-testid=gov-asset-code]', 'AST-E2E-UI'));
  await evalExpr(cdp, setValue('[data-testid=gov-asset-name]', 'UI 临时资产'));
  await evalExpr(cdp, setValue('[data-testid=gov-asset-device]', 'Gov-Demo-01', 'HTMLSelectElement'));
  await evalExpr(cdp, setValue('[data-testid=gov-asset-scene-file]', 'gateway-lab.scene.json', 'HTMLSelectElement'));
  await evalExpr(cdp, setValue('[data-testid=gov-asset-scene-node]', 'tank01'));
  await evalExpr(cdp, setValue('[data-testid=gov-asset-model]', '/models/m2-scan.ply'));
  await evalExpr(cdp, click('[data-testid=gov-asset-add]'));
  const uiAssetAdded = await waitFor(cdp, `!!document.querySelector('[data-testid=gov-asset-ast-e2e-ui]')`, 12000);
  const uiAssetMsg = await evalExpr(cdp, `document.querySelector('[data-testid=gov-message]')?.textContent || ''`);
  const tbUiAsset = (await tb.listAssets('AST-E2E-UI')).find((a) => a.name === 'AST-E2E-UI');
  const uiAssetRels = tbUiAsset ? await tb.listRelations(tbUiAsset.id, 'ASSET') : [];
  check('注册表 UI 新增：表单提交 → 列表出现 ast-e2e-ui → TB 资产 + Contains 关系已创建',
    uiAssetAdded && !!tbUiAsset && uiAssetRels.some((r) => r.type === 'Contains' && r.to?.id === demo.id) && /已保存/.test(uiAssetMsg),
    `msg=${uiAssetMsg.slice(0, 80)}`);
  await evalExpr(cdp, click('[data-testid=gov-asset-del-ast-e2e-ui]'));
  const uiAssetDeleted = await waitFor(cdp, `!document.querySelector('[data-testid=gov-asset-ast-e2e-ui]') && document.querySelectorAll('.gov-asset').length === 3`, 12000);
  await sleep(500);
  const tbUiAssetGone = (await tb.listAssets('AST-E2E-UI')).filter((a) => a.name === 'AST-E2E-UI');
  check('注册表 UI 删除（confirm 自动确认）→ 列表回 3 条，TB 资产已删除', uiAssetDeleted && tbUiAssetGone.length === 0, `tbLeft=${tbUiAssetGone.length}`);

  // 版本页签
  await evalExpr(cdp, click('[data-testid=gov-sub-versions]'));
  const verUiOk = await waitFor(cdp, `document.querySelectorAll('.gov-ver').length >= 3`, 10000);
  const verUi = await evalExpr(cdp, `(() => {
    const rows = [...document.querySelectorAll('.gov-ver')];
    const byType = {};
    for (const r of rows) byType[r.dataset.type] = (byType[r.dataset.type] || 0) + 1;
    const restoreBtns = document.querySelectorAll('[data-testid^=gov-ver-restore-]').length;
    const delBtns = document.querySelectorAll('[data-testid^=gov-ver-del-]').length;
    return { total: rows.length, byType, restoreBtns, delBtns, hasFilter: !!document.querySelector('[data-testid=gov-ver-filter]') };
  })()`);
  check('版本页签：列表含 scene / rules / registry 快照；scene 与 rules 行有「恢复」按钮，全部行有「删除」',
    verUiOk && verUi.total >= 3 && (verUi.byType.scene || 0) >= 1 && (verUi.byType.rules || 0) >= 1 && (verUi.byType.registry || 0) >= 1 &&
    verUi.restoreBtns >= 2 && verUi.delBtns === verUi.total && verUi.hasFilter,
    JSON.stringify(verUi));

  // 版本类型过滤（UI select）
  await evalExpr(cdp, setValue('[data-testid=gov-ver-filter]', 'scene', 'HTMLSelectElement'));
  const filterOk = await waitFor(cdp, `(() => { const rows = [...document.querySelectorAll('.gov-ver')]; return rows.length >= 1 && rows.every((r) => r.dataset.type === 'scene'); })()`, 8000);
  const sceneVerUi = await evalExpr(cdp, `(() => { const r = document.querySelector('.gov-ver[data-target="gov-e2e.scene.json"]'); return r ? r.dataset.id : ''; })()`);
  check('版本页签：按类型过滤 scene 生效，且包含 E2E 场景快照', filterOk && !!sceneVerUi, `sceneVer=${sceneVerUi}`);

  await evalExpr(cdp, setValue('[data-testid=gov-ver-filter]', '', 'HTMLSelectElement'));
  await waitFor(cdp, `document.querySelectorAll('.gov-ver').length >= 3`, 8000);

  const pageErrors = cdp.errors.slice();
  const serverFails = cdp.netFails.filter((f) => typeof f.status === 'number' && f.status >= 500);
  check('Studio 页面无 JS 异常、无 5xx 响应', pageErrors.length === 0 && serverFails.length === 0, JSON.stringify({ errors: pageErrors.slice(0, 3), serverFails: serverFails.slice(0, 3) }));
} catch (e) {
  check('E2E 执行未抛出异常', false, e && e.stack ? e.stack.split('\n').slice(0, 4).join(' | ') : String(e));
} finally {
  // 清理：Chrome、临时场景、临时 TB 资产、data/governance 回滚到测试前
  try { if (cdp?.ws) cdp.ws.close(); } catch { /* ignore */ }
  try { if (chrome) chrome.kill(); } catch { /* ignore */ }
  try {
    const leftReg = await api('/api/governance/registry');
    for (const a of leftReg.assets || []) {
      if (a.id === TEMP_ASSET_ID || a.id === 'ast-e2e-ui') {
        try { await api(`/api/governance/registry?id=${encodeURIComponent(a.id)}`, { method: 'DELETE' }); } catch { /* ignore */ }
      }
    }
    for (const name of [TEMP_ASSET_CODE, 'AST-E2E-UI']) {
      for (const a of (await tb.listAssets(name)).filter((x) => x.name === name)) {
        try { await tb.deleteAsset(a.id); } catch { /* ignore */ }
      }
    }
  } catch (e) {
    console.log('CLEANUP-WARN  TB 清理失败：' + (e && e.message ? e.message : e));
  }
  cleanupTempScenes();
  try { restoreBackup(); } catch (e) { console.log('CLEANUP-WARN  恢复 data/governance 备份失败：' + (e && e.message ? e.message : e)); }
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch { /* ignore */ }
}

const passed = results.filter((r) => r.ok).length;
console.log(`\n== verify-governance：${passed}/${results.length} PASS ==`);
process.exit(failures ? 1 : 0);
