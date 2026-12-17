<script setup>
// 材质库（schema v1.6）：预设创建 / 参数与纹理低代码编辑 / 节点引用 / NME 与代码模式。
import { computed, onMounted, ref } from 'vue';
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
} from '../editor/store.js';
import { MATERIAL_PRESETS } from '../editor/materialCatalog.js';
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
