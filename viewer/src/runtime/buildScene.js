// Runtime 场景构建器：scene.json → Babylon 节点。
// kind 即“模型引用”解析器：procedural.* 程序化原型 + 模型引用（gltf/obj/stl/fbx/pointcloud，预加载后同步实例化）。
import {
  MeshBuilder,
  StandardMaterial,
  DynamicTexture,
  Texture,
  Color3,
  Color4,
  Vector3,
  Mesh,
  TransformNode,
  HemisphericLight,
  DirectionalLight,
  PointLight,
  GlowLayer,
  ShadowGenerator,
  CascadedShadowGenerator,
  ArcRotateCamera,
  Scene,
} from '@babylonjs/core';
import { instantiateModelNode } from './models.js';
import { tunePointCloudMaterial, applyPointCloudMaterialTuning } from './pointcloud.js';
import { applyMaterialToMeshes, collectMeshes } from './materials.js';
import { componentEnabled } from './componentGate.js';
import {
  applyLightExtras,
  clampNum,
  configureShadowGenerator,
  createEnvironmentTexture,
  disposeEnvironmentTexture,
  shadowCascadeCount,
  shadowMapSize,
} from './lighting.js';

const PALETTE = {
  metal: '#5c6675',
  metalDark: '#262e3b',
  platform: '#1a212e',
  tankShell: '#739ec7',
  tankLiquid: '#0d8c9e',
  tankLiquidEmissive: '#052e38',
  beacon: '#731010',
  beaconEmissive: '#730a0a',
};

function makeMat(scene, name, { diffuse = PALETTE.metal, specular = '#808c99', emissive = null, alpha = 1, backFaceCulling = true } = {}) {
  const m = new StandardMaterial(name, scene);
  m.diffuseColor = Color3.FromHexString(diffuse);
  m.specularColor = specular ? Color3.FromHexString(specular) : new Color3(0, 0, 0);
  if (emissive) m.emissiveColor = Color3.FromHexString(emissive);
  m.alpha = alpha;
  m.backFaceCulling = backFaceCulling;
  return m;
}

function applyTransform(root, t = {}) {
  if (t.position) root.position.set(...t.position);
  if (t.rotation) root.rotation.set(...t.rotation);
  if (t.scaling) root.scaling.set(...t.scaling);
}

function applyMaterialOverride(primary, cfg, nodeId) {
  const original = primary.material;
  if (!original) return;
  const mat = original.clone(`${nodeId}_override`);
  if (cfg.baseColor) mat.diffuseColor = Color3.FromHexString(cfg.baseColor);
  if (cfg.emissiveColor) mat.emissiveColor = Color3.FromHexString(cfg.emissiveColor);
  if (cfg.specularColor) mat.specularColor = Color3.FromHexString(cfg.specularColor);
  if (typeof cfg.alpha === 'number') {
    mat.alpha = cfg.alpha;
    mat.backFaceCulling = cfg.alpha >= 1;
  }
  primary.material = mat;
}

// 管道流动纹理：浅灰底 + 白色流向箭头（图片纹理，材质被克隆后依然可用）
function makeFlowTexture(scene, name) {
  const tex = new Texture('assets/textures/flow.png', scene, false, false, Texture.TRILINEAR_SAMPLINGMODE);
  tex.name = name;
  tex.wrapU = Texture.WRAP_ADDRESSMODE;
  tex.wrapV = Texture.WRAP_ADDRESSMODE;
  return tex;
}

function makePlatform(scene, root, id, width, depth, mat) {
  const p = MeshBuilder.CreateBox(`${id}.platform`, { width, height: 0.5, depth }, scene);
  p.material = mat;
  p.parent = root;
  p.position.set(0, -0.25, 0);
  return p;
}

function makeBeacon(scene, root, id, pos) {
  const b = MeshBuilder.CreateSphere(`${id}.beacon`, { diameter: 0.42, segments: 12 }, scene);
  b.material = makeMat(scene, `${id}.beaconMat`, {
    diffuse: PALETTE.beacon,
    specular: '#000000',
    emissive: PALETTE.beaconEmissive,
  });
  b.parent = root;
  b.position.set(...pos);
  return b;
}

