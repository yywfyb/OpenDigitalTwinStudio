// 点云渲染（Babylon）：单个 Mesh（Position + RGBA Color 顶点数据）+ StandardMaterial(pointsCloud)
// 说明：Babylon 在 material.fillMode=PointFillMode 时走 drawArraysType(PointList)，不需要索引缓冲；
// 颜色来自顶点色（default.fragment 中 baseColor.rgb *= vColor.rgb），disableLighting 后即为纯点色。
import { Mesh, StandardMaterial, Color3, VertexBuffer } from '@babylonjs/core';

export function clampPointSize(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 2;
  return Math.min(20, Math.max(1, n));
}

export function makePointMaterial(scene, name, pointSize = 2) {
  const mat = new StandardMaterial(name, scene);
  mat.pointsCloud = true;
  mat.pointSize = clampPointSize(pointSize);
  // 无光照显示顶点色：StandardMaterial 关闭光照后 diffuseBase=0，靠 emissive 提供「1」的乘子
  // （finalDiffuse = clamp(0 + emissiveColor + vAmbient) * baseColor.rgb，baseColor 已乘 vColor 顶点色）
  mat.disableLighting = true;
  mat.diffuseColor = Color3.White();
  mat.emissiveColor = Color3.White();
  mat.specularColor = Color3.Black();
  mat.backFaceCulling = false;
  return mat;
}

// 用解析结果（positions Float32Array、colors RGBA Float32Array）构建点云网格
export function buildPointCloudMesh(scene, def, root, data) {
  const pointSize = clampPointSize(def.pointcloud && def.pointcloud.pointSize);
  const mesh = new Mesh(`${def.id}.points`, scene);
  // 无索引：仅顶点位置与顶点色（4 分量 RGBA）
  mesh.setVerticesData(VertexBuffer.PositionKind, data.positions, false);
  mesh.setVerticesData(VertexBuffer.ColorKind, data.colors, false, 4);
  // 关键：Babylon 9 的 mesh._draw() 对「无索引且非 _unIndexed」的网格会直接跳过绘制；
  // 点云没有索引缓冲，必须标记 isUnIndexed，drawArraysType(PointFillMode) 才会真正执行
  mesh.isUnIndexed = true;
  const mat = makePointMaterial(scene, `${def.id}.pointsMat`, pointSize);
  mesh.material = mat;
  try {
    mesh.refreshBoundingInfo();
  } catch { /* 包围盒刷新失败不影响显示 */ }
  mesh.parent = root;
  mesh.isPickable = true;
  return { mesh, material: mat };
}

// materialRef 生效后（PBR/Standard/NodeMaterial）重新套用点云渲染参数：
// fillMode=PointFillMode + 点尺寸；StandardMaterial 关闭光照与高光，保留 diffuse（= 材质 baseColor）与顶点色相乘
export function tunePointCloudMaterial(materials, def) {
  const size = clampPointSize(def && def.pointcloud && def.pointcloud.pointSize);
  for (const mat of materials || []) {
    if (!mat) continue;
    try {
      mat.pointsCloud = true;
      if (mat instanceof StandardMaterial) {
        mat.pointSize = size;
        mat.disableLighting = true;
        // 关闭光照后 emissive 作为顶点色/漫反射色的乘子（白色），否则未点亮材质会渲染为全黑
        mat.emissiveColor = Color3.White();
        mat.specularColor = Color3.Black();
        mat.backFaceCulling = false;
      }
    } catch { /* 单个材质设置失败忽略 */ }
  }
  return materials;
}

// 不依赖材质库的兜底调节（用于 def.material 覆盖 clone 之后）
export function applyPointCloudMaterialTuning(primary, def) {
  if (!primary || !primary.material) return;
  tunePointCloudMaterial([primary.material], def);
}
