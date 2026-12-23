// 视觉轨 ⑤ 桌面端（Tauri v2）验证：静态配置/产物校验 + WebView2 CDP 冒烟。
// 运行：node tools/verify/verify-desktop.mjs [--static-only] [--exe <path>]
// 前置：已执行 npm --prefix desktop install 与 npm --prefix desktop run build:exe / build:msi。
// 说明：冒烟阶段以 WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS 打开 WebView2 调试端口，用 Node 内置 WebSocket 直连
//       page 级 CDP（WebView2 不暴露 browser 级 Target 域，puppeteer.connect 不可用），
//       校验桌面端离线加载内置 frontend 产物（runtime-config.json 为 dt-runtime-config@1 / target=desktop）、
//       场景渲染就绪、无控制台错误、未访问本地 dev 服务，并截图到 logs/desktop-smoke.png。
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DESKTOP = path.join(ROOT, 'desktop');
const SRC_TAURI = path.join(DESKTOP, 'src-tauri');
const FRONTEND = path.join(DESKTOP, 'frontend');
const LOGS = path.join(ROOT, 'logs');
const PORT = Number(process.env.DESKTOP_CDP_PORT || 9229);
const STATIC_ONLY = process.argv.includes('--static-only');
const EXE_ARG = process.argv.includes('--exe') ? process.argv[process.argv.indexOf('--exe') + 1] : '';

fs.mkdirSync(LOGS, { recursive: true });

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

function findExe() {
  const candidates = [
    EXE_ARG,
    process.env.DESKTOP_EXE || '',
    path.join(SRC_TAURI, 'target', 'release', 'OpenDigitalTwinStudio.exe'),
    path.join(SRC_TAURI, 'target', 'release', 'odts-desktop.exe'),
    path.join(SRC_TAURI, 'target', 'release', 'dt-desktop.exe'),
  ].filter(Boolean);
  for (const c of candidates) {
    if (exists(c)) return path.resolve(c);
  }
  return '';
}

function findInstaller() {
  // 默认目标为 MSI（bundle/msi/*.msi）；NSIS 为可选目标（bundle/nsis/*-setup.exe），存在时也一并报告
  const dirs = [
    { dir: path.join(SRC_TAURI, 'target', 'release', 'bundle', 'msi'), re: /\.msi$/i },
    { dir: path.join(SRC_TAURI, 'target', 'release', 'bundle', 'nsis'), re: /setup\.exe$/i },
  ];
  for (const { dir, re } of dirs) {
    if (!exists(dir)) continue;
    const hit = fs.readdirSync(dir).find((f) => re.test(f));
    if (hit) return path.join(dir, hit);
  }
  return '';
}

// ======== A. 静态校验：配置 / 约定 / 图标 / Cargo ========
let conf = null;
let desktopPkg = null;
let cargoToml = '';
try {
  conf = readJson(path.join(SRC_TAURI, 'tauri.conf.json'));
  desktopPkg = readJson(path.join(DESKTOP, 'package.json'));
  cargoToml = fs.readFileSync(path.join(SRC_TAURI, 'Cargo.toml'), 'utf8');
} catch (e) {
  check('可读取 desktop 配置文件（tauri.conf.json / package.json / Cargo.toml）', false, e.message);
}

