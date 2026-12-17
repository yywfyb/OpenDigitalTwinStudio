// 全局脚本编辑器弹窗状态（P2.5-M1 提取自 EventsPanel，供场景事件与 2D 组件事件复用）。
// 实际 Monaco 实例与调试面板在 ScriptEditorModal.vue；这里只保存打开请求与待应用的代码回调。
import { reactive } from 'vue';

export const scriptEditorState = reactive({
  open: false,
  title: '',
  aiContext: null,
  code: '',
  openSeq: 0,
});

let applyTarget = null;

export function openScriptEditor({ title = '脚本', code = '', apply = null, aiContext = null } = {}) {
  scriptEditorState.open = true;
  scriptEditorState.title = title;
  scriptEditorState.aiContext = aiContext;
  scriptEditorState.code = String(code || '');
  scriptEditorState.openSeq++;
  applyTarget = typeof apply === 'function' ? apply : null;
}

export function getScriptEditorApply() {
  return applyTarget;
}

export function resetScriptEditor() {
  scriptEditorState.open = false;
  scriptEditorState.title = '';
  scriptEditorState.aiContext = null;
  scriptEditorState.code = '';
  applyTarget = null;
}
