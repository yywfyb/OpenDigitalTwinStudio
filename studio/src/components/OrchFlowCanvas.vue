<script setup>
// P3-M2：LogicFlow 可视化编排画布。
// - 把当前场景的 orchestrations[] 渲染为「触发 → 动作」节点图（if 分 then/else、sequence 子序列）；
// - 节点可拖动：松开后坐标持久化到 orchestrations[].layout（场景 JSON，可撤销/重做）；
// - 点击节点或无连线区域元素选中对应编排（与右侧编排编辑区联动）；
// - 工具栏：适应画布 / 自动重排（清除 layout 并重新分层布局）/ 放大（全屏浮层）/ 缩放。
// 说明：结构编辑（增删动作、改条件/参数）仍由右侧动作树与代码模式完成，画布不提供连线增删。
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import LogicFlow, { HtmlNode, HtmlNodeModel } from '@logicflow/core';
import '@logicflow/core/es/index.css';
import { state, clearOrchestrationLayout, setOrchFlowPosition } from '../editor/store.js';
import { ORCH_FLOW, buildOrchFlowData } from '../editor/orchFlow.js';

const props = defineProps({
  selectedId: { type: String, default: '' },
});
const emit = defineEmits(['select']);

const wrapRef = ref(null);
const canvasRef = ref(null);
const expanded = ref(false);
const stats = ref({ nodes: 0, edges: 0, orchestrations: 0 });

let lf = null;
let resizeObs = null;
let renderTimer = 0;
let lastSignature = '';
let destroyed = false;

const NODE_TYPE = 'orch-node';

// 自定义 HTML 节点内容（挂在 foreignObject 内；节点坐标变化时 LogicFlow 不重建 DOM，仅 properties 变化才重建）
function buildOrchNodeDom(rootEl, p) {
  rootEl.innerHTML = '';
  const box = document.createElement('div');
  box.className = `orch-flow-node kind-${p.kind || 'action'}${p.disabled ? ' disabled' : ''}`;
  box.setAttribute('data-testid', 'orch-flow-node');
  box.setAttribute('data-orch-id', p.orchId || '');
  box.setAttribute('data-orch-key', p.orchKey || '');
  box.setAttribute('data-kind', p.kind || 'action');
  if (p.actionType) box.setAttribute('data-action-type', p.actionType);

  const head = document.createElement('div');
  head.className = 'orch-flow-node-head';
  const dot = document.createElement('span');
  dot.className = 'orch-flow-dot';
  const title = document.createElement('span');
  title.className = 'orch-flow-title';
  title.textContent = p.title || '';
  head.appendChild(dot);
  head.appendChild(title);

  const detail = document.createElement('div');
  detail.className = 'orch-flow-detail';
  detail.textContent = p.detail || '';
  detail.title = p.detail || '';

  box.appendChild(head);
  box.appendChild(detail);
  rootEl.appendChild(box);
}

class OrchFlowNodeView extends HtmlNode {
  setHtml(rootEl) {
    buildOrchNodeDom(rootEl, this.props.model.properties || {});
  }
}

class OrchFlowNodeModel extends HtmlNodeModel {
  setAttributes() {
    super.setAttributes();
    this.width = ORCH_FLOW.nodeW;
    this.height = ORCH_FLOW.nodeH;
  }
}

