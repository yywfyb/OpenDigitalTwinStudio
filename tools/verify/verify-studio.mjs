// P1-M2 Studio 编辑器验证：
// 1) 打开 5190，检查场景树/校验/渲染；截图
// 2) 选中节点、切换绑定面板；截图
// 3) 修改节点变换/材质/绑定参数，保存为 studio-test.scene.json
// 4) 打开 Runtime 5180 加载该场景，验证修改生效；截图
// 5) 校验服务端 Ajv 拒绝非法场景；清理测试场景（JSON 留档到 logs/）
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
  return () => {
    console.log(`${label} console.errors:`, JSON.stringify(errors.slice(0, 10), null, 1));
    return errors;
  };
}

const page = await browser.newPage();
const flushStudio = watch(page, 'studio');
await page.goto(STUDIO + '/', { waitUntil: 'networkidle2', timeout: 90000 });
await page.waitForFunction(() => document.body.dataset.studioReady === '1', { timeout: 60000 });
await new Promise((r) => setTimeout(r, 2200));

const initial = await page.evaluate(() => {
  const s = window.__DT_STUDIO__;
  return {
    dataset: {
      ready: document.body.dataset.studioReady,
      sceneId: document.body.dataset.sceneId,
      nodes: document.body.dataset.nodes,
      validation: document.body.dataset.validation,
    },
    sceneId: s.state.scene.id,
    file: s.state.file,
    nodes: s.state.scene.nodes.length,
    treeItems: document.querySelectorAll('.tree-item').length,
    rules: (s.state.scene.bindings.rules || []).length,
    batchRules: (s.state.scene.bindings.batchRules || []).length,
    events: (s.state.scene.events || []).length,
    validationOk: s.state.validation.ok,
    canvas: !!document.querySelector('canvas'),
    inspectorVisible: !!s.editor.scene.getMeshByName('motor01.body'),
  };
});
console.log('studio initial:', JSON.stringify(initial, null, 1));
await page.screenshot({ path: path.join(OUT, 'p1m2-studio.png') });

// 选中电机（视口高亮 + gizmo）
await page.evaluate(() => window.__DT_STUDIO__.selectNode('motor01'));
await new Promise((r) => setTimeout(r, 700));
const selection = await page.evaluate(() => {
  const ed = window.__DT_STUDIO__.editor;
  const bodyMesh = ed.scene.getMeshByName('motor01.body');
  return {
    selectedId: window.__DT_STUDIO__.state.selectedId,
    tab: window.__DT_STUDIO__.state.tab,
    gizmoAttached: !!ed.gm.gizmos.positionGizmo,
    highlighted: !!(bodyMesh && ed.highlight.hasMesh(bodyMesh)),
  };
});
console.log('selection:', JSON.stringify(selection, null, 1));
await page.screenshot({ path: path.join(OUT, 'p1m2-studio-selected.png') });

// 绑定面板截图
await page.evaluate(() => { window.__DT_STUDIO__.state.tab = 'bindings'; });
await new Promise((r) => setTimeout(r, 500));
await page.screenshot({ path: path.join(OUT, 'p1m2-studio-bindings.png') });

// 修改节点/绑定，保存为 studio-test.scene.json
const saved = await page.evaluate(async () => {
  const s = window.__DT_STUDIO__;
  s.state.scene.id = 'studio-test';
  s.state.scene.title = 'Studio 编辑测试场景';
  const motor = s.state.scene.nodes.find((n) => n.id === 'motor01');
  motor.transform = motor.transform || {};
  motor.transform.position = [...(motor.transform.position || [-13, 0.5, 0])];
  motor.transform.position[0] = -9.5;
  motor.material = { ...(motor.material || {}), baseColor: '#3fa7ff' };
  const rule = s.state.scene.bindings.rules.find((r) => r.id === 'motor01-rpm-spin');
  rule.params = { ...(rule.params || {}), factor: 0.035 };
  s.state.file = 'studio-test.scene.json';
  s.state.dirty = true;
  const ok = await s.saveScene();
  return {
    ok,
    dirty: s.state.dirty,
    validation: s.state.validation,
    message: s.state.message,
  };
});
console.log('studio save:', JSON.stringify(saved, null, 1));
await new Promise((r) => setTimeout(r, 500));
await page.screenshot({ path: path.join(OUT, 'p1m2-studio-saved.png') });

