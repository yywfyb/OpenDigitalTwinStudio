// Studio V2 面板停靠系统（Unity 风格）的状态与操作：
// - 分隔条宽度（左栏 / 右栏 / 底栏高度）拖拽 + 记忆
// - 右侧页签可拖出成浮动窗口、拖回任意停靠区（右侧 / 左侧 / 底部）、同容器内重排
// - 布局持久化到 localStorage（key: odts-studio-dock-v2），载入时做净化（未知面板丢弃、缺失面板补回右侧）
// - 默认布局：右侧 278/432/240 + 全部页签在 right 顺序排列（与旧版 DOM/顺序完全一致）
import { reactive, computed, watch } from 'vue';

// 与 App.vue 的 TABS_UNIFIED 顺序一致（3D / 2D 子集保持相对顺序）
export const DOCK_PANELS = [
  'node', 'component', 'canvas2d', 'env', 'materials', 'fx', 'animation', 'aux3d',
  'bindings', 'events', 'orchestration', 'twins', 'validation', 'json',
  'governance', 'analysis', 'simulation', 'release',
];
export const DOCK_DEFAULTS = Object.freeze({ leftW: 278, rightW: 432, consoleH: 240 });
export const DOCK_LIMITS = Object.freeze({
  leftW: [190, 560],
  rightW: [300, 760],
  consoleH: [96, 640],
  centerMin: 320,
  floatMinW: 280,
  floatMinH: 180,
});
const STORAGE_KEY = 'odts-studio-dock-v2';
const DOCKS = ['right', 'left', 'bottom'];
const Z_BASE = 100;

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function defaultState() {
  return {
    leftW: DOCK_DEFAULTS.leftW,
    rightW: DOCK_DEFAULTS.rightW,
    consoleH: DOCK_DEFAULTS.consoleH,
    right: [...DOCK_PANELS],
    left: [],
    bottom: [],
    rightActive: 'node',
    bottomActive: 'console',
    floating: [],
    zTop: Z_BASE,
  };
}

export const dockState = reactive(defaultState());

// ======== 持久化 ========
function normalize(raw) {
  const d = defaultState();
  if (!raw || typeof raw !== 'object') return d;
  const num = (v, fallback, [lo, hi]) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(clamp(n, lo, hi)) : fallback;
  };
  d.leftW = num(raw.leftW, d.leftW, DOCK_LIMITS.leftW);
  d.rightW = num(raw.rightW, d.rightW, DOCK_LIMITS.rightW);
  d.consoleH = num(raw.consoleH, d.consoleH, DOCK_LIMITS.consoleH);
  const valid = new Set(DOCK_PANELS);
  const seen = new Set();
  const take = (list) => {
    const out = [];
    if (!Array.isArray(list)) return out;
    for (const id of list) {
      if (!valid.has(id) || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
    return out;
  };
  d.right = take(raw.right);
  d.left = take(raw.left);
  d.bottom = take(raw.bottom);
  if (Array.isArray(raw.floating)) {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1600;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
    for (const w of raw.floating) {
      if (!w || !valid.has(w.panel) || seen.has(w.panel)) continue;
      seen.add(w.panel);
      const width = num(w.w, 420, [DOCK_LIMITS.floatMinW, 1600]);
      const height = num(w.h, 420, [DOCK_LIMITS.floatMinH, 1200]);
      d.floating.push({
        panel: w.panel,
        x: num(w.x, 0, [0, Math.max(0, vw - 80)]),
        y: num(w.y, 0, [0, Math.max(0, vh - 40)]),
        w: width,
        h: height,
        z: Z_BASE + 1 + d.floating.length,
      });
    }
  }
  // 面板集合新增（或旧存档损坏）时，缺失面板按默认顺序补回右侧末尾
  for (const id of DOCK_PANELS) {
    if (!seen.has(id)) { seen.add(id); d.right.push(id); }
  }
  d.rightActive = (typeof raw.rightActive === 'string' && valid.has(raw.rightActive)) ? raw.rightActive : (d.right[0] || 'node');
  d.bottomActive = (typeof raw.bottomActive === 'string'
    && (raw.bottomActive === 'console' || (valid.has(raw.bottomActive) && d.bottom.includes(raw.bottomActive))))
    ? raw.bottomActive : 'console';
  d.zTop = Z_BASE + d.floating.length;
  return d;
}

function loadSaved() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function save() {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      v: 2,
      leftW: dockState.leftW,
      rightW: dockState.rightW,
      consoleH: dockState.consoleH,
      right: [...dockState.right],
      left: [...dockState.left],
      bottom: [...dockState.bottom],
      rightActive: dockState.rightActive,
      bottomActive: dockState.bottomActive,
      floating: dockState.floating.map(({ panel, x, y, w, h }) => ({ panel, x, y, w, h })),
    }));
  } catch { /* localStorage 不可用（隐私模式等）时仅内存态生效 */ }
}

