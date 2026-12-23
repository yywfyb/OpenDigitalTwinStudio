<script setup>
import { ref, computed, onMounted, onBeforeUnmount, watch, nextTick } from 'vue';
import SceneTree from './components/SceneTree.vue';
import NodeInspector from './components/NodeInspector.vue';
import EnvironmentPanel from './components/EnvironmentPanel.vue';
import BindingsPanel from './components/BindingsPanel.vue';
import EventsPanel from './components/EventsPanel.vue';
import OrchestrationPanel from './components/OrchestrationPanel.vue';
import ValidationPanel from './components/ValidationPanel.vue';
import JsonPanel from './components/JsonPanel.vue';
import ComponentLibrary from './components/ComponentLibrary.vue';
import LayerList from './components/LayerList.vue';
import CanvasSettings from './components/CanvasSettings.vue';
import ComponentInspector from './components/ComponentInspector.vue';
import Canvas2DEditor from './components/Canvas2DEditor.vue';
import SceneOverlayEditor from './components/SceneOverlayEditor.vue';
import AssetLibrary from './components/AssetLibrary.vue';
import PrefabLibrary from './components/PrefabLibrary.vue';
import ModelLibrary from './components/ModelLibrary.vue';
import Aux3DPanel from './components/Aux3DPanel.vue';
import MaterialPanel from './components/MaterialPanel.vue';
import EffectsPanel from './components/EffectsPanel.vue';
import AnimationPanel from './components/AnimationPanel.vue';
import TwinPanel from './components/TwinPanel.vue';
import ReleasePanel from './components/ReleasePanel.vue';
import GovernancePanel from './components/GovernancePanel.vue';
import AnalysisPanel from './components/AnalysisPanel.vue';
import SimulationPanel from './components/SimulationPanel.vue';
import AiAssistant from './components/AiAssistant.vue';
import ScriptEditorModal from './components/ScriptEditorModal.vue';
import AdvancedEditorModal from './components/AdvancedEditorModal.vue';
import JsonCodeModal from './components/JsonCodeModal.vue';
import ConsolePanel from './components/ConsolePanel.vue';
import PlayOverlay from './components/PlayOverlay.vue';
import LoginView from './components/LoginView.vue';
import AdminPanel from './components/AdminPanel.vue';
import DockFloating from './components/DockFloating.vue';
import {
  authState, can, bootstrapAuth, installAuthRequiredListener, logout, switchTenant,
} from './editor/authStore.js';
import { twinState } from './editor/twinsStore.js';
import { openAssistant } from './editor/aiStore.js';
import { installConsoleCapture, logConsole, consoleState } from './editor/consoleStore.js';
import {
  dockState, isDockCustom, dockPanelTo, floatPanel,
  bringFloatToFront, resetDockLayout, hitTestDock, DOCK_DEFAULTS,
} from './editor/dockStore.js';
import {
  playState, startPlay, pausePlay, resumePlay, stopPlay, playActive,
  triggerOrchestrationInPlay, emitOrchestrationEventInPlay, fetchOrchestrationLogs,
} from './editor/playMode.js';
import { IS_DEMO, demoLocalSceneUrl } from './editor/demoEnv.js';
import { EditorScene } from './editor/editorScene.js';
import {
  state,
  bindEditor,
  refreshSceneList,
  loadSceneFile,
  selectNode,
  selectNodes,
  selectFromBox,
  setGizmoMode,
  setTool,
  setTransformSpace,
  toggleSnap,
  focusSelection,
  undo,
  redo,
  historyInfo,
  duplicateSelection,
  deleteSelection,
  translateSelection,
  saveScene,
  downloadScene,
  importSceneFile,
  applyToRuntime,
  snapshot,
  validateNow,
  setMessage,
  syncNodeTransform,
  syncNodesTransform,
  setTransformAxis,
  setViewMode,
  addComponent,
  addAssetComponent,
  components,
  selectComponent,
  selectComponents,
  selectedComponents,
  set2dLayerVisible,
  set3dLayerVisible,
  toggle2dLayer,
  toggle3dLayer,
  refreshModels,
  uploadModelFile,
  addGltfNode,
  setGltfField,
  addModelNode,
  setModelField,
  setClipping,
  addAnnotation,
  setAnnotationField,
  setTourField,
  captureTourPoint,
  addEffect,
  setEffectField,
  selectEffect,
  syncEffectOffset,
  playTourPreview,
  materials,
  findMaterial,
  createMaterialFromPreset,
  createNodeMaterialMaterial,
  duplicateMaterial,
  renameMaterial,
  deleteMaterial,
  setMaterialParam,
  setMaterialTexture,
  assignMaterialToNode,
  clearNodeMaterialRef,
  applyMaterialJson,
  addCustomParticleEffect,
  convertEffectToCustom,
  applyEffectJson,
  applyPostProcessingJson,
  setNodePostProcessingEnabled,
  setPostProcessingField,
  refreshTextures,
  uploadTextureFile,
  addEvent,
  removeEvent,
  addAction,
  removeAction,
  changeActionType,
  addScriptEntry,
  removeScriptEntry,
  renameScriptEntry,
  setScriptSource,
  ensureScripts,
  setComponentBindingFollow,
  addComponentEvent,
  removeComponentEvent,
  addComponentEventAction,
  removeComponentEventAction,
  changeComponentEventActionType,
  addAnimation,
  duplicateAnimation,
  removeAnimation,
  selectAnimation,
  setAnimationField,
  addAnimationTrack,
  removeAnimationTrack,
  setAnimationTrackField,
  addAnimationKeyframe,
  setAnimationKeyframeField,
  removeAnimationKeyframe,
  playAnimationPreview,
  pauseAnimationPreview,
  resumeAnimationPreview,
  stopAnimationPreview,
  seekAnimationPreview,
  applyAnimationJson,
  toggleNodeLock,
  // P4-M4：组件化 Inspector + Prefab
  NODE_COMPONENTS,
  nodeRelation,
  nodeComponentPresence,
  nodeComponentEnabled,
  setNodeComponentEnabled,
  setNodesComponentEnabled,
  addNodeComponent,
  removeNodeComponent,
  resetNodeComponent,
  setNodesVisible,
  setNodesLocked,
  setOverlayField,
  removeOverlay,
  pickViewportPoint,
  captureViewportThumbnail,
  // P4-M5：事件编排 v2 + 会话变量
  variables,
  orchestrations,
  addVariable,
  removeVariable,
  addOrchestration,
  addOrchestrationFromTemplate,
  setOrchFlowPosition,
  clearOrchestrationLayout,
  duplicateOrchestration,
  removeOrchestration,
  addOrchAction,
  removeOrchAction,
  moveOrchAction,
  orchestrationCodeValue,
  applyOrchestrationJson,
  setDeviceRpcEnabled,
  addDeviceRpcAllow,
  removeDeviceRpcAllow,
} from './editor/store.js';
import {
  prefabState,
  refreshPrefabs,
  prefabById,
  saveSelectionAsPrefab,
  instantiatePrefab,
  renamePrefabItem,
  deletePrefabItem,
  PREFAB_MIME,
} from './editor/prefabStore.js';

const canvas = ref(null);
const importInput = ref(null);
const overlayRef = ref(null);
const leftTab = ref('scene');
const left2dTab = ref('library');
let editor = null;

