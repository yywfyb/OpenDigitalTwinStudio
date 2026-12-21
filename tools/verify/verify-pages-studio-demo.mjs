// GitHub Pages「静态演示版 Studio」端到端验证（无需任何后端服务）。
// 运行：node tools/verify/verify-pages-studio-demo.mjs   （可用 SKIP_BUILD=1 跳过构建）
// 做法：
//   1) 构建 viewer（Runtime，站点根）与 studio 演示版（vite.demo.config.js → studio/dist-demo）；
//   2) 起本机静态服务器模拟 GitHub Pages 子路径 /OpenDigitalTwinStudio/（无任何 /api 后端）；
//   3) 无头 Chrome 访问 /OpenDigitalTwinStudio/studio/：
//      自动登录 → 加载内置场景 → 切换示例场景（模型/纹理走站点根相对路径）→ 编辑并保存到 localStorage
//      → 刷新后保留 → 另存为新文件名 → Play（iframe 内嵌 Runtime 读取草稿）→ 打开 Runtime 预览（demo-local）
//      → 未收录场景/内部场景不可见 → 服务端能力（治理/AI 等）给出明确提示 → 无 console 错误 / 无真实 /api 请求。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOGS = path.join(ROOT, 'logs');
const VIEWER_DIST = path.join(ROOT, 'viewer', 'dist');
const STUDIO_DEMO_DIST = path.join(ROOT, 'studio', 'dist-demo');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SITE_PREFIX = '/OpenDigitalTwinStudio';
const require = createRequire(import.meta.url);
const puppeteer = require(path.join(ROOT, 'tools', 'verify', 'node_modules', 'puppeteer-core'));

fs.mkdirSync(LOGS, { recursive: true });

const results = [];
let failures = 0;
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  · ' + detail : ''}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ======== 1) 构建 ========
if (process.env.SKIP_BUILD !== '1') {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  for (const args of [['--prefix', 'viewer', 'run', 'build'], ['--prefix', 'studio', 'run', 'build:demo']]) {
    console.log('> npm', args.join(' '));
    const r = spawnSync(npm, args, { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' });
    if (r.status !== 0) {
      console.error('构建失败：npm', args.join(' '));
      process.exit(1);
    }
  }
}
check('viewer/dist 存在', fs.existsSync(path.join(VIEWER_DIST, 'index.html')));
check('studio/dist-demo 存在（演示构建产物）', fs.existsSync(path.join(STUDIO_DEMO_DIST, 'index.html')));
if (!fs.existsSync(path.join(VIEWER_DIST, 'index.html')) || !fs.existsSync(path.join(STUDIO_DEMO_DIST, 'index.html'))) {
  console.error('缺少构建产物，无法继续');
  process.exit(1);
}

// ======== 2) 静态服务器（模拟 Pages 子路径 /OpenDigitalTwinStudio/，没有任何 API） ========
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.obj': 'text/plain; charset=utf-8',
  '.stl': 'model/stl',
  '.fbx': 'application/octet-stream',
  '.ply': 'application/octet-stream',
  '.pcd': 'application/octet-stream',
  '.las': 'application/octet-stream',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.map': 'application/json',
};
const RUNTIME_CONFIG = JSON.stringify({ demo: true, defaultScene: 'scenes/factory.scene.json' });

function resolveStatic(pathname) {
  if (!pathname.startsWith(SITE_PREFIX + '/')) return null;
  const rel = decodeURIComponent(pathname.slice(SITE_PREFIX.length + 1));
  if (rel === 'runtime-config.json') return { virtual: RUNTIME_CONFIG, ext: '.json' };
  if (rel === 'studio') return { redirect: SITE_PREFIX + '/studio/' };
  if (rel.startsWith('studio/')) {
    const sub = rel.slice('studio/'.length) || 'index.html';
    const full = path.normalize(path.join(STUDIO_DEMO_DIST, sub));
    if (!full.startsWith(STUDIO_DEMO_DIST)) return null;
    return { full };
  }
  const full = path.normalize(path.join(VIEWER_DIST, rel || 'index.html'));
  if (!full.startsWith(VIEWER_DIST)) return null;
  return { full };
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname === '/favicon.ico') { res.writeHead(204); res.end(); return; }
  const target = resolveStatic(url.pathname);
  if (!target) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('404 ' + url.pathname);
    return;
  }
  if (target.redirect) {
    res.writeHead(301, { location: target.redirect + url.search });
    res.end();
    return;
  }
  try {
    if (target.virtual !== undefined) {
      res.writeHead(200, { 'content-type': MIME['.json'], 'cache-control': 'no-store' });
      res.end(req.method === 'HEAD' ? undefined : target.virtual);
      return;
    }
    let full = target.full;
    if (fs.existsSync(full) && fs.statSync(full).isDirectory()) full = path.join(full, 'index.html');
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('404 ' + url.pathname);
      return;
    }
    const ext = path.extname(full).toLowerCase();
    res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': 'no-cache' });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(full).pipe(res);
  } catch (e) {
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('500 ' + (e && e.message));
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const PORT = server.address().port;
const SITE = `http://127.0.0.1:${PORT}${SITE_PREFIX}`;
console.log('静态站点（模拟 GitHub Pages 子路径）:', SITE + '/studio/');

// ======== 3) 无头 Chrome ========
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

function watch(page, label) {
  const errors = [];
  const failed = [];
  const apiRequests = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push({ text: m.text().slice(0, 400), loc: m.location().url || '' });
  });
  page.on('pageerror', (e) => errors.push({ text: 'pageerror: ' + String(e).slice(0, 400) }));
  page.on('request', (req) => {
    const u = req.url();
    if (u.includes('/api/')) apiRequests.push(u);
  });
  page.on('requestfailed', (req) => failed.push({ url: req.url(), err: req.failure()?.errorText || '' }));
  page.on('response', (res) => {
    if (res.status() >= 400) failed.push({ url: res.url(), status: res.status() });
  });
  return {
    flush() {
      console.log(`${label} console.errors:`, JSON.stringify(errors.slice(0, 8), null, 1));
      if (failed.length) console.log(`${label} failed requests:`, JSON.stringify(failed.slice(0, 8), null, 1));
      return { errors, failed, apiRequests };
    },
  };
}

