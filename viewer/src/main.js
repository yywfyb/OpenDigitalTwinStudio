// OpenDigitalTwinStudio 数字孪生 Runtime（独立 SPA）：scene.json → Babylon 场景 + 遥测绑定 + 事件。
// 数据入口：
//   1) 嵌入 ThingsBoard Widget 时，由 Widget 壳（iframe/尺寸/转发）postMessage 推送；
//   2) 独立调试：?demo=1 本地模拟数据；?debug=1 打开 Babylon Inspector；
//   3) ?scene=scenes/xxx.scene.json 可切换场景文件。
import {
  Engine,
  Scene,
  HighlightLayer,
  Color3,
  PointerEventTypes,
  Mesh,
  Vector3,
  Animation,
  CubicEase,
} from '@babylonjs/core';
import { loadScene } from './runtime/loadScene.js';
import { applyEnvironment, buildSceneFromJson, createCamera } from './runtime/buildScene.js';
import { BindingEngine, resolveBindingRules } from './runtime/bindings.js';
import { collectShaderBindEntities } from './runtime/shaderSource.js';
import { createSceneLabels } from './runtime/labels.js';
import { EventEngine } from './runtime/events.js';
import { ScriptSandbox } from './runtime/scriptSandbox.js';
import { TwinEngine } from './runtime/twins.js';
import { SelectionBus } from './runtime/selection.js';
import { UiLayer } from './runtime/ui2d.js';
import { startDemoFeed } from './runtime/demo.js';
import { fmtVal } from './runtime/format.js';
import { toBool } from './runtime/util.js';
import { preloadModels, MODEL_KINDS } from './runtime/models.js';
import { ClipEngine, AnnotationLayer, TourPlayer, EffectsEngine } from './runtime/aux3d.js';
import { PostFxEngine } from './runtime/postFx.js';
import { TimelineEngine } from './runtime/timeline.js';
import { OrchestrationEngine } from './runtime/orchestration.js';
import { initOrchestrationDebug } from './runtime/orchDebug.js';
import { loadRuntimeConfig } from './runtime/config.js';
import { detectRenderQuality, normalizeRenderQuality } from './runtime/lighting.js';
import './runtime/ui2d.css';

const params = new URLSearchParams(location.search);
const runtimeConfig = await loadRuntimeConfig();
const sceneUrl = params.get('scene') || runtimeConfig.defaultScene || 'scenes/factory.scene.json';

// ======== 基础场景 ========
const canvas = document.getElementById('renderCanvas');
// WebGL 不可用时给出明确提示（否则表现为「一片空白」，难以定位）
let engine;
try {
  engine = new Engine(canvas, true, { antialias: true, stencil: true }, true);
} catch (err) {
  showFatal(new Error('当前浏览器无法创建 WebGL 上下文（可能未启用硬件加速）：' + (err && err.message ? err.message : err)));
  throw err;
}
const scene = new Scene(engine);

let sceneJson;
try {
  ({ json: sceneJson } = await loadScene(sceneUrl));
} catch (err) {
  showFatal(err);
  throw err;
}

// 模型预加载（M2）：gltf/obj/stl/fbx 容器缓存 + ply/pcd/las 点云解析（按 maxPoints 抽样）；失败走占位兜底
await preloadModels(scene, sceneJson);

// ③ 渲染质量档位：取值 low / medium / high / auto。
// 优先级：URL ?renderQuality > scene.json environment.renderQuality > 默认 high；auto 按设备能力自适应。
let requestedRenderQuality = (() => {
  const fromUrl = params.get('renderQuality');
  if (fromUrl) return normalizeRenderQuality(fromUrl, 'high');
  const fromScene = sceneJson.environment && sceneJson.environment.renderQuality;
  return normalizeRenderQuality(fromScene, 'high');
})();
let detectedRenderQuality = requestedRenderQuality === 'auto' ? detectRenderQuality() : null;
let renderQuality = detectedRenderQuality ? detectedRenderQuality.quality : requestedRenderQuality;
let renderPublishReady = false;
const envResult = applyEnvironment(scene, sceneJson.environment, {
  quality: renderQuality,
  onRenderChange: () => { if (renderPublishReady) publishRenderState(); },
});
const glow = envResult.glow;
const sceneCamera = createCamera(scene, canvas, sceneJson.camera || {});

const { roots, entityRoots } = buildSceneFromJson(scene, sceneJson);
const rules = resolveBindingRules(sceneJson, scene);
const uiComponents = (sceneJson.ui && sceneJson.ui.components) || [];
const uiEntityNames = uiComponents.flatMap((c) => (c.bindings || []).map((b) => b.entity)).filter(Boolean);
const sceneEntityNames = [...entityRoots.values()].map((r) => r.entity);

// ======== P3-M1 孪生体语义层（可选加载，404 时保持既有行为） ========
let twinEventCount = 0;
function handleTwinEvent(evt) {
  twinEventCount++;
  document.body.dataset.twinEvents = String(twinEventCount);
  try {
    document.body.dataset.twinLastEvent = JSON.stringify({
      instanceId: evt.instanceId,
      eventId: evt.event && evt.event.id,
      value: evt.value,
      message: evt.message,
      ts: evt.ts,
    });
  } catch (_) { /* ignore */ }
  showToast(`孪生体 · ${evt.message}`, (evt.event && evt.event.level) || 'warning', 5000);
}

function stripTwinRef(name) {
  const text = String(name || '');
  const full = /^twin:\/\/([^/]+)/.exec(text);
  if (full) return full[1];
  if (text.toLowerCase().startsWith('twin:')) return text.slice(5);
  return null;
}

