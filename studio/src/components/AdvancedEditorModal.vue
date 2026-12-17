<script setup>
// 高级编辑器弹窗：Inspector / NME / NPE 共用外壳（Babylon 编辑器包懒加载）。
import { nextTick, onBeforeUnmount, ref, watch } from 'vue';
import {
  advancedEditorState,
  closeAdvancedEditor,
  setAdvancedEditorStatus,
} from '../editor/advancedEditorStore.js';
import {
  state,
  getEditor,
  findMaterial,
  applyNodeMaterialFromEditor,
  applyEffectFromEditor,
  setMessage,
} from '../editor/store.js';
import {
  openInspector,
  openNodeMaterialEditor,
  openNodeParticleEditor,
} from '../editor/babylonEditors.js';

const host = ref(null);
let handle = null;
let disposedForSeq = -1;

function findEffect(id) {
  return (state.scene?.effects || []).find((f) => f.id === id) || null;
}

async function teardown() {
  if (handle) {
    try { await handle.dispose?.(); } catch { /* 已释放 */ }
    handle = null;
  }
  if (host.value) host.value.replaceChildren();
  delete window.__DT_ADV_EDITOR__;
  document.body.dataset.advEditorReady = '0';
  advancedEditorState.ready = false;
}

function applyCurrent() {
  const mode = advancedEditorState.mode;
  if (mode === 'inspector') return true;
  if (!handle?.serialize) return false;
  const data = handle.serialize();
  const ok = mode === 'nme'
    ? applyNodeMaterialFromEditor(advancedEditorState.materialId, data)
    : applyEffectFromEditor(advancedEditorState.effectId, data);
  if (ok) {
    setAdvancedEditorStatus('已把编辑器当前内容写入场景（记得保存 scene.json）');
    setMessage('已应用到场景，点顶部「保存」落盘', 'info', 3000);
  }
  return ok;
}

async function hydrate(seq) {
  if (!advancedEditorState.open || !host.value) return;
  await teardown();
  if (seq !== advancedEditorState.openSeq || !advancedEditorState.open) return;
  const editor = getEditor();
  if (!editor?.scene) {
    setAdvancedEditorStatus('3D 编辑视口尚未就绪');
    return;
  }
  const mode = advancedEditorState.mode;
  document.body.dataset.advEditorMode = mode;
  document.body.dataset.advEditorReady = '0';
  try {
    if (mode === 'inspector') {
      handle = await openInspector(editor.scene, host.value);
      setAdvancedEditorStatus('Inspector 的修改直接作用于当前 Babylon 场景；要持久化请用 NME / 低代码参数并保存 scene.json。');
    } else if (mode === 'nme') {
      const mat = findMaterial(advancedEditorState.materialId);
      if (!mat) throw new Error('材质不存在：' + advancedEditorState.materialId);
      handle = await openNodeMaterialEditor({
        scene: editor.scene,
        nodeMaterial: mat.nodeMaterial || null,
        hostElement: host.value,
        onSave: async (data) => {
          if (applyNodeMaterialFromEditor(mat.id, data)) {
            setAdvancedEditorStatus('已通过 NME「保存到场景」写入 NodeMaterial');
            setMessage(`NME 已保存材质「${mat.name}」`, 'info', 3000);
          }
        },
        onError: (msg) => setAdvancedEditorStatus(msg),
      });
      setAdvancedEditorStatus('在 NME 中编辑，右上「保存到场景」或底部「应用当前图」写回场景。');
    } else if (mode === 'npe') {
      const fx = findEffect(advancedEditorState.effectId);
      if (!fx) throw new Error('特效不存在：' + advancedEditorState.effectId);
      handle = await openNodeParticleEditor({
        scene: editor.scene,
        nodeParticleSystemSet: fx.nodeParticleSystemSet || null,
        hostElement: host.value,
        onSave: async (data) => {
          if (applyEffectFromEditor(fx.id, data)) {
            setAdvancedEditorStatus('已通过 NPE「保存到场景」写入 NodeParticleSystemSet');
            setMessage('NPE 已保存自定义粒子', 'info', 3000);
          }
        },
        onError: (msg) => setAdvancedEditorStatus(msg),
      });
      setAdvancedEditorStatus('在 NPE 中编辑，右上「保存到场景」或底部「应用当前图」写回场景。');
    }
    advancedEditorState.ready = true;
    document.body.dataset.advEditorReady = '1';
    window.__DT_ADV_EDITOR__ = {
      isOpen: () => advancedEditorState.open,
      mode: () => advancedEditorState.mode,
      serialize: () => (handle?.serialize ? handle.serialize() : ''),
      apply: () => applyCurrent(),
      close: () => close(),
      status: () => advancedEditorState.status,
    };
  } catch (e) {
    setAdvancedEditorStatus('编辑器加载失败：' + (e && e.message ? e.message : e));
  }
}

async function close() {
  await teardown();
  closeAdvancedEditor();
}

async function applyAndClose() {
  if (applyCurrent()) await close();
}

watch(() => advancedEditorState.openSeq, async (seq) => {
  if (!advancedEditorState.open || seq === disposedForSeq) return;
  disposedForSeq = seq;
  await nextTick();
  await hydrate(seq);
}, { immediate: true });

watch(() => advancedEditorState.open, (v) => {
  document.body.dataset.advEditorOpen = v ? '1' : '0';
}, { immediate: true });

onBeforeUnmount(() => { teardown(); });
</script>

<template>
  <Teleport to="body">
    <div v-if="advancedEditorState.open" class="script-modal-mask adv-mask" data-testid="adv-editor-modal">
      <div class="script-modal adv-modal" :class="`adv-${advancedEditorState.mode}`">
        <div class="script-modal-head">
          <strong>{{ advancedEditorState.title }}</strong>
          <span class="hint mono" data-testid="adv-editor-status">{{ advancedEditorState.status }}</span>
          <button class="icon" title="关闭" @click="close">×</button>
        </div>
        <div ref="host" class="adv-editor-host" data-testid="adv-editor-host"></div>
        <div class="script-modal-foot">
          <button @click="close">关闭</button>
          <button
            v-if="advancedEditorState.mode !== 'inspector'"
            class="primary"
            data-testid="adv-apply"
            :disabled="!advancedEditorState.ready"
            @click="applyCurrent"
          >应用当前图</button>
          <button
            v-if="advancedEditorState.mode !== 'inspector'"
            class="accent"
            data-testid="adv-apply-close"
            :disabled="!advancedEditorState.ready"
            @click="applyAndClose"
          >应用并关闭</button>
        </div>
      </div>
    </div>
  </Teleport>
</template>
