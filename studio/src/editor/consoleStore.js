// P4-M3：Studio Console 中央日志（错误/警告/信息/事件/命令），供底部 Console 面板与无头验证消费。
// 捕获浏览器 console.error/warn、window error/unhandledrejection；Studio 操作/撤销命令经 logConsole 写入。
import { reactive, watch } from 'vue';

const MAX_ENTRIES = 500;
let nextId = 1;
let installed = false;

export const consoleState = reactive({
  entries: [],
  open: true,
  filter: 'all',
  search: '',
});

export function logConsole(level, text, meta = {}) {
  const entry = {
    id: nextId++,
    ts: Date.now(),
    level: ['error', 'warn', 'info', 'event', 'cmd'].includes(level) ? level : 'info',
    text: String(text ?? '').slice(0, 2000),
    nodeId: meta.nodeId || '',
    componentId: meta.componentId || '',
    source: meta.source || 'studio',
  };
  consoleState.entries.push(entry);
  if (consoleState.entries.length > MAX_ENTRIES) {
    consoleState.entries.splice(0, consoleState.entries.length - MAX_ENTRIES);
  }
  // 错误角标同步到 body，供无头验证/外部监控读取
  publishConsoleStats();
  return entry;
}

export function clearConsole() {
  consoleState.entries.splice(0, consoleState.entries.length);
  publishConsoleStats();
}

export function consoleCounts() {
  let error = 0;
  let warn = 0;
  for (const e of consoleState.entries) {
    if (e.level === 'error') error++;
    else if (e.level === 'warn') warn++;
  }
  return { total: consoleState.entries.length, error, warn };
}

export function filteredEntries() {
  const q = consoleState.search.trim().toLowerCase();
  return consoleState.entries.filter((e) => {
    if (consoleState.filter !== 'all' && e.level !== consoleState.filter) return false;
    if (q && !e.text.toLowerCase().includes(q)) return false;
    return true;
  });
}

export function publishConsoleStats() {
  if (typeof document === 'undefined' || !document.body) return;
  const c = consoleCounts();
  const b = document.body.dataset;
  b.consoleTotal = String(c.total);
  b.consoleErrors = String(c.error);
  b.consoleWarns = String(c.warn);
  b.consoleOpen = consoleState.open ? '1' : '0';
}

// 补丁只安装一次；保留原始 console 行为
export function installConsoleCapture() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  const origError = console.error.bind(console);
  const origWarn = console.warn.bind(console);
  const fmt = (args) => args.map((a) => {
    if (a instanceof Error) return a.message;
    if (typeof a === 'string') return a;
    try { return JSON.stringify(a); } catch { return String(a); }
  }).join(' ');
  console.error = (...args) => { logConsole('error', fmt(args), { source: 'console' }); origError(...args); };
  console.warn = (...args) => { logConsole('warn', fmt(args), { source: 'console' }); origWarn(...args); };
  window.addEventListener('error', (e) => {
    logConsole('error', e.message || String(e.error || 'window error'), { source: 'window' });
  });
  window.addEventListener('unhandledrejection', (e) => {
    const reason = e.reason && e.reason.message ? e.reason.message : String(e.reason ?? 'unhandledrejection');
    logConsole('error', reason, { source: 'promise' });
  });
  watch(() => consoleState.open, publishConsoleStats);
  publishConsoleStats();
}
