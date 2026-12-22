// P3-M2 LogicFlow 可视化编排画布 E2E。
// 运行：node tools/verify/verify-orch-flow.mjs
// 前置：Studio 5190、Viewer 5180 已启动；本脚本自建并清理测试场景。
// 覆盖：画布渲染（节点/连线/分支标签/分层布局）、点击节点选中编排联动、
//      拖拽节点→orchestrations[].layout 持久化 + Undo/Redo、自动重排清 layout（可撤销）、
//      缩放/适应、全屏放大/还原、3 个模板新建（含变量自动补建与去重）、保存回读 + 服务端校验。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setupStudioAuth, setCdpCookie } from './lib/studio-auth.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOGS = path.join(ROOT, 'logs');
const PROFILE = path.join(LOGS, 'chrome-p3m2');
const PORT = 9225;
const STUDIO_BASE = 'http://127.0.0.1:5190';
const TEST_FILE = 'orch-flow-e2e.scene.json';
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const clone = (v) => JSON.parse(JSON.stringify(v));
const apiScene = async (file) => (await (await fetch(`${STUDIO_BASE}/api/scene?file=${encodeURIComponent(file)}`)).json());

fs.mkdirSync(LOGS, { recursive: true });
const AUTH = await setupStudioAuth();
fs.rmSync(PROFILE, { recursive: true, force: true });
for (const f of [TEST_FILE]) {
  fs.rmSync(path.join(PUBLIC_SCENES, f), { force: true });
  fs.rmSync(path.join(DIST_SCENES, f), { force: true });
}

// ======== 测试场景：if/else 分支 + sequence + 禁用编排（无 layout，验证自动布局） ========
const base = await apiScene('factory.scene.json');
if (!base.ok) throw new Error('无法读取 factory.scene.json: ' + base.error);
const scene = clone(base.scene);
scene.version = 1.9;
scene.variables = [];
scene.orchestrations = [
  {
    id: 'orch-if', name: '变量分支编排', enabled: true,
    trigger: { type: 'variable', name: 'flagOn', edge: 'rising' },
    actions: [
      {
        type: 'if',
        condition: 'variables.flagOn == true',
        then: [{ type: 'toast', level: 'warning', message: 'THEN-ON', ttlMs: 2000 }],
        else: [{ type: 'toast', level: 'info', message: 'ELSE-OFF', ttlMs: 2000 }],
      },
      { type: 'toast', level: 'info', message: 'AFTER-JOIN', ttlMs: 2000 },
    ],
  },
  {
    id: 'orch-seq', name: '遥测序列编排', enabled: true,
    trigger: { type: 'telemetry', match: { entityPattern: 'Pump-01', key: 'temperature' }, when: 'gt', value: 50, edge: 'rising' },
    actions: [
      {
        type: 'sequence',
        actions: [
          { type: 'delay', ms: 120 },
          { type: 'toast', level: 'info', message: 'SEQ-TOAST', ttlMs: 2000 },
        ],
      },
      { type: 'highlightNode', node: '$selection', color: '#ffb454', ttlMs: 1500 },
    ],
  },
  {
    id: 'orch-off', name: '禁用编排', enabled: false,
    trigger: { type: 'custom', name: 'off-event' },
    actions: [{ type: 'toast', level: 'info', message: 'OFF', ttlMs: 1500 }],
  },
];
// 变量：模板需要 flagOn（orch-if 触发引用）→ 预置；alarmOn 不预置，用于验证模板自动补建变量
scene.variables = [
  { id: 'v-flag', name: 'flagOn', type: 'boolean', initial: false, description: '测试变量' },
];
// 先校验：服务端认为该场景合法
const preVal = await (await fetch(`${STUDIO_BASE}/api/scene/validate`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scene }),
})).json();
if (preVal.ok === false || preVal.valid === false) throw new Error('测试场景不合法: ' + JSON.stringify(preVal).slice(0, 800));

const created = await (await fetch(`${STUDIO_BASE}/api/scene`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ file: TEST_FILE, scene }),
})).json();
if (!created.ok) throw new Error('创建测试场景失败: ' + JSON.stringify(created).slice(0, 600));
console.log('测试场景已创建:', TEST_FILE);

