<script setup>
// 材质库（schema v1.6）：预设创建 / 参数与纹理低代码编辑 / 节点引用 / NME 与代码模式。
// 视觉轨 ④（schema v2.0）：自定义片段着色器（预设新建 / 启停 / 预设切换 / 源码应用 / uniform 参数）。
import { computed, onMounted, ref, watch } from 'vue';
import {
  state,
  materials,
  findMaterial,
  materialUsage,
  createMaterialFromPreset,
  createNodeMaterialMaterial,
  duplicateMaterial,
  renameMaterial,
  deleteMaterial,
  setMaterialParam,
  setMaterialType,
  setMaterialTexture,
  assignMaterialToNode,
  clearNodeMaterialRef,
  refreshTextures,
  uploadTextureFile,
  applyMaterialJson,
  shaderPresets,
  createShaderMaterialFromPreset,
  setMaterialShaderEnabled,
  applyMaterialShaderPreset,
  applyMaterialShaderFragment,
  applyMaterialShaderVertex,
  setMaterialShaderUniform,
  setMaterialShaderUniformBind,
  clearMaterialShader,
} from '../editor/store.js';
import { MATERIAL_PRESETS } from '../editor/materialCatalog.js';
import { declaredCustomUniforms } from '@viewer/src/runtime/shaderSource.js';
import { openAdvancedEditor } from '../editor/advancedEditorStore.js';
import { openJsonCode } from '../editor/jsonCodeStore.js';

const assignOnCreate = ref(true);
const uploadInputs = ref({});
const selectedNode = computed(() => state.scene?.nodes.find((n) => n.id === state.selectedId) || null);
const current = computed(() => findMaterial(state.materialId) || materials()[0] || null);
const usedBy = computed(() => (current.value ? materialUsage(current.value.id) : []));
const refMaterial = computed(() => (selectedNode.value?.materialRef ? findMaterial(selectedNode.value.materialRef) : null));

const TEXTURE_ROLES = [
  { key: 'albedo', label: 'Albedo 基础色' },
  { key: 'normal', label: 'Normal 法线' },
  { key: 'emissive', label: 'Emissive 自发光' },
];

// ======== 视觉轨 ④ 自定义着色器 ========
const shaderPresetList = shaderPresets();
const shaderPresetMap = Object.fromEntries(shaderPresetList.map((p) => [p.key, p]));
const shader = computed(() => current.value?.shader || null);
const shaderDraft = ref('');
const shaderVertexDraft = ref('');
const shaderErrors = ref([]);
const shaderWarnings = ref([]);

watch(
  [() => current.value?.id, () => current.value?.shader?.fragment, () => current.value?.shader?.vertex],
  () => {
    shaderDraft.value = current.value?.shader?.fragment || '';
    shaderVertexDraft.value = current.value?.shader?.vertex || '';
    shaderErrors.value = [];
    shaderWarnings.value = [];
  },
  { immediate: true },
);

const shaderUniforms = computed(() => {
  const s = shader.value;
  if (!s || !s.uniforms || typeof s.uniforms !== 'object') return [];
  // 数组 uniform（如 float[3]）与 vec2/3/4 的值都是数字数组：按源码声明区分
  const arrayNames = new Set();
  if (typeof s.fragment === 'string') for (const d of declaredCustomUniforms(s.fragment)) if (d.array) arrayNames.add(d.name);
  if (typeof s.vertex === 'string') for (const d of declaredCustomUniforms(s.vertex)) if (d.array) arrayNames.add(d.name);
  return Object.entries(s.uniforms).map(([name, u]) => ({
    name,
    type: u?.type || 'float',
    value: u?.value,
    array: arrayNames.has(name) || (u?.type === 'float' && Array.isArray(u?.value)),
    bindSource: (u && u.bind && u.bind.source) || '',
  }));
});

function onCreateShaderPreset(key) {
  createShaderMaterialFromPreset(key, { assign: assignOnCreate.value && !!state.selectedId });
}

function onShaderEnabled(e) {
  if (current.value) setMaterialShaderEnabled(current.value.id, !!e.target.checked);
}

function onShaderPresetSelect(e) {
  const key = e.target.value;
  if (!current.value || !shaderPresetMap[key]) return;
  applyMaterialShaderPreset(current.value.id, key);
}

