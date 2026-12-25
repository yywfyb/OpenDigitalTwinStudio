#!/usr/bin/env node
// HA / 部署边界验证（纯 Node，无需 ThingsBoard；可选 docker compose 语法校验）：
//   A) 静态：ha-gateway 配置校验（--check、非法上游拒绝退出码 2）、deploy/ha/nginx.conf 与 docker-compose.ha.yml 结构、
//            serve-viewer / studio /api/health 健康端点代码存在、docs/deployment-ha.md 覆盖配置项与限制
//   B) 运行时（真实子进程）：2 个 serve-viewer 副本 + 哑 Studio + ha-gateway：
//            /healthz 报告 2/2；/ 轮询命中两个副本；杀掉 viewer-a 后请求全部 200 且落到 viewer-b、健康状态更新；
//            /api/* 路由到 Studio 并透传 body 与 X-Forwarded-*；Studio 宕机 → 502 UPSTREAM_UNAVAILABLE、网关 degraded；
//            Viewer 全宕 → 网关 /healthz 503、/ 返回 502；
//   C) 真实 Studio 5190 的 /api/health（未运行则 SKIP）。
// 运行：node tools/verify/verify-ha.mjs
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}  · ${detail === undefined ? '' : String(detail).slice(0, 240)}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeoutMs, stepMs = 100) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeoutMs) {
    try { last = await fn(); if (last && last.ok) return last; } catch (e) { last = { ok: false, err: e.message }; }
    await sleep(stepMs);
  }
  return last || { ok: false };
}

// ---------------- A) 静态 ----------------
const gwSrc = fs.readFileSync(path.join(ROOT, 'scripts/ha-gateway.mjs'), 'utf8');
const cfgRun = spawnSync(process.execPath, ['scripts/ha-gateway.mjs', '--check'], { cwd: ROOT, encoding: 'utf8' });
let cfg = null;
try { cfg = JSON.parse(cfgRun.stdout); } catch { /* ignore */ }
check('ha-gateway --check：默认配置（8088 / viewer 池 / Studio 单写 / 轮询）',
  cfgRun.status === 0 && cfg && cfg.port === 8088 && cfg.host === '127.0.0.1' && Array.isArray(cfg.viewer) && cfg.viewer[0] === 'http://127.0.0.1:5180'
  && cfg.studio === 'http://127.0.0.1:5190' && cfg.strategy === 'round-robin' && cfg.studioMode === 'single-writer' && cfg.apiPrefixes.includes('/api/'),
  cfgRun.status === 0 ? JSON.stringify({ port: cfg.port, viewer: cfg.viewer, studio: cfg.studio, fn: cfg.failThreshold, rk: cfg.recoverOk }) : cfgRun.stderr);
const badRun = spawnSync(process.execPath, ['scripts/ha-gateway.mjs', '--check'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, GW_VIEWER_UPSTREAMS: 'ftp://x' } });
check('ha-gateway 非法上游协议被拒绝（退出码 2，含中文原因）', badRun.status === 2 && /http\/https/.test(badRun.stderr), `status=${badRun.status} stderr=${badRun.stderr.trim().slice(0, 80)}`);
const badCfg = spawnSync(process.execPath, ['scripts/ha-gateway.mjs', '--check'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, GW_HEALTH_INTERVAL_MS: '5' } });
check('ha-gateway 非法间隔被拒绝（退出码 2）', badCfg.status === 2, `status=${badCfg.status}`);
check('ha-gateway 源码：含 X-Forwarded-* / X-Request-Id / X-DT-Gateway / X-DT-Upstream / SIGTERM 优雅停机',
  ['x-forwarded-for', 'x-forwarded-proto', 'x-forwarded-host', 'x-request-id', 'x-dt-gateway', 'x-dt-upstream', 'SIGTERM', 'x-request-id'].every((k) => gwSrc.includes(k)));