// 期望图：orch-if: trigger, if, then toast, else toast, after toast = 5 节点；边 trigger→if, if→then(then), if→else(else), then→after, else→after = 5
//        orch-seq: trigger, seq, delay, toast, highlight = 5 节点；边 trigger→seq, seq→delay, delay→toast, toast→highlight = 4
//        orch-off: trigger, toast = 2 节点；边 = 1
const EXPECT = { orchs: 3, nodes: 12, edges: 10 };

// ======== Chrome CDP ========
const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
  '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--hide-scrollbars',
  '--window-size=1600,1000', 'about:blank',
], { stdio: 'ignore' });

async function waitJson(url, tries = 60) {
  for (let i = 0; i < tries; i += 1) {
    try { const res = await fetch(url); if (res.ok) return await res.json(); } catch { /* Chrome 启动中 */ }
    await sleep(250);
  }
  throw new Error('Chrome DevTools 未就绪: ' + url);
}

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.errors = [];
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
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = (this.id += 1);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP 超时: ' + method)); } }, 30000);
    });
  }
}

async function evalExpr(cdp, expr) {
  const res = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true });
  if (res.exceptionDetails) throw new Error('页面脚本异常: ' + (res.exceptionDetails.exception?.description || res.exceptionDetails.text));
  return res.result?.value;
}
async function waitFor(cdp, expr, timeoutMs = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { if (await evalExpr(cdp, expr)) return true; } catch { /* 导航中 */ }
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
async function mouse(cdp, type, x, y, buttons = 1) {
  await cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 });
}
async function clickPoint(cdp, x, y) {
  await mouse(cdp, 'mousePressed', x, y);
  await mouse(cdp, 'mouseReleased', x, y, 0);
}
/** 按 data-orch-id + data-orch-key 取节点中心（视口坐标） */
async function nodeCenter(cdp, orchId, key) {
  return evalExpr(cdp, `(() => {
    const n = document.querySelector('[data-testid="orch-flow-node"][data-orch-id="${orchId}"][data-orch-key="${key}"]');
    if (!n) return null;
    const r = n.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height };
  })()`);
}
async function ensureTab(cdp) {
  await evalExpr(cdp, `window.__DT_STUDIO__.state.tab = 'orchestration'`);
  await waitFor(cdp, `document.querySelectorAll('[data-testid=orch-flow-node]').length >= ${EXPECT.nodes}`, 15000);
  await evalExpr(cdp, `document.querySelector('[data-testid=orch-flow-card]')?.scrollIntoView({ block: 'start' })`);
  await sleep(350);
}
/** 读某编排的 layout（页内 JSON.stringify 规避 Vue Proxy 序列化差异） */
async function readLayout(cdp, orchId) {
  const raw = await evalExpr(cdp, `(() => {
    const S = window.__DT_STUDIO__;
    const o = S.state.scene.orchestrations.find(o => o.id === ${JSON.stringify(orchId)});
    return JSON.stringify({ layout: o && o.layout ? o.layout : null, info: S.historyInfo ? S.historyInfo() : null, errors: S.state.validation.errors.length });
  })()`);
  return JSON.parse(raw);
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

  // ======== 1) 载入 + 初始渲染 ========
  await cdp.send('Page.navigate', { url: `${STUDIO_BASE}/?scene=${TEST_FILE}` });
  const ready = await waitFor(cdp, `document.body.dataset.studioReady === '1' && !!window.__DT_STUDIO__`);
  check('Studio 载入测试场景（v1.9，3 编排）', ready);
  await ensureTab(cdp);

  const render = await evalExpr(cdp, `(() => {
    const S = window.__DT_STUDIO__;
    const canvas = document.querySelector('[data-testid=orch-flow-canvas]');
    const nodes = [...document.querySelectorAll('[data-testid=orch-flow-node]')];
    const kinds = {};
    for (const n of nodes) kinds[n.getAttribute('data-kind')] = (kinds[n.getAttribute('data-kind')] || 0) + 1;
    const disabled = nodes.filter(n => n.classList.contains('disabled')).length;
    const edgeTexts = [...canvas.querySelectorAll('.lf-edge text, .lf-edge .lf-text, .lf-text')].map(e => (e.textContent || '').trim()).filter(Boolean);
    const cr = canvas.getBoundingClientRect();
    const inside = nodes.every(n => { const r = n.getBoundingClientRect(); return r.left >= cr.left - 2 && r.right <= cr.right + 2 && r.top >= cr.top - 2 && r.bottom <= cr.bottom + 2 && r.width > 20; });
    return {
      card: !!document.querySelector('[data-testid=orch-flow-card]'),
      svg: !!canvas.querySelector('svg.lf-graph, svg'),
      lfGraphBg: getComputedStyle(canvas.querySelector('.lf-graph') || canvas).backgroundColor,
      stats: document.querySelector('[data-testid=orch-flow-stats]')?.textContent || '',
      nodes: nodes.length,
      edges: canvas.querySelectorAll('.lf-edge').length,
      kinds,
      disabled,
      edgeTexts,
      inside,
      tplButtons: [...document.querySelectorAll('[data-testid^=orch-flow-tpl-]')].map(b => b.getAttribute('data-testid')),
      errors: S.state.validation.errors.length,
    };
  })()`);
  check('LogicFlow 画布渲染（3 编排 / 12 节点 / 10 连线）',
    render.card && render.svg && render.nodes === EXPECT.nodes && render.edges === EXPECT.edges &&
    render.stats.includes('3 编排') && render.stats.includes('12 节点') && render.stats.includes('10 连线'),
    JSON.stringify({ nodes: render.nodes, edges: render.edges, stats: render.stats }));
  check('节点类型与状态（trigger 3 / if 1 / seq 1 / action 7；禁用编排 2 节点置灰）',
    render.kinds.trigger === 3 && render.kinds.if === 1 && render.kinds.seq === 1 &&
    render.kinds.action === 7 && render.disabled === 2,
    JSON.stringify(render.kinds) + ' disabled=' + render.disabled);
  check('分支边标签（then / else / sequence）出现在画布上',
    render.edgeTexts.includes('then') && render.edgeTexts.includes('else') && render.edgeTexts.includes('sequence'),
    JSON.stringify(render.edgeTexts));
  check('适应画布：全部节点位于画布可视区域内且背景透明（非 LogicFlow 默认白底）',
    render.inside && render.lfGraphBg === 'rgba(0, 0, 0, 0)' && render.errors === 0,
    JSON.stringify({ inside: render.inside, bg: render.lfGraphBg }));

  // 分层布局几何：if 列在 trigger 右侧；then 在 if 右下、else 在其下方；after 在两分支右侧
  const geo = await evalExpr(cdp, `(() => {
    const q = (id, key) => document.querySelector('[data-testid="orch-flow-node"][data-orch-id="' + id + '"][data-orch-key="' + key + '"]').getBoundingClientRect();
    const trig = q('orch-if', 'trigger'), iff = q('orch-if', '0'), thenN = q('orch-if', '0.then.0'), elseN = q('orch-if', '0.else.0'), after = q('orch-if', '1');
    const t2 = q('orch-seq', 'trigger'), seq = q('orch-seq', '0'), dly = q('orch-seq', '0.seq.0');
    return {
      colIf: iff.x > trig.x + trig.width * 0.5,
      branchRight: thenN.x > iff.x && elseN.x > iff.x,
      branchOrder: thenN.y < elseN.y,
      joinRight: after.x > thenN.x && after.x > elseN.x,
      seqChain: seq.x > t2.x && dly.x > seq.x,
    };
  })()`);
  check('自动分层布局（触发→if→then/else→汇合；sequence 子序列逐列展开）',
    geo.colIf && geo.branchRight && geo.branchOrder && geo.joinRight && geo.seqChain, JSON.stringify(geo));
  await screenshot(cdp, 'p3m2-orch-flow-canvas.png');

  // ======== 2) 点击节点选中编排联动 ========
  const seqTrig = await nodeCenter(cdp, 'orch-seq', 'trigger');
  await clickPoint(cdp, seqTrig.x, seqTrig.y);
  await sleep(500);
  const sel = await evalExpr(cdp, `({
    active: document.querySelector('.orch-row.active')?.getAttribute('data-orch'),
    currentNodes: [...document.querySelectorAll('[data-testid=orch-flow-node].current')].map(e => e.getAttribute('data-orch-id') + '::' + e.getAttribute('data-orch-key')),
    editorId: document.querySelector('[data-testid=orch-editor] input.mono')?.value,
  })`);
  check('点击画布节点 → 选中对应编排（列表高亮 + 当前节点高亮 + 右侧编辑区联动）',
    sel.active === 'orch-seq' && sel.currentNodes.length === 5 && sel.currentNodes.every((k) => k.startsWith('orch-seq::')) && sel.editorId === 'orch-seq',
    JSON.stringify(sel));

  // ======== 3) 拖拽节点 → layout 持久化 + Undo/Redo ========
  const beforeDrag = await readLayout(cdp, 'orch-if');
  const ifCenter = await nodeCenter(cdp, 'orch-if', '0');
  await mouse(cdp, 'mousePressed', ifCenter.x, ifCenter.y);
  for (let i = 1; i <= 8; i += 1) {
    await mouse(cdp, 'mouseMoved', ifCenter.x + i * 6, ifCenter.y + i * 4);
    await sleep(30);
  }
  await mouse(cdp, 'mouseReleased', ifCenter.x + 48, ifCenter.y + 32, 0);
  await sleep(800);
  const afterDrag = await readLayout(cdp, 'orch-if');
  const draggedPos = afterDrag.layout && afterDrag.layout['0'];
  const dragOk = beforeDrag.layout === null && !!draggedPos && Number.isFinite(draggedPos.x) && Number.isFinite(draggedPos.y);
  check('拖拽节点 → 写入 orchestrations[].layout（若 {x,y} 且可撤销）',
    dragOk && /编排画布拖动 orch-if/.test(afterDrag.info?.label || '') && afterDrag.info?.index === (beforeDrag.info?.index || 0) + 1 && afterDrag.errors === 0,
    JSON.stringify({ before: beforeDrag.layout, after: afterDrag.layout, label: afterDrag.info?.label, depth: afterDrag.info?.depth }));
  // 松手后停止 500ms 节点不回弹（重渲染后仍按 layout 坐标）
  const pos1 = await nodeCenter(cdp, 'orch-if', '0');
  await sleep(500);
  const pos2 = await nodeCenter(cdp, 'orch-if', '0');
  check('拖拽结果稳定（视口还原后节点不回弹）',
    !!pos1 && !!pos2 && Math.abs(pos1.x - pos2.x) < 1.5 && Math.abs(pos1.y - pos2.y) < 1.5 && Math.abs(pos1.x - ifCenter.x) > 10,
    JSON.stringify({ from: Math.round(ifCenter.x), to: Math.round(pos2.x), dy: Math.round(pos2.y - ifCenter.y) }));
  await screenshot(cdp, 'p3m2-orch-flow-dragged.png');

  // Undo → layout 清除
  await evalExpr(cdp, `window.__DT_STUDIO__.undo()`);
  await sleep(900);
  await ensureTab(cdp);
  const afterUndo = await readLayout(cdp, 'orch-if');
  check('Undo：拖拽写入的 layout 被撤销（layout 移除）',
    (afterUndo.layout === null || !('0' in afterUndo.layout)) && afterUndo.info?.canRedo === true,
    JSON.stringify({ layout: afterUndo.layout, label: afterUndo.info?.label }));
  // Redo → layout 恢复
  await evalExpr(cdp, `window.__DT_STUDIO__.redo()`);
  await sleep(900);
  await ensureTab(cdp);
  const afterRedo = await readLayout(cdp, 'orch-if');
  check('Redo：layout 恢复为拖拽后的坐标',
    !!afterRedo.layout?.['0'] && afterRedo.layout['0'].x === draggedPos.x && afterRedo.layout['0'].y === draggedPos.y,
    JSON.stringify(afterRedo.layout));

  // ======== 4) 自动重排（清 layout，可撤销） ========
  await evalExpr(cdp, `document.querySelector('[data-testid=orch-flow-auto]').click()`);
  await sleep(800);
  const afterAuto = JSON.parse(await evalExpr(cdp, `JSON.stringify((() => { const S = window.__DT_STUDIO__; return { layouts: S.state.scene.orchestrations.map(o => o.layout ?? null), info: S.historyInfo(), nodes: document.querySelectorAll('[data-testid=orch-flow-node]').length, stats: document.querySelector('[data-testid=orch-flow-stats]').textContent, errors: S.state.validation.errors.length }; })())`));
  check('自动重排：清除全部 layout 并按分层布局重绘（一个撤销步）',
    afterAuto.nodes === EXPECT.nodes && afterAuto.layouts.every((l) => l === null) && /编排画布自动重排/.test(afterAuto.info?.label || '') && afterAuto.errors === 0,
    JSON.stringify({ layouts: afterAuto.layouts, label: afterAuto.info?.label, nodes: afterAuto.nodes }));
  await evalExpr(cdp, `window.__DT_STUDIO__.undo()`);
  await sleep(900);
  await ensureTab(cdp);
  const undoAuto = await readLayout(cdp, 'orch-if');
  check('Undo 自动重排：layout 恢复',
    !!undoAuto.layout?.['0'] && undoAuto.layout['0'].x === draggedPos.x, JSON.stringify(undoAuto.layout));

  // ======== 5) 缩放 / 适应 / 全屏放大 ========
  const w0 = (await nodeCenter(cdp, 'orch-if', '0')).w;
  await evalExpr(cdp, `document.querySelector('[data-testid=orch-flow-zoom-in]').click()`);
  await sleep(350);
  const wIn = (await nodeCenter(cdp, 'orch-if', '0')).w;
  await evalExpr(cdp, `document.querySelector('[data-testid=orch-flow-zoom-out]').click()`);
  await sleep(350);
  const wOut = (await nodeCenter(cdp, 'orch-if', '0')).w;
  check('缩放按钮（＋放大 / －缩小）', wIn > w0 * 1.08 && wOut < wIn * 0.92, JSON.stringify({ w0: +w0.toFixed(1), wIn: +wIn.toFixed(1), wOut: +wOut.toFixed(1) }));

  await evalExpr(cdp, `document.querySelector('[data-testid=orch-flow-expand]').click()`);
  await sleep(900);
  const exp = await evalExpr(cdp, `(() => { const wrap = document.querySelector('[data-testid=orch-flow-wrap]'); const c = document.querySelector('[data-testid=orch-flow-canvas]'); const r = c.getBoundingClientRect(); return { expanded: wrap.classList.contains('expanded'), w: r.width, h: r.height, nodes: document.querySelectorAll('[data-testid=orch-flow-node]').length, label: document.querySelector('[data-testid=orch-flow-expand]').textContent.trim() }; })()`);
  check('全屏放大：浮层铺满视口并重新适配（节点保持渲染）',
    exp.expanded && exp.w > 1200 && exp.h > 600 && exp.nodes === EXPECT.nodes && exp.label === '还原',
    JSON.stringify({ w: Math.round(exp.w), h: Math.round(exp.h), nodes: exp.nodes, label: exp.label }));
  await screenshot(cdp, 'p3m2-orch-flow-expanded.png');
  await evalExpr(cdp, `document.querySelector('[data-testid=orch-flow-expand]').click()`);
  await sleep(900);
  const rest = await evalExpr(cdp, `(() => { const wrap = document.querySelector('[data-testid=orch-flow-wrap]'); const r = document.querySelector('[data-testid=orch-flow-canvas]').getBoundingClientRect(); return { expanded: wrap.classList.contains('expanded'), w: Math.round(r.width), h: Math.round(r.height) }; })()`);
  check('还原画布大小（回到侧栏 300px 高度）', !rest.expanded && rest.h === 300 && rest.w < 600, JSON.stringify(rest));
  await evalExpr(cdp, `document.querySelector('[data-testid=orch-flow-fit]').click()`);
  await sleep(400);
  const fitBack = await evalExpr(cdp, `(() => { const cr = document.querySelector('[data-testid=orch-flow-canvas]').getBoundingClientRect(); return [...document.querySelectorAll('[data-testid=orch-flow-node]')].every(n => { const r = n.getBoundingClientRect(); return r.left >= cr.left - 2 && r.right <= cr.right + 2 && r.top >= cr.top - 2 && r.bottom <= cr.bottom + 2; }); })()`);
  check('适应按钮：全部节点回到可视区域', fitBack === true, String(fitBack));

  // ======== 6) 模板新建 ========
  const tplNames = await evalExpr(cdp, `(() => [...document.querySelectorAll('[data-testid^=orch-flow-tpl-]')].map(b => b.getAttribute('data-testid')))()`);
  check('模板按钮齐全（overheat / click-sequence / alarm-branch）',
    ['orch-flow-tpl-overheat', 'orch-flow-tpl-click-sequence', 'orch-flow-tpl-alarm-branch'].every((k) => tplNames.includes(k)), JSON.stringify(tplNames));

  await evalExpr(cdp, `document.querySelector('[data-testid=orch-flow-tpl-overheat]').click()`);
  await sleep(1200);
  await ensureTab(cdp);
  const tpl1 = JSON.parse(await evalExpr(cdp, `JSON.stringify((() => {
    const S = window.__DT_STUDIO__; const list = S.state.scene.orchestrations; const o = list[list.length - 1];
    return { count: list.length, id: o.id, name: o.name, trig: o.trigger?.type, acts: (o.actions || []).map(a => a.type), active: document.querySelector('.orch-row.active')?.getAttribute('data-orch'),
      stats: document.querySelector('[data-testid=orch-flow-stats]').textContent, nodes: document.querySelectorAll('[data-testid=orch-flow-node]').length,
      errors: S.state.validation.errors.map(e => e.path), warnings: S.state.validation.warnings.map(w => w.path) };
  })())`));
  check('模板①「遥测超温 → 高亮 + 告警」：新增编排并自动选中，画布节点 +3',
    tpl1.count === 4 && tpl1.name === '遥测超温告警' && tpl1.trig === 'telemetry' && tpl1.acts.join(',') === 'highlightNode,toast' &&
    tpl1.active === tpl1.id && tpl1.nodes === EXPECT.nodes + 3 && tpl1.errors.length === 0 &&
    tpl1.warnings.every((w) => !/^\/(orchestrations|variables|orchestrationConfig)/.test(w)) && tpl1.stats.startsWith('4 编排'),
    JSON.stringify({ count: tpl1.count, id: tpl1.id, trig: tpl1.trig, acts: tpl1.acts, nodes: tpl1.nodes, errors: tpl1.errors }));

  await evalExpr(cdp, `document.querySelector('[data-testid=orch-flow-tpl-click-sequence]').click()`);
  await sleep(1200);
  await ensureTab(cdp);
  const tpl2 = JSON.parse(await evalExpr(cdp, `JSON.stringify((() => {
    const S = window.__DT_STUDIO__; const list = S.state.scene.orchestrations; const o = list[list.length - 1];
    return { count: list.length, id: o.id, name: o.name, trig: o.trigger?.type, acts: (o.actions || []).map(a => a.type),
      sub: (o.actions?.[0]?.actions || []).map(a => a.type), stats: document.querySelector('[data-testid=orch-flow-stats]').textContent,
      nodes: document.querySelectorAll('[data-testid=orch-flow-node]').length, errors: S.state.validation.errors.length };
  })())`));
  check('模板②「点击 → 延时序列」：sequence 子动作展开，画布节点 +5',
    tpl2.count === 5 && tpl2.name === '点击延时序列' && tpl2.trig === 'click' && tpl2.acts.join(',') === 'sequence' &&
    tpl2.sub.join(',') === 'delay,highlightNode,toast' && tpl2.nodes === EXPECT.nodes + 8 && tpl2.errors === 0 && tpl2.stats.startsWith('5 编排'),
    JSON.stringify({ count: tpl2.count, id: tpl2.id, sub: tpl2.sub, nodes: tpl2.nodes, errors: tpl2.errors }));

  await evalExpr(cdp, `document.querySelector('[data-testid=orch-flow-tpl-alarm-branch]').click()`);
  await sleep(1200);
  await ensureTab(cdp);
  const tpl3 = JSON.parse(await evalExpr(cdp, `JSON.stringify((() => {
    const S = window.__DT_STUDIO__; const list = S.state.scene.orchestrations; const o = list[list.length - 1];
    return { count: list.length, id: o.id, name: o.name, trig: o.trigger?.type, vars: (S.state.scene.variables || []).map(v => v.name + ':' + v.type + ':' + v.initial),
      actions: JSON.stringify(o.actions), stats: document.querySelector('[data-testid=orch-flow-stats]').textContent,
      nodes: document.querySelectorAll('[data-testid=orch-flow-node]').length, kindIf: document.querySelectorAll('[data-testid=orch-flow-node][data-kind=if]').length,
      edgeTexts: [...document.querySelectorAll('[data-testid=orch-flow-canvas] .lf-edge text, [data-testid=orch-flow-canvas] .lf-edge .lf-text, [data-testid=orch-flow-canvas] .lf-text')].map(e => (e.textContent || '').trim()).filter(Boolean),
      errors: S.state.validation.errors.map(e => e.path + ':' + e.message), warnings: S.state.validation.warnings.map(w => w.path) };
  })())`));
  check('模板③「变量告警 → if/else 分支」：自动补建变量 alarmOn + if 节点/分支边，节点 +4',
    tpl3.count === 6 && tpl3.name === '变量告警分支' && tpl3.trig === 'variable' &&
    tpl3.vars.includes('flagOn:boolean:false') && tpl3.vars.includes('alarmOn:boolean:false') && tpl3.vars.length === 2 &&
    tpl3.kindIf === 2 && tpl3.edgeTexts.includes('then') && tpl3.edgeTexts.includes('else') &&
    tpl3.nodes === EXPECT.nodes + 12 && tpl3.errors.length === 0 &&
    tpl3.warnings.every((w) => !/^\/(orchestrations|variables|orchestrationConfig)/.test(w)),
    JSON.stringify({ count: tpl3.count, vars: tpl3.vars, nodes: tpl3.nodes, kindIf: tpl3.kindIf, edges: tpl3.edgeTexts, errors: tpl3.errors, warnings: tpl3.warnings }));
  // 变量去重：再次添加模板③不重复建变量
  await evalExpr(cdp, `document.querySelector('[data-testid=orch-flow-tpl-alarm-branch]').click()`);
  await sleep(1000);
  const dupVar = JSON.parse(await evalExpr(cdp, `JSON.stringify((() => { const S = window.__DT_STUDIO__; return { orchs: S.state.scene.orchestrations.length, vars: (S.state.scene.variables || []).map(v => v.name), errors: S.state.validation.errors.length }; })())`));
  check('模板重复新建：变量按 name 去重（alarmOn 不重复）',
    dupVar.orchs === 7 && dupVar.vars.filter((v) => v === 'alarmOn').length === 1 && dupVar.errors === 0, JSON.stringify(dupVar));
  await evalExpr(cdp, `document.querySelector('[data-testid=orch-flow-wrap]')?.scrollIntoView({ block: 'start' })`);
  await sleep(300);
  await evalExpr(cdp, `document.querySelector('[data-testid=orch-flow-expand]').click()`);
  await sleep(900);
  await screenshot(cdp, 'p3m2-orch-flow-all-templates.png');
  await evalExpr(cdp, `document.querySelector('[data-testid=orch-flow-expand]').click()`);
  await sleep(800);

  // ======== 7) 保存 + 磁盘回读 + 服务端校验 + 重载恢复 ========
  // 再拖一次（模板新增后布局变了，按可见节点操作），确保要保存的场景带 layout
  const seqCenter = await nodeCenter(cdp, 'orch-seq', '0');
  await evalExpr(cdp, `document.querySelector('[data-testid=orch-flow-fit]').click()`);
  await sleep(500);
  const seqCenter2 = await nodeCenter(cdp, 'orch-seq', '0');
  await mouse(cdp, 'mousePressed', seqCenter2.x, seqCenter2.y);
  for (let i = 1; i <= 6; i += 1) {
    await mouse(cdp, 'mouseMoved', seqCenter2.x + i * 5, seqCenter2.y - i * 4);
    await sleep(30);
  }
  await mouse(cdp, 'mouseReleased', seqCenter2.x + 30, seqCenter2.y - 24, 0);
  await sleep(800);
  const seqLayout = await readLayout(cdp, 'orch-seq');
  check('模板新增后再次拖拽（orch-seq::0）→ layout 写入',
    !!seqLayout.layout?.['0'] && Number.isFinite(seqLayout.layout['0'].x),
    JSON.stringify({ from: seqCenter && Math.round(seqCenter.x), layout: seqLayout.layout }));

  const saveRes = JSON.parse(await evalExpr(cdp, `(async () => {
    const S = window.__DT_STUDIO__; let r, e;
    try { r = await S.saveScene(); } catch (x) { e = String((x && x.stack) || x); }
    await new Promise(res => setTimeout(res, 900));
    return JSON.stringify({ r, e, file: S.state.file, msg: S.state.message, ok: S.state.validation.ok, errs: S.state.validation.errors.slice(0, 6), saving: S.state.saving });
  })()`));
  console.log('SAVE', JSON.stringify(saveRes));
  await sleep(600);
  const disk = readJson(path.join(PUBLIC_SCENES, TEST_FILE));
  const diskIf = disk.orchestrations.find((o) => o.id === 'orch-if');
  const diskSeq = disk.orchestrations.find((o) => o.id === 'orch-seq');
  check('保存 scene.json：layout 持久化（orch-if / orch-seq），7 个编排 / 2 个变量',
    disk.orchestrations.length === 7 && disk.variables.length === 2 &&
    !!diskIf?.layout?.['0'] && diskIf.layout['0'].x === draggedPos.x && diskIf.layout['0'].y === draggedPos.y &&
    !!diskSeq?.layout?.['0'] && Number.isFinite(diskSeq.layout['0'].x),
    JSON.stringify({ orchs: disk.orchestrations.length, vars: disk.variables.length, ifLayout: diskIf?.layout, seqLayout: diskSeq?.layout }));

  const serverVal = await (await fetch(`${STUDIO_BASE}/api/scene/validate`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scene: disk }),
  })).json();
  check('服务端校验含 layout 的场景通过（schema v1.9 扩展兼容）',
    serverVal.ok !== false && serverVal.valid !== false, JSON.stringify(serverVal).slice(0, 200));

  // 重载后：layout 仍在场景并参与画布渲染（拖过的 orch-if::0 仍偏离自动布局位置）
  await cdp.send('Page.navigate', { url: `${STUDIO_BASE}/?scene=${TEST_FILE}` });
  await waitFor(cdp, `document.body.dataset.studioReady === '1' && !!window.__DT_STUDIO__`);
  await evalExpr(cdp, `window.__DT_STUDIO__.state.tab = 'orchestration'`);
  await waitFor(cdp, `document.querySelectorAll('[data-testid=orch-flow-node]').length >= ${EXPECT.nodes + 12}`, 15000);
  await sleep(500);
  const reload = JSON.parse(await evalExpr(cdp, `JSON.stringify((() => {
    const S = window.__DT_STUDIO__; const o = S.state.scene.orchestrations.find(o => o.id === 'orch-if');
    const n = document.querySelector('[data-testid="orch-flow-node"][data-orch-id="orch-if"][data-orch-key="0"]');
    return { layout: o?.layout || null, hasNode: !!n, stats: document.querySelector('[data-testid=orch-flow-stats]')?.textContent };
  })())`));
  check('重载场景：layout 保留在 JSON 中，画布按持久化坐标渲染（7 编排 / 28 节点 / 22 连线）',
    !!reload.layout?.['0'] && reload.layout['0'].x === draggedPos.x && reload.hasNode &&
    reload.stats.startsWith('7 编排') && reload.stats.includes('28 节点') && reload.stats.includes('22 连线'),
    JSON.stringify({ stats: reload.stats, layout: reload.layout }));

  // ======== 8) 控制台无错误 ========
  check('浏览器控制台无错误', cdp.errors.length === 0, JSON.stringify(cdp.errors).slice(0, 300));
} catch (e) {
  check('E2E 执行异常', false, e.message);
  console.error(e);
} finally {
  if (!process.env.KEEP) {
    fs.rmSync(path.join(PUBLIC_SCENES, TEST_FILE), { force: true });
    fs.rmSync(path.join(DIST_SCENES, TEST_FILE), { force: true });
  } else {
    console.log('KEEP=1：保留测试场景');
  }
  try { cdp?.ws?.close(); } catch { /* ignore */ }
  chrome.kill();
}

console.log(`\n===== P3-M2 LogicFlow 编排画布 E2E：${results.length - failures}/${results.length} 通过 =====`);
if (failures) {
  console.log('失败项：');
  for (const r of results.filter((x) => !x.ok)) console.log(' -', r.name, r.detail);
  process.exit(1);
}
