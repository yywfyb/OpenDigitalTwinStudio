<script setup>
// 2D 自由画布编辑器：moveable（拖拽/缩放/旋转）+ selecto（框选/多选）。
// 设计坐标系 = ui.canvas 的 1920×1080 像素；页面用 CSS transform 等比缩放适配视口。
// 组件渲染复用 Runtime 的 createComponentView / UiDataStore，所见即所得。
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Moveable from 'moveable';
import Selecto from 'selecto';
import {
  state,
  findComponent,
  selectedComponents,
  selectComponent,
  selectComponents,
  addComponent,
  syncComponentGeometry,
  removeComponents,
} from '../editor/store.js';
import {
  createComponentView,
  getCanvasConfig,
  hexToRgba,
  UiDataStore,
} from '@viewer/src/runtime/ui2d.js';
import { demoEntities } from '@viewer/src/runtime/demo.js';
import { instantiatePrefab, prefabById, PREFAB_MIME } from '../editor/prefabStore.js';

const viewportEl = ref(null);
const pageEl = ref(null);
const scale = ref(0.5);
const dragOver = ref(false);

const canvasCfg = computed(() => getCanvasConfig(state.scene));
const componentCount = computed(() => (state.scene?.ui?.components || []).length);
const selectedCount = computed(() => state.selectedComponentIds.length);
const scalePct = computed(() => Math.round(scale.value * 100));

const pageStyle = computed(() => {
  const c = canvasCfg.value;
  const bg = c.background ? hexToRgba(c.background, c.backgroundAlpha) : 'transparent';
  return {
    width: `${c.width}px`,
    height: `${c.height}px`,
    background: c.mode === 'screen' && !c.background ? '#05080f' : bg,
  };
});

// ======== 运行时状态 ========
let moveable = null;
let selecto = null;
let store = null;
let ro = null;
let timer = 0;
let simT = 0;
let downPt = null;
const items = new Map(); // id -> { wrap, view, type, styleSig }
const startGeo = new Map();
const pendingGeo = new Map();
let gestureActive = false;
let gestureEndAt = 0;

function findCompByEl(el) {
  const id = el?.dataset?.compId;
  return id ? findComponent(id) : null;
}

function clearItems() {
  for (const rec of items.values()) {
    try { rec.view.destroy(); } catch { /* ignore */ }
    rec.wrap.remove();
  }
  items.clear();
}

function ensureItem(comp) {
  let rec = items.get(comp.id);
  const styleSig = JSON.stringify(comp.style || {});
  if (rec && (rec.type !== comp.type || rec.styleSig !== styleSig)) {
    try { rec.view.destroy(); } catch { /* ignore */ }
    rec.view = createComponentView(comp);
    rec.wrap.appendChild(rec.view.el);
    rec.type = comp.type;
    rec.styleSig = styleSig;
  }
  if (!rec) {
    const wrap = document.createElement('div');
    wrap.className = 'canvas2d-item';
    wrap.dataset.compId = comp.id;
    pageEl.value.appendChild(wrap);
    const view = createComponentView(comp);
    wrap.appendChild(view.el);
    rec = { wrap, view, type: comp.type, styleSig };
    items.set(comp.id, rec);
  }
  return rec;
}

function positionItem(rec, comp) {
  Object.assign(rec.wrap.style, {
    position: 'absolute',
    left: `${comp.x || 0}px`,
    top: `${comp.y || 0}px`,
    width: `${comp.w || 100}px`,
    height: `${comp.h || 100}px`,
    transform: comp.rotation ? `rotate(${comp.rotation}deg)` : '',
    transformOrigin: 'center center',
    zIndex: String(comp.zIndex ?? 1),
    display: comp.visible === false ? 'none' : 'block',
  });
  rec.wrap.classList.toggle('is-locked', !!comp.locked);
}

function refreshAll() {
  if (!store) return;
  for (const [id, rec] of items) {
    const comp = findComponent(id);
    if (!comp) continue;
    try {
      rec.view.update(store.entriesFor(comp));
    } catch (e) {
      console.warn('[studio-2d] 组件更新失败:', id, e);
    }
  }
}

function resizeAll() {
  for (const rec of items.values()) {
    try { rec.view.resize(); } catch { /* ignore */ }
  }
}