const BUILDERS = {
  group() {
    return {};
  },

  ground(scene, def, root) {
    const p = def.params || {};
    const mesh = MeshBuilder.CreateGround(def.id, {
      width: p.width ?? 60,
      height: p.height ?? 40,
    }, scene);
    mesh.material = makeMat(scene, `${def.id}_mat`, { diffuse: '#0d121c', specular: null });
    mesh.parent = root;
    mesh.isPickable = true;
    return { primary: mesh };
  },

  grid(scene, def, root) {
    const p = def.params || {};
    const width = p.width ?? 56;
    const depth = p.depth ?? 36;
    const step = p.step ?? 2;
    const lines = [];
    for (let x = -width / 2; x <= width / 2; x += step) {
      lines.push([new Vector3(x, 0, -depth / 2), new Vector3(x, 0, depth / 2)]);
    }
    for (let z = -depth / 2; z <= depth / 2; z += step) {
      lines.push([new Vector3(-width / 2, 0, z), new Vector3(width / 2, 0, z)]);
    }
    const grid = MeshBuilder.CreateLineSystem(def.id, { lines }, scene);
    grid.color = Color3.FromHexString(p.color || '#1a425c');
    grid.alpha = p.alpha ?? 0.5;
    grid.isPickable = false;
    grid.parent = root;
    return {};
  },

  'procedural.motor'(scene, def, root) {
    const p = def.params || {};
    const platformMat = makeMat(scene, `${def.id}_platformMat`, { diffuse: PALETTE.platform, specular: '#1a1f26' });
    const metal = makeMat(scene, `${def.id}_metal`);
    const dark = makeMat(scene, `${def.id}_dark`, { diffuse: PALETTE.metalDark, specular: '#40474f' });
    const [pw, pd] = p.platform ?? [9, 7];
    makePlatform(scene, root, def.id, pw, pd, platformMat);

    const body = MeshBuilder.CreateCylinder(`${def.id}.body`, {
      diameter: 2.6, height: 2.4, tessellation: 28,
    }, scene);
    body.material = metal;
    body.parent = root;
    body.position.set(0, 1.2, 0);

    const cap = MeshBuilder.CreateCylinder(`${def.id}.cap`, {
      diameter: 2.7, height: 0.18, tessellation: 28,
    }, scene);
    cap.material = dark;
    cap.parent = root;
    cap.position.set(0, 2.5, 0);

    const shaft = MeshBuilder.CreateCylinder(`${def.id}.shaft`, {
      diameter: 0.22, height: 1.2, tessellation: 12,
    }, scene);
    shaft.material = dark;
    shaft.parent = root;
    shaft.position.set(0, 3.1, 0);

    for (let i = 0; i < 3; i++) {
      const blade = MeshBuilder.CreateBox(`${def.id}.blade${i}`, { width: 2.3, height: 0.07, depth: 0.24 }, scene);
      blade.material = dark;
      blade.parent = shaft;
      blade.position.set(0, 0.5, 0);
      blade.rotation.y = (Math.PI / 3) * i;
    }

    makeBeacon(scene, root, def.id, [1.55, 2.0, 1.2]);
    return { primary: body };
  },

  'procedural.pump'(scene, def, root) {
    const p = def.params || {};
    const platformMat = makeMat(scene, `${def.id}_platformMat`, { diffuse: PALETTE.platform, specular: '#1a1f26' });
    const metal = makeMat(scene, `${def.id}_metal`);
    const dark = makeMat(scene, `${def.id}_dark`, { diffuse: PALETTE.metalDark, specular: '#40474f' });
    const [pw, pd] = p.platform ?? [8, 6.5];
    makePlatform(scene, root, def.id, pw, pd, platformMat);

    const base = MeshBuilder.CreateBox(`${def.id}.base`, { width: 3.8, height: 0.9, depth: 2.6 }, scene);
    base.material = dark;
    base.parent = root;
    base.position.set(0, 0.45, 0);

    const body = MeshBuilder.CreateSphere(`${def.id}.body`, { diameter: 2.1, segments: 24 }, scene);
    body.material = metal;
    body.parent = root;
    body.position.set(0, 1.6, 0);
    body.scaling.z = 0.75;

    const flywheel = MeshBuilder.CreateCylinder(`${def.id}.flywheel`, {
      diameter: 1.15, height: 0.3, tessellation: 24,
    }, scene);
    flywheel.material = metal;
    flywheel.parent = root;
    flywheel.position.set(0, 2.85, 0);
    for (let i = 0; i < 3; i++) {
      const spoke = MeshBuilder.CreateBox(`${def.id}.spoke${i}`, { width: 0.95, height: 0.1, depth: 0.16 }, scene);
      spoke.material = dark;
      spoke.parent = flywheel;
      spoke.rotation.y = (Math.PI / 3) * i;
    }
    const hub = MeshBuilder.CreateCylinder(`${def.id}.hub`, { diameter: 0.3, height: 0.38 }, scene);
    hub.material = dark;
    hub.parent = flywheel;

    makeBeacon(scene, root, def.id, [-1.55, 0.95, 1.0]);
    return { primary: body };
  },

  'procedural.tank'(scene, def, root) {
    const p = def.params || {};
    const platformMat = makeMat(scene, `${def.id}_platformMat`, { diffuse: PALETTE.platform, specular: '#1a1f26' });
    const dark = makeMat(scene, `${def.id}_dark`, { diffuse: PALETTE.metalDark, specular: '#40474f' });
    const [pw, pd] = p.platform ?? [8.5, 8.5];
    makePlatform(scene, root, def.id, pw, pd, platformMat);

    const base = MeshBuilder.CreateCylinder(`${def.id}.base`, {
      diameter: 4.9, height: 0.35, tessellation: 32,
    }, scene);
    base.material = dark;
    base.parent = root;
    base.position.set(0, 0.18, 0);

    const shell = MeshBuilder.CreateCylinder(`${def.id}.shell`, {
      diameter: 4.6, height: 4.4, tessellation: 36,
    }, scene);
    shell.material = makeMat(scene, `${def.id}_shellMat`, {
      diffuse: PALETTE.tankShell,
      specular: '#a6b3bc',
      alpha: 0.26,
      backFaceCulling: false,
    });
    shell.parent = root;
    shell.position.set(0, 2.55, 0);

    const liquid = MeshBuilder.CreateCylinder(`${def.id}.liquid`, {
      diameter: 4.15, height: 4.0, tessellation: 32,
    }, scene);
    liquid.material = makeMat(scene, `${def.id}_liquidMat`, {
      diffuse: PALETTE.tankLiquid,
      specular: '#336673',
      emissive: PALETTE.tankLiquidEmissive,
    });
    liquid.parent = root;
    liquid.position.set(0, 2.0, 0);

    const rim = MeshBuilder.CreateCylinder(`${def.id}.rim`, {
      diameter: 4.75, height: 0.16, tessellation: 36,
    }, scene);
    rim.material = dark;
    rim.parent = root;
    rim.position.set(0, 4.82, 0);

    makeBeacon(scene, root, def.id, [1.9, 4.98, 0]);
    return { primary: shell };
  },

  'procedural.pipe'(scene, def, root) {
    const p = def.params || {};
    const pts = (p.points || []).map((v) => new Vector3(v[0], v[1], v[2]));
    if (pts.length < 2) {
      console.warn('[runtime] pipe 节点缺少 points:', def.id);
      return {};
    }
    const tube = MeshBuilder.CreateTube(def.id, {
      path: pts,
      radius: p.radius ?? 0.17,
      tessellation: 16,
      cap: Mesh.CAP_ALL,
    }, scene);
    tube.material = makeMat(scene, `${def.id}_mat`, { diffuse: PALETTE.metalDark, specular: '#40474f' });
    if (p.flow) {
      let len = 0;
      for (let i = 1; i < pts.length; i++) len += Vector3.Distance(pts[i - 1], pts[i]);
      const tex = makeFlowTexture(scene, `${def.id}_flow`);
      // 管道的 UV：U 绕圆周、V 沿管路 → 沿 V 平铺并滚动
      tex.uScale = 1;
      tex.vScale = Math.max(1, len / (p.flow.tile ?? 2.6));
      tube.material.diffuseTexture = tex;
      const meta = scene.metadata || (scene.metadata = {});
      (meta.flowPipes || (meta.flowPipes = [])).push({ mesh: tube, tex, speed: p.flow.speed ?? 0.7, reverse: !!p.flow.reverse });
      // 预置流速，绑定规则（property → metadata.flowSpeed）可在遥测到达后改写
      root.metadata.flowSpeed = p.flow.speed ?? 0.7;
    }
    tube.parent = root;
    return { primary: tube };
  },

  'procedural.crate'(scene, def, root) {
    const p = def.params || {};
    const crate = MeshBuilder.CreateBox(def.id, { size: p.size ?? 1 }, scene);
    crate.material = makeMat(scene, `${def.id}_mat`, { diffuse: PALETTE.metalDark, specular: '#40474f' });
    crate.parent = root;
    return { primary: crate };
  },

  // 模型引用节点（M2）：gltf/glb、obj、stl、fbx、pointcloud 统一由 models.js 实例化（需先 preloadModels；失败时占位线框兜底）
  gltf: buildModelNode,
  obj: buildModelNode,
  stl: buildModelNode,
  fbx: buildModelNode,
  pointcloud: buildModelNode,
};

