// P4-M3 Unity-like 编辑器 UX E2E：工具栏/快捷键、多选与变换、Undo/Redo、Play、Console、保存回读。
// 运行：node tools/verify/verify-unity.mjs
// 前置：Studio 5190、Viewer 5180 已启动；factory.scene.json / animation-demo.scene.json 已存在。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { setupStudioAuth, setCdpCookie } from './lib/studio-auth.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOGS = path.join(ROOT, 'logs');
const PROFILE = path.join(LOGS, 'chrome-p4m3');
const PORT = 9223;
const STUDIO_BASE = 'http://127.0.0.1:5190';
const STUDIO = STUDIO_BASE + '/?scene=unity-test.scene.json';
const TEST_FILE = 'unity-test.scene.json';
const PUBLIC_SCENES = path.join(ROOT, 'viewer', 'public', 'scenes');
const DIST_SCENES = path.join(ROOT, 'viewer', 'dist', 'scenes');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const results = [];
let failures = 0;
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  · ' + detail : ''}`);
}

fs.mkdirSync(LOGS, { recursive: true });

// 权限管理 v1：登录 Studio（宿主 fetch 自动带会话；CDP 注入 Cookie）
const AUTH = await setupStudioAuth();
fs.rmSync(PROFILE, { recursive: true, force: true });
fs.rmSync(path.join(PUBLIC_SCENES, TEST_FILE), { force: true });
fs.rmSync(path.join(DIST_SCENES, TEST_FILE), { force: true });
fs.rmSync(path.join(PUBLIC_SCENES, '__play-draft.json'), { force: true });
fs.rmSync(path.join(DIST_SCENES, '__play-draft.json'), { force: true });

// 从 factory 复制生成测试场景，避免污染正式场景
const baseScene = await (await fetch(`${STUDIO_BASE}/api/scene?file=factory.scene.json`)).json();
if (!baseScene.ok) throw new Error('无法读取 factory.scene.json: ' + baseScene.error);
fs.writeFileSync(path.join(LOGS, 'p4m3-unity-test-base.json'), JSON.stringify(baseScene.scene, null, 2));
const created = await (await fetch(`${STUDIO_BASE}/api/scene`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ file: TEST_FILE, scene: baseScene.scene }),
})).json();
if (!created.ok) throw new Error('无法创建测试场景: ' + JSON.stringify(created).slice(0, 400));
console.log('测试场景已创建:', TEST_FILE);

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
    } catch { /* 等待 Chrome 启动 */ }
    await sleep(250);
  }
  throw new Error('Chrome DevTools 未就绪: ' + url);
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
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

function pngLumaStats(buf, region) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not png');
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) throw new Error(`unsupported png bd=${bitDepth} ct=${colorType}`);
  const bpp = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const out = Buffer.alloc(height * stride);
  let rp = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[rp];
    rp += 1;
    const rowIn = raw.subarray(rp, rp + stride);
    rp += stride;
    const rowOut = out.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? out.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x += 1) {
      const a = x >= bpp ? rowOut[x - bpp] : 0;
      const b = prev ? prev[x] : 0;
      const c = prev && x >= bpp ? prev[x - bpp] : 0;
      let v = rowIn[x];
      if (filter === 1) v = (v + a) & 0xff;
      else if (filter === 2) v = (v + b) & 0xff;
      else if (filter === 3) v = (v + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
      }
      rowOut[x] = v;
    }
  }
  const { x0, y0, x1, y1 } = region;
  let sum = 0;
  let bright = 0;
  let n = 0;
  for (let y = Math.max(0, Math.floor(y0 * height)); y < Math.min(height, Math.ceil(y1 * height)); y += 2) {
    for (let x = Math.max(0, Math.floor(x0 * width)); x < Math.min(width, Math.ceil(x1 * width)); x += 2) {
      const i = y * stride + x * bpp;
      const lum = 0.2126 * out[i] + 0.7152 * out[i + 1] + 0.0722 * out[i + 2];
      sum += lum;
      n += 1;
      if (lum > 25) bright += 1;
    }
  }
  return { mean: +(sum / n).toFixed(2), brightFrac: +(bright / n).toFixed(4) };
}

async function click(cdp, selector) {
  return evalExpr(cdp, `(() => { const el=document.querySelector(${JSON.stringify(selector)}); if(!el) return false; el.scrollIntoView({block:'center'}); el.click(); return true; })()`);
}

async function key(cdp, k, opts = {}) {
  return evalExpr(cdp, `(() => { window.dispatchEvent(new KeyboardEvent('keydown', ${JSON.stringify({ key: k, bubbles: true, ...opts })})); return true; })()`);
}

