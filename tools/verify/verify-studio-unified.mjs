// v2.6 验证：Studio 同屏编辑（3D+2D）+ 2D 资源库 v1
// 1) 默认 unified：3D 场景与 2D overlay 同屏，场景树同时含 3D/2D，overlay 尺寸与 Runtime 一致
// 2) 真实指针点击 3D（tank01）→ 选中并显示 gizmo；setTransformAxis 移动 → scene 节点更新
// 3) 真实点击 2D 仪表盘 → 选中 2D、清空 3D；2D 层隐藏后点击被遮挡 motor01 → 选中 3D
// 4) 真实拖拽 2D 仪表盘（moveable）→ 几何写回；3D 层隐藏/恢复
// 5) 保存 studio-unified-e2e.scene.json（public+dist）→ Runtime 回读：节点位置/组件位置一致
// 6) 资源库：搜索、拖入图表预设与工业图标、上传 SVG、静态安全头、恶意 SVG 拒绝、刷新后仍在上传
// 7) 清理临时场景与上传资产（保留截图）
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setupStudioAuth, setBrowserCookie } from './lib/studio-auth.mjs';

// Chrome 可执行文件：CI 或非默认安装路径可用 CHROME_PATH 覆盖
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

// 仓库根目录（由脚本自身位置推导，兼容 Windows / Linux CI）
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const STUDIO = process.env.STUDIO_URL || 'http://127.0.0.1:5190';
const RUNTIME = process.env.RUNTIME_URL || 'http://127.0.0.1:5180';
const PROJECT = REPO_ROOT;
const OUT = path.resolve(process.env.OUT_DIR || path.join(PROJECT, 'logs'));
const SCENE_FILE = 'studio-unified-e2e.scene.json';
const UPLOAD_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'unified-sample.svg');
fs.mkdirSync(OUT, { recursive: true });

// 权限管理 v1：登录 Studio（宿主 fetch 自动带会话；浏览器注入 Cookie）
const AUTH = await setupStudioAuth();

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

