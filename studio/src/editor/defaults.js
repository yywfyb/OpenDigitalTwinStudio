// 编辑器默认值与节点命名辅助（scene.schema.json v1.5）
import { COMPONENT_TYPES } from '@viewer/src/runtime/ui2d.js';

export const KINDS = [
  { value: 'group', label: '分组 group' },
  { value: 'ground', label: '地面 ground' },
  { value: 'grid', label: '网格 grid' },
  { value: 'procedural.motor', label: '电机 procedural.motor' },
  { value: 'procedural.pump', label: '循环泵 procedural.pump' },
  { value: 'procedural.tank', label: '储液罐 procedural.tank' },
  { value: 'procedural.pipe', label: '管道 procedural.pipe' },
  { value: 'procedural.crate', label: '货箱 procedural.crate' },
];

export const KIND_LABELS = {
  ...Object.fromEntries(KINDS.map((k) => [k.value, k.label.replace(/\s.*$/, '')])),
  gltf: 'glTF 模型',
  obj: 'OBJ 模型',
  stl: 'STL 模型',
  fbx: 'FBX 模型',
  pointcloud: '点云',
};

export const RULE_TYPES = ['spin', 'heat', 'blink', 'level', 'property', 'color'];
export const RULE_TYPE_LABELS = {
  spin: '旋转 spin',
  heat: '温度色 heat',
  blink: '告警闪烁 blink',
  level: '液位 level',
  property: '属性 property',
  color: '色带 color',
};
export const EVENT_ACTION_TYPES = [
  'select', 'clearSelection', 'toast', 'highlight', 'jump', 'script',
  'selectNode', 'highlightNode', 'flyTo', 'playAnimation', 'effect',
];
// v1.9：编排动作类型（含分支/延时/序列/变量/组件/RPC/事件）
export const ORCH_ACTION_TYPES = [
  'select', 'selectNode', 'clearSelection', 'highlight', 'highlightNode', 'flyTo',
  'toast', 'jump', 'playAnimation', 'effect', 'script',
  'setVariable', 'setNodeVisible', 'setNodeProperty', 'setComponentProp',
  'deviceRpc', 'emitEvent', 'delay', 'if', 'sequence',
];
export const ORCH_ACTION_LABELS = {
  select: '选中 select',
  selectNode: '选中节点 selectNode',
  clearSelection: '清除选中 clearSelection',
  highlight: '高亮 highlight',
  highlightNode: '高亮节点 highlightNode',
  flyTo: '相机聚焦 flyTo',
  toast: '弹窗提示 toast',
  jump: '跳转 jump',
  playAnimation: '播放动画 playAnimation',
  effect: '粒子特效 effect',
  script: '脚本 script',
  setVariable: '设置变量 setVariable',
  setNodeVisible: '节点可见 setNodeVisible',
  setNodeProperty: '节点属性 setNodeProperty',
  setComponentProp: '2D 组件属性 setComponentProp',
  deviceRpc: '设备 RPC deviceRpc',
  emitEvent: '发出事件 emitEvent',
  delay: '延时 delay',
  if: '条件分支 if',
  sequence: '序列 sequence',
};
export const ORCH_TRIGGER_TYPES = [
  { value: 'load', label: '加载 load' },
  { value: 'click', label: '点击 click' },
  { value: 'hover', label: '悬停 hover' },
  { value: 'selection', label: '选中 selection' },
  { value: 'telemetry', label: '遥测 telemetry' },
  { value: 'variable', label: '变量 variable' },
  { value: 'interval', label: '定时 interval' },
  { value: 'custom', label: '自定义事件 custom' },
];
export const ORCH_TRIGGER_LABELS = Object.fromEntries(ORCH_TRIGGER_TYPES.map((t) => [t.value, t.label]));
export const ORCH_WHEN_OPTIONS = [
  { value: 'truthy', label: '为真 truthy' },
  { value: 'falsy', label: '为假 falsy' },
  { value: 'gt', label: '大于 >' },
  { value: 'gte', label: '大于等于 >=' },
  { value: 'lt', label: '小于 <' },
  { value: 'lte', label: '小于等于 <=' },
  { value: 'eq', label: '等于 ==' },
  { value: 'neq', label: '不等于 !=' },
];
export const ORCH_VARIABLE_TYPES = ['number', 'string', 'boolean', 'json'];
export const ORCH_STYLE_PATHS = ['visible', 'text', 'style.color', 'style.background', 'style.borderColor', 'style.opacity'];
export const ORCH_NODE_PATHS = [
  'visible', 'position.x', 'position.y', 'position.z',
  'rotation.x', 'rotation.y', 'rotation.z',
  'scaling.x', 'scaling.y', 'scaling.z',
  'material.alpha', 'material.baseColor', 'material.emissiveColor',
];
export const EVENT_ACTION_LABELS = {
  select: '选中 select',
  clearSelection: '清除选中 clearSelection',
  toast: '弹窗提示 toast',
  highlight: '高亮 highlight',
  jump: '跳转 jump',
  script: '脚本 script',
  selectNode: '选中节点 selectNode',
  highlightNode: '高亮节点 highlightNode',
  flyTo: '相机聚焦 flyTo',
  playAnimation: '播放动画 playAnimation',
  effect: '粒子特效 effect',
};

