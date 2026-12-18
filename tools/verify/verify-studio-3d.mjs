// P2-M2 验证：glTF 导入 + 3D 辅助（剖切/标注/漫游/特效）
// 1) Studio：通过 UI 上传模型（/api/models），模型库列出 robot.glb
// 2) 模型库「+ 引用」→ glTF 节点实例化（dataset.gltfNodes、root/子网格）
// 3) 3D 辅助 UI：剖切（全局 clipPlane）、标注（HTML 标记投影）、漫游（捕获 2 点 + 预览）、特效（烟/火/雨）
// 4) glTF 加载失败兜底（无效 URL → 红色线框占位，恢复后正常）
// 5) 保存为 aux-3d-demo.scene.json（v1.2，public+dist 双写），Studio 重载回归
// 6) Runtime 加载该场景：dataset 自检 + 漫游按钮播放 + 截图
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
const PROJECT = REPO_ROOT;
const MODEL_PATH = path.join(PROJECT, 'viewer', 'public', 'models', 'robot.glb');
const SCENE_FILE = 'aux-3d-demo.scene.json';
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

function watch(page, label) {
  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push({ text: m.text().slice(0, 400), loc: m.location().url || '' });
  });
  page.on('pageerror', (e) => errors.push({ text: 'pageerror: ' + String(e).slice(0, 400) }));
  return () => errors;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const page = await browser.newPage();
const studioErrors = watch(page, 'studio');
await page.goto(STUDIO + '/', { waitUntil: 'networkidle2', timeout: 90000 });
await page.waitForFunction(() => document.body.dataset.studioReady === '1', { timeout: 60000 });
await sleep(2000);

// ---------- 1) 上传模型（UI file input）----------
const uploadInput = await page.$('[data-testid="model-upload"]');
if (!uploadInput) throw new Error('未找到模型上传 input');
await uploadInput.uploadFile(MODEL_PATH);
await page.waitForFunction(
  () => (window.__DT_STUDIO__?.state.models || []).some((m) => m.name === 'robot.glb'),
  { timeout: 20000 }
);
const modelsAfterUpload = await page.evaluate(() => window.__DT_STUDIO__.state.models.map((m) => ({ name: m.name, size: m.size, url: m.url })));
console.log('models:', JSON.stringify(modelsAfterUpload));

// 上传校验：伪造 GLB 应被拒绝
const badUpload = await page.evaluate(async () => {
  const res = await fetch('/api/models?file=bad-test.glb', {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: new Uint8Array([1, 2, 3, 4]),
  });
  return { status: res.status, body: await res.json() };
});
console.log('bad upload rejected:', JSON.stringify(badUpload));

// ---------- 2) 模型库引用 → glTF 节点 ----------
await page.click('[data-add-model="robot.glb"]');
await page.waitForFunction(() => document.body.dataset.gltfNodes === '1', { timeout: 30000 });
await sleep(1800);
const gltfState = await page.evaluate(() => {
  const s = window.__DT_STUDIO__;
  const node = s.state.scene.nodes.find((n) => n.kind === 'gltf');
  const root = s.editor.roots.get(node.id);
  return {
    nodeId: node.id,
    url: node.gltf.url,
    unitScale: node.gltf.unitScale,
    hasRoot: !!root,
    childMeshes: root ? root.getChildMeshes().length : 0,
    fallback: root?.metadata?.gltfFallback,
    treeItem: !!document.querySelector(`.tree-item[data-node-id="${node.id}"]`),
    gltfDot: !!document.querySelector('.kind-dot[data-kind="gltf"]'),
    dataset: document.body.dataset.gltfNodes,
    version: document.body.dataset.sceneVersion,
  };
});
console.log('gltf node:', JSON.stringify(gltfState, null, 1));
// 拉近相机让模型在截图中可见
await page.evaluate(() => {
  window.__DT_STUDIO__.editor.applyCamera({ alpha: -1.32, beta: 1.02, radius: 15, target: [-5.6, 1.1, 4.6] });
});
await sleep(600);
await page.screenshot({ path: path.join(OUT, 'p2m2-studio-gltf.png') });

