// Studio 的 Babylon 编辑视口：复用 Runtime 的 buildScene/环境/相机/3D 辅助，叠加高亮与 gizmo。
// P4-M3（Unity-like UX）：3D 多选（Shift/Ctrl 点选 + Shift 框选）、多对象 gizmo（平均枢轴）、
// Local/World、吸附、F 聚焦。scene schema 不变（v1.7）。
import {
  Engine,
  Scene,
  HighlightLayer,
  Color3,
  Color4,
  Mesh,
  MeshBuilder,
  GizmoManager,
  PointerEventTypes,
  Vector3,
  Matrix,
  Quaternion,
  TransformNode,
  StandardMaterial,
} from '@babylonjs/core';
import { applyEnvironment, buildSceneFromJson, createCamera } from '@viewer/src/runtime/buildScene.js';
import { preloadModels, isModelKind } from '@viewer/src/runtime/models.js';
import { clampPointSize } from '@viewer/src/runtime/pointcloud.js';
import { ClipEngine, AnnotationLayer, TourPlayer, EffectsEngine } from '@viewer/src/runtime/aux3d.js';
import { createMaterialFromDef, collectMeshes } from '@viewer/src/runtime/materials.js';
import { PostFxEngine } from '@viewer/src/runtime/postFx.js';
import { TimelineEngine } from '@viewer/src/runtime/timeline.js';

function findNodeRoot(mesh) {
  let cur = mesh;
  while (cur) {
    if (cur.metadata && cur.metadata.nodeId) return cur;
    cur = cur.parent;
  }
  return null;
}

function primaryMeshName(def) {
  switch (def.kind) {
    case 'procedural.motor':
    case 'procedural.pump':
      return `${def.id}.body`;
    case 'procedural.tank':
      return `${def.id}.shell`;
    case 'group':
    case 'grid':
      return null;
    default:
      return def.id;
  }
}
const r4 = (v) => Math.round(v * 10000) / 10000;

function applyMatCfg(mat, cfg) {
  if (cfg.baseColor && mat.diffuseColor) mat.diffuseColor = Color3.FromHexString(cfg.baseColor);
  if (cfg.emissiveColor && mat.emissiveColor) mat.emissiveColor = Color3.FromHexString(cfg.emissiveColor);
  if (cfg.specularColor && mat.specularColor) mat.specularColor = Color3.FromHexString(cfg.specularColor);
  if (typeof cfg.alpha === 'number') {
    mat.alpha = cfg.alpha;
    mat.backFaceCulling = cfg.alpha >= 1;
  }
}

function quatOf(root) {
  if (root.rotationQuaternion) return root.rotationQuaternion.clone();
  return Quaternion.FromEulerAngles(root.rotation.x, root.rotation.y, root.rotation.z);
}

function transformOf(root) {
  return {
    position: [r4(root.position.x), r4(root.position.y), r4(root.position.z)],
    rotation: [r4(root.rotation.x), r4(root.rotation.y), r4(root.rotation.z)],
    scaling: [r4(root.scaling.x), r4(root.scaling.y), r4(root.scaling.z)],
  };
}

export class EditorScene {
  constructor(canvas, callbacks = {}) {
    this.canvas = canvas;
    this.callbacks = callbacks;
    this.engine = new Engine(canvas, true, { antialias: true, stencil: true, preserveDrawingBuffer: true }, true);
    this.scene = new Scene(this.engine);
    this.scene.clearColor = new Color4(0.02, 0.03, 0.06, 1);
    this.camera = createCamera(this.scene, canvas, {});
    this.highlight = new HighlightLayer('studio-highlight', this.scene);
    // M5 仿真回放联动：独立于「选中高亮」的回放高亮（橙色），不改变选中 / gizmo 状态
    this.replayNodeId = null;
    this.replayColor = '#ffb347';
    this.replayHighlightMeshes = 0;
    this.gm = new GizmoManager(this.scene);
    this.gm.usePointerToAttachGizmos = false;
    this.gm.positionGizmoEnabled = true;
    this.gm.rotationGizmoEnabled = true;
    this.gm.scaleGizmoEnabled = true;
    this.gm.attachToNode(null);
    this.gizmoMode = 'move';
    this.transformSpace = 'world';
    this.snapEnabled = false;

    this.roots = new Map();
    this.defs = new Map();
    this.glow = null;
    this.shadow = null; // ③：方向光阴影生成器（重建环境时同步更新）
    this.renderQuality = 'high'; // ③：预览渲染质量档位（不写场景）
    this.onRenderChange = null; // ③：IBL 异步就绪回调（由 store 注入以刷新 dataset）
    this.editorMats = new Map();
    this.selectedId = null;
    this.selectedIds = [];
    this.json = null;
    this.contentVisible = true;
    this.timeline = null; // v1.7：动画预览时间线（与 Runtime 共用 TimelineEngine）
    this._timelineJson = null;

    // P4-M3：多选枢轴
    this.pivot = new TransformNode('__dt_multi_pivot', this.scene);
    this._multi = null; // 多选拖拽会话
    this._gizmoWired = new Set();

    // 3D 辅助（剖切 / 标注 / 漫游 / 特效），与 Runtime 共用 aux3d 模块
    this.clipEngine = new ClipEngine(this.scene);
    const annoHost = document.createElement('div');
    annoHost.className = 'anno-layer';
    (canvas.parentElement || document.body).appendChild(annoHost);
    this.annoHost = annoHost;
    this.annotationLayer = new AnnotationLayer(this.scene, this.roots, annoHost, {}, this.camera);
    this.effectsEngine = new EffectsEngine(this.scene);
    // 特效定位：选中特效时在视口显示可拖动的发射点标记球（gizmo 挂到标记上，松手写回 effects[].offset）
    this.selectedFxId = null;
    this._fxDrag = null;
    this._auxJson = null; // 最近一次 applyAux 的快照（编辑器内最新的特效/辅助 JSON）
    this.fxMarker = this._createFxMarker();
    this.postFx = new PostFxEngine(this.scene);
    this.libraryMats = new Map(); // `${nodeId}:${mesh.uniqueId}` → material
    this.tourPlayer = new TourPlayer(this.scene, this.camera, {});

    // P4-M3：框选（Shift + 左键拖拽空白处）
    this._marquee = null;
    this._marqueeEl = null;
    this._setupMarquee();

    this.scene.onPointerObservable.add((pi) => {
      if (pi.type === PointerEventTypes.POINTERPICK) {
        if (this._marquee && this._marquee.active) return;
        const mesh = pi.pickInfo?.pickedMesh;
        // 点中特效发射点标记：保持当前特效选中（不当作「点空白」清空选择）
        if (mesh && mesh.metadata && mesh.metadata.dtFxMarker) return;
        const root = mesh ? findNodeRoot(mesh) : null;
        const id = root?.metadata?.nodeId || null;
        const evt = pi.event || {};
        const additive = !!(evt.shiftKey || evt.ctrlKey || evt.metaKey);
        if (additive ? id : id !== this.selectedId) {
          this.callbacks.onPick?.(id, { additive });
        }
      }
    });

    this.engine.runRenderLoop(() => {
      if (this._multi && this._multi.dragging) this._applyMultiDrag();
      if (this.timeline) this.timeline.update(this.engine.getDeltaTime());
      this._syncFxMarkerFrame();
      this.scene.render();
    });
    window.addEventListener('resize', () => this.engine.resize());
  }

