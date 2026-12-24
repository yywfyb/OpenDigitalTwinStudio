// Studio 编辑器状态与场景操作（scene.schema.json v1.6）
import { reactive, watch, nextTick } from 'vue';
import Ajv2020 from 'ajv/dist/2020.js';
import schema from '@viewer/public/schemas/scene.schema.json';
import { matchPattern } from '@viewer/src/runtime/util.js';
import { detectRenderQuality } from '@viewer/src/runtime/lighting.js';
import { preloadModels } from '@viewer/src/runtime/models.js';
import { checkScriptSyntax, resolveScriptCode } from '@viewer/src/runtime/scriptSandbox.js';
import { tryParseExpression, exprIdentifiers, exprUnsafeMembers } from '@viewer/src/runtime/twinExpr.js';
// 视觉轨 ④ 自定义片段着色器：预设 / 解析 / 语义校验（纯函数模块，与 Runtime、服务端共用）
import {
  SHADER_PRESETS,
  UNIFORM_TYPES,
  declaredCustomUniforms,
  defaultUniformValue,
  findShaderPreset,
  normalizeUniformValue,
  validateCustomShader,
} from '@viewer/src/runtime/shaderSource.js';
import { IS_DEMO, demoLocalSceneUrl, mapAssetUrls } from './demoEnv.js';
import {
  clone,
  collectNodeNames,
  defaultNode,
  nextNodeId,
  defaultRule,
  defaultBatchRule,
  defaultEvent,
  defaultAction,
  defaultParams,
  ensureUi,
  defaultComponent,
  nextComponentId,
  ensureAux,
  defaultModelNode,
  ensureV20,
  modelKindFromFile,
  MODEL_EXT_RE,
  MODEL_FILE_LIMIT,
  POINTCLOUD_FILE_LIMIT,
  MODEL_KEYS,
  KIND_LABELS,
  defaultClipping,
  defaultAnnotation,
  defaultTourPoint,
  defaultEffect,
  ensureV13,
  ensureV15,
  ensureV16,
  ensureV17,
  ensureV18,
  ensureV19,
  ensureOrchestrationConfig,
  defaultVariable,
  defaultOrchestration,
  defaultOrchAction,
  findOrchFlowTemplate,
  ORCH_NODE_PATHS,
  ensureMaterials,
  ensurePostProcessing,
  defaultScriptName,
  DEFAULT_SCRIPT,
  defaultComponentEvent,
  defaultComponentEventAction,
  defaultAnimation,
  defaultAnimationTrack,
  defaultChannelValue,
  isVecChannel,
  isColorChannel,
} from './defaults.js';
import { cloneMaterialDef, materialFromPreset } from './materialCatalog.js';
import { logConsole } from './consoleStore.js';

const ajv = new Ajv2020({ allErrors: true, strict: false });
const validateSchema = ajv.compile(schema);
const validateMaterialItem = ajv.compile({ ...schema.$defs.materialLibraryItem, $defs: schema.$defs });
const validateEffectItem = ajv.compile({ ...schema.$defs.effect, $defs: schema.$defs });
const validatePostProcessing = ajv.compile({ ...schema.$defs.postProcessing, $defs: schema.$defs });
const validateAnimationItem = ajv.compile({ ...schema.$defs.animation, $defs: schema.$defs });

export const state = reactive({
  ready: false,
  scene: null,
  file: 'factory.scene.json',
  sceneList: [],
  models: [],
  textures: [],
  materialId: null,
  selectedId: null,
  selectedIds: [],
  selectedComponentIds: [],
  selectedFxId: null,
  lockedNodes: [],
  viewMode: 'unified',
  show2dLayer: true,
  show3dLayer: true,
  dirty: false,
  saving: false,
  tab: 'node',
  gizmoMode: 'move',
  tool: 'move',
  transformSpace: 'world',
  snapEnabled: false,
  history: { depth: 0, index: 0, label: '', canUndo: false, canRedo: false },
  message: '',
  messageLevel: 'info',
  validation: { ok: true, errors: [], warnings: [] },
  runtimeUrl: 'http://127.0.0.1:5180/?demo=1',
  lastSavedAt: null,
  animationId: null,
  animationPreview: null,
  fxQuality: 'high',
  renderQuality: 'high',
  renderQualityRequested: 'high',
  renderQualityPersist: false,
});

let editor = null;
let suppressDirty = false;
let validateTimer = null;
let envTimer = null;
let messageTimer = null;
let previewMarkerRuns = 0;

export function bindEditor(ed) {
  editor = ed;
  // ③：IBL 贴图异步就绪后刷新渲染态 dataset
  if (editor) editor.onRenderChange = () => publishRenderState();
  // v2：动画预览期间的 marker 事件（Studio 只做提示，动作本身由 Runtime 执行）
  if (editor && typeof editor.setTimelineListener === 'function') {
    editor.setTimelineListener((type, payload) => {
      if (type !== 'marker') return;
      previewMarkerRuns += 1;
      const t = Math.round((Number(payload && payload.t) || 0) * 1000) / 1000;
      const name = (payload && payload.name) || '';
      const prev = state.animationPreview || { id: (payload && payload.id) || null, status: 'playing', t: 0 };
      state.animationPreview = {
        ...prev,
        id: prev.id || (payload && payload.id) || null,
        marker: name || String(t),
        markerT: t,
        markerTs: Date.now(),
      };
      document.body.dataset.animationPreview = JSON.stringify(state.animationPreview);
      document.body.dataset.animationPreviewMarker = JSON.stringify({
        id: (payload && payload.id) || null,
        t,
        name,
        actions: Array.isArray(payload && payload.actions) ? payload.actions.length : 0,
        count: previewMarkerRuns,
      });
      document.body.dataset.animationPreviewMarkerRuns = String(previewMarkerRuns);
    });
  }
}

export function getEditor() {
  return editor;
}

export function snapshot() {
  return state.scene ? clone(state.scene) : null;
}

// ======== P4-M3：命令历史（Undo/Redo，快照式，≥50 步） ========
// 场景 JSON 深监听 + 防抖提交：任何写入（gizmo/Inspector/2D 拖拽/面板）都会生成一条命令；
// markUndoLabel 可为下一次提交命名（如「移动 tank01」）。撤销/重做时整体回放并重建视口。
const HISTORY_MAX = 60;
let historyStates = [];
let historyLabels = [];
let historySelections = [];
let historyCursor = -1;
let pendingUndoLabel = '';
let historyTimer = null;
let historySuppress = false;
let historyBusy = false;

export function markUndoLabel(label) {
  const s = String(label || '').trim();
  if (s && !pendingUndoLabel) pendingUndoLabel = s;
}

function captureSelection() {
  return {
    ids: [...(state.selectedIds || [])],
    compIds: [...(state.selectedComponentIds || [])],
  };
}

function publishHistory() {
  const label = historyLabels[historyCursor] || '';
  state.history = {
    depth: historyStates.length,
    index: historyCursor,
    label,
    canUndo: historyCursor > 0,
    canRedo: historyCursor >= 0 && historyCursor < historyStates.length - 1,
  };
  if (typeof document !== 'undefined' && document.body) {
    const b = document.body.dataset;
    b.undoDepth = String(Math.max(0, historyCursor));
    b.undoLabel = label;
    b.undoCanUndo = state.history.canUndo ? '1' : '0';
    b.undoCanRedo = state.history.canRedo ? '1' : '0';
  }
}

export function clearHistory(json = state.scene) {
  historyStates = json ? [clone(json)] : [];
  historyLabels = json ? ['初始状态'] : [];
  historySelections = json ? [captureSelection()] : [];
  historyCursor = json ? 0 : -1;
  pendingUndoLabel = '';
  publishHistory();
}

function historySchedule() {
  if (historySuppress || suppressDirty || !state.scene) return;
  clearTimeout(historyTimer);
  historyTimer = setTimeout(() => {
    if (!historySuppress) historyCommit();
  }, 280);
}

function historyCommit() {
  if (!state.scene || historyCursor < 0) return;
  let current;
  try { current = JSON.stringify(state.scene); } catch { return; }
  if (JSON.stringify(historyStates[historyCursor]) === current) {
    pendingUndoLabel = '';
    return;
  }
  const label = pendingUndoLabel || '修改属性';
  historyStates.splice(historyCursor + 1);
  historyLabels.splice(historyCursor + 1);
  historySelections.splice(historyCursor + 1);
  historyStates.push(clone(state.scene));
  historyLabels.push(label);
  historySelections.push(captureSelection());
  while (historyStates.length > HISTORY_MAX + 1) {
    historyStates.shift();
    historyLabels.shift();
    historySelections.shift();
  }
  historyCursor = historyStates.length - 1;
  pendingUndoLabel = '';
  logConsole('cmd', `命令：${label}`, { source: 'history' });
  publishHistory();
}

async function historyGoto(index, kind) {
  if (historyBusy) return false;
  if (index < 0 || index >= historyStates.length || index === historyCursor) return false;
  historyBusy = true;
  historySuppress = true;
  suppressDirty = true;
  // 撤销：离开的状态就是被撤销的命令；重做：目标状态的标签才是被重做的命令
  const commandLabel = (kind === 'redo' ? historyLabels[index] : historyLabels[historyCursor]) || '';
  try {
    historyCursor = index;
    state.scene = clone(historyStates[index]);
    const sel = historySelections[index] || { ids: [], compIds: [] };
    const known = new Set((state.scene.nodes || []).map((n) => n.id));
    state.selectedIds = (sel.ids || []).filter((id) => known.has(id));
    state.selectedId = state.selectedIds.length ? state.selectedIds[state.selectedIds.length - 1] : null;
    state.selectedComponentIds = (sel.compIds || []).filter((id) => !!findComponent(id));
    state.dirty = true;
    if (state.selectedComponentIds.length) state.tab = 'component';
    else if (state.selectedIds.length) state.tab = 'node';
    await nextTick();
    const ed = editor;
    if (ed) {
      try { await preloadModels(ed.scene, state.scene); } catch (_) { /* 占位兜底 */ }
      try { ed.rebuildEnvironment(state.scene.environment || {}); } catch (_) { /* ignore */ }
      // 撤销/重做后特效可能已不存在：清理失效的特效定位
      if (state.selectedFxId && !(state.scene.effects || []).some((fx) => fx && fx.id === state.selectedFxId)) {
        state.selectedFxId = null;
      }
      ed.build(snapshot(), { resetCamera: false });
      ed.select(state.selectedIds.length ? state.selectedIds : null);
      if (state.selectedFxId) ed.selectEffect?.(state.selectedFxId);
    }
    validateNow();
  } finally {
    historySuppress = false;
    suppressDirty = false;
    historyBusy = false;
    pendingUndoLabel = '';
  }
  publishHistory();
  const action = kind === 'undo' ? '撤销' : '重做';
  logConsole('cmd', `${action}：${commandLabel || '命令'}`, { source: 'history' });
  setMessage(`${action}完成（剩余 ${Math.max(0, historyCursor)} 步可撤销）`, 'info', 2200);
  return true;
}

// 立即撤销/重做前先把防抖中的变更提交成快照，避免“刚实例化就 Ctrl+Z”丢步
function flushPendingHistory() {
  if (!historyTimer) return;
  clearTimeout(historyTimer);
  historyTimer = null;
  historyCommit();
}

export async function undo() {
  flushPendingHistory();
  if (historyCursor <= 0) return false;
  return historyGoto(historyCursor - 1, 'undo');
}

export async function redo() {
  flushPendingHistory();
  if (historyCursor >= historyStates.length - 1) return false;
  return historyGoto(historyCursor + 1, 'redo');
}

export function historyInfo() {
  return { ...state.history, labels: historyLabels.slice() };
}

watch(() => state.scene, () => historySchedule(), { deep: true });

export function setMessage(text, level = 'info', ttl = 5000) {
  state.message = text;
  state.messageLevel = level;
  if (level === 'error' || level === 'warning') logConsole(level === 'warning' ? 'warn' : 'error', text, { source: 'studio' });
  clearTimeout(messageTimer);
  if (ttl > 0) messageTimer = setTimeout(() => { if (state.message === text) state.message = ''; }, ttl);
}

watch(() => state.scene, () => {
  if (suppressDirty || !state.scene) return;
  state.dirty = true;
  clearTimeout(validateTimer);
  validateTimer = setTimeout(validateNow, 250);
}, { deep: true });

export async function refreshSceneList() {
  try {
    const res = await fetch('/api/scenes', { cache: 'no-store' });
    const data = await res.json();
    if (data.ok) state.sceneList = data.scenes;
  } catch (e) {
    setMessage('场景列表加载失败：' + e.message, 'error');
  }
}

export async function loadSceneFile(file) {
  setMessage('加载场景 ' + file + ' …');
  const res = await fetch('/api/scene?file=' + encodeURIComponent(file), { cache: 'no-store' });
  const data = await res.json();
  if (!res.ok || !data.ok) {
    setMessage('加载失败：' + (data.error || res.status), 'error');
    return false;
  }
  await applyScene(data.scene, data.file || file, { dirty: false });
  if (data.scenes) state.sceneList = data.scenes;
  setMessage('已加载 ' + (data.file || file), 'info', 2500);
  return true;
}

export async function applyScene(json, file, { dirty = false, keepHistory = false } = {}) {
  suppressDirty = true;
  state.scene = json;
  state.file = file;
  // ③ 场景可携带默认渲染质量（environment.renderQuality，含 auto）；URL ?renderQuality 仍优先
  const sceneRQ = json && json.environment && json.environment.renderQuality;
  if (['auto', 'low', 'medium', 'high'].includes(sceneRQ)) {
    state.renderQualityRequested = sceneRQ;
    state.renderQualityPersist = true;
    state.renderQuality = sceneRQ === 'auto' ? detectRenderQuality().quality : sceneRQ;
  } else {
    state.renderQualityRequested = 'high';
    state.renderQualityPersist = false;
    state.renderQuality = 'high';
  }
  state.selectedId = null;
  state.selectedIds = [];
  state.selectedComponentIds = [];
  state.selectedFxId = null;
  state.show2dLayer = true;
  state.show3dLayer = true;
  state.dirty = dirty;
  state.ready = true;
  await nextTick();
  validateNow();
  let built = true;
  try {
    if (editor) {
      // glTF 模型先预加载（容器缓存），再同步构建节点
      try { await preloadModels(editor.scene, json); } catch (_) { /* 失败走占位兜底 */ }
      editor.setRenderQuality?.(state.renderQuality);
      editor.load(snapshot());
      editor.setContentVisible?.(state.show3dLayer);
      publishRenderState();
    }
  } catch (e) {
    built = false;
    setMessage('场景构建失败：' + e.message, 'error', 0);
  }
  suppressDirty = false;
  if (!keepHistory) clearHistory(json);
  return built;
}

// ======== P4-M3：3D 选择（支持 Shift/Ctrl 追加、锁定） ========
export function isNodeLocked(id) {
  return (state.lockedNodes || []).includes(id);
}

export function toggleNodeLock(id) {
  if (!id) return;
  const set = new Set(state.lockedNodes || []);
  if (set.has(id)) {
    set.delete(id);
    setMessage(`已解锁 ${id}`, 'info', 1800);
  } else {
    set.add(id);
    if (state.selectedIds.includes(id)) {
      state.selectedIds = state.selectedIds.filter((x) => x !== id);
      state.selectedId = state.selectedIds.length ? state.selectedIds[state.selectedIds.length - 1] : null;
      editor?.select(state.selectedIds.length ? state.selectedIds : null);
    }
    setMessage(`已锁定 ${id}（不可选中/变换）`, 'info', 1800);
  }
  state.lockedNodes = [...set];
  if (typeof document !== 'undefined' && document.body) {
    document.body.dataset.lockedNodes = JSON.stringify(state.lockedNodes);
  }
}

export function selectNode(id, { additive = false } = {}) {
  // 同一时间只有一种选中对象：选 3D 时清空 2D 选择与特效定位
  state.selectedComponentIds = [];
  if (state.selectedFxId) {
    state.selectedFxId = null;
    editor?.selectEffect?.(null);
  }
  if (!id) {
    state.selectedIds = [];
    state.selectedId = null;
    editor?.select(null);
    return;
  }
  if (isNodeLocked(id)) {
    setMessage(`节点 ${id} 已锁定，先解锁再选择`, 'warning', 2500);
    return;
  }
  if (additive) {
    const set = new Set(state.selectedIds || []);
    if (set.has(id)) set.delete(id);
    else set.add(id);
    state.selectedIds = [...set];
  } else {
    state.selectedIds = [id];
  }
  state.selectedId = state.selectedIds.length ? state.selectedIds[state.selectedIds.length - 1] : null;
  if (state.selectedId) state.tab = 'node';
  editor?.select(state.selectedIds.length ? state.selectedIds : null);
}

export function selectNodes(ids = []) {
  state.selectedComponentIds = [];
  if (state.selectedFxId) {
    state.selectedFxId = null;
    editor?.selectEffect?.(null);
  }
  state.selectedIds = [...new Set(ids)].filter((id) => state.scene?.nodes?.some((n) => n.id === id) && !isNodeLocked(id));
  state.selectedId = state.selectedIds.length ? state.selectedIds[state.selectedIds.length - 1] : null;
  if (state.selectedId) state.tab = 'node';
  editor?.select(state.selectedIds.length ? state.selectedIds : null);
}

// 框选回调（EditorScene → 过滤锁定节点）
export function selectFromBox(ids = [], { additive = false } = {}) {
  if (!ids.length) return;
  const next = additive ? [...new Set([...(state.selectedIds || []), ...ids])] : ids;
  selectNodes(next);
}

export function focusedIds() {
  return [...(state.selectedIds || [])];
}

export function setTool(tool) {
  const mode = tool === 'select' ? 'none' : tool;
  state.tool = mode === 'none' ? 'select' : mode;
  setGizmoMode(mode);
}

export function setGizmoMode(mode) {
  // 特效定位中只支持位移：旋转/缩放工具自动钳制为移动（与 EditorScene 内 position-only gizmo 一致）
  if (state.selectedFxId && mode !== 'none' && mode !== 'move') mode = 'move';
  state.gizmoMode = mode;
  state.tool = mode === 'none' ? 'select' : mode;
  editor?.setGizmoMode(mode);
}

export function setTransformSpace(space) {
  state.transformSpace = space === 'local' ? 'local' : 'world';
  editor?.setTransformSpace(state.transformSpace);
}

export function toggleSnap() {
  state.snapEnabled = !state.snapEnabled;
  editor?.setSnap(state.snapEnabled);
}

export function focusSelection() {
  return editor?.focusSelection?.() || false;
}

export function translateSelection(delta = [0, 0, 0]) {
  const ids = [...(state.selectedIds || [])];
  if (!ids.length) return [];
  const list = editor?.translateSelection?.(delta) || [];
  if (!list.length) return [];
  markUndoLabel(ids.length > 1 ? `移动 ${ids.length} 个对象` : `移动 ${ids[0]}`);
  syncNodesTransform(list);
  return list;
}

function transformDiffKind(prev = {}, next = {}) {
  for (const k of ['position', 'rotation', 'scaling']) {
    const a = prev[k] || [];
    const b = next[k] || [];
    if (a.length !== b.length || a.some((v, i) => Math.abs(v - b[i]) > 0.00005)) {
      return k === 'position' ? '移动' : k === 'rotation' ? '旋转' : '缩放';
    }
  }
  return '变换';
}

export function syncNodeTransform(id, transform) {
  const node = state.scene?.nodes.find((n) => n.id === id);
  if (!node) return;
  const prev = node.transform || {};
  const same = ['position', 'rotation', 'scaling'].every((k) => {
    const a = prev[k] || [];
    const b = transform[k] || [];
    return a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 0.00005);
  });
  if (same) return;
  markUndoLabel(`${transformDiffKind(prev, transform)} ${id}`);
  node.transform = { ...prev, ...transform };
}

// 多选 gizmo 拖拽结束：一次命令写回全部节点
export function syncNodesTransform(list = []) {
  if (!Array.isArray(list) || !list.length) return;
  let changed = false;
  for (const item of list) {
    if (!item || !item.id || !item.transform) continue;
    const node = state.scene?.nodes.find((n) => n.id === item.id);
    if (!node) continue;
    node.transform = { ...(node.transform || {}), ...item.transform };
    changed = true;
  }
  if (changed && !pendingUndoLabel) {
    markUndoLabel(list.length > 1 ? `变换 ${list.length} 个对象` : `变换 ${list[0].id}`);
  }
}

