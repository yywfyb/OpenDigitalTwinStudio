// P4-M6 发布中心 + Web 静态导出 E2E。
// 运行：node tools/verify/verify-release.mjs
// 前置：Studio 5190 已启动（本脚本会触发 viewer 生产构建）。
// 覆盖：发布面板/目标选择、表单校验（版本非法）、构建任务实时日志、历史记录、
//      zip 下载/解压/包结构、静态托管 + 无头运行（runtime-config / demo / glTF）、
//      缺资源失败并列出、删除记录、API 非白名单校验。
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { setupStudioAuth, setCdpCookie } from './lib/studio-auth.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOGS = path.join(ROOT, 'logs');
const PROFILE = path.join(LOGS, 'chrome-p4m6');
const PORT = 9223;
const STUDIO_BASE = 'http://127.0.0.1:5190';
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PUBLIC_SCENES = path.join(ROOT, 'viewer', 'public', 'scenes');
const DIST_SCENES = path.join(ROOT, 'viewer', 'dist', 'scenes');
const MISSING_FILE = 'release-missing.scene.json';
const TEST_NAME = 'E2E 发布包';
const RELEASE_VERSION = '1.0.0';
const requireStudio = createRequire(path.join(ROOT, 'studio', 'package.json'));
const AdmZip = requireStudio('adm-zip');

const results = [];
let failures = 0;
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  · ' + detail : ''}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const exists = (p) => fs.existsSync(p);

fs.mkdirSync(LOGS, { recursive: true });

// 权限管理 v1：登录 Studio（宿主 fetch 自动带会话；CDP 注入 Cookie）
const AUTH = await setupStudioAuth();
fs.rmSync(PROFILE, { recursive: true, force: true });
const PKG_DIR = path.join(LOGS, 'p4m6-package');
const PKG_ZIP = path.join(LOGS, 'p4m6-release.zip');
fs.rmSync(PKG_DIR, { recursive: true, force: true });
fs.rmSync(PKG_ZIP, { force: true });

// ======== 准备：缺资源测试场景（schema 合法，仅资源不存在） ========
async function apiScene(file) {
  const res = await fetch(`${STUDIO_BASE}/api/scene?file=${encodeURIComponent(file)}`);
  return res.json();
}
const base = await apiScene('animation-demo.scene.json');
if (!base.ok) throw new Error('无法读取 animation-demo.scene.json: ' + base.error);
const missingScene = JSON.parse(JSON.stringify(base.scene));
missingScene.id = 'release-missing';
const replaceGltf = (nodes) => {
  for (const node of nodes || []) {
    if (node.kind === 'gltf' && node.gltf) node.gltf.url = '/models/__missing__.glb';
    replaceGltf(node.children);
  }
};
replaceGltf(missingScene.nodes);
fs.mkdirSync(PUBLIC_SCENES, { recursive: true });
fs.writeFileSync(path.join(PUBLIC_SCENES, MISSING_FILE), JSON.stringify(missingScene, null, 2) + '\n', 'utf8');
fs.rmSync(path.join(DIST_SCENES, MISSING_FILE), { force: true });
console.log('缺资源测试场景已写入:', MISSING_FILE);

// ======== 清理上一次 E2E 记录（保留真实发布记录） ========
const releaseFetch = async (p, opts) => (await fetch(STUDIO_BASE + p, opts)).json();
const initialList = await releaseFetch('/api/releases');
for (const job of initialList.jobs || []) {
  if (String(job.name || '').startsWith('E2E') && job.status !== 'running' && job.status !== 'pending') {
    await fetch(`${STUDIO_BASE}/api/releases?id=${encodeURIComponent(job.id)}`, { method: 'DELETE' });
  }
}

