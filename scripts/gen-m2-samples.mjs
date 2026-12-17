#!/usr/bin/env node
// 生成 M2 样例到 viewer/public/models/（若 viewer/dist 已存在则同步一份到 dist/models，与 /api/models 上传行为一致）
// 运行：npm run samples:m2   （等价于 node scripts/gen-m2-samples.mjs）
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  makeObjSample,
  makeStlSample,
  makeFbxSample,
  makePlySample,
  makePcdSample,
  makeLasSample,
} from './m2-samples-lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_MODELS = path.join(ROOT, 'viewer', 'public', 'models');
const DIST_MODELS = path.join(ROOT, 'viewer', 'dist', 'models');
const CAD_DIR = path.join(ROOT, 'samples', 'm2', 'cad');
const CONVERTER = path.join(ROOT, 'tools', 'convert-cad.mjs');
const hasDist = fs.existsSync(path.join(ROOT, 'viewer', 'dist'));

fs.mkdirSync(PUBLIC_MODELS, { recursive: true });

function writeSample(name, data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
  fs.writeFileSync(path.join(PUBLIC_MODELS, name), buf);
  if (hasDist) {
    fs.mkdirSync(DIST_MODELS, { recursive: true });
    fs.writeFileSync(path.join(DIST_MODELS, name), buf);
  }
  console.log(`[samples:m2] ${name.padEnd(20)} ${String(buf.length).padStart(8)} bytes${hasDist ? '  (public + dist)' : ''}`);
}

writeSample('m2-valve.obj', makeObjSample());
writeSample('m2-impeller.stl', makeStlSample());
writeSample('m2-cabinet.fbx', makeFbxSample());
writeSample('m2-scan.ply', makePlySample());
writeSample('m2-scan.pcd', makePcdSample());
writeSample('m2-scan.las', makeLasSample());

// CAD：STEP / IGES 离线转换 → GLB
const cadJobs = [
  { src: path.join(CAD_DIR, 'cube.stp'), out: 'm2-cad-step.glb', args: ['--up', 'z', '--scale', '0.006'] },
  { src: path.join(CAD_DIR, 'cube-10x10.igs'), out: 'm2-cad-iges.glb', args: ['--up', 'y', '--scale', '0.16'] },
];
let failed = false;
for (const job of cadJobs) {
  if (!fs.existsSync(job.src)) {
    console.error(`[samples:m2] 缺少 CAD 原始样例：${job.src}（见 samples/m2/SOURCES.md）`);
    failed = true;
    continue;
  }
  const outPath = path.join(PUBLIC_MODELS, job.out);
  const r = spawnSync(process.execPath, [CONVERTER, job.src, outPath, ...job.args], { stdio: 'inherit' });
  if (r.status !== 0) {
    console.error(`[samples:m2] CAD 转换失败：${job.src}`);
    failed = true;
    continue;
  }
  const buf = fs.readFileSync(outPath);
  if (hasDist) {
    fs.mkdirSync(DIST_MODELS, { recursive: true });
    fs.writeFileSync(path.join(DIST_MODELS, job.out), buf);
  }
  console.log(`[samples:m2] ${job.out.padEnd(20)} ${String(buf.length).padStart(8)} bytes${hasDist ? '  (public + dist)' : ''}`);
}
if (failed) process.exit(1);
console.log('[samples:m2] 完成：8 个样例文件已写入 viewer/public/models/');
