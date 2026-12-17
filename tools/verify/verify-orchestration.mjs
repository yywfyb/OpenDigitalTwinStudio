// P4-M5 事件编排 v2（低代码 + 代码）E2E。
// 运行：node tools/verify/verify-orchestration.mjs
// 前置：Studio 5190、Viewer 5180 已启动；本脚本自建并清理测试场景。
// 覆盖：面板/变量 CRUD/Undo/Redo、语义校验拒绝（表达式/悬空引用/emit 循环/RPC 白名单）、
//      代码模式 Monaco、保存回读（v1.9）、Studio Play 触发/自定义事件/postMessage 日志、
//      Runtime 点击→if(遥测)→highlight+toast→delay→clear、interval→setVariable→2D 文本、
//      selection→组件显隐、变量 rising 触发、脚本动作、sequence、deviceRpc mock/拒绝、emit 链、
//      循环保护、Runtime 日志面板截图。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setupStudioAuth, setCdpCookie } from './lib/studio-auth.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOGS = path.join(ROOT, 'logs');
const PROFILE = path.join(LOGS, 'chrome-p4m5');
const PORT = 9223;
const STUDIO_BASE = 'http://127.0.0.1:5190';
const VIEWER_BASE = 'http://127.0.0.1:5180';
const TEST_FILE = 'orch-e2e.scene.json';
const GATE_FILE = 'orch-gate.scene.json';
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

// 权限管理 v1：登录 Studio（宿主 fetch 自动带会话；CDP 注入 Cookie）
const AUTH = await setupStudioAuth();
fs.rmSync(PROFILE, { recursive: true, force: true });
for (const f of [TEST_FILE, GATE_FILE, '__play-draft.json']) {
  fs.rmSync(path.join(PUBLIC_SCENES, f), { force: true });
  fs.rmSync(path.join(DIST_SCENES, f), { force: true });
}

// ======== 测试场景：变量 + 编排（全部通过 Studio 语义校验） ========
const base = await apiScene('factory.scene.json');
if (!base.ok) throw new Error('无法读取 factory.scene.json: ' + base.error);
const scene = clone(base.scene);
scene.version = 1.9;
const imageComp = (scene.ui?.components || []).find((c) => c.id === 'image-1');
if (imageComp) imageComp.visible = false;

