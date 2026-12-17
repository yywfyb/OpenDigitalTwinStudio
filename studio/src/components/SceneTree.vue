<script setup>
import { computed, ref } from 'vue';
import {
  state,
  selectNode,
  selectComponent,
  addNode,
  duplicateSelected,
  deleteSelected,
  toggleComponentVisible,
  set2dLayerVisible,
  set3dLayerVisible,
  setVisible,
  toggleNodeLock,
  isNodeLocked,
} from '../editor/store.js';
import { KINDS, KIND_LABELS, COMPONENT_TYPE_LABELS } from '../editor/defaults.js';
import { saveSelectionAsPrefab } from '../editor/prefabStore.js';

const props = defineProps({
  includeComponents: { type: Boolean, default: false },
});

const filter = ref('');
const addKind = ref('procedural.crate');

const ordered = computed(() => {
  const nodes = state.scene?.nodes || [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const out = [];
  const seen = new Set();
  const visit = (node, depth) => {
    if (seen.has(node.id)) return;
    seen.add(node.id);
    out.push({ node, depth });
    for (const child of nodes) {
      if (child.parent === node.id) visit(child, depth + 1);
    }
  };
  for (const node of nodes) {
    if (!node.parent || !byId.has(node.parent)) visit(node, 0);
  }
  for (const node of nodes) {
    if (!seen.has(node.id)) visit(node, 0);
  }
  return out;
});

const visibleList = computed(() => {
  const q = filter.value.trim().toLowerCase();
  if (!q) return ordered.value;
  return (state.scene?.nodes || [])
    .filter((n) => [n.id, n.name, n.kind, n.entityRef].filter(Boolean).some((v) => String(v).toLowerCase().includes(q)))
    .map((node) => ({ node, depth: 0 }));
});

const selected = computed(() => state.scene?.nodes.find((n) => n.id === state.selectedId));

const orderedComponents = computed(() =>
  [...(state.scene?.ui?.components || [])].sort((a, b) => (b.zIndex || 0) - (a.zIndex || 0))
);

const visibleComponents = computed(() => {
  const q = filter.value.trim().toLowerCase();
  if (!q) return orderedComponents.value;
  return orderedComponents.value.filter((c) =>
    [c.id, c.name, c.type, COMPONENT_TYPE_LABELS[c.type]]
      .filter(Boolean)
      .some((v) => String(v).toLowerCase().includes(q))
  );
});

const componentSelected = (id) => (state.selectedComponentIds || []).includes(id);
const nodeSelected = (id) => (state.selectedIds || []).includes(id);
const hasSelection = computed(() => (state.selectedIds || []).length > 0 || (state.selectedComponentIds || []).length > 0);
function onNodeClick(e, id) {
  selectNode(id, { additive: e.shiftKey || e.ctrlKey || e.metaKey });
}

async function onSavePrefab() {
  const fallback = (state.selectedIds || [])[0] || (state.selectedComponentIds || [])[0] || '模板';
  const name = window.prompt('模板名称', `模板 ${fallback}`);
  if (name === null) return;
  await saveSelectionAsPrefab(name);
}
</script>

<template>
  <div class="scene-tree">
    <div class="tree-search">
      <input v-model="filter" placeholder="搜索 id / 名称 / kind / 设备" />
    </div>

    <div class="tree-list">
      <template v-if="props.includeComponents">
        <div class="tree-section">
          <span class="tree-section-title">3D 场景</span>
          <span class="count">{{ visibleList.length }}</span>
          <button
            class="tree-eye"
            :class="{ off: !state.show3dLayer }"
            data-testid="tree-toggle-3d"
            :title="state.show3dLayer ? '隐藏 3D 层（只编辑 2D）' : '显示 3D 层'"
            @click="set3dLayerVisible(!state.show3dLayer)"
          >{{ state.show3dLayer ? '显示' : '隐藏' }}</button>
        </div>
      </template>
      <div
        v-for="item in visibleList"
        :key="item.node.id"
        class="tree-item"
        :class="{
          selected: nodeSelected(item.node.id),
          hidden: item.node.visible === false,
          locked: isNodeLocked(item.node.id),
          'layer-off': !state.show3dLayer && props.includeComponents,
        }"
        :data-node-id="item.node.id"
        :style="{ paddingLeft: (10 + item.depth * 16) + 'px' }"
        @click="onNodeClick($event, item.node.id)"
      >
        <span class="kind-dot" :data-kind="item.node.kind"></span>
        <div class="tree-main">
          <div class="tree-name">
            {{ item.node.name || item.node.id }}
            <span v-if="item.node.entityRef" class="tree-entity">{{ item.node.entityRef }}</span>
          </div>
          <div class="tree-meta">
            <span class="mono">{{ item.node.id }}</span>
            <span class="tree-kind">{{ KIND_LABELS[item.node.kind] || item.node.kind }}</span>
            <span v-if="item.node.visible === false" class="tree-hidden">隐藏</span>
            <span v-if="isNodeLocked(item.node.id)" class="tree-locked">锁定</span>
          </div>
        </div>
        <button
          class="tree-vis"
          :title="item.node.visible === false ? '显示节点' : '隐藏节点'"
          @click.stop="setVisible(item.node.id, item.node.visible === false)"
        >{{ item.node.visible === false ? '隐' : '显' }}</button>
        <button
          class="tree-vis tree-lock"
          :class="{ on: isNodeLocked(item.node.id) }"
          :title="isNodeLocked(item.node.id) ? '解锁节点' : '锁定节点（禁止选中/变换）'"
          @click.stop="toggleNodeLock(item.node.id)"
        >{{ isNodeLocked(item.node.id) ? '锁' : '开' }}</button>
      </div>

      <template v-if="props.includeComponents">
        <div class="tree-section tree-section-2d">
          <span class="tree-section-title">2D 组件</span>
          <span class="count">{{ visibleComponents.length }}</span>
          <button
            class="tree-eye"
            :class="{ off: !state.show2dLayer }"
            data-testid="tree-toggle-2d"
            :title="state.show2dLayer ? '隐藏 2D 层（可点选被遮挡的 3D）' : '显示 2D 层'"
            @click="set2dLayerVisible(!state.show2dLayer)"
          >{{ state.show2dLayer ? '显示' : '隐藏' }}</button>
        </div>
        <div
          v-for="comp in visibleComponents"
          :key="comp.id"
          class="tree-item tree-item-2d"
          :class="{
            selected: componentSelected(comp.id),
            hidden: comp.visible === false,
            'layer-off': !state.show2dLayer,
          }"
          :data-comp-id="comp.id"
          @click="selectComponent(comp.id)"
        >
          <span class="kind-dot comp-dot" data-kind="component"></span>
          <div class="tree-main">
            <div class="tree-name">
              {{ comp.name || comp.id }}
              <span class="tree-entity">z{{ comp.zIndex ?? 1 }}</span>
            </div>
            <div class="tree-meta">
              <span class="mono">{{ comp.id }}</span>
              <span class="tree-kind">{{ COMPONENT_TYPE_LABELS[comp.type] || comp.type }}</span>
              <span v-if="comp.visible === false" class="tree-hidden">隐藏</span>
            </div>
          </div>
          <button
            class="tree-vis"
            :title="comp.visible === false ? '显示组件' : '隐藏组件'"
            @click.stop="toggleComponentVisible(comp.id)"
          >{{ comp.visible === false ? '隐' : '显' }}</button>
        </div>
      </template>

      <div v-if="!visibleList.length && (!props.includeComponents || !visibleComponents.length)" class="empty-hint">
        没有匹配节点
      </div>
    </div>

    <div class="tree-actions">
      <select v-model="addKind" class="grow">
        <option v-for="k in KINDS" :key="k.value" :value="k.value">{{ k.label }}</option>
      </select>
      <button @click="addNode(addKind)">添加</button>
    </div>
    <div class="tree-actions">
      <button class="grow" :disabled="!hasSelection" @click="duplicateSelected()">复制</button>
      <button class="grow danger" :disabled="!hasSelection" @click="deleteSelected()">删除</button>
    </div>
    <div class="tree-actions">
      <button
        class="grow"
        data-testid="save-prefab-tree"
        :disabled="!hasSelection"
        title="将选中节点（含子树）或 2D 组件另存为模板"
        @click="onSavePrefab"
      >另存为 Prefab</button>
    </div>
  </div>
</template>