  load(json) {
    this.json = json;
    this.applyCamera(json.camera || {});
    this.rebuildEnvironment(json.environment || {});
    this.buildNodes(json);
    this.select(null);
  }

  build(json, { resetCamera = false } = {}) {
    this.json = json;
    if (resetCamera) this.applyCamera(json.camera || {});
    this.buildNodes(json);
  }

  buildNodes(json) {
    this.json = json;
    this.highlight.removeAllMeshes();
    this.gm.attachToNode(null);
    this._multi = null;
    this.editorMats.clear();
    for (const mat of this.libraryMats.values()) {
      try { mat.dispose(false, true); } catch { /* 已释放 */ }
    }
    this.libraryMats.clear();
    this.selectedId = null;
    this.selectedIds = [];
    this.selectedFxId = null;
    this._fxDrag = null;
    if (this.fxMarker) this.fxMarker.setEnabled(false);
    if (this.clipEngine) this.clipEngine.reset();
    // 旧时间线随节点销毁（不恢复旧基线）
    if (this.timeline) {
      try { this.timeline.destroy(); } catch { /* 已释放 */ }
      this.timeline = null;
    }
    this._timelineJson = null;

    for (const mesh of this.scene.meshes.slice()) {
      if (mesh === this.fxMarker) continue; // 特效标记球常驻，不随场景重建销毁
      mesh.dispose();
    }
    for (const tn of this.scene.transformNodes.slice()) {
      if (tn !== this.pivot) tn.dispose();
    }

    const { roots } = buildSceneFromJson(this.scene, json);
    this.roots = roots;
    this.defs = new Map((json.nodes || []).map((n) => [n.id, n]));
    this.applyContentVisibility();
    this.applyAux(json);
    this.refreshTimeline(json);
  }

  // ======== v1.7 动画时间线（Studio 预览复用 Runtime TimelineEngine） ========
  // 动画 JSON 变更时重建；播放/暂停/拖动只操作当前实例
  refreshTimeline(json = this.json) {
    if (this.timeline) {
      try { this.timeline.stopAll(); } catch { /* 旧目标可能已释放 */ }
      try { this.timeline.destroy(); } catch { /* 已释放 */ }
    }
    this.timeline = new TimelineEngine({
      scene: this.scene,
      sceneJson: json || {},
      roots: this.roots,
      nodeDefs: this.defs,
      camera: this.camera,
      // v2：预览播放期间的 marker / play / finish 等事件转发给 Studio 监听器（仅提示，不执行动作）
      onEvent: (type, payload) => {
        if (typeof this._timelineListener !== 'function') return;
        try { this._timelineListener(type, payload); } catch { /* 预览监听异常不影响播放 */ }
      },
    });
    this._timelineJson = json || null;
    return this.timeline;
  }

  // v2：动画预览事件监听（store 用来发布 marker 提示到 dataset）
  setTimelineListener(fn) {
    this._timelineListener = typeof fn === 'function' ? fn : null;
  }

  playAnimationPreview(id) {
    if (!this.timeline) this.refreshTimeline(this.json);
    const tl = this.timeline;
    if (!tl || !tl.findAnimation(id)) return false;
    tl.stopAll();
    return tl.play(id, { restart: true });
  }

  pauseAnimationPreview(id) {
    return this.timeline ? this.timeline.pause(id) : false;
  }

  resumeAnimationPreview(id) {
    return this.timeline ? this.timeline.resume(id) : false;
  }

  stopAnimationPreview(id) {
    if (!this.timeline) return false;
    const stopped = this.timeline.stop(id, { restore: true });
    return stopped;
  }

  seekAnimationPreview(id, t) {
    return this.timeline ? this.timeline.seek(id, t) : false;
  }

