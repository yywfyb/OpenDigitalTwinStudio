// 脚本沙箱（schema v1.3）：Web Worker 隔离执行 + 白名单上下文 API + 超时强制终止。
//
// 安全边界（防御纵深，非对抗恶意代码）：
// - 每次 run 新建 Worker（内联 Blob 源码），完成或超时立即 terminate：死循环不阻塞主线程、无残留状态；
// - Worker 环境本身无 DOM；执行前把网络与逃逸面全局（fetch/XHR/WebSocket/importScripts/WebAssembly/
//   indexedDB/postMessage/self/globalThis 等）以同名参数遮蔽为 undefined；
// - 脚本只能通过 ctx 读取只读快照、登记受控动作（select/clearSelection/highlight/toast/setNodeProperty/
//   playAnimation），动作由主线程校验白名单后应用；结果经结构化克隆返回 { actions, logs }；
// - 已知局限：同源 Worker 内通过 Function 构造器仍可能触达真实全局，因此脚本应视为「操作者信任域内」的
//   场景片段（类似电子表格宏），不要执行不可信第三方代码。需要强隔离时应升级为独立 origin/iframe sandbox。
const MAX_SCRIPT_LENGTH = 20000;
const DEFAULT_TIMEOUT_MS = 2000;
const MAX_TIMEOUT_MS = 5000;
const MAX_ACTIONS = 50;
const MAX_LOGS = 200;

export const SCRIPT_LIMITS = {
  MAX_SCRIPT_LENGTH,
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  MAX_ACTIONS,
  MAX_LOGS,
};

// 轻量语法检查（V8 解析，不执行）：返回 null=通过，否则返回错误文案
export function checkScriptSyntax(code) {
  const text = String(code ?? '');
  if (!text.trim()) return '脚本为空';
  if (text.length > MAX_SCRIPT_LENGTH) return `脚本过长（${text.length} > ${MAX_SCRIPT_LENGTH} 字符）`;
  try {
    // eslint-disable-next-line no-new-func
    new Function(text);
  } catch (e) {
    return `语法错误：${e && e.message ? e.message : String(e)}`;
  }
  return null;
}

// 解析动作最终代码：内联 script 优先，其次 scripts 表 scriptId
export function resolveScriptCode(sceneJson, action) {
  if (!action) return '';
  if (typeof action.script === 'string' && action.script.trim()) return action.script;
  const id = action.scriptId;
  const table = sceneJson && sceneJson.scripts;
  if (id && table && typeof table[id] === 'string') return table[id];
  return '';
}