const TABS_3D = [
  { id: 'node', label: '节点' },
  { id: 'env', label: '环境/相机' },
  { id: 'materials', label: '材质' },
  { id: 'fx', label: '特效' },
  { id: 'animation', label: '动画' },
  { id: 'aux3d', label: '3D 辅助' },
  { id: 'bindings', label: '绑定' },
  { id: 'events', label: '事件' },
  { id: 'orchestration', label: '编排' },
  { id: 'twins', label: '孪生体' },
  { id: 'validation', label: '校验' },
  { id: 'json', label: 'JSON' },
  { id: 'governance', label: '数据治理' },
  { id: 'analysis', label: '分析' },
  { id: 'simulation', label: '仿真' },
  { id: 'release', label: '发布' },
];
const TABS_2D = [
  { id: 'component', label: '组件' },
  { id: 'canvas2d', label: '画布' },
  { id: 'bindings', label: '绑定' },
  { id: 'events', label: '事件' },
  { id: 'orchestration', label: '编排' },
  { id: 'twins', label: '孪生体' },
  { id: 'validation', label: '校验' },
  { id: 'json', label: 'JSON' },
  { id: 'governance', label: '数据治理' },
  { id: 'analysis', label: '分析' },
  { id: 'simulation', label: '仿真' },
  { id: 'release', label: '发布' },
];
// 同屏编辑 = 3D 与 2D 属性的超集，按当前选中类型自动切到节点/组件页
const TABS_UNIFIED = [
  { id: 'node', label: '节点' },
  { id: 'component', label: '组件' },
  { id: 'canvas2d', label: '画布' },
  { id: 'env', label: '环境/相机' },
  { id: 'materials', label: '材质' },
  { id: 'fx', label: '特效' },
  { id: 'animation', label: '动画' },
  { id: 'aux3d', label: '3D 辅助' },
  { id: 'bindings', label: '绑定' },
  { id: 'events', label: '事件' },
  { id: 'orchestration', label: '编排' },
  { id: 'twins', label: '孪生体' },
  { id: 'validation', label: '校验' },
  { id: 'json', label: 'JSON' },
  { id: 'governance', label: '数据治理' },
  { id: 'analysis', label: '分析' },
  { id: 'simulation', label: '仿真' },
  { id: 'release', label: '发布' },
];
const tabs = computed(() => {
  const base = state.viewMode === '2d' ? TABS_2D : state.viewMode === 'unified' ? TABS_UNIFIED : TABS_3D;
  // 发布中心仅 editor+ 可见（服务端同样强制）；viewer 只保留只读页签
  if (can('canPublish')) return base;
  return base.filter((t) => t.id !== 'release');
});

// ======== V2 停靠布局（Unity 风格）：分隔条 / 页签拖出浮动 / 跨容器停靠 / 重排 / 持久化 ========
const TAB_LABELS = {};
for (const list of [TABS_UNIFIED, TABS_3D, TABS_2D]) for (const t of list) TAB_LABELS[t.id] = t.label;
function tabLabel(id) { return TAB_LABELS[id] || id; }
const availableTabIds = computed(() => new Set(tabs.value.map((t) => t.id)));
const PANEL_COMPONENTS = {
  node: NodeInspector,
  component: ComponentInspector,
  canvas2d: CanvasSettings,
  env: EnvironmentPanel,
  materials: MaterialPanel,
  fx: EffectsPanel,
  animation: AnimationPanel,
  aux3d: Aux3DPanel,
  bindings: BindingsPanel,
  events: EventsPanel,
  orchestration: OrchestrationPanel,
  twins: TwinPanel,
  validation: ValidationPanel,
  json: JsonPanel,
  governance: GovernancePanel,
  analysis: AnalysisPanel,
  simulation: SimulationPanel,
  release: ReleasePanel,
};
function panelComp(id) {
  if (!id) return null;
  if (id === 'release' && !can('canPublish')) return null;
  return PANEL_COMPONENTS[id] || null;
}
const viewTabs = (list) => list
  .filter((id) => availableTabIds.value.has(id))
  .map((id) => ({ id, label: tabLabel(id) }));
const rightTabsView = computed(() => viewTabs(dockState.right));
const leftTabsView = computed(() => viewTabs(dockState.left));
const bottomTabsView = computed(() => viewTabs(dockState.bottom));
const floatWins = computed(() => dockState.floating.filter((w) => availableTabIds.value.has(w.panel)));

// 右侧显示的活动面板：state.tab 在右侧列表 → 用它；否则用 rightActive；再否则首个可用的右侧页签
const activeRight = computed(() => {
  const avail = availableTabIds.value;
  if (dockState.right.includes(state.tab) && avail.has(state.tab)) return state.tab;
  if (dockState.rightActive && dockState.right.includes(dockState.rightActive) && avail.has(dockState.rightActive)) return dockState.rightActive;
  return rightTabsView.value[0]?.id || null;
});
const activeBottom = computed(() => {
  const a = dockState.bottomActive;
  if (a && a !== 'console' && bottomTabsView.value.some((t) => t.id === a)) return a;
  return 'console';
});
const leftActiveExtra = computed(() => {
  const t = state.tab;
  return t && availableTabIds.value.has(t) && dockState.left.includes(t) ? t : null;
});
// Console 收起时底栏自动收缩为标题条高度；展开或有底部面板时使用可拖拽的 consoleH
const bottomDockAuto = computed(() => activeBottom.value === 'console' && !consoleState.open);
const bottomDockStyle = computed(() => (bottomDockAuto.value ? { height: 'auto' } : { height: `${dockState.consoleH}px` }));
const bottomDockOpenClass = computed(() => (activeBottom.value === 'console' ? !!consoleState.open : true));

function syncDockActiveFor(id) {
  if (!id) return;
  if (dockState.right.includes(id)) { dockState.rightActive = id; return; }
  if (dockState.bottom.includes(id)) { dockState.bottomActive = id; return; }
  if (dockState.floating.some((w) => w.panel === id)) bringFloatToFront(id);
}
// 程序化 state.tab 赋值（store / NodeInspector / prefabStore / aiStore / selectEffect 等）自动同步停靠激活态
watch(() => state.tab, (id) => syncDockActiveFor(id));
watch(activeRight, (id) => {
  if (id && dockState.rightActive !== id) dockState.rightActive = id;
});
function activatePanel(id) {
  if (!id || !availableTabIds.value.has(id)) return;
  syncDockActiveFor(id);
  if (state.tab !== id) state.tab = id;
}

// ---- 页签拖拽（拖动 ≥5px 进入拖拽；结束后短时间屏蔽 click，避免松手误触切换） ----
const tabDrag = ref(null);
let tabPointer = null;
let lastTabDragEnd = 0;
function onTabPointerDown(id, e) {
  if (e.button !== 0) return;
  tabPointer = { id, x0: e.clientX, y0: e.clientY };
  window.addEventListener('pointermove', onTabPointerMove);
  window.addEventListener('pointerup', onTabPointerUp, { once: true });
}
function onTabPointerMove(e) {
  if (!tabPointer) return;
  const dx = e.clientX - tabPointer.x0;
  const dy = e.clientY - tabPointer.y0;
  if (!tabDrag.value && Math.hypot(dx, dy) < 5) return;
  tabDrag.value = { panel: tabPointer.id, x: e.clientX, y: e.clientY, over: hitTestDock(e.clientX, e.clientY) };
}
function onTabPointerUp(e) {
  window.removeEventListener('pointermove', onTabPointerMove);
  const drag = tabDrag.value;
  tabPointer = null;
  tabDrag.value = null;
  if (!drag) return;
  lastTabDragEnd = performance.now();
  const over = hitTestDock(e.clientX, e.clientY);
  if (over.type === 'dock') dockPanelTo(drag.panel, over.dock, over.index);
  else floatPanel(drag.panel, e.clientX, e.clientY);
  activatePanel(drag.panel);
}
function onTabClick(id) {
  if (performance.now() - lastTabDragEnd < 200) return;
  activatePanel(id);
}

// ---- 左栏内置页签 / 底栏 Console 页签 ----
function onLeftBuiltinClick(tab) {
  if (tab && tab !== '__stack') {
    if (state.viewMode === '2d') left2dTab.value = tab;
    else leftTab.value = tab;
  }
  if (leftActiveExtra.value) {
    const avail = availableTabIds.value;
    const back = dockState.rightActive && avail.has(dockState.rightActive)
      ? dockState.rightActive
      : (avail.has('node') ? 'node' : tabs.value[0]?.id);
    if (back) activatePanel(back);
  }
}
function onBottomConsoleClick() {
  dockState.bottomActive = 'console';
  if (!consoleState.open) consoleState.open = true;
}