function watch(page) {
  const errors = [];
  page.on('console', (m) => {
    // 恶意 SVG 上传测试的 400 不产生 console.error；忽略其他预期噪声
    if (m.type() === 'error') errors.push(m.text().slice(0, 400));
  });
  page.on('pageerror', (e) => errors.push('pageerror: ' + String(e).slice(0, 400)));
  return () => errors;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const round = (n) => Math.round(n * 100) / 100;

const page = await browser.newPage();
const studioErrors = watch(page);
await page.goto(STUDIO + '/', { waitUntil: 'networkidle2', timeout: 90000 });
await page.waitForFunction(() => document.body.dataset.studioReady === '1', { timeout: 90000 });
await page.waitForSelector('[data-testid="scene-overlay"]', { timeout: 15000 });
await sleep(1200);

// ---------- 1) 默认同屏 ----------
const initial = await page.evaluate(() => {
  const s = window.__DT_STUDIO__;
  const pageEl = document.querySelector('.scene-overlay-page');
  const rect = pageEl.getBoundingClientRect();
  const canvas = s.state.scene.ui.canvas;
  return {
    viewMode: s.state.viewMode,
    show2dLayer: s.state.show2dLayer,
    show3dLayer: s.state.show3dLayer,
    nodes: s.state.scene.nodes.length,
    comps: s.state.scene.ui.components.length,
    tree3d: document.querySelectorAll('.tree-item[data-node-id]').length,
    tree2d: document.querySelectorAll('.tree-item-2d[data-comp-id]').length,
    overlayItems: document.querySelectorAll('.scene-overlay-item').length,
    overlayPage: { w: Math.round(rect.width), h: Math.round(rect.height) },
    canvasCfg: { w: canvas.width, h: canvas.height, mode: canvas.mode, fit: canvas.fit },
    activeViewBtn: document.querySelector('[data-testid="view-unified"]').classList.contains('active'),
    selected: s.state.selectedId,
    selectedComps: [...s.state.selectedComponentIds],
  };
});
initial.scale = round(initial.overlayPage.w / initial.canvasCfg.w);
console.log('initial:', JSON.stringify(initial, null, 1));
await page.screenshot({ path: path.join(OUT, 'p26-unified-initial.png') });

// ---------- 2) 真实点击 3D ----------
const tankBefore = await page.evaluate(() => {
  const s = window.__DT_STUDIO__;
  const node = s.state.scene.nodes.find((n) => n.id === 'tank01');
  return { pos: [...(node.transform?.position || [])], screen: s.editor.screenPosition('tank01') };
});
await page.mouse.click(tankBefore.screen.x, tankBefore.screen.y);
await page.waitForFunction(() => window.__DT_STUDIO__.state.selectedId === 'tank01', { timeout: 6000 });
await sleep(350);
const click3d = await page.evaluate(() => {
  const s = window.__DT_STUDIO__;
  return {
    selectedId: s.state.selectedId,
    selectedComps: [...s.state.selectedComponentIds],
    tab: s.state.tab,
    gizmoMove: s.editor.gm.positionGizmoEnabled,
    highlightMeshes: s.editor.highlight.hasMesh
      ? s.editor.roots.get('tank01').getChildMeshes().filter((m) => s.editor.highlight.hasMesh(m)).length
      : -1,
  };
});
console.log('click 3d:', JSON.stringify(click3d, null, 1));

// 移动 3D 节点（轴输入等价：setTransformAxis 会 setState + editor.applyTransform）
const tankMoved = await page.evaluate(() => {
  const s = window.__DT_STUDIO__;
  const node = s.state.scene.nodes.find((n) => n.id === 'tank01');
  const oldX = (node.transform.position || [0, 0, 0])[0];
  const newX = Number((oldX + 1.2).toFixed(2));
  s.setTransformAxis('tank01', 'position', 0, newX);
  const root = s.editor.roots.get('tank01');
  return { oldX, newX, sceneX: s.state.scene.nodes.find((n) => n.id === 'tank01').transform.position[0], rootX: root.position.x };
});
console.log('move 3d:', JSON.stringify(tankMoved));
await sleep(350);

// ---------- 3) 真实点击 2D + 图层显隐 ----------
const gaugeRect = await page.evaluate(() => {
  const el = document.querySelector('.scene-overlay-item[data-comp-id="echarts-gauge-1"]');
  const r = el.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height };
});
await page.mouse.click(gaugeRect.x, gaugeRect.y);
await page.waitForFunction(() => [...window.__DT_STUDIO__.state.selectedComponentIds].includes('echarts-gauge-1'), { timeout: 6000 });
await sleep(400);
const click2d = await page.evaluate(() => {
  const s = window.__DT_STUDIO__;
  return {
    selectedId: s.state.selectedId,
    selectedComps: [...s.state.selectedComponentIds],
    tab: s.state.tab,
    moveableBoxes: document.querySelectorAll('.moveable-control-box').length,
    gizmoMove: s.editor.gm.positionGizmoEnabled,
    highlightMeshes: s.editor.highlight.hasMesh
      ? s.editor.roots.get('tank01').getChildMeshes().filter((m) => s.editor.highlight.hasMesh(m)).length
      : -1,
  };
});
console.log('click 2d:', JSON.stringify(click2d, null, 1));
await page.screenshot({ path: path.join(OUT, 'p26-unified-2d-selected.png') });

// 2D 层隐藏 → overlay 不拦截 → 点被 gauge 遮挡的 motor01
await page.click('[data-testid="toggle-2d-layer"]');
await sleep(500);
const hidden2d = await page.evaluate(() => {
  const s = window.__DT_STUDIO__;
  return {
    show2dLayer: s.state.show2dLayer,
    overlayHidden: document.querySelector('[data-testid="scene-overlay"]').classList.contains('is-hidden'),
    selectedComps: [...s.state.selectedComponentIds],
  };
});
const motorScreen = await page.evaluate(() => window.__DT_STUDIO__.editor.screenPosition('motor01'));
await page.mouse.click(motorScreen.x, motorScreen.y);
await page.waitForFunction(() => window.__DT_STUDIO__.state.selectedId === 'motor01', { timeout: 6000 });
await sleep(350);
const hiddenClick = await page.evaluate(() => {
  const s = window.__DT_STUDIO__;
  return { selectedId: s.state.selectedId, selectedComps: [...s.state.selectedComponentIds] };
});
console.log('2d hidden:', JSON.stringify({ ...hidden2d, click: hiddenClick }, null, 1));
await page.screenshot({ path: path.join(OUT, 'p26-unified-2d-hidden.png') });
await page.click('[data-testid="toggle-2d-layer"]');
await sleep(500);

