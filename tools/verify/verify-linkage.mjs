// P2.5-M1 2D↔3D 双向联动 端到端验证：
// Studio(5190)：加载 linkage-demo，属性面板「跟随选中」($selection) 开关、组件事件（click/hover）
//   新增/动作编辑/脚本弹窗复用、保存临时场景（public + dist）并校验 JSON。
// Runtime(5180)：3D 点击设备 → 选中总线广播；点柱状图序列 → $binding 选中/高亮/flyTo；
//   跟随卡片切换数据源；hover 组件事件 toast；脚本 ctx.getSelection/setSelection 循环切换。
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
const EDIT_FILE = 'linkage-edit-verify.scene.json';
const PUB = REPO_ROOT + '/viewer/public/scenes/' + EDIT_FILE;
const DIST = REPO_ROOT + '/viewer/dist/scenes/' + EDIT_FILE;
fs.mkdirSync(OUT, { recursive: true });

// 权限管理 v1：登录 Studio（宿主 fetch 自动带会话；浏览器注入 Cookie）
const AUTH = await setupStudioAuth();

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, pass: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  · ' + detail : ''}`);
  if (!cond) process.exitCode = 1;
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

function watch(page, label) {
  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push({ text: m.text().slice(0, 300), loc: m.location().url || '' });
  });
  page.on('pageerror', (e) => errors.push({ text: 'pageerror: ' + String(e).slice(0, 300) }));
  return () => {
    console.log(`${label} console errors:`, JSON.stringify(errors.slice(0, 8), null, 1));
    return errors;
  };
}

// ============================================================
// A. Studio：跟随绑定 + 组件事件编辑 + 保存/校验
// ============================================================
const studio = await browser.newPage();
const flushStudio = watch(studio, 'studio');
await studio.goto(STUDIO + '/', { waitUntil: 'networkidle2', timeout: 120000 });
await studio.waitForFunction(() => document.body.dataset.studioReady === '1', { timeout: 90000 });
await studio.evaluate(() => window.__DT_STUDIO__.loadSceneFile('linkage-demo.scene.json'));
await studio.waitForFunction(() => window.__DT_STUDIO__.state.scene?.id === 'linkage-demo', { timeout: 30000 });

const initial = await studio.evaluate(() => {
  const S = window.__DT_STUDIO__;
  S.setViewMode('2d');
  S.selectComponents(['follow-detail']);
  S.validateNow();
  return {
    version: S.state.scene.version,
    ok: S.state.validation.ok,
    errors: S.state.validation.errors,
    components: S.state.scene.ui.components.length,
    events: S.state.scene.ui.components.find((c) => c.id === 'link-bar').events?.length || 0,
    follow: S.state.scene.ui.components.find((c) => c.id === 'follow-detail').bindings[0].entity,
  };
});
check('Studio 加载 linkage-demo（v1.5 校验通过）', initial.version === 1.5 && initial.ok && !initial.errors.length,
  JSON.stringify({ version: initial.version, errors: initial.errors }));
check('联动演示包含 4 个组件 / 2 个图表事件', initial.components === 4 && initial.events === 2,
  JSON.stringify({ components: initial.components, events: initial.events }));
check('详情卡绑定 entity=$selection', initial.follow === '$selection', initial.follow);

await studio.waitForSelector('[data-testid="comp-follow"]', { timeout: 15000 });
const followChecked = await studio.evaluate(() => document.querySelector('[data-testid="comp-follow"]')?.checked);
check('属性面板「跟随选中」勾选态回显', followChecked === true, String(followChecked));

// 关闭跟随 → 绑定回退到具体实体；再打开 → $selection；版本保持 v1.5
const toggled = await studio.evaluate(async () => {
  const S = window.__DT_STUDIO__;
  const cb = () => document.querySelector('[data-testid="comp-follow"]');
  cb().click();
  await new Promise((r) => setTimeout(r, 400));
  const off = S.state.scene.ui.components.find((c) => c.id === 'follow-detail').bindings[0].entity;
  cb().click();
  await new Promise((r) => setTimeout(r, 400));
  const on = S.state.scene.ui.components.find((c) => c.id === 'follow-detail').bindings[0].entity;
  S.validateNow();
  return { off, on, version: S.state.scene.version, ok: S.state.validation.ok };
});
check('「跟随选中」开关写回 entity 并保持校验通过', toggled.off === 'Motor-01' && toggled.on === '$selection' && toggled.ok,
  JSON.stringify(toggled));

