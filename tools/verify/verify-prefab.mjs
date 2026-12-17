// P4-M4 组件化 Inspector + Prefab/模板 v1 E2E。
// 运行：node tools/verify/verify-prefab.mjs
// 前置：Studio 5190、Viewer 5180 已启动；本脚本自建并清理测试场景与模板。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setupStudioAuth, setCdpCookie } from './lib/studio-auth.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOGS = path.join(ROOT, 'logs');
const PROFILE = path.join(LOGS, 'chrome-p4m4');
const PORT = 9223;
const STUDIO_BASE = 'http://127.0.0.1:5190';
const VIEWER_BASE = 'http://127.0.0.1:5180';
const TEST_FILE = 'prefab-e2e.scene.json';
const GATE_FILE = 'prefab-gate.scene.json';
const PUBLIC_SCENES = path.join(ROOT, 'viewer', 'public', 'scenes');
const DIST_SCENES = path.join(ROOT, 'viewer', 'dist', 'scenes');
const PREFAB_DATA = path.join(ROOT, 'data', 'prefabs');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const NAME_3D = 'E2E 泵组模板';
const NAME_2D = 'E2E 2D 指标组';

const results = [];
let failures = 0;
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  · ' + detail : ''}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const apiScene = async (file) => (await (await fetch(`${STUDIO_BASE}/api/scene?file=${encodeURIComponent(file)}`)).json());

fs.mkdirSync(LOGS, { recursive: true });

// 权限管理 v1：登录 Studio（宿主 fetch 自动带会话；CDP 注入 Cookie）
const AUTH = await setupStudioAuth();
fs.rmSync(PROFILE, { recursive: true, force: true });
for (const f of [TEST_FILE, GATE_FILE]) {
  fs.rmSync(path.join(PUBLIC_SCENES, f), { force: true });
  fs.rmSync(path.join(DIST_SCENES, f), { force: true });
}

// ======== 测试场景：3 节点子树（组 + 2 子节点）+ 各类内部引用 + componentState ========
const base = await apiScene('factory.scene.json');
if (!base.ok) throw new Error('无法读取 factory.scene.json: ' + base.error);
const scene = JSON.parse(JSON.stringify(base.scene));
scene.version = 1.8;
scene.nodes.push({
  id: 'grp-test', name: '测试泵组', kind: 'group',
  transform: { position: [7, 0, -2], rotation: [0, 0, 0], scaling: [1, 1, 1] },
});
scene.nodes.push({
  id: 'grp-part-a', name: '泵 A', kind: 'procedural.crate', parent: 'grp-test', entityRef: 'Pump-01',
  transform: { position: [0, 0.4, 0], rotation: [0, 0, 0], scaling: [1, 1, 1] },
  componentState: { fx: { enabled: false } },
});
scene.nodes.push({
  id: 'grp-part-b', name: '泵 B', kind: 'procedural.crate', parent: 'grp-test',
  transform: { position: [1.2, 0.4, 0], rotation: [0, 0, 0], scaling: [1, 1, 1] },
});
scene.effects = scene.effects || [];
scene.effects.push({ id: 'grp-fx', type: 'fire', enabled: true, node: 'grp-part-a', offset: [0, 1, 0], intensity: 0.7 });
scene.events = scene.events || [];
scene.events.push({
  id: 'grp-click', trigger: { type: 'click', match: { nodePattern: 'grp-part-a' } },
  actions: [{ type: 'toast', level: 'info', message: 'GRP-CLICKED-{nodeId}', ttlMs: 3000 }],
});
scene.animations = scene.animations || [];
scene.animations.push({
  id: 'grp-anim', name: '泵 B 浮动', loop: true, duration: 2, trigger: { type: 'script' },
  tracks: [{
    id: 'grp-anim-trk', kind: 'node', channel: 'position', node: 'grp-part-b',
    keyframes: [{ t: 0, v: [0, 0.4, 0], easing: 'linear' }, { t: 2, v: [0, 1.4, 0], easing: 'linear' }],
  }],
});
scene.bindings = scene.bindings || { rules: [] };
scene.bindings.rules = scene.bindings.rules || [];
scene.bindings.rules.push({
  id: 'grp-rule', source: { entity: 'Pump-01', key: 'rpm' }, target: { node: 'grp-part-a' },
  type: 'spin', params: { factor: 0.02, axis: 'y' },
});
scene.ui = scene.ui || {};
scene.ui.overlays = scene.ui.overlays || [];
scene.ui.overlays.push({ id: 'grp-label', type: 'label', anchor: 'grp-part-b', title: '泵 B', offset: [0, 2, 0], width: 3.5 });

const created = await (await fetch(`${STUDIO_BASE}/api/scene`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ file: TEST_FILE, scene }),
})).json();
if (!created.ok) throw new Error('创建测试场景失败: ' + JSON.stringify(created).slice(0, 400));
console.log('测试场景已创建:', TEST_FILE);

