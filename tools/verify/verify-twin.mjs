// P3-M1 验证：孪生体语义层（Studio 面板 + CRUD API + TB 设备代理 + Runtime 实时派生 + 既有场景回归）。
// 前置：Studio dev 5190、Viewer 5180 运行中；示例类型/实例已通过 API 初始化（本脚本也会校验其存在）。
// 用法：node tools/verify/verify-twin.mjs
import puppeteer from 'puppeteer-core';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { setupStudioAuth, setBrowserCookie } from './lib/studio-auth.mjs';

// Chrome 可执行文件：CI 或非默认安装路径可用 CHROME_PATH 覆盖
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

// 仓库根目录（由脚本自身位置推导，兼容 Windows / Linux CI）
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const STUDIO = process.env.STUDIO_URL || 'http://127.0.0.1:5190';
const RUNTIME = process.env.RUNTIME_URL || 'http://127.0.0.1:5180';
const OUT = path.resolve(process.env.OUT_DIR || REPO_ROOT + '/logs');
const TYPE_ID = 'centrifugal-pump';
const INSTANCE_ID = 'pump-01';
const TYPE_EXAMPLE = REPO_ROOT + '/data/twins/examples/centrifugal-pump.example.json';
fs.mkdirSync(OUT, { recursive: true });

// 权限管理 v1：登录 Studio（宿主 fetch 自动带会话；浏览器注入 Cookie）
const AUTH = await setupStudioAuth();

let total = 0;
const failures = [];
function check(name, ok, detail = '') {
  total++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  · ' + detail : ''}`);
  if (!ok) failures.push(name + (detail ? ': ' + detail : ''));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: [
    '--no-first-run',
    '--disable-extensions',
    '--enable-unsafe-swiftshader',
    '--use-angle=swiftshader',
    '--window-size=1680,1050',
  ],
  defaultViewport: { width: 1680, height: 1050 },
});
await setBrowserCookie(browser, AUTH.sid);

function watch(page, label, allowExpectedHttp = false) {
  const errors = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text().slice(0, 300);
    // 负向 API 用例会主动产生 400/409，浏览器将其记为资源加载错误，属预期
    if (allowExpectedHttp && /Failed to load resource.*status of (400|409)/.test(text)) return;
    errors.push({ text, loc: m.location().url || '' });
  });
  page.on('pageerror', (e) => errors.push({ text: 'pageerror: ' + String(e).slice(0, 300) }));
  return () => {
    check(`${label} 无 console/page 错误`, errors.length === 0, errors.slice(0, 5).map((e) => e.text).join(' | '));
  };
}

async function setInput(page, selector, value) {
  await page.$eval(selector, (el, v) => {
    el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
}
async function api(page, pathname, options) {
  return page.evaluate(async ({ p, o }) => {
    const res = await fetch(p, o || {});
    let body = null;
    try { body = await res.json(); } catch { body = null; }
    return { status: res.status, body };
  }, { p: pathname, o: options });
}
async function waitState(page, expression, arg, timeout = 20000) {
  await page.waitForFunction(expression, { timeout }, arg);
}

// ==================== 1) Studio 孪生体面板 ====================
console.log('\n--- Studio：孪生体面板 ---');
const page = await browser.newPage();
const flushStudio = watch(page, 'Studio', true);
await page.goto(`${STUDIO}/?scene=twin-demo.scene.json`, { waitUntil: 'networkidle2', timeout: 60000 });
await page.waitForFunction(() => document.body.dataset.studioReady === '1', { timeout: 30000 });

// 点击右侧「孪生体」标签（挂载 TwinPanel → 触发 loadTwins）
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('.right-panel .tabs button')].find((b) => b.textContent.includes('孪生体'));
  if (btn) btn.click();
});
await page.waitForSelector('[data-testid="twin-panel"]', { timeout: 10000 });
await waitState(page, () => window.__DT_TWINS__?.state?.ready === true);
await sleep(400);