// P2-M3 / P2.5-M1：脚本动作示例（Monaco 编辑器的初始模板）
export const DEFAULT_SCRIPT = `// 脚本在 Web Worker 沙箱中执行：无 DOM/网络，默认 2s 超时
// 可用 API（输入 ctx. 触发补全）：
//   ctx.event / ctx.selection / ctx.getSelection() / ctx.setSelection(id|entity)
//   ctx.get(entity,key) / ctx.snapshot() / ctx.getNodes()
//   ctx.select / ctx.clearSelection / ctx.highlight / ctx.toast / ctx.setNodeProperty / ctx.playAnimation
//   ctx.effect(id, { enabled, burst, intensity, emitRate, color, colorEnd, param, value, min, max, outMin, outMax })
const rpm = ctx.get(ctx.event.entity, 'rpm');
ctx.log('触发', ctx.event.type, ctx.event.entity, 'rpm=', rpm, '当前选中=', ctx.getSelection());
ctx.toast('脚本已运行：' + (ctx.event.entity || 'manual'), 'info', 3000);
`;

export const KEY_SUGGESTIONS = ['rpm', 'temperature', 'alarm', 'level', 'status', 'pressure', 'flow'];

export function clone(obj) {
  return obj === undefined ? undefined : JSON.parse(JSON.stringify(obj));
}

const CHILDREN = {
  'procedural.motor': ['platform', 'body', 'cap', 'shaft', 'blade0', 'blade1', 'blade2', 'beacon'],
  'procedural.pump': ['platform', 'base', 'body', 'flywheel', 'spoke0', 'spoke1', 'spoke2', 'hub', 'beacon'],
  'procedural.tank': ['platform', 'base', 'shell', 'liquid', 'rim', 'beacon'],
};

export function childrenFor(node) {
  return CHILDREN[node.kind] || [];
}

export function collectNodeNames(scene) {
  const names = new Set();
  for (const node of scene?.nodes || []) {
    names.add(node.id);
    for (const child of childrenFor(node)) names.add(`${node.id}.${child}`);
  }
  return names;
}

export function defaultNode(kind, id) {
  const base = {
    id,
    name: `${KIND_LABELS[kind] || '节点'} ${id}`,
    kind,
    transform: { position: [0, 0, 0] },
  };
  switch (kind) {
    case 'ground':
      base.params = { width: 60, height: 40 };
      base.material = { baseColor: '#0d121c', specularColor: '#000000' };
      break;
    case 'grid':
      base.transform = { position: [0, 0.02, 0] };
      base.params = { width: 56, depth: 36, step: 2, color: '#1a425c', alpha: 0.5 };
      break;
    case 'procedural.pipe':
      base.transform = { position: [0, 0, 0] };
      base.params = { radius: 0.17, points: [[-2, 1.5, 0], [-1, 2.5, 0], [1, 2.5, 0], [2, 1.5, 0]] };
      break;
    case 'procedural.crate':
      base.params = { size: 1.2 };
      break;
    default:
      break;
  }
  return base;
}

export function nextNodeId(scene, kind) {
  const stem = kind.startsWith('procedural.')
    ? kind.slice('procedural.'.length)
    : kind;
  const used = new Set((scene?.nodes || []).map((n) => n.id));
  let i = 1;
  while (used.has(`${stem}${String(i).padStart(2, '0')}`)) i++;
  return `${stem}${String(i).padStart(2, '0')}`;
}

export function defaultRule(type = 'spin', scene) {
  const entityNode = (scene?.nodes || []).find((n) => n.entityRef);
  const entity = entityNode?.entityRef || 'Motor-01';
  const id = entityNode?.id || 'motor01';
  let target = `${id}.body`;
  if (entityNode?.kind === 'procedural.motor') target = `${id}.shaft`;
  if (entityNode?.kind === 'procedural.pump') target = `${id}.flywheel`;
  if (entityNode?.kind === 'procedural.tank') target = `${id}.liquid`;
  const params = { ...defaultParams(type) };
  if (type === 'heat' && entityNode?.kind === 'procedural.tank') target = `${id}.shell`;
  return {
    id: `rule-${Date.now().toString(36)}`,
    enabled: true,
    source: { entity, key: type === 'level' ? 'level' : type === 'spin' ? 'rpm' : 'temperature' },
    target: { node: target },
    type,
    params,
  };
}

