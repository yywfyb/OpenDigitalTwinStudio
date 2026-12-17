#!/usr/bin/env node
// M2 CAD 离线转换管线：STEP / IGES → GLB
// 生成的 .glb 放入 viewer/public/models/ 后，场景即可用 kind=gltf 节点（或模型库 + 引用）渲染。
//
// 依赖：occt-import-js@0.0.23（LGPL-2.1，OpenCASCADE 官方内核的 WASM 构建，根目录 devDependency）
//   - 仅作为「离线开发工具」在命令行独立进程中运行，不进入 viewer / studio / mcp 的任何运行时 bundle
//   - 输出（.glb）是独立数据文件，不包含 occt 代码；如需替换为 FreeCAD CLI 等其它 OCCT 前端，只需保持 CLI 接口一致
//
// 用法：
//   node tools/convert-cad.mjs <input.stp|.step|.igs|.iges> <output.glb> [options]
// 选项：
//   --up z|y|none     CAD 坐标系转 glTF Y-up：z=Z-up 转 Y-up（默认，STEP 常见）；y=保持原样（Y-up，部分 IGES）；none 同 y
//   --scale <n>       统一缩放倍率（默认 1；例如 mm→m 用 0.001）
//   --deflection <n>  线性网格偏差（bounding_box_ratio，默认 0.001）
//   --angular <n>     角度偏差（弧度，默认 0.5）
//   --linear-unit <u> 文件线性单位声明 millimeter|centimeter|meter|inch|foot（默认 millimeter）
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const DEFAULT_COLOR = [0.56, 0.62, 0.7]; // 模型无颜色信息时使用的工业灰蓝

function usage(msg) {
  if (msg) console.error('[convert-cad] ' + msg);
  console.error('用法: node tools/convert-cad.mjs <input.stp|.step|.igs|.iges> <output.glb> [--up z|y|none] [--scale n] [--deflection n] [--angular n] [--linear-unit u]');
  process.exit(1);
}

function parseArgs(argv) {
  const opts = { up: 'z', scale: 1, deflection: 0.001, angular: 0.5, linearUnit: 'millimeter' };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--up') opts.up = String(argv[++i] || '').toLowerCase();
    else if (a === '--scale') opts.scale = Number(argv[++i]);
    else if (a === '--deflection') opts.deflection = Number(argv[++i]);
    else if (a === '--angular') opts.angular = Number(argv[++i]);
    else if (a === '--linear-unit') opts.linearUnit = String(argv[++i] || '').toLowerCase();
    else if (a === '-h' || a === '--help') usage();
    else if (a.startsWith('--')) usage(`未知选项 ${a}`);
    else positional.push(a);
  }
  if (positional.length !== 2) usage('需要输入与输出两个路径参数');
  if (!['z', 'y', 'none'].includes(opts.up)) usage('--up 仅支持 z|y|none');
  if (!Number.isFinite(opts.scale) || opts.scale <= 0) usage('--scale 必须为正数');
  if (!Number.isFinite(opts.deflection) || opts.deflection <= 0) usage('--deflection 必须为正数');
  if (!Number.isFinite(opts.angular) || opts.angular <= 0) usage('--angular 必须为正数');
  return { input: positional[0], output: positional[1], opts };
}

function toTyped(seq, Ctor) {
  if (seq instanceof Ctor) return seq;
  if (ArrayBuffer.isView(seq)) return new Ctor(seq.buffer, seq.byteOffset, Math.floor(seq.byteLength / Ctor.BYTES_PER_ELEMENT));
  return Ctor.from(seq);
}

// CAD 坐标：可选 Z-up → glTF Y-up（绕 X 轴 -90°：(x,y,z) → (x,z,-y)，旋转矩阵 det=+1 不改绕序）
function transformPositions(src, { up, scale }) {
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    const x = src[i];
    let y = src[i + 1];
    let z = src[i + 2];
    if (up === 'z') {
      const ny = z;
      const nz = -y;
      y = ny;
      z = nz;
    }
    out[i] = x * scale;
    out[i + 1] = y * scale;
    out[i + 2] = z * scale;
  }
  return out;
}