const NODE_POS = (id) => `(() => { const s=window.__DT_STUDIO__; const n=s.state.scene.nodes.find(x=>x.id===${JSON.stringify(id)}); return n && n.transform && n.transform.position ? [...n.transform.position] : [0,0,0]; })()`;

(async () => {
  let cdp = null;
  try {
    const list = await waitJson(`http://127.0.0.1:${PORT}/json/list`);
    const page = list.find((t) => t.type === 'page');
    if (!page) throw new Error('没有可用的页面 target');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    cdp = new CDP(ws);
    await cdp.send('Page.enable');
    await setCdpCookie(cdp, AUTH.sid);
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });

    // ======== 1) 加载与布局 ========
    const READY_EXPR = "document.body.dataset.studioReady==='1' && document.body.dataset.sceneId==='factory-mvp'";
    // 启动期控制台 / 网络诊断：若首次加载空白（HTML 已到但 #app 未挂载），留下失败模块 / 异常证据
    const bootDiag = [];
    cdp.ws.addEventListener('message', (ev) => {
      try {
        const m = JSON.parse(ev.data);
        if (m.method === 'Runtime.exceptionThrown') bootDiag.push(['exception', (m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || '').slice(0, 300)]);
        else if (m.method === 'Log.entryAdded' && m.params.entry?.level === 'error') bootDiag.push(['log', `${m.params.entry.text} ${m.params.entry.url || ''}`.slice(0, 300)]);
        else if (m.method === 'Network.responseReceived' && m.params.response?.status >= 400) bootDiag.push(['http' + m.params.response.status, m.params.response.url]);
        else if (m.method === 'Network.loadingFailed') bootDiag.push(['netfail', `${m.params.errorText} ${m.params.type}`]);
      } catch { /* ignore */ }
    });
    await cdp.send('Log.enable');
    await cdp.send('Network.enable');
    const loadDiag = () => evalExpr(cdp, `(() => ({
      href: location.href, readyState: document.readyState, title: document.title,
      dataset: { ...(document.body && document.body.dataset) },
      app: !!document.querySelector('#app'), scripts: document.scripts.length,
      text: ((document.body && document.body.innerText) || '').replace(/\\s+/g, ' ').slice(0, 240),
    }))()`).catch((e) => ({ err: String((e && e.message) || e) }));
    // 首次加载超时放宽到 90s：全量回归中前一发布套件刚完成重构建 / 解压 1470 个文件，机器磁盘瞬时繁忙时页面可能 40s+ 才就绪
    const LOAD_TIMEOUT = Number(process.env.DT_UNITY_LOAD_TIMEOUT_MS || 90000);
    await cdp.send('Page.navigate', { url: STUDIO });
    let loaded = await waitFor(cdp, READY_EXPR, LOAD_TIMEOUT);
    if (!loaded) {
      // 留诊断并重载一次（仍要求同一就绪条件，不弱化断言）
      console.log('LOADDIAG 首次加载未就绪，重载重试:', JSON.stringify(await loadDiag()), 'events=', JSON.stringify(bootDiag.slice(0, 12)));
      bootDiag.length = 0;
      await cdp.send('Page.reload', { ignoreCache: false });
      loaded = await waitFor(cdp, READY_EXPR, LOAD_TIMEOUT);
      if (!loaded) console.log('LOADDIAG 重载后仍未就绪:', JSON.stringify(await loadDiag()), 'events=', JSON.stringify(bootDiag.slice(0, 12)));
    }
    check('Studio 加载测试场景', loaded, STUDIO);
    await sleep(2600);

    const ui = await evalExpr(cdp, `(() => {
      const ids=['tool-ribbon','tool-select','tool-move','tool-rotate','tool-scale','space-world','space-local','snap-toggle','undo','redo','play','pause','resume','stop','console-panel','status-selection','status-history','tool-selection'];
      const present={};
      for(const id of ids) present[id]=!!document.querySelector('[data-testid="'+id+'"]');
      return {
        present,
        tool: document.body.dataset.tool,
        space: document.body.dataset.transformSpace,
        snap: document.body.dataset.snap,
        histDepth: document.body.dataset.historyDepth,
        histLabel: document.body.dataset.historyLabel,
        undoDisabled: document.querySelector('[data-testid="undo"]')?.disabled ?? null,
        redoDisabled: document.querySelector('[data-testid="redo"]')?.disabled ?? null,
        consoleOpen: document.body.dataset.consoleOpen,
        playState: document.body.dataset.playState,
      };
    })()`);
    const allPresent = Object.values(ui.present).every(Boolean);
    check('Unity 工具栏/Console 控件齐全', allPresent, JSON.stringify(Object.entries(ui.present).filter(([, v]) => !v)));
    check('初始工具 move / world / 无吸附', ui.tool === 'move' && ui.space === 'world' && ui.snap === '0', JSON.stringify({ tool: ui.tool, space: ui.space, snap: ui.snap }));
    check('初始命令栈（仅初始状态）', ui.histDepth === '1' && ui.histLabel === '初始状态' && ui.undoDisabled && ui.redoDisabled, JSON.stringify({ depth: ui.histDepth, label: ui.histLabel }));
    check('初始 Play=stopped', ui.playState === 'stopped');
    await screenshot(cdp, 'p4m3-toolbar.png');

    // Inspector 分区折叠
    await evalExpr(cdp, `window.__DT_STUDIO__.selectNode('motor01')`);
    await sleep(500);
    const insp = await evalExpr(cdp, `(() => ({
      node: !!document.querySelector('[data-testid="insp-section-node"]'),
      transformOpen: document.querySelector('[data-testid="insp-section-transform"]')?.open === true,
      material: !!document.querySelector('[data-testid="insp-section-material"]'),
      fx: !!document.querySelector('[data-testid="insp-section-fx"]'),
      anim: !!document.querySelector('[data-testid="insp-section-animation"]'),
      events: !!document.querySelector('[data-testid="insp-section-events"]'),
      bindings: !!document.querySelector('[data-testid="insp-section-bindings"]'),
      posX: !!document.querySelector('[data-testid="pos-x"]'),
    }))()`);
    check('Inspector 分区折叠（节点/Transform/材质/特效/动画/事件/绑定）', Object.values(insp).every(Boolean), JSON.stringify(insp));

    // ======== 2) 工具 / 坐标系 / 吸附 / 快捷键 QWER + F ========
    for (const [k, tool] of [['q', 'select'], ['w', 'move'], ['e', 'rotate'], ['r', 'scale']]) {
      await key(cdp, k);
      await sleep(150);
      const t = await evalExpr(cdp, `window.__DT_STUDIO__.state.tool`);
      check(`快捷键 ${k.toUpperCase()} → ${tool}`, t === tool, t);
    }
    const spaceClick = await evalExpr(cdp, `(async () => {
      const wait = () => new Promise(r => setTimeout(r, 80));
      document.querySelector('[data-testid="space-local"]').click();
      await wait();
      const local = { ds: document.body.dataset.transformSpace, ed: window.__DT_STUDIO__.editor.transformSpace };
      document.querySelector('[data-testid="space-world"]').click();
      await wait();
      const world = { ds: document.body.dataset.transformSpace, ed: window.__DT_STUDIO__.editor.transformSpace };
      return { local, world };
    })()`);
    check('Local/World 切换', spaceClick.local.ds === 'local' && spaceClick.local.ed === 'local' && spaceClick.world.ds === 'world' && spaceClick.world.ed === 'world', JSON.stringify(spaceClick));
    const snapOn = await evalExpr(cdp, `(async () => {
      const s = window.__DT_STUDIO__;
      s.setGizmoMode('move');
      document.querySelector('[data-testid="snap-toggle"]').click();
      await new Promise(r => setTimeout(r, 80));
      return { ds: document.body.dataset.snap, dist: s.editor.gm.gizmos.positionGizmo?.snapDistance };
    })()`);
    check('吸附开关（位移 0.5m）', snapOn.ds === '1' && snapOn.dist === 0.5, JSON.stringify(snapOn));
    await evalExpr(cdp, `(async () => { document.querySelector('[data-testid="snap-toggle"]').click(); await new Promise(r => setTimeout(r, 80)); })()`);

    const focus = await evalExpr(cdp, `(() => {
      const s = window.__DT_STUDIO__;
      window.__FOCUS_CALLED__ = 0;
      window.__FLY_CALLED__ = 0;
      const origFocus = s.editor.focusSelection.bind(s.editor);
      s.editor.focusSelection = () => { window.__FOCUS_CALLED__ += 1; return origFocus(); };
      const origFly = s.editor._flyCamera.bind(s.editor);
      s.editor._flyCamera = (t, r) => { window.__FLY_CALLED__ += 1; return origFly(t, r); };
      return true;
    })()`);
    await key(cdp, 'f');
    await sleep(600);
    const focusState = await evalExpr(cdp, `({ focus: window.__FOCUS_CALLED__, fly: window.__FLY_CALLED__ })`);
    check('快捷键 F 触发聚焦（包围盒中心飞行）', focus && focusState.focus === 1 && focusState.fly === 1, JSON.stringify(focusState));

    // 锁定：锁定后不可选中
    const lock = await evalExpr(cdp, `((() => {
      const s = window.__DT_STUDIO__;
      s.toggleNodeLock('pump01');
      s.selectNode('pump01');
      const locked = { selected: [...s.state.selectedIds], ds: JSON.parse(document.body.dataset.lockedNodes || '[]') };
      s.toggleNodeLock('pump01');
      s.selectNode('pump01');
      const after = [...s.state.selectedIds];
      const unlocked = { selected: after };
      return { locked, unlocked };
    })())`);
    check('锁定节点禁止选中，解锁恢复', !lock.locked.selected.includes('pump01') && lock.locked.ds.includes('pump01') && lock.unlocked.selected.includes('pump01'), JSON.stringify(lock));

    // ======== 3) 单节点移动 → Undo → Redo ========
    const move1 = await evalExpr(cdp, `(async () => {
      const s = window.__DT_STUDIO__;
      s.selectNode('motor01');
      const p0 = ${NODE_POS('motor01')};
      s.translateSelection([1.5, 0, 0]);
      const rootX = s.editor.roots.get('motor01').position.x;
      await new Promise(r => setTimeout(r, 450));
      const p1 = ${NODE_POS('motor01')};
      const hist1 = s.historyInfo();
      await s.undo();
      const pU = ${NODE_POS('motor01')};
      const undoLabelBtn = document.querySelector('[data-testid="undo"]').title;
      await s.redo();
      const pR = ${NODE_POS('motor01')};
      return { p0, p1, pU, pR, rootX, hist1, undoLabelBtn, hist: s.historyInfo() };
    })()`);
    const moved1 = Math.abs(move1.p1[0] - (move1.p0[0] + 1.5)) < 0.01;
    const undo1 = Math.abs(move1.pU[0] - move1.p0[0]) < 1e-4;
    const redo1 = Math.abs(move1.pR[0] - move1.p1[0]) < 1e-4;
    check('移动节点写回（状态 + 视口）', moved1 && Math.abs(move1.rootX - move1.p1[0]) < 0.01, JSON.stringify({ p0: move1.p0, p1: move1.p1, rootX: move1.rootX }));
    check('Undo 恢复位置 + 命令标签', undo1 && move1.hist1.label === '移动 motor01', JSON.stringify({ pU: move1.pU, label: move1.hist1.label }));
    check('Redo 重新应用', redo1, JSON.stringify({ pR: move1.pR }));
    const redoLog = await evalExpr(cdp, `Array.from(document.querySelectorAll('.console-entry')).map(el => el.textContent).filter(t => t.includes('重做'))`);
    check('Redo 命令日志标签正确', redoLog.some((t) => t.includes('重做：移动 motor01')), JSON.stringify(redoLog.slice(-3)));
    await screenshot(cdp, 'p4m3-undo.png');

    // ======== 4) Inspector 属性修改 → Undo ========
    const propEdit = await evalExpr(cdp, `(async () => {
      const s = window.__DT_STUDIO__;
      s.selectNode('motor01');
      await new Promise(r => setTimeout(r, 200));
      const before = ${NODE_POS('motor01')};
      const input = document.querySelector('[data-testid="pos-x"]');
      input.value = String(Number(before[0]) + 2.25);
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(r => setTimeout(r, 450));
      const after = ${NODE_POS('motor01')};
      const label = s.historyInfo().label;
      await s.undo();
      await new Promise(r => setTimeout(r, 250));
      const undone = ${NODE_POS('motor01')};
      return { before, after, undone, label };
    })()`);
    check('Inspector 修改位置 + 命令标签', Math.abs(propEdit.after[0] - (propEdit.before[0] + 2.25)) < 0.01 && /motor01/.test(propEdit.label), JSON.stringify({ before: propEdit.before, after: propEdit.after, label: propEdit.label }));
    check('属性修改可撤销', Math.abs(propEdit.undone[0] - propEdit.before[0]) < 1e-4, JSON.stringify(propEdit.undone));

    // ======== 5) 多选 + 整体平移（gizmo 路径）→ Undo/Redo → 保存回读 ========
    const multiSelect = await evalExpr(cdp, `(() => {
      const s = window.__DT_STUDIO__;
      s.selectNode('motor01');
      s.selectNode('pump01', { additive: true });
      return { ids: [...s.state.selectedIds] };
    })()`);
    await sleep(300);
    const multiUi = await evalExpr(cdp, `(() => {
      const s = window.__DT_STUDIO__;
      const ed = s.editor;
      const p = ed.pivot.position;
      const avg = ['motor01','pump01'].reduce((acc,id)=>{ const r=ed.roots.get(id); return [acc[0]+r.position.x, acc[1]+r.position.y, acc[2]+r.position.z]; }, [0,0,0]).map(v=>v/2);
      return {
        pivotMatches: Math.abs(p.x-avg[0])<1e-3 && Math.abs(p.y-avg[1])<1e-3 && Math.abs(p.z-avg[2])<1e-3,
        attachedIsPivot: ed.gm.gizmos.positionGizmo?.attachedNode === ed.pivot,
        treeSelected: document.querySelectorAll('.tree-item.selected').length,
        dsCount: document.body.dataset.selectionCount,
        statusText: document.querySelector('[data-testid="status-selection"]')?.textContent || '',
      };
    })()`);
    check('多选两节点 + 平均枢轴 gizmo', multiSelect.ids.length === 2 && multiUi.pivotMatches && multiUi.attachedIsPivot, JSON.stringify(multiUi));
    check('场景树/状态栏同步多选', multiUi.treeSelected === 2 && multiUi.statusText.includes('2'), JSON.stringify({ tree: multiUi.treeSelected, status: multiUi.statusText }));
    await screenshot(cdp, 'p4m3-multi-select.png');

    const multiDrag = await evalExpr(cdp, `(async () => {
      const s = window.__DT_STUDIO__;
      const ed = s.editor;
      const before = {
        motor01: ${NODE_POS('motor01')},
        pump01: ${NODE_POS('pump01')},
      };
      ed._onGizmoDragStart();
      ed.pivot.position.x += 2;
      ed.pivot.position.y += 0.5;
      ed._applyMultiDrag();
      ed._onGizmoDragEnd();
      await new Promise(r => setTimeout(r, 450));
      const after = {
        motor01: ${NODE_POS('motor01')},
        pump01: ${NODE_POS('pump01')},
      };
      const label = s.historyInfo().label;
      await s.undo();
      const undone = { motor01: ${NODE_POS('motor01')}, pump01: ${NODE_POS('pump01')} };
      await s.redo();
      const redone = { motor01: ${NODE_POS('motor01')}, pump01: ${NODE_POS('pump01')} };
      return { before, after, undone, redone, label };
    })()`);
    const dm = (a, b, dx) => Math.abs(a[0] - (b[0] + dx[0])) < 0.01 && Math.abs(a[1] - (b[1] + dx[1])) < 0.01;
    check('多选整体平移（两节点 +2/+0.5）', dm(multiDrag.after.motor01, multiDrag.before.motor01, [2, 0.5]) && dm(multiDrag.after.pump01, multiDrag.before.pump01, [2, 0.5]) && multiDrag.label === '变换 2 个对象', JSON.stringify({ after: multiDrag.after, label: multiDrag.label }));
    check('多选平移可撤销/重做', dm(multiDrag.undone.motor01, multiDrag.before.motor01, [0, 0]) && dm(multiDrag.redone.motor01, multiDrag.before.motor01, [2, 0.5]), JSON.stringify({ undone: multiDrag.undone, redone: multiDrag.redone }));

    // ======== 6) 框选（marquee 处理器链路） ========
    // 先回到全景机位，避免此前 F 聚焦把相机拉近导致节点不在框内
    await evalExpr(cdp, `(() => {
      window.__DT_STUDIO__.editor.applyCamera({ alpha: -1.53, beta: 0.95, radius: 44, target: [0, 2.6, 0] });
      return true;
    })()`);
    await sleep(500);
    const box = await evalExpr(cdp, `(async () => {
      const s = window.__DT_STUDIO__;
      const ed = s.editor;
      s.selectNode(null);
      const rect = ed.canvas.getBoundingClientRect();
      const x0 = rect.left + 8, y0 = rect.top + 8;
      const x1 = rect.left + rect.width * 0.55, y1 = rect.top + rect.height * 0.55;
      ed.scene.onPointerObservable.notifyObservers({
        type: 1,
        event: { shiftKey: true, button: 0, clientX: x0, clientY: y0 },
        pickInfo: { pickedMesh: null },
      });
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: (x0+x1)/2, clientY: (y0+y1)/2 }));
      const marquee = document.querySelector('.dt-marquee');
      const visible = !!marquee && marquee.style.display === 'block';
      window.dispatchEvent(new PointerEvent('pointerup', { clientX: x1, clientY: y1 }));
      await new Promise(r => setTimeout(r, 250));
      return { visible, ids: [...s.state.selectedIds] };
    })()`);
    check('Shift 框选：矩形可见 + 多节点入选', box.visible && box.ids.length >= 2, JSON.stringify(box));

    const editErrors = await evalExpr(cdp, `({ errors: Number(document.body.dataset.consoleErrors || 0), total: Number(document.body.dataset.consoleTotal || 0) })`);
    check('编辑阶段无控制台错误', editErrors.errors === 0, JSON.stringify(editErrors));

    // ======== 7) 复制 / 删除 / Esc 快捷键（可撤销） ========
    const dup = await evalExpr(cdp, `(async () => {
      const s = window.__DT_STUDIO__;
      s.selectNode('motor01');
      const n0 = s.state.scene.nodes.length;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', ctrlKey: true, bubbles: true }));
      await new Promise(r => setTimeout(r, 350));
      const n1 = s.state.scene.nodes.length;
      const label = s.historyInfo().label;
      await s.undo();
      const n2 = s.state.scene.nodes.length;
      return { n0, n1, n2, label };
    })()`);
    check('Ctrl+D 复制节点并可撤销', dup.n1 === dup.n0 + 1 && dup.n2 === dup.n0 && /复制节点 motor01/.test(dup.label), JSON.stringify(dup));

    const del = await evalExpr(cdp, `(async () => {
      const s = window.__DT_STUDIO__;
      s.selectNode('motor01');
      const n0 = s.state.scene.nodes.length;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
      await new Promise(r => setTimeout(r, 350));
      const n1 = s.state.scene.nodes.length;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
      await new Promise(r => setTimeout(r, 700));
      const n2 = s.state.scene.nodes.length;
      return { n0, n1, n2 };
    })()`);
    check('Delete 删除节点 + Ctrl+Z 撤销', del.n1 === del.n0 - 1 && del.n2 === del.n0, JSON.stringify(del));

    const esc = await evalExpr(cdp, `(async () => {
      const s = window.__DT_STUDIO__;
      s.selectNode('pump01');
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await new Promise(r => setTimeout(r, 150));
      return { ids: [...s.state.selectedIds] };
    })()`);
    check('Esc 取消选中', esc.ids.length === 0, JSON.stringify(esc));

    // ======== 8) Ctrl+S 保存 + 回读（多选平移持久化） ========
    const saveBefore = await evalExpr(cdp, `(() => {
      const s = window.__DT_STUDIO__;
      return { depth: s.historyInfo().depth, motor01: ${NODE_POS('motor01')}, pump01: ${NODE_POS('pump01')}, dirty: s.state.dirty };
    })()`);
    await evalExpr(cdp, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }))`);
    const saved = await waitFor(cdp, "document.body.dataset.dirty==='0'", 20000);
    const saveAfter = await evalExpr(cdp, `(() => {
      const s = window.__DT_STUDIO__;
      return { depth: s.historyInfo().depth, motor01: ${NODE_POS('motor01')}, pump01: ${NODE_POS('pump01')} };
    })()`);
    check('Ctrl+S 保存成功（dirty=0）', saved, JSON.stringify({ dirty: saveAfter }));
    check('保存不清空命令栈', saveAfter.depth === saveBefore.depth, JSON.stringify({ before: saveBefore.depth, after: saveAfter.depth }));

    const disk = await (await fetch(`${STUDIO_BASE}/api/scene?file=${TEST_FILE}`)).json();
    const diskMotor = disk.scene.nodes.find((n) => n.id === 'motor01')?.transform?.position || [];
    const diskPump = disk.scene.nodes.find((n) => n.id === 'pump01')?.transform?.position || [];
    check('保存回读：motor01 位置持久化', Math.abs(diskMotor[0] - saveAfter.motor01[0]) < 1e-3 && Math.abs(diskMotor[1] - saveAfter.motor01[1]) < 1e-3, JSON.stringify({ disk: diskMotor, state: saveAfter.motor01 }));
    check('保存回读：pump01 位置持久化', Math.abs(diskPump[0] - saveAfter.pump01[0]) < 1e-3 && Math.abs(diskPump[1] - saveAfter.pump01[1]) < 1e-3, JSON.stringify({ disk: diskPump, state: saveAfter.pump01 }));

    await evalExpr(cdp, `window.__DT_STUDIO__.loadSceneFile(${JSON.stringify(TEST_FILE)})`);
    await waitFor(cdp, "document.body.dataset.dirty==='0'");
    await sleep(600);
    const reload = await evalExpr(cdp, `(() => {
      const s = window.__DT_STUDIO__;
      return { motor01: ${NODE_POS('motor01')}, pump01: ${NODE_POS('pump01')}, depth: s.historyInfo().depth, label: s.historyInfo().label };
    })()`);
    check('重新打开场景坐标一致 + 命令栈重置', Math.abs(reload.motor01[0] - saveAfter.motor01[0]) < 1e-3 && reload.depth === 1 && reload.label === '初始状态', JSON.stringify(reload));

    // ======== 9) Console：捕获 / 过滤 / 定位 / 清空 ========
    const consoleTest = await evalExpr(cdp, `(async () => {
      const s = window.__DT_STUDIO__;
      const before = Number(document.body.dataset.consoleTotal || 0);
      console.error('P4M3_CONSOLE_CAPTURE');
      s.logConsole('event', 'P4M3_LOCATE_NODE', { nodeId: 'motor01' });
      await new Promise(r => setTimeout(r, 300));
      const after = Number(document.body.dataset.consoleTotal || 0);
      const errors = Number(document.body.dataset.consoleErrors || 0);
      const badge = document.querySelector('[data-testid="console-error-badge"]')?.textContent;
      document.querySelector('[data-testid="console-filter-error"]').click();
      await new Promise(r => setTimeout(r, 200));
      const errRows = Array.from(document.querySelectorAll('.console-entry')).map(el => el.className).filter(c => c.includes('error')).length;
      const totalRows = document.querySelectorAll('.console-entry').length;
      document.querySelector('[data-testid="console-filter-all"]').click();
      await new Promise(r => setTimeout(r, 150));
      const locateRow = Array.from(document.querySelectorAll('.console-entry.locatable')).find(el => el.textContent.includes('P4M3_LOCATE_NODE'));
      locateRow?.click();
      await new Promise(r => setTimeout(r, 200));
      return { before, after, errors, badge, errRows, totalRows, located: [...s.state.selectedIds] };
    })()`);
    check('Console 捕获 console.error 且错误角标', consoleTest.after > consoleTest.before && consoleTest.errors >= 1 && Number(consoleTest.badge) >= 1, JSON.stringify({ after: consoleTest.after, errors: consoleTest.errors, badge: consoleTest.badge }));
    check('Console 级别过滤（错误）', consoleTest.errRows > 0 && consoleTest.totalRows === consoleTest.errRows, JSON.stringify({ errRows: consoleTest.errRows, totalRows: consoleTest.totalRows }));
    check('Console 点击日志定位节点', consoleTest.located.includes('motor01'), JSON.stringify(consoleTest.located));
    await screenshot(cdp, 'p4m3-console.png');
    const clearRes = await click(cdp, '[data-testid="console-clear"]');
    await sleep(300);
    const cleared = await evalExpr(cdp, `({ total: document.body.dataset.consoleTotal, errors: document.body.dataset.consoleErrors })`);
    check('Console 清空', clearRes && cleared.total === '0' && cleared.errors === '0', JSON.stringify(cleared));

    // ======== 10) Play：运行 / 暂停 / 继续 / 停止（编辑数据不变） ========
    await evalExpr(cdp, `window.__DT_STUDIO__.loadSceneFile('animation-demo.scene.json')`);
    check('加载 animation-demo 场景', await waitFor(cdp, "document.body.dataset.sceneId==='animation-demo'"), 'animation-demo');
    await sleep(1200);

    const playStart = await evalExpr(cdp, `(async () => {
      const s = window.__DT_STUDIO__;
      window.__SCENE_BEFORE__ = JSON.stringify(s.state.scene);
      const anims = (s.state.scene.animations || []).length;
      const ok = await s.play.start();
      return { ok, anims, status: s.play.state.status };
    })()`);
    check('Play 启动（草稿提交成功）', playStart.ok && playStart.anims > 0 && playStart.status === 'starting', JSON.stringify(playStart));
    const draftOnDisk = fs.existsSync(path.join(PUBLIC_SCENES, '__play-draft.json'));
    check('Play 写入临时草稿 __play-draft.json（不写正式场景）', draftOnDisk);
    check('Play 收到 Runtime 就绪统计', await waitFor(cdp, "window.__DT_STUDIO__.play.state.stats && window.__DT_STUDIO__.play.state.stats.ready===true", 30000));
    await sleep(2200);
    const playing = await evalExpr(cdp, `(() => {
      const s = window.__DT_STUDIO__;
      const stats = JSON.parse(document.body.dataset.playStats || '{}');
      return {
        status: s.play.state.status,
        runs: stats.animationRuns,
        paused: stats.paused,
        frame: !!document.querySelector('[data-testid="play-frame"]'),
        shellLocked: document.querySelector('.studio-shell').classList.contains('is-playing'),
        ds: document.body.dataset.playState,
      };
    })()`);
    check('Play 运行中：iframe + 动画运行', playing.frame && playing.status === 'playing' && playing.runs >= 1 && !playing.paused, JSON.stringify(playing));
    check('Play 期间编辑锁定（is-playing + 工具栏禁用）', playing.shellLocked && playing.ds === 'playing');
    await screenshot(cdp, 'p4m3-play.png');

    const editWhilePlay = await evalExpr(cdp, `(async () => {
      const s = window.__DT_STUDIO__;
      const n0 = s.state.scene.nodes.length;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', ctrlKey: true, bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
      await new Promise(r => setTimeout(r, 300));
      return { n0, n1: s.state.scene.nodes.length };
    })()`);
    check('Play 期间编辑快捷键被禁用', editWhilePlay.n0 === editWhilePlay.n1, JSON.stringify(editWhilePlay));

    await evalExpr(cdp, `window.__DT_STUDIO__.play.pause()`);
    await sleep(1200);
    const paused1 = await evalExpr(cdp, `(() => {
      const stats = JSON.parse(document.body.dataset.playStats || '{}');
      return { status: window.__DT_STUDIO__.play.state.status, paused: stats.paused, runs: stats.animationRuns };
    })()`);
    await sleep(1500);
    const paused2 = await evalExpr(cdp, `JSON.parse(document.body.dataset.playStats || '{}')`);
    check('Pause：状态 paused + 动画 runs 冻结', paused1.status === 'paused' && paused1.paused === true && paused2.animationRuns === paused1.runs, JSON.stringify({ p1: paused1, p2: paused2.animationRuns }));

    await evalExpr(cdp, `window.__DT_STUDIO__.play.resume()`);
    await sleep(1200);
    const resumed = await evalExpr(cdp, `(() => {
      const stats = JSON.parse(document.body.dataset.playStats || '{}');
      return { status: window.__DT_STUDIO__.play.state.status, paused: stats.paused };
    })()`);
    check('继续播放（paused=false）', resumed.status === 'playing' && resumed.paused === false, JSON.stringify(resumed));

    await evalExpr(cdp, `window.__DT_STUDIO__.play.stop()`);
    await sleep(900);
    const stopped = await evalExpr(cdp, `(() => {
      const s = window.__DT_STUDIO__;
      return {
        status: s.play.state.status,
        sameScene: JSON.stringify(s.state.scene) === window.__SCENE_BEFORE__,
        frame: !!document.querySelector('[data-testid="play-frame"]'),
        ds: document.body.dataset.playState,
      };
    })()`);
    check('Stop 返回编辑态且编辑数据不变', stopped.status === 'stopped' && stopped.sameScene && !stopped.frame && stopped.ds === 'stopped', JSON.stringify(stopped));
    const draftGone = !fs.existsSync(path.join(PUBLIC_SCENES, '__play-draft.json')) && !fs.existsSync(path.join(DIST_SCENES, '__play-draft.json'));
    check('Stop 清理草稿文件', draftGone);
    const scenesList = await (await fetch(`${STUDIO_BASE}/api/scenes`)).json();
    check('草稿不进入场景列表', scenesList.ok && !scenesList.scenes.some((f) => f.startsWith('__')), JSON.stringify(scenesList.scenes));

    const badDraft = await fetch(`${STUDIO_BASE}/api/play-draft`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'broken' }),
    });
    check('Play 草稿 API 拒绝非法场景（400）', badDraft.status === 400);

    // 截图亮度（工具栏截图中心区域非黑屏）
    const luma = pngLumaStats(fs.readFileSync(path.join(LOGS, 'p4m3-toolbar.png')), { x0: 0.3, y0: 0.25, x1: 0.7, y1: 0.75 });
    check('截图非黑屏（3D 视口亮度）', luma.brightFrac > 0.02 && luma.mean > 10, JSON.stringify(luma));

    // ======== 汇总 ========
    console.log(`\n===== P4-M3 Unity UX E2E：${results.length - failures}/${results.length} PASS =====`);
    if (failures) {
      console.log('失败项：');
      for (const r of results.filter((x) => !x.ok)) console.log(' -', r.name, r.detail);
    }
  } catch (e) {
    failures += 1;
    console.error('E2E 异常终止:', e.stack || e.message);
  } finally {
    try { await cdp?.send('Browser.close'); } catch { /* ignore */ }
    try { chrome.kill(); } catch { /* ignore */ }
    // 清理测试产物（留档到 logs/）
    try {
      const final = await (await fetch(`${STUDIO_BASE}/api/scene?file=${TEST_FILE}`)).json();
      if (final.ok) fs.writeFileSync(path.join(LOGS, 'p4m3-unity-test-final.json'), JSON.stringify(final.scene, null, 2));
    } catch { /* ignore */ }
    for (const dir of [PUBLIC_SCENES, DIST_SCENES]) {
      fs.rmSync(path.join(dir, TEST_FILE), { force: true });
      fs.rmSync(path.join(dir, '__play-draft.json'), { force: true });
    }
    process.exitCode = failures ? 1 : 0;
  }
})();