check('数据集：1 类型 / 1 实例', await page.evaluate(() =>
  document.body.dataset.twinTypes === '1' && document.body.dataset.twinInstances === '1'
), await page.evaluate(() => `${document.body.dataset.twinTypes}/${document.body.dataset.twinInstances}`));

check('孪生体标签 + 面板渲染', true);

const typeRows = await page.$$eval('[data-testid="twin-type-row"]', (els) => els.map((e) => e.dataset.id));
check('类型列表含 centrifugal-pump', typeRows.includes(TYPE_ID), JSON.stringify(typeRows));
check('类型编辑器加载 id/名称', await page.evaluate(() => {
  const idEl = document.querySelector('[data-testid="twin-type-id"]');
  const nameEl = document.querySelector('[data-testid="twin-type-name"]');
  return idEl?.value === 'centrifugal-pump' && (nameEl?.value || '').includes('离心泵');
}));
const exprInput = await page.$eval('[data-attr-group="business"] [data-expr="efficiencyGrade"]', (el) => el.value).catch(() => '');
check('业务属性表达式回显', exprInput.includes("rpm >= 1100"), exprInput);

// ---- 实例树 + TB 设备拉取 ----
await page.click('[data-twin-tab="instance"]');
await page.waitForSelector('[data-testid="twin-instance-row"][data-id="pump-01"]', { timeout: 10000 });
const instRows = await page.$$eval('[data-testid="twin-instance-row"]', (els) => els.map((e) => e.dataset.id));
check('实例树含 pump-01（按类型分组）', instRows.includes(INSTANCE_ID), JSON.stringify(instRows));
const treeGroups = await page.$$eval('.twin-group-head span:first-child', (els) => els.map((e) => e.textContent.trim()));
check('实例树显示类型分组', treeGroups.some((t) => t.includes('离心泵')), JSON.stringify(treeGroups));

await page.click('[data-testid="twin-instance-row"][data-id="pump-01"]');
await sleep(250);
const instFields = await page.evaluate(() => ({
  id: document.querySelector('[data-testid="twin-inst-id"]')?.value,
  type: document.querySelector('[data-testid="twin-inst-type"]')?.value,
  device: document.querySelector('[data-testid="twin-inst-device"]')?.value,
  node: document.querySelector('[data-testid="twin-inst-node"]')?.value,
  override: document.querySelector('[data-override="model"]')?.value,
}));
check('实例绑定 Pump-01 / 类型 / 场景节点', instFields.id === 'pump-01' && instFields.type === TYPE_ID &&
  instFields.device === 'Pump-01' && instFields.node === 'pump01', JSON.stringify(instFields));
check('实例常数覆盖 model=CP-200B', instFields.override === 'CP-200B', String(instFields.override));

await page.click('[data-testid="twin-fetch-devices"]');
await waitState(page, () => Number(document.body.dataset.twinTbDevices || 0) >= 3, null, 20000);
const tbInfo = await page.evaluate(() => ({
  count: window.__DT_TWINS__.state.tbDevices.length,
  names: window.__DT_TWINS__.state.tbDevices.map((d) => d.name),
  options: document.querySelectorAll('#twin-tb-device-list option').length,
}));
check('一键从 TB 拉取设备列表', tbInfo.count >= 3 && tbInfo.names.includes('Pump-01'), `count=${tbInfo.count}`);
check('设备输入 datalist 已填充', tbInfo.options >= 3, `options=${tbInfo.options}`);

// ---- 实例保存 / 还原 ----
const origInstName = await page.$eval('[data-testid="twin-inst-name"]', (el) => el.value);
await setInput(page, '[data-testid="twin-inst-name"]', origInstName + '（验证）');
await page.click('[data-testid="twin-save-instance"]');
await waitState(page, (name) => window.__DT_TWINS__.state.instances.some((i) => i.name === name), origInstName + '（验证）');
const savedInst = await api(page, `/api/twin?kind=instance&id=${INSTANCE_ID}`);
check('实例保存持久化（data/twins）', savedInst.body?.data?.name === origInstName + '（验证）', String(savedInst.status));
await setInput(page, '[data-testid="twin-inst-name"]', origInstName);
await page.click('[data-testid="twin-save-instance"]');
await waitState(page, (name) => window.__DT_TWINS__.state.instances.some((i) => i.name === name), origInstName);
check('实例名称还原', true, origInstName);