// 3D 层隐藏 → 3D 内容不可见；2D 仍可选
await page.click('[data-testid="toggle-3d-layer"]');
await sleep(400);
const hidden3d = await page.evaluate(() => {
  const s = window.__DT_STUDIO__;
  const tankRoot = s.editor.roots.get('tank01');
  return {
    show3dLayer: s.state.show3dLayer,
    contentVisible: s.editor.contentVisible,
    tankEnabled: tankRoot.isEnabled(),
    overlayItems: document.querySelectorAll('.scene-overlay-item').length,
  };
});
await page.mouse.click(gaugeRect.x, gaugeRect.y);
await page.waitForFunction(() => [...window.__DT_STUDIO__.state.selectedComponentIds].includes('echarts-gauge-1'), { timeout: 6000 });
hidden3d.pick2dWhile3dHidden = await page.evaluate(() => [...window.__DT_STUDIO__.state.selectedComponentIds]);
await page.click('[data-testid="toggle-3d-layer"]');
await sleep(400);
const restored3d = await page.evaluate(() => ({
  show3dLayer: window.__DT_STUDIO__.state.show3dLayer,
  contentVisible: window.__DT_STUDIO__.editor.contentVisible,
  tankEnabled: window.__DT_STUDIO__.editor.roots.get('tank01').isEnabled(),
}));
console.log('3d hidden:', JSON.stringify({ ...hidden3d, restored: restored3d }, null, 1));

// ---------- 4) 真实拖拽 2D（moveable） ----------
const gaugeBefore = await page.evaluate(() => {
  const s = window.__DT_STUDIO__;
  const c = s.state.scene.ui.components.find((x) => x.id === 'echarts-gauge-1');
  return { x: c.x, y: c.y, w: c.w, h: c.h };
});
const dx = 64;
const dy = 36;
await page.mouse.move(gaugeRect.x, gaugeRect.y);
await page.mouse.down();
for (let i = 1; i <= 8; i++) {
  await page.mouse.move(gaugeRect.x + (dx * i) / 8, gaugeRect.y + (dy * i) / 8, { steps: 2 });
  await sleep(30);
}
await page.mouse.up();
await page.waitForFunction(
  (old) => {
    const c = window.__DT_STUDIO__.state.scene.ui.components.find((x) => x.id === 'echarts-gauge-1');
    return Math.abs(c.x - old.x) > 10;
  },
  { timeout: 6000 },
  gaugeBefore
);
await sleep(400);
const gaugeAfter = await page.evaluate(() => {
  const s = window.__DT_STUDIO__;
  const c = s.state.scene.ui.components.find((x) => x.id === 'echarts-gauge-1');
  return { x: c.x, y: c.y, selected: [...s.state.selectedComponentIds], dirty: s.state.dirty };
});
gaugeAfter.expectedX = round(gaugeBefore.x + dx / initial.scale);
gaugeAfter.expectedY = round(gaugeBefore.y + dy / initial.scale);
console.log('drag 2d:', JSON.stringify({ before: gaugeBefore, after: gaugeAfter }, null, 1));
await page.screenshot({ path: path.join(OUT, 'p26-unified-2d-dragged.png') });

// ---------- 5) 保存 + Runtime 回读 ----------
const saved = await page.evaluate(async (file) => {
  const s = window.__DT_STUDIO__;
  s.state.file = file;
  const ok = await s.saveScene();
  return { ok, dirty: s.state.dirty, validationOk: s.state.validation.ok, message: s.state.message, version: s.state.scene.version };
}, SCENE_FILE);
console.log('save:', JSON.stringify(saved, null, 1));
const publicFile = path.join(PROJECT, 'viewer', 'public', 'scenes', SCENE_FILE);
const distFile = path.join(PROJECT, 'viewer', 'dist', 'scenes', SCENE_FILE);
const diskScene = fs.existsSync(publicFile) ? JSON.parse(fs.readFileSync(publicFile, 'utf8')) : null;
const diskTank = diskScene?.nodes?.find((n) => n.id === 'tank01');
const diskGauge = diskScene?.ui?.components?.find((c) => c.id === 'echarts-gauge-1');
const disk = {
  publicExists: fs.existsSync(publicFile),
  distExists: fs.existsSync(distFile),
  version: diskScene?.version,
  nodes: diskScene?.nodes?.length,
  comps: diskScene?.ui?.components?.length,
  tankX: diskTank?.transform?.position?.[0],
  gauge: diskGauge ? { x: diskGauge.x, y: diskGauge.y } : null,
};
console.log('disk scene:', JSON.stringify(disk, null, 1));

