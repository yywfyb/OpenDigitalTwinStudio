// 生成自建示例模型 viewer/public/models/robot.glb（P2-M2）
// - 低多边形 AGV 巡检机器人：底盘/顶板/防撞条/立杆/传感器/天线 + 4 轮
// - 纯 Node 实现（无第三方依赖），输出合法 glTF 2.0 GLB（单 scene、单 buffer）
// 用法：node tools/gen-sample-glb.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'viewer', 'public', 'models', 'robot.glb');

// ---------- 几何原语 ----------
function box(sx, sy, sz) {
  const hx = sx / 2, hy = sy / 2, hz = sz / 2;
  const faces = [
    { n: [1, 0, 0], v: [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]] },
    { n: [-1, 0, 0], v: [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]] },
    { n: [0, 1, 0], v: [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]] },
    { n: [0, -1, 0], v: [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]] },
    { n: [0, 0, 1], v: [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]] },
    { n: [0, 0, -1], v: [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]] },
  ];
  const positions = [], normals = [], indices = [];
  for (const f of faces) {
    const base = positions.length / 3;
    for (const p of f.v) { positions.push(...p); normals.push(...f.n); }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    // 断言面朝向：cross(b-a, c-a) 与法线同向
    const [a, b, c] = f.v;
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const cr = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
    if (cr[0] * f.n[0] + cr[1] * f.n[1] + cr[2] * f.n[2] <= 0) throw new Error('box face winding error');
  }
  return { positions, normals, indices };
}

function cylinderZ(r, halfLen, segs = 12) {
  const positions = [], normals = [], indices = [];
  const ring = (z) => Array.from({ length: segs }, (_, i) => {
    const a = (i / segs) * Math.PI * 2;
    return [Math.cos(a) * r, Math.sin(a) * r, z];
  });
  const front = ring(halfLen), back = ring(-halfLen);
  for (let i = 0; i < segs; i++) {
    const a0 = back[i], a1 = back[(i + 1) % segs], b0 = front[i], b1 = front[(i + 1) % segs];
    const mid = ((i + 0.5) / segs) * Math.PI * 2;
    const n = [Math.cos(mid), Math.sin(mid), 0];
    const base = positions.length / 3;
    for (const p of [a0, a1, b1, b0]) { positions.push(...p); normals.push(...n); }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  // 前盖 (+z) 扇形，逆时针朝向 +z
  const fc = positions.length / 3;
  positions.push(0, 0, halfLen); normals.push(0, 0, 1);
  for (const p of front) { positions.push(...p); normals.push(0, 0, 1); }
  for (let i = 0; i < segs; i++) indices.push(fc, fc + 1 + i, fc + 1 + ((i + 1) % segs));
  // 后盖 (-z)
  const bc = positions.length / 3;
  positions.push(0, 0, -halfLen); normals.push(0, 0, -1);
  for (const p of back) { positions.push(...p); normals.push(0, 0, -1); }
  for (let i = 0; i < segs; i++) indices.push(bc, bc + 1 + ((i + 1) % segs), bc + 1 + i);
  return { positions, normals, indices };
}

// ---------- 材质 ----------
const MATERIALS = [
  { name: 'body-orange', color: [0.85, 0.45, 0.13, 1], metallic: 0.25, roughness: 0.55 },
  { name: 'dark-plastic', color: [0.13, 0.15, 0.19, 1], metallic: 0.1, roughness: 0.8 },
  { name: 'rubber', color: [0.06, 0.07, 0.09, 1], metallic: 0.0, roughness: 0.95 },
  { name: 'sensor-cyan', color: [0.1, 0.6, 0.85, 1], metallic: 0.2, roughness: 0.3, emissive: [0.05, 0.55, 0.85] },
];

// ---------- 部件（几何在原点，节点平移到位） ----------
const parts = [
  { name: 'chassis', mat: 0, geo: box(1.1, 0.3, 0.72), at: [0, 0.45, 0] },
  { name: 'top-plate', mat: 1, geo: box(1.02, 0.05, 0.64), at: [0, 0.625, 0] },
  { name: 'bumper', mat: 1, geo: box(0.05, 0.16, 0.62), at: [0.575, 0.4, 0] },
  { name: 'mast', mat: 1, geo: box(0.16, 0.55, 0.16), at: [-0.3, 0.925, 0] },
  { name: 'sensor-head', mat: 3, geo: box(0.24, 0.16, 0.2), at: [-0.3, 1.28, 0] },
  { name: 'antenna', mat: 1, geo: box(0.04, 0.4, 0.04), at: [0.32, 0.85, 0.24] },
  { name: 'wheel-fr', mat: 2, geo: cylinderZ(0.17, 0.06), at: [0.5, 0.17, 0.36] },
  { name: 'wheel-fl', mat: 2, geo: cylinderZ(0.17, 0.06), at: [0.5, 0.17, -0.36] },
  { name: 'wheel-rr', mat: 2, geo: cylinderZ(0.17, 0.06), at: [-0.5, 0.17, 0.36] },
  { name: 'wheel-rl', mat: 2, geo: cylinderZ(0.17, 0.06), at: [-0.5, 0.17, -0.36] },
];

// ---------- 组装 buffer ----------
const chunks = [];
const bufferViews = [];
const accessors = [];
let offset = 0;

function align4() {
  const pad = (4 - (offset % 4)) % 4;
  if (pad) { chunks.push(Buffer.alloc(pad)); offset += pad; }
}
function pushView(typedArray, target) {
  align4();
  const bytes = Buffer.from(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
  const view = { buffer: 0, byteOffset: offset, byteLength: bytes.length };
  if (target) view.target = target;
  chunks.push(bytes);
  offset += bytes.length;
  bufferViews.push(view);
  return bufferViews.length - 1;
}

const meshes = [];
const nodes = [];
for (const part of parts) {
  const p = Float32Array.from(part.geo.positions);
  const n = Float32Array.from(part.geo.normals);
  const idx = Uint16Array.from(part.geo.indices);
  const pv = pushView(p, 34962);
  const nv = pushView(n, 34962);
  const iv = pushView(idx, 34963);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], p[i + k]);
      max[k] = Math.max(max[k], p[i + k]);
    }
  }
  accessors.push({ bufferView: pv, componentType: 5126, count: p.length / 3, type: 'VEC3', min, max });
  accessors.push({ bufferView: nv, componentType: 5126, count: n.length / 3, type: 'VEC3' });
  accessors.push({ bufferView: iv, componentType: 5123, count: idx.length, type: 'SCALAR' });
  const aPos = accessors.length - 3, aNor = accessors.length - 2, aIdx = accessors.length - 1;
  meshes.push({
    name: part.name,
    primitives: [{ attributes: { POSITION: aPos, NORMAL: aNor }, indices: aIdx, material: part.mat, mode: 4 }],
  });
  nodes.push({ name: part.name, mesh: meshes.length - 1, translation: part.at });
}
nodes.push({ name: 'AGV-Robot', children: parts.map((_, i) => i) });
const rootIdx = nodes.length - 1;

