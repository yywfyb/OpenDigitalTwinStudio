// P3-AI 前端状态：统一侧栏助手、四项能力调用、配置读写、候选应用、脚本插入、诊断采集。
// 所有 AI 请求只发往 Studio 本地 /api/ai/*；API Key 仅通过配置保存接口提交给本机服务端，不进入生成请求。
import { computed, markRaw, reactive } from 'vue';
import {
  state,
  snapshot,
  applyScene,
  setViewMode,
  setMessage,
} from './store.js';
import { checkScriptSyntax } from '@viewer/src/runtime/scriptSandbox.js';
import { diffJson, diffSummary } from './aiDiff.js';

export const AI_MODES = [
  { id: 'scene', label: '场景', hint: '自然语言修改 3D 场景，返回 patch/场景候选' },
  { id: 'screen', label: '大屏', hint: '生成 1920×1080 的 ui.canvas 与组件布局' },
  { id: 'script', label: '脚本', hint: '按事件上下文与 ctx API 生成 JavaScript' },
  { id: 'diagnose', label: '诊断', hint: '解释控制台/校验/脚本日志中的问题' },
  { id: 'settings', label: '设置', hint: 'OpenAI 兼容服务配置（Key 仅保存在本机）' },
];

const MODE_PLACEHOLDERS = {
  scene: '例：给工厂加一台冷却塔，放到储罐左侧，并用管道连接到 Tank-01。',
  screen: '例：生成冷却系统监控大屏：顶部标题，左侧转速/液位指标，中间趋势图，右侧温度仪表。',
  script: '例：点击电机时高亮电机；若转速超过 1200，则弹出警告提示。',
  diagnose: '可补充说明：例如「刚才打开 2D 大屏后出现错误」。也可留空直接分析。',
};

export const aiState = reactive({
  open: false,
  mode: 'scene',
  instruction: { scene: '', screen: '', script: '', diagnose: '' },
  busy: false,
  error: '',
  notice: '',
  needConfig: false,
  configLoaded: false,
  configLoading: false,
  configSaving: false,
  configError: '',
  config: null,
  form: {
    enabled: true,
    baseUrl: '',
    model: 'deepseek-chat',
    temperature: 0.2,
    maxTokens: 4096,
    apiKey: '',
    clearApiKey: false,
  },
  scriptContext: null,
  editorOpen: false,
  before: null,
  result: null,
  diff: null,
  applied: false,
  consoleErrorCount: 0,
});

export const aiConfigured = computed(() => !!aiState.config?.configured);
export const aiDiffLabel = computed(() => diffSummary(aiState.diff));
export const aiPlaceholder = computed(() => MODE_PLACEHOLDERS[aiState.mode] || '');
export const aiConfigGuide = computed(() => {
  if (aiState.configLoading) return '正在读取 AI 配置…';
  if (!aiState.config) return '无法读取 AI 配置：请检查 Studio 服务端是否正常。';
  if (!aiState.config.enabled) return 'AI 辅助已停用：在「设置」中启用后即可使用。';
  return '尚未配置 AI 服务：请打开「设置」，填写 baseURL / apiKey / model。也可以使用环境变量 DT_AI_BASE_URL、DT_AI_API_KEY、DT_AI_MODEL 覆盖。';
});

const consoleErrors = [];
let collectorInstalled = false;
let lastConsoleAt = 0;
let lastConsoleText = '';

function formatConsoleArg(value) {
  if (value instanceof Error) {
    const firstStack = String(value.stack || '').split('\n')[1] || '';
    return `${value.name}: ${value.message}${firstStack ? ` (${firstStack.trim()})` : ''}`;
  }
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function pushConsoleError(text, source = 'console') {
  const message = String(text || '').slice(0, 1200).trim();
  if (!message) return;
  const now = Date.now();
  if (message === lastConsoleText && now - lastConsoleAt < 2000) return;
  lastConsoleText = message;
  lastConsoleAt = now;
  consoleErrors.push({ ts: now, source, message });
  while (consoleErrors.length > 30) consoleErrors.shift();
  aiState.consoleErrorCount = consoleErrors.length;
}

export function installDiagnosticsCollector() {
  if (collectorInstalled || typeof window === 'undefined') return;
  collectorInstalled = true;
  const originalError = console.error.bind(console);
  console.error = (...args) => {
    try {
      pushConsoleError(args.map(formatConsoleArg).join(' '), 'console.error');
    } catch {
      // 忽略采集异常，绝不递归 console.error
    }
    return originalError(...args);
  };
  window.addEventListener('error', (event) => {
    const target = event?.error;
    const text = target ? formatConsoleArg(target) : `${event?.message || '脚本错误'} @ ${event?.filename || ''}:${event?.lineno || ''}`;
    pushConsoleError(text, 'window.error');
  });
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event?.reason;
    pushConsoleError(reason ? formatConsoleArg(reason) : 'Unhandled promise rejection', 'unhandledrejection');
  });
}

