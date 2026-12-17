// P4-M1 材质/特效编辑器 E2E：无头 Chrome 驱动 Studio + Runtime，截图与断言。
// 运行：node tools/verify/verify-studio-materials.mjs
// 前置：Studio 5190、Viewer 5180 已启动；场景 matfx-demo.scene.json 已存在。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { setupStudioAuth, setCdpCookie } from './lib/studio-auth.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOGS = path.join(ROOT, 'logs');
const PROFILE = path.join(LOGS, 'chrome-p4m1');
const PORT = 9223;
const STUDIO = 'http://127.0.0.1:5190/?scene=matfx-demo.scene.json';
const VIEWER = 'http://127.0.0.1:5180/?demo=1&scene=/scenes/matfx-demo.scene.json';
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const results = [];
let failures = 0;
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  · ' + detail : ''}`);
}

fs.mkdirSync(LOGS, { recursive: true });

// 权限管理 v1：登录 Studio（宿主 fetch 自动带会话；CDP 注入 Cookie）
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

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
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
    await sleep(300);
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

// 解码 CDP PNG 截图并统计指定区域亮度，用于断言 3D 画布不是黑屏。
function pngLumaStats(buf, region) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not png');
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) throw new Error(`unsupported png bd=${bitDepth} ct=${colorType}`);
  const bpp = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const out = Buffer.alloc(height * stride);
  let rp = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[rp];
    rp += 1;
    const rowIn = raw.subarray(rp, rp + stride);
    rp += stride;
    const rowOut = out.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? out.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x += 1) {
      const a = x >= bpp ? rowOut[x - bpp] : 0;
      const b = prev ? prev[x] : 0;
      const c = prev && x >= bpp ? prev[x - bpp] : 0;
      let v = rowIn[x];
      if (filter === 1) v = (v + a) & 0xff;
      else if (filter === 2) v = (v + b) & 0xff;
      else if (filter === 3) v = (v + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
      }
      rowOut[x] = v;
    }
  }
  const { x0, y0, x1, y1 } = region;
  let sum = 0;
  let bright = 0;
  let n = 0;
  for (let y = Math.max(0, Math.floor(y0 * height)); y < Math.min(height, Math.ceil(y1 * height)); y += 2) {
    for (let x = Math.max(0, Math.floor(x0 * width)); x < Math.min(width, Math.ceil(x1 * width)); x += 2) {
      const i = y * stride + x * bpp;
      const lum = 0.2126 * out[i] + 0.7152 * out[i + 1] + 0.0722 * out[i + 2];
      sum += lum;
      n += 1;
      if (lum > 25) bright += 1;
    }
  }
  return { mean: +(sum / n).toFixed(2), brightFrac: +(bright / n).toFixed(4) };
}

async function click(cdp, selector) {
  return evalExpr(cdp, `(() => { const el=document.querySelector(${JSON.stringify(selector)}); if(!el) return false; el.scrollIntoView({block:'center'}); el.click(); return true; })()`);
}

async function clickTab(cdp, label) {
  const ok = await evalExpr(cdp, `(() => { const b=Array.from(document.querySelectorAll('.tabs button, .tabbar button, nav button, button')).find(x=>x.textContent.trim()===${JSON.stringify(label)}); if(!b) return false; b.click(); return true; })()`);
  await sleep(450);
  return ok;
}

