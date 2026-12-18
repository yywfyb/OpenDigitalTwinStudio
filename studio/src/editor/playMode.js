// P4-M3：Studio 内基础 Play 模式。
// 流程：校验当前场景 → POST /api/play-draft 写临时草稿（__play-draft.json，不写 scene.json）
//      → 在中心视口 iframe 加载 Runtime（?demo=1）→ postMessage 心跳收集播放统计。
// Pause/Resume 通过 postMessage 控制 Runtime 渲染循环；Stop 移除 iframe 并删除草稿。
import { reactive } from 'vue';
import { state, snapshot, validateNow, setMessage } from './store.js';
import { logConsole } from './consoleStore.js';
import { IS_DEMO, viewerBaseUrl } from './demoEnv.js';

// 本地完整版固定 127.0.0.1:5180；静态演示版为同源站点根目录（../，viewer 与 studio 同源）
const VIEWER_ORIGIN = new URL(viewerBaseUrl(), window.location.href).origin;
const DRAFT_FILE = '__play-draft.json';

export const playState = reactive({
  status: 'stopped', // stopped | starting | playing | paused | error
  stats: null,
  startedAt: 0,
  sceneId: '',
  error: '',
  iframeUrl: '',
});

let frameEl = null;
let pingTimer = 0;
let startTimer = 0;

export function playActive() {
  return playState.status !== 'stopped';
}

function publish() {
  if (typeof document === 'undefined' || !document.body) return;
  const b = document.body.dataset;
  b.playState = playState.status;
  b.playing = playActive() ? '1' : '0';
  try {
    b.playStats = playState.stats ? JSON.stringify(playState.stats) : '';
  } catch (_) { /* ignore */ }
}

function setStatus(status) {
  playState.status = status;
  publish();
}

function postToFrame(type) {
  const win = frameEl?.contentWindow;
  if (!win) return false;
  try {
    win.postMessage({ type }, VIEWER_ORIGIN);
    return true;
  } catch (_) {
    return false;
  }
}

function stopTimers() {
  clearInterval(pingTimer);
  clearTimeout(startTimer);
  pingTimer = 0;
  startTimer = 0;
}

function onPlayStats(stats) {
  if (!stats) return;
  playState.stats = stats;
  if (stats.paused && playState.status === 'playing') playState.status = 'paused';
  if (!stats.paused && playState.status === 'paused') playState.status = 'playing';
  publish();
}

window.addEventListener('message', (ev) => {
  const d = ev.data;
  if (!d || typeof d !== 'object') return;
  if (d.type === 'dt-play-stats') {
    onPlayStats(d.stats);
    return;
  }
  // v1.9：Play 内编排调试结果（触发执行 / 自定义事件 / 日志查询）
  if (d.type === 'dt-play-orch-result' && d.requestId) {
    const pending = orchPending.get(d.requestId);
    if (pending) {
      orchPending.delete(d.requestId);
      clearTimeout(pending.timer);
      pending.resolve(d);
    }
  }
});

// ======== v1.9：Play 内编排调试通道（Studio 编排面板使用） ========
let orchReqSeq = 0;
const orchPending = new Map();

function requestOrchDebug(type, extra = {}, timeoutMs = 10000) {
  return new Promise((resolve) => {
    if (!frameEl?.contentWindow) {
      resolve(null);
      return;
    }
    const requestId = `orch-${++orchReqSeq}`;
    const timer = setTimeout(() => {
      orchPending.delete(requestId);
      resolve({ type: 'timeout', requestId });
    }, timeoutMs);
    orchPending.set(requestId, { resolve, timer });
    try {
      frameEl.contentWindow.postMessage({ type, requestId, ...extra }, VIEWER_ORIGIN);
    } catch (_) {
      clearTimeout(timer);
      orchPending.delete(requestId);
      resolve(null);
    }
  });
}

export function triggerOrchestrationInPlay(orchestrationId, context = {}) {
  return requestOrchDebug('dt-play-orch-trigger', { orchestrationId, context });
}

export function emitOrchestrationEventInPlay(name, detail = null) {
  return requestOrchDebug('dt-play-orch-custom', { name, detail });
}