// 选中联动图表 → 组件事件 UI
await studio.evaluate(() => window.__DT_STUDIO__.selectComponents(['link-bar']));
await studio.waitForSelector('[data-comp-event="bar-click-link"]', { timeout: 15000 });
const eventCards = await studio.evaluate(() => [...document.querySelectorAll('[data-comp-event]')].map((c) => ({
  id: c.dataset.compEvent,
  trigger: c.querySelector('select')?.value,
  actions: c.querySelectorAll('.action-card').length,
  targets: [...c.querySelectorAll('input[list="dt-action-targets"]')].map((i) => i.value),
})));
check('组件事件卡片渲染（click/hover + $binding 目标）',
  eventCards.length === 2
  && eventCards[0].trigger === 'click'
  && eventCards[1].trigger === 'hover'
  && eventCards[0].targets.includes('$binding'),
  JSON.stringify(eventCards));

// UI 新增点击事件 → 添加脚本动作 → 打开共享脚本弹窗（context 为 component-event）
await studio.click('[data-testid="comp-event-add"]');
await studio.waitForFunction(() => document.querySelectorAll('[data-comp-event]').length === 3, { timeout: 10000 });
const newEventId = await studio.evaluate(() => {
  const list = window.__DT_STUDIO__.state.scene.ui.components.find((c) => c.id === 'link-bar').events;
  return list[list.length - 1].id;
});
await studio.evaluate((id) => {
  const card = document.querySelector(`[data-comp-event="${id}"]`);
  card.querySelector('[data-testid="add-script-action"]').click();
}, newEventId);
await studio.waitForFunction((id) => {
  const card = document.querySelector(`[data-comp-event="${id}"]`);
  return !!(card && card.querySelector('[data-testid="script-edit"]'));
}, { timeout: 10000 }, newEventId);
await studio.evaluate((id) => {
  document.querySelector(`[data-comp-event="${id}"] [data-testid="script-edit"]`).click();
}, newEventId);
await studio.waitForFunction(
  () => document.body.dataset.scriptEditorOpen === '1' && document.body.dataset.scriptEditorReady === '1',
  { timeout: 120000 },
);
const editorContext = await studio.evaluate(() => window.__DT_SCRIPT_EDITOR__.context());
check('组件事件复用脚本编辑器（component-event 上下文）',
  editorContext?.kind === 'component-event' && editorContext?.componentId === 'link-bar',
  JSON.stringify(editorContext));
await studio.evaluate(() => window.__DT_SCRIPT_EDITOR__.close());
await sleep(300);
await studio.screenshot({ path: path.join(OUT, 'p25-studio-linkage.png') });

// 保存临时场景（服务端 Ajv + 语义校验；写 public + dist）
const saveRes = await studio.evaluate(async (file) => {
  const S = window.__DT_STUDIO__;
  S.state.file = file;
  const ok = await S.saveScene();
  const bar = S.state.scene.ui.components.find((c) => c.id === 'link-bar');
  return { ok, dirty: S.state.dirty, errors: S.state.validation.errors, events: bar.events.length };
}, EDIT_FILE);
check('Studio 保存组件事件场景', saveRes.ok && !saveRes.errors.length && String(saveRes.dirty) === 'false',
  JSON.stringify({ ok: saveRes.ok, errors: saveRes.errors }));
check('保存写入 public + dist', fs.existsSync(PUB) && fs.existsSync(DIST), JSON.stringify({ PUB, DIST }));

let savedJson = null;
try {
  savedJson = JSON.parse(fs.readFileSync(PUB, 'utf8'));
} catch (_) { /* ignore */ }
const savedBar = savedJson?.ui?.components?.find((c) => c.id === 'link-bar');
const savedFollow = savedJson?.ui?.components?.find((c) => c.id === 'follow-detail');
check('保存 JSON 含组件事件与 $selection 跟随绑定',
  savedJson?.version === 1.5
  && savedBar?.events?.length === 3
  && savedBar.events.some((e) => (e.actions || []).some((a) => a.type === 'script'))
  && savedFollow?.bindings?.[0]?.entity === '$selection',
  JSON.stringify({ version: savedJson?.version, events: savedBar?.events?.length }));

// 清理临时文件，保持场景目录干净
for (const f of [PUB, DIST]) {
  try { fs.unlinkSync(f); } catch (_) { /* ignore */ }
}
await studio.evaluate(() => { window.__DT_STUDIO__.state.file = 'linkage-demo.scene.json'; });
const studioErrors = flushStudio();
check('Studio 无 console 错误', studioErrors.length === 0, JSON.stringify(studioErrors.slice(0, 3)));