if (conf && desktopPkg) {
  check('tauri.conf.json：productName=OpenDigitalTwinStudio / identifier=cn.opendigitaltwinstudio.desktop',
    conf.productName === 'OpenDigitalTwinStudio' && conf.identifier === 'cn.opendigitaltwinstudio.desktop',
    JSON.stringify({ productName: conf.productName, identifier: conf.identifier }));

  const cargoVer = (cargoToml.match(/^\s*version\s*=\s*"([^"]+)"/m) || [])[1];
  check('版本三处一致（tauri.conf.json / desktop/package.json / Cargo.toml）',
    conf.version === desktopPkg.version && cargoVer === desktopPkg.version,
    JSON.stringify({ tauri: conf.version, pkg: desktopPkg.version, cargo: cargoVer }));

  check('frontendDist 指向 ../frontend，bundle 目标含 msi，主窗口 label=main 且标题含 OpenDigitalTwinStudio',
    conf.build?.frontendDist === '../frontend' &&
      Array.isArray(conf.bundle?.targets) && conf.bundle.targets.includes('msi') &&
      conf.app?.windows?.[0]?.label === 'main' &&
      /OpenDigitalTwinStudio/.test(conf.app?.windows?.[0]?.title || ''),
    JSON.stringify({ frontendDist: conf.build?.frontendDist, targets: conf.bundle?.targets, title: conf.app?.windows?.[0]?.title }));

  check('Cargo.toml：tauri v2 依赖 + tauri-build + custom-protocol 特性',
    /tauri-build\s*=\s*\{\s*version\s*=\s*"2"/.test(cargoToml) &&
      /^tauri\s*=\s*\{\s*version\s*=\s*"2"/m.test(cargoToml) &&
      /custom-protocol\s*=\s*\[\s*"tauri\/custom-protocol"\s*\]/.test(cargoToml));

  const capFile = path.join(SRC_TAURI, 'capabilities', 'default.json');
  let cap = null;
  try { cap = readJson(capFile); } catch { /* 下方断言失败并给出原因 */ }
  check('capabilities/default.json：仅 core:default 权限且绑定 main 窗口（不授予 fs/shell/http）',
    !!cap && Array.isArray(cap.windows) && cap.windows.includes('main') &&
      Array.isArray(cap.permissions) && cap.permissions.length === 1 && cap.permissions[0] === 'core:default',
    JSON.stringify(cap && { windows: cap.windows, permissions: cap.permissions }));

  const iconNames = ['32x32.png', '128x128.png', '128x128@2x.png', 'icon.ico', 'icon.png', 'source.png'];
  const missingIcons = iconNames.filter((n) => !exists(path.join(SRC_TAURI, 'icons', n)));
  let icoOk = false;
  try {
    const head = fs.readFileSync(path.join(SRC_TAURI, 'icons', 'icon.ico')).subarray(0, 4);
    icoOk = head[0] === 0 && head[1] === 0 && head[2] === 1 && head[3] === 0;
  } catch { /* ignore */ }
  check('icons：Windows 所需图标齐全且 icon.ico 头部合法', missingIcons.length === 0 && icoOk,
    JSON.stringify({ missingIcons, icoOk }));

  // ======== B. frontend 组装产物（prepare-frontend.mjs 生成，runtime-config 约定） ========
  const feIndex = path.join(FRONTEND, 'index.html');
  const feConfigFile = path.join(FRONTEND, 'runtime-config.json');
  const feManifestFile = path.join(FRONTEND, 'desktop-manifest.json');
  let feConfig = null;
  let feManifest = null;
  try {
    feConfig = readJson(feConfigFile);
    feManifest = readJson(feManifestFile);
  } catch { /* 下方给出失败详情 */ }
  const sceneFile = feConfig ? path.join(FRONTEND, String(feConfig.defaultScene || '')) : '';
  check('frontend：index.html + runtime-config.json（dt-runtime-config@1 / target=desktop / demo=true）',
    exists(feIndex) && !!feConfig &&
      feConfig.schema === 'dt-runtime-config@1' && feConfig.target === 'desktop' &&
      feConfig.demo === true && typeof feConfig.title === 'string' && feConfig.title.length > 0,
    JSON.stringify(feConfig && { schema: feConfig.schema, target: feConfig.target, demo: feConfig.demo, title: feConfig.title }));
  check('frontend：defaultScene 指向内置场景文件且 runtime-config 合法（无外链 / 无 ..）',
    !!feConfig && /^scenes\/[A-Za-z0-9._/-]+\.scene\.json$/.test(feConfig.defaultScene || '') &&
      !feConfig.defaultScene.includes('..') && exists(sceneFile),
    feConfig?.defaultScene);
  check('frontend：desktop-manifest.json（dt-desktop-manifest@1）版本与 package 一致且含文件统计',
    !!feManifest && feManifest.schema === 'dt-desktop-manifest@1' &&
      feManifest.version === desktopPkg.version && feManifest.fileCount > 0 && feManifest.uncompressedSize > 0,
    JSON.stringify(feManifest && { schema: feManifest.schema, version: feManifest.version, fileCount: feManifest.fileCount }));
  const dirs = ['assets', 'models', 'scenes', 'schemas', 'twins'];
  const missingDirs = dirs.filter((d) => !exists(path.join(FRONTEND, d)) || fs.readdirSync(path.join(FRONTEND, d)).length === 0);
  check('frontend：复用 Web 产物目录结构（assets / models / scenes / schemas / twins）',
    missingDirs.length === 0, JSON.stringify({ missingDirs }));

  // ======== C. 构建产物 ========
  const exe = findExe();
  const installer = findInstaller();
  if (!STATIC_ONLY) {
    const exeSize = exe ? fs.statSync(exe).size : 0;
    check('桌面可执行文件存在（target/release）且体积合理（内置 96MB+ 前端资源，> 20MB）',
      !!exe && exeSize > 20 * 1024 * 1024,
      exe ? `${path.relative(ROOT, exe)} · ${(exeSize / 1048576).toFixed(1)} MB` : '未找到 exe，请先运行 npm --prefix desktop run build:exe');
    check('安装包存在（bundle/msi/*.msi 或 bundle/nsis/*-setup.exe，> 15MB）',
      !!installer && fs.statSync(installer).size > 15 * 1024 * 1024,
      installer ? `${path.relative(ROOT, installer)} · ${(fs.statSync(installer).size / 1048576).toFixed(1)} MB` : '未找到安装包，请运行 npm --prefix desktop run build:msi');
  } else {
    console.log('（--static-only：跳过构建产物存在性校验与 WebView2 冒烟）');
  }
}

// ======== D. WebView2 CDP 冒烟（真实启动桌面 exe，离线加载内置前端） ========
// WebView2 只暴露 page 级 CDP 端点（无 browser 级 Target 域，puppeteer.connect 会报 Not allowed），
// 因此这里用 Node 内置 WebSocket 直接走 page 级 CDP（与 verify-orch-flow / verify-shader 同一套写法）。
class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.errors = [];
    this.requests = [];
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (!msg.id && msg.method === 'Runtime.exceptionThrown') {
        this.errors.push(String(msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || '').slice(0, 400));
        if (this.errors.length > 30) this.errors.shift();
      }
      if (!msg.id && msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        this.errors.push((msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 400));
        if (this.errors.length > 30) this.errors.shift();
      }
      if (!msg.id && msg.method === 'Network.requestWillBeSent') {
        const u = msg.params?.request?.url || '';
        if (u && !u.startsWith('data:') && !u.startsWith('blob:')) this.requests.push(u);
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
      }
    });
  }
  send(method, params = {}, timeoutMs = 30000) {
    const id = (this.id += 1);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error('CDP 超时: ' + method));
        }
      }, timeoutMs);
    });
  }
}