installDiagnosticsCollector();

export function clearConsoleDiagnostics() {
  consoleErrors.length = 0;
  aiState.consoleErrorCount = 0;
  aiState.notice = '已清空本次捕获的控制台错误';
}

export function setAiMode(mode) {
  if (!AI_MODES.some((m) => m.id === mode)) return;
  aiState.mode = mode;
  aiState.error = '';
  aiState.notice = '';
  aiState.needConfig = false;
  if (mode === 'settings' && !aiState.configLoaded) loadAiConfig();
}

export function openAssistant(mode = 'scene') {
  aiState.open = true;
  setAiMode(mode);
  if (!aiState.configLoaded) loadAiConfig();
}

export function closeAssistant() {
  aiState.open = false;
}

function editorApi() {
  return typeof window !== 'undefined' ? window.__DT_SCRIPT_EDITOR__ : null;
}

export function setScriptContext(context) {
  aiState.scriptContext = context ? { ...context } : null;
  syncScriptContextFromEditor();
}

export function markScriptEditor(open) {
  aiState.editorOpen = !!open;
}

export function syncScriptContextFromEditor() {
  const editor = editorApi();
  if (!editor?.isOpen?.()) return;
  const ctx = aiState.scriptContext || {};
  try {
    ctx.currentCode = editor.getValue?.() || '';
    ctx.selection = editor.getSelectionText?.() || '';
  } catch {
    // 编辑器可能正在销毁
  }
  aiState.scriptContext = ctx;
}

export function scriptEditorOpen() {
  try {
    return !!editorApi()?.isOpen?.();
  } catch {
    return false;
  }
}

async function requestJson(path, options = {}) {
  let response;
  try {
    response = await fetch(path, { cache: 'no-store', ...options });
  } catch (e) {
    throw Object.assign(new Error('无法连接 Studio 服务端：' + e.message), { code: 'NETWORK' });
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    // 保留 data=null
  }
  if (!response.ok || data?.ok === false) {
    const error = new Error(data?.error || `请求失败（HTTP ${response.status}）`);
    error.code = data?.code || `HTTP_${response.status}`;
    error.status = response.status;
    throw error;
  }
  return data;
}

let configLoadPromise = null;

export function loadAiConfig() {
  if (configLoadPromise) return configLoadPromise;
  aiState.configLoading = true;
  aiState.configError = '';
  configLoadPromise = (async () => {
    try {
      const data = await requestJson('/api/ai/config');
      aiState.config = data.config;
      aiState.configLoaded = true;
      aiState.form.enabled = data.config.enabled !== false;
      aiState.form.baseUrl = data.config.baseUrl || '';
      aiState.form.model = data.config.model || 'deepseek-chat';
      aiState.form.temperature = data.config.temperature ?? 0.2;
      aiState.form.maxTokens = data.config.maxTokens ?? 4096;
      aiState.form.apiKey = '';
      aiState.form.clearApiKey = false;
      if (!data.config.configured && aiState.mode !== 'settings') aiState.needConfig = true;
      return data.config;
    } catch (e) {
      aiState.configError = e.message;
      return null;
    } finally {
      aiState.configLoading = false;
      configLoadPromise = null;
    }
  })();
  return configLoadPromise;
}

