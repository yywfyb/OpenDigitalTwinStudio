<script setup>
// 同屏编辑（P2.6-M1）：在 3D 视口之上渲染 Runtime 的 2D overlay。
// - 坐标缩放完全复用 Runtime UiLayer 的 contain/cover + translate(-50%,-50%) scale(s)
// - 空白区域 pointer-events: none，点击穿透到 Babylon 画布；仅组件本身接收指针
// - 选中 2D 组件后使用 moveable 拖拽/缩放/旋转，几何写回同一份 scene.json
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Moveable from 'moveable';
import {
  state,
  findComponent,
  selectedComponents,
  selectComponent,
  selectComponents,
  addComponent,
  addAssetComponent,
  set2dLayerVisible,
  syncComponentGeometry,
  removeComponents,
  toggleComponentLock,
} from '../editor/store.js';
import {
  createComponentView,
  getCanvasConfig,
  hexToRgba,
  UiDataStore,
} from '@viewer/src/runtime/ui2d.js';
import { demoEntities } from '@viewer/src/runtime/demo.js';
import { findAsset } from '../editor/assetCatalog.js';
import { assetState, ensureAssetsLoaded } from '../editor/assetStore.js';

const rootEl = ref(null);
const pageEl = ref(null);
const scale = ref(0.5);

const canvasCfg = computed(() => getCanvasConfig(state.scene));
const components = computed(() => state.scene?.ui?.components || []);
const selectedCount = computed(() => state.selectedComponentIds.length);

const pageStyle = computed(() => {
  const c = canvasCfg.value;
  const bg = c.background ? hexToRgba(c.background, c.backgroundAlpha) : 'transparent';
  return {
    width: `${c.width}px`,
    height: `${c.height}px`,
    background: c.mode === 'screen' && !c.background ? '#05080f' : bg,
  };
});

