// P2-M1 验证：2D 自由画布（组件库 → 拖入 → 绑定 → 保存 → Runtime 实时渲染 + 3D 回归）。
// 前置：Studio dev 5190、Viewer 预览 5180 均在运行（npm run studio / services.ps1 start）。
// 用法：node tools/verify/verify-studio-2d.mjs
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
const SCENE_FILE = 'studio-2d-e2e.scene.json';
const PUB = `${REPO_ROOT}/viewer/public/scenes/${SCENE_FILE}`;
const DIST = `${REPO_ROOT}/viewer/dist/scenes/${SCENE_FILE}`;
fs.mkdirSync(OUT, { recursive: true });

// 权限管理 v1：登录 Studio（宿主 fetch 自动带会话；浏览器注入 Cookie）
const AUTH = await setupStudioAuth();

const failures = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  · ' + detail : ''}`);
  if (!ok) failures.push(name + (detail ? ': ' + detail : ''));
};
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

// ======== 1) Studio：拖入组件 + 绑定 + 保存 ========
const page = await browser.newPage();
const studioErrors = [];
page.on('pageerror', (e) => studioErrors.push(String(e).slice(0, 300)));
page.on('console', (m) => { if (m.type() === 'error') studioErrors.push(m.text().slice(0, 300)); });

await page.goto(STUDIO + '/', { waitUntil: 'networkidle2', timeout: 60000 });
await page.waitForFunction(() => document.body.dataset.studioReady === '1', { timeout: 30000 });
await page.evaluate(() => window.__DT_STUDIO__.switchView('2d'));
await sleep(600);
check('Studio 2D 模式切换', await page.evaluate(() => document.body.dataset.viewMode === '2d'));

// 基线隔离：factory.scene.json 可能已含示例 2D 组件（人工/历史保存），
// 本用例验证「从组件库创建 → 绑定 → 保存」，先清空画布组件避免数量与拖拽目标受污染。
await page.evaluate(() => {
  const S = window.__DT_STUDIO__;
  if (Array.isArray(S.state.scene?.ui?.components)) S.state.scene.ui.components = [];
  S.state.selectedComponentIds = [];
  S.state.tab = 'canvas2d';
});
await sleep(400);

// 1.1 组件库拖拽（HTML5 DnD）添加折线图
const dropOk = await page.evaluate(() => {
  const lib = document.querySelector('.library-item[data-type="echarts.line"]');
  const vp = document.querySelector('.canvas2d-viewport');
  if (!lib || !vp) return false;
  const r = vp.getBoundingClientRect();
  const dt = new DataTransfer();
  dt.setData('application/x-dt-component', 'echarts.line');
  lib.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
  const at = { clientX: r.x + r.width * 0.45, clientY: r.y + r.height * 0.4 };
  vp.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, ...at, dataTransfer: dt }));
  vp.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, ...at, dataTransfer: dt }));
  return true;
});
await sleep(600);
const comps1 = await page.evaluate(() => window.__DT_STUDIO__.components().map((c) => ({ id: c.id, type: c.type, x: c.x, y: c.y, w: c.w, h: c.h })));
check('拖拽组件库创建折线图', dropOk && comps1.some((c) => c.type === 'echarts.line'), JSON.stringify(comps1));

// 1.2 点击组件库添加数字指标卡
await page.click('.library-item[data-type="metric"]');
await sleep(500);
const comps2 = await page.evaluate(() => window.__DT_STUDIO__.components().map((c) => ({ id: c.id, type: c.type, x: c.x, y: c.y })));
check('点击组件库添加指标卡', comps2.some((c) => c.type === 'metric'), JSON.stringify(comps2.map((c) => c.id)));

// 1.3 绑定遥测：折线 → Tank-01.level（在「组件」属性面板中修改数据绑定）
const lineId = comps2.find((c) => c.type === 'echarts.line')?.id;
const metricId = comps2.find((c) => c.type === 'metric')?.id;
const bindOk = await page.evaluate((id) => {
  const s = window.__DT_STUDIO__;
  const comp = s.state.scene.ui.components.find((c) => c.id === id);
  if (!comp) return false;
  comp.bindings = [{ entity: 'Tank-01', key: 'level', label: '', unit: '%', color: '#7ee787' }];
  s.selectComponents([id]);
  return true;
}, lineId);
await sleep(400);
const bindingRowText = await page.evaluate(() => document.querySelector('.right-panel')?.innerText || '');
check('绑定 Tank-01.level', bindOk && bindingRowText.includes('Tank-01') && bindingRowText.includes('level'));