// 运行时门控场景（material/fx/animation/events/bindings/label 全禁用 vs 启用）
const gate = JSON.parse(JSON.stringify(base.scene));
gate.version = 1.8;
gate.materials = gate.materials || [];
gate.materials.push({
  id: 'mat-test', name: '测试材质', type: 'pbr',
  params: { baseColor: '#ff6600', metallic: 0.2, roughness: 0.4, emissiveColor: '#000000', emissiveIntensity: 1, alpha: 1 },
  textures: {},
});
const gatePump = gate.nodes.find((n) => n.id === 'pump01');
gatePump.materialRef = 'mat-test';
gatePump.componentState = {
  material: { enabled: false }, fx: { enabled: false }, animation: { enabled: false },
  events: { enabled: false }, bindings: { enabled: false }, label: { enabled: false },
};
gate.nodes.find((n) => n.id === 'tank01').materialRef = 'mat-test';
gate.effects = [
  { id: 'fx-pump-off', type: 'fire', enabled: true, node: 'pump01', offset: [0, 1, 0], intensity: 0.8 },
  { id: 'fx-tank-on', type: 'fire', enabled: true, node: 'tank01', offset: [0, 1, 0], intensity: 0.8 },
];
gate.events = gate.events || [];
gate.events.push({
  id: 'evt-pump-toast', trigger: { type: 'click', match: { nodePattern: 'pump01' } },
  actions: [{ type: 'toast', level: 'info', message: 'PUMP-CLICKED', ttlMs: 3000 }],
});
gate.animations = [{
  id: 'anim-test-pump', name: '泵测试旋转', loop: true, duration: 2, trigger: { type: 'script' },
  tracks: [{
    id: 'trk-test-pump', kind: 'node', channel: 'rotation', node: 'pump01',
    keyframes: [{ t: 0, v: [0, 0, 0], easing: 'linear' }, { t: 2, v: [0, 3, 0], easing: 'linear' }],
  }],
}];
const gateCreated = await (await fetch(`${STUDIO_BASE}/api/scene`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ file: GATE_FILE, scene: gate }),
})).json();
if (!gateCreated.ok) throw new Error('创建门控场景失败: ' + JSON.stringify(gateCreated).slice(0, 400));
console.log('门控场景已创建:', GATE_FILE);

// ======== Chrome CDP ========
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

// 刷新/导航后等待 Studio 场景真正挂载（studioReady 可能早于场景加载完成）
async function waitSceneReady(cdp, timeoutMs = 15000) {
  const ok = await waitFor(cdp, `(() => {
    const S = window.__DT_STUDIO__;
    return !!S && Array.isArray(S.state?.scene?.nodes) && S.state.scene.nodes.length > 0;
  })()`, timeoutMs);
  if (ok) return;
  let diag = '';
  try {
    diag = JSON.stringify(await evalExpr(cdp, `({
      hasStudio: !!window.__DT_STUDIO__,
      studioReady: document.body.dataset.studioReady,
      hasScene: !!window.__DT_STUDIO__?.state?.scene,
      nodeCount: window.__DT_STUDIO__?.state?.scene?.nodes?.length ?? null,
    })`));
  } catch { /* ignore */ }
  try { await screenshot(cdp, 'p4m4-reload-scene-timeout.png'); } catch { /* ignore */ }
  throw new Error(`刷新后 ${timeoutMs}ms 内场景未就绪（现场截图 logs/p4m4-reload-scene-timeout.png）: ${diag}`);
}

// 轮询等待磁盘 scene.json 满足条件（保存接口为异步落盘）
async function waitDisk(file, predicate, timeoutMs = 8000) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    try {
      last = readJson(file);
      if (predicate(last)) return { ok: true, data: last };
    } catch { /* 文件写入中 */ }
    await sleep(250);
  }
  return { ok: false, data: last };
}

async function screenshot(cdp, name) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  const file = path.join(LOGS, name);
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
  console.log('SHOT  ' + file);
  return file;
}