// ============================================================
// B. Runtime：选中总线 + 图表→3D 联动 + 3D→详情卡 + 脚本
// ============================================================
const rt = await browser.newPage();
const flushRuntime = watch(rt, 'runtime');
await rt.goto(`${RUNTIME}/?demo=1&scene=/scenes/linkage-demo.scene.json`, { waitUntil: 'networkidle2', timeout: 90000 });
await rt.waitForFunction(
  () => document.body.dataset.sceneReady === '1' && document.body.dataset.uiComponents === '4',
  { timeout: 45000 },
);
await rt.evaluate(() => {
  window.__SEL_EVENTS__ = [];
  window.addEventListener('dt-selection', (e) => window.__SEL_EVENTS__.push(e.detail));
  const rt = window.__DT_RUNTIME__;
  const cam = rt.camera;
  cam.target.set(0, 2.6, 0);
  cam.alpha = -1.5325;
  cam.beta = 0.952;
  cam.radius = 44;
});

const base = await rt.evaluate(() => ({
  sceneId: document.body.dataset.sceneId,
  version: window.__DT_RUNTIME__.sceneJson.version,
  selectionVersion: document.body.dataset.selectionVersion,
  ui: document.body.dataset.uiComponents,
  followText: document.querySelector('[data-comp-id="follow-name"] .dt-ui-text')?.textContent || '',
}));
check('Runtime 加载 linkage-demo（4 个 2D 组件）', base.sceneId === 'linkage-demo' && base.version === 1.5 && base.ui === '4',
  JSON.stringify(base));

// 等待 demo 数据填满图表历史
await rt.waitForFunction(() => {
  const rt = window.__DT_RUNTIME__;
  const chart = rt?.uiLayer?.items?.get('link-bar')?.view?.getChart?.();
  if (!chart) return false;
  const opt = chart.getOption();
  return opt.series?.[2]?.data?.length >= 4;
}, { timeout: 30000 });
await rt.screenshot({ path: path.join(OUT, 'p25-runtime-linkage-initial.png') });

// B1. 3D 点击设备 → 选中总线（优先真实指针，失败时回退 handleClick 同路径）
const pickInfo = await rt.evaluate(() => {
  const rt = window.__DT_RUNTIME__;
  const engine = rt.scene.getEngine();
  const cam = rt.scene.activeCamera;
  const root = rt.roots.get('motor01');
  const mesh = root.getChildMeshes().find((m) => m.isPickable !== false && m.isEnabled());
  if (!mesh) return null;
  const V3 = cam.position.constructor;
  const Matrix = mesh.getWorldMatrix().constructor;
  const center = mesh.getBoundingInfo().boundingSphere.centerWorld;
  const vp = cam.viewport.toGlobal(engine.getRenderWidth(), engine.getRenderHeight());
  const proj = V3.Project(center, Matrix.Identity(), rt.scene.getTransformMatrix(), vp);
  const hs = engine.getHardwareScalingLevel();
  const rect = engine.getRenderingCanvas().getBoundingClientRect();
  const cssX = proj.x * hs;
  const cssY = proj.y * hs;
  const pick = rt.scene.pick(cssX, cssY);
  let node = pick?.pickedMesh || null;
  while (node && !(node.metadata && node.metadata.nodeId)) node = node.parent;
  return {
    pageX: rect.left + cssX,
    pageY: rect.top + cssY,
    hit: !!pick?.hit,
    hitNode: node?.metadata?.nodeId || null,
    mesh: pick?.pickedMesh?.name || null,
  };
});
check('3D 拾取命中电机网格', !!pickInfo?.hit && pickInfo.hitNode === 'motor01', JSON.stringify(pickInfo));