  getTimeline() {
    return this.timeline;
  }

  // ======== 图层显隐（同屏编辑：隐藏 3D 内容，仅保留 2D overlay 编辑） ========
  applyContentVisibility() {
    for (const [id, root] of this.roots) {
      const def = this.defs.get(id);
      root.setEnabled(this.contentVisible && (!def || def.visible !== false));
    }
  }

  setContentVisible(visible) {
    this.contentVisible = visible !== false;
    this.applyContentVisibility();
  }

  // 模型预加载（M2）：网格容器缓存 + 点云解析（缓存到本编辑场景）
  preloadModels(json) {
    return preloadModels(this.scene, json);
  }

  // 应用 3D 辅助配置（剖切/标注/特效/漫游配置），buildNodes 后自动调用
  applyAux(json = this.json) {
    if (!json) return;
    this._auxJson = json;
    this.clipEngine.apply(json.clipping || {}, this.roots);
    this.annotationLayer.build(json, this.roots);
    this.effectsEngine.apply(json, this.roots);
    this._refreshFxMarker();
    this.postFx.apply(json.postProcessing || {});
    if (this.onRenderChange) this.onRenderChange();
    this.tourPlayer.configure(json.tour || {});
  }

  // ======== 特效定位：视口发射点标记 + 可拖动 gizmo ========
  _createFxMarker() {
    const marker = MeshBuilder.CreateSphere('__dt_fx_marker', { diameter: 0.8, segments: 12 }, this.scene);
    marker.metadata = { dtFxMarker: true };
    marker.renderingGroupId = 1; // 叠加在场景之上，避免被几何遮挡
    const mat = new StandardMaterial('__dt_fx_marker_mat', this.scene);
    mat.emissiveColor = Color3.FromHexString('#ff9f1a');
    mat.diffuseColor = Color3.Black();
    mat.disableLighting = true;
    marker.material = mat;
    marker.setEnabled(false);
    return marker;
  }

  _fxList() {
    if (this._auxJson && Array.isArray(this._auxJson.effects)) return this._auxJson.effects;
    return Array.isArray(this.json?.effects) ? this.json.effects : [];
  }

  _fxDef(id = this.selectedFxId) {
    if (!id) return null;
    return this._fxList().find((f) => f && f.id === id) || null;
  }

  _fxOffsetOf(fx) {
    const o = Array.isArray(fx?.offset) ? fx.offset : [0, 0, 0];
    return [Number(o[0]) || 0, Number(o[1]) || 0, Number(o[2]) || 0];
  }

  // 发射点世界坐标：挂载节点时 = 锚点世界位置 + offset；否则 offset 即世界坐标（与 EffectsEngine.emitterPoint 一致）
  _fxWorldPos(fx) {
    const off = this._fxOffsetOf(fx);
    const anchor = fx && fx.node ? this.roots.get(fx.node) : null;
    if (anchor) {
      anchor.computeWorldMatrix(true);
      return anchor.getAbsolutePosition().add(new Vector3(off[0], off[1], off[2]));
    }
    return new Vector3(off[0], off[1], off[2]);
  }

  // 选中特效（null / 无效 id 取消）：只显示发射点标记并挂位移 gizmo；3D 节点选中互斥
  selectEffect(id) {
    const fxId = id ? String(id) : null;
    const fx = fxId ? this._fxDef(fxId) : null;
    this.selectedFxId = fx ? fxId : null;
    if (this.selectedFxId) {
      this.selectedIds = [];
      this.selectedId = null;
      this._multi = null;
      this._fxDrag = null;
      this._refreshHighlights();
    }
    this._refreshFxMarker();
    this._applyGizmoMode();
    return !!this.selectedFxId;
  }

  _refreshFxMarker() {
    const marker = this.fxMarker;
    if (!marker) return;
    const fx = this._fxDef(this.selectedFxId);
    if (!fx) {
      marker.setEnabled(false);
      return;
    }
    marker.position.copyFrom(this._fxWorldPos(fx));
    marker.setEnabled(true);
  }

  // 每帧：拖动中实时预览发射点；未拖动时标记跟随锚点（节点被动画/遥测移动时不错位）
  _syncFxMarkerFrame() {
    if (!this.fxMarker) return;
    if (this._fxDrag) {
      this._applyFxDragPreview();
      return;
    }
    if (!this.selectedFxId || !this.fxMarker.isEnabled()) return;
    const fx = this._fxDef(this.selectedFxId);
    if (!fx || !fx.node) return;
    const anchor = this.roots.get(fx.node);
    if (!anchor) return;
    const off = this._fxOffsetOf(fx);
    anchor.computeWorldMatrix(true);
    this.fxMarker.position.copyFrom(anchor.getAbsolutePosition().add(new Vector3(off[0], off[1], off[2])));
  }

  // 拖动预览：由标记球当前位置反算 offset，并同步 EffectsEngine 记录的发射点（内置 ps.emitter / 自定义 ps.emitterNode）
  _applyFxDragPreview() {
    const d = this._fxDrag;
    if (!d) return;
    const m = this.fxMarker.position;
    let ox = m.x;
    let oy = m.y;
    let oz = m.z;
    if (d.anchorRoot) {
      d.anchorRoot.computeWorldMatrix(true);
      const a = d.anchorRoot.getAbsolutePosition();
      ox -= a.x;
      oy -= a.y;
      oz -= a.z;
    }
    const offset = [r4(ox), r4(oy), r4(oz)];
    d.offset = offset;
    const rec = this.effectsEngine?.records?.find((r) => r.id === d.id) || null;
    if (rec && rec.ps) {
      rec.offset.set(offset[0], offset[1], offset[2]);
      const point = d.anchorRoot
        ? d.anchorRoot.getAbsolutePosition().add(new Vector3(offset[0], offset[1], offset[2]))
        : new Vector3(offset[0], offset[1], offset[2]);
      if (rec.isSet) rec.ps.emitterNode = point;
      else rec.ps.emitter = point;
    }
  }

