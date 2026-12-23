<script setup>
// 特效与后处理（schema v1.6）：内置粒子（含 ② 新增预设/参数覆盖）+ NPE 自定义 + DefaultRenderingPipeline 后处理。
import { computed } from 'vue';
import {
  state,
  addEffect,
  setEffectField,
  setEffectParam,
  resetEffectParams,
  setEffectsQuality,
  removeEffect,
  selectEffect,
  convertEffectToCustom,
  setNodePostProcessingEnabled,
  setPostProcessingField,
  applyEffectJson,
  applyPostProcessingJson,
} from '../editor/store.js';
import { EFFECT_TYPES } from '../editor/defaults.js';
import { defaultPostProcessing } from '@viewer/src/runtime/postFx.js';
import { openAdvancedEditor } from '../editor/advancedEditorStore.js';
import { openJsonCode } from '../editor/jsonCodeStore.js';

// ②粒子增强：预设默认值（与 viewer/src/runtime/aux3d.js 的 FX_PRESETS 保持一致；仅用于面板显示/回退）
const FX_DEFAULT_PARAMS = {
  fire: { lifetime: [0.4, 1.0], size: [0.3, 0.85], emitRate: 90, spread: 20, direction: [0, 1.8, 0], gravity: [0, 1.4, 0], blendMode: 'additive', colors: { start: '#ffc759', end: '#ff731f' }, alpha: [0.9, 0.85] },
  rain: { lifetime: [0.9, 1.25], size: [0.08, 0.12], emitRate: 380, spread: 5, direction: [0, -1, 0], gravity: [0.4, -26, 0.2], blendMode: 'standard', colors: { start: '#9ec7ff', end: '#80a8ff' }, alpha: [0.55, 0.45] },
  steam: { lifetime: [1.4, 2.6], size: [0.35, 0.8], emitRate: 34, spread: 20, direction: [0, 1.35, 0], gravity: [0.08, 0.5, 0.04], blendMode: 'standard', colors: { start: '#ebf5ff', end: '#c7dbf0' }, alpha: [0.42, 0.3] },
  spark: { lifetime: [0.25, 0.7], size: [0.025, 0.08], emitRate: 140, spread: 45, direction: [0, 0.9, 0], gravity: [0, -6, 0], blendMode: 'additive', colors: { start: '#ffeb8c', end: '#ff9e2e' }, alpha: [0.95, 0.9] },
  smoke: { lifetime: [2.2, 3.8], size: [0.6, 1.2], emitRate: 26, spread: 20, direction: [0, 0.9, 0], gravity: [0.12, 0.18, 0.05], blendMode: 'standard', colors: { start: '#9ea6b3', end: '#7a8594' }, alpha: [0.32, 0.26] },
  smokePlume: { lifetime: [2.8, 5.0], size: [0.55, 1.15], emitRate: 44, spread: 20, direction: [0, 1.85, 0], gravity: [0.1, 0.55, 0.06], blendMode: 'standard', colors: { start: '#767d8b', end: '#4b515d' }, alpha: [0.55, 0.38] },
  flow: { lifetime: [0.6, 1.1], size: [0.07, 0.15], emitRate: 72, spread: 20, direction: [1, 0.2, 0], gravity: [0, 0, 0], blendMode: 'additive', colors: { start: '#8feaff', end: '#2f9bff' }, alpha: [0.8, 0.6] },
  alarmPulse: { lifetime: [0.8, 1.2], size: [0.8, 1.2], emitRate: 18, spread: 20, direction: [0, 0.45, 0], gravity: [0, 0.3, 0], blendMode: 'additive', colors: { start: '#ff6a4d', end: '#ff2a1a' }, alpha: [0.9, 0.75] },
};

const effects = computed(() => state.scene?.effects || []);
const pp = computed(() => state.scene?.postProcessing || defaultPostProcessing());
const ppEnabled = computed(() => !!state.scene?.postProcessing?.enabled);
const fxQuality = computed(() => state.fxQuality || 'high');
const nodeOptions = computed(() => (state.scene?.nodes || []).map((n) => n.id));