// Worker 源码（字符串内联，避免额外构建入口；消息协议：in {id,code,event,entities,nodes} → out {id,ok,...}）
const WORKER_SOURCE = String.raw`
'use strict';
const __realPost = self.postMessage.bind(self);
const MAX_ACTIONS = ${MAX_ACTIONS};
const MAX_LOGS = ${MAX_LOGS};
const MAX_LOG_TEXT = 500;

function fmtArg(v) {
  if (typeof v === 'string') return v.slice(0, MAX_LOG_TEXT);
  if (v === undefined) return 'undefined';
  if (v === null) return 'null';
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  try {
    const s = JSON.stringify(v);
    return s && s.length > MAX_LOG_TEXT ? s.slice(0, MAX_LOG_TEXT) + '…' : s;
  } catch (_) {
    return String(v).slice(0, MAX_LOG_TEXT);
  }
}
function deepFreeze(o) {
  if (!o || typeof o !== 'object' || Object.isFrozen(o)) return o;
  for (const k of Object.keys(o)) deepFreeze(o[k]);
  return Object.freeze(o);
}

// 执行前遮蔽：参数名同名覆盖全局绑定（严格模式下 eval 也继承该作用域）
const SHADOWED = [
  'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts',
  'Worker', 'SharedWorker', 'WebAssembly', 'indexedDB', 'caches',
  'navigator', 'postMessage', 'close', 'self', 'globalThis', 'window', 'document',
  'localStorage', 'sessionStorage'
];

self.onmessage = (e) => {
  const msg = e.data || {};
  const id = msg.id;
  const started = performance.now();
  const logs = [];
  const actions = [];

  const log = (...args) => {
    if (logs.length >= MAX_LOGS) return;
    logs.push(args.map(fmtArg).join(' '));
  };
  const pushAction = (a) => {
    if (actions.length < MAX_ACTIONS) actions.push(a);
    else if (actions.length === MAX_ACTIONS) actions.push({ type: 'overflow' });
  };

  const snapshot = deepFreeze(msg.entities || {});
  const eventData = deepFreeze(msg.event || {});
  const nodes = deepFreeze(Array.isArray(msg.nodes) ? msg.nodes : []);
  const selectionData = deepFreeze(msg.selection || null);
  const lowerIndex = {};
  for (const k of Object.keys(snapshot)) lowerIndex[k.toLowerCase()] = k;

  const ctx = Object.freeze({
    event: eventData,
    selection: selectionData,
    snapshot: () => snapshot,
    getSelection: () => selectionData,
    get(entity, key) {
      const name = lowerIndex[String(entity || '').toLowerCase()] || String(entity || '');
      const rec = snapshot[name];
      return rec ? rec[key] : undefined;
    },
    getNodes: () => nodes,
    log,
    select: (target) => pushAction({ type: 'select', target: String(target ?? '') }),
    setSelection: (target) => pushAction({ type: 'selectNode', target: String(target ?? '') }),
    clearSelection: () => pushAction({ type: 'clearSelection' }),
    highlight: (target, opts) => pushAction({
      type: 'highlight',
      target: String(target ?? ''),
      color: opts && typeof opts.color === 'string' ? opts.color.slice(0, 16) : undefined,
      ttlMs: opts && Number.isFinite(Number(opts.ttlMs)) ? Number(opts.ttlMs) : undefined,
    }),
    toast: (message, level, ttlMs) => pushAction({
      type: 'toast',
      message: fmtArg(message),
      level: typeof level === 'string' ? level : 'info',
      ttlMs: Number.isFinite(Number(ttlMs)) ? Number(ttlMs) : undefined,
    }),
    setNodeProperty: (target, path, value) => pushAction({
      type: 'setNodeProperty',
      target: String(target ?? ''),
      path: String(path ?? ''),
      value,
    }),
    playAnimation: (animation, opts) => {
      const act = {
        type: 'playAnimation',
        animation: String(animation ?? ''),
        restart: !(opts && opts.restart === false),
      };
      // v2：透传混合权重与倍速（范围由 schema / 引擎归一化）
      if (opts && opts.weight !== undefined && Number.isFinite(Number(opts.weight))) act.weight = Math.max(0, Math.min(1, Number(opts.weight)));
      if (opts && opts.speed !== undefined && Number.isFinite(Number(opts.speed))) act.speed = Math.max(0.1, Math.min(8, Number(opts.speed)));
      pushAction(act);
    },
    // 停止相机动画（释放镜头给手动操作）；ids 省略时停止全部含 camera 轨道的动画
    stopAnimations: (ids) => pushAction({
      type: 'stopAnimations',
      ids: Array.isArray(ids) ? ids.map((x) => String(x)).slice(0, 64) : null,
    }),
    // v2（②粒子增强）：粒子特效控制 —— 激活/禁用、一次性 burst、参数覆盖（温度→颜色等）
    effect: (id, opts) => {
      const act = { type: 'effect', effect: String(id ?? '') };
      if (opts && typeof opts === 'object') {
        if (opts.enabled !== undefined) act.enabled = opts.enabled !== false;
        if (opts.burst !== undefined && Number.isFinite(Number(opts.burst))) act.burst = Math.max(1, Math.min(500, Math.round(Number(opts.burst))));
        if (opts.intensity !== undefined && Number.isFinite(Number(opts.intensity))) act.intensity = Math.max(0, Math.min(4, Number(opts.intensity)));
        if (opts.emitRate !== undefined && Number.isFinite(Number(opts.emitRate))) act.emitRate = Math.max(0, Math.min(5000, Number(opts.emitRate)));
        if (typeof opts.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(opts.color)) act.color = opts.color.slice(0, 7);
        if (typeof opts.colorEnd === 'string' && /^#[0-9a-fA-F]{6}$/.test(opts.colorEnd)) act.colorEnd = opts.colorEnd.slice(0, 7);
        if (typeof opts.param === 'string' && ['intensity', 'emitRate', 'color'].includes(opts.param)) {
          act.param = opts.param;
          if (opts.value !== undefined) act.value = opts.value;
          for (const k of ['min', 'max', 'outMin', 'outMax']) {
            if (opts[k] !== undefined && Number.isFinite(Number(opts[k]))) act[k] = Number(opts[k]);
          }
        }
      }
      pushAction(act);
    },
  });

  try {
    // eslint-disable-next-line no-new-func
    const fn = new Function('ctx', ...SHADOWED, '"use strict";\n' + String(msg.code || ''));
    fn(ctx, ...SHADOWED.map(() => undefined));
    __realPost({ id, ok: true, actions, logs, durationMs: performance.now() - started });
  } catch (err) {
    __realPost({
      id,
      ok: false,
      error: (err && err.message) ? String(err.message) : String(err),
      actions,
      logs,
      durationMs: performance.now() - started,
    });
  }
};
`;

