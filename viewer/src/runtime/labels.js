// 3D 浮动数据标签（billboard + DynamicTexture），由 scene.json 的 ui.overlays 定义。
import {
  MeshBuilder,
  StandardMaterial,
  DynamicTexture,
  Color3,
  Vector3,
  Mesh,
} from '@babylonjs/core';
import { componentEnabled } from './componentGate.js';

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export function createLabel(scene, key, position, width = 4.6) {
  const W = 560;
  const H = 168;
  const dt = new DynamicTexture('label_' + key, { width: W, height: H }, scene, false);
  dt.hasAlpha = true;

  const mat = new StandardMaterial('labelMat_' + key, scene);
  mat.diffuseTexture = dt;
  mat.opacityTexture = dt;
  mat.emissiveColor = new Color3(1, 1, 1);
  mat.disableLighting = true;
  mat.backFaceCulling = false;

  const plane = MeshBuilder.CreatePlane('labelPlane_' + key, { width, height: (width * H) / W }, scene);
  plane.material = mat;
  plane.billboardMode = Mesh.BILLBOARDMODE_Y;
  plane.position.copyFrom(position);
  plane.isPickable = false;

  let lastKey = '';
  function draw(title, valueLine) {
    const k = title + '|' + valueLine;
    if (k === lastKey) return;
    lastKey = k;
    const ctx = dt.getContext();
    ctx.clearRect(0, 0, W, H);
    // DynamicTexture 上传到 Billboard 平面时 V 方向相反，绘制时做垂直翻转校正
    ctx.save();
    ctx.translate(0, H);
    ctx.scale(1, -1);
    ctx.fillStyle = 'rgba(6, 16, 30, 0.78)';
    roundRect(ctx, 10, 10, W - 20, H - 20, 20);
    ctx.fill();
    ctx.strokeStyle = 'rgba(79, 209, 255, 0.45)';
    ctx.lineWidth = 2;
    roundRect(ctx, 10, 10, W - 20, H - 20, 20);
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#eaf4ff';
    ctx.font = '600 50px "Microsoft YaHei", sans-serif';
    ctx.fillText(title || '', W / 2, 60);
    ctx.fillStyle = '#58d0ff';
    let font = 40;
    ctx.font = `${font}px Consolas, monospace`;
    while (font > 24 && ctx.measureText(valueLine || '').width > W - 56) {
      font -= 2;
      ctx.font = `${font}px Consolas, monospace`;
    }
    ctx.fillText(valueLine || '--', W / 2, 124);
    ctx.restore();
    dt.update(false);
  }

  draw('', '--');
  return { plane, draw };
}

export function createSceneLabels(scene, sceneJson, roots, glowLayer = null) {
  const entries = [];
  const overlays = (sceneJson.ui && sceneJson.ui.overlays) || [];
  for (const overlay of overlays) {
    if (overlay.type !== 'label') continue;
    // v1.8：锚点节点的 Label 组件被禁用 → 不创建标签
    const def = (sceneJson.nodes || []).find((n) => n.id === overlay.anchor);
    if (def && !componentEnabled(def, 'label')) continue;
    const root = roots.get(overlay.anchor);
    if (!root) {
      console.warn('[runtime] label 锚点不存在:', overlay.id, '->', overlay.anchor);
      continue;
    }
    root.computeWorldMatrix(true);
    const offset = overlay.offset || [0, 0, 0];
    const pos = root.getAbsolutePosition().add(Vector3.FromArray(offset));
    const label = createLabel(scene, overlay.id, pos, overlay.width ?? 4.6);
    if (glowLayer) glowLayer.addExcludedMesh(label.plane);
    label.draw(overlay.title || overlay.anchor, '--');
    entries.push({
      overlay,
      label,
      entity: (root.metadata && root.metadata.entityName) || null,
    });
  }
  return entries;
}