function collectTwinRefs(bindingRules, components) {
  const ids = new Set();
  for (const r of bindingRules || []) {
    const id = stripTwinRef(r.entity);
    if (id) ids.add(id);
  }
  for (const c of components || []) {
    for (const b of c.bindings || []) {
      const id = stripTwinRef(b.entity);
      if (id) ids.add(id);
    }
  }
  return ids;
}

async function loadTwinEngine() {
  try {
    const res = await fetch('twins/twins.json', { cache: 'no-cache' });
    if (!res.ok) {
      if (res.status !== 404) console.warn('[twin] bundle 加载失败: HTTP', res.status);
      return null;
    }
    const bundle = await res.json();
    const engine = new TwinEngine(bundle, { onEvent: handleTwinEvent });
    console.info('[twin] 已加载孪生体:', engine.typeCount, '类型 ·', engine.instanceCount, '实例');
    return engine;
  } catch (err) {
    console.warn('[twin] 孪生体 bundle 解析失败，已跳过:', err && err.message);
    return null;
  }
}

const twinEngine = await loadTwinEngine();
const twinActiveIds = collectTwinRefs(rules, uiComponents);
if (twinEngine) twinEngine.setActiveIds(twinActiveIds);
const twinEntityNames = twinEngine ? twinEngine.entityAliases() : [];

const shaderBindEntityNames = collectShaderBindEntities(sceneJson);
const entityNames = [...new Set([...sceneEntityNames, ...uiEntityNames, ...twinEntityNames, ...shaderBindEntityNames])];

// ======== P2.5-M1 选中总线（3D / 2D / 脚本统一选中状态） ========
const selectionBus = new SelectionBus({ roots, entityRoots, twinEngine });
// 孪生体运动学：未显式指定 initial.position 的实例从场景节点当前位置起步
if (twinEngine) twinEngine.adoptNodePositions((id) => roots.get(id));
let events = null;
let orchestration = null;
let timeline = null;
let selectedEntity = null;
let triggerRuns = 0;

// v1.7：动画时间线统计（load/click/select 触发次数 + 状态快照，供无头验证读取）
function publishAnimationStats(lastType = '', lastId = '') {
  const b = document.body.dataset;
  b.animations = String(timeline ? timeline.animations.length : 0);
  b.animationRuns = String(timeline ? timeline.runs : 0);
  b.animationFinishes = String(timeline ? timeline.finishes : 0);
  b.animationTriggerRuns = String(triggerRuns);
  if (lastType) b.animationLast = JSON.stringify({ type: lastType, id: lastId, ts: Date.now() });
  if (timeline) {
    const dbg = timeline.debug();
    b.animationState = JSON.stringify(dbg.states.slice(0, 16));
    b.animationMarkerRuns = String(timeline.markerRuns || 0);
    b.animationMarkersFired = JSON.stringify(dbg.markersFired || []);
  }
}

const highlight = new HighlightLayer('highlight', scene);
const eventHighlight = new HighlightLayer('eventHighlight', scene);
const eventFlashTimers = new Map();

function flashHighlight(ctx = {}, action = {}) {
  let root = null;
  if (ctx.nodeId && roots.has(ctx.nodeId)) root = roots.get(ctx.nodeId);
  else if (ctx.entity) {
    const rec = entityRoots.get(String(ctx.entity).toLowerCase());
    if (rec) root = rec.root;
  }
  if (!root) return;
  const meshes = [];
  if (root instanceof Mesh) meshes.push(root);
  for (const m of root.getChildMeshes()) {
    if (m instanceof Mesh) meshes.push(m);
  }
  const color = Color3.FromHexString(action.color || '#ffb454');
  for (const m of meshes) eventHighlight.addMesh(m, color);
  const key = ctx.nodeId || ctx.entity || 'event';
  clearTimeout(eventFlashTimers.get(key));
  eventFlashTimers.set(key, setTimeout(() => {
    for (const m of meshes) eventHighlight.removeMesh(m);
    eventFlashTimers.delete(key);
  }, action.ttlMs ?? 2000));
}

// ======== 浮动标签（ui.overlays） ========
const labelEntries = createSceneLabels(scene, sceneJson, roots, glow);
const labelsByEntity = new Map();
for (const entry of labelEntries) {
  if (!entry.entity) continue;
  const key = entry.entity.toLowerCase();
  if (!labelsByEntity.has(key)) labelsByEntity.set(key, []);
  labelsByEntity.get(key).push(entry);
}

function labelTitle(entity) {
  const entries = labelsByEntity.get(String(entity || '').toLowerCase());
  if (entries && entries.length) return entries[0].overlay.title || entity;
  return entity || '';
}

function updateLabels(entity, values) {
  const entries = labelsByEntity.get(String(entity).toLowerCase());
  if (!entries) return;
  for (const entry of entries) {
    const { overlay, label } = entry;
    const keys = overlay.keys && overlay.keys.length ? overlay.keys : Object.keys(values);
    const line = keys
      .filter((k) => values[k] !== undefined)
      .map((k) => fmtVal(k, values[k]))
      .join(' · ') || '--';
    label.draw(overlay.title || entity, line);
    // 供无头验证读取（标签为 canvas 纹理，DOM 无法直接断言）
    entry.lastLine = line;
    entry.lastValues = values;
  }
}

// ======== 对象选中（SelectionBus 驱动 HUD + 3D 高亮） ========
function selectionRoot(sel) {
  if (!sel) return null;
  if (sel.nodeId && roots.has(sel.nodeId)) return roots.get(sel.nodeId);
  if (sel.entity) {
    const rec = entityRoots.get(String(sel.entity).toLowerCase());
    if (rec) return rec.root;
  }
  return null;
}

function selectionNodeDef(sel) {
  if (!sel || !sel.nodeId) return null;
  return (sceneJson.nodes || []).find((n) => n.id === sel.nodeId) || null;
}