function transformNormals(src, { up }) {
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    const x = src[i];
    let y = src[i + 1];
    let z = src[i + 2];
    if (up === 'z') {
      const ny = z;
      const nz = -y;
      y = ny;
      z = nz;
    }
    const len = Math.hypot(x, y, z) || 1;
    out[i] = x / len;
    out[i + 1] = y / len;
    out[i + 2] = z / len;
  }
  return out;
}

function pickColor(color) {
  if (Array.isArray(color) && color.length >= 3) {
    const r = Number(color[0]), g = Number(color[1]), b = Number(color[2]);
    if ([r, g, b].every((v) => Number.isFinite(v) && v >= 0 && v <= 1.001) && r + g + b > 0.02) {
      return [Math.min(1, r), Math.min(1, g), Math.min(1, b)];
    }
  }
  return DEFAULT_COLOR;
}

function buildGlb(parts) {
  const chunks = [];
  let byteLength = 0;
  const bufferViews = [];
  const accessors = [];
  const materials = [];
  const meshes = [];
  const nodes = [];
  const addView = (typed, target) => {
    const pad = (4 - (byteLength % 4)) % 4;
    if (pad) {
      chunks.push(Buffer.alloc(pad));
      byteLength += pad;
    }
    const b = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
    bufferViews.push({ buffer: 0, byteOffset: byteLength, byteLength: b.byteLength, target });
    chunks.push(b);
    byteLength += b.byteLength;
    return bufferViews.length - 1;
  };
  for (const part of parts) {
    const { positions, normals, indices, name, color } = part;
    const vertexCount = positions.length / 3;
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < positions.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        const v = positions[i + k];
        if (v < min[k]) min[k] = v;
        if (v > max[k]) max[k] = v;
      }
    }
    const attributes = {};
    attributes.POSITION = accessors.length;
    accessors.push({
      bufferView: addView(positions, 34962),
      componentType: 5126,
      count: vertexCount,
      type: 'VEC3',
      min,
      max,
    });
    if (normals && normals.length === positions.length) {
      attributes.NORMAL = accessors.length;
      accessors.push({
        bufferView: addView(normals, 34962),
        componentType: 5126,
        count: vertexCount,
        type: 'VEC3',
      });
    }
    const idx = accessors.length;
    accessors.push({
      bufferView: addView(indices, 34963),
      componentType: 5125,
      count: indices.length,
      type: 'SCALAR',
    });
    const matIndex = materials.length;
    materials.push({
      name: `${name || 'part'}Mat`,
      pbrMetallicRoughness: {
        baseColorFactor: [color[0], color[1], color[2], 1],
        metallicFactor: 0.2,
        roughnessFactor: 0.62,
      },
      doubleSided: true,
    });
    meshes.push({
      name: name || `part${meshes.length}`,
      primitives: [{ attributes, indices: idx, material: matIndex, mode: 4 }],
    });
    nodes.push({ name: name || `part${meshes.length - 1}`, mesh: meshes.length - 1 });
  }
  const gltf = {
    asset: { version: '2.0', generator: 'digital-twin-mvp convert-cad (occt-import-js)' },
    scene: 0,
    scenes: [{ nodes: nodes.map((_, i) => i) }],
    nodes,
    meshes,
    materials,
    accessors,
    bufferViews,
    buffers: [{ byteLength }],
  };
  let jsonBuf = Buffer.from(JSON.stringify(gltf), 'utf8');
  const jsonPad = (4 - (jsonBuf.length % 4)) % 4;
  if (jsonPad) jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]);
  const binPad = (4 - (byteLength % 4)) % 4;
  const binLen = byteLength + binPad;
  const total = 12 + 8 + jsonBuf.length + 8 + binLen;
  const out = Buffer.alloc(total);
  out.writeUInt32LE(0x46546c67, 0); // 'glTF'
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(total, 8);
  out.writeUInt32LE(jsonBuf.length, 12);
  out.writeUInt32LE(0x4e4f534a, 16); // 'JSON'
  jsonBuf.copy(out, 20);
  let o = 20 + jsonBuf.length;
  out.writeUInt32LE(binLen, o);
  out.writeUInt32LE(0x004e4942, o + 4); // 'BIN\0'
  let bo = o + 8;
  for (const c of chunks) {
    c.copy(out, bo);
    bo += c.length;
  }
  return out;
}

