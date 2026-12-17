<script setup>
// 全局 Monaco 脚本编辑器 + 调试面板（P2.5-M1：场景事件 / 2D 组件事件共用）。
import { nextTick, reactive, ref, watch } from 'vue';
import { state } from '../editor/store.js';
import {
  scriptEditorState,
  getScriptEditorApply,
  resetScriptEditor,
} from '../editor/scriptEditor.js';
import { ScriptSandbox } from '@viewer/src/runtime/scriptSandbox.js';
import { openAssistant, setScriptContext, markScriptEditor } from '../editor/aiStore.js';

const editorHost = ref(null);
const dbg = reactive({
  type: 'manual',
  entity: 'Motor-01',
  key: 'rpm',
  value: '1600',
  node: 'motor01',
  snapshot: '{"Motor-01":{"rpm":1600,"temperature":72,"alarm":false},"Tank-01":{"level":58.7}}',
  running: false,
  lines: [],
});
let editorInst = null;
const sandbox = new ScriptSandbox();

function parseValue(raw) {
  if (raw === '') return undefined;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  const n = Number(raw);
  return Number.isFinite(n) ? n : raw;
}

async function prepareEditor() {
  if (!editorHost.value || !scriptEditorState.open) return;
  const code = scriptEditorState.code;
  dbg.running = false;
  dbg.lines = [];
  markScriptEditor(true);
  const { createScriptEditor } = await import('../editor/monaco.js');
  if (!scriptEditorState.open || !editorHost.value) return;
  if (editorInst) editorInst.dispose();
  editorInst = createScriptEditor(editorHost.value, code);

  function getSelectionText() {
    if (!editorInst) return '';
    const model = editorInst.getModel();
    const selection = editorInst.getSelection();
    return model && selection ? model.getValueInRange(selection) : '';
  }
  function replaceSelectionOrAppend(text) {
    if (!editorInst) return false;
    const model = editorInst.getModel();
    const selection = editorInst.getSelection();
    if (!model || !selection) return false;
    editorInst.pushUndoStop();
    editorInst.executeEdits('ai-assistant', [{ range: selection, text: String(text ?? ''), forceMoveMarkers: true }]);
    editorInst.pushUndoStop();
    editorInst.focus();
    return true;
  }
  function replaceAll(text) {
    if (!editorInst) return false;
    editorInst.setValue(String(text ?? ''));
    const model = editorInst.getModel();
    if (model) {
      const line = model.getLineCount();
      editorInst.setPosition({ lineNumber: line, column: model.getLineMaxColumn(line) });
    }
    editorInst.focus();
    return true;
  }

  window.__DT_SCRIPT_EDITOR__ = {
    isOpen: () => scriptEditorState.open,
    getValue: () => (editorInst ? editorInst.getValue() : ''),
    getSelectionText,
    replaceSelectionOrAppend,
    replaceAll,
    context: () => (scriptEditorState.aiContext
      ? { ...scriptEditorState.aiContext, title: scriptEditorState.title }
      : { title: scriptEditorState.title }),
    setValue: (v) => {
      if (!editorInst) return;
      editorInst.setValue(String(v ?? ''));
      const model = editorInst.getModel();
      if (model) {
        const line = model.getLineCount();
        editorInst.setPosition({ lineNumber: line, column: model.getLineMaxColumn(line) });
      }
    },
    focus: () => { if (editorInst) editorInst.focus(); },
    triggerSuggest: () => {
      if (!editorInst) return;
      editorInst.focus();
      editorInst.trigger('editor', 'editor.action.triggerSuggest', {});
    },
    run: () => runDebug(),
    logs: () => dbg.lines.slice(),
    apply: () => closeModal(true),
    close: () => closeModal(false),
  };
  document.body.dataset.scriptEditorReady = '1';
}

function closeModal(applyChanges) {
  if (applyChanges && editorInst) {
    const apply = getScriptEditorApply();
    if (apply) apply(editorInst.getValue());
  }
  resetScriptEditor();
  markScriptEditor(false);
  document.body.dataset.scriptEditorReady = '0';
  document.body.dataset.scriptEditorOpen = '0';
  if (editorInst) {
    editorInst.dispose();
    editorInst = null;
  }
  delete window.__DT_SCRIPT_EDITOR__;
}

function openAiForScript() {
  if (!editorInst) return;
  setScriptContext({
    ...(scriptEditorState.aiContext || {}),
    title: scriptEditorState.title,
    currentCode: editorInst.getValue(),
    selection: window.__DT_SCRIPT_EDITOR__?.getSelectionText?.() || '',
  });
  markScriptEditor(true);
  openAssistant('script');
}