// ======== API 白名单校验（不产生任务） ========
const jobsCountBeforeApi = (await releaseFetch('/api/releases')).jobs.length;
const apiCases = await (async () => {
  const post = async (payload) => {
    const res = await fetch(`${STUDIO_BASE}/api/releases`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return { status: res.status, body: await res.json() };
  };
  const basePayload = {
    target: 'web', scene: 'animation-demo.scene.json', version: '1.0.0',
    name: 'API 校验', tbRest: 'http://localhost:8080', tbWs: 'ws://localhost:8080/api/ws',
  };
  return {
    exe: await post({ ...basePayload, target: 'exe' }),
    version: await post({ ...basePayload, version: '../bad' }),
    scene: await post({ ...basePayload, scene: '..\\evil.json' }),
    url: await post({ ...basePayload, tbRest: 'javascript:alert(1)' }),
  };
})();
check('API：非 Web 目标被拒绝（EXE 后续接入）',
  apiCases.exe.status === 400 && /Web/.test(apiCases.exe.body.error || ''), JSON.stringify(apiCases.exe.body));
check('API：非法版本号被拒绝',
  apiCases.version.status === 400 && /版本号/.test(apiCases.version.body.error || ''), JSON.stringify(apiCases.version.body));
check('API：非法场景路径被拒绝（路径穿越）',
  apiCases.scene.status === 400 && /场景/.test(apiCases.scene.body.error || ''), JSON.stringify(apiCases.scene.body));
check('API：非法服务地址被拒绝（javascript:）',
  apiCases.url.status === 400 && /地址/.test(apiCases.url.body.error || ''), JSON.stringify(apiCases.url.body));
check('API：校验失败不产生构建任务',
  (await releaseFetch('/api/releases')).jobs.length === jobsCountBeforeApi,
  JSON.stringify({ before: jobsCountBeforeApi }));

// ======== 静态服务器（模拟 Nginx / 任意静态托管） ========
function serveDir(rootDir) {
  const types = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
    '.svg': 'image/svg+xml', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json',
    '.bin': 'application/octet-stream', '.woff2': 'font/woff2', '.wasm': 'application/wasm',
  };
  const server = http.createServer((req, res) => {
    try {
      let p = decodeURIComponent(new URL(req.url || '/', 'http://127.0.0.1').pathname);
      if (p === '/') p = '/index.html';
      const full = path.resolve(rootDir, '.' + p);
      if (!full.startsWith(rootDir + path.sep)) {
        res.statusCode = 403;
        return res.end('forbidden');
      }
      if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
        res.statusCode = 404;
        return res.end('not found');
      }
      res.setHeader('Content-Type', types[path.extname(full).toLowerCase()] || 'application/octet-stream');
      res.setHeader('Cache-Control', 'no-store');
      res.end(fs.readFileSync(full));
    } catch {
      res.statusCode = 500;
      res.end('error');
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

// ======== Chrome CDP ========
const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${PROFILE}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  '--hide-scrollbars',
  '--autoplay-policy=no-user-gesture-required',
  '--window-size=1600,1000',
  'about:blank',
], { stdio: 'ignore' });

async function waitJson(url, tries = 60) {
  for (let i = 0; i < tries; i += 1) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch { /* Chrome 启动中 */ }
    await sleep(250);
  }
  throw new Error('Chrome DevTools 未就绪: ' + url);
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.errors = [];
    this.netFails = [];
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (!msg.id && msg.method === 'Runtime.exceptionThrown') {
        this.errors.push(String(msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || '').slice(0, 400));
        if (this.errors.length > 40) this.errors.shift();
      }
      if (!msg.id && msg.method === 'Network.responseReceived') {
        const r = msg.params?.response || {};
        const url = String(r.url || '');
        if (r.status >= 400 && !/\/favicon\.ico/i.test(url)) {
          this.netFails.push({ url, status: r.status });
          if (this.netFails.length > 40) this.netFails.shift();
        }
      }
      if (!msg.id && msg.method === 'Network.loadingFailed' && msg.params?.errorText !== 'net::ERR_ABORTED') {
        this.netFails.push({ url: String(msg.params?.requestId || ''), status: msg.params?.errorText || 'failed' });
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
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error('CDP 超时: ' + method));
        }
      }, 30000);
    });
  }
}