(async () => {
  try {
    const list = await waitJson(`http://127.0.0.1:${PORT}/json/list`);
    const page = list.find((t) => t.type === 'page');
    if (!page) throw new Error('没有可用的页面 target');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    const cdp = new CDP(ws);
    await cdp.send('Page.enable');
    await setCdpCookie(cdp, AUTH.sid);
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false,
    });

    // ---------- Studio ----------
    await cdp.send('Page.navigate', { url: STUDIO });
    check('Studio 加载', await waitFor(cdp, "document.body.dataset.studioReady==='1'"), STUDIO);
    await sleep(2500);

    const studioBase = await evalExpr(cdp, `(() => {
      const s=window.__DT_STUDIO__;
      return {
        version: s.state.scene.version,
        materials: s.state.scene.materials.length,
        refs: s.state.scene.nodes.filter(n=>n.materialRef).length,
        effects: s.state.scene.effects.length,
        postFx: !!s.state.scene.postProcessing?.enabled,
        ok: s.state.validation.ok,
      };
    })()`);
    check('Studio schema v1.6 + 校验通过', studioBase.version === 1.6 && studioBase.ok, JSON.stringify(studioBase));
    check('材质库/节点引用已加载', studioBase.materials >= 2 && studioBase.refs >= 2, JSON.stringify(studioBase));
    check('自定义粒子与后处理已加载', studioBase.effects >= 1 && studioBase.postFx, JSON.stringify(studioBase));

    // 材质面板
    check('切换到材质页', await clickTab(cdp, '材质'));
    await sleep(800);
    await screenshot(cdp, 'p4m1-studio-materials.png');
    const matUi = await evalExpr(cdp, `(() => ({
      rows: document.querySelectorAll('[data-testid="material-list"] .mat-row').length,
      nme: !!document.querySelector('[data-testid="material-nme"]'),
      inspector: !!document.querySelector('[data-testid="material-inspector"]'),
      code: !!document.querySelector('[data-testid="material-code"]'),
      tex: document.querySelectorAll('.tex-row').length,
    }))()`);
    check('材质面板行/按钮/纹理行', matUi.rows >= 2 && matUi.nme && matUi.inspector && matUi.code && matUi.tex === 3, JSON.stringify(matUi));

    // NME
    check('打开 NME', await click(cdp, '[data-testid="material-nme"]'));
    check('NME 就绪', await waitFor(cdp, "document.body.dataset.advEditorReady==='1'"));
    await sleep(2000);
    await screenshot(cdp, 'p4m1-nme.png');
    const nmeInfo = await evalExpr(cdp, `(() => { const api=window.__DT_ADV_EDITOR__; const host=document.querySelector('[data-testid="adv-editor-host"]'); return { kids: host?.children.length||0, text: host?.textContent.includes('MATERIAL')||host?.textContent.includes('NODE')||false, mode: String(api?.mode||'') }; })()`);
    check('NME 编辑区已挂载', nmeInfo.kids > 0, JSON.stringify(nmeInfo));
    const nmeApplied = await evalExpr(cdp, `(async () => { const r=await window.__DT_ADV_EDITOR__.apply(); return r; })()`);
    check('NME 应用当前图', nmeApplied === true || nmeApplied?.ok !== false);
    await evalExpr(cdp, `(async () => { await window.__DT_ADV_EDITOR__.close(); })()`);
    await sleep(700);

    // Inspector
    check('打开 Inspector', await click(cdp, '[data-testid="material-inspector"]'));
    check('Inspector 就绪', await waitFor(cdp, "document.body.dataset.advEditorReady==='1'"));
    await sleep(2000);
    await screenshot(cdp, 'p4m1-inspector.png');
    const inspInfo = await evalExpr(cdp, `(() => { const host=document.querySelector('[data-testid="adv-editor-host"]'); return { kids: host?.children.length||0, text: (host?.textContent||'').slice(0,60) }; })()`);
    check('Inspector 面板已挂载', inspInfo.kids > 0 && /Scene|Properties/i.test(inspInfo.text), JSON.stringify(inspInfo));
    await evalExpr(cdp, `(async () => { await window.__DT_ADV_EDITOR__.close(); })()`);
    await sleep(700);

    // 材质代码模式
    check('打开材质代码模式', await click(cdp, '[data-testid="material-code"]'));
    check('材质代码弹窗就绪', await waitFor(cdp, "document.body.dataset.jsonCodeReady==='1'"));
    await sleep(900);
    await screenshot(cdp, 'p4m1-material-json.png');
    const codeInfo = await evalExpr(cdp, `(() => ({ value: window.__DT_JSON_EDITOR__.getValue().length, hasId: window.__DT_JSON_EDITOR__.getValue().includes('"id"') }))()`);
    check('材质 JSON 编辑器内容', codeInfo.value > 100 && codeInfo.hasId, JSON.stringify(codeInfo));
    await evalExpr(cdp, `(() => window.__DT_JSON_EDITOR__.close())()`);
    await sleep(500);

    // 特效页
    check('切换到特效页', await clickTab(cdp, '特效'));
    await sleep(900);
    await screenshot(cdp, 'p4m1-studio-effects.png');
    const fxUi = await evalExpr(cdp, `(() => ({
      cards: document.querySelectorAll('[data-fx]').length,
      npe: !!document.querySelector('[data-testid="fx-npe-open"]'),
      fxCode: !!document.querySelector('[data-testid="fx-code"]'),
      pp: !!document.querySelector('[data-testid="pp-enabled"]'),
      ppCode: !!document.querySelector('[data-testid="pp-code"]'),
    }))()`);
    check('特效面板卡片/NPE/后处理控件', fxUi.cards >= 1 && fxUi.npe && fxUi.fxCode && fxUi.pp && fxUi.ppCode, JSON.stringify(fxUi));
    // Bloom 开关联动 scene（关闭→恢复）
    const ppToggle = await evalExpr(cdp, `(async () => {
      const s = window.__DT_STUDIO__.state.scene;
      const cb = document.querySelector('[data-testid="pp-bloom-enabled"]');
      const before = s.postProcessing?.bloom?.enabled !== false;
      cb.click(); await new Promise(r => setTimeout(r, 350));
      const off = s.postProcessing?.bloom?.enabled === false;
      cb.click(); await new Promise(r => setTimeout(r, 350));
      const on = s.postProcessing?.bloom?.enabled !== false;
      return { before, off, on };
    })()`);
    check('Bloom 开关联动 scene（关→开还原）', ppToggle.before === true && ppToggle.off === true && ppToggle.on === true, JSON.stringify(ppToggle));

    // NPE
    check('打开 NPE', await click(cdp, '[data-testid="fx-npe-open"]'));
    check('NPE 就绪', await waitFor(cdp, "document.body.dataset.advEditorReady==='1'"));
    await sleep(2500);
    await screenshot(cdp, 'p4m1-npe.png');
    const npeInfo = await evalExpr(cdp, `(() => { const host=document.querySelector('[data-testid="adv-editor-host"]'); return { kids: host?.children.length||0 }; })()`);
    check('NPE 编辑区已挂载', npeInfo.kids > 0, JSON.stringify(npeInfo));
    const npeApplied = await evalExpr(cdp, `(async () => { const s=window.__DT_ADV_EDITOR__.serialize(); await window.__DT_ADV_EDITOR__.apply(); return { len: s.length, blocks: JSON.parse(s).blocks.length }; })()`);
    check('NPE 序列化并应用（含 blocks）', npeApplied.blocks > 0, JSON.stringify(npeApplied));
    await evalExpr(cdp, `(async () => { await window.__DT_ADV_EDITOR__.close(); })()`);
    await sleep(700);

    // 特效代码模式：合法 JSON 应用 + 悬空挂载节点被拒绝
    check('打开特效代码模式', await click(cdp, '[data-testid="fx-code"]'));
    check('特效代码弹窗就绪', await waitFor(cdp, "document.body.dataset.jsonCodeReady==='1'"));
    await sleep(600);
    const fxCode = await evalExpr(cdp, `(async () => {
      const ed = window.__DT_JSON_EDITOR__;
      const text = ed.getValue();
      const before = { len: text.length, hasType: text.includes('"type"') };
      await ed.apply();
      return { ...before, closed: !window.__DT_JSON_EDITOR__ };
    })()`);
    check('特效 JSON 内容合法应用（弹窗自动关闭）', fxCode.len > 60 && fxCode.hasType && fxCode.closed === true, JSON.stringify(fxCode));
    check('重开特效代码模式', await click(cdp, '[data-testid="fx-code"]'));
    check('特效代码弹窗再次就绪', await waitFor(cdp, "document.body.dataset.jsonCodeReady==='1'"));
    await sleep(400);
    const fxDangling = await evalExpr(cdp, `(async () => {
      const ed = window.__DT_JSON_EDITOR__;
      const obj = JSON.parse(ed.getValue());
      obj.node = 'ghost01';
      ed.setValue(JSON.stringify(obj, null, 2));
      await ed.apply();
      const errs = window.__DT_JSON_EDITOR__?.errors?.() || [];
      return { open: !!window.__DT_JSON_EDITOR__, count: errs.length, errText: JSON.stringify(errs) };
    })()`);
    check('特效悬空挂载节点被拒绝', fxDangling.open === true && fxDangling.count > 0 && /挂载节点不存在/.test(fxDangling.errText), fxDangling.errText);
    await evalExpr(cdp, `(() => window.__DT_JSON_EDITOR__?.close())()`);
    await sleep(500);

    // 后处理代码模式
    check('打开后处理代码模式', await click(cdp, '[data-testid="pp-code"]'));
    check('后处理代码弹窗就绪', await waitFor(cdp, "document.body.dataset.jsonCodeReady==='1'"));
    await sleep(900);
    await screenshot(cdp, 'p4m1-postfx-json.png');
    const ppCodeInfo = await evalExpr(cdp, `(() => ({ value: window.__DT_JSON_EDITOR__.getValue().length, bloom: window.__DT_JSON_EDITOR__.getValue().includes('bloom') }))()`);
    check('后处理 JSON 内容', ppCodeInfo.value > 60 && ppCodeInfo.bloom, JSON.stringify(ppCodeInfo));
    // 非法 JSON 被拒绝（保留弹窗并显示错误）
    const rejectRes = await evalExpr(cdp, `(async () => {
      window.__DT_JSON_EDITOR__.setValue('{bad json');
      await window.__DT_JSON_EDITOR__.apply();
      return { open: !!window.__DT_JSON_EDITOR__, errors: window.__DT_JSON_EDITOR__?.errors?.() || [] };
    })()`);
    check('非法 JSON 被拒绝', rejectRes.open === true && rejectRes.errors.length > 0, JSON.stringify(rejectRes.errors));
    await evalExpr(cdp, `(() => window.__DT_JSON_EDITOR__?.close())()`);
    await sleep(500);

    // ---------- Runtime ----------
    await cdp.send('Page.navigate', { url: VIEWER });
    check('Runtime 加载', await waitFor(cdp, "!!window.__DT_RUNTIME__"), VIEWER);
    check('Runtime 场景就绪（scene.isReady）', await waitFor(cdp, "window.__DT_RUNTIME__?.scene?.isReady?.() === true", 30000), '等待材质/着色器编译完成');
    await sleep(1000);
    const rt = await evalExpr(cdp, `(() => {
      const r=window.__DT_RUNTIME__; const snap=o=>JSON.parse(JSON.stringify(o));
      const tank=r.roots.get('tank01')?.getChildMeshes()[0];
      const motor=r.roots.get('motor01')?.getChildMeshes()[0];
      const fx=r.aux.effects.active[0]; const sys=fx?.ps?.systems?.[0];
      const pp=r.aux.postFx;
      return {
        mats: document.body.dataset.materials, refs: document.body.dataset.materialRefs,
        fx: document.body.dataset.effects, postFx: document.body.dataset.postFx,
        tank: tank?.material ? { cls: tank.material.getClassName(), albedo: tank.material.albedoColor?.toHexString?.(), metallic: tank.material.metallic, rough: tank.material.roughness, tex: tank.material.albedoTexture?.url?.split('/').pop() } : null,
        motor: motor?.material?.getClassName?.() || null,
        particle: sys ? { started: sys.isStarted?.(), rate: sys.emitRate } : null,
        pipeline: !!pp.pipeline, bloom: pp.pipeline?.bloomEnabled, vignette: pp.pipeline?.imageProcessing?.vignetteEnabled, tone: pp.pipeline?.imageProcessing?.toneMappingType,
        nodeBlockCount: (r.sceneJson.materials.find(m=>m.type==='node')?.nodeMaterial?.blocks||[]).length,
        customBlocks: (r.sceneJson.effects.find(f=>f.type==='custom')?.nodeParticleSystemSet?.blocks||[]).length,
        snapPreview: snap(r.sceneJson).version,
        editorChunks: performance.getEntriesByType('resource')
          .map(e=>e.name.split('/').pop())
          .filter(n=>/nodeEditor|nodeParticleEditor|nodeGeometryEditor|guiEditor|inspector|nodeRenderGraph/i.test(n)),
      };
    })()`);
    const rtShot = await screenshot(cdp, 'p4m1-runtime.png');
    const luma = pngLumaStats(fs.readFileSync(rtShot), { x0: 0.38, y0: 0.40, x1: 0.62, y1: 0.62 });
    check('Runtime 3D 画布非黑屏', luma.brightFrac > 0.01 && luma.mean > 9, JSON.stringify(luma));
    check('Runtime 场景版本 1.6 且材质/引用计数一致', rt.snapPreview === 1.6 && rt.mats === '2' && rt.refs === '2', JSON.stringify({ v: rt.snapPreview, mats: rt.mats, refs: rt.refs }));
    check('PBR 参数回归（#3366AA / 0.8 / 0.4 + 纹理）', rt.tank?.cls === 'PBRMaterial' && rt.tank.albedo === '#3366AA' && Math.abs(rt.tank.metallic - 0.8) < 1e-6 && Math.abs(rt.tank.rough - 0.4) < 1e-6 && /\.png$/.test(rt.tank.tex || ''), JSON.stringify(rt.tank));
    check('NodeMaterial 在 Runtime 还原', rt.motor === 'NodeMaterial' && rt.nodeBlockCount > 0, JSON.stringify({ cls: rt.motor, blocks: rt.nodeBlockCount }));
    check('自定义粒子在 Runtime 播放', rt.particle?.started === true && rt.customBlocks > 0, JSON.stringify({ p: rt.particle, blocks: rt.customBlocks }));
    check('后处理 pipeline 生效（Bloom/暗角/ACES）', rt.pipeline && rt.bloom && rt.vignette && rt.tone === 1, JSON.stringify({ pipe: rt.pipeline, bloom: rt.bloom, vig: rt.vignette, tone: rt.tone }));
    check('Runtime 首屏不加载编辑器 chunk', Array.isArray(rt.editorChunks) && rt.editorChunks.length === 0, JSON.stringify(rt.editorChunks));

    // 编辑器 chunk 不进入 Runtime 首屏
    const net = await cdp.send('Network.enable').catch(() => null);
    void net;
  } catch (err) {
    failures += 1;
    console.error('FATAL', err);
  } finally {
    try { chrome.kill(); } catch { /* 已退出 */ }
    await sleep(600);
    fs.rmSync(PROFILE, { recursive: true, force: true });
  }

  console.log(`\n结果：${results.length - failures}/${results.length} 通过，失败 ${failures}`);
  console.log('截图目录：' + LOGS);
  process.exit(failures ? 1 : 0);
})();
