<script setup>
// 2D 资源库（P2.6-M1）：基础组件 / 图表预设 / 工业图标 / 背景装饰 / 我的上传。
// 拖拽写入 application/x-dt-asset，统一由 addAssetComponent 创建组件；
// 上传图片经 /api/assets 持久化，刷新后仍在「我的上传」。
import { computed, onMounted, ref } from 'vue';
import { state, addAssetComponent, setMessage } from '../editor/store.js';
import {
  ASSET_CATEGORIES,
  allAssets,
  filterAssets,
} from '../editor/assetCatalog.js';
import {
  assetState,
  ensureAssetsLoaded,
  uploadAsset,
  deleteAsset,
} from '../editor/assetStore.js';

const category = ref('all');
const query = ref('');
const fileInput = ref(null);
const dragId = ref('');

const assets = computed(() => allAssets(assetState.uploads));
const visible = computed(() => filterAssets(assets.value, category.value, query.value));
const counts = computed(() => {
  const map = { all: assets.value.length };
  for (const c of ASSET_CATEGORIES) {
    if (c.id !== 'all') map[c.id] = assets.value.filter((a) => a.category === c.id).length;
  }
  return map;
});

function glyph(asset) {
  if (asset.category === 'base') {
    return { 'echarts.line': '折', 'echarts.bar': '柱', 'echarts.gauge': '仪', text: 'T', image: '图', progress: '%', metric: '#' }[asset.type] || '组';
  }
  if (asset.category === 'chart') {
    return asset.type === 'echarts.bar' ? '柱' : asset.type === 'echarts.gauge' ? '仪' : '折';
  }
  return '图';
}

function categoryLabel(asset) {
  return ASSET_CATEGORIES.find((c) => c.id === asset.category)?.label || asset.category;
}

function onDragStart(e, asset) {
  dragId.value = asset.id;
  e.dataTransfer.effectAllowed = 'copy';
  e.dataTransfer.setData('application/x-dt-asset', asset.id);
  if (asset.type) e.dataTransfer.setData('application/x-dt-component', asset.type);
  // 图片资源可拖进 Inspector 的材质纹理槽
  if (asset.kind === 'image' && asset.src) e.dataTransfer.setData('application/x-dt-texture', asset.src);
  e.dataTransfer.setData('text/plain', asset.name || asset.id);
}

function onDragEnd() {
  dragId.value = '';
}

function addToCenter(asset) {
  const canvas = state.scene?.ui?.canvas || { width: 1920, height: 1080 };
  const comp = addAssetComponent(asset, { x: (canvas.width || 1920) / 2, y: (canvas.height || 1080) / 2 });
  if (comp) setMessage(`已添加「${asset.name}」到画布中心（${comp.type}）`, 'info', 2500);
}

async function onUpload(e) {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  const asset = await uploadAsset(file);
  if (asset) {
    category.value = 'upload';
    setMessage(`已上传「${asset.name}」（${asset.format.toUpperCase()}，${(asset.size / 1024).toFixed(1)} KB）`, 'info', 3500);
  } else if (assetState.error) {
    setMessage(assetState.error, 'error', 5000);
  }
}

async function onDelete(asset) {
  if (!asset || asset.builtin) return;
  if (!window.confirm(`删除上传资源「${asset.name}」？磁盘文件与 manifest 会一并清理。`)) return;
  const ok = await deleteAsset(asset);
  if (ok) setMessage(`已删除「${asset.name}」`, 'info', 3000);
  else if (assetState.error) setMessage(assetState.error, 'error', 5000);
}

onMounted(() => {
  ensureAssetsLoaded();
});
</script>

