#!/usr/bin/env node
// 公开资产脱敏自检：CI 与本地共用
//   1) 公开场景/模型不得残留内部标识（产线名称、图纸出处、内部前缀等）
//   2) 已脱敏资产必须存在（plant-factory-demo 及其模型）
//   3) 原始内部资产不应出现在将被发布的目录中
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCENES = path.join(ROOT, 'viewer/public/scenes');
const MODELS = path.join(ROOT, 'viewer/public/models');

// 内部标识黑名单（命中即视为未脱敏）
const FORBIDDEN = [
  /鸡精/, /烘干/, /制粒/, /配料混料/, /原料投料/, /空置层/, /一号厂房/,
  /jijing/i, /\bJJ_/, /DWG/i, /\d{8}\(\d\)\.dwg/i,
];

const PUBLIC_SCENES = ['plant-factory-demo.scene.json'];
const PUBLIC_MODELS = [
  'plant-floor-f1.glb', 'plant-floor-f2.glb', 'plant-floor-f3.glb',
  'plant-floor-f4.glb', 'plant-floor-f5.glb', 'plant-floor-f6.glb', 'plant-roof.glb',
];

let failures = 0;
const fail = (msg) => { failures++; console.error('FAIL  ' + msg); };
const ok = (msg) => console.log('PASS  ' + msg);

// 1) 公开场景内容检查
for (const name of PUBLIC_SCENES) {
  const file = path.join(SCENES, name);
  if (!fs.existsSync(file)) { fail(`公开场景缺失: ${name}`); continue; }
  const raw = fs.readFileSync(file, 'utf8');
  const hits = FORBIDDEN.filter((re) => re.test(raw)).map((re) => String(re));
  if (hits.length) fail(`公开场景残留内部标识 ${name}: ${hits.join(', ')}`);
  else ok(`公开场景已脱敏: ${name}`);
}

// 2) 公开模型：文件名不含内部标识 + GLB 内部名称已去前缀
for (const name of PUBLIC_MODELS) {
  const file = path.join(MODELS, name);
  if (!fs.existsSync(file)) { fail(`公开模型缺失: ${name}`); continue; }
  const buf = fs.readFileSync(file);
  if (buf.readUInt32LE(0) !== 0x46546C67) { fail(`不是合法 GLB: ${name}`); continue; }
  const len = buf.readUInt32LE(12);
  const type = buf.readUInt32LE(16);
  if (type !== 0x4E4F534A) { fail(`GLB 缺少 JSON chunk: ${name}`); continue; }
  const json = JSON.parse(buf.slice(20, 20 + len).toString('utf8'));
  const names = [];
  for (const key of ['nodes', 'meshes', 'materials']) for (const it of json[key] || []) if (it && it.name) names.push(it.name);
  const hits = names.filter((n) => /^(JJ_|文本|text|label|sign)/i.test(n));
  if (hits.length) fail(`公开模型残留内部命名 ${name}: ${hits.slice(0, 5).join(', ')}`);
  else ok(`公开模型已脱敏: ${name}（${names.length} 个命名对象）`);
}

// 3) 内部原始资产不应被 git 跟踪（本地保留但不入库）
let tracked = [];
try {
  const { execFileSync } = await import('node:child_process');
  tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n').map((s) => s.trim()).filter(Boolean);
} catch {
  tracked = [];
}
if (tracked.length) {
  const leaked = tracked.filter((p) => /(^|\/)(jijing[^/]*\.(glb|scene\.json))$/.test(p));
  if (leaked.length) fail(`内部原始资产被 git 跟踪: ${leaked.join(', ')}`);
  else ok('git 未跟踪内部原始资产');
} else {
  console.log('SKIP  非 git 环境，跳过跟踪检查');
}

console.log(failures ? `\n结果：${failures} 项失败` : '\n结果：全部通过');
process.exit(failures ? 1 : 0);