const runtimePage = await browser.newPage();
const runtimeErrors = watch(runtimePage);
await runtimePage.goto(`${RUNTIME}/?demo=1&scene=/scenes/${SCENE_FILE}`, { waitUntil: 'networkidle2', timeout: 90000 });
await runtimePage.waitForFunction(() => document.body.dataset.sceneReady === '1', { timeout: 90000 });
await sleep(1800);
const runtime = await runtimePage.evaluate(() => {
  const rt = window.__DT_RUNTIME__;
  const gaugeEl = document.querySelector('.dt-ui-item[data-comp-id="echarts-gauge-1"]');
  const tankRoot = rt.roots.get('tank01');
  return {
    sceneId: document.body.dataset.sceneId,
    comps: document.querySelectorAll('.dt-ui-item').length,
    gaugeStyle: gaugeEl ? { left: gaugeEl.style.left, top: gaugeEl.style.top, w: gaugeEl.style.width, h: gaugeEl.style.height } : null,
    tankX: tankRoot ? tankRoot.position.x : null,
    canvasMode: document.querySelector('.dt-ui-page')?.dataset?.canvasMode || null,
  };
});
console.log('runtime:', JSON.stringify(runtime, null, 1));
await runtimePage.screenshot({ path: path.join(OUT, 'p26-runtime-unified.png') });
await runtimePage.close();

// ---------- 6) 资源库 ----------
await page.click('[data-testid="left-tab-assets"]');
await page.waitForSelector('.asset-card[data-asset-id]', { timeout: 10000 });
await sleep(500);
const libInitial = await page.evaluate(() => ({
  cards: document.querySelectorAll('.asset-card[data-asset-id]').length,
  categories: [...document.querySelectorAll('[data-asset-category]')].map((b) => b.dataset.assetCategory),
  uploadCards: document.querySelectorAll('.asset-card[data-asset-id^="up-"]').length,
}));
console.log('asset library:', JSON.stringify(libInitial, null, 1));

// 搜索“泵”
async function setSearch(q) {
  await page.evaluate((q) => {
    const el = document.querySelector('[data-testid="asset-search"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, q);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, q);
  await sleep(250);
}
await setSearch('泵');
const searchPump = await page.evaluate(() => ({
  cards: [...document.querySelectorAll('.asset-card[data-asset-id]')].map((el) => el.dataset.assetId),
}));
await setSearch('');
console.log('search pump:', JSON.stringify(searchPump));

// 拖入图表预设与工业图标
async function dragAsset(assetId, fx, fy) {
  const ok = await page.evaluate(
    ({ assetId, fx, fy }) => {
      const card = document.querySelector(`.asset-card[data-asset-id="${assetId}"]`);
      const shell = document.querySelector('.canvas-shell');
      if (!card || !shell) return false;
      const r = shell.getBoundingClientRect();
      const dt = new DataTransfer();
      card.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      const at = { clientX: r.x + r.width * fx, clientY: r.y + r.height * fy, dataTransfer: dt };
      shell.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, ...at }));
      shell.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, ...at }));
      return true;
    },
    { assetId, fx, fy }
  );
  await sleep(700);
  return ok;
}

const idsBeforeAssets = await page.evaluate(() => window.__DT_STUDIO__.state.scene.ui.components.map((c) => c.id));
const dragPreset = await dragAsset('preset-line-production', 0.24, 0.8);
const presetComp = await page.evaluate((before) => {
  const s = window.__DT_STUDIO__;
  const c = s.state.scene.ui.components.find((x) => !before.includes(x.id));
  return c
    ? {
        id: c.id,
        type: c.type,
        title: c.config?.title,
        bindings: (c.bindings || []).length,
        smooth: c.config?.smooth,
        area: c.config?.area,
        selected: [...s.state.selectedComponentIds],
      }
    : null;
}, idsBeforeAssets);