function onApplyShaderFragment() {
  if (!current.value) return;
  const res = applyMaterialShaderFragment(current.value.id, shaderDraft.value);
  if (!res.ok) {
    shaderErrors.value = res.errors || [];
    shaderWarnings.value = [];
    return;
  }
  shaderErrors.value = [];
  shaderWarnings.value = res.warnings || [];
}

function onApplyShaderVertex() {
  if (!current.value) return;
  const res = applyMaterialShaderVertex(current.value.id, shaderVertexDraft.value);
  if (!res.ok) {
    shaderErrors.value = res.errors || [];
    shaderWarnings.value = [];
    return;
  }
  shaderErrors.value = [];
  shaderWarnings.value = res.warnings || [];
}

function onShaderUniformText(name, e) {
  if (current.value) setMaterialShaderUniform(current.value.id, name, e.target.value);
}

function onShaderUniformArray(name, e) {
  if (!current.value) return;
  const nums = String(e.target.value || '').split(/[\s,]+/).filter(Boolean).map(Number).map((n) => (Number.isFinite(n) ? n : 0));
  setMaterialShaderUniform(current.value.id, name, nums);
}

function onShaderUniformBind(name, e) {
  if (current.value) setMaterialShaderUniformBind(current.value.id, name, e.target.value);
}

function onClearShader() {
  if (current.value) clearMaterialShader(current.value.id);
}

function onShaderUniformFloat(name, e) {
  if (current.value) setMaterialShaderUniform(current.value.id, name, Number(e.target.value));
}

function onShaderUniformComponent(name, value, idx, e) {
  if (!current.value) return;
  const next = Array.isArray(value) ? value.slice() : [];
  next[idx] = Number(e.target.value);
  setMaterialShaderUniform(current.value.id, name, next);
}

function clamp01(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
}

function isColorUniform(u) {
  return u?.type === 'vec3' && /color/i.test(u.name || '');
}

function vecToHex(v) {
  const arr = Array.isArray(v) ? v : [0, 0, 0];
  const hex = [0, 1, 2]
    .map((i) => Math.round(clamp01(arr[i]) * 255).toString(16).padStart(2, '0'))
    .join('');
  return `#${hex}`;
}

function onShaderUniformHex(name, e) {
  if (!current.value) return;
  const m = /^#([0-9a-f]{6})$/i.exec(e.target.value || '');
  if (!m) return;
  const n = parseInt(m[1], 16);
  setMaterialShaderUniform(current.value.id, name, [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]);
}

onMounted(async () => {
  await refreshTextures();
  if (!state.materialId && materials().length) state.materialId = materials()[0].id;
});

function selectMaterial(id) {
  state.materialId = id;
}

function onCreatePreset(key) {
  createMaterialFromPreset(key, { assign: assignOnCreate.value && !!state.selectedId });
}

async function onCreateNodeMaterial() {
  const def = await createNodeMaterialMaterial();
  if (def) openNme(def);
}

function onRename(e) {
  if (current.value) renameMaterial(current.value.id, e.target.value);
}

function onParam(key, e, numeric = false) {
  if (!current.value) return;
  const raw = e.target.value;
  setMaterialParam(current.value.id, key, numeric ? Number(raw) : raw);
}

function onType(e) {
  if (!current.value || current.value.type === 'node') return;
  setMaterialType(current.value.id, e.target.value);
}

function onAssign() {
  if (current.value && selectedNode.value) assignMaterialToNode(selectedNode.value.id, current.value.id);
}

function onMatDragStart(e, m) {
  e.dataTransfer.effectAllowed = 'copy';
  e.dataTransfer.setData('application/x-dt-material', m.id);
  e.dataTransfer.setData('text/plain', m.name || m.id);
}

function onUnassign() {
  if (selectedNode.value) clearNodeMaterialRef(selectedNode.value.id);
}

function onTexSelect(role, e) {
  setMaterialTexture(current.value.id, role, e.target.value || '');
}

async function onTexUpload(role, e) {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file || !current.value) return;
  try {
    const tex = await uploadTextureFile(file, role + '-' + file.name);
    if (tex?.url) setMaterialTexture(current.value.id, role, tex.url);
  } catch { /* 上传失败已提示 */ }
}

