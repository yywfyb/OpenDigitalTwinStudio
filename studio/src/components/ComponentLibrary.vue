<script setup>
import { COMPONENT_TYPES } from '@viewer/src/runtime/ui2d.js';
import { addComponent } from '../editor/store.js';

function onDragStart(e, type) {
  e.dataTransfer.setData('application/x-dt-component', type);
  e.dataTransfer.effectAllowed = 'copy';
}
function onAdd(type) {
  addComponent(type);
}
</script>

<template>
  <div class="component-library">
    <div class="section-title">组件库（拖入画布或点击添加）</div>
    <div class="library-grid">
      <div
        v-for="t in COMPONENT_TYPES"
        :key="t.type"
        class="library-item"
        draggable="true"
        :data-type="t.type"
        :title="t.label"
        @dragstart="onDragStart($event, t.type)"
        @click="onAdd(t.type)"
      >
        <div class="library-icon" :data-type="t.type">
          <span v-if="t.type === 'text'">T</span>
          <span v-else-if="t.type === 'image'">▧</span>
          <span v-else-if="t.type === 'metric'">#</span>
          <span v-else-if="t.type === 'progress'">▬</span>
          <span v-else-if="t.type === 'echarts.gauge'">◎</span>
          <span v-else-if="t.type === 'echarts.line'">∿</span>
          <span v-else>▥</span>
        </div>
        <div class="library-label">{{ t.short }}</div>
        <div class="library-sub">{{ t.w }}×{{ t.h }}</div>
      </div>
    </div>
    <p class="hint">
      拖拽到右侧 2D 画布指定位置；点击则添加到画布左上默认位置。
      折线/柱状/仪表盘由 ECharts 渲染，数据来自组件「数据绑定」。
    </p>
  </div>
</template>