// ---------- 3a) 剖切 ----------
await page.evaluate(() => { window.__DT_STUDIO__.state.tab = 'aux3d'; });
await page.waitForSelector('[data-aux-tab="clip"]', { timeout: 10000 });
await page.click('[data-aux-tab="clip"]');
await sleep(300);
// 回到全景视角看剖切截面
await page.evaluate(() => {
  window.__DT_STUDIO__.editor.applyCamera({ alpha: -1.5325, beta: 0.952, radius: 44, target: [0, 2.6, 0] });
});
await sleep(500);
await page.click('[data-testid="clip-enabled"]');
await sleep(400);
await page.select('[data-testid="clip-axis"]', 'x');
await page.$eval('[data-testid="clip-position"]', (el) => {
  el.value = '2';
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
await sleep(700);
const clipState = await page.evaluate(() => {
  const s = window.__DT_STUDIO__;
  const p = s.editor.scene.clipPlane;
  return {
    enabled: s.state.scene.clipping.enabled,
    axis: s.state.scene.clipping.axis,
    position: s.state.scene.clipping.position,
    plane: p ? { normal: p.normal.asArray().slice(0, 3), d: p.d } : null,
    dataset: document.body.dataset.clipping,
  };
});
console.log('clipping:', JSON.stringify(clipState, null, 1));
await page.screenshot({ path: path.join(OUT, 'p2m2-studio-clip.png') });

// ---------- 3b) 标注 ----------
await page.click('[data-aux-tab="anno"]');
await sleep(300);
await page.click('[data-testid="anno-add"]');
await sleep(500);
await page.$eval('[data-testid="anno-text"]', (el) => {
  el.value = '机器人 A 区 · 就绪';
  el.dispatchEvent(new Event('change', { bubbles: true }));
});
// 拉近相机让标注与模型同框
await page.evaluate(() => {
  window.__DT_STUDIO__.editor.applyCamera({ alpha: -1.28, beta: 1.0, radius: 13, target: [-6.4, 1.2, 5.3] });
});
await sleep(700);
const annoState = await page.evaluate(() => {
  const s = window.__DT_STUDIO__;
  const markers = [...document.querySelectorAll('.anno-layer .anno-marker')];
  return {
    count: s.state.scene.annotations.length,
    text: s.state.scene.annotations[0]?.text,
    anchor: s.state.scene.annotations[0]?.anchor,
    markerEls: markers.length,
    visibleEls: markers.filter((el) => el.style.display !== 'none').length,
    dataset: document.body.dataset.annotations,
  };
});
console.log('annotation:', JSON.stringify(annoState, null, 1));
await page.screenshot({ path: path.join(OUT, 'p2m2-studio-anno.png') });

// ---------- 3c) 漫游 ----------
await page.click('[data-aux-tab="tour"]');
await sleep(300);
await page.click('[data-testid="tour-capture"]');
await sleep(300);
await page.evaluate(() => {
  // 第二视角：全景
  window.__DT_STUDIO__.editor.applyCamera({ alpha: -1.5325, beta: 0.952, radius: 44, target: [0, 2.6, 0] });
});
await sleep(400);
await page.click('[data-testid="tour-capture"]');
await sleep(400);
const tourBefore = await page.evaluate(() => window.__DT_STUDIO__.editor.camera.alpha);
await page.click('[data-testid="tour-play"]');
await sleep(1500);
const tourState = await page.evaluate(() => ({
  points: window.__DT_STUDIO__.state.scene.tour.points.map((p) => ({ id: p.id, name: p.name, alpha: p.alpha, beta: p.beta, radius: p.radius })),
  duringAlpha: window.__DT_STUDIO__.editor.camera.alpha,
  playing: window.__DT_STUDIO__.editor.tourPlayer.playing,
  dataset: document.body.dataset.tourPoints,
}));
tourState.alphaChanged = Math.abs(tourState.duringAlpha - tourBefore) > 0.01;
console.log('tour:', JSON.stringify(tourState, null, 1));
await page.screenshot({ path: path.join(OUT, 'p2m2-studio-tour.png') });
await page.evaluate(() => window.__DT_STUDIO__.editor.stopTourPreview());

// ---------- 3d) 特效 ----------
// 选中 robot01 作为挂载点（selectNode 会切到 node 标签，随后切回 3D 辅助）
await page.evaluate(() => {
  const s = window.__DT_STUDIO__;
  s.selectNode('robot01');
  s.state.tab = 'aux3d';
  s.editor.applyCamera({ alpha: -1.36, beta: 1.0, radius: 17, target: [-6.6, 1.6, 5.5] });
});
await page.waitForSelector('[data-aux-tab="fx"]', { timeout: 10000 });
await page.click('[data-aux-tab="fx"]');
await sleep(300);
for (const t of ['fire', 'smoke', 'rain']) {
  await page.click(`[data-add-fx="${t}"]`);
  await sleep(350);
}
await sleep(1500);
const fxState = await page.evaluate(() => ({
  count: window.__DT_STUDIO__.state.scene.effects.length,
  types: window.__DT_STUDIO__.state.scene.effects.map((f) => `${f.type}@${f.node || 'world'} x${f.intensity}`),
  active: window.__DT_STUDIO__.editor.effectsEngine.list(),
  dataset: document.body.dataset.effects,
}));
console.log('effects:', JSON.stringify(fxState, null, 1));
await page.screenshot({ path: path.join(OUT, 'p2m2-studio-fx.png') });

// ---------- 4) glTF 加载失败兜底 ----------
const fallbackState = await page.evaluate(async () => {
  const s = window.__DT_STUDIO__;
  s.setGltfField('robot01', 'url', '/models/not-exist.glb');
  await new Promise((r) => setTimeout(r, 1800));
  const rootFail = s.editor.roots.get('robot01');
  const fallback = !!(rootFail && rootFail.metadata && rootFail.metadata.gltfFallback === true);
  const fallbackMesh = !!s.editor.scene.getMeshByName('robot01.fallback');
  // 恢复
  s.setGltfField('robot01', 'url', '/models/robot.glb');
  await new Promise((r) => setTimeout(r, 1800));
  const rootOk = s.editor.roots.get('robot01');
  return {
    fallback,
    fallbackMesh,
    restoredLoaded: !!(rootOk && rootOk.metadata && rootOk.metadata.gltfFallback === false),
    restoredMeshes: rootOk ? rootOk.getChildMeshes().length : 0,
  };
});
console.log('fallback:', JSON.stringify(fallbackState, null, 1));

// ---------- 5) 保存为 aux-3d-demo.scene.json ----------
const saved = await page.evaluate(async (file) => {
  const s = window.__DT_STUDIO__;
  s.state.scene.id = 'aux-3d-demo';
  s.state.scene.title = '3D 辅助演示（glTF + 剖切 + 标注 + 漫游 + 特效）';
  // Runtime 默认视角适当拉近，便于看到机器人与特效
  s.state.scene.camera = { ...(s.state.scene.camera || {}), alpha: -1.24, beta: 0.98, radius: 24, target: [-3.5, 1.8, 3] };
  s.state.file = file;
  const ok = await s.saveScene();
  return { ok, dirty: s.state.dirty, validation: s.state.validation, message: s.state.message };
}, SCENE_FILE);
console.log('saved:', JSON.stringify(saved, null, 1));
await sleep(500);
await page.screenshot({ path: path.join(OUT, 'p2m2-studio-save.png') });

const publicFile = path.join(PROJECT, 'viewer', 'public', 'scenes', SCENE_FILE);
const distFile = path.join(PROJECT, 'viewer', 'dist', 'scenes', SCENE_FILE);
const diskScene = fs.existsSync(publicFile) ? JSON.parse(fs.readFileSync(publicFile, 'utf8')) : null;
const disk = {
  publicExists: fs.existsSync(publicFile),
  distExists: fs.existsSync(distFile),
  version: diskScene?.version,
  gltfNode: diskScene?.nodes?.find((n) => n.kind === 'gltf')?.gltf,
  clipping: diskScene?.clipping,
  annotations: diskScene?.annotations?.length,
  tourPoints: diskScene?.tour?.points?.length,
  effects: diskScene?.effects?.map((f) => f.type),
};
console.log('disk scene:', JSON.stringify(disk, null, 1));

// Studio 重载回归（?scene= 加载含 glTF/辅助的场景）
const studio2 = await browser.newPage();
const studio2Errors = watch(studio2, 'studio-reload');
await studio2.goto(STUDIO + '/?scene=' + encodeURIComponent(SCENE_FILE), { waitUntil: 'networkidle2', timeout: 90000 });
await studio2.waitForFunction(() => document.body.dataset.studioReady === '1', { timeout: 60000 });
await sleep(2200);
const reloadState = await studio2.evaluate(() => {
  const s = window.__DT_STUDIO__;
  const root = s.editor.roots.get('robot01');
  return {
    sceneId: document.body.dataset.sceneId,
    gltfNodes: document.body.dataset.gltfNodes,
    hasRoot: !!root,
    childMeshes: root ? root.getChildMeshes().length : 0,
    annotationEls: document.querySelectorAll('.anno-layer .anno-marker').length,
    fxActive: s.editor.effectsEngine.list(),
    validationOk: s.state.validation.ok,
  };
});
console.log('studio reload:', JSON.stringify(reloadState, null, 1));
await studio2.screenshot({ path: path.join(OUT, 'p2m2-studio-reload.png') });

// ---------- 6) Runtime 加载 aux-3d-demo ----------
const runtimePage = await browser.newPage();
const runtimeErrors = watch(runtimePage, 'runtime');
await runtimePage.goto(`${RUNTIME}/?demo=1&scene=/scenes/${SCENE_FILE}`, { waitUntil: 'networkidle2', timeout: 90000 });
await runtimePage.waitForFunction(() => document.body.dataset.sceneReady === '1', { timeout: 60000 });
await sleep(2800);
const runtime = await runtimePage.evaluate(() => {
  const rt = window.__DT_RUNTIME__;
  const root = rt.roots.get('robot01');
  const psStarted = (rt.aux.effects.active || []).map((r) => ({ type: r.type, started: r.ps.isStarted() }));
  return {
    sceneId: document.body.dataset.sceneId,
    nodes: document.body.dataset.nodes,
    gltfNodes: document.body.dataset.gltfNodes,
    gltfLoaded: document.body.dataset.gltfLoaded,
    clipping: document.body.dataset.clipping,
    annotations: document.body.dataset.annotations,
    tourPoints: document.body.dataset.tourPoints,
    effects: document.body.dataset.effects,
    rootMeshes: root ? root.getChildMeshes().length : 0,
    annoEls: document.querySelectorAll('#annoRoot .anno-marker').length,
    psStarted,
    tourBtnVisible: getComputedStyle(document.getElementById('tourBtn')).display !== 'none',
    tourBtnText: document.getElementById('tourBtn').textContent,
    cameraAlpha: rt.camera.alpha,
  };
});
console.log('runtime:', JSON.stringify(runtime, null, 1));
await runtimePage.screenshot({ path: path.join(OUT, 'p2m2-runtime-aux.png') });

// Runtime 漫游按钮播放
await runtimePage.click('#tourBtn');
await sleep(1600);
const runtimeTour = await runtimePage.evaluate(() => ({
  playing: window.__DT_RUNTIME__.aux.tour.playing,
  alpha: window.__DT_RUNTIME__.camera.alpha,
  btnText: document.getElementById('tourBtn').textContent,
}));
runtimeTour.alphaMoved = Math.abs(runtimeTour.alpha - runtime.cameraAlpha) > 0.01;
console.log('runtime tour:', JSON.stringify(runtimeTour, null, 1));
await runtimePage.screenshot({ path: path.join(OUT, 'p2m2-runtime-tour.png') });

const sErr = studioErrors();
const s2Err = studio2Errors();
const rErr = runtimeErrors();
// 兜底/非法上传测试会主动触发 400/404 与“加载失败”console.error，属预期
const unexpected = (list) => list.filter((e) => {
  const s = String(e.text) + ' ' + String(e.loc || '');
  return !(s.includes('not-exist.glb') || s.includes('bad-test.glb'));
});
console.log('studio console.errors:', JSON.stringify(sErr.slice(0, 8), null, 1));
console.log('studio-reload console.errors:', JSON.stringify(s2Err.slice(0, 8), null, 1));
console.log('runtime console.errors:', JSON.stringify(rErr.slice(0, 8), null, 1));
await browser.close();

// ---------- 断言 ----------
const failures = [];
if (!modelsAfterUpload.some((m) => m.name === 'robot.glb')) failures.push('模型库未列出 robot.glb');
if (badUpload.status !== 400) failures.push('非法 GLB 上传未被拒绝');
if (!gltfState.hasRoot || gltfState.childMeshes < 5) failures.push('glTF 节点未实例化出子网格');
if (gltfState.fallback !== false) failures.push('glTF 实例 fallback 标记异常');
if (!gltfState.treeItem || !gltfState.gltfDot) failures.push('场景树未显示 glTF 节点/色点');
if (gltfState.dataset !== '1' || gltfState.version !== '1.2') failures.push('dataset gltfNodes/version 异常');
if (!clipState.enabled || !clipState.plane) failures.push('剖切 clipPlane 未生效');
if (clipState.axis !== 'x' || Math.abs(clipState.position - 2) > 0.01) failures.push('剖切 axis/position 未写入');
if (!annoState.count || !annoState.markerEls) failures.push('标注未创建或未投影');
if (annoState.text !== '机器人 A 区 · 就绪') failures.push('标注文本未更新');
if (tourState.points.length !== 2) failures.push('漫游快照点数量异常');
if (!tourState.alphaChanged) failures.push('漫游预览未改变相机');
if (fxState.count !== 3 || fxState.active.length !== 3) failures.push('特效数量/生效异常');
if (!fallbackState.fallback || !fallbackState.fallbackMesh) failures.push('glTF 失败兜底占位未出现');
if (!fallbackState.restoredLoaded || fallbackState.restoredMeshes < 5) failures.push('glTF 恢复后未正常加载');
if (!saved.ok) failures.push('保存失败');
if (!disk.publicExists || !disk.distExists) failures.push('场景未双写 public+dist');
if (disk.version !== 1.2) failures.push('保存场景 version 不是 1.2');
if (!disk.gltfNode || disk.gltfNode.url !== '/models/robot.glb') failures.push('保存场景 gltf 节点异常');
if (disk.annotations !== 1 || disk.tourPoints !== 2 || disk.effects?.length !== 3) failures.push('保存场景 aux 字段异常');
if (reloadState.gltfNodes !== '1' || !reloadState.hasRoot || reloadState.childMeshes < 5) failures.push('Studio 重载后 glTF 未恢复');
if (reloadState.annotationEls < 1 || reloadState.fxActive.length !== 3) failures.push('Studio 重载后标注/特效未恢复');
if (runtime.sceneId !== 'aux-3d-demo') failures.push('Runtime 未加载 aux-3d-demo');
if (runtime.gltfLoaded !== '1' || runtime.rootMeshes < 5) failures.push('Runtime glTF 未加载');
if (runtime.clipping.includes('off')) failures.push('Runtime 剖切未生效');
if (runtime.annotations !== '1' || runtime.annoEls < 1) failures.push('Runtime 标注未渲染');
if (runtime.tourPoints !== '2' || !runtime.tourBtnVisible) failures.push('Runtime 漫游按钮/点数异常');
if (runtime.effects !== '3' || runtime.psStarted.some((p) => !p.started)) failures.push('Runtime 特效未启动');
if (!runtimeTour.playing && !runtimeTour.alphaMoved) failures.push('Runtime 漫游未播放');
if (!runtimeTour.alphaMoved) failures.push('Runtime 漫游相机未移动');
if (unexpected(sErr).length) failures.push('Studio 控制台有意外错误');
if (unexpected(s2Err).length) failures.push('Studio 重载控制台有意外错误');
if (unexpected(rErr).length) failures.push('Runtime 控制台有意外错误');

if (failures.length) {
  console.error('FAIL:', failures.join('；'));
  process.exit(1);
}
console.log('PASS');