function onTexClear(role) {
  if (current.value) setMaterialTexture(current.value.id, role, '');
}

function textureUrl(role) {
  return current.value?.textures?.[role] || '';
}

function openNme(mat = current.value) {
  if (!mat) return;
  openAdvancedEditor({ mode: 'nme', materialId: mat.id, title: `NME · ${mat.name}` });
}

function openInspector() {
  openAdvancedEditor({ mode: 'inspector', title: 'Inspector · 场景与材质' });
}

function openCode() {
  const mat = current.value;
  if (!mat) return;
  openJsonCode({
    title: `材质代码模式 · ${mat.name}`,
    description: 'schema v1.6 materialLibraryItem；id 不可变，纹理需已存在于 /assets/textures/',
    value: JSON.stringify(mat, null, 2),
    apply: (text) => applyMaterialJson(mat.id, text),
  });
}

function typeLabel(t) {
  return t === 'node' ? 'NodeMaterial' : t === 'standard' ? 'Standard' : 'PBR';
}

function isNodeMaterialMat() {
  return current.value?.type === 'node';
}
</script>

<template>
  <div class="mat-panel">
    <div class="section-title" style="border-top:0;margin-top:0;padding-top:0">
      材质库 Materials <span class="aux-badge">{{ materials().length }}</span>
    </div>

    <div class="mat-presets">
      <button
        v-for="p in MATERIAL_PRESETS" :key="p.key"
        class="mat-preset" :class="p.type"
        :data-testid="`material-preset-${p.key}`"
        :title="`${p.name}（${typeLabel(p.type)}）`"
        @click="onCreatePreset(p.key)"
      >
        <span class="mat-swatch" :style="{ background: p.params.baseColor }"></span>
        <span class="mat-preset-name">{{ p.name }}</span>
      </button>
      <button class="mat-preset node" data-testid="material-preset-node" title="新建 NodeMaterial 并用 NME 编辑" @click="onCreateNodeMaterial">
        <span class="mat-swatch nm">N</span>
        <span class="mat-preset-name">NodeMaterial（NME）</span>
      </button>
    </div>
    <label class="check-line" style="margin:2px 0 6px">
      <input v-model="assignOnCreate" type="checkbox" data-testid="material-assign-on-create" />
      <span>创建预设后立即赋给选中节点（当前：{{ selectedNode?.id || '未选中' }}）</span>
    </label>

    <div class="mat-list" data-testid="material-list">
      <button
        v-for="m in materials()" :key="m.id"
        class="mat-row" :class="{ active: current && current.id === m.id }"
        :data-material-id="m.id" :data-testid="`material-row-${m.id}`"
        draggable="true"
        title="点击选中；拖到 Inspector 的 Material 组件可直接赋给节点"
        @dragstart="onMatDragStart($event, m)"
        @click="selectMaterial(m.id)"
      >
        <span class="mat-dot" :style="{ background: m.params?.baseColor || (m.type === 'node' ? '#22d3ee' : '#8b949e') }"></span>
        <span class="mat-row-name">{{ m.name }}</span>
        <span class="mat-type" :class="m.type">{{ typeLabel(m.type) }}</span>
        <span class="mat-usage" :title="'引用节点数'">{{ materialUsage(m.id).length }}</span>
      </button>
      <div v-if="!materials().length" class="empty-hint">从上方 12 个预设或 NodeMaterial 新建一个材质。</div>
    </div>

    <template v-if="current">
      <div class="section-title">材质属性 · {{ current.name }}</div>
      <div class="field-row">
        <label>名称</label>
        <input :value="current.name" data-testid="material-name" @change="onRename" />
        <button class="small" data-testid="material-duplicate" @click="duplicateMaterial(current.id)">复制</button>
        <button class="small danger" data-testid="material-delete" :disabled="usedBy.length > 0" @click="deleteMaterial(current.id)">删除</button>
      </div>
      <div class="field-row">
        <label>类型</label>
        <select :value="current.type" data-testid="material-type" :disabled="isNodeMaterialMat()" @change="onType">
          <option value="pbr">PBR（推荐）</option>
          <option value="standard">Standard</option>
        </select>
        <span v-if="usedBy.length" class="hint mono">被引用：{{ usedBy.map((n) => n.id).join(', ') }}</span>
      </div>

      <template v-if="!isNodeMaterialMat()">
        <div class="field-row">
          <label>基础色</label>
          <div class="color-line">
            <input type="color" :value="current.params?.baseColor || '#8b949e'" data-testid="mat-base-color" @input="onParam('baseColor', $event)" />
            <input class="mono grow" :value="current.params?.baseColor || '#8b949e'" @change="onParam('baseColor', $event)" />
          </div>
        </div>
        <div class="field-row">
          <label>金属度 {{ Number(current.params?.metallic ?? 0).toFixed(2) }}</label>
          <input type="range" min="0" max="1" step="0.01" class="grow aux-range" data-testid="mat-metallic"
            :value="current.params?.metallic ?? 0" @input="onParam('metallic', $event, true)" />
        </div>
        <div class="field-row">
          <label>粗糙度 {{ Number(current.params?.roughness ?? 0.7).toFixed(2) }}</label>
          <input type="range" min="0" max="1" step="0.01" class="grow aux-range" data-testid="mat-roughness"
            :value="current.params?.roughness ?? 0.7" @input="onParam('roughness', $event, true)" />
        </div>
        <div class="field-row">
          <label>自发光</label>
          <div class="color-line">
            <input type="color" :value="current.params?.emissiveColor || '#000000'" data-testid="mat-emissive" @input="onParam('emissiveColor', $event)" />
            <input type="number" min="0" max="10" step="0.1" style="max-width:74px" title="emissiveIntensity"
              :value="current.params?.emissiveIntensity ?? 1" @input="onParam('emissiveIntensity', $event, true)" />
          </div>
        </div>
        <div class="field-row">
          <label>透明度 {{ Number(current.params?.alpha ?? 1).toFixed(2) }}</label>
          <input type="range" min="0" max="1" step="0.01" class="grow aux-range" data-testid="mat-alpha"
            :value="current.params?.alpha ?? 1" @input="onParam('alpha', $event, true)" />
        </div>
        <div v-if="current.type === 'standard'" class="field-row">
          <label>高光色</label>
          <div class="color-line">
            <input type="color" :value="current.params?.specularColor || '#5c6675'" @input="onParam('specularColor', $event)" />
            <input class="mono grow" :value="current.params?.specularColor || '#5c6675'" @change="onParam('specularColor', $event)" />
          </div>
        </div>
      </template>
      <div v-else class="hint">
        NodeMaterial：参数由节点图决定。点「NME 高级编辑」搭图；保存后序列化对象写入 scene.materials[].nodeMaterial，Runtime 用 NodeMaterial.Parse 还原。
      </div>

      <div class="section-title">纹理 Textures</div>
      <div v-for="role in TEXTURE_ROLES" :key="role.key" class="tex-row" :data-tex-role="role.key">
        <span class="tex-label">{{ role.label }}</span>
        <span v-if="textureUrl(role.key)" class="tex-thumb" :style="{ backgroundImage: `url(${textureUrl(role.key)})` }"></span>
        <select :value="textureUrl(role.key)" :data-testid="`tex-${role.key}-select`" @change="onTexSelect(role.key, $event)">
          <option value="">（无）</option>
          <option v-for="t in state.textures" :key="t.id" :value="t.url">{{ t.name }}</option>
          <option v-if="textureUrl(role.key) && !state.textures.some((t) => t.url === textureUrl(role.key))" :value="textureUrl(role.key)">{{ textureUrl(role.key) }}</option>
        </select>
        <button class="small" @click="uploadInputs[role.key]?.click()">上传</button>
        <button v-if="textureUrl(role.key)" class="small danger" @click="onTexClear(role.key)">移除</button>
        <input
          :ref="(el) => (uploadInputs[role.key] = el)"
          type="file" accept="image/png,image/jpeg,image/webp" hidden
          :data-testid="`tex-${role.key}-file`"
          @change="onTexUpload(role.key, $event)"
        />
      </div>
      <div class="hint">
        纹理上传到 viewer/public/assets/textures/（≤10MB，PNG/JPG/WebP）。当前库：{{ state.textures.length }} 张。
      </div>

      <div class="section-title">自定义着色器 Shader</div>
      <div class="mat-presets" data-testid="mat-shader-presets">
        <button
          v-for="p in shaderPresetList" :key="p.key"
          class="mat-preset shader"
          :data-testid="`mat-shader-new-${p.key}`"
          :title="`${p.description}（新建 PBR 基底 + 片段着色器材质）`"
          @click="onCreateShaderPreset(p.key)"
        >
          <span class="mat-swatch sh">{{ p.name.slice(0, 1) }}</span>
          <span class="mat-preset-name">{{ p.name }}</span>
        </button>
      </div>
      <template v-if="shader">
        <div class="field-row">
          <label>启用</label>
          <input type="checkbox" :checked="shader.enabled !== false" data-testid="mat-shader-enabled" @change="onShaderEnabled" />
          <button class="small danger" data-testid="mat-shader-clear" @click="onClearShader">移除着色器</button>
          <span class="hint mono" data-testid="mat-shader-preset-badge">{{ shader.preset || 'custom' }}</span>
        </div>
        <div class="field-row">
          <label>切换预设</label>
          <select :value="shader.preset || 'custom'" data-testid="mat-shader-preset-select" @change="onShaderPresetSelect">
            <option v-if="!shaderPresetMap[shader.preset]" value="custom">自定义（custom）</option>
            <option v-for="p in shaderPresetList" :key="p.key" :value="p.key">{{ p.name }} · {{ p.description }}</option>
          </select>
        </div>
        <div class="shader-editor">
          <div class="hint">
            片段源码（GLSL ES 1.0，写 gl_FragColor）。内置 uniform：uTime / uCameraPos / uBaseColor / uEmissiveColor / uAlpha / uMetallic / uRoughness / uAlbedo / uHasAlbedo；
            varying：vUV / vNormalW / vPositionW / vPositionL / vNormalL；自定义参数在源码里用 <code>uniform float|vec2|vec3|vec4 名字;</code> 声明后自动出现在下方参数区。
          </div>
          <textarea
            v-model="shaderDraft"
            class="mono shader-code"
            rows="12"
            spellcheck="false"
            data-testid="mat-shader-fragment"
          ></textarea>
          <div class="field-row">
            <label></label>
            <button class="small primary" data-testid="mat-shader-apply" @click="onApplyShaderFragment">应用源码</button>
            <span class="hint" data-testid="mat-shader-dirty">{{ shaderDraft === (shader.fragment || '') ? '与已应用源码一致' : '有未应用的修改' }}</span>
          </div>
          <div class="hint">
            顶点源码（可选，留空使用内置固定顶点模板）。自定义顶点需写 gl_Position 并为 vUV / vNormalW / vPositionW / vPositionL / vNormalL 赋值；可声明自定义 uniform 与 varying（varying 需在片段中同名声明）。
          </div>
          <textarea
            v-model="shaderVertexDraft"
            class="mono shader-code"
            rows="6"
            spellcheck="false"
            placeholder="// 可选：自定义顶点阶段 GLSL，例如沿法线波动 position + normal * sin(uTime) * 0.1"
            data-testid="mat-shader-vertex"
          ></textarea>
          <div class="field-row">
            <label></label>
            <button class="small primary" data-testid="mat-shader-vertex-apply" @click="onApplyShaderVertex">应用顶点源码</button>
            <span class="hint" data-testid="mat-shader-vertex-dirty">{{ shaderVertexDraft === (shader.vertex || '') ? '与已应用顶点源码一致' : '有未应用的修改' }}</span>
          </div>
          <div v-if="shaderErrors.length" class="shader-issues" data-testid="mat-shader-errors">
            <div v-for="(e, i) in shaderErrors" :key="i" class="shader-err">✗ {{ e.message }}</div>
          </div>
          <div v-if="shaderWarnings.length" class="shader-issues" data-testid="mat-shader-warnings">
            <div v-for="(w, i) in shaderWarnings" :key="i" class="shader-warn">! {{ w.message }}</div>
          </div>
        </div>
        <div v-if="shaderUniforms.length" class="shader-uniforms" data-testid="mat-shader-uniforms">
          <div class="hint">着色器参数（由源码 uniform 声明自动识别）：</div>
          <div v-for="u in shaderUniforms" :key="u.name" class="field-row" :data-shader-uniform="u.name">
            <label class="mono" :title="`${u.name}（${u.type}）`">{{ u.name }} <span class="hint">{{ u.type }}</span></label>
            <template v-if="u.type === 'sampler2D'">
              <input
                type="text" class="mono" style="min-width:220px"
                :value="u.value" placeholder="图片 URL，如 textures/ibl/demo.hdr 或 /textures/xxx.png"
                :data-testid="`mat-shader-uniform-${u.name}`"
                @change="onShaderUniformText(u.name, $event)"
              />
            </template>
            <template v-else-if="u.array">
              <input
                type="text" class="mono" style="min-width:220px"
                :value="u.value.join(', ')" placeholder="扁平数字，逗号分隔"
                :data-testid="`mat-shader-uniform-${u.name}`"
                @change="onShaderUniformArray(u.name, $event)"
              />
            </template>
            <template v-else-if="u.type === 'float'">
              <input
                type="number" step="0.01" class="mono" style="max-width:96px"
                :value="u.value" :data-testid="`mat-shader-uniform-${u.name}`"
                @change="onShaderUniformFloat(u.name, $event)"
              />
            </template>
            <template v-else>
              <input
                v-if="isColorUniform(u)"
                type="color" :value="vecToHex(u.value)" :data-testid="`mat-shader-uniform-${u.name}-color`"
                @input="onShaderUniformHex(u.name, $event)"
              />
              <input
                v-for="(comp, idx) in u.value" :key="idx"
                type="number" step="0.01" class="mono" style="max-width:70px"
                :value="comp" :data-testid="`mat-shader-uniform-${u.name}-${idx}`"
                @change="onShaderUniformComponent(u.name, u.value, idx, $event)"
              />
            </template>
            <input
              v-if="u.type !== 'sampler2D'"
              type="text" class="mono" style="min-width:200px"
              :value="u.bindSource" placeholder="绑定：实体.属性 或 twin://实例/属性（留空=静态）"
              :title="`绑定遥测 / 孪生体属性：每帧取值写入 ${u.name}（可选 scale/offset/min/max/component 在 JSON 中配置）`"
              :data-testid="`mat-shader-bind-${u.name}`"
              @change="onShaderUniformBind(u.name, $event)"
            />
          </div>
        </div>
      </template>
      <div v-else class="hint" data-testid="mat-shader-empty">
        当前材质未启用自定义着色器，按上方 PBR / Standard 参数渲染。点上方预设新建，或在代码模式 JSON 中添加 shader 字段（参见着色器示例场景 shader-demo）。
      </div>

      <div class="section-title">节点引用 materialRef</div>
      <div class="field-row">
        <label>选中节点</label>
        <span class="mono">{{ selectedNode?.id || '（先在场景树选择一个节点）' }}</span>
      </div>
      <div class="field-row">
        <label>当前引用</label>
        <span class="mono">{{ refMaterial ? refMaterial.name : '（无，使用节点旧材质/默认材质）' }}</span>
        <button class="small primary" data-testid="material-assign" :disabled="!selectedNode || !current" @click="onAssign">引用当前材质</button>
        <button class="small" data-testid="material-unassign" :disabled="!selectedNode?.materialRef" @click="onUnassign">解除</button>
      </div>
      <div class="hint">materialRef 优先于节点旧版 material 字段；引用后整个节点（含子网格）统一使用库材质。</div>

      <div class="section-title">高级与代码</div>
      <div class="field-row">
        <label></label>
        <button class="small" data-testid="material-inspector" @click="openInspector">Inspector…</button>
        <button class="small" data-testid="material-nme" :disabled="!isNodeMaterialMat()" @click="openNme()">NME 高级编辑…</button>
        <button class="small" data-testid="material-code" @click="openCode">代码模式 JSON…</button>
      </div>
      <div class="hint">
        Inspector 用于场景/材质诊断（改动不写回 scene.json）；NME 保存后写入 nodeMaterial；代码模式对材质 JSON 做 schema + 纹理存在性校验。
        <span v-if="!isNodeMaterialMat()"> PBR/Standard 需先新建 NodeMaterial 或切换类型才能进 NME。</span>
      </div>
    </template>
  </div>
</template>