// 1.4 拖拽移动 + 缩放 + 旋转（moveable 几何回写）
const before = await page.evaluate((id) => {
  const c = window.__DT_STUDIO__.state.scene.ui.components.find((x) => x.id === id);
  return { x: c.x, y: c.y, w: c.w, h: c.h, r: c.rotation || 0 };
}, lineId);
const itemRect = await page.evaluate((id) => {
  const r = document.querySelector(`[data-comp-id="${id}"]`).getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height };
}, lineId);
await page.mouse.move(itemRect.x, itemRect.y);
await page.mouse.down();
for (let i = 1; i <= 8; i++) {
  await page.mouse.move(itemRect.x + (80 * i) / 8, itemRect.y + (40 * i) / 8);
  await sleep(20);
}
await page.mouse.up();
await sleep(400);
const afterDrag = await page.evaluate((id) => {
  const c = window.__DT_STUDIO__.state.scene.ui.components.find((x) => x.id === id);
  return { x: c.x, y: c.y };
}, lineId);
const scale = await page.evaluate(() => {
  const m = /scale\(([\d.]+)\)/.exec(document.querySelector('.canvas2d-page').style.transform);
  return m ? Number(m[1]) : 1;
});
check(
  '拖拽回写设计坐标',
  Math.abs(afterDrag.x - before.x - 80 / scale) < 6 && Math.abs(afterDrag.y - before.y - 40 / scale) < 6,
  `dx=${afterDrag.x - before.x} dy=${afterDrag.y - before.y} scale=${scale}`
);
await page.screenshot({ path: path.join(OUT, 'p2m1-studio-2d.png') });

// 1.5 成组 + 组选中 + 组拖动（两个组件一起位移）
await page.evaluate((ids) => window.__DT_STUDIO__.selectComponents(ids), [lineId, metricId]);
await page.click('.tabs-mini button:nth-child(2)'); // 图层
await sleep(300);
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('.layer-actions button, .multi-box button, .panel-body button')].find((b) => b.textContent.trim() === '成组');
  btn?.click();
});
await sleep(400);
const groupInfo = await page.evaluate(() => window.__DT_STUDIO__.components().map((c) => c.groupId || null));
check('多选成组', groupInfo[0] && groupInfo[0] === groupInfo[1], JSON.stringify(groupInfo));

await page.evaluate(() => window.__DT_STUDIO__.selectComponents([]));
await sleep(200);
const metricRect = await page.evaluate((id) => {
  const r = document.querySelector(`[data-comp-id="${id}"]`).getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}, metricId);
await page.mouse.click(metricRect.x, metricRect.y); // 点击组内组件 → 组展开选中
await sleep(300);
const groupSel = await page.evaluate(() => window.__DT_STUDIO__.state.selectedComponentIds.slice());
check('点击组内成员整组选中', groupSel.length === 2, JSON.stringify(groupSel));

const g0 = await page.evaluate(() => window.__DT_STUDIO__.components().map((c) => ({ id: c.id, x: c.x, y: c.y })));
await page.mouse.move(metricRect.x, metricRect.y);
await page.mouse.down();
for (let i = 1; i <= 6; i++) {
  await page.mouse.move(metricRect.x + (60 * i) / 6, metricRect.y);
  await sleep(20);
}
await page.mouse.up();
await sleep(400);
const g1 = await page.evaluate(() => window.__DT_STUDIO__.components().map((c) => ({ id: c.id, x: c.x, y: c.y })));
const bothMoved = g0.every((c, i) => g1[i].x - c.x > 50);
check('组拖拽两组件同步位移', bothMoved, JSON.stringify(g1.map((c, i) => ({ id: c.id, dx: c.x - g0[i].x }))));
await page.screenshot({ path: path.join(OUT, 'p2m1-studio-group.png') });