scene.variables = [
  { id: 'v-count', name: 'count', type: 'number', initial: 0, description: 'interval 自增计数' },
  { id: 'v-chain', name: 'chainCount', type: 'number', initial: 0, description: 'emit 链计数' },
  { id: 'v-alarm', name: 'alarmOn', type: 'boolean', initial: false, description: '变量 rising 触发' },
  { id: 'v-rpc', name: 'rpcResult', type: 'json', initial: {}, description: 'RPC 返回写入' },
  { id: 'v-note', name: 'note', type: 'string', initial: 'ready', description: '示例字符串' },
];
scene.orchestrationConfig = {
  deviceRpc: { enabled: true, allow: [{ devicePattern: 'Pump-*', methodPattern: 'toggle' }] },
};
scene.orchestrations = [
  {
    id: 'orch-click', name: '点击高温分支', enabled: true,
    trigger: { type: 'click', match: { nodePattern: 'pump01' } },
    actions: [
      {
        type: 'if',
        condition: "telemetry['Pump-01'].temperature > 30",
        then: [
          { type: 'highlight', node: '$selection', color: '#ffb454', ttlMs: 1500 },
          { type: 'toast', level: 'info', message: 'HIGH-TEMP {value}', ttlMs: 2500 },
        ],
        else: [{ type: 'toast', level: 'info', message: 'LOW-TEMP', ttlMs: 2000 }],
      },
      { type: 'delay', ms: 200 },
      { type: 'clearSelection' },
    ],
  },
  {
    id: 'orch-interval', name: '定时计数→文本', enabled: true,
    trigger: { type: 'interval', ms: 300 },
    actions: [
      { type: 'setVariable', variable: 'count', valueExpr: 'variables.count + 1' },
      { type: 'setComponentProp', component: 'text-1', path: 'text', valueExpr: "'计数 ' + variables.count" },
    ],
  },
  {
    id: 'orch-select', name: '选中显示组件', enabled: true,
    trigger: { type: 'selection', mode: 'selected' },
    actions: [
      { type: 'setComponentProp', component: 'image-1', path: 'visible', value: true },
      { type: 'toast', level: 'info', message: 'SEL-SELECTED', ttlMs: 2500 },
    ],
  },
  {
    id: 'orch-clear', name: '清除隐藏组件', enabled: true,
    trigger: { type: 'selection', mode: 'cleared' },
    actions: [
      { type: 'setComponentProp', component: 'image-1', path: 'visible', value: false },
      { type: 'toast', level: 'info', message: 'SEL-CLEARED', ttlMs: 2500 },
    ],
  },
  {
    id: 'orch-branch', name: 'else 分支', enabled: true,
    trigger: { type: 'custom', name: 'branch-test' },
    actions: [{
      type: 'if',
      condition: "telemetry['Pump-01'].temperature > 1000",
      then: [{ type: 'toast', level: 'info', message: 'THEN-BRANCH' }],
      else: [{ type: 'toast', level: 'info', message: 'ELSE-BRANCH' }],
    }],
  },
  {
    id: 'orch-script', name: '脚本动作', enabled: true,
    trigger: { type: 'custom', name: 'run-script' },
    actions: [{
      type: 'script',
      script: "ctx.log('orch script running');\nctx.toast('SCRIPT-ORCH', 'info', 2500);",
      timeoutMs: 1500,
    }],
  },
  {
    id: 'orch-rpc', name: 'RPC 允许', enabled: true,
    trigger: { type: 'custom', name: 'do-rpc' },
    actions: [{
      type: 'deviceRpc', device: 'Pump-01', method: 'toggle',
      params: { level: 3 }, assign: 'rpcResult', timeoutMs: 1500,
    }],
  },
  {
    id: 'orch-chain-a', name: 'emit 链 A', enabled: true,
    trigger: { type: 'custom', name: 'chain-a' },
    actions: [{ type: 'emitEvent', event: 'chain-b' }],
  },
  {
    id: 'orch-chain-b', name: 'emit 链 B', enabled: true,
    trigger: { type: 'custom', name: 'chain-b' },
    actions: [{ type: 'setVariable', variable: 'chainCount', valueExpr: 'variables.chainCount + 1' }],
  },
  {
    id: 'orch-var', name: '变量上升沿', enabled: true,
    trigger: { type: 'variable', name: 'alarmOn', edge: 'rising' },
    actions: [{ type: 'toast', level: 'warning', message: 'VAR-RISING', ttlMs: 2500 }],
  },
  {
    id: 'orch-seq', name: 'sequence 顺序', enabled: true,
    trigger: { type: 'custom', name: 'seq-test' },
    actions: [{
      type: 'sequence',
      actions: [
        { type: 'toast', level: 'info', message: 'SEQ-1', ttlMs: 1500 },
        { type: 'delay', ms: 50 },
        { type: 'toast', level: 'info', message: 'SEQ-2', ttlMs: 2500 },
      ],
    }],
  },
];
const created = await (await fetch(`${STUDIO_BASE}/api/scene`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ file: TEST_FILE, scene }),
})).json();
if (!created.ok) throw new Error('创建测试场景失败: ' + JSON.stringify(created).slice(0, 600));
console.log('测试场景已创建:', TEST_FILE);

// 门控场景：故意包含「非白名单 RPC」与「emit 环」，绕过 Studio 校验直接写入，用于 Runtime 保护验证
const gate = clone(scene);
gate.orchestrations = [
  {
    id: 'orch-denied', name: 'RPC 拒绝', enabled: true,
    trigger: { type: 'custom', name: 'do-rpc-denied' },
    actions: [{
      type: 'deviceRpc', device: 'Tank-01', method: 'reboot',
      params: {}, timeoutMs: 1000,
    }],
  },
  {
    id: 'orch-loop-a', name: '循环 A', enabled: true,
    trigger: { type: 'custom', name: 'loop-a' },
    actions: [{ type: 'emitEvent', event: 'loop-b' }],
  },
  {
    id: 'orch-loop-b', name: '循环 B', enabled: true,
    trigger: { type: 'custom', name: 'loop-b' },
    actions: [{ type: 'emitEvent', event: 'loop-a' }],
  },
];
fs.mkdirSync(PUBLIC_SCENES, { recursive: true });
fs.writeFileSync(path.join(PUBLIC_SCENES, GATE_FILE), JSON.stringify(gate, null, 2) + '\n', 'utf8');
fs.mkdirSync(DIST_SCENES, { recursive: true });
fs.writeFileSync(path.join(DIST_SCENES, GATE_FILE), JSON.stringify(gate, null, 2) + '\n', 'utf8');
console.log('门控场景已写入:', GATE_FILE);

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

