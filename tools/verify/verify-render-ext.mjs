// 视觉轨 ③ 渲染扩展 E2E：
//   - 纯函数：resolveRenderQuality（auto 设备自适应）/ normalizeRenderQuality / shadowMapSize（medium）/ shadowCascadeCount
//   - Runtime：scene.json environment.renderQuality=medium + shadows.cascades=4（CascadedShadowGenerator）+ cascadeLambda + pointEnabled（点光 cube 阴影）+ ibl.source=file（textures/ibl/demo.hdr → HDRCubeTexture）
//   - setQuality(high) / setQuality(auto) 往返；URL ?renderQuality=low 优先于场景字段
//   - Studio：读取场景 renderQuality、面板新控件（auto/medium、持久化复选框、IBL source/url、级联/点光阴影）与预览渲染态
// 运行：node tools/verify/verify-render-ext.mjs
// 前置：Studio 5190、Viewer 5180 已启动；render-ext-demo.scene.json 已存在（viewer/public/scenes 与 dist）。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setupStudioAuth, setCdpCookie } from './lib/studio-auth.mjs';
import {
  normalizeRenderQuality,
  resolveRenderQuality,
  shadowCascadeCount,
  shadowMapSize,
} from '../../viewer/src/runtime/lighting.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOGS = path.join(ROOT, 'logs');
const PROFILE = path.join(LOGS, 'chrome-renderext');
const PORT = 9237;
const SCENE_FILE = 'render-ext-demo.scene.json';
const STUDIO = `http://127.0.0.1:5190/?scene=${SCENE_FILE}`;
const VIEWER = `http://127.0.0.1:5180/?demo=1&scene=/scenes/${SCENE_FILE}`;
const VIEWER_LOW = `http://127.0.0.1:5180/?demo=1&renderQuality=low&scene=/scenes/${SCENE_FILE}`;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const results = [];
let failures = 0;
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  · ' + detail : ''}`);
}

// ================= 1) 纯函数（Node 内直接单测） =================
const capsHigh = { cores: 16, memory: 16, gpu: 'NVIDIA GeForce RTX 4070', dpr: 1, mobile: false };
const capsMid = { cores: 4, memory: 4, gpu: 'Intel(R) UHD Graphics 620', dpr: 1, mobile: false };
const capsLow = { cores: 2, memory: 2, gpu: '', dpr: 2, mobile: false };
const capsSoft = { cores: 8, memory: 8, gpu: 'Google SwiftShader', dpr: 1, mobile: false };
check('resolveRenderQuality 纯函数', true);
check('auto + 高端独显（RTX/16 核/16G）→ high', resolveRenderQuality('auto', capsHigh) === 'high', resolveRenderQuality('auto', capsHigh));
check('auto + 中端集显（4 核/4G/GTG）→ medium', resolveRenderQuality('auto', capsMid) === 'medium', resolveRenderQuality('auto', capsMid));
check('auto + 低端（2 核/2G/DPR 2）→ low', resolveRenderQuality('auto', capsLow) === 'low', resolveRenderQuality('auto', capsLow));
check('auto + 软件渲染（SwiftShader）→ low', resolveRenderQuality('auto', capsSoft) === 'low', resolveRenderQuality('auto', capsSoft));
check('显式 medium 不被设备覆盖', resolveRenderQuality('medium', capsSoft) === 'medium');
check('normalizeRenderQuality：AUTO→auto / bogus→fallback high', normalizeRenderQuality('AUTO', 'high') === 'auto' && normalizeRenderQuality('bogus', 'high') === 'high');
check('shadowMapSize：medium=75%（2048→1536）/ low=50%（1024）/ high=2048',
  shadowMapSize({ mapSize: 2048 }, 'medium') === 1536 && shadowMapSize({ mapSize: 2048 }, 'low') === 1024 && shadowMapSize({ mapSize: 2048 }, 'high') === 2048,
  JSON.stringify([shadowMapSize({ mapSize: 2048 }, 'medium'), shadowMapSize({ mapSize: 2048 }, 'low'), shadowMapSize({ mapSize: 2048 }, 'high')]));
