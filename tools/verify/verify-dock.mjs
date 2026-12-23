// Studio V2 停靠系统 E2E（Unity 风格）：可拖拽分隔条（左栏/右栏宽度、底栏高度）、页签拖出成浮动窗口、
// 浮动窗移动/缩放/停靠回右侧、页签到左栏/底栏停靠、右栏页签重排、布局持久化（刷新保留）、重置布局、
// 默认布局与旧版 DOM 兼容（右侧 nav.tabs 全量页签 / Console 可见 / 无多余停靠条 / 无浮动窗）。
// 运行：node tools/verify/verify-dock.mjs
// 前置：Studio 5190 已启动；factory.scene.json 已存在。
// 全部鼠标操作使用 CDP Input.dispatchMouseEvent 真实指针拖拽（pointerdown/move/up → Vue 拖拽逻辑）。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setupStudioAuth, setCdpCookie } from './lib/studio-auth.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOGS = path.join(ROOT, 'logs');
const PROFILE = path.join(LOGS, 'chrome-dock');
const PORT = 9228;
const STUDIO_BASE = 'http://127.0.0.1:5190';
const SCENE_FILE = 'factory.scene.json';
const STUDIO = `${STUDIO_BASE}/?scene=${SCENE_FILE}`;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const STORAGE_KEY = 'odts-studio-dock-v2';
const DOCK_PANELS = [
  'node', 'component', 'canvas2d', 'env', 'materials', 'fx', 'animation', 'aux3d',
  'bindings', 'events', 'orchestration', 'twins', 'validation', 'json',
  'governance', 'analysis', 'simulation', 'release',
];

const results = [];
let failures = 0;
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  · ' + detail : ''}`);
}
const near = (a, b, eps = 2) => Math.abs(Number(a) - Number(b)) <= eps;
const eqArr = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);

fs.mkdirSync(LOGS, { recursive: true });
const AUTH = await setupStudioAuth();
fs.rmSync(PROFILE, { recursive: true, force: true });

const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${PROFILE}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  '--hide-scrollbars',
  '--window-size=1600,1000',
  'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

const pageErrors = [];

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params?.exceptionDetails;
        pageErrors.push('exception: ' + (d?.exception?.description || d?.text || 'unknown'));
        return;
      }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        if (!/favicon/i.test(text)) pageErrors.push('console.error: ' + text);
        return;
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
    expression: expr,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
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
    } catch { /* 页面导航中 */ }
    await sleep(200);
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

// ======== 真实指针事件（CDP） ========
async function mouse(cdp, type, x, y, buttons = 1, clickCount = 1) {
  await cdp.send('Input.dispatchMouseEvent', {
    type, x, y, button: 'left', buttons, clickCount,
  });
}
async function clickPoint(cdp, x, y) {
  await mouse(cdp, 'mouseMoved', x, y, 0);
  await mouse(cdp, 'mousePressed', x, y, 1);
  await sleep(30);
  await mouse(cdp, 'mouseReleased', x, y, 0);
  await sleep(260);
}
async function drag(cdp, x1, y1, x2, y2, steps = 14, holdMs = 70) {
  await mouse(cdp, 'mouseMoved', x1, y1, 0);
  await mouse(cdp, 'mousePressed', x1, y1, 1);
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    await mouse(cdp, 'mouseMoved', x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, 1);
    await sleep(16);
  }
  await sleep(holdMs);
  await mouse(cdp, 'mouseReleased', x2, y2, 0);
  await sleep(300);
}
async function dblclick(cdp, x, y) {
  await mouse(cdp, 'mouseMoved', x, y, 0);
  await mouse(cdp, 'mousePressed', x, y, 1, 1);
  await mouse(cdp, 'mouseReleased', x, y, 0, 1);
  await sleep(40);
  await mouse(cdp, 'mousePressed', x, y, 1, 2);
  await mouse(cdp, 'mouseReleased', x, y, 0, 2);
  await sleep(280);
}