function onAdd(type) {
  addEffect(type);
}
// 特效定位：在视口显示发射点标记球与位移 gizmo，拖动即可改位置（写回 offset，可撤销）
function toggleLocate(fx) {
  if (state.selectedFxId === fx.id) selectEffect(null);
  else selectEffect(fx.id);
}
function onFxType(fx, e) {
  const type = e.target.value;
  if (type === 'custom') convertEffectToCustom(fx.id);
  else setEffectField(fx.id, 'type', type);
}
function onFxNode(fx, e) { setEffectField(fx.id, 'node', e.target.value); }
function onFxIntensity(fx, e) { setEffectField(fx.id, 'intensity', Math.round(Number(e.target.value) * 100) / 100); }
function onFxOffset(fx, i, e) {
  const arr = [...(fx.offset || [0, 0, 0])];
  arr[i] = Number(e.target.value) || 0;
  setEffectField(fx.id, 'offset', arr);
}

// ---- ②粒子增强：预设参数覆盖 ----
function presetDefaults(fx) {
  return FX_DEFAULT_PARAMS[fx.type] || FX_DEFAULT_PARAMS.fire;
}
function colorsOf(fx) {
  const d = presetDefaults(fx);
  return {
    start: fx.colors?.start || d.colors.start,
    end: fx.colors?.end || d.colors.end,
    alphaStart: fx.colors?.alphaStart ?? d.alpha[0],
    alphaEnd: fx.colors?.alphaEnd ?? d.alpha[1],
  };
}
function rangeVal(fx, key, i) {
  const cur = Array.isArray(fx[key]) ? fx[key] : presetDefaults(fx)[key];
  return cur[i];
}
function vecVal(fx, key, i) {
  const cur = Array.isArray(fx[key]) ? fx[key] : presetDefaults(fx)[key];
  return Number(cur[i]) || 0;
}
function onFxColor(fx, key, e) {
  const cur = colorsOf(fx);
  cur[key] = e.target.value;
  setEffectParam(fx.id, 'colors', cur);
}
function onFxAlpha(fx, key, e) {
  const cur = colorsOf(fx);
  cur[key] = Math.round(Number(e.target.value) * 100) / 100;
  setEffectParam(fx.id, 'colors', cur);
}
function onFxPair(fx, key, i, e) {
  const d = presetDefaults(fx);
  const cur = Array.isArray(fx[key]) ? [...fx[key]] : [...d[key]];
  const v = Number(e.target.value);
  if (!Number.isFinite(v)) return;
  cur[i] = v;
  setEffectParam(fx.id, key, cur);
}
function onFxVec(fx, key, i, e) {
  const d = presetDefaults(fx);
  const cur = Array.isArray(fx[key]) ? [...fx[key]] : [...d[key]];
  cur[i] = Number(e.target.value) || 0;
  setEffectParam(fx.id, key, cur);
}
function onFxNumber(fx, key, e, min = 0, max = 5000, integer = false) {
  const raw = e.target.value;
  if (raw === '' || raw === null) {
    setEffectParam(fx.id, key, undefined);
    return;
  }
  let v = Number(raw);
  if (!Number.isFinite(v)) return;
  v = Math.max(min, Math.min(max, integer ? Math.round(v) : v));
  setEffectParam(fx.id, key, v);
}
function onFxBlendMode(fx, e) {
  const v = e.target.value;
  setEffectParam(fx.id, 'blendMode', v || undefined);
}
function onFxQuality(e) {
  setEffectsQuality(e.target.value);
}

function openNpe(fx) {
  openAdvancedEditor({ mode: 'npe', effectId: fx.id, title: `NPE · ${fx.type} · ${fx.id}` });
}
function openFxCode(fx) {
  openJsonCode({
    title: `特效代码模式 · ${fx.id}`,
    description: 'schema v1.6 effect；②可选参数 colors/lifetime/size/emitRate/maxParticles/direction/spread/gravity/blendMode；custom 必须包含 nodeParticleSystemSet',
    value: JSON.stringify(fx, null, 2),
    apply: (text) => applyEffectJson(fx.id, text),
  });
}
function blockCount(fx) {
  return Array.isArray(fx.nodeParticleSystemSet?.blocks) ? fx.nodeParticleSystemSet.blocks.length : 0;
}