export function setTransformAxis(id, group, axis, value) {
  const node = state.scene?.nodes.find((n) => n.id === id);
  if (!node) return;
  markUndoLabel(`修改变换 ${id}`);
  node.transform = node.transform || {};
  const fallback = group === 'scaling' ? [1, 1, 1] : [0, 0, 0];
  const arr = [...(node.transform[group] || fallback)];
  arr[axis] = Number(value) || 0;
  node.transform[group] = arr;
  editor?.applyTransform(clone(node));
}

export function setVisible(id, visible) {
  const node = state.scene?.nodes.find((n) => n.id === id);
  if (!node) return;
  markUndoLabel(`${visible ? '显示' : '隐藏'} ${id}`);
  node.visible = !!visible;
  editor?.applyVisibility(clone(node));
}

export function setMaterialField(id, key, value) {
  const node = state.scene?.nodes.find((n) => n.id === id);
  if (!node) return;
  node.material = { ...(node.material || {}), [key]: value };
  editor?.applyMaterial(clone(node));
}

export function clearMaterial(id) {
  const node = state.scene?.nodes.find((n) => n.id === id);
  if (!node) return;
  delete node.material;
  editor?.build(snapshot(), { resetCamera: false });
  if (state.selectedFxId) editor?.selectEffect?.(state.selectedFxId);
  else if (state.selectedId) editor?.select(state.selectedId);
  setMessage('已清除材质覆盖并重建场景', 'info', 2500);
}

// ======== 材质库 / 纹理 / 后处理（schema v1.6） ========
export function materials() {
  return state.scene?.materials || [];
}

export function findMaterial(id) {
  return materials().find((m) => m.id === id) || null;
}

export function materialUsage(id) {
  return (state.scene?.nodes || []).filter((n) => n.materialRef === id);
}

function applyMaterialToEditor(mat) {
  if (!mat) return;
  editor?.applyLibraryMaterial(mat.id, clone(mat));
}

function materialItemErrors(def) {
  if (!validateMaterialItem(def)) {
    return (validateMaterialItem.errors || []).slice(0, 10).map((e) => ({
      path: e.instancePath || '/',
      message: e.message || '材质 schema 错误',
    }));
  }
  return [];
}