async function rectOf(cdp, selector) {
  return evalExpr(cdp, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2, right: r.right, bottom: r.bottom };
  })()`);
}

const SNAP = `(() => {
  const S = window.__DT_STUDIO__; const d = S.dock.state;
  const plain = (v) => JSON.parse(JSON.stringify(v));
  const rectOf = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; };
  const canvas = document.querySelector('.center-panel canvas.render-canvas');
  let engine = null;
  try { const e = S.editor && S.editor.engine; if (e) engine = { w: e.getRenderWidth(), h: e.getRenderHeight() }; } catch (err) { engine = null; }
  const activeRightEl = document.querySelector('.right-panel nav.tabs button.active');
  const activeBottomEl = document.querySelector('[data-dock-tabs="bottom"] button.active');
  const consoleEl = document.querySelector('[data-testid="console-panel"]');
  return {
    dock: plain({ leftW: d.leftW, rightW: d.rightW, consoleH: d.consoleH, right: d.right, left: d.left, bottom: d.bottom, rightActive: d.rightActive, bottomActive: d.bottomActive, floating: d.floating.map(w => ({ panel: w.panel, x: w.x, y: w.y, w: w.w, h: w.h, z: w.z })) }),
    ds: { dockFloating: document.body.dataset.dockFloating || '', dockLeft: document.body.dataset.dockLeft || '', dockBottom: document.body.dataset.dockBottom || '', dockRight: document.body.dataset.dockRight || '', dockBottomActive: document.body.dataset.dockBottomActive || '', dockSizes: document.body.dataset.dockSizes || '', dockCustom: document.body.dataset.dockCustom || '' },
    rects: { main: rectOf('.studio-main'), left: rectOf('.left-panel'), center: rectOf('.center-panel'), right: rectOf('.right-panel'), bottom: rectOf('.dock-bottom'), console: rectOf('[data-testid="console-panel"]'), canvas: canvas ? { w: canvas.width, h: canvas.height, cw: canvas.clientWidth, ch: canvas.clientHeight } : null },
    engine,
    rightTabs: [...document.querySelectorAll('.right-panel [data-dock-tabs="right"] [data-dock-panel]')].map(b => b.dataset.dockPanel),
    leftTabs: [...document.querySelectorAll('.left-panel [data-dock-panel]')].map(b => b.dataset.dockPanel),
    bottomTabs: [...document.querySelectorAll('[data-dock-tabs="bottom"] [data-dock-panel]')].map(b => b.dataset.dockPanel),
    bottomHasConsoleTab: !!document.querySelector('[data-dock-tabs="bottom"] [data-dock-console]'),
    hasBottomStrip: !!document.querySelector('[data-dock-tabs="bottom"]'),
    floats: [...document.querySelectorAll('.dock-float')].map(el => ({ panel: el.dataset.floatPanel, rect: rectOf('.dock-float[data-float-panel="' + el.dataset.floatPanel + '"]') })),
    activeRight: activeRightEl ? (activeRightEl.dataset.dockPanel || '') : '',
    activeBottom: activeBottomEl ? (activeBottomEl.dataset.dockPanel || (activeBottomEl.dataset.dockConsole ? 'console' : '')) : '',
    consoleInsideDock: !!(consoleEl && consoleEl.closest('.dock-bottom')),
    consoleVisible: !!(consoleEl && consoleEl.offsetParent !== null),
    rightHasFx: !!document.querySelector('.right-panel .fx-panel'),
    rightHasMat: !!document.querySelector('.right-panel .mat-panel'),
    floatFx: !!document.querySelector('.dock-float[data-float-panel="fx"] .fx-panel'),
    bottomFx: !!document.querySelector('.dock-bottom .bottom-panel-body .fx-panel'),
    leftEvents: !!document.querySelector('.left-panel .left-dock-panel form, .left-panel .left-dock-panel .form-stack'),
    leftActiveTab: (() => { const el = document.querySelector('.left-panel [data-dock-tabs="left"] button.active'); return el ? (el.dataset.dockPanel || (el.dataset.dockBuiltin ? '__builtin' : '')) : ''; })(),
    leftDockPanel: !!document.querySelector('.left-panel .left-dock-panel'),
    splitLeft: !!document.querySelector('[data-testid="split-left"]'),
    splitRight: !!document.querySelector('[data-testid="split-right"]'),
    splitConsole: !!document.querySelector('[data-testid="split-console"]'),
    resetBtn: !!document.querySelector('[data-testid="dock-reset"]'),
    tab: S.state.tab,
    viewMode: S.state.viewMode,
    ready: document.body.dataset.studioReady === '1',
  };
})()`;

async function snap(cdp) {
  return evalExpr(cdp, SNAP);
}

async function storage(cdp) {
  return evalExpr(cdp, `(() => { try { const raw = localStorage.getItem(${JSON.stringify(STORAGE_KEY)}); return raw ? JSON.parse(raw) : null; } catch (e) { return null; } })()`);
}

let cdp;
try {
  const targets = await waitJson(`http://127.0.0.1:${PORT}/json/list`);
  const page = targets.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
  cdp = new CDP(ws);
  await cdp.send('Page.enable');
  await setCdpCookie(cdp, AUTH.sid);
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });

  await cdp.send('Page.navigate', { url: STUDIO });
  const ready = await waitFor(cdp, `document.body.dataset.studioReady === '1' && !!window.__DT_STUDIO__ && !!window.__DT_STUDIO__.dock`);
  check('Studio 载入 factory 场景且停靠系统就绪', ready);
  await sleep(600);

  // ================= A 默认布局（与旧版兼容） =================
  const a0 = await snap(cdp);
  check('默认宽度：左栏 278 / 右栏 432 / 底栏 240（dockState 与 DOM 一致）',
    a0.dock.leftW === 278 && a0.dock.rightW === 432 && a0.dock.consoleH === 240
    && a0.rects.left.w === 278 && a0.rects.right.w === 432 && a0.rects.bottom.h === 240,
    JSON.stringify({ dock: [a0.dock.leftW, a0.dock.rightW, a0.dock.consoleH], dom: [a0.rects.left.w, a0.rects.right.w, a0.rects.bottom.h] }));
  check('默认页签：右侧 18 个页签（顺序 = DOCK_PANELS），左栏 / 底栏无停靠页签，无浮动窗',
    eqArr(a0.rightTabs, DOCK_PANELS) && eqArr(a0.dock.right, DOCK_PANELS) && a0.dock.left.length === 0 && a0.dock.bottom.length === 0
    && a0.dock.floating.length === 0 && a0.floats.length === 0 && a0.ds.dockFloating === '0' && a0.ds.dockCustom === '0',
    JSON.stringify({ right: a0.rightTabs.length, left: a0.dock.left, bottom: a0.dock.bottom, floats: a0.floats.length }));
  check('Console 位于底栏停靠区且默认展开可见（不被多余页签条挤占）',
    a0.consoleInsideDock && a0.consoleVisible && a0.ds.dockBottomActive === 'console' && a0.bottomTabs.length === 0 && !a0.hasBottomStrip
    && a0.rects.console && a0.rects.console.h > 60,
    JSON.stringify({ inside: a0.consoleInsideDock, visible: a0.consoleVisible, bottom: a0.rects.bottom, console: a0.rects.console }));
  check('分隔条与「重置布局」按钮存在（左 / 右 / Console 高度）',
    a0.splitLeft && a0.splitRight && a0.splitConsole && a0.resetBtn, JSON.stringify({ l: a0.splitLeft, r: a0.splitRight, c: a0.splitConsole, reset: a0.resetBtn }));
  check('默认视口：右栏显示节点面板（activeRight === state.tab）',
    a0.activeRight === a0.tab && a0.tab === 'node' && a0.dock.rightActive === 'node' && a0.rects.center.w > 300, JSON.stringify({ tab: a0.tab, active: a0.activeRight }));

  // 页签点击仍可切换（CDP 真实点击）
  const matTabR = await rectOf(cdp, '.right-panel [data-dock-panel="materials"]');
  await clickPoint(cdp, matTabR.cx, matTabR.cy);
  const a1 = await snap(cdp);
  check('真实点击「材质」页签 → 切换 state.tab=materials 并在右栏挂载材质面板',
    a1.tab === 'materials' && a1.dock.rightActive === 'materials' && a1.activeRight === 'materials' && a1.rightHasMat && !a1.rightHasFx,
    JSON.stringify({ tab: a1.tab, active: a1.activeRight, mat: a1.rightHasMat }));
  const nodeTabR = await rectOf(cdp, '.right-panel [data-dock-panel="node"]');
  await clickPoint(cdp, nodeTabR.cx, nodeTabR.cy);
  const a2 = await snap(cdp);
  check('真实点击「节点」页签 → 切回 node（无节点选中时材质面板卸载）',
    a2.tab === 'node' && a2.activeRight === 'node' && !a2.rightHasMat, JSON.stringify({ tab: a2.tab, mat: a2.rightHasMat }));
  check('页签点击不产生浮动窗 / 不改变停靠列表', a2.floats.length === 0 && eqArr(a2.dock.right, DOCK_PANELS), '');

  // ================= B 左栏分隔条 =================
  const sl = await rectOf(cdp, '[data-testid="split-left"]');
  const b0 = await snap(cdp);
  await drag(cdp, sl.cx, sl.cy, sl.cx + 90, sl.cy);
  await sleep(500);
  const b1 = await snap(cdp);
  const dLeft = b1.dock.leftW - b0.dock.leftW;
  check('拖动左分隔条 +90px → leftW 增加约 90，左栏 / 画布尺寸同步（引擎 renderWidth 更新）',
    near(b1.dock.leftW, 368, 2) && b1.rects.left.w === b1.dock.leftW
    && near(b0.rects.center.w - b1.rects.center.w, dLeft, 1)
    && b1.rects.canvas.cw === b1.rects.center.w
    && b1.engine && b0.engine && near(b0.engine.w - b1.engine.w, dLeft, 2),
    JSON.stringify({ leftW: b1.dock.leftW, centerBefore: b0.rects.center.w, centerAfter: b1.rects.center.w, engine: [b0.engine && b0.engine.w, b1.engine && b1.engine.w], canvasCw: b1.rects.canvas.cw, ds: b1.ds.dockSizes }));
  const sl2 = await rectOf(cdp, '[data-testid="split-left"]');
  await drag(cdp, sl2.cx, sl2.cy, sl2.cx + 700, sl2.cy);
  await sleep(300);
  const b2 = await snap(cdp);
  check('左分隔条超上限拖动 → 钳制到 560（中栏保留 ≥320）',
    b2.dock.leftW === 560 && b2.rects.left.w === 560 && b2.rects.center.w >= 320,
    JSON.stringify({ leftW: b2.dock.leftW, center: b2.rects.center.w }));
  const sl3 = await rectOf(cdp, '[data-testid="split-left"]');
  await drag(cdp, sl3.cx, sl3.cy, sl3.cx - 900, sl3.cy);
  await sleep(300);
  const b3 = await snap(cdp);
  check('左分隔条超下限拖动 → 钳制到 190', b3.dock.leftW === 190 && b3.rects.left.w === 190, JSON.stringify({ leftW: b3.dock.leftW }));
  const sl4 = await rectOf(cdp, '[data-testid="split-left"]');
  await dblclick(cdp, sl4.cx, sl4.cy);
  await sleep(400);
  const b4 = await snap(cdp);
  check('双击左分隔条 → 复位 278，画布尺寸恢复原值',
    b4.dock.leftW === 278 && b4.rects.left.w === 278 && b4.rects.center.w === b0.rects.center.w
    && b4.engine && b0.engine && near(b4.engine.w, b0.engine.w, 1),
    JSON.stringify({ leftW: b4.dock.leftW, center: b4.rects.center.w, base: b0.rects.center.w, engine: b4.engine && b4.engine.w }));
  await screenshot(cdp, 'dock-default.png');

  // ================= C 右栏分隔条 =================
  const sr = await rectOf(cdp, '[data-testid="split-right"]');
  await drag(cdp, sr.cx, sr.cy, sr.cx - 80, sr.cy);
  await sleep(400);
  const c1 = await snap(cdp);
  check('拖动右分隔条 -80px → rightW 增加约 80，右栏 / 中栏 / 引擎宽度同步',
    near(c1.dock.rightW, 512, 2) && c1.rects.right.w === c1.dock.rightW
    && near(b4.rects.center.w - c1.rects.center.w, c1.dock.rightW - 432, 1)
    && c1.engine && near(c1.engine.w, c1.rects.center.w, 2),
    JSON.stringify({ rightW: c1.dock.rightW, rightDom: c1.rects.right.w, center: c1.rects.center.w, engine: c1.engine && c1.engine.w }));
  const sr2 = await rectOf(cdp, '[data-testid="split-right"]');
  await drag(cdp, sr2.cx, sr2.cy, sr2.cx + 900, sr2.cy);
  await sleep(300);
  const c2 = await snap(cdp);
  check('右分隔条超下限拖动 → 钳制到 300',
    c2.dock.rightW === 300 && c2.rects.right.w === 300 && c2.rects.center.w >= 320,
    JSON.stringify({ rightW: c2.dock.rightW, center: c2.rects.center.w }));
  const sr3 = await rectOf(cdp, '[data-testid="split-right"]');
  await dblclick(cdp, sr3.cx, sr3.cy);
  await sleep(400);
  const c3 = await snap(cdp);
  check('双击右分隔条 → 复位 432', c3.dock.rightW === 432 && c3.rects.right.w === 432, JSON.stringify({ rightW: c3.dock.rightW }));

  // ================= D 底栏（Console）高度 =================
  const sc = await rectOf(cdp, '[data-testid="split-console"]');
  await drag(cdp, sc.cx, sc.cy, sc.cx, sc.cy - 90);
  await sleep(400);
  const d1 = await snap(cdp);
  check('向上拖动 Console 顶部分隔条 90px → consoleH 增加约 90，底栏 DOM 高度同步',
    near(d1.dock.consoleH, 330, 3) && d1.rects.bottom.h === d1.dock.consoleH && d1.consoleVisible,
    JSON.stringify({ consoleH: d1.dock.consoleH, bottomH: d1.rects.bottom.h }));
  const sc2 = await rectOf(cdp, '[data-testid="split-console"]');
  await drag(cdp, sc2.cx, sc2.cy, sc2.cx, sc2.cy + 600);
  await sleep(300);
  const d2 = await snap(cdp);
  check('Console 高度超下限拖动 → 钳制到 96', d2.dock.consoleH === 96 && d2.rects.bottom.h === 96, JSON.stringify({ consoleH: d2.dock.consoleH }));
  const sc3 = await rectOf(cdp, '[data-testid="split-console"]');
  await dblclick(cdp, sc3.cx, sc3.cy);
  await sleep(400);
  const d3 = await snap(cdp);
  check('双击 Console 分隔条 → 复位 240', d3.dock.consoleH === 240 && d3.rects.bottom.h === 240, JSON.stringify({ consoleH: d3.dock.consoleH, bottomH: d3.rects.bottom.h }));

  // ================= E 拖出页签 → 浮动窗口（特效） =================
  const fxTab = await rectOf(cdp, '.right-panel [data-dock-panel="fx"]');
  await drag(cdp, fxTab.cx, fxTab.cy, 760, 430, 16);
  await sleep(500);
  const e1 = await snap(cdp);
  const fxWin = e1.dock.floating.find((w) => w.panel === 'fx');
  check('拖动右侧「特效」页签到视口中央 → 生成浮动窗 .dock-float[data-float-panel=fx]（480×460 内夹取）',
    e1.floats.length === 1 && e1.floats[0].panel === 'fx' && fxWin && e1.floatFx
    && fxWin.w >= 280 && fxWin.h >= 180 && fxWin.x >= 0 && fxWin.y >= 0 && fxWin.x + fxWin.w <= 1600 && fxWin.y + fxWin.h <= 1000,
    JSON.stringify({ floats: e1.floats, win: fxWin }));
  check('浮动后：右侧页签移除 fx、底栏未变、state.tab=fx、右栏不再渲染特效面板',
    !e1.dock.right.includes('fx') && !e1.rightTabs.includes('fx') && e1.dock.bottom.length === 0
    && e1.tab === 'fx' && !e1.rightHasFx && e1.ds.dockFloating === '1' && e1.ds.dockCustom === '1',
    JSON.stringify({ right: e1.rightTabs, tab: e1.tab, rightFx: e1.rightHasFx, ds: e1.ds }));
  check('右栏活动页签回退到有效页签（不等于已浮动的 fx）',
    e1.dock.rightActive !== 'fx' && e1.dock.rightActive && e1.activeRight === e1.dock.rightActive,
    JSON.stringify({ rightActive: e1.dock.rightActive, activeDom: e1.activeRight }));
  await screenshot(cdp, 'dock-float.png');

  // ================= F 浮动窗移动 / 缩放 =================
  const head = await rectOf(cdp, '.dock-float[data-float-panel="fx"] [data-testid="float-head"]');
  await drag(cdp, head.cx, head.cy, head.cx + 55, head.cy + 35);
  await sleep(300);
  const f1 = await snap(cdp);
  const fw1 = f1.dock.floating.find((w) => w.panel === 'fx');
  check('拖动浮动窗标题栏 → 窗口位置随指针移动（+55,+35）且尺寸不变',
    near(fw1.x, fxWin.x + 55, 3) && near(fw1.y, fxWin.y + 35, 3) && fw1.w === fxWin.w && fw1.h === fxWin.h,
    JSON.stringify({ from: [fxWin.x, fxWin.y], to: [fw1.x, fw1.y] }));
  const rz = await rectOf(cdp, '.dock-float[data-float-panel="fx"] [data-testid="float-resize"]');
  await drag(cdp, rz.cx, rz.cy, rz.cx + 20, rz.cy + 30);
  await sleep(300);
  const f2 = await snap(cdp);
  const fw2 = f2.dock.floating.find((w) => w.panel === 'fx');
  check('拖动浮动窗右下角 → 宽高增加（+20,+30），位置不变，DOM 尺寸同步',
    near(fw2.w, fw1.w + 20, 3) && near(fw2.h, fw1.h + 30, 3) && fw2.x === fw1.x && fw2.y === fw1.y
    && f2.floats[0].rect.w === fw2.w && f2.floats[0].rect.h === fw2.h,
    JSON.stringify({ size: [fw2.w, fw2.h], dom: f2.floats[0].rect }));

  // ================= G 浮动窗停靠回右侧（按钮） =================
  const redock = await rectOf(cdp, '.dock-float[data-float-panel="fx"] [data-testid="float-redock"]');
  await clickPoint(cdp, redock.cx, redock.cy);
  await sleep(400);
  const g1 = await snap(cdp);
  check('点击浮动窗「⇥」→ 停靠回右侧末尾，浮动窗消失，右栏重新渲染特效面板',
    g1.floats.length === 0 && g1.dock.floating.length === 0 && g1.dock.right[g1.dock.right.length - 1] === 'fx'
    && g1.rightTabs[g1.rightTabs.length - 1] === 'fx' && g1.rightHasFx && g1.tab === 'fx' && g1.dock.rightActive === 'fx' && g1.ds.dockFloating === '0',
    JSON.stringify({ floats: g1.floats.length, rightTail: g1.rightTabs.slice(-3), tab: g1.tab, fx: g1.rightHasFx }));
  check('停靠回右侧后宽度 / 高度记忆未被破坏（278 / 432 / 240）',
    g1.dock.leftW === 278 && g1.dock.rightW === 432 && g1.dock.consoleH === 240, JSON.stringify(g1.ds.dockSizes));

  // 再次拖出 fx（已停靠到右栏末尾，先横向滚动页签条使其可见），然后把它拖到底栏停靠区
  await evalExpr(cdp, `(() => { const el = document.querySelector('.right-panel [data-dock-panel="fx"]'); if (el) el.scrollIntoView({ inline: 'center', block: 'nearest' }); })()`);
  await sleep(300);
  const fxTab2 = await rectOf(cdp, '.right-panel [data-dock-panel="fx"]');
  await drag(cdp, fxTab2.cx, fxTab2.cy, 760, 430, 16);
  await sleep(400);
  const h0 = await snap(cdp);
  check('再次拖出「特效」为浮动窗（仅 1 个）', h0.floats.length === 1 && h0.dock.floating.length === 1 && h0.floatFx, JSON.stringify(h0.floats));
  const bottomR = await rectOf(cdp, '.dock-bottom');
  const fhead = await rectOf(cdp, '.dock-float[data-float-panel="fx"] [data-testid="float-head"]');
  // 先把浮动窗拖到底栏附近，再从标题栏拖到底栏空白区松手
  await drag(cdp, fhead.cx, fhead.cy, bottomR.cx, bottomR.y + bottomR.h - 30, 16);
  await sleep(500);
  const h1 = await snap(cdp);
  check('拖动浮动窗标题栏到底栏松手 → 停靠到底栏（bottom=[fx], bottomActive=fx），底栏出现页签条（Console + 特效）',
    eqArr(h1.dock.bottom, ['fx']) && h1.dock.bottomActive === 'fx' && h1.ds.dockBottom === 'fx' && h1.ds.dockBottomActive === 'fx'
    && eqArr(h1.bottomTabs, ['fx']) && h1.bottomHasConsoleTab && h1.hasBottomStrip && h1.activeBottom === 'fx'
    && h1.floats.length === 0 && h1.dock.floating.length === 0 && !h1.dock.right.includes('fx')
    && h1.bottomFx && !h1.rightHasFx && h1.rects.bottom.h === 240,
    JSON.stringify({ bottom: h1.dock.bottom, bottomActive: h1.dock.bottomActive, tabs: h1.bottomTabs, floats: h1.floats.length, bottomFx: h1.bottomFx, h: h1.rects.bottom.h }));
  check('底栏停靠特效时 Console 隐藏（v-show）且右栏已无 fx 页签',
    !h1.consoleVisible && !h1.rightTabs.includes('fx') && h1.tab === 'fx', JSON.stringify({ consoleVisible: h1.consoleVisible, tab: h1.tab }));
  await screenshot(cdp, 'dock-bottom.png');

  // 底栏 Console 页签切换
  const bcon = await rectOf(cdp, '[data-testid="bottom-tab-console"]');
  await clickPoint(cdp, bcon.cx, bcon.cy);
  await sleep(350);
  const h2 = await snap(cdp);
  check('点击底栏「Console」页签 → 切回 Console（可见、有高度），底部面板隐藏',
    h2.dock.bottomActive === 'console' && h2.activeBottom === 'console' && h2.consoleVisible && !h2.bottomFx
    && h2.rects.bottom.h === 240, JSON.stringify({ bottomActive: h2.dock.bottomActive, console: h2.rects.console }));
  const bfx = await rectOf(cdp, '[data-testid="bottom-dock-tab-fx"]');
  await clickPoint(cdp, bfx.cx, bfx.cy);
  await sleep(350);
  const h3 = await snap(cdp);
  check('点击底栏「特效」页签 → 切回底部特效面板（bottomActive=fx、state.tab=fx）',
    h3.dock.bottomActive === 'fx' && h3.tab === 'fx' && h3.bottomFx && !h3.consoleVisible,
    JSON.stringify({ bottomActive: h3.dock.bottomActive, tab: h3.tab, bottomFx: h3.bottomFx }));

  // ================= I 右栏页签重排（拖「材质」到「环境/相机」之前） =================
  // 页签条在上一步为了拖出末尾的 fx 被横向滚动过：先回到最左端（与用户滚动页签条一致）
  await evalExpr(cdp, `(() => { const strip = document.querySelector('.right-panel [data-dock-tabs="right"]'); if (strip) strip.scrollLeft = 0; })()`);
  await sleep(250);
  const matT = await rectOf(cdp, '.right-panel [data-dock-panel="materials"]');
  const envT = await rectOf(cdp, '.right-panel [data-dock-panel="env"]');
  await drag(cdp, matT.cx, matT.cy, envT.x + 3, envT.cy, 12);
  await sleep(400);
  const i1 = await snap(cdp);
  check('拖动「材质」到「环境/相机」之前 → 右栏顺序变为 …, canvas2d, materials, env, …（DOM 与状态一致）',
    i1.dock.right[0] === 'node' && i1.dock.right[1] === 'component' && i1.dock.right[2] === 'canvas2d'
    && i1.dock.right[3] === 'materials' && i1.dock.right[4] === 'env'
    && eqArr(i1.rightTabs, i1.dock.right) && !i1.dock.right.includes('fx') && i1.dock.bottom.length === 1,
    JSON.stringify(i1.rightTabs.slice(0, 6)));
  await screenshot(cdp, 'dock-reorder.png');

  // ================= J 页签停靠到左栏 =================
  // 右栏页签条可横向滚动：先把「事件」滚动到可见区（与用户实际操作一致）
  await evalExpr(cdp, `(() => { const el = document.querySelector('.right-panel [data-dock-panel="events"]'); if (el) el.scrollIntoView({ inline: 'center', block: 'nearest' }); })()`);
  await sleep(300);
  const evT = await rectOf(cdp, '.right-panel [data-dock-panel="events"]');
  const leftR = await rectOf(cdp, '.left-panel');
  await drag(cdp, evT.cx, evT.cy, leftR.x + 110, leftR.y + leftR.h * 0.72, 16);
  await sleep(450);
  const j1 = await snap(cdp);
  check('拖动「事件」页签到左栏空白区松手 → 左栏出现停靠页签并渲染事件面板',
    eqArr(j1.dock.left, ['events']) && j1.ds.dockLeft === 'events' && eqArr(j1.leftTabs, ['events'])
    && j1.tab === 'events' && j1.leftActiveTab === 'events' && j1.leftDockPanel && j1.leftEvents
    && !j1.dock.right.includes('events') && !j1.rightTabs.includes('events'),
    JSON.stringify({ left: j1.dock.left, leftTabs: j1.leftTabs, tab: j1.tab, active: j1.leftActiveTab, events: j1.leftEvents }));
  check('左栏停靠后右栏仍显示其原活动页签（不与左栏冲突）',
    j1.activeRight === j1.dock.rightActive && j1.dock.right.includes(j1.dock.rightActive),
    JSON.stringify({ rightActive: j1.dock.rightActive, dom: j1.activeRight }));
  await screenshot(cdp, 'dock-left.png');

  const sceneBtn = await rectOf(cdp, '[data-testid="left-tab-scene"]');
  await clickPoint(cdp, sceneBtn.cx, sceneBtn.cy);
  await sleep(350);
  const j2 = await snap(cdp);
  check('点击左栏内置「场景树」→ 回到内置视图（左栏停靠面板卸载，state.tab 回到右栏活动页签）',
    !j2.leftDockPanel && j2.leftActiveTab === '__builtin' && j2.tab === j2.dock.rightActive && !j2.dock.right.includes('events'),
    JSON.stringify({ tab: j2.tab, rightActive: j2.dock.rightActive, activeLeft: j2.leftActiveTab, panel: j2.leftDockPanel }));
  const evT2 = await rectOf(cdp, '[data-testid="left-dock-tab-events"]');
  await clickPoint(cdp, evT2.cx, evT2.cy);
  await sleep(350);
  const j3 = await snap(cdp);
  check('点击左栏停靠页签「事件」→ 重新显示事件面板',
    j3.tab === 'events' && j3.leftDockPanel && j3.leftEvents && j3.leftActiveTab === 'events',
    JSON.stringify({ tab: j3.tab, panel: j3.leftDockPanel, active: j3.leftActiveTab }));

  // ================= K 持久化（刷新保留） =================
  await sleep(450);
  const store1 = await storage(cdp);
  check('布局已写入 localStorage（odts-studio-dock-v2）：含 left=[events] / bottom=[fx] / 顺序 / 宽高',
    store1 && store1.v === 2 && store1.leftW === 278 && store1.rightW === 432 && store1.consoleH === 240
    && eqArr(store1.left, ['events']) && eqArr(store1.bottom, ['fx']) && eqArr(store1.right, j3.dock.right)
    && !store1.right.includes('events') && !store1.right.includes('fx')
    && store1.bottomActive === 'fx' && Array.isArray(store1.floating) && store1.floating.length === 0,
    JSON.stringify({ left: store1 && store1.left, bottom: store1 && store1.bottom, right: store1 && store1.right && store1.right.slice(0, 4), bottomActive: store1 && store1.bottomActive }));

  await cdp.send('Page.reload', { ignoreCache: true });
  await sleep(1200);
  const ready2 = await waitFor(cdp, `document.readyState === 'complete' && document.body.dataset.studioReady === '1' && !!window.__DT_STUDIO__ && !!window.__DT_STUDIO__.dock`);
  await sleep(700);
  const k1 = await snap(cdp);
  check('刷新页面后停靠布局保留：左栏 events、底栏 fx（默认显示底部特效面板）、右栏顺序一致、无浮动窗',
    ready2 && k1.tab === 'node'
    && eqArr(k1.dock.left, ['events']) && eqArr(k1.dock.bottom, ['fx']) && eqArr(k1.dock.right, j3.dock.right)
    && k1.dock.leftW === 278 && k1.dock.rightW === 432 && k1.dock.consoleH === 240
    && k1.dock.floating.length === 0 && k1.ds.dockFloating === '0'
    && !k1.dock.right.includes('events') && !k1.dock.right.includes('fx')
    && eqArr(k1.bottomTabs, ['fx']) && k1.bottomHasConsoleTab && k1.dock.bottomActive === 'fx'
    && k1.bottomFx && !k1.consoleVisible && k1.activeBottom === 'fx'
    && eqArr(k1.leftTabs, ['events']) && k1.leftActiveTab === '__builtin' && !k1.leftDockPanel
    && k1.activeRight === 'node' && k1.ds.dockCustom === '1',
    JSON.stringify({ tab: k1.tab, left: k1.dock.left, bottom: k1.dock.bottom, rightHead: k1.rightTabs.slice(0, 4), bottomFx: k1.bottomFx, consoleVisible: k1.consoleVisible, activeRight: k1.activeRight }));
  await screenshot(cdp, 'dock-reloaded.png');
  const evT3 = await rectOf(cdp, '[data-testid="left-dock-tab-events"]');
  await clickPoint(cdp, evT3.cx, evT3.cy);
  await sleep(350);
  const k2 = await snap(cdp);
  check('刷新后点击左栏停靠页签「事件」仍能显示面板', k2.tab === 'events' && k2.leftDockPanel && k2.leftEvents,
    JSON.stringify({ tab: k2.tab, panel: k2.leftDockPanel }));

  // ================= L 重置布局 =================
  const resetR = await rectOf(cdp, '[data-testid="dock-reset"]');
  await clickPoint(cdp, resetR.cx, resetR.cy);
  await sleep(500);
  const l1 = await snap(cdp);
  check('点击「重置布局」→ 宽度 / 页签顺序 / 左栏 / 底栏 / 浮动窗全部恢复默认，右栏显示当前页签（事件）',
    l1.dock.leftW === 278 && l1.dock.rightW === 432 && l1.dock.consoleH === 240
    && eqArr(l1.dock.right, DOCK_PANELS) && eqArr(l1.rightTabs, DOCK_PANELS)
    && l1.dock.left.length === 0 && l1.dock.bottom.length === 0 && l1.dock.floating.length === 0
    && l1.floats.length === 0 && !l1.hasBottomStrip && l1.consoleVisible && l1.rects.bottom.h === 240
    && l1.rects.left.w === 278 && l1.rects.right.w === 432
    && l1.tab === 'events' && l1.activeRight === 'events' && !l1.leftDockPanel && l1.leftTabs.length === 0
    && l1.ds.dockCustom === '0' && l1.ds.dockFloating === '0',
    JSON.stringify({ dock: [l1.dock.leftW, l1.dock.rightW, l1.dock.consoleH], right: l1.rightTabs.length, left: l1.dock.left, bottom: l1.dock.bottom, floats: l1.floats.length, custom: l1.ds.dockCustom, tab: l1.tab, activeRight: l1.activeRight }));
  await sleep(400);
  const store2 = await storage(cdp);
  check('重置后 localStorage 同步为默认布局',
    store2 && eqArr(store2.right, DOCK_PANELS) && store2.left.length === 0 && store2.bottom.length === 0
    && store2.floating.length === 0 && store2.leftW === 278 && store2.rightW === 432 && store2.consoleH === 240
    && store2.bottomActive === 'console',
    JSON.stringify({ left: store2 && store2.left, bottom: store2 && store2.bottom, sizes: store2 && [store2.leftW, store2.rightW, store2.consoleH] }));
  await screenshot(cdp, 'dock-reset.png');

  // ================= M 全程无页面错误 =================
  check('全程无页面异常 / console.error', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
} catch (err) {
  failures += 1;
  console.log('FATAL ' + (err && err.stack ? err.stack : err));
  try { if (cdp) await screenshot(cdp, 'dock-fatal.png'); } catch { /* ignore */ }
} finally {
  try { cdp?.ws?.close(); } catch { /* ignore */ }
  try { chrome.kill(); } catch { /* ignore */ }
  await sleep(300);
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch { /* ignore */ }
}

const total = results.length;
const passed = results.filter((r) => r.ok).length;
const summary = `verify-dock: ${passed}/${total} passed, ${failures} failed`;
fs.writeFileSync(path.join(LOGS, 'verify-dock-summary.txt'), `${summary}\n` + results.map((r) => `${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  · ' + r.detail : ''}`).join('\n'));

// 回归：强制退出码由失败数决定
process.exitCode = failures > 0 || total === 0 ? 1 : 0;