// ---- 后处理 ----
function onPpEnabled(e) { setNodePostProcessingEnabled(e.target.checked); }
function onPp(key, e, numeric = false) {
  const v = numeric ? Number(e.target.value) : e.target.value;
  setPostProcessingField(key, Number.isFinite(v) || !numeric ? v : 0);
}
function openPpCode() {
  const cfg = state.scene?.postProcessing || defaultPostProcessing();
  openJsonCode({
    title: '后处理代码模式 · postProcessing',
    description: 'schema v1.6 postProcessing：enabled / bloom / vignette / toneMapping；③ 扩展 samples / fxaa / sharpen / imageProcessing',
    value: JSON.stringify(cfg, null, 2),
    apply: (text) => applyPostProcessingJson(text),
  });
}
</script>

<template>
  <div class="fx-panel">
    <div class="section-title" style="border-top:0;margin-top:0;padding-top:0">
      粒子特效 Effects <span class="aux-badge">{{ effects.length }}</span>
    </div>
    <div class="field-row">
      <label>添加</label>
      <button
        v-for="t in EFFECT_TYPES" :key="t.value"
        class="small" :data-testid="`fx-add-${t.value}`"
        @click="onAdd(t.value)"
      >{{ t.label }}</button>
    </div>
    <div class="field-row">
      <label>预览质量</label>
      <select :value="fxQuality" data-testid="fx-quality" @change="onFxQuality">
        <option value="high">高 high（默认，1200×scale 上限 4000）</option>
        <option value="low">低 low（容量/发射率减半）</option>
      </select>
    </div>
    <div class="hint">
      预设：烟/火/雨/蒸汽/火花 + 浓烟柱 smokePlume / 气流 flow / 告警脉冲 alarmPulse；下方可覆盖颜色渐变、寿命、尺寸、发射率、
      方向锥、重力、混合模式与粒子数上限（留空/点「重置参数」回到预设默认）；自定义（NPE）保存 NodeParticleSystemSet JSON。
      选中节点后添加会自动挂载。预览质量仅影响编辑视口，不写入 scene.json（Runtime 可用 ?fxQuality=low）。
      点任一特效的「定位/拖动」会在视口显示橙色发射点标记与位移箭头，拖拽即可改位置（挂节点时按相对锚点的 offset 写回，可撤销）。
    </div>

    <div v-for="fx in effects" :key="fx.id" class="aux-card" :class="{ selected: state.selectedFxId === fx.id }" :data-fx="fx.id" :data-testid="`fx-card-${fx.id}`">
      <div class="field-row">
        <label>类型</label>
        <select :value="fx.type" data-testid="fx-type" @change="onFxType(fx, $event)">
          <option v-for="t in EFFECT_TYPES" :key="t.value" :value="t.value">{{ t.label }}</option>
        </select>
        <span v-if="fx.type === 'custom'" class="aux-badge on">NPE · {{ blockCount(fx) }} 块</span>
        <button
          class="small fx-locate-btn"
          data-testid="fx-locate"
          :class="{ active: state.selectedFxId === fx.id }"
          :title="state.selectedFxId === fx.id ? '取消视口定位（Esc）' : '在视口中显示可拖动的发射点标记与位移箭头'"
          @click="toggleLocate(fx)"
        >{{ state.selectedFxId === fx.id ? '✓ 拖动中' : '定位/拖动' }}</button>
        <button class="small danger" data-testid="fx-remove" @click="removeEffect(fx.id)">删除</button>
      </div>
      <div class="field-row">
        <label>挂载节点</label>
        <select :value="fx.node || ''" data-testid="fx-node" @change="onFxNode(fx, $event)">
          <option value="">（世界坐标）</option>
          <option v-for="id in nodeOptions" :key="id" :value="id">{{ id }}</option>
        </select>
      </div>
      <div class="field-row">
        <label>强度 {{ Number(fx.intensity ?? 1).toFixed(2) }}</label>
        <input type="range" min="0.1" max="2" step="0.05" class="grow aux-range"
          :value="fx.intensity ?? 1" data-testid="fx-intensity" @input="onFxIntensity(fx, $event)" />
      </div>
      <div class="field-row">
        <label>偏移 xyz</label>
        <div class="inline-3">
          <input v-for="(_, i) in 3" :key="'fxo' + i" type="number" step="0.1"
            :value="(fx.offset || [0, 0, 0])[i]" @change="onFxOffset(fx, i, $event)" />
        </div>
      </div>

      <!-- ②粒子增强：预设参数覆盖（仅内置预设） -->
      <template v-if="fx.type !== 'custom'">
        <div class="field-row">
          <label>颜色渐变</label>
          <input type="color" :value="colorsOf(fx).start" title="起始颜色 start" data-testid="fx-color-start"
            @input="onFxColor(fx, 'start', $event)" />
          <input type="color" :value="colorsOf(fx).end" title="结束颜色 end" data-testid="fx-color-end"
            @input="onFxColor(fx, 'end', $event)" />
          <span class="hint">alpha</span>
          <input type="number" min="0" max="1" step="0.05" style="width:64px" :value="colorsOf(fx).alphaStart"
            title="起始透明度 alphaStart" data-testid="fx-alpha-start" @change="onFxAlpha(fx, 'alphaStart', $event)" />
          <input type="number" min="0" max="1" step="0.05" style="width:64px" :value="colorsOf(fx).alphaEnd"
            title="结束透明度 alphaEnd" data-testid="fx-alpha-end" @change="onFxAlpha(fx, 'alphaEnd', $event)" />
        </div>
        <div class="field-row">
          <label>寿命 s</label>
          <input type="number" min="0.05" max="30" step="0.05" style="width:72px" :value="rangeVal(fx, 'lifetime', 0)"
            data-testid="fx-life-min" @change="onFxPair(fx, 'lifetime', 0, $event)" />
          <input type="number" min="0.05" max="30" step="0.05" style="width:72px" :value="rangeVal(fx, 'lifetime', 1)"
            data-testid="fx-life-max" @change="onFxPair(fx, 'lifetime', 1, $event)" />
          <label>尺寸 m</label>
          <input type="number" min="0.001" max="10" step="0.01" style="width:72px" :value="rangeVal(fx, 'size', 0)"
            data-testid="fx-size-min" @change="onFxPair(fx, 'size', 0, $event)" />
          <input type="number" min="0.001" max="10" step="0.01" style="width:72px" :value="rangeVal(fx, 'size', 1)"
            data-testid="fx-size-max" @change="onFxPair(fx, 'size', 1, $event)" />
        </div>
        <div class="field-row">
          <label>发射率 /s</label>
          <input type="number" min="0" max="5000" step="1" style="width:84px" :value="fx.emitRate ?? ''"
            :placeholder="`默认 ${presetDefaults(fx).emitRate}`" data-testid="fx-emit-rate"
            @change="onFxNumber(fx, 'emitRate', $event, 0, 5000)" />
          <label>上限粒子</label>
          <input type="number" min="1" max="4000" step="50" style="width:96px" :value="fx.maxParticles ?? ''"
            placeholder="自动 1200×scale" data-testid="fx-max-particles"
            @change="onFxNumber(fx, 'maxParticles', $event, 1, 4000, true)" />
          <label>混合</label>
          <select :value="fx.blendMode || ''" data-testid="fx-blend-mode" @change="onFxBlendMode(fx, $event)">
            <option value="">预设默认（{{ presetDefaults(fx).blendMode }}）</option>
            <option value="standard">standard 标准</option>
            <option value="additive">additive 叠加发光</option>
          </select>
        </div>
        <div class="field-row">
          <label>方向锥</label>
          <div class="inline-3">
            <input v-for="(_, i) in 3" :key="'fxd' + i" type="number" step="0.1"
              :value="vecVal(fx, 'direction', i)" :data-testid="`fx-dir-${'xyz'[i]}`"
              @change="onFxVec(fx, 'direction', i, $event)" />
          </div>
          <span class="hint">半角 {{ Number(fx.spread ?? presetDefaults(fx).spread) }}°</span>
          <input type="range" min="0" max="180" step="5" class="grow aux-range" :value="fx.spread ?? presetDefaults(fx).spread"
            data-testid="fx-spread" @change="onFxNumber(fx, 'spread', $event, 0, 180)" />
        </div>
        <div class="field-row">
          <label>重力 xyz</label>
          <div class="inline-3">
            <input v-for="(_, i) in 3" :key="'fxg' + i" type="number" step="0.1"
              :value="vecVal(fx, 'gravity', i)" :data-testid="`fx-grav-${'xyz'[i]}`"
              @change="onFxVec(fx, 'gravity', i, $event)" />
          </div>
          <button class="small" data-testid="fx-reset-params" title="清除全部可选覆盖参数，回到预设默认" @click="resetEffectParams(fx.id)">重置参数</button>
        </div>
      </template>

      <div v-if="fx.type === 'custom'" class="field-row">
        <label></label>
        <button class="small accent" data-testid="fx-npe-open" @click="openNpe(fx)">NPE 高级编辑…</button>
        <button class="small" data-testid="fx-code" @click="openFxCode(fx)">代码模式 JSON…</button>
      </div>
      <div v-else class="field-row">
        <label></label>
        <button class="small" data-testid="fx-to-custom" @click="convertEffectToCustom(fx.id)">转为自定义（NPE）</button>
        <button class="small" data-testid="fx-code" @click="openFxCode(fx)">代码模式 JSON…</button>
      </div>
    </div>
    <div v-if="!effects.length" class="empty-hint">先添加 烟 / 火 / 雨 / 蒸汽 / 火花 / 浓烟柱 / 气流 / 告警脉冲，或添加自定义粒子后用 NPE 搭图。</div>

    <div class="section-title">后处理 Post-processing <span class="aux-badge" :class="{ on: ppEnabled }">{{ ppEnabled ? '已启用' : '关闭' }}</span></div>
    <div class="field-row">
      <label>启用</label>
      <label class="check-line">
        <input type="checkbox" :checked="ppEnabled" data-testid="pp-enabled" @change="onPpEnabled" />
        <span>DefaultRenderingPipeline（Bloom + 暗角 + 色调映射，Runtime 同步生效）</span>
      </label>
    </div>

    <template v-if="ppEnabled">
      <div class="field-row">
        <label>Bloom</label>
        <label class="check-line">
          <input type="checkbox" :checked="pp.bloom?.enabled !== false" data-testid="pp-bloom-enabled"
            @change="onPp('bloom.enabled', { target: { value: $event.target.checked } })" />
          <span>开启</span>
        </label>
        <span class="hint">强度 {{ Number(pp.bloom?.intensity ?? 0.55).toFixed(2) }}</span>
        <input type="range" min="0" max="3" step="0.05" class="grow aux-range" data-testid="pp-bloom-intensity"
          :value="pp.bloom?.intensity ?? 0.55" @input="onPp('bloom.intensity', $event, true)" />
      </div>
      <div class="field-row">
        <label>阈值 {{ Number(pp.bloom?.threshold ?? 0.85).toFixed(2) }}</label>
        <input type="range" min="0" max="1" step="0.01" class="grow aux-range" data-testid="pp-bloom-threshold"
          :value="pp.bloom?.threshold ?? 0.85" @input="onPp('bloom.threshold', $event, true)" />
        <label class="hint">权重 {{ Number(pp.bloom?.weight ?? 0.3).toFixed(2) }}</label>
        <input type="range" min="0" max="1" step="0.01" class="grow aux-range" data-testid="pp-bloom-weight"
          :value="pp.bloom?.weight ?? 0.3" @input="onPp('bloom.weight', $event, true)" />
      </div>

      <div class="field-row">
        <label>暗角</label>
        <label class="check-line">
          <input type="checkbox" :checked="pp.vignette?.enabled !== false" data-testid="pp-vignette-enabled"
            @change="onPp('vignette.enabled', { target: { value: $event.target.checked } })" />
          <span>开启</span>
        </label>
        <input type="color" :value="pp.vignette?.color || '#000000'" title="暗角颜色"
          @input="onPp('vignette.color', $event)" />
        <span class="hint">权重 {{ Number(pp.vignette?.weight ?? 1.2).toFixed(1) }}</span>
        <input type="range" min="0" max="5" step="0.1" class="grow aux-range" data-testid="pp-vignette-weight"
          :value="pp.vignette?.weight ?? 1.2" @input="onPp('vignette.weight', $event, true)" />
      </div>

      <div class="field-row">
        <label>色调映射</label>
        <label class="check-line">
          <input type="checkbox" :checked="pp.toneMapping?.enabled !== false" data-testid="pp-tone-enabled"
            @change="onPp('toneMapping.enabled', { target: { value: $event.target.checked } })" />
          <span>开启</span>
        </label>
        <select :value="pp.toneMapping?.type || 'aces'" data-testid="pp-tone-type" @change="onPp('toneMapping.type', $event)">
          <option value="aces">ACES</option>
          <option value="standard">Standard</option>
          <option value="neutral">KHR Neutral</option>
        </select>
        <span class="hint">曝光 {{ Number(pp.toneMapping?.exposure ?? 1).toFixed(2) }}</span>
        <input type="range" min="0.1" max="3" step="0.05" class="grow aux-range" data-testid="pp-exposure"
          :value="pp.toneMapping?.exposure ?? 1" @input="onPp('toneMapping.exposure', $event, true)" />
      </div>
      <div class="field-row">
        <label>抗锯齿（③）</label>
        <select :value="pp.samples ?? 1" data-testid="pp-samples" @change="onPp('samples', $event, true)">
          <option :value="1">MSAA 1×（关）</option>
          <option :value="2">MSAA 2×</option>
          <option :value="4">MSAA 4×</option>
        </select>
        <label class="check-line">
          <input type="checkbox" :checked="pp.fxaa !== false" data-testid="pp-fxaa"
            @change="onPp('fxaa', { target: { value: $event.target.checked } })" />
          <span>FXAA</span>
        </label>
      </div>
      <div class="field-row">
        <label>锐化（③）</label>
        <label class="check-line">
          <input type="checkbox" :checked="pp.sharpen?.enabled === true" data-testid="pp-sharpen-enabled"
            @change="onPp('sharpen.enabled', { target: { value: $event.target.checked } })" />
          <span>开启</span>
        </label>
        <span class="hint">边缘 {{ Number(pp.sharpen?.edgeAmount ?? 0.3).toFixed(2) }}</span>
        <input type="range" min="0" max="1" step="0.05" class="grow aux-range" data-testid="pp-sharpen-edge"
          :value="pp.sharpen?.edgeAmount ?? 0.3" @input="onPp('sharpen.edgeAmount', $event, true)" />
      </div>
      <div class="field-row">
        <label>图像处理（③）</label>
        <label class="check-line">
          <input type="checkbox" :checked="pp.imageProcessing?.enabled !== false" data-testid="pp-ip-enabled"
            @change="onPp('imageProcessing.enabled', { target: { value: $event.target.checked } })" />
          <span>开启</span>
        </label>
        <span class="hint">对比度 {{ Number(pp.imageProcessing?.contrast ?? 1).toFixed(2) }}</span>
        <input type="range" min="0" max="3" step="0.05" class="grow aux-range" data-testid="pp-contrast"
          :value="pp.imageProcessing?.contrast ?? 1" @input="onPp('imageProcessing.contrast', $event, true)" />
      </div>
      <div class="field-row">
        <label></label>
        <button class="small" data-testid="pp-code" @click="openPpCode">代码模式 JSON…</button>
        <button class="small" @click="openAdvancedEditor({ mode: 'inspector', title: 'Inspector · 后处理' })">Inspector…</button>
      </div>
    </template>
    <div class="hint">
      后处理保存在 scene.postProcessing（v1.6 顶层字段）。代码模式会做 schema 校验；bloom 需配合自发光材质（如「发光青」预设）观察效果。
    </div>
  </div>
</template>