function createLogicFlow() {
  const container = canvasRef.value;
  if (!container) return;
  const instance = new LogicFlow({
    container,
    grid: { size: 12, visible: true, type: 'dot', config: { color: '#223046', thickness: 1.2 } },
    background: { backgroundColor: '#0c1420' },
    keyboard: { enabled: false },
    isSilentMode: false,
    history: false,
    animation: false,
    snapline: true,
    edgeType: 'polyline',
    adjustEdge: false,
    adjustEdgeStartAndEnd: false,
    adjustEdgeMiddle: false,
    adjustNodePosition: true,
    hideAnchors: true,
    allowRotate: false,
    allowResize: false,
    autoExpand: false,
    textEdit: false,
    nodeTextEdit: false,
    edgeTextEdit: false,
    textDraggable: false,
    nodeTextDraggable: false,
    edgeTextDraggable: false,
    stopScrollGraph: true,
    stopZoomGraph: true,
    stopMoveGraph: false,
    guards: {
      // 画布不允许删除节点/连线（结构编辑走右侧动作树）
      beforeDelete: () => false,
    },
    style: {
      baseEdge: { stroke: '#4f7da8', strokeWidth: 1.5 },
      polyline: { stroke: '#4f7da8', strokeWidth: 1.5 },
      edgeText: {
        fontSize: 11,
        color: '#b7d0ea',
        background: { fill: '#0c1420', stroke: '#243a55', strokeWidth: 1, radius: 4 },
      },
      html: { fill: 'transparent', stroke: 'transparent', shadow: false },
      snapline: { stroke: '#4f7da8', strokeDasharray: '3,3', strokeWidth: 1 },
      outline: { stroke: 'transparent', strokeWidth: 0 },
      edgeOutline: { stroke: 'transparent', strokeWidth: 0 },
    },
  });
  instance.register({ type: NODE_TYPE, view: OrchFlowNodeView, model: OrchFlowNodeModel });

  instance.on('node:click', ({ data }) => {
    const orchId = data?.properties?.orchId;
    if (orchId) emit('select', orchId);
  });
  instance.on('edge:click', ({ data }) => {
    const orchId = data?.properties?.orchId;
    if (orchId) emit('select', orchId);
  });
  instance.on('node:drop', ({ data }) => {
    const p = data?.properties || {};
    if (!p.orchId || !p.orchKey) return;
    setOrchFlowPosition(p.orchId, p.orchKey, data.x, data.y);
  });
  lf = instance;
}

function readTransform() {
  try {
    const t = lf.getTransform();
    return { SCALE_X: t.SCALE_X, SCALE_Y: t.SCALE_Y, TRANSLATE_X: t.TRANSLATE_X, TRANSLATE_Y: t.TRANSLATE_Y };
  } catch (_) {
    return null;
  }
}

function writeTransform(t) {
  if (!t || !lf) return;
  try {
    const tm = lf.graphModel.transformModel;
    tm.SCALE_X = t.SCALE_X;
    tm.SCALE_Y = t.SCALE_Y;
    tm.TRANSLATE_X = t.TRANSLATE_X;
    tm.TRANSLATE_Y = t.TRANSLATE_Y;
  } catch (_) { /* ignore */ }
}

function fit() {
  if (!lf) return;
  try { lf.fitView(16, 16); } catch (_) { /* ignore */ }
}

function zoomBy(factor) {
  if (!lf) return;
  try {
    const cur = lf.getTransform().SCALE_X || 1;
    const next = Math.min(2.2, Math.max(0.2, Math.round(cur * factor * 100) / 100));
    lf.zoom(next);
  } catch (_) { /* ignore */ }
}

function highlightCurrent() {
  const root = canvasRef.value;
  if (!root) return;
  const sel = props.selectedId || '';
  const list = root.querySelectorAll('[data-testid="orch-flow-node"]');
  for (const el of list) {
    el.classList.toggle('current', !!sel && el.getAttribute('data-orch-id') === sel);
  }
}

function applyNow(opts = {}) {
  if (!lf || destroyed) return;
  const data = buildOrchFlowData(state.scene?.orchestrations || []);
  stats.value = data.stats;
  const sig = JSON.stringify(data);
  if (!opts.force && sig === lastSignature) {
    highlightCurrent();
    return;
  }
  lastSignature = sig;
  if (!data.nodes.length) {
    try { lf.clearData(); } catch (_) { /* ignore */ }
    if (opts.fit) fit();
    highlightCurrent();
    return;
  }
  const prev = opts.fit ? null : readTransform();
  try {
    lf.render({ nodes: data.nodes, edges: data.edges });
  } catch (e) {
    console.warn('[orch-flow] 渲染编排画布失败', e);
    return;
  }
  if (prev) writeTransform(prev);
  if (opts.fit) fit();
  highlightCurrent();
}

function scheduleRender() {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => applyNow(), 120);
}

