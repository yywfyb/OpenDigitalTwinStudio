// 生成 /viewer/public/models/pulse.gltf：24 顶点立方体 + 内嵌 base64 buffer，
// 自带 AnimationGroup「Pulse」（translation 悬浮 / scale 呼吸 / rotation 旋转，1s，LINEAR）。
// 供 schema v1.7 动画时间线 gltf 轨道 E2E 使用。运行：node tools/gen-pulse-gltf.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(__dirname, '..', 'viewer', 'public', 'models', 'pulse.gltf');

// 24 顶点立方体（每面 4 顶点、独立法线），尺寸 1×1×1，底部在 y=0
const faces = [
  { n: [0, 0, 1], v: [[-0.5, 0, 0.5], [0.5, 0, 0.5], [0.5, 1, 0.5], [-0.5, 1, 0.5]] }, // front
  { n: [0, 0, -1], v: [[0.5, 0, -0.5], [-0.5, 0, -0.5], [-0.5, 1, -0.5], [0.5, 1, -0.5]] }, // back
  { n: [1, 0, 0], v: [[0.5, 0, 0.5], [0.5, 0, -0.5], [0.5, 1, -0.5], [0.5, 1, 0.5]] }, // right
  { n: [-1, 0, 0], v: [[-0.5, 0, -0.5], [-0.5, 0, 0.5], [-0.5, 1, 0.5], [-0.5, 1, -0.5]] }, // left
  { n: [0, 1, 0], v: [[-0.5, 1, 0.5], [0.5, 1, 0.5], [0.5, 1, -0.5], [-0.5, 1, -0.5]] }, // top
  { n: [0, -1, 0], v: [[-0.5, 0, -0.5], [0.5, 0, -0.5], [0.5, 0, 0.5], [-0.5, 0, 0.5]] }, // bottom
];

const positions = [];
const normals = [];
const indices = [];
for (const [fi, f] of faces.entries()) {
  for (const v of f.v) { positions.push(...v); normals.push(...f.n); }
  const b = fi * 4;
  indices.push(b, b + 1, b + 2, b, b + 2, b + 3);
}

// 动画：t = 0 / 0.5 / 1s
const times = [0, 0.5, 1];
const translations = [0, 0, 0, 0, 0.45, 0, 0, 0, 0];
const scales = [1, 1, 1, 1.25, 1.25, 1.25, 1, 1, 1];
const rotQ = (a) => [0, Math.sin(a / 2), 0, Math.cos(a / 2)];
const rotations = [...rotQ(0), ...rotQ(Math.PI), ...rotQ(2 * Math.PI)];

const f32 = (arr) => Buffer.from(new Float32Array(arr).buffer);
const u16 = (arr) => Buffer.from(new Uint16Array(arr).buffer);

const chunks = [
  f32(positions), // 0
  f32(normals), // 1
  u16(indices), // 2
  f32(times), // 3
  f32(translations), // 4
  f32(scales), // 5
  f32(rotations), // 6
];
const bufferViews = [];
const accessors = [];
let offset = 0;
const pushView = (buf, target) => {
  // 4 字节对齐
  if (offset % 4) offset += 4 - (offset % 4);
  bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: buf.length, ...(target ? { target } : {}) });
  offset += buf.length;
  return bufferViews.length - 1;
};
const posView = pushView(chunks[0], 34962);
const nrmView = pushView(chunks[1], 34962);
const idxView = pushView(chunks[2], 34963);
const timeView = pushView(chunks[3]);
const trView = pushView(chunks[4]);
const scView = pushView(chunks[5]);
const rotView = pushView(chunks[6]);

const min = [Math.min(...positions.filter((_, i) => i % 3 === 0)), Math.min(...positions.filter((_, i) => i % 3 === 1)), Math.min(...positions.filter((_, i) => i % 3 === 2))];
const max = [Math.max(...positions.filter((_, i) => i % 3 === 0)), Math.max(...positions.filter((_, i) => i % 3 === 1)), Math.max(...positions.filter((_, i) => i % 3 === 2))];

accessors.push(
  { bufferView: posView, componentType: 5126, count: 24, type: 'VEC3', min, max },
  { bufferView: nrmView, componentType: 5126, count: 24, type: 'VEC3' },
  { bufferView: idxView, componentType: 5123, count: 36, type: 'SCALAR' },
  { bufferView: timeView, componentType: 5126, count: 3, type: 'SCALAR', min: [0], max: [1] },
  { bufferView: trView, componentType: 5126, count: 3, type: 'VEC3' },
  { bufferView: scView, componentType: 5126, count: 3, type: 'VEC3' },
  { bufferView: rotView, componentType: 5126, count: 3, type: 'VEC4' },
);

const binary = Buffer.alloc(offset);
let cur = 0;
for (const [i, buf] of chunks.entries()) {
  if (cur % 4) cur += 4 - (cur % 4);
  // 与 pushView 的对齐逻辑保持一致
  const view = bufferViews[i === 0 ? 0 : i === 1 ? 1 : i === 2 ? 2 : i === 3 ? 3 : i === 4 ? 4 : i === 5 ? 5 : 6];
  buf.copy(binary, view.byteOffset);
  cur = view.byteOffset + buf.length;
}

const gltf = {
  asset: { version: '2.0', generator: 'dt-studio gen-pulse-gltf' },
  scene: 0,
  scenes: [{ name: 'PulseScene', nodes: [0] }],
  nodes: [{ name: 'PulseBody', mesh: 0 }],
  meshes: [{
    name: 'PulseMesh',
    primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }],
  }],
  materials: [{
    name: 'PulseEmissive',
    doubleSided: true,
    pbrMetallicRoughness: {
      baseColorFactor: [0.15, 0.85, 1, 1],
      metallicFactor: 0.1,
      roughnessFactor: 0.35,
    },
    emissiveFactor: [0.1, 0.55, 0.75],
  }],
  animations: [{
    name: 'Pulse',
    channels: [
      { sampler: 0, target: { node: 0, path: 'translation' } },
      { sampler: 1, target: { node: 0, path: 'scale' } },
      { sampler: 2, target: { node: 0, path: 'rotation' } },
    ],
    samplers: [
      { input: 3, output: 4, interpolation: 'LINEAR' },
      { input: 3, output: 5, interpolation: 'LINEAR' },
      { input: 3, output: 6, interpolation: 'LINEAR' },
    ],
  }],
  accessors,
  bufferViews,
  buffers: [{
    byteLength: binary.length,
    uri: `data:application/octet-stream;base64,${binary.toString('base64')}`,
  }],
};

fs.writeFileSync(out, JSON.stringify(gltf, null, 2));
console.log(`written ${out} (${fs.statSync(out).size} bytes, buffer ${binary.length} bytes)`);