// ---- 类型编辑：常数属性值修改 + 还原 ----
await page.click('[data-twin-tab="type"]');
await page.click(`[data-testid="twin-type-row"][data-id="${TYPE_ID}"]`);
await sleep(250);
await setInput(page, '[data-constant-value="model"]', 'CP-200X');
await page.click('[data-testid="twin-save-type"]');
await waitState(page, (id) => (window.__DT_TWINS__.state.types.find((t) => t.id === id)?.attributes.constant || [])
  .some((a) => a.key === 'model' && a.value === 'CP-200X'), TYPE_ID);
check('类型保存：常数属性 model=CP-200X', true);
await sleep(300);
await setInput(page, '[data-constant-value="model"]', 'CP-200');
await page.click('[data-testid="twin-save-type"]');
await waitState(page, (id) => (window.__DT_TWINS__.state.types.find((t) => t.id === id)?.attributes.constant || [])
  .some((a) => a.key === 'model' && a.value === 'CP-200'), TYPE_ID);
check('类型保存：model 还原 CP-200', true);

// ---- 表达式校验（阻断保存） ----
const originalExpr = await page.$eval('[data-attr-group="business"] [data-expr="efficiencyGrade"]', (el) => el.value);
await setInput(page, '[data-attr-group="business"] [data-expr="efficiencyGrade"]', 'rpm >');
await page.click('[data-testid="twin-save-type"]');
await page.waitForSelector('[data-testid="twin-errors"]', { timeout: 10000 });
const errText = await page.$eval('[data-testid="twin-errors"]', (el) => el.textContent);
check('非法表达式被本地校验拦截', errText.includes('表达式'), errText.replace(/\s+/g, ' ').slice(0, 120));
const afterBad = await api(page, `/api/twin?kind=type&id=${TYPE_ID}`);
const serverExpr = afterBad.body?.data?.attributes?.business?.find((a) => a.key === 'efficiencyGrade')?.expr || '';
check('非法表达式未写入服务端', serverExpr === originalExpr, serverExpr);
await setInput(page, '[data-attr-group="business"] [data-expr="efficiencyGrade"]', originalExpr);
await page.click('[data-testid="twin-save-type"]');
await waitState(page, (expr) => {
  const t = window.__DT_TWINS__.state.types.find((x) => x.id === 'centrifugal-pump');
  return !!t && t.attributes.business.some((a) => a.key === 'efficiencyGrade' && a.expr === expr);
}, originalExpr);
check('表达式还原并保存成功', true);
await sleep(350); // 等待保存后的 typeDraft 替换与面板 watch 刷新完成

// ---- 行为 params JSON 编辑（合法回显 / 非法阻断） ----
const behaviorSel = '[data-twin-behavior] textarea';
const originalParamsText = await page.$eval(behaviorSel, (el) => el.value);
check('行为 params JSON 回显', originalParamsText.includes('"rpc"') && originalParamsText.includes('setPower'),
  originalParamsText.replace(/\s+/g, ' ').slice(0, 100));
await setInput(page, behaviorSel, '{bad json');
await page.click('[data-testid="twin-save-type"]');
await page.waitForFunction(() => (document.querySelector('[data-testid="twin-message"]')?.textContent || '')
  .includes('params JSON 无效'), { timeout: 5000 });
const badParamsMsg = await page.$eval('[data-testid="twin-message"]', (el) => el.textContent);
check('非法 params JSON 阻断保存', badParamsMsg.includes('params JSON 无效'),
  badParamsMsg.replace(/\s+/g, ' ').slice(0, 120));