async function evalExpr(cdp, expr) {
  const res = await cdp.send('Runtime.evaluate', {
    expression: expr, awaitPromise: true, returnByValue: true, userGesture: true,
  });
  if (res.exceptionDetails) {
    throw new Error('页面脚本异常: ' + (res.exceptionDetails.exception?.description || res.exceptionDetails.text));
  }
  return res.result?.value;
}

async function waitFor(cdp, expr, timeoutMs = 40000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      if (await evalExpr(cdp, expr)) return true;
    } catch { /* 导航中 */ }
    await sleep(250);
  }
  return false;
}

async function screenshot(cdp, name) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  const file = path.join(LOGS, name);
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
  console.log('SHOT  ' + file);
  return file;
}

function setFormValue(selector, value) {
  return `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`;
}

let cdp;
let staticServer = null;
let successJob = null;
let failedJob = null;
try {
  const targets = await waitJson(`http://127.0.0.1:${PORT}/json/list`);
  const page = targets.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', reject);
  });
  cdp = new CDP(ws);
  await cdp.send('Page.enable');
    await setCdpCookie(cdp, AUTH.sid);
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');

  // ======== 1) Studio：发布面板 ========
  await cdp.send('Page.navigate', { url: `${STUDIO_BASE}/?scene=animation-demo.scene.json` });
  const ready = await waitFor(cdp, `document.body.dataset.studioReady === '1' && !!window.__DT_STUDIO__`);
  check('Studio 载入（animation-demo）', ready);

  await evalExpr(cdp, `window.__DT_STUDIO__.state.tab = 'release'`);
  const panel = await waitFor(cdp, `!!document.querySelector('[data-testid=release-panel]')`, 8000);
  const panelInfo = await evalExpr(cdp, `(() => ({
    targets: document.querySelectorAll('.release-target').length,
    webActive: document.querySelector('[data-testid=release-target-web]')?.classList.contains('active'),
    exeDisabled: document.querySelector('[data-testid=release-target-exe]')?.disabled,
    scene: document.querySelector('[data-testid=release-scene]')?.value,
    demo: document.querySelector('[data-testid=release-demo]')?.checked,
    includeAssets: document.querySelector('[data-testid=release-include-assets]')?.checked,
    hasHistory: !!document.querySelector('[data-testid=release-jobs]'),
    hasLog: document.body.dataset.releases !== undefined,
  }))()`);
  check('发布面板渲染（Web 可用 / EXE·Android·iOS 占位禁用 / 场景+构建历史）',
    panel && panelInfo.targets === 4 && panelInfo.webActive && panelInfo.exeDisabled &&
    panelInfo.scene === 'animation-demo.scene.json' && panelInfo.hasHistory,
    JSON.stringify(panelInfo));
  await screenshot(cdp, 'p4m6-release-panel.png');

  // ======== 2) 表单校验：版本号非法（UI 就地报错，不产生任务） ========
  await evalExpr(cdp, setFormValue('[data-testid=release-version]', 'bad version!'));
  const jobsBefore = await evalExpr(cdp, `document.querySelectorAll('[data-testid=release-job]').length`);
  await evalExpr(cdp, `document.querySelector('[data-testid=release-build]').click()`);
  const badVersionShown = await waitFor(cdp,
    `(document.querySelector('[data-testid=release-message]')?.textContent || '').includes('版本号')`, 6000);
  const jobsAfterBad = await evalExpr(cdp, `document.querySelectorAll('[data-testid=release-job]').length`);
  check('UI：非法版本号就地报错（不创建任务）', badVersionShown && jobsAfterBad === jobsBefore,
    JSON.stringify({ jobsBefore, jobsAfterBad }));
  await evalExpr(cdp, setFormValue('[data-testid=release-version]', RELEASE_VERSION));

  // ======== 3) 构建 Web 发布包（demo + 自定义服务地址） ========
  await evalExpr(cdp, setFormValue('[data-testid=release-name]', TEST_NAME));
  await evalExpr(cdp, setFormValue('[data-testid=release-tb-rest]', 'http://127.0.0.1:8080'));
  await evalExpr(cdp, setFormValue('[data-testid=release-tb-ws]', 'ws://127.0.0.1:8080/api/ws'));
  await evalExpr(cdp, setFormValue('[data-testid=release-mqtt]', 'ws://127.0.0.1:8083/mqtt'));
  await evalExpr(cdp, `(() => {
    const el = document.querySelector('[data-testid=release-demo]');
    if (el && !el.checked) el.click();
    return el?.checked;
  })()`);
  const formOk = await evalExpr(cdp, `(() => ({
    name: document.querySelector('[data-testid=release-name]')?.value,
    version: document.querySelector('[data-testid=release-version]')?.value,
    demo: document.querySelector('[data-testid=release-demo]')?.checked,
  }))()`);
  check('表单填写（名称/版本/demo/服务地址）',
    formOk.name === TEST_NAME && formOk.version === RELEASE_VERSION && formOk.demo === true,
    JSON.stringify(formOk));

  await evalExpr(cdp, `document.querySelector('[data-testid=release-build]').click()`);
  const jobStarted = await waitFor(cdp,
    `['pending','running'].includes(document.querySelector('[data-testid=release-job]')?.dataset.status || '')`, 15000);
  check('构建任务进入队列（pending/running）', jobStarted);

  const built = await waitFor(cdp, `(() => {
    const st = document.querySelector('[data-testid=release-status]')?.textContent.trim();
    const log = document.querySelector('[data-testid=release-log]')?.textContent || '';
    return st === '成功' && /构建完成/.test(log) && /Viewer 生产包/.test(log);
  })()`, 180000);
  const builtInfo = await evalExpr(cdp, `(() => ({
    status: document.querySelector('[data-testid=release-status]')?.textContent.trim(),
    id: document.body.dataset.releaseId,
    log: document.querySelector('[data-testid=release-log]')?.textContent || '',
  }))()`);
  check('Web 发布构建成功（实时日志可见）',
    built && /构建完成/.test(builtInfo.log) && /Viewer 生产包/.test(builtInfo.log),
    JSON.stringify({ status: builtInfo.status, id: builtInfo.id, tail: builtInfo.log.slice(-160) }));
  if (!built) throw new Error('构建未成功，终止后续验证');
  successJob = (await releaseFetch(`/api/releases/status?id=${encodeURIComponent(builtInfo.id)}`)).job;

  check('发布配置注入（defaultScene / demo / TB 地址 / 版本 / 标题）',
    successJob.config?.defaultScene === 'scenes/animation-demo.scene.json' &&
    successJob.config?.demo === true &&
    successJob.config?.tbRest === 'http://127.0.0.1:8080' &&
    successJob.config?.tbWs === 'ws://127.0.0.1:8080/api/ws' &&
    successJob.config?.mqttWs === 'ws://127.0.0.1:8083/mqtt' &&
    successJob.config?.version === RELEASE_VERSION &&
    successJob.config?.title === TEST_NAME,
    JSON.stringify(successJob.config));

  await evalExpr(cdp, `document.querySelector('[data-testid=release-log]')?.scrollIntoView({ block: 'center' })`);
  await sleep(500);
  await screenshot(cdp, 'p4m6-build-log.png');

  // ======== 4) 缺资源失败路径（场景校验通过、资源检查失败并列出） ========
  await evalExpr(cdp, setFormValue('[data-testid=release-scene]', MISSING_FILE));
  await evalExpr(cdp, `document.querySelector('[data-testid=release-build]').click()`);
  // 缺资源构建在服务端几乎瞬时失败，面板 1.5s 轮询会把 pending 直接刷成 失败（250ms 的 DOM 轮询约有 1/6 概率完全错过 pending）。
  // 因此「任务进入队列」= DOM 出现 pending/running，或等价的 API 证据：新任务记录 startedAt 非空 且 构建日志含队列进入行
  const failStartedDom = await waitFor(cdp,
    `['pending','running'].includes(document.querySelector('[data-testid=release-job]')?.dataset.status || '')`, 3000);
  let failStartedApi = null;
  if (!failStartedDom) {
    const apiT0 = Date.now();
    while (Date.now() - apiT0 < 15000) {
      const list = await releaseFetch('/api/releases');
      const job = (list.jobs || []).find((j) => j.id !== successJob.id && j.scene === MISSING_FILE);
      if (job && job.startedAt && job.status === 'failed') {
        const logData = await releaseFetch(`/api/releases/log?id=${encodeURIComponent(job.id)}`);
        failStartedApi = { id: job.id, startedAt: job.startedAt, queuedLog: String(logData.log || '').includes('任务已进入构建队列（并发 1）') };
        if (failStartedApi.queuedLog) break;
      }
      await sleep(250);
    }
  }
  const failStarted = failStartedDom || !!(failStartedApi && failStartedApi.queuedLog);
  const failed = await waitFor(cdp,
    `document.querySelector('[data-testid=release-status]')?.textContent.trim() === '失败'`, 90000);
  // 失败构建可能快于面板 1.5s 轮询（错过 running 阶段时日志区不会自动刷新）：
  // 先点一次用户可见的「刷新日志」，再轮询等待错误文本 + 缺失文件列表 + 日志一起就绪
  await evalExpr(cdp, `(() => {
    const btn = [...document.querySelectorAll('.release-actions button')].find((b) => b.textContent.includes('刷新日志'));
    btn?.click();
    return !!btn;
  })()`);
  const failUiOk = await waitFor(cdp, `(() => {
    const error = document.querySelector('[data-testid=release-error]')?.textContent || '';
    const details = document.querySelector('[data-testid=release-error-details]')?.textContent || '';
    const log = document.querySelector('[data-testid=release-log]')?.textContent || '';
    return /资源缺失/.test(error) && details.includes('/models/__missing__.glb') && /资源缺失/.test(log);
  })()`, 10000);
  const failInfo = await evalExpr(cdp, `(() => ({
    status: document.querySelector('[data-testid=release-status]')?.textContent.trim(),
    error: document.querySelector('[data-testid=release-error]')?.textContent || '',
    details: document.querySelector('[data-testid=release-error-details]')?.textContent || '',
    log: document.querySelector('[data-testid=release-log]')?.textContent || '',
    id: document.body.dataset.releaseId,
  }))()`);
  check('缺资源构建失败（UI 显示错误 + 缺失文件列表）',
    failStarted && failed && failUiOk,
    JSON.stringify({
      status: failInfo.status, error: failInfo.error.slice(0, 120), details: failInfo.details.slice(0, 120),
      failStartedDom, failStartedApi, failed, failUiOk, logTail: failInfo.log.slice(-160),
    }));
  failedJob = (await releaseFetch(`/api/releases/status?id=${encodeURIComponent(failInfo.id)}`)).job;
  check('失败任务记录完整（errorDetails 列出缺失文件）',
    failedJob.status === 'failed' &&
    (failedJob.errorDetails || []).some((e) => String(e.path).includes('__missing__.glb')),
    JSON.stringify(failedJob.errorDetails?.slice(0, 3)));

  // ======== 5) 历史记录：截图 + 删除失败记录（成功记录保留） ========
  await evalExpr(cdp, `document.querySelector('.release-history-head')?.scrollIntoView({ block: 'start' })`);
  await sleep(500);
  await screenshot(cdp, 'p4m6-history.png');
  const historyInfo = await evalExpr(cdp, `(() => ({
    rows: document.querySelectorAll('[data-testid=release-job]').length,
    successRows: document.querySelectorAll('[data-testid=release-job][data-status=success]').length,
    failedRows: document.querySelectorAll('[data-testid=release-job][data-status=failed]').length,
    downloadButtons: document.querySelectorAll('[data-testid=release-download]').length,
  }))()`);
  check('构建历史渲染（成功/失败/下载按钮）',
    historyInfo.rows >= 2 && historyInfo.successRows >= 1 && historyInfo.failedRows >= 1 && historyInfo.downloadButtons >= 1,
    JSON.stringify(historyInfo));

  await evalExpr(cdp, `window.confirm = () => true`);
  await evalExpr(cdp, `(() => {
    const row = document.querySelector('[data-testid=release-job][data-status=failed]');
    row?.querySelector('[data-testid=release-delete]')?.click();
    return !!row;
  })()`);
  const deleted = await waitFor(cdp, `document.querySelectorAll('[data-testid=release-job][data-status=failed]').length === 0`, 10000);
  const listAfterDelete = await releaseFetch('/api/releases');
  check('删除失败记录（产物/日志一并清理）',
    deleted && !(listAfterDelete.jobs || []).some((j) => j.id === failedJob.id),
    JSON.stringify({ deleted, remaining: (listAfterDelete.jobs || []).length }));

  // ======== 6) 下载 zip + 解压 + 包结构 ========
  const dlRes = await fetch(`${STUDIO_BASE}${successJob.downloadUrl}`);
  const dlBuf = Buffer.from(await dlRes.arrayBuffer());
  fs.writeFileSync(PKG_ZIP, dlBuf);
  const disposition = dlRes.headers.get('content-disposition') || '';
  check('zip 下载（Content-Disposition / 大小）',
    dlRes.ok && /attachment/.test(disposition) && dlBuf.length > 1024 * 1024,
    JSON.stringify({ status: dlRes.status, bytes: dlBuf.length, disposition }));
  const zip = new AdmZip(PKG_ZIP);
  zip.extractAllTo(PKG_DIR, true);
  const entries = zip.getEntries().map((e) => e.entryName);
  const config = readJson(path.join(PKG_DIR, 'runtime-config.json'));
  const manifest = readJson(path.join(PKG_DIR, 'manifest.json'));
  const jsEntries = entries.filter((n) => /^assets\/.+\.js$/.test(n));
  check('包结构（index.html / assets / scenes / models / schemas / config / manifest）',
    exists(path.join(PKG_DIR, 'index.html')) &&
    jsEntries.length > 0 &&
    exists(path.join(PKG_DIR, 'scenes', 'animation-demo.scene.json')) &&
    exists(path.join(PKG_DIR, 'models', 'pulse.gltf')) &&
    exists(path.join(PKG_DIR, 'schemas', 'scene.schema.json')) &&
    exists(path.join(PKG_DIR, 'assets', 'textures', 'tex-mxivfq42-bnaoqw.png')),
    JSON.stringify({ entries: entries.length, js: jsEntries.length }));
  check('manifest 元信息（版本/场景/构建时间/git 可选/目标）',
    manifest.schema === 'dt-release-manifest@1' && manifest.target === 'web' &&
    manifest.version === RELEASE_VERSION && manifest.scene === 'animation-demo.scene.json' &&
    !!manifest.buildTime && manifest.git === null && manifest.fileCount > 100,
    JSON.stringify({ version: manifest.version, scene: manifest.scene, buildTime: manifest.buildTime, files: manifest.fileCount }));
  check('runtime-config.json（默认场景 / demo / 注入地址）',
    config.schema === 'dt-runtime-config@1' &&
    config.defaultScene === 'scenes/animation-demo.scene.json' && config.demo === true &&
    config.tbRest === 'http://127.0.0.1:8080' && config.releaseId === successJob.id,
    JSON.stringify(config));

  // ======== 7) 静态托管 + 无头运行 ========
  const served = await serveDir(PKG_DIR);
  staticServer = served.server;
  const staticBase = `http://127.0.0.1:${served.port}`;
  cdp.netFails = [];
  await cdp.send('Page.navigate', { url: staticBase + '/' });
  const staticReady = await waitFor(cdp,
    `document.body.dataset.sceneReady === '1' && !!window.__DT_RUNTIME__`, 60000);
  check('静态包可直接运行（index + bundle + schemas + scene）', staticReady,
    staticReady ? '' : JSON.stringify({ errors: cdp.errors.slice(-3), net: cdp.netFails.slice(-5) }));

  await waitFor(cdp, `
    document.body.dataset.gltfLoaded === document.body.dataset.gltfNodes &&
    Number(document.body.dataset.gltfLoaded) > 0
  `, 40000);
  await waitFor(cdp,
    `(document.getElementById('statusText')?.textContent || '').includes('本地模拟数据')`, 20000);
  const runtime = await evalExpr(cdp, `(() => {
    const R = window.__DT_RUNTIME__;
    return {
      title: document.title,
      sceneId: document.body.dataset.sceneId,
      sceneUrl: document.body.dataset.sceneUrl,
      nodes: document.body.dataset.nodes,
      gltfNodes: document.body.dataset.gltfNodes,
      gltfLoaded: document.body.dataset.gltfLoaded,
      status: document.getElementById('statusText')?.textContent || '',
      config: R?.config || null,
      resolved: window.__DT_CONFIG_RESOLVED__ || null,
      canvas: (() => { const c = document.querySelector('canvas'); return !!c && c.width > 0; })(),
      meshes: R?.scene?.meshes?.length || 0,
    };
  })()`);
  check('Runtime 读取包内 runtime-config（标题/默认场景/服务地址/demo）',
    runtime.title === TEST_NAME &&
    runtime.config?.releaseId === successJob.id &&
    runtime.config?.defaultScene === 'scenes/animation-demo.scene.json' &&
    runtime.config?.tbRest === 'http://127.0.0.1:8080' &&
    runtime.resolved?.demo === true,
    JSON.stringify({ title: runtime.title, sceneUrl: runtime.sceneUrl, config: runtime.config?.releaseId }));
  check('默认场景自动加载（无需 ?scene 参数）',
    runtime.sceneId === 'animation-demo' && runtime.sceneUrl === 'scenes/animation-demo.scene.json',
    JSON.stringify({ sceneId: runtime.sceneId, sceneUrl: runtime.sceneUrl }));
  check('glTF 模型资源可用 + demo 数据源 + 画布渲染',
    Number(runtime.gltfLoaded) > 0 && runtime.gltfLoaded === runtime.gltfNodes &&
    /本地模拟数据/.test(runtime.status) && runtime.canvas && runtime.meshes > 0,
    JSON.stringify({ gltf: runtime.gltfLoaded + '/' + runtime.gltfNodes, status: runtime.status, meshes: runtime.meshes }));
  check('静态托管无 4xx/5xx 资源请求',
    cdp.netFails.length === 0,
    JSON.stringify(cdp.netFails.slice(0, 8)));
  await sleep(800);
  await screenshot(cdp, 'p4m6-static-runtime.png');
} catch (e) {
  check('E2E 执行异常', false, e.message);
  console.error(e);
} finally {
  try { staticServer?.close(); } catch { /* ignore */ }
  fs.rmSync(path.join(PUBLIC_SCENES, MISSING_FILE), { force: true });
  fs.rmSync(path.join(DIST_SCENES, MISSING_FILE), { force: true });
  if (process.env.KEEP) {
    console.log('KEEP=1：保留发布记录/下载包/解压目录');
  } else {
    fs.rmSync(PKG_DIR, { recursive: true, force: true });
    fs.rmSync(PKG_ZIP, { force: true });
    // 保留成功的 Web 发布记录（供 Studio 历史展示），清理失败记录
    try {
      const jobs = (await releaseFetch('/api/releases')).jobs || [];
      for (const job of jobs) {
        if (job.status === 'failed' && String(job.name || '').startsWith('E2E')) {
          await fetch(`${STUDIO_BASE}/api/releases?id=${encodeURIComponent(job.id)}`, { method: 'DELETE' });
        }
      }
    } catch { /* ignore */ }
  }
  try { cdp?.ws?.close(); } catch { /* ignore */ }
  chrome.kill();
}

console.log(`\n===== P4-M6 发布中心 + Web 静态导出 E2E：${results.length - failures}/${results.length} 通过 =====`);
if (failures) {
  console.log('失败项：');
  for (const r of results.filter((x) => !x.ok)) console.log(' -', r.name, r.detail);
  process.exit(1);
}