function selectionLabel(sel) {
  if (!sel) return '';
  if (sel.twinId && twinEngine) {
    const inst = twinEngine.getInstance(sel.twinId);
    if (inst) return inst.name || labelTitle(inst.deviceName) || sel.twinId;
  }
  if (sel.entity) {
    const title = labelTitle(sel.entity);
    if (title) return title;
  }
  const def = selectionNodeDef(sel);
  return (def && (def.name || def.id)) || sel.nodeId || sel.entity || '';
}

function selectionValues(sel) {
  if (!sel) return {};
  if (sel.twinId && twinEngine) return twinEngine.getValues(sel.twinId) || {};
  if (selectedEntity) return bindingEngine.getValues(selectedEntity);
  return {};
}

function applySelection(sel) {
  highlight.removeAllMeshes();
  selectedEntity = sel ? (sel.dataEntity || (sel.twinId ? null : sel.entity) || null) : null;
  const inspector = document.getElementById('inspector');
  if (!inspector) return;
  if (!sel) {
    inspector.classList.remove('show');
    document.body.dataset.selectionLabel = '';
    return;
  }
  const root = selectionRoot(sel);
  if (!root) {
    inspector.classList.remove('show');
    document.body.dataset.selectionLabel = selectionLabel(sel);
    return;
  }
  inspector.classList.add('show');
  const label = selectionLabel(sel);
  document.getElementById('inspName').textContent = label;
  document.body.dataset.selectionLabel = label;
  const meshes = [];
  if (root instanceof Mesh) meshes.push(root);
  for (const m of root.getChildMeshes()) {
    if (m instanceof Mesh) meshes.push(m);
  }
  for (const m of meshes) highlight.addMesh(m, Color3.FromHexString('#4fd1ff'));
  renderInspector(sel);
}

function renderInspector(sel) {
  const current = sel || selectionBus.get();
  if (!current) return;
  const el = document.getElementById('inspValues');
  if (!el) return;
  const values = selectionValues(current);
  const entries = Object.entries(values);
  if (!entries.length) {
    const def = selectionNodeDef(current);
    const rows = [];
    if (def) rows.push(`<div class="kv"><span class="k">节点</span><span class="v">${escapeHtml(def.id)}（${escapeHtml(def.kind || '—')}）</span></div>`);
    if (current.entity) rows.push(`<div class="kv"><span class="k">实体</span><span class="v">${escapeHtml(current.entity)}</span></div>`);
    if (current.twinId) rows.push(`<div class="kv"><span class="k">孪生体</span><span class="v">${escapeHtml(current.twinId)}</span></div>`);
    rows.push('<div class="kv"><span class="k">状态</span><span class="v">等待数据…</span></div>');
    el.innerHTML = rows.join('');
    return;
  }
  el.innerHTML = entries
    .map(([k, v]) => {
      const alarm = k === 'alarm' && toBool(v);
      return `<div class="kv"><span class="k">${escapeHtml(k)}</span><span class="v ${alarm ? 'alarm' : ''}">${escapeHtml(fmtVal(k, v))}</span></div>`;
    })
    .join('');
}

// 兼容旧 API：select('Pump-01') / select(null)
function select(entity) {
  if (entity === null || entity === undefined || entity === '') {
    return selectionBus.clear({ source: 'api' });
  }
  return selectionBus.select(entity, { source: 'api' });
}

// 相机聚焦动画（flyTo 动作 / 外部 API）
let flyCount = 0;
function resolveFlyRoot(target) {
  if (!target) return null;
  if (typeof target === 'object') {
    if (target.nodeId && roots.has(target.nodeId)) return { nodeId: target.nodeId, root: roots.get(target.nodeId) };
    if (target.entity) {
      const rec = entityRoots.get(String(target.entity).toLowerCase());
      if (rec) return { nodeId: rec.nodeId, root: rec.root };
    }
    return null;
  }
  const hit = selectionBus.resolve(target);
  if (hit && hit.nodeId && roots.has(hit.nodeId)) return { nodeId: hit.nodeId, root: roots.get(hit.nodeId) };
  return null;
}

// 释放镜头：停止相机动画（不回退到静息值），可选停止内置漫游
function releaseCameraAnimations(ids = null) {
  if (timeline) {
    const list = Array.isArray(ids) && ids.length ? ids : null;
    for (const a of timeline.animations) {
      if (list ? !list.includes(a.id) : !(a.tracks || []).some((t) => t.kind === 'camera')) continue;
      timeline.stop(a.id, { restore: false });
    }
  }
  if (aux.tour && aux.tour.playing) aux.tour.stop();
}

