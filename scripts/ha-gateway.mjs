// HA 网关（零依赖 Node 反向代理）：Viewer 无状态静态副本池（轮询 + 主/被动健康检查 + 故障转移）+ 单写 Studio API 上游
// 默认监听 127.0.0.1:8088（不改变现有 8080 / 1883 / 5180 / 5190 端口）。
// 环境变量：
//   GW_HOST / GW_PORT                    监听地址与端口（默认 127.0.0.1:8088）
//   GW_VIEWER_UPSTREAMS                  逗号分隔的 Viewer 副本地址（默认 http://127.0.0.1:5180）
//   GW_STUDIO_UPSTREAM                   单写 Studio API 上游（默认 http://127.0.0.1:5190）
//   GW_API_PREFIXES                     走 Studio 的路径前缀（逗号分隔，默认 /api/）
//   GW_HEALTH_PATH                       上游健康检查路径（Viewer 用 /healthz，Studio 用 /api/health；留空则各用默认）
//   GW_HEALTH_INTERVAL_MS / GW_HEALTH_TIMEOUT_MS / GW_FAIL_THRESHOLD / GW_RECOVER_OK
//   GW_UPSTREAM_TIMEOUT_MS / GW_VIEWER_TIMEOUT_MS
//   GW_INSTANCE_ID
// 用法：node scripts/ha-gateway.mjs [--check]   （--check 只校验配置并打印 JSON 后退出）
import http from 'node:http';
import crypto from 'node:crypto';

function parseList(v) {
  return String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
}
function parseUrl(v) {
  const u = new URL(v);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`仅支持 http/https 上游: ${v}`);
  if (!u.hostname) throw new Error(`上游缺少主机名: ${v}`);
  return u;
}
function intEnv(name, def, min = 0) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return def;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min) throw new Error(`${name} 必须是不小于 ${min} 的数字: ${raw}`);
  return Math.floor(n);
}

export function loadConfig() {
  const host = process.env.GW_HOST || '127.0.0.1';
  const port = intEnv('GW_PORT', 8088, 1);
  const viewerRaw = parseList(process.env.GW_VIEWER_UPSTREAMS || 'http://127.0.0.1:5180');
  if (!viewerRaw.length) throw new Error('GW_VIEWER_UPSTREAMS 不能为空');
  const viewer = viewerRaw.map((s) => parseUrl(s).origin);
  const studioRaw = process.env.GW_STUDIO_UPSTREAM || 'http://127.0.0.1:5190';
  const studio = parseUrl(studioRaw).origin;
  const apiPrefixes = parseList(process.env.GW_API_PREFIXES || '/api/').map((p) => (p.endsWith('/') ? p : `${p}/`));
  const cfg = {
    role: 'ha-gateway',
    instance: process.env.GW_INSTANCE_ID || 'ha-gateway-1',
    host,
    port,
    viewer,
    studio,
    apiPrefixes,
    healthPath: process.env.GW_HEALTH_PATH || '',
    healthIntervalMs: intEnv('GW_HEALTH_INTERVAL_MS', 5000, 100),
    healthTimeoutMs: intEnv('GW_HEALTH_TIMEOUT_MS', 1500, 100),
    failThreshold: intEnv('GW_FAIL_THRESHOLD', 2, 1),
    recoverOk: intEnv('GW_RECOVER_OK', 1, 1),
    upstreamTimeoutMs: intEnv('GW_UPSTREAM_TIMEOUT_MS', 30000, 500),
    viewerTimeoutMs: intEnv('GW_VIEWER_TIMEOUT_MS', 10000, 500),
    strategy: 'round-robin',
    studioMode: 'single-writer',
  };
  return cfg;
}

const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);

function isApiPath(pathname, prefixes) {
  return prefixes.some((p) => pathname.startsWith(p));
}

function healthUrlFor(origin, kind, cfg) {
  const p = cfg.healthPath || (kind === 'studio' ? '/api/health' : '/healthz');
  return new URL(p, origin);
}

