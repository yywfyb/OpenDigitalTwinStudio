<script setup>
// Unity-like Inspector（P4-M4）：固定 Transform + 可选组件列表。
// 组件：Material / Effects / Animation / Events / Bindings / Label，头部支持折叠、启用开关、重置、删除。
// 底层仍是 scene 既有字段（materialRef/material、effects、animations、events、bindings、ui.overlays），
// componentState 仅记录显式禁用（schema v1.8，旧场景无该字段视为启用）。
import { computed, ref } from 'vue';
import {
  state,
  setTransformAxis,
  setVisible,
  setMaterialField,
  clearMaterial,
  rebuildScene,
  setGizmoMode,
  setGltfField,
  setModelField,
  materials,
  assignMaterialToNode,
  clearNodeMaterialRef,
  isNodeLocked,
  toggleNodeLock,
  NODE_COMPONENTS,
  NODE_MAT_DEFAULTS,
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
  deleteSelection,
  setOverlayField,
  removeOverlay,
  setMaterialTexture,
  setMessage,
} from '../editor/store.js';
import { KIND_LABELS } from '../editor/defaults.js';
import { isModelKind } from '@viewer/src/runtime/models.js';

const TEXTURE_ROLES = [
  { key: 'albedo', label: 'Albedo 基础色' },
  { key: 'normal', label: 'Normal 法线' },
  { key: 'emissive', label: 'Emissive 自发光' },
];

const selectedNodes = computed(() => {
  const ids = state.selectedIds || [];
  const map = new Map((state.scene?.nodes || []).map((n) => [n.id, n]));
  return ids.map((id) => map.get(id)).filter(Boolean);
});
const multi = computed(() => selectedNodes.value.length > 1);
const node = computed(() => (multi.value ? null : state.scene?.nodes.find((n) => n.id === state.selectedId)));

const groups = computed(() => (state.scene?.nodes || []).filter((n) => n.kind === 'group' && n.id !== node.value?.id));
const entityOptions = computed(() => {
  const set = new Set(['Motor-01', 'Pump-01', 'Tank-01']);
  for (const n of state.scene?.nodes || []) if (n.entityRef) set.add(n.entityRef);
  return [...set];
});

const rel = computed(() => (node.value ? nodeRelation(node.value.id) : { effects: [], animations: [], events: [], rules: [], overlays: [] }));
const presence = computed(() => (node.value ? nodeComponentPresence(node.value.id) : {}));
const missingComponents = computed(() => NODE_COMPONENTS.filter((c) => !presence.value[c.key]));
const addComp = ref('');

const componentCounts = computed(() => ({
  material: presence.value.material ? 1 : 0,
  fx: rel.value.effects.length,
  animation: rel.value.animations.length,
  events: rel.value.events.length,
  bindings: rel.value.rules.length,
  label: rel.value.overlays.length,
}));

function compLabel(key) {
  return NODE_COMPONENTS.find((c) => c.key === key)?.label || key;
}

function isEnabled(key) {
  return node.value ? nodeComponentEnabled(node.value.id, key) : true;
}

function onToggleEnabled(key, e) {
  if (!node.value) return;
  setNodeComponentEnabled(node.value.id, key, e.target.checked);
}

function onReset(key) {
  if (!node.value) return;
  resetNodeComponent(node.value.id, key);
}

function onRemove(key) {
  if (!node.value) return;
  const n = componentCounts.value[key] || 0;
  if (!window.confirm(`删除节点「${node.value.name || node.value.id}」的组件 ${compLabel(key)}？\n将移除 ${n} 项数据（可 Ctrl+Z 撤销）。`)) return;
  removeNodeComponent(node.value.id, key);
}

function onAddComponent() {
  if (!node.value || !addComp.value) return;
  addNodeComponent(node.value.id, addComp.value);
  addComp.value = '';
}

function onAddMissing(key) {
  if (!node.value) return;
  addNodeComponent(node.value.id, key);
}

function axisValue(group, i, fallback = 0) {
  const arr = node.value?.transform?.[group];
  return Array.isArray(arr) && typeof arr[i] === 'number' ? arr[i] : fallback;
}

function toDeg(rad) {
  return Number((rad * 180 / Math.PI).toFixed(2));
}

function setAxis(group, i, raw) {
  setTransformAxis(node.value.id, group, i, Number(raw));
}