function flyTo(target, action = {}) {
  const hit = resolveFlyRoot(target);
  if (!hit || !sceneCamera) return false;
  let min;
  let max;
  try {
    ({ min, max } = hit.root.getHierarchyBoundingVectors(true));
  } catch (_) {
    return false;
  }
  const center = Vector3.Center(min, max);
  const size = Math.max(1, max.subtract(min).length());
  const factor = Number.isFinite(Number(action.radiusFactor)) ? Math.max(0.2, Number(action.radiusFactor)) : 1.8;
  const radius = Math.max(4, size * factor);
  const duration = Math.min(10000, Math.max(100, Number(action.durationMs) || 900));
  const frames = Math.max(1, Math.round((duration / 1000) * 60));
  const ease = new CubicEase();
  ease.setEasingMode(Animation.EASINGMODE_EASEINOUT);

  scene.stopAnimation(sceneCamera);
  if (aux.tour && aux.tour.playing) aux.tour.stop();

  const targetAnim = new Animation(
    'dt-fly-target', 'target', 60, Animation.ANIMATIONTYPE_VECTOR3, Animation.ANIMATIONLOOPMODE_CONSTANT,
  );
  targetAnim.setKeys([
    { frame: 0, value: sceneCamera.target.clone() },
    { frame: frames, value: center },
  ]);
  targetAnim.setEasingFunction(ease);
  const radiusAnim = new Animation(
    'dt-fly-radius', 'radius', 60, Animation.ANIMATIONTYPE_FLOAT, Animation.ANIMATIONLOOPMODE_CONSTANT,
  );
  radiusAnim.setKeys([
    { frame: 0, value: sceneCamera.radius },
    { frame: frames, value: radius },
  ]);
  radiusAnim.setEasingFunction(ease);

  flyCount++;
  document.body.dataset.flyCount = String(flyCount);
  document.body.dataset.flyTarget = hit.nodeId;
  document.body.dataset.flyRadius = String(Math.round(radius * 100) / 100);
  document.body.dataset.flying = '1';
  scene.beginDirectAnimation(sceneCamera, [targetAnim, radiusAnim], 0, frames, false, 1, () => {
    document.body.dataset.flying = '0';
    document.body.dataset.flyTargetFinal = hit.nodeId;
  });
  return true;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ======== 2D 自由画布（ui.canvas / ui.components） ========
const uiRoot = document.getElementById('uiRoot');
const uiLayer = uiRoot ? new UiLayer(uiRoot, sceneJson, {
  // P2.5-M1：2D 组件 click/hover → 事件引擎（selectNode/highlightNode/flyTo/toast/script）
  // v1.9：同一事件并行进入编排引擎（编排与旧组件事件共存，互不改写）
  onComponentEvent: (payload) => {
    if (events) events.handleComponentEvent(payload.component, payload);
    if (orchestration) orchestration.handleComponent(payload);
  },
}) : null;
if (uiLayer && uiLayer.config.mode === 'screen') {
  document.body.classList.add('ui-screen');
}

// ======== 3D 辅助：剖切 / 标注 / 相机漫游 / 粒子特效（schema v1.2） ========
const annoHost = document.getElementById('annoRoot');
const aux = {
  clipping: new ClipEngine(scene),
  annotations: annoHost ? new AnnotationLayer(scene, roots, annoHost, sceneJson, sceneCamera) : null,
  tour: new TourPlayer(scene, sceneCamera, sceneJson.tour || {}),
  effects: new EffectsEngine(scene, roots, sceneJson),
  postFx: new PostFxEngine(scene),
};
aux.clipping.apply(sceneJson.clipping || {}, roots);
aux.postFx.apply(sceneJson.postProcessing || {});
// ②粒子增强：URL ?fxQuality=low 强制低质量档位（容量/发射率减半）
const initialFxQuality = params.get('fxQuality');
if (initialFxQuality === 'low' || initialFxQuality === 'high') aux.effects.setQuality(initialFxQuality);

// ③ 光照/阴影/渲染质量：dataset 发布 + 运行时档位切换（不写场景）
function publishRenderState() {
  const info = (scene.metadata && scene.metadata.render) || {};
  document.body.dataset.renderQuality = renderQuality;
  document.body.dataset.renderQualityRequested = requestedRenderQuality;
  if (detectedRenderQuality) {
    try { document.body.dataset.renderDevice = JSON.stringify(detectedRenderQuality.caps); } catch (_) { /* ignore */ }
  }
  document.body.dataset.shadows = info.shadows ? JSON.stringify(info.shadows) : 'off';
  document.body.dataset.pointShadows = info.pointShadows ? JSON.stringify(info.pointShadows) : 'off';
  document.body.dataset.ibl = info.ibl && info.ibl.enabled ? JSON.stringify(info.ibl) : 'off';
  document.body.dataset.lights = JSON.stringify(info.lights || {});
  document.body.dataset.glow = info.glow ? JSON.stringify(info.glow) : 'off';
  const pp = aux.postFx.state();
  document.body.dataset.postFx = pp.active ? JSON.stringify(pp) : 'off';
}
aux.render = {
  get quality() { return renderQuality; },
  get requestedQuality() { return requestedRenderQuality; },
  setQuality(q) {
    const req = normalizeRenderQuality(q, 'high');
    requestedRenderQuality = req;
    detectedRenderQuality = req === 'auto' ? detectRenderQuality() : null;
    renderQuality = detectedRenderQuality ? detectedRenderQuality.quality : req;
    const res = applyEnvironment(scene, sceneJson.environment, {
      quality: renderQuality,
      onRenderChange: () => publishRenderState(),
    });
    // 环境重建会新建 GlowLayer，需重新排除标签面片
    if (res.glow) for (const entry of labelEntries) { const plane = entry.label?.plane; if (plane) res.glow.addExcludedMesh(plane); }
    aux.postFx.setQuality(renderQuality);
    publishRenderState();
    return this.state();
  },
  state() {
    const info = (scene.metadata && scene.metadata.render) || {};
    return {
      quality: renderQuality,
      requestedQuality: requestedRenderQuality,
      ibl: info.ibl || null,
      shadows: info.shadows || null,
      pointShadows: info.pointShadows || null,
      glow: info.glow || null,
      lights: info.lights || {},
      postFx: aux.postFx.state(),
    };
  },
};
aux.postFx.setQuality(renderQuality);
publishRenderState();
renderPublishReady = true;

const tourBtn = document.getElementById('tourBtn');
if (tourBtn && aux.tour.canPlay) {
  // CSS 默认 display:none，需显式覆盖（style.display = '' 会回落到样式表）
  tourBtn.style.display = 'block';
  tourBtn.addEventListener('click', () => {
    if (aux.tour.playing) aux.tour.stop();
    else aux.tour.play();
  });
}
scene.onBeforeRenderObservable.add(() => {
  if (tourBtn && tourBtn.style.display !== 'none') {
    tourBtn.textContent = aux.tour.playing ? '■ 停止漫游' : `▶ 漫游 (${aux.tour.points.length})`;
  }
});

// ======== 绑定引擎 & 事件 ========
const scriptSandbox = new ScriptSandbox({ timeoutMs: 2000 });

const bindingEngine = new BindingEngine(scene, rules, {
  entityNames,
  onEntityData: (entity, values) => {
    updateLabels(entity, values);
    if (uiLayer) uiLayer.push(entity, values);
    const sel = selectionBus.get();
    if (sel) {
      const lower = String(entity || '').toLowerCase();
      if ((selectedEntity && String(selectedEntity).toLowerCase() === lower)
        || (sel.twinId && lower === `twin:${String(sel.twinId).toLowerCase()}`)) {
        renderInspector();
      }
    }
    // 孪生体伪实体（twin:<id> / twin://<id>）只用于显示/绑定，不再触发场景遥测事件
    if (events && !String(entity).toLowerCase().startsWith('twin:')) events.handleTelemetry(entity, values);
    // v1.9：遥测编排触发器（同样跳过孪生体伪实体）
    if (orchestration && !String(entity).toLowerCase().startsWith('twin:')) {
      orchestration.handleTelemetry(entity, values);
    }
  },
});
// 着色器 uniform 数据绑定（customShader 每帧从 BindingEngine 取值写入 uniform）
scene.__dtBindingEngine = bindingEngine;

// ======== v1.7 动画时间线（load/click/select/script 触发） ========
timeline = new TimelineEngine({
  scene,
  sceneJson,
  roots,
  camera: sceneCamera,
  onEvent: (type, payload) => {
    if (type === 'play' || type === 'finish' || type === 'error') {
      publishAnimationStats(type === 'play' ? 'play' : type, (payload && payload.id) || '');
    } else if (type === 'marker') {
      // v2：动画标记动作（由 events 引擎执行 toast/highlight/playAnimation/script 等）
      publishAnimationStats('marker', (payload && payload.id) || '');
      if (events && payload && Array.isArray(payload.actions)) {
        try {
          events._runActions(payload.actions, {
            triggerType: 'marker',
            entity: null,
            nodeId: null,
            key: null,
            value: payload.t,
            marker: { id: payload.id, name: payload.name, t: payload.t },
          });
        } catch (e) {
          console.warn('[timeline] marker 动作执行失败:', e);
        }
      }
      publishAnimationStats();
    }
  },
});

// 选中总线订阅：HUD 详情 + 2D 跟随组件刷新（3D 点击 / 2D 事件 / 脚本共享）
selectionBus.subscribe((sel) => {
  applySelection(sel);
  if (uiLayer) uiLayer.setSelection(sel);
  // v1.7：选中触发器动画
  if (timeline) {
    const runs = timeline.handleSelect(sel);
    if (runs) {
      triggerRuns += runs;
      publishAnimationStats('select', sel ? (sel.nodeId || sel.entity || '') : '');
    }
  }
  // v1.9：选中编排触发器
  if (orchestration) orchestration.handleSelection(sel);
});

events = new EventEngine({
  sceneJson,
  roots,
  selectionBus,
  onPick: ({ nodeId, entity }) => selectionBus.select({ nodeId, entity }, { source: '3d' }),
  onSelect: (entity) => selectionBus.select(entity, { source: 'event' }),
  onSelectNode: ({ nodeId, entity }) => selectionBus.select({ nodeId, entity }, { source: 'event' }),
  onClear: () => selectionBus.clear({ source: 'event' }),
  onFlyTo: (hit, action) => flyTo(hit, action),
  onToast: showToast,
  onHighlight: flashHighlight,
  getLabel: (entity) => labelTitle(entity || ''),
  // v1.7：事件动作 / 脚本动作 → 动画时间线
  onPlayAnimation: (id, opts) => {
    if (!timeline) return;
    if (timeline.playByAction(id, opts)) publishAnimationStats('action', id);
  },
  onStopAnimations: (ids) => releaseCameraAnimations(ids),
  // ②粒子增强：事件动作 / 脚本动作 → 粒子特效控制
  onEffect: (action) => { aux.effects.runAction(action); },
  // P2-M3：脚本动作 → Web Worker 沙箱（只读快照 + 受控动作回主线程应用）
  sandbox: scriptSandbox,
  getSnapshot: () => bindingEngine.allValues(),
  getNodes: () => (sceneJson.nodes || []).map((n) => ({
    id: n.id,
    kind: n.kind,
    entityRef: n.entityRef || null,
    visible: n.visible !== false,
  })),
  getSelection: () => selectionBus.get(),
});

// ======== v1.9 事件编排引擎（变量 + 触发器 + 条件/分支/延时/序列/emit/脚本） ========
orchestration = new OrchestrationEngine({
  sceneJson,
  roots,
  selectionBus,
  uiLayer,
  sandbox: scriptSandbox,
  onSelect: (entity) => selectionBus.select(entity, { source: 'orchestration' }),
  onSelectNode: ({ nodeId, entity }) => selectionBus.select({ nodeId, entity }, { source: 'orchestration' }),
  onClear: () => selectionBus.clear({ source: 'orchestration' }),
  onFlyTo: (hit, action) => flyTo(hit, action),
  onToast: showToast,
  onHighlight: flashHighlight,
  getLabel: (entity) => labelTitle(entity || ''),
  onPlayAnimation: (id, opts) => {
    if (!timeline) return;
    if (timeline.playByAction(id, opts)) publishAnimationStats('action', id);
  },
  onStopAnimations: (ids) => releaseCameraAnimations(ids),
  // ②粒子增强：编排动作 / 脚本动作 → 粒子特效控制（含 valueExpr 遥测映射）
  onEffect: (action) => { aux.effects.runAction(action); },
  getSnapshot: () => bindingEngine.allValues(),
  getNodes: () => (sceneJson.nodes || []).map((n) => ({
    id: n.id,
    kind: n.kind,
    entityRef: n.entityRef || null,
    visible: n.visible !== false,
  })),
  getSelection: () => selectionBus.get(),
});

function pickMeta(picked) {
  let cur = picked;
  while (cur) {
    if (cur.metadata && cur.metadata.nodeId) return cur.metadata;
    cur = cur.parent;
  }
  return null;
}

let lastHoverAt = 0;
scene.onPointerObservable.add((pi) => {
  // 左键按下即释放镜头：相机动画播放期间每帧覆盖镜头，会吞掉手动拖拽
  if (pi.type === PointerEventTypes.POINTERDOWN && pi.event && pi.event.button === 0) {
    releaseCameraAnimations();
  }
  if (pi.type === PointerEventTypes.POINTERMOVE) {
    // v1.9：3D 悬停编排触发器（节流拾取；进入新节点时触发一次）
    if (!orchestration) return;
    const now = performance.now();
    if (now - lastHoverAt < 120) return;
    lastHoverAt = now;
    const meta = pickMeta(pi.pickInfo && pi.pickInfo.pickedMesh);
    if (meta) orchestration.handleHover({ nodeId: meta.nodeId, entity: meta.entityName, kind: meta.kind });
    else orchestration.handleHoverEnd();
    return;
  }
  if (pi.type !== PointerEventTypes.POINTERPICK) return;
  events.handleClick(pi.pickInfo);
  const meta = pickMeta(pi.pickInfo && pi.pickInfo.pickedMesh);
  if (!meta) return;
  // v1.9：点击编排触发器
  if (orchestration) orchestration.handleClick({ nodeId: meta.nodeId, entity: meta.entityName, kind: meta.kind });
  // v1.7：点击触发动画（与 click 事件规则并行）
  if (!timeline) return;
  const runs = timeline.handleClick({ nodeId: meta.nodeId, entity: meta.entityName, kind: meta.kind });
  if (runs) {
    triggerRuns += runs;
    publishAnimationStats('click', meta.nodeId || meta.entityName || '');
  }
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') select(null);
});

// ======== Toast（events → toast 动作） ========
let toastTimer = null;
function showToast(text, level = 'info', ttl = 4000) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = text;
  el.style.color = level === 'error' ? '#ff5d5d' : level === 'warning' ? '#ffb454' : '#d7e3f4';
  el.classList.add('show');
  document.body.dataset.toast = JSON.stringify({ text: String(text), level, ts: Date.now() });
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ttl);
}