const badParamsServer = await api(page, `/api/twin?kind=type&id=${TYPE_ID}`);
const shutdownParams = (badParamsServer.body?.data?.behaviors || []).find((b) => b.id === 'shutdown')?.params || {};
check('非法 params 未写入服务端', shutdownParams.rpc === 'setPower' && shutdownParams.value === false,
  JSON.stringify(shutdownParams));
await setInput(page, behaviorSel, originalParamsText);
await page.click('[data-testid="twin-save-type"]');
await page.waitForFunction(() => (document.querySelector('[data-testid="twin-message"]')?.textContent || '')
  .includes('类型已保存'), { timeout: 8000 });
const restoredParams = await api(page, `/api/twin?kind=type&id=${TYPE_ID}`);
const restoredShutdown = (restoredParams.body?.data?.behaviors || []).find((b) => b.id === 'shutdown')?.params || {};
check('params 还原并保存成功', restoredShutdown.rpc === 'setPower' && restoredShutdown.value === false,
  JSON.stringify(restoredShutdown));

// ---- 导入 / 导出 ----
const exported = await page.evaluate(() => window.__DT_TWINS__.exportTwin('type', 'centrifugal-pump'));
let exportJson = null;
try { exportJson = JSON.parse(exported.text); } catch { /* ignore */ }
check('导出类型 JSON', !!exportJson && exportJson.id === TYPE_ID && exported.filename.includes('twin-type'),
  exported.filename);
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('[data-testid="twin-export-type"]')][0];
  return !!btn;
});
const input = await page.$('[data-testid="twin-import-input"]');
await input.uploadFile(TYPE_EXAMPLE);
await waitState(page, () => (document.querySelector('[data-testid="twin-message"]')?.textContent || '').includes('已导入类型'), null, 15000);
const afterImport = await page.evaluate(() => window.__DT_TWINS__.state.types.length);
check('导入类型 JSON（文件输入）', afterImport === 1, `types=${afterImport}`);

// ---- API 负向校验 ----
const negative = await page.evaluate(async () => {
  const get = await (await fetch('/api/twin?kind=type&id=centrifugal-pump')).json();
  const badType = JSON.parse(JSON.stringify(get.data));
  badType.attributes.business[0].expr = 'rpm >';
  const r1 = await fetch('/api/twin', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'type', data: badType }),
  });
  const b1 = await r1.json();
  const badInst = { schemaVersion: 1, id: 'bad-inst', name: '坏实例', typeId: 'no-such-type', deviceName: 'Pump-01' };
  const r2 = await fetch('/api/twin', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'instance', data: badInst }),
  });
  const b2 = await r2.json();
  const r3 = await fetch('/api/twin?kind=type&id=centrifugal-pump', { method: 'DELETE' });
  const b3 = await r3.json().catch(() => ({}));
  return {
    r1: r1.status, e1: (b1.errors || []).map((e) => e.message).join(';'),
    r2: r2.status, e2: (b2.errors || []).map((e) => e.message).join(';'),
    r3: r3.status, e3: b3.error || '',
  };
});
check('API 拒绝非法表达式类型', negative.r1 === 400 && negative.e1.includes('表达式'), `${negative.r1} ${negative.e1.slice(0, 80)}`);
check('API 拒绝不存在类型的实例', negative.r2 === 400 && negative.e2.includes('类型不存在'), `${negative.r2} ${negative.e2.slice(0, 80)}`);
check('API 阻止删除被引用类型（409）', negative.r3 === 409 && negative.e3.includes('引用'), `${negative.r3} ${negative.e3.slice(0, 80)}`);

// 截图：类型编辑器
await page.click('[data-twin-tab="type"]');
await page.click(`[data-testid="twin-type-row"][data-id="${TYPE_ID}"]`);
await sleep(500);
await page.screenshot({ path: path.join(OUT, 'p3m1-studio-twins.png') });
// 截图：实例树
await page.click('[data-twin-tab="instance"]');
await page.click('[data-testid="twin-instance-row"][data-id="pump-01"]');
await sleep(500);
await page.screenshot({ path: path.join(OUT, 'p3m1-studio-twin-instances.png') });
flushStudio();