function syncSelection() {
  const set = new Set(state.selectedComponentIds);
  for (const [id, rec] of items) rec.wrap.classList.toggle('is-selected', set.has(id));
  updateTargets();
}

function updateTargets() {
  if (!moveable) return;
  const sel = selectedComponents();
  const usable = sel.length > 0 && sel.every((c) => c.visible !== false && !c.locked);
  const els = usable ? sel.map((c) => items.get(c.id)?.wrap).filter(Boolean) : [];
  moveable.target = els;
  moveable.draggable = els.length > 0;
  moveable.resizable = els.length === 1;
  moveable.rotatable = els.length === 1;
  moveable.updateTarget();
}

function syncAll() {
  if (!pageEl.value || !state.scene) return;
  const comps = state.scene.ui?.components || [];
  const alive = new Set(comps.map((c) => c.id));
  for (const [id, rec] of [...items]) {
    if (!alive.has(id)) {
      try { rec.view.destroy(); } catch { /* ignore */ }
      rec.wrap.remove();
      items.delete(id);
    }
  }
  for (const comp of comps) {
    const rec = ensureItem(comp);
    positionItem(rec, comp);
    try { rec.view.update(store ? store.entriesFor(comp) : []); } catch { /* ignore */ }
    try { rec.view.resize(); } catch { /* ignore */ }
  }
  const c = canvasCfg.value;
  pageEl.value.style.width = `${c.width}px`;
  pageEl.value.style.height = `${c.height}px`;
  syncSelection();
  requestAnimationFrame(() => moveable?.updateRect());
}

// ======== 缩放适配 ========
function layout() {
  const vp = viewportEl.value;
  const page = pageEl.value;
  if (!vp || !page) return;
  const c = canvasCfg.value;
  const availW = Math.max(60, vp.clientWidth - 64);
  const availH = Math.max(60, vp.clientHeight - 64);
  const next = Math.min(availW / c.width, availH / c.height, 1);
  scale.value = Math.max(0.05, Number(next.toFixed(4)));
  page.style.transform = `translate(-50%, -50%) scale(${scale.value})`;
  requestAnimationFrame(() => moveable?.updateRect());
  resizeAll();
}

// ======== 拖拽 / 缩放 / 旋转（moveable） ========
function recordStart(targets) {
  startGeo.clear();
  pendingGeo.clear();
  for (const el of targets) {
    const comp = findCompByEl(el);
    if (!comp) continue;
    startGeo.set(comp.id, {
      x: comp.x || 0,
      y: comp.y || 0,
      w: comp.w || 100,
      h: comp.h || 100,
      rotation: comp.rotation || 0,
    });
  }
}

function applyDrag(rawEl, translate) {
  const el = Array.isArray(rawEl) ? rawEl[0] : rawEl;
  const comp = findCompByEl(el);
  const start = comp && startGeo.get(comp.id);
  if (!comp || !start || !translate) return;
  // moveable 的 beforeTranslate 已折算到设计坐标系（考虑页面缩放与旋转），直接累加即可。
  const x = start.x + translate[0];
  const y = start.y + translate[1];
  pendingGeo.set(comp.id, { ...(pendingGeo.get(comp.id) || start), x, y });
  const rec = items.get(comp.id);
  if (rec) {
    rec.wrap.style.left = `${x}px`;
    rec.wrap.style.top = `${y}px`;
  }
}

function applyResize(e) {
  const comp = findCompByEl(e.target);
  const start = comp && startGeo.get(comp.id);
  if (!comp || !start) return;
  const w = Math.max(8, Number(e.width));
  const h = Math.max(8, Number(e.height));
  const t = e.drag?.beforeTranslate || [0, 0];
  const x = start.x + t[0];
  const y = start.y + t[1];
  pendingGeo.set(comp.id, { x, y, w, h });
  const rec = items.get(comp.id);
  if (rec) {
    rec.wrap.style.left = `${x}px`;
    rec.wrap.style.top = `${y}px`;
    rec.wrap.style.width = `${w}px`;
    rec.wrap.style.height = `${h}px`;
  }
}