const idsBeforeIcon = await page.evaluate(() => window.__DT_STUDIO__.state.scene.ui.components.map((c) => c.id));
const dragIcon = await dragAsset('icon-pump', 0.82, 0.2);
const iconComp = await page.evaluate((before) => {
  const s = window.__DT_STUDIO__;
  const c = s.state.scene.ui.components.find((x) => !before.includes(x.id));
  return c
    ? { id: c.id, type: c.type, src: (c.config?.src || '').slice(0, 32), w: c.w, h: c.h, selected: [...s.state.selectedComponentIds] }
    : null;
}, idsBeforeIcon);
console.log('drag preset:', JSON.stringify({ dragPreset, presetComp }, null, 1));
console.log('drag icon:', JSON.stringify({ dragIcon, iconComp }, null, 1));
await page.screenshot({ path: path.join(OUT, 'p26-unified-assets-drop.png') });

// 上传 SVG（记录上传前已有资产，避免误删/误判其他上传）
const assetsBeforeUpload = await page.evaluate(async () => {
  const data = await (await fetch('/api/assets')).json();
  return (data.assets || []).map((a) => a.id);
});
const cardsBeforeUpload = await page.evaluate(() =>
  [...document.querySelectorAll('.asset-card[data-asset-id^="up-"]')].map((el) => el.dataset.assetId)
);
const uploadInput = await page.$('[data-testid="asset-upload-input"]');
if (!uploadInput) throw new Error('未找到资源库上传 input');
await uploadInput.uploadFile(UPLOAD_PATH);
await page.waitForFunction(
  (before) =>
    [...document.querySelectorAll('.asset-card[data-asset-id^="up-"]')].some((el) => !before.includes(el.dataset.assetId)),
  { timeout: 20000 },
  cardsBeforeUpload
);
await sleep(600);
const uploaded = await page.evaluate(async (before) => {
  const res = await fetch('/api/assets');
  const data = await res.json();
  const fresh = (data.assets || []).filter((a) => !before.includes(a.id));
  const up = fresh[0];
  const head = up ? await fetch(up.url) : null;
  return {
    count: (data.assets || []).length,
    newAssets: fresh.length,
    asset: up,
    staticStatus: head ? head.status : 0,
    contentType: head ? head.headers.get('content-type') : '',
    nosniff: head ? head.headers.get('x-content-type-options') : '',
    csp: head ? head.headers.get('content-security-policy') : '',
    uploadCards: [...document.querySelectorAll('.asset-card[data-asset-id^="up-"]')].map((el) => el.dataset.assetId),
    activeCategory: [...document.querySelectorAll('[data-asset-category].active')].map((b) => b.dataset.assetCategory),
  };
}, assetsBeforeUpload);
console.log('upload:', JSON.stringify(uploaded, null, 1));

// 搜索上传资源
await setSearch('sample');
const searchUpload = await page.evaluate(() => ({
  cards: [...document.querySelectorAll('.asset-card[data-asset-id]')].map((el) => el.dataset.assetId),
}));
await setSearch('');
console.log('search upload:', JSON.stringify(searchUpload));
await page.screenshot({ path: path.join(OUT, 'p26-unified-upload.png') });

// 上传资源拖入画布
const idsBeforeUploadDrag = await page.evaluate(() => window.__DT_STUDIO__.state.scene.ui.components.map((c) => c.id));
const dragUpload = await dragAsset(uploaded.asset.id, 0.65, 0.22);
const uploadComp = await page.evaluate((before) => {
  const s = window.__DT_STUDIO__;
  const c = s.state.scene.ui.components.find((x) => !before.includes(x.id));
  return c ? { id: c.id, type: c.type, src: c.config?.src, w: c.w, h: c.h } : null;
}, idsBeforeUploadDrag);
console.log('drag upload:', JSON.stringify({ dragUpload, uploadComp }, null, 1));

// 恶意 SVG 拒绝
const evil = await page.evaluate(async () => {
  const res = await fetch('/api/assets?name=evil.svg', {
    method: 'POST',
    headers: { 'content-type': 'image/svg+xml' },
    body: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
  });
  return { status: res.status, body: await res.json().catch(() => null) };
});
console.log('evil svg:', JSON.stringify(evil));