Object.assign(dockState, normalize(loadSaved()));

let saveTimer = 0;
watch(dockState, () => {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 150);
}, { deep: true });

// ======== 停靠操作 ========
export function locatePanel(id) {
  for (const dock of DOCKS) {
    const index = dockState[dock].indexOf(id);
    if (index >= 0) return { where: dock, index };
  }
  const fi = dockState.floating.findIndex((w) => w.panel === id);
  if (fi >= 0) return { where: 'float', index: fi };
  return null;
}

function removePanel(id) {
  for (const dock of DOCKS) {
    const i = dockState[dock].indexOf(id);
    if (i >= 0) dockState[dock].splice(i, 1);
  }
  const fi = dockState.floating.findIndex((w) => w.panel === id);
  if (fi >= 0) dockState.floating.splice(fi, 1);
  if (dockState.rightActive === id) dockState.rightActive = dockState.right[0] || null;
  if (dockState.bottomActive === id) dockState.bottomActive = 'console';
}

// 把面板停靠到 right / left / bottom；index 为插入位置（-1 或越界 → 追加到末尾）
export function dockPanelTo(id, dock, index = -1) {
  if (!DOCK_PANELS.includes(id) || !DOCKS.includes(dock)) return false;
  const prev = locatePanel(id);
  if (!prev) return false;
  removePanel(id);
  let target = (Number.isInteger(index) && index >= 0) ? index : dockState[dock].length;
  // 同容器内向后移动：移除原项后索引左移一位
  if (prev.where === dock && prev.index < target) target -= 1;
  target = clamp(target, 0, dockState[dock].length);
  dockState[dock].splice(target, 0, id);
  if (dock === 'right') dockState.rightActive = id;
  if (dock === 'bottom') dockState.bottomActive = id;
  return true;
}

export function bringFloatToFront(id) {
  const w = dockState.floating.find((f) => f.panel === id);
  if (!w) return;
  if (dockState.zTop < Z_BASE + 1) dockState.zTop = Z_BASE + 1;
  dockState.zTop += 1;
  w.z = dockState.zTop;
}

// 把面板拖出成浮动窗口（x/y 为松手时的视口坐标，窗口左上角略偏移到指针左上方）
export function floatPanel(id, x, y) {
  if (!DOCK_PANELS.includes(id)) return null;
  const had = locatePanel(id);
  if (!had) return null;
  const wasFloat = had.where === 'float' ? dockState.floating[had.index] : null;
  removePanel(id);
  if (wasFloat) {
    // 已是浮动窗：仅聚焦（保留原位置与尺寸）
    dockState.floating.push(wasFloat);
    bringFloatToFront(id);
    return wasFloat;
  }
  const vw = (typeof window !== 'undefined' ? window.innerWidth : 1600);
  const vh = (typeof window !== 'undefined' ? window.innerHeight : 900);
  const w = Math.round(clamp(vw * 0.3, DOCK_LIMITS.floatMinW, 460));
  const h = Math.round(clamp(vh * 0.52, DOCK_LIMITS.floatMinH, 520));
  const win = {
    panel: id,
    x: Math.round(clamp(x - 70, 0, Math.max(0, vw - w))),
    y: Math.round(clamp(y - 16, 0, Math.max(0, vh - h))),
    w,
    h,
    z: 0,
  };
  dockState.floating.push(win);
  bringFloatToFront(id);
  return win;
}

