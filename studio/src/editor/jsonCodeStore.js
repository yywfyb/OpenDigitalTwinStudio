// JSON 代码模式全局弹窗状态（材质 / 特效 / 后处理共用）
import { reactive } from 'vue';

export const jsonCodeState = reactive({
  open: false,
  openSeq: 0,
  title: '',
  description: '',
  value: '',
  apply: null, // async (text) => ({ ok: boolean, errors?: [{path,message}] } | boolean)
});

export function openJsonCode({ title, description = '', value, apply }) {
  jsonCodeState.title = title || 'JSON';
  jsonCodeState.description = description;
  jsonCodeState.value = String(value ?? '');
  jsonCodeState.apply = apply || null;
  jsonCodeState.open = true;
  jsonCodeState.openSeq += 1;
}

export function closeJsonCode() {
  jsonCodeState.open = false;
}