// ======== 数据接入 & 状态 ========
let lastDataAt = 0;
let dataSource = null; // 'tb' | 'demo'

const dotEl = document.getElementById('dot');
const statusEl = document.getElementById('statusText');

function syncTwinKinematics() {
  if (!twinEngine) return;
  for (const rec of twinEngine.instances || []) {
    const kin = rec.kin;
    if (!kin || !kin.pos || !kin.stepped || !rec.sceneNode) continue;
    if (kin.def && kin.def.syncNode === false) continue;
    const root = roots.get(rec.sceneNode);
    if (!root || !root.position) continue;
    root.position.x = kin.pos[0];
    root.position.y = kin.pos[1];
    root.position.z = kin.pos[2];
    if (root.rotation) root.rotation.y = ((kin.yaw || 0) * Math.PI) / 180;
  }
}

function ingestEntities(entities, source) {
  const augmented = twinEngine ? twinEngine.ingest(entities) : entities;
  syncTwinKinematics();
  const matched = bindingEngine.ingest(augmented);
  if (!matched) return;
  if (twinEngine) {
    const snap = twinEngine.valuesSnapshot();
    const ids = Object.keys(snap);
    if (ids.length) {
      try {
        document.body.dataset.twinLast = JSON.stringify({ id: ids[0], values: snap[ids[0]] });
      } catch (_) { /* ignore */ }
    }
  }
  lastDataAt = performance.now();
  dataSource = source;
  refreshStatus();
}

