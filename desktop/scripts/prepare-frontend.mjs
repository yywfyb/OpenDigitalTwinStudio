// 视觉轨 ⑤ 桌面端：把 Web Runtime 产物 + runtime-config.json（dt-runtime-config@1）组装成 Tauri 的 frontendDist。
// 默认从 viewer/dist 复制（需先 npm --prefix viewer run build）；也可用 --from <发布包目录> 复用 Studio 导出的发布包。
// 产物目录（desktop/frontend）属派生产物，已在 .gitignore 中排除。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_ROOT = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(DESKTOP_ROOT, '..');

const PRODUCT_NAME = 'OpenDigitalTwinStudio';
const DEFAULT_SCENE = 'waterplant.scene.json';
const DEFAULT_TITLE = '数字水厂 · 全流程孪生监控';

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--from' || a === '--scene' || a === '--title' || a === '--out') {
      out[a.slice(2)] = argv[++i];
    } else if (a === '--check') {
      out.check = true;
    } else if (a === '--help' || a === '-h') {
      out.help = true;
    } else {
      throw new Error(`未知参数：${a}`);
    }
  }
  return out;
}

function rmrf(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

function walk(dir, acc = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, acc);
    else if (ent.isFile()) acc.push(p);
  }
  return acc;
}

function dirStats(dir) {
  const files = walk(dir);
  const bytes = files.reduce((n, f) => n + fs.statSync(f).size, 0);
  return { fileCount: files.length, bytes };
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, obj) {
  fs.writeFileSync(file, JSON.stringify(obj, null, 2) + '\n', 'utf8');
}

function validateConfig(dir) {
  const problems = [];
  const indexHtml = path.join(dir, 'index.html');
  if (!fs.existsSync(indexHtml)) problems.push('缺少 index.html');
  const configFile = path.join(dir, 'runtime-config.json');
  if (!fs.existsSync(configFile)) {
    problems.push('缺少 runtime-config.json');
  } else {
    let cfg = null;
    try {
      cfg = readJson(configFile);
    } catch (e) {
      problems.push(`runtime-config.json 不是合法 JSON：${e.message}`);
    }
    if (cfg) {
      if (cfg.schema !== 'dt-runtime-config@1') problems.push(`runtime-config.json schema 应为 dt-runtime-config@1，实际 ${JSON.stringify(cfg.schema)}`);
      if (cfg.target !== 'desktop') problems.push(`runtime-config.json target 应为 desktop，实际 ${JSON.stringify(cfg.target)}`);
      if (typeof cfg.demo !== 'boolean') problems.push('runtime-config.json 缺少布尔 demo');
      const scene = String(cfg.defaultScene || '');
      if (!/^scenes\/[A-Za-z0-9._/-]+\.scene\.json$/.test(scene) || scene.includes('..')) {
        problems.push(`defaultScene 非法：${JSON.stringify(cfg.defaultScene)}`);
      } else if (!fs.existsSync(path.join(dir, scene))) {
        problems.push(`defaultScene 文件不存在：${scene}`);
      }
    }
  }
  const manifestFile = path.join(dir, 'desktop-manifest.json');
  if (!fs.existsSync(manifestFile)) {
    problems.push('缺少 desktop-manifest.json');
  } else {
    try {
      const m = readJson(manifestFile);
      if (m.schema !== 'dt-desktop-manifest@1') problems.push(`desktop-manifest.json schema 应为 dt-desktop-manifest@1，实际 ${JSON.stringify(m.schema)}`);
    } catch (e) {
      problems.push(`desktop-manifest.json 不是合法 JSON：${e.message}`);
    }
  }
  return problems;
}

function help() {
  console.log(`用法：node desktop/scripts/prepare-frontend.mjs [选项]
  --from <dir>     复用 Studio 发布包目录（含 index.html / runtime-config.json）作为前端来源
  --scene <name>   默认场景文件名（位于 scenes/ 下，默认 ${DEFAULT_SCENE}）
  --title <text>   写入 runtime-config.json 的 title（默认「${DEFAULT_TITLE}」）
  --out <dir>      输出目录（默认 desktop/frontend）
  --check          只校验现有输出目录，不重新生成`);
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  help();
  process.exit(0);
}