let cdp;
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

  // ======== 1) Studio：面板 / 变量 / 编排 CRUD ========
  await cdp.send('Page.navigate', { url: `${STUDIO_BASE}/?scene=${TEST_FILE}` });
  const ready = await waitFor(cdp, `document.body.dataset.studioReady === '1' && !!window.__DT_STUDIO__`);
  check('Studio 载入测试场景（v1.9）', ready);
  await waitFor(cdp, `document.body.dataset.orchestrations === '11'`);

  const initial = await evalExpr(cdp, `(() => {
    const S = window.__DT_STUDIO__;
    return {
      version: S.state.scene.version,
      vars: S.variables().length,
      orchs: S.orchestrations().length,
      errors: S.state.validation.errors.length,
      warnings: S.state.validation.warnings.length,
    };
  })()`);
  check('body dataset + 初始数量（变量 5 / 编排 11 / 校验无错）',
    initial.vars === 5 && initial.orchs === 11 && initial.errors === 0 && initial.version === 1.9,
    JSON.stringify(initial));

  await evalExpr(cdp, `window.__DT_STUDIO__.state.tab = 'orchestration'`);
  await sleep(600);
  const panel = await evalExpr(cdp, `(() => ({
    panel: !!document.querySelector('[data-testid=orchestration-panel]'),
    rows: document.querySelectorAll('[data-testid=orch-list] .orch-row').length,
    varRows: document.querySelectorAll('[data-testid=var-table] .var-row').length,
    triggerTags: [...document.querySelectorAll('.orch-trigger-tag')].map(e => e.textContent.trim()).slice(0, 4),
    rpcChecked: document.querySelector('[data-testid=rpc-enable]')?.checked,
  }))()`);
  check('编排面板渲染（列表/触发器标签/变量表/RPC 开关）',
    panel.panel && panel.rows === 11 && panel.varRows === 5 && panel.rpcChecked === true,
    JSON.stringify(panel));
  await screenshot(cdp, 'p4m5-orchestration-panel.png');

  await evalExpr(cdp, `document.querySelector('[data-testid=var-table]')?.scrollIntoView({ block: 'start' })`);
  await sleep(400);
  await screenshot(cdp, 'p4m5-variables.png');

  // 变量 CRUD + Undo/Redo
  const varFlow = await evalExpr(cdp, `(async () => {
    const S = window.__DT_STUDIO__;
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    const base = S.variables().length;
    const v = S.addVariable();
    await wait(500);
    const added = S.variables().length;
    S.undo();
    await wait(600);
    const undone = S.variables().length;
    S.redo();
    await wait(600);
    const redone = S.variables().length;
    return { base, added, undone, redone, name: v?.name };
  })()`);
  check('变量新增 / Undo / Redo（快照历史）',
    varFlow.base === 5 && varFlow.added === 6 && varFlow.undone === 5 && varFlow.redone === 6,
    JSON.stringify(varFlow));

  // 编排 新增/复制/删除 + Undo
  const orchFlow = await evalExpr(cdp, `(async () => {
    const S = window.__DT_STUDIO__;
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    const base = S.orchestrations().length;
    const o = S.addOrchestration();
    await wait(400);
    const added = S.orchestrations().length;
    const c = S.duplicateOrchestration(o);
    await wait(400);
    const duplicated = S.orchestrations().length;
    const copyDisabled = c?.enabled === false;
    S.removeOrchestration(c);
    await wait(400);
    const removed = S.orchestrations().length;
    S.undo();
    await wait(600);
    const restored = S.orchestrations().length;
    S.removeOrchestration(S.orchestrations().find(x => x.id === c.id));
    await wait(400);
    S.removeOrchestration(S.orchestrations().find(x => x.id === o.id));
    await wait(400);
    const cleaned = S.orchestrations().length;
    return { base, added, duplicated, copyDisabled, removed, restored, cleaned };
  })()`);
  check('编排新增/复制(默认禁用)/删除/Undo',
    orchFlow.base === 11 && orchFlow.added === 12 && orchFlow.duplicated === 13 &&
    orchFlow.copyDisabled && orchFlow.removed === 12 && orchFlow.restored === 13 && orchFlow.cleaned === 11,
    JSON.stringify(orchFlow));

  // ======== 2) 语义校验拒绝（表达式 / 悬空引用 / emit 环 / RPC 白名单） ========
  const rejectFlow = await evalExpr(cdp, `(() => {
    const S = window.__DT_STUDIO__;
    const make = () => JSON.parse(S.orchestrationCodeValue());
    const tryApply = (mut) => { const p = make(); mut(p); return S.applyOrchestrationJson(JSON.stringify(p)); };
    const errs = (r) => (r.errors || []).map(e => e.path + ' ' + e.message).join(' | ');
    const unsafe = tryApply((p) => {
      p.orchestrations.find(o => o.id === 'orch-click').actions[0].condition = 'telemetry.constructor > 0';
    });
    const dangling = tryApply((p) => {
      p.orchestrations.push({ id: 'bad-var', trigger: { type: 'custom', name: 'bad-var' },
        actions: [{ type: 'setVariable', variable: 'missingVar', value: 1 }] });
    });
    const cycle = tryApply((p) => {
      p.orchestrations.push(
        { id: 'cyc-1', trigger: { type: 'custom', name: 'cyc-1' }, actions: [{ type: 'emitEvent', event: 'cyc-2' }] },
        { id: 'cyc-2', trigger: { type: 'custom', name: 'cyc-2' }, actions: [{ type: 'emitEvent', event: 'cyc-1' }] },
      );
    });
    const denied = tryApply((p) => {
      p.orchestrations.push({ id: 'bad-rpc', trigger: { type: 'custom', name: 'bad-rpc' },
        actions: [{ type: 'deviceRpc', device: 'Tank-01', method: 'reboot', params: {} }] });
    });
    const count = S.orchestrations().length;
    const valid = tryApply((p) => {
      p.orchestrations.push({ id: 'orch-json-added', name: 'JSON 添加', enabled: true,
        trigger: { type: 'custom', name: 'json-added' },
        actions: [{ type: 'setVariable', variable: 'count', valueExpr: 'variables.count + 10' }] });
    });
    return {
      unsafe: { ok: unsafe.ok, msg: errs(unsafe) },
      dangling: { ok: dangling.ok, msg: errs(dangling) },
      cycle: { ok: cycle.ok, msg: errs(cycle) },
      denied: { ok: denied.ok, msg: errs(denied) },
      afterRejects: count,
      valid: { ok: valid.ok, msg: errs(valid) },
      finalCount: S.orchestrations().length,
    };
  })()`);
  check('拒绝 telemetry.constructor 成员表达式',
    rejectFlow.unsafe.ok === false && /constructor/.test(rejectFlow.unsafe.msg), rejectFlow.unsafe.msg.slice(0, 160));
  check('拒绝 setVariable 悬空变量引用',
    rejectFlow.dangling.ok === false && /不存在/.test(rejectFlow.dangling.msg), rejectFlow.dangling.msg.slice(0, 160));
  check('拒绝 emitEvent 循环',
    rejectFlow.cycle.ok === false && /循环/.test(rejectFlow.cycle.msg), rejectFlow.cycle.msg.slice(0, 160));
  check('拒绝 deviceRpc 非白名单调用（静态校验）',
    rejectFlow.denied.ok === false && /白名单/.test(rejectFlow.denied.msg), rejectFlow.denied.msg.slice(0, 160));
  check('失败应用不修改场景 + 合法 JSON 应用成功',
    rejectFlow.afterRejects === 11 && rejectFlow.valid.ok === true && rejectFlow.finalCount === 12,
    JSON.stringify({ after: rejectFlow.afterRejects, valid: rejectFlow.valid.ok, final: rejectFlow.finalCount }));

  await evalExpr(cdp, `window.__DT_STUDIO__.state.tab = 'orchestration'`);
  await sleep(500);
  const domAfterJson = await evalExpr(cdp, `document.querySelectorAll('[data-testid=orch-list] .orch-row').length`);
  check('代码模式应用后可视化列表同步（双向生效）', domAfterJson === 12, String(domAfterJson));

  // ======== 3) 代码模式（Monaco 编排 JSON） ========
  const opened = await evalExpr(cdp, `(() => {
    const btn = [...document.querySelectorAll('[data-testid=orchestration-panel] button')]
      .find(b => b.textContent.trim() === '代码模式');
    if (btn) btn.click();
    return !!btn;
  })()`);
  const editorUp = await waitFor(cdp, `document.body.dataset.scriptEditorOpen === '1' && !!window.__DT_SCRIPT_EDITOR__`, 20000);
  const editorInfo = await evalExpr(cdp, `(() => {
    const E = window.__DT_SCRIPT_EDITOR__;
    const ctx = E.context();
    const code = E.getValue();
    return { kind: ctx.kind, hasVars: code.includes('"variables"'), hasOrch: code.includes('"orchestrations"'), hasRpc: code.includes('"orchestrationConfig"') };
  })()`);
  check('代码模式打开（Monaco / 编排 JSON / AI 上下文）',
    opened && editorUp && editorInfo.kind === 'orchestration-json' && editorInfo.hasVars && editorInfo.hasOrch && editorInfo.hasRpc,
    JSON.stringify(editorInfo));
  await sleep(800);
  await screenshot(cdp, 'p4m5-code-mode.png');
  await evalExpr(cdp, `window.__DT_SCRIPT_EDITOR__.close()`);
  await waitFor(cdp, `document.body.dataset.scriptEditorOpen === '0'`, 8000);

  // ======== 4) 保存 + 磁盘回读 ========
  const saveFlow = await evalExpr(cdp, `(async () => {
    const S = window.__DT_STUDIO__;
    const before = { vars: S.variables().length, orchs: S.orchestrations().length, errors: S.state.validation.errors.length };
    await S.saveScene();
    return before;
  })()`);
  await sleep(1200);
  const disk = readJson(path.join(PUBLIC_SCENES, TEST_FILE));
  const addedOrch = disk.orchestrations.find((o) => o.id === 'orch-json-added');
  check('保存 scene.json（v1.9 / 变量 / 编排 / 新增 JSON 编排回读）',
    disk.version === 1.9 &&
    (disk.variables || []).length === saveFlow.vars &&
    (disk.orchestrations || []).length === saveFlow.orchs &&
    !!addedOrch && addedOrch.enabled === true,
    JSON.stringify({ version: disk.version, vars: disk.variables?.length, orchs: disk.orchestrations?.length, added: !!addedOrch }));

  // ======== 5) Studio Play：postMessage 触发 + 自定义事件 + 日志/变量 ========
  await evalExpr(cdp, `(() => {
    const S = window.__DT_STUDIO__;
    const it = S.orchestrations().find(o => o.id === 'orch-interval');
    if (it) it.enabled = false; // 调试期避免 interval 日志淹没
    return true;
  })()`);
  const started = await evalExpr(cdp, `window.__DT_STUDIO__.play.start()`);
  const playing = await waitFor(cdp, `document.body.dataset.playState === 'playing'`, 30000);
  const playInfo = await evalExpr(cdp, `(() => ({
    status: window.__DT_STUDIO__.play.state.status,
    error: window.__DT_STUDIO__.play.state.error,
    iframe: !!document.querySelector('iframe'),
  }))()`);
  check('Studio Play 启动（Runtime iframe 就绪）', started === true && playing, JSON.stringify(playInfo));

  const playClick = await evalExpr(cdp, `window.__DT_STUDIO__.play.triggerOrch('orch-click')`);
  check('Play 调试：手动触发当前编排并返回 Runtime 日志',
    !!playClick && playClick.triggered === true &&
    (playClick.logs || []).some((l) => l.orchestration === 'orch-click' && l.ok === true),
    JSON.stringify(playClick && { triggered: playClick.triggered, logs: (playClick.logs || []).map((l) => l.orchestration + ':' + l.ok) }));

  const playChain = await evalExpr(cdp, `window.__DT_STUDIO__.play.emitOrch('chain-a')`);
  check('Play 调试：模拟自定义事件 emit 链（chainCount=1）',
    !!playChain && playChain.variables?.chainCount === 1 &&
    (playChain.logs || []).some((l) => l.orchestration === 'orch-chain-b' && l.ok === true),
    JSON.stringify({ vars: playChain?.variables, logs: (playChain?.logs || []).map((l) => l.orchestration) }));

  const playScript = await evalExpr(cdp, `window.__DT_STUDIO__.play.emitOrch('run-script')`);
  check('Play 调试：脚本动作（Worker 沙箱）执行成功',
    !!playScript && (playScript.logs || []).some((l) => l.orchestration === 'orch-script' && l.ok === true),
    JSON.stringify((playScript?.logs || []).map((l) => l.orchestration + ':' + l.ok)));

  await waitFor(cdp, `(JSON.parse(document.body.dataset.playStats || '{}').orchestrationRuns || 0) >= 3`, 6000);
  const playStats = await evalExpr(cdp, `JSON.parse(document.body.dataset.playStats || '{}')`);
  check('Play 统计（orchestrationRuns / 变量快照）',
    (playStats.orchestrationRuns || 0) >= 3 && playStats.variables?.chainCount === 1,
    JSON.stringify({ runs: playStats.orchestrationRuns, vars: playStats.variables }));
  await evalExpr(cdp, `window.__DT_STUDIO__.play.stop()`);
  await sleep(800);

  // ======== 6) Runtime 直载：点击→if(遥测)→highlight+toast→delay→clear ========
  await cdp.send('Page.navigate', { url: `${VIEWER_BASE}/?demo=1&scene=${encodeURIComponent('/scenes/' + TEST_FILE)}&orchdebug=1` });
  const rtReady = await waitFor(cdp, `!!window.__DT_RUNTIME__?.orchestration && !!document.getElementById('orchDebug')`, 40000);
  check('Runtime 载入（编排引擎 + orchdebug 面板）', rtReady,
    rtReady ? '' : JSON.stringify({ errors: cdp.errors.slice(-4) }));

  // 等 demo 遥测首包到达（temp 40~56），确保 if 条件为真
  await waitFor(cdp, `(window.__DT_RUNTIME__?.orchestration?.getSnapshot?.()?.['Pump-01']?.temperature ?? 0) > 30`, 15000);
  await evalExpr(cdp, `window.__DT_RUNTIME__.select('pump01')`);
  await sleep(400);
  const clickRuns = await evalExpr(cdp, `window.__DT_RUNTIME__.orchestration.handleClick({ nodeId: 'pump01', entity: 'Pump-01' })`);
  await sleep(80);
  // 200ms delay 后 clearSelection 会触发 orch-clear 的 toast 覆盖，先抓 HIGH-TEMP
  const clickToast = await evalExpr(cdp, `document.getElementById('toast')?.textContent || ''`);
  await sleep(700);
  const clickOut = await evalExpr(cdp, `(() => {
    const R = window.__DT_RUNTIME__;
    const log = R.orchestration.logs.filter(l => l.orchestration === 'orch-click').pop();
    return {
      ok: log?.ok,
      duration: log?.durationMs,
      errors: log?.errors,
      selection: R.getSelection(),
      clearedToast: document.getElementById('toast')?.textContent || '',
    };
  })()`);
  check('点击→if(遥测)→highlight+toast→delay→clear（含耗时）',
    clickRuns >= 1 && /HIGH-TEMP/.test(clickToast) && clickOut.ok === true &&
    (clickOut.duration || 0) >= 200 && clickOut.selection === null,
    JSON.stringify({ clickToast, ...clickOut }));

  const branchOut = await evalExpr(cdp, `(async () => {
    const R = window.__DT_RUNTIME__;
    await R.orchestration.emitCustomAndWait('branch-test');
    await new Promise(r => setTimeout(r, 200));
    const toast = document.getElementById('toast');
    const log = R.orchestration.logs.filter(l => l.orchestration === 'orch-branch').pop();
    return { toast: toast ? toast.textContent : '', ok: log?.ok };
  })()`);
  check('if/else 假分支（else → ELSE-BRANCH）',
    /ELSE-BRANCH/.test(branchOut.toast) && branchOut.ok === true, JSON.stringify(branchOut));

  // ======== 7) interval → setVariable → 2D 文本跟随 ========
  const counted = await waitFor(cdp, `(window.__DT_RUNTIME__?.orchestration?.variables.snapshot().count || 0) >= 2`, 10000);
  await sleep(400);
  const intervalOut = await evalExpr(cdp, `(() => {
    const R = window.__DT_RUNTIME__;
    const wrap = document.querySelector('[data-comp-id="text-1"]');
    return { count: R.orchestration.variables.snapshot().count, text: wrap ? wrap.textContent : '' };
  })()`);
  check('interval→setVariable→2D 文本跟随',
    counted && intervalOut.count >= 2 && /计数\s*\d+/.test(intervalOut.text),
    JSON.stringify(intervalOut));

  // ======== 8) selection → 组件显隐 ========
  await evalExpr(cdp, `window.__DT_RUNTIME__.select('pump01')`);
  await sleep(500);
  const shown = await evalExpr(cdp, `(() => ({
    display: document.querySelector('[data-comp-id="image-1"]')?.style.display,
    toast: document.getElementById('toast')?.textContent || '',
  }))()`);
  await evalExpr(cdp, `window.__DT_RUNTIME__.select(null)`);
  await sleep(500);
  const hidden = await evalExpr(cdp, `(() => ({
    display: document.querySelector('[data-comp-id="image-1"]')?.style.display,
    toast: document.getElementById('toast')?.textContent || '',
  }))()`);
  check('selection→组件显隐（selected 显示 / cleared 隐藏）',
    shown.display === 'block' && /SEL-SELECTED/.test(shown.toast) &&
    hidden.display === 'none' && /SEL-CLEARED/.test(hidden.toast),
    JSON.stringify({ shown, hidden }));

  // ======== 9) variable rising 触发 / script / sequence ========
  const varOut = await evalExpr(cdp, `(async () => {
    const R = window.__DT_RUNTIME__;
    R.orchestration.setVariable('alarmOn', true);
    await new Promise(r => setTimeout(r, 500));
    const log = R.orchestration.logs.filter(l => l.orchestration === 'orch-var').pop();
    return { toast: document.getElementById('toast')?.textContent || '', ok: log?.ok, alarm: R.orchestration.variables.snapshot().alarmOn };
  })()`);
  check('variable rising→toast（alarmOn true）',
    /VAR-RISING/.test(varOut.toast) && varOut.ok === true && varOut.alarm === true, JSON.stringify(varOut));

  const scriptOut = await evalExpr(cdp, `(async () => {
    const R = window.__DT_RUNTIME__;
    await R.orchestration.emitCustomAndWait('run-script');
    await new Promise(r => setTimeout(r, 500));
    const log = R.orchestration.logs.filter(l => l.orchestration === 'orch-script').pop();
    return { toast: document.getElementById('toast')?.textContent || '', ok: log?.ok, errors: log?.errors };
  })()`);
  check('script 动作（沙箱 ctx.toast）', /SCRIPT-ORCH/.test(scriptOut.toast) && scriptOut.ok === true, JSON.stringify(scriptOut));

  const seqOut = await evalExpr(cdp, `(async () => {
    const R = window.__DT_RUNTIME__;
    await R.orchestration.emitCustomAndWait('seq-test');
    await new Promise(r => setTimeout(r, 300));
    const log = R.orchestration.logs.filter(l => l.orchestration === 'orch-seq').pop();
    return { toast: document.getElementById('toast')?.textContent || '', ok: log?.ok, steps: log?.steps };
  })()`);
  check('sequence 顺序动作（延时后 SEQ-2）',
    /SEQ-2/.test(seqOut.toast) && seqOut.ok === true && seqOut.steps >= 2, JSON.stringify(seqOut));

  // ======== 10) deviceRpc mock + 白名单允许 ========
  const rpcOut = await evalExpr(cdp, `(async () => {
    const R = window.__DT_RUNTIME__;
    let seen = null;
    R.orchestration.setRpcTransport(async (req) => {
      seen = { device: req.device, method: req.method, params: req.params };
      return { ok: true, ...seen };
    });
    const before = R.orchestration.errorCount;
    await R.orchestration.emitCustomAndWait('do-rpc');
    await new Promise(r => setTimeout(r, 300));
    const snap = R.orchestration.variables.snapshot();
    const log = R.orchestration.logs.filter(l => l.orchestration === 'orch-rpc').pop();
    return { seen, result: snap.rpcResult, ok: log?.ok, errors: log?.errors, errDelta: R.orchestration.errorCount - before };
  })()`);
  check('deviceRpc mock 调用（白名单命中 / 返回值写入变量）',
    rpcOut.seen?.device === 'Pump-01' && rpcOut.seen?.method === 'toggle' && rpcOut.seen?.params?.level === 3 &&
    rpcOut.result?.ok === true && rpcOut.ok === true && rpcOut.errDelta === 0,
    JSON.stringify(rpcOut));

  await screenshot(cdp, 'p4m5-runtime-logs.png');

  // ======== 11) 门控场景：RPC 拒绝 + emit 环保护 ========
  await cdp.send('Page.navigate', { url: `${VIEWER_BASE}/?demo=1&scene=${encodeURIComponent('/scenes/' + GATE_FILE)}&orchdebug=1` });
  const gateReady = await waitFor(cdp, `!!window.__DT_RUNTIME__?.orchestration && !!document.getElementById('orchDebug')`, 40000);
  check('门控场景载入（绕过 Studio 校验的 RPC 拒绝/循环）', gateReady);

  const deniedOut = await evalExpr(cdp, `(async () => {
    const R = window.__DT_RUNTIME__;
    R.orchestration.setRpcTransport(async () => ({ ok: true }));
    const before = R.orchestration.errorCount;
    await R.orchestration.emitCustomAndWait('do-rpc-denied');
    await new Promise(r => setTimeout(r, 200));
    const log = R.orchestration.logs.filter(l => l.orchestration === 'orch-denied').pop();
    return { ok: log?.ok, errors: log?.errors, errDelta: R.orchestration.errorCount - before };
  })()`);
  check('deviceRpc 非白名单被拒绝（错误记录不崩溃）',
    deniedOut.ok === false && (deniedOut.errors || []).some((e) => /白名单/.test(e)) && deniedOut.errDelta >= 1,
    JSON.stringify(deniedOut));

  const loopOut = await evalExpr(cdp, `(async () => {
    const R = window.__DT_RUNTIME__;
    const runsBefore = R.orchestration.runCount;
    const errBefore = R.orchestration.errorCount;
    await R.orchestration.emitCustomAndWait('loop-a');
    await new Promise(r => setTimeout(r, 400));
    return {
      alive: !!R && !!R.scene,
      runDelta: R.orchestration.runCount - runsBefore,
      errDelta: R.orchestration.errorCount - errBefore,
      hasDepthError: R.orchestration.logs.some(l => JSON.stringify(l).includes('深度超过上限')),
      logs: R.orchestration.logs.length,
    };
  })()`);
  check('emit 循环保护（深度上限 / 页面存活 / 运行次数有界）',
    loopOut.alive && loopOut.errDelta >= 1 && loopOut.hasDepthError && loopOut.runDelta > 0 && loopOut.runDelta <= 12,
    JSON.stringify(loopOut));
} catch (e) {
  check('E2E 执行异常', false, e.message);
  console.error(e);
} finally {
  if (!process.env.KEEP) {
    fs.rmSync(path.join(PUBLIC_SCENES, TEST_FILE), { force: true });
    fs.rmSync(path.join(DIST_SCENES, TEST_FILE), { force: true });
    fs.rmSync(path.join(PUBLIC_SCENES, GATE_FILE), { force: true });
    fs.rmSync(path.join(DIST_SCENES, GATE_FILE), { force: true });
    fs.rmSync(path.join(PUBLIC_SCENES, '__play-draft.json'), { force: true });
    fs.rmSync(path.join(DIST_SCENES, '__play-draft.json'), { force: true });
  } else {
    console.log('KEEP=1：保留测试场景与草稿文件');
  }
  try { cdp?.ws?.close(); } catch { /* ignore */ }
  chrome.kill();
}

console.log(`\n===== P4-M5 事件编排 v2 E2E：${results.length - failures}/${results.length} 通过 =====`);
if (failures) {
  console.log('失败项：');
  for (const r of results.filter((x) => !x.ok)) console.log(' -', r.name, r.detail);
  process.exit(1);
}