export function defaultBatchRule(type = 'heat') {
  return {
    id: `batch-${Date.now().toString(36)}`,
    enabled: true,
    match: { entityPattern: 'Motor-*', key: type === 'blink' ? 'alarm' : 'temperature' },
    target: { nodeTemplate: type === 'blink' ? '{root}.beacon' : '{root}.body' },
    type,
    params: { ...defaultParams(type) },
  };
}

export function defaultParams(type) {
  switch (type) {
    case 'spin': return { factor: 0.02, axis: 'y' };
    case 'heat': return { min: 30, max: 95, cold: '#1a4dd9', hot: '#ff3814' };
    case 'blink': return { color: '#ff1a1a' };
    case 'level': return { height: 4, baseY: 0 };
    case 'property': return { path: 'rotation.y', min: 0, max: 100, from: 0, to: Math.PI };
    case 'color': return {
      min: 0,
      max: 100,
      channel: 'emissive',
      stops: [
        { at: 0, color: '#1a4dd9' },
        { at: 0.6, color: '#ffd447' },
        { at: 1, color: '#ff3814' },
      ],
    };
    default: return {};
  }
}

export function defaultEvent(triggerType = 'click') {
  if (triggerType === 'telemetry') {
    return {
      id: `evt-${Date.now().toString(36)}`,
      enabled: true,
      trigger: {
        type: 'telemetry',
        match: { entityPattern: '*', key: 'alarm' },
        when: 'truthy',
      },
      actions: [{ type: 'toast', level: 'warning', message: '{label} 告警（{key}）', ttlMs: 5000 }],
    };
  }
  return {
    id: `evt-${Date.now().toString(36)}`,
    enabled: true,
    trigger: { type: 'click', match: { nodePattern: '*' } },
    actions: [{ type: 'select', panel: 'entity-detail' }],
  };
}

export function defaultAction(type = 'toast') {
  switch (type) {
    case 'select': return { type, panel: 'entity-detail' };
    case 'clearSelection': return { type };
    case 'toast': return { type, level: 'warning', message: '{label} 告警（{key}）', ttlMs: 5000 };
    case 'highlight': return { type, color: '#ffb454', ttlMs: 2000 };
    case 'jump': return { type, url: 'http://localhost:8080/dashboards', target: '_blank' };
    case 'script': return { type, script: DEFAULT_SCRIPT, timeoutMs: 2000 };
    case 'selectNode': return { type, node: '$selection' };
    case 'highlightNode': return { type, node: '$selection', color: '#ffb454', ttlMs: 2000 };
    case 'flyTo': return { type, node: '$selection', durationMs: 900, radiusFactor: 1.8 };
    case 'playAnimation': return { type, animation: '', restart: true };
    case 'effect': return { type, effect: '', enabled: true };
    default: return { type };
  }
}

// ======== 2D 自由画布（schema v1.1） ========
export const DEFAULT_CANVAS = {
  width: 1920,
  height: 1080,
  mode: 'overlay',
  background: '#05080f',
  backgroundAlpha: 0,
  fit: 'contain',
};export const COMPONENT_TYPE_LABELS = Object.fromEntries(COMPONENT_TYPES.map((t) => [t.type, t.label]));

export function ensureUi(scene) {
  if (!scene.ui) scene.ui = {};
  // 一旦启用 2D 画布字段，场景即视为 schema v1.1（v1 场景仍可被 v1.1 读取）
  if ((Number(scene.version) || 1) < 1.1) scene.version = 1.1;
  if (!scene.ui.canvas) scene.ui.canvas = { ...DEFAULT_CANVAS };
  else scene.ui.canvas = { ...DEFAULT_CANVAS, ...scene.ui.canvas };
  if (!Array.isArray(scene.ui.components)) scene.ui.components = [];
  return scene.ui;
}

export function componentDefaultStyle(type) {
  if (type === 'text') {
    return { background: 'transparent', borderWidth: 0, borderRadius: 0, padding: 0, color: '#eaf6ff' };
  }
  if (type === 'image') {
    return { background: 'rgba(10,20,34,.78)', borderWidth: 1, borderColor: 'rgba(88,166,255,.22)', borderRadius: 10, padding: 0 };
  }
  return {
    background: 'rgba(10,20,34,.82)',
    borderWidth: 1,
    borderColor: '#1e3a52',
    borderRadius: 10,
    padding: type === 'metric' ? 14 : 10,
    color: '#d7e3f4',
  };
}

