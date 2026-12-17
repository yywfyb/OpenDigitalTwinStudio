<script setup>
// 代码模式：Monaco 编辑材质 / 特效 / 后处理 JSON，应用前做 schema + 语义校验。
import { nextTick, ref, watch } from 'vue';
import { jsonCodeState, closeJsonCode } from '../editor/jsonCodeStore.js';

const editorHost = ref(null);
const status = ref('');
const errorList = ref([]);
const applying = ref(false);
let editorInst = null;

async function prepare() {
  if (!jsonCodeState.open || !editorHost.value) return;
  status.value = '';
  errorList.value = [];
  const { createJsonEditor } = await import('../editor/monaco.js');
  if (!jsonCodeState.open || !editorHost.value) return;
  if (editorInst) editorInst.dispose();
  editorInst = createJsonEditor(editorHost.value, jsonCodeState.value);
  window.__DT_JSON_EDITOR__ = {
    isOpen: () => jsonCodeState.open,
    getValue: () => (editorInst ? editorInst.getValue() : ''),
    setValue: (v) => {
      if (!editorInst) return;
      editorInst.setValue(String(v ?? ''));
    },
    apply: () => applyJson(),
    close: () => close(),
    errors: () => errorList.value.slice(),
  };
  document.body.dataset.jsonCodeReady = '1';
}

function close() {
  closeJsonCode();
  document.body.dataset.jsonCodeReady = '0';
  delete window.__DT_JSON_EDITOR__;
  if (editorInst) {
    editorInst.dispose();
    editorInst = null;
  }
}

async function applyJson() {
  if (!editorInst || applying.value) return;
  const text = editorInst.getValue();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    status.value = 'JSON 解析失败：' + e.message;
    errorList.value = [{ path: '/', message: e.message }];
    return;
  }
  applying.value = true;
  status.value = '校验中…';
  errorList.value = [];
  try {
    const fn = jsonCodeState.apply;
    const res = fn ? await fn(text, parsed) : { ok: true };
    const ok = res !== false && (!res || res.ok !== false);
    if (ok) {
      close();
      return;
    }
    status.value = '校验未通过，修改后可再次应用';
    errorList.value = (res && res.errors) || [{ path: '/', message: '应用被拒绝' }];
  } catch (e) {
    status.value = '应用失败：' + e.message;
    errorList.value = [{ path: '/', message: e.message }];
  } finally {
    applying.value = false;
  }
}

watch(() => jsonCodeState.openSeq, async () => {
  if (!jsonCodeState.open) return;
  await nextTick();
  await prepare();
}, { immediate: true });

watch(() => jsonCodeState.open, (v) => {
  document.body.dataset.jsonCodeOpen = v ? '1' : '0';
  if (!v) {
    document.body.dataset.jsonCodeReady = '0';
  }
}, { immediate: true });
</script>

<template>
  <Teleport to="body">
    <div v-if="jsonCodeState.open" class="script-modal-mask" data-testid="json-code-modal">
      <div class="script-modal" style="height:min(660px,90vh)">
        <div class="script-modal-head">
          <strong>{{ jsonCodeState.title }}</strong>
          <span class="hint">{{ jsonCodeState.description }}</span>
          <button class="icon" title="关闭" @click="close">×</button>
        </div>
        <div ref="editorHost" class="script-editor-host" style="flex:1" data-testid="json-code-editor"></div>
        <div class="code-status" data-testid="json-code-status" :class="{ bad: errorList.length }">
          <span v-if="status">{{ status }}</span>
          <span v-else class="hint">修改后点「校验并应用」；非法 JSON、schema 不符或悬空引用会被拒绝。</span>
          <div v-for="(e, i) in errorList" :key="i" class="code-error mono">{{ e.path }} · {{ e.message }}</div>
        </div>
        <div class="script-modal-foot">
          <button @click="close">取消</button>
          <button class="primary" data-testid="json-code-apply" :disabled="applying" @click="applyJson">
            {{ applying ? '校验中…' : '校验并应用' }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>