// 刷新持久化：上传资源仍存在
await page.reload({ waitUntil: 'networkidle2', timeout: 90000 });
await page.waitForFunction(() => document.body.dataset.studioReady === '1', { timeout: 90000 });
await sleep(1000);
await page.click('[data-testid="left-tab-assets"]');
await page.waitForFunction(
  (id) => !!document.querySelector(`.asset-card[data-asset-id="${id}"]`),
  { timeout: 15000 },
  uploaded.asset.id
);
await sleep(400);
const persisted = await page.evaluate(() => ({
  uploadCards: [...document.querySelectorAll('.asset-card[data-asset-id^="up-"]')].map((el) => el.dataset.assetId),
  totalCards: document.querySelectorAll('.asset-card[data-asset-id]').length,
  viewMode: window.__DT_STUDIO__.state.viewMode,
  layoutPreserved: !!document.querySelector('.scene-overlay-page'),
}));
console.log('persisted:', JSON.stringify(persisted, null, 1));
await page.click('[data-asset-category="upload"]');
await sleep(300);
await page.screenshot({ path: path.join(OUT, 'p26-unified-reload.png') });

// ---------- 7) 清理 ----------
const cleanup = await page.evaluate(async (assetId) => {
  const res = await fetch('/api/assets?id=' + encodeURIComponent(assetId), { method: 'DELETE' });
  const data = await res.json().catch(() => null);
  const list = await (await fetch('/api/assets')).json();
  return { status: res.status, data, remainingIds: (list.assets || []).map((a) => a.id) };
}, uploaded.asset.id);
console.log('cleanup asset:', JSON.stringify(cleanup));
for (const file of [publicFile, distFile]) {
  try {
    if (fs.existsSync(file)) fs.unlinkSync(file);
  } catch (e) {
    console.warn('cleanup scene failed:', file, e.message);
  }
}
const sErr = studioErrors();
const rErr = runtimeErrors();
console.log('studio console.errors:', JSON.stringify(sErr.slice(0, 8), null, 1));
console.log('runtime console.errors:', JSON.stringify(rErr.slice(0, 8), null, 1));
await browser.close();