// 通过 Studio API 读回
const readback = await page.evaluate(async () => {
  const res = await fetch('/api/scene?file=studio-test.scene.json', { cache: 'no-store' });
  const data = await res.json();
  return {
    status: res.status,
    id: data.scene?.id,
    file: data.file,
    motorX: data.scene?.nodes?.find((n) => n.id === 'motor01')?.transform?.position?.[0],
    baseColor: data.scene?.nodes?.find((n) => n.id === 'motor01')?.material?.baseColor,
    factor: data.scene?.bindings?.rules?.find((r) => r.id === 'motor01-rpm-spin')?.params?.factor,
  };
});
console.log('readback:', JSON.stringify(readback, null, 1));
fs.writeFileSync(path.join(OUT, 'p1m2-studio-test.scene.json'), JSON.stringify(readback, null, 2) + '\n');

// 服务端 Ajv 拒绝非法场景（用宿主 fetch，避免浏览器把 400 记为 console error）
const invalidScene = await page.evaluate(() => window.__DT_STUDIO__.snapshot());
invalidScene.version = 99;
const invalidRes = await fetch(STUDIO + '/api/scene', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ file: 'invalid-test.scene.json', scene: invalidScene }),
});
const invalid = { status: invalidRes.status, body: await invalidRes.json() };
console.log('invalid rejected:', JSON.stringify(invalid, null, 1));

// Runtime 加载编辑后的场景
const runtimePage = await browser.newPage();
const flushRuntime = watch(runtimePage, 'runtime');
await runtimePage.goto(`${RUNTIME}/?demo=1&scene=/scenes/studio-test.scene.json`, { waitUntil: 'networkidle2', timeout: 90000 });
await runtimePage.waitForFunction(() => document.body.dataset.sceneReady === '1', { timeout: 60000 });
await new Promise((r) => setTimeout(r, 2500));
const runtime = await runtimePage.evaluate(() => {
  const rt = window.__DT_RUNTIME__;
  const motor = rt.roots.get('motor01');
  const rule = rt.rules.find((r) => r.id === 'motor01-rpm-spin');
  const body = rt.scene.getMeshByName('motor01.body');
  return {
    sceneId: document.body.dataset.sceneId,
    sceneUrl: document.body.dataset.sceneUrl,
    nodes: document.body.dataset.nodes,
    bindings: document.body.dataset.bindings,
    motorX: motor ? motor.position.x : null,
    factor: rule ? rule.params.factor : null,
    bodyColor: body?.material?.diffuseColor
      ? body.material.diffuseColor.toHexString()
      : null,
  };
});
console.log('runtime loaded:', JSON.stringify(runtime, null, 1));
await runtimePage.screenshot({ path: path.join(OUT, 'p1m2-runtime-studio-scene.png') });

const studioErrors = flushStudio();
const runtimeErrors = flushRuntime();
await browser.close();

// 留档后清理测试场景，避免污染场景下拉列表
const publicFile = path.join(PROJECT, 'viewer', 'public', 'scenes', 'studio-test.scene.json');
const distFile = path.join(PROJECT, 'viewer', 'dist', 'scenes', 'studio-test.scene.json');
const savedScene = fs.existsSync(publicFile) ? fs.readFileSync(publicFile, 'utf8') : null;
if (savedScene) fs.writeFileSync(path.join(OUT, 'p1m2-studio-test.scene.json'), savedScene);
for (const f of [publicFile, distFile]) {
  if (fs.existsSync(f)) fs.unlinkSync(f);
}
console.log('cleanup:', { publicRemoved: !fs.existsSync(publicFile), distRemoved: !fs.existsSync(distFile), archived: !!savedScene });

const failures = [];
if (initial.sceneId !== 'factory-mvp') failures.push('Studio 未加载 factory-mvp');
if (!initial.validationOk) failures.push('初始场景校验未通过');
if (!initial.canvas) failures.push('canvas 不存在');
if (!saved.ok) failures.push('保存失败');
if (readback.id !== 'studio-test' || readback.motorX !== -9.5 || readback.factor !== 0.035) failures.push('读回内容与修改不一致');
if (invalid.status !== 400) failures.push('服务端未拒绝非法 schema');
if (runtime.sceneId !== 'studio-test' || runtime.motorX !== -9.5 || runtime.factor !== 0.035) failures.push('Runtime 未加载编辑后的场景');
if (studioErrors.length) failures.push('Studio 控制台有错误');
if (runtimeErrors.length) failures.push('Runtime 控制台有错误');

if (failures.length) {
  console.error('FAIL:', failures.join('；'));
  process.exit(1);
}
console.log('PASS');