function buildModelNode(scene, def, root) {
  const { primary, fallback } = instantiateModelNode(scene, def, root);
  if (root.metadata) {
    root.metadata.modelFallback = fallback;
    // 兼容旧字段：gltf 节点继续写 gltfFallback（v1.2 起 verify 依赖）
    if (def.kind === 'gltf') root.metadata.gltfFallback = fallback;
  }
  return { primary };
}

export function buildSceneFromJson(scene, json) {
  const roots = new Map();
  const nodeDefs = new Map();
  const entityRoots = new Map();
  const materialDefs = new Map((json.materials || []).filter((m) => m && m.id).map((m) => [m.id, m]));

  for (const def of json.nodes) {
    const root = new TransformNode(def.id, scene);
    applyTransform(root, def.transform);
    root.metadata = {
      nodeId: def.id,
      kind: def.kind,
      entityName: def.entityRef || null,
      ...(def.metadata || {}),
    };
    roots.set(def.id, root);
    nodeDefs.set(def.id, def);

    const builder = BUILDERS[def.kind];
    if (!builder) {
      console.warn('[runtime] 未知节点 kind，跳过:', def.kind, def.id);
      continue;
    }
    const result = builder(scene, def, root) || {};
    // v1.8：Material 组件被禁用时忽略 materialRef 与旧 material 覆盖，回落到 kind 默认材质
    const materialOn = componentEnabled(def, 'material');
    if (materialOn && def.materialRef) {
      const matDef = materialDefs.get(def.materialRef);
      if (!matDef) {
        console.warn('[runtime] 材质引用不存在:', def.id, '->', def.materialRef);
      } else {
        const created = applyMaterialToMeshes(scene, collectMeshes(root), matDef, def.id);
        // 点云节点套用材质库后需重新设置点云渲染模式（PointFillMode + 点尺寸）
        if (def.kind === 'pointcloud') tunePointCloudMaterial(created, def);
      }
    } else if (materialOn && def.material && result.primary) {
      applyMaterialOverride(result.primary, def.material, def.id);
      if (def.kind === 'pointcloud') applyPointCloudMaterialTuning(result.primary, def);
    }
    if (def.visible === false) root.setEnabled(false);
    if (def.entityRef) {
      entityRoots.set(def.entityRef.toLowerCase(), { entity: def.entityRef, nodeId: def.id, root });
    }
  }

  // 父子关系在所有节点创建后应用（支持 group 嵌套）
  for (const def of json.nodes) {
    if (!def.parent) continue;
    const root = roots.get(def.id);
    const parent = roots.get(def.parent);
    if (root && parent) root.parent = parent;
    else console.warn('[runtime] parent 不存在:', def.id, '->', def.parent);
  }

  // 管道流动动画：每帧滚动流向纹理；绑定规则 flow 可按遥测改写 mesh.metadata.flowSpeed
  const flows = scene.metadata && scene.metadata.flowPipes;
  if (flows && flows.length && !scene.metadata.flowObserver) {
    scene.metadata.flowObserver = scene.onBeforeRenderObservable.add(() => {
      const now = performance.now();
      const dt = Math.min(0.1, Math.max(0, (now - (scene.metadata.flowLastTs || now)) / 1000));
      scene.metadata.flowLastTs = now;
      for (const f of flows) {
        const m = f.mesh.metadata && typeof f.mesh.metadata.flowSpeed === 'number'
          ? f.mesh.metadata
          : (f.mesh.parent && f.mesh.parent.metadata);
        const speed = m && typeof m.flowSpeed === 'number' ? m.flowSpeed : f.speed;
        // 材质可能被节点 material 覆盖或被绑定规则克隆，纹理以当前材质为准
        const mat = f.mesh.material;
        const tex = mat && mat.diffuseTexture ? mat.diffuseTexture : f.tex;
        if (tex !== f.tex) {
          tex.uScale = f.tex.uScale;
          tex.vScale = f.tex.vScale;
          tex.wrapU = f.tex.wrapU;
          tex.wrapV = f.tex.wrapV;
        }
        tex.vOffset -= speed * dt * (f.reverse ? -1 : 1);
      }
    });
  }

  // 阴影：environment.shadows.enabled 时，把不透明网格登记为投影者/受影者（含点光 cube 阴影）
  const shadow = scene.metadata && scene.metadata.shadowGenerator;
  const pointShadow = scene.metadata && scene.metadata.pointShadowGenerator;
  if (shadow || pointShadow) {
    const counts = registerShadowCasters(scene, shadow || pointShadow);
    if (scene.metadata.render && scene.metadata.render.shadows) {
      scene.metadata.render.shadows.casters = counts.casters;
      scene.metadata.render.shadows.receivers = counts.receivers;
    }
    if (shadow && pointShadow) {
      registerShadowCasters(scene, pointShadow);
      if (scene.metadata.render && scene.metadata.render.pointShadows) {
        scene.metadata.render.pointShadows.casters = counts.casters;
        scene.metadata.render.pointShadows.receivers = counts.receivers;
      }
    }
  }

  return { roots, nodeDefs, entityRoots };
}

