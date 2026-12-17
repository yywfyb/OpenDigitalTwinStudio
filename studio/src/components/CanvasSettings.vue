<script setup>
import { computed } from 'vue';
import { state, setCanvasField } from '../editor/store.js';
import { openAssistant } from '../editor/aiStore.js';

const canvas = computed(() => {
  const ui = state.scene?.ui;
  return ui?.canvas || { width: 1920, height: 1080, mode: 'overlay', background: '#05080f', backgroundAlpha: 0, fit: 'contain' };
});

const PRESETS = [
  { label: '1920×1080', w: 1920, h: 1080 },
  { label: '2560×1440', w: 2560, h: 1440 },
  { label: '1366×768', w: 1366, h: 768 },
];

function applyPreset(p) {
  setCanvasField('width', p.w);
  setCanvasField('height', p.h);
}
</script>

<template>
  <div class="form-stack">
    <div class="section-title">画布尺寸与模式</div>
    <div class="ai-quick-row">
      <button class="small accent" data-testid="ai-screen-open" @click="openAssistant('screen')">用 AI 生成 1920×1080 大屏</button>
      <span class="hint">生成结果先预览，确认后应用到 2D 画布草稿。</span>
    </div>
    <div class="field-row">
      <label>预设</label>
      <div class="title-actions">
        <button v-for="p in PRESETS" :key="p.label" class="small" @click="applyPreset(p)">{{ p.label }}</button>
      </div>
    </div>
    <div class="field-row">
      <label>宽 × 高</label>
      <div class="inline-2">
        <input
          :value="canvas.width"
          type="number" min="320" step="1"
          @change="setCanvasField('width', Number($event.target.value) || 1920)"
        />
        <input
          :value="canvas.height"
          type="number" min="240" step="1"
          @change="setCanvasField('height', Number($event.target.value) || 1080)"
        />
      </div>
    </div>
    <div class="field-row">
      <label>呈现模式</label>
      <select :value="canvas.mode" @change="setCanvasField('mode', $event.target.value)">
        <option value="overlay">overlay · 叠加在 3D 场景上</option>
        <option value="screen">screen · 纯 2D 大屏（隐藏 3D）</option>
      </select>
    </div>
    <div class="field-row">
      <label>适配方式</label>
      <select :value="canvas.fit || 'contain'" @change="setCanvasField('fit', $event.target.value)">
        <option value="contain">contain · 完整显示（留黑边）</option>
        <option value="cover">cover · 铺满（可能裁切边缘）</option>
      </select>
    </div>
    <div class="field-row">
      <label>背景色</label>
      <input :value="canvas.background || '#05080f'" type="color" @input="setCanvasField('background', $event.target.value)" />
      <span class="mono dim">{{ canvas.background || 'transparent' }}</span>
    </div>
    <div class="field-row">
      <label>背景不透明度</label>
      <input
        :value="canvas.backgroundAlpha ?? 0"
        type="range" min="0" max="1" step="0.05"
        @input="setCanvasField('backgroundAlpha', Number($event.target.value))"
      />
      <span class="mono">{{ Math.round((canvas.backgroundAlpha ?? 0) * 100) }}%</span>
    </div>
    <p class="hint">
      设计坐标系以画布宽高为基准（绝对定位 px），Runtime 按视口等比缩放并居中。
      overlay 模式背景默认透明，便于 2D 组件与 3D 场景共存；screen 模式会隐藏 3D 画布。
    </p>
    <div class="section-title">组件统计</div>
    <div class="kv-line"><span>组件数量</span><b>{{ state.scene?.ui?.components?.length || 0 }}</b></div>
    <div class="kv-line"><span>已选组件</span><b>{{ state.selectedComponentIds.length }}</b></div>
    <p class="hint">在左侧「图层」调整层级/分组/锁定；在画布上拖拽、缩放、旋转（选中单个组件时）。</p>
  </div>
</template>