// 1.6 锁定后不可拖动
await page.evaluate(() => {
  for (const c of window.__DT_STUDIO__.state.scene.ui.components) c.locked = true;
});
await sleep(300);
const lockRect = await page.evaluate((id) => {
  const r = document.querySelector(`[data-comp-id="${id}"]`).getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}, metricId);
const l0 = await page.evaluate(() => window.__DT_STUDIO__.components().map((c) => ({ id: c.id, x: c.x, y: c.y })));
await page.mouse.move(lockRect.x, lockRect.y);
await page.mouse.down();
for (let i = 1; i <= 5; i++) {
  await page.mouse.move(lockRect.x + (50 * i) / 5, lockRect.y);
  await sleep(20);
}
await page.mouse.up();
await sleep(300);
const l1 = await page.evaluate(() => window.__DT_STUDIO__.components().map((c) => ({ id: c.id, x: c.x, y: c.y })));
check('锁定组件不可拖动', l0.every((c, i) => c.x === l1[i].x && c.y === l1[i].y));
await page.evaluate(() => {
  for (const c of window.__DT_STUDIO__.state.scene.ui.components) c.locked = false;
});

// 1.7 保存到场景文件（服务端二次校验；写 public + dist）
await page.evaluate((file) => { window.__DT_STUDIO__.state.file = file; }, SCENE_FILE);
const saveRes = await page.evaluate(async () => {
  const s = window.__DT_STUDIO__;
  const ok = await s.saveScene();
  return { ok, dirty: s.state.dirty, errors: s.state.validation.errors, file: s.state.file };
});
check('保存场景', saveRes.ok && String(saveRes.dirty) === 'false' && !saveRes.errors.length, JSON.stringify({ file: saveRes.file, dirty: saveRes.dirty }));
check('写入 public + dist', fs.existsSync(PUB) && fs.existsSync(DIST));
let saved = null;
if (fs.existsSync(PUB)) {
  saved = JSON.parse(fs.readFileSync(PUB, 'utf8'));
  check('保存内容 schema v1.1', Number(saved.version) === 1.1, 'version=' + saved.version);
  check('保存内容含 2 个 2D 组件', (saved.ui?.components || []).length === 2, JSON.stringify((saved.ui?.components || []).map((c) => c.id + ':' + c.type)));
  check('保存内容含 Tank-01.level 绑定', JSON.stringify(saved.ui?.components || []).includes('Tank-01'));
}
await page.screenshot({ path: path.join(OUT, 'p2m1-studio-save.png') });
check('Studio 无 console/page error', studioErrors.length === 0, JSON.stringify(studioErrors.slice(0, 4)));
await page.close();

// ======== 2) Runtime：加载 Studio 保存的场景（?demo=1 实时数据） ========
const rt = await browser.newPage();
const rtErrors = [];
rt.on('pageerror', (e) => rtErrors.push('[overlay] ' + String(e).slice(0, 300)));
rt.on('console', (m) => { if (m.type() === 'error') rtErrors.push('[overlay] ' + m.text().slice(0, 300)); });
await rt.goto(`${RUNTIME}/?demo=1&scene=/scenes/${SCENE_FILE}`, { waitUntil: 'networkidle2', timeout: 60000 });
await rt.waitForFunction(() => document.body.dataset.sceneReady === '1', { timeout: 30000 });
await sleep(4000);
const overlay = await rt.evaluate(() => {
  const rt2 = window.__DT_RUNTIME__;
  const items = [...document.querySelectorAll('.dt-ui-item')];
  return {
    uiMode: document.body.dataset.uiMode,
    uiComponents: Number(document.body.dataset.uiComponents),
    items: items.length,
    chartCanvases: document.querySelectorAll('.dt-ui-item canvas').length,
    text: items.map((i) => i.innerText.replace(/\s+/g, ' ').trim()).join(' | '),
    latest: [...(rt2?.uiLayer?.store.latest.entries() || [])].map(([k, v]) => [k, Math.round(v * 10) / 10]),
  };
});
check('Runtime overlay 模式', overlay.uiMode === 'overlay' && overlay.items === 2, JSON.stringify({ mode: overlay.uiMode, items: overlay.items }));
check('Runtime 折线图 canvas 渲染', overlay.chartCanvases >= 1);
const latestMap = Object.fromEntries(overlay.latest);
const tankVal = Object.entries(latestMap).find(([k]) => k.includes('tank-01|level'))?.[1];
const rpmVal = Object.entries(latestMap).find(([k]) => k.includes('motor-01|rpm'))?.[1];
check('Runtime 实时遥测（Tank-01.level / Motor-01.rpm）', Number.isFinite(tankVal) && Number.isFinite(rpmVal), JSON.stringify({ tankVal, rpmVal }));
check('Runtime 指标卡显示数值', /\d/.test(overlay.text), overlay.text.slice(0, 80));
await rt.screenshot({ path: path.join(OUT, 'p2m1-runtime-overlay.png') });

