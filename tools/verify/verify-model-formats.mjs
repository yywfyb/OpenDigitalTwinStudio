// M2 验证：模型格式扩展（OBJ / STL / FBX / 点云 PLY·PCD·LAS / CAD STEP·IGES→GLB）
// A) 样例与来源：viewer/public/models/m2-*（8 个）+ samples/m2/SOURCES.md + model-formats.scene.json
// B) /api/models：GET 列表（含 format 字段）→ 8 个样例改名副本上传 → GET /models/<name> 字节一致 → 清理；
//    非法内容（伪造 obj/stl/fbx/ply/pcd/las、非法扩展名、路径穿越、超过 20MB 上限）全部拒绝
// C) 点云解析器 Node 单测：PLY ascii/binary、PCD ascii/binary、LAS 1.2、抽样 stride、normalizeMaxPoints、binary_compressed/LAZ 明确报错
// D) CAD 离线转换 CLI：cube.stp / cube-10x10.igs → GLB（exit 0、glTF 魔数、与已入库成品逐字节一致、无参数时 usage 退出 1）
// E) Viewer Runtime（5180，?scene=/scenes/model-formats.scene.json）：
//    dataset.modelNodes/modelLoaded/modelKinds/pointcloud* 自检 + window.__DT_RUNTIME__.modelStats
//    9 个模型节点（gltf 3 / obj 1 / stl 1 / fbx 1 / pointcloud 3）全部实例化、无兜底、子网格顶点数 > 0；
//    点云：PLY 18000 / PCD 12000 / LAS 14000→4667（maxPoints 5000, stride 3），材质 pointsCloud=true、pointSize=2.5
//    控制台无错误 + 截图 logs/verify-model-formats-viewer.png
// F) Studio（5190）：模型库列出样例与格式徽标 → 逐个「+ 引用」8 个样例（节点 kind/url/name、场景树色点、Inspector 区块、
//    root.metadata.modelFallback=false、版本升至 2.0）→ pointSize/maxPoints/unitScale 编辑生效 → OBJ 与点云无效 URL 兜底并恢复；
//    大 LAS（320000 点，≈8MB）上传后默认抽样 106667(stride 3)、maxPoints=40000 → stride 8/sampled 40000；UI 上传改名 STL 副本；
//    不保存场景；全部临时文件清理后 /api/models 不再包含
import puppeteer from 'puppeteer-core';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { setupStudioAuth, setBrowserCookie } from './lib/studio-auth.mjs';
import { makeLasSample } from '../../scripts/m2-samples-lib.mjs';

// Chrome 可执行文件：CI 或非默认安装路径可用 CHROME_PATH 覆盖
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

// 仓库根目录（由脚本自身位置推导，兼容 Windows / Linux CI）
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const STUDIO = process.env.STUDIO_URL || 'http://127.0.0.1:5190';
const RUNTIME = process.env.RUNTIME_URL || 'http://127.0.0.1:5180';
const OUT = path.resolve(process.env.OUT_DIR || REPO_ROOT + '/logs');
const TMP_DIR = path.join(OUT, 'tmp');
const PROJECT = REPO_ROOT;
const MODELS_PUBLIC = path.join(PROJECT, 'viewer', 'public', 'models');
const MODELS_DIST = path.join(PROJECT, 'viewer', 'dist', 'models');
const SCENE_FILE = 'model-formats.scene.json';
const MODEL_LIMIT = 20 * 1024 * 1024;
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(TMP_DIR, { recursive: true });

