// 特效视口拖拽定位 E2E：在 Studio 中把特效当物体拖（发射点标记球 + 位移 gizmo，松手写回 effects[].offset，可撤销）。
// 运行：node tools/verify/verify-fx-gizmo.mjs
// 前置：Studio 5190 已启动；effects-demo.scene.json 已存在。
// 覆盖：面板「定位/拖动」选中态、3D 节点/特效选中互斥、旋转/缩放工具钳制为移动、挂节点特效拖拽（offset 相对锚点）、
//       无节点特效拖拽（offset 即世界坐标）、拖动预览期间引擎发射点实时移动但场景 JSON 未写脏、
//       松手写回 + 历史标签 + 校验、Undo/Redo 后标记与 gizmo 保持、面板改 offset/挂载节点时标记跟随、
//       POINTERPICK 守卫（点标记球不清选择 / 点 3D 物体退出特效定位）、Esc 取消、删除特效清理选中、
//       保存到服务端 + 校验 + 重新加载回读（位置持久化）。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setupStudioAuth, setCdpCookie } from './lib/studio-auth.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOGS = path.join(ROOT, 'logs');
const PROFILE = path.join(LOGS, 'chrome-fxgizmo');
const PORT = 9227;
const STUDIO_BASE = 'http://127.0.0.1:5190';
const SCENE_FILE = 'effects-demo.scene.json';
const TEST_FILE = 'fx-gizmo-verify.scene.json';
const STUDIO = `${STUDIO_BASE}/?scene=${SCENE_FILE}`;
const TEST_URL = `${STUDIO_BASE}/?scene=${TEST_FILE}`;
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
const near = (a, b, eps = 1e-3) => Array.isArray(a) && Array.isArray(b) && a.length >= 3 && b.length >= 3
  && [0, 1, 2].every((i) => Math.abs(Number(a[i]) - Number(b[i])) <= eps);
const arr3 = (a) => JSON.stringify((a || []).slice(0, 3).map((v) => +(Number(v) || 0).toFixed(4)));

fs.mkdirSync(LOGS, { recursive: true });
const AUTH = await setupStudioAuth();
fs.rmSync(PROFILE, { recursive: true, force: true });
for (const dir of [PUBLIC_SCENES, DIST_SCENES]) fs.rmSync(path.join(dir, TEST_FILE), { force: true });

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

async function click(cdp, selector) {
  return evalExpr(cdp, `(() => { const el=document.querySelector(${JSON.stringify(selector)}); if(!el) return false; el.scrollIntoView({block:'center'}); el.click(); return true; })()`);
}

async function clickTab(cdp, label) {
  const ok = await evalExpr(cdp, `(() => {
    const scope = document.querySelector('.right-panel nav.tabs') || document;
    const b = Array.from(scope.querySelectorAll('button')).find(x => x.textContent.trim() === ${JSON.stringify(label)});
    if (!b) return false;
    b.click();
    return true;
  })()`);
  await sleep(450);
  return ok;
}

// 页面内读取：store/editor/fxMarker/gizmo/EffectsEngine 记录 + 期望发射点世界坐标（锚点 + offset，无锚点即 offset）
const FX_INFO = (id) => `(() => {
  const S = window.__DT_STUDIO__; const ed = S.editor; const b = document.body.dataset;
  const plain = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v));
  const fx = (S.state.scene.effects || []).find(x => x.id === ${JSON.stringify(id)});
  const rec = ed.effectsEngine.records.find(r => r.id === ${JSON.stringify(id)}) || null;
  const m = ed.fxMarker; const gp = ed.gm.gizmos.positionGizmo;
  const vec = (p) => (p ? [p.x, p.y, p.z] : null);
  let expected = null;
  if (fx) {
    const off = Array.isArray(fx.offset) ? fx.offset : [0, 0, 0];
    const anchor = fx.node ? ed.roots.get(fx.node) : null;
    if (anchor) {
      anchor.computeWorldMatrix(true);
      const a = anchor.getAbsolutePosition();
      expected = [a.x + (+off[0] || 0), a.y + (+off[1] || 0), a.z + (+off[2] || 0)];
    } else {
      expected = [+off[0] || 0, +off[1] || 0, +off[2] || 0];
    }
  }
  return {
    ds: {
      selectedFxId: b.selectedFxId || '', tool: b.tool || '', dirty: b.dirty || '',
      historyLabel: b.historyLabel || '', validationOk: b.validationOk || '',
    },
    state: {
      selectedFxId: S.state.selectedFxId, selectedIds: plain(S.state.selectedIds), selectedId: S.state.selectedId,
      tool: S.state.tool, gizmoMode: S.state.gizmoMode, tab: S.state.tab,
      ok: S.state.validation.ok, errs: (S.state.validation.errors || []).map(e => (e.path || '') + ' ' + (e.message || '')),
    },
    ed: {
      selectedFxId: ed.selectedFxId, selectedIds: plain(ed.selectedIds), gizmoMode: ed.gizmoMode,
      markerEnabled: !!(m && m.isEnabled()), markerPos: m ? [m.position.x, m.position.y, m.position.z] : null,
      attached: ed.gm.attachedNode ? ed.gm.attachedNode.name : null,
      posEnabled: !!ed.gm.positionGizmoEnabled, rotEnabled: !!ed.gm.rotationGizmoEnabled, scaleEnabled: !!ed.gm.scaleGizmoEnabled,
      posAttached: gp && gp.attachedNode ? gp.attachedNode.name : null,
      dragging: !!ed._fxDrag,
    },
    fx: fx ? { id: fx.id, type: fx.type, node: fx.node || '', offset: plain(fx.offset) } : null,
    expected,
    rec: rec ? {
      hasPs: !!rec.ps, isSet: !!rec.isSet, offset: vec(rec.offset),
      emitter: rec.ps && rec.ps.emitter ? vec(rec.ps.emitter) : null,
      emitterNode: rec.ps && rec.ps.emitterNode ? vec(rec.ps.emitterNode) : null,
    } : null,
    count: (S.state.scene.effects || []).length,
    toolbarInfo: document.querySelector('.canvas-toolbar .selected-info')?.textContent?.replace(/\\s+/g, ' ').trim() || '',
    toolSel: document.querySelector('[data-testid="tool-selection"]')?.textContent?.replace(/\\s+/g, ' ').trim() || '',
    statusSel: document.querySelector('[data-testid="status-selection"]')?.textContent?.trim() || '',
  };
})()`;

