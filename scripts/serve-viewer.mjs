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

http.createServer((req, res) => {
  try {
    const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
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
}).listen(PORT, HOST, () => {
  console.log(`[viewer] 3D 场景已就绪: http://${HOST}:${PORT}`);
});
