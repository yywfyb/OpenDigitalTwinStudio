<script setup>
import { ref } from 'vue';
import { prettyJson, applyJsonText, setMessage } from '../editor/store.js';

const text = ref(prettyJson());

function refresh() {
  text.value = prettyJson();
  setMessage('已从当前场景刷新 JSON 文本', 'info', 2000);
}

async function apply() {
  await applyJsonText(text.value);
  text.value = prettyJson();
}

async function copy() {
  try {
    await navigator.clipboard.writeText(text.value);
    setMessage('JSON 已复制到剪贴板', 'info', 2000);
  } catch (e) {
    setMessage('复制失败：' + e.message, 'error', 3000);
  }
}
</script>

<template>
  <div class="form-stack json-panel">
    <div class="section-title">
      scene.json
      <span class="title-actions">
        <button class="small" @click="refresh">刷新</button>
        <button class="small" @click="copy">复制</button>
        <button class="small primary" @click="apply">应用文本</button>
      </span>
    </div>
    <textarea v-model="text" class="json-text mono" spellcheck="false"></textarea>
    <div class="hint">直接编辑 JSON 后“应用文本”；会重新做 schema 校验并重建视口。</div>
  </div>
</template>