(async () => {
  let cdp = null;
  let worldId = '';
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
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false,
    });

    // ================= A 基线 =================
    await cdp.send('Page.navigate', { url: STUDIO });
    check('Studio 加载', await waitFor(cdp, "document.body.dataset.studioReady==='1'"), STUDIO);
    await sleep(2600);

    const base = await evalExpr(cdp, `(() => {
      const S = window.__DT_STUDIO__; const ed = S.editor; const m = ed.fxMarker;
      return {
        fxCount: S.state.scene.effects.length, ok: S.state.validation.ok,
        marker: m ? { name: m.name, dtFx: !!(m.metadata && m.metadata.dtFxMarker), enabled: m.isEnabled(), renderingGroupId: m.renderingGroupId } : null,
        sel: S.state.selectedFxId, dsSel: document.body.dataset.selectedFxId || '', attached: ed.gm.attachedNode ? ed.gm.attachedNode.name : null,
      };
    })()`);
    check('基线：场景 5 特效、校验通过', base.fxCount === 5 && base.ok === true, JSON.stringify({ n: base.fxCount, ok: base.ok }));
    check('基线：常驻发射点标记球已创建但隐藏（__dt_fx_marker / metadata.dtFxMarker / 叠加渲染组）',
      !!base.marker && base.marker.name === '__dt_fx_marker' && base.marker.dtFx === true && base.marker.enabled === false && base.marker.renderingGroupId === 1,
      JSON.stringify(base.marker));
    check('基线：未选中特效、无 gizmo 挂载', base.sel === null && base.dsSel === '' && base.attached === null,
      JSON.stringify({ sel: base.sel, dsSel: base.dsSel, attached: base.attached }));

    check('切换到特效页', await clickTab(cdp, '特效'));
    await sleep(600);
    const panel0 = await evalExpr(cdp, `(() => {
      const btns = Array.from(document.querySelectorAll('[data-testid="fx-locate"]'));
      return {
        cards: document.querySelectorAll('[data-testid^="fx-card-"]').length, locate: btns.length,
        texts: btns.map(b => b.textContent.trim()),
        firstCard: !!document.querySelector('[data-fx="fx-flow"] [data-testid="fx-locate"]'),
        selectedCards: document.querySelectorAll('.aux-card.selected').length,
      };
    })()`);
    check('面板：5 张特效卡片均有「定位/拖动」按钮且默认未选中',
      panel0.cards === 5 && panel0.locate === 5 && panel0.firstCard && panel0.texts.every((t) => t === '定位/拖动') && panel0.selectedCards === 0,
      JSON.stringify(panel0));

    // ================= B 选中挂节点特效（fx-flow @ pump01 + [0,2.6,0]） =================
    const clickedFlow = await click(cdp, '[data-fx="fx-flow"] [data-testid="fx-locate"]');
    await sleep(500);
    const b1 = await evalExpr(cdp, FX_INFO('fx-flow'));
    const card1 = await evalExpr(cdp, `(() => {
      const card = document.querySelector('[data-fx="fx-flow"]');
      const btn = card && card.querySelector('[data-testid="fx-locate"]');
      return { selected: !!(card && card.classList.contains('selected')), text: btn ? btn.textContent.trim() : '', active: !!(btn && btn.classList.contains('active')), title: btn ? btn.getAttribute('title') : '' };
    })()`);
    check('点击「定位/拖动」→ 选中 fx-flow（store/editor/dataset 三处一致，tab 切到特效）',
      clickedFlow && b1.state.selectedFxId === 'fx-flow' && b1.ed.selectedFxId === 'fx-flow' && b1.ds.selectedFxId === 'fx-flow'
      && b1.state.tab === 'fx' && b1.state.selectedIds.length === 0 && b1.ed.selectedIds.length === 0,
      JSON.stringify({ s: b1.state.selectedFxId, e: b1.ed.selectedFxId, ds: b1.ds.selectedFxId, tab: b1.state.tab }));
    check('卡片选中态 + 按钮变「✓ 拖动中」',
      card1.selected && card1.active && card1.text === '✓ 拖动中' && b1.fx?.node === 'pump01',
      JSON.stringify(card1));
    check('发射点标记显示在锚点+offset（pump01 + [0,2.6,0]）',
      b1.ed.markerEnabled === true && near(b1.ed.markerPos, b1.expected) && b1.expected && near(b1.expected, [0, 3.1, 0.0094], 0.05),
      JSON.stringify({ marker: b1.ed.markerPos, expected: b1.expected }));
    check('gizmo：仅位移 gizmo 挂到标记球（旋转/缩放关闭，工具切到 move）',
      b1.ed.posEnabled === true && b1.ed.rotEnabled === false && b1.ed.scaleEnabled === false
      && b1.ed.attached === '__dt_fx_marker' && b1.ed.posAttached === '__dt_fx_marker'
      && b1.ds.tool === 'move' && b1.state.tool === 'move' && b1.state.gizmoMode === 'move',
      JSON.stringify({ pos: b1.ed.posEnabled, rot: b1.ed.rotEnabled, scale: b1.ed.scaleEnabled, attached: b1.ed.attached, posAttached: b1.ed.posAttached, tool: b1.ds.tool }));
    check('工具栏/状态栏选中提示（已选特效 fx-flow / 特效 fx-flow / 已选: 1）',
      /已选特效 fx-flow/.test(b1.toolSel) && /fx-flow/.test(b1.toolbarInfo) && /特效/.test(b1.toolbarInfo) && b1.statusSel === '已选: 1',
      JSON.stringify({ toolSel: b1.toolSel, toolbar: b1.toolbarInfo, status: b1.statusSel }));
    await screenshot(cdp, 'fx-gizmo-studio.png');

    // ================= C 互斥与工具钳制 =================
    const c1 = await evalExpr(cdp, `(async () => {
      const S = window.__DT_STUDIO__; const ed = S.editor;
      S.selectNode('motor01');
      await new Promise(r => setTimeout(r, 200));
      const nodeSel = { fx: S.state.selectedFxId, dsFx: document.body.dataset.selectedFxId || '', marker: ed.fxMarker.isEnabled(), edFx: ed.selectedFxId, ids: JSON.parse(JSON.stringify(S.state.selectedIds)), attached: ed.gm.attachedNode ? ed.gm.attachedNode.name : null };
      return nodeSel;
    })()`);
    check('选 3D 节点 → 退出特效定位（标记隐藏、gizmo 改挂节点）',
      c1.fx === null && c1.dsFx === '' && c1.marker === false && c1.edFx === null && JSON.stringify(c1.ids) === '["motor01"]'
      && c1.attached && c1.attached !== '__dt_fx_marker',
      JSON.stringify(c1));

    check('切回特效页', await clickTab(cdp, '特效'));
    await sleep(450);
    await click(cdp, '[data-fx="fx-flow"] [data-testid="fx-locate"]');
    await sleep(450);
    const c2 = await evalExpr(cdp, `(async () => {
      const S = window.__DT_STUDIO__; const ed = S.editor;
      const picked = { fx: S.state.selectedFxId, ids: JSON.parse(JSON.stringify(S.state.selectedIds)), marker: ed.fxMarker.isEnabled(), attached: ed.gm.attachedNode ? ed.gm.attachedNode.name : null };
      S.setTool('rotate');
      await new Promise(r => setTimeout(r, 250));
      const rotateTry = { tool: S.state.tool, mode: S.state.gizmoMode, dsTool: document.body.dataset.tool || '', pos: !!ed.gm.positionGizmoEnabled, rot: !!ed.gm.rotationGizmoEnabled, scale: !!ed.gm.scaleGizmoEnabled, attached: ed.gm.attachedNode ? ed.gm.attachedNode.name : null, edMode: ed.gizmoMode };
      S.setTool('select');
      await new Promise(r => setTimeout(r, 250));
      const selectTool = { tool: S.state.tool, mode: S.state.gizmoMode, pos: !!ed.gm.positionGizmoEnabled, marker: ed.fxMarker.isEnabled(), attached: ed.gm.attachedNode ? ed.gm.attachedNode.name : null, sel: S.state.selectedFxId };
      S.setTool('move');
      await new Promise(r => setTimeout(r, 250));
      const moveTool = { tool: S.state.tool, mode: S.state.gizmoMode, pos: !!ed.gm.positionGizmoEnabled, attached: ed.gm.attachedNode ? ed.gm.attachedNode.name : null, sel: S.state.selectedFxId };
      return { picked, rotateTry, selectTool, moveTool };
    })()`);
    check('再选特效 → 清空 3D 节点选择、标记重新显示并挂 gizmo',
      c2.picked.fx === 'fx-flow' && c2.picked.ids.length === 0 && c2.picked.marker === true && c2.picked.attached === '__dt_fx_marker',
      JSON.stringify(c2.picked));
    check('特效定位中旋转工具被钳制为移动（rot/scale 关闭，position gizmo 仍挂标记）',
      c2.rotateTry.tool === 'move' && c2.rotateTry.mode === 'move' && c2.rotateTry.dsTool === 'move'
      && c2.rotateTry.pos === true && c2.rotateTry.rot === false && c2.rotateTry.scale === false
      && c2.rotateTry.attached === '__dt_fx_marker' && c2.rotateTry.edMode === 'move',
      JSON.stringify(c2.rotateTry));
    check('特效定位中切「选择」工具 → gizmo 隐藏但标记/选中保留；切回 move 恢复',
      c2.selectTool.tool === 'select' && c2.selectTool.pos === false && c2.selectTool.marker === true
      && c2.selectTool.attached === null && c2.selectTool.sel === 'fx-flow'
      && c2.moveTool.tool === 'move' && c2.moveTool.pos === true && c2.moveTool.attached === '__dt_fx_marker' && c2.moveTool.sel === 'fx-flow',
      JSON.stringify({ select: c2.selectTool, move: c2.moveTool }));

    // ================= D 挂节点拖拽（程序化 gizmo 路径） =================
    const drag1 = await evalExpr(cdp, `(async () => {
      const S = window.__DT_STUDIO__; const ed = S.editor;
      const plain = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v));
      const fxNow = () => S.state.scene.effects.find(x => x.id === 'fx-flow');
      const recNow = () => ed.effectsEngine.records.find(x => x.id === 'fx-flow') || null;
      const vec = (p) => (p ? [p.x, p.y, p.z] : null);
      const snap = () => { const r = recNow(); return { storeOffset: plain(fxNow() ? fxNow().offset : null), recOffset: r ? vec(r.offset) : null, emitter: r && r.ps ? vec(r.ps.emitter) : null, markerPos: [ed.fxMarker.position.x, ed.fxMarker.position.y, ed.fxMarker.position.z] }; };
      ed._onGizmoDragStart();
      const started = !!ed._fxDrag && !!ed._fxDrag.anchorRoot && ed._fxDrag.anchorRoot.name === ed.roots.get('pump01').name;
      ed.fxMarker.position.x += 1.5;
      ed.fxMarker.position.y += 0.75;
      ed._applyFxDragPreview();
      await new Promise(r => setTimeout(r, 140));
      const preview = snap();
      ed._onGizmoDragEnd();
      await new Promise(r => setTimeout(r, 650));
      const after = { ...snap(), label: S.historyInfo().label, dsLabel: document.body.dataset.historyLabel || '', dirty: document.body.dataset.dirty || '', ok: S.state.validation.ok, sel: S.state.selectedFxId, attached: ed.gm.attachedNode ? ed.gm.attachedNode.name : null, dragging: !!ed._fxDrag };
      return { started, preview, after };
    })()`);
    check('拖动开始：按锚点记录起点（pump01）', drag1.started === true);
    check('拖动预览：发射点实时移动（offset ≈ [1.5,3.35,0]，世界发射点 = pump01[0,0.5,0.0094] + offset ≈ [1.5,3.85,0.0094]），场景 JSON 尚未写脏',
      drag1.preview.storeOffset && near(drag1.preview.storeOffset, [0, 2.6, 0], 1e-4)
      && near(drag1.preview.recOffset, [1.5, 3.35, 0]) && near(drag1.preview.emitter, [1.5, 3.85, 0.0094], 0.05),
      JSON.stringify({ store: drag1.preview.storeOffset, rec: drag1.preview.recOffset, emitter: drag1.preview.emitter }));
    check('松手写回：effects[].offset = [1.5,3.35,0]（相对锚点），历史标签「移动特效 fx-flow」，校验通过',
      near(drag1.after.storeOffset, [1.5, 3.35, 0]) && drag1.after.label === '移动特效 fx-flow' && drag1.after.dsLabel === '移动特效 fx-flow'
      && drag1.after.ok === true && drag1.after.dirty === '1' && drag1.after.sel === 'fx-flow' && drag1.after.attached === '__dt_fx_marker' && drag1.after.dragging === false,
      JSON.stringify({ off: drag1.after.storeOffset, label: drag1.after.label, dsLabel: drag1.after.dsLabel, ok: drag1.after.ok, dirty: drag1.after.dirty }));
    const d1 = await evalExpr(cdp, FX_INFO('fx-flow'));
    check('写回后标记/引擎发射点落在新位置（pump01 + [1.5,3.35,0]），gizmo 仍挂标记',
      near(d1.ed.markerPos, d1.expected) && near(d1.expected, [1.5, 3.1 + 0.75 + 0.0, 0.0094], 0.05)
      && d1.rec && near(d1.rec.emitter, d1.expected) && d1.ed.attached === '__dt_fx_marker',
      JSON.stringify({ marker: d1.ed.markerPos, expected: d1.expected, emitter: d1.rec ? d1.rec.emitter : null }));
    await screenshot(cdp, 'fx-gizmo-dragged.png');

    // ================= E Undo / Redo =================
    await evalExpr(cdp, `(async () => { await window.__DT_STUDIO__.undo(); await new Promise(r => setTimeout(r, 260)); return true; })()`);
    await sleep(300);
    const e1 = await evalExpr(cdp, FX_INFO('fx-flow'));
    check('Undo：offset 回 [0,2.6,0]，标记/发射点回原位，特效仍选中且 gizmo 仍挂标记',
      e1.fx && near(e1.fx.offset, [0, 2.6, 0]) && e1.ed.markerEnabled && near(e1.ed.markerPos, e1.expected)
      && near(e1.expected, [0, 3.1, 0.0094], 0.05) && e1.rec && near(e1.rec.emitter, e1.expected)
      && e1.state.selectedFxId === 'fx-flow' && e1.ed.selectedFxId === 'fx-flow' && e1.ds.selectedFxId === 'fx-flow'
      && e1.ed.attached === '__dt_fx_marker' && e1.ed.posEnabled === true && e1.state.ok === true,
      JSON.stringify({ off: e1.fx?.offset, marker: e1.ed.markerPos, expected: e1.expected, sel: e1.state.selectedFxId, attached: e1.ed.attached, ok: e1.state.ok, errs: e1.state.errs }));
    await evalExpr(cdp, `(async () => { await window.__DT_STUDIO__.redo(); await new Promise(r => setTimeout(r, 260)); return true; })()`);
    await sleep(300);
    const e2 = await evalExpr(cdp, FX_INFO('fx-flow'));
    check('Redo：offset 回 [1.5,3.35,0]，标记同步移动，选中态保持',
      e2.fx && near(e2.fx.offset, [1.5, 3.35, 0]) && e2.ed.markerEnabled && near(e2.ed.markerPos, e2.expected)
      && e2.state.selectedFxId === 'fx-flow' && e2.ed.selectedFxId === 'fx-flow' && e2.ed.attached === '__dt_fx_marker' && e2.state.ok === true,
      JSON.stringify({ off: e2.fx?.offset, marker: e2.ed.markerPos, expected: e2.expected, sel: e2.state.selectedFxId, ok: e2.state.ok }));
    await evalExpr(cdp, `(async () => { await window.__DT_STUDIO__.undo(); await new Promise(r => setTimeout(r, 260)); return true; })()`);
    await sleep(300);
    const e3 = await evalExpr(cdp, FX_INFO('fx-flow'));
    check('再次 Undo 回到基线 [0,2.6,0]',
      e3.fx && near(e3.fx.offset, [0, 2.6, 0]) && near(e3.ed.markerPos, e3.expected) && e3.state.selectedFxId === 'fx-flow' && e3.state.ok === true,
      JSON.stringify({ off: e3.fx?.offset, marker: e3.ed.markerPos }));

    // ================= F 面板改 offset / 挂载节点时标记跟随 =================
    const f1 = await evalExpr(cdp, `(async () => {
      const S = window.__DT_STUDIO__;
      S.setEffectField('fx-flow', 'offset', [0.5, 3, 0.25]);
      await new Promise(r => setTimeout(r, 450));
      return { ok: S.state.validation.ok };
    })()`);
    const f1i = await evalExpr(cdp, FX_INFO('fx-flow'));
    check('面板/接口改 offset=[0.5,3,0.25] → 标记随新 offset 移动且保持选中/gizmo',
      f1.ok && f1i.fx && near(f1i.fx.offset, [0.5, 3, 0.25]) && f1i.ed.markerEnabled && near(f1i.ed.markerPos, f1i.expected)
      && f1i.state.selectedFxId === 'fx-flow' && f1i.ed.attached === '__dt_fx_marker' && f1i.state.ok === true,
      JSON.stringify({ off: f1i.fx?.offset, marker: f1i.ed.markerPos, expected: f1i.expected, attached: f1i.ed.attached }));
    const f2 = await evalExpr(cdp, `(async () => {
      const S = window.__DT_STUDIO__;
      S.setEffectField('fx-flow', 'node', 'tank01');
      await new Promise(r => setTimeout(r, 450));
      return { ok: S.state.validation.ok };
    })()`);
    const f2i = await evalExpr(cdp, FX_INFO('fx-flow'));
    const tankPos = await evalExpr(cdp, `(() => { const ed = window.__DT_STUDIO__.editor; const r = ed.roots.get('tank01'); r.computeWorldMatrix(true); const a = r.getAbsolutePosition(); return [a.x, a.y, a.z]; })()`);
    check('改挂载节点 → tank01 → 标记跳到 tank01 + offset（锚点+[0.5,3,0.25]）',
      f2.ok && f2i.fx?.node === 'tank01' && f2i.ed.markerEnabled && near(f2i.ed.markerPos, f2i.expected)
      && near(f2i.ed.markerPos, [tankPos[0] + 0.5, tankPos[1] + 3, tankPos[2] + 0.25])
      && f2i.state.selectedFxId === 'fx-flow' && f2i.ed.attached === '__dt_fx_marker' && f2i.state.ok === true,
      JSON.stringify({ node: f2i.fx?.node, marker: f2i.ed.markerPos, tank: tankPos, expected: f2i.expected }));
    const f3 = await evalExpr(cdp, `(async () => {
      const S = window.__DT_STUDIO__;
      S.setEffectField('fx-flow', 'node', 'pump01');
      S.setEffectField('fx-flow', 'offset', [0, 2.6, 0]);
      await new Promise(r => setTimeout(r, 550));
      return { ok: S.state.validation.ok };
    })()`);
    const f3i = await evalExpr(cdp, FX_INFO('fx-flow'));
    check('还原 fx-flow（pump01 / [0,2.6,0]）→ 标记回原位、校验通过',
      f3.ok && f3i.fx?.node === 'pump01' && near(f3i.fx.offset, [0, 2.6, 0]) && near(f3i.ed.markerPos, f3i.expected)
      && near(f3i.expected, [0, 3.1, 0.0094], 0.05) && f3i.state.ok === true,
      JSON.stringify({ node: f3i.fx?.node, off: f3i.fx?.offset, marker: f3i.ed.markerPos }));

    // ================= G 无节点（世界坐标）特效：新建 fire → 定位 → 拖拽 → 撤销 =================
    await evalExpr(cdp, `(() => { window.__DT_STUDIO__.selectNode(null); return true; })()`);
    await sleep(200);
    const g0 = await evalExpr(cdp, `(() => { const S = window.__DT_STUDIO__; return { sel: S.state.selectedFxId, n: S.state.scene.effects.length, attached: S.editor.gm.attachedNode ? S.editor.gm.attachedNode.name : null }; })()`);
    await click(cdp, '[data-testid="fx-add-fire"]');
    await sleep(650);
    const added = await evalExpr(cdp, `(() => {
      const S = window.__DT_STUDIO__; const list = S.state.scene.effects; const fx = list[list.length - 1];
      return { count: list.length, id: fx.id, type: fx.type, node: fx.node || '', offset: JSON.parse(JSON.stringify(fx.offset)), ok: S.state.validation.ok };
    })()`);
    worldId = added.id;
    check('新建世界坐标特效（fire，无挂载节点，默认 offset [0,1,0]）',
      g0.sel === null && added.count === 6 && added.type === 'fire' && added.node === '' && near(added.offset, [0, 1, 0], 1e-4) && added.ok === true,
      JSON.stringify({ count: added.count, id: added.id, type: added.type, node: added.node, offset: added.offset, ok: added.ok }));

    const clickedWorld = await click(cdp, `[data-fx="${worldId}"] [data-testid="fx-locate"]`);
    await sleep(500);
    const w1 = await evalExpr(cdp, FX_INFO(worldId));
    check('定位无节点特效：标记位于世界坐标 [0,1,0]，gizmo 挂标记',
      clickedWorld && w1.state.selectedFxId === worldId && w1.ed.selectedFxId === worldId && w1.ed.markerEnabled
      && near(w1.ed.markerPos, [0, 1, 0]) && near(w1.expected, [0, 1, 0])
      && w1.ed.attached === '__dt_fx_marker' && w1.ed.posEnabled === true && w1.ed.rotEnabled === false && w1.state.ok === true,
      JSON.stringify({ marker: w1.ed.markerPos, expected: w1.expected, attached: w1.ed.attached, sel: w1.state.selectedFxId }));
    await screenshot(cdp, 'fx-gizmo-world.png');

    const drag2 = await evalExpr(cdp, `(async () => {
      const S = window.__DT_STUDIO__; const ed = S.editor; const id = ${JSON.stringify(worldId)};
      const plain = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v));
      const fxNow = () => S.state.scene.effects.find(x => x.id === id);
      const recNow = () => ed.effectsEngine.records.find(x => x.id === id) || null;
      const vec = (p) => (p ? [p.x, p.y, p.z] : null);
      const snap = () => { const r = recNow(); return { storeOffset: plain(fxNow() ? fxNow().offset : null), recOffset: r ? vec(r.offset) : null, emitter: r && r.ps ? vec(r.ps.emitter) : null, markerPos: [ed.fxMarker.position.x, ed.fxMarker.position.y, ed.fxMarker.position.z] }; };
      ed._onGizmoDragStart();
      const started = !!ed._fxDrag && ed._fxDrag.anchorRoot === null;
      ed.fxMarker.position.x -= 2.25;
      ed.fxMarker.position.z += 1.5;
      ed._applyFxDragPreview();
      await new Promise(r => setTimeout(r, 140));
      const preview = snap();
      ed._onGizmoDragEnd();
      await new Promise(r => setTimeout(r, 650));
      const after = { ...snap(), label: S.historyInfo().label, dsLabel: document.body.dataset.historyLabel || '', ok: S.state.validation.ok, sel: S.state.selectedFxId, attached: ed.gm.attachedNode ? ed.gm.attachedNode.name : null };
      return { started, preview, after };
    })()`);
    check('无节点拖拽预览：offset/emitter 实时 = [-2.25,1,1.5]（世界坐标），store 仍为 [0,1,0]',
      drag2.started === true && drag2.preview.storeOffset && near(drag2.preview.storeOffset, [0, 1, 0], 1e-4)
      && near(drag2.preview.recOffset, [-2.25, 1, 1.5]) && near(drag2.preview.emitter, [-2.25, 1, 1.5]),
      JSON.stringify({ store: drag2.preview.storeOffset, rec: drag2.preview.recOffset, emitter: drag2.preview.emitter }));
    check('无节点松手写回：offset = 世界坐标 [-2.25,1,1.5]，历史标签「移动特效 <id>」',
      near(drag2.after.storeOffset, [-2.25, 1, 1.5]) && near(drag2.after.emitter, [-2.25, 1, 1.5])
      && drag2.after.label === `移动特效 ${worldId}` && drag2.after.dsLabel === `移动特效 ${worldId}`
      && drag2.after.ok === true && drag2.after.sel === worldId && drag2.after.attached === '__dt_fx_marker',
      JSON.stringify({ off: drag2.after.storeOffset, emitter: drag2.after.emitter, label: drag2.after.label, ok: drag2.after.ok }));
    const w2 = await evalExpr(cdp, FX_INFO(worldId));
    check('无节点写回后：标记与引擎发射点同在新世界坐标',
      near(w2.ed.markerPos, [-2.25, 1, 1.5]) && near(w2.expected, [-2.25, 1, 1.5]) && w2.rec && near(w2.rec.emitter, [-2.25, 1, 1.5]),
      JSON.stringify({ marker: w2.ed.markerPos, emitter: w2.rec ? w2.rec.emitter : null }));
    await evalExpr(cdp, `(async () => { await window.__DT_STUDIO__.undo(); await new Promise(r => setTimeout(r, 260)); return true; })()`);
    await sleep(300);
    const w3 = await evalExpr(cdp, FX_INFO(worldId));
    check('无节点拖拽可撤销：offset 回 [0,1,0]，标记/发射点复位，选中保持',
      w3.fx && near(w3.fx.offset, [0, 1, 0]) && near(w3.ed.markerPos, [0, 1, 0]) && w3.rec && near(w3.rec.emitter, [0, 1, 0])
      && w3.state.selectedFxId === worldId && w3.ed.selectedFxId === worldId && w3.ed.attached === '__dt_fx_marker' && w3.state.ok === true,
      JSON.stringify({ off: w3.fx?.offset, marker: w3.ed.markerPos, sel: w3.state.selectedFxId, ok: w3.state.ok }));

    // ================= H POINTERPICK 守卫 =================
    const pick = await evalExpr(cdp, `(async () => {
      const S = window.__DT_STUDIO__; const ed = S.editor; const id = ${JSON.stringify(worldId)};
      const before = { sel: S.state.selectedFxId, marker: ed.fxMarker.isEnabled() };
      ed.scene.onPointerObservable.notifyObservers({ type: 16, pickInfo: { pickedMesh: ed.fxMarker }, event: {} });
      await new Promise(r => setTimeout(r, 100));
      const afterMarker = { sel: S.state.selectedFxId, edSel: ed.selectedFxId, marker: ed.fxMarker.isEnabled(), attached: ed.gm.attachedNode ? ed.gm.attachedNode.name : null };
      const motorRoot = ed.roots.get('motor01');
      const motorMesh = (motorRoot.getChildMeshes ? motorRoot.getChildMeshes()[0] : null) || motorRoot;
      ed.scene.onPointerObservable.notifyObservers({ type: 16, pickInfo: { pickedMesh: motorMesh }, event: {} });
      await new Promise(r => setTimeout(r, 180));
      const afterNode = {
        sel: S.state.selectedFxId, dsSel: document.body.dataset.selectedFxId || '', edFx: ed.selectedFxId, marker: ed.fxMarker.isEnabled(),
        ids: JSON.parse(JSON.stringify(S.state.selectedIds)), edIds: JSON.parse(JSON.stringify(ed.selectedIds)),
        attached: ed.gm.attachedNode ? ed.gm.attachedNode.name : null, posEnabled: !!ed.gm.positionGizmoEnabled,
      };
      return { before, id, afterMarker, afterNode };
    })()`);
    check('POINTERPICK 点中发射点标记球：不当作点空白，特效选中/标记/gizmo 保持',
      pick.afterMarker.sel === worldId && pick.afterMarker.edSel === worldId && pick.afterMarker.marker === true && pick.afterMarker.attached === '__dt_fx_marker',
      JSON.stringify(pick.afterMarker));
    check('POINTERPICK 点中 3D 物体（motor01）：退出特效定位、标记隐藏、gizmo 改挂 motor01',
      pick.afterNode.sel === null && pick.afterNode.dsSel === '' && pick.afterNode.edFx === null && pick.afterNode.marker === false
      && JSON.stringify(pick.afterNode.ids) === '["motor01"]' && JSON.stringify(pick.afterNode.edIds) === '["motor01"]'
      && pick.afterNode.attached && pick.afterNode.attached !== '__dt_fx_marker' && pick.afterNode.posEnabled === true,
      JSON.stringify(pick.afterNode));

    // ================= I Esc 取消与删除特效 =================
    check('切回特效页', await clickTab(cdp, '特效'));
    await sleep(450);
    const locFlow = await click(cdp, '[data-fx="fx-flow"] [data-testid="fx-locate"]');
    await sleep(450);
    const i1 = await evalExpr(cdp, FX_INFO('fx-flow'));
    check('从节点选择切回特效定位（fx-flow）：标记重新显示并挂 gizmo',
      locFlow && i1.state.selectedFxId === 'fx-flow' && i1.ed.markerEnabled && i1.ed.attached === '__dt_fx_marker' && i1.state.selectedIds.length === 0,
      JSON.stringify({ sel: i1.state.selectedFxId, marker: i1.ed.markerEnabled, attached: i1.ed.attached }));
    const esc = await evalExpr(cdp, `(async () => {
      const S = window.__DT_STUDIO__; const ed = S.editor;
      const before = { sel: S.state.selectedFxId, marker: ed.fxMarker.isEnabled() };
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await new Promise(r => setTimeout(r, 280));
      const btn = document.querySelector('[data-fx="fx-flow"] [data-testid="fx-locate"]');
      return { before, sel: S.state.selectedFxId, dsSel: document.body.dataset.selectedFxId || '', edSel: ed.selectedFxId, marker: ed.fxMarker.isEnabled(), attached: ed.gm.attachedNode ? ed.gm.attachedNode.name : null, btnText: btn ? btn.textContent.trim() : '', cardSelected: !!document.querySelector('.aux-card.selected'), tab: S.state.tab, panel: !!document.querySelector('.fx-panel') };
    })()`);
    check('Esc 取消特效定位：选中清除、标记隐藏、gizmo 卸载、卡片按钮复位、右侧仍停在特效页',
      esc.before.sel === 'fx-flow' && esc.before.marker === true && esc.sel === null && esc.dsSel === '' && esc.edSel === null
      && esc.marker === false && esc.attached === null && esc.btnText === '定位/拖动' && esc.cardSelected === false
      && esc.tab === 'fx' && esc.panel === true,
      JSON.stringify(esc));

    const locFire = await click(cdp, `[data-fx="${worldId}"] [data-testid="fx-locate"]`);
    await sleep(450);
    const preRemove = await evalExpr(cdp, FX_INFO(worldId));
    const removeClicked = await click(cdp, `[data-fx="${worldId}"] [data-testid="fx-remove"]`);
    await sleep(450);
    const removed = await evalExpr(cdp, `(() => {
      const S = window.__DT_STUDIO__; const ed = S.editor;
      return { sel: S.state.selectedFxId, dsSel: document.body.dataset.selectedFxId || '', marker: ed.fxMarker.isEnabled(), attached: ed.gm.attachedNode ? ed.gm.attachedNode.name : null, count: S.state.scene.effects.length, ok: S.state.validation.ok, errs: (S.state.validation.errors || []).length, card: !!document.querySelector('[data-fx="${worldId}"]') };
    })()`);
    check('删除正在定位的特效（面板删除按钮）：选中清除、标记隐藏、gizmo 卸载、卡片移除、校验通过',
      locFire && removeClicked && preRemove.state.selectedFxId === worldId && preRemove.ed.attached === '__dt_fx_marker'
      && removed.sel === null && removed.dsSel === '' && removed.marker === false && removed.attached === null
      && removed.count === 5 && removed.ok === true && removed.errs === 0 && removed.card === false,
      JSON.stringify(removed));
    await evalExpr(cdp, `(async () => { await window.__DT_STUDIO__.undo(); await new Promise(r => setTimeout(r, 280)); return true; })()`);
    await sleep(250);
    const restored = await evalExpr(cdp, `(() => {
      const S = window.__DT_STUDIO__; const fx = S.state.scene.effects.find(x => x.id === ${JSON.stringify(worldId)});
      return { count: S.state.scene.effects.length, exists: !!fx, offset: fx ? JSON.parse(JSON.stringify(fx.offset)) : null, ok: S.state.validation.ok, sel: S.state.selectedFxId, card: !!document.querySelector('[data-fx="${worldId}"]') };
    })()`);
    check('撤销删除：特效恢复（offset [0,1,0]）、校验通过、无效选中不残留',
      restored.exists === true && restored.count === 6 && near(restored.offset, [0, 1, 0], 1e-4) && restored.ok === true && restored.sel === null && restored.card === true,
      JSON.stringify(restored));

    // ================= J 服务端保存 → 重载回读（位置持久化） =================
    const locJ = await click(cdp, '[data-fx="fx-flow"] [data-testid="fx-locate"]');
    await sleep(450);
    const jDrag = await evalExpr(cdp, `(async () => {
      const S = window.__DT_STUDIO__; const ed = S.editor;
      ed._onGizmoDragStart();
      ed.fxMarker.position.x += 1.25;
      ed.fxMarker.position.y -= 0.5;
      ed._applyFxDragPreview();
      ed._onGizmoDragEnd();
      await new Promise(r => setTimeout(r, 650));
      const fx = S.state.scene.effects.find(x => x.id === 'fx-flow');
      return { offset: JSON.parse(JSON.stringify(fx.offset)), label: S.historyInfo().label, markerPos: [ed.fxMarker.position.x, ed.fxMarker.position.y, ed.fxMarker.position.z], ok: S.state.validation.ok };
    })()`);
    check('保存前拖动 fx-flow：offset = [1.25,2.1,0]（相对 pump01）',
      locJ && near(jDrag.offset, [1.25, 2.1, 0]) && jDrag.label === '移动特效 fx-flow' && jDrag.ok === true,
      JSON.stringify({ off: jDrag.offset, label: jDrag.label, ok: jDrag.ok }));
    const saved = await evalExpr(cdp, `(async () => {
      const S = window.__DT_STUDIO__;
      const scene = JSON.parse(JSON.stringify(S.snapshot()));
      const fx = scene.effects.find(f => f.id === 'fx-flow');
      const res = await fetch('/api/scene', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ file: ${JSON.stringify(TEST_FILE)}, scene }) });
      const data = await res.json().catch(() => ({}));
      return { status: res.status, ok: !!data.ok, error: data.error || '', offset: fx.offset, fxCount: (scene.effects || []).length };
    })()`);
    const diskOk = fs.existsSync(path.join(PUBLIC_SCENES, TEST_FILE));
    check('保存场景副本到服务端（200 / ok）', saved.status === 200 && saved.ok === true && diskOk && near(saved.offset, [1.25, 2.1, 0]),
      JSON.stringify({ status: saved.status, ok: saved.ok, err: saved.error, disk: diskOk, off: saved.offset, n: saved.fxCount }));

    const readRes = await fetch(`${STUDIO_BASE}/api/scene?file=${TEST_FILE}`);
    const readData = await readRes.json().catch(() => ({}));
    const readFxF = (readData.scene?.effects || []).find((f) => f && f.id === 'fx-flow');
    const valRes = await fetch(`${STUDIO_BASE}/api/scene/validate`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scene: readData.scene }),
    });
    const valData = await valRes.json().catch(() => ({}));
    check('服务端回读：fx-flow offset 持久化为 [1.25,2.1,0]，场景校验通过',
      readRes.status === 200 && readData.ok !== false && !!readFxF && near(readFxF.offset, [1.25, 2.1, 0])
      && valData.valid === true && (valData.errors || []).length === 0,
      JSON.stringify({ off: readFxF ? readFxF.offset : null, valid: valData.valid, errs: (valData.errors || []).length }));

    await cdp.send('Page.navigate', { url: TEST_URL });
    check('重新加载保存后的场景', await waitFor(cdp, "document.body.dataset.studioReady==='1'"), TEST_URL);
    await sleep(2600);
    check('重载后切到特效页', await clickTab(cdp, '特效'));
    await sleep(500);
    const jLoc = await click(cdp, '[data-fx="fx-flow"] [data-testid="fx-locate"]');
    await sleep(600);
    const jr = await evalExpr(cdp, FX_INFO('fx-flow'));
    check('重载后定位 fx-flow：offset [1.25,2.1,0] 生效，标记/发射点位于 pump01 + offset（与保存前一致）',
      jLoc && jr.fx && jr.fx.node === 'pump01' && near(jr.fx.offset, [1.25, 2.1, 0]) && near(jr.expected, [1.25, 2.6, 0.0094], 0.05)
      && jr.ed.markerEnabled === true && jr.ed.attached === '__dt_fx_marker' && jr.ed.posEnabled === true
      && near(jr.ed.markerPos, jr.expected) && near(jr.ed.markerPos, jDrag.markerPos) && jr.rec && near(jr.rec.emitter, jr.expected)
      && jr.state.selectedFxId === 'fx-flow' && jr.state.ok === true,
      JSON.stringify({ off: jr.fx?.offset, marker: jr.ed.markerPos, expected: jr.expected, preSave: jDrag.markerPos, attached: jr.ed.attached, sel: jr.state.selectedFxId, ok: jr.state.ok, errs: jr.state.errs }));
    await screenshot(cdp, 'fx-gizmo-reloaded.png');

    check('全程无页面异常 / console.error', pageErrors.length === 0, JSON.stringify(pageErrors.slice(0, 5)).slice(0, 400));
  } catch (err) {
    failures += 1;
    console.error('FATAL', err);
    try {
      if (cdp) await screenshot(cdp, 'fx-gizmo-fatal.png');
    } catch { /* ignore */ }
  } finally {
    try { chrome.kill(); } catch { /* 已退出 */ }
    await sleep(600);
    fs.rmSync(PROFILE, { recursive: true, force: true });
    for (const dir of [PUBLIC_SCENES, DIST_SCENES]) fs.rmSync(path.join(dir, TEST_FILE), { force: true });
  }

  console.log(`\n结果：${results.length - failures}/${results.length} 通过，失败 ${failures}`);
  console.log('截图目录：' + LOGS);
  fs.writeFileSync(path.join(LOGS, 'verify-fx-gizmo-summary.txt'),
    results.map((r) => `${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  · ' + r.detail : ''}`).join('\n')
    + `\n\n结果：${results.length - failures}/${results.length} 通过，失败 ${failures}\n`);
  process.exit(failures ? 1 : 0);
})();