async function runDebug() {
  if (!editorInst) return;
  dbg.running = true;
  dbg.lines = [];
  let entities = {};
  try {
    entities = JSON.parse(dbg.snapshot || '{}');
  } catch (e) {
    dbg.running = false;
    dbg.lines.push('错误 模拟快照 JSON 解析失败：' + e.message);
    return;
  }
  const value = parseValue(String(dbg.value ?? ''));
  const event = {
    type: dbg.type,
    entity: dbg.entity || null,
    key: dbg.key || null,
    value: value === undefined ? null : value,
    node: dbg.node || null,
    ts: Date.now(),
  };
  const nodes = (state.scene?.nodes || []).map((n) => ({
    id: n.id,
    kind: n.kind,
    entityRef: n.entityRef || null,
    visible: n.visible !== false,
  }));
  const res = await sandbox.run(editorInst.getValue(), {
    event, entities, nodes, selection: null, timeoutMs: 2000,
  });
  dbg.running = false;
  for (const l of res.logs) dbg.lines.push('log  ' + l);
  if (res.ok) {
    const act = res.actions.length
      ? res.actions.map((a) => a.type + (a.target ? '(' + a.target + ')' : '')).join(', ')
      : '（无）';
    dbg.lines.push(`完成 ${res.durationMs}ms · 动作 ${res.actions.length} 个：${act}`);
  } else {
    dbg.lines.push('错误 ' + (res.error || '未知错误') + (res.timedOut ? '（超时已强制终止 Worker）' : ''));
  }
}

watch(() => scriptEditorState.openSeq, async () => {
  if (!scriptEditorState.open) return;
  await nextTick();
  await prepareEditor();
}, { immediate: true });

watch(() => scriptEditorState.open, (v) => {
  document.body.dataset.scriptEditorOpen = v ? '1' : '0';
}, { immediate: true });
</script>

<template>
  <Teleport to="body">
    <div v-if="scriptEditorState.open" class="script-modal-mask" data-testid="script-modal">
      <div class="script-modal">
        <div class="script-modal-head">
          <strong>{{ scriptEditorState.title }}</strong>
          <span class="hint">JavaScript · 沙箱上下文 <span class="mono">ctx</span>（输入 ctx. 触发补全）</span>
          <button class="small accent" data-testid="script-ai" title="按事件上下文生成脚本" @click="openAiForScript">AI 生成…</button>
          <button class="icon" title="关闭" @click="closeModal(false)">×</button>
        </div>
        <div ref="editorHost" class="script-editor-host" data-testid="script-editor"></div>
        <div class="script-debug">
          <div class="script-debug-head">调试（手动触发，在 Worker 中执行，不影响场景）</div>
          <div class="debug-grid">
            <label>type
              <select v-model="dbg.type" data-testid="dbg-type">
                <option value="manual">manual</option>
                <option value="click">click</option>
                <option value="telemetry">telemetry</option>
              </select>
            </label>
            <label>entity <input v-model="dbg.entity" class="mono" data-testid="dbg-entity" /></label>
            <label>key <input v-model="dbg.key" class="mono" data-testid="dbg-key" /></label>
            <label>value <input v-model="dbg.value" class="mono" data-testid="dbg-value" /></label>
            <label>node <input v-model="dbg.node" class="mono" data-testid="dbg-node" /></label>
          </div>
          <label class="debug-snapshot">模拟遥测快照 JSON
            <textarea v-model="dbg.snapshot" rows="2" class="mono" data-testid="dbg-snapshot"></textarea>
          </label>
          <div class="debug-actions">
            <button class="small primary" data-testid="script-run" :disabled="dbg.running" @click="runDebug">
              {{ dbg.running ? '运行中…' : '▶ 手动运行' }}
            </button>
          </div>
          <div class="script-log" data-testid="script-log">
            <div v-for="(l, i) in dbg.lines" :key="i" class="script-log-line" :class="{ err: l.startsWith('错误') }">{{ l }}</div>
            <div v-if="!dbg.lines.length" class="script-log-empty">运行结果与 ctx.log 输出显示在这里</div>
          </div>
        </div>
        <div class="script-modal-foot">
          <button @click="closeModal(false)">取消</button>
          <button class="primary" data-testid="script-apply" @click="closeModal(true)">应用代码</button>
        </div>
      </div>
    </div>
  </Teleport>
</template>