let moveable = null;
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
    wrap.className = 'scene-overlay-item';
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
    try { rec.view.update(store.entriesFor(comp)); } catch (e) {
      console.warn('[studio-overlay] 组件更新失败:', id, e);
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
  const sel = state.show2dLayer ? selectedComponents() : [];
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

function layout() {
  const root = rootEl.value;
  const page = pageEl.value;
  if (!root || !page) return;
  const c = canvasCfg.value;
  const rect = root.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const sx = rect.width / c.width;
  const sy = rect.height / c.height;
  const next = c.fit === 'cover' ? Math.max(sx, sy) : Math.min(sx, sy);
  scale.value = Math.max(0.01, Number(next.toFixed(4)));
  page.style.transform = `translate(-50%, -50%) scale(${scale.value})`;
  requestAnimationFrame(() => moveable?.updateRect());
  resizeAll();
}

// ======== moveable：单组件/组拖拽，单选缩放旋转 ========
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
  moveable = new Moveable(rootEl.value, {
    container: rootEl.value,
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

// ======== 指针交互 ========
function onPointerDown(e) {
  downPt = { x: e.clientX, y: e.clientY };
}

function onRootClick(e) {
  if (e.target.closest('.moveable-control-box')) return;
  if (downPt) {
    const moved = Math.hypot(e.clientX - downPt.x, e.clientY - downPt.y);
    downPt = null;
    if (moved > 5) return;
  }
  const itemEl = e.target.closest('.scene-overlay-item');
  if (!itemEl) return;
  selectComponent(itemEl.dataset.compId, {
    additive: e.shiftKey || e.ctrlKey || e.metaKey,
  });
}

function onDblClick(e) {
  const itemEl = e.target.closest('.scene-overlay-item');
  if (!itemEl) return;
  toggleComponentLock(itemEl.dataset.compId);
}

function onKeydown(e) {
  const tag = (e.target?.tagName || '').toLowerCase();
  if (['input', 'textarea', 'select'].includes(tag) || e.target?.isContentEditable) return;
  if ((e.key === 'Delete' || e.key === 'Backspace') && state.selectedComponentIds.length) {
    e.preventDefault();
    removeComponents();
  } else if (e.key === 'Escape') {
    // 只有确实选中 2D 组件时才清空选中：避免视口「特效定位」按 Esc 取消时被这里抢去切到画布页签
    if (state.selectedComponentIds.length) selectComponent(null);
  }
}

// ======== 资源拖入（由 App 的 canvas-shell 调用） ========
function clientToCanvas(clientX, clientY) {
  const page = pageEl.value;
  if (!page) return null;
  const rect = page.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  return {
    x: (clientX - rect.left) / scale.value,
    y: (clientY - rect.top) / scale.value,
  };
}

async function handleDrop(e) {
  const assetId = e.dataTransfer?.getData('application/x-dt-asset') || '';
  const type = e.dataTransfer?.getData('application/x-dt-component') || '';
  if (!assetId && !type) return;
  const pos = clientToCanvas(e.clientX, e.clientY);
  if (!pos) return;
  if (!state.show2dLayer) set2dLayerVisible(true);
  if (assetId) {
    await ensureAssetsLoaded();
    const asset = findAsset(assetId, assetState.uploads);
    if (asset) addAssetComponent(asset, pos);
    return;
  }
  addComponent(type, pos);
}

function handleDragOver(e) {
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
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

let stopWatchers = [];

onMounted(() => {
  wireMoveable();
  seedStore();
  syncAll();
  layout();
  rootEl.value?.addEventListener('pointerdown', onPointerDown, true);
  window.addEventListener('keydown', onKeydown);
  ro = new ResizeObserver(() => layout());
  ro.observe(rootEl.value);
  timer = setInterval(tick, 1000);

  stopWatchers.push(watch(() => state.scene, () => {
    clearItems();
    seedStore();
    syncAll();
    nextTick(layout);
  }));
  stopWatchers.push(watch(() => state.scene?.ui, () => syncAll(), { deep: true }));
  stopWatchers.push(watch(() => state.selectedComponentIds, () => syncSelection(), { deep: true }));
  stopWatchers.push(watch(() => state.show2dLayer, () => syncSelection()));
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
  rootEl.value?.removeEventListener('pointerdown', onPointerDown, true);
  try { moveable?.destroy(); } catch { /* ignore */ }
  moveable = null;
  clearItems();
  store = null;
});

defineExpose({ handleDrop, handleDragOver, layout, clientToCanvas });
</script>

<template>
  <div
    ref="rootEl"
    class="scene-overlay"
    :class="{ 'is-hidden': !state.show2dLayer }"
    data-testid="scene-overlay"
    @click="onRootClick"
    @dblclick="onDblClick"
  >
    <div ref="pageEl" class="scene-overlay-page" :data-mode="canvasCfg.mode" :style="pageStyle"></div>
    <div v-if="state.show2dLayer && !components.length" class="scene-overlay-empty">
      2D 层为空 · 从左侧「资源库」拖入组件或工业图标
    </div>
    <div v-if="state.show2dLayer && selectedCount" class="scene-overlay-badge">
      2D 已选 {{ selectedCount }} · 拖拽移动 / 角点缩放 / 圆点旋转 / 双击锁定
    </div>
  </div>
</template>

<style scoped>
.scene-overlay {
  position: absolute;
  inset: 0;
  z-index: 1;
  overflow: hidden;
  pointer-events: none;
  opacity: 1;
  transition: opacity .15s ease;
}
.scene-overlay.is-hidden { opacity: 0; }
.scene-overlay.is-hidden .scene-overlay-item { pointer-events: none !important; }
.scene-overlay-page {
  position: absolute;
  left: 50%;
  top: 50%;
  transform-origin: center center;
  transform: translate(-50%, -50%) scale(.5);
  pointer-events: none;
  outline: 1px dashed rgba(88, 166, 255, .16);
  outline-offset: 0;
}
.scene-overlay-page[data-mode="screen"] { outline-color: rgba(74, 222, 128, .22); }
.scene-overlay-empty {
  position: absolute;
  left: 50%;
  bottom: 24px;
  transform: translateX(-50%);
  padding: 4px 12px;
  border-radius: 999px;
  border: 1px dashed rgba(88, 166, 255, .28);
  background: rgba(8, 14, 24, .6);
  color: var(--dim);
  font-size: 11px;
  pointer-events: none;
  white-space: nowrap;
}
.scene-overlay-badge {
  position: absolute;
  right: 12px;
  bottom: 12px;
  padding: 3px 10px;
  border-radius: 999px;
  border: 1px solid rgba(79, 209, 255, .3);
  background: rgba(8, 14, 24, .75);
  color: #a9dcff;
  font-size: 11px;
  pointer-events: none;
}
.scene-overlay :deep(.moveable-control-box) {
  --moveable-color: #4fd1ff;
  /* overlay 根节点 pointer-events:none，控制框子树需要重新开启命中 */
  pointer-events: auto;
}
.scene-overlay :deep(.moveable-line) { background: #4fd1ff; }
.scene-overlay :deep(.moveable-area) { background: rgba(79, 209, 255, .06); }
</style>