const outDir = path.resolve(args.out || path.join(DESKTOP_ROOT, 'frontend'));
const desktopPkg = readJson(path.join(DESKTOP_ROOT, 'package.json'));

if (args.check) {
  const problems = validateConfig(outDir);
  if (problems.length) {
    console.error(`[desktop] frontend 校验失败（${outDir}）：`);
    for (const p of problems) console.error('  - ' + p);
    process.exit(1);
  }
  const cfg = readJson(path.join(outDir, 'runtime-config.json'));
  console.log(`[desktop] frontend 校验通过：defaultScene=${cfg.defaultScene} demo=${cfg.demo} target=${cfg.target}`);
  process.exit(0);
}

let sourceDir;
let baseConfig = {};
if (args.from) {
  sourceDir = path.resolve(args.from);
  if (!fs.existsSync(path.join(sourceDir, 'index.html'))) {
    throw new Error(`发布包目录缺少 index.html：${sourceDir}`);
  }
  const existing = path.join(sourceDir, 'runtime-config.json');
  if (fs.existsSync(existing)) baseConfig = readJson(existing);
} else {
  sourceDir = path.join(REPO_ROOT, 'viewer', 'dist');
  if (!fs.existsSync(path.join(sourceDir, 'index.html'))) {
    throw new Error(`未找到 viewer/dist/index.html，请先执行：npm --prefix viewer run build`);
  }
}

rmrf(outDir);
fs.mkdirSync(path.dirname(outDir), { recursive: true });
fs.cpSync(sourceDir, outDir, { recursive: true });
// 发布包里的 manifest.json 描述的是 web 发布物，桌面端不携带，改由 desktop-manifest.json 描述。
rmrf(path.join(outDir, 'manifest.json'));

const sceneName = args.scene || (baseConfig.defaultScene ? path.basename(baseConfig.defaultScene) : DEFAULT_SCENE);
const defaultScene = `scenes/${sceneName}`;
if (!fs.existsSync(path.join(outDir, defaultScene))) {
  const avail = fs.existsSync(path.join(outDir, 'scenes')) ? fs.readdirSync(path.join(outDir, 'scenes')).filter((f) => f.endsWith('.scene.json')) : [];
  throw new Error(`场景不存在：${defaultScene}；可选：${avail.join(', ') || '(空)'}`);
}

const now = new Date().toISOString();
const config = {
  schema: 'dt-runtime-config@1',
  title: args.title || baseConfig.title || DEFAULT_TITLE,
  releaseId: baseConfig.releaseId || 'desktop-local',
  version: baseConfig.version || desktopPkg.version,
  buildTime: baseConfig.buildTime || now,
  defaultScene,
  demo: baseConfig.demo !== false,
  tbRest: baseConfig.tbRest || '',
  tbWs: baseConfig.tbWs || '',
  mqttWs: baseConfig.mqttWs || '',
  studioBase: baseConfig.studioBase || '',
  aiBase: baseConfig.aiBase || '',
  target: 'desktop',
};
writeJson(path.join(outDir, 'runtime-config.json'), config);

const stats = dirStats(outDir);
const manifest = {
  schema: 'dt-desktop-manifest@1',
  productName: PRODUCT_NAME,
  version: desktopPkg.version,
  target: 'desktop',
  defaultScene: config.defaultScene,
  demo: config.demo,
  source: path.relative(REPO_ROOT, sourceDir).replace(/\\/g, '/'),
  buildTime: now,
  fileCount: stats.fileCount,
  uncompressedSize: stats.bytes,
};
writeJson(path.join(outDir, 'desktop-manifest.json'), manifest);

console.log(`[desktop] frontend 已生成：${path.relative(REPO_ROOT, outDir)}（${stats.fileCount} 个文件，${(stats.bytes / 1048576).toFixed(1)} MB）`);
console.log(`[desktop] runtime-config: defaultScene=${config.defaultScene} demo=${config.demo} target=${config.target} title=${config.title}`);