let cachedWorkerUrl = null;
let runSeq = 0;

function getWorkerUrl() {
  if (!cachedWorkerUrl) {
    cachedWorkerUrl = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }));
  }
  return cachedWorkerUrl;
}

/**
 * 脚本沙箱执行器（主线程侧）。每次 run 一个 Worker，结束即 terminate。
 * run(code, { event, entities, nodes, timeoutMs }) →
 *   Promise<{ ok, actions, logs, error, durationMs, timedOut }>
 */
export class ScriptSandbox {
  constructor({ timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    this.timeoutMs = clampTimeout(timeoutMs);
    this.runs = 0;
    this.errors = 0;
  }

  run(code, { event = {}, entities = {}, nodes = [], selection = null, timeoutMs } = {}) {
    const text = String(code ?? '');
    const bad = checkScriptSyntax(text);
    if (bad) {
      this.errors++;
      return Promise.resolve({ ok: false, error: bad, actions: [], logs: [], durationMs: 0, timedOut: false });
    }
    if (typeof Worker === 'undefined') {
      this.errors++;
      return Promise.resolve({ ok: false, error: '当前环境不支持 Web Worker，脚本未执行', actions: [], logs: [], durationMs: 0, timedOut: false });
    }

    this.runs++;
    const runId = ++runSeq;
    const ms = clampTimeout(timeoutMs ?? this.timeoutMs);
    const started = (typeof performance !== 'undefined' ? performance.now() : Date.now());

    return new Promise((resolve) => {
      let worker = null;
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { if (worker) worker.terminate(); } catch (_) { /* ignore */ }
        if (!result.ok) this.errors++;
        resolve({
          durationMs: Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - started),
          timedOut: false,
          error: null,
          ...result,
        });
      };
      const timer = setTimeout(() => finish({
        ok: false,
        timedOut: true,
        error: `脚本执行超时（>${ms}ms），已强制终止`,
        actions: [],
        logs: [],
      }), ms + 50);

      try {
        worker = new Worker(getWorkerUrl());
      } catch (err) {
        finish({ ok: false, error: '沙箱 Worker 创建失败：' + ((err && err.message) || err), actions: [], logs: [] });
        return;
      }
      worker.onmessage = (e) => {
        const d = e.data || {};
        if (d.id !== runId) return;
        finish({
          ok: !!d.ok,
          error: d.error ? String(d.error) : null,
          actions: Array.isArray(d.actions) ? d.actions : [],
          logs: Array.isArray(d.logs) ? d.logs : [],
        });
      };
      worker.onerror = (e) => {
        finish({ ok: false, error: '沙箱错误：' + ((e && e.message) || 'unknown'), actions: [], logs: [] });
      };
      try {
        worker.postMessage({ id: runId, code: text, event, entities, nodes, selection });
      } catch (err) {
        finish({ ok: false, error: '脚本消息发送失败：' + ((err && err.message) || err), actions: [], logs: [] });
      }
    });
  }
}

function clampTimeout(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(100, Math.round(n)), MAX_TIMEOUT_MS);
}
