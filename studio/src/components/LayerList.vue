<script setup>
import { computed } from 'vue';
import {
  state,
  selectComponent,
  toggleComponentVisible,
  toggleComponentLock,
  layerAction,
  groupSelected,
  ungroupSelected,
  toggleLockSelected,
  duplicateComponents,
  removeComponents,
} from '../editor/store.js';
import { COMPONENT_TYPE_LABELS } from '../editor/defaults.js';

const list = computed(() =>
  [...(state.scene?.ui?.components || [])].sort((a, b) => (b.zIndex || 0) - (a.zIndex || 0))
);
const selCount = computed(() => state.selectedComponentIds.length);

function onClick(e, id) {
  selectComponent(id, { additive: e.shiftKey || e.ctrlKey });
}
</script>

<template>
  <div class="layer-list">
    <div class="section-title">
      图层（{{ list.length }}）
      <span class="dim" v-if="selCount">已选 {{ selCount }}</span>
    </div>
    <div class="layer-rows">
      <div
        v-for="c in list"
        :key="c.id"
        class="layer-row"
        :class="{ selected: state.selectedComponentIds.includes(c.id), hidden: c.visible === false }"
        @click="onClick($event, c.id)"
      >
        <span class="layer-z mono">{{ c.zIndex }}</span>
        <span class="layer-name" :title="c.id">{{ c.name || c.id }}</span>
        <span v-if="c.groupId" class="layer-group" :title="'组合 ' + c.groupId">组</span>
        <button class="icon" :title="c.visible === false ? '显示' : '隐藏'" @click.stop="toggleComponentVisible(c.id)">
          {{ c.visible === false ? '○' : '●' }}
        </button>
        <button class="icon" :title="c.locked ? '解锁' : '锁定'" @click.stop="toggleComponentLock(c.id)">
          {{ c.locked ? '锁' : '开' }}
        </button>
      </div>
      <div v-if="!list.length" class="empty-hint">画布还没有组件，从「组件库」拖入。</div>
    </div>
    <div class="layer-actions">
      <button class="small" title="上移一层" :disabled="!selCount" @click="layerAction('up')">上移</button>
      <button class="small" title="下移一层" :disabled="!selCount" @click="layerAction('down')">下移</button>
      <button class="small" title="置顶" :disabled="!selCount" @click="layerAction('front')">置顶</button>
      <button class="small" title="置底" :disabled="!selCount" @click="layerAction('back')">置底</button>
    </div>
    <div class="layer-actions">
      <button class="small" :disabled="selCount < 2" @click="groupSelected">成组</button>
      <button class="small" :disabled="!selCount" @click="ungroupSelected">解组</button>
      <button class="small" :disabled="!selCount" @click="toggleLockSelected">锁定/解锁</button>
      <button class="small" :disabled="!selCount" @click="duplicateComponents(state.selectedComponentIds)">复制</button>
      <button class="small danger" :disabled="!selCount" @click="removeComponents()">删除</button>
    </div>
    <p class="hint">Shift/Ctrl 点击多选；同组组件点击即整组选中；锁定后画布上不可拖动。</p>
  </div>
</template>