// ==================== 2) Runtime：孪生体实时派生 ====================
console.log('\n--- Runtime：twin-demo 孪生体属性 ---');
const rt = await browser.newPage();
const flushRt = watch(rt, 'Runtime twin-demo');
await rt.goto(`${RUNTIME}/?demo=1&scene=/scenes/twin-demo.scene.json`, { waitUntil: 'networkidle2', timeout: 90000 });
await rt.waitForFunction(() => document.body.dataset.sceneReady === '1', { timeout: 45000 });
await rt.waitForFunction(() => Number(document.body.dataset.twinEvents || 0) >= 1, { timeout: 20000 });
await sleep(300);

const ds = await rt.evaluate(() => ({
  sceneId: document.body.dataset.sceneId,
  twinTypes: document.body.dataset.twinTypes,
  twinInstances: document.body.dataset.twinInstances,
  twinBindings: document.body.dataset.twinBindings,
  twinEvents: document.body.dataset.twinEvents,
  twinLastEvent: document.body.dataset.twinLastEvent,
  toast: document.getElementById('toast')?.textContent || '',
  toastShow: document.getElementById('toast')?.classList.contains('show'),
}));
check('Runtime 加载 twin-demo', ds.sceneId === 'twin-demo', ds.sceneId);
check('孪生体统计 1 类型 / 1 实例 / 2 绑定', ds.twinTypes === '1' && ds.twinInstances === '1' && ds.twinBindings === '2',
  `${ds.twinTypes}/${ds.twinInstances}/${ds.twinBindings}`);
check('孪生体超温事件触发（上升沿）', Number(ds.twinEvents) >= 1, ds.twinEvents);
check('超温 toast 可见且文案含阈值', ds.toastShow && ds.toast.includes('孪生体') && ds.toast.includes('52'),
  ds.toast.slice(0, 100));
let lastEvent = {};
try { lastEvent = JSON.parse(ds.twinLastEvent || '{}'); } catch { /* ignore */ }
check('事件数据 {instance,event,value}',
  lastEvent.instanceId === 'pump-01' && lastEvent.eventId === 'overheat' && Number(lastEvent.value) > 52,
  JSON.stringify(lastEvent).slice(0, 160));

const values = await rt.evaluate(() => window.__DT_RUNTIME__.twinEngine?.valuesSnapshot());
const pv = values && values['pump-01'] || {};
check('业务属性 efficiencyGrade ∈ {A,B,C}', ['A', 'B', 'C'].includes(pv.efficiencyGrade), String(pv.efficiencyGrade));
check('业务属性 loadPercent 0~130', Number.isFinite(pv.loadPercent) && pv.loadPercent >= 0 && pv.loadPercent <= 130,
  String(pv.loadPercent));
check('业务属性 healthIndex 0~100', Number.isFinite(pv.healthIndex) && pv.healthIndex >= 0 && pv.healthIndex <= 100,
  String(pv.healthIndex));
check('常数覆盖 model=CP-200B', pv.model === 'CP-200B', String(pv.model));

const ui = await rt.evaluate(() => ({
  metrics: [...document.querySelectorAll('.dt-ui-metric-value')].map((el) => el.textContent.trim()),
  labels: window.__DT_RUNTIME__.labels.map((l) => ({ title: l.overlay?.title || '', line: l.lastLine || '' })),
  flywheel: (() => {
    const m = window.__DT_RUNTIME__.scene.getTransformNodeByName('pump01.flywheel') ||
      window.__DT_RUNTIME__.scene.getMeshByName('pump01.flywheel');
    return m ? m.rotation.y : null;
  })(),
}));
check('2D 指标卡展示业务属性（A/B/C、负载、健康）',
  ui.metrics.length >= 3 && ui.metrics[0] === pv.efficiencyGrade && ui.metrics.length >= 3,
  JSON.stringify(ui.metrics));