export function fetchOrchestrationLogs() {
  return requestOrchDebug('dt-play-orch-logs', {}, 5000);
}

// 初始状态也写 dataset，便于外部观测（E2E/状态栏）
publish();

// PlayOverlay 挂载 iframe 后注册，用于 postMessage 与 Stop 清理
export function registerPlayFrame(el) {
  frameEl = el;
  if (!el) return;
  clearInterval(pingTimer);
  pingTimer = setInterval(() => {
    if (postToFrame('dt-play-ping')) return;
    // iframe 尚未挂载完成时忽略
  }, 800);
}

// 首帧统计到达即视为运行中
function firstStatsWatch() {
  const t0 = performance.now();
  const timer = setInterval(() => {
    if (playState.stats?.ready) {
      clearInterval(timer);
      if (playState.status === 'starting') {
        playState.status = playState.stats.paused ? 'paused' : 'playing';
        publish();
        logConsole('event', `Play 运行中：${playState.sceneId}（动画 runs=${playState.stats.animationRuns}）`, {
          source: 'play',
        });
      }
    } else if (performance.now() - t0 > 20000) {
      clearInterval(timer);
      if (playState.status === 'starting') {
        setStatus('error');
        playState.error = 'Runtime 启动超时（20s 未收到就绪统计）';
        setMessage(playState.error, 'error', 6000);
        logConsole('error', playState.error, { source: 'play' });
      }
    }
  }, 250);
}

export async function startPlay() {
  if (playActive()) return false;
  validateNow();
  if (!state.validation.ok) {
    setMessage('当前场景存在校验错误，无法进入 Play（先看「校验」面板）', 'error', 5000);
    logConsole('error', 'Play 被拒绝：场景校验未通过', { source: 'play' });
    return false;
  }
  playState.stats = null;
  playState.error = '';
  playState.sceneId = state.scene?.id || '';
  playState.startedAt = Date.now();
  setStatus('starting');
  try {
    const res = await fetch('/api/play-draft', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(snapshot()),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    // 演示版草稿在浏览器 localStorage（odts-demo:scene:__play-draft.json），Runtime 用 demo-local: 读取
    const url = IS_DEMO
      ? `${viewerBaseUrl()}?demo=1&embed=1&scene=demo-local:${encodeURIComponent(DRAFT_FILE)}&t=${Date.now()}`
      : `${VIEWER_ORIGIN}/?demo=1&embed=1&scene=/scenes/${DRAFT_FILE}&t=${Date.now()}`;
    // PlayOverlay 依据 status !== 'stopped' 渲染 iframe；将 URL 交给组件
    playState.iframeUrl = url;
    logConsole('event', `Play 启动：${playState.sceneId} → Runtime 草稿 ${DRAFT_FILE}`, { source: 'play' });
    firstStatsWatch();
    return true;
  } catch (e) {
    playState.error = 'Play 启动失败：' + e.message;
    setStatus('error');
    setMessage(playState.error, 'error', 6000);
    logConsole('error', playState.error, { source: 'play' });
    return false;
  }
}

export function pausePlay() {
  if (playState.status !== 'playing') return false;
  if (!postToFrame('dt-play-pause')) return false;
  playState.status = 'paused';
  publish();
  logConsole('event', 'Play 已暂停（渲染循环停止，动画冻结）', { source: 'play' });
  return true;
}

export function resumePlay() {
  if (playState.status !== 'paused') return false;
  if (!postToFrame('dt-play-resume')) return false;
  playState.status = 'playing';
  publish();
  logConsole('event', 'Play 已继续', { source: 'play' });
  return true;
}

export function stopPlay() {
  const wasActive = playActive();
  stopTimers();
  frameEl = null;
  playState.status = 'stopped';
  playState.stats = null;
  playState.iframeUrl = '';
  playState.startedAt = 0;
  publish();
  // 删除临时草稿（不阻塞 UI）
  fetch('/api/play-draft', { method: 'DELETE' }).catch(() => { /* ignore */ });
  if (wasActive) {
    logConsole('event', 'Play 已停止，返回编辑态（编辑数据未变）', { source: 'play' });
    setMessage('已停止 Play，返回编辑态', 'info', 2200);
  }
  return wasActive;
}