function setRotation(i, raw) {
  setTransformAxis(node.value.id, 'rotation', i, Number(raw) * Math.PI / 180);
}

function onVisible(e) {
  setVisible(node.value.id, e.target.checked);
}

function onParent(e) {
  const value = e.target.value;
  if (value) node.value.parent = value;
  else delete node.value.parent;
  rebuildScene();
}

function matValue(key) {
  return node.value?.material?.[key] ?? NODE_MAT_DEFAULTS[key];
}

function onMatColor(key, e) {
  setMaterialField(node.value.id, key, e.target.value);
}

function onAlpha(e) {
  const v = Math.min(1, Math.max(0, Number(e.target.value)));
  setMaterialField(node.value.id, 'alpha', Number.isFinite(v) ? v : 1);
}

function onGltfUrl(e) {
  const v = e.target.value.trim();
  if (v) setGltfField(node.value.id, 'url', v);
}
function onGltfUnit(e) {
  const v = Number(e.target.value);
  if (v > 0) setGltfField(node.value.id, 'unitScale', v);
}

// ---- M2 模型引用节点（gltf/obj/stl/fbx/pointcloud） ----
const MODEL_HINTS = {
  gltf: 'glTF 按「米」建模，scene 单位 = 米；unitScale 乘在实例根节点缩放上（1 = 原尺寸）。',
  obj: 'OBJ 无单位约定：按导出单位换算到米（mm→0.001，cm→0.01）；OBJ 不加载 .mtl，材质用下方 Material 组件或 materialRef。',
  stl: 'STL 无单位约定：按导出单位换算到米（mm→0.001）；STL 仅三角网格，无材质/颜色（用 Material 组件或 materialRef 指定）。',
  fbx: 'FBX 默认保持原单位（unitScale=1）；按导出单位设置 unitScale。内置 loader 支持网格/材质/层级，不支持动画/蒙皮/约束。',
};
const MODEL_PLACEHOLDERS = {
  gltf: '/models/robot.glb',
  obj: '/models/valve.obj',
  stl: '/models/impeller.stl',
  fbx: '/models/cabinet.fbx',
  pointcloud: '/models/scan.ply',
};
const isModel = computed(() => isModelKind(node.value?.kind));
const kindLabel = computed(() => KIND_LABELS[node.value?.kind] || '模型');
const modelCfg = computed(() => (node.value && node.value[node.value.kind]) || {});
function modelHint(kind) { return MODEL_HINTS[kind] || ''; }
function modelPlaceholder(kind) { return MODEL_PLACEHOLDERS[kind] || '/models/model.obj'; }
function onModelUrl(e) {
  const v = e.target.value.trim();
  if (v) setModelField(node.value.id, 'url', v);
}
function onModelUnit(e) {
  const v = Number(e.target.value);
  if (v > 0) setModelField(node.value.id, 'unitScale', v);
}
function onModelNum(key, min, max, fallback, e) {
  const raw = Number(e.target.value);
  const v = Number.isFinite(raw) ? Math.min(max, Math.max(min, raw)) : fallback;
  setModelField(node.value.id, key, v);
}

function onMaterialRef(e) {
  const value = e.target.value;
  if (value) assignMaterialToNode(node.value.id, value);
  else clearNodeMaterialRef(node.value.id);
}
function openMaterialTab() {
  state.tab = 'materials';
}
function openTab(tab) {
  state.tab = tab;
}

// Label 组件内联编辑
function overlayTitle(e, ov) {
  setOverlayField(ov.id, 'title', e.target.value);
}
function overlayWidth(e, ov) {
  const v = Number(e.target.value);
  if (Number.isFinite(v) && v > 0) setOverlayField(ov.id, 'width', v);
}
function overlayOffsetY(e, ov) {
  const v = Number(e.target.value);
  if (!Number.isFinite(v)) return;
  const off = Array.isArray(ov.offset) ? [...ov.offset] : [0, 2, 0];
  off[1] = v;
  setOverlayField(ov.id, 'offset', off);
}
function onRemoveOverlay(ov) {
  if (!window.confirm(`删除标签「${ov.title || ov.id}」？`)) return;
  removeOverlay(ov.id);
}

