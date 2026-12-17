<script setup>
// P4-M4：Prefab / 模板库（缩略图 + 搜索 + 拖入画布 + 另存选中）。
// 3D 模板拖到画布取地面落点；2D 模板拖到画布按组件坐标偏移实例化。
import { computed, onMounted, ref } from 'vue';
import { state } from '../editor/store.js';
import {
  prefabState,
  refreshPrefabs,
  saveSelectionAsPrefab,
  instantiatePrefab,
  renamePrefabItem,
  deletePrefabItem,
  PREFAB_MIME,
} from '../editor/prefabStore.js';

const query = ref('');
const dragId = ref('');

const canSave = computed(() => (state.selectedIds || []).length > 0 || (state.selectedComponentIds || []).length > 0);
const selectionHint = computed(() => {
  const n = (state.selectedIds || []).length;
  const c = (state.selectedComponentIds || []).length;
  if (n) return `当前选中 ${n} 个 3D 节点（含子树）`;
  if (c) return `当前选中 ${c} 个 2D 组件`;
  return '选中节点或 2D 组件后可另存为模板';
});

const visible = computed(() => {
  const q = query.value.trim().toLowerCase();
  const list = prefabState.items || [];
  if (!q) return list;
  return list.filter((p) => [p.id, p.name, p.kind, p.description]
    .filter(Boolean)
    .some((v) => String(v).toLowerCase().includes(q)));
});

function countsLabel(p) {
  const c = p.counts || {};
  if (p.kind === 'ui') return `${c.components || 0} 组件`;
  const parts = [];
  if (c.nodes) parts.push(`${c.nodes} 节点`);
  if (c.rules) parts.push(`${c.rules} 绑定`);
  if (c.events) parts.push(`${c.events} 事件`);
  if (c.animations) parts.push(`${c.animations} 动画`);
  if (c.overlays) parts.push(`${c.overlays} 标签`);
  return parts.join(' · ') || '3D 模板';
}

async function reload() {
  await refreshPrefabs();
}

onMounted(reload);

function onDragStart(e, p) {
  dragId.value = p.id;
  e.dataTransfer.effectAllowed = 'copy';
  e.dataTransfer.setData(PREFAB_MIME, p.id);
  e.dataTransfer.setData('text/plain', p.name || p.id);
}

async function onSaveCurrent() {
  if (!canSave.value) return;
  const fallback = (state.selectedIds || [])[0] || (state.selectedComponentIds || [])[0] || '模板';
  const name = window.prompt('模板名称', `模板 ${fallback}`);
  if (name === null) return;
  await saveSelectionAsPrefab(name);
}

async function onInstantiate(p) {
  await instantiatePrefab(p.id);
}

async function onRename(p) {
  if (p.builtin) return;
  const name = window.prompt('重命名模板', p.name || p.id);
  if (name === null) return;
  await renamePrefabItem(p.id, name);
}

async function onDelete(p) {
  if (p.builtin) return;
  if (!window.confirm(`删除模板「${p.name || p.id}」？\n（已实例化到场景中的节点不受影响）`)) return;
  await deletePrefabItem(p.id);
}
</script>

<template>
  <div class="prefab-library">
    <div class="prefab-toolbar">
      <input v-model="query" placeholder="搜索模板 id / 名称 / 类型" data-testid="prefab-search" />
      <button class="small" data-testid="prefab-refresh" :disabled="prefabState.loading" @click="reload">刷新</button>
    </div>
    <div class="prefab-save">
      <button class="small primary" data-testid="save-prefab" :disabled="!canSave" @click="onSaveCurrent">另存选中为模板</button>
      <span class="hint">{{ selectionHint }}</span>
    </div>
    <div v-if="prefabState.error" class="prefab-error">模板库加载失败：{{ prefabState.error }}</div>
    <div class="prefab-list" data-testid="prefab-list">
      <div
        v-for="p in visible"
        :key="p.id"
        class="prefab-card"
        :class="{ builtin: p.builtin, dragging: dragId === p.id }"
        :data-prefab-id="p.id"
        draggable="true"
        @dragstart="onDragStart($event, p)"
        @dragend="dragId = ''"
        @dblclick="onInstantiate(p)"
      >
        <img class="prefab-thumb" :src="p.thumbnail" :alt="p.name" draggable="false" loading="lazy" />
        <div class="prefab-meta">
          <div class="prefab-name">
            {{ p.name }}
            <span v-if="p.builtin" class="prefab-badge">内置</span>
          </div>
          <div class="prefab-sub">{{ p.kind === 'ui' ? '2D 组件模板' : '3D 节点模板' }} · {{ countsLabel(p) }}</div>
          <div class="prefab-ops">
            <button class="small" :data-testid="`prefab-place-${p.id}`" @click.stop="onInstantiate(p)">放入场景</button>
            <button class="small" :disabled="p.builtin" @click.stop="onRename(p)">重命名</button>
            <button class="small danger" :disabled="p.builtin" @click.stop="onDelete(p)">删除</button>
          </div>
        </div>
      </div>
      <div v-if="!visible.length" class="empty-hint">
        {{ prefabState.loading ? '加载模板中…' : '暂无模板：选中节点后点「另存选中为模板」' }}
      </div>
    </div>
  </div>
</template>

<style scoped>
.prefab-library {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px;
  min-height: 0;
}
.prefab-toolbar {
  display: flex;
  gap: 6px;
}
.prefab-toolbar input {
  flex: 1;
  min-width: 0;
}
.prefab-save {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.prefab-save .primary {
  background: #123a52;
  border-color: #1f6f97;
  color: #c9ecff;
}
.prefab-error {
  color: #ff9d9d;
  font-size: 12px;
}
.prefab-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  overflow: auto;
  min-height: 0;
}
.prefab-card {
  display: flex;
  gap: 8px;
  padding: 6px;
  border: 1px solid #1b2c40;
  border-radius: 8px;
  background: rgba(10, 20, 34, 0.62);
  cursor: grab;
}
.prefab-card:hover {
  border-color: #2b5f80;
}
.prefab-card.dragging {
  opacity: 0.5;
}
.prefab-card.builtin {
  border-color: #1f4a3a;
}
.prefab-thumb {
  width: 96px;
  height: 54px;
  object-fit: cover;
  border-radius: 5px;
  border: 1px solid #14283c;
  flex: none;
  background: #0a1420;
}
.prefab-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}
.prefab-name {
  font-size: 12px;
  color: #e6f1ff;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.prefab-badge {
  font-size: 10px;
  color: #7ce0b0;
  border: 1px solid #1f6f4f;
  border-radius: 4px;
  padding: 0 4px;
  margin-left: 4px;
}
.prefab-sub {
  font-size: 11px;
  color: #7d93aa;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.prefab-ops {
  display: flex;
  gap: 4px;
  margin-top: 2px;
}
.prefab-ops button {
  font-size: 11px;
  padding: 1px 6px;
}
</style>