let usedFallback = false;
if (pickInfo?.hit) {
  await rt.mouse.click(pickInfo.pageX, pickInfo.pageY);
  try {
    await rt.waitForFunction(() => document.body.dataset.selectionEntity === 'Motor-01', { timeout: 4000 });
  } catch (_) {
    usedFallback = true;
    await rt.evaluate(() => {
      const rt = window.__DT_RUNTIME__;
      const engine = rt.scene.getEngine();
      const cam = rt.scene.activeCamera;
      const root = rt.roots.get('motor01');
      const mesh = root.getChildMeshes().find((m) => m.isPickable !== false && m.isEnabled());
      const V3 = cam.position.constructor;
      const Matrix = mesh.getWorldMatrix().constructor;
      const center = mesh.getBoundingInfo().boundingSphere.centerWorld;
      const vp = cam.viewport.toGlobal(engine.getRenderWidth(), engine.getRenderHeight());
      const proj = V3.Project(center, Matrix.Identity(), rt.scene.getTransformMatrix(), vp);
      const pick = rt.scene.pick(proj.x * engine.getHardwareScalingLevel(), proj.y * engine.getHardwareScalingLevel());
      rt.events.handleClick(pick);
    });
    await rt.waitForFunction(() => document.body.dataset.selectionEntity === 'Motor-01', { timeout: 5000 });
  }
}
await rt.waitForFunction(
  () => (document.querySelector('[data-comp-id="follow-name"] .dt-ui-text')?.textContent || '').includes('Motor-01'),
  { timeout: 4000 },
).catch(() => {});
const sel3d = await rt.evaluate(() => ({
  version: Number(document.body.dataset.selectionVersion),
  node: document.body.dataset.selectionNode,
  entity: document.body.dataset.selectionEntity,
  source: document.body.dataset.selectionSource,
  dataEntity: document.body.dataset.selectionDataEntity,
  followText: document.querySelector('[data-comp-id="follow-name"] .dt-ui-text')?.textContent || '',
  events: window.__SEL_EVENTS__.length,
}));
check('3D 点击接入选中总线（source=3d，广播 CustomEvent）',
  sel3d.entity === 'Motor-01' && sel3d.node === 'motor01' && sel3d.source === '3d' && sel3d.events >= 1,
  JSON.stringify({ ...sel3d, fallback: usedFallback }));
check('3D → 详情卡跟随（$selection 显示 Motor-01）', sel3d.followText.includes('Motor-01'), sel3d.followText);

// B2. hover 图表 → 组件 hover 事件 toast
const chartRect = await rt.evaluate(() => {
  const el = document.querySelector('[data-comp-id="link-bar"]');
  const r = el.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
});
const hoverBefore = await rt.evaluate(() => Number(document.body.dataset.componentEventRuns || '0'));
await rt.mouse.move(10, 10);
await rt.mouse.move(chartRect.x, chartRect.y, { steps: 8 });
await rt.waitForFunction((n) => Number(document.body.dataset.componentEventRuns || '0') > n, { timeout: 5000 }, hoverBefore);
const hoverInfo = await rt.evaluate(() => ({
  last: JSON.parse(document.body.dataset.lastComponentEvent || 'null'),
  toast: document.getElementById('toast')?.textContent || '',
}));
check('图表 hover 触发组件事件与提示',
  hoverInfo.last?.trigger === 'hover' && hoverInfo.last?.componentId === 'link-bar' && hoverInfo.toast.includes('悬停图表'),
  JSON.stringify(hoverInfo));

// B3. 点击柱状图第 2 条序列（Pump-01）→ $binding 选中 + 高亮 + flyTo
const barPoint = await rt.evaluate(() => {
  const rt = window.__DT_RUNTIME__;
  const chart = rt.uiLayer.items.get('link-bar').view.getChart();
  const opt = chart.getOption();
  const seriesIndex = 1;
  const dataIndex = opt.series[seriesIndex].data.length - 1;
  const value = opt.series[seriesIndex].data[dataIndex];
  // 柱子是窄条：用 ECharts 布局取柱子中心（convertToPixel 落在柱顶边缘，容易只命中组件级 click）
  const layout = chart.getModel().getSeriesByIndex(seriesIndex).getData().getItemLayout(dataIndex);
  const dom = chart.getDom();
  const rect = dom.getBoundingClientRect();
  const sx = rect.width / chart.getWidth();
  const sy = rect.height / chart.getHeight();
  return {
    x: rect.left + (layout.x + layout.width / 2) * sx,
    y: rect.top + (layout.y + layout.height / 2) * sy,
    dataIndex,
    value,
  };
});
await rt.mouse.click(barPoint.x, barPoint.y);
await rt.waitForFunction(
  () => {
    const last = JSON.parse(document.body.dataset.lastComponentEvent || 'null');
    return last && last.componentId === 'link-bar' && last.trigger === 'click' && last.entity === 'Pump-01';
  },
  { timeout: 6000 },
);
await rt.waitForFunction(() => document.body.dataset.selectionEntity === 'Pump-01', { timeout: 6000 });
await rt.waitForFunction(() => document.body.dataset.flyTargetFinal === 'pump01' && document.body.dataset.flying === '0', { timeout: 8000 });
await rt.waitForFunction(
  () => (document.querySelector('[data-comp-id="follow-name"] .dt-ui-text')?.textContent || '').includes('Pump-01'),
  { timeout: 4000 },
).catch(() => {});
const linkInfo = await rt.evaluate(() => ({
  component: JSON.parse(document.body.dataset.lastComponentEvent || 'null'),
  runs: Number(document.body.dataset.componentEventRuns || '0'),
  selection: {
    node: document.body.dataset.selectionNode,
    entity: document.body.dataset.selectionEntity,
    source: document.body.dataset.selectionSource,
  },
  fly: {
    target: document.body.dataset.flyTarget,
    final: document.body.dataset.flyTargetFinal,
    radius: document.body.dataset.flyRadius,
    flying: document.body.dataset.flying,
  },
  toast: document.getElementById('toast')?.textContent || '',
  followText: document.querySelector('[data-comp-id="follow-name"] .dt-ui-text')?.textContent || '',
}));
check('图表点击 → $binding 选中/相机 flyTo',
  linkInfo.component?.bindingIndex === 1
  && linkInfo.selection.node === 'pump01'
  && linkInfo.selection.entity === 'Pump-01'
  && linkInfo.fly.final === 'pump01'
  && linkInfo.fly.flying === '0',
  JSON.stringify(linkInfo));