async function main() {
  const { input, output, opts } = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(input)) usage(`输入文件不存在：${input}`);
  const ext = path.extname(input).toLowerCase();
  const kind = ['.stp', '.step'].includes(ext) ? 'step' : ['.igs', '.iges'].includes(ext) ? 'iges' : null;
  if (!kind) usage(`不支持的 CAD 扩展名 ${ext || '(无)'}（仅支持 .stp/.step/.igs/.iges）`);

  const require2 = createRequire(import.meta.url);
  const occtimportjs = require2('occt-import-js');
  const occt = await occtimportjs();
  const bytes = new Uint8Array(fs.readFileSync(input));
  const params = {
    linearUnit: opts.linearUnit,
    linearDeflectionType: 'bounding_box_ratio',
    linearDeflection: opts.deflection,
    angularDeflection: opts.angular,
  };
  const result = kind === 'step' ? occt.ReadStepFile(bytes, params) : occt.ReadIgesFile(bytes, params);
  if (!result || !result.success) {
    console.error(`[convert-cad] ${kind.toUpperCase()} 解析失败（文件损坏或不含可网格化实体）：${input}`);
    process.exit(1);
  }
  const parts = [];
  let triangles = 0;
  let vertices = 0;
  let skipped = 0;
  for (const m of result.meshes || []) {
    const posRaw = m.attributes && m.attributes.position && m.attributes.position.array;
    const idxRaw = m.index && m.index.array;
    if (!posRaw || !posRaw.length || !idxRaw || !idxRaw.length) {
      skipped++;
      continue;
    }
    const positions = transformPositions(toTyped(posRaw, Float32Array), opts);
    const normals = m.attributes.normal && m.attributes.normal.array && m.attributes.normal.array.length
      ? transformNormals(toTyped(m.attributes.normal.array, Float32Array), opts)
      : null;
    const indices = toTyped(idxRaw, Uint32Array);
    parts.push({
      name: m.name || `part${parts.length}`,
      positions,
      normals,
      indices,
      color: pickColor(m.color),
    });
    vertices += positions.length / 3;
    triangles += indices.length / 3;
  }
  if (!parts.length) {
    console.error(`[convert-cad] ${input} 没有可转换的三角网格（全部为空）`);
    process.exit(1);
  }
  const glb = buildGlb(parts);
  fs.mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
  fs.writeFileSync(output, glb);
  let minY = Infinity, maxY = -Infinity, extent = 0;
  const gMin = [Infinity, Infinity, Infinity], gMax = [-Infinity, -Infinity, -Infinity];
  for (const p of parts) {
    for (let i = 0; i < p.positions.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        const v = p.positions[i + k];
        if (v < gMin[k]) gMin[k] = v;
        if (v > gMax[k]) gMax[k] = v;
      }
    }
  }
  minY = gMin[1];
  maxY = gMax[1];
  extent = Math.max(gMax[0] - gMin[0], gMax[1] - gMin[1], gMax[2] - gMin[2]);
  const f = (n) => Number(n.toFixed(3)).toString();
  console.log(`[convert-cad] ${input} → ${output} (${kind.toUpperCase()}, up=${opts.up}, scale=${opts.scale})`);
  console.log(`[convert-cad] meshes=${parts.length}${skipped ? ` (skipped=${skipped})` : ''}, vertices=${vertices}, triangles=${triangles}, bytes=${glb.length}`);
  console.log(`[convert-cad] bbox x[${f(gMin[0])},${f(gMax[0])}] y[${f(minY)},${f(maxY)}] z[${f(gMin[2])},${f(gMax[2])}] extent=${f(extent)}`);
}

main().catch((e) => {
  console.error('[convert-cad] 失败：', (e && e.message) || e);
  process.exit(1);
});