function applyRotate(e) {
  const comp = findCompByEl(e.target);
  if (!comp) return;
  const rotation = Math.round((Number(e.rotate) || 0) * 10) / 10;
  pendingGeo.set(comp.id, { ...(pendingGeo.get(comp.id) || {}), rotation });
  const rec = items.get(comp.id);
  if (rec) rec.wrap.style.transform = rotation ? `rotate(${rotation}deg)` : '';
}

function commitPending() {
  if (pendingGeo.size) {
    for (const [id, geo] of pendingGeo) syncComponentGeometry(id, geo);
    pendingGeo.clear();
  }
  startGeo.clear();
  gestureActive = false;
  gestureEndAt = performance.now();
  requestAnimationFrame(() => {
    moveable?.updateRect();
    resizeAll();
  });
}

function wireMoveable() {
  moveable = new Moveable(viewportEl.value, {
    container: viewportEl.value,
    target: [],
    draggable: true,
    resizable: true,
    rotatable: true,
    origin: false,
    keepRatio: false,
    throttleDrag: 0,
    throttleResize: 0,
    throttleRotate: 0,
  });
  const markStart = () => { gestureActive = true; };
  moveable.on('dragStart', (e) => { markStart(); recordStart([e.target]); });
  moveable.on('drag', (e) => applyDrag(e.target, e.beforeTranslate));
  moveable.on('dragEnd', commitPending);
  moveable.on('dragGroupStart', (e) => { markStart(); recordStart(e.targets || []); });
  moveable.on('dragGroup', (e) => (e.events || []).forEach((ev) => applyDrag(ev.target, ev.beforeTranslate)));
  moveable.on('dragGroupEnd', commitPending);
  moveable.on('resizeStart', (e) => { markStart(); recordStart([e.target]); });
  moveable.on('resize', applyResize);
  moveable.on('resizeEnd', commitPending);
  moveable.on('rotateStart', (e) => { markStart(); recordStart([e.target]); });
  moveable.on('rotate', applyRotate);
  moveable.on('rotateEnd', commitPending);
}

// ======== 框选（selecto） ========
function wireSelecto() {
  selecto = new Selecto({
    container: viewportEl.value,
    selectableTargets: ['.canvas2d-item'],
    selectByClick: false,
    selectFromInside: false,
    toggleContinueSelect: false,
    hitRate: 0,
    ratio: 0,
  });
  selecto.on('selectEnd', (e) => {
    if (e.isClick) return;
    // moveable 拖拽/缩放/旋转手势期间及刚结束的一小段时间内，忽略 selecto 的框选结果
    // （否则从控制框内开始拖拽会被 selecto 当成框选，破坏当前选择集）。
    if (gestureActive || performance.now() - gestureEndAt < 300) return;
    const ids = (e.selected || [])
      .map((el) => el.dataset.compId)
      .filter((id) => {
        const c = findComponent(id);
        return c && c.visible !== false;
      });
    if (!ids.length) return;
    const additive = !!(e.inputEvent && (e.inputEvent.shiftKey || e.inputEvent.ctrlKey || e.inputEvent.metaKey));
    selectComponents(additive ? [...state.selectedComponentIds, ...ids] : ids);
  });
}

// ======== 视口交互 ========
function onPointerDown(e) {
  downPt = { x: e.clientX, y: e.clientY };
}

function onViewportClick(e) {
  if (e.target.closest('.moveable-control-box')) return;
  if (downPt) {
    const moved = Math.hypot(e.clientX - downPt.x, e.clientY - downPt.y);
    downPt = null;
    if (moved > 5) return;
  }
  const itemEl = e.target.closest('.canvas2d-item');
  if (itemEl) {
    selectComponent(itemEl.dataset.compId, {
      additive: e.shiftKey || e.ctrlKey || e.metaKey,
    });
  } else {
    selectComponent(null);
  }
}

async function onDrop(e) {
  dragOver.value = false;
  const prefabId = e.dataTransfer?.getData(PREFAB_MIME);
  if (prefabId && pageEl.value) {
    const item = prefabById(prefabId);
    if (item?.kind !== 'ui') return;
    const rect = pageEl.value.getBoundingClientRect();
    const x = (e.clientX - rect.left) / scale.value;
    const y = (e.clientY - rect.top) / scale.value;
    await instantiatePrefab(prefabId, { canvasPos: { x, y } });
    return;
  }
  const type = e.dataTransfer?.getData('application/x-dt-component');
  if (!type || !pageEl.value) return;
  const rect = pageEl.value.getBoundingClientRect();
  const x = (e.clientX - rect.left) / scale.value;
  const y = (e.clientY - rect.top) / scale.value;
  addComponent(type, { x, y });
}

