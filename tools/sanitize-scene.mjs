#!/usr/bin/env node
// 场景脱敏工具：把内部场景转成可公开的示例场景
//   - 清除产线名称、图纸出处、楼层工艺描述等内部标识
//   - 资产 URL / 节点 id 指向脱敏后的模型
//   - 其余几何、相机、动画关键帧、材质保持不变
//
// 用法：
//   node tools/sanitize-scene.mjs --in viewer/public/scenes/jijing-plant.scene.json \
//        --out viewer/public/scenes/plant-factory-demo.scene.json
import fs from 'node:fs';
import path from 'node:path';

function arg(name, dflt = null) {
  const i = process.argv.indexOf('--' + name);
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) return process.argv[i + 1];
  return dflt;
}

const inFile = arg('in');
const outFile = arg('out');
if (!inFile || !outFile) {
  console.error('用法: node tools/sanitize-scene.mjs --in <src.scene.json> --out <dst.scene.json>');
  process.exit(1);
}

const scene = JSON.parse(fs.readFileSync(inFile, 'utf8'));

// 1) 资产 URL：jijing-F1-v3.glb → plant-floor-f1.glb，jijing-roof-v3.glb → plant-roof.glb
const urlMap = {
  '/models/jijing-building.glb': '/models/plant-building.glb',
  '/models/jijing-roof-v3.glb': '/models/plant-roof.glb',
};
for (let i = 1; i <= 6; i++) urlMap[`/models/jijing-F${i}-v3.glb`] = `/models/plant-floor-f${i}.glb`;

// 2) 文本替换表（内部标识 → 通用表述）
const literal = [
  ['一号厂房（鸡精）· 6 层生产楼数字孪生', '多层生产厂房数字孪生示例'],
  ['一号厂房（鸡精）6 层生产楼', '六层生产厂房'],
  ['依据《鸡精生产3-6楼设备布置图》DWG 在 Blender 中还原的 6 层生产楼：3F 烘干、4F 制粒、5F 配料混料、6F 原料投料，1-2F 空置。支持整体展示、分层展示、单层查看（可拖拽旋转）与漫游。',
    '脱敏演示资产：六层生产厂房（3F~6F 布置工业设备，1F~2F 空置）的分层数字孪生示例，支持整体/分层展示、单层查看（可拖拽旋转）与漫游。几何、命名与铭牌文字均已脱敏，不含任何真实产线信息。'],
  ['Blender 5.2 建模导出 jijing-F1..F6.glb / jijing-roof.glb：楼板 / 外墙 / 隔墙 / 柱 / 设备 / 铭牌与悬浮框',
    'Blender 建模导出 plant-floor-f1..f6.glb / plant-roof.glb / plant-building.glb：楼板 / 外墙 / 隔墙 / 柱 / 设备（铭牌与工艺标签已在脱敏阶段移除）'],
  ['鸡精生产3-6楼设备布置图20260312(1).dwg', '已脱敏（原始图纸来源已移除）'],
  ['qoder', 'OpenDigitalTwinStudio Contributors'],
];
const regex = [
  [/(\d)F (空置层|烘干层|制粒层|配料混料层|原料投料层)( 漫游| 查看视角)/g, '$1F$3'],
  [/(\d)F (空置层|烘干层|制粒层|配料混料层|原料投料层)/g, '$1F 层'],
  [/jijing-/g, 'plant-'],
  [/鸡精/g, '食品'],
];

function scrubString(s) {
  if (typeof s !== 'string') return s;
  let out = s;
  for (const [a, b] of literal) out = out.split(a).join(b);
  for (const [re, rep] of regex) out = out.replace(re, rep);
  return out;
}

const changes = [];
function walk(node, keyPath) {
  if (Array.isArray(node)) {
    node.forEach((v, i) => walk(v, `${keyPath}[${i}]`));
    return;
  }
  if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (typeof v === 'string') {
        const nv = scrubString(v);
        if (nv !== v) {
          node[k] = nv;
          changes.push(`${keyPath}.${k}: ${JSON.stringify(v).slice(0, 60)} → ${JSON.stringify(nv).slice(0, 60)}`);
        }
      } else {
        walk(v, keyPath ? `${keyPath}.${k}` : k);
      }
    }
  }
}

// 3) 顶层标识
scene.id = 'plant-factory-demo';
scene.title = '多层生产厂房数字孪生示例';
scene.description = '脱敏演示资产：六层生产厂房（3F~6F 布置工业设备，1F~2F 空置）的分层数字孪生示例，支持整体/分层展示、单层查看与漫游。几何、命名与铭牌文字均已脱敏，不含任何真实产线信息。';
scene.metadata = {
  ...(scene.metadata || {}),
  author: 'OpenDigitalTwinStudio Contributors',
  source: '已脱敏（原始图纸来源已移除）',
  license: 'Apache-2.0（随本仓库示例资产发布）',
  sanitized: true,
  sanitize: 'tools/sanitize-scene.mjs + tools/sanitize-glb.mjs',
};

// 4) 资产 URL（节点 id 保持与 parent 引用一致：由下方 jijing- → plant- 规则统一处理）
for (const n of scene.nodes || []) {
  if (n.gltf && n.gltf.url && urlMap[n.gltf.url]) {
    changes.push(`nodes.${n.id}.gltf.url: ${n.gltf.url} → ${urlMap[n.gltf.url]}`);
    n.gltf.url = urlMap[n.gltf.url];
  }
}

walk(scene, '');

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(scene, null, 2) + '\n', 'utf8');

// 5) 复查：不应再有内部标识
const raw = fs.readFileSync(outFile, 'utf8');
const residual = [...raw.matchAll(/鸡精|烘干|制粒|配料混料|原料投料|空置层|jijing|DWG|\d{8}\(\d\)\.dwg/gi)].map((m) => m[0]);
console.log(`[sanitize-scene] ${inFile} -> ${outFile}`);
console.log(`  替换 ${changes.length} 处，残留内部标识 ${new Set(residual).size} 种${residual.length ? '：' + [...new Set(residual)].join(', ') : ''}`);
for (const c of changes.slice(0, 12)) console.log('  - ' + c);
if (changes.length > 12) console.log(`  … 其余 ${changes.length - 12} 处`);