export function componentDefaultConfig(type) {
  switch (type) {
    case 'echarts.line':
      return { title: '转速趋势', smooth: true, area: true, showLegend: true, maxPoints: 60 };
    case 'echarts.bar':
      return { title: '柱状图', smooth: false, showLegend: true, maxPoints: 30 };
    case 'echarts.gauge':
      return { title: '仪表盘', min: 0, max: 120, unit: '°C' };
    case 'text':
      return { text: '文本标题', fontSize: 22, color: '#eaf6ff', bold: true, align: 'left' };
    case 'image':
      return { src: '', fit: 'contain', opacity: 1 };
    case 'progress':
      return { title: '进度', max: 100, height: 10, color: '#4fd1ff' };
    case 'metric':
      return { title: '指标', unit: '', precision: 0, fontSize: 36, color: '#4fd1ff' };
    default:
      return {};
  }
}

export function componentDefaultBinding(type) {
  const key = type === 'progress' ? 'level'
    : type === 'echarts.gauge' ? 'temperature'
      : type === 'echarts.bar' ? 'temperature'
        : 'rpm';
  const color = type === 'progress' ? '#4ade80'
    : type === 'echarts.gauge' || type === 'echarts.bar' ? '#ffb454'
      : '#4fd1ff';
  return { entity: 'Motor-01', key, label: '', unit: '', color };
}

export function nextComponentId(scene, type) {
  const stem = String(type || 'comp').replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase();
  const used = new Set((scene?.ui?.components || []).map((c) => c.id));
  let i = 1;
  while (used.has(`${stem}-${i}`)) i++;
  return `${stem}-${i}`;
}

export function defaultComponent(scene, type, x = 40, y = 40) {
  const meta = COMPONENT_TYPES.find((t) => t.type === type) || { w: 320, h: 180 };
  const maxZ = (scene?.ui?.components || []).reduce((m, c) => Math.max(m, c.zIndex || 0), 0);
  return {
    id: nextComponentId(scene, type),
    type,
    name: COMPONENT_TYPE_LABELS[type] || type,
    x: Math.round(x),
    y: Math.round(y),
    w: meta.w,
    h: meta.h,
    rotation: 0,
    zIndex: maxZ + 1,
    locked: false,
    visible: true,
    style: componentDefaultStyle(type),
    config: componentDefaultConfig(type),
    bindings: type === 'text' || type === 'image' ? [] : [componentDefaultBinding(type)],
  };
}

// ======== 3D 辅助 + glTF（schema v1.2） ========
export const AUX_ICONS = ['dot', 'warn', 'info'];
export const EFFECT_TYPES = [
  { value: 'fire', label: '火 fire' },
  { value: 'smoke', label: '烟 smoke' },
  { value: 'rain', label: '雨 rain' },
  { value: 'steam', label: '蒸汽 steam' },
  { value: 'spark', label: '火花 spark' },
  { value: 'smokePlume', label: '浓烟柱 smokePlume' },
  { value: 'flow', label: '气流 flow' },
  { value: 'alarmPulse', label: '告警脉冲 alarmPulse' },
  { value: 'custom', label: '自定义 NPE' },
];

// 一旦使用 v1.2 字段（glTF 节点/剖切/标注/漫游/特效），场景版本升到 1.2
export function ensureAux(scene) {
  if ((Number(scene.version) || 1) < 1.2) scene.version = 1.2;
  return scene;
}

function sanitizeIdStem(stem) {
  const s = String(stem || 'model').replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  const safe = s || 'model';
  return /^[0-9]/.test(safe) ? `m-${safe}` : safe;
}

export function defaultGltfNode(scene, url, fileName = '') {
  const stem = sanitizeIdStem(fileName || url.split('/').pop());
  const used = new Set((scene?.nodes || []).map((n) => n.id));
  let id = `${stem}01`;
  let i = 2;
  while (used.has(id)) {
    id = `${stem}${String(i).padStart(2, '0')}`;
    i++;
  }
  return {
    id,
    name: `glTF ${fileName || url}`,
    kind: 'gltf',
    gltf: { url, unitScale: 1 },
    transform: { position: [0, 0, 0] },
  };
}

// ======== M2 模型格式扩展（schema v2.0：obj / stl / fbx / pointcloud） ========
// 版本号说明：JSON 数值 1.10 与 1.1 等价，无法作为独立版本号，故本次直接升为 2.0；
// 只新增可选字段与 kind 枚举值，v1–v1.9 场景保持原样通过校验。
export const MODEL_KEYS = ['gltf', 'obj', 'stl', 'fbx', 'pointcloud'];
export const MODEL_EXT_RE = /\.(glb|gltf|obj|stl|fbx|ply|pcd|las)$/i;
export const POINTCLOUD_EXTS = ['ply', 'pcd', 'las'];
export const MODEL_FILE_LIMIT = 20 * 1024 * 1024;
export const POINTCLOUD_FILE_LIMIT = 50 * 1024 * 1024;
const MODEL_NAME_PREFIX = { gltf: 'glTF', obj: 'OBJ', stl: 'STL', fbx: 'FBX', pointcloud: '点云' };