export async function saveAiConfig() {
  if (aiState.configSaving) return false;
  aiState.configSaving = true;
  aiState.configError = '';
  aiState.notice = '';
  try {
    const body = {
      enabled: !!aiState.form.enabled,
      baseUrl: String(aiState.form.baseUrl || '').trim(),
      model: String(aiState.form.model || '').trim(),
      temperature: Number(aiState.form.temperature),
      maxTokens: Number(aiState.form.maxTokens),
      clearApiKey: !!aiState.form.clearApiKey,
    };
    const key = String(aiState.form.apiKey || '').trim();
    if (key && !body.clearApiKey) body.apiKey = key;
    const data = await requestJson('/api/ai/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    aiState.config = data.config;
    aiState.configLoaded = true;
    aiState.form.apiKey = '';
    aiState.form.clearApiKey = false;
    aiState.needConfig = !data.config.configured;
    aiState.notice = data.config.configured
      ? 'AI 配置已保存到 data/ai/config.json（Key 不会回显）'
      : '配置已保存，但服务地址为空，AI 功能仍不可用';
    setMessage('AI 配置已保存', 'info', 3000);
    return true;
  } catch (e) {
    aiState.configError = e.message;
    return false;
  } finally {
    aiState.configSaving = false;
  }
}

export function collectDiagnostics() {
  const scene = state.scene || {};
  const events = Array.isArray(scene.events) ? scene.events : [];
  const editor = editorApi();
  let scriptDebugLogs = [];
  try {
    if (editor?.isOpen?.()) scriptDebugLogs = (editor.logs?.() || []).slice(-30);
  } catch {
    scriptDebugLogs = [];
  }
  return {
    capturedAt: new Date().toISOString(),
    studio: { file: state.file, viewMode: state.viewMode, dirty: !!state.dirty },
    scene: {
      id: scene.id,
      version: scene.version,
      nodeCount: (scene.nodes || []).length,
      uiComponents: (scene.ui?.components || []).length,
      scriptCount: Object.keys(scene.scripts || {}).length,
    },
    validation: {
      ok: state.validation.ok,
      errors: (state.validation.errors || []).slice(0, 30),
      warnings: (state.validation.warnings || []).slice(0, 30),
    },
    consoleErrors: consoleErrors.slice(-20),
    scriptDebugLogs,
    eventSummary: events.slice(0, 30).map((evt) => ({
      id: evt.id,
      enabled: evt.enabled !== false,
      trigger: evt.trigger,
      actions: (evt.actions || []).map((a) => a.type),
    })),
    runtimeEventLog: Array.isArray(window.__DT_EVENT_LOG__) ? window.__DT_EVENT_LOG__.slice(-20) : [],
  };
}

export async function generateWithAi() {
  if (aiState.busy) return false;
  const mode = aiState.mode;
  if (mode === 'settings') return false;
  if (!aiConfigured.value) {
    aiState.needConfig = true;
    aiState.error = aiConfigGuide.value;
    return false;
  }
  const instruction = String(aiState.instruction[mode] || '').trim();
  if (mode !== 'diagnose' && !instruction) {
    aiState.error = mode === 'scene'
      ? '请描述要如何修改场景'
      : mode === 'screen'
        ? '请描述大屏布局需求'
        : '请描述脚本要完成的行为';
    return false;
  }
  if (!state.scene) {
    aiState.error = '当前没有已加载场景';
    return false;
  }
  aiState.busy = true;
  aiState.error = '';
  aiState.notice = '';
  aiState.needConfig = false;
  aiState.result = null;
  aiState.diff = null;
  aiState.applied = false;
  aiState.before = markRaw(snapshot());
  try {
    let data;
    if (mode === 'scene') {
      data = await requestJson('/api/ai/scene', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instruction, scene: aiState.before }),
      });
      aiState.diff = diffJson(aiState.before, data.candidate, { maxRows: 100 });
    } else if (mode === 'screen') {
      data = await requestJson('/api/ai/screen', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instruction, scene: aiState.before }),
      });
      aiState.diff = diffJson(aiState.before.ui || {}, data.candidate?.ui || {}, { root: '/ui', maxRows: 100 });
    } else if (mode === 'script') {
      syncScriptContextFromEditor();
      const context = aiState.scriptContext || {};
      const editor = editorApi();
      data = await requestJson('/api/ai/script', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instruction,
          scene: aiState.before,
          context,
          currentCode: editor?.isOpen?.() ? editor.getValue?.() : context.currentCode || '',
          selection: editor?.isOpen?.() ? editor.getSelectionText?.() : context.selection || '',
        }),
      });
    } else {
      data = await requestJson('/api/ai/diagnose', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ diagnostics: collectDiagnostics(), note: instruction, scene: aiState.before }),
      });
    }
    if (!data || data.ok === false) throw new Error(data?.error || 'AI 返回结果为空');
    aiState.result = markRaw(data);
    aiState.notice = data.validation && !data.validation.valid
      ? 'AI 结果未通过校验，请查看下方问题（不会应用）'
      : 'AI 结果已生成，请检查预览后确认应用';
    document.body.dataset.aiResultType = data.type || mode;
    document.body.dataset.aiResultValid = data.validation ? (data.validation.valid ? '1' : '0') : '1';
    return true;
  } catch (e) {
    aiState.error = e.message;
    if (e.code === 'AI_NOT_CONFIGURED' || e.code === 'AI_DISABLED' || e.code === 'AI_BAD_CONFIG') {
      aiState.needConfig = true;
      loadAiConfig();
    }
    return false;
  } finally {
    aiState.busy = false;
  }
}