function refreshStatus() {
  if (!lastDataAt) {
    dotEl.className = 'dot';
    statusEl.textContent = '等待遥测数据…';
    return;
  }
  const dt = performance.now() - lastDataAt;
  if (dt < 8000) {
    dotEl.className = 'dot ' + (dataSource === 'demo' ? 'demo' : 'live');
    statusEl.textContent = dataSource === 'demo' ? '本地模拟数据（demo）' : 'ThingsBoard 实时遥测';
  } else if (dt < 30000) {
    dotEl.className = 'dot stale';
    statusEl.textContent = '数据延迟…';
  } else {
    dotEl.className = 'dot';
    statusEl.textContent = '数据中断';
  }
}
setInterval(refreshStatus, 1000);

// ThingsBoard Widget 壳 → iframe 消息通道（协议：{ type:'tb-telemetry', entities }）
window.addEventListener('message', (ev) => {
  const d = ev.data;
  if (d && typeof d === 'object' && d.type === 'tb-telemetry' && d.entities) {
    ingestEntities(d.entities, 'tb');
  }
});

// 通知宿主（Widget 壳）Runtime 已就绪
if (window.parent && window.parent !== window) {
  try {
    window.parent.postMessage({ type: 'twin-ready' }, '*');
  } catch (_) { /* ignore */ }
}

// ======== 本地演示模式（?demo=1），用于脱离 ThingsBoard 验证动画/2D 组件 ========
function startDemo() {
  console.info('[demo] 本地模拟数据已启动');
  startDemoFeed((entities) => ingestEntities(entities, 'demo'));
}

if (params.get('embed') === '1') {
  // 嵌入 ThingsBoard Widget 时精简 HUD
  document.body.classList.add('embed');
}
const demoParam = params.get('demo');
if (demoParam === '1' || (demoParam !== '0' && runtimeConfig.demo === true)) {
  startDemo();
}