<template>
  <div class="asset-library">
    <div class="asset-search">
      <input v-model="query" placeholder="搜索组件 / 图表 / 图标 / 上传" data-testid="asset-search" />
      <button
        class="small ghost"
        title="上传 PNG / JPG / WebP / SVG（≤5MB）"
        data-testid="asset-upload-btn"
        :disabled="assetState.uploading"
        @click="fileInput?.click()"
      >
        {{ assetState.uploading ? '上传中…' : '上传' }}
      </button>
      <input ref="fileInput" type="file" accept=".png,.jpg,.jpeg,.webp,.svg,image/*" hidden data-testid="asset-upload-input" @change="onUpload" />
    </div>

    <div class="asset-cats">
      <button
        v-for="c in ASSET_CATEGORIES"
        :key="c.id"
        class="asset-cat"
        :class="{ active: category === c.id }"
        :data-asset-category="c.id"
        @click="category = c.id"
      >
        {{ c.label }}<span class="asset-cat-count">{{ counts[c.id] || 0 }}</span>
      </button>
    </div>

    <div v-if="assetState.error" class="asset-error">{{ assetState.error }}</div>

    <div class="asset-grid">
      <div
        v-for="asset in visible"
        :key="asset.id"
        class="asset-card"
        :class="{ dragover: dragId === asset.id }"
        :data-asset-id="asset.id"
        :data-asset-kind="asset.kind"
        :data-type="asset.type"
        draggable="true"
        :title="`${asset.name}\n${asset.subtitle || ''}\n拖入画布或点击添加到中心`"
        @dragstart="onDragStart($event, asset)"
        @dragend="onDragEnd"
        @click="addToCenter(asset)"
      >
        <div class="asset-thumb">
          <img v-if="asset.kind === 'image'" :src="asset.thumbnail" :alt="asset.name" draggable="false" loading="lazy" />
          <template v-else>
            <span class="asset-glyph">{{ glyph(asset) }}</span>
            <span v-if="asset.category === 'chart'" class="asset-chart-bars"><i></i><i></i><i></i></span>
          </template>
        </div>
        <div class="asset-name">{{ asset.name }}</div>
        <div class="asset-meta">
          <span>{{ categoryLabel(asset) }}</span>
          <span v-if="asset.category === 'base' || asset.category === 'chart'" class="mono">{{ asset.type }}</span>
          <span v-else-if="asset.kind === 'image'" class="mono">{{ asset.w }}×{{ asset.h }}</span>
        </div>
        <button
          v-if="!asset.builtin"
          class="asset-del"
          title="删除上传资源"
          data-testid="asset-delete"
          @click.stop="onDelete(asset)"
        >×</button>
      </div>
    </div>

    <div v-if="!visible.length" class="asset-empty">
      <template v-if="category === 'upload'">
        还没有上传资源。点击「上传」选择 PNG / JPG / WebP / SVG（单文件 ≤5MB）。
      </template>
      <template v-else>没有匹配的资源，试试其他关键词。</template>
    </div>
    <div v-else-if="category === 'upload'" class="asset-hint">
      上传资源存于 viewer/public/assets/library/uploads，元数据 data/library/manifest.json；内置资源只读。
    </div>
  </div>
</template>

<style scoped>
.asset-library {
  display: flex;
  flex-direction: column;
  min-height: 0;
  flex: 1;
  padding: 9px 10px 18px;
  gap: 8px;
}
.asset-search { display: flex; gap: 6px; }
.asset-search input { flex: 1; min-width: 0; }
.asset-cats { display: flex; flex-wrap: wrap; gap: 5px; }
.asset-cat {
  font-size: 11px;
  padding: 3px 8px;
  border-radius: 999px;
  border: 1px solid var(--line);
  background: #0c1420;
  color: var(--muted);
}
.asset-cat:hover { background: #142033; color: var(--text); }
.asset-cat.active { background: #173a52; border-color: #2f6f96; color: #c9f2ff; }
.asset-cat-count { margin-left: 4px; opacity: .65; font-family: var(--mono); font-size: 10px; }
.asset-error {
  color: #ffb3b3;
  background: #2a1115;
  border: 1px solid #702f35;
  border-radius: 6px;
  padding: 5px 8px;
  font-size: 11px;
}
.asset-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 7px;
  overflow: auto;
  min-height: 0;
  align-content: start;
}
.asset-card {
  position: relative;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: #0c1420;
  padding: 6px;
  cursor: grab;
  transition: border-color .12s, background .12s, transform .12s;
  min-width: 0;
}
.asset-card:hover { background: #101a2a; border-color: #2f8cff; }
.asset-card.dragover { transform: scale(.98); border-color: var(--accent); }
.asset-card:active { cursor: grabbing; }
.asset-thumb {
  height: 54px;
  border-radius: 6px;
  background: radial-gradient(circle at 30% 20%, #12314a, #0a111c 70%);
  border: 1px solid rgba(88,166,255,.14);
  display: grid;
  place-items: center;
  position: relative;
  overflow: hidden;
}
.asset-thumb img { max-width: 100%; max-height: 100%; object-fit: contain; pointer-events: none; }
.asset-glyph {
  font-size: 24px;
  font-weight: 600;
  color: #9fe8ff;
  font-family: var(--mono);
  text-shadow: 0 0 18px rgba(79,209,255,.45);
}
.asset-chart-bars {
  position: absolute;
  right: 7px; bottom: 7px;
  display: flex; align-items: flex-end; gap: 2px;
  height: 16px;
}
.asset-chart-bars i { width: 3px; background: #ffb454; border-radius: 1px; }
.asset-chart-bars i:nth-child(1) { height: 7px; }
.asset-chart-bars i:nth-child(2) { height: 12px; }
.asset-chart-bars i:nth-child(3) { height: 16px; }
.asset-name {
  font-size: 11.5px;
  color: var(--text);
  margin-top: 5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.asset-meta {
  display: flex;
  justify-content: space-between;
  gap: 4px;
  color: var(--dim);
  font-size: 10px;
  margin-top: 2px;
  overflow: hidden;
}
.asset-meta .mono { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.asset-del {
  position: absolute;
  top: 3px; right: 3px;
  width: 18px; height: 18px;
  padding: 0;
  border-radius: 50%;
  font-size: 12px;
  line-height: 1;
  background: rgba(10,16,26,.9);
  color: #ffb3b3;
  border: 1px solid #702f35;
  opacity: 0;
}
.asset-card:hover .asset-del { opacity: 1; }
.asset-empty {
  color: var(--dim);
  font-size: 12px;
  line-height: 1.6;
  padding: 18px 6px;
  text-align: center;
}
.asset-hint { color: var(--dim); font-size: 10.5px; line-height: 1.5; }
</style>