const nginx = fs.readFileSync(path.join(ROOT, 'deploy/ha/nginx.conf'), 'utf8');
check('deploy/ha/nginx.conf：Viewer 上游池 + 被动健康检查 + 长连接',
  /upstream dt_viewer \{/.test(nginx) && /least_conn;/.test(nginx) && /server viewer-a:80 max_fails=2 fail_timeout=5s;/.test(nginx) && /server viewer-b:80 max_fails=2 fail_timeout=5s;/.test(nginx) && /keepalive 32;/.test(nginx));
check('deploy/ha/nginx.conf：Studio 单写上游 + /api/ 分流 + 写请求不跨上游重试',
  /upstream dt_studio \{/.test(nginx) && /location \/api\/ \{/.test(nginx) && /proxy_next_upstream_non_idempotent off;/.test(nginx) && /proxy_next_upstream_tries 1;/.test(nginx));
check('deploy/ha/nginx.conf：网关 /healthz + Viewer 故障转移 + 监听 8088 + TLS 示例',
  /location = \/healthz \{/.test(nginx) && /proxy_next_upstream error timeout invalid_header/.test(nginx) && /listen 8088;/.test(nginx) && /listen 443 ssl;/.test(nginx));

const compose = fs.readFileSync(path.join(ROOT, 'deploy/ha/docker-compose.ha.yml'), 'utf8');
check('docker-compose.ha.yml：viewer-a / viewer-b / ha-gateway + healthcheck + restart',
  ['viewer-a:', 'viewer-b:', 'ha-gateway:', 'healthcheck:', 'restart: unless-stopped', 'condition: service_healthy', 'viewer/dist:/usr/share/nginx/html:ro', 'host.docker.internal:host-gateway'].every((k) => compose.includes(k)));
const portLines = compose.split(/\r?\n/).filter((l) => /^\s*-\s*["']/.test(l) && /:\d+:\d+/.test(l));
check('docker-compose.ha.yml：仅暴露 127.0.0.1:8088，不占用 8080/1883/5180/5190 端口',
  portLines.length === 1 && /"127\.0\.0\.1:8088:8088"/.test(portLines[0]) && !/:(8080|1883|5180|5190):/.test(portLines.join(' ')),
  portLines.join(' | '));
const site = fs.readFileSync(path.join(ROOT, 'deploy/ha/viewer-site.conf'), 'utf8');
check('deploy/ha/viewer-site.conf：/healthz + /assets/ 长缓存 + SPA 回退', /location = \/healthz/.test(site) && /immutable/.test(site) && /try_files \$uri \$uri\/ \/index\.html;/.test(site));

const serveViewer = fs.readFileSync(path.join(ROOT, 'scripts/serve-viewer.mjs'), 'utf8');
check('serve-viewer.mjs：/healthz + X-DT-Instance/X-DT-Role + SIGTERM 优雅停机',
  serveViewer.includes("urlPath === '/healthz'") && serveViewer.includes('X-DT-Instance') && serveViewer.includes('X-DT-Role') && serveViewer.includes("process.on('SIGTERM'"));
const viteCfg = fs.readFileSync(path.join(ROOT, 'studio/vite.config.js'), 'utf8');
const healthIdx = viteCfg.indexOf("url.pathname === '/api/health'");
const authIdx = viteCfg.indexOf('authApi.authenticate(req)');
check('studio /api/health：位于统一鉴权之前（匿名探活）+ 单写标记 + 不含凭据字段',
  healthIdx > 0 && authIdx > healthIdx && viteCfg.indexOf("mode: 'single-writer'") > 0 && !/api\/health[\s\S]{0,600}(password|secret|token)/i.test(viteCfg.slice(healthIdx, healthIdx + 600)));
const doc = fs.readFileSync(path.join(ROOT, 'docs/deployment-ha.md'), 'utf8');
check('docs/deployment-ha.md：覆盖配置项、健康端点、单写约束与诚实限制',
  ['GW_VIEWER_UPSTREAMS', 'GW_STUDIO_UPSTREAM', 'GW_FAIL_THRESHOLD', '/api/health', '/healthz', 'single-writer', '未做', '限制（诚实说明）'].every((k) => doc.includes(k)));
const idxHtml = fs.existsSync(path.join(ROOT, 'viewer/dist/index.html'));
check('viewer/dist/index.html 存在（Viewer 副本运行前置）', idxHtml);

const dockerProbe = spawnSync('docker', ['compose', '-f', 'deploy/ha/docker-compose.ha.yml', 'config', '-q'], { cwd: ROOT, encoding: 'utf8' });
if (dockerProbe.status === 0) {
  check('docker compose config -q 校验通过', true, 'docker 可用');
} else {
  const msg = `${dockerProbe.stderr || ''} ${dockerProbe.error ? dockerProbe.error.message : ''}`;
  const unavailable = !dockerProbe.status && dockerProbe.error || /cannot connect|is the docker daemon running|docker daemon|error during connect|pipe|ENOENT/i.test(msg);
  check('docker compose config -q（Docker 不可用则 SKIP）', !!unavailable, unavailable ? `SKIP: ${msg.trim().split('\n')[0].slice(0, 120)}` : `FAIL: ${msg.trim().slice(0, 160)}`);
}

// ---------------- B) 运行时 ----------------
const GW_PORT = 5390;
const VA_PORT = 5391;
const VB_PORT = 5392;
const ST_PORT = 5399;
const children = [];
const stderrLogs = [];
function spawnNode(script, env, tag) {
  const child = spawn(process.execPath, [script], {
    cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  child.stderr.on('data', (d) => stderrLogs.push(`[${tag}] ${String(d).trim()}`));
  children.push(child);
  return child;
}
const get = async (url, opts) => {
  const r = await fetch(url, { ...(opts || {}) });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, headers: r.headers, text, json };
};

let dummyStudio = null;
try {
  // 哑 Studio：/api/health + /api/* echo
  dummyStudio = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (req.url === '/api/health') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'X-DT-Role': 'studio' });
        res.end(JSON.stringify({ ok: true, role: 'studio', mode: 'single-writer' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true, method: req.method, url: req.url, body: Buffer.concat(chunks).toString('utf8'),
        headers: {
          xff: req.headers['x-forwarded-for'] || '', xfp: req.headers['x-forwarded-proto'] || '',
          xfh: req.headers['x-forwarded-host'] || '', rid: req.headers['x-request-id'] || '',
          gw: req.headers['x-dt-gateway'] || '', custom: req.headers['x-custom'] || '',
        },
      }));
    });
  });
  await new Promise((resolve) => dummyStudio.listen(ST_PORT, '127.0.0.1', resolve));

  const viewerA = spawnNode('scripts/serve-viewer.mjs', { VIEWER_PORT: String(VA_PORT), VIEWER_HOST: '127.0.0.1', DT_INSTANCE_ID: 'viewer-a' }, 'viewer-a');
  const viewerB = spawnNode('scripts/serve-viewer.mjs', { VIEWER_PORT: String(VB_PORT), VIEWER_HOST: '127.0.0.1', DT_INSTANCE_ID: 'viewer-b' }, 'viewer-b');
  spawnNode('scripts/ha-gateway.mjs', {
    GW_PORT: String(GW_PORT), GW_HOST: '127.0.0.1', GW_INSTANCE_ID: 'gw-test',
    GW_VIEWER_UPSTREAMS: `http://127.0.0.1:${VA_PORT},http://127.0.0.1:${VB_PORT}`,
    GW_STUDIO_UPSTREAM: `http://127.0.0.1:${ST_PORT}`,
    GW_HEALTH_INTERVAL_MS: '250', GW_HEALTH_TIMEOUT_MS: '400', GW_FAIL_THRESHOLD: '2', GW_RECOVER_OK: '1',
    GW_UPSTREAM_TIMEOUT_MS: '1500', GW_VIEWER_TIMEOUT_MS: '800',
  }, 'gateway');

  const readyA = await waitFor(async () => { const r = await get(`http://127.0.0.1:${VA_PORT}/healthz`); return { ok: r.status === 200 && r.json && r.json.instance === 'viewer-a', r }; }, 8000);
  const readyB = await waitFor(async () => { const r = await get(`http://127.0.0.1:${VB_PORT}/healthz`); return { ok: r.status === 200 && r.json && r.json.instance === 'viewer-b', r }; }, 8000);
  check('Viewer 副本 /healthz：viewer-a / viewer-b 返回 role=viewer、stateless、X-DT-Instance 头',
    readyA.ok && readyB.ok && readyA.r.json.role === 'viewer' && readyA.r.json.stateless === true && readyB.r.json.stateless === true
    && readyA.r.headers.get('x-dt-instance') === 'viewer-a' && readyB.r.headers.get('x-dt-instance') === 'viewer-b',
    JSON.stringify({ a: readyA.r && readyA.r.json, b: readyB.r && readyB.r.json }));

  const gwReady = await waitFor(async () => {
    const r = await get(`http://127.0.0.1:${GW_PORT}/healthz`);
    const j = r.json;
    return { ok: r.status === 200 && j && j.role === 'ha-gateway' && j.viewer.total === 2 && j.viewer.up === 2 && j.studio.healthy === true && j.status === 'ok', r };
  }, 8000);
  check('网关 /healthz：2/2 Viewer 副本健康 + Studio 健康 + status=ok（200）',
    gwReady.ok && gwReady.r.json.instance === 'gw-test' && gwReady.r.json.strategy === 'round-robin' && gwReady.r.json.studioMode === 'single-writer'
    && gwReady.r.json.viewer.replicas.every((x) => x.healthy === true && x.lastStatus >= 200 && x.lastStatus < 400 && x.lastLatencyMs >= 0),
    JSON.stringify((gwReady.r && gwReady.r.json) || gwReady));

  // 轮询命中两个副本
  const hits = [];
  for (let i = 0; i < 6; i += 1) {
    const r = await get(`http://127.0.0.1:${GW_PORT}/index.html`);
    hits.push({ status: r.status, inst: r.headers.get('x-dt-instance'), up: r.headers.get('x-dt-upstream'), gw: r.headers.get('x-dt-gateway'), rid: r.headers.get('x-request-id'), html: /<html|<!doctype/i.test(r.text) });
  }
  const instSet = [...new Set(hits.map((h) => h.inst))].sort();
  check('GET /index.html 轮询：6 次请求 200、同时命中 viewer-a 与 viewer-b（含 X-DT-Upstream / X-Request-Id）',
    hits.every((h) => h.status === 200 && h.html && h.gw === 'gw-test' && h.rid) && instSet.join(',') === 'viewer-a,viewer-b'
    && hits.every((h) => (h.inst === 'viewer-a' ? h.up === `http://127.0.0.1:${VA_PORT}` : h.up === `http://127.0.0.1:${VB_PORT}`)),
    JSON.stringify({ insts: instSet, seq: hits.map((h) => h.inst) }));

  // 非 /api 静态资源（/schemas/... 由 Viewer 自身提供）
  const schemaR = await get(`http://127.0.0.1:${GW_PORT}/schemas/scene.schema.json`);
  check('GET /schemas/scene.schema.json 经网关落到 Viewer 副本并返回 200 JSON', schemaR.status === 200 && schemaR.json && typeof schemaR.json === 'object' && schemaR.headers.get('x-dt-upstream'), `status=${schemaR.status} up=${schemaR.headers.get('x-dt-upstream')}`);

  // /api/* → Studio，透传 body 与头
  const echo = await get(`http://127.0.0.1:${GW_PORT}/api/echo?x=1`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Custom': 'ha-test', 'X-Forwarded-For': '203.0.113.9' }, body: JSON.stringify({ hello: 'ha' }) });
  check('/api/* 路由到 Studio：POST body 透传 + X-Forwarded-For 追加 + X-Forwarded-Proto/Host + X-DT-Gateway + X-Request-Id',
    echo.status === 200 && echo.json && echo.json.method === 'POST' && echo.json.url === '/api/echo?x=1' && echo.json.body === '{"hello":"ha"}'
    && echo.json.headers.custom === 'ha-test' && echo.json.headers.xff.includes('203.0.113.9') && echo.json.headers.xff.includes('127.0.0.1')
    && echo.json.headers.xfp === 'http' && echo.json.headers.gw === 'gw-test' && !!echo.json.headers.rid && echo.headers.get('x-dt-upstream') === `http://127.0.0.1:${ST_PORT}`,
    JSON.stringify(echo.json));

  // 杀掉 viewer-a：故障转移
  viewerA.kill();
  await sleep(150);
  const afterKill = [];
  for (let i = 0; i < 6; i += 1) {
    const r = await get(`http://127.0.0.1:${GW_PORT}/index.html`);
    afterKill.push({ status: r.status, inst: r.headers.get('x-dt-instance') });
  }
  check('杀掉 viewer-a 后（主动探测尚未判定）：6 次请求全部 200 且均落到 viewer-b（连接失败即时故障转移）',
    afterKill.every((h) => h.status === 200 && h.inst === 'viewer-b'), JSON.stringify(afterKill));

  const downMarked = await waitFor(async () => {
    const r = await get(`http://127.0.0.1:${GW_PORT}/healthz`);
    const rep = r.json && r.json.viewer.replicas.find((x) => x.upstream === `http://127.0.0.1:${VA_PORT}`);
    return { ok: r.status === 200 && r.json.viewer.up === 1 && rep && rep.healthy === false, r, rep };
  }, 6000);
  check('主动健康检查将在役副本标 down：viewer.up=1，viewer-a healthy=false 且记录 lastError',
    downMarked.ok && downMarked.rep.lastError && downMarked.r.json.status === 'ok', downMarked.rep ? JSON.stringify({ up: downMarked.r.json.viewer.up, err: downMarked.rep.lastError, fails: downMarked.rep.failCount }) : JSON.stringify(downMarked));

  // Studio 宕机 → 502
  await new Promise((resolve) => { dummyStudio.close(resolve); dummyStudio.closeAllConnections?.(); });
  dummyStudio = null;
  const apiDown = await get(`http://127.0.0.1:${GW_PORT}/api/health`);
  check('Studio 上游宕机：/api/* 返回 502 { code: UPSTREAM_UNAVAILABLE }（单写上游不重试）',
    apiDown.status === 502 && apiDown.json && apiDown.json.code === 'UPSTREAM_UNAVAILABLE' && apiDown.json.ok === false && apiDown.json.upstream === `http://127.0.0.1:${ST_PORT}`,
    `status=${apiDown.status} body=${apiDown.text.slice(0, 120)}`);

  const degraded = await waitFor(async () => {
    const r = await get(`http://127.0.0.1:${GW_PORT}/healthz`);
    return { ok: r.status === 200 && r.json && r.json.studio.healthy === false && r.json.status === 'degraded' && r.json.ok === false && r.json.viewer.up === 1, r };
  }, 6000);
  check('Studio 宕机 + 1 个 Viewer 在役：网关 /healthz 返回 200 且 status=degraded（运行面仍可服务）',
    degraded.ok, degraded.r && degraded.r.json ? JSON.stringify({ status: degraded.r.json.status, ok: degraded.r.json.ok, studio: degraded.r.json.studio.healthy, viewerUp: degraded.r.json.viewer.up }) : JSON.stringify(degraded));

  // 杀掉 viewer-b → 503 / 502
  viewerB.kill();
  const allDown = await waitFor(async () => {
    const r = await get(`http://127.0.0.1:${GW_PORT}/healthz`);
    return { ok: r.status === 503 && r.json && r.json.status === 'down' && r.json.viewer.up === 0 && r.json.ok === false, r };
  }, 6000);
  check('全部 Viewer 宕机：网关 /healthz 返回 503 status=down（viewer.up=0）', allDown.ok, allDown.r ? `status=${allDown.r.status} body=${allDown.r.text.slice(0, 100)}` : JSON.stringify(allDown));
  const noViewer = await get(`http://127.0.0.1:${GW_PORT}/`);
  check('全部 Viewer 宕机：/ 返回 502 UPSTREAM_UNAVAILABLE', noViewer.status === 502 && noViewer.json && noViewer.json.code === 'UPSTREAM_UNAVAILABLE', `status=${noViewer.status} body=${noViewer.text.slice(0, 100)}`);

  // ---------------- C) 真实 Studio 5190 ----------------
  try {
    const real = await get('http://127.0.0.1:5190/api/health');
    const j = real.json;
    check('真实 Studio 5190 /api/health：匿名 200、role=studio、mode=single-writer、无凭据字段',
      real.status === 200 && j && j.ok === true && j.role === 'studio' && j.mode === 'single-writer' && typeof j.instance === 'string' && typeof j.pid === 'number' && j.tbUrl
      && !JSON.stringify(j).match(/password|secret|token/i),
      JSON.stringify(j));
  } catch (e) {
    check('真实 Studio 5190 /api/health（未运行则 SKIP）', true, `SKIP: ${e.message}`);
  }
} catch (e) {
  check('运行时验证未抛出异常', false, e.stack || e.message);
} finally {
  for (const c of children) { try { c.kill(); } catch { /* ignore */ } }
  if (dummyStudio) { try { dummyStudio.close(); dummyStudio.closeAllConnections?.(); } catch { /* ignore */ } }
  await sleep(150);
}

if (stderrLogs.length) console.log('--- 子进程 stderr ---\n' + stderrLogs.slice(0, 10).join('\n'));

const failed = results.filter((r) => !r.ok);
console.log(`\n结果：${results.length - failed.length}/${results.length} 通过，失败 ${failed.length}`);
process.exit(failed.length ? 1 : 0);