function probe(origin, kind, cfg) {
  return new Promise((resolve) => {
    const started = Date.now();
    let settled = false;
    const done = (result) => { if (!settled) { settled = true; resolve(result); } };
    try {
      const u = healthUrlFor(origin, kind, cfg);
      const req = http.request({
        hostname: u.hostname, port: u.port || 80, path: u.pathname + u.search, method: 'GET', timeout: cfg.healthTimeoutMs,
        headers: { Host: u.host, 'User-Agent': `${cfg.instance}-health`, Connection: 'close' },
      }, (res) => {
        res.resume();
        res.on('end', () => done({ ok: res.statusCode >= 200 && res.statusCode < 400, status: res.statusCode, latencyMs: Date.now() - started }));
      });
      req.on('timeout', () => { req.destroy(new Error('timeout')); });
      req.on('error', (e) => done({ ok: false, status: 0, error: e.code || e.message, latencyMs: Date.now() - started }));
      req.end();
    } catch (e) {
      done({ ok: false, status: 0, error: e.message, latencyMs: Date.now() - started });
    }
  });
}

function sendJson(res, status, obj, extraHeaders) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...(extraHeaders || {}),
  });
  res.end(body);
}

async function main() {
  const cfg = loadConfig();
  if (process.argv.includes('--check')) {
    console.log(JSON.stringify(cfg, null, 2));
    return;
  }

  const startedAt = Date.now();
  const state = {
    viewer: cfg.viewer.map((origin, i) => ({
      id: `viewer-${i + 1}`, origin, healthy: true, okCount: 0, failCount: 0,
      lastStatus: 0, lastError: '', lastLatencyMs: 0, lastCheckAt: 0, requests: 0, errors: 0,
    })),
    studio: {
      id: 'studio', origin: cfg.studio, healthy: true, okCount: 0, failCount: 0,
      lastStatus: 0, lastError: '', lastLatencyMs: 0, lastCheckAt: 0, requests: 0, errors: 0,
    },
  };
  let rr = 0;

  function applyProbe(entry, kind, result) {
    entry.lastStatus = result.status;
    entry.lastLatencyMs = result.latencyMs;
    entry.lastCheckAt = Date.now();
    if (result.ok) {
      entry.okCount += 1;
      entry.failCount = 0;
      entry.lastError = '';
      if (entry.okCount >= cfg.recoverOk) entry.healthy = true;
    } else {
      entry.failCount += 1;
      entry.okCount = 0;
      entry.lastError = result.error || `HTTP ${result.status}`;
      if (entry.failCount >= cfg.failThreshold) entry.healthy = false;
    }
  }
  function markFailure(entry, kind, err) {
    entry.errors += 1;
    entry.lastError = err || 'upstream error';
    entry.failCount += 1;
    entry.okCount = 0;
    if (entry.failCount >= cfg.failThreshold) entry.healthy = false;
    void kind;
  }
  function markSuccess(entry) {
    entry.requests += 1;
    entry.okCount += 1;
    entry.failCount = 0;
    entry.lastError = '';
    if (entry.okCount >= cfg.recoverOk) entry.healthy = true;
  }

  async function runProbes() {
    const jobs = [];
    for (const e of state.viewer) {
      jobs.push(probe(e.origin, 'viewer', cfg).then((r) => {
        // 主动探测成功后，若此前因被动失败被标记 down，需连续成功 recoverOk 次才恢复
        if (r.ok) { e.okCount += 1; e.lastStatus = r.status; e.lastLatencyMs = r.latencyMs; e.lastCheckAt = Date.now(); if (e.okCount >= cfg.recoverOk) { e.healthy = true; e.failCount = 0; e.lastError = ''; } }
        else { e.failCount += 1; e.okCount = 0; e.lastStatus = r.status; e.lastError = r.error || `HTTP ${r.status}`; e.lastCheckAt = Date.now(); if (e.failCount >= cfg.failThreshold) e.healthy = false; }
      }));
    }
    jobs.push(probe(state.studio.origin, 'studio', cfg).then((r) => applyProbe(state.studio, 'studio', r)));
    await Promise.all(jobs);
  }
  const timer = setInterval(() => { runProbes().catch(() => {}); }, cfg.healthIntervalMs);
  timer.unref?.();

  function pickViewer() {
    const n = state.viewer.length;
    const healthy = state.viewer.filter((e) => e.healthy);
    if (healthy.length) {
      const pick = healthy[rr % healthy.length];
      rr += 1;
      return { primary: pick, fallbacks: healthy.filter((e) => e !== pick).concat([]) };
    }
    // 全部被标记 down：按轮询顺序全量尝试（fail-open，避免假死判定导致完全不可用）
    const ordered = [];
    for (let i = 0; i < n; i += 1) ordered.push(state.viewer[(rr + i) % n]);
    rr += 1;
    return { primary: ordered[0], fallbacks: ordered.slice(1) };
  }

  function proxyTo(req, res, entry, kind, timeoutMs, requestId) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (ok) => { if (!settled) { settled = true; resolve(ok); } };
      const headers = {};
      for (const [k, v] of Object.entries(req.headers)) {
        if (HOP_BY_HOP.has(k.toLowerCase())) continue;
        headers[k] = v;
      }
      const remote = req.socket.remoteAddress || '';
      headers['x-forwarded-for'] = req.headers['x-forwarded-for'] ? `${req.headers['x-forwarded-for']}, ${remote}` : remote;
      headers['x-forwarded-proto'] = req.headers['x-forwarded-proto'] || 'http';
      headers['x-forwarded-host'] = req.headers['x-forwarded-host'] || req.headers.host || '';
      headers['x-request-id'] = requestId;
      headers['x-dt-gateway'] = cfg.instance;
      headers.connection = 'close';
      const target = new URL(req.url || '/', entry.origin);
      const up = http.request({
        hostname: target.hostname, port: target.port || 80, path: target.pathname + target.search,
        method: req.method, headers, timeout: timeoutMs,
      }, (upRes) => {
        const outHeaders = {};
        for (const [k, v] of Object.entries(upRes.headers)) {
          if (HOP_BY_HOP.has(k.toLowerCase())) continue;
          outHeaders[k] = v;
        }
        outHeaders['x-dt-upstream'] = entry.origin;
        outHeaders['x-dt-gateway'] = cfg.instance;
        if (!outHeaders['x-dt-instance']) outHeaders['x-dt-instance'] = entry.id;
        outHeaders['x-request-id'] = requestId;
        res.writeHead(upRes.statusCode || 502, outHeaders);
        upRes.pipe(res);
        upRes.on('end', () => { markSuccess(entry); finish(true); });
        upRes.on('error', () => { finish(true); res.destroy(); });
      });
      up.on('timeout', () => { up.destroy(new Error('upstream timeout')); });
      up.on('error', (e) => {
        if (!res.headersSent) {
          markFailure(entry, kind, e.code || e.message);
          finish(false);
        } else {
          finish(true);
          res.destroy();
        }
      });
      req.on('aborted', () => { up.destroy(); finish(true); });
      if (req.method === 'GET' || req.method === 'HEAD') {
        up.end();
      } else {
        req.pipe(up);
      }
    });
  }

  const server = http.createServer(async (req, res) => {
    const requestId = crypto.randomUUID();
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      // 网关自身健康检查（匿名、只读、不含凭据）
      if (url.pathname === '/healthz' && (req.method === 'GET' || req.method === 'HEAD')) {
        const viewerUp = state.viewer.filter((e) => e.healthy).length;
        const healthy = state.studio.healthy && viewerUp > 0;
        const degraded = !healthy && (state.studio.healthy || viewerUp > 0);
        const status = healthy ? 'ok' : degraded ? 'degraded' : 'down';
        const body = {
          ok: healthy, status, role: 'ha-gateway', instance: cfg.instance, pid: process.pid,
          uptimeSec: Math.round((Date.now() - startedAt) / 1000),
          strategy: cfg.strategy, studioMode: cfg.studioMode, apiPrefixes: cfg.apiPrefixes,
          studio: { upstream: state.studio.origin, healthy: state.studio.healthy, failCount: state.studio.failCount, lastStatus: state.studio.lastStatus, lastError: state.studio.lastError, lastLatencyMs: state.studio.lastLatencyMs, lastCheckAt: state.studio.lastCheckAt },
          viewer: {
            up: viewerUp, total: state.viewer.length,
            replicas: state.viewer.map((e) => ({ id: e.id, upstream: e.origin, healthy: e.healthy, failCount: e.failCount, lastStatus: e.lastStatus, lastError: e.lastError, lastLatencyMs: e.lastLatencyMs, lastCheckAt: e.lastCheckAt, requests: e.requests, errors: e.errors })),
          },
          health: { path: cfg.healthPath || '(default /healthz | /api/health)', intervalMs: cfg.healthIntervalMs, timeoutMs: cfg.healthTimeoutMs, failThreshold: cfg.failThreshold, recoverOk: cfg.recoverOk },
        };
        res.writeHead(viewerUp > 0 ? 200 : 503, {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff', 'X-DT-Gateway': cfg.instance, 'X-Request-Id': requestId,
        });
        res.end(req.method === 'HEAD' ? undefined : JSON.stringify(body));
        return;
      }

      if (isApiPath(url.pathname, cfg.apiPrefixes)) {
        const ok = await proxyTo(req, res, state.studio, 'studio', cfg.upstreamTimeoutMs, requestId);
        if (!ok && !res.headersSent) {
          sendJson(res, 502, { ok: false, code: 'UPSTREAM_UNAVAILABLE', error: 'Studio API 上游不可用（单写实例）', upstream: state.studio.origin, requestId }, { 'X-DT-Gateway': cfg.instance, 'X-Request-Id': requestId });
        }
        return;
      }

      const { primary, fallbacks } = pickViewer();
      const chain = [primary, ...fallbacks];
      for (let i = 0; i < chain.length; i += 1) {
        const ok = await proxyTo(req, res, chain[i], 'viewer', cfg.viewerTimeoutMs, requestId);
        if (ok) return;
        // 仅在尚未写出任何响应字节时故障转移到下一个副本（对 GET/HEAD 及未读 body 的请求安全）
        if (res.headersSent || req.readableEnded) break;
      }
      if (!res.headersSent) {
        sendJson(res, 502, { ok: false, code: 'UPSTREAM_UNAVAILABLE', error: 'Viewer 副本均不可用', requestId }, { 'X-DT-Gateway': cfg.instance, 'X-Request-Id': requestId });
      }
    } catch (e) {
      if (!res.headersSent) sendJson(res, 500, { ok: false, code: 'GATEWAY_ERROR', error: e.message, requestId });
    }
  });
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;
  server.requestTimeout = 0;

  function shutdown(sig) {
    console.log(`[ha-gateway] 收到 ${sig}，停止接收新连接…`);
    clearInterval(timer);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  }
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  server.listen(cfg.port, cfg.host, () => {
    console.log(`[ha-gateway] ${cfg.instance} 已就绪: http://${cfg.host}:${cfg.port}`);
    console.log(`[ha-gateway] studio(单写) = ${cfg.studio}  viewer(轮询池, ${cfg.viewer.length} 副本) = ${cfg.viewer.join(', ')}`);
    runProbes().catch(() => {});
  });
}

const isEntry = process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('scripts/ha-gateway.mjs');
if (isEntry) {
  main().catch((e) => { console.error('[ha-gateway] 启动失败:', e.message); process.exit(2); });
}