// ======== 3) Runtime：纯 2D 大屏（screen 模式示例场景） ========
const sc = await browser.newPage();
const scErrors = [];
sc.on('pageerror', (e) => scErrors.push('[screen] ' + String(e).slice(0, 300)));
sc.on('console', (m) => { if (m.type() === 'error') scErrors.push('[screen] ' + m.text().slice(0, 300)); });
await sc.goto(`${RUNTIME}/?demo=1&scene=/scenes/screen-2d-demo.scene.json`, { waitUntil: 'networkidle2', timeout: 60000 });
await sc.waitForFunction(() => document.body.dataset.sceneReady === '1', { timeout: 30000 });
await sleep(4000);
const screen = await sc.evaluate(() => ({
  uiMode: document.body.dataset.uiMode,
  bodyClass: document.body.className,
  items: document.querySelectorAll('.dt-ui-item').length,
  text: [...document.querySelectorAll('.dt-ui-item')].slice(0, 4).map((i) => i.innerText.replace(/\s+/g, ' ').trim()),
}));
check('纯 2D 大屏（screen）', screen.uiMode === 'screen' && screen.bodyClass.includes('ui-screen') && screen.items === 8, JSON.stringify({ mode: screen.uiMode, items: screen.items }));
check('大屏组件显示实时数值', screen.text.some((t) => /\d+\s*(rpm|%|°C)/.test(t)), JSON.stringify(screen.text.slice(0, 2)));
await sc.screenshot({ path: path.join(OUT, 'p2m1-runtime-screen.png') });

// ======== 4) 3D 回归：factory 场景 demo 数据驱动转轴旋转 ========
const d = await browser.newPage();
const dErrors = [];
d.on('pageerror', (e) => dErrors.push('[3d] ' + String(e).slice(0, 300)));
d.on('console', (m) => { if (m.type() === 'error') dErrors.push('[3d] ' + m.text().slice(0, 300)); });
await d.goto(`${RUNTIME}/?demo=1`, { waitUntil: 'networkidle2', timeout: 60000 });
await d.waitForFunction(() => document.body.dataset.sceneReady === '1', { timeout: 30000 });
await sleep(2500);
const spin0 = await d.evaluate(() => {
  const rt2 = window.__DT_RUNTIME__;
  const n = rt2.scene.getTransformNodeByName('motor01.shaft') || rt2.scene.getMeshByName('motor01.shaft');
  return n.rotation.y;
});
await sleep(1500);
const spin1 = await d.evaluate(() => {
  const rt2 = window.__DT_RUNTIME__;
  const n = rt2.scene.getTransformNodeByName('motor01.shaft') || rt2.scene.getMeshByName('motor01.shaft');
  return n.rotation.y;
});
check('3D 回归：转轴持续旋转', Math.abs(spin1 - spin0) > 0.1, `dY=${(spin1 - spin0).toFixed(3)}`);

check('Runtime console 错误（overlay）', rtErrors.length === 0, JSON.stringify(rtErrors.slice(0, 4)));
check('Runtime console 错误（screen）', scErrors.length === 0, JSON.stringify(scErrors.slice(0, 4)));
check('Runtime console 错误（3D）', dErrors.length === 0, JSON.stringify(dErrors.slice(0, 4)));

await browser.close();

console.log('\n==== ' + (failures.length ? `FAILED (${failures.length})` : 'PASS') + ' ====');
if (failures.length) {
  for (const f of failures) console.log(' -', f);
  process.exit(1);
}