export async function applyAiResult() {
  const result = aiState.result;
  if (!result || aiState.busy) return false;
  if (result.type !== 'scene' && result.type !== 'screen') return false;
  if (!result.validation?.valid) {
    aiState.error = '结果未通过校验，不能应用';
    return false;
  }
  if (!result.candidate) {
    aiState.error = 'AI 结果缺少候选场景';
    return false;
  }
  try {
    const built = await applyScene(result.candidate, state.file, { dirty: true });
    if (built === false) {
      // 候选通过 schema/语义校验，但 3D 构建器仍可能拒绝（例如参数结构不兼容）。
      // 此时回滚到生成前的草稿，避免树/场景处于半应用状态。
      aiState.applied = false;
      document.body.dataset.aiApplied = '0';
      if (aiState.before) {
        const restored = await applyScene(aiState.before, state.file, { dirty: true });
        aiState.error = restored === false
          ? '候选场景无法构建，且回滚失败；请重新加载场景文件。'
          : '候选场景无法通过 3D 构建，已回滚到生成前的草稿；请调整指令或参数后重试。';
      } else {
        aiState.error = '候选场景无法通过 3D 构建；请重新加载场景文件。';
      }
      return false;
    }
    aiState.applied = true;
    document.body.dataset.aiApplied = '1';
    if (result.type === 'screen') {
      setViewMode('2d');
      state.tab = 'canvas2d';
      setMessage('AI 大屏已应用到 2D 画布草稿（尚未保存）', 'info', 5000);
    } else {
      setMessage('AI 场景修改已应用到当前草稿（尚未保存）', 'info', 5000);
    }
    return true;
  } catch (e) {
    aiState.error = '应用失败：' + e.message;
    return false;
  }
}

export function insertAiScript() {
  const result = aiState.result;
  if (!result || result.type !== 'script' || !result.code) return false;
  const editor = editorApi();
  if (!editor?.isOpen?.()) {
    aiState.error = '脚本编辑器已关闭：请重新打开事件脚本后再插入';
    return false;
  }
  const syntax = checkScriptSyntax(result.code);
  if (syntax) {
    aiState.error = '脚本语法校验失败：' + syntax;
    return false;
  }
  let previous = '';
  try {
    previous = editor.getValue?.() || '';
    const selection = editor.getSelectionText?.() || '';
    if (selection.trim()) {
      // 有选区：替换选中片段，并校验拼接后的完整代码，避免 const 重复等只看片段发现不了的问题。
      editor.replaceSelectionOrAppend?.(result.code);
      const merged = editor.getValue?.() || '';
      const mergedProblem = checkScriptSyntax(merged);
      if (mergedProblem) {
        if (previous) editor.setValue?.(previous);
        throw new Error('插入后完整脚本语法错误：' + mergedProblem + '（已恢复原代码，可先选中要替换的片段）');
      }
    } else {
      // 无选区：直接覆盖当前脚本，避免在旧代码中间插入导致重复声明。
      const done = editor.replaceAll?.(result.code);
      if (!done) throw new Error('编辑器未提供写入接口');
    }
    aiState.applied = true;
    aiState.notice = selection.trim() ? '已替换选中片段（尚未应用事件）' : '已写入编辑器（替换原脚本，尚未应用事件）';
    document.body.dataset.aiApplied = '1';
    return true;
  } catch (e) {
    if (previous && !String(e.message).includes('已恢复')) {
      try { editor.setValue?.(previous); } catch { /* ignore */ }
    }
    aiState.error = '插入失败：' + e.message;
    return false;
  }
}

export async function copyAiScript() {
  const code = aiState.result?.code;
  if (!code) return false;
  try {
    await navigator.clipboard.writeText(code);
    aiState.notice = '脚本已复制到剪贴板';
    return true;
  } catch (e) {
    aiState.error = '复制失败：' + e.message;
    return false;
  }
}

export function resetAiResult() {
  aiState.result = null;
  aiState.diff = null;
  aiState.error = '';
  aiState.notice = '';
  aiState.applied = false;
  aiState.before = null;
  delete document.body.dataset.aiResultType;
  delete document.body.dataset.aiResultValid;
  delete document.body.dataset.aiApplied;
}

if (typeof window !== 'undefined') {
  window.__DT_AI__ = {
    state: aiState,
    openAssistant,
    closeAssistant,
    setAiMode,
    loadAiConfig,
    saveAiConfig,
    generateWithAi,
    applyAiResult,
    insertAiScript,
    setScriptContext,
    markScriptEditor,
    collectDiagnostics,
    clearConsoleDiagnostics,
    resetAiResult,
  };
}