export function ensureV20(scene) {
  if ((Number(scene.version) || 1) < 2.0) scene.version = 2.0;
  return scene;
}

export function modelKindFromFile(name = '') {
  const m = /\.([a-z0-9]+)$/i.exec(String(name || ''));
  const ext = m ? m[1].toLowerCase() : '';
  if (ext === 'glb' || ext === 'gltf') return 'gltf';
  if (ext === 'obj' || ext === 'stl' || ext === 'fbx') return ext;
  if (POINTCLOUD_EXTS.includes(ext)) return 'pointcloud';
  return '';
}

export function modelFileLimit(name = '') {
  return modelKindFromFile(name) === 'pointcloud' ? POINTCLOUD_FILE_LIMIT : MODEL_FILE_LIMIT;
}

// 通用模型节点默认值：kind 由扩展名决定（glb/gltf→gltf、obj、stl、fbx、ply/pcd/las→pointcloud）
export function defaultModelNode(scene, url, fileName = '', kindOverride = '') {
  const src = fileName || String(url || '').split('/').pop();
  const kind = MODEL_KEYS.includes(kindOverride) ? kindOverride : (modelKindFromFile(src) || 'gltf');
  const stem = sanitizeIdStem(src);
  const used = new Set((scene?.nodes || []).map((n) => n.id));
  let id = `${stem}01`;
  let i = 2;
  while (used.has(id)) {
    id = `${stem}${String(i).padStart(2, '0')}`;
    i++;
  }
  if (kind !== 'gltf') ensureV20(scene);
  return {
    id,
    name: `${MODEL_NAME_PREFIX[kind] || '模型'} ${src}`,
    kind,
    [kind]: kind === 'pointcloud'
      ? { url, pointSize: 2, maxPoints: 150000 }
      : { url, unitScale: 1 },
    transform: { position: [0, 0, 0] },
  };
}

export function defaultClipping() {
  return { enabled: true, axis: 'x', position: 0, flip: false, scope: 'global' };
}

export function defaultAnnotation(anchorId) {
  return {
    id: `anno-${Date.now().toString(36)}`,
    text: '标注',
    icon: 'dot',
    anchor: anchorId,
    offset: [0, 2, 0],
    color: '#ffb454',
    visible: true,
  };
}

export function defaultTourPoint(cameraCfg = {}, label = '') {
  return {
    id: `view-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
    name: label || `视角 ${Math.round((cameraCfg.radius || 0) * 10) / 10}`,
    alpha: Number(cameraCfg.alpha) || 0,
    beta: Number(cameraCfg.beta) || 1,
    radius: Number(cameraCfg.radius) || 30,
    target: Array.isArray(cameraCfg.target) ? cameraCfg.target.slice(0, 3) : [0, 0, 0],
  };
}

export function defaultEffect(type = 'fire') {
  return {
    id: `fx-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
    type,
    enabled: true,
    node: '',
    offset: [0, 1.0, 0],
    intensity: 1,
  };
}

// ======== 脚本动作 + scripts 复用表（schema v1.3） ========
// 一旦使用 v1.3 字段（script 动作 / scripts 表），场景版本升到 1.3
export function ensureV13(scene) {
  if ((Number(scene.version) || 1) < 1.3) scene.version = 1.3;
  return scene;
}

export function defaultScriptName(scene) {
  const used = new Set(Object.keys(scene?.scripts || {}));
  let i = 1;
  while (used.has(`script-${i}`)) i++;
  return `script-${i}`;
}

// ======== 2D 交互事件 + 选中跟随（schema v1.5） ========
export function ensureV15(scene) {
  if ((Number(scene.version) || 1) < 1.5) scene.version = 1.5;
  return scene;
}

// ======== 材质库 / 后处理 / NPE（schema v1.6） ========
export function ensureV16(scene) {
  if ((Number(scene.version) || 1) < 1.6) scene.version = 1.6;
  return scene;
}

export function ensureMaterials(scene) {
  if (!scene) return null;
  ensureV16(scene);
  scene.materials = Array.isArray(scene.materials) ? scene.materials : [];
  return scene.materials;
}

export function ensurePostProcessing(scene) {
  if (!scene) return null;
  ensureV16(scene);
  scene.postProcessing = scene.postProcessing || {
    enabled: false,
    bloom: { enabled: true, intensity: 0.55, threshold: 0.85, weight: 0.3, kernel: 64 },
    vignette: { enabled: true, weight: 1.2, color: '#000000', stretch: 0 },
    toneMapping: { enabled: true, type: 'aces', exposure: 1 },
  };
  return scene.postProcessing;
}

