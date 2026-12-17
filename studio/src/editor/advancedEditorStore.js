// 高级编辑器（Inspector / NME / NPE）弹窗状态。
// 只保存“打开什么”，具体加载/保存交由 AdvancedEditorModal + babylonEditors 适配层。
import { reactive } from 'vue';

export const advancedEditorState = reactive({
  open: false,
  openSeq: 0,
  mode: 'inspector', // inspector | nme | npe
  title: '',
  materialId: null,
  effectId: null,
  ready: false,
  status: '',
});

export function openAdvancedEditor(payload) {
  Object.assign(advancedEditorState, {
    open: true,
    openSeq: advancedEditorState.openSeq + 1,
    mode: payload.mode || 'inspector',
    title: payload.title || '高级编辑器',
    materialId: payload.materialId || null,
    effectId: payload.effectId || null,
    ready: false,
    status: '',
  });
}

export function closeAdvancedEditor() {
  advancedEditorState.open = false;
  advancedEditorState.ready = false;
}

export function setAdvancedEditorStatus(text) {
  advancedEditorState.status = text || '';
}
