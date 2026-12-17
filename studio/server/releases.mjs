// P4-M6：发布中心后端（发布任务队列 + Web 静态导出）
// - 固定白名单构建脚本：仅执行 `npm run build`（viewer），不接受任意命令
// - 任务持久化 data/releases/jobs.json，产物 dist/releases/<id>.zip 与 <id>/ 目录
// - 仅本机回环地址可访问（写接口不经过 MCP token，也不与 MCP 混用）
// - 发布前校验场景 schema / 脚本语法 / 资源存在性，缺资源直接失败并列出
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import AdmZip from 'adm-zip';
import Ajv2020 from 'ajv/dist/2020.js';
import { checkScriptSyntax, resolveScriptCode } from '../../viewer/src/runtime/scriptSandbox.js';

const TARGETS = new Set(['web']);
const BUILD_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_HISTORY = 50;
const MAX_LOG_BYTES = 1024 * 1024;
const VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z._-]{0,31}$/;
const JOB_ID_RE = /^rel-[a-z0-9-]{6,48}$/;
const SAFE_SCENE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/;
const LOCAL_PREFIXES = ['models', 'assets', 'twins', 'scenes'];
const DEFAULT_TENANT = 'default';

function nowIso() {
  return new Date().toISOString();
}

function sendJson(res, code, data) {
  // 防二次写：路由约定 handle() 必须返回 true，但这里再兜底一次，避免 HEADERS_SENT 异常拖垮 dev server
  if (res.writableEnded || res.headersSent) return;
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

function isLoopback(req) {
  const addr = (req.socket && req.socket.remoteAddress) || '';
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function isSafeRel(rel) {
  if (!rel || rel.includes('..') || rel.includes('\\') || rel.includes('\0')) return false;
  if (rel.startsWith('/')) return false;
  const top = rel.split('/')[0];
  if (!LOCAL_PREFIXES.includes(top)) return false;
  return /^[A-Za-z0-9._/-]+$/.test(rel.split('#')[0].split('?')[0]);
}

function formatBytes(n) {
  const v = Number(n) || 0;
  if (v >= 1024 * 1024) return (v / 1024 / 1024).toFixed(2) + ' MB';
  if (v >= 1024) return (v / 1024).toFixed(1) + ' KB';
  return v + ' B';
}

function validateServiceUrl(raw, label, allowWs) {
  const s = String(raw ?? '').trim();
  if (!s) return { value: '' };
  if (s.length > 300) return { error: `${label} 过长（≤300 字符）` };
  const re = allowWs ? /^(https?|wss?):\/\/[^\s]+$/i : /^https?:\/\/[^\s]+$/i;
  if (!re.test(s)) {
    return { error: `${label} 必须是 ${allowWs ? 'http(s)/ws(s)' : 'http(s)'} 地址` };
  }
  return { value: s };
}

function cleanJobName(raw, fallback) {
  const text = String(raw ?? '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return fallback;
  return text.slice(0, 80);
}

function sceneStem(file) {
  return String(file || 'scene').replace(/\.json$/i, '').replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 40) || 'scene';
}

// ---------------- 场景校验 + 资源引用收集 ----------------
function scriptErrors(scene) {
  const errors = [];
  const scripts = scene && scene.scripts && typeof scene.scripts === 'object' ? scene.scripts : {};
  for (const [id, code] of Object.entries(scripts)) {
    const msg = checkScriptSyntax(code);
    if (msg) errors.push({ path: `/scripts/${id}`, message: msg });
  }
  const checkActions = (actions, base) => {
    (Array.isArray(actions) ? actions : []).forEach((action, i) => {
      if (!action || action.type !== 'script') return;
      const code = resolveScriptCode(scene, action);
      const msg = checkScriptSyntax(code);
      if (msg) errors.push({ path: `${base}/actions/${i}`, message: msg });
    });
  };
  for (const evt of Array.isArray(scene?.events) ? scene.events : []) checkActions(evt.actions, `/events/${evt.id}`);
  for (const comp of (scene?.ui && Array.isArray(scene.ui.components)) ? scene.ui.components : []) {
    for (const evt of comp.events || []) checkActions(evt.actions, `/ui/components/${comp.id}/events/${evt.id}`);
  }
  return errors;
}

// 深度遍历场景里的字符串引用：/models/*、/assets/*、/twins/*、/scenes/*
function collectResourceRefs(scene) {
  const local = new Set();
  const external = new Set();
  const invalid = [];
  const add = (raw) => {
    const url = String(raw || '').trim();
    if (!url || /^data:/i.test(url) || /^blob:/i.test(url)) return;
    if (/^(https?:)?\/\//i.test(url)) {
      external.add(url);
      return;
    }
    let p = url.split('#')[0].split('?')[0];
    if (!p) return;
    if (!p.startsWith('/')) p = '/' + p;
    const rel = p.replace(/^\/+/, '');
    const top = rel.split('/')[0];
    if (!LOCAL_PREFIXES.includes(top)) {
      external.add(url);
      return;
    }
    if (!isSafeRel(rel)) {
      invalid.push(url);
      return;
    }
    local.add(rel);
  };
  const walk = (value, depth) => {
    if (depth > 32) return;
    if (typeof value === 'string') {
      if (value.length <= 500 && /^(?:\.{0,2}\/|\/)?(?:models|assets|twins|scenes)\//.test(value)) add(value);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) walk(item, depth + 1);
      return;
    }
    if (value && typeof value === 'object') {
      for (const item of Object.values(value)) walk(item, depth + 1);
    }
  };
  walk(scene, 0);
  return { local, external, invalid };
}

// .gltf 可能引用外部 .bin / 贴图（相对 models/ 目录），一并收集并校验
function expandGltfSidecars(projectDir, local) {
  const add = (rel) => {
    if (isSafeRel(rel) && !local.has(rel)) local.add(rel);
  };
  const queue = [...local].filter((rel) => rel.toLowerCase().endsWith('.gltf'));
  for (const rel of queue) {
    const file = path.join(projectDir, 'viewer', 'public', rel);
    if (!fs.existsSync(file)) continue;
    let json;
    try {
      json = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      continue;
    }
    const uris = [];
    for (const buf of Array.isArray(json.buffers) ? json.buffers : []) {
      if (buf && typeof buf.uri === 'string') uris.push(buf.uri);
    }
    for (const img of Array.isArray(json.images) ? json.images : []) {
      if (img && typeof img.uri === 'string') uris.push(img.uri);
    }
    for (const uri of uris) {
      if (!uri || /^data:/i.test(uri) || /^(https?:)?\/\//i.test(uri) || /^blob:/i.test(uri)) continue;
      const clean = uri.split('#')[0].split('?')[0];
      if (!clean) continue;
      const base = path.posix.dirname(rel);
      const joined = path.posix.normalize(path.posix.join(base, clean));
      add(joined);
    }
  }
}

function walkFiles(root, prefix = '') {
  const out = [];
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, rel));
    else if (entry.isFile()) {
      try {
        out.push({ path: rel, size: fs.statSync(full).size });
      } catch { /* 忽略无法读取的文件 */ }
    }
  }
  return out;
}

function copyIntoStage(projectDir, stageDir, rel) {
  const src = path.join(projectDir, 'viewer', 'public', rel);
  const dest = path.join(stageDir, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

function killTree(child) {
  if (!child || !child.pid) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
    } else {
      child.kill('SIGKILL');
    }
  } catch { /* 尽力终止 */ }
}

export function createReleaseApi({ projectDir }) {
  const PROJECT = projectDir;
  const VIEWER = path.join(PROJECT, 'viewer');
  const PUBLIC = path.join(VIEWER, 'public');
  const PUBLIC_SCENES = path.join(PUBLIC, 'scenes');
  const DIST = path.join(VIEWER, 'dist');
  const RELEASES_DIST = path.join(PROJECT, 'dist', 'releases');
  const RELEASES_DATA = path.join(PROJECT, 'data', 'releases');
  const JOBS_FILE = path.join(RELEASES_DATA, 'jobs.json');
  const SCHEMA_PATH = path.join(PUBLIC, 'schemas', 'scene.schema.json');

  const ajv = new Ajv2020({ allErrors: true, strict: false });
  let validateSceneSchema = null;
  try {
    validateSceneSchema = ajv.compile(JSON.parse(fs.readFileSync(SCHEMA_PATH, 'utf8')));
  } catch (e) {
    console.warn('[releases] 场景 schema 加载失败:', e.message);
  }

  let jobs = [];
  try {
    const data = JSON.parse(fs.readFileSync(JOBS_FILE, 'utf8'));
    if (data && Array.isArray(data.jobs)) jobs = data.jobs.filter((j) => j && typeof j.id === 'string');
  } catch { /* 首次运行 / 文件缺失 */ }

  // 多租户迁移：历史任务（无 tenantId）归入默认租户
  let migrated = false;
  for (const job of jobs) {
    if (!job.tenantId) {
      job.tenantId = DEFAULT_TENANT;
      migrated = true;
    }
  }

  // 服务重启后，未完成的任务统一标记失败，避免历史里永远“运行中”
  let recovered = false;
  for (const job of jobs) {
    if (job.status === 'running' || job.status === 'pending') {
      job.status = 'failed';
      job.error = 'Studio 服务重启，任务已中断';
      job.finishedAt = nowIso();
      recovered = true;
    }
  }

  const queue = [];
  let runningId = null;

  function saveJobs() {
    try {
      fs.mkdirSync(RELEASES_DATA, { recursive: true });
      const tmp = JOBS_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, jobs: jobs.slice(0, MAX_HISTORY) }, null, 2) + '\n', 'utf8');
      fs.renameSync(tmp, JOBS_FILE);
    } catch (e) {
      console.warn('[releases] 任务持久化失败:', e.message);
    }
  }

  if (recovered || migrated) saveJobs();

  function scenesDirFor(tenantId) {
    return !tenantId || tenantId === DEFAULT_TENANT
      ? PUBLIC_SCENES
      : path.join(PUBLIC_SCENES, 'tenants', tenantId);
  }

  // 产物隔离：默认租户沿用 dist/releases 根目录（兼容历史）；其它租户落到 tenants/<id>/
  function releaseDirOf(job) {
    const tid = job.tenantId || DEFAULT_TENANT;
    return tid === DEFAULT_TENANT ? RELEASES_DIST : path.join(RELEASES_DIST, 'tenants', tid);
  }

  function zipPathOf(job) {
    return path.join(releaseDirOf(job), job.id + '.zip');
  }

  function stagePathOf(job) {
    return path.join(releaseDirOf(job), job.id);
  }

  function logPathOf(job) {
    return path.join(releaseDirOf(job), job.id + '.log');
  }

  function appendLog(job, line) {
    try {
      fs.mkdirSync(releaseDirOf(job), { recursive: true });
      const file = logPathOf(job);
      let text = line.endsWith('\n') ? line : line + '\n';
      try {
        if (fs.statSync(file).size > MAX_LOG_BYTES) return;
      } catch { /* 文件尚未创建 */ }
      fs.appendFileSync(file, text, 'utf8');
    } catch { /* 日志失败不影响构建 */ }
  }

  function logLine(job, msg) {
    appendLog(job, `[${new Date().toISOString().slice(11, 19)}] ${msg}`);
  }

  function publicJob(job) {
    return {
      id: job.id,
      tenantId: job.tenantId || DEFAULT_TENANT,
      target: job.target,
      scene: job.scene,
      name: job.name,
      version: job.version,
      status: job.status,
      demo: !!job.demo,
      includeAssets: job.includeAssets !== false,
      tbRest: job.tbRest || '',
      tbWs: job.tbWs || '',
      mqttWs: job.mqttWs || '',
      studioBase: job.studioBase || '',
      aiBase: job.aiBase || '',
      createdAt: job.createdAt || '',
      startedAt: job.startedAt || '',
      finishedAt: job.finishedAt || '',
      elapsedMs: job.elapsedMs || 0,
      size: job.size || 0,
      fileCount: job.fileCount || 0,
      error: job.error || '',
      errorDetails: Array.isArray(job.errorDetails) ? job.errorDetails.slice(0, 20) : [],
      warnings: Array.isArray(job.warnings) ? job.warnings.slice(0, 20) : [],
      stats: job.stats || null,
      config: job.config || null,
      hasZip: job.status === 'success' && fs.existsSync(zipPathOf(job)),
      downloadUrl: `/api/releases/download?id=${encodeURIComponent(job.id)}`,
      logUrl: `/api/releases/log?id=${encodeURIComponent(job.id)}`,
    };
  }

  function jobTenantOf(job) {
    return job.tenantId || DEFAULT_TENANT;
  }

  function findJob(id, tenantId = DEFAULT_TENANT) {
    const key = String(id || '').trim();
    if (!JOB_ID_RE.test(key)) return null;
    // 跨租户一律视为不存在（404），不泄露其它租户的任务信息
    return jobs.find((j) => j.id === key && jobTenantOf(j) === (tenantId || DEFAULT_TENANT)) || null;
  }

  function jobScenePath(job) {
    return path.join(scenesDirFor(jobTenantOf(job)), job.scene);
  }

  function validateSceneForRelease(job) {
    const errors = [];
    if (!fs.existsSync(jobScenePath(job))) {
      return [{ path: `/scenes/${job.scene}`, message: '场景文件不存在' }];
    }
    let scene;
    try {
      scene = JSON.parse(fs.readFileSync(jobScenePath(job), 'utf8'));
    } catch (e) {
      return [{ path: `/scenes/${job.scene}`, message: '场景 JSON 无法解析：' + e.message }];
    }
    if (!validateSceneSchema) {
      return [{ path: '/', message: '服务端缺少 scene.schema.json，无法校验' }];
    }
    if (!validateSceneSchema(scene)) {
      for (const e of (validateSceneSchema.errors || []).slice(0, 20)) {
        errors.push({ path: e.instancePath || '/', message: e.message || 'schema 校验失败' });
      }
    }
    errors.push(...scriptErrors(scene).slice(0, 20));
    return { scene, errors };
  }

  function runViewerBuild(job) {
    return new Promise((resolve, reject) => {
      logLine(job, '构建 Viewer 生产包：npm run build（固定白名单脚本）');
      const child = spawn('npm run build', {
        cwd: VIEWER,
        shell: true,
        windowsHide: true,
        env: { ...process.env, CI: '1', NO_COLOR: '1' },
      });
      let settled = false;
      let buffered = '';
      const flush = (chunk) => {
        buffered += chunk;
        const lines = buffered.split(/\r?\n/);
        buffered = lines.pop() || '';
        for (const line of lines) {
          if (line.trim()) appendLog(job, '[build] ' + line);
        }
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        logLine(job, `构建超时（${BUILD_TIMEOUT_MS / 60000} 分钟），终止构建进程`);
        killTree(child);
        reject(new Error(`Viewer 构建超时（>${BUILD_TIMEOUT_MS / 60000} 分钟）`));
      }, BUILD_TIMEOUT_MS);
      child.stdout.on('data', (c) => flush(String(c)));
      child.stderr.on('data', (c) => flush(String(c)));
      child.on('error', (e) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error('无法启动构建进程：' + e.message));
      });
      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (buffered.trim()) appendLog(job, '[build] ' + buffered);
        if (code === 0) resolve();
        else reject(new Error(`Viewer 构建失败（退出码 ${code}）`));
      });
    });
  }

  function buildRuntimeConfig(job) {
    return {
      schema: 'dt-runtime-config@1',
      title: job.name,
      releaseId: job.id,
      version: job.version,
      buildTime: job.finishedAt || nowIso(),
      defaultScene: `scenes/${job.scene}`,
      demo: !!job.demo,
      tbRest: job.tbRest || '',
      tbWs: job.tbWs || '',
      mqttWs: job.mqttWs || '',
      studioBase: job.studioBase || '',
      aiBase: job.aiBase || '',
      target: 'web',
    };
  }

  async function executeBuild(job) {
    const missing = [];
    try {
      logLine(job, `开始构建：${job.id} · 目标 Web · 场景 ${job.scene} · 版本 ${job.version}`);
      logLine(job, `运行配置：TB REST=${job.tbRest || '（空）'} · TB WS=${job.tbWs || '（空）'} · MQTT=${job.mqttWs || '（空）'} · demo=${job.demo ? '开' : '关'}`);

      // 1. 场景校验（schema + 脚本语法）
      logLine(job, '校验场景（schema + 脚本语法）…');
      const report = validateSceneForRelease(job);
      if (Array.isArray(report)) {
        job.errorDetails = report;
        throw new Error(`场景校验失败（${report.length} 项）`);
      }
      if (report.errors.length) {
        job.errorDetails = report.errors;
        throw new Error(`场景校验失败（${report.errors.length} 项）`);
      }
      const scene = report.scene;
      logLine(job, `场景校验通过：${scene.id || job.scene} · schema v${scene.version ?? '?'} · 节点 ${Array.isArray(scene.nodes) ? scene.nodes.length : 0} · 2D 组件 ${Array.isArray(scene.ui?.components) ? scene.ui.components.length : 0}`);

      // 2. 资源存在性检查
      logLine(job, '检查场景引用的资源…');
      const refs = collectResourceRefs(scene);
      expandGltfSidecars(PROJECT, refs.local);
      if (refs.invalid.length) {
        job.errorDetails = refs.invalid.slice(0, 20).map((u) => ({ path: u, message: '资源路径不合法（包含 .. 或非法字符）' }));
        throw new Error(`资源路径不合法（${refs.invalid.length} 项）`);
      }
      for (const rel of refs.local) {
        if (!fs.existsSync(path.join(PUBLIC, rel))) missing.push({ path: '/' + rel, message: '文件不存在' });
      }
      if (missing.length) {
        job.errorDetails = missing.slice(0, 30);
        throw new Error(`资源缺失（${missing.length} 项），已列出缺失文件`);
      }
      job.stats = {
        sceneVersion: scene.version ?? null,
        nodes: Array.isArray(scene.nodes) ? scene.nodes.length : 0,
        components: Array.isArray(scene.ui?.components) ? scene.ui.components.length : 0,
        events: Array.isArray(scene.events) ? scene.events.length : 0,
        models: [...refs.local].filter((r) => r.startsWith('models/')).length,
        textures: [...refs.local].filter((r) => r.startsWith('assets/textures/')).length,
        images: [...refs.local].filter((r) => r.startsWith('assets/library/')).length,
      };
      logLine(job, `资源检查通过：模型 ${job.stats.models} · 纹理 ${job.stats.textures} · 图片 ${job.stats.images} · 外部引用 ${refs.external.size}`);
      for (const url of refs.external) {
        const w = `外部资源（发布后需联网）：${url}`;
        job.warnings.push(w);
        logLine(job, '警告：' + w);
      }

      // 3. 固定脚本构建 viewer
      await runViewerBuild(job);
      const distIndex = path.join(DIST, 'index.html');
      if (!fs.existsSync(distIndex)) throw new Error('构建完成但缺少 viewer/dist/index.html');

      // 4. 组织发布包（slim 包：只带运行必需文件）
      logLine(job, '复制发布包文件…');
      const stage = stagePathOf(job);
      fs.rmSync(stage, { recursive: true, force: true });
      fs.mkdirSync(path.join(stage, 'assets'), { recursive: true });
      fs.copyFileSync(distIndex, path.join(stage, 'index.html'));

      // 4.1 JS/CSS/字体等构建产物（assets 根目录文件；library/textures 为 public 资源，单独处理）
      const emittedDir = path.join(DIST, 'assets');
      let emitted = [];
      try {
        emitted = fs.readdirSync(emittedDir, { withFileTypes: true });
      } catch { /* 构建产物异常会在下面 zip 时暴露 */ }
      for (const entry of emitted) {
        if (!entry.isFile()) continue;
        fs.copyFileSync(path.join(emittedDir, entry.name), path.join(stage, 'assets', entry.name));
      }

      // 4.2 schema（Runtime 启动时通过 schemas/scene.schema.json 校验场景）
      const schemaSrc = path.join(DIST, 'schemas');
      if (fs.existsSync(schemaSrc)) {
        fs.cpSync(schemaSrc, path.join(stage, 'schemas'), { recursive: true });
      } else {
        throw new Error('构建产物缺少 schemas/ 目录');
      }

      // 4.3 孪生体 bundle（存在则带上，Runtime 会尝试加载 twins/twins.json）
      // 非默认租户优先使用租户自己的 bundle，隔离其它租户的孪生体数据
      const tenantTwinDir = jobTenantOf(job) === DEFAULT_TENANT
        ? ''
        : path.join(DIST, 'twins', 'tenants', jobTenantOf(job));
      const twinsSrc = tenantTwinDir && fs.existsSync(tenantTwinDir)
        ? tenantTwinDir
        : path.join(DIST, 'twins');
      if (fs.existsSync(twinsSrc)) {
        fs.cpSync(twinsSrc, path.join(stage, 'twins'), { recursive: true });
      }

      // 4.4 场景文件（发布选中的场景；从 public 源读取，保证与 Studio 保存一致）
      fs.mkdirSync(path.join(stage, 'scenes'), { recursive: true });
      fs.copyFileSync(jobScenePath(job), path.join(stage, 'scenes', job.scene));

      // 4.5 资源包（可选：整包携带图片/纹理库；非默认租户只带自己的子目录）
      if (job.includeAssets) {
        if (jobTenantOf(job) === DEFAULT_TENANT) {
          for (const sub of ['library', 'textures']) {
            const src = path.join(PUBLIC, 'assets', sub);
            if (fs.existsSync(src)) {
              fs.cpSync(src, path.join(stage, 'assets', sub), { recursive: true });
            }
          }
        } else {
          for (const rel of [
            `assets/library/uploads/tenants/${jobTenantOf(job)}`,
            `assets/textures/tenants/${jobTenantOf(job)}`,
          ]) {
            const src = path.join(PUBLIC, rel);
            if (fs.existsSync(src)) {
              fs.cpSync(src, path.join(stage, rel), { recursive: true });
            }
          }
        }
      }

      // 4.6 场景实际引用的资源（逐文件复制；整包模式下允许覆盖）
      for (const rel of refs.local) {
        if (rel === 'scenes/' + job.scene) continue;
        copyIntoStage(PROJECT, stage, rel);
      }

      // 4.7 runtime-config.json
      job.finishedAt = nowIso();
      const config = buildRuntimeConfig(job);
      job.config = config;
      fs.writeFileSync(path.join(stage, 'runtime-config.json'), JSON.stringify(config, null, 2) + '\n', 'utf8');

      // 4.8 manifest.json
      const files = walkFiles(stage);
      const uncompressedSize = files.reduce((n, f) => n + f.size, 0);
      const manifest = {
        schema: 'dt-release-manifest@1',
        releaseId: job.id,
        target: 'web',
        name: job.name,
        version: job.version,
        scene: job.scene,
        demo: !!job.demo,
        includeAssets: job.includeAssets !== false,
        buildTime: job.finishedAt,
        createdAt: job.createdAt,
        fileCount: files.length,
        uncompressedSize,
        config,
        externalResources: [...refs.external],
        git: null,
        generatedBy: 'digital-twin-studio',
        files,
      };
      fs.writeFileSync(path.join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
      job.fileCount = files.length + 1;

      // 5. 打包 zip（解压后可直接静态托管）
      logLine(job, '打包 zip…');
      const zipPath = zipPathOf(job);
      if (fs.existsSync(zipPath)) fs.rmSync(zipPath, { force: true });
      const zip = new AdmZip();
      zip.addLocalFolder(stage);
      zip.writeZip(zipPath);
      const zstat = fs.statSync(zipPath);
      job.size = zstat.size;
      job.finishedAt = nowIso();
      const started = Date.parse(job.startedAt || '');
      job.elapsedMs = Number.isFinite(started) ? Date.now() - started : 0;
      job.status = 'success';
      logLine(job, `构建完成：${files.length} 个文件 · 压缩包 ${formatBytes(zstat.size)} · 耗时 ${(job.elapsedMs / 1000).toFixed(1)}s`);
      logLine(job, `下载：${job.downloadUrl || '/api/releases/download?id=' + job.id}（路径 ${path.relative(PROJECT, zipPath).replace(/\\/g, '/')}）`);
    } catch (e) {
      if (job.status !== 'failed') {
        job.status = 'failed';
        job.error = e && e.message ? e.message : String(e);
        if (!job.finishedAt) job.finishedAt = nowIso();
        const started = Date.parse(job.startedAt || '');
        job.elapsedMs = Number.isFinite(started) ? Date.now() - started : 0;
        logLine(job, '构建失败：' + job.error);
        for (const item of (job.errorDetails || []).slice(0, 30)) {
          logLine(job, `  ✗ ${item.path} ${item.message || ''}`);
        }
      }
    }
  }

  async function pump() {
    if (runningId) return;
    const id = queue.shift();
    if (!id) return;
    const job = jobs.find((j) => j.id === id);
    if (!job || job.status !== 'pending') {
      pump();
      return;
    }
    runningId = id;
    job.status = 'running';
    job.startedAt = nowIso();
    job.finishedAt = '';
    job.error = '';
    job.errorDetails = [];
    job.warnings = [];
    saveJobs();
    logLine(job, '任务已进入构建队列（并发 1）');
    try {
      await executeBuild(job);
    } catch (e) {
      job.status = 'failed';
      job.error = e && e.message ? e.message : String(e);
      job.finishedAt = job.finishedAt || nowIso();
    } finally {
      saveJobs();
      runningId = null;
      pump();
    }
  }

  async function createJob(req, res, ctx) {
    const tenantId = (ctx && ctx.tenantId) || DEFAULT_TENANT;
    let body;
    try {
      body = JSON.parse(await readBody(req, 64 * 1024));
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: '请求体必须是合法 JSON（≤64KB）' });
    }
    const target = String(body.target || 'web').trim().toLowerCase();
    if (!TARGETS.has(target)) {
      return sendJson(res, 400, { ok: false, error: '本批仅支持 Web 目标（EXE / Android / iOS 后续接入）' });
    }
    const scene = String(body.scene || '').trim();
    if (!scene || scene !== path.basename(scene) || scene.startsWith('__') || !SAFE_SCENE_RE.test(scene)) {
      return sendJson(res, 400, { ok: false, error: '非法场景文件名（仅允许字母数字._-，且以 .json 结尾）' });
    }
    if (!fs.existsSync(path.join(scenesDirFor(tenantId), scene))) {
      return sendJson(res, 400, { ok: false, error: `场景不存在：${scene}` });
    }
    const version = String(body.version || '').trim();
    if (!VERSION_RE.test(version)) {
      return sendJson(res, 400, { ok: false, error: '版本号不合法：需以字母或数字开头，仅含字母数字 . _ -，≤32 字符' });
    }
    const name = cleanJobName(body.name, scene.replace(/\.json$/i, ''));
    const urls = {};
    for (const [key, label, allowWs] of [
      ['tbRest', 'ThingsBoard REST', false],
      ['tbWs', 'ThingsBoard WS', true],
      ['mqttWs', 'MQTT WS', true],
      ['studioBase', 'Studio 地址', false],
      ['aiBase', 'AI 服务地址', false],
    ]) {
      const result = validateServiceUrl(body[key], label, allowWs);
      if (result.error) return sendJson(res, 400, { ok: false, error: result.error });
      urls[key] = result.value;
    }
    const id = `rel-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const job = {
      id,
      tenantId,
      target,
      scene,
      name,
      version,
      status: 'pending',
      demo: body.demo === true,
      includeAssets: body.includeAssets !== false,
      tbRest: urls.tbRest,
      tbWs: urls.tbWs,
      mqttWs: urls.mqttWs,
      studioBase: urls.studioBase,
      aiBase: urls.aiBase,
      createdAt: nowIso(),
      startedAt: '',
      finishedAt: '',
      elapsedMs: 0,
      size: 0,
      fileCount: 0,
      error: '',
      errorDetails: [],
      warnings: [],
      stats: null,
      config: null,
    };
    jobs.unshift(job);
    if (jobs.length > MAX_HISTORY) jobs = jobs.slice(0, MAX_HISTORY);
    saveJobs();
    sendJson(res, 202, { ok: true, job: publicJob(job) });
    logLine(job, `任务已创建：目标 Web · 场景 ${scene} · 版本 ${version}`);
    queue.push(id);
    pump();
    return true;
  }

  async function handle(req, res, url, ctx) {
    if (!isLoopback(req)) {
      sendJson(res, 403, { ok: false, error: '发布接口仅允许本机访问' });
      return true;
    }
    const tenantId = (ctx && ctx.tenantId) || DEFAULT_TENANT;
    const p = url.pathname;
    if (!(p === '/api/releases' || p.startsWith('/api/releases/'))) return false;
    try {
      if (p === '/api/releases' && req.method === 'GET') {
        const visible = jobs.filter((j) => jobTenantOf(j) === tenantId);
        sendJson(res, 200, {
          ok: true,
          tenantId,
          jobs: visible.slice(0, MAX_HISTORY).map(publicJob),
          running: runningId && visible.some((j) => j.id === runningId) ? runningId : null,
          queued: queue.filter((id) => visible.some((j) => j.id === id)).length,
          releasesDir: tenantId === DEFAULT_TENANT ? 'dist/releases' : `dist/releases/tenants/${tenantId}`,
        });
        return true;
      }
      if (p === '/api/releases' && req.method === 'POST') {
        await createJob(req, res, ctx);
        return true;
      }
      if (p === '/api/releases' && req.method === 'DELETE') {
        const job = findJob(url.searchParams.get('id'), tenantId);
        if (!job) {
          sendJson(res, 404, { ok: false, error: '任务不存在' });
          return true;
        }
        if (job.status === 'running') {
          sendJson(res, 409, { ok: false, error: '任务正在构建，暂不能删除' });
          return true;
        }
        if (job.status === 'pending') {
          const idx = queue.indexOf(job.id);
          if (idx >= 0) queue.splice(idx, 1);
        }
        const removed = [];
        for (const file of [zipPathOf(job), logPathOf(job)]) {
          if (fs.existsSync(file)) {
            fs.rmSync(file, { force: true });
            removed.push(path.relative(PROJECT, file).replace(/\\/g, '/'));
          }
        }
        const stage = stagePathOf(job);
        if (fs.existsSync(stage)) {
          fs.rmSync(stage, { recursive: true, force: true });
          removed.push(path.relative(PROJECT, stage).replace(/\\/g, '/'));
        }
        jobs = jobs.filter((j) => j.id !== job.id);
        saveJobs();
        sendJson(res, 200, { ok: true, id: job.id, removed });
        return true;
      }
      if (p === '/api/releases/status' && req.method === 'GET') {
        const job = findJob(url.searchParams.get('id'), tenantId);
        if (!job) {
          sendJson(res, 404, { ok: false, error: '任务不存在' });
          return true;
        }
        sendJson(res, 200, { ok: true, job: publicJob(job), running: runningId, queued: queue.length });
        return true;
      }
      if (p === '/api/releases/log' && req.method === 'GET') {
        const job = findJob(url.searchParams.get('id'), tenantId);
        if (!job) {
          sendJson(res, 404, { ok: false, error: '任务不存在' });
          return true;
        }
        let log = '';
        try {
          log = fs.readFileSync(logPathOf(job), 'utf8');
        } catch { /* 任务刚创建时日志还没落盘 */ }
        if (log.length > 300 * 1024) {
          // 头尾保留：开头是校验/资源检查等关键步骤，结尾是最新进度
          const head = log.slice(0, 30 * 1024);
          const tail = log.slice(-270 * 1024);
          log = head + '\n…（日志过长，中间部分已省略，仅保留开头 30KB + 最近 270KB）…\n' + tail;
        }
        sendJson(res, 200, { ok: true, id: job.id, status: job.status, log });
        return true;
      }
      if (p === '/api/releases/download' && req.method === 'GET') {
        const job = findJob(url.searchParams.get('id'), tenantId);
        if (!job) {
          sendJson(res, 404, { ok: false, error: '任务不存在' });
          return true;
        }
        if (job.status !== 'success') {
          sendJson(res, 409, { ok: false, error: '任务尚未成功，暂无发布包' });
          return true;
        }
        const zipPath = zipPathOf(job);
        if (!fs.existsSync(zipPath)) {
          sendJson(res, 404, { ok: false, error: '发布包文件已不存在' });
          return true;
        }
        const filename = `dt-${sceneStem(job.scene)}-${job.version.replace(/[^A-Za-z0-9._-]/g, '')}.zip`;
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/zip');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Content-Length', String(fs.statSync(zipPath).size));
        res.setHeader('Cache-Control', 'no-store');
        fs.createReadStream(zipPath).pipe(res);
        return true;
      }
      sendJson(res, 404, { ok: false, error: '未知发布 API' });
      return true;
    } catch (e) {
      sendJson(res, 500, { ok: false, error: e && e.message ? e.message : String(e) });
      return true;
    }
  }

  return { handle, listJobs: () => jobs.map(publicJob) };
}