check('shadowCascadeCount：4→4 / 1→0 / 9→4 / 缺省→0',
  shadowCascadeCount({ cascades: 4 }) === 4 && shadowCascadeCount({ cascades: 1 }) === 0 && shadowCascadeCount({ cascades: 9 }) === 4 && shadowCascadeCount({}) === 0);

// ================= 2) 浏览器（CDP） =================
fs.mkdirSync(LOGS, { recursive: true });
const AUTH = await setupStudioAuth();
fs.rmSync(PROFILE, { recursive: true, force: true });

const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${PROFILE}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  '--hide-scrollbars',
  '--window-size=1600,1000',
  'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitJson(url, tries = 60) {
  for (let i = 0; i < tries; i += 1) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch { /* 等待 Chrome 启动 */ }
    await sleep(250);
  }
  throw new Error('Chrome DevTools 未就绪: ' + url);
}

const pageErrors = [];

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params?.exceptionDetails;
        pageErrors.push('exception: ' + (d?.exception?.description || d?.text || 'unknown'));
        return;
      }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        if (!/favicon/i.test(text)) pageErrors.push('console.error: ' + text);
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = (this.id += 1);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error('CDP 超时: ' + method));
        }
      }, 30000);
    });
  }
}

async function evalExpr(cdp, expr) {
  const res = await cdp.send('Runtime.evaluate', {
    expression: expr,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  });
  if (res.exceptionDetails) {
    throw new Error('页面脚本异常: ' + (res.exceptionDetails.exception?.description || res.exceptionDetails.text));
  }
  return res.result?.value;
}

async function waitFor(cdp, expr, timeoutMs = 40000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      if (await evalExpr(cdp, expr)) return true;
    } catch { /* 页面导航中 */ }
    await sleep(250);
  }
  return false;
}

async function screenshot(cdp, name) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  const file = path.join(LOGS, name);
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
  console.log('SHOT  ' + file);
  return file;
}

const SNAP_EXPR = `(() => {
  const R = window.__DT_RUNTIME__; const s = R.scene; const b = document.body;
  const sg = s.metadata && s.metadata.shadowGenerator;
  const psg = s.metadata && s.metadata.pointShadowGenerator;
  const tex = s.environmentTexture || null;
  const parse = (v) => { try { return JSON.parse(v); } catch { return v; } };
  const size = (g) => { try { const m = g.getShadowMap().getSize(); return [m.width, m.height]; } catch { return null; } };
  return JSON.parse(JSON.stringify({
    ds: {
      rq: b.dataset.renderQuality || null,
      rqReq: b.dataset.renderQualityRequested || null,
      shadows: parse(b.dataset.shadows),
      pointShadows: parse(b.dataset.pointShadows),
      ibl: parse(b.dataset.ibl),
      renderDevice: parse(b.dataset.renderDevice || 'null'),
    },
    state: R.aux && R.aux.render ? R.aux.render.state() : null,
    shadow: sg ? {
      cls: sg.getClassName ? sg.getClassName() : '',
      numCascades: sg.numCascades ?? null,
      lambda: sg.lambda ?? null,
      size: size(sg),
      list: (sg.getShadowMap().renderList || []).length,
      lightName: sg.getLight().name,
    } : null,
    pointShadow: psg ? {
      cls: psg.getClassName ? psg.getClassName() : '',
      size: size(psg),
      list: (psg.getShadowMap().renderList || []).length,
      lightName: psg.getLight().name,
    } : null,
    envTex: tex ? { cls: tex.getClassName(), name: tex.name, ready: tex.isReady ? tex.isReady() : null, size: tex.getSize ? tex.getSize() : null } : null,
    envIntensity: s.environmentIntensity,
  }));
})()`;