// 材质槽拖放：材质库 -> Material；资源库纹理 -> 材质纹理槽
const texRole = ref('albedo');
const matDragOver = ref(false);
function onMatDragOver(e) {
  matDragOver.value = true;
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
}
function onMatDrop(e) {
  matDragOver.value = false;
  if (!node.value) return;
  const materialId = e.dataTransfer?.getData('application/x-dt-material') || '';
  if (materialId) {
    assignMaterialToNode(node.value.id, materialId);
    return;
  }
  const textureUrl = e.dataTransfer?.getData('application/x-dt-texture') || '';
  if (!textureUrl) return;
  if (!node.value.materialRef) {
    setMessage('该节点尚未引用库材质：先选择库材质，再拖入纹理', 'warn', 3200);
    return;
  }
  setMaterialTexture(node.value.materialRef, texRole.value, textureUrl);
}

// 多选批量
const batchComp = ref('material');
const batchEnabled = ref(true);
function onBatchEnable() {
  setNodesComponentEnabled(state.selectedIds || [], batchComp.value, batchEnabled.value);
}
function onBatchVisible(visible) {
  setNodesVisible(state.selectedIds || [], visible);
}
function onBatchLock(locked) {
  setNodesLocked(state.selectedIds || [], locked);
}
function onBatchDelete() {
  const n = selectedNodes.value.length;
  if (!window.confirm(`删除选中的 ${n} 个节点及其子树？可 Ctrl+Z 撤销。`)) return;
  deleteSelection();
}
</script>