  // ②粒子增强：预览特效质量档位（high / low，低档位容量与发射率减半）
  setEffectsQuality(quality) {
    this.effectsEngine?.setQuality(quality === 'low' ? 'low' : 'high');
  }

  playTourPreview() {
    return this.tourPlayer.play();
  }

  stopTourPreview() {
    this.tourPlayer.stop();
  }

  rebuildEnvironment(env = {}) {
    // 记录最新环境配置：切换渲染质量档位时会用 this.json.environment 重建，
    // 若不同步会导致面板改过的 IBL/阴影/灯光/辉光被旧配置覆盖
    if (this.json) this.json.environment = env;
    for (const light of this.scene.lights.slice()) light.dispose();
    if (this.glow) {
      this.glow.dispose();
      this.glow = null;
    }
    this.scene.fogMode = Scene.FOGMODE_NONE;
    // ③：applyEnvironment 内部幂等清理旧辉光/阴影/IBL，并返回完整渲染态
    const res = applyEnvironment(this.scene, env, {
      quality: this.renderQuality,
      onRenderChange: () => { if (this.onRenderChange) this.onRenderChange(); },
    });
    this.glow = res.glow || null;
    this.shadow = res.shadow || null;
    return res.render || null;
  }

  // ③ 渲染质量档位（预览用，默认不写场景）：low=阴影减半/PCSS→PCF/MSAA=1/IBL 64；medium=阴影 75%/MSAA≤2/IBL≤128；high=全量
  setRenderQuality(quality) {
    this.renderQuality = ['low', 'medium'].includes(quality) ? quality : 'high';
    this.postFx?.setQuality(this.renderQuality);
    if (this.json) this.rebuildEnvironment(this.json.environment || {});
    return this.renderState();
  }

  renderState() {
    const info = (this.scene.metadata && this.scene.metadata.render) || {};
    return {
      quality: this.renderQuality,
      ibl: info.ibl || null,
      shadows: info.shadows || null,
      pointShadows: info.pointShadows || null,
      glow: info.glow || null,
      lights: info.lights || {},
      postFx: this.postFx ? this.postFx.state() : { active: false },
    };
  }

  applyTransform(def) {
    const root = this.roots.get(def.id);
    if (!root) return;
    const t = def.transform || {};
    if (t.position) root.position.set(...t.position);
    if (t.rotation) root.rotation.set(...t.rotation);
    if (t.scaling) root.scaling.set(...t.scaling);
  }

  applyVisibility(def) {
    const root = this.roots.get(def.id);
    if (root) root.setEnabled(this.contentVisible && def.visible !== false);
  }

