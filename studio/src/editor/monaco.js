// Monaco 装载（Studio 专用，仅在脚本编辑域按需使用，不进入 Runtime 产物）。
// - 只注册 JS 基础能力 + TS worker（提供 JS 补全/诊断）
// - 通过 extraLib 注入沙箱上下文 API 类型声明：输入 ctx. 即出现补全
import * as monaco from 'monaco-editor';
import TsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';
import JsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';

self.MonacoEnvironment = {
  getWorker(_workerId, label) {
    if (label === 'typescript' || label === 'javascript') {
      return new TsWorker();
    }
    if (label === 'json') {
      return new JsonWorker();
    }
    return new EditorWorker();
  },
};

// 沙箱注入的 ctx API 类型声明（与 viewer/src/runtime/scriptSandbox.js 保持同步）
export const SCRIPT_DTS = `
/** 触发事件信息（只读） */
interface DTScriptEvent {
  type: 'click' | 'telemetry' | 'manual';
  entity: string | null;
  key: string | null;
  value: number | string | boolean | null;
  node: string | null;
  ts: number;
  /** v1.5：由 2D 组件事件触发时的组件 id */
  component?: string | null;
  /** v1.5：组件事件触发方式（click / hover） */
  componentTrigger?: 'click' | 'hover' | null;
  /** v1.5：图表点击命中的绑定序号 */
  bindingIndex?: number | null;
}

/** 选中总线当前状态（只读；3D 节点 / 实体 / 孪生体） */
interface DTSelection {
  /** 3D 节点 id（实体点击时有值） */
  nodeId: string | null;
  /** 选中标识：实体名或 twin:<id> */
  entity: string | null;
  /** 用于取数的最新实体名（孪生体映射到 deviceName） */
  dataEntity: string | null;
  /** 孪生体 id（选中孪生体时有值） */
  twinId: string | null;
}

interface DTNodeInfo {
  id: string;
  kind: string;
  entityRef?: string | null;
  visible?: boolean;
}

/** 全部实体的最新遥测值（只读快照） */
type DTEntitySnapshot = Record<string, Record<string, number | string | boolean | null>>;

type DTNodePropertyPath =
  | 'visible'
  | 'position.x' | 'position.y' | 'position.z'
  | 'rotation.x' | 'rotation.y' | 'rotation.z'
  | 'scaling.x' | 'scaling.y' | 'scaling.z'
  | 'material.alpha' | 'material.baseColor' | 'material.emissiveColor';

/** 脚本沙箱上下文（Runtime 注入；Web Worker 内执行，无 DOM / 无网络，默认 2s 超时） */
interface DTScriptContext {
  /** 触发本次脚本的事件 */
  readonly event: DTScriptEvent;
  /** v1.5：执行瞬间的选中总线快照（只读；未选中为 null） */
  readonly selection: DTSelection | null;
  /** v1.5：读取当前选中（脚本动作执行前的快照） */
  getSelection(): DTSelection | null;
  /** v1.5：切换选中（节点 id / 实体名 / twin:<id>；受控动作，沙箱内不直接改场景） */
  setSelection(target: string): void;
  /** 全部实体遥测最新值的只读快照 */
  snapshot(): DTEntitySnapshot;
  /** 读取单个实体测点的最新值（entity 不区分大小写） */
  get(entity: string, key: string): number | string | boolean | null | undefined;
  /** 场景节点信息列表 */
  getNodes(): DTNodeInfo[];
  /** 写入运行日志（在 Studio 调试面板 / Runtime console 回显） */
  log(...args: any[]): void;
  /** 选中实体（实体名或节点 id，节点需有 entityRef） */
  select(target: string): void;
  /** 清除选中 */
  clearSelection(): void;
  /** 高亮节点/实体（默认颜色 #ffb454，默认 2000ms） */
  highlight(target: string, options?: { color?: string; ttlMs?: number }): void;
  /** 弹出提示（level: info / warning / error） */
  toast(message: string, level?: 'info' | 'warning' | 'error', ttlMs?: number): void;
  /** 运行时修改节点属性（白名单路径；不写回 scene.json） */
  setNodeProperty(target: string, path: DTNodePropertyPath, value: any): void;
  /** v1.7：播放动画时间线（animations[].id；restart=false 时从暂停处继续） */
  playAnimation(animation: string, options?: { restart?: boolean; weight?: number; speed?: number }): void;
  /** ②粒子增强：控制粒子特效（激活/禁用、一次性 burst、参数覆盖或映射） */
  effect(id: string, options?: {
    enabled?: boolean;
    burst?: number;
    intensity?: number;
    emitRate?: number;
    color?: string;
    colorEnd?: string;
    param?: 'intensity' | 'emitRate' | 'color';
    value?: number | string;
    min?: number;
    max?: number;
    outMin?: number;
    outMax?: number;
  }): void;
}

declare const ctx: DTScriptContext;
`;