const failures = [];
function check(cond, msg) {
  if (!cond) {
    failures.push(msg);
    console.error('  ✗ ' + msg);
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------- 临时文件清理（上传/转换产物一律清理，异常退出也执行） ----------------
const createdModels = new Set();
const createdTmp = new Set();
function cleanupModelFile(name) {
  for (const dir of [MODELS_PUBLIC, MODELS_DIST]) {
    try { fs.rmSync(path.join(dir, name), { force: true }); } catch { /* ignore */ }
  }
}
function releaseModel(name) {
  cleanupModelFile(name);
  createdModels.delete(name);
}
process.on('exit', () => {
  for (const n of createdModels) cleanupModelFile(n);
  for (const p of createdTmp) { try { fs.rmSync(p, { force: true }); } catch { /* ignore */ } }
});

const SAMPLES = [
  { name: 'm2-valve.obj', ext: 'obj', kind: 'obj' },
  { name: 'm2-impeller.stl', ext: 'stl', kind: 'stl' },
  { name: 'm2-cabinet.fbx', ext: 'fbx', kind: 'fbx' },
  { name: 'm2-scan.ply', ext: 'ply', kind: 'pointcloud' },
  { name: 'm2-scan.pcd', ext: 'pcd', kind: 'pointcloud' },
  { name: 'm2-scan.las', ext: 'las', kind: 'pointcloud' },
  { name: 'm2-cad-step.glb', ext: 'glb', kind: 'gltf' },
  { name: 'm2-cad-iges.glb', ext: 'glb', kind: 'gltf' },
];
const KIND_LABELS = { gltf: 'glTF', obj: 'OBJ', stl: 'STL', fbx: 'FBX', pointcloud: '点云' };
const BIG_LAS = 'm2-e2e-big.las';
const UI_UPLOAD = 'm2-ui-upload.stl';

// =====================================================================
// A) 样例与来源
// =====================================================================
console.log('== A) 样例文件与来源 ==');
for (const s of SAMPLES) {
  const p = path.join(MODELS_PUBLIC, s.name);
  const ok = fs.existsSync(p) && fs.statSync(p).size > 100;
  check(ok, `缺少样例或为空：viewer/public/models/${s.name}（先运行 npm run samples:m2）`);
  if (ok) console.log(`  ${s.name.padEnd(18)} ${String(fs.statSync(p).size).padStart(8)} B  [${s.kind}]`);
}
const sourcesMd = path.join(PROJECT, 'samples', 'm2', 'SOURCES.md');
const sourcesText = fs.existsSync(sourcesMd) ? fs.readFileSync(sourcesMd, 'utf8') : '';
check(!!sourcesText, '缺少 samples/m2/SOURCES.md（样例来源记录）');
for (const s of SAMPLES) check(sourcesText.includes(s.name), `SOURCES.md 未记录样例 ${s.name}`);
for (const kw of ['cube.stp', 'cube-10x10.igs', 'LGPL-2.1', 'Apache-2.0']) check(sourcesText.includes(kw), `SOURCES.md 缺少来源/许可说明：${kw}`);
check(fs.existsSync(path.join(PROJECT, 'viewer', 'public', 'scenes', SCENE_FILE)), `缺少演示场景 viewer/public/scenes/${SCENE_FILE}`);
{
  const scene = JSON.parse(fs.readFileSync(path.join(PROJECT, 'viewer', 'public', 'scenes', SCENE_FILE), 'utf8'));
  const kinds = scene.nodes.filter((n) => ['gltf', 'obj', 'stl', 'fbx', 'pointcloud'].includes(n.kind));
  check(scene.version === 2, `演示场景 version 应为 2.0（JSON 2），实际 ${scene.version}`);
  check(kinds.length === 9, `演示场景应有 9 个模型节点，实际 ${kinds.length}`);
  const site = scene.nodes.find((n) => n.id === 'site01');
  check(site?.kind === 'pointcloud' && site?.pointcloud?.maxPoints === 5000, '演示场景 site01 应以 maxPoints=5000 演示 LAS 抽样');
}

// =====================================================================
// C 前置：点云解析器 Node 单测（纯 JS，无需浏览器）
// =====================================================================
console.log('== C) 点云解析器单测（pointcloudParse.js） ==');
const Parser = await import(pathToFileURL(path.join(PROJECT, 'viewer', 'src', 'runtime', 'pointcloudParse.js')).href);
{
  // PLY ASCII
  const r = Parser.parsePointCloud(Buffer.from(requireSampleText('m2-scan.ply')), { maxPoints: 150000 });
  check(r.format === 'ply' && r.total === 18000 && r.sampled === 18000 && r.stride === 1 && r.hasRgb === true, `PLY ASCII 解析异常：${r.format} ${r.total} ${r.sampled} ${r.stride} ${r.hasRgb}`);
  check(r.positions.length === 18000 * 3 && r.colors.length === 18000 * 4, 'PLY ASCII positions/colors 长度异常');
  check(r.positions.every((v) => Number.isFinite(v)), 'PLY ASCII 出现非有限坐标');
  // PLY 抽样：stride=4
  const r2 = Parser.parsePointCloud(Buffer.from(makeSampleText('m2-scan.ply')), { maxPoints: 2500 });
  check(r2.total === 18000 && r2.stride === 8 && r2.sampled === 2250 && r2.positions.length === 2250 * 3, `PLY 抽样异常：total=${r2.total} stride=${r2.stride} sampled=${r2.sampled}`);
  // PLY binary_little_endian（3 顶点）
  const head = Buffer.from(['ply', 'format binary_little_endian 1.0', 'element vertex 3', 'property float x', 'property float y', 'property float z',
    'property uchar red', 'property uchar green', 'property uchar blue', 'end_header', ''].join('\n'), 'ascii');
  const body = Buffer.alloc(3 * 15);
  let off = 0;
  for (const [x, y, z, cr, cg, cb] of [[1, 2, 3, 255, 128, 0], [4, 5, 6, 0, 255, 64], [-1, -2, -3, 10, 20, 30]]) {
    body.writeFloatLE(x, off); body.writeFloatLE(y, off + 4); body.writeFloatLE(z, off + 8);
    body[off + 12] = cr; body[off + 13] = cg; body[off + 14] = cb; off += 15;
  }
  const rb = Parser.parsePointCloud(Buffer.concat([head, body]));
  check(rb.format === 'ply' && rb.total === 3 && rb.sampled === 3 && rb.hasRgb === true, 'PLY binary 解析异常');
  check(rb.positions[0] === 1 && rb.positions[1] === 2 && rb.positions[2] === 3 && rb.positions[3] === 4 && rb.positions[8] === -3, 'PLY binary 坐标异常');
  check(Math.abs(rb.colors[0] - 1) < 1e-3 && Math.abs(rb.colors[1] - 128 / 255) < 1e-3 && Math.abs(rb.colors[2]) < 1e-3, 'PLY binary 颜色归一化异常');
  // PCD binary（样例 12000 点）
  const rp = Parser.parsePointCloud(fs.readFileSync(path.join(MODELS_PUBLIC, 'm2-scan.pcd')));
  check(rp.format === 'pcd' && rp.total === 12000 && rp.sampled === 12000 && rp.hasRgb === true && rp.positions.length === 12000 * 3, `PCD binary 解析异常：${rp.format} ${rp.total} ${rp.sampled} ${rp.hasRgb}`);
  // PCD ascii（手工 4 点）
  const pcdAscii = ['# .PCD v0.7', 'VERSION 0.7', 'FIELDS x y z rgb', 'SIZE 4 4 4 4', 'TYPE F F F F', 'COUNT 1 1 1 1',
    'WIDTH 4', 'HEIGHT 1', 'VIEWPOINT 0 0 0 1 0 0 0', 'POINTS 4', 'DATA ascii',
    '1.5 2.5 3.5 4.2108e+06', '-1 -2 -3 0', '0 0 0 0', '2 2 2 0'].join('\n') + '\n';
  const ra = Parser.parsePointCloud(Buffer.from(pcdAscii));
  check(ra.format === 'pcd' && ra.total === 4 && ra.sampled === 4 && ra.hasRgb === true, 'PCD ascii 解析异常');
  check(Math.abs(ra.positions[0] - 1.5) < 1e-5 && Math.abs(ra.colors[0] - 64 / 255) < 1e-3 && Math.abs(ra.colors[2] - 112 / 255) < 1e-3, 'PCD ascii 坐标/RGB 拆包异常');
  // LAS 1.2 点格式 2（样例 14000 点）+ 抽样
  const rl = Parser.parsePointCloud(fs.readFileSync(path.join(MODELS_PUBLIC, 'm2-scan.las')), { maxPoints: 5000 });
  check(rl.format === 'las' && rl.total === 14000 && rl.stride === 3 && rl.sampled === 4667 && rl.hasRgb === true && rl.positions.length === 4667 * 3, `LAS 解析/抽样异常：${rl.format} ${rl.total} ${rl.stride} ${rl.sampled} ${rl.hasRgb}`);
  check(rl.positions.slice(0, 6).every((v) => Number.isFinite(v)), 'LAS 坐标出现非有限值');
  // 无 RGB 的 LAS（点格式 0）：高程色带着色
  const lasNoRgb = makeLasSample({ points: 40, seed: 5 });
  lasNoRgb[104] = 0; // format 0（XYZ，无 RGB），记录长度仍 26 不影响读取前 20 字节
  const rn = Parser.parsePointCloud(lasNoRgb);
  check(rn.format === 'las' && rn.hasRgb === false && rn.total === 40 && rn.positions.length === 120, 'LAS 无 RGB 高程着色分支异常');
  check(rn.colors.length === 160 && rn.colors.some((v, i) => i % 4 !== 3 && v > 0.05), 'LAS 无 RGB 未生成高程色带颜色');
  // normalizeMaxPoints / 格式嗅探
  check(Parser.normalizeMaxPoints(0) === 150000 && Parser.normalizeMaxPoints(NaN) === 150000 && Parser.normalizeMaxPoints(5e6) === 2000000 && Parser.normalizeMaxPoints(500) === 500, 'normalizeMaxPoints 边界异常');
  check(Parser.detectPointCloudFormat('/models/a.ply') === 'ply' && Parser.detectPointCloudFormat('/models/a.pcd') === 'pcd'
    && Parser.detectPointCloudFormat('/models/a.bin', Buffer.from('LASF\0\0\0\0\0\0')) === 'las', 'detectPointCloudFormat 异常');
  // 不支持的压缩变体：明确报错
  const comp = Buffer.concat([Buffer.from('VERSION 0.7\nFIELDS x y z\nSIZE 4 4 4\nTYPE F F F\nCOUNT 1 1 1\nWIDTH 1\nHEIGHT 1\nPOINTS 1\nDATA binary_compressed\n'), Buffer.alloc(16)]);
  let compErr = '';
  try { Parser.parsePointCloud(comp); } catch (e) { compErr = e.message; }
  check(/binary_compressed/.test(compErr), 'PCD binary_compressed 未给出明确报错');
  const laz = makeLasSample({ points: 50 });
  laz[104] = 0x82; // format 2 | LAZ 压缩位
  let lazErr = '';
  try { Parser.parsePointCloud(laz); } catch (e) { lazErr = e.message; }
  check(/LAZ/.test(lazErr), 'LAZ 压缩变体未给出明确报错');
  // 解析器直接解析大 LAS（320000 点 → 8.3MB）：默认 150000 抽样 → stride 3
  const bigBuf = makeLasSample({ points: 320000 });
  const rbig = Parser.parsePointCloud(bigBuf, { maxPoints: 40000 });
  check(rbig.total === 320000 && rbig.stride === 8 && rbig.sampled === 40000 && rbig.positions.length === 40000 * 3, `大 LAS 抽样异常：total=${rbig.total} stride=${rbig.stride} sampled=${rbig.sampled}`);
  console.log(`  样例解析 OK：PLY ${r.total} 点 / PCD ${rp.total} 点 / LAS ${rl.total}→${rl.sampled}（stride ${rl.stride}）/ 大 LAS ${rbig.total}→${rbig.sampled}（stride ${rbig.stride}，${(bigBuf.length / 1024 / 1024).toFixed(2)}MB）`);

  // LAS 大文件复用于 API + Studio 测试
  globalThis.__BIG_LAS_BUF__ = bigBuf;
}

function makeSampleText(name) { return fs.readFileSync(path.join(MODELS_PUBLIC, name), 'utf8'); }
function requireSampleText(name) { return makeSampleText(name); }

// =====================================================================
// D) CAD 离线转换 CLI（STEP / IGES → GLB）
// =====================================================================
console.log('== D) CAD 离线转换 CLI（tools/convert-cad.mjs + occt-import-js） ==');
{
  const jobs = [
    { src: 'samples/m2/cad/cube.stp', out: 'm2-cad-step.glb', args: ['--up', 'z', '--scale', '0.006'] },
    { src: 'samples/m2/cad/cube-10x10.igs', out: 'm2-cad-iges.glb', args: ['--up', 'y', '--scale', '0.16'] },
  ];
  for (const j of jobs) {
    const tmpOut = path.join(TMP_DIR, 'cad-check-' + j.out);
    createdTmp.add(tmpOut);
    const r = spawnSync(process.execPath, [path.join(PROJECT, 'tools/convert-cad.mjs'), path.join(PROJECT, j.src), tmpOut, ...j.args], { encoding: 'utf8', timeout: 120000 });
    check(r.status === 0, `CAD CLI 失败：${j.src} exit=${r.status} ${String(r.stderr || '').slice(0, 200)}`);
    let ok = false;
    let meshes = 0;
    let tris = 0;
    try {
      const buf = fs.readFileSync(tmpOut);
      ok = buf.length > 12 && buf.toString('ascii', 0, 4) === 'glTF';
      const jsonLen = buf.readUInt32LE(12);
      const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
      meshes = (gltf.meshes || []).length;
      tris = (gltf.meshes || []).reduce((n, m) => n + (m.primitives || []).reduce((k, p) => {
        const acc = (gltf.accessors || [])[p.indices ?? p.attributes?.POSITION];
        return k + (acc ? Math.round((acc.count || 0) / 3) : 0);
      }, 0), 0);
      ok = ok && gltf.asset?.version === '2.0' && meshes >= 1 && tris >= 12;
      const shipped = fs.readFileSync(path.join(MODELS_PUBLIC, j.out));
      check(buf.equals(shipped), `CAD CLI 输出与已入库成品不一致：${j.out}`);
    } catch (e) {
      ok = false;
      check(false, `CAD CLI 输出不是合法 GLB：${j.out} ${e.message}`);
    }
    check(ok, `CAD CLI 输出校验失败：${j.src}（meshes=${meshes}, tris=${tris}）`);
    console.log(`  ${j.src} → ${j.out}  exit=${r.status}  meshes=${meshes}  tris=${tris}  glTF 魔数=${ok ? 'OK' : 'BAD'}`);
    try { fs.rmSync(tmpOut, { force: true }); } catch { /* ignore */ }
    createdTmp.delete(tmpOut);
  }
  const bad = spawnSync(process.execPath, [path.join(PROJECT, 'tools/convert-cad.mjs')], { encoding: 'utf8' });
  check(bad.status !== 0, 'CAD CLI 无参数时应以非 0 退出并打印用法');
}

// =====================================================================
// B) /api/models 列表 / 上传 / 校验 / 静态访问
// =====================================================================
console.log('== B) /api/models 上传与校验 ==');
const AUTH = await setupStudioAuth();
const API = STUDIO + '/api/models';

async function apiGetModels() {
  const res = await fetch(API);
  let body = null;
  try { body = await res.json(); } catch { /* ignore */ }
  return { status: res.status, body };
}
async function apiUpload(name, buf, { encode = true } = {}) {
  const q = encode ? encodeURIComponent(name) : name;
  try {
    const res = await fetch(`${API}?file=${q}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: buf });
    let body = null;
    try { body = await res.json(); } catch { /* ignore */ }
    return { status: res.status, body };
  } catch (e) {
    return { status: 0, body: null, error: (e && e.cause && e.cause.code) || (e && e.message) || String(e) };
  }
}

{
  const list = await apiGetModels();
  check(list.status === 200 && list.body?.ok === true && Array.isArray(list.body.models), `/api/models GET 异常：HTTP ${list.status}`);
  const models = list.body?.models || [];
  for (const s of SAMPLES) {
    const m = models.find((x) => x.name === s.name);
    check(!!m, `/api/models 列表缺少样例外 ${s.name}`);
    if (m) {
      check(m.format === s.ext, `${s.name} format 字段异常：${m.format}`);
      check(m.url === `/models/${s.name}`, `${s.name} url 字段异常：${m.url}`);
    }
  }
  // 各格式改名副本上传 → 静态 GET 字节一致 → 清理
  const uploaded = [];
  for (const s of SAMPLES) {
    const tmpName = `m2-e2e-${s.name.replace(/^m2-/, '')}`;
    const buf = fs.readFileSync(path.join(MODELS_PUBLIC, s.name));
    createdModels.add(tmpName);
    const r = await apiUpload(tmpName, buf);
    check(r.status === 200 && r.body?.ok === true && r.body.format === s.ext && r.body.size === buf.length && r.body.url === `/models/${tmpName}`,
      `上传 ${tmpName} 异常：HTTP ${r.status} ${JSON.stringify(r.body && { ok: r.body.ok, error: r.body.error, format: r.body.format, size: r.body.size })}`);
    check(Array.isArray(r.body?.written) && r.body.written.length >= 1, `上传 ${tmpName} 未写入磁盘（written=${JSON.stringify(r.body?.written)}）`);
    const g = await fetch(`${STUDIO}/models/${tmpName}`);
    const gb = Buffer.from(await g.arrayBuffer());
    check(g.status === 200 && gb.equals(buf), `GET /models/${tmpName} 内容与上传不一致（HTTP ${g.status}，${gb.length} vs ${buf.length}）`);
    uploaded.push({ tmpName, s });
    console.log(`  上传 ${tmpName.padEnd(26)} ← ${s.name.padEnd(18)} HTTP ${r.status} format=${r.body?.format} size=${r.body?.size}`);
    releaseModel(tmpName);
    const after = await fetch(`${STUDIO}/models/${tmpName}`);
    check(after.status !== 200, `清理后 /models/${tmpName} 仍可访问（HTTP ${after.status}）`);
  }
}

// 非法上传（伪造内容 / 非法扩展名 / 路径穿越 / 超限）
{
  const huge = Buffer.alloc(MODEL_LIMIT + 1024, 0x61);
  const BAD = [
    { name: 'bad-e2e.obj', buf: Buffer.from('hello world\n'), re: /OBJ/ },
    { name: 'bad-e2e.stl', buf: Buffer.alloc(120, 7), re: /STL/ },
    { name: 'bad-e2e.fbx', buf: Buffer.from('not a fbx file'), re: /FBX/ },
    { name: 'bad-e2e.ply', buf: Buffer.from('ply\nformat ascii 1.0\n'), re: /PLY/ },
    { name: 'bad-e2e.pcd', buf: Buffer.from('VERSION 0.7\n'), re: /PCD/ },
    { name: 'bad-e2e.las', buf: Buffer.concat([Buffer.from('LASF'), Buffer.alloc(96)]), re: /LAS/ },
    { name: 'bad-e2e.exe', buf: Buffer.from('MZ\x90\x00'), re: /非法模型文件名/ },
    { name: '..%2Fbad-e2e.obj', buf: Buffer.from('v 0 0 0\nf 1 2 3\n'), re: /非法模型文件名/, encode: false },
    { name: 'm2-e2e-huge.obj', buf: huge, re: /过大|MB|limit/i, allowReset: true },
  ];
  for (const t of BAD) {
    const r = await apiUpload(t.name, t.buf, { encode: t.encode !== false });
    const rejected = r.status === 400 || (t.allowReset && r.status === 0);
    const msg = (r.body && r.body.error) || r.error || '';
    check(rejected && r.body?.ok !== true, `非法上传 ${t.name} 未被拒绝：HTTP ${r.status} ${JSON.stringify(r.body)}`);
    // 超限时服务端 reject 后直接断连（req.destroy），客户端 fetch 以网络错误结束，不看错误文案只断言拒绝且无产物
    const reset = t.allowReset && r.status === 0;
    if (reset) check(true, '');
    else check(t.re.test(String(msg)), `非法上传 ${t.name} 错误信息不符合预期：${String(msg).slice(0, 120)}`);
    console.log(`  拒绝 ${t.name.padEnd(22)} HTTP ${r.status} ${reset ? '（连接被服务端断开：' + r.error + '）' : String(msg).slice(0, 60)}`);
  }
  for (const n of ['bad-e2e.obj', 'bad-e2e.stl', 'bad-e2e.fbx', 'bad-e2e.ply', 'bad-e2e.pcd', 'bad-e2e.las', 'm2-e2e-huge.obj']) {
    check(!fs.existsSync(path.join(MODELS_PUBLIC, n)), `非法上传残留文件：${n}`);
  }
}

// 大 LAS（320000 点）上传，保留给 Studio 抽样测试，结束前清理
{
  const bigBuf = globalThis.__BIG_LAS_BUF__;
  createdModels.add(BIG_LAS);
  const r = await apiUpload(BIG_LAS, bigBuf);
  check(r.status === 200 && r.body?.ok === true && r.body.format === 'las' && r.body.size === bigBuf.length,
    `大 LAS 上传失败：HTTP ${r.status} ${JSON.stringify(r.body && { error: r.body.error, size: r.body.size })}`);
  console.log(`  上传 ${BIG_LAS} ${(bigBuf.length / 1024 / 1024).toFixed(2)} MB（320000 点）HTTP ${r.status}`);
}

// =====================================================================
// 浏览器：Viewer Runtime + Studio
// =====================================================================
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: [
    '--no-first-run',
    '--disable-extensions',
    '--enable-unsafe-swiftshader',
    '--use-angle=swiftshader',
    '--window-size=1680,1050',
  ],
  defaultViewport: { width: 1680, height: 1050 },
});
try {
  await setBrowserCookie(browser, AUTH.sid);

  function watch(page) {
    const errors = [];
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push({ text: m.text().slice(0, 400), loc: m.location().url || '' });
    });
    page.on('pageerror', (e) => errors.push({ text: 'pageerror: ' + String(e).slice(0, 400), loc: '' }));
    return () => errors;
  }

  // -------------------------------------------------------------------
  // E) Viewer Runtime 渲染 model-formats.scene.json
  // -------------------------------------------------------------------
  console.log('== E) Viewer Runtime 渲染 model-formats.scene.json ==');
  const rtPage = await browser.newPage();
  const rtErrors = watch(rtPage);
  const sceneProbe = await fetch(`${RUNTIME}/scenes/${SCENE_FILE}`);
  check(sceneProbe.status === 200, `Runtime 5180 未提供 /scenes/${SCENE_FILE}（HTTP ${sceneProbe.status}；请先 npm --prefix viewer run build）`);
  await rtPage.goto(`${RUNTIME}/?demo=1&scene=/scenes/${SCENE_FILE}`, { waitUntil: 'networkidle2', timeout: 90000 });
  await rtPage.waitForFunction(() => document.body.dataset.sceneReady === '1', { timeout: 60000 });
  await sleep(2800);

  const rt = await rtPage.evaluate(() => {
    const r = window.__DT_RUNTIME__;
    const ds = {};
    for (const k of ['sceneReady', 'sceneId', 'nodes', 'gltfNodes', 'gltfLoaded', 'modelNodes', 'modelLoaded', 'modelKinds',
      'pointcloudNodes', 'pointcloudLoaded', 'pointcloudPoints', 'pointcloudTotalPoints']) ds[k] = document.body.dataset[k];
    const nodes = {};
    for (const id of ['duck01', 'valve01', 'impeller01', 'cabinet01', 'cadstep01', 'cadiges01', 'tank01', 'coil01', 'site01']) {
      const def = (r.sceneJson.nodes || []).find((n) => n.id === id);
      const root = r.roots.get(id);
      const meshes = root ? root.getChildMeshes() : [];
      nodes[id] = {
        kind: def?.kind || null,
        hasRoot: !!root,
        modelFallback: root?.metadata?.modelFallback,
        childMeshes: meshes.length,
        verts: meshes.reduce((n, m) => n + (m.getTotalVertices ? m.getTotalVertices() : 0), 0),
        pointCloud: root?.metadata?.pointCloud || null,
        pointsCloud: meshes[0]?.material?.pointsCloud ?? null,
        pointSize: meshes[0]?.material?.pointSize ?? null,
      };
    }
    return { ds, stats: JSON.parse(JSON.stringify(r.modelStats)), nodes };
  });
  console.log('  dataset:', JSON.stringify(rt.ds));
  console.log('  stats:', JSON.stringify(rt.stats));
  console.log('  nodes:', JSON.stringify(rt.nodes));
  await rtPage.screenshot({ path: path.join(OUT, 'verify-model-formats-viewer.png') });

  check(rt.ds.sceneReady === '1' && rt.ds.sceneId === 'model-formats-demo', 'Runtime 未就绪或场景 id 异常');
  check(rt.ds.modelNodes === '9' && rt.ds.modelLoaded === '9', `dataset modelNodes/modelLoaded 异常：${rt.ds.modelNodes}/${rt.ds.modelLoaded}`);
  check(rt.ds.gltfNodes === '3' && rt.ds.gltfLoaded === '3', `dataset gltfNodes/gltfLoaded（仅 gltf kind）异常：${rt.ds.gltfNodes}/${rt.ds.gltfLoaded}`);
  const kindSet = String(rt.ds.modelKinds || '').split(',').sort().join('|');
  check(kindSet === ['gltf:3/3', 'obj:1/1', 'stl:1/1', 'fbx:1/1', 'pointcloud:3/3'].sort().join('|'), `dataset modelKinds 异常：${rt.ds.modelKinds}`);
  check(rt.ds.pointcloudNodes === '3' && rt.ds.pointcloudLoaded === '3', `dataset pointcloudNodes/Loaded 异常：${rt.ds.pointcloudNodes}/${rt.ds.pointcloudLoaded}`);
  check(rt.ds.pointcloudPoints === '34667' && rt.ds.pointcloudTotalPoints === '44000', `dataset pointcloud 统计异常：${rt.ds.pointcloudPoints}/${rt.ds.pointcloudTotalPoints}`);
  check(rt.stats.total === 9 && rt.stats.loaded === 9 && rt.stats.fallback === 0, `modelStats 汇总异常：${JSON.stringify(rt.stats)}`);
  check(rt.stats.byKind?.gltf?.nodes === 3 && rt.stats.byKind?.gltf?.loaded === 3 && rt.stats.byKind?.obj?.loaded === 1 && rt.stats.byKind?.stl?.loaded === 1
    && rt.stats.byKind?.fbx?.loaded === 1 && rt.stats.byKind?.pointcloud?.nodes === 3 && rt.stats.byKind?.pointcloud?.loaded === 3, 'modelStats.byKind 异常');
  check(rt.stats.pointcloud?.nodes === 3 && rt.stats.pointcloud?.loaded === 3 && rt.stats.pointcloud?.sampled === 34667 && rt.stats.pointcloud?.total === 44000, 'modelStats.pointcloud 异常');

  const expectKinds = {
    duck01: 'gltf', valve01: 'obj', impeller01: 'stl', cabinet01: 'fbx',
    cadstep01: 'gltf', cadiges01: 'gltf', tank01: 'pointcloud', coil01: 'pointcloud', site01: 'pointcloud',
  };
  const expectMinVerts = { obj: 100, stl: 100, fbx: 100, gltf: 12, pointcloud: 1 };
  for (const [id, kind] of Object.entries(expectKinds)) {
    const n = rt.nodes[id];
    check(n && n.kind === kind, `${id} kind 异常：${n && n.kind}`);
    check(n && n.hasRoot && n.modelFallback === false, `${id} 未正常实例化（fallback=${n && n.modelFallback}）`);
    check(n && n.childMeshes >= 1 && n.verts >= expectMinVerts[kind], `${id} 子网格/顶点数异常：meshes=${n && n.childMeshes} verts=${n && n.verts}`);
  }
  const pcExpect = {
    tank01: { format: 'ply', total: 18000, sampled: 18000, stride: 1, maxPoints: 150000 },
    coil01: { format: 'pcd', total: 12000, sampled: 12000, stride: 1, maxPoints: 150000 },
    site01: { format: 'las', total: 14000, sampled: 4667, stride: 3, maxPoints: 5000 },
  };
  for (const [id, e] of Object.entries(pcExpect)) {
    const pc = rt.nodes[id]?.pointCloud;
    check(pc && pc.format === e.format && pc.total === e.total && pc.sampled === e.sampled && pc.stride === e.stride
      && pc.maxPoints === e.maxPoints && pc.hasRgb === true, `${id} root.metadata.pointCloud 异常：${JSON.stringify(pc)}`);
    check(rt.nodes[id]?.pointsCloud === true && rt.nodes[id]?.pointSize === 2.5, `${id} 点云材质异常（pointsCloud=${rt.nodes[id]?.pointsCloud}, pointSize=${rt.nodes[id]?.pointSize}）`);
    check(rt.nodes[id]?.verts === e.sampled, `${id} 点云顶点数 ${rt.nodes[id]?.verts} 应等于抽样点数 ${e.sampled}`);
  }
  const rtErrList = rtErrors();
  console.log('  runtime console.errors:', JSON.stringify(rtErrList.slice(0, 6)));
  check(rtErrList.length === 0, `Runtime 控制台有错误：${JSON.stringify(rtErrList.slice(0, 3))}`);

  // -------------------------------------------------------------------
  // F) Studio：模型库 / 引用 / Inspector / 抽样 / 兜底 / UI 上传
  // -------------------------------------------------------------------
  console.log('== F) Studio 模型库引用与 Inspector ==');
  const page = await browser.newPage();
  const studioErrors = watch(page);
  await page.goto(STUDIO + '/', { waitUntil: 'networkidle2', timeout: 90000 });
  await page.waitForFunction(() => document.body.dataset.studioReady === '1', { timeout: 60000 });
  await sleep(1800);

  await page.waitForFunction(() => (window.__DT_STUDIO__?.state.models || []).some((m) => m.name === 'm2-valve.obj'), { timeout: 20000 });
  const lib = await page.evaluate(() => {
    const s = window.__DT_STUDIO__;
    const rows = [...document.querySelectorAll('.model-item')].map((el) => ({
      name: el.getAttribute('data-model'),
      fmt: el.querySelector('.model-fmt')?.textContent?.trim() || '',
      fmtAttr: el.querySelector('.model-fmt')?.getAttribute('data-model-format') || '',
    }));
    return {
      models: (s.state.models || []).filter((m) => m.name.startsWith('m2-')).map((m) => ({ name: m.name, format: m.format })),
      rows: rows.filter((r) => r.name && r.name.startsWith('m2-')),
      accept: document.querySelector('[data-testid="model-upload"]')?.getAttribute('accept') || '',
    };
  });
  console.log('  library m2 rows:', JSON.stringify(lib.rows));
  for (const s of SAMPLES) {
    const row = lib.rows.find((r) => r.name === s.name);
    check(!!row, `模型库未列出 ${s.name}`);
    if (row) {
      const want = s.ext.toUpperCase();
      check(row.fmt === want && row.fmtAttr === want, `模型库格式徽标异常：${s.name} → "${row.fmt}"/"${row.fmtAttr}"（期望 ${want}）`);
    }
    check(lib.models.some((m) => m.name === s.name && m.format === s.ext), `state.models 缺少 ${s.name} 或 format 异常`);
  }
  for (const ext of ['.glb', '.gltf', '.obj', '.stl', '.fbx', '.ply', '.pcd', '.las']) check(lib.accept.includes(ext), `上传 input accept 缺少 ${ext}`);

  // 逐个「+ 引用」
  const added = [];
  for (const s of SAMPLES) {
    const url = '/models/' + s.name;
    await page.click(`[data-add-model="${s.name}"]`);
    await page.waitForFunction((u) => {
      const st = window.__DT_STUDIO__;
      const node = (st.state.scene?.nodes || []).find((n) => ['gltf', 'obj', 'stl', 'fbx', 'pointcloud'].includes(n.kind) && String((n[n.kind] || {}).url || '').endsWith(u));
      if (!node) return false;
      const r = st.editor.roots.get(node.id);
      return !!(r && r.metadata && r.metadata.modelFallback === false);
    }, { timeout: 30000 }, url);
    await sleep(350);
    const info = await page.evaluate((u) => {
      const st = window.__DT_STUDIO__;
      const node = st.state.scene.nodes.find((n) => ['gltf', 'obj', 'stl', 'fbx', 'pointcloud'].includes(n.kind) && String((n[n.kind] || {}).url || '').endsWith(u));
      if (!node) return null;
      const root = st.editor.roots.get(node.id);
      const meshes = root ? root.getChildMeshes() : [];
      const insp = {
        modelSection: !!document.querySelector('[data-testid="insp-section-model"]'),
        modelKind: document.querySelector('[data-testid="insp-section-model"]')?.getAttribute('data-kind') || '',
        gltfSection: !!document.querySelector('[data-testid="insp-section-gltf"]'),
        modelUrl: !!document.querySelector('[data-testid="model-url"]'),
        gltfUrl: !!document.querySelector('[data-testid="gltf-url"]'),
        modelUnit: !!document.querySelector('[data-testid="model-unit"]'),
        gltfUnit: !!document.querySelector('[data-testid="gltf-unit"]'),
        pcPointSize: !!document.querySelector('[data-testid="pc-point-size"]'),
        pcMaxPoints: !!document.querySelector('[data-testid="pc-max-points"]'),
      };
      return {
        id: node.id, kind: node.kind, name: node.name, cfg: { ...(node[node.kind] || {}) },
        selected: st.state.selectedId === node.id,
        treeItem: !!document.querySelector(`.tree-item[data-node-id="${node.id}"]`),
        dot: !!document.querySelector(`.kind-dot[data-kind="${node.kind}"]`),
        hasRoot: !!root,
        fallback: root?.metadata?.modelFallback,
        childMeshes: meshes.length,
        verts: meshes.reduce((n, m) => n + (m.getTotalVertices ? m.getTotalVertices() : 0), 0),
        pointCloud: root?.metadata?.pointCloud || null,
        insp,
        version: document.body.dataset.sceneVersion,
        modelNodes: document.body.dataset.modelNodes,
      };
    }, url);
    added.push({ sample: s, info });
    console.log(`  + ${s.name.padEnd(18)} → ${info?.id} (${info?.kind})  ${info?.name}  verts=${info?.verts} pc=${JSON.stringify(info?.pointCloud)} ver=${info?.version} modelNodes=${info?.modelNodes}`);
  }
  for (const { sample: s, info } of added) {
    check(!!info, `${s.name} 引用后未找到对应节点`);
    if (!info) continue;
    check(info.kind === s.kind, `${s.name} 节点 kind 应为 ${s.kind}，实际 ${info.kind}`);
    check(info.cfg.url === '/models/' + s.name, `${s.name} 节点 url 异常：${info.cfg.url}`);
    check(String(info.name || '').startsWith(KIND_LABELS[s.kind]), `${s.name} 节点名称前缀异常：${info.name}`);
    check(info.selected && info.treeItem && info.dot, `${s.name} 节点未选中/场景树缺节点或色点（selected=${info.selected}, tree=${info.treeItem}, dot=${info.dot}）`);
    check(info.hasRoot && info.fallback === false && info.childMeshes >= 1 && info.verts >= expectMinVerts[s.kind], `${s.name} 实例化异常：fallback=${info.fallback} meshes=${info.childMeshes} verts=${info.verts}`);
    const I = info.insp;
    if (s.kind === 'gltf') {
      check(I.gltfSection && I.gltfUrl && I.gltfUnit && !I.modelSection, `${s.name} glTF Inspector 区块/testid 兼容异常：${JSON.stringify(I)}`);
    } else {
      check(I.modelSection && I.modelKind === s.kind && I.modelUrl, `${s.name} 模型 Inspector 区块异常：${JSON.stringify(I)}`);
      if (s.kind === 'pointcloud') {
        check(I.pcPointSize && I.pcMaxPoints && !I.modelUnit, `${s.name} 点云 Inspector 字段异常：${JSON.stringify(I)}`);
        const pc = info.pointCloud;
        const total = { 'm2-scan.ply': 18000, 'm2-scan.pcd': 12000, 'm2-scan.las': 14000 }[s.name];
        check(pc && pc.total === total && pc.sampled === total && pc.stride === 1 && pc.hasRgb === true && pc.maxPoints === 150000,
          `${s.name} 点云抽样元数据异常：${JSON.stringify(pc)}`);
        check(info.cfg.pointSize === 2 && info.cfg.maxPoints === 150000, `${s.name} 点云默认参数异常：${JSON.stringify(info.cfg)}`);
      } else {
        check(I.modelUnit && !I.pcPointSize, `${s.name} 模型 unitScale 字段异常：${JSON.stringify(I)}`);
        check(info.cfg.unitScale === 1, `${s.name} unitScale 默认值异常：${info.cfg.unitScale}`);
      }
    }
    if (s.kind !== 'gltf') check(info.version === '2', `${s.name} 添加后场景版本应升至 2.0（dataset=${info.version}）`);
  }
  check(added[added.length - 1]?.info?.modelNodes === '8', `dataset.modelNodes 应为 8，实际 ${added[added.length - 1]?.info?.modelNodes}`);
  const idOf = (name) => added.find((a) => a.sample.name === name)?.info?.id;

  // F2) pointSize（PLY）：2 → 4
  const plyId = idOf('m2-scan.ply');
  await page.evaluate((id) => window.__DT_STUDIO__.selectNode(id), plyId);
  await page.waitForSelector('[data-testid="pc-point-size"]', { timeout: 10000 });
  await page.$eval('[data-testid="pc-point-size"]', (el) => { el.value = '4'; el.dispatchEvent(new Event('change', { bubbles: true })); });
  await page.waitForFunction((id) => {
    const st = window.__DT_STUDIO__;
    const node = st.state.scene.nodes.find((n) => n.id === id);
    const mesh = st.editor.scene.getMeshByName(id + '.points');
    const root = st.editor.roots.get(id);
    return node?.pointcloud?.pointSize === 4 && mesh?.material?.pointSize === 4 && mesh?.material?.pointsCloud === true && root?.metadata?.modelFallback === false;
  }, { timeout: 15000 }, plyId);
  const sizeState = await page.evaluate((id) => {
    const st = window.__DT_STUDIO__;
    const mesh = st.editor.scene.getMeshByName(id + '.points');
    return { pointSize: st.state.scene.nodes.find((n) => n.id === id)?.pointcloud?.pointSize, matSize: mesh?.material?.pointSize, pointsCloud: mesh?.material?.pointsCloud };
  }, plyId);
  console.log('  pointSize 编辑（PLY）:', JSON.stringify(sizeState));
  check(sizeState.pointSize === 4 && sizeState.matSize === 4 && sizeState.pointsCloud === true, `pointSize 编辑未生效：${JSON.stringify(sizeState)}`);

  // F3) maxPoints（PLY）：150000 → 3000 → stride=6 / sampled=3000 / 顶点数 3000
  await page.$eval('[data-testid="pc-max-points"]', (el) => { el.value = '3000'; el.dispatchEvent(new Event('change', { bubbles: true })); });
  await page.waitForFunction((id) => {
    const st = window.__DT_STUDIO__;
    const node = st.state.scene.nodes.find((n) => n.id === id);
    const root = st.editor.roots.get(id);
    const pc = root?.metadata?.pointCloud;
    const mesh = st.editor.scene.getMeshByName(id + '.points');
    return node?.pointcloud?.maxPoints === 3000 && pc && pc.sampled === 3000 && pc.stride === 6 && pc.total === 18000
      && pc.maxPoints === 3000 && mesh?.getTotalVertices?.() === 3000 && root?.metadata?.modelFallback === false;
  }, { timeout: 20000 }, plyId);
  const mpState = await page.evaluate((id) => {
    const st = window.__DT_STUDIO__;
    const root = st.editor.roots.get(id);
    const mesh = st.editor.scene.getMeshByName(id + '.points');
    return { nodeMax: st.state.scene.nodes.find((n) => n.id === id)?.pointcloud?.maxPoints, pc: root?.metadata?.pointCloud || null, verts: mesh?.getTotalVertices?.() ?? 0 };
  }, plyId);
  console.log('  maxPoints 编辑（PLY）:', JSON.stringify(mpState));
  check(mpState.nodeMax === 3000 && mpState.verts === 3000 && mpState.pc?.stride === 6 && mpState.pc?.sampled === 3000, `maxPoints 编辑/重抽样未生效：${JSON.stringify(mpState)}`);

  // F4) unitScale（OBJ）：1 → 0.5
  const valveId = idOf('m2-valve.obj');
  await page.evaluate((id) => window.__DT_STUDIO__.selectNode(id), valveId);
  await page.waitForSelector('[data-testid="model-unit"]', { timeout: 10000 });
  await page.$eval('[data-testid="model-unit"]', (el) => { el.value = '0.5'; el.dispatchEvent(new Event('change', { bubbles: true })); });
  await page.waitForFunction((id) => {
    const st = window.__DT_STUDIO__;
    const node = st.state.scene.nodes.find((n) => n.id === id);
    const root = st.editor.roots.get(id);
    return node?.obj?.unitScale === 0.5 && root && Math.abs(root.scaling.x - 0.5) < 1e-3 && root.metadata?.modelFallback === false;
  }, { timeout: 15000 }, valveId);
  const unitState = await page.evaluate((id) => {
    const st = window.__DT_STUDIO__;
    const root = st.editor.roots.get(id);
    return { unit: st.state.scene.nodes.find((n) => n.id === id)?.obj?.unitScale, scalingX: root?.scaling?.x, fallback: root?.metadata?.modelFallback };
  }, valveId);
  console.log('  unitScale 编辑（OBJ）:', JSON.stringify(unitState));
  check(unitState.unit === 0.5 && Math.abs(unitState.scalingX - 0.5) < 1e-3 && unitState.fallback === false, `unitScale 编辑未生效：${JSON.stringify(unitState)}`);

  // F5) 无效 URL 兜底（OBJ + 点云）与恢复
  await page.evaluate((id) => window.__DT_STUDIO__.setModelField(id, 'url', '/models/not-exist.obj'), valveId);
  await page.waitForFunction((id) => window.__DT_STUDIO__.editor.roots.get(id)?.metadata?.modelFallback === true, { timeout: 15000 }, valveId);
  const fbObj = await page.evaluate((id) => {
    const st = window.__DT_STUDIO__;
    return { fallback: st.editor.roots.get(id)?.metadata?.modelFallback === true, mesh: !!st.editor.scene.getMeshByName(id + '.fallback') };
  }, valveId);
  await page.evaluate((id) => window.__DT_STUDIO__.setModelField(id, 'url', '/models/m2-valve.obj'), valveId);
  await page.waitForFunction((id) => {
    const r = window.__DT_STUDIO__.editor.roots.get(id);
    return r?.metadata?.modelFallback === false && r.getChildMeshes().length > 0;
  }, { timeout: 15000 }, valveId);
  const fbObjRestored = await page.evaluate((id) => {
    const st = window.__DT_STUDIO__;
    const r = st.editor.roots.get(id);
    return { fallback: r?.metadata?.modelFallback, childMeshes: r ? r.getChildMeshes().length : 0, scalingX: r?.scaling?.x };
  }, valveId);
  console.log('  OBJ 无效 URL 兜底:', JSON.stringify(fbObj), '→ 恢复:', JSON.stringify(fbObjRestored));
  check(fbObj.fallback && fbObj.mesh, 'OBJ 无效 URL 未出现红色线框兜底');
  check(fbObjRestored.fallback === false && fbObjRestored.childMeshes > 0 && Math.abs(fbObjRestored.scalingX - 0.5) < 1e-3, `OBJ 恢复后状态异常：${JSON.stringify(fbObjRestored)}`);

  const pcdId = idOf('m2-scan.pcd');
  await page.evaluate((id) => window.__DT_STUDIO__.setModelField(id, 'url', '/models/not-exist.pcd'), pcdId);
  await page.waitForFunction((id) => window.__DT_STUDIO__.editor.roots.get(id)?.metadata?.modelFallback === true, { timeout: 15000 }, pcdId);
  const fbPc = await page.evaluate((id) => {
    const st = window.__DT_STUDIO__;
    return { fallback: st.editor.roots.get(id)?.metadata?.modelFallback === true, mesh: !!st.editor.scene.getMeshByName(id + '.fallback') };
  }, pcdId);
  await page.evaluate((id) => window.__DT_STUDIO__.setModelField(id, 'url', '/models/m2-scan.pcd'), pcdId);
  await page.waitForFunction((id) => {
    const r = window.__DT_STUDIO__.editor.roots.get(id);
    return r?.metadata?.modelFallback === false && r?.metadata?.pointCloud?.sampled === 12000;
  }, { timeout: 15000 }, pcdId);
  const fbPcRestored = await page.evaluate((id) => {
    const r = window.__DT_STUDIO__.editor.roots.get(id);
    return { fallback: r?.metadata?.modelFallback, pc: r?.metadata?.pointCloud || null };
  }, pcdId);
  console.log('  点云无效 URL 兜底:', JSON.stringify(fbPc), '→ 恢复:', JSON.stringify(fbPcRestored));
  check(fbPc.fallback && fbPc.mesh, '点云无效 URL 未出现红色线框兜底');
  check(fbPcRestored.fallback === false && fbPcRestored.pc?.sampled === 12000 && fbPcRestored.pc?.format === 'pcd', `点云恢复后状态异常：${JSON.stringify(fbPcRestored)}`);

  // F6) 大 LAS（320000 点，≈8MB）：默认抽样 106667（stride 3）→ maxPoints=40000 → stride 8 / 40000
  const big = await page.evaluate(async () => {
    const st = window.__DT_STUDIO__;
    await st.refreshModels();
    const node = await st.addModelNode('/models/m2-e2e-big.las', 'm2-e2e-big.las');
    if (!node) return { error: 'addModelNode 返回空' };
    const waitFor = async (pred, ms = 25000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        const r = st.editor.roots.get(node.id);
        if (pred(r)) return true;
        await new Promise((x) => setTimeout(x, 150));
      }
      return false;
    };
    const ok1 = await waitFor((r) => r?.metadata?.modelFallback === false && r?.metadata?.pointCloud);
    const first = {
      ok: ok1, id: node.id, kind: node.kind, cfg: { ...st.state.scene.nodes.find((n) => n.id === node.id).pointcloud },
      pc: st.editor.roots.get(node.id)?.metadata?.pointCloud || null,
      meshName: st.editor.scene.getMeshByName(node.id + '.points')?.name || '',
    };
    st.setModelField(node.id, 'maxPoints', 40000);
    const ok2 = await waitFor((r) => r?.metadata?.modelFallback === false && r?.metadata?.pointCloud?.maxPoints === 40000);
    const mesh = st.editor.scene.getMeshByName(node.id + '.points');
    const second = {
      ok: ok2, pc: st.editor.roots.get(node.id)?.metadata?.pointCloud || null,
      verts: mesh?.getTotalVertices?.() ?? 0,
      cfgMax: st.state.scene.nodes.find((n) => n.id === node.id).pointcloud.maxPoints,
      modelNodes: document.body.dataset.modelNodes,
      libraryHas: (st.state.models || []).some((m) => m.name === 'm2-e2e-big.las' && m.format === 'las'),
    };
    return { first, second };
  });
  console.log('  大 LAS 引用与抽样:', JSON.stringify(big));
  check(!big.error && big.first?.ok && big.first?.kind === 'pointcloud', `大 LAS 引用失败：${JSON.stringify(big)}`);
  check(big.first?.pc?.format === 'las' && big.first?.pc?.total === 320000 && big.first?.pc?.sampled === 106667 && big.first?.pc?.stride === 3
    && big.first?.pc?.maxPoints === 150000 && big.first?.pc?.hasRgb === true, `大 LAS 默认抽样异常：${JSON.stringify(big.first?.pc)}`);
  check(big.first?.cfg?.maxPoints === 150000 && big.first?.cfg?.url === '/models/m2-e2e-big.las', '大 LAS 节点默认参数异常');
  check(big.second?.ok && big.second?.pc?.stride === 8 && big.second?.pc?.sampled === 40000 && big.second?.pc?.total === 320000
    && big.second?.pc?.maxPoints === 40000 && big.second?.cfgMax === 40000 && big.second?.verts === 40000, `大 LAS maxPoints=40000 重抽样异常：${JSON.stringify(big.second)}`);
  check(big.second?.modelNodes === '9' && big.second?.libraryHas === true, `大 LAS 节点计数/模型库列表异常：modelNodes=${big.second?.modelNodes} libraryHas=${big.second?.libraryHas}`);

  // F7) UI 上传改名 STL 副本（经 [data-testid=model-upload]）
  const uiTmpFile = path.join(TMP_DIR, UI_UPLOAD);
  fs.copyFileSync(path.join(MODELS_PUBLIC, 'm2-impeller.stl'), uiTmpFile);
  createdTmp.add(uiTmpFile);
  createdModels.add(UI_UPLOAD);
  const uploadInput = await page.$('[data-testid="model-upload"]');
  check(!!uploadInput, '未找到模型上传 input');
  if (uploadInput) {
    await uploadInput.uploadFile(uiTmpFile);
    await page.waitForFunction((name) => (window.__DT_STUDIO__?.state.models || []).some((m) => m.name === name), { timeout: 20000 }, UI_UPLOAD);
    const up = await page.evaluate((name) => {
      const el = document.querySelector(`.model-item[data-model="${name}"] .model-fmt`);
      const st = window.__DT_STUDIO__;
      const m = st.state.models.find((x) => x.name === name);
      return { badge: el?.textContent?.trim() || '', badgeAttr: el?.getAttribute('data-model-format') || '', format: m?.format, size: m?.size, message: st.state.message };
    }, UI_UPLOAD);
    console.log('  UI 上传:', JSON.stringify(up));
    check(up.badge === 'STL' && up.badgeAttr === 'STL' && up.format === 'stl', `UI 上传 ${UI_UPLOAD} 后模型库/格式徽标异常：${JSON.stringify(up)}`);
    check(fs.existsSync(path.join(MODELS_PUBLIC, UI_UPLOAD)) && fs.existsSync(path.join(MODELS_DIST, UI_UPLOAD)), `UI 上传未写入 public+dist：${UI_UPLOAD}`);
    releaseModel(UI_UPLOAD);
    try { fs.rmSync(uiTmpFile, { force: true }); } catch { /* ignore */ }
    createdTmp.delete(uiTmpFile);
  }

  // 截图：把新增模型摆开（仅内存态，不保存场景），选中 PLY 点云节点展示 Inspector
  await page.evaluate(() => {
    const st = window.__DT_STUDIO__;
    const place = {
      'm2-valve01': [-14, 0, 3], 'm2-impeller01': [-10.5, 0, 3], 'm2-cabinet01': [-7, 0, 3],
      'm2-cad-step01': [-3, 0, 3], 'm2-cad-iges01': [0.5, 0, 3],
      'm2-scan01': [-8, 0, -4], 'm2-scan02': [-4, 0, -4], 'm2-scan03': [9.5, 0, -5], 'm2-e2e-big01': [42, 0, 0],
    };
    for (const n of st.state.scene.nodes) {
      if (place[n.id]) n.transform = { ...(n.transform || {}), position: place[n.id] };
    }
    st.selectNode('m2-scan01');
    const json = st.snapshot();
    st.editor.preloadModels(json).then(() => { st.editor.build(json, { resetCamera: false }); st.editor.select('m2-scan01'); });
  });
  await sleep(2600);
  await page.evaluate(() => window.__DT_STUDIO__.editor.applyCamera({ alpha: -1.42, beta: 1.02, radius: 26, target: [-4.5, 1.2, 0] }));
  await sleep(900);
  await page.screenshot({ path: path.join(OUT, 'verify-model-formats-studio.png') });

  // Studio 不保存场景：dirty=1 且 public 场景文件未被改写
  const dirtyState = await page.evaluate(() => ({
    dirty: document.body.dataset.dirty,
    file: window.__DT_STUDIO__.state.file,
    sceneId: document.body.dataset.sceneId,
    modelNodes: document.body.dataset.modelNodes,
    version: document.body.dataset.sceneVersion,
  }));
  console.log('  Studio 结束态（未保存）:', JSON.stringify(dirtyState));
  check(dirtyState.dirty === '1' && dirtyState.modelNodes === '9' && dirtyState.version === '2', `Studio 结束态异常：${JSON.stringify(dirtyState)}`);

  const sErrList = studioErrors();
  const unexpectedStudio = sErrList.filter((e) => {
    const s = String(e.text) + ' ' + String(e.loc || '');
    return !(s.includes('not-exist.obj') || s.includes('not-exist.pcd'));
  });
  console.log('  studio console.errors:', JSON.stringify(sErrList.slice(0, 8)));
  check(unexpectedStudio.length === 0, `Studio 控制台有意外错误：${JSON.stringify(unexpectedStudio.slice(0, 3))}`);

  // 清理大 LAS 临时文件
  releaseModel(BIG_LAS);
} finally {
  await browser.close();
}

// 清理后再确认临时上传文件已从列表与磁盘移除
{
  const list = await apiGetModels();
  const names = (list.body?.models || []).map((m) => m.name);
  for (const s of SAMPLES) {
    const tmpName = `m2-e2e-${s.name.replace(/^m2-/, '')}`;
    check(!names.includes(tmpName) && !fs.existsSync(path.join(MODELS_PUBLIC, tmpName)) && !fs.existsSync(path.join(MODELS_DIST, tmpName)), `临时文件未清理：${tmpName}`);
  }
  check(!names.includes(BIG_LAS) && !fs.existsSync(path.join(MODELS_PUBLIC, BIG_LAS)) && !fs.existsSync(path.join(MODELS_DIST, BIG_LAS)), `临时文件未清理：${BIG_LAS}`);
  check(!names.includes(UI_UPLOAD) && !fs.existsSync(path.join(MODELS_PUBLIC, UI_UPLOAD)) && !fs.existsSync(path.join(MODELS_DIST, UI_UPLOAD)), `临时文件未清理：${UI_UPLOAD}`);
}

if (failures.length) {
  console.error(`FAIL (${failures.length}): ${failures.join('；')}`);
  process.exit(1);
}
console.log('PASS');