(async () => {
  let cdp = null;
  try {
    const list = await waitJson(`http://127.0.0.1:${PORT}/json/list`);
    const page = list.find((t) => t.type === 'page');
    if (!page) throw new Error('没有可用的页面 target');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    cdp = new CDP(ws);
    await cdp.send('Page.enable');
    await setCdpCookie(cdp, AUTH.sid);
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });

    // ================= Runtime：medium + CSM + 点光阴影 + HDRI 文件 =================
    await cdp.send('Page.navigate', { url: VIEWER });
    check('Runtime 加载 render-ext-demo', await waitFor(cdp, "!!window.__DT_RUNTIME__ && window.__DT_RUNTIME__?.scene?.isReady?.() === true"), VIEWER);
    await waitFor(cdp, "(() => { try { const i = JSON.parse(document.body.dataset.ibl); return i && i.ready === true; } catch { return false; } })()", 20000);
    await sleep(600);
    let snap = await evalExpr(cdp, SNAP_EXPR);
    check('scene.json renderQuality=medium 生效（resolved=medium / requested=medium）',
      snap.ds.rq === 'medium' && snap.ds.rqReq === 'medium' && snap.state?.quality === 'medium' && snap.state?.requestedQuality === 'medium',
      JSON.stringify({ rq: snap.ds.rq, req: snap.ds.rqReq, q: snap.state?.quality }));
    check('级联阴影：CascadedShadowGenerator / numCascades=4 / lambda=0.6 / 贴图 1536（medium=75%）',
      snap.shadow?.cls === 'CascadedShadowGenerator' && snap.shadow?.numCascades === 4 && Math.abs((snap.shadow?.lambda ?? 0) - 0.6) < 1e-6
      && snap.shadow?.size?.[0] === 1536 && snap.shadow?.list > 0,
      JSON.stringify(snap.shadow));
    check('dataset.shadows 发布 className / cascades / cascadeLambda / mapSize 1536 / point=true',
      snap.ds.shadows?.className === 'CascadedShadowGenerator' && snap.ds.shadows?.cascades === 4 && snap.ds.shadows?.point === true
      && snap.ds.shadows?.mapSize === 1536 && Math.abs((snap.ds.shadows?.cascadeLambda ?? 0) - 0.6) < 1e-6,
      JSON.stringify(snap.ds.shadows).slice(0, 300));
    check('点光阴影：ShadowGenerator(accent) / 贴图 1536 / 投影列表非空 / dataset.pointShadows',
      snap.pointShadow?.cls === 'ShadowGenerator' && snap.pointShadow?.lightName === 'accent' && snap.pointShadow?.size?.[0] === 1536
      && snap.pointShadow?.list > 0 && snap.ds.pointShadows?.point === true && snap.ds.pointShadows?.mapSize === 1536,
      JSON.stringify(snap.pointShadow));
    check('HDRI 文件 IBL：source=file / format=hdr / HDRCubeTexture 就绪 / 无错误',
      snap.ds.ibl?.source === 'file' && snap.ds.ibl?.format === 'hdr' && snap.ds.ibl?.textureClass === 'HDRCubeTexture'
      && snap.ds.ibl?.ready === true && !snap.ds.ibl?.error && snap.envTex?.cls === 'HDRCubeTexture' && snap.ds.ibl?.url === 'textures/ibl/demo.hdr',
      JSON.stringify(snap.ds.ibl));
    check('环境强度保持 1.1', Math.abs((snap.envIntensity ?? 0) - 1.1) < 1e-6, String(snap.envIntensity));
    await screenshot(cdp, 'p4m3-render-ext-medium-csm-hdr.png');

    // setQuality(high)：贴图恢复 2048、仍保持 CSM 4 级
    await evalExpr(cdp, `(() => { window.__DT_RUNTIME__.aux.render.setQuality('high'); return true; })()`);
    await waitFor(cdp, "(() => { try { const R = window.__DT_RUNTIME__; const i = R.scene.metadata.render.ibl; return document.body.dataset.renderQuality === 'high' && i && i.ready === true; } catch { return false; } })()", 15000);
    await sleep(300);
    const hi = await evalExpr(cdp, `(() => { const R = window.__DT_RUNTIME__; const st = R.aux.render.state(); const sg = R.scene.metadata.shadowGenerator; const size = sg.getShadowMap().getSize().width; return JSON.parse(JSON.stringify({ q: st.quality, req: st.requestedQuality, rq: document.body.dataset.renderQuality, rqReq: document.body.dataset.renderQualityRequested, cls: sg.getClassName(), cascades: sg.numCascades, mapW: size, iblSize: R.scene.metadata.render.ibl.size, iblReady: R.scene.metadata.render.ibl.ready })); })()`);
    check('setQuality(high)：贴图 2048 / 保持 CSM 4 级 / HDRI 就绪 / requested=high',
      hi.q === 'high' && hi.req === 'high' && hi.rq === 'high' && hi.rqReq === 'high' && hi.cls === 'CascadedShadowGenerator'
      && hi.cascades === 4 && hi.mapW === 2048 && hi.iblReady === true,
      JSON.stringify(hi));

    // setQuality(auto)：设备自适应 → dataset.renderQualityRequested=auto + renderDevice 已发布
    const au = await evalExpr(cdp, `(() => { const R = window.__DT_RUNTIME__; const st = R.aux.render.setQuality('auto'); const b = document.body; return JSON.parse(JSON.stringify({ q: st.quality, req: st.requestedQuality, rq: b.dataset.renderQuality, rqReq: b.dataset.renderQualityRequested, dev: b.dataset.renderDevice || null, stateReq: R.aux.render.state().requestedQuality })); })()`);
    check('setQuality(auto)：按设备自适应（low/medium/high）/ requested=auto / 发布 renderDevice 能力',
      ['low', 'medium', 'high'].includes(au.q) && au.req === 'auto' && au.rq === au.q && au.rqReq === 'auto' && typeof au.dev === 'string' && au.dev.startsWith('{') && au.stateReq === 'auto',
      JSON.stringify(au));

    // ================= URL ?renderQuality=low 优先于场景 medium =================
    await cdp.send('Page.navigate', { url: VIEWER_LOW });
    check('Runtime 低档 URL 加载', await waitFor(cdp, "!!window.__DT_RUNTIME__ && window.__DT_RUNTIME__?.scene?.isReady?.() === true"), VIEWER_LOW);
    await waitFor(cdp, "(() => { try { const i = JSON.parse(document.body.dataset.ibl); return i && i.ready === true; } catch { return false; } })()", 20000);
    await sleep(600);
    snap = await evalExpr(cdp, SNAP_EXPR);
    check('?renderQuality=low 覆盖场景 medium：resolved=low / requested=low / 阴影 1024 / CSM 保留 / HDRI 面尺寸 64',
      snap.ds.rq === 'low' && snap.ds.rqReq === 'low' && snap.shadow?.size?.[0] === 1024 && snap.shadow?.cls === 'CascadedShadowGenerator'
      && snap.ds.ibl?.size === 64 && snap.ds.ibl?.format === 'hdr' && snap.ds.ibl?.ready === true,
      JSON.stringify({ rq: snap.ds.rq, req: snap.ds.rqReq, shadow: snap.shadow?.size, iblSize: snap.ds.ibl?.size }));
    await screenshot(cdp, 'p4m3-render-ext-url-low.png');

    // ================= Studio：读取场景档位 + 面板新控件 + 预览渲染态 =================
    await cdp.send('Page.navigate', { url: STUDIO });
    check('Studio 加载 render-ext-demo', await waitFor(cdp, "document.body.dataset.studioReady==='1'"), STUDIO);
    await waitFor(cdp, "(() => { try { const r = JSON.parse(document.body.dataset.renderState || 'null'); return !!(r && r.ibl && r.ibl.enabled); } catch { return false; } })()", 20000);
    // 右侧面板切到「环境/相机」页签后新控件才挂载
    await evalExpr(cdp, `(() => {
      const scope = document.querySelector('.right-panel nav.tabs') || document;
      const b = Array.from(scope.querySelectorAll('button')).find((x) => x.textContent.trim() === '环境/相机');
      if (b) b.click();
      return !!b;
    })()`);
    await sleep(900);
    const st = await evalExpr(cdp, `(() => {
      const S = window.__DT_STUDIO__; const b = document.body;
      const rs = JSON.parse(b.dataset.renderState || 'null');
      const sel = document.querySelector('[data-testid="render-quality"]');
      const persist = document.querySelector('[data-testid="render-quality-persist"]');
      const iblUrl = document.querySelector('[data-testid="ibl-url"]');
      const casc = document.querySelector('[data-testid="shadows-cascades"]');
      const q = (id) => !!document.querySelector('[data-testid="' + id + '"]');
      return JSON.parse(JSON.stringify({
        rq: b.dataset.renderQuality || null, rqReq: b.dataset.renderQualityRequested || null,
        selVal: sel ? sel.value : null, selOpts: sel ? [...sel.options].map((o) => o.value) : [],
        persistChecked: persist ? persist.checked : null,
        iblUrlVal: iblUrl ? iblUrl.value : null,
        cascVal: casc ? casc.value : null,
        hasIblSource: q('ibl-source'), hasIblUrl: q('ibl-url'), hasCascades: q('shadows-cascades'), hasCascadeLambda: q('shadows-cascade-lambda'), hasPoint: q('shadows-point'),
        rsQuality: rs ? rs.quality : null,
        shadowCls: rs && rs.shadows ? rs.shadows.className : null,
        cascades: rs && rs.shadows ? rs.shadows.cascades : null,
        pointFlag: rs && rs.shadows ? rs.shadows.point : null,
        pointShadowsCls: rs && rs.pointShadows ? rs.pointShadows.className : null,
        iblSource: rs && rs.ibl ? rs.ibl.source : null,
        iblFormat: rs && rs.ibl ? rs.ibl.format : null,
        iblCls: rs && rs.ibl ? rs.ibl.textureClass : null,
        sceneEnvRq: S && S.state && S.state.scene && S.state.scene.environment ? S.state.scene.environment.renderQuality : null,
        persistState: S && S.state ? S.state.renderQualityPersist : null,
      }));
    })()`);
    check('Studio 读取 environment.renderQuality=medium（dataset / 下拉框 / 持久化状态）',
      st.rq === 'medium' && st.rqReq === 'medium' && st.selVal === 'medium' && st.rsQuality === 'medium'
      && st.selOpts.includes('auto') && st.selOpts.includes('medium') && st.selOpts.includes('low') && st.selOpts.includes('high')
      && st.persistChecked === true && st.sceneEnvRq === 'medium' && st.persistState === true,
      JSON.stringify({ rq: st.rq, sel: st.selVal, opts: st.selOpts, persist: st.persistChecked }));
    check('Studio 面板新控件齐全（IBL source/url、级联/级联 lambda、点光阴影、持久化复选框）',
      st.hasIblSource && st.hasIblUrl && st.iblUrlVal === 'textures/ibl/demo.hdr' && st.hasCascades && st.cascVal === '4'
      && st.hasCascadeLambda && st.hasPoint,
      JSON.stringify({ iblUrl: st.iblUrlVal, casc: st.cascVal }));
    check('Studio 预览渲染态：CSM 4 级 + 点光阴影 + HDRI 文件 IBL',
      st.shadowCls === 'CascadedShadowGenerator' && st.cascades === 4 && st.pointFlag === true
      && st.pointShadowsCls === 'ShadowGenerator' && st.iblSource === 'file' && st.iblFormat === 'hdr' && st.iblCls === 'HDRCubeTexture',
      JSON.stringify({ shadowCls: st.shadowCls, cascades: st.cascades, point: st.pointShadowsCls, ibl: st.iblFormat }));
    await screenshot(cdp, 'p4m3-render-ext-studio.png');

    check('全程无页面异常 / console.error', pageErrors.length === 0, JSON.stringify(pageErrors.slice(0, 6)).slice(0, 500));
  } catch (err) {
    failures += 1;
    console.error('FATAL', err);
    try {
      if (cdp) await screenshot(cdp, 'p4m3-render-ext-fatal.png');
    } catch { /* ignore */ }
  } finally {
    try { chrome.kill(); } catch { /* 已退出 */ }
    await sleep(600);
    fs.rmSync(PROFILE, { recursive: true, force: true });
  }

  console.log(`\n结果：${results.length - failures}/${results.length} 通过，失败 ${failures}`);
  console.log('截图目录：' + LOGS);
  fs.writeFileSync(path.join(LOGS, 'verify-render-ext-summary.txt'),
    results.map((r) => `${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  · ' + r.detail : ''}`).join('\n')
    + `\n\n结果：${results.length - failures}/${results.length} 通过，失败 ${failures}\n`);
  process.exit(failures ? 1 : 0);
})();
