<script setup>
import { ref, onMounted } from 'vue';
import { state, refreshModels, uploadModelFile, addModelNode } from '../editor/store.js';

const uploading = ref(false);
const fileInput = ref(null);

onMounted(() => {
  if (!state.models.length) refreshModels();
});

async function onUpload(e) {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  uploading.value = true;
  try {
    await uploadModelFile(file);
  } finally {
    uploading.value = false;
  }
}

function addRef(m) {
  addModelNode(m.url, m.name);
}

function fmtSize(n) {
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(0.1, n / 1024).toFixed(1)} KB`;
}

function fmtOf(name) {
  const m = /\.([a-z0-9]+)$/i.exec(String(name || ''));
  return m ? m[1].toUpperCase() : '';
}
</script>

<template>
  <div class="model-library">
    <div class="model-head">
      <span>模型库 <span class="count">{{ state.models.length }}</span></span>
      <button class="small ghost" :disabled="uploading" data-testid="model-upload-btn" @click="fileInput?.click()">
        {{ uploading ? '上传中…' : '上传模型' }}
      </button>
      <input
        ref="fileInput"
        type="file"
        accept=".glb,.gltf,.obj,.stl,.fbx,.ply,.pcd,.las"
        hidden
        data-testid="model-upload"
        @change="onUpload"
      />
    </div>
    <div class="model-list">
      <div v-for="m in state.models" :key="m.name" class="model-item" :data-model="m.name">
        <span class="model-fmt" :data-model-format="fmtOf(m.name)">{{ fmtOf(m.name) }}</span>
        <span class="model-name mono" :title="m.name">{{ m.name }}</span>
        <span class="model-size">{{ fmtSize(m.size) }}</span>
        <button class="small" :data-add-model="m.name" @click="addRef(m)">+ 引用</button>
      </div>
      <div v-if="!state.models.length" class="model-empty">
        暂无模型，上传 .glb/.gltf/.obj/.stl/.fbx（≤20MB）或 .ply/.pcd/.las 点云（≤50MB）
      </div>
    </div>
    <div class="model-hint">
      网格：GLB/glTF、OBJ、STL、FBX（建议按米导出，unitScale 可换算；CAD 用 tools/convert-cad.mjs 离线转 GLB）；
      点云：PLY/PCD/LAS 按 maxPoints 自动抽样渲染（≤50MB）。引用后可在节点面板调整位置/缩放/材质。
    </div>
  </div>
</template>