async function evalExpr(cdp, expr) {
  const res = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true });
  if (res.exceptionDetails) throw new Error('页面脚本异常: ' + (res.exceptionDetails.exception?.description || res.exceptionDetails.text));
  return res.result?.value;
}

async function waitForExpr(cdp, expr, timeoutMs = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      if (await evalExpr(cdp, expr)) return true;
    } catch { /* 导航中 / 上下文切换 */ }
    await sleep(300);
  }
  return false;
}

if (!STATIC_ONLY && findExe()) {
  const exe = findExe();
  let proc = null;
  let cdp = null;
  try {
    const env = { ...process.env };
    const prevArgs = env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS || '';
    env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = `${prevArgs} --remote-debugging-port=${PORT} --remote-allow-origins=*`.trim();
    // 隔离用户数据目录，避免复用旧 WebView2 会话或与用户日常桌面端实例冲突
    env.WEBVIEW2_USER_DATA_FOLDER = path.join(LOGS, 'webview2-verify-profile');
    fs.rmSync(env.WEBVIEW2_USER_DATA_FOLDER, { recursive: true, force: true });

    proc = spawn(exe, [], { env, stdio: 'ignore', windowsHide: false });

    const deadline = Date.now() + 60000;
    let targets = [];
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
        if (res.ok) {
          targets = await res.json();
          if (targets.some((t) => t.type === 'page' && t.webSocketDebuggerUrl)) break;
        }
      } catch { /* WebView2 还未起来 */ }
      await sleep(500);
    }
    const target = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    check('WebView2 调试端口就绪并暴露 page target', !!target,
      target ? target.url : `60s 内未发现 ${PORT} 端口的 page target`);

    if (target) {
      const ws = new WebSocket(target.webSocketDebuggerUrl);
      await new Promise((resolve, reject) => {
        ws.addEventListener('open', resolve, { once: true });
        ws.addEventListener('error', () => reject(new Error('CDP WebSocket 连接失败')), { once: true });
      });
      cdp = new CDP(ws);
      await cdp.send('Page.enable');
      await cdp.send('Runtime.enable');
      try { await cdp.send('Network.enable'); } catch { /* Network 域不可用不影响其余断言 */ }

      await waitForExpr(cdp, `document.readyState !== 'loading'`, 20000);
      const href = await evalExpr(cdp, 'location.href');
      check('页面来源为 Tauri 内置协议（非 5180/8080 本地服务）',
        /^(http:\/\/tauri\.localhost|tauri:\/\/localhost|https:\/\/tauri\.localhost)/.test(String(href || '')),
        String(href));

      const ready = await waitForExpr(cdp, `document.body && document.body.dataset && document.body.dataset.sceneReady === '1'`, 120000);
      check('场景渲染就绪（document.body.dataset.sceneReady === "1"，离线加载内置场景）', ready);

      if (ready) {
        await sleep(3500); // 等待演示遥测与动画跑几拍
        const rawInfo = await evalExpr(cdp, `JSON.stringify((() => {
          const rt = window.__DT_RUNTIME__ || null;
          const resolved = window.__DT_CONFIG_RESOLVED__ || null;
          const canvas = document.getElementById('renderCanvas');
          return {
            title: document.title,
            href: location.href,
            resolved: resolved ? {
              schema: resolved.schema,
              title: resolved.title,
              defaultScene: resolved.defaultScene,
              demo: resolved.demo,
              version: resolved.version,
              releaseId: resolved.releaseId,
            } : null,
            dataset: {
              sceneReady: document.body.dataset.sceneReady || null,
              sceneUrl: document.body.dataset.sceneUrl || null,
              sceneId: document.body.dataset.sceneId || null,
              nodes: document.body.dataset.nodes || null,
              bindings: document.body.dataset.bindings || null,
            },
            runtime: rt ? {
              hasEngine: !!rt.engine,
              hasScene: !!rt.scene,
              roots: rt.roots && rt.roots.size !== undefined ? rt.roots.size : null,
              rules: Array.isArray(rt.rules) ? rt.rules.length : null,
              labels: Array.isArray(rt.labels) ? rt.labels.length : null,
            } : null,
            canvas: canvas ? { w: canvas.width, h: canvas.height, cw: canvas.clientWidth, ch: canvas.clientHeight } : null,
            userAgent: navigator.userAgent,
          };
        })())`);
        const info = JSON.parse(rawInfo);
        const resolved = info.resolved || {};
        check('运行时配置解析：schema=dt-runtime-config@1 / demo=true / defaultScene=scenes/waterplant.scene.json',
          resolved.schema === 'dt-runtime-config@1' && resolved.demo === true &&
            resolved.defaultScene === 'scenes/waterplant.scene.json' && resolved.version === desktopPkg.version,
          JSON.stringify(resolved));
        check('页面标题取自 runtime-config.title（数字水厂 · 全流程孪生监控）',
          info.title === '数字水厂 · 全流程孪生监控', JSON.stringify(info.title));
        check('window.__DT_RUNTIME__ 就绪：Babylon engine/scene + 节点场景图 + 绑定规则',
          !!info.runtime && info.runtime.hasEngine && info.runtime.hasScene &&
            info.runtime.roots > 0 && info.runtime.rules > 0,
          JSON.stringify(info.runtime));
        check('Canvas 已按窗口尺寸渲染（renderCanvas 宽高 > 0）',
          !!info.canvas && info.canvas.w > 0 && info.canvas.h > 0 && info.canvas.cw > 600,
          JSON.stringify(info.canvas));
        check('宿主为 WebView2（UA 含 Edg/）',
          /Edg\//.test(info.userAgent || ''), String(info.userAgent).slice(-80));

        // 采样两次：液位绑定（demo 遥测 WP-ClearTank.level → tank1.liquid 缩放）与巡逻路径动画（guard1 位置）
        const sampleExpr = `JSON.stringify((() => {
          const rt = window.__DT_RUNTIME__;
          if (!rt || !rt.scene) return null;
          const liquid = rt.scene.getMeshByName('tank1.liquid') || rt.scene.getTransformNodeByName('tank1.liquid');
          const guard = rt.scene.getTransformNodeByName('guard1') || rt.scene.getMeshByName('guard1');
          return {
            liquidY: liquid ? liquid.scaling.y : null,
            guardX: guard ? guard.position.x : null,
            guardZ: guard ? guard.position.z : null,
          };
        })())`;
        const s1 = JSON.parse((await evalExpr(cdp, sampleExpr)) || 'null');
        await sleep(3000);
        const s2 = JSON.parse((await evalExpr(cdp, sampleExpr)) || 'null');
        check('离线演示遥测驱动场景绑定（tank1.liquid 存在，液位缩放随 WP-ClearTank.level 变化）',
          !!s1 && !!s2 && typeof s1.liquidY === 'number' && typeof s2.liquidY === 'number' && s1.liquidY !== s2.liquidY,
          JSON.stringify({ s1: s1 && s1.liquidY, s2: s2 && s2.liquidY }));
        check('时间线动画运行中（guard1 巡逻位置在 3s 内变化）',
          !!s1 && !!s2 && typeof s1.guardX === 'number' && (s1.guardX !== s2.guardX || s1.guardZ !== s2.guardZ),
          JSON.stringify({ s1: s1 && [s1.guardX, s1.guardZ], s2: s2 && [s2.guardX, s2.guardZ] }));

        const external = cdp.requests.filter((u) => /^(https?:)?\/\/(127\.0\.0\.1|localhost)(:|\/)/i.test(u));
        check('未访问本地 dev/TB 服务（无 5180 / 8080 请求，完全离线加载）',
          external.length === 0, JSON.stringify(external.slice(0, 5)));
        check('WebView2 控制台无错误',
          cdp.errors.length === 0, JSON.stringify(cdp.errors.slice(0, 5)));

        try {
          const shot = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
          const shotFile = path.join(LOGS, 'desktop-smoke.png');
          fs.writeFileSync(shotFile, Buffer.from(shot.data, 'base64'));
          console.log(`截图：${path.relative(ROOT, shotFile)}`);
        } catch (e) {
          console.log('截图失败（非致命）：' + e.message);
        }
      }
      try { ws.close(); } catch { /* ignore */ }
    }
  } catch (e) {
    check('WebView2 冒烟执行异常', false, e.message);
    console.error(e);
  } finally {
    if (proc && proc.pid) {
      if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
      else try { proc.kill('SIGKILL'); } catch { /* ignore */ }
      await sleep(800);
    }
  }
}

console.log(`\n===== 视觉轨 ⑤ 桌面端验证：${results.length - failures}/${results.length} 通过 =====`);
if (failures) {
  console.log('失败项：');
  for (const r of results.filter((x) => !x.ok)) console.log(' -', r.name, r.detail);
  process.exit(1);
}