function syncSize(refit = false) {
  const el = canvasRef.value;
  if (!el || !lf) return;
  try {
    lf.resize(el.clientWidth, el.clientHeight);
    if (refit) fit();
  } catch (_) { /* ignore */ }
}

function onFit() {
  applyNow();
  fit();
}

function onAutoLayout() {
  clearOrchestrationLayout();
  // 立即按自动分层布局重绘并适配视口（watch 的防抖回调随后因签名相同直接跳过）
  applyNow({ fit: true });
}

async function toggleExpanded() {
  expanded.value = !expanded.value;
  await nextTick();
  // 等布局/过渡完成后再同步尺寸并适配
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  syncSize(true);
}

onMounted(async () => {
  await nextTick();
  if (destroyed) return;
  createLogicFlow();
  applyNow({ fit: true, force: true });
  if (canvasRef.value && typeof ResizeObserver !== 'undefined') {
    resizeObs = new ResizeObserver(() => syncSize(false));
    resizeObs.observe(canvasRef.value);
  }
});

onBeforeUnmount(() => {
  destroyed = true;
  clearTimeout(renderTimer);
  try { resizeObs?.disconnect(); } catch (_) { /* ignore */ }
  try { lf?.destroy?.(); } catch (_) { /* ignore */ }
  lf = null;
});

watch(
  () => state.scene?.orchestrations,
  () => scheduleRender(),
  { deep: true },
);
watch(
  () => props.selectedId,
  () => nextTick(highlightCurrent),
);
</script>

<template>
  <div ref="wrapRef" class="orch-flow-wrap" :class="{ expanded }" data-testid="orch-flow-wrap">
    <div class="orch-flow-toolbar">
      <span class="orch-flow-caption">
        LogicFlow 画布
        <span class="dim" data-testid="orch-flow-stats">{{ stats.orchestrations }} 编排 · {{ stats.nodes }} 节点 · {{ stats.edges }} 连线</span>
      </span>
      <span class="grow"></span>
      <button class="small" title="适应画布（把全部节点缩放到可视范围）" data-testid="orch-flow-fit" @click="onFit">适应</button>
      <button class="small" title="清除拖动坐标并自动分层重排" data-testid="orch-flow-auto" @click="onAutoLayout">自动重排</button>
      <button class="small" title="缩小" data-testid="orch-flow-zoom-out" @click="zoomBy(0.85)">－</button>
      <button class="small" title="放大" data-testid="orch-flow-zoom-in" @click="zoomBy(1.18)">＋</button>
      <button class="small" :title="expanded ? '还原画布大小' : '全屏放大画布'" data-testid="orch-flow-expand" @click="toggleExpanded">
        {{ expanded ? '还原' : '放大' }}
      </button>
    </div>
    <div ref="canvasRef" class="orch-flow-canvas" data-testid="orch-flow-canvas"></div>
    <div v-if="!stats.nodes" class="orch-flow-empty" data-testid="orch-flow-empty">
      暂无编排：点下方「+ 编排」或模板新建，节点图会显示在这里。
    </div>
    <div v-else class="orch-flow-foot">
      拖动节点调整布局（写入 orchestrations[].layout，可撤销）；点击节点选中编排；动作增删/改参数在下方动作树或代码模式中完成。
    </div>
  </div>
</template>

<style scoped>
.orch-flow-wrap { display: flex; flex-direction: column; gap: 5px; }
.orch-flow-toolbar { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.orch-flow-caption { font-size: 11px; font-weight: 600; opacity: 0.9; display: flex; align-items: baseline; gap: 6px; }
.orch-flow-caption .dim { font-weight: 400; opacity: 0.7; }
.orch-flow-wrap.expanded {
  position: fixed;
  inset: 0;
  z-index: 400;
  background: #0a1220;
  padding: 10px 12px;
  border: 1px solid var(--line, #24344a);
}
.orch-flow-canvas {
  position: relative;
  height: 300px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 6px;
  overflow: hidden;
  background: #0c1420;
}
.orch-flow-wrap.expanded .orch-flow-canvas { flex: 1; height: auto; min-height: 0; }
.orch-flow-foot { font-size: 10.5px; opacity: 0.55; line-height: 1.4; }
</style>
