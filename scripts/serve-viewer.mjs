// 极简静态服务器：托管 viewer/dist（默认 http://127.0.0.1:5180）
// 供 ThingsBoard 内的 3D Widget iframe 引用；无第三方依赖。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'viewer', 'dist');
const PORT = Number(process.env.VIEWER_PORT || 5180);
const HOST = process.env.VIEWER_HOST || '127.0.0.1';
const INSTANCE = process.env.DT_INSTANCE_ID || 'viewer-1';
const STARTED_AT = Date.now();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  // M2：模型格式扩展
  '.obj': 'text/plain; charset=utf-8',
  '.stl': 'model/stl',
  '.fbx': 'application/octet-stream',
  '.ply': 'application/octet-stream',
  '.pcd': 'application/octet-stream',
  '.las': 'application/octet-stream',
  '.wasm': 'application/wasm',
  '.ico': 'image/x-icon',
};

if (!fs.existsSync(path.join(DIST, 'index.html'))) {
  console.error('[viewer] viewer/dist 不存在，请先在 viewer 目录执行: npm run build');
  process.exit(1);
}

const server = http.createServer((req, res) => {
  res.setHeader('X-DT-Instance', INSTANCE);
  res.setHeader('X-DT-Role', 'viewer');
  try {
    const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
    // HA：匿名健康检查（只读、不含凭据）；副本无状态，可水平扩展
    if (urlPath === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      if (req.method === 'HEAD') return res.end();
      return res.end(JSON.stringify({ ok: true, status: 'ok', role: 'viewer', instance: INSTANCE, pid: process.pid, uptimeSec: Math.round((Date.now() - STARTED_AT) / 1000), stateless: true }));
    }
    let filePath = path.normalize(path.join(DIST, urlPath === '/' ? 'index.html' : urlPath));
    if (!filePath.startsWith(DIST)) {
      res.writeHead(403);
      res.end('forbidden');
      return;
    }
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(DIST, 'index.html');
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(filePath).pipe(res);
  } catch (e) {
    res.writeHead(500);
    res.end('internal error');
  }
});
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;
server.listen(PORT, HOST, () => {
  console.log(`[viewer] 3D 场景已就绪: http://${HOST}:${PORT} (instance=${INSTANCE})`);
});
function shutdown(sig) {
  console.log(`[viewer] 收到 ${sig}，优雅关闭…`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