// ---- 浮动窗口回调 ----
function onFloatFocus(panel) { bringFloatToFront(panel); }
function onFloatRedock(panel) {
  dockPanelTo(panel, 'right', -1);
  activatePanel(panel);
}
function onFloatDockTo(panel, dock) {
  dockPanelTo(panel, dock, -1);
  activatePanel(panel);
}

// ---- 分隔条拖拽（左栏 / 右栏宽度，底栏高度） ----
const mainEl = ref(null);
const centerEl = ref(null);
const mainStyle = computed(() => ({
  '--left-w': `${dockState.leftW}px`,
  '--right-w': `${dockState.rightW}px`,
}));
let resizeRaf = 0;
function scheduleEditorResize() {
  if (resizeRaf) return;
  resizeRaf = requestAnimationFrame(() => {
    resizeRaf = 0;
    try { editor?.engine?.resize(); } catch { /* ignore */ }
    try { overlayRef.value?.layout?.(); } catch { /* ignore */ }
  });
}
let splitDrag = null;
function startSplit(which, e) {
  if (e.button !== 0) return;
  e.preventDefault();
  splitDrag = {
    which,
    x0: e.clientX,
    y0: e.clientY,
    leftW: dockState.leftW,
    rightW: dockState.rightW,
    consoleH: dockState.consoleH,
    mainW: mainEl.value?.clientWidth || 1280,
    centerH: centerEl.value?.clientHeight || 600,
  };
  document.body.classList.add(which === 'console' ? 'dock-resize-row' : 'dock-resize-col');
  window.addEventListener('pointermove', onSplitMove);
  window.addEventListener('pointerup', onSplitUp, { once: true });
}
function onSplitMove(e) {
  const s = splitDrag;
  if (!s) return;
  const clampN = (v, lo, hi) => Math.round(Math.max(lo, Math.min(hi, v)));
  if (s.which === 'left') {
    const max = Math.min(560, Math.max(190, s.mainW - s.rightW - 10 - 320));
    dockState.leftW = clampN(s.leftW + (e.clientX - s.x0), 190, max);
  } else if (s.which === 'right') {
    const max = Math.min(760, Math.max(300, s.mainW - s.leftW - 10 - 320));
    dockState.rightW = clampN(s.rightW - (e.clientX - s.x0), 300, max);
  } else {
    const max = Math.max(140, Math.round(s.centerH * 0.72));
    dockState.consoleH = clampN(s.consoleH - (e.clientY - s.y0), 96, max);
  }
  scheduleEditorResize();
}
function onSplitUp() {
  window.removeEventListener('pointermove', onSplitMove);
  splitDrag = null;
  document.body.classList.remove('dock-resize-row', 'dock-resize-col');
  scheduleEditorResize();
}
function resetSplit(which) {
  if (which === 'left') dockState.leftW = DOCK_DEFAULTS.leftW;
  else if (which === 'right') dockState.rightW = DOCK_DEFAULTS.rightW;
  else dockState.consoleH = DOCK_DEFAULTS.consoleH;
  scheduleEditorResize();
}
function onResetDock() {
  resetDockLayout();
  scheduleEditorResize();
}

const canManageUsers = computed(() => ['admin', 'superadmin'].includes(authState.user?.role || ''));
const uiComponentCount = computed(() => state.scene?.ui?.components?.length || 0);
const selectedComps = computed(() => selectedComponents());

const selected = computed(() => state.scene?.nodes.find((n) => n.id === state.selectedId));
const selected3dCount = computed(() => (state.selectedIds || []).length);
const selectionInfo = computed(() => {
  const ids = state.selectedIds || [];
  const comps = state.selectedComponentIds || [];
  if (state.selectedFxId) {
    const fx = (state.scene?.effects || []).find((x) => x && x.id === state.selectedFxId);
    if (fx) return `已选特效 ${fx.id}（${fx.type}${fx.node ? ' · 挂载 ' + fx.node : ' · 世界坐标'}）`;
    return `已选特效 ${state.selectedFxId}`;
  }
  if (ids.length > 1) return `已选 ${ids.length} 个节点：${ids.slice(0, 3).join(', ')}${ids.length > 3 ? '…' : ''}`;
  if (ids.length === 1) return `已选 ${ids[0]}`;
  if (comps.length > 1) return `已选 ${comps.length} 个组件`;
  if (comps.length === 1) return `已选组件 ${comps[0]}`;
  return '';
});
const rulesCount = computed(() => (state.scene?.bindings?.rules?.length || 0) + (state.scene?.bindings?.batchRules?.length || 0));
const runtimeUrl = computed(() => (IS_DEMO
  ? demoLocalSceneUrl(state.file)
  : `http://127.0.0.1:5180/?demo=1&scene=/scenes/${encodeURIComponent(state.file)}`));
const validationLabel = computed(() => {
  if (!state.validation.ok) return `校验错误 ${state.validation.errors.length}`;
  if (state.validation.warnings.length) return `通过 · 警告 ${state.validation.warnings.length}`;
  return '校验通过';
});
const undoLabel = computed(() => state.history?.canUndo ? `撤销：${state.history.label || '上一步'}` : '没有可撤销的命令');

async function pickScene(e) {
  await loadSceneFile(e.target.value);
}
async function reload() {
  await loadSceneFile(state.file);
}
async function onSave() {
  await saveScene();
}
async function onApply() {
  await applyToRuntime();
}
async function onImport(e) {
  const file = e.target.files?.[0];
  if (file) await importSceneFile(file);
  e.target.value = '';
}
function openImport() {
  importInput.value?.click();
}
function switchView(mode) {
  setViewMode(mode);
  if (mode !== '2d') nextTick(() => {
    editor?.engine?.resize();
    overlayRef.value?.layout();
  });
}

function onCanvasDragOver(e) {
  if (e.dataTransfer?.types?.includes(PREFAB_MIME)) {
    e.dataTransfer.dropEffect = 'copy';
    return;
  }
  if (state.viewMode !== 'unified') return;
  overlayRef.value?.handleDragOver(e);
}

async function onCanvasDrop(e) {
  if (state.viewMode === '2d') return;
  // Prefab 拖入：3D 模板落点取拾取点；2D 模板在 unified 下按画布坐标放置
  const prefabId = e.dataTransfer?.getData(PREFAB_MIME) || '';
  if (prefabId) {
    const item = prefabById(prefabId);
    if (item?.kind === 'ui') {
      if (state.viewMode !== 'unified') {
        setMessage('2D 组件模板请在同屏编辑或 2D 画布中放置', 'warn', 3200);
        return;
      }
      const pos = overlayRef.value?.clientToCanvas?.(e.clientX, e.clientY);
      await instantiatePrefab(prefabId, pos ? { canvasPos: pos } : {});
      return;
    }
    const point = pickViewportPoint(e.clientX, e.clientY);
    await instantiatePrefab(prefabId, point ? { position: point } : {});
    return;
  }
  if (state.viewMode !== 'unified') return;
  overlayRef.value?.handleDrop(e);
}

function isTypingTarget(e) {
  const el = e.target;
  if (!el) return false;
  const tag = (el.tagName || '').toLowerCase();
  if (['input', 'textarea', 'select'].includes(tag)) return true;
  if (el.isContentEditable) return true;
  return !!el.closest?.('.monaco-editor');
}