<template>
  <div v-if="!node && !multi" class="empty-hint pad">在左侧场景树或视口中选择一个节点。</div>

  <div v-else-if="multi" class="form-stack inspector-stack" data-testid="multi-select-inspector">
    <details open class="insp-section">
      <summary>{{ selectedNodes.length }} 个对象 <span class="dim">多选批量编辑</span></summary>
      <div class="insp-body">
        <ul class="insp-link-list multi-node-list">
          <li v-for="n in selectedNodes" :key="n.id">
            <span class="mono">{{ n.id }}</span>
            <span class="dim">{{ n.name || n.kind }}</span>
          </li>
        </ul>
        <div class="section-sub">显隐 / 锁定</div>
        <div class="insp-btn-row">
          <button class="small" data-testid="multi-show" @click="onBatchVisible(true)">显示</button>
          <button class="small" @click="onBatchVisible(false)">隐藏</button>
          <button class="small" data-testid="multi-lock" @click="onBatchLock(true)">锁定</button>
          <button class="small" @click="onBatchLock(false)">解锁</button>
        </div>
        <div class="section-sub">批量启用/禁用组件</div>
        <div class="field-row">
          <label>组件</label>
          <select v-model="batchComp" data-testid="multi-comp-select">
            <option v-for="c in NODE_COMPONENTS" :key="c.key" :value="c.key">{{ c.label }}</option>
          </select>
        </div>
        <div class="insp-btn-row">
          <button class="small" data-testid="multi-comp-enable" @click="batchEnabled = true; onBatchEnable()">启用</button>
          <button class="small" data-testid="multi-comp-disable" @click="batchEnabled = false; onBatchEnable()">禁用</button>
        </div>
        <div class="hint">只作用于实际挂载了该组件的节点；Transform 多选编辑请使用视口 gizmo（以平均枢轴生效）。</div>
        <div class="insp-btn-row">
          <button class="small danger grow" data-testid="multi-delete" @click="onBatchDelete">删除选中对象</button>
        </div>
      </div>
    </details>
  </div>

  <div v-else class="form-stack inspector-stack">
    <details open class="insp-section" data-testid="insp-section-node">
      <summary>
        节点
        <span class="mono dim">{{ node.kind }}</span>
        <button class="small insp-lock" :class="{ locked: isNodeLocked(node.id) }" @click.stop.prevent="toggleNodeLock(node.id)">
          {{ isNodeLocked(node.id) ? '已锁定' : '锁定' }}
        </button>
      </summary>
      <div class="insp-body">
        <div class="field-row">
          <label>节点 id</label>
          <input :value="node.id" readonly class="mono" />
        </div>
        <div class="field-row">
          <label>显示名</label>
          <input v-model="node.name" data-testid="node-name" />
        </div>
        <div class="field-row">
          <label>kind</label>
          <input :value="node.kind" readonly />
        </div>
        <div class="field-row">
          <label>父节点</label>
          <select :value="node.parent || ''" @change="onParent">
            <option value="">（无）</option>
            <option v-for="g in groups" :key="g.id" :value="g.id">{{ g.name || g.id }}</option>
          </select>
        </div>
        <div class="field-row">
          <label>entityRef</label>
          <input v-model="node.entityRef" list="entity-options" placeholder="ThingsBoard 设备名" />
          <datalist id="entity-options">
            <option v-for="e in entityOptions" :key="e" :value="e" />
          </datalist>
        </div>
        <div class="field-row">
          <label>可见</label>
          <label class="check-line">
            <input type="checkbox" :checked="node.visible !== false" data-testid="visible" @change="onVisible" />
            <span>在 Runtime 中显示</span>
          </label>
        </div>
      </div>
    </details>

    <details
      v-if="isModel"
      open
      class="insp-section"
      :data-testid="node.kind === 'gltf' ? 'insp-section-gltf' : 'insp-section-model'"
      :data-kind="node.kind"
    >
      <summary>{{ kindLabel }}</summary>
      <div class="insp-body">
        <div class="field-row">
          <label>模型 URL</label>
          <input
            :value="modelCfg.url || ''"
            class="mono"
            :data-testid="node.kind === 'gltf' ? 'gltf-url' : 'model-url'"
            :placeholder="modelPlaceholder(node.kind)"
            @change="onModelUrl"
          />
        </div>
        <template v-if="node.kind === 'pointcloud'">
          <div class="field-row">
            <label>pointSize</label>
            <input
              type="number"
              min="1"
              max="20"
              step="0.5"
              :value="modelCfg.pointSize ?? 2"
              data-testid="pc-point-size"
              @change="onModelNum('pointSize', 1, 20, 2, $event)"
            />
          </div>
          <div class="field-row">
            <label>maxPoints</label>
            <input
              type="number"
              min="1000"
              max="2000000"
              step="1000"
              :value="modelCfg.maxPoints ?? 150000"
              data-testid="pc-max-points"
              @change="onModelNum('maxPoints', 1000, 2000000, 150000, $event)"
            />
          </div>
          <div class="hint">
            点云（PLY/PCD/LAS）：总点数超过 maxPoints 时按 stride=ceil(total/maxPoints) 均匀抽样渲染（默认 150000，硬上限 2000000）；
            pointSize 为点尺寸（像素）。坐标按文件原样读取，Z-up 点云可把 Transform 的 X 旋转设为 -1.5708。
          </div>
        </template>
        <template v-else>
          <div class="field-row">
            <label>unitScale</label>
            <input
              type="number"
              min="0.001"
              step="0.1"
              :value="modelCfg.unitScale ?? 1"
              :data-testid="node.kind === 'gltf' ? 'gltf-unit' : 'model-unit'"
              @change="onModelUnit"
            />
          </div>
          <div class="hint">{{ modelHint(node.kind) }}</div>
        </template>
      </div>
    </details>

    <details open class="insp-section" data-testid="insp-section-transform">
      <summary>
        Transform 变换
        <span class="comp-fixed-tag">固定组件</span>
        <button class="small comp-act" data-testid="comp-reset-transform" title="位置/旋转归零，缩放归一" @click.stop.prevent="onReset('transform')">重置</button>
      </summary>
      <div class="insp-body">
        <div class="gizmo-switch">
          <button :class="{ active: state.gizmoMode === 'move' }" @click="setGizmoMode('move')">位移 W</button>
          <button :class="{ active: state.gizmoMode === 'rotate' }" @click="setGizmoMode('rotate')">旋转 E</button>
          <button :class="{ active: state.gizmoMode === 'scale' }" @click="setGizmoMode('scale')">缩放 R</button>
          <button :class="{ active: state.gizmoMode === 'none' }" @click="setGizmoMode('none')">关闭</button>
        </div>
        <div class="vec-row" v-for="group in ['position', 'rotation', 'scaling']" :key="group">
          <span class="vec-label">{{ group === 'position' ? '位置' : group === 'rotation' ? '旋转°' : '缩放' }}</span>
          <template v-if="group === 'rotation'">
            <input
              v-for="(_, i) in 3" :key="'r' + i"
              type="number" step="1"
              :value="toDeg(axisValue('rotation', i, 0))"
              :data-testid="`rot-${'xyz'[i]}`"
              @change="setRotation(i, $event.target.value)"
            />
          </template>
          <template v-else>
            <input
              v-for="(_, i) in 3" :key="group + i"
              type="number" step="0.1"
              :value="axisValue(group, i, group === 'scaling' ? 1 : 0)"
              :data-testid="`${group === 'position' ? 'pos' : 'scale'}-${'xyz'[i]}`"
              @change="setAxis(group, i, $event.target.value)"
            />
          </template>
        </div>
        <div class="hint">拖动视口 gizmo 或输入数值；旋转以角度显示，写入 scene.json 时转弧度。</div>
      </div>
    </details>

    <!-- Material 组件 -->
    <details v-if="presence.material" open class="insp-section" data-testid="insp-section-material">
      <summary>
        Material 材质
        <span class="dim">{{ componentCounts.material }}</span>
        <label class="comp-enable" title="启用/禁用该组件（禁用后 Runtime 使用默认材质）" @click.stop>
          <input
            type="checkbox"
            :checked="isEnabled('material')"
            :data-testid="'comp-enabled-material'"
            @change="onToggleEnabled('material', $event)"
          />
          启用
        </label>
        <button class="small comp-act" data-testid="comp-reset-material" title="恢复默认材质参数" @click.stop.prevent="onReset('material')">重置</button>
        <button class="small comp-act danger" data-testid="comp-remove-material" @click.stop.prevent="onRemove('material')">删除</button>
      </summary>
      <div
        class="insp-body material-drop"
        :class="{ 'drag-over': matDragOver }"
        @dragover.prevent="onMatDragOver"
        @dragleave="matDragOver = false"
        @drop.prevent="onMatDrop"
      >
        <div class="field-row">
          <label>库材质</label>
          <select :value="node.materialRef || ''" data-testid="materialRef-select" @change="onMaterialRef">
            <option value="">（不引用，使用节点材质/默认材质）</option>
            <option v-for="m in materials()" :key="m.id" :value="m.id">{{ m.name }}（{{ m.type }}）</option>
          </select>
          <button class="small" data-testid="materialRef-open" @click="openMaterialTab">材质库…</button>
        </div>
        <div class="hint">可直接把「材质」页的材质行拖到本区域，或把资源库图片拖入纹理槽。</div>
        <div v-if="node.materialRef" class="field-row">
          <label>纹理槽</label>
          <select v-model="texRole" data-testid="insp-tex-role">
            <option v-for="r in TEXTURE_ROLES" :key="r.key" :value="r.key">{{ r.label }}</option>
          </select>
        </div>
        <div v-if="node.materialRef" class="hint">
          已引用材质库 {{ node.materialRef }}；materialRef 优先于下方旧版 Material 覆盖。
        </div>
        <div class="section-sub">旧版覆盖 Material</div>
        <div class="field-row">
          <label>基础色</label>
          <div class="color-line">
            <input type="color" :value="matValue('baseColor')" data-testid="mat-base" @input="onMatColor('baseColor', $event)" />
            <input :value="matValue('baseColor')" class="mono grow" @change="onMatColor('baseColor', { target: { value: $event.target.value } })" />
          </div>
        </div>
        <div class="field-row">
          <label>自发光</label>
          <div class="color-line">
            <input type="color" :value="matValue('emissiveColor')" data-testid="mat-emissive" @input="onMatColor('emissiveColor', $event)" />
            <input :value="matValue('emissiveColor')" class="mono grow" @change="onMatColor('emissiveColor', { target: { value: $event.target.value } })" />
          </div>
        </div>
        <div class="field-row">
          <label>高光色</label>
          <div class="color-line">
            <input type="color" :value="matValue('specularColor')" @input="onMatColor('specularColor', $event)" />
            <input :value="matValue('specularColor')" class="mono grow" @change="onMatColor('specularColor', { target: { value: $event.target.value } })" />
          </div>
        </div>
        <div class="field-row">
          <label>透明度 alpha</label>
          <input type="number" min="0" max="1" step="0.05" :value="matValue('alpha')" @change="onAlpha" />
        </div>
        <div class="field-row">
          <label></label>
          <button class="ghost" @click="clearMaterial(node.id)">清除材质覆盖（重建场景）</button>
        </div>
        <div class="hint">材质修改作用于该节点主网格；heat/color/blink 绑定在 Runtime 中会克隆材质。</div>
      </div>
    </details>

    <!-- Effects 组件 -->
    <details v-if="presence.fx" class="insp-section" data-testid="insp-section-fx">
      <summary>
        Effects 粒子特效
        <span class="dim">{{ componentCounts.fx }}</span>
        <label class="comp-enable" title="禁用后 Runtime 不渲染该节点粒子" @click.stop>
          <input type="checkbox" :checked="isEnabled('fx')" data-testid="comp-enabled-fx" @change="onToggleEnabled('fx', $event)" />
          启用
        </label>
        <button class="small comp-act" data-testid="comp-reset-fx" @click.stop.prevent="onReset('fx')">重置</button>
        <button class="small comp-act danger" data-testid="comp-remove-fx" @click.stop.prevent="onRemove('fx')">删除</button>
      </summary>
      <div class="insp-body">
        <ul class="insp-link-list">
          <li v-for="fx in rel.effects" :key="fx.id">
            <span class="mono">{{ fx.id }}</span>
            <span class="dim">{{ fx.type }}</span>
          </li>
        </ul>
        <button class="small" @click="openTab('fx')">打开特效面板</button>
      </div>
    </details>

    <!-- Animation 组件 -->
    <details v-if="presence.animation" class="insp-section" data-testid="insp-section-animation">
      <summary>
        Animation 动画
        <span class="dim">{{ componentCounts.animation }}</span>
        <label class="comp-enable" title="禁用后 Runtime 不播放该节点动画轨道" @click.stop>
          <input type="checkbox" :checked="isEnabled('animation')" data-testid="comp-enabled-animation" @change="onToggleEnabled('animation', $event)" />
          启用
        </label>
        <button class="small comp-act" data-testid="comp-reset-animation" @click.stop.prevent="onReset('animation')">重置</button>
        <button class="small comp-act danger" data-testid="comp-remove-animation" @click.stop.prevent="onRemove('animation')">删除</button>
      </summary>
      <div class="insp-body">
        <ul class="insp-link-list">
          <li v-for="a in rel.animations" :key="a.id">
            <span class="mono">{{ a.id }}</span>
            <span class="dim">{{ a.name || '' }}</span>
          </li>
        </ul>
        <button class="small" @click="openTab('animation')">打开动画时间线</button>
      </div>
    </details>

    <!-- Events 组件 -->
    <details v-if="presence.events" class="insp-section" data-testid="insp-section-events">
      <summary>
        Events 事件
        <span class="dim">{{ componentCounts.events }}</span>
        <label class="comp-enable" title="禁用后 Runtime 不触发该节点事件" @click.stop>
          <input type="checkbox" :checked="isEnabled('events')" data-testid="comp-enabled-events" @change="onToggleEnabled('events', $event)" />
          启用
        </label>
        <button class="small comp-act" data-testid="comp-reset-events" @click.stop.prevent="onReset('events')">重置</button>
        <button class="small comp-act danger" data-testid="comp-remove-events" @click.stop.prevent="onRemove('events')">删除</button>
      </summary>
      <div class="insp-body">
        <ul class="insp-link-list">
          <li v-for="evt in rel.events" :key="evt.id">
            <span class="mono">{{ evt.id }}</span>
            <span class="dim">{{ evt.trigger?.type }}</span>
          </li>
        </ul>
        <button class="small" @click="openTab('events')">打开事件面板</button>
      </div>
    </details>

    <!-- Bindings 组件 -->
    <details v-if="presence.bindings" class="insp-section" data-testid="insp-section-bindings">
      <summary>
        Bindings 数据绑定
        <span class="dim">{{ componentCounts.bindings }}</span>
        <label class="comp-enable" title="禁用后 Runtime 不应用该节点绑定" @click.stop>
          <input type="checkbox" :checked="isEnabled('bindings')" data-testid="comp-enabled-bindings" @change="onToggleEnabled('bindings', $event)" />
          启用
        </label>
        <button class="small comp-act" data-testid="comp-reset-bindings" @click.stop.prevent="onReset('bindings')">重置</button>
        <button class="small comp-act danger" data-testid="comp-remove-bindings" @click.stop.prevent="onRemove('bindings')">删除</button>
      </summary>
      <div class="insp-body">
        <ul class="insp-link-list">
          <li v-for="r in rel.rules" :key="r.id">
            <span class="mono">{{ r.id }}</span>
            <span class="dim">{{ r.type }} ← {{ r.source?.entity }}.{{ r.source?.key }}</span>
          </li>
        </ul>
        <button class="small" @click="openTab('bindings')">打开绑定面板</button>
      </div>
    </details>

    <!-- Label 组件 -->
    <details v-if="presence.label" class="insp-section" data-testid="insp-section-label">
      <summary>
        Label 3D 标签
        <span class="dim">{{ componentCounts.label }}</span>
        <label class="comp-enable" title="禁用后 Runtime 不创建该节点浮动标签" @click.stop>
          <input type="checkbox" :checked="isEnabled('label')" data-testid="comp-enabled-label" @change="onToggleEnabled('label', $event)" />
          启用
        </label>
        <button class="small comp-act" data-testid="comp-reset-label" @click.stop.prevent="onReset('label')">重置</button>
        <button class="small comp-act danger" data-testid="comp-remove-label" @click.stop.prevent="onRemove('label')">删除</button>
      </summary>
      <div class="insp-body">
        <div v-for="ov in rel.overlays" :key="ov.id" class="label-editor">
          <div class="field-row">
            <label>标题</label>
            <input :value="ov.title || ''" :data-testid="`label-title-${ov.id}`" @change="overlayTitle($event, ov)" />
          </div>
          <div class="field-row">
            <label>宽度</label>
            <input type="number" step="0.2" min="0.5" :value="ov.width ?? 4.6" @change="overlayWidth($event, ov)" />
            <label class="hint">离地 Y</label>
            <input type="number" step="0.2" :value="Array.isArray(ov.offset) ? ov.offset[1] : 2" @change="overlayOffsetY($event, ov)" />
          </div>
          <div class="field-row">
            <label></label>
            <button class="small danger" @click="onRemoveOverlay(ov)">删除标签</button>
          </div>
        </div>
        <div class="hint">标签由 Runtime 的 ui.overlays 渲染（billboard），锚点为本节点。</div>
      </div>
    </details>

    <!-- 未挂载组件占位（兼容旧 Inspector 分区定位；不参与 Runtime） -->
    <details v-if="missingComponents.length" class="insp-section missing-group" data-testid="insp-section-missing">
      <summary>未挂载组件 <span class="dim">{{ missingComponents.length }}</span></summary>
      <div class="insp-body">
        <div v-for="c in missingComponents" :key="c.key" class="missing-row" :data-testid="`insp-section-${c.key}`">
          <span class="missing-label">{{ c.label }}</span>
          <span class="dim">未挂载</span>
          <button class="small" :data-testid="`add-missing-${c.key}`" @click="onAddMissing(c.key)">添加</button>
        </div>
      </div>
    </details>

    <!-- 添加组件菜单：只列出尚未挂载的组件 -->
    <div class="add-component" v-if="missingComponents.length">
      <span class="section-sub">添加组件</span>
      <div class="field-row">
        <select v-model="addComp" data-testid="add-component-select">
          <option value="">选择组件类型…</option>
          <option v-for="c in missingComponents" :key="c.key" :value="c.key">{{ c.label }}</option>
        </select>
        <button class="small" :disabled="!addComp" data-testid="add-component-btn" @click="onAddComponent">添加</button>
      </div>
    </div>
    <div v-else class="hint pad">该节点已挂载全部可选组件。</div>
  </div>
</template>

<style scoped>
.comp-fixed-tag {
  font-size: 10px;
  color: #7d93aa;
  border: 1px solid #22344a;
  border-radius: 4px;
  padding: 0 4px;
  margin-left: 6px;
}
.comp-enable {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 11px;
  color: #9fb6cc;
  margin-left: 8px;
  font-weight: normal;
}
.comp-enable input {
  margin: 0;
}
.comp-act {
  margin-left: 4px;
}
.insp-btn-row {
  display: flex;
  gap: 6px;
  margin: 4px 0;
}
.multi-node-list {
  max-height: 160px;
  overflow: auto;
}
.material-drop.drag-over {
  outline: 1px dashed #4fd1ff;
  background: rgba(79, 209, 255, 0.06);
  border-radius: 6px;
}
.label-editor {
  border-top: 1px dashed #1b2c40;
  padding-top: 6px;
  margin-top: 6px;
}
.label-editor:first-child {
  border-top: none;
  margin-top: 0;
  padding-top: 0;
}
.missing-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 3px 0;
  border-top: 1px dashed #16283b;
}
.missing-row:first-child {
  border-top: none;
}
.missing-label {
  flex: 1;
  font-size: 12px;
  color: #b9cbdc;
}
</style>
