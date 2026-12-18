#!/usr/bin/env node
// GLB 脱敏工具：把内部资产转成可公开的示例资产
//   - 去掉名称前缀（如 JJ_ → 通用命名）
//   - 删除烘焙进几何的文字网格（铭牌/楼层工艺标签），避免泄露产线信息
//   - 写入新的 asset.copyright / extras 标注脱敏来源
//   - 重建 GLB 容器（JSON chunk 长度变化后重新 4 字节对齐，保留原 BIN chunk）
//
// 用法：
//   node tools/sanitize-glb.mjs --in viewer/public/models/jijing-building.glb \
//        --out viewer/public/models/plant-building.glb --strip-prefix JJ_ --strip-text
import fs from 'node:fs';
import path from 'node:path';

function arg(name, dflt = null) {
  const i = process.argv.indexOf('--' + name);
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) return process.argv[i + 1];
  return dflt;
}
const hasFlag = (name) => process.argv.includes('--' + name);

function readGlb(file) {
  const buf = fs.readFileSync(file);
  if (buf.readUInt32LE(0) !== 0x46546C67) throw new Error('不是 GLB 文件: ' + file);
  const version = buf.readUInt32LE(4);
  const total = buf.readUInt32LE(8);
  let off = 12;
  let json = null;
  let bin = null;
  while (off < total) {
    const len = buf.readUInt32LE(off);
    const type = buf.readUInt32LE(off + 4);
    const data = buf.slice(off + 8, off + 8 + len);
    if (type === 0x4E4F534A) json = JSON.parse(data.toString('utf8'));
    else if (type === 0x004E4942) bin = data;
    off += 8 + len + ((4 - (len % 4)) % 4) * 0; // chunk 长度已含对齐
  }
  if (!json) throw new Error('缺少 JSON chunk: ' + file);
  return { version, json, bin };
}

function writeGlb(file, version, json, bin) {
  const jsonRaw = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonPad = (4 - (jsonRaw.length % 4)) % 4;
  const jsonChunk = Buffer.concat([jsonRaw, Buffer.alloc(jsonPad, 0x20)]);
  const chunks = [];
  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(jsonChunk.length, 0);
  jsonHeader.writeUInt32LE(0x4E4F534A, 4);
  chunks.push(jsonHeader, jsonChunk);
  let binLen = 0;
  if (bin && bin.length) {
    const binHeader = Buffer.alloc(8);
    binHeader.writeUInt32LE(bin.length, 0);
    binHeader.writeUInt32LE(0x004E4942, 4);
    chunks.push(binHeader, bin);
    binLen = 8 + bin.length;
  }
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546C67, 0);
  header.writeUInt32LE(version, 4);
  header.writeUInt32LE(12 + body.length, 8);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.concat([header, body]));
  return { total: 12 + body.length, binLen };
}

const inFile = arg('in');
const outFile = arg('out');
const stripPrefix = arg('strip-prefix', null);
const stripText = hasFlag('strip-text');
const copyright = arg('copyright', 'OpenDigitalTwinStudio contributors');
if (!inFile || !outFile) {
  console.error('用法: node tools/sanitize-glb.mjs --in <src.glb> --out <dst.glb> [--strip-prefix JJ_] [--strip-text]');
  process.exit(1);
}

const { version, json, bin } = readGlb(inFile);
const before = { meshes: (json.meshes || []).length, nodes: (json.nodes || []).length };

// 1) 删除文字网格（铭牌 / 工艺标签），同时移除引用它们的节点与对应材质
let removedMeshes = 0;
if (stripText && json.meshes) {
  const isText = (m) => /文本|text|label|sign/i.test(String(m.name || ''));
  const removedIdx = new Set();
  const kept = [];
  const meshRemap = new Map(); // 旧 mesh 索引 → 新 mesh 索引
  json.meshes.forEach((m, i) => {
    if (isText(m)) { removedIdx.add(i); return; }
    meshRemap.set(i, kept.length);
    kept.push(m);
  });
  removedMeshes = removedIdx.size;
  json.meshes = kept;
  if (json.nodes) {
    // 引用被移除网格的节点一并删除（它们只为该几何存在），保留有子节点的节点但清空命名
    const keptNodes = [];
    for (const n of json.nodes) {
      if (typeof n.mesh === 'number') {
        if (removedIdx.has(n.mesh)) {
          if (!n.children || !n.children.length) continue; // 整节点移除
          delete n.mesh;
          n.name = 'Removed';
        } else if (meshRemap.has(n.mesh)) {
          n.mesh = meshRemap.get(n.mesh); // 关键：重排后重映射索引
        }
      }
      keptNodes.push(n);
    }
    json.nodes = keptNodes;
  }
  // 清理不再被引用的材质
  if (json.materials) {
    const used = new Set();
    for (const m of json.meshes) for (const p of m.primitives || []) if (typeof p.material === 'number') used.add(p.material);
    const keptMats = [];
    const remap = new Map();
    json.materials.forEach((mat, i) => {
      if (used.has(i)) { remap.set(i, keptMats.length); keptMats.push(mat); }
    });
    json.materials = keptMats;
    for (const m of json.meshes) {
      for (const p of m.primitives || []) {
        if (typeof p.material === 'number' && remap.has(p.material)) p.material = remap.get(p.material);
      }
    }
  }
}

// 2) 去掉内部命名前缀
function strip(name) {
  if (!stripPrefix || typeof name !== 'string') return name;
  return name.startsWith(stripPrefix) ? name.slice(stripPrefix.length) : name;
}
for (const key of ['nodes', 'meshes', 'materials', 'cameras', 'lights']) {
  for (const item of json[key] || []) if (item && typeof item.name === 'string') item.name = strip(item.name);
}

// 3) 标注脱敏来源
json.asset = json.asset || {};
json.asset.copyright = copyright;
json.asset.extras = { ...(json.asset.extras || {}), sanitized: true, sanitize: 'tools/sanitize-glb.mjs', strippedText: stripText, strippedPrefix: stripPrefix || null };

const out = writeGlb(outFile, version, json, bin);
console.log(`[sanitize-glb] ${inFile} -> ${outFile}  网格 ${before.meshes}→${(json.meshes || []).length}（移除文字网格 ${removedMeshes}）  节点 ${before.nodes}→${(json.nodes || []).length}  体积 ${(out.total / 1048576).toFixed(2)} MB`);