function onKeydown(e) {
  const ctrl = e.ctrlKey || e.metaKey;
  const key = (e.key || '').toLowerCase();
  // 保存：任何状态都允许（Play 期间改动被禁用，保存不会写坏数据）
  if (ctrl && key === 's') {
    e.preventDefault();
    saveScene();
    return;
  }
  // Play 运行中禁用编辑快捷键（暂停/停止请用工具栏或覆盖层按钮）
  if (playActive()) return;
  if (isTypingTarget(e)) return;
  if (ctrl && key === 'z') {
    e.preventDefault();
    if (e.shiftKey) redo();
    else undo();
    return;
  }
  if (ctrl && key === 'y') {
    e.preventDefault();
    redo();
    return;
  }
  if (ctrl && key === 'd') {
    e.preventDefault();
    duplicateSelection();
    return;
  }
  if (ctrl || e.altKey) return;
  switch (key) {
    case 'q': setTool('select'); break;
    case 'w': setTool('move'); break;
    case 'e': setTool('rotate'); break;
    case 'r': setTool('scale'); break;
    case 'f': focusSelection(); break;
    case 'delete':
    case 'backspace':
      if ((state.selectedIds || []).length || (state.selectedComponentIds || []).length) {
        e.preventDefault();
        deleteSelection();
      }
      break;
    case 'escape':
      if (state.selectedFxId) {
        selectEffect(null);
      } else if ((state.selectedIds || []).length || (state.selectedComponentIds || []).length) {
        selectNode(null);
      } else if (state.tool !== 'select') {
        setTool('select');
      }
      break;
    default: break;
  }
}

const gltfCount = computed(() => (state.scene?.nodes || []).filter((n) => n.kind === 'gltf').length);
// M2：模型引用节点总数（gltf/obj/stl/fbx/pointcloud）
const modelCount = computed(() => (state.scene?.nodes || []).filter((n) => ['gltf', 'obj', 'stl', 'fbx', 'pointcloud'].includes(n.kind)).length);
const auxCount = computed(() =>
  (state.scene?.annotations?.length || 0) +
  (state.scene?.effects?.length || 0) +
  (state.scene?.tour?.points?.length || 0)
);

let editorInitStarted = false;

async function initEditor() {
  if (editorInitStarted) return;
  editorInitStarted = true;
  installConsoleCapture();
  editor = new EditorScene(canvas.value, {
    onPick: (id, opts) => selectNode(id, opts || {}),
    onTransform: (id, transform) => syncNodeTransform(id, transform),
    onMultiTransform: (list) => syncNodesTransform(list),
    onEffectMove: (id, offset) => syncEffectOffset(id, offset),
    onBoxSelect: (ids, opts) => selectFromBox(ids, opts || {}),
  });
  bindEditor(editor);

  window.__DT_STUDIO__ = {
    state,
    editor,
    snapshot,
    loadSceneFile,
    saveScene,
    applyToRuntime,
    selectNode,
    selectNodes,
    selectFromBox,
    validateNow,
    setGizmoMode,
    setTool,
    setTransformSpace,
    toggleSnap,
    toggleNodeLock,
    focusSelection,
    undo,
    redo,
    historyInfo,
    duplicateSelection,
    deleteSelection,
    translateSelection,
    setTransformAxis,
    setViewMode,
    switchView,
    addComponent,
    addAssetComponent,
    components,
    selectComponent,
    selectComponents,
    selectedComponents,
    set2dLayerVisible,
    set3dLayerVisible,
    toggle2dLayer,
    toggle3dLayer,
    getOverlay: () => overlayRef.value,
    refreshModels,
    uploadModelFile,
    addGltfNode,
    setGltfField,
    addModelNode,
    setModelField,
    setClipping,
    addAnnotation,
    setAnnotationField,
    setTourField,
    captureTourPoint,
    addEffect,
    setEffectField,
    selectEffect,
    syncEffectOffset,
    playTourPreview,
    materials,
    findMaterial,
    createMaterialFromPreset,
    createNodeMaterialMaterial,
    duplicateMaterial,
    renameMaterial,
    deleteMaterial,
    setMaterialParam,
    setMaterialTexture,
    assignMaterialToNode,
    clearNodeMaterialRef,
    applyMaterialJson,
    addCustomParticleEffect,
    convertEffectToCustom,
    applyEffectJson,
    applyPostProcessingJson,
    setNodePostProcessingEnabled,
    setPostProcessingField,
    refreshTextures,
    uploadTextureFile,
    addEvent,
    removeEvent,
    addAction,
    changeActionType,
    addScriptEntry,
    removeScriptEntry,
    renameScriptEntry,
    setScriptSource,
    ensureScripts,
    setComponentBindingFollow,
    addComponentEvent,
    removeComponentEvent,
    addComponentEventAction,
    removeComponentEventAction,
    changeComponentEventActionType,
    addAnimation,
    duplicateAnimation,
    removeAnimation,
    selectAnimation,
    setAnimationField,
    addAnimationTrack,
    removeAnimationTrack,
    setAnimationTrackField,
    addAnimationKeyframe,
    setAnimationKeyframeField,
    removeAnimationKeyframe,
    playAnimationPreview,
    pauseAnimationPreview,
    resumeAnimationPreview,
    stopAnimationPreview,
    seekAnimationPreview,
    applyAnimationJson,
    // P4-M4：组件化 Inspector
    NODE_COMPONENTS,
    nodeRelation,
    nodeComponentPresence,
    nodeComponentEnabled,
    setNodeComponentEnabled,
    setNodesComponentEnabled,
    addNodeComponent,
    removeNodeComponent,
    resetNodeComponent,
    setNodesVisible,
    setNodesLocked,
    setOverlayField,
    removeOverlay,
    pickViewportPoint,
    captureViewportThumbnail,
    // P4-M4：Prefab / 模板
    prefabState,
    refreshPrefabs,
    prefabById,
    saveSelectionAsPrefab,
    instantiatePrefab,
    renamePrefabItem,
    deletePrefabItem,
    // P4-M5：事件编排 v2
    variables,
    orchestrations,
    addVariable,
    removeVariable,
    addOrchestration,
    addOrchestrationFromTemplate,
    setOrchFlowPosition,
    clearOrchestrationLayout,
    duplicateOrchestration,
    removeOrchestration,
    addOrchAction,
    removeOrchAction,
    moveOrchAction,
    orchestrationCodeValue,
    applyOrchestrationJson,
    setDeviceRpcEnabled,
    addDeviceRpcAllow,
    removeDeviceRpcAllow,
    // P4-M3：Play 与 Console
    play: {
      state: playState,
      start: startPlay,
      pause: pausePlay,
      resume: resumePlay,
      stop: stopPlay,
      active: playActive,
      triggerOrch: triggerOrchestrationInPlay,
      emitOrch: emitOrchestrationEventInPlay,
      orchLogs: fetchOrchestrationLogs,
    },
    // V2 停靠系统（Unity 风格）
    dock: {
      state: dockState,
      reset: onResetDock,
      dockPanelTo,
      floatPanel,
      activatePanel,
      isCustom: isDockCustom,
    },
    logConsole,
  };

  await refreshModels();
  await refreshSceneList();
  refreshPrefabs();
  const q = new URLSearchParams(location.search).get('scene');
  let file = q ? decodeURIComponent(q).split('/').pop() : 'factory.scene.json';
  const ok = await loadSceneFile(file);
  if (!ok) await loadSceneFile('factory.scene.json');

  document.body.dataset.studioReady = '1';
  document.body.dataset.sceneId = state.scene?.id || '';
  document.body.dataset.nodes = String(state.scene?.nodes?.length || 0);
  document.body.dataset.uiComponents = String(state.scene?.ui?.components?.length || 0);
  document.body.dataset.viewMode = state.viewMode;
  logConsole('info', `Studio 就绪：${state.file}（${state.scene?.nodes?.length || 0} 节点）`, { source: 'studio' });
  window.addEventListener('keydown', onKeydown);
}

// 登录后切换租户：数据按租户隔离，需重新拉场景列表并重载当前文件
async function onSwitchTenant(e) {
  const target = e.target.value;
  if (!target || target === authState.activeTenantId) return;
  try {
    await switchTenant(target);
    await refreshSceneList();
    const ok = await loadSceneFile(state.file);
    if (!ok && state.sceneList?.length) await loadSceneFile(state.sceneList[0]);
  } catch (err) {
    setMessage(err && err.message ? err.message : String(err), 'error', 4200);
  } finally {
    e.target.value = authState.activeTenantId;
  }
}