async function textureExists(url) {
  if (!url) return true;
  // 只认纹理路径字符串；scale / uScale / vScale 等数值参数不是纹理
  if (typeof url !== 'string') return true;
  const u = url;
  // 演示版：Studio 在站点子路径下，纹理引用形如 ../assets/textures/x.png（仍指向公共纹理目录）
  const prefixOk = IS_DEMO
    ? (u.startsWith('/assets/') || u.startsWith('../assets/'))
    : u.startsWith('/assets/');
  if (!prefixOk || u.replace(/^\.\.\//, '').includes('..')) return false;
  try {
    const res = await fetch(url, { method: 'HEAD', cache: 'no-store' });
    return res.ok;
  } catch {
    return false;
  }
}

async function missingMaterialTextures(def) {
  const missing = [];
  for (const [role, url] of Object.entries(def.textures || {})) {
    if (!url || typeof url !== 'string') continue;
    if (!(await textureExists(url))) missing.push({ role, url });
  }
  return missing;
}

export async function refreshTextures() {
  try {
    const res = await fetch('/api/textures', { cache: 'no-store' });
    const data = await res.json();
    if (data.ok) state.textures = data.textures || [];
  } catch (e) {
    setMessage('纹理列表加载失败：' + e.message, 'error');
  }
}

export async function uploadTextureFile(file, name = '') {
  if (!file) return null;
  const q = name || file.name || '纹理';
  const res = await fetch('/api/textures?name=' + encodeURIComponent(q), {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: file,
  });
  const data = await res.json();
  if (!res.ok || !data.ok) {
    setMessage('纹理上传失败：' + (data.error || res.status), 'error', 5000);
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  state.textures = data.textures || state.textures;
  setMessage(`已上传纹理 ${data.texture?.name || file.name}`, 'info', 3000);
  return data.texture;
}

export async function deleteTexture(id) {
  const res = await fetch('/api/textures?id=' + encodeURIComponent(id), { method: 'DELETE' });
  const data = await res.json();
  if (!res.ok || !data.ok) {
    setMessage('删除纹理失败：' + (data.error || res.status), 'error', 4000);
    return false;
  }
  state.textures = data.textures || [];
  setMessage('已删除纹理', 'info', 2500);
  return true;
}

export function createMaterialFromPreset(key, { assign = true, select = true } = {}) {
  const s = state.scene;
  if (!s) return null;
  const list = ensureMaterials(s);
  const def = materialFromPreset(s, key);
  if (!def) return null;
  list.push(def);
  markUndoLabel(`新建材质 ${def.name || def.id}`);
  if (select) state.materialId = def.id;
  if (assign && state.selectedId) assignMaterialToNode(state.selectedId, def.id);
  validateNow();
  setMessage(`已创建材质「${def.name}」（${def.type.toUpperCase()}）`, 'info', 2500);
  return def;
}

// 新建 NodeMaterial 材质：先用官方默认图（CreateDefault）生成可解析的序列化数据，
// 后续在 NME 里替换为自定义图。
export async function createNodeMaterialMaterial(name = 'NodeMaterial') {
  const s = state.scene;
  if (!s) return null;
  ensureV16(s);
  try {
    const { NodeMaterialCreateDefault } = await import('@babylonjs/core/Materials/Node/nodeMaterial.js');
    const tmp = NodeMaterialCreateDefault(`nme-tmp-${Date.now().toString(36)}`, getEditor()?.scene || null);
    const data = tmp.serialize();
    tmp.dispose();
    const used = new Set((s.materials || []).map((m) => m.id));
    let id = 'mat-nodematerial';
    let i = 2;
    while (used.has(id)) { id = `mat-nodematerial-${i}`; i += 1; }
    const def = {
      id,
      name: `${name} ${id}`,
      type: 'node',
      params: {},
      textures: {},
      nodeMaterial: data,
    };
    ensureMaterials(s).push(def);
    markUndoLabel(`新建材质 ${def.name}`);
    state.materialId = id;
    applyMaterialToEditor(def);
    validateNow();
    setMessage('已新建 NodeMaterial（默认图），点「NME 高级编辑」开始搭图', 'info', 3500);
    return def;
  } catch (e) {
    setMessage('创建 NodeMaterial 失败：' + e.message, 'error', 5000);
    return null;
  }
}

export function duplicateMaterial(id) {
  const s = state.scene;
  const src = findMaterial(id);
  if (!s || !src) return null;
  const def = cloneMaterialDef(s, src);
  ensureMaterials(s).push(def);
  markUndoLabel(`复制材质 ${def.name || def.id}`);
  state.materialId = def.id;
  validateNow();
  return def;
}

export function renameMaterial(id, name) {
  const mat = findMaterial(id);
  if (!mat) return false;
  const next = String(name || '').trim();
  if (!next) return false;
  mat.name = next.slice(0, 80);
  markUndoLabel(`重命名材质 ${mat.id}`);
  validateNow();
  return true;
}

export function deleteMaterial(id) {
  const s = state.scene;
  if (!s) return false;
  const used = materialUsage(id);
  if (used.length) {
    setMessage(`材质仍被 ${used.length} 个节点引用（${used.map((n) => n.id).join(', ')}），请先解除引用`, 'warning', 5000);
    return false;
  }
  const before = s.materials?.length || 0;
  markUndoLabel(`删除材质 ${id}`);
  s.materials = (s.materials || []).filter((m) => m.id !== id);
  if (state.materialId === id) state.materialId = s.materials[0]?.id || null;
  validateNow();
  return s.materials.length !== before;
}

export function setMaterialParam(id, key, value) {
  const mat = findMaterial(id);
  if (!mat) return;
  ensureV16(state.scene);
  markUndoLabel(`修改材质 ${mat.name || id} · ${key}`);
  mat.params = { ...(mat.params || {}), [key]: value };
  applyMaterialToEditor(mat);
}

export function setMaterialType(id, type) {
  const mat = findMaterial(id);
  if (!mat || !['pbr', 'standard', 'node'].includes(type)) return;
  if (type === 'node' && !mat.nodeMaterial) return;
  ensureV16(state.scene);
  markUndoLabel(`修改材质类型 ${mat.id}`);
  mat.type = type;
  applyMaterialToEditor(mat);
}

export function setMaterialTexture(id, role, url) {
  const mat = findMaterial(id);
  if (!mat) return;
  ensureV16(state.scene);
  markUndoLabel(`修改纹理 ${mat.id} · ${role}`);
  mat.textures = { ...(mat.textures || {}) };
  if (url) mat.textures[role] = url;
  else delete mat.textures[role];
  applyMaterialToEditor(mat);
}

export function assignMaterialToNode(nodeId, materialId) {
  const s = state.scene;
  const node = s?.nodes.find((n) => n.id === nodeId);
  const mat = findMaterial(materialId);
  if (!node || !mat) return false;
  ensureV16(s);
  node.materialRef = materialId;
  markUndoLabel(`绑定材质 ${mat.id} → ${nodeId}`);
  // 编辑视口的 json 是构建时快照，先同步引用再重应用，否则 applyLibraryMaterial 找不到归属节点
  if (editor) editor.json = snapshot();
  // materialRef 优先，旧字段保留但不再生效；显式提示避免误解
  applyMaterialToEditor(mat);
  state.materialId = materialId;
  validateNow();
  setMessage(`节点 ${nodeId} 已引用材质「${mat.name}」`, 'info', 2500);
  return true;
}

export function clearNodeMaterialRef(nodeId) {
  const node = state.scene?.nodes.find((n) => n.id === nodeId);
  if (!node) return;
  markUndoLabel(`解除材质引用 ${nodeId}`);
  delete node.materialRef;
  editor?.build(snapshot(), { resetCamera: false });
  if (state.selectedFxId) editor?.selectEffect?.(state.selectedFxId);
  else if (state.selectedId) editor?.select(state.selectedId);
  validateNow();
  setMessage('已解除材质引用并恢复节点默认材质', 'info', 2500);
}

export function setNodePostProcessingEnabled(enabled) {
  const cfg = ensurePostProcessing(state.scene);
  cfg.enabled = !!enabled;
  markUndoLabel(`切换后期 ${cfg.enabled ? '开启' : '关闭'}`);
  editor?.applyAux(snapshot());
  validateNow();
}

export function setPostProcessingField(path, value) {
  const cfg = ensurePostProcessing(state.scene);
  const parts = String(path || '').split('.').filter(Boolean);
  if (!parts.length) return;
  let obj = cfg;
  for (let i = 0; i < parts.length - 1; i++) {
    obj[parts[i]] = obj[parts[i]] || {};
    obj = obj[parts[i]];
  }
  obj[parts[parts.length - 1]] = value;
  markUndoLabel(`修改后期 ${path}`);
  editor?.applyAux(snapshot());
  validateNow();
}

function failApply(errors) {
  const list = Array.isArray(errors) ? errors : [{ path: '/', message: String(errors) }];
  setMessage('代码模式校验失败：' + list.map((e) => `${e.path} ${e.message}`).join('；'), 'error', 6000);
  return { ok: false, errors: list };
}

// ======== 视觉轨 ④ 自定义片段着色器（material.shader） ========
export function shaderPresets() {
  return SHADER_PRESETS;
}

// 校验单个材质（schema + shader 语义），供代码模式 / 面板复用
export function materialShaderErrors(def) {
  if (!def || !def.shader) return [];
  return validateCustomShader(def.shader).errors.map((e) => ({ path: `/shader${e.path || ''}`, message: e.message }));
}

// 从预设新建着色器材质（PBR 基底 + shader 覆盖），默认赋给选中节点
export function createShaderMaterialFromPreset(key, { assign = true, select = true, name } = {}) {
  const s = state.scene;
  const preset = findShaderPreset(key);
  if (!s || !preset) return null;
  ensureV16(s);
  const list = ensureMaterials(s);
  const used = new Set(list.map((m) => m.id));
  let id = `mat-shader-${preset.key}`;
  let i = 2;
  while (used.has(id)) { id = `mat-shader-${preset.key}-${i}`; i += 1; }
  const def = {
    id,
    name: name || `着色器 · ${preset.name}`,
    type: 'pbr',
    params: { baseColor: '#2a3442', metallic: 0.3, roughness: 0.5, emissiveColor: '#000000', emissiveIntensity: 1, alpha: preset.alpha ?? 1 },
    textures: {},
    shader: {
      enabled: true,
      preset: preset.key,
      fragment: preset.fragment,
      uniforms: clone(preset.uniforms),
    },
  };
  list.push(def);
  markUndoLabel(`新建着色器材质 ${def.name}`);
  if (select) state.materialId = def.id;
  applyMaterialToEditor(def);
  if (assign && state.selectedId) assignMaterialToNode(state.selectedId, def.id);
  validateNow();
  setMessage(`已创建自定义着色器材质「${def.name}」（${preset.name}）`, 'info', 2500);
  return def;
}

export function setMaterialShaderEnabled(id, enabled) {
  const mat = findMaterial(id);
  if (!mat || !mat.shader) return false;
  markUndoLabel(`自定义着色器 ${enabled ? '启用' : '停用'} · ${mat.name || id}`);
  mat.shader = { ...mat.shader, enabled: !!enabled };
  applyMaterialToEditor(mat);
  validateNow();
  return true;
}

// 为当前材质应用预设（覆盖 fragment 与 uniforms，启用着色器）
export function applyMaterialShaderPreset(id, key) {
  const mat = findMaterial(id);
  const preset = findShaderPreset(key);
  if (!mat || !preset) return false;
  ensureV16(state.scene);
  markUndoLabel(`应用着色器预设 ${preset.name} · ${mat.name || id}`);
  mat.shader = {
    enabled: true,
    preset: preset.key,
    fragment: preset.fragment,
    uniforms: clone(preset.uniforms),
  };
  applyMaterialToEditor(mat);
  validateNow();
  setMessage(`已为材质「${mat.name || id}」应用着色器预设「${preset.name}」`, 'info', 2500);
  return true;
}

// 应用片段源码：按源码里的 `uniform <type> <name>;` 同步 uniforms（已有值保留，新声明默认 0），
// 校验不通过时不写入（返回 errors，面板保留旧源码）。
export function applyMaterialShaderFragment(id, code) {
  const mat = findMaterial(id);
  if (!mat) return { ok: false, errors: [{ path: '/fragment', message: '材质不存在' }] };
  const text = String(code ?? '');
  const prev = mat.shader && typeof mat.shader === 'object' ? mat.shader : {};
  const prevUniforms = prev.uniforms && typeof prev.uniforms === 'object' ? prev.uniforms : {};
  const nextUniforms = {};
  const allDecl = [...declaredCustomUniforms(text), ...declaredCustomUniforms(typeof prev.vertex === 'string' ? prev.vertex : '')];
  const seenDecl = new Set();
  for (const d of allDecl) {
    if (seenDecl.has(d.name)) continue;
    seenDecl.add(d.name);
    const old = prevUniforms[d.name];
    const len = d.array ? d.arrayLen : 0;
    nextUniforms[d.name] = {
      type: d.type,
      value: old && old.type === d.type ? normalizeUniformValue(d.type, old.value, len) : defaultUniformValue(d.type, len),
      ...(old && old.bind ? { bind: clone(old.bind) } : {}),
    };
  }
  const next = {
    ...prev,
    enabled: prev.enabled !== false,
    fragment: text,
    uniforms: nextUniforms,
  };
  if (prev.preset && text !== (findShaderPreset(prev.preset)?.fragment || '')) next.preset = 'custom';
  const check = validateCustomShader(next);
  if (check.errors.length) return { ok: false, errors: check.errors };
  ensureV16(state.scene);
  markUndoLabel(`修改着色器源码 · ${mat.name || id}`);
  mat.shader = next;
  applyMaterialToEditor(mat);
  validateNow();
  setMessage('已应用着色器源码（记得保存 scene.json）', 'info', 2500);
  return { ok: true, warnings: check.warnings };
}

// 应用自定义顶点源码（空字符串 = 恢复内置固定顶点模板）；校验不通过时不写入
export function applyMaterialShaderVertex(id, code) {
  const mat = findMaterial(id);
  if (!mat || !mat.shader) return { ok: false, errors: [{ path: '/vertex', message: '材质没有自定义着色器' }] };
  const text = String(code ?? '');
  const prev = { ...mat.shader };
  const next = { ...prev };
  if (text.trim()) next.vertex = text;
  else delete next.vertex;
  const check = validateCustomShader(next);
  if (check.errors.length) return { ok: false, errors: check.errors };
  ensureV16(state.scene);
  markUndoLabel(`修改顶点着色器 · ${mat.name || id}`);
  mat.shader = next;
  applyMaterialToEditor(mat);
  validateNow();
  setMessage(text.trim() ? '已应用顶点着色器源码' : '已恢复内置顶点模板', 'info', 2500);
  return { ok: true, warnings: check.warnings };
}

export function setMaterialShaderUniform(id, name, value) {
  const mat = findMaterial(id);
  const u = mat?.shader?.uniforms?.[name];
  if (!mat || !u) return false;
  let nextValue;
  if (u.type === 'sampler2D') {
    nextValue = String(value ?? '').trim();
  } else {
    const src = String(mat.shader.fragment || '') + '\n' + String(mat.shader.vertex || '');
    const d = declaredCustomUniforms(src).find((x) => x.name === name);
    nextValue = normalizeUniformValue(u.type, value, d && d.array ? d.arrayLen : 0);
  }
  markUndoLabel(`修改着色器参数 ${name} · ${mat.name || id}`);
  mat.shader = {
    ...mat.shader,
    uniforms: { ...mat.shader.uniforms, [name]: { ...u, value: nextValue } },
  };
  applyMaterialToEditor(mat);
  return true;
}

// 设置 / 清除 uniform 的遥测·孪生体数据绑定 source（空字符串 = 解除绑定）
export function setMaterialShaderUniformBind(id, name, source) {
  const mat = findMaterial(id);
  const u = mat?.shader?.uniforms?.[name];
  if (!mat || !u) return false;
  const src = String(source ?? '').trim();
  markUndoLabel(`修改着色器绑定 ${name} · ${mat.name || id}`);
  const next = { ...u };
  if (src) next.bind = { ...(u.bind && typeof u.bind === 'object' ? u.bind : {}), source: src };
  else delete next.bind;
  mat.shader = {
    ...mat.shader,
    uniforms: { ...mat.shader.uniforms, [name]: next },
  };
  applyMaterialToEditor(mat);
  validateNow();
  return true;
}

export function clearMaterialShader(id) {
  const mat = findMaterial(id);
  if (!mat || !mat.shader) return false;
  markUndoLabel(`移除自定义着色器 · ${mat.name || id}`);
  delete mat.shader;
  applyMaterialToEditor(mat);
  validateNow();
  setMessage(`已移除材质「${mat.name || id}」的自定义着色器，回退默认渲染`, 'info', 2500);
  return true;
}

// 代码模式：材质 JSON（保持 id 不变；校验 schema + 纹理可达）
export async function applyMaterialJson(id, text) {
  let def;
  try {
    def = JSON.parse(text);
  } catch (e) {
    return failApply([{ path: '/', message: 'JSON 解析失败：' + e.message }]);
  }
  if (!def || typeof def !== 'object' || Array.isArray(def)) {
    return failApply([{ path: '/', message: '材质必须是 JSON 对象' }]);
  }
  if (String(def.id) !== String(id)) {
    return failApply([{ path: '/id', message: '材质 id 不可在代码模式中修改（请用复制功能创建新材质）' }]);
  }
  const errors = materialItemErrors(def);
  if (errors.length) return failApply(errors);
  if (def.shader) {
    const shaderErrs = validateCustomShader(def.shader).errors;
    if (shaderErrs.length) {
      return failApply(shaderErrs.map((e) => ({ path: `/shader${e.path || ''}`, message: e.message })));
    }
  }
  const missing = await missingMaterialTextures(def);
  if (missing.length) {
    return failApply(missing.map((m) => ({ path: `/textures/${m.role}`, message: `纹理不存在：${m.url}` })));
  }
  const s = state.scene;
  const idx = (s.materials || []).findIndex((m) => m.id === id);
  if (idx < 0) return failApply([{ path: '/id', message: `材质不存在：${id}` }]);
  ensureV16(s);
  s.materials[idx] = def;
  markUndoLabel(`应用材质 JSON ${def.name || def.id}`);
  applyMaterialToEditor(def);
  validateNow();
  setMessage(`已应用材质 JSON「${def.name || def.id}」`, 'info', 3000);
  return { ok: true };
}

export function applyNodeMaterialFromEditor(id, data) {
  const mat = findMaterial(id);
  if (!mat) return false;
  let obj;
  try {
    obj = typeof data === 'string' ? JSON.parse(data) : data;
  } catch (e) {
    setMessage('NME 数据解析失败：' + e.message, 'error', 5000);
    return false;
  }
  if (!obj || typeof obj !== 'object') return false;
  ensureV16(state.scene);
  mat.type = 'node';
  mat.nodeMaterial = obj;
  applyMaterialToEditor(mat);
  validateNow();
  setMessage(`已保存 NodeMaterial「${mat.name}」`, 'info', 3000);
  return true;
}

// 代码模式：单个特效 JSON（id 不可变；挂载节点/自定义粒子结构必须有效）
export function applyEffectJson(id, text) {
  let fx;
  try {
    fx = JSON.parse(text);
  } catch (e) {
    return failApply([{ path: '/', message: 'JSON 解析失败：' + e.message }]);
  }
  if (!fx || typeof fx !== 'object' || Array.isArray(fx)) {
    return failApply([{ path: '/', message: '特效必须是 JSON 对象' }]);
  }
  if (String(fx.id) !== String(id)) {
    return failApply([{ path: '/id', message: '特效 id 不可在代码模式中修改' }]);
  }
  const errs = [];
  if (!validateEffectItem(fx)) {
    for (const e of (validateEffectItem.errors || []).slice(0, 10)) {
      errs.push({ path: e.instancePath || '/', message: e.message });
    }
  }
  const nodeIds = new Set((state.scene?.nodes || []).map((n) => n.id));
  if (fx.node && !nodeIds.has(fx.node)) errs.push({ path: '/node', message: `挂载节点不存在：${fx.node}` });
  if (fx.type === 'custom' && (!fx.nodeParticleSystemSet || typeof fx.nodeParticleSystemSet !== 'object')) {
    errs.push({ path: '/nodeParticleSystemSet', message: 'custom 特效缺少 NodeParticleSystemSet 序列化对象' });
  }
  effectParamIssues(fx, '', errs);
  if (errs.length) return failApply(errs);
  const list = state.scene.effects || [];
  const idx = list.findIndex((x) => x.id === id);
  if (idx < 0) return failApply([{ path: '/id', message: `特效不存在：${id}` }]);
  if (fx.type === 'custom') ensureV16(state.scene);
  list[idx] = fx;
  applyAuxToEditor();
  validateNow();
  setMessage(`已应用特效 JSON（${fx.type}）`, 'info', 3000);
  return { ok: true };
}

// 代码模式：后处理 JSON
export function applyPostProcessingJson(text) {
  let cfg;
  try {
    cfg = JSON.parse(text);
  } catch (e) {
    return failApply([{ path: '/', message: 'JSON 解析失败：' + e.message }]);
  }
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) {
    return failApply([{ path: '/', message: 'postProcessing 必须是 JSON 对象' }]);
  }
  if (!validatePostProcessing(cfg)) {
    return failApply((validatePostProcessing.errors || []).slice(0, 10).map((e) => ({
      path: e.instancePath || '/',
      message: e.message || 'schema 错误',
    })));
  }
  ensureV16(state.scene);
  state.scene.postProcessing = cfg;
  editor?.applyAux(snapshot());
  validateNow();
  setMessage('已应用后处理 JSON', 'info', 3000);
  return { ok: true };
}

async function createDefaultNodeParticleData() {
  const { NodeParticleSystemSet } = await import('@babylonjs/core/Particles/Node/index.js');
  const set = NodeParticleSystemSet.CreateDefault(`fx-custom-${Date.now().toString(36)}`);
  // Babylon 9.39 的 setToDefault 只登记 _systemBlocks，不填 attachedBlocks，
  // 直接 serialize() 会得到空 blocks；这里从系统块回溯注册全部节点后再序列化。
  for (const system of set.systemBlocks || []) set._initializeBlock?.(system);
  const data = set.serialize();
  set.dispose();
  return data;
}

export async function addCustomParticleEffect() {
  const s = state.scene;
  if (!s) return null;
  ensureV16(s);
  try {
    const fx = defaultEffect('custom');
    fx.node = state.selectedId || '';
    fx.nodeParticleSystemSet = await createDefaultNodeParticleData();
    s.effects = s.effects || [];
    s.effects.push(fx);
    applyAuxToEditor();
    validateNow();
    setMessage('已添加自定义粒子（NPE），可在高级编辑器中调整', 'info', 3000);
    return fx;
  } catch (e) {
    setMessage('创建自定义粒子失败：' + e.message, 'error', 5000);
    return null;
  }
}

// 已有内置特效 → 自定义 NPE（生成默认图，可在 NPE 中改造）
export async function convertEffectToCustom(id) {
  const s = state.scene;
  const fx = (s?.effects || []).find((x) => x.id === id);
  if (!s || !fx) return false;
  ensureV16(s);
  try {
    fx.type = 'custom';
    fx.nodeParticleSystemSet = await createDefaultNodeParticleData();
    applyAuxToEditor();
    validateNow();
    setMessage('已转为自定义粒子（NPE 默认图）', 'info', 3000);
    return true;
  } catch (e) {
    setMessage('转换自定义粒子失败：' + e.message, 'error', 5000);
    return false;
  }
}

export function applyEffectFromEditor(id, data) {
  const list = state.scene?.effects || [];
  const fx = list.find((x) => x.id === id);
  if (!fx) return false;
  let obj;
  try {
    obj = typeof data === 'string' ? JSON.parse(data) : data;
  } catch (e) {
    setMessage('NPE 数据解析失败：' + e.message, 'error', 5000);
    return false;
  }
  if (!obj || typeof obj !== 'object') return false;
  ensureV16(state.scene);
  fx.type = 'custom';
  fx.nodeParticleSystemSet = obj;
  applyAuxToEditor();
  validateNow();
  setMessage('已保存 NodeParticleSystemSet', 'info', 3000);
  return true;
}

export function applyEnvironmentSoon() {
  clearTimeout(envTimer);
  envTimer = setTimeout(() => {
    editor?.rebuildEnvironment(snapshot()?.environment || {});
    publishRenderState();
  }, 120);
}

// ③ 光照/阴影/渲染质量：预览档位（仅影响预览与 dataset；默认不写 scene.json，勾选持久化后写 environment.renderQuality）
export function setRenderQuality(quality) {
  const q = ['auto', 'low', 'medium', 'high'].includes(String(quality)) ? String(quality) : 'high';
  state.renderQualityRequested = q;
  state.renderQuality = q === 'auto' ? detectRenderQuality().quality : q;
  if (state.renderQualityPersist && state.scene) {
    state.scene.environment = state.scene.environment || {};
    state.scene.environment.renderQuality = q;
    state.dirty = true;
  }
  editor?.setRenderQuality?.(state.renderQuality);
  publishRenderState();
}

export function setRenderQualityPersist(persist) {
  state.renderQualityPersist = !!persist;
  if (!state.scene) return;
  state.scene.environment = state.scene.environment || {};
  if (state.renderQualityPersist) state.scene.environment.renderQuality = state.renderQualityRequested;
  else delete state.scene.environment.renderQuality;
  state.dirty = true;
}

// ③：把编辑场景的渲染态（IBL / 阴影 / 灯光 / 辉光 / 点光阴影 / 后处理）发布到 dataset，供无头验证与排查
export function publishRenderState() {
  document.body.dataset.renderQuality = state.renderQuality;
  document.body.dataset.renderQualityRequested = state.renderQualityRequested || state.renderQuality;
  const info = editor?.renderState?.();
  if (!info) return;
  document.body.dataset.shadows = info.shadows ? JSON.stringify(info.shadows) : 'off';
  document.body.dataset.pointShadows = info.pointShadows ? JSON.stringify(info.pointShadows) : 'off';
  document.body.dataset.ibl = info.ibl && info.ibl.enabled ? JSON.stringify(info.ibl) : 'off';
  document.body.dataset.lights = JSON.stringify(info.lights || {});
  document.body.dataset.glow = info.glow ? JSON.stringify(info.glow) : 'off';
  document.body.dataset.renderState = JSON.stringify(info);
}

export function applyCameraNow() {
  editor?.applyCamera(snapshot()?.camera || {});
}

export function captureCameraView() {
  const cfg = editor?.captureCamera();
  if (!cfg) return;
  state.scene.camera = { ...(state.scene.camera || {}), ...cfg };
  state.dirty = true;
  setMessage('已捕获当前视角到 camera 字段', 'info', 2500);
}

export function setCameraField(key, value) {
  state.scene.camera = state.scene.camera || { type: 'arcRotate' };
  state.scene.camera[key] = value;
  applyCameraNow();
}

export function setCameraTarget(axis, value) {
  state.scene.camera = state.scene.camera || { type: 'arcRotate' };
  const target = [...(state.scene.camera.target || [0, 0, 0])];
  target[axis] = Number(value) || 0;
  state.scene.camera.target = target;
  applyCameraNow();
}

export function addNode(kind) {
  if (!state.scene) return;
  const id = nextNodeId(state.scene, kind);
  const node = defaultNode(kind, id);
  const selected = state.scene.nodes.find((n) => n.id === state.selectedId);
  if (selected?.kind === 'group') node.parent = selected.id;
  markUndoLabel(`添加节点 ${id}`);
  state.scene.nodes.push(node);
  state.selectedIds = [id];
  state.selectedId = id;
  state.tab = 'node';
  rebuildScene();
  validateNow();
  setMessage(`已添加节点 ${id}（${kind}）`, 'info', 2500);
}

function duplicateNodeDef(node) {
  const copy = clone(node);
  copy.id = nextNodeId(state.scene, node.kind);
  copy.name = `${node.name || node.id} 副本`;
  const pos = [...(copy.transform?.position || [0, 0, 0])];
  pos[0] += 3;
  copy.transform = { ...(copy.transform || {}), position: pos };
  return copy;
}

// 复制选中（3D 多选 + 2D 多选，可撤销）
export function duplicateSelection() {
  if (!state.scene) return [];
  const ids = [...(state.selectedIds || [])];
  const compIds = [...(state.selectedComponentIds || [])];
  if (!ids.length && !compIds.length) return [];
  const created = [];
  if (ids.length) {
    markUndoLabel(ids.length > 1 ? `复制 ${ids.length} 个节点` : `复制节点 ${ids[0]}`);
    const copies = [];
    for (const id of ids) {
      const node = state.scene.nodes.find((n) => n.id === id);
      if (!node) continue;
      copies.push(duplicateNodeDef(node));
    }
    state.scene.nodes.push(...copies);
    created.push(...copies.map((c) => c.id));
    state.selectedIds = created.slice();
    state.selectedId = created.length ? created[created.length - 1] : null;
    state.selectedComponentIds = [];
    state.tab = 'node';
    rebuildScene();
  } else {
    const ui = ensureUi(state.scene);
    markUndoLabel(compIds.length > 1 ? `复制 ${compIds.length} 个组件` : `复制组件 ${compIds[0]}`);
    const copies = [];
    for (const id of compIds) {
      const comp = findComponent(id);
      if (!comp) continue;
      const copy = clone(comp);
      copy.id = nextComponentId(state.scene);
      copy.name = `${comp.name || comp.id} 副本`;
      copy.x = (comp.x || 0) + 20;
      copy.y = (comp.y || 0) + 20;
      copies.push(copy);
    }
    ui.components.push(...copies);
    created.push(...copies.map((c) => c.id));
    state.selectedComponentIds = created.slice();
    state.selectedId = null;
    state.tab = 'component';
  }
  validateNow();
  setMessage(`已复制 ${created.length} 个对象`, 'info', 2500);
  return created;
}

export function duplicateSelected() {
  return duplicateSelection();
}

// 删除选中（3D 多选 + 子节点级联 + 2D 多选，可撤销）
export function deleteSelection() {
  if (!state.scene) return 0;
  const ids = [...(state.selectedIds || [])];
  const compIds = [...(state.selectedComponentIds || [])];
  if (!ids.length && !compIds.length) return 0;
  let removedNodes = 0;
  let removedComps = 0;
  if (ids.length) {
    markUndoLabel(ids.length > 1 ? `删除 ${ids.length} 个节点` : `删除节点 ${ids[0]}`);
    const remove = new Set(ids);
    let grew = true;
    while (grew) {
      grew = false;
      for (const n of state.scene.nodes || []) {
        if (n.parent && remove.has(n.parent) && !remove.has(n.id)) {
          remove.add(n.id);
          grew = true;
        }
      }
    }
    removedNodes = remove.size;
    state.scene.nodes = (state.scene.nodes || []).filter((n) => !remove.has(n.id));
    const under = (t) => {
      const text = String(t || '');
      for (const id of remove) {
        if (text === id || text.startsWith(id + '.')) return true;
      }
      return false;
    };
    state.scene.bindings = state.scene.bindings || {};
    state.scene.bindings.rules = (state.scene.bindings.rules || []).filter((r) => !under(r.target?.node));
    state.scene.ui = state.scene.ui || {};
    state.scene.ui.overlays = (state.scene.ui.overlays || []).filter((o) => !remove.has(o.anchor));
    state.selectedIds = [];
    state.selectedId = null;
  }
  if (compIds.length) {
    markUndoLabel(compIds.length > 1 ? `删除 ${compIds.length} 个组件` : `删除组件 ${compIds[0]}`);
    const set = new Set(compIds);
    const before = (state.scene.ui?.components || []).length;
    state.scene.ui.components = (state.scene.ui.components || []).filter((c) => !set.has(c.id));
    removedComps = before - state.scene.ui.components.length;
    state.selectedComponentIds = [];
    if (!state.selectedIds.length) state.tab = 'canvas2d';
  }
  logConsole('event', `删除 ${removedNodes} 个节点 / ${removedComps} 个组件（可 Ctrl+Z 撤销）`, {
    nodeId: ids[0] || '',
    componentId: compIds[0] || '',
  });
  rebuildScene();
  validateNow();
  setMessage(`已删除 ${removedNodes} 个节点${removedComps ? `、${removedComps} 个组件` : ''}`, 'info', 2500);
  return removedNodes + removedComps;
}

export function deleteSelected() {
  return deleteSelection();
}

export function rebuildScene() {
  const json = snapshot();
  if (!json) return;
  const ed = editor;
  if (!ed) return;
  (async () => {
    try { await preloadModels(ed.scene, json); } catch (_) { /* 失败走占位兜底 */ }
    ed.build(json, { resetCamera: false });
    if (state.selectedFxId && (json.effects || []).some((fx) => fx && fx.id === state.selectedFxId)) ed.selectEffect?.(state.selectedFxId);
    else if (state.selectedId) ed.select(state.selectedId);
  })();
}

export function addRule() {
  state.scene.bindings = state.scene.bindings || {};
  state.scene.bindings.rules = state.scene.bindings.rules || [];
  state.scene.bindings.rules.push(defaultRule('spin', state.scene));
  validateNow();
}

export function addBatchRule() {
  state.scene.bindings = state.scene.bindings || {};
  state.scene.bindings.batchRules = state.scene.bindings.batchRules || [];
  state.scene.bindings.batchRules.push(defaultBatchRule('heat'));
  validateNow();
}

export function removeRule(rule) {
  const list = state.scene.bindings?.rules || [];
  const i = list.indexOf(rule);
  if (i >= 0) list.splice(i, 1);
  validateNow();
}

export function removeBatchRule(rule) {
  const list = state.scene.bindings?.batchRules || [];
  const i = list.indexOf(rule);
  if (i >= 0) list.splice(i, 1);
  validateNow();
}

export function changeRuleType(rule, type) {
  rule.type = type;
  rule.params = defaultParams(type);
  validateNow();
}

export function batchPreview(rule) {
  if (!state.scene) return [];
  const pattern = rule.match?.entityPattern || '*';
  const template = rule.target?.nodeTemplate || '';
  const known = collectNodeNames(state.scene);
  const out = [];
  for (const node of state.scene.nodes) {
    if (!node.entityRef || !matchPattern(pattern, node.entityRef)) continue;
    const target = template.replaceAll('{root}', node.id).replaceAll('{entity}', node.entityRef);
    out.push({ entity: node.entityRef, nodeId: node.id, target, exists: known.has(target) });
  }
  return out;
}

export function addEvent(triggerType = 'click') {
  state.scene.events = state.scene.events || [];
  state.scene.events.push(defaultEvent(triggerType));
  validateNow();
}

export function removeEvent(evt) {
  const list = state.scene.events || [];
  const i = list.indexOf(evt);
  if (i >= 0) list.splice(i, 1);
  validateNow();
}

export function addAction(evt, type = 'toast') {
  evt.actions = evt.actions || [];
  evt.actions.push(defaultAction(type));
  if (['selectNode', 'highlightNode', 'flyTo'].includes(type)) ensureV15(state.scene);
  if (type === 'script') ensureV13(state.scene);
  validateNow();
}

export function removeAction(evt, action) {
  const i = evt.actions.indexOf(action);
  if (i >= 0) evt.actions.splice(i, 1);
  validateNow();
}

export function changeActionType(action, type) {
  const fresh = defaultAction(type);
  for (const key of Object.keys(action)) delete action[key];
  Object.assign(action, fresh);
  if (type === 'script') ensureV13(state.scene);
  if (['selectNode', 'highlightNode', 'flyTo'].includes(type)) ensureV15(state.scene);
  validateNow();
}

// ======== 脚本动作 + scripts 复用表（schema v1.3） ========
export function scriptEntries() {
  const table = state.scene?.scripts || {};
  return Object.keys(table).map((id) => ({ id, code: table[id] }));
}

export function ensureScripts() {
  if (!state.scene) return null;
  ensureV13(state.scene);
  state.scene.scripts = state.scene.scripts || {};
  return state.scene.scripts;
}

export function addScriptEntry(code = DEFAULT_SCRIPT) {
  const scripts = ensureScripts();
  if (!scripts) return null;
  const id = defaultScriptName(state.scene);
  scripts[id] = code;
  validateNow();
  return id;
}

export function renameScriptEntry(oldId, newId) {
  const scripts = state.scene?.scripts;
  if (!scripts || !(oldId in scripts)) return false;
  const name = String(newId || '').trim();
  if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(name) || (name !== oldId && name in scripts)) return false;
  if (name === oldId) return true;
  scripts[name] = scripts[oldId];
  delete scripts[oldId];
  for (const evt of state.scene.events || []) {
    for (const a of evt.actions || []) {
      if (a.type === 'script' && a.scriptId === oldId) a.scriptId = name;
    }
  }
  for (const comp of state.scene.ui?.components || []) {
    for (const evt of comp.events || []) {
      for (const a of evt.actions || []) {
        if (a.type === 'script' && a.scriptId === oldId) a.scriptId = name;
      }
    }
  }
  validateNow();
  return true;
}

export function removeScriptEntry(id) {
  const scripts = state.scene?.scripts;
  if (!scripts || !(id in scripts)) return;
  delete scripts[id];
  for (const evt of state.scene.events || []) {
    for (const a of evt.actions || []) {
      if (a.type === 'script' && a.scriptId === id) delete a.scriptId;
    }
  }
  for (const comp of state.scene.ui?.components || []) {
    for (const evt of comp.events || []) {
      for (const a of evt.actions || []) {
        if (a.type === 'script' && a.scriptId === id) delete a.scriptId;
      }
    }
  }
  validateNow();
}

// 动作来源切换：内联脚本 ↔ scripts 表引用
export function setScriptSource(action, source) {
  if (!state.scene) return;
  ensureV13(state.scene);
  if (source === 'ref') {
    const scripts = ensureScripts();
    if (!Object.keys(scripts).length) {
      const id = addScriptEntry();
      if (id) action.scriptId = id;
    } else {
      action.scriptId = Object.keys(scripts)[0];
    }
    delete action.script;
  } else {
    action.script = action.script || DEFAULT_SCRIPT;
    delete action.scriptId;
  }
  validateNow();
}

// ======== 2D 自由画布（schema v1.1） ========
// unified：同屏编辑（默认，3D + 2D overlay）；3d / 2d：保留原有专用视图
export function setViewMode(mode) {
  state.viewMode = mode === '2d' ? '2d' : mode === 'unified' ? 'unified' : '3d';
  if (state.viewMode === '2d') {
    // 聚焦 2D 时释放 3D 选中，避免 gizmo/高亮残留在隐藏画布
    state.selectedId = null;
    state.selectedIds = [];
    if (state.selectedFxId) {
      state.selectedFxId = null;
      editor?.selectEffect?.(null);
    }
    editor?.select(null);
    if (!['component', 'canvas2d', 'bindings', 'events', 'validation', 'json'].includes(state.tab)) {
      state.tab = state.selectedComponentIds.length ? 'component' : 'canvas2d';
    }
  } else if (state.viewMode === '3d') {
    state.selectedComponentIds = [];
    if (['component', 'canvas2d'].includes(state.tab)) {
      state.tab = state.selectedId ? 'node' : 'validation';
    }
  } else if (state.selectedComponentIds.length) {
    state.tab = 'component';
  } else if (state.selectedId) {
    state.tab = 'node';
  }
}

// 图层显隐：2D 隐藏时点击穿透到 3D；3D 隐藏时保留 2D 可编辑
export function set2dLayerVisible(visible) {
  state.show2dLayer = !!visible;
  if (!state.show2dLayer) {
    state.selectedComponentIds = [];
    if (['component', 'canvas2d'].includes(state.tab)) {
      state.tab = state.selectedId ? 'node' : 'validation';
    }
  }
}

export function set3dLayerVisible(visible) {
  state.show3dLayer = !!visible;
  editor?.setContentVisible(state.show3dLayer);
  if (!state.show3dLayer) {
    state.selectedId = null;
    state.selectedIds = [];
    if (state.selectedFxId) {
      state.selectedFxId = null;
      editor?.selectEffect?.(null);
    }
    editor?.select(null);
    if (['node', 'env', 'aux3d'].includes(state.tab)) {
      state.tab = state.selectedComponentIds.length ? 'component' : 'validation';
    }
  }
}

export function toggle2dLayer() {
  set2dLayerVisible(!state.show2dLayer);
}

export function toggle3dLayer() {
  set3dLayerVisible(!state.show3dLayer);
}

export function components() {
  return state.scene?.ui?.components || [];
}

export function findComponent(id) {
  return components().find((c) => c.id === id) || null;
}

export function selectedComponents() {
  const set = new Set(state.selectedComponentIds);
  return components().filter((c) => set.has(c.id));
}

export function selectComponent(id, { additive = false, keepGroup = false } = {}) {
  // 从纯 3D 视图点选 2D 时切回旧 2D 画布；同屏编辑保持 unified
  if (state.viewMode === '3d') state.viewMode = '2d';
  // 2D/3D 选择互斥
  state.selectedId = null;
  state.selectedIds = [];
  if (state.selectedFxId) {
    state.selectedFxId = null;
    editor?.selectEffect?.(null);
  }
  editor?.select(null);
  if (!id) {
    state.selectedComponentIds = [];
    state.tab = 'canvas2d';
    return;
  }
  const comp = findComponent(id);
  if (!comp) return;
  let ids = [id];
  if (!additive && !keepGroup && comp.groupId) {
    ids = components().filter((c) => c.groupId === comp.groupId).map((c) => c.id);
  }
  if (additive) {
    const set = new Set(state.selectedComponentIds);
    for (const x of ids) {
      if (set.has(x)) set.delete(x);
      else set.add(x);
    }
    ids = [...set];
  }
  state.selectedComponentIds = ids;
  state.tab = ids.length ? 'component' : 'canvas2d';
}

export function selectComponents(ids = []) {
  if (state.viewMode === '3d') state.viewMode = '2d';
  state.selectedId = null;
  state.selectedIds = [];
  if (state.selectedFxId) {
    state.selectedFxId = null;
    editor?.selectEffect?.(null);
  }
  editor?.select(null);
  state.selectedComponentIds = [...new Set(ids)].filter((id) => !!findComponent(id));
  state.tab = state.selectedComponentIds.length ? 'component' : 'canvas2d';
}

export function ensureCanvas() {
  return ensureUi(state.scene);
}

export function setCanvasField(key, value) {
  const ui = ensureUi(state.scene);
  markUndoLabel(`修改画布 ${key}`);
  ui.canvas[key] = value;
  validateNow();
}

export function addComponent(type, pos = null) {
  if (!state.scene) return null;
  const ui = ensureUi(state.scene);
  const canvas = ui.canvas;
  const meta = { w: 320, h: 180 };
  const comp = defaultComponent(state.scene, type, 0, 0);
  const w = comp.w || meta.w;
  const h = comp.h || meta.h;
  let x = pos && Number.isFinite(pos.x) ? pos.x - w / 2 : 40;
  let y = pos && Number.isFinite(pos.y) ? pos.y - h / 2 : 60;
  x = Math.max(0, Math.min((canvas.width || 1920) - w, x));
  y = Math.max(0, Math.min((canvas.height || 1080) - h, y));
  comp.x = Math.round(x);
  comp.y = Math.round(y);
  markUndoLabel(`添加组件 ${comp.type}`);
  ui.components.push(comp);
  selectComponent(comp.id);
  validateNow();
  setMessage(`已添加 2D 组件 ${comp.id}（${comp.type}）`, 'info', 2500);
  return comp;
}

export function addComponentAt(type, x, y) {
  return addComponent(type, { x, y });
}

// 资源库统一入口：基础组件 / 图表预设 / 图片（内置图标、背景、上传资产）
export function addAssetComponent(asset, pos = null) {
  if (!state.scene || !asset) return null;
  if (asset.kind === 'component') return addComponent(asset.type, pos);
  const ui = ensureUi(state.scene);
  const canvas = ui.canvas;
  let comp;
  if (asset.kind === 'preset') {
    comp = defaultComponent(state.scene, asset.type, 0, 0);
    comp.name = asset.name || comp.name;
    comp.config = { ...(comp.config || {}), ...clone(asset.config || {}) };
    if (Array.isArray(asset.bindings)) comp.bindings = clone(asset.bindings);
  } else {
    comp = defaultComponent(state.scene, 'image', 0, 0);
    comp.name = asset.name || comp.name;
    comp.config = { ...(comp.config || {}), src: asset.src || '', fit: asset.fit || 'contain' };
    comp.bindings = [];
  }
  if (Number(asset.w) > 0) comp.w = Number(asset.w);
  if (Number(asset.h) > 0) comp.h = Number(asset.h);
  const w = comp.w || 320;
  const h = comp.h || 200;
  let x = pos && Number.isFinite(pos.x) ? pos.x - w / 2 : 40;
  let y = pos && Number.isFinite(pos.y) ? pos.y - h / 2 : 60;
  x = Math.max(0, Math.min((canvas.width || 1920) - w, x));
  y = Math.max(0, Math.min((canvas.height || 1080) - h, y));
  comp.x = Math.round(x);
  comp.y = Math.round(y);
  markUndoLabel(`拖入资源 ${asset.name || asset.type}`);
  ui.components.push(comp);
  selectComponent(comp.id);
  validateNow();
  setMessage(`已添加资源 ${comp.id}（${asset.name || asset.type}）`, 'info', 2500);
  return comp;
}

export function syncComponentGeometry(id, geo = {}) {
  const comp = findComponent(id);
  if (!comp || comp.locked) return;
  const before = JSON.stringify([comp.x, comp.y, comp.w, comp.h, comp.rotation]);
  for (const key of ['x', 'y', 'w', 'h', 'rotation']) {
    if (typeof geo[key] === 'number' && Number.isFinite(geo[key])) {
      comp[key] = key === 'rotation'
        ? Math.round(geo[key] * 10) / 10
        : Math.round(geo[key]);
    }
  }
  if (comp.w < 8) comp.w = 8;
  if (comp.h < 8) comp.h = 8;
  if (JSON.stringify([comp.x, comp.y, comp.w, comp.h, comp.rotation]) !== before) {
    markUndoLabel(`调整组件布局 ${id}`);
  }
}

export function setComponentField(id, key, value) {
  const comp = findComponent(id);
  if (!comp) return;
  if (key === 'id') {
    const next = String(value || '').trim();
    if (!next || findComponent(next)) return;
    comp.id = next;
    state.selectedComponentIds = state.selectedComponentIds.map((x) => (x === id ? next : x));
    return;
  }
  comp[key] = value;
}

export function changeComponentType(id, type) {
  const comp = findComponent(id);
  if (!comp) return;
  comp.type = type;
  comp.config = {};
  // 导入默认配置（defaultComponent 会生成对应 config/style）
  const fresh = defaultComponent(state.scene, type, comp.x, comp.y);
  comp.config = fresh.config;
  if (type === 'text' || type === 'image') comp.bindings = [];
  if (!Array.isArray(comp.bindings)) comp.bindings = [];
  validateNow();
}

export function setComponentStyleField(id, key, value) {
  const comp = findComponent(id);
  if (!comp) return;
  comp.style = comp.style || {};
  comp.style[key] = value;
}

export function setComponentConfigField(id, key, value) {
  const comp = findComponent(id);
  if (!comp) return;
  comp.config = comp.config || {};
  comp.config[key] = value;
}

export function addComponentBinding(id) {
  const comp = findComponent(id);
  if (!comp) return;
  comp.bindings = comp.bindings || [];
  comp.bindings.push({ entity: 'Motor-01', key: 'rpm', label: '', unit: '', color: '#4fd1ff' });
}

export function removeComponentBinding(id, index) {
  const comp = findComponent(id);
  if (!comp || !Array.isArray(comp.bindings)) return;
  comp.bindings.splice(index, 1);
}

export function setComponentBindingField(id, index, key, value) {
  const comp = findComponent(id);
  const b = comp?.bindings?.[index];
  if (!b) return;
  b[key] = value;
}

// P2.5-M1：跟随选中实体（binding.entity = '$selection'）
export function setComponentBindingFollow(id, index, follow) {
  const comp = findComponent(id);
  const b = comp?.bindings?.[index];
  if (!b) return;
  ensureV15(state.scene);
  b.entity = follow ? '$selection' : 'Motor-01';
  if (!b.key) b.key = 'rpm';
  validateNow();
}

// P2.5-M1：2D 组件事件编辑
export function addComponentEvent(id, triggerType = 'click') {
  const comp = findComponent(id);
  if (!comp) return null;
  ensureV15(state.scene);
  comp.events = Array.isArray(comp.events) ? comp.events : [];
  const evt = defaultComponentEvent(triggerType, state.scene);
  comp.events.push(evt);
  validateNow();
  return evt;
}

export function removeComponentEvent(id, eventId) {
  const comp = findComponent(id);
  if (!comp?.events) return;
  comp.events = comp.events.filter((e) => e.id !== eventId);
  validateNow();
}

export function addComponentEventAction(id, eventId, type = 'selectNode') {
  const evt = findComponent(id)?.events?.find((e) => e.id === eventId);
  if (!evt) return;
  ensureV15(state.scene);
  if (type === 'script') ensureV13(state.scene);
  evt.actions = evt.actions || [];
  evt.actions.push(defaultComponentEventAction(type));
  validateNow();
}

export function removeComponentEventAction(id, eventId, index) {
  const evt = findComponent(id)?.events?.find((e) => e.id === eventId);
  if (!evt?.actions) return;
  evt.actions.splice(index, 1);
  validateNow();
}

export function changeComponentEventActionType(id, eventId, index, type) {
  const evt = findComponent(id)?.events?.find((e) => e.id === eventId);
  const action = evt?.actions?.[index];
  if (!action) return;
  ensureV15(state.scene);
  if (type === 'script') ensureV13(state.scene);
  const fresh = defaultComponentEventAction(type);
  for (const key of Object.keys(action)) delete action[key];
  Object.assign(action, fresh);
  validateNow();
}

export function removeComponents(ids = state.selectedComponentIds) {
  if (!state.scene?.ui?.components) return;
  const set = new Set(ids);
  if (!set.size) return;
  markUndoLabel(set.size > 1 ? `删除 ${set.size} 个组件` : `删除组件 ${[...set][0]}`);
  state.scene.ui.components = state.scene.ui.components.filter((c) => !set.has(c.id));
  state.selectedComponentIds = state.selectedComponentIds.filter((id) => !set.has(id));
  if (!state.selectedComponentIds.length) state.tab = 'canvas2d';
  validateNow();
  setMessage(`已删除 ${set.size} 个 2D 组件`, 'info', 2500);
}

export function duplicateComponents(ids = state.selectedComponentIds) {
  if (!state.scene?.ui?.components) return;
  const list = state.scene.ui.components;
  const copies = [];
  for (const id of ids) {
    const src = list.find((c) => c.id === id);
    if (!src) continue;
    const copy = clone(src);
    copy.id = nextComponentId(state.scene, src.type);
    copy.name = `${src.name || src.id} 副本`;
    copy.x = (src.x || 0) + 24;
    copy.y = (src.y || 0) + 24;
    copy.zIndex = (src.zIndex || 0) + 1;
    list.push(copy);
    copies.push(copy.id);
  }
  if (copies.length) selectComponents(copies);
  validateNow();
}

function normalizeZOrder() {
  const list = [...(state.scene?.ui?.components || [])].sort((a, b) => (a.zIndex || 0) - (b.zIndex || 0));
  list.forEach((c, i) => { c.zIndex = i + 1; });
}

export function layerAction(action) {
  if (!state.scene?.ui?.components) return;
  const sel = new Set(state.selectedComponentIds);
  if (!sel.size) return;
  const ordered = [...state.scene.ui.components].sort((a, b) => (a.zIndex || 0) - (b.zIndex || 0));
  if (action === 'front') {
    const picked = ordered.filter((c) => sel.has(c.id));
    const rest = ordered.filter((c) => !sel.has(c.id));
    ordered.length = 0;
    ordered.push(...rest, ...picked);
  } else if (action === 'back') {
    const picked = ordered.filter((c) => sel.has(c.id));
    const rest = ordered.filter((c) => !sel.has(c.id));
    ordered.length = 0;
    ordered.push(...picked, ...rest);
  } else if (action === 'up') {
    for (let i = ordered.length - 2; i >= 0; i--) {
      if (sel.has(ordered[i].id) && !sel.has(ordered[i + 1].id)) {
        [ordered[i], ordered[i + 1]] = [ordered[i + 1], ordered[i]];
      }
    }
  } else if (action === 'down') {
    for (let i = 1; i < ordered.length; i++) {
      if (sel.has(ordered[i].id) && !sel.has(ordered[i - 1].id)) {
        [ordered[i], ordered[i - 1]] = [ordered[i - 1], ordered[i]];
      }
    }
  }
  ordered.forEach((c, i) => { c.zIndex = i + 1; });
  normalizeZOrder();
}

export function groupSelected() {
  const list = selectedComponents();
  if (list.length < 2) {
    setMessage('至少选择两个组件才能成组', 'warning', 2500);
    return null;
  }
  const gid = `grp-${Date.now().toString(36)}`;
  for (const c of list) c.groupId = gid;
  setMessage(`已组合 ${list.length} 个组件（${gid}）`, 'info', 2500);
  return gid;
}

export function ungroupSelected() {
  const list = selectedComponents();
  for (const c of list) delete c.groupId;
  if (list.length) setMessage('已取消分组', 'info', 2500);
}

export function toggleLockSelected() {
  const list = selectedComponents();
  const allLocked = list.length > 0 && list.every((c) => c.locked);
  for (const c of list) c.locked = !allLocked;
}

export function toggleComponentVisible(id) {
  const comp = findComponent(id);
  if (comp) comp.visible = comp.visible === false;
}

export function toggleComponentLock(id) {
  const comp = findComponent(id);
  if (comp) comp.locked = !comp.locked;
}

// ======== 模型库（schema v1.2 glTF；v2.0 扩展 obj/stl/fbx/pointcloud） ========
export async function refreshModels() {
  try {
    const res = await fetch('/api/models', { cache: 'no-store' });
    const data = await res.json();
    if (data.ok) state.models = data.models || [];
  } catch (e) {
    setMessage('模型列表加载失败：' + e.message, 'error');
  }
}

export async function uploadModelFile(file) {
  const name = file?.name || '';
  const kind = modelKindFromFile(name);
  if (!MODEL_EXT_RE.test(name) || !kind) {
    setMessage('仅支持 .glb/.gltf/.obj/.stl/.fbx 模型或 .ply/.pcd/.las 点云文件', 'error', 4000);
    return null;
  }
  const limit = kind === 'pointcloud' ? POINTCLOUD_FILE_LIMIT : MODEL_FILE_LIMIT;
  if (file.size > limit) {
    setMessage(`文件超过 ${Math.round(limit / 1024 / 1024)}MB 限制（${kind === 'pointcloud' ? '点云' : '模型'}）`, 'error', 4000);
    return null;
  }
  try {
    const res = await fetch('/api/models?file=' + encodeURIComponent(name), {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: file,
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      setMessage('模型上传失败：' + (data.error || res.status), 'error', 6000);
      return null;
    }
    state.models = data.models || [];
    setMessage(`已上传模型 ${data.file}（${(data.size / 1024).toFixed(1)} KB，写入 public + dist）`, 'info', 4000);
    return data.file;
  } catch (e) {
    setMessage('模型上传失败：' + e.message, 'error', 6000);
    return null;
  }
}

// 通用：按扩展名创建模型节点（glb/gltf→gltf、obj、stl、fbx、ply/pcd/las→pointcloud）
export async function addModelNode(url, fileName = '') {
  if (!state.scene) return null;
  const kind = modelKindFromFile(fileName || url) || 'gltf';
  if (kind === 'gltf') ensureAux(state.scene);
  else ensureV20(state.scene);
  const node = defaultModelNode(state.scene, url, fileName);
  node.transform = { position: [-7, 0, 6] };
  state.scene.nodes.push(node);
  state.selectedId = node.id;
  state.tab = 'node';
  try { await preloadModels(editor.scene, snapshot()); } catch (_) { /* 占位兜底 */ }
  rebuildScene();
  validateNow();
  setMessage(`已添加${KIND_LABELS[kind] || '模型'}节点 ${node.id}（${url}）`, 'info', 3000);
  return node;
}

// 兼容别名（v1.2 glTF 时期的导出名）
export const addGltfNode = addModelNode;

export function setModelField(nodeId, key, value) {
  const node = state.scene?.nodes.find((n) => n.id === nodeId);
  if (!node || !MODEL_KEYS.includes(node.kind)) return;
  const cfg = node[node.kind] || (node[node.kind] = {});
  cfg[key] = value;
  if (key === 'url' || key === 'maxPoints' || key === 'format') {
    (async () => {
      try { await preloadModels(editor.scene, snapshot()); } catch (_) { /* 占位兜底 */ }
      rebuildScene();
    })();
  } else {
    rebuildScene();
  }
}

// 兼容别名
export const setGltfField = setModelField;

export function removeModelNode(nodeId) {
  const s = state.scene;
  if (!s) return;
  const idx = s.nodes.findIndex((n) => n.id === nodeId);
  if (idx < 0) return;
  const kind = s.nodes[idx].kind;
  s.nodes.splice(idx, 1);
  if (state.selectedId === nodeId) state.selectedId = null;
  rebuildScene();
  validateNow();
  setMessage(`已移除${KIND_LABELS[kind] || '模型'}节点 ${nodeId}`, 'info', 2500);
}

export const removeGltfNode = removeModelNode;

// ======== 3D 辅助：剖切 / 标注 / 漫游 / 特效（schema v1.2） ========
function applyAuxToEditor() {
  editor?.applyAux(snapshot());
}

export function setClipping(patch = {}) {
  const s = state.scene;
  if (!s) return;
  ensureAux(s);
  s.clipping = { ...defaultClipping(), ...(s.clipping || {}), ...patch };
  applyAuxToEditor();
  validateNow();
}

export function clearClipping() {
  const s = state.scene;
  if (!s || !s.clipping) return;
  ensureAux(s);
  s.clipping.enabled = false;
  applyAuxToEditor();
  validateNow();
}

export function addAnnotation(anchorId = null) {
  const s = state.scene;
  if (!s) return null;
  const anchor = anchorId || state.selectedId;
  if (!anchor) {
    setMessage('请先在场景树/视口中选中一个节点作为标注锚点', 'warning', 3500);
    return null;
  }
  ensureAux(s);
  s.annotations = s.annotations || [];
  const a = defaultAnnotation(anchor);
  s.annotations.push(a);
  applyAuxToEditor();
  validateNow();
  setMessage(`已添加标注 ${a.id}（锚点 ${anchor}）`, 'info', 2500);
  return a;
}

export function setAnnotationField(id, key, value) {
  const a = (state.scene?.annotations || []).find((x) => x.id === id);
  if (!a) return;
  a[key] = value;
  applyAuxToEditor();
}

export function removeAnnotation(id) {
  const s = state.scene;
  if (!s?.annotations) return;
  s.annotations = s.annotations.filter((a) => a.id !== id);
  applyAuxToEditor();
  validateNow();
}

export function ensureTour() {
  const s = state.scene;
  if (!s) return null;
  ensureAux(s);
  s.tour = s.tour || { enabled: true, segmentSeconds: 4, loop: false, points: [] };
  s.tour.points = s.tour.points || [];
  return s.tour;
}

export function setTourField(key, value) {
  const tour = ensureTour();
  if (!tour) return;
  tour[key] = value;
  applyAuxToEditor();
  validateNow();
}

export function captureTourPoint() {
  const tour = ensureTour();
  if (!tour) return null;
  const cfg = editor?.captureCamera();
  if (!cfg) return null;
  tour.points.push(defaultTourPoint(cfg, `视角 ${tour.points.length + 1}`));
  applyAuxToEditor();
  validateNow();
  setMessage(`已记录相机快照（共 ${tour.points.length} 个点）`, 'info', 2500);
  return tour.points[tour.points.length - 1];
}

export function removeTourPoint(id) {
  const s = state.scene;
  if (!s?.tour?.points) return;
  s.tour.points = s.tour.points.filter((p) => p.id !== id);
  applyAuxToEditor();
  validateNow();
}

export function playTourPreview() {
  const ok = editor?.playTourPreview();
  if (!ok) setMessage('漫游至少需要 2 个快照点', 'warning', 3000);
  return ok;
}

export function stopTourPreview() {
  editor?.stopTourPreview();
}

// ======== 特效定位：选中特效并在视口显示可拖动发射点（与 3D 节点 / 2D 组件选中互斥） ========
function clearEffectSelection() {
  if (!state.selectedFxId) return;
  state.selectedFxId = null;
  editor?.selectEffect?.(null);
}

export function selectEffect(id) {
  const fx = id ? (state.scene?.effects || []).find((x) => x && x.id === id) : null;
  if (!fx) {
    clearEffectSelection();
    return null;
  }
  state.selectedIds = [];
  state.selectedId = null;
  state.selectedComponentIds = [];
  state.selectedFxId = fx.id;
  state.tab = 'fx';
  editor?.selectEffect?.(fx.id);
  // 特效只支持位移：定位时切到「移动」工具，保证视口出现位移 gizmo
  if (state.gizmoMode !== 'move' || state.tool !== 'move') setGizmoMode('move');
  return fx;
}

// 视口拖动特效发射点结束（EditorScene → gizmo 松手）：写回 effects[].offset（挂节点时相对锚点，无节点时世界坐标）
export function syncEffectOffset(id, offset) {
  const fx = (state.scene?.effects || []).find((x) => x && x.id === id);
  if (!fx || !Array.isArray(offset) || offset.length < 3) return false;
  const prev = Array.isArray(fx.offset) ? fx.offset : [0, 0, 0];
  const next = [0, 1, 2].map((i) => {
    const v = Math.round((Number(offset[i]) || 0) * 10000) / 10000;
    return Object.is(v, -0) ? 0 : v;
  });
  if (next.every((v, i) => Math.abs(v - (Number(prev[i]) || 0)) < 0.00005)) return false;
  markUndoLabel(`移动特效 ${id}`);
  fx.offset = next;
  applyAuxToEditor();
  validateNow();
  return true;
}

export function addEffect(type = 'fire') {
  const s = state.scene;
  if (!s) return null;
  // custom 需要先有 NodeParticleSystemSet 序列化数据（异步创建默认图）
  if (type === 'custom') return addCustomParticleEffect();
  ensureAux(s);
  s.effects = s.effects || [];
  const fx = defaultEffect(type);
  if (state.selectedId) fx.node = state.selectedId;
  s.effects.push(fx);
  markUndoLabel(`添加特效 ${type}`);
  applyAuxToEditor();
  validateNow();
  setMessage(`已添加 ${type} 特效（${fx.node ? '挂载 ' + fx.node : '世界坐标'}）`, 'info', 2500);
  return fx;
}

export function setEffectField(id, key, value) {
  const fx = (state.scene?.effects || []).find((x) => x.id === id);
  if (!fx) return;
  markUndoLabel(`修改特效 ${id} · ${key}`);
  if (value === undefined) delete fx[key];
  else fx[key] = value;
  applyAuxToEditor();
  validateNow();
}

// ②粒子增强：可选参数写入/清除（value 为 '' / null / undefined 时删除该字段，回到预设默认）
export function setEffectParam(id, key, value) {
  const fx = (state.scene?.effects || []).find((x) => x.id === id);
  if (!fx) return;
  markUndoLabel(`调整特效 ${id} · ${key}`);
  if (value === undefined || value === null || value === '') delete fx[key];
  else fx[key] = value;
  applyAuxToEditor();
  validateNow();
}

// ②粒子增强：重置所有可选覆盖参数（保留 type / node / offset / intensity / enabled）
export function resetEffectParams(id) {
  const fx = (state.scene?.effects || []).find((x) => x.id === id);
  if (!fx) return;
  markUndoLabel(`重置特效参数 ${id}`);
  for (const key of ['colors', 'lifetime', 'size', 'emitRate', 'maxParticles', 'direction', 'spread', 'gravity', 'blendMode']) {
    delete fx[key];
  }
  applyAuxToEditor();
  validateNow();
}

// ②粒子增强：预览/运行时特效质量档位（仅影响预览与 dataset，不写入 scene.json）
export function setEffectsQuality(quality) {
  state.fxQuality = quality === 'low' ? 'low' : 'high';
  editor?.setEffectsQuality?.(state.fxQuality);
  document.body.dataset.fxQuality = state.fxQuality;
}

export function removeEffect(id) {
  const s = state.scene;
  if (!s?.effects) return;
  markUndoLabel(`删除特效 ${id}`);
  s.effects = s.effects.filter((fx) => fx.id !== id);
  if (state.selectedFxId === id) clearEffectSelection();
  applyAuxToEditor();
  validateNow();
}

// ======== P4-M4：组件化 Inspector（node.componentState，schema v1.8） ========
// 每个节点固定 Transform；Material / Effects / Animation / Events / Bindings / Label 为可选组件。
// 底层继续使用既有 scene 字段（materialRef/material、effects、animations、events、bindings、ui.overlays），
// componentState 只记录「显式禁用」，旧场景无该字段时全部视为启用。
export const NODE_COMPONENTS = [
  { key: 'material', label: 'Material 材质' },
  { key: 'fx', label: 'Effects 粒子特效' },
  { key: 'animation', label: 'Animation 动画' },
  { key: 'events', label: 'Events 事件' },
  { key: 'bindings', label: 'Bindings 数据绑定' },
  { key: 'label', label: 'Label 3D 标签' },
];
export const NODE_MAT_DEFAULTS = { baseColor: '#5c6675', emissiveColor: '#000000', specularColor: '#808c99', alpha: 1 };

function underNode(target, nodeId) {
  const text = String(target || '');
  return text === nodeId || text.startsWith(nodeId + '.');
}

function eventMatchesNode(evt, nodeId) {
  const p = evt.trigger?.match?.nodePattern;
  if (!p) return false;
  if (p === '*' || p === nodeId) return true;
  if (String(p).endsWith('*')) return String(nodeId).startsWith(String(p).slice(0, -1));
  return false;
}

export function nodeRelation(nodeId) {
  if (!nodeId || !state.scene) return { effects: [], animations: [], events: [], rules: [], overlays: [] };
  return {
    effects: (state.scene.effects || []).filter((fx) => underNode(fx.node, nodeId)),
    animations: (state.scene.animations || []).filter((a) =>
      (a.tracks || []).some((tr) => underNode(tr.node, nodeId))),
    events: (state.scene.events || []).filter((evt) => eventMatchesNode(evt, nodeId)),
    rules: (state.scene.bindings?.rules || []).filter((r) => underNode(r.target?.node, nodeId)),
    overlays: (state.scene.ui?.overlays || []).filter((o) => o.anchor === nodeId),
  };
}

export function nodeComponentPresence(nodeId) {
  const node = state.scene?.nodes.find((n) => n.id === nodeId);
  const rel = nodeRelation(nodeId);
  return {
    material: !!(node && (node.materialRef || node.material)),
    fx: rel.effects.length > 0,
    animation: rel.animations.length > 0,
    events: rel.events.length > 0,
    bindings: rel.rules.length > 0,
    label: rel.overlays.length > 0,
  };
}

export function nodeComponentEnabled(nodeId, comp) {
  const node = state.scene?.nodes.find((n) => n.id === nodeId);
  return !(node && node.componentState?.[comp]?.enabled === false);
}

function applyComponentEnabled(node, comp, enabled) {
  if (!node) return;
  if (enabled) {
    if (!node.componentState?.[comp]) return;
    delete node.componentState[comp].enabled;
    if (!Object.keys(node.componentState[comp]).length) delete node.componentState[comp];
    if (!Object.keys(node.componentState).length) delete node.componentState;
  } else {
    node.componentState = node.componentState || {};
    node.componentState[comp] = { ...(node.componentState[comp] || {}), enabled: false };
  }
}

export function setNodeComponentEnabled(nodeId, comp, enabled) {
  const node = state.scene?.nodes.find((n) => n.id === nodeId);
  if (!node) return;
  const label = NODE_COMPONENTS.find((c) => c.key === comp)?.label || comp;
  markUndoLabel(`${enabled ? '启用' : '禁用'}组件 ${label} · ${nodeId}`);
  ensureV18(state.scene);
  applyComponentEnabled(node, comp, enabled);
  rebuildScene();
  validateNow();
  setMessage(`${enabled ? '已启用' : '已禁用'} ${nodeId} 的 ${label}`, 'info', 2200);
}

// 多选批量启用/禁用：只作用于实际存在该组件的节点
export function setNodesComponentEnabled(ids = [], comp, enabled) {
  const list = (ids || []).filter(Boolean);
  if (!list.length) return 0;
  markUndoLabel(`${enabled ? '批量启用' : '批量禁用'}组件 ${comp} · ${list.length} 个节点`);
  ensureV18(state.scene);
  let count = 0;
  for (const id of list) {
    if (!nodeComponentPresence(id)[comp]) continue;
    const node = state.scene.nodes.find((n) => n.id === id);
    if (!node) continue;
    applyComponentEnabled(node, comp, enabled);
    count += 1;
  }
  rebuildScene();
  validateNow();
  setMessage(`已${enabled ? '启用' : '禁用'} ${count} 个节点的 ${comp} 组件`, 'info', 2400);
  return count;
}

export function addNodeComponent(nodeId, comp) {
  const s = state.scene;
  const node = s?.nodes.find((n) => n.id === nodeId);
  if (!s || !node) return null;
  if (nodeComponentPresence(nodeId)[comp]) return null;
  ensureV18(s);
  switch (comp) {
    case 'material':
      markUndoLabel(`添加组件 Material · ${nodeId}`);
      node.material = { ...NODE_MAT_DEFAULTS };
      rebuildScene();
      break;
    case 'fx': {
      markUndoLabel(`添加组件 Effects · ${nodeId}`);
      ensureAux(s);
      const fx = defaultEffect('fire');
      fx.node = nodeId;
      fx.offset = [0, 1.0, 0];
      s.effects.push(fx);
      applyAuxToEditor();
      break;
    }
    case 'animation': {
      markUndoLabel(`添加组件 Animation · ${nodeId}`);
      ensureAnimations();
      const anim = defaultAnimation(s);
      anim.name = `动画 · ${nodeId}`;
      const tr = defaultAnimationTrack(s, 'node', 'position', anim.duration);
      tr.node = nodeId;
      anim.tracks.push(tr);
      s.animations.push(anim);
      syncAnimations();
      break;
    }
    case 'events': {
      markUndoLabel(`添加组件 Events · ${nodeId}`);
      s.events = s.events || [];
      const evt = defaultEvent('click');
      evt.trigger.match.nodePattern = nodeId;
      evt.actions = [{ type: 'select', panel: 'entity-detail' }];
      s.events.push(evt);
      break;
    }
    case 'bindings': {
      markUndoLabel(`添加组件 Bindings · ${nodeId}`);
      s.bindings = s.bindings || { rules: [] };
      s.bindings.rules = s.bindings.rules || [];
      const rule = defaultRule('property', s);
      rule.target = { node: nodeId, path: 'rotation.y' };
      rule.source = { entity: node.entityRef || rule.source.entity, key: 'rpm' };
      s.bindings.rules.push(rule);
      break;
    }
    case 'label': {
      markUndoLabel(`添加组件 Label · ${nodeId}`);
      ensureUi(s);
      s.ui.overlays = s.ui.overlays || [];
      s.ui.overlays.push({
        id: `label-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        type: 'label',
        anchor: nodeId,
        title: node.name || nodeId,
        offset: [0, 2.0, 0],
        width: 4.6,
      });
      break;
    }
    default:
      return null;
  }
  validateNow();
  setMessage(`已为 ${nodeId} 添加组件 ${comp}`, 'info', 2400);
  return comp;
}

export function removeNodeComponent(nodeId, comp) {
  const s = state.scene;
  const node = s?.nodes.find((n) => n.id === nodeId);
  if (!s || !node) return 0;
  const rel = nodeRelation(nodeId);
  let removed = 0;
  switch (comp) {
    case 'material':
      if (!node.materialRef && !node.material) return 0;
      markUndoLabel(`删除组件 Material · ${nodeId}`);
      delete node.materialRef;
      delete node.material;
      removed = 1;
      rebuildScene();
      break;
    case 'fx':
      if (!rel.effects.length) return 0;
      markUndoLabel(`删除组件 Effects · ${nodeId}`);
      removed = rel.effects.length;
      s.effects = (s.effects || []).filter((fx) => !underNode(fx.node, nodeId));
      applyAuxToEditor();
      break;
    case 'animation': {
      if (!rel.animations.length) return 0;
      markUndoLabel(`删除组件 Animation · ${nodeId}`);
      const ids = new Set(rel.animations.map((a) => a.id));
      removed = rel.animations.length;
      for (const anim of s.animations || []) {
        if (!ids.has(anim.id)) continue;
        anim.tracks = (anim.tracks || []).filter((tr) => !underNode(tr.node, nodeId));
      }
      s.animations = (s.animations || []).filter((a) => (a.tracks || []).length);
      if (state.animationId && !s.animations.some((a) => a.id === state.animationId)) state.animationId = null;
      syncAnimations();
      break;
    }
    case 'events': {
      // 全局 * 事件不因单节点删除组件而移除；只删除绑定到该节点的专用事件
      const own = rel.events.filter((evt) => {
        const p = evt.trigger?.match?.nodePattern;
        return p && p !== '*';
      });
      if (!own.length) {
        setMessage('该节点只有全局 * 事件：删除组件不会移除全局事件，请到事件面板编辑', 'warn', 3400);
        return 0;
      }
      markUndoLabel(`删除组件 Events · ${nodeId}`);
      removed = own.length;
      const ownIds = new Set(own.map((evt) => evt.id));
      s.events = (s.events || []).filter((evt) => !ownIds.has(evt.id));
      break;
    }
    case 'bindings':
      if (!rel.rules.length) return 0;
      markUndoLabel(`删除组件 Bindings · ${nodeId}`);
      removed = rel.rules.length;
      s.bindings.rules = (s.bindings.rules || []).filter((r) => !underNode(r.target?.node, nodeId));
      break;
    case 'label':
      if (!rel.overlays.length) return 0;
      markUndoLabel(`删除组件 Label · ${nodeId}`);
      removed = rel.overlays.length;
      s.ui.overlays = (s.ui.overlays || []).filter((o) => o.anchor !== nodeId);
      break;
    default:
      return 0;
  }
  validateNow();
  setMessage(`已删除 ${nodeId} 的组件 ${comp}（${removed} 项，可 Ctrl+Z 撤销）`, 'info', 2600);
  return removed;
}

// 重置：Material/Transform/Effects/Label 恢复默认参数；Animation/Events/Bindings 只恢复启用（保留编排数据）
export function resetNodeComponent(nodeId, comp) {
  const s = state.scene;
  const node = s?.nodes.find((n) => n.id === nodeId);
  if (!s || !node) return;
  const rel = nodeRelation(nodeId);
  switch (comp) {
    case 'transform':
      markUndoLabel(`重置组件 Transform · ${nodeId}`);
      node.transform = { position: [0, 0, 0], rotation: [0, 0, 0], scaling: [1, 1, 1] };
      rebuildScene();
      break;
    case 'material':
      markUndoLabel(`重置组件 Material · ${nodeId}`);
      delete node.materialRef;
      node.material = { ...NODE_MAT_DEFAULTS };
      rebuildScene();
      break;
    case 'fx':
      if (!rel.effects.length) return;
      markUndoLabel(`重置组件 Effects · ${nodeId}`);
      for (const fx of rel.effects) {
        fx.offset = [0, 1.0, 0];
        fx.intensity = 1;
        fx.enabled = true;
      }
      applyAuxToEditor();
      break;
    case 'label':
      if (!rel.overlays.length) return;
      markUndoLabel(`重置组件 Label · ${nodeId}`);
      for (const ov of rel.overlays) {
        ov.offset = [0, 2.0, 0];
        ov.width = 4.6;
      }
      break;
    case 'animation':
    case 'events':
    case 'bindings':
      markUndoLabel(`重置组件 ${comp} · ${nodeId}`);
      break;
    default:
      return 0;
  }
  applyComponentEnabled(node, comp, true);
  validateNow();
  setMessage(`已重置 ${nodeId} 的组件 ${comp}`, 'info', 2400);
  return 1;
}

// Label 组件内编辑（ui.overlays）
export function setOverlayField(overlayId, key, value) {
  const ov = (state.scene?.ui?.overlays || []).find((o) => o.id === overlayId);
  if (!ov) return;
  markUndoLabel(`修改标签 ${overlayId} · ${key}`);
  ov[key] = value;
  validateNow();
}

export function removeOverlay(overlayId) {
  const s = state.scene;
  if (!s?.ui?.overlays) return;
  markUndoLabel(`删除标签 ${overlayId}`);
  s.ui.overlays = s.ui.overlays.filter((o) => o.id !== overlayId);
  validateNow();
}

// ======== P4-M4：多选批量显隐 / 锁定 ========
export function setNodesVisible(ids = [], visible) {
  let count = 0;
  markUndoLabel(`${visible ? '显示' : '隐藏'} ${ids.length} 个节点`);
  for (const id of ids) {
    const node = state.scene?.nodes.find((n) => n.id === id);
    if (!node) continue;
    node.visible = !!visible;
    editor?.applyVisibility(clone(node));
    count += 1;
  }
  setMessage(`已${visible ? '显示' : '隐藏'} ${count} 个节点`, 'info', 2000);
  return count;
}

export function setNodesLocked(ids = [], locked) {
  const set = new Set(state.lockedNodes || []);
  let count = 0;
  for (const id of ids) {
    if (!id) continue;
    if (locked) set.add(id);
    else set.delete(id);
    count += 1;
  }
  state.lockedNodes = [...set];
  if (locked) {
    const kept = (state.selectedIds || []).filter((id) => !set.has(id));
    state.selectedIds = kept;
    state.selectedId = kept.length ? kept[kept.length - 1] : null;
    editor?.select(kept.length ? kept : null);
  }
  if (typeof document !== 'undefined' && document.body) {
    document.body.dataset.lockedNodes = JSON.stringify(state.lockedNodes);
  }
  setMessage(`已${locked ? '锁定' : '解锁'} ${count} 个节点`, 'info', 2000);
  return count;
}

// 视口取点（Prefab 拖入 3D 时对齐落点）
export function pickViewportPoint(clientX, clientY) {
  try {
    const p = editor?.pickPoint?.(clientX, clientY);
    return p ? [p.x, p.y, p.z] : null;
  } catch {
    return null;
  }
}

// 当前编辑视口缩略图（JPEG dataURL，Prefab 缩略图用）
export function captureViewportThumbnail(maxWidth = 320, quality = 0.72) {
  try {
    const canvas = editor?.engine?.getRenderingCanvas?.();
    if (!canvas) return '';
    editor.scene?.render?.();
    const srcW = canvas.width;
    const srcH = canvas.height;
    if (!srcW || !srcH) return '';
    const w = Math.min(maxWidth, srcW);
    const h = Math.max(1, Math.round((w * srcH) / srcW));
    const off = document.createElement('canvas');
    off.width = w;
    off.height = h;
    off.getContext('2d').drawImage(canvas, 0, 0, w, h);
    return off.toDataURL('image/jpeg', quality);
  } catch {
    return '';
  }
}

// ======== v1.7 动画时间线（animations） ========
export function ensureAnimations() {
  const s = state.scene;
  if (!s) return null;
  ensureV17(s);
  s.animations = Array.isArray(s.animations) ? s.animations : [];
  return s.animations;
}

// 动画结构变更：重建编辑视口时间线（防止旧目标悬空）并校验
function syncAnimations() {
  editor?.refreshTimeline(snapshot());
  validateNow();
}

// 单动画语义检查（validateNow / 代码模式共用）
function animationSemanticIssues(anim, scene, known = collectNodeNames(scene || {})) {
  const errors = [];
  const warnings = [];
  const base = `/animations/${(anim && anim.id) || '?'}`;
  const nodeDefs = new Map(((scene && scene.nodes) || []).map((n) => [n.id, n]));
  const materialIds = new Set(((scene && scene.materials) || []).map((m) => m.id));
  const trackIds = new Set();
  for (const tr of (anim && anim.tracks) || []) {
    const tp = `${base}/tracks/${tr.id || '?'}`;
    if (!tr.id || trackIds.has(tr.id)) errors.push({ path: tp, message: `轨道 id 为空或重复：${tr.id || '（空）'}` });
    trackIds.add(tr.id);
    if (tr.kind === 'node') {
      if (!known.has(tr.node)) errors.push({ path: tp, message: `目标节点不存在：${tr.node}` });
    } else if (tr.kind === 'gltf') {
      if (!known.has(tr.node)) errors.push({ path: tp, message: `目标节点不存在：${tr.node}` });
      else if (!nodeDefs.get(tr.node) || nodeDefs.get(tr.node).kind !== 'gltf') {
        errors.push({ path: tp, message: `gltf 轨道目标必须是 gltf 节点：${tr.node}` });
      }
      if (!tr.group) warnings.push({ path: tp, message: 'gltf 轨道未填写 AnimationGroup 名称（Runtime 取第一个动画组）' });
    } else if (tr.kind === 'material') {
      if (!materialIds.has(tr.material)) errors.push({ path: tp, message: `材质不存在：${tr.material}` });
    }
    const kfs = Array.isArray(tr.keyframes) ? tr.keyframes : [];
    if (tr.kind !== 'gltf' && !kfs.length) errors.push({ path: tp, message: '轨道缺少关键帧' });
    let prevT = -Infinity;
    let orderWarned = false;
    kfs.forEach((kf, i) => {
      const kp = `${tp}/keyframes/${i}`;
      const isVec = isVecChannel(tr.channel);
      const isColor = isColorChannel(tr.kind, tr.channel);
      if (isVec && !(Array.isArray(kf.v) && kf.v.length === 3 && kf.v.every((x) => Number.isFinite(Number(x))))) {
        errors.push({ path: kp, message: `关键帧值必须是 [x,y,z]（${tr.channel}）` });
      } else if (isColor && !/^#[0-9a-fA-F]{6}$/.test(String(kf.v))) {
        errors.push({ path: kp, message: `关键帧值必须是 #RRGGBB（${kf.v}）` });
      } else if (!isVec && !isColor && !Number.isFinite(Number(kf.v))) {
        errors.push({ path: kp, message: `关键帧值必须是数字（${tr.channel}）` });
      }
      if (Number(kf.t) < prevT && !orderWarned) {
        warnings.push({ path: tp, message: '关键帧未按时间升序，播放时按排序结果处理' });
        orderWarned = true;
      }
      prevT = Math.max(prevT, Number(kf.t) || 0);
      if (Number(kf.t) > (Number(anim.duration) || 0) + 1e-6) {
        warnings.push({ path: kp, message: `关键帧 ${kf.t}s 超出动画时长 ${anim.duration}s（按末帧处理）` });
      }
    });
  }
  // v2：标记（markers）校验
  const markerList = Array.isArray(anim && anim.markers) ? anim.markers : [];
  const animIds = new Set(((scene && scene.animations) || []).map((x) => x && x.id).filter(Boolean));
  if (anim && anim.id) animIds.add(anim.id);
  markerList.forEach((m, i) => {
    const mp = `${base}/markers/${i}`;
    if (!m || typeof m !== 'object') return;
    const mt = Number(m.t);
    if (!(mt > 0)) errors.push({ path: mp, message: '标记时间必须大于 0' });
    else if (mt > (Number(anim.duration) || 0) + 1e-6) {
      warnings.push({ path: mp, message: `标记 ${mt}s 超出动画时长 ${anim.duration}s（播放时不会触发）` });
    }
    (Array.isArray(m.actions) ? m.actions : []).forEach((action, ai) => {
      const ap = `${mp}/actions/${ai}`;
      if (!action || action.type !== 'playAnimation') return;
      if (!action.animation) errors.push({ path: ap, message: 'playAnimation 缺少 animation id' });
      else if (!animIds.has(action.animation)) errors.push({ path: ap, message: `playAnimation 引用的动画不存在：${action.animation}` });
      else if (action.animation === anim.id) warnings.push({ path: ap, message: '标记触发自身：循环动画会在每圈重复重启自身' });
    });
  });
  return { errors, warnings };
}

// 事件/组件动作 playAnimation 引用校验
function animationActionIssues(evt, path, animIds, errors) {
  for (const action of (evt && evt.actions) || []) {
    if (!action || action.type !== 'playAnimation') continue;
    if (!action.animation) errors.push({ path, message: 'playAnimation 缺少 animation id' });
    else if (!animIds.has(action.animation)) errors.push({ path, message: `playAnimation 引用的动画不存在：${action.animation}` });
  }
}

// ②粒子增强：effects[] 参数语义校验（schema 之外的范围/组合检查）
function effectParamIssues(fx, path, errors) {
  if (!fx || fx.type === 'custom') return;
  const life = fx.lifetime;
  if (Array.isArray(life) && life.length === 2 && Number(life[0]) > Number(life[1])) {
    errors.push({ path: `${path}/lifetime`, message: `lifetime 最小值不能大于最大值（${life[0]} > ${life[1]}）` });
  }
  const size = fx.size;
  if (Array.isArray(size) && size.length === 2 && Number(size[0]) > Number(size[1])) {
    errors.push({ path: `${path}/size`, message: `size 最小值不能大于最大值（${size[0]} > ${size[1]}）` });
  }
  if (Array.isArray(fx.direction) && fx.direction.length === 3) {
    const mag = fx.direction.reduce((s, v) => s + (Number(v) || 0) ** 2, 0);
    if (mag < 1e-8) errors.push({ path: `${path}/direction`, message: 'direction 不能为零向量 [0,0,0]' });
  }
}

// ②粒子增强：effect 动作引用校验（事件 / 组件事件 / 编排共用）
function effectActionIssues(action, path, fxIds, errors) {
  if (!action || action.type !== 'effect') return;
  if (!action.effect) {
    errors.push({ path, message: 'effect 动作缺少 effect（粒子特效 id）' });
    return;
  }
  if (!fxIds.has(action.effect)) errors.push({ path, message: `effect 动作引用的粒子特效不存在：${action.effect}` });
}

// ③ 光照/阴影/渲染质量：schema 之外的组合语义（依赖关系与无效配置提示）
function renderSemanticIssues(json, errors, warnings) {
  const env = json.environment || {};
  const sh = env.shadows || {};
  const dir = env.directionalLight;
  if (sh.enabled === true && (!dir || dir.enabled === false)) {
    errors.push({ path: '/environment/shadows', message: '阴影依赖平行光：environment.directionalLight 缺失或已禁用' });
  }
  if (sh.enabled === true && sh.filter === 'pcss' && Number(sh.mapSize) >= 4096) {
    warnings.push({ path: '/environment/shadows', message: 'PCSS + 4096 贴图开销较大，建议降低贴图或使用低质量档位' });
  }
  const ibl = env.ibl || {};
  if (ibl.enabled === true && Number(ibl.intensity) === 0) {
    warnings.push({ path: '/environment/ibl', message: 'IBL 强度为 0，环境反射与漫反射不可见' });
  }
  const pp = json.postProcessing || {};
  if (pp.enabled !== true) {
    if (Number(pp.samples) > 1 || pp.sharpen?.enabled === true || Number(pp.imageProcessing?.contrast ?? 1) !== 1) {
      warnings.push({ path: '/postProcessing', message: '后处理未启用，MSAA / 锐化 / 对比度不会生效' });
    }
  } else if (pp.imageProcessing?.enabled === false) {
    if (pp.toneMapping?.enabled !== false || pp.vignette?.enabled !== false) {
      warnings.push({ path: '/postProcessing/imageProcessing', message: '图像处理已关闭，色调映射与暗角不会生效' });
    }
  }
}

export function addAnimation() {
  const list = ensureAnimations();
  if (!list) return null;
  const a = defaultAnimation(state.scene, 3);
  list.push(a);
  markUndoLabel(`添加动画 ${a.id}`);
  state.animationId = a.id;
  syncAnimations();
  setMessage(`已添加动画 ${a.id}，添加轨道后即可预览`, 'info', 3000);
  return a;
}

export function duplicateAnimation(id) {
  const a = (state.scene?.animations || []).find((x) => x.id === id);
  if (!a) return null;
  const list = ensureAnimations();
  const copy = clone(a);
  const used = new Set(list.map((x) => x.id));
  let i = 1;
  let newId = `${id}-copy`;
  while (used.has(newId)) { i += 1; newId = `${id}-copy${i}`; }
  copy.id = newId;
  copy.name = `${a.name || id} 副本`;
  copy.tracks = (copy.tracks || []).map((tr) => ({
    ...tr,
    id: `trk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
  }));
  list.push(copy);
  markUndoLabel(`复制动画 ${copy.id}`);
  state.animationId = copy.id;
  syncAnimations();
  return copy;
}

export function removeAnimation(id) {
  const s = state.scene;
  if (!s?.animations) return;
  markUndoLabel(`删除动画 ${id}`);
  s.animations = s.animations.filter((a) => a.id !== id);
  if (state.animationId === id) state.animationId = s.animations[0]?.id || null;
  if (state.animationPreview?.id === id) state.animationPreview = null;
  syncAnimations();
}

export function selectAnimation(id) {
  state.animationId = id || null;
}

export function setAnimationField(id, key, value) {
  const a = (state.scene?.animations || []).find((x) => x.id === id);
  if (!a) return;
  markUndoLabel(`修改动画 ${id} · ${key}`);
  if (key === 'duration') {
    const d = Number(value);
    if (!Number.isFinite(d) || d <= 0) return;
    a.duration = Math.min(3600, Math.max(0.1, Math.round(d * 100) / 100));
  } else if (key === 'layer') {
    const n = Number(value);
    if (!Number.isFinite(n)) return;
    a.layer = Math.max(0, Math.min(100, Math.round(n)));
  } else if (key === 'blend') {
    a.blend = value === 'additive' ? 'additive' : 'replace';
  } else {
    a[key] = value;
  }
  syncAnimations();
}

export function addAnimationTrack(animId, kind, channel) {
  const a = (state.scene?.animations || []).find((x) => x.id === animId);
  if (!a) return null;
  const tr = defaultAnimationTrack(state.scene, kind, channel, a.duration);
  markUndoLabel(`添加轨道 ${kind}/${channel}`);
  a.tracks = Array.isArray(a.tracks) ? a.tracks : [];
  a.tracks.push(tr);
  syncAnimations();
  return tr;
}

export function removeAnimationTrack(animId, trackId) {
  const a = (state.scene?.animations || []).find((x) => x.id === animId);
  if (!a) return;
  markUndoLabel(`删除轨道 ${trackId}`);
  a.tracks = (a.tracks || []).filter((tr) => tr.id !== trackId);
  syncAnimations();
}

export function setAnimationTrackField(animId, trackId, key, value) {
  const a = (state.scene?.animations || []).find((x) => x.id === animId);
  const tr = (a?.tracks || []).find((x) => x.id === trackId);
  if (!tr) return;
  markUndoLabel(`修改轨道 ${trackId} · ${key}`);
  tr[key] = value;
  syncAnimations();
}

export function addAnimationKeyframe(animId, trackId, t, { capture = false, easing = 'linear' } = {}) {
  const a = (state.scene?.animations || []).find((x) => x.id === animId);
  const tr = (a?.tracks || []).find((x) => x.id === trackId);
  if (!a || !tr) return null;
  const time = Math.max(0, Math.min(Number(t) || 0, Number(a.duration) || 3));
  let v = null;
  if (capture) {
    try { v = editor?.getTimeline()?.sampleTrackValue(tr) ?? null; } catch { v = null; }
  }
  if (v === null || v === undefined) v = defaultChannelValue(tr.kind, tr.channel);
  if (typeof v === 'number') v = Math.round(v * 1000) / 1000;
  if (Array.isArray(v)) v = v.map((x) => Math.round((Number(x) || 0) * 1000) / 1000);
  const kf = { t: Math.round(time * 1000) / 1000, v, easing };
  markUndoLabel(`添加关键帧 ${tr.channel} @${kf.t}s`);
  tr.keyframes = Array.isArray(tr.keyframes) ? tr.keyframes : [];
  tr.keyframes.push(kf);
  tr.keyframes.sort((x, y) => x.t - y.t);
  syncAnimations();
  return kf;
}

export function setAnimationKeyframeField(animId, trackId, index, key, value) {
  const a = (state.scene?.animations || []).find((x) => x.id === animId);
  const tr = (a?.tracks || []).find((x) => x.id === trackId);
  const kf = tr?.keyframes?.[index];
  if (!kf) return;
  markUndoLabel(`修改关键帧 ${tr.channel}[${index}] · ${key}`);
  if (key === 't') kf.t = Math.max(0, Math.round((Number(value) || 0) * 1000) / 1000);
  else if (key === 'v' && typeof value === 'number') kf.v = Math.round(value * 1000) / 1000;
  else kf[key] = value;
  syncAnimations();
}

export function setAnimationKeyframeVec(animId, trackId, index, axis, value) {
  const a = (state.scene?.animations || []).find((x) => x.id === animId);
  const tr = (a?.tracks || []).find((x) => x.id === trackId);
  const kf = tr?.keyframes?.[index];
  if (!kf) return;
  markUndoLabel(`修改关键帧 ${tr.channel}[${index}] · ${'xyz'[axis] || axis}`);
  const arr = Array.isArray(kf.v) ? kf.v.slice(0, 3) : [0, 0, 0];
  arr[axis] = Math.round((Number(value) || 0) * 1000) / 1000;
  kf.v = arr;
  syncAnimations();
}

export function removeAnimationKeyframe(animId, trackId, index) {
  const a = (state.scene?.animations || []).find((x) => x.id === animId);
  const tr = (a?.tracks || []).find((x) => x.id === trackId);
  if (!tr || !Array.isArray(tr.keyframes)) return;
  markUndoLabel(`删除关键帧 ${tr.channel}[${index}]`);
  tr.keyframes.splice(index, 1);
  syncAnimations();
}

// ---- v2：标记（markers）增删改 ----
export function addAnimationMarker(animId, t) {
  const a = (state.scene?.animations || []).find((x) => x.id === animId);
  if (!a) return null;
  const dur = Number(a.duration) || 3;
  const used = new Set((Array.isArray(a.markers) ? a.markers : []).map((m) => m && m.name));
  let seq = 1;
  while (used.has(`marker-${seq}`)) seq += 1;
  const raw = Number(t);
  let mt = Number.isFinite(raw) && raw > 0 ? raw : Math.min(1, dur);
  mt = Math.max(0.05, Math.min(dur, Math.round(mt * 100) / 100));
  const marker = {
    t: mt,
    name: `marker-${seq}`,
    actions: [{ type: 'toast', message: '动画标记触发', level: 'info', ttlMs: 3000 }],
  };
  markUndoLabel(`添加标记 ${marker.name} @${mt}s`);
  a.markers = Array.isArray(a.markers) ? a.markers : [];
  a.markers.push(marker);
  a.markers.sort((x, y) => (Number(x.t) || 0) - (Number(y.t) || 0));
  syncAnimations();
  return marker;
}

export function setAnimationMarkerField(animId, index, key, value) {
  const a = (state.scene?.animations || []).find((x) => x.id === animId);
  const m = a?.markers?.[index];
  if (!a || !m) return;
  markUndoLabel(`修改标记 [${index}] · ${key}`);
  if (key === 't') {
    const dur = Number(a.duration) || 3;
    const n = Number(value);
    if (!Number.isFinite(n)) return;
    m.t = Math.max(0.05, Math.min(dur, Math.round(n * 100) / 100));
    a.markers.sort((x, y) => (Number(x.t) || 0) - (Number(y.t) || 0));
  } else if (key === 'name') {
    m.name = String(value ?? '').slice(0, 80);
  } else {
    m[key] = value;
  }
  syncAnimations();
}

export function removeAnimationMarker(animId, index) {
  const a = (state.scene?.animations || []).find((x) => x.id === animId);
  if (!a || !Array.isArray(a.markers)) return;
  markUndoLabel(`删除标记 [${index}]`);
  a.markers.splice(index, 1);
  syncAnimations();
}

// ---- 预览（编辑视口 TimelineEngine，不写回 scene.json） ----
function publishAnimationPreview(id, status, t = 0) {
  state.animationPreview = { id, status, t: Math.round((Number(t) || 0) * 1000) / 1000 };
  document.body.dataset.animationPreview = JSON.stringify(state.animationPreview);
}

export function playAnimationPreview(id) {
  const ok = editor?.playAnimationPreview(id) || false;
  publishAnimationPreview(id, ok ? 'playing' : 'error', 0);
  return ok;
}

export function pauseAnimationPreview(id) {
  const ok = editor?.pauseAnimationPreview(id) || false;
  const t = editor?.getTimeline()?.states?.get(id)?.time ?? 0;
  publishAnimationPreview(id, ok ? 'paused' : 'idle', t);
  return ok;
}

export function resumeAnimationPreview(id) {
  const ok = editor?.resumeAnimationPreview(id) || false;
  const t = editor?.getTimeline()?.states?.get(id)?.time ?? 0;
  publishAnimationPreview(id, ok ? 'playing' : 'idle', t);
  return ok;
}

export function stopAnimationPreview(id) {
  editor?.stopAnimationPreview(id);
  publishAnimationPreview(id, 'stopped', 0);
}

export function seekAnimationPreview(id, t) {
  const ok = editor?.seekAnimationPreview(id, t) || false;
  publishAnimationPreview(id, ok ? 'seek' : 'error', t);
  return ok;
}

// 代码模式：单个动画 JSON（id 不可变；节点/材质引用与关键帧值类型必须有效）
export function applyAnimationJson(id, text) {
  let anim;
  try {
    anim = JSON.parse(text);
  } catch (e) {
    return failApply([{ path: '/', message: 'JSON 解析失败：' + e.message }]);
  }
  if (!anim || typeof anim !== 'object' || Array.isArray(anim)) {
    return failApply([{ path: '/', message: '动画必须是 JSON 对象' }]);
  }
  if (String(anim.id) !== String(id)) {
    return failApply([{ path: '/id', message: '动画 id 不可在代码模式中修改' }]);
  }
  const errs = [];
  if (!validateAnimationItem(anim)) {
    for (const e of (validateAnimationItem.errors || []).slice(0, 12)) {
      errs.push({ path: e.instancePath || '/', message: e.message });
    }
  }
  errs.push(...animationSemanticIssues(anim, state.scene).errors);
  if (errs.length) return failApply(errs);
  const list = state.scene?.animations || [];
  const idx = list.findIndex((a) => a.id === id);
  if (idx < 0) return failApply([{ path: '/id', message: `动画不存在：${id}` }]);
  ensureV17(state.scene);
  list[idx] = anim;
  syncAnimations();
  setMessage(`已应用动画 JSON（${id}）`, 'info', 3000);
  return { ok: true };
}

// ======== 事件编排 v2（schema v1.9）：CRUD + 语义校验 ========
const ORCH_EXPR_ROOTS = new Set(['telemetry', 'variables', 'selection', 'event']);
const ORCH_COMPONENT_PATHS = new Set([
  'visible', 'text', 'style.color', 'style.background', 'style.borderColor', 'style.opacity',
]);

function collectOrchVariableRefs(node, out) {
  if (!node) return;
  switch (node.type) {
    case 'member': {
      if (!node.computed) {
        let cur = node;
        const props = [];
        while (cur && cur.type === 'member' && !cur.computed) {
          props.unshift(cur.property.value);
          cur = cur.object;
        }
        if (cur && cur.type === 'ident' && cur.name === 'variables' && props.length) out.add(props[0]);
        collectOrchVariableRefs(node.object, out);
      } else {
        collectOrchVariableRefs(node.object, out);
        collectOrchVariableRefs(node.property, out);
      }
      break;
    }
    case 'unary':
      collectOrchVariableRefs(node.arg, out);
      break;
    case 'binary':
      collectOrchVariableRefs(node.left, out);
      collectOrchVariableRefs(node.right, out);
      break;
    case 'cond':
      collectOrchVariableRefs(node.test, out);
      collectOrchVariableRefs(node.cons, out);
      collectOrchVariableRefs(node.alt, out);
      break;
    case 'call':
      for (const a of node.args) collectOrchVariableRefs(a, out);
      break;
    default:
      break;
  }
}

function orchExprIssues(source, path, label, varNames, errors) {
  const text = String(source ?? '').trim();
  if (!text) return;
  const parsed = tryParseExpression(text);
  if (!parsed.ok) {
    errors.push({ path, message: `${label}语法错误：${parsed.error}` });
    return;
  }
  const unsafe = exprUnsafeMembers(parsed.ast);
  if (unsafe.length) {
    errors.push({ path, message: `${label}包含禁止的属性访问：${unsafe.join('、')}` });
  }
  const unknown = exprIdentifiers(parsed.ast).filter((id) => !ORCH_EXPR_ROOTS.has(id));
  if (unknown.length) {
    errors.push({ path, message: `${label}含未知标识符：${unknown.join('、')}（可用 telemetry/variables/selection/event）` });
  }
  const refs = new Set();
  collectOrchVariableRefs(parsed.ast, refs);
  for (const name of refs) {
    if (!varNames.has(name)) {
      errors.push({ path, message: `${label}引用了不存在的变量：variables.${name}` });
    }
  }
}

function collectOrchEmitNames(actions, out) {
  for (const action of actions || []) {
    if (!action) continue;
    if (action.type === 'emitEvent' && action.event) out.add(String(action.event));
    if (action.type === 'if') {
      collectOrchEmitNames(action.then, out);
      collectOrchEmitNames(action.else, out);
    }
    if (action.type === 'sequence') collectOrchEmitNames(action.actions, out);
  }
}

export function orchestrationEmitCycles(list) {
  const enabled = (list || []).filter((o) => o && o.enabled !== false && o.trigger);
  const edges = new Map();
  for (const orch of enabled) {
    const names = new Set();
    collectOrchEmitNames(orch.actions, names);
    const targets = new Set();
    for (const other of enabled) {
      if (other.trigger.type !== 'custom') continue;
      const pat = other.trigger.name || '*';
      for (const name of names) {
        if (matchPattern(pat, name)) {
          targets.add(other.id);
          break;
        }
      }
    }
    edges.set(orch.id, [...targets]);
  }
  const cycles = [];
  const seen = new Set();
  const state = new Map();
  const stack = [];
  function dfs(id) {
    state.set(id, 1);
    stack.push(id);
    for (const next of edges.get(id) || []) {
      if (state.get(next) === 1) {
        const idx = stack.indexOf(next);
        const cyc = stack.slice(idx).concat(next);
        const key = [...new Set(cyc)].sort().join('|');
        if (!seen.has(key)) {
          seen.add(key);
          cycles.push(cyc);
        }
      } else if (!state.get(next)) {
        dfs(next);
      }
    }
    stack.pop();
    state.set(id, 2);
  }
  for (const orch of enabled) {
    if (!state.get(orch.id)) dfs(orch.id);
  }
  return cycles;
}

function orchActionIssues(action, path, ctx) {
  if (!action || typeof action !== 'object') {
    ctx.errors.push({ path, message: '动作无效（必须是对象）' });
    return;
  }
  if (!action.type) {
    ctx.errors.push({ path, message: '动作缺少 type' });
    return;
  }
  if (action.valueExpr) orchExprIssues(action.valueExpr, path, 'valueExpr ', ctx.varNames, ctx.errors);
  const checkTarget = (errorOnMissing = false) => {
    const target = action.node || action.entity;
    if (!target || target === '$selection' || target === '$binding') return;
    if (!ctx.known.has(target) && !ctx.entityRefs.has(target)) {
      const entry = { path, message: `${action.type} 目标不存在：${target}` };
      (errorOnMissing ? ctx.errors : ctx.warnings).push(entry);
    }
  };
  switch (action.type) {
    case 'select':
    case 'selectNode':
    case 'highlight':
    case 'highlightNode':
    case 'flyTo':
      checkTarget();
      break;
    case 'setNodeVisible':
    case 'setNodeProperty':
      checkTarget();
      if (action.type === 'setNodeProperty' && !ORCH_NODE_PATHS.includes(action.path)) {
        ctx.errors.push({ path, message: `setNodeProperty 路径不在白名单：${action.path || '（空）'}` });
      }
      break;
    case 'setVariable':
      if (!action.variable) ctx.errors.push({ path, message: 'setVariable 缺少变量名' });
      else if (!ctx.varNames.has(action.variable)) {
        ctx.errors.push({ path, message: `setVariable 引用了不存在的变量：${action.variable}` });
      }
      break;
    case 'setComponentProp':
      if (!action.component) ctx.errors.push({ path, message: 'setComponentProp 缺少 component' });
      else if (!ctx.compIds.has(action.component)) {
        ctx.errors.push({ path, message: `setComponentProp 组件不存在：${action.component}` });
      }
      if (!ORCH_COMPONENT_PATHS.has(action.path)) {
        ctx.errors.push({ path, message: `setComponentProp 路径不支持：${action.path || '（空）'}` });
      }
      break;
    case 'deviceRpc': {
      if (!action.device || !action.method) {
        ctx.errors.push({ path, message: 'deviceRpc 缺少 device/method' });
        break;
      }
      const cfg = ctx.rpc || {};
      const allow = Array.isArray(cfg.allow) ? cfg.allow : [];
      if (cfg.enabled !== true) {
        ctx.errors.push({ path, message: 'deviceRpc 未启用：请在编排设置中开启 deviceRpc' });
      } else if (!allow.length) {
        ctx.errors.push({ path, message: 'deviceRpc 白名单为空：请添加 allow 规则' });
      } else if (!allow.some((e) => e && matchPattern(e.devicePattern || '', action.device)
        && matchPattern(e.methodPattern || '', action.method))) {
        ctx.errors.push({ path, message: `deviceRpc 不在白名单：${action.device} / ${action.method}` });
      }
      break;
    }
    case 'emitEvent':
      if (!action.event) ctx.errors.push({ path, message: 'emitEvent 缺少事件名' });
      break;
    case 'script': {
      if (action.scriptId && !(action.scriptId in ctx.scripts)) {
        ctx.errors.push({ path, message: `scriptId 不存在：${action.scriptId}` });
        break;
      }
      const code = resolveScriptCode(ctx.scene || {}, action);
      if (!code) {
        ctx.errors.push({ path, message: '脚本动作缺少 script/scriptId' });
        break;
      }
      const bad = checkScriptSyntax(code);
      if (bad) ctx.errors.push({ path, message: `脚本「${action.scriptId || '内联'}」${bad}` });
      break;
    }
    case 'playAnimation':
      if (action.animation && !ctx.animationIds.has(action.animation)) {
        ctx.errors.push({ path, message: `playAnimation 动画不存在：${action.animation}` });
      }
      break;
    case 'effect':
      effectActionIssues(action, path, ctx.fxIds || new Set(), ctx.errors);
      break;
    case 'if':
      orchExprIssues(action.condition, path, 'if 条件 ', ctx.varNames, ctx.errors);
      (action.then || []).forEach((a, i) => orchActionIssues(a, `${path}/then/${i}`, ctx));
      (action.else || []).forEach((a, i) => orchActionIssues(a, `${path}/else/${i}`, ctx));
      break;
    case 'sequence':
      (action.actions || []).forEach((a, i) => orchActionIssues(a, `${path}/actions/${i}`, ctx));
      break;
    case 'delay':
      if (!(Number(action.ms) >= 0)) ctx.errors.push({ path, message: 'delay 缺少有效 ms' });
      break;
    default:
      break;
  }
}

// 校验 variables / orchestrations / orchestrationConfig（场景与代码模式共用）
export function orchestrationSemanticIssues(json, ctxIn) {
  const errors = [];
  const warnings = [];
  const varNames = new Set();
  const varIds = new Set();
  for (const v of json.variables || []) {
    if (!v || !v.name) continue;
    if (varNames.has(v.name)) {
      errors.push({ path: `/variables/${v.name}`, message: `变量名重复：${v.name}` });
    }
    if (v.id) {
      if (varIds.has(v.id)) errors.push({ path: `/variables/${v.name}`, message: `变量 id 重复：${v.id}` });
      varIds.add(v.id);
    }
    varNames.add(v.name);
    if (v.initial !== undefined && v.initial !== null) {
      const t = v.type || 'number';
      if (t === 'number' && typeof v.initial !== 'number') {
        errors.push({ path: `/variables/${v.name}`, message: `number 变量的 initial 必须是数字` });
      } else if (t === 'boolean' && typeof v.initial !== 'boolean') {
        errors.push({ path: `/variables/${v.name}`, message: `boolean 变量的 initial 必须是布尔值` });
      } else if (t === 'string' && typeof v.initial !== 'string') {
        errors.push({ path: `/variables/${v.name}`, message: `string 变量的 initial 必须是字符串` });
      }
    }
  }

  const orchIds = new Set();
  const list = json.orchestrations || [];
  if ((list.length || (json.variables || []).length || json.orchestrationConfig)
    && (Number(json.version) || 1) < 1.9) {
    warnings.push({ path: '/version', message: '场景包含 v1.9 编排字段，建议 version=1.9' });
  }
  const ctx = {
    known: (ctxIn && ctxIn.known) || new Set(),
    entityRefs: (ctxIn && ctxIn.entityRefs) || new Set(),
    compIds: (ctxIn && ctxIn.compIds) || new Set(),
    animationIds: (ctxIn && ctxIn.animationIds) || new Set(),
    fxIds: (ctxIn && ctxIn.fxIds) || new Set(),
    scripts: (ctxIn && ctxIn.scripts) || {},
    scene: (ctxIn && ctxIn.scene) || json,
    rpc: json.orchestrationConfig && json.orchestrationConfig.deviceRpc,
    varNames,
    errors,
    warnings,
  };

  for (const orch of list) {
    if (!orch || !orch.id) continue;
    const path = `/orchestrations/${orch.id}`;
    if (orchIds.has(orch.id)) errors.push({ path: '/orchestrations', message: `编排 id 重复：${orch.id}` });
    orchIds.add(orch.id);
    const trig = orch.trigger || {};
    if (orch.condition) orchExprIssues(orch.condition, path, '前置条件 ', varNames, errors);
    if (trig.type === 'variable') {
      if (!trig.name) errors.push({ path, message: 'variable 触发器缺少变量名' });
      else if (!varNames.has(trig.name)) errors.push({ path, message: `variable 触发器引用了不存在的变量：${trig.name}` });
    } else if (trig.type === 'custom') {
      if (!trig.name) errors.push({ path, message: 'custom 触发器缺少事件名' });
    } else if (trig.type === 'interval') {
      if (!(Number(trig.ms) >= 100)) errors.push({ path, message: 'interval 触发器的 ms 不能小于 100' });
    } else if (trig.type === 'telemetry') {
      const m = trig.match || {};
      if (!m.key) warnings.push({ path, message: 'telemetry 触发器未指定 key，将使用首个测点' });
    }
    for (const action of orch.actions || []) orchActionIssues(action, `${path}/actions/${(orch.actions || []).indexOf(action)}`, ctx);
    if (!(orch.actions || []).length) errors.push({ path, message: '编排至少需要一个动作' });
  }

  const cycles = orchestrationEmitCycles(list);
  for (const cyc of cycles) {
    errors.push({
      path: `/orchestrations/${cyc[0]}`,
      message: `emit 循环不允许：${cyc.join(' → ')}（请在环路中加入条件或拆分事件）`,
    });
  }
  return { errors, warnings };
}

export function variables() {
  return state.scene?.variables || [];
}

export function orchestrations() {
  return state.scene?.orchestrations || [];
}

export function ensureOrchestrationArrays() {
  if (!state.scene) return null;
  ensureV19(state.scene);
  if (!Array.isArray(state.scene.variables)) state.scene.variables = [];
  if (!Array.isArray(state.scene.orchestrations)) state.scene.orchestrations = [];
  ensureOrchestrationConfig(state.scene);
  return state.scene;
}

export function addVariable() {
  ensureOrchestrationArrays();
  const def = defaultVariable(state.scene);
  state.scene.variables.push(def);
  markUndoLabel(`添加变量 ${def.name}`);
  validateNow();
  return def;
}

export function removeVariable(name) {
  if (!state.scene?.variables) return;
  const idx = state.scene.variables.findIndex((v) => v && v.name === name);
  if (idx < 0) return;
  markUndoLabel(`删除变量 ${name}`);
  state.scene.variables.splice(idx, 1);
  validateNow();
}

export function addOrchestration() {
  ensureOrchestrationArrays();
  const orch = defaultOrchestration(state.scene);
  state.scene.orchestrations.push(orch);
  markUndoLabel(`添加编排 ${orch.id}`);
  validateNow();
  return orch;
}

export function duplicateOrchestration(source) {
  if (!source) return null;
  ensureOrchestrationArrays();
  const used = new Set(state.scene.orchestrations.map((o) => o.id));
  let id = `${source.id}-copy`;
  let i = 2;
  while (used.has(id)) id = `${source.id}-copy${i++}`;
  const copy = clone(source);
  copy.id = id;
  copy.name = `${source.name || source.id} 副本`;
  copy.enabled = false;
  state.scene.orchestrations.push(copy);
  markUndoLabel(`复制编排 ${source.id}`);
  validateNow();
  return copy;
}

export function removeOrchestration(target) {
  if (!state.scene?.orchestrations) return;
  const idx = state.scene.orchestrations.findIndex((o) => o === target || (target && o.id === target.id));
  if (idx < 0) return;
  markUndoLabel(`删除编排 ${state.scene.orchestrations[idx].id}`);
  state.scene.orchestrations.splice(idx, 1);
  validateNow();
}

// P3-M2：按画布模板新建编排（模板需要的变量不存在时补建，整体一个撤销步）
export function addOrchestrationFromTemplate(key) {
  const tpl = findOrchFlowTemplate(key);
  if (!tpl) return null;
  ensureOrchestrationArrays();
  const orch = defaultOrchestration(state.scene);
  const built = tpl.build ? tpl.build(state.scene) : {};
  if (built.trigger) orch.trigger = built.trigger;
  if (Array.isArray(built.actions)) orch.actions = built.actions;
  if (built.condition) orch.condition = built.condition;
  else delete orch.condition;
  orch.name = tpl.name || orch.name;
  if (tpl.variables && tpl.variables.length) {
    const have = new Set(state.scene.variables.map((v) => v && v.name));
    for (const v of tpl.variables) {
      if (have.has(v.name)) continue;
      state.scene.variables.push({
        id: `v-${v.name}-${Date.now().toString(36)}`,
        name: v.name,
        type: v.type || 'number',
        initial: v.initial,
        description: v.description || '',
      });
      have.add(v.name);
    }
  }
  state.scene.orchestrations.push(orch);
  markUndoLabel(`按模板新建编排 ${orch.id}（${tpl.label}）`);
  validateNow();
  return orch;
}

// P3-M2：画布节点拖动后持久化坐标（orchestrations[].layout[key] = {x,y}）
export function setOrchFlowPosition(orchId, key, x, y) {
  const orch = state.scene?.orchestrations?.find((o) => o && o.id === orchId);
  if (!orch || !key) return false;
  const nx = Math.round(Number(x));
  const ny = Math.round(Number(y));
  if (!Number.isFinite(nx) || !Number.isFinite(ny)) return false;
  const prev = orch.layout && orch.layout[key];
  if (prev && Math.round(prev.x) === nx && Math.round(prev.y) === ny) return false;
  if (!orch.layout || typeof orch.layout !== 'object' || Array.isArray(orch.layout)) orch.layout = {};
  orch.layout[key] = { x: nx, y: ny };
  markUndoLabel(`编排画布拖动 ${orchId}`);
  validateNow();
  return true;
}

// P3-M2：清除全部编排的持久化坐标（画布「自动重排」，一个撤销步）
export function clearOrchestrationLayout() {
  const list = state.scene?.orchestrations || [];
  let changed = 0;
  for (const orch of list) {
    if (orch && orch.layout && typeof orch.layout === 'object') {
      delete orch.layout;
      changed += 1;
    }
  }
  if (!changed) return 0;
  markUndoLabel('编排画布自动重排');
  validateNow();
  return changed;
}

export function addOrchAction(list, type = 'toast') {
  if (!Array.isArray(list)) return null;
  const action = defaultOrchAction(type, state.scene);
  list.push(action);
  markUndoLabel(`添加编排动作 ${type}`);
  validateNow();
  return action;
}

export function removeOrchAction(list, target) {
  if (!Array.isArray(list)) return;
  const idx = list.findIndex((a) => a === target);
  if (idx < 0) return;
  markUndoLabel(`删除编排动作 ${target.type || ''}`);
  list.splice(idx, 1);
  validateNow();
}

export function moveOrchAction(list, from, to) {
  if (!Array.isArray(list)) return;
  if (from < 0 || from >= list.length || to < 0 || to >= list.length || from === to) return;
  markUndoLabel('移动编排动作');
  const [item] = list.splice(from, 1);
  list.splice(to, 0, item);
  validateNow();
}

export function orchestrationCodeValue() {
  ensureOrchestrationArrays();
  return JSON.stringify({
    variables: clone(state.scene.variables || []),
    orchestrations: clone(state.scene.orchestrations || []),
    orchestrationConfig: clone(state.scene.orchestrationConfig || {}),
  }, null, 2);
}

// 代码模式：整段替换 variables / orchestrations / orchestrationConfig（schema + 语义校验后应用）
export function applyOrchestrationJson(text) {
  let payload;
  try {
    payload = JSON.parse(text);
  } catch (e) {
    return failApply([{ path: '/', message: 'JSON 解析失败：' + e.message }]);
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return failApply([{ path: '/', message: '编排代码必须是 JSON 对象（variables/orchestrations/orchestrationConfig）' }]);
  }
  const allowed = new Set(['variables', 'orchestrations', 'orchestrationConfig']);
  const extra = Object.keys(payload).filter((k) => !allowed.has(k));
  if (extra.length) {
    return failApply([{ path: '/', message: `不支持的字段：${extra.join('、')}` }]);
  }
  const candidate = clone(state.scene);
  if (payload.variables !== undefined) candidate.variables = payload.variables;
  if (payload.orchestrations !== undefined) candidate.orchestrations = payload.orchestrations;
  if (payload.orchestrationConfig !== undefined) candidate.orchestrationConfig = payload.orchestrationConfig;
  if ((candidate.variables || []).length || (candidate.orchestrations || []).length || candidate.orchestrationConfig) {
    ensureV19(candidate);
  }
  if (!validateSchema(candidate)) {
    const errs = (validateSchema.errors || []).slice(0, 20).map((e) => ({
      path: e.instancePath || '/', message: e.message || 'schema 错误',
    }));
    return failApply(errs);
  }
  const known = collectNodeNames(candidate);
  const entityRefs = new Set((candidate.nodes || []).map((n) => n.entityRef).filter(Boolean));
  const compIds = new Set((candidate.ui?.components || []).map((c) => c.id));
  const animationIds = new Set((candidate.animations || []).map((a) => a.id));
  const issues = orchestrationSemanticIssues(candidate, {
    known, entityRefs, compIds, animationIds, scripts: candidate.scripts || {}, scene: candidate,
  });
  if (issues.errors.length) return failApply(issues.errors.slice(0, 20));
  ensureV19(state.scene);
  state.scene.variables = candidate.variables;
  state.scene.orchestrations = candidate.orchestrations;
  state.scene.orchestrationConfig = candidate.orchestrationConfig;
  markUndoLabel('应用编排 JSON');
  validateNow();
  setMessage('已应用编排 JSON', 'info', 3000);
  return { ok: true };
}

export function setDeviceRpcEnabled(enabled) {
  ensureOrchestrationArrays();
  state.scene.orchestrationConfig.deviceRpc.enabled = !!enabled;
  markUndoLabel('编排 RPC 开关');
  validateNow();
}

export function addDeviceRpcAllow() {
  ensureOrchestrationArrays();
  state.scene.orchestrationConfig.deviceRpc.allow.push({ devicePattern: 'Pump-*', methodPattern: '*' });
  markUndoLabel('添加 RPC 白名单');
  validateNow();
}

export function removeDeviceRpcAllow(index) {
  const allow = state.scene?.orchestrationConfig?.deviceRpc?.allow;
  if (!Array.isArray(allow)) return;
  markUndoLabel('删除 RPC 白名单');
  allow.splice(index, 1);
  validateNow();
}

export function validateNow() {
  const json = snapshot();
  if (!json) return { ok: false, errors: [], warnings: [] };
  // 静态演示版编辑器内部把 /assets/textures 改写成 ../assets/textures（站点子路径），
  // schema 的纹理路径 pattern 只认规范的 /assets/ 形态，所以先转回规范形态再做 Ajv 校验。
  const schemaOk = validateSchema(IS_DEMO ? mapAssetUrls(json, false) : json);
  const errors = schemaOk ? [] : (validateSchema.errors || []).slice(0, 30).map((e) => ({
    path: e.instancePath || '/',
    message: e.message || 'schema 错误',
  }));
  const warnings = [];

  const ids = new Set();
  for (const node of json.nodes || []) {
    if (ids.has(node.id)) errors.push({ path: '/nodes', message: `节点 id 重复：${node.id}` });
    ids.add(node.id);
  }
  const known = collectNodeNames(json);

  for (const node of json.nodes || []) {
    if (node.parent && !ids.has(node.parent)) {
      errors.push({ path: `/nodes/${node.id}`, message: `parent 不存在：${node.parent}` });
    }
  }

  const entityRefs = new Set((json.nodes || []).map((n) => n.entityRef).filter(Boolean));
  // P3-M1：孪生体面板已加载的实例 id（浏览器侧）；不可用时跳过存在性提示
  const twinIds = (() => {
    try {
      const t = window.__DT_TWINS__?.state;
      return t && t.ready ? new Set((t.instances || []).map((i) => i.id)) : null;
    } catch {
      return null;
    }
  })();

  for (const rule of json.bindings?.rules || []) {
    if (rule.enabled === false) continue;
    if (!known.has(rule.target?.node)) {
      warnings.push({ path: `/bindings/rules/${rule.id}`, message: `目标节点不存在：${rule.target?.node}` });
    }
    const src = rule.source || {};
    if (src.twin !== undefined) {
      // 孪生体寻址：{twin,attr} —— 不走 entityRef 校验
      if (twinIds && !twinIds.has(src.twin)) {
        warnings.push({ path: `/bindings/rules/${rule.id}`, message: `孪生体实例不存在：${src.twin}` });
      }
      continue;
    }
    const twinPath = /^twin:\/\/([^/]+)/.exec(String(src.entity || ''));
    if (twinPath) {
      if (twinIds && !twinIds.has(twinPath[1])) {
        warnings.push({ path: `/bindings/rules/${rule.id}`, message: `孪生体实例不存在：${twinPath[1]}` });
      }
      continue;
    }
    if (!entityRefs.has(src.entity)) {
      warnings.push({ path: `/bindings/rules/${rule.id}`, message: `场景中没有 entityRef=${src.entity} 的节点` });
    }
  }

  for (const rule of json.bindings?.batchRules || []) {
    if (rule.enabled === false) continue;
    const pattern = rule.match?.entityPattern || '*';
    const matched = (json.nodes || []).filter((n) => n.entityRef && matchPattern(pattern, n.entityRef));
    if (!matched.length) {
      warnings.push({ path: `/bindings/batchRules/${rule.id}`, message: `批量规则没有匹配任何实体（${pattern}）` });
      continue;
    }
    for (const node of matched) {
      const target = String(rule.target?.nodeTemplate || '')
        .replaceAll('{root}', node.id)
        .replaceAll('{entity}', node.entityRef);
      if (!known.has(target)) {
        warnings.push({ path: `/bindings/batchRules/${rule.id}`, message: `展开目标不存在：${target}` });
        break;
      }
    }
  }

  for (const ov of json.ui?.overlays || []) {
    if (ov.type === 'label' && !ov.anchor) {
      warnings.push({ path: `/ui/overlays/${ov.id}`, message: 'label 缺少 anchor' });
    } else if (ov.anchor && !ids.has(ov.anchor)) {
      warnings.push({ path: `/ui/overlays/${ov.id}`, message: `anchor 不存在：${ov.anchor}` });
    }
  }

  for (const evt of json.events || []) {
    for (const action of evt.actions || []) {
      if (action.type === 'jump' && !action.url) {
        warnings.push({ path: `/events/${evt.id}`, message: 'jump 动作缺少 url' });
      }
      if (['selectNode', 'highlightNode', 'flyTo'].includes(action.type)) {
        const target = action.node || action.entity;
        if (target && !['$selection', '$binding'].includes(target)
          && !known.has(target) && !entityRefs.has(target)) {
          warnings.push({ path: `/events/${evt.id}`, message: `${action.type} 目标不存在：${target}` });
        }
      }
    }
  }

  // 2D 自由画布（ui.canvas / ui.components）
  const compIds = new Set();
  for (const comp of json.ui?.components || []) {
    if (!comp || !comp.id) continue;
    if (compIds.has(comp.id)) {
      errors.push({ path: `/ui/components/${comp.id}`, message: `2D 组件 id 重复：${comp.id}` });
    }
    compIds.add(comp.id);
    if (comp.type === 'image' && !(comp.config && comp.config.src)) {
      warnings.push({ path: `/ui/components/${comp.id}`, message: '图片组件尚未填写 config.src' });
    }
    for (const b of comp.bindings || []) {
      if (!b.entity || !b.key) {
        warnings.push({ path: `/ui/components/${comp.id}`, message: '数据绑定缺少 entity/key' });
      } else if (b.entity === '$selection') {
        // v1.5：跟随选中实体，entityRef 校验不适用
      } else if (!entityRefs.has(b.entity) && !/^twin:\/\//.test(b.entity)) {
        warnings.push({ path: `/ui/components/${comp.id}`, message: `绑定实体在场景中没有 entityRef：${b.entity}` });
      }
    }
    if (comp.w < 8 || comp.h < 8) {
      warnings.push({ path: `/ui/components/${comp.id}`, message: '组件尺寸过小（<8px）' });
    }

    // v1.5：组件事件（id 唯一 / 动作目标 / 脚本引用）
    const eventIds = new Set();
    for (const evt of comp.events || []) {
      const evtPath = `/ui/components/${comp.id}/events/${evt.id || '?'}`;
      if (!evt.id || eventIds.has(evt.id)) {
        errors.push({ path: evtPath, message: `组件事件 id 为空或重复：${evt.id || '（空）'}` });
      }
      eventIds.add(evt.id);
      const trigger = evt.trigger && evt.trigger.type;
      if (!['click', 'hover'].includes(trigger)) {
        errors.push({ path: evtPath, message: `组件事件 trigger 仅支持 click / hover：${trigger || '（空）'}` });
      }
      for (const action of evt.actions || []) {
        if (!['selectNode', 'highlightNode', 'flyTo', 'select', 'clearSelection', 'toast', 'highlight', 'jump', 'script'].includes(action.type)) continue;
        if (['selectNode', 'highlightNode', 'flyTo'].includes(action.type)) {
          const target = action.node || action.entity;
          if (!target) continue;
          if (target === '$selection') continue;
          if (target === '$binding') {
            if (!(comp.bindings || []).length) {
              warnings.push({ path: evtPath, message: `${action.type} 使用 $binding，但组件没有数据绑定` });
            }
            continue;
          }
          if (!known.has(target) && !entityRefs.has(target)) {
            warnings.push({ path: evtPath, message: `${action.type} 目标不存在：${target}` });
          }
        }
        if (action.type === 'jump' && !action.url) {
          warnings.push({ path: evtPath, message: 'jump 动作缺少 url' });
        }
      }
    }
  }
  const canvasCfg = json.ui?.canvas;
  if (canvasCfg && (!canvasCfg.width || !canvasCfg.height)) {
    warnings.push({ path: '/ui/canvas', message: '画布宽高未设置，Runtime 将使用 1920×1080 默认值' });
  }

  // 3D 辅助（schema v1.2）：glTF / 剖切 / 标注 / 漫游 / 特效；v2.0：obj / stl / fbx / pointcloud
  const nodeIds = new Set((json.nodes || []).map((n) => n.id));
  for (const node of json.nodes || []) {
    if (!MODEL_KEYS.includes(node.kind)) continue;
    const label = KIND_LABELS[node.kind] || node.kind;
    const cfg = node[node.kind];
    if (!cfg || !cfg.url) {
      warnings.push({ path: `/nodes/${node.id}`, message: `${label} 节点缺少 ${node.kind}.url` });
    } else if (!(String(cfg.url).startsWith('/models/') || (IS_DEMO && String(cfg.url).startsWith('../models/')))) {
      warnings.push({ path: `/nodes/${node.id}`, message: `${label} url 建议放在 /models/ 资源目录：${cfg.url}` });
    }
  }
  const clip = json.clipping;
  if (clip && clip.enabled && clip.scope && clip.scope !== 'global' && !nodeIds.has(clip.scope)) {
    warnings.push({ path: '/clipping', message: `剖切范围节点不存在：${clip.scope}` });
  }
  for (const anno of json.annotations || []) {
    if (!nodeIds.has(anno.anchor)) {
      warnings.push({ path: `/annotations/${anno.id}`, message: `标注锚点不存在：${anno.anchor}` });
    }
  }
  if (json.tour && json.tour.enabled !== false && (json.tour.points || []).length === 1) {
    warnings.push({ path: '/tour', message: '漫游开启但只有 1 个快照点，Runtime 不显示播放按钮' });
  }
  const fxIds = new Set();
  for (const fx of json.effects || []) {
    if (!fx || !fx.id) continue;
    if (fxIds.has(fx.id)) errors.push({ path: `/effects/${fx.id}`, message: `特效 id 重复：${fx.id}` });
    fxIds.add(fx.id);
    effectParamIssues(fx, `/effects/${fx.id}`, errors);
    if (fx.node && !nodeIds.has(fx.node)) {
      // v1.6 起粒子挂载节点按语义错误处理（代码模式/保存都会被拒绝）
      errors.push({ path: `/effects/${fx.id}`, message: `特效挂载节点不存在：${fx.node}` });
    }
    if (fx.type === 'custom') {
      if (!fx.nodeParticleSystemSet || typeof fx.nodeParticleSystemSet !== 'object') {
        errors.push({ path: `/effects/${fx.id}`, message: 'custom 特效缺少 nodeParticleSystemSet（请用 NPE 编辑器生成）' });
      }
      if (!fx.node) {
        warnings.push({ path: `/effects/${fx.id}`, message: 'custom 特效未指定挂载节点，将落在场景原点' });
      }
    }
  }

  // 材质库（schema v1.6）：id 唯一 / 节点引用 / NodeMaterial 数据 / 纹理路径
  const materialIds = new Set();
  // 演示版纹理引用为 ../assets/textures/...（Studio 位于站点子路径，站点根才是 /assets）
  const texturePattern = IS_DEMO
    ? /^(?:\.\.)?\/assets\/textures\/[A-Za-z0-9][A-Za-z0-9._/-]*\.(png|jpe?g|webp)$/
    : /^\/assets\/textures\/[A-Za-z0-9][A-Za-z0-9._/-]*\.(png|jpe?g|webp)$/;
  for (const mat of json.materials || []) {
    if (!mat || !mat.id) continue;
    if (materialIds.has(mat.id)) {
      errors.push({ path: `/materials/${mat.id}`, message: `材质 id 重复：${mat.id}` });
    }
    materialIds.add(mat.id);
    if (mat.type === 'node' && (!mat.nodeMaterial || typeof mat.nodeMaterial !== 'object')) {
      errors.push({ path: `/materials/${mat.id}`, message: 'type=node 的材质缺少 nodeMaterial 序列化数据' });
    }
    for (const [role, url] of Object.entries(mat.textures || {})) {
      if (!url) continue;
      // materialTextures 里 scale / uScale / vScale 是数值参数（非纹理路径），跳过
      if (typeof url !== 'string') continue;
      if (!texturePattern.test(url)) {
        errors.push({ path: `/materials/${mat.id}/textures/${role}`, message: `纹理路径不合法：${url}（需放在 /assets/textures/ 下）` });
      }
    }
    // 视觉轨 ④：自定义片段着色器语义校验（与 Runtime / 服务端共用 validateCustomShader）
    if (mat.shader) {
      const check = validateCustomShader(mat.shader);
      for (const e of check.errors) errors.push({ path: `/materials/${mat.id}/shader${e.path || ''}`, message: e.message });
      for (const w of check.warnings) warnings.push({ path: `/materials/${mat.id}/shader${w.path || ''}`, message: w.message });
    }
  }
  for (const node of json.nodes || []) {
    if (node.materialRef && !materialIds.has(node.materialRef)) {
      errors.push({ path: `/nodes/${node.id}`, message: `materialRef 指向不存在的材质：${node.materialRef}` });
    }
  }
  const pp = json.postProcessing;
  if (pp?.enabled && pp.toneMapping?.enabled && !['standard', 'aces', 'neutral'].includes(pp.toneMapping?.type)) {
    errors.push({ path: '/postProcessing/toneMapping', message: `色调映射类型不支持：${pp.toneMapping?.type}` });
  }

  // 动画时间线（schema v1.7）：id 唯一 / 轨道目标 / 关键帧值类型 / playAnimation 引用
  const animationIds = new Set();
  for (const anim of json.animations || []) {
    if (!anim || !anim.id) continue;
    if (animationIds.has(anim.id)) {
      errors.push({ path: `/animations/${anim.id}`, message: `动画 id 重复：${anim.id}` });
    }
    animationIds.add(anim.id);
    const issues = animationSemanticIssues(anim, json, known);
    errors.push(...issues.errors);
    warnings.push(...issues.warnings);
  }
  for (const evt of json.events || []) {
    animationActionIssues(evt, `/events/${evt.id}`, animationIds, errors);
    for (const action of evt.actions || []) effectActionIssues(action, `/events/${evt.id}`, fxIds, errors);
  }
  for (const comp of json.ui?.components || []) {
    for (const evt of comp.events || []) {
      animationActionIssues(evt, `/ui/components/${comp.id}/events/${evt.id}`, animationIds, errors);
      for (const action of evt.actions || []) effectActionIssues(action, `/ui/components/${comp.id}/events/${evt.id}`, fxIds, errors);
    }
  }

  // 脚本动作 + scripts 复用表（schema v1.3）：长度上限 / 语法 / 引用完整性
  const scriptTable = json.scripts || {};
  for (const [sid, code] of Object.entries(scriptTable)) {
    if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(sid)) {
      errors.push({ path: `/scripts/${sid}`, message: `脚本 id 不合法：${sid}` });
      continue;
    }
    const bad = checkScriptSyntax(code);
    if (bad) errors.push({ path: `/scripts/${sid}`, message: bad });
  }
  const checkScriptAction = (action, path) => {
    if (!action || action.type !== 'script') return;
    if (action.scriptId && !(action.scriptId in scriptTable)) {
      errors.push({ path, message: `scriptId 不存在：${action.scriptId}` });
      return;
    }
    const code = resolveScriptCode(json, action);
    if (!code) {
      errors.push({ path, message: '脚本动作缺少 script/scriptId' });
      return;
    }
    const bad = checkScriptSyntax(code);
    if (bad) errors.push({ path, message: `脚本「${action.scriptId || '内联'}」${bad}` });
  };
  for (const evt of json.events || []) {
    for (const action of evt.actions || []) checkScriptAction(action, `/events/${evt.id}`);
  }
  for (const comp of json.ui?.components || []) {
    for (const evt of comp.events || []) {
      for (const action of evt.actions || []) {
        checkScriptAction(action, `/ui/components/${comp.id}/events/${evt.id}`);
      }
    }
  }

  // 事件编排 v2（schema v1.9）：变量 / 触发器引用 / 动作树 / 表达式 / 白名单 / emit 循环
  {
    const issues = orchestrationSemanticIssues(json, {
      known,
      entityRefs,
      compIds,
      animationIds,
      fxIds,
      scripts: scriptTable,
      scene: json,
    });
    errors.push(...issues.errors);
    warnings.push(...issues.warnings);
  }

  // ③ 光照/阴影/渲染质量语义
  renderSemanticIssues(json, errors, warnings);

  const ok = schemaOk && errors.length === 0;
  state.validation = { ok, errors, warnings };
  document.body.dataset.validation = ok ? (warnings.length ? 'warn' : 'ok') : 'error';
  return state.validation;
}

export async function saveScene() {
  validateNow();
  if (!state.validation.ok) {
    setMessage(`校验失败（${state.validation.errors.length} 个错误），未保存`, 'error', 5000);
    return false;
  }
  state.saving = true;
  try {
    const res = await fetch('/api/scene', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ file: state.file, scene: snapshot() }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      const detail = (data.errors || []).map((e) => `${e.path} ${e.message}`).join('；');
      setMessage(`保存失败：${data.error || res.status}${detail ? ' · ' + detail : ''}`, 'error', 8000);
      return false;
    }
    state.dirty = false;
    state.lastSavedAt = Date.now();
    if (data.scenes) state.sceneList = data.scenes;
    setMessage(IS_DEMO ? `已保存 ${data.file}（保存在浏览器本地，可「保存并应用 Runtime」预览）` : `已保存 ${data.file}（public + dist）`, 'info', 4000);
    return true;
  } catch (e) {
    setMessage('保存失败：' + e.message, 'error', 6000);
    return false;
  } finally {
    state.saving = false;
  }
}

export function runtimePreviewUrl(file = state.file) {
  if (IS_DEMO) return demoLocalSceneUrl(file);
  return `http://127.0.0.1:5180/?demo=1&scene=/scenes/${encodeURIComponent(file)}`;
}

export async function applyToRuntime() {
  const ok = await saveScene();
  if (!ok) return null;
  const url = runtimePreviewUrl();
  state.runtimeUrl = url;
  window.open(url, '_blank');
  return url;
}

export function downloadScene() {
  // 演示版编辑器内部使用 ../models 相对路径，导出时转回规范的 /models 形态
  const text = JSON.stringify(IS_DEMO ? mapAssetUrls(snapshot(), false) : snapshot(), null, 2) + '\n';
  const blob = new Blob([text], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = state.file;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export async function importSceneFile(file) {
  const text = await file.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch (e) {
    setMessage('导入失败：不是合法 JSON', 'error', 5000);
    return false;
  }
  const name = /^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/.test(file.name) ? file.name : 'imported.scene.json';
  // 演示版：导入的 scene.json 使用规范 /models、/assets 路径，进入编辑器前转成子路径可用的相对形态
  await applyScene(IS_DEMO ? mapAssetUrls(json, true) : json, name, { dirty: true });
  const ok = validateNow().ok;
  setMessage(ok ? `已导入 ${file.name}` : '已导入，但校验未通过（见校验面板）', ok ? 'info' : 'warning', 4000);
  return true;
}

export async function applyJsonText(text) {
  let json;
  try {
    json = JSON.parse(text);
  } catch (e) {
    setMessage('JSON 解析失败：' + e.message, 'error', 5000);
    return false;
  }
  // 演示版：JSON 代码模式展示规范 /models、/assets 路径，应用时再转回演示相对路径
  await applyScene(IS_DEMO ? mapAssetUrls(json, true) : json, state.file, { dirty: true });
  const ok = validateNow().ok;
  setMessage(ok ? '已应用 JSON 文本' : '已应用，但校验未通过（见校验面板）', ok ? 'info' : 'warning', 4000);
  return ok;
}

export function prettyJson() {
  return JSON.stringify(IS_DEMO ? mapAssetUrls(snapshot(), false) : snapshot(), null, 2);
}