// ======== Studio Play 模式消息通道（P4-M3，父窗口 = Studio PlayOverlay） ========
// 协议：父 → dt-play-ping / dt-play-pause / dt-play-resume；本页 → dt-play-stats
document.body.dataset.dtPaused = '0';
function playStats() {
  return {
    sceneId: sceneJson.id || '',
    version: sceneJson.version ?? null,
    animationRuns: timeline ? timeline.runs : 0,
    animationFinishes: timeline ? timeline.finishes : 0,
    animationMarkerRuns: timeline ? timeline.markerRuns : 0,
    orchestrationRuns: orchestration ? orchestration.runCount : 0,
    orchestrationErrors: orchestration ? orchestration.errorCount : 0,
    variables: orchestration ? orchestration.variables.snapshot() : {},
    paused: document.body.dataset.dtPaused === '1',
    ready: document.body.dataset.sceneReady === '1',
  };
}
function replyPlayStats() {
  if (!window.parent || window.parent === window) return;
  try { window.parent.postMessage({ type: 'dt-play-stats', stats: playStats() }, '*'); } catch (_) { /* ignore */ }
}
window.addEventListener('message', (ev) => {
  const d = ev.data;
  if (!d || typeof d !== 'object') return;
  if (d.type === 'dt-play-ping') {
    replyPlayStats();
  } else if (d.type === 'dt-play-pause') {
    // 停渲染循环 → onBeforeRenderObservable 不再触发，动画/绑定全部冻结
    engine.stopRenderLoop();
    document.body.dataset.dtPaused = '1';
    replyPlayStats();
  } else if (d.type === 'dt-play-resume') {
    if (document.body.dataset.dtPaused === '1') {
      document.body.dataset.dtPaused = '0';
      lastFrame = performance.now();
      engine.runRenderLoop(() => scene.render());
    }
    replyPlayStats();
  } else if (d.type === 'dt-play-orch-logs') {
    replyPlayOrch({
      requestId: d.requestId,
      logs: orchestration ? orchestration.logs.slice(-20) : [],
      variables: orchestration ? orchestration.variables.snapshot() : {},
      runs: orchestration ? orchestration.runCount : 0,
      errors: orchestration ? orchestration.errorCount : 0,
    });
  } else if (d.type === 'dt-play-orch-trigger' && orchestration) {
    const run = orchestration.triggerById(d.orchestrationId, d.context || {});
    Promise.resolve(run && run.promise).then(() => {
      replyPlayOrch({
        requestId: d.requestId,
        triggered: !!run,
        logs: orchestration.logs.slice(-5),
        variables: orchestration.variables.snapshot(),
      });
    });
  } else if (d.type === 'dt-play-orch-custom' && orchestration) {
    orchestration.emitCustomAndWait(String(d.name || ''), d.detail ?? null, 0).then(() => {
      replyPlayOrch({
        requestId: d.requestId,
        logs: orchestration.logs.slice(-5),
        variables: orchestration.variables.snapshot(),
      });
    });
  }
});

function replyPlayOrch(payload) {
  if (!window.parent || window.parent === window) return;
  try { window.parent.postMessage({ type: 'dt-play-orch-result', ...payload }, '*'); } catch (_) { /* ignore */ }
}

// ======== 渲染循环 ========
let lastFrame = performance.now();
scene.onBeforeRenderObservable.add(() => {
  const now = performance.now();
  const dt = Math.min(100, now - lastFrame);
  lastFrame = now;
  bindingEngine.update(dt, now);
  if (timeline) timeline.update(dt);
});

engine.runRenderLoop(() => scene.render());
window.addEventListener('resize', () => engine.resize());

// ======== 调试模式：Babylon Inspector（?debug=1） ========
if (params.get('debug') === '1') {
  try {
    await import('@babylonjs/inspector');
    await scene.debugLayer.show({
      embedMode: false,
      overlay: true,
      showExplorer: true,
      showInspector: true,
    });
    document.body.dataset.debug = '1';
    console.info('[runtime] Babylon Inspector 已开启（选中/变换/材质可调）');
  } catch (e) {
    console.error('[runtime] Babylon Inspector 加载失败:', e);
  }
}