const pumpLabel = ui.labels.find((l) => l.title.includes('循环泵')) || {};
check('3D label 展示效率分级', pumpLabel.line.includes(pv.efficiencyGrade || '__'), pumpLabel.line);
await sleep(1300);
const flywheel2 = await rt.evaluate(() => {
  const m = window.__DT_RUNTIME__.scene.getTransformNodeByName('pump01.flywheel') ||
    window.__DT_RUNTIME__.scene.getMeshByName('pump01.flywheel');
  return m ? m.rotation.y : null;
});
check('twin:// 绑定驱动飞轮旋转', ui.flywheel !== null && flywheel2 !== null && Math.abs(flywheel2 - ui.flywheel) > 0.01,
  `${ui.flywheel} → ${flywheel2}`);

const inspector = await rt.evaluate(async () => {
  window.__DT_RUNTIME__.select('Pump-01');
  await new Promise((r) => setTimeout(r, 300));
  return {
    shown: document.getElementById('inspector')?.classList.contains('show'),
    text: document.getElementById('inspValues')?.textContent || '',
  };
});
check('实体 Inspector 展示派生属性', inspector.shown && inspector.text.includes('efficiencyGrade') &&
  inspector.text.includes('loadPercent'), inspector.text.replace(/\s+/g, ' ').slice(0, 120));

await rt.screenshot({ path: path.join(OUT, 'p3m1-runtime-twin.png') });
flushRt();

// ==================== 3) 既有 factory 场景回归 ====================
console.log('\n--- Runtime：factory 回归（bundle 已加载但不激活） ---');
const base = await browser.newPage();
const flushBase = watch(base, 'Runtime factory');
await base.goto(`${RUNTIME}/?demo=1&scene=/scenes/factory.scene.json`, { waitUntil: 'networkidle2', timeout: 90000 });
await base.waitForFunction(() => document.body.dataset.sceneReady === '1', { timeout: 45000 });
await sleep(4000);
const reg = await base.evaluate(() => ({
  sceneId: document.body.dataset.sceneId,
  twinTypes: document.body.dataset.twinTypes,
  twinBindings: document.body.dataset.twinBindings,
  twinEvents: document.body.dataset.twinEvents,
  twinToast: (document.getElementById('toast')?.textContent || '').includes('孪生体'),
  labels: window.__DT_RUNTIME__.labels.map((l) => ({ title: l.overlay?.title || '', line: l.lastLine || '' })),
}));
check('factory 场景保持 id 与既有行为', reg.sceneId === 'factory-mvp' && reg.twinBindings === '0', `${reg.sceneId}/${reg.twinBindings}`);
check('factory 不触发孪生体事件/提示', reg.twinEvents === '0' && !reg.twinToast, `events=${reg.twinEvents}`);
const factoryPump = reg.labels.find((l) => l.title.includes('2# 循环泵')) || {};
check('factory 标签行保持原 3 项（未混入业务属性）',
  factoryPump.line && factoryPump.line.split(' · ').length === 3, factoryPump.line);
flushBase();

// ==================== 4) 产物归档 ====================
for (const [src, name] of [
  [REPO_ROOT + '/data/twins/types/centrifugal-pump.json', 'p3m1-twin-type.json'],
  [REPO_ROOT + '/data/twins/instances/pump-01.json', 'p3m1-twin-instance.json'],
  [REPO_ROOT + '/viewer/public/twins/twins.json', 'p3m1-twins-bundle.json'],
]) {
  try { fs.copyFileSync(src, path.join(OUT, name)); } catch (e) { console.warn('归档失败', src, e.message); }
}

await browser.close();
console.log(`\n===== P3-M1 验证：${total - failures.length}/${total} 通过 =====`);
if (failures.length) {
  console.error('失败项：');
  for (const f of failures) console.error(' - ' + f);
  process.exit(1);
}