const totalBin = offset;
const json = {
  asset: { version: '2.0', generator: 'digital-twin-mvp / tools/gen-sample-glb.mjs' },
  scene: 0,
  scenes: [{ name: 'agv-robot', nodes: [rootIdx] }],
  nodes,
  meshes,
  materials: MATERIALS.map((m) => ({
    name: m.name,
    pbrMetallicRoughness: {
      baseColorFactor: m.color,
      metallicFactor: m.metallic,
      roughnessFactor: m.roughness,
    },
    ...(m.emissive ? { emissiveFactor: m.emissive } : {}),
    doubleSided: false,
  })),
  accessors,
  bufferViews,
  buffers: [{ byteLength: totalBin }],
};

// ---------- 封装 GLB ----------
let jsonBuf = Buffer.from(JSON.stringify(json), 'utf8');
const jsonPad = (4 - (jsonBuf.length % 4)) % 4;
if (jsonPad) jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]);
let binBuf = Buffer.concat(chunks);
const binPad = (4 - (binBuf.length % 4)) % 4;
if (binPad) binBuf = Buffer.concat([binBuf, Buffer.alloc(binPad)]);
json.buffers[0].byteLength = binBuf.length;

const total = 12 + 8 + jsonBuf.length + 8 + binBuf.length;
const header = Buffer.alloc(12);
header.writeUInt32LE(0x46546c67, 0); // 'glTF'
header.writeUInt32LE(2, 4);
header.writeUInt32LE(total, 8);
const jsonHead = Buffer.alloc(8);
jsonHead.writeUInt32LE(jsonBuf.length, 0);
jsonHead.writeUInt32LE(0x4e4f534a, 4); // 'JSON'
const binHead = Buffer.alloc(8);
binHead.writeUInt32LE(binBuf.length, 0);
binHead.writeUInt32LE(0x004e4942, 4); // 'BIN\0'

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, Buffer.concat([header, jsonHead, jsonBuf, binHead, binBuf]));
console.log(`[gen-glb] wrote ${OUT} (${(fs.statSync(OUT).size / 1024).toFixed(1)} KB, ${parts.length} parts)`);