export function defaultCustomEffect(scene) {
  const fx = defaultEffect('custom');
  if (scene) ensureV16(scene);
  return fx;
}

export function defaultComponentEvent(triggerType = 'click', scene) {
  // 组件事件 / $selection 跟随绑定属于 v1.5 字段
  if (scene) ensureV15(scene);
  const base = {
    id: `cevt-${Date.now().toString(36)}`,
    enabled: true,
    trigger: { type: triggerType },
  };
  if (triggerType === 'hover') {
    return { ...base, actions: [defaultAction('toast')] };
  }
  return { ...base, actions: [defaultAction('selectNode'), defaultAction('flyTo')] };
}

export function defaultComponentEventAction(type = 'selectNode') {
  if (type === 'selectNode') return { type, node: '$binding' };
  if (type === 'highlightNode') return { type, node: '$binding', color: '#ffb454', ttlMs: 2000 };
  if (type === 'flyTo') return { type, node: '$binding', durationMs: 900, radiusFactor: 1.8 };
  if (type === 'toast') return { type, level: 'info', message: '已选择 {entity}（{value}）', ttlMs: 3000 };
  if (type === 'playAnimation') return { type, animation: '', restart: true };
  return defaultAction(type);
}

// ======== 动画时间线（schema v1.7） ========
export function ensureV17(scene) {
  if ((Number(scene.version) || 1) < 1.7) scene.version = 1.7;
  return scene;
}

// ======== 组件启用状态 / Prefab（schema v1.8） ========
export function ensureV18(scene) {
  if ((Number(scene.version) || 1) < 1.8) scene.version = 1.8;
  return scene;
}

export const ANIMATION_EASINGS = [
  { value: 'linear', label: '线性 linear' },
  { value: 'easeIn', label: '缓入 easeIn' },
  { value: 'easeOut', label: '缓出 easeOut' },
  { value: 'easeInOut', label: '缓入缓出 easeInOut' },
  { value: 'step', label: '跳变 step' },
  // v2 新增缓动
  { value: 'sineInOut', label: '正弦 sineInOut' },
  { value: 'backOut', label: '回弹 backOut' },
  { value: 'bounceOut', label: '弹跳 bounceOut' },
  { value: 'elasticOut', label: '弹性 elasticOut' },
];

// v2：合成混合方式（replace=覆盖 / additive=叠加与首帧的差值）
export const ANIMATION_BLENDS = [
  { value: 'replace', label: '覆盖 replace' },
  { value: 'additive', label: '叠加 additive' },
];

// v2：进入关键帧区间的插值方式（spline=Catmull-Rom 平滑，忽略 easing；颜色/step 退化）
export const ANIMATION_INTERPS = [
  { value: 'linear', label: '线性/缓动 linear' },
  { value: 'spline', label: '样条 spline' },
];

export const ANIMATION_TRIGGERS = [
  { value: 'script', label: '脚本/动作 script' },
  { value: 'load', label: '加载自动 load' },
  { value: 'click', label: '点击 click' },
  { value: 'select', label: '选中 select' },
];

// 轨道可选项：kind + channel 组合
export const ANIMATION_TRACK_OPTIONS = [
  { kind: 'node', channel: 'position', label: '节点位置 position' },
  { kind: 'node', channel: 'rotation', label: '节点旋转 rotation' },
  { kind: 'node', channel: 'scaling', label: '节点缩放 scaling' },
  { kind: 'material', channel: 'color', label: '材质颜色 color' },
  { kind: 'material', channel: 'alpha', label: '材质透明度 alpha' },
  { kind: 'camera', channel: 'alpha', label: '相机 alpha' },
  { kind: 'camera', channel: 'beta', label: '相机 beta' },
  { kind: 'camera', channel: 'radius', label: '相机半径 radius' },
  { kind: 'camera', channel: 'target', label: '相机目标 target' },
  { kind: 'gltf', channel: 'group', label: 'glTF 动画组 group' },
];

export function isVecChannel(channel) {
  return ['position', 'rotation', 'scaling', 'target'].includes(channel);
}

export function isColorChannel(kind, channel) {
  return kind === 'material' && channel === 'color';
}