let cdp;
let createdPrefabIds = [];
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

  // ======== 1) Studio 载入 + 组件 Inspector ========
  await cdp.send('Page.navigate', { url: `${STUDIO_BASE}/?scene=${TEST_FILE}` });
  const ready = await waitFor(cdp, `document.body.dataset.studioReady === '1' && !!window.__DT_STUDIO__`);
  check('Studio 载入测试场景', ready);
  await waitFor(cdp, `document.body.dataset.prefabsReady === '1'`);

  const builtins = await evalExpr(cdp, `window.__DT_STUDIO__.prefabState.items.filter(p => p.builtin).map(p => p.id)`);
  check('内置模板可用（泵组/储罐组）', builtins.length >= 2, JSON.stringify(builtins));

  await evalExpr(cdp, `window.__DT_STUDIO__.selectNode('grp-part-a')`);
  const inspOk = await waitFor(cdp, `(() => {
    const addMissing = !!document.querySelector('[data-testid=add-missing-material]');
    const fxEnabled = document.querySelector('[data-testid=comp-enabled-fx]')?.checked;
    const addOptions = [...document.querySelectorAll('[data-testid=add-component-select] option')].map(o => o.value).filter(Boolean);
    return addMissing && fxEnabled === false && addOptions.includes('material') && !addOptions.includes('fx');
  })()`, 5000);
  const insp = await evalExpr(cdp, `(() => ({
    sections: [...document.querySelectorAll('.insp-section summary')].map(s => s.textContent.trim().replace(/\\s+/g, ' ')),
    fxEnabled: document.querySelector('[data-testid=comp-enabled-fx]')?.checked,
    addMissing: !!document.querySelector('[data-testid=add-missing-material]'),
    addOptions: [...document.querySelectorAll('[data-testid=add-component-select] option')].map(o => o.value).filter(Boolean),
  }))()`);
  check('Inspector 组件化（Material 未挂载占位 + FX 禁用开关）', inspOk, JSON.stringify(insp));

  // 添加 Material 组件 + 用材质预设赋值
  await evalExpr(cdp, `document.querySelector('[data-testid=add-missing-material]').click()`);
  const hasMaterial = await waitFor(cdp,
    `!!window.__DT_STUDIO__.state.scene.nodes.find(n => n.id === 'grp-part-a')?.material`, 5000);
  check('添加 Material 组件（默认参数）', hasMaterial);

  await evalExpr(cdp, `window.__DT_STUDIO__.state.tab = 'materials'`);
  await waitFor(cdp, `!!document.querySelector('[data-testid=material-preset-brushed-steel]')`, 5000);
  await evalExpr(cdp, `document.querySelector('[data-testid=material-preset-brushed-steel]').click()`);
  const matRefOk = await waitFor(cdp,
    `window.__DT_STUDIO__.state.scene.nodes.find(n => n.id === 'grp-part-a')?.materialRef === 'mat-brushed-steel'`, 5000);
  const matRef = await evalExpr(cdp, `window.__DT_STUDIO__.state.scene.nodes.find(n => n.id === 'grp-part-a')?.materialRef`);
  check('材质预设赋给选中节点 Material 槽', matRefOk && matRef === 'mat-brushed-steel', matRef || '(空)');
  await evalExpr(cdp, `window.__DT_STUDIO__.state.tab = 'node'`);
  await waitFor(cdp, `!!document.querySelector('.material-drop')`, 5000);

  // 材质库行拖入 Material 槽 + 资源库纹理拖入纹理槽
  const dragMat = await evalExpr(cdp, `(async () => {
    const S = window.__DT_STUDIO__;
    const def = S.createMaterialFromPreset('copper', { assign: false, select: false });
    const drop = document.querySelector('.material-drop');
    const dt = new DataTransfer();
    dt.setData('application/x-dt-material', def.id);
    drop.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    await new Promise(r => setTimeout(r, 350));
    const node = S.state.scene.nodes.find(n => n.id === 'grp-part-a');
    const afterDrag = node.materialRef;
    const sel = document.querySelector('[data-testid=materialRef-select]');
    sel.value = 'mat-brushed-steel';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise(r => setTimeout(r, 300));
    return { def: def.id, afterDrag, restored: S.state.scene.nodes.find(n => n.id === 'grp-part-a').materialRef };
  })()`);
  check('材质行拖入 Material 槽赋值 materialRef', dragMat.afterDrag === dragMat.def && dragMat.restored === 'mat-brushed-steel', JSON.stringify(dragMat));

  const dragTex = await evalExpr(cdp, `(async () => {
    const S = window.__DT_STUDIO__;
    const url = '/assets/textures/tex-mxivft86-13la68.png';
    const role = document.querySelector('[data-testid=insp-tex-role]');
    role.value = 'albedo';
    role.dispatchEvent(new Event('change', { bubbles: true }));
    const dt = new DataTransfer();
    dt.setData('application/x-dt-texture', url);
    document.querySelector('.material-drop').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    await new Promise(r => setTimeout(r, 350));
    const mat = S.state.scene.materials.find(m => m.id === 'mat-brushed-steel');
    return { albedo: mat?.textures?.albedo || null, url };
  })()`);
  check('资源库纹理拖入纹理槽按角色写入', dragTex.albedo === dragTex.url, JSON.stringify(dragTex));

  await screenshot(cdp, 'p4m4-inspector-components.png');

  // 保存 + 磁盘回读（轮询等待异步落盘）
  await evalExpr(cdp, `window.__DT_STUDIO__.saveScene()`);
  const savedDisk = await waitDisk(path.join(PUBLIC_SCENES, TEST_FILE), (sc) => {
    const n = sc.nodes?.find((x) => x.id === 'grp-part-a');
    return sc.version === 1.8 && n?.materialRef === 'mat-brushed-steel' && n?.componentState?.fx?.enabled === false;
  }, 8000);
  const savedScene = savedDisk.data || {};
  const savedNode = savedScene.nodes?.find((n) => n.id === 'grp-part-a') || {};
  check('保存后 scene.json 含 materialRef + componentState（v1.8）', savedDisk.ok,
    JSON.stringify({ version: savedScene.version, materialRef: savedNode.materialRef, componentState: savedNode.componentState }));

  // 删除组件（确认）→ Undo
  await evalExpr(cdp, `(() => {
    window.confirm = () => true;
    document.querySelector('[data-testid=comp-remove-material]').click();
    return true;
  })()`);
  const deletedOk = await waitFor(cdp, `(() => {
    const n = window.__DT_STUDIO__.state.scene.nodes.find(n => n.id === 'grp-part-a');
    return !n?.materialRef && window.__DT_STUDIO__.nodeComponentPresence('grp-part-a').material === false;
  })()`, 5000);
  const deleted = await evalExpr(cdp, `(() => {
    const n = window.__DT_STUDIO__.state.scene.nodes.find(n => n.id === 'grp-part-a');
    return { ref: n?.materialRef || null, presence: window.__DT_STUDIO__.nodeComponentPresence('grp-part-a').material };
  })()`);
  check('删除 Material 组件（需确认，数据移除）', deletedOk, JSON.stringify(deleted));
  await evalExpr(cdp, `window.__DT_STUDIO__.undo()`);
  const undoMatOk = await waitFor(cdp,
    `window.__DT_STUDIO__.state.scene.nodes.find(n => n.id === 'grp-part-a')?.materialRef === 'mat-brushed-steel'`, 5000);
  const restored = await evalExpr(cdp, `window.__DT_STUDIO__.state.scene.nodes.find(n => n.id === 'grp-part-a')?.materialRef`);
  check('删除组件后 Undo 恢复 Material', undoMatOk && restored === 'mat-brushed-steel', restored || '(空)');

  // ======== 2) 多选批量 ========
  await evalExpr(cdp, `window.__DT_STUDIO__.selectNodes(['crate1','crate2'])`);
  const multiOk = await waitFor(cdp, `(() => {
    const label = document.querySelector('[data-testid=multi-select-inspector] summary')?.textContent.trim() || '';
    return label.includes('2 个对象') && !!document.querySelector('[data-testid=multi-show]') &&
      !!document.querySelector('[data-testid=multi-lock]') && !!document.querySelector('[data-testid=multi-comp-disable]');
  })()`, 5000);
  const multi = await evalExpr(cdp, `(() => ({
    label: document.querySelector('[data-testid=multi-select-inspector] summary')?.textContent.trim(),
    hasBatch: !!document.querySelector('[data-testid=multi-show]') && !!document.querySelector('[data-testid=multi-lock]') && !!document.querySelector('[data-testid=multi-comp-disable]'),
  }))()`);
  check('多选 Inspector 聚合「2 个对象」+ 批量操作', multiOk, JSON.stringify(multi));
  await evalExpr(cdp, `document.querySelector('[data-testid=multi-show]').click()`);
  await evalExpr(cdp, `window.__DT_STUDIO__.setNodesVisible(['crate1','crate2'], false)`);
  const hiddenOk = await waitFor(cdp, `(() => {
    const s = window.__DT_STUDIO__.state.scene;
    return ['crate1','crate2'].every(id => s.nodes.find(n => n.id === id)?.visible === false);
  })()`, 5000);
  const hidden = await evalExpr(cdp, `(() => {
    const s = window.__DT_STUDIO__.state.scene;
    return ['crate1','crate2'].map(id => s.nodes.find(n => n.id === id)?.visible);
  })()`);
  check('批量隐藏后节点 visible=false', hiddenOk, JSON.stringify(hidden));
  await evalExpr(cdp, `window.__DT_STUDIO__.undo()`);
  await waitFor(cdp, `(() => {
    const s = window.__DT_STUDIO__.state.scene;
    return ['crate1','crate2'].every(id => s.nodes.find(n => n.id === id)?.visible !== false);
  })()`, 5000);
  // 撤销会按历史快照恢复选中集：显式重选，保证多选批量面板可用
  await evalExpr(cdp, `window.__DT_STUDIO__.selectNodes(['crate1','crate2'])`);
  await waitFor(cdp, `!!document.querySelector('[data-testid=multi-lock]')`, 5000);

  await evalExpr(cdp, `document.querySelector('[data-testid=multi-lock]').click()`);
  const lockedOk = await waitFor(cdp, `(() => {
    const s = window.__DT_STUDIO__.state;
    return ['crate1','crate2'].every(id => (s.lockedNodes || []).includes(id));
  })()`, 5000);
  const locked = await evalExpr(cdp, `(() => {
    const s = window.__DT_STUDIO__.state;
    return ['crate1','crate2'].map(id => (s.lockedNodes || []).includes(id));
  })()`);
  check('批量锁定节点', lockedOk, JSON.stringify(locked));
  // 锁定不是撤销项：通过 API 解锁，恢复后续多选用例
  await evalExpr(cdp, `window.__DT_STUDIO__.setNodesLocked(['crate1','crate2'], false)`);

  // 批量启用/禁用组件：pump01 + motor01 均有 Events
  await evalExpr(cdp, `window.__DT_STUDIO__.selectNodes(['pump01','motor01'])`);
  await waitFor(cdp, `!!document.querySelector('[data-testid=multi-comp-disable]')`, 5000);
  await evalExpr(cdp, `(() => {
    const sel = document.querySelector('[data-testid=multi-comp-select]');
    sel.value = 'events';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('[data-testid=multi-comp-disable]').click();
  })()`);
  const batchOffOk = await waitFor(cdp, `(() => {
    const s = window.__DT_STUDIO__.state.scene;
    return ['pump01','motor01'].every(id => s.nodes.find(n => n.id === id)?.componentState?.events?.enabled === false);
  })()`, 5000);
  const batchOff = await evalExpr(cdp, `(() => {
    const s = window.__DT_STUDIO__.state.scene;
    return ['pump01','motor01'].map(id => s.nodes.find(n => n.id === id)?.componentState?.events?.enabled);
  })()`);
  check('批量禁用组件（Events ×2）写入 componentState', batchOffOk, JSON.stringify(batchOff));
  await evalExpr(cdp, `document.querySelector('[data-testid=multi-comp-enable]').click()`);
  const batchOnOk = await waitFor(cdp, `(() => {
    const s = window.__DT_STUDIO__.state.scene;
    return ['pump01','motor01'].every(id => s.nodes.find(n => n.id === id)?.componentState?.events == null);
  })()`, 5000);
  const batchOn = await evalExpr(cdp, `(() => {
    const s = window.__DT_STUDIO__.state.scene;
    return ['pump01','motor01'].map(id => s.nodes.find(n => n.id === id)?.componentState?.events);
  })()`);
  check('批量启用组件清理 componentState', batchOnOk, JSON.stringify(batchOn));

  await evalExpr(cdp, `window.__DT_STUDIO__.selectNodes(['crate1','crate2'])`);
  await evalExpr(cdp, `(() => { window.confirm = () => true; document.querySelector('[data-testid=multi-delete]').click(); })()`);
  const goneOk = await waitFor(cdp, `(() => {
    const s = window.__DT_STUDIO__.state.scene;
    return ['crate1','crate2'].every(id => !s.nodes.find(n => n.id === id));
  })()`, 5000);
  const gone = await evalExpr(cdp, `(() => {
    const s = window.__DT_STUDIO__.state.scene;
    return ['crate1','crate2'].map(id => !!s.nodes.find(n => n.id === id));
  })()`);
  check('批量删除选中节点', goneOk, JSON.stringify(gone));
  await evalExpr(cdp, `window.__DT_STUDIO__.undo()`);
  const cratesBackOk = await waitFor(cdp, `(() => {
    const s = window.__DT_STUDIO__.state.scene;
    return ['crate1','crate2'].every(id => !!s.nodes.find(n => n.id === id));
  })()`, 5000);
  const restoredCrates = await evalExpr(cdp, `(() => {
    const s = window.__DT_STUDIO__.state.scene;
    return ['crate1','crate2'].map(id => !!s.nodes.find(n => n.id === id));
  })()`);
  check('批量删除 Undo 恢复节点', cratesBackOk, JSON.stringify(restoredCrates));

  // ======== 3) Prefab 保存 / 拖入两次 / 引用改写 ========
  await evalExpr(cdp, `(() => {
    document.querySelector('[data-testid=left-tab-scene]')?.click();
    window.prompt = () => ${JSON.stringify(NAME_3D)};
    window.__DT_STUDIO__.selectNodes(['grp-test']);
    return true;
  })()`);
  await waitFor(cdp, `!!document.querySelector('[data-testid=save-prefab-tree]')`, 5000);
  await evalExpr(cdp, `document.querySelector('[data-testid=save-prefab-tree]').click()`);
  const savedPrefab = await (async () => {
    for (let i = 0; i < 40; i += 1) {
      const list = await (await fetch(`${STUDIO_BASE}/api/prefabs`)).json();
      const item = list.prefabs.find((p) => p.name === NAME_3D);
      if (item) return item;
      await sleep(250);
    }
    return null;
  })();
  check('另存为 Prefab（节点+子树）生成库记录', !!savedPrefab, savedPrefab?.id || '');
  if (!savedPrefab) throw new Error('3D 模板保存失败');
  createdPrefabIds.push(savedPrefab.id);
  const prefabFile = path.join(PREFAB_DATA, `${savedPrefab.id}.json`);
  const prefabRecord = readJson(prefabFile);
  const hasThumb = fs.existsSync(path.join(PREFAB_DATA, savedPrefab.thumb));
  check('Prefab 文件含 3 节点 + 内部引用 + 缩略图',
    prefabRecord.data.nodes.length === 3 &&
    prefabRecord.data.rules.some((r) => r.target?.node === 'grp-part-a') &&
    prefabRecord.data.overlays.some((o) => o.anchor === 'grp-part-b') &&
    prefabRecord.data.events.some((e) => e.trigger?.match?.nodePattern === 'grp-part-a') &&
    prefabRecord.data.animations.some((a) => a.tracks?.some((t) => t.node === 'grp-part-b')) &&
    prefabRecord.data.effects.some((f) => f.node === 'grp-part-a') &&
    hasThumb,
    JSON.stringify({ counts: savedPrefab.counts, thumb: savedPrefab.thumb, hasThumb }));

  await evalExpr(cdp, `document.querySelector('[data-testid=left-tab-prefabs]')?.click()`);
  await sleep(600);
  await screenshot(cdp, 'p4m4-prefab-library.png');

  // 合成 drag&drop 两次（DataTransfer → application/x-dt-prefab），轮询等待实例化完成
  const beforeDrops = await evalExpr(cdp, `window.__DT_STUDIO__.state.scene.nodes.length`);
  for (let i = 0; i < 2; i += 1) {
    await evalExpr(cdp, `(() => {
      const dt = new DataTransfer();
      dt.setData('application/x-dt-prefab', ${JSON.stringify(savedPrefab.id)});
      const shell = document.querySelector('.canvas-shell');
      const rect = shell.getBoundingClientRect();
      shell.dispatchEvent(new DragEvent('drop', {
        bubbles: true, cancelable: true, dataTransfer: dt,
        clientX: rect.left + rect.width * (${0.56 + i * 0.12}), clientY: rect.top + rect.height * 0.58,
      }));
      return true;
    })()`);
  }
  const dropsOk = await waitFor(cdp,
    `window.__DT_STUDIO__.state.scene.nodes.length === ${beforeDrops + 6}`, 12000);
  const afterDrops = await evalExpr(cdp, `window.__DT_STUDIO__.state.scene.nodes.length`);
  check('模板拖入场景两次 → 各创建 3 节点副本', dropsOk && afterDrops - beforeDrops === 6, `${beforeDrops} → ${afterDrops}`);

  const refCheck = await evalExpr(cdp, `(() => {
    const s = window.__DT_STUDIO__.state.scene;
    const roots = s.nodes.filter(n => n.id.startsWith('grp-test-p') && !n.parent);
    const inst = [];
    const pairs = [];
    for (const root of roots) {
      const kids = s.nodes.filter(n => n.parent === root.id);
      inst.push(root, ...kids);
      const childA = kids.find(n => n.id.startsWith('grp-part-a'));
      const childB = kids.find(n => n.id.startsWith('grp-part-b'));
      pairs.push({ childA, childB });
    }
    const ids = inst.map(n => n.id);
    const unique = new Set(ids).size === ids.length;
    const parentOk = pairs.every(p => p.childA && p.childB);
    const ruleOk = pairs.every(p => s.bindings.rules.some(r => r.id.startsWith('grp-rule-') && r.target?.node === p.childA.id));
    const overlayOk = pairs.every(p => s.ui.overlays.some(o => o.id.startsWith('grp-label-') && o.anchor === p.childB.id));
    const eventOk = pairs.every(p => s.events.some(e => e.id.startsWith('grp-click-') && e.trigger?.match?.nodePattern === p.childA.id));
    const animOk = pairs.every(p => s.animations.some(a => a.tracks?.some(t => t.node === p.childB.id)));
    const fxOk = pairs.every(p => s.effects.some(f => f.id.startsWith('fx-') && f.node === p.childA.id));
    const stateOk = pairs.every(p => p.childA.componentState?.fx?.enabled === false);
    return { ids, roots: roots.map(n => n.id), childCount: inst.length - roots.length, parentOk, unique,
      ruleOk, eventOk, animOk, fxOk, stateOk, overlayOk,
      nodeObjs: inst.map(n => ({ id: n.id, parent: n.parent, pos: n.transform?.position })) };
  })()`);
  check('实例化两次：id 唯一 / parent / 绑定 / 事件 / 动画 / 特效 / componentState 全部改写',
    refCheck.ids.length === 6 && refCheck.unique && refCheck.parentOk && refCheck.childCount === 4 &&
    refCheck.ruleOk && refCheck.overlayOk && refCheck.eventOk && refCheck.animOk && refCheck.fxOk && refCheck.stateOk,
    JSON.stringify(refCheck).slice(0, 700));
  await evalExpr(cdp, `(() => {
    document.querySelector('[data-testid=left-tab-scene]')?.click();
    const ids = window.__DT_STUDIO__.state.scene.nodes
      .filter(n => n.id.startsWith('grp-test-p') && !n.parent).map(n => n.id);
    window.__DT_STUDIO__.selectNodes(ids);
    const cam = window.__DT_STUDIO__.editor.camera;
    const t = cam.target.clone();
    t.x = 5; t.y = 0.6; t.z = -2;
    cam.setTarget(t);
    cam.alpha = -Math.PI / 2;
    cam.beta = 1.02;
    cam.radius = 21;
    return true;
  })()`);
  await sleep(900);
  await screenshot(cdp, 'p4m4-prefab-instances.png');

  // 保存并刷新后仍在
  await evalExpr(cdp, `window.__DT_STUDIO__.saveScene()`);
  const diskDrop = await waitDisk(path.join(PUBLIC_SCENES, TEST_FILE),
    (sc) => (sc.nodes || []).filter((n) => n.id.startsWith('grp-test-p')).length === 2, 8000);
  const diskAfterDrop = diskDrop.data || {};
  const diskInstances = (diskAfterDrop.nodes || []).filter((n) => n.id.startsWith('grp-test-p'));
  check('拖入实例写入 scene.json', diskDrop.ok, JSON.stringify(diskInstances.map((n) => n.id)));
  await cdp.send('Page.reload', { ignoreCache: false });
  await waitFor(cdp, `document.body.dataset.studioReady === '1' && !!window.__DT_STUDIO__`);
  await waitSceneReady(cdp);
  const reloadInstances = await evalExpr(cdp, `window.__DT_STUDIO__.state.scene.nodes.filter(n => n.id.startsWith('grp-test-p')).map(n => n.id)`);
  check('刷新 Studio 后模板副本保持', reloadInstances.length === 2, JSON.stringify(reloadInstances));

  // ======== 4) 2D 组件模板 ========
  await evalExpr(cdp, `window.__DT_STUDIO__.selectComponents(['text-1','progress-1'])`);
  await sleep(300);
  const saved2d = await evalExpr(cdp, `window.__DT_STUDIO__.saveSelectionAsPrefab(${JSON.stringify(NAME_2D)}, {})`);
  check('2D 组件另存为模板', saved2d?.kind === 'ui' && saved2d?.counts?.components === 2, JSON.stringify(saved2d && { id: saved2d.id, kind: saved2d.kind, counts: saved2d.counts }));
  if (!saved2d) throw new Error('2D 模板保存失败');
  createdPrefabIds.push(saved2d.id);

  const before2d = await evalExpr(cdp, `window.__DT_STUDIO__.state.scene.ui.components.length`);
  const before2dIds = await evalExpr(cdp, `window.__DT_STUDIO__.state.scene.ui.components.map(c => c.id)`);
  await evalExpr(cdp, `(() => {
    const dt = new DataTransfer();
    dt.setData('application/x-dt-prefab', ${JSON.stringify(saved2d.id)});
    const shell = document.querySelector('.canvas-shell');
    const rect = shell.getBoundingClientRect();
    shell.dispatchEvent(new DragEvent('drop', {
      bubbles: true, cancelable: true, dataTransfer: dt,
      clientX: rect.left + rect.width * 0.55, clientY: rect.top + rect.height * 0.45,
    }));
    return true;
  })()`);
  await waitFor(cdp, `window.__DT_STUDIO__.state.scene.ui.components.length >= ${before2d + 2}`, 6000);
  const after2d = await evalExpr(cdp, `window.__DT_STUDIO__.state.scene.ui.components.length`);
  const new2dIds = await evalExpr(cdp, `window.__DT_STUDIO__.state.scene.ui.components.map(c => c.id).filter(id => !${JSON.stringify(before2dIds)}.includes(id))`);
  const comps2d = await evalExpr(cdp, `window.__DT_STUDIO__.state.scene.ui.components.filter(c => ${JSON.stringify(before2dIds)}.indexOf(c.id) < 0).map(c => ({ id: c.id, type: c.type, name: c.name, x: c.x, y: c.y }))`);
  check('2D 模板拖入 → 新 id 副本（2 个）', after2d - before2d === 2 && new2dIds.length === 2, `${before2d} → ${after2d} · ${JSON.stringify(new2dIds)}`);

  await evalExpr(cdp, `window.__DT_STUDIO__.undo()`);
  const undo2dOk = await waitFor(cdp,
    `window.__DT_STUDIO__.state.scene.ui.components.length === ${before2d}`, 5000);
  const undo2d = await evalExpr(cdp, `window.__DT_STUDIO__.state.scene.ui.components.length`);
  await evalExpr(cdp, `window.__DT_STUDIO__.redo()`);
  const redo2dOk = await waitFor(cdp,
    `window.__DT_STUDIO__.state.scene.ui.components.length === ${after2d}`, 5000);
  const redo2d = await evalExpr(cdp, `window.__DT_STUDIO__.state.scene.ui.components.length`);
  check('2D 模板实例化可 Undo/Redo', undo2dOk && redo2dOk && undo2d === before2d && redo2d === after2d, `undo=${undo2d} redo=${redo2d}`);

  await evalExpr(cdp, `window.__DT_STUDIO__.setViewMode('2d')`);
  await sleep(900);
  await evalExpr(cdp, `document.querySelector('[data-testid=left2d-tab-prefabs]')?.click()`);
  await sleep(500);
  await screenshot(cdp, 'p4m4-2d-template.png');

  // 保存后刷新，2D 副本仍在
  await evalExpr(cdp, `window.__DT_STUDIO__.saveScene()`);
  await waitDisk(path.join(PUBLIC_SCENES, TEST_FILE),
    (sc) => (sc.ui?.components || []).filter((c) => (c.id.startsWith('text-') || c.id.startsWith('progress-')) && c.name?.includes('模板')).length >= 2, 8000);
  await cdp.send('Page.reload', { ignoreCache: false });
  await waitFor(cdp, `document.body.dataset.studioReady === '1' && !!window.__DT_STUDIO__`);
  await waitSceneReady(cdp);
  const reload2dOk = await waitFor(cdp, `(() => {
    const comps = window.__DT_STUDIO__.state.scene?.ui?.components || [];
    return comps.filter(c => (c.id.startsWith('text-') || c.id.startsWith('progress-')) && c.name?.includes('模板')).length >= 2;
  })()`, 8000);
  const reload2d = await evalExpr(cdp, `window.__DT_STUDIO__.state.scene.ui.components.filter(c => (c.id.startsWith('text-') || c.id.startsWith('progress-')) && c.name?.includes('模板')).length`);
  check('刷新后 2D 模板副本保持', reload2dOk && reload2d >= 2, String(reload2d));

  // 重命名/删除（库文件操作）
  const renamed = await evalExpr(cdp, `window.__DT_STUDIO__.renamePrefabItem(${JSON.stringify(saved2d.id)}, 'E2E 2D 指标组（改名）')`);
  let renamedOk = false;
  let renamedItem = null;
  for (let i = 0; i < 20; i += 1) {
    renamedItem = await (await fetch(`${STUDIO_BASE}/api/prefabs`)).json();
    if ((renamedItem.prefabs || []).some((p) => p.id === saved2d.id && p.name.includes('改名'))) {
      renamedOk = true;
      break;
    }
    await sleep(250);
  }
  check('模板重命名持久化', renamed && renamedOk);

  // ======== 5) 运行时组件门控 ========
  await cdp.send('Page.navigate', { url: `${VIEWER_BASE}/?scene=/scenes/${GATE_FILE}` });
  const runtimeReady = await waitFor(cdp, `!!window.__DT_RUNTIME__ && document.body.dataset.sceneReady === '1'`, 45000);
  check('Runtime 载入 v1.8 门控场景', runtimeReady);
  await waitFor(cdp, `!!window.__DT_RUNTIME__?.aux?.effects && Array.isArray(window.__DT_RUNTIME__?.rules) && Array.isArray(window.__DT_RUNTIME__?.labels)`, 5000);
  const runtimeGate = await evalExpr(cdp, `(() => {
    const R = window.__DT_RUNTIME__;
    const mats = (id) => (R.roots.get(id)?.getChildMeshes() || []).map(m => m.material?.name || '');
    return {
      version: R.sceneJson.version,
      effectTypes: R.aux.effects.list(),
      labels: R.labels.map(l => l.overlay.id),
      rules: R.rules.map(r => r.id),
      pumpMats: mats('pump01'),
      tankMats: mats('tank01'),
    };
  })()`);
  check('Material 组件禁用 → 回落默认材质；启用节点使用库材质',
    !runtimeGate.pumpMats.some((n) => n.includes('mat-test')) && runtimeGate.tankMats.some((n) => n.includes('mat-test')),
    JSON.stringify({ pump: runtimeGate.pumpMats.slice(0, 3), tank: runtimeGate.tankMats.slice(0, 3) }));
  check('Effects 组件禁用 → 不构建粒子（仅 tank 火焰）', runtimeGate.effectTypes.length === 1 && runtimeGate.effectTypes[0] === 'fire', JSON.stringify(runtimeGate.effectTypes));
  check('Label 组件禁用 → 不创建浮动标签', !runtimeGate.labels.includes('pump01-label') && runtimeGate.labels.includes('tank01-label'), JSON.stringify(runtimeGate.labels));
  check('Bindings 组件禁用 → 规则不进入运行时', !runtimeGate.rules.includes('pump01-rpm-spin') && runtimeGate.rules.some((r) => r.startsWith('motor01-rpm-spin')), JSON.stringify(runtimeGate.rules));

  const gateDynamics = await evalExpr(cdp, `(async () => {
    const R = window.__DT_RUNTIME__;
    const toast = document.getElementById('toast');
    const root = R.roots.get('pump01');
    const pump = R.sceneJson.nodes.find(n => n.id === 'pump01');
    const clearToast = () => { toast.classList.remove('show'); toast.textContent = ''; };
    clearToast();
    R.events.handleClick({ pickedMesh: root });
    const clickOff = { shown: toast.classList.contains('show') };
    delete pump.componentState.events;
    clearToast();
    R.events.handleClick({ pickedMesh: root });
    const clickOn = { shown: toast.classList.contains('show'), text: toast.textContent };

    delete pump.componentState.animation;
    R.timeline.play('anim-test-pump');
    R.timeline.seek('anim-test-pump', 1);
    const animOn = R.roots.get('pump01').rotation.y;
    R.timeline.stopAll({ restore: false });
    R.roots.get('pump01').rotation.y = 0;
    pump.componentState.animation = { enabled: false };
    R.timeline.seek('anim-test-pump', 1);
    const animOff = R.roots.get('pump01').rotation.y;

    const shaft = (id) => R.scene.getMeshByName(id);
    const pShaft = shaft('pump01.flywheel');
    const mShaft = shaft('motor01.shaft');
    const before = { pump: pShaft.rotation.y, motor: mShaft.rotation.y };
    R.bindingEngine.ingest({ 'Pump-01': { rpm: 1200 }, 'Motor-01': { rpm: 1200 } });
    R.bindingEngine.update(1000, Date.now());
    const after = { pump: pShaft.rotation.y, motor: mShaft.rotation.y };

    pump.componentState.fx = { enabled: false };
    R.aux.effects.apply(R.sceneJson, R.roots);
    const fxOff = R.aux.effects.list().length;
    delete pump.componentState.fx;
    R.aux.effects.apply(R.sceneJson, R.roots);
    const fxOn = R.aux.effects.list().length;
    return { clickOff, clickOn, animOn, animOff, pumpMoved: Math.abs(after.pump - before.pump) > 1e-6, motorMoved: Math.abs(after.motor - before.motor) > 1e-6, fxOff, fxOn };
  })()`);
  check('Events 组件禁用 → 点击不触发；启用后 toast 触发', !gateDynamics.clickOff.shown && gateDynamics.clickOn.shown && gateDynamics.clickOn.text.includes('PUMP-CLICKED'), JSON.stringify(gateDynamics.clickOff));
  check('Animation 组件禁用 → 轨道不应用；启用后按关键帧生效',
    Math.abs(gateDynamics.animOn - 1.5) < 0.01 && Math.abs(gateDynamics.animOff) < 0.01,
    JSON.stringify({ on: gateDynamics.animOn, off: gateDynamics.animOff }));
  check('Bindings 组件禁用 → 泵不转；电机正常转', !gateDynamics.pumpMoved && gateDynamics.motorMoved, JSON.stringify(gateDynamics));
  check('Effects 组件运行时可切换（1 → 2 → 1）', gateDynamics.fxOff === 1 && gateDynamics.fxOn === 2, JSON.stringify({ off: gateDynamics.fxOff, on: gateDynamics.fxOn }));

  await screenshot(cdp, 'p4m4-runtime-gating.png');
} catch (e) {
  check('E2E 执行异常', false, e.message);
  console.error(e);
} finally {
  // 清理：模板文件 + 测试场景（保留内置模板）
  try {
    for (const id of createdPrefabIds) {
      await fetch(`${STUDIO_BASE}/api/prefabs?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    }
  } catch { /* ignore */ }
  fs.rmSync(path.join(PUBLIC_SCENES, TEST_FILE), { force: true });
  fs.rmSync(path.join(DIST_SCENES, TEST_FILE), { force: true });
  fs.rmSync(path.join(PUBLIC_SCENES, GATE_FILE), { force: true });
  fs.rmSync(path.join(DIST_SCENES, GATE_FILE), { force: true });
  fs.rmSync(path.join(PUBLIC_SCENES, '__play-draft.json'), { force: true });
  fs.rmSync(path.join(DIST_SCENES, '__play-draft.json'), { force: true });
  try { cdp?.ws?.close(); } catch { /* ignore */ }
  chrome.kill();
}

console.log(`\n===== P4-M4 组件 Inspector + Prefab E2E：${results.length - failures}/${results.length} 通过 =====`);
if (failures) {
  console.log('失败项：');
  for (const r of results.filter((x) => !x.ok)) console.log(' -', r.name, r.detail);
  process.exit(1);
}