export function createCamera(scene, canvas, cfg = {}) {
  const camera = new ArcRotateCamera(
    'camera',
    cfg.alpha ?? -Math.PI / 2.05,
    cfg.beta ?? Math.PI / 3.3,
    cfg.radius ?? 44,
    Vector3.FromArray(cfg.target ?? [0, 2.6, 0]),
    scene
  );
  camera.attachControl(canvas, true);
  camera.lowerRadiusLimit = cfg.lowerRadiusLimit ?? 12;
  camera.upperRadiusLimit = cfg.upperRadiusLimit ?? 80;
  camera.upperBetaLimit = cfg.upperBetaLimit ?? Math.PI / 2.05;
  camera.wheelDeltaPercentage = cfg.wheelDeltaPercentage ?? 0.02;
  camera.panningSensibility = cfg.panningSensibility ?? 120;
  camera.minZ = cfg.minZ ?? 0.5;
  return camera;
}

// 阴影登记：不透明网格投影，地面/道路/绿化只接收（避免超大平面自阴影导致整片发暗）
export function registerShadowCasters(scene, shadow) {
  if (!shadow) return { casters: 0, receivers: 0 };
  // 先清空旧列表：Studio 重建节点后旧网格已 dispose，避免渲染列表残留失效引用
  try {
    const sm = shadow.getShadowMap && shadow.getShadowMap();
    if (sm && Array.isArray(sm.renderList)) sm.renderList.length = 0;
  } catch { /* 阴影贴图未就绪 */ }
  let casters = 0;
  let receivers = 0;
  for (const mesh of scene.meshes) {
    if (!mesh || !mesh.material) continue;
    if (/sky|label/i.test(mesh.name)) continue;
    // Studio 编辑器专用辅助网格（如特效定位标记球 __dt_fx_marker）不参与投影/接收阴影
    if (mesh.metadata && mesh.metadata.dtFxMarker) {
      mesh.receiveShadows = false;
      continue;
    }
    const isGround = /(^|\.)ground$/i.test(mesh.name) || /^(road|lawn)/i.test(mesh.name);
    const alpha = mesh.material.alpha;
    const transparent = typeof alpha === 'number' && alpha < 1;
    mesh.receiveShadows = !transparent;
    if (!transparent) receivers += 1;
    if (!transparent && !isGround) {
      shadow.addShadowCaster(mesh, false);
      casters += 1;
    }
  }
  return { casters, receivers };
}