function defaultTrackTargetValue(scene, kind, channel) {
  const firstNode = (scene?.nodes || []).find((n) => n.entityRef) || (scene?.nodes || [])[0];
  if (kind === 'node') {
    const t = firstNode?.transform || {};
    if (channel === 'rotation') return t.rotation ? t.rotation.slice(0, 3) : [0, 0, 0];
    if (channel === 'scaling') return t.scaling ? t.scaling.slice(0, 3) : [1, 1, 1];
    return t.position ? t.position.slice(0, 3) : [0, 0, 0];
  }
  if (kind === 'material') {
    const mat = (scene?.materials || [])[0];
    if (channel === 'color') return mat?.params?.baseColor || '#8b949e';
    return Number.isFinite(Number(mat?.params?.alpha)) ? Number(mat.params.alpha) : 1;
  }
  if (kind === 'camera') {
    const cam = scene?.camera || {};
    if (channel === 'alpha') return Number.isFinite(Number(cam.alpha)) ? Number(cam.alpha) : 0;
    if (channel === 'beta') return Number.isFinite(Number(cam.beta)) ? Number(cam.beta) : 1.1;
    if (channel === 'radius') return Number.isFinite(Number(cam.radius)) ? Number(cam.radius) : 30;
    return Array.isArray(cam.target) ? cam.target.slice(0, 3) : [0, 0, 0];
  }
  return null;
}

function defaultTrackEndValue(scene, kind, channel, start) {
  if (kind === 'node') {
    if (channel === 'rotation') return [start[0], start[1] + Math.PI, start[2]];
    if (channel === 'scaling') return [start[0] * 1.2, start[1] * 1.2, start[2] * 1.2];
    return [start[0], start[1] + 1.2, start[2]];
  }
  if (kind === 'material') {
    if (channel === 'color') return '#ffb454';
    return 0.35;
  }
  if (kind === 'camera') {
    if (channel === 'alpha') return start + Math.PI / 3;
    if (channel === 'beta') return Math.max(0.15, start - 0.35);
    if (channel === 'radius') return Math.max(6, start * 0.6);
    return [start[0], start[1] + 0.5, start[2]];
  }
  return start;
}

export function defaultAnimation(scene, duration = 3) {
  ensureV17(scene);
  const used = new Set((scene?.animations || []).map((a) => a.id));
  let seq = (scene?.animations || []).length + 1;
  let id = `anim-${String(seq).padStart(2, '0')}`;
  while (used.has(id)) {
    seq += 1;
    id = `anim-${String(seq).padStart(2, '0')}`;
  }
  return {
    id,
    name: `动画 ${seq}`,
    duration,
    loop: false,
    trigger: { type: 'script' },
    blend: 'replace',
    layer: 0,
    tracks: [],
    markers: [],
  };
}