// ======== 运行时自检信息（供无头 Chrome 验证 / 控制台调试） ========
const gltfDefs = (sceneJson.nodes || []).filter((n) => n.kind === 'gltf');
let gltfLoaded = 0;
for (const def of gltfDefs) {
  const r = roots.get(def.id);
  if (r && r.metadata && r.metadata.gltfFallback === false) gltfLoaded++;
}
const clipState = aux.clipping.state();
document.body.dataset.sceneReady = '1';
document.body.dataset.sceneId = sceneJson.id;
// 首屏遮罩：场景就绪后淡出（弱网下用户能明确看到「正在加载」而不是白屏）
const bootOverlay = document.getElementById('bootOverlay');
if (bootOverlay) {
  bootOverlay.classList.add('hidden');
  setTimeout(() => bootOverlay.remove(), 600);
}
document.body.dataset.sceneUrl = sceneUrl;
document.body.dataset.nodes = String((sceneJson.nodes || []).length);
document.body.dataset.bindings = String(rules.length);
document.body.dataset.uiComponents = String(uiComponents.length);
document.body.dataset.uiMode = uiLayer ? uiLayer.config.mode : 'none';
document.body.dataset.gltfNodes = String(gltfDefs.length);
document.body.dataset.gltfLoaded = String(gltfLoaded);
// M2：多格式模型与点云统计（供无头验证 / 运维排查；modelKinds 形如 "gltf:3/3,obj:1/1,pointcloud:3/3"）
const modelStats = { total: 0, loaded: 0, fallback: 0, byKind: {}, pointcloud: { nodes: 0, loaded: 0, sampled: 0, total: 0 } };
for (const def of (sceneJson.nodes || [])) {
  if (!MODEL_KINDS.includes(def.kind)) continue;
  const r = roots.get(def.id);
  const ok = !!(r && r.metadata && r.metadata.modelFallback === false);
  const k = modelStats.byKind[def.kind] || (modelStats.byKind[def.kind] = { nodes: 0, loaded: 0 });
  k.nodes++;
  modelStats.total++;
  if (ok) { k.loaded++; modelStats.loaded++; }
  else if (r && r.metadata && r.metadata.modelFallback === true) modelStats.fallback++;
  if (def.kind === 'pointcloud') {
    modelStats.pointcloud.nodes++;
    const pc = r && r.metadata && r.metadata.pointCloud;
    if (ok && pc) {
      modelStats.pointcloud.loaded++;
      modelStats.pointcloud.sampled += pc.sampled || 0;
      modelStats.pointcloud.total += pc.total || 0;
    }
  }
}
document.body.dataset.modelNodes = String(modelStats.total);
document.body.dataset.modelLoaded = String(modelStats.loaded);
document.body.dataset.modelKinds = Object.entries(modelStats.byKind).map(([k, v]) => `${k}:${v.loaded}/${v.nodes}`).join(',');
document.body.dataset.pointcloudNodes = String(modelStats.pointcloud.nodes);
document.body.dataset.pointcloudLoaded = String(modelStats.pointcloud.loaded);
document.body.dataset.pointcloudPoints = String(modelStats.pointcloud.sampled);
document.body.dataset.pointcloudTotalPoints = String(modelStats.pointcloud.total);
document.body.dataset.clipping = clipState ? `${clipState.axis}@${clipState.position}${clipState.flip ? ' flip' : ''} (${clipState.scope})` : 'off';
document.body.dataset.annotations = String(aux.annotations ? aux.annotations.items.length : 0);
document.body.dataset.tourPoints = String(aux.tour.points.length);
document.body.dataset.effects = String(aux.effects.active.length);
// ③：统一发布渲染态（含节点构建后登记的阴影投影/接收计数）
publishRenderState();
document.body.dataset.materials = String((sceneJson.materials || []).length);
document.body.dataset.materialRefs = String((sceneJson.nodes || []).filter((n) => n.materialRef).length);
// P3-M1 孪生体统计（用于无头验证 / 运维排查）
const twinBindingCount = rules.filter((r) => String(r.entity || '').toLowerCase().startsWith('twin:')).length;
document.body.dataset.twinTypes = String(twinEngine ? twinEngine.typeCount : 0);
document.body.dataset.twinInstances = String(twinEngine ? twinEngine.instanceCount : 0);
document.body.dataset.twinBindings = String(twinBindingCount);
document.body.dataset.twinEvents = String(twinEventCount);
document.body.dataset.selectionVersion = String(selectionBus.version);
document.body.dataset.selectionSource = '';
// v1.7：动画时间线（先发布初始统计，再触发 load 动画）
publishAnimationStats();
const loadRuns = timeline.playLoadTriggers();
if (loadRuns) {
  triggerRuns += loadRuns;
  publishAnimationStats('load', '');
}
// v1.9：启动编排引擎（load 触发器 + interval 定时器）
orchestration.start();
if (params.get('orchdebug') === '1') initOrchestrationDebug(orchestration);
window.__DT_RUNTIME__ = {
  engine,
  scene,
  sceneJson,
  sceneUrl,
  config: runtimeConfig,
  roots,
  entityRoots,
  rules,
  labels: labelEntries,
  select,
  selectionBus,
  getSelection: () => selectionBus.get(),
  flyTo,
  events,
  orchestration,
  variables: orchestration.variables,
  timeline,
  bindingEngine,
  uiLayer,
  aux,
  sandbox: scriptSandbox,
  twinEngine,
  camera: sceneCamera,
  modelStats,
};

console.info(
  '[runtime] 场景就绪:',
  sceneJson.id,
  '· 节点', (sceneJson.nodes || []).length,
  '· 绑定规则', rules.length,
  '· 2D 组件', uiComponents.length,
);

// ======== 错误提示 ========
function showFatal(err) {
  console.error('[runtime] 场景加载失败', err);
  // 失败时把加载遮罩换成错误信息（而不是留一个转圈的遮罩）
  const overlay = document.getElementById('bootOverlay');
  const msg = (err && err.message) || String(err);
  if (overlay) {
    const card = overlay.querySelector('.boot-card');
    if (card) {
      const esc = String(msg).slice(0, 400).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
      card.innerHTML = '<div class="boot-title" style="color:#ff9d9d">场景加载失败</div>'
        + '<div class="boot-sub" style="color:#ffb9b9">' + esc + '</div>'
        + '<div class="boot-sub">若长时间无响应：请检查网络是否可访问静态资源，或改用本地部署（见仓库 README 快速开始）。</div>';
      overlay.querySelector('.boot-spinner')?.remove();
    }
    return;
  }
  const el = document.createElement('div');
  el.textContent = '场景加载失败：' + msg;
  Object.assign(el.style, {
    position: 'fixed', left: '50%', top: '40%', transform: 'translate(-50%, -50%)',
    maxWidth: '80%', padding: '16px 22px', zIndex: '99',
    background: 'rgba(40, 8, 12, .92)', border: '1px solid rgba(255, 93, 93, .5)',
    borderRadius: '8px', color: '#ff9d9d', font: '13px/1.6 "Microsoft YaHei", sans-serif',
    whiteSpace: 'pre-wrap',
  });
  document.body.appendChild(el);
  const status = document.getElementById('statusText');
  if (status) status.textContent = '场景加载失败';
}