async function onLogout() {
  await logout();
  // 重新登录时重建 Babylon 引擎/画布，最稳妥的方式是整页刷新回登录页
  window.location.reload();
}

onMounted(async () => {
  installAuthRequiredListener();
  const loggedIn = await bootstrapAuth();
  if (loggedIn) await initEditor();
});

watch(() => authState.user?.id, async (v) => {
  if (v) {
    await nextTick();
    await initEditor();
    if (editor) {
      editor.engine?.resize();
      overlayRef.value?.layout();
    }
  }
});

// 停靠布局变化（分隔条拖拽 / 底栏改高 / 侧栏宽度变化）后让 Babylon 引擎与 2D overlay 重新布局
let layoutRo = null;
watch([mainEl, centerEl], ([m, c]) => {
  layoutRo?.disconnect();
  layoutRo = null;
  if (typeof ResizeObserver !== 'undefined' && (m || c)) {
    layoutRo = new ResizeObserver(() => scheduleEditorResize());
    if (m) layoutRo.observe(m);
    if (c) layoutRo.observe(c);
  }
  scheduleEditorResize();
});
watch(() => dockState.floating.length, (v) => { document.body.dataset.dockFloating = String(v); }, { immediate: true });
watch(() => dockState.right.join(','), (v) => { document.body.dataset.dockRight = v; }, { immediate: true });
watch(() => dockState.left.join(','), (v) => { document.body.dataset.dockLeft = v; }, { immediate: true });
watch(() => dockState.bottom.join(','), (v) => { document.body.dataset.dockBottom = v; }, { immediate: true });
watch(() => dockState.bottomActive, (v) => { document.body.dataset.dockBottomActive = v || ''; }, { immediate: true });
watch(() => [dockState.leftW, dockState.rightW, dockState.consoleH].join(','), (v) => { document.body.dataset.dockSizes = v; }, { immediate: true });
watch(isDockCustom, (v) => { document.body.dataset.dockCustom = v ? '1' : '0'; }, { immediate: true });

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown);
  layoutRo?.disconnect();
  layoutRo = null;
  if (resizeRaf) cancelAnimationFrame(resizeRaf);
});

watch(() => state.scene?.id, (v) => { document.body.dataset.sceneId = v || ''; });
watch(() => state.scene?.nodes?.length, (v) => { document.body.dataset.nodes = String(v || 0); });
watch(() => state.scene?.ui?.components?.length, (v) => { document.body.dataset.uiComponents = String(v || 0); });
watch(() => state.viewMode, (v) => { document.body.dataset.viewMode = v; });
watch(() => state.dirty, (v) => { document.body.dataset.dirty = v ? '1' : '0'; });
watch(() => state.validation.ok, (v) => { document.body.dataset.validationOk = v ? '1' : '0'; });
watch(gltfCount, (v) => { document.body.dataset.gltfNodes = String(v || 0); }, { immediate: true });
watch(modelCount, (v) => { document.body.dataset.modelNodes = String(v || 0); }, { immediate: true });
watch(() => state.scene?.annotations?.length || 0, (v) => { document.body.dataset.annotations = String(v || 0); }, { immediate: true });
// ②粒子增强：dataset.effects 由 EffectsEngine 统一发布（当前生效数，Studio 预览与 Runtime 同语义）；
// 场景内特效总数改用 fxCount，避免双写同一 key 互相覆盖。
watch(() => state.scene?.effects?.length || 0, (v) => { document.body.dataset.fxCount = String(v || 0); }, { immediate: true });
watch(() => state.scene?.tour?.points?.length || 0, (v) => { document.body.dataset.tourPoints = String(v || 0); }, { immediate: true });
watch(() => state.scene?.clipping, (c) => {
  document.body.dataset.clipping = c && c.enabled ? `${c.axis || 'x'}@${Number(c.position || 0).toFixed(1)}${c.flip ? '!' : ''} (${c.scope || 'global'})` : '';
}, { deep: true, immediate: true });
watch(() => state.scene?.version, (v) => { document.body.dataset.sceneVersion = String(v ?? ''); }, { immediate: true });
watch(() => (state.scene?.materials || []).length, (v) => { document.body.dataset.materials = String(v || 0); }, { immediate: true });
watch(
  () => (state.scene?.nodes || []).filter((n) => n.materialRef).length,
  (v) => { document.body.dataset.materialRefs = String(v || 0); },
  { immediate: true }
);
watch(() => !!state.scene?.postProcessing?.enabled, (v) => { document.body.dataset.postFx = v ? 'on' : 'off'; }, { immediate: true });
watch(() => state.materialId, (v) => { document.body.dataset.materialId = v || ''; }, { immediate: true });
watch(() => Object.keys(state.scene?.scripts || {}).length, (v) => { document.body.dataset.scripts = String(v || 0); }, { immediate: true });
watch(
  () => (state.scene?.events || []).reduce((n, e) => n + (e.actions || []).filter((a) => a.type === 'script').length, 0),
  (v) => { document.body.dataset.scriptActions = String(v || 0); },
  { immediate: true }
);
// v1.7 动画时间线
watch(() => (state.scene?.animations || []).length, (v) => { document.body.dataset.animations = String(v || 0); }, { immediate: true });
watch(
  () => (state.scene?.animations || []).reduce((n, a) => n + (Array.isArray(a.tracks) ? a.tracks.length : 0), 0),
  (v) => { document.body.dataset.animationTracks = String(v || 0); },
  { immediate: true }
);
watch(
  () => (state.scene?.animations || []).reduce(
    (n, a) => n + (Array.isArray(a.tracks)
      ? a.tracks.reduce((m, tr) => m + (Array.isArray(tr.keyframes) ? tr.keyframes.length : 0), 0)
      : 0), 0
  ),
  (v) => { document.body.dataset.animationKeyframes = String(v || 0); },
  { immediate: true }
);
watch(() => state.animationId, (v) => { document.body.dataset.animationId = v || ''; }, { immediate: true });
// v2：动画标记总数（markers；供 E2E / 外部监控）
watch(
  () => (state.scene?.animations || []).reduce(
    (n, a) => n + (Array.isArray(a.markers) ? a.markers.length : 0), 0
  ),
  (v) => { document.body.dataset.animationMarkerCount = String(v || 0); },
  { immediate: true }
);
// P4-M5：编排 / 变量 / RPC 开关（供 E2E / 外部监控）
watch(() => (state.scene?.orchestrations || []).length, (v) => { document.body.dataset.orchestrations = String(v || 0); }, { immediate: true });
watch(() => (state.scene?.variables || []).length, (v) => { document.body.dataset.variables = String(v || 0); }, { immediate: true });
watch(
  () => !!state.scene?.orchestrationConfig?.deviceRpc?.enabled,
  (v) => { document.body.dataset.orchRpc = v ? 'on' : 'off'; },
  { immediate: true }
);
// P4-M3：选择/工具/吸附/历史状态同步到 body dataset（供 E2E / 外部监控）
watch(() => [...(state.selectedIds || [])], (v) => {
  document.body.dataset.selectionIds = JSON.stringify(v);
  document.body.dataset.selectionCount = String(v.length + (state.selectedComponentIds || []).length);
}, { immediate: true, deep: true });
watch(() => [...(state.selectedComponentIds || [])], (v) => {
  document.body.dataset.selectionCount = String((state.selectedIds || []).length + v.length);
}, { deep: true });
watch(() => state.tool, (v) => { document.body.dataset.tool = v; }, { immediate: true });
watch(() => state.selectedFxId, (v) => { document.body.dataset.selectedFxId = v || ''; }, { immediate: true });
watch(() => state.transformSpace, (v) => { document.body.dataset.transformSpace = v; }, { immediate: true });
watch(() => state.snapEnabled, (v) => { document.body.dataset.snap = v ? '1' : '0'; }, { immediate: true });
watch(() => state.history, (h) => {
  document.body.dataset.historyDepth = String(h?.depth ?? 0);
  document.body.dataset.historyIndex = String(h?.index ?? -1);
  document.body.dataset.historyLabel = h?.label || '';
}, { deep: true, immediate: true });
watch(() => (state.lockedNodes || []).join(','), (v) => { document.body.dataset.lockedNodes = JSON.stringify(v ? v.split(',') : []); });
// P4-M4：模板库状态同步（供 E2E / 外部监控）
watch(() => (prefabState.items || []).length, (v) => { document.body.dataset.prefabs = String(v || 0); }, { immediate: true });
watch(() => prefabState.ready, (v) => { document.body.dataset.prefabsReady = v ? '1' : '0'; }, { immediate: true });
watch(
  () => (state.scene?.nodes || []).filter((n) => Object.keys(n.componentState || {}).length).length,
  (v) => { document.body.dataset.componentStateNodes = String(v || 0); },
  { immediate: true }
);
</script>