export function moveFloat(id, x, y) {
  const w = dockState.floating.find((f) => f.panel === id);
  if (!w) return;
  const vw = (typeof window !== 'undefined' ? window.innerWidth : 1600);
  const vh = (typeof window !== 'undefined' ? window.innerHeight : 900);
  // 允许拖到视口边缘外一点，但不允许标题栏完全拖出导致无法找回
  w.x = Math.round(clamp(x, -w.w + 120, Math.max(0, vw - 120)));
  w.y = Math.round(clamp(y, 0, Math.max(0, vh - 36)));
}

export function resizeFloat(id, w, h, x, y) {
  const f = dockState.floating.find((t) => t.panel === id);
  if (!f) return;
  const vw = (typeof window !== 'undefined' ? window.innerWidth : 1600);
  const vh = (typeof window !== 'undefined' ? window.innerHeight : 900);
  f.w = Math.round(clamp(w, DOCK_LIMITS.floatMinW, Math.max(DOCK_LIMITS.floatMinW, vw - 16)));
  f.h = Math.round(clamp(h, DOCK_LIMITS.floatMinH, Math.max(DOCK_LIMITS.floatMinH, vh - 16)));
  if (Number.isFinite(x)) f.x = Math.round(clamp(x, 0, Math.max(0, vw - 120)));
  if (Number.isFinite(y)) f.y = Math.round(clamp(y, 0, Math.max(0, vh - 36)));
}

export function resetDockLayout() {
  const d = defaultState();
  dockState.leftW = d.leftW;
  dockState.rightW = d.rightW;
  dockState.consoleH = d.consoleH;
  dockState.right = d.right;
  dockState.left = d.left;
  dockState.bottom = d.bottom;
  dockState.rightActive = d.rightActive;
  dockState.bottomActive = d.bottomActive;
  dockState.floating = [];
  dockState.zTop = Z_BASE;
}

export const isDockCustom = computed(() => {
  const d = defaultState();
  return dockState.leftW !== d.leftW
    || dockState.rightW !== d.rightW
    || dockState.consoleH !== d.consoleH
    || dockState.left.length > 0
    || dockState.bottom.length > 0
    || dockState.floating.length > 0
    || dockState.right.join(',') !== d.right.join(',');
});

// ======== 拖拽落点命中（DOM 几何，不依赖 elementFromPoint） ========
function overlap(a, b) {
  return !(b.right < a.left || b.left > a.right || b.bottom < a.top || b.top > a.bottom);
}

// 返回 { type:'dock', dock, index, lineX, top, bottom } 或 { type:'float', x, y }
// index=-1 表示追加到该容器末尾（没有页签条或落在容器空白区）
export function hitTestDock(x, y) {
  if (typeof document === 'undefined') return { type: 'float', x, y };
  const pt = { left: x, top: y, right: x, bottom: y };
  for (const strip of document.querySelectorAll('[data-dock-tabs]')) {
    const r = strip.getBoundingClientRect();
    if (!overlap(pt, r)) continue;
    const dock = strip.dataset.dockTabs;
    const tabs = Array.from(strip.querySelectorAll('[data-dock-panel]'));
    let index = tabs.length;
    let lineX = tabs.length ? tabs[tabs.length - 1].getBoundingClientRect().right : r.right - 2;
    for (let i = 0; i < tabs.length; i += 1) {
      const b = tabs[i].getBoundingClientRect();
      if (x < b.left + b.width / 2) { index = i; lineX = b.left; break; }
    }
    return { type: 'dock', dock, index, lineX, top: r.top + 2, bottom: r.bottom - 2 };
  }
  const zones = [['left', '.left-panel'], ['right', '.right-panel'], ['bottom', '.dock-bottom']];
  for (const [dock, selector] of zones) {
    const el = document.querySelector(selector);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    if (!overlap(pt, r)) continue;
    const strip = el.querySelector(`[data-dock-tabs="${dock}"]`);
    const sr = strip ? strip.getBoundingClientRect() : null;
    return {
      type: 'dock',
      dock,
      index: -1,
      lineX: sr ? sr.right - 2 : r.right - 2,
      top: sr ? sr.top + 2 : r.top,
      bottom: sr ? sr.bottom - 2 : r.top + 30,
    };
  }
  return { type: 'float', x, y };
}