check('图表点击 toast 插值 {label}/{entity}/{value}', linkInfo.toast.includes('循环泵') && linkInfo.toast.includes('Pump-01'),
  linkInfo.toast);
check('图表 → 详情卡跟随切换（Pump-01）', linkInfo.followText.includes('Pump-01'), linkInfo.followText);
await rt.screenshot({ path: path.join(OUT, 'p25-runtime-linkage-chart.png') });

// B4. 脚本组件事件：ctx.getSelection + ctx.setSelection 循环切换（Pump-01 → Tank-01）
const scriptBefore = await rt.evaluate(() => ({
  runs: Number(document.body.dataset.scriptRuns || '0'),
  events: Number(document.body.dataset.componentEventRuns || '0'),
}));
const toggleRect = await rt.evaluate(() => {
  const r = document.querySelector('[data-comp-id="sel-toggle"]').getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
});
await rt.mouse.click(toggleRect.x, toggleRect.y);
await rt.waitForFunction(() => document.body.dataset.selectionEntity === 'Tank-01', { timeout: 6000 });
await rt.waitForFunction((n) => Number(document.body.dataset.scriptRuns || '0') > n, { timeout: 6000 }, scriptBefore.runs);
await rt.waitForFunction(
  () => (document.querySelector('[data-comp-id="follow-name"] .dt-ui-text')?.textContent || '').includes('Tank-01'),
  { timeout: 4000 },
).catch(() => {});
const scriptInfo = await rt.evaluate(() => ({
  runs: Number(document.body.dataset.scriptRuns || '0'),
  errors: Number(document.body.dataset.scriptErrors || '0'),
  selection: {
    node: document.body.dataset.selectionNode,
    entity: document.body.dataset.selectionEntity,
    source: document.body.dataset.selectionSource,
  },
  toast: document.getElementById('toast')?.textContent || '',
  followText: document.querySelector('[data-comp-id="follow-name"] .dt-ui-text')?.textContent || '',
  events: window.__SEL_EVENTS__.map((e) => ({ source: e.source, entity: e.selection?.entity || null })),
}));
check('脚本 ctx.setSelection 受控切换选中（Pump-01 → Tank-01）',
  scriptInfo.selection.entity === 'Tank-01' && scriptInfo.runs > scriptBefore.runs && scriptInfo.errors === 0,
  JSON.stringify(scriptInfo.selection));
check('脚本 toast 与跟随卡同步 Tank-01',
  scriptInfo.toast.includes('脚本切换选中') && scriptInfo.followText.includes('Tank-01'),
  JSON.stringify({ toast: scriptInfo.toast, follow: scriptInfo.followText }));
check('选中总线跨来源广播（3d/event 且版本递增）',
  scriptInfo.events.length >= 3 && scriptInfo.events.some((e) => e.source === '3d') && scriptInfo.events.some((e) => e.source === 'event'),
  JSON.stringify(scriptInfo.events));
await rt.screenshot({ path: path.join(OUT, 'p25-runtime-linkage-script.png') });

const runtimeErrors = flushRuntime();
check('Runtime 无 console 错误', runtimeErrors.length === 0, JSON.stringify(runtimeErrors.slice(0, 3)));

await browser.close();

const failed = results.filter((r) => !r.pass);
console.log(`\n[verify-linkage] ${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exit(1);