<template>
  <div v-if="!authState.ready" class="boot-loading">Studio 鉴权初始化…</div>
  <LoginView v-else-if="!authState.user" />
  <div v-else class="studio-shell" :class="{ 'is-playing': playActive() }">
    <header class="topbar">
      <div class="brand">
        <div class="brand-title">OpenDigitalTwinStudio <span>数字孪生平台</span></div>
        <div class="brand-sub">{{ IS_DEMO ? '静态演示版 · 无后端服务 · 场景保存在浏览器本地（localStorage）' : 'P4-M6 · 发布中心 + Web 静态导出 · 127.0.0.1:5190' }}</div>
      </div>

      <div class="topbar-group file-group">
        <label class="mini-label">场景</label>
        <select :value="state.file" class="scene-select" @change="pickScene">
          <option v-for="f in state.sceneList" :key="f" :value="f">{{ f }}</option>
          <option v-if="state.sceneList && !state.sceneList.includes(state.file)" :value="state.file">{{ state.file }}</option>
        </select>
        <button class="ghost" title="重新加载" @click="reload">重载</button>
      </div>

      <div class="topbar-group file-group">
        <label class="mini-label">文件名</label>
        <input v-model="state.file" class="file-name mono" spellcheck="false" title="保存到 viewer/public/scenes 的文件名" />
      </div>

      <div class="topbar-group view-switch">
        <button data-testid="view-unified" :class="{ active: state.viewMode === 'unified' }" @click="switchView('unified')">同屏编辑</button>
        <button data-testid="view-3d" :class="{ active: state.viewMode === '3d' }" @click="switchView('3d')">3D 场景</button>
        <button data-testid="view-2d" :class="{ active: state.viewMode === '2d' }" @click="switchView('2d')">2D 画布</button>
      </div>

      <div class="topbar-spacer"></div>

      <div class="topbar-group actions">
        <button v-if="can('canEdit')" class="ai-toggle" data-testid="ai-open" title="AI 场景/大屏/脚本/诊断助手" @click="openAssistant('scene')">
          <span class="ai-toggle-mark">AI</span> 助手
        </button>
        <button v-if="can('canEdit')" data-testid="save" class="primary" :disabled="state.saving" @click="onSave">
          {{ state.saving ? '保存中…' : '保存' }}
        </button>
        <button @click="downloadScene">导出 JSON</button>
        <button v-if="can('canEdit')" @click="openImport">导入…</button>
        <button v-if="can('canEdit')" data-testid="apply" class="accent" @click="onApply">保存并应用 Runtime</button>
        <input ref="importInput" type="file" accept=".json,application/json" hidden @change="onImport" />
      </div>

      <div class="topbar-group status">
        <span v-if="state.dirty" class="dirty-dot" title="有未保存修改">● 未保存</span>
        <button class="validation-pill" :class="state.validation.ok ? (state.validation.warnings.length ? 'warn' : 'ok') : 'bad'" @click="state.tab = 'validation'">
          {{ validationLabel }}
        </button>
      </div>

      <div class="topbar-group auth-box" data-testid="auth-box">
        <span class="role-pill" :class="`role-${authState.user?.role || 'none'}`" data-testid="auth-role">{{ authState.user?.role }}</span>
        <select
          v-if="authState.user?.role === 'superadmin'"
          class="tenant-select mono"
          data-testid="tenant-select"
          :value="authState.activeTenantId"
          title="超级管理员可切换租户（数据按租户隔离）"
          @change="onSwitchTenant"
        >
          <option v-for="t in authState.tenants" :key="t.id" :value="t.id">{{ t.id }}</option>
        </select>
        <span v-else class="tenant-label mono" data-testid="auth-tenant">{{ authState.activeTenantId || '—' }}</span>
        <span class="user-email mono" :title="authState.user?.email">{{ authState.user?.email }}</span>
        <button v-if="canManageUsers" class="ghost mini" data-testid="open-admin" @click="authState.showAdmin = true">管理</button>
        <button v-if="!IS_DEMO" class="ghost mini" data-testid="logout" @click="onLogout">退出</button>
      </div>
    </header>

    <div class="tool-ribbon" data-testid="tool-ribbon" :class="{ 'is-playing': playActive() }">
      <div class="tool-group" role="group" aria-label="编辑工具">
        <button data-testid="tool-select" class="tool-btn" :class="{ active: state.tool === 'select' }" title="选择 (Q)" @click="setTool('select')">选择</button>
        <button data-testid="tool-move" class="tool-btn" :class="{ active: state.tool === 'move' }" title="移动 (W)" @click="setTool('move')">移动</button>
        <button data-testid="tool-rotate" class="tool-btn" :class="{ active: state.tool === 'rotate' }" title="旋转 (E)" @click="setTool('rotate')">旋转</button>
        <button data-testid="tool-scale" class="tool-btn" :class="{ active: state.tool === 'scale' }" title="缩放 (R)" @click="setTool('scale')">缩放</button>
      </div>
      <span class="tool-divider"></span>
      <div class="tool-group" role="group" aria-label="坐标系">
        <button data-testid="space-world" class="tool-btn mini" :class="{ active: state.transformSpace === 'world' }" title="世界坐标系" @click="setTransformSpace('world')">World</button>
        <button data-testid="space-local" class="tool-btn mini" :class="{ active: state.transformSpace === 'local' }" title="局部坐标系" @click="setTransformSpace('local')">Local</button>
        <button data-testid="snap-toggle" class="tool-btn mini" :class="{ active: state.snapEnabled }" title="吸附：位移 0.5m / 旋转 15° / 缩放 0.1" @click="toggleSnap">吸附</button>
      </div>
      <span class="tool-divider"></span>
      <div class="tool-group" role="group" aria-label="撤销重做">
        <button data-testid="undo" class="tool-btn" :disabled="!state.history.canUndo" :title="undoLabel" @click="undo()">↶ 撤销</button>
        <button data-testid="redo" class="tool-btn" :disabled="!state.history.canRedo" title="重做 (Ctrl+Y)" @click="redo()">↷ 重做</button>
      </div>
      <span class="tool-divider"></span>
      <div class="tool-group" role="group" aria-label="Play">
        <button data-testid="play" class="tool-btn play" :class="{ active: playActive() }" :disabled="playState.status === 'starting'" title="在 Studio 内运行当前场景（不写 scene.json）" @click="startPlay">▶ Play</button>
        <button data-testid="pause" class="tool-btn" :disabled="playState.status !== 'playing'" title="暂停渲染循环（动画冻结）" @click="pausePlay">⏸ 暂停</button>
        <button data-testid="resume" class="tool-btn" :disabled="playState.status !== 'paused'" title="继续播放" @click="resumePlay">▶ 继续</button>
        <button data-testid="stop" class="tool-btn danger" :disabled="playState.status === 'stopped'" title="停止并返回编辑态" @click="stopPlay">⏹ Stop</button>
      </div>
      <span class="tool-divider"></span>
      <span class="tool-hint">Q/W/E/R 工具 · F 聚焦 · Ctrl+Z/Y · Ctrl+D 复制 · Del 删除 · Esc 取消 · Ctrl+S 保存</span>
      <span class="grow"></span>
      <span class="tool-selection" data-testid="tool-selection">{{ selectionInfo || '未选中对象' }}</span>
      <button
        class="tool-btn mini"
        data-testid="dock-reset"
        :class="{ active: isDockCustom }"
        title="重置面板布局：分隔条宽度 / 浮动窗口 / 停靠位置（仅浏览器本地记忆，不改场景）"
        @click="onResetDock"
      >重置布局</button>
    </div>

    <main ref="mainEl" class="studio-main" :style="mainStyle">
      <aside class="left-panel" :class="{ 'dock-drop-target': tabDrag?.over?.dock === 'left' }">
        <template v-if="state.viewMode === 'unified'">
          <ModelLibrary />
          <nav class="tabs tabs-mini left-unified-tabs" data-dock-tabs="left">
            <button data-dock-builtin="1" data-testid="left-tab-scene" :class="{ active: !leftActiveExtra && leftTab === 'scene' }" @click="onLeftBuiltinClick('scene')">
              场景树 <span class="count">{{ (state.scene?.nodes?.length || 0) + uiComponentCount }}</span>
            </button>
            <button data-dock-builtin="1" data-testid="left-tab-assets" :class="{ active: !leftActiveExtra && leftTab === 'assets' }" @click="onLeftBuiltinClick('assets')">
              资源库
            </button>
            <button data-dock-builtin="1" data-testid="left-tab-prefabs" :class="{ active: !leftActiveExtra && leftTab === 'prefabs' }" @click="onLeftBuiltinClick('prefabs')">
              模板 <span class="count">{{ prefabState.items.length }}</span>
            </button>
            <button
              v-for="t in leftTabsView"
              :key="t.id"
              :data-dock-panel="t.id"
              :data-testid="`left-dock-tab-${t.id}`"
              :class="{ active: leftActiveExtra === t.id }"
              :title="`${t.label}（拖动可重新停靠 / 拖出浮动）`"
              @pointerdown="onTabPointerDown(t.id, $event)"
              @click="onTabClick(t.id)"
            >{{ t.label }}</button>
          </nav>
          <div class="left-tab-body">
            <template v-if="leftActiveExtra">
              <div class="panel-body left-dock-panel">
                <component :is="panelComp(leftActiveExtra)" v-if="panelComp(leftActiveExtra)" />
              </div>
            </template>
            <SceneTree v-else-if="state.scene && leftTab === 'scene'" include-components />
            <AssetLibrary v-else-if="leftTab === 'assets'" />
            <PrefabLibrary v-else-if="leftTab === 'prefabs'" />
          </div>
        </template>
        <template v-else-if="state.viewMode === '3d'">
          <nav v-if="leftTabsView.length" class="tabs tabs-mini left-unified-tabs" data-dock-tabs="left">
            <button data-dock-builtin="1" :class="{ active: !leftActiveExtra }" @click="onLeftBuiltinClick('__stack')">模型 / 场景树</button>
            <button
              v-for="t in leftTabsView"
              :key="t.id"
              :data-dock-panel="t.id"
              :data-testid="`left-dock-tab-${t.id}`"
              :class="{ active: leftActiveExtra === t.id }"
              :title="`${t.label}（拖动可重新停靠 / 拖出浮动）`"
              @pointerdown="onTabPointerDown(t.id, $event)"
              @click="onTabClick(t.id)"
            >{{ t.label }}</button>
          </nav>
          <template v-if="leftActiveExtra">
            <div class="left-tab-body">
              <div class="panel-body left-dock-panel">
                <component :is="panelComp(leftActiveExtra)" v-if="panelComp(leftActiveExtra)" />
              </div>
            </div>
          </template>
          <template v-else>
            <div class="panel-head">模型库 <span class="count">{{ state.models?.length || 0 }}</span></div>
            <ModelLibrary />
            <div class="panel-head">场景树 <span class="count">{{ state.scene?.nodes?.length || 0 }}</span></div>
            <SceneTree v-if="state.scene" />
            <div class="panel-head">Prefab 模板 <span class="count">{{ prefabState.items.length }}</span></div>
            <PrefabLibrary />
          </template>
        </template>
        <template v-else>
          <div class="panel-head">2D 资源 <span class="count">{{ uiComponentCount }}</span></div>
          <nav class="tabs tabs-mini" data-dock-tabs="left">
            <button data-dock-builtin="1" :class="{ active: !leftActiveExtra && left2dTab === 'library' }" @click="onLeftBuiltinClick('library')">组件库</button>
            <button data-dock-builtin="1" :class="{ active: !leftActiveExtra && left2dTab === 'layers' }" @click="onLeftBuiltinClick('layers')">图层</button>
            <button data-dock-builtin="1" data-testid="left2d-tab-prefabs" :class="{ active: !leftActiveExtra && left2dTab === 'prefabs' }" @click="onLeftBuiltinClick('prefabs')">模板</button>
            <button
              v-for="t in leftTabsView"
              :key="t.id"
              :data-dock-panel="t.id"
              :data-testid="`left-dock-tab-${t.id}`"
              :class="{ active: leftActiveExtra === t.id }"
              :title="`${t.label}（拖动可重新停靠 / 拖出浮动）`"
              @pointerdown="onTabPointerDown(t.id, $event)"
              @click="onTabClick(t.id)"
            >{{ t.label }}</button>
          </nav>
          <div class="panel-body">
            <template v-if="leftActiveExtra">
              <component :is="panelComp(leftActiveExtra)" v-if="panelComp(leftActiveExtra)" />
            </template>
            <ComponentLibrary v-else-if="left2dTab === 'library'" />
            <LayerList v-else-if="left2dTab === 'layers'" />
            <PrefabLibrary v-else />
          </div>
        </template>
      </aside>

      <div
        class="dock-splitter-v"
        data-testid="split-left"
        title="拖动调整左栏宽度（双击复位）"
        @pointerdown="startSplit('left', $event)"
        @dblclick="resetSplit('left')"
      ></div>

      <section class="center-panel" ref="centerEl">
        <div
          v-show="state.viewMode !== '2d'"
          class="canvas-shell"
          @dragover.prevent="onCanvasDragOver"
          @drop.prevent="onCanvasDrop"
        >
          <canvas ref="canvas" class="render-canvas"></canvas>
          <SceneOverlayEditor v-if="state.viewMode === 'unified'" ref="overlayRef" />
          <div class="canvas-toolbar">
            <template v-if="state.viewMode === 'unified'">
              <button
                data-testid="toggle-2d-layer"
                class="layer-toggle"
                :class="{ active: state.show2dLayer, off: !state.show2dLayer }"
                title="显示/隐藏 2D overlay（隐藏后可直接点选被遮挡的 3D 对象）"
                @click="toggle2dLayer"
              >2D 层</button>
              <button
                data-testid="toggle-3d-layer"
                class="layer-toggle"
                :class="{ active: state.show3dLayer, off: !state.show3dLayer }"
                title="显示/隐藏 3D 内容（只编辑 2D 排版）"
                @click="toggle3dLayer"
              >3D 层</button>
              <button data-testid="focus-2d" class="focus-2d" title="进入纯 2D 大屏精细排版（保留旧版画布编辑器）" @click="switchView('2d')">聚焦 2D</button>
              <span class="divider"></span>
            </template>
            <span class="selected-info" v-if="state.selectedFxId">
              特效 <b class="mono">{{ state.selectedFxId }}</b> · 拖动视口箭头改位置（Esc 取消）
            </span>
            <span class="selected-info" v-else-if="selected3dCount">
              3D 已选 <b>{{ selected3dCount }} 个对象</b>
              <span class="mono">{{ state.selectedIds.slice(0, 3).join(', ') }}{{ selected3dCount > 3 ? '…' : '' }}</span>
            </span>
            <span class="selected-info" v-else-if="selectedComps.length">
              2D 已选 <b>{{ selectedComps[0].name || selectedComps[0].id }}</b>
              <span class="mono">{{ selectedComps[0].id }}</span>
              <span v-if="selectedComps.length > 1" class="dim">+{{ selectedComps.length - 1 }}</span>
            </span>
            <span class="selected-info dim" v-else>
              {{ state.viewMode === 'unified' ? '同屏：点 3D 出 gizmo · 点 2D 出控制框 · Shift 点击多选 · Shift+拖拽框选' : '点击场景树或视口选择节点 · Shift 点击多选' }}
            </span>
          </div>
          <div class="canvas-hint">
            {{ state.viewMode === 'unified'
              ? '同屏编辑 · 2D 空白处点击穿透到 3D · 资源库拖入画布创建组件 · 2D 隐藏后可点选被挡 3D'
              : '左键旋转 · 滚轮缩放 · 右键平移 · Shift+拖拽框选（在空白处起手） · F 聚焦选中' }}
          </div>
        </div>
        <Canvas2DEditor v-if="state.viewMode === '2d'" />
        <PlayOverlay />
        <div
          class="dock-bottom"
          data-testid="dock-bottom"
          :class="{
            'is-auto': bottomDockAuto,
            'is-open': bottomDockOpenClass,
            'dock-drop-target': tabDrag?.over?.dock === 'bottom',
          }"
          :style="bottomDockStyle"
        >
          <div
            v-if="!bottomDockAuto"
            class="dock-resizer-h"
            data-testid="split-console"
            title="拖动调整底部面板高度（双击复位）"
            @pointerdown="startSplit('console', $event)"
            @dblclick="resetSplit('console')"
          ></div>
          <nav v-if="bottomTabsView.length" class="tabs tabs-mini dock-tabs-bottom" data-dock-tabs="bottom">
            <button
              data-dock-console="1"
              data-testid="bottom-tab-console"
              :class="{ active: activeBottom === 'console' }"
              title="Console（内置）"
              @click="onBottomConsoleClick"
            >Console</button>
            <button
              v-for="t in bottomTabsView"
              :key="t.id"
              :data-dock-panel="t.id"
              :data-testid="`bottom-dock-tab-${t.id}`"
              :class="{ active: activeBottom === t.id }"
              :title="`${t.label}（拖动可重新停靠 / 拖出浮动）`"
              @pointerdown="onTabPointerDown(t.id, $event)"
              @click="onTabClick(t.id)"
            >{{ t.label }}</button>
          </nav>
          <div class="dock-bottom-body">
            <ConsolePanel v-show="activeBottom === 'console'" />
            <div v-if="activeBottom !== 'console'" class="panel-body bottom-panel-body">
              <component :is="panelComp(activeBottom)" v-if="panelComp(activeBottom)" />
            </div>
          </div>
        </div>
        <transition name="fade">
          <div v-if="state.message" class="studio-toast" :class="state.messageLevel">{{ state.message }}</div>
        </transition>
        <div v-if="!state.ready" class="canvas-loading">加载场景中…</div>
      </section>

      <div
        class="dock-splitter-v"
        data-testid="split-right"
        title="拖动调整右栏宽度（双击复位）"
        @pointerdown="startSplit('right', $event)"
        @dblclick="resetSplit('right')"
      ></div>

      <aside class="right-panel" :class="{ 'dock-drop-target': tabDrag?.over?.dock === 'right' }">
        <nav class="tabs" data-dock-tabs="right">
          <button
            v-for="t in rightTabsView"
            :key="t.id"
            :data-dock-panel="t.id"
            :class="{ active: activeRight === t.id }"
            :title="`${t.label}（拖动可重排 / 停靠到左栏、底栏 / 拖出浮动窗口）`"
            @pointerdown="onTabPointerDown(t.id, $event)"
            @click="onTabClick(t.id)"
          >{{ t.label }}<span v-if="t.id === 'bindings' && rulesCount" class="tab-badge">{{ rulesCount }}</span><span v-if="t.id === 'twins' && twinState.types.length + twinState.instances.length" class="tab-badge">{{ twinState.types.length }}/{{ twinState.instances.length }}</span><span v-if="t.id === 'validation' && !state.validation.ok" class="tab-dot"></span></button>
        </nav>
        <div class="panel-body" v-if="state.ready">
          <template v-if="activeRight && panelComp(activeRight)">
            <component :is="panelComp(activeRight)" :key="activeRight" />
          </template>
          <div v-else class="dock-empty">
            右侧暂无页签 · 把页签拖回右栏，或点工具条「重置布局」恢复默认
          </div>
        </div>
      </aside>
    </main>

    <!-- 浮动面板窗口（拖出的页签） -->
    <DockFloating
      v-for="w in floatWins"
      :key="w.panel"
      :win="w"
      :title="tabLabel(w.panel)"
      :active="state.tab === w.panel"
      @focus="onFloatFocus(w.panel)"
      @redock="onFloatRedock(w.panel)"
      @dockto="(d) => onFloatDockTo(w.panel, d)"
    >
      <div class="panel-body" v-if="state.ready && panelComp(w.panel)">
        <component :is="panelComp(w.panel)" :key="w.panel" />
      </div>
    </DockFloating>

    <!-- 页签拖拽幽灵 + 停靠插入指示线 -->
    <div
      v-if="tabDrag"
      class="dock-drag-ghost"
      :style="{ left: `${tabDrag.x + 12}px`, top: `${tabDrag.y + 10}px` }"
    >{{ tabLabel(tabDrag.panel) }}</div>
    <div
      v-if="tabDrag && tabDrag.over && tabDrag.over.type === 'dock'"
      class="dock-drop-line"
      :style="{
        left: `${tabDrag.over.lineX}px`,
        top: `${tabDrag.over.top}px`,
        height: `${Math.max(12, tabDrag.over.bottom - tabDrag.over.top)}px`,
      }"
    ></div>

    <footer class="statusbar">
      <span>scene: <b class="mono">{{ state.scene?.id || '—' }}</b></span>
      <span>v{{ state.scene?.version ?? '—' }}</span>
      <span>nodes: {{ state.scene?.nodes?.length || 0 }}</span>
      <span v-if="gltfCount">gltf: {{ gltfCount }}</span>
      <span v-if="modelCount > gltfCount">models: {{ modelCount }}</span>
      <span v-if="auxCount">3D辅助: {{ auxCount }}</span>
      <span>ui: {{ uiComponentCount }}</span>
      <span>bindings: {{ rulesCount }}</span>
      <span>view: {{ state.viewMode === '2d' ? '2D 画布' : state.viewMode === 'unified' ? '同屏编辑' : '3D 场景' }}</span>
      <span data-testid="status-selection">已选: {{ (state.selectedIds || []).length + (state.selectedComponentIds || []).length + (state.selectedFxId ? 1 : 0) }}</span>
      <span>tool: {{ state.tool }} · {{ state.transformSpace }}{{ state.snapEnabled ? ' · 吸附' : '' }}</span>
      <span data-testid="status-history" :title="undoLabel">undo: {{ state.history.index }}/{{ Math.max(0, state.history.depth - 1) }}</span>
      <span>file: <span class="mono">{{ state.file }}</span></span>
      <span class="grow"></span>
      <a :href="runtimeUrl" target="_blank" rel="noopener">打开 Runtime 预览 ↗</a>
      <span class="dim">Studio 仅开发态，不参与开机自启</span>
    </footer>

    <AiAssistant />
    <ScriptEditorModal />
    <AdvancedEditorModal />
    <JsonCodeModal />
    <AdminPanel v-if="authState.showAdmin" @close="authState.showAdmin = false" />
  </div>
</template>