function onKeydown(e) {
  const tag = (e.target?.tagName || '').toLowerCase();
  if (['input', 'textarea', 'select'].includes(tag) || e.target?.isContentEditable) return;
  if ((e.key === 'Delete' || e.key === 'Backspace') && state.selectedComponentIds.length) {
    e.preventDefault();
    removeComponents();
  } else if (e.key === 'Escape') {
    if (state.selectedComponentIds.length) selectComponent(null);
  }
}

// ======== 预览数据（与 Runtime ?demo=1 相同） ========
function seedStore() {
  store = new UiDataStore(state.scene || {});
  simT = 0;
  const now = Date.now();
  for (let i = 0; i < 30; i++) {
    simT += 1;
    const entities = demoEntities(simT);
    for (const [entity, values] of Object.entries(entities)) {
      store.push(entity, values, now - (29 - i) * 1000);
    }
  }
  refreshAll();
}

function tick() {
  if (!store) return;
  simT += 1;
  const entities = demoEntities(simT);
  for (const [entity, values] of Object.entries(entities)) store.push(entity, values);
  refreshAll();
}

// ======== 生命周期 ========
let stopWatchers = [];

onMounted(() => {
  wireMoveable();
  wireSelecto();
  seedStore();
  syncAll();
  layout();

  viewportEl.value.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('keydown', onKeydown);
  ro = new ResizeObserver(() => layout());
  ro.observe(viewportEl.value);
  timer = setInterval(tick, 1000);

  stopWatchers.push(watch(() => state.scene, () => {
    clearItems();
    seedStore();
    syncAll();
    nextTick(layout);
  }));
  stopWatchers.push(watch(() => state.scene?.ui, () => syncAll(), { deep: true }));
  stopWatchers.push(watch(() => state.selectedComponentIds, () => syncSelection(), { deep: true }));
  stopWatchers.push(watch(canvasCfg, () => {
    syncAll();
    nextTick(layout);
  }, { deep: true }));
});

onBeforeUnmount(() => {
  stopWatchers.forEach((stop) => stop());
  stopWatchers = [];
  clearInterval(timer);
  ro?.disconnect();
  ro = null;
  window.removeEventListener('keydown', onKeydown);
  viewportEl.value?.removeEventListener('pointerdown', onPointerDown);
  try { selecto?.destroy(); } catch { /* ignore */ }
  try { moveable?.destroy(); } catch { /* ignore */ }
  selecto = null;
  moveable = null;
  clearItems();
  store = null;
});
</script>

<template>
  <div class="canvas2d-shell">
    <div class="canvas2d-toolbar">
      <span class="mono">{{ canvasCfg.width }} × {{ canvasCfg.height }}</span>
      <span class="mode-tag" :class="canvasCfg.mode">{{ canvasCfg.mode === 'screen' ? '纯 2D 大屏' : '3D Overlay' }}</span>
      <span class="dim">{{ scalePct }}%</span>
      <span class="dim">组件 {{ componentCount }}</span>
      <span class="dim" v-if="selectedCount">已选 {{ selectedCount }}</span>
      <span class="grow"></span>
      <span class="hint">拖拽移动 · 角点缩放 · 顶部圆点旋转 · 空白处框选 · Shift 多选</span>
    </div>
    <div
      ref="viewportEl"
      class="canvas2d-viewport"
      :class="{ 'is-dragover': dragOver }"
      @dragover.prevent="dragOver = true"
      @dragleave="dragOver = false"
      @drop.prevent="onDrop"
      @click="onViewportClick"
    >
      <div ref="pageEl" class="canvas2d-page" :data-mode="canvasCfg.mode" :style="pageStyle"></div>
      <div v-if="componentCount === 0" class="canvas2d-empty">
        从左侧「组件库」拖入组件，或点击组件卡片快速添加
      </div>
    </div>
  </div>
</template>