const page = await browser.newPage();
const studio = watch(page, 'studio');

// ---- 3.1 自动登录 + 默认场景 ----
await page.goto(`${SITE}/studio/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForFunction(() => document.body.dataset.studioReady === '1', { timeout: 90000, polling: 250 });
await sleep(1500);

const initial = await page.evaluate(() => {
  const s = window.__DT_STUDIO__;
  return {
    loggedIn: document.body.dataset.authLoggedIn,
    role: document.body.dataset.authRole,
    sceneId: s.state.scene?.id,
    file: s.state.file,
    nodes: s.state.scene?.nodes?.length,
    validationOk: s.state.validation.ok,
    sceneList: Array.from(s.state.sceneList || []),
    brandSub: document.querySelector('.brand-sub')?.textContent || '',
    hasLoginForm: !!document.querySelector('[data-testid="login-form"]'),
    logoutBtn: !!document.querySelector('[data-testid="logout"]'),
    canvas: !!document.querySelector('canvas'),
    treeItems: document.querySelectorAll('.tree-item').length,
    models: (s.state.models || []).length,
  };
});
check('静态演示版自动登录为演示管理员（不出现登录页）',
  initial.loggedIn === '1' && initial.role === 'admin' && !initial.hasLoginForm && initial.logoutBtn === false,
  JSON.stringify({ loggedIn: initial.loggedIn, role: initial.role }));
check('顶栏标注「静态演示版」', /静态演示版/.test(initial.brandSub), initial.brandSub);
check('默认加载 factory.scene.json（12 节点，校验通过，场景树渲染）',
  initial.file === 'factory.scene.json' && initial.sceneId === 'factory-mvp' && initial.nodes === 12 && initial.validationOk && initial.canvas && initial.treeItems > 0,
  JSON.stringify({ file: initial.file, nodes: initial.nodes, validationOk: initial.validationOk, treeItems: initial.treeItems }));
check('场景下拉为精选示例场景（10 个，无内部/未收录场景）',
  initial.sceneList.length === 10
  && ['factory.scene.json', 'plant-factory-demo.scene.json', 'waterplant.scene.json', 'screen-2d-demo.scene.json', 'animation-v2-demo.scene.json', 'shader-demo.scene.json'].every((f) => initial.sceneList.includes(f))
  && !initial.sceneList.some((f) => /jijing|campus|tenant|__/.test(f)),
  initial.sceneList.join(','));
check('模型库来自演示清单（../models 相对路径，不含内部 jijing 模型）',
  initial.models > 30 && (await page.evaluate(() => window.__DT_STUDIO__.state.models.every((m) => m.url.startsWith('../models/') && !/jijing/.test(m.name)))) === true,
  `models=${initial.models}`);

// 下拉选项 UI 与内部列表一致
const optionCount = await page.evaluate(() => document.querySelectorAll('.scene-select option').length);
check('顶栏场景下拉包含全部示例场景', optionCount >= 9, `options=${optionCount}`);

// ---- 3.2 切换带模型/纹理的示例场景（子路径下资源路径必须命中站点根） ----
const plantLoad = await page.evaluate(async () => {
  const s = window.__DT_STUDIO__;
  const ok = await s.loadSceneFile('plant-factory-demo.scene.json');
  const sc = s.state.scene;
  const gltfs = sc.nodes.filter((n) => n.kind === 'gltf').map((n) => n.gltf.url);
  const tex = (sc.materials || []).flatMap((m) => Object.values(m.textures || {}).filter((v) => typeof v === 'string'));
  return {
    ok,
    file: s.state.file,
    nodeCount: sc.nodes.length,
    gltfs,
    tex,
    texUrl: tex.find((u) => u.includes('concrete')) || '',
    okValidation: s.validateNow().ok,
    errors: (s.state.validation.errors || []).map((e) => ({ path: e.path, message: e.message })),
    warnings: (s.state.validation.warnings || []).map((w) => w.message),
  };
});
check('加载 plant-factory-demo.scene.json：模型/纹理路径转为 ../ 相对形态且校验通过',
  plantLoad.ok === true && plantLoad.file === 'plant-factory-demo.scene.json'
  && plantLoad.gltfs.length === 7 && plantLoad.gltfs.every((u) => u.startsWith('../models/'))
  && plantLoad.texUrl === '../assets/textures/concrete.png'
  && plantLoad.okValidation === true
  && !plantLoad.warnings.some((w) => w.includes('/models/ 资源目录')),
  JSON.stringify({ gltfs: plantLoad.gltfs.slice(0, 2), texUrl: plantLoad.texUrl, errors: plantLoad.errors.slice(0, 2), warnings: plantLoad.warnings.slice(0, 3) }));
await sleep(2500); // 等模型预加载完成

// ---- 3.3 编辑并保存到 localStorage ----
const edit = await page.evaluate(async () => {
  const s = window.__DT_STUDIO__;
  const target = s.state.scene.nodes.find((n) => n.kind === 'gltf').id;
  s.setNodesVisible([target], false);
  await new Promise((r) => setTimeout(r, 120));
  const dirtyBefore = s.state.dirty;
  const saved = await s.saveScene();
  const raw = localStorage.getItem('odts-demo:scene:plant-factory-demo.scene.json');
  const parsed = raw ? JSON.parse(raw) : null;
  return {
    target,
    dirtyBefore,
    saved,
    dirtyAfter: s.state.dirty,
    stored: !!parsed,
    storedVisible: parsed ? parsed.nodes.find((n) => n.id === target)?.visible : null,
    storedModelUrl: parsed ? parsed.nodes.find((n) => n.kind === 'gltf')?.gltf?.url : '',
    storedTexUrl: parsed ? parsed.materials?.[0]?.textures?.albedo : '',
    message: s.state.message,
    lastSavedAt: s.state.lastSavedAt || 0,
  };
});
check('编辑后保存成功并写入 localStorage（规范路径 /models、/assets，不落 ../ 前缀）',
  edit.dirtyBefore === true && edit.saved === true && edit.dirtyAfter === false && edit.stored === true
  && edit.storedVisible === false && edit.storedModelUrl === '/models/plant-floor-f1.glb' && edit.storedTexUrl === '/assets/textures/concrete.png'
  && /浏览器本地/.test(edit.message),
  JSON.stringify({ saved: edit.saved, storedVisible: edit.storedVisible, storedModelUrl: edit.storedModelUrl, storedTexUrl: edit.storedTexUrl, message: edit.message }));

// ---- 3.4 另存为新文件（修改顶栏文件名后保存） ----
const saveAs = await page.evaluate(async () => {
  const s = window.__DT_STUDIO__;
  const prevFile = s.state.file;
  s.state.file = 'demo-copy.scene.json';
  const saved = await s.saveScene();
  const list = Array.from(s.state.sceneList || []);
  const keys = [];
  for (let i = 0; i < localStorage.length; i++) if ((localStorage.key(i) || '').startsWith('odts-demo:scene:')) keys.push(localStorage.key(i));
  return { prevFile, saved, list, keys: keys.sort() };
});
check('另存为 demo-copy.scene.json：写入本地存储并出现在场景列表',
  saveAs.saved === true && saveAs.list.includes('demo-copy.scene.json')
  && saveAs.keys.includes('odts-demo:scene:demo-copy.scene.json') && saveAs.keys.includes('odts-demo:scene:plant-factory-demo.scene.json'),
  JSON.stringify({ saved: saveAs.saved, keys: saveAs.keys }));

// ---- 3.5 刷新后保留（?scene=plant-factory-demo.scene.json 读取本地已保存版本） ----
await page.goto(`${SITE}/studio/?scene=plant-factory-demo.scene.json`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForFunction(() => document.body.dataset.studioReady === '1', { timeout: 90000, polling: 250 });
await sleep(800);
const persisted = await page.evaluate(() => {
  const s = window.__DT_STUDIO__;
  const n = s.state.scene?.nodes?.find((x) => x.kind === 'gltf');
  return {
    file: s.state.file,
    nodeId: n?.id,
    visible: n?.visible,
    validationOk: s.state.validation.ok,
    sceneList: Array.from(s.state.sceneList || []),
    optionCount: document.querySelectorAll('.scene-select option').length,
    selectValue: document.querySelector('.scene-select')?.value,
  };
});
check('刷新后仍从本地存储读取已保存修改（节点可见性保留），另存文件出现在下拉',
  persisted.file === 'plant-factory-demo.scene.json' && persisted.nodeId === edit.target && persisted.visible === false
  && persisted.validationOk === true && persisted.sceneList.includes('demo-copy.scene.json')
  && persisted.selectValue === 'plant-factory-demo.scene.json' && persisted.optionCount >= 11,
  JSON.stringify(persisted));
await sleep(1500);

// ---- 3.6 服务端能力给出明确提示（不走网络、不抛未捕获异常） ----
const unsupported = await page.evaluate(async () => {
  const call = async (p, opts) => {
    const res = await fetch(p, opts);
    return { status: res.status, data: await res.json() };
  };
  const gov = await call('/api/governance/rules');
  const ai = await call('/api/ai/config');
  const an = await call('/api/analysis/trends');
  const sim = await call('/api/simulation/config');
  const rel = await call('/api/releases');
  const up = await call('/api/models?file=x.glb', { method: 'POST', body: 'x' });
  const validate = await call('/api/scene/validate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scene: window.__DT_STUDIO__.state.scene }) });
  return { gov, ai, an, sim, rel, up, validate };
});
check('未包含的服务端能力（治理/分析/仿真/发布/AI/上传）返回明确提示',
  ['gov', 'ai', 'an', 'sim', 'rel', 'up'].every((k) => unsupported[k].data.ok === false && /静态演示版/.test(unsupported[k].data.error || '')),
  JSON.stringify({ gov: unsupported.gov.data.error?.slice(0, 30), ai: unsupported.ai.data.error?.slice(0, 30) }));
check('演示后端提供 /api/scene/validate（纯前端校验的兜底应答）', unsupported.validate.data.ok === true && unsupported.validate.data.valid === true);

// ---- 3.7 Play 模式：iframe 内嵌 Runtime 读取 localStorage 草稿 ----
await page.select('.scene-select', 'factory.scene.json');
await sleep(1500);
await page.click('[data-testid="play"]');
await page.waitForFunction(() => document.body.dataset.playState === 'playing', { timeout: 45000 }).catch(() => {});
const play = await page.evaluate(() => {
  const s = window.__DT_STUDIO__;
  return {
    playState: document.body.dataset.playState,
    stats: document.body.dataset.playStats || '',
    iframeUrl: s.play.state.iframeUrl,
    draftStored: !!localStorage.getItem('odts-demo:scene:__play-draft.json'),
    draftCanonical: (() => {
      try {
        const d = JSON.parse(localStorage.getItem('odts-demo:scene:__play-draft.json') || 'null');
        return d?.nodes?.some((n) => n.gltf && String(n.gltf.url).startsWith('/models/'));
      } catch { return false; }
    })(),
  };
});
check('Play：草稿写入 localStorage（规范路径）且 iframe 指向同源 Runtime demo-local 草稿',
  play.playState === 'playing' && play.draftStored === true
  && play.iframeUrl.startsWith(`${SITE}/?demo=1&embed=1&scene=demo-local:`) && play.iframeUrl.includes('__play-draft.json'),
  JSON.stringify({ playState: play.playState, iframeUrl: play.iframeUrl }));
const playFrame = page.frames().find((f) => f.url().includes('embed=1'));
let frameInfo = null;
if (playFrame) {
  await playFrame.waitForFunction(() => document.body.dataset.sceneReady === '1', { timeout: 45000 }).catch(() => {});
  frameInfo = await playFrame.evaluate(() => ({
    sceneReady: document.body.dataset.sceneReady,
    sceneUrl: document.body.dataset.sceneUrl,
    sceneId: window.__DT_RUNTIME__?.sceneJson?.id || '',
    embed: document.body.classList.contains('embed'),
  }));
}
check('Play 内嵌 Runtime 从草稿加载完成（sceneReady，sceneUrl=demo-local:__play-draft.json）',
  !!frameInfo && frameInfo.sceneReady === '1' && /^demo-local:/.test(frameInfo.sceneUrl || '') && frameInfo.embed === true,
  JSON.stringify(frameInfo));
await page.screenshot({ path: path.join(LOGS, 'pages-studio-demo-play.png') });
await page.click('[data-testid="play-stop"]');
await page.waitForFunction(() => document.body.dataset.playState === 'stopped', { timeout: 10000 }).catch(() => {});
const afterStop = await page.evaluate(() => ({
  playState: document.body.dataset.playState,
  draft: localStorage.getItem('odts-demo:scene:__play-draft.json'),
}));
check('停止 Play 后删除草稿并回到编辑态', afterStop.playState === 'stopped' && afterStop.draft === null);

// ---- 3.8 打开 Runtime 预览（保存并应用 Runtime 的落点）：演示版打开的是同源站点根 + demo-local ----
const runtimeUrl = await page.evaluate(() => {
  // 底栏「打开 Runtime 预览」链接（App.vue computed runtimeUrl）
  return document.querySelector('footer a')?.href || '';
});
check('底栏「打开 Runtime 预览」链接为同源站点根（/OpenDigitalTwinStudio/?demo=1&scene=demo-local:...）',
  runtimeUrl.startsWith(`${SITE}/?demo=1&scene=demo-local:`),
  runtimeUrl);

// 另开页面验证 Runtime 直接加载本地保存的 plant-factory-demo（含模型 + 纹理）
const runtimePage = await browser.newPage();
const runtimeWatcher = watch(runtimePage, 'runtime');
await runtimePage.goto(`${SITE}/?demo=1&scene=demo-local:plant-factory-demo.scene.json`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await runtimePage.waitForFunction(() => document.body.dataset.sceneReady === '1' || /场景加载失败/.test((document.getElementById('bootOverlay')?.textContent || '') + (document.body.innerText || '')), { timeout: 60000 }).catch(() => {});
await sleep(3000);
const rt = await runtimePage.evaluate(() => ({
  ready: document.body.dataset.sceneReady,
  sceneUrl: document.body.dataset.sceneUrl,
  sceneId: window.__DT_RUNTIME__?.sceneJson?.id || '',
  fatal: /场景加载失败/.test((document.getElementById('bootOverlay')?.textContent || '') + (document.body.innerText || '')),
  nodes: window.__DT_RUNTIME__?.sceneJson?.nodes?.length || 0,
}));
const rtFlush = runtimeWatcher.flush();
const rtAssetHits = rtFlush.failed.length === 0;
const textureHit = !rtFlush.failed.some((f) => /assets\/textures/.test(f.url));
check('Runtime 直接打开 demo-local:plant-factory-demo 就绪（读取 localStorage，模型/纹理 200 无失败请求）',
  rt.ready === '1' && /^demo-local:plant-factory-demo/.test(rt.sceneUrl) && !rt.fatal && rtAssetHits && textureHit && rt.sceneId === 'plant-factory-demo',
  JSON.stringify({ ready: rt.ready, sceneUrl: rt.sceneUrl, sceneId: rt.sceneId, nodes: rt.nodes, failed: rtFlush.failed.slice(0, 3) }));
await runtimePage.screenshot({ path: path.join(LOGS, 'pages-studio-demo-runtime.png') });

// Runtime 回退：demo-local:factory.scene.json 本地无保存时读取静态 scenes/factory.scene.json
const fallbackPage = await browser.newPage();
const fallbackWatcher = watch(fallbackPage, 'runtime-fallback');
await fallbackPage.goto(`${SITE}/?demo=1&scene=demo-local:factory.scene.json`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await fallbackPage.waitForFunction(() => document.body.dataset.sceneReady === '1' || /场景加载失败/.test((document.getElementById('bootOverlay')?.textContent || '') + (document.body.innerText || '')), { timeout: 60000 }).catch(() => {});
const fb = await fallbackPage.evaluate(() => ({
  ready: document.body.dataset.sceneReady,
  sceneId: window.__DT_RUNTIME__?.sceneJson?.id || '',
  sceneUrl: document.body.dataset.sceneUrl || '',
  fatal: /场景加载失败/.test((document.getElementById('bootOverlay')?.textContent || '') + (document.body.innerText || '')),
}));
const fbFlush = fallbackWatcher.flush();
check('Runtime demo-local 回退：本地未保存的示例场景读取静态 scenes/factory.scene.json 正常就绪',
  fb.ready === '1' && !fb.fatal && fb.sceneId === 'factory-mvp' && fbFlush.failed.length === 0,
  JSON.stringify(fb));
await fallbackPage.close();

// ---- 3.9 截图与收尾 ----
await page.goto(`${SITE}/studio/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForFunction(() => document.body.dataset.studioReady === '1', { timeout: 60000, polling: 250 }).catch(async (e) => {
  console.log('final studio reload timeout:', e.message);
  try { console.log('final state:', await page.evaluate(() => JSON.stringify({ url: location.href, ready: document.body.dataset.studioReady, loggedIn: document.body.dataset.authLoggedIn, title: document.title, app: !!document.querySelector('#app')?.children.length }))); } catch (_) { /* ignore */ }
});
await sleep(2000);
await page.screenshot({ path: path.join(LOGS, 'pages-studio-demo.png') });

const sFlush = studio.flush();
const finalReady = await page.evaluate(() => document.body.dataset.studioReady === '1').catch(() => false);
check('重新打开 /studio/（已有本地保存场景）仍正常就绪', finalReady === true);
check('全程没有任何真实 /api 网络请求（全部由浏览器内演示后端应答）', sFlush.apiRequests.length === 0, JSON.stringify(sFlush.apiRequests.slice(0, 5)));
check('Studio 无 console 错误 / 无 pageerror', sFlush.errors.length === 0, JSON.stringify(sFlush.errors.slice(0, 4)));
check('Studio 静态资源无 4xx/5xx / 加载失败', sFlush.failed.length === 0, JSON.stringify(sFlush.failed.slice(0, 4)));

await browser.close();
await new Promise((resolve) => server.close(resolve));

fs.writeFileSync(path.join(LOGS, 'verify-pages-studio-demo.json'), JSON.stringify({ results, generatedAt: new Date().toISOString() }, null, 2) + '\n', 'utf8');
console.log(`\n== 汇总：${results.length - failures}/${results.length} 通过 ==`);
if (failures) {
  console.error(`FAIL（${failures} 项未通过）`);
  process.exit(1);
}
console.log('PASS');