  // 3D 节点在页面上的投影坐标（E2E 真实点击 / 外部工具定位用）
  screenPosition(id) {
    const root = this.roots.get(id);
    if (!root) return null;
    const meshes = root instanceof Mesh ? [root] : root.getChildMeshes().filter((m) => m instanceof Mesh && m.isEnabled());
    let mesh = null;
    let best = -1;
    for (const m of meshes) {
      if (!m.isEnabled() || m.getTotalVertices?.() <= 0) continue;
      const sphere = m.getBoundingInfo().boundingSphere;
      const volume = sphere.radiusWorld ** 3;
      if (volume > best) { best = volume; mesh = m; }
    }
    if (!mesh) return null;
    const center = mesh.getBoundingInfo().boundingSphere.centerWorld;
    const engine = this.engine;
    const viewport = this.camera.viewport.toGlobal(engine.getRenderWidth(), engine.getRenderHeight());
    const proj = Vector3.Project(center, Matrix.IdentityReadOnly, this.scene.getTransformMatrix(), viewport);
    const hs = engine.getHardwareScalingLevel();
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: rect.left + proj.x * hs,
      y: rect.top + proj.y * hs,
      z: proj.z,
      visible: root.isEnabled() && proj.z >= 0 && proj.z <= 1,
      nodeId: id,
      canvas: { x: proj.x * hs, y: proj.y * hs, width: rect.width, height: rect.height },
    };
  }

  applyMaterial(def) {
    // materialRef 优先于旧版单网格 material 覆盖
    if (def.materialRef) return;
    const cfg = def.material || {};
    // 模型节点（gltf/obj/stl/fbx/pointcloud）：材质覆盖应用到该实例的所有网格（clone 后修改，不影响共享缓存）
    if (isModelKind(def.kind)) {
      const root = this.roots.get(def.id);
      if (!root) return;
      for (const mesh of root.getChildMeshes()) {
        if (!(mesh instanceof Mesh) || !mesh.material) continue;
        let mat = this.editorMats.get(mesh.uniqueId);
        if (!mat) {
          mat = mesh.material.clone(`${def.id}_${mesh.name}_studioMat`);
          mesh.material = mat;
          this.editorMats.set(mesh.uniqueId, mat);
        }
        applyMatCfg(mat, cfg);
        // 点云：clone 后重新套用点云渲染参数（PointFillMode + 点尺寸 + 关闭光照）
        if (def.kind === 'pointcloud') {
          mat.pointsCloud = true;
          if (mat instanceof StandardMaterial) {
            mat.pointSize = clampPointSize(def.pointcloud && def.pointcloud.pointSize);
            mat.disableLighting = true;
          }
        }
      }
      return;
    }
    const name = primaryMeshName(def);
    const mesh = name ? this.scene.getMeshByName(name) : null;
    if (!mesh || !mesh.material) return;
    let mat = this.editorMats.get(def.id);
    if (!mat) {
      mat = mesh.material.clone(`${def.id}_studioMat`);
      mesh.material = mat;
      this.editorMats.set(def.id, mat);
    }
    applyMatCfg(mat, cfg);
  }

  // 材质库参数变更：只重建引用该材质的节点网格，不重建场景/不丢选中
  applyLibraryMaterial(materialId, materialDef) {
    if (!materialId || !materialDef) return false;
    const defs = (this.json?.nodes || []).filter((n) => n.materialRef === materialId);
    let applied = 0;
    for (const def of defs) {
      const root = this.roots.get(def.id);
      if (!root) continue;
      for (const mesh of collectMeshes(root)) {
        if (!mesh || mesh.isDisposed?.()) continue;
        const key = `${def.id}:${mesh.uniqueId}`;
        const old = this.libraryMats.get(key);
        if (old) {
          try { old.dispose(false, true); } catch { /* 已释放 */ }
        }
        const mat = createMaterialFromDef(this.scene, materialDef, `${def.id}_${materialId}_${mesh.uniqueId}`);
        if (!mat) continue;
        mesh.material = mat;
        this.libraryMats.set(key, mat);
        applied += 1;
      }
    }
    return applied > 0;
  }

  // ======== P4-M3：多选 ========
  normalizeIds(selection) {
    if (selection === null || selection === undefined || selection === '') return [];
    const arr = Array.isArray(selection) ? selection : [selection];
    return [...new Set(arr.map((v) => String(v || '').trim()).filter(Boolean))].filter((id) => this.roots.has(id));
  }

  // selection: null | string | string[]
  select(selection) {
    const ids = this.normalizeIds(selection);
    this.selectedIds = ids;
    this.selectedId = ids.length ? ids[ids.length - 1] : null;
    this._multi = null;
    if (ids.length && this.selectedFxId) {
      // 选中 3D 节点时退出特效定位
      this.selectedFxId = null;
      this._fxDrag = null;
      this._refreshFxMarker();
      this._applyGizmoMode();
    }
    this._refreshHighlights();
    this._attachGizmo();
  }

  _rootMeshes(root) {
    const meshes = root instanceof Mesh ? [root] : [];
    for (const m of root.getChildMeshes()) {
      if (m instanceof Mesh) meshes.push(m);
    }
    return meshes;
  }

  // 统一重绘高亮：选中（#4fd1ff）+ 仿真回放（replayColor，默认 #ffb347）
  _refreshHighlights() {
    this.highlight.removeAllMeshes();
    this.replayHighlightMeshes = 0;
    if (this.replayNodeId && !this.roots.has(this.replayNodeId)) this.replayNodeId = null;
    for (const id of this.selectedIds) {
      const root = this.roots.get(id);
      if (!root) continue;
      for (const m of this._rootMeshes(root)) this.highlight.addMesh(m, Color3.FromHexString('#4fd1ff'));
    }
    if (this.replayNodeId) {
      const root = this.roots.get(this.replayNodeId);
      if (root) {
        for (const m of this._rootMeshes(root)) {
          this.highlight.addMesh(m, Color3.FromHexString(this.replayColor));
          this.replayHighlightMeshes += 1;
        }
      }
    }
  }

  // M5：仿真回放高亮（返回是否命中当前场景节点）
  setReplayHighlight(nodeId, colorHex) {
    const id = nodeId ? String(nodeId).trim() : '';
    if (!id || !this.roots.has(id)) {
      this.clearReplayHighlight();
      return false;
    }
    if (typeof colorHex === 'string' && /^#[0-9a-fA-F]{6}$/.test(colorHex)) this.replayColor = colorHex;
    this.replayNodeId = id;
    this._refreshHighlights();
    return this.replayHighlightMeshes > 0;
  }

  clearReplayHighlight() {
    if (!this.replayNodeId && !this.replayHighlightMeshes) return;
    this.replayNodeId = null;
    this._refreshHighlights();
  }

  selectionIds() {
    return [...this.selectedIds];
  }

  _wireGizmoDrags() {
    const cases = [
      ['positionGizmo', 'positionGizmoEnabled'],
      ['rotationGizmo', 'rotationGizmoEnabled'],
      ['scaleGizmo', 'scaleGizmoEnabled'],
    ];
    for (const [key] of cases) {
      const gz = this.gm.gizmos[key];
      if (!gz || this._gizmoWired.has(key)) continue;
      this._gizmoWired.add(key);
      gz.onDragStartObservable?.add(() => this._onGizmoDragStart());
      gz.onDragEndObservable?.add(() => this._onGizmoDragEnd());
    }
  }

  _applySnap() {
    const g = this.gm.gizmos;
    const on = this.snapEnabled;
    if (g.positionGizmo) g.positionGizmo.snapDistance = on ? 0.5 : 0;
    if (g.rotationGizmo) g.rotationGizmo.snapDistance = on ? Math.PI / 12 : 0;
    if (g.scaleGizmo) g.scaleGizmo.snapDistance = on ? 0.1 : 0;
  }

  setSnap(enabled) {
    this.snapEnabled = !!enabled;
    this._applySnap();
  }

  setTransformSpace(space) {
    this.transformSpace = space === 'local' ? 'local' : 'world';
    for (const key of ['positionGizmo', 'rotationGizmo', 'scaleGizmo']) {
      const gz = this.gm.gizmos[key];
      if (gz) {
        try { gz.updateGizmoRotationToMatchAttachedMesh = this.transformSpace === 'local'; } catch { /* ignore */ }
      }
    }
    this._attachGizmo();
  }

  setGizmoMode(mode) {
    this.gizmoMode = mode;
    this._applyGizmoMode();
  }

  // 按「特效定位 / 节点选择」决定启用哪些 gizmo（特效只支持位移）
  _applyGizmoMode() {
    if (this.selectedFxId) {
      this.gm.positionGizmoEnabled = this.gizmoMode !== 'none';
      this.gm.rotationGizmoEnabled = false;
      this.gm.scaleGizmoEnabled = false;
    } else {
      this.gm.positionGizmoEnabled = this.gizmoMode === 'move';
      this.gm.rotationGizmoEnabled = this.gizmoMode === 'rotate';
      this.gm.scaleGizmoEnabled = this.gizmoMode === 'scale';
    }
    this._wireGizmoDrags();
    this._applySnap();
    this._attachGizmo();
  }

  _attachGizmo() {
    this.gm.attachToNode(null);
    this._multi = null;
    if (this.selectedFxId) {
      if (this.fxMarker && this.fxMarker.isEnabled() && this.gizmoMode !== 'none') {
        this.gm.attachToNode(this.fxMarker);
        const gz = this.gm.gizmos.positionGizmo;
        if (gz) {
          try { gz.updateGizmoRotationToMatchAttachedMesh = false; } catch { /* ignore */ }
        }
      }
      return;
    }
    if (this.gizmoMode === 'none' || !this.selectedIds.length) return;
    if (this.selectedIds.length === 1) {
      this.gm.attachToNode(this.roots.get(this.selectedIds[0]) || null);
      return;
    }
    // 多选：平均枢轴
    const roots = this.selectedIds.map((id) => this.roots.get(id)).filter(Boolean);
    if (!roots.length) return;
    const center = Vector3.Zero();
    for (const r of roots) center.addInPlace(r.position);
    center.scaleInPlace(1 / roots.length);
    this.pivot.position.copyFrom(center);
    this.pivot.scaling.set(1, 1, 1);
    if (this.transformSpace === 'local') {
      this.pivot.rotationQuaternion = quatOf(roots[roots.length - 1]);
    } else {
      this.pivot.rotationQuaternion = Quaternion.Identity();
    }
    this._multi = {
      dragging: false,
      ids: this.selectedIds.slice(),
      startPivot: {
        position: this.pivot.position.clone(),
        quaternion: this.pivot.rotationQuaternion.clone(),
        scaling: this.pivot.scaling.clone(),
      },
      startNodes: new Map(roots.map((r, i) => [this.selectedIds[i], {
        position: r.position.clone(),
        quaternion: quatOf(r),
        scaling: r.scaling.clone(),
      }])),
    };
    this.gm.attachToNode(this.pivot);
    for (const key of ['positionGizmo', 'rotationGizmo', 'scaleGizmo']) {
      const gz = this.gm.gizmos[key];
      if (gz) {
        try { gz.updateGizmoRotationToMatchAttachedMesh = this.transformSpace === 'local'; } catch { /* ignore */ }
      }
    }
  }

  _onGizmoDragStart() {
    // 特效定位：记录起点（标记球由位移 gizmo 驱动，松手后写回 effects[].offset）
    if (this.selectedFxId && this.fxMarker && this.fxMarker.isEnabled()) {
      const fx = this._fxDef(this.selectedFxId);
      if (fx) {
        const anchorRoot = fx.node ? this.roots.get(fx.node) || null : null;
        this._fxDrag = {
          id: this.selectedFxId,
          anchorRoot,
          start: this.fxMarker.position.clone(),
          offset: this._fxOffsetOf(fx),
        };
      }
      return;
    }
    if (!this._multi) return;
    // 枢轴可能在吸附/局部轴下被重置：重新记录起点
    this._multi.dragging = true;
    this._multi.startPivot = {
      position: this.pivot.position.clone(),
      quaternion: (this.pivot.rotationQuaternion || Quaternion.Identity()).clone(),
      scaling: this.pivot.scaling.clone(),
    };
    for (const [id, st] of this._multi.startNodes) {
      const root = this.roots.get(id);
      if (!root) continue;
      st.position.copyFrom(root.position);
      st.quaternion = quatOf(root);
      st.scaling.copyFrom(root.scaling);
    }
  }

  _applyMultiDrag() {
    const s = this._multi;
    if (!s || !s.dragging) return;
    const deltaPos = this.pivot.position.subtract(s.startPivot.position);
    const q0 = s.startPivot.quaternion;
    const qNow = this.pivot.rotationQuaternion || Quaternion.Identity();
    const deltaQ = qNow.multiply(Quaternion.Inverse(q0));
    const sf = this.pivot.scaling;
    const f = new Vector3(
      s.startPivot.scaling.x !== 0 ? sf.x / s.startPivot.scaling.x : 1,
      s.startPivot.scaling.y !== 0 ? sf.y / s.startPivot.scaling.y : 1,
      s.startPivot.scaling.z !== 0 ? sf.z / s.startPivot.scaling.z : 1,
    );
    const pivotBase = s.startPivot.position;
    for (const [id, st] of s.startNodes) {
      const root = this.roots.get(id);
      if (!root) continue;
      if (this.gizmoMode === 'move') {
        root.position.copyFrom(st.position.add(deltaPos));
      } else if (this.gizmoMode === 'rotate') {
        const rel = st.position.subtract(pivotBase);
        const rotated = Vector3.Zero();
        rel.rotateByQuaternionToRef(deltaQ, rotated);
        root.position.copyFrom(pivotBase.add(rotated));
        root.rotationQuaternion = deltaQ.multiply(st.quaternion);
      } else if (this.gizmoMode === 'scale') {
        root.position.set(
          pivotBase.x + (st.position.x - pivotBase.x) * f.x,
          pivotBase.y + (st.position.y - pivotBase.y) * f.y,
          pivotBase.z + (st.position.z - pivotBase.z) * f.z,
        );
        root.scaling.set(st.scaling.x * f.x, st.scaling.y * f.y, st.scaling.z * f.z);
      }
    }
  }

  _onGizmoDragEnd() {
    if (this._fxDrag) {
      const d = this._fxDrag;
      this._applyFxDragPreview();
      const offset = d.offset || [0, 0, 0];
      this._fxDrag = null;
      this.callbacks.onEffectMove?.(d.id, offset);
      return;
    }
    if (this._multi) {
      this._multi.dragging = false;
      const list = [];
      for (const id of this._multi.ids) {
        const root = this.roots.get(id);
        if (!root) continue;
        // 旋转以四元数参与多选拖拽，结束后统一回欧拉角写回 JSON
        if (root.rotationQuaternion) {
          const e = root.rotationQuaternion.toEulerAngles();
          root.rotationQuaternion = null;
          root.rotation.set(e.x, e.y, e.z);
        }
        list.push({ id, transform: transformOf(root) });
      }
      // 更新枢轴到新位置（旋转/缩放后中心保持）
      this._attachGizmo();
      this.callbacks.onMultiTransform?.(list);
      return;
    }
    this.emitTransform();
  }

  emitTransform() {
    if (!this.selectedId) return;
    const root = this.roots.get(this.selectedId);
    if (!root) return;
    this.callbacks.onTransform?.(this.selectedId, transformOf(root));
  }

  // 程序化整体平移（E2E / 快捷指令共用同一条多选路径）
  translateSelection(delta = [0, 0, 0]) {
    const ids = this.selectionIds();
    if (!ids.length) return [];
    const d = Vector3.FromArray([Number(delta[0]) || 0, Number(delta[1]) || 0, Number(delta[2]) || 0]);
    const list = [];
    for (const id of ids) {
      const root = this.roots.get(id);
      if (!root) continue;
      root.position.addInPlace(d);
      list.push({ id, transform: transformOf(root) });
    }
    if (this.gizmoMode !== 'none') this._attachGizmo();
    return list;
  }

  // ======== P4-M3：框选（Shift + 左键拖拽空白处） ========
  _setupMarquee() {
    const host = this.canvas.parentElement || this.canvas;
    const el = document.createElement('div');
    el.className = 'dt-marquee';
    el.style.display = 'none';
    host.appendChild(el);
    this._marqueeEl = el;

    this.scene.onPointerObservable.add((pi) => {
      if (pi.type !== PointerEventTypes.POINTERDOWN) return;
      const evt = pi.event || {};
      if (!evt.shiftKey || evt.button !== 0) return;
      if (pi.pickInfo?.pickedMesh) return; // 从空白处起拖
      const rect = this.canvas.getBoundingClientRect();
      this._marquee = {
        active: true,
        additive: true,
        x0: evt.clientX,
        y0: evt.clientY,
        rect,
      };
      this._updateMarquee(evt.clientX, evt.clientY);
      try { this.camera.detachControl(); } catch { /* ignore */ }
    });

    window.addEventListener('pointermove', (e) => {
      if (!this._marquee || !this._marquee.active) return;
      this._updateMarquee(e.clientX, e.clientY);
    });
    window.addEventListener('pointerup', (e) => {
      const m = this._marquee;
      if (!m || !m.active) return;
      m.active = false;
      if (this._marqueeEl) this._marqueeEl.style.display = 'none';
      try { this.camera.attachControl(this.canvas, true); } catch { /* ignore */ }
      const x1 = Math.min(m.x0, e.clientX);
      const y1 = Math.min(m.y0, e.clientY);
      const x2 = Math.max(m.x0, e.clientX);
      const y2 = Math.max(m.y0, e.clientY);
      if (x2 - x1 < 6 && y2 - y1 < 6) return; // 视为点击
      const ids = this._idsInScreenRect([x1, y1, x2, y2]);
      this.callbacks.onBoxSelect?.(ids, { additive: m.additive });
    });
  }

  _updateMarquee(cx, cy) {
    const m = this._marquee;
    const el = this._marqueeEl;
    if (!m || !el) return;
    const x1 = Math.min(m.x0, cx) - m.rect.left;
    const y1 = Math.min(m.y0, cy) - m.rect.top;
    const w = Math.abs(cx - m.x0);
    const h = Math.abs(cy - m.y0);
    el.style.display = w > 3 || h > 3 ? 'block' : 'none';
    el.style.left = `${x1}px`;
    el.style.top = `${y1}px`;
    el.style.width = `${w}px`;
    el.style.height = `${h}px`;
  }

  _idsInScreenRect([x1, y1, x2, y2]) {
    const engine = this.engine;
    const viewport = this.camera.viewport.toGlobal(engine.getRenderWidth(), engine.getRenderHeight());
    const transform = this.scene.getTransformMatrix();
    const hs = engine.getHardwareScalingLevel();
    const rect = this.canvas.getBoundingClientRect();
    const out = [];
    for (const [id, root] of this.roots) {
      if (!root.isEnabled()) continue;
      const meshes = root instanceof Mesh ? [root] : root.getChildMeshes().filter((m) => m instanceof Mesh && m.isEnabled());
      let center = null;
      let n = 0;
      const sum = Vector3.Zero();
      for (const m of meshes) {
        if (!m.isEnabled() || m.getTotalVertices?.() <= 0) continue;
        sum.addInPlace(m.getBoundingInfo().boundingSphere.centerWorld);
        n += 1;
      }
      if (n) {
        center = sum.scale(1 / n);
      } else if (root.getAbsolutePosition) {
        center = root.getAbsolutePosition();
      }
      if (!center) continue;
      const proj = Vector3.Project(center, Matrix.IdentityReadOnly, transform, viewport);
      if (proj.z < 0 || proj.z > 1) continue;
      const px = rect.left + proj.x * hs;
      const py = rect.top + proj.y * hs;
      if (px >= x1 && px <= x2 && py >= y1 && py <= y2) out.push(id);
    }
    return out;
  }

  // ======== P4-M3：F 聚焦多选（包围盒中心 + 合适半径） ========
  focusSelection() {
    const ids = this.selectionIds();
    if (!ids.length) {
      // 特效定位中：聚焦到发射点标记
      if (this.selectedFxId && this.fxMarker?.isEnabled()) {
        this._flyCamera(this.fxMarker.position.clone(), 12);
        return true;
      }
      return false;
    }
    const min = new Vector3(Infinity, Infinity, Infinity);
    const max = new Vector3(-Infinity, -Infinity, -Infinity);
    let any = false;
    for (const id of ids) {
      const root = this.roots.get(id);
      if (!root) continue;
      const meshes = root instanceof Mesh ? [root] : root.getChildMeshes().filter((m) => m instanceof Mesh && m.isEnabled());
      for (const m of meshes) {
        if (!m.isEnabled() || m.getTotalVertices?.() <= 0) continue;
        const bb = m.getBoundingInfo().boundingBox;
        min.minimizeInPlaceFromFloats(bb.minimumWorld.x, bb.minimumWorld.y, bb.minimumWorld.z);
        max.maximizeInPlaceFromFloats(bb.maximumWorld.x, bb.maximumWorld.y, bb.maximumWorld.z);
        any = true;
      }
      if (!meshes.length) {
        const p = root.getAbsolutePosition();
        min.minimizeInPlaceFromFloats(p.x, p.y, p.z);
        max.maximizeInPlaceFromFloats(p.x, p.y, p.z);
        any = true;
      }
    }
    if (!any) return false;
    const center = min.add(max).scale(0.5);
    const radius = Math.max(3, Vector3.Distance(min, max) * 1.1);
    this._flyCamera(center, Math.min(120, radius));
    return true;
  }

  _flyCamera(target, radius) {
    const cam = this.camera;
    const start = { target: cam.target.clone(), radius: cam.radius };
    const t0 = performance.now();
    const dur = 320;
    const obs = this.scene.onBeforeRenderObservable.add(() => {
      const k = Math.min(1, (performance.now() - t0) / dur);
      const e = k < 0.5 ? 2 * k * k : 1 - ((-2 * k + 2) ** 2) / 2;
      cam.setTarget(Vector3.Lerp(start.target, target, e));
      cam.radius = start.radius + (radius - start.radius) * e;
      if (k >= 1) this.scene.onBeforeRenderObservable.remove(obs);
    });
  }

  // P4-M4：屏幕坐标 → 场景拾取点（Prefab 拖入 3D 的落点）
  pickPoint(clientX, clientY) {
    const canvas = this.engine.getRenderingCanvas();
    if (!canvas || !this.camera) return null;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const x = ((clientX - rect.left) * this.engine.getRenderWidth()) / rect.width;
    const y = ((clientY - rect.top) * this.engine.getRenderHeight()) / rect.height;
    const ray = this.scene.createPickingRay(x, y, Matrix.Identity(), this.camera);
    const hit = this.scene.pickWithRay(ray, (m) => m.isPickable && !(m.metadata && m.metadata.dtFxMarker));
    return hit && hit.hit && hit.pickedPoint ? hit.pickedPoint.clone() : null;
  }

  applyCamera(cfg = {}) {
    const c = this.camera;
    if (cfg.target) c.setTarget(Vector3.FromArray(cfg.target));
    if (typeof cfg.alpha === 'number') c.alpha = cfg.alpha;
    if (typeof cfg.beta === 'number') c.beta = cfg.beta;
    if (typeof cfg.radius === 'number') c.radius = cfg.radius;
    if (typeof cfg.lowerRadiusLimit === 'number') c.lowerRadiusLimit = cfg.lowerRadiusLimit;
    if (typeof cfg.upperRadiusLimit === 'number') c.upperRadiusLimit = cfg.upperRadiusLimit;
    if (typeof cfg.upperBetaLimit === 'number') c.upperBetaLimit = cfg.upperBetaLimit;
    if (typeof cfg.wheelDeltaPercentage === 'number') c.wheelDeltaPercentage = cfg.wheelDeltaPercentage;
    if (typeof cfg.panningSensibility === 'number') c.panningSensibility = cfg.panningSensibility;
    if (typeof cfg.minZ === 'number') c.minZ = cfg.minZ;
  }

  captureCamera() {
    const c = this.camera;
    return {
      alpha: r4(c.alpha),
      beta: r4(c.beta),
      radius: r4(c.radius),
      target: [r4(c.target.x), r4(c.target.y), r4(c.target.z)],
    };
  }
}