// ③：opts.quality = 'low' | 'medium' | 'high'（渲染质量档位，不写入场景）；opts.onRenderChange 在 IBL 异步就绪时回调
export function applyEnvironment(scene, env = {}, opts = {}) {
  const quality = ['low', 'medium'].includes(opts.quality) ? opts.quality : 'high';
  const onRenderChange = typeof opts.onRenderChange === 'function' ? opts.onRenderChange : null;

  // 幂等清理：Studio 反复重建环境 / 切换质量档位时不残留旧灯光、辉光、阴影与 IBL
  for (const light of [...scene.lights]) {
    if (light && ['hemi', 'dir', 'accent'].includes(light.name)) light.dispose();
  }
  const oldGlow = (scene.effectLayers || []).find((l) => l && l.name === 'glow');
  if (oldGlow) oldGlow.dispose();
  const oldShadow = scene.metadata && scene.metadata.shadowGenerator;
  if (oldShadow) { try { oldShadow.dispose(); } catch { /* 已释放 */ } }
  const oldPointShadow = scene.metadata && scene.metadata.pointShadowGenerator;
  if (oldPointShadow) { try { oldPointShadow.dispose(); } catch { /* 已释放 */ } }
  disposeEnvironmentTexture(scene);

  if (env.clearColor) {
    const c = Color3.FromHexString(env.clearColor);
    scene.clearColor = new Color4(c.r, c.g, c.b, 1);
  }

  if (env.fog && env.fog.mode !== 'none') {
    const modeMap = {
      exp: Scene.FOGMODE_EXP,
      exp2: Scene.FOGMODE_EXP2,
      linear: Scene.FOGMODE_LINEAR,
    };
    scene.fogMode = modeMap[env.fog.mode] ?? Scene.FOGMODE_NONE;
    if (typeof env.fog.density === 'number') scene.fogDensity = env.fog.density;
    if (typeof env.fog.start === 'number') scene.fogStart = env.fog.start;
    if (typeof env.fog.end === 'number') scene.fogEnd = env.fog.end;
    if (env.fog.color) scene.fogColor = Color3.FromHexString(env.fog.color);
  }

  const lights = {};
  if (env.hemisphericLight) {
    const h = env.hemisphericLight;
    const light = new HemisphericLight('hemi', Vector3.FromArray(h.direction ?? [0.2, 1, 0.1]), scene);
    light.intensity = h.intensity ?? 0.75;
    if (h.diffuse) light.diffuse = Color3.FromHexString(h.diffuse);
    if (h.groundColor) light.groundColor = Color3.FromHexString(h.groundColor);
    lights.hemi = applyLightExtras(light, h, 'hemi');
  }

  let directional = null;
  if (env.directionalLight) {
    const d = env.directionalLight;
    const light = new DirectionalLight('dir', Vector3.FromArray(d.direction ?? [0.35, -1, 0.25]), scene);
    light.intensity = d.intensity ?? 0.5;
    if (d.diffuse) light.diffuse = Color3.FromHexString(d.diffuse);
    directional = light;
    lights.dir = applyLightExtras(light, d, 'dir');
  }

  let pointLight = null;
  if (env.pointLight) {
    const p = env.pointLight;
    const light = new PointLight('accent', Vector3.FromArray(p.position ?? [0, 9, -8]), scene);
    light.intensity = p.intensity ?? 0.5;
    if (p.diffuse) light.diffuse = Color3.FromHexString(p.diffuse);
    pointLight = light;
    lights.point = applyLightExtras(light, p, 'point');
  }

  let glow = null;
  const glowInfo = { enabled: false, intensity: 0, blurKernelSize: 64, samples: 1 };
  if (env.glow && env.glow.enabled !== false) {
    const blurKernelSize = Math.round(Math.max(16, Math.min(256, Number(env.glow.blurKernelSize) || 64)));
    const samples = [1, 2, 4].includes(Number(env.glow.samples)) ? Number(env.glow.samples) : 1;
    const effectiveSamples = quality === 'low' ? 1 : (quality === 'medium' ? Math.min(samples, 2) : samples);
    glow = new GlowLayer('glow', scene, {
      blurKernelSize,
      mainTextureSamples: effectiveSamples,
    });
    glow.intensity = env.glow.intensity ?? 0.55;
    glowInfo.enabled = true;
    glowInfo.intensity = glow.intensity;
    glowInfo.blurKernelSize = blurKernelSize;
    glowInfo.samples = effectiveSamples;
  }

  let shadow = null;
  let pointShadow = null;
  let shadowInfo = null;
  let pointShadowInfo = null;
  const shadowCfg = env.shadows || {};
  const shadowEnabled = !!(shadowCfg.enabled);
  const cascadeCount = shadowCascadeCount(shadowCfg);
  if (shadowEnabled && directional && directional.isEnabled()) {
    const mapSize = shadowMapSize(shadowCfg, quality);
    // 级联阴影（cascades 2/3/4）：CascadedShadowGenerator 将视锥按 lambda 拆分为多级 CSM
    const generator = cascadeCount >= 2
      ? new CascadedShadowGenerator(mapSize, directional)
      : new ShadowGenerator(mapSize, directional);
    if (cascadeCount >= 2) {
      generator.numCascades = cascadeCount;
      generator.lambda = clampNum(shadowCfg.cascadeLambda, 0, 1, 0.5);
      generator.stabilizeCascades = true;
    } else {
      directional.autoCalcShadowZBounds = true;
    }
    shadowInfo = configureShadowGenerator(generator, shadowCfg, quality);
    shadowInfo.className = generator.getClassName ? generator.getClassName() : 'ShadowGenerator';
    shadowInfo.cascades = cascadeCount;
    shadowInfo.cascadeLambda = cascadeCount >= 2 ? generator.lambda : null;
    shadow = generator;
  }
  // 点光阴影（pointEnabled）：以点光为光源的全向 cube shadow map，独立于平行光阴影开关
  if (shadowEnabled && shadowCfg.pointEnabled && pointLight && pointLight.isEnabled()) {
    const pg = new ShadowGenerator(shadowMapSize(shadowCfg, quality), pointLight);
    pointShadowInfo = configureShadowGenerator(pg, shadowCfg, quality);
    pointShadowInfo.className = pg.getClassName ? pg.getClassName() : 'ShadowGenerator';
    pointShadowInfo.cascades = 0;
    pointShadowInfo.point = true;
    pointShadow = pg;
  }

  // ③ IBL：source='procedural' 程序化全景（零外部资源）/ source='file' 外部 HDRI（.hdr）或等距柱状图片
  const iblResult = createEnvironmentTexture(scene, env.ibl, quality, onRenderChange);
  const iblInfo = iblResult ? iblResult.info : { enabled: false };

  scene.metadata = {
    ...(scene.metadata || {}),
    shadowGenerator: shadow,
    pointShadowGenerator: pointShadow,
  };
  const counts = registerShadowCasters(scene, shadow);
  if (shadowInfo) {
    shadowInfo.casters = counts.casters;
    shadowInfo.receivers = counts.receivers;
  }
  if (pointShadow) {
    registerShadowCasters(scene, pointShadow);
    pointShadowInfo.casters = counts.casters;
    pointShadowInfo.receivers = counts.receivers;
    if (shadowInfo) shadowInfo.point = true;
  } else if (shadowInfo) {
    shadowInfo.point = false;
  }
  scene.metadata.render = {
    quality, ibl: iblInfo, shadows: shadowInfo, pointShadows: pointShadowInfo, glow: glowInfo, lights,
  };
  return { glow, shadow, pointShadow, ibl: iblResult ? iblResult.texture : null, render: scene.metadata.render };
}