let configured = false;

function ensureSetup() {
  if (configured) return;
  configured = true;
  // Monaco 已知良性噪音：关闭/切换编辑器瞬间中断进行中的补全请求，
  // 会在全局抛出未处理的 CancellationError（Canceled: Canceled），不影响功能，定向吞掉。
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    const msg = r && (r.message || String(r));
    if (r && (r.name === 'CancellationError' || (msg && String(msg).includes('Canceled')))) {
      e.preventDefault();
    }
  });
  const ts = monaco.languages.typescript;
  ts.javascriptDefaults.setCompilerOptions({
    target: ts.ScriptTarget.ES2020,
    allowJs: true,
    checkJs: false,
    noLib: false,
  });
  // 仅保留补全能力；关闭语法/语义/建议诊断标记：Monaco 的 TS worker 诊断在弹窗
  // 快速 dispose 时存在已知竞态（Could not find source file / CancellationError）。
  // 脚本语法由共享 checkScriptSyntax（保存校验 + 沙箱执行前）负责。
  ts.javascriptDefaults.setDiagnosticsOptions({
    noSemanticValidation: true,
    noSyntaxValidation: true,
    noSuggestionDiagnostics: true,
  });
  ts.javascriptDefaults.addExtraLib(SCRIPT_DTS, 'dt-script-api.d.ts');
}

let sharedModel = null;

export function createScriptEditor(container, value) {
  ensureSetup();
  const text = String(value ?? '');
  // 全局复用一个模型：弹窗反复打开/关闭时不 dispose 模型，
  // 规避 TS worker 对已销毁模型的诊断回调竞态（Could not find source file）。
  if (!sharedModel) {
    sharedModel = monaco.editor.createModel(text, 'javascript', monaco.Uri.parse('inmemory://dt-studio/script.js'));
  } else {
    sharedModel.setValue(text);
  }
  const editor = monaco.editor.create(container, {
    model: sharedModel,
    theme: 'vs-dark',
    fontSize: 13,
    lineHeight: 20,
    minimap: { enabled: false },
    automaticLayout: true,
    scrollBeyondLastLine: false,
    tabSize: 2,
    wordWrap: 'on',
    padding: { top: 8, bottom: 8 },
    renderLineHighlight: 'line',
    scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
  });
  const rawDispose = editor.dispose.bind(editor);
  editor.dispose = () => {
    editor.setModel(null);
    rawDispose();
  };
  return editor;
}

// ======== JSON 代码模式（材质 / 特效 / 后处理共用） ========
let jsonModel = null;

export function createJsonEditor(container, value) {
  ensureSetup();
  const text = String(value ?? '');
  if (!jsonModel) {
    jsonModel = monaco.editor.createModel(text, 'json', monaco.Uri.parse('inmemory://dt-studio/code.json'));
    monaco.languages.json.jsonDefaults.setDiagnosticsOptions({
      validate: true,
      allowComments: false,
      schemaValidation: 'error',
    });
  } else {
    jsonModel.setValue(text);
  }
  const editor = monaco.editor.create(container, {
    model: jsonModel,
    theme: 'vs-dark',
    fontSize: 13,
    lineHeight: 20,
    minimap: { enabled: false },
    automaticLayout: true,
    scrollBeyondLastLine: false,
    tabSize: 2,
    wordWrap: 'on',
    padding: { top: 8, bottom: 8 },
    renderLineHighlight: 'line',
    scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
  });
  const rawDispose = editor.dispose.bind(editor);
  editor.dispose = () => {
    editor.setModel(null);
    rawDispose();
  };
  return editor;
}

export { monaco };