export function defaultAnimationTrack(scene, kind = 'node', channel = 'position', duration = 3) {
  ensureV17(scene);
  const tr = {
    id: `trk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
    kind,
    channel,
  };
  if (kind === 'node' || kind === 'gltf') {
    const firstNode = kind === 'gltf'
      ? (scene?.nodes || []).find((n) => n.kind === 'gltf')
      : ((scene?.nodes || []).find((n) => n.entityRef) || (scene?.nodes || [])[0]);
    tr.node = firstNode?.id || '';
  }
  if (kind === 'material') {
    tr.material = (scene?.materials || [])[0]?.id || '';
  }
  if (kind === 'gltf') {
    tr.group = '';
    return tr;
  }
  const start = defaultTrackTargetValue(scene, kind, channel);
  const end = defaultTrackEndValue(scene, kind, channel, start);
  tr.keyframes = [
    { t: 0, v: start, easing: 'linear' },
    { t: Math.max(0.5, Number(duration) || 3), v: end, easing: 'easeInOut' },
  ];
  return tr;
}

export function defaultChannelValue(kind, channel) {
  if (isColorChannel(kind, channel)) return '#ffffff';
  if (isVecChannel(channel)) return channel === 'scaling' ? [1, 1, 1] : [0, 0, 0];
  return 1;
}

// ======== 事件编排 v2 + 会话变量（schema v1.9） ========
export function ensureV19(scene) {
  if ((Number(scene.version) || 1) < 1.9) scene.version = 1.9;
  return scene;
}

export function defaultVariable(scene) {
  ensureV19(scene);
  const used = new Set((scene?.variables || []).map((v) => v.name));
  let i = 1;
  while (used.has(`var${i}`)) i++;
  const name = `var${i}`;
  return {
    id: `v-${name}-${Date.now().toString(36)}`,
    name,
    type: 'number',
    initial: 0,
    description: '',
  };
}

export function defaultOrchTrigger(type = 'click') {
  switch (type) {
    case 'load':
      return { type: 'load' };
    case 'hover':
      return { type: 'hover', match: { nodePattern: '*', component: '' } };
    case 'selection':
      return { type: 'selection', mode: 'selected' };
    case 'telemetry':
      return { type: 'telemetry', match: { entityPattern: '*', key: 'alarm' }, when: 'truthy', edge: 'rising' };
    case 'variable':
      return { type: 'variable', name: '', edge: 'change' };
    case 'interval':
      return { type: 'interval', ms: 1000 };
    case 'custom':
      return { type: 'custom', name: 'my-event' };
    case 'click':
    default:
      return { type: 'click', match: { nodePattern: '*', component: '' } };
  }
}

export function defaultOrchAction(type = 'toast', scene) {
  switch (type) {
    case 'setVariable': {
      const name = (scene?.variables || [])[0]?.name || '';
      return { type, variable: name, value: 0 };
    }
    case 'setNodeVisible':
      return { type, node: '$selection', visible: true };
    case 'setNodeProperty':
      return { type, node: '$selection', path: 'visible', value: true };
    case 'setComponentProp': {
      const comp = (scene?.ui?.components || [])[0];
      return { type, component: comp?.id || '', path: comp?.type === 'text' ? 'text' : 'visible', value: comp?.type === 'text' ? '文本' : true };
    }
    case 'deviceRpc':
      return { type, device: 'Pump-01', method: 'toggle', params: {}, timeoutMs: 3000 };
    case 'emitEvent':
      return { type, event: 'my-event', detail: null };
    case 'delay':
      return { type, ms: 500 };
    case 'if':
      return { type, condition: 'variables.var1 > 0', then: [defaultOrchAction('toast', scene)], else: [] };
    case 'sequence':
      return { type, actions: [defaultOrchAction('toast', scene)] };
    case 'effect':
      return { type, effect: '', param: 'intensity', value: 1, min: 0, max: 100, outMin: 0, outMax: 2 };
    default:
      return defaultAction(type);
  }
}

export function defaultOrchestration(scene) {
  ensureV19(scene);
  const used = new Set((scene?.orchestrations || []).map((o) => o.id));
  let i = 1;
  while (used.has(`orch-${String(i).padStart(2, '0')}`)) i++;
  const id = `orch-${String(i).padStart(2, '0')}`;
  return {
    id,
    name: `编排 ${i}`,
    enabled: true,
    trigger: defaultOrchTrigger('click'),
    actions: [defaultOrchAction('toast', scene)],
  };
}

export function ensureOrchestrationConfig(scene) {
  if (!scene) return null;
  ensureV19(scene);
  scene.orchestrationConfig = scene.orchestrationConfig || {};
  scene.orchestrationConfig.deviceRpc = scene.orchestrationConfig.deviceRpc || { enabled: false, allow: [] };
  return scene.orchestrationConfig;
}

// P3-M2：编排画布「模板新建」—— 一键生成常见「触发 → 动作」节点图（均通过 schema 与语义校验）
export const ORCH_FLOW_TEMPLATES = [
  {
    key: 'overheat',
    label: '遥测超温 → 高亮 + 告警',
    name: '遥测超温告警',
    description: 'temperature > 70 上升沿：高亮当前节点并弹出 warning 提示',
    variables: [],
    build() {
      return {
        trigger: { type: 'telemetry', match: { entityPattern: '*', key: 'temperature' }, when: 'gt', value: 70, edge: 'rising' },
        actions: [
          { type: 'highlightNode', node: '$selection', color: '#ff5a46', ttlMs: 3000 },
          { type: 'toast', level: 'warning', message: '{label} 超温（{value}）', ttlMs: 3000 },
        ],
      };
    },
  },
  {
    key: 'click-sequence',
    label: '点击 → 延时序列',
    name: '点击延时序列',
    description: '点击节点后进入 sequence：延时 300ms → 高亮 → 提示',
    variables: [],
    build() {
      return {
        trigger: { type: 'click', match: { nodePattern: '*', component: '' } },
        actions: [
          {
            type: 'sequence',
            actions: [
              { type: 'delay', ms: 300 },
              { type: 'highlightNode', node: '$selection', color: '#ffb454', ttlMs: 2000 },
              { type: 'toast', level: 'info', message: '已选中 {label}', ttlMs: 2000 },
            ],
          },
        ],
      };
    },
  },
  {
    key: 'alarm-branch',
    label: '变量告警 → if/else 分支',
    name: '变量告警分支',
    description: 'alarmOn 变为真值时进入 if/else：告警中 / 已恢复',
    variables: [{ name: 'alarmOn', type: 'boolean', initial: false, description: '模板变量：告警开关' }],
    build() {
      return {
        trigger: { type: 'variable', name: 'alarmOn', edge: 'rising' },
        actions: [
          {
            type: 'if',
            condition: 'variables.alarmOn == true',
            then: [{ type: 'toast', level: 'warning', message: '告警中', ttlMs: 3000 }],
            else: [{ type: 'toast', level: 'info', message: '已恢复', ttlMs: 3000 }],
          },
        ],
      };
    },
  },
];

export function findOrchFlowTemplate(key) {
  return ORCH_FLOW_TEMPLATES.find((t) => t.key === key) || null;
}