// ---------- 断言 ----------
const failures = [];
if (initial.viewMode !== 'unified') failures.push('Studio 默认不是 unified');
if (!initial.activeViewBtn) failures.push('同屏编辑视图按钮未激活');
if (initial.tree3d < 8 || initial.tree2d !== 6) failures.push('统一场景树 3D/2D 数量异常');
if (initial.overlayItems !== 6) failures.push('overlay 组件数量异常');
if (Math.abs(initial.scale - 0.5052) > 0.02) failures.push('overlay 缩放与 Runtime 约定不一致');
if (click3d.selectedId !== 'tank01' || click3d.selectedComps.length) failures.push('点击 3D 未正确互斥选中');
if (click3d.tab !== 'node' || !click3d.gizmoMove) failures.push('3D 选中后属性页/gizmo 异常');
if (click3d.highlightMeshes < 1) failures.push('3D 选中未高亮网格');
if (Math.abs(tankMoved.sceneX - tankMoved.newX) > 0.001 || Math.abs(tankMoved.rootX - tankMoved.newX) > 0.001) failures.push('3D 移动未同步场景/渲染');
if (!click2d.selectedComps.includes('echarts-gauge-1') || click2d.selectedId) failures.push('点击 2D 未正确互斥选中');
if (click2d.tab !== 'component' || !click2d.moveableBoxes) failures.push('2D 选中后属性页/moveable 控制框异常');
if (click2d.highlightMeshes !== 0) failures.push('2D 选中未清除 3D 高亮');
if (hidden2d.show2dLayer || !hidden2d.overlayHidden || hidden2d.selectedComps.length) failures.push('2D 层隐藏状态异常');
if (hiddenClick.selectedId !== 'motor01' || hiddenClick.selectedComps.length) failures.push('隐藏 2D 后无法点选被挡 3D');
if (hidden3d.show3dLayer || hidden3d.contentVisible || hidden3d.tankEnabled) failures.push('3D 层隐藏未生效');
if (!hidden3d.pick2dWhile3dHidden?.includes('echarts-gauge-1')) failures.push('隐藏 3D 后 2D 仍应可选');
if (!restored3d.show3dLayer || !restored3d.contentVisible || !restored3d.tankEnabled) failures.push('3D 层恢复失败');
if (Math.abs(gaugeAfter.x - gaugeAfter.expectedX) > 6 || Math.abs(gaugeAfter.y - gaugeAfter.expectedY) > 6) failures.push('2D 拖拽几何写回偏差过大');
if (!gaugeAfter.dirty) failures.push('编辑后 dirty 未置位');
if (!saved.ok) failures.push('场景保存失败');
if (saved.dirty) failures.push('保存后 dirty 未清除');
if (!saved.validationOk) failures.push('保存后校验未通过');
if (!disk.publicExists || !disk.distExists) failures.push('场景未双写 public+dist');
if (disk.version !== saved.version) failures.push('保存场景 version 异常');
if (Math.abs(disk.tankX - tankMoved.newX) > 0.001) failures.push('scene.json 3D 位置未更新');
if (!disk.gauge || Math.abs(disk.gauge.x - gaugeAfter.x) > 0.001 || Math.abs(disk.gauge.y - gaugeAfter.y) > 0.001) failures.push('scene.json 2D 位置未更新');
if (runtime.sceneId !== 'factory-mvp') failures.push('Runtime 未加载保存场景');
if (runtime.comps !== 6) failures.push('Runtime UI 组件数量不一致');
if (!runtime.gaugeStyle || runtime.gaugeStyle.left !== `${disk.gauge.x}px` || runtime.gaugeStyle.top !== `${disk.gauge.y}px`) failures.push('Runtime 2D 位置回读不一致');
if (Math.abs(runtime.tankX - disk.tankX) > 0.001) failures.push('Runtime 3D 位置回读不一致');
if (!libInitial.cards || libInitial.cards < 26) failures.push('资源库内置卡片数量不足');
if (!libInitial.categories.includes('chart') || !libInitial.categories.includes('icon') || !libInitial.categories.includes('upload')) failures.push('资源库分类缺失');
if (searchPump.cards.length !== 1 || searchPump.cards[0] !== 'icon-pump') failures.push('资源库搜索“泵”结果异常');
if (!dragPreset || !presetComp || presetComp.type !== 'echarts.line' || presetComp.bindings !== 2 || !presetComp.selected.includes(presetComp.id)) failures.push('拖入图表预设失败');
if (!dragIcon || !iconComp || iconComp.type !== 'image' || !iconComp.src.includes('data:image/svg+xml') || iconComp.w !== 96) failures.push('拖入工业图标失败');
if (uploaded.newAssets !== 1 || !uploaded.asset || uploaded.asset.w !== 120 || uploaded.asset.h !== 80 || uploaded.asset.format !== 'svg') failures.push('上传 SVG 元数据异常');
if (uploaded.staticStatus !== 200 || !uploaded.contentType.includes('image/svg+xml') || uploaded.nosniff !== 'nosniff' || !uploaded.csp) failures.push('上传静态服务/安全头异常');
if (!uploaded.uploadCards.includes(uploaded.asset.id) || !uploaded.activeCategory.includes('upload')) failures.push('上传后未出现在“我的上传”');
if (searchUpload.cards.length !== 1 || searchUpload.cards[0] !== uploaded.asset.id) failures.push('上传资源搜索异常');
if (!dragUpload || !uploadComp || uploadComp.type !== 'image' || !uploadComp.src.startsWith('/assets/library/uploads/')) failures.push('上传资源拖入画布失败');
if (evil.status !== 400) failures.push('恶意 SVG 上传未被拒绝');
if (!persisted.uploadCards.includes(uploaded.asset.id) || persisted.viewMode !== 'unified' || !persisted.layoutPreserved) failures.push('刷新后上传资源/同屏布局丢失');
if (cleanup.status !== 200 || cleanup.remainingIds.includes(uploaded.asset.id)) failures.push('上传资源清理失败');
// 恶意 SVG 的 fetch 400 会进浏览器 console，属预期
const unexpectedStudioErrors = sErr.filter((e) => !String(e).includes('status of 400'));
if (unexpectedStudioErrors.length) failures.push('Studio 控制台有意外错误');
if (rErr.length) failures.push('Runtime 控制台有意外错误');

if (failures.length) {
  console.error('FAIL:', failures.join('；'));
  process.exit(1);
}
console.log('PASS');
