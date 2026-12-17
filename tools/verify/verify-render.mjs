// 视觉轨 ③ 光照/阴影/渲染质量 E2E：无头 Chrome 驱动 Studio 环境面板/校验 + Runtime IBL/阴影/辉光/后处理/质量档位。
// 运行：node tools/verify/verify-render.mjs
// 前置：Studio 5190、Viewer 5180 已启动；render-demo.scene.json 已存在（viewer/public/scenes 与 dist）。
// 覆盖：环境面板新控件（渲染质量 / IBL 预设·强度·旋转·模糊·尺寸 / 灯光开关·高光·range / 辉光核·采样 / 阴影过滤·质量·贴图·浓度·bias·模糊·淡出·半透明）、
//       面板回写 scene 与预览 dataset、阴影依赖平行光语义校验、后处理代码模式正负例、服务端 /api/scene/validate 正负例与保存 400 不写盘、
//       Runtime high（IBL/阴影生成器/三灯/辉光/后处理管线）、阴影落地像素对比、aux.render.setQuality 低/高档往返（PCSS→PCF、贴图减半、MSAA=1、IBL 64）、
//       ?renderQuality=low 初始档位、旧场景（factory）向后兼容、全程无页面异常。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { setupStudioAuth, setCdpCookie } from './lib/studio-auth.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOGS = path.join(ROOT, 'logs');
const PROFILE = path.join(LOGS, 'chrome-p4m3render');
const PORT = 9230;
const SCENE_FILE = 'render-demo.scene.json';
const STUDIO = `http://127.0.0.1:5190/?scene=${SCENE_FILE}`;
const VIEWER = `http://127.0.0.1:5180/?demo=1&scene=/scenes/${SCENE_FILE}`;
const VIEWER_LOW = `http://127.0.0.1:5180/?demo=1&renderQuality=low&scene=/scenes/${SCENE_FILE}`;
const VIEWER_FACTORY = 'http://127.0.0.1:5180/?demo=1&scene=/scenes/factory.scene.json';
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const results = [];
let failures = 0;
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  · ' + detail : ''}`);
}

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

// 解码 CDP PNG 截图并统计指定区域亮度：mean/min/max/brightFrac(>25)/darkFrac(<12)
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
  let dark = 0;
  let n = 0;
  let min = 255;
  let max = 0;
  for (let y = Math.max(0, Math.floor(y0 * height)); y < Math.min(height, Math.ceil(y1 * height)); y += 1) {
    for (let x = Math.max(0, Math.floor(x0 * width)); x < Math.min(width, Math.ceil(x1 * width)); x += 1) {
      const i = y * stride + x * bpp;
      const lum = 0.2126 * out[i] + 0.7152 * out[i + 1] + 0.0722 * out[i + 2];
      sum += lum;
      n += 1;
      if (lum > 25) bright += 1;
      if (lum < 12) dark += 1;
      if (lum < min) min = lum;
      if (lum > max) max = lum;
    }
  }
  return {
    mean: +(sum / n).toFixed(2),
    min: +min.toFixed(1),
    max: +max.toFixed(1),
    brightFrac: +(bright / n).toFixed(4),
    darkFrac: +(dark / n).toFixed(4),
  };
}

async function click(cdp, selector) {
  return evalExpr(cdp, `(() => { const el=document.querySelector(${JSON.stringify(selector)}); if(!el) return false; el.scrollIntoView({block:'center'}); el.click(); return true; })()`);
}

async function clickTab(cdp, label) {
  // 限定右侧面板页签（底部 Console 过滤器也有同名按钮，避免误点）
  const ok = await evalExpr(cdp, `(() => {
    const scope = document.querySelector('.right-panel nav.tabs') || document;
    const b = Array.from(scope.querySelectorAll('button')).find(x => x.textContent.trim() === ${JSON.stringify(label)});
    if (!b) return false;
    b.click();
    return true;
  })()`);
  await sleep(450);
  return ok;
}

async function setInput(cdp, selector, value, event = 'change') {
  return evalExpr(cdp, `(() => { const el=document.querySelector(${JSON.stringify(selector)}); if(!el) return false; el.value=${JSON.stringify(String(value))}; el.dispatchEvent(new Event('${event}',{bubbles:true})); return true; })()`);
}

async function setCheck(cdp, selector, checked) {
  return evalExpr(cdp, `(() => { const el=document.querySelector(${JSON.stringify(selector)}); if(!el) return false; el.checked=${checked ? 'true' : 'false'}; el.dispatchEvent(new Event('change',{bubbles:true})); return true; })()`);
}

// 页面侧解析 Studio dataset 渲染态（Vue reactive 不能直接 returnByValue，统一 JSON 归一化）
const STUDIO_DS = `(() => {
  const b = document.body.dataset;
  const p = (t) => { try { return t && t !== 'off' ? JSON.parse(t) : null; } catch { return null; } };
  return JSON.parse(JSON.stringify({
    renderQuality: b.renderQuality || null, validation: b.validation || null,
    ibl: p(b.ibl), shadows: p(b.shadows), lights: p(b.lights), glow: p(b.glow), renderState: p(b.renderState),
  }));
})()`;

const waitStudio = (cdp, cond, timeoutMs = 15000) => waitFor(cdp, `(() => {
  try {
    const b = document.body.dataset;
    const p = (t) => { try { return t && t !== 'off' ? JSON.parse(t) : null; } catch { return null; } };
    const q = { rq: b.renderQuality, ibl: p(b.ibl), shadows: p(b.shadows), glow: p(b.glow), rs: p(b.renderState) };
    ${cond}
  } catch { return false; }
})()`, timeoutMs);

// Runtime 渲染态读取（dataset + 场景对象）
const RT_INFO = `(() => {
  const R = window.__DT_RUNTIME__;
  const s = R.scene;
  const b = document.body.dataset;
  const parse = (t) => { try { return t && t !== 'off' ? JSON.parse(t) : null; } catch { return null; } };
  const sg = s.metadata && s.metadata.shadowGenerator ? s.metadata.shadowGenerator : null;
  const tex = s.environmentTexture || null;
  const lights = {};
  for (const l of s.lights) {
    lights[l.name] = lights[l.name] || [];
    lights[l.name].push({ enabled: l.isEnabled(), intensity: l.intensity, specular: l.specular && l.specular.toHexString ? l.specular.toHexString() : null, range: l.range, shadowEnabled: l.shadowEnabled, autoZ: l.autoCalcShadowZBounds });
  }
  const glowLayers = (s.effectLayers || []).map((l) => ({ name: l.name, cls: l.getClassName ? l.getClassName() : '', blurKernelSize: l.blurKernelSize ?? null, intensity: l.intensity ?? null }));
  const pipe = R.aux && R.aux.postFx ? R.aux.postFx.pipeline : null;
  return JSON.parse(JSON.stringify({
    ds: { renderQuality: b.renderQuality || null, shadows: parse(b.shadows), ibl: parse(b.ibl), lights: parse(b.lights), glow: parse(b.glow), postFx: parse(b.postFx) },
    state: R.aux && R.aux.render ? R.aux.render.state() : null,
    sceneState: { shadowGen: !!sg, envTex: !!tex, meshShadows: s.meshes.filter((m) => m.receiveShadows).length },
    envTex: tex ? { cls: tex.getClassName(), name: tex.name, ready: tex.isReady(), size: tex.getSize(), lod: tex.lodGenerationScale, spherical: !!tex.sphericalPolynomial } : null,
    envIntensity: s.environmentIntensity,
    shadow: sg ? {
      mapW: sg.getShadowMap().getSize().width, mapH: sg.getShadowMap().getSize().height,
      list: sg.getShadowMap().renderList ? sg.getShadowMap().renderList.length : 0,
      darkness: sg.darkness, bias: sg.bias, normalBias: sg.normalBias, falloff: sg.frustumEdgeFalloff, transparency: sg.transparencyShadow,
      pcf: sg.usePercentageCloserFiltering, pcss: sg.useContactHardeningShadow, blurExp: sg.useBlurExponentialShadowMap, closeExp: sg.useCloseExponentialShadowMap,
      quality: sg.filteringQuality, lightName: sg.getLight().name, autoZ: sg.getLight().autoCalcShadowZBounds, lightShadowEnabled: sg.getLight().shadowEnabled,
    } : null,
    lights, glowLayers,
    pipeline: pipe ? {
      samples: pipe.samples, fxaa: pipe.fxaaEnabled, sharpen: pipe.sharpenEnabled,
      sharpenEdge: pipe.sharpenEnabled ? pipe.sharpen.edgeAmount : 0,
      contrast: pipe.imageProcessing.contrast, exposure: pipe.imageProcessing.exposure,
      imageProcessing: pipe.imageProcessingEnabled, bloom: pipe.bloomEnabled,
      toneMapping: pipe.imageProcessing.toneMappingEnabled, toneType: pipe.imageProcessing.toneMappingType,
      vignette: pipe.imageProcessing.vignetteEnabled,
    } : null,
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
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false,
    });

    // ================= Studio：基线 =================
    await cdp.send('Page.navigate', { url: STUDIO });
    check('Studio 加载 render-demo', await waitFor(cdp, "document.body.dataset.studioReady==='1'"), STUDIO);
    await waitStudio(cdp, "return q.ibl && q.ibl.ready === true;", 20000);
    await sleep(1800);

    const base = await evalExpr(cdp, `(() => {
      const S = window.__DT_STUDIO__; const sc = S.state.scene;
      return JSON.parse(JSON.stringify({
        id: sc.id, version: sc.version, nodes: (sc.nodes || []).length, mats: (sc.materials || []).length,
        ibl: sc.environment && sc.environment.ibl, shadows: sc.environment && sc.environment.shadows, glow: sc.environment && sc.environment.glow,
        pp: sc.postProcessing, ok: S.state.validation.ok, errs: S.state.validation.errors || [], warns: S.state.validation.warnings || [],
        ds: null,
      }));
    })()`);
    base.ds = await evalExpr(cdp, STUDIO_DS);
    check('Studio 场景基线（v2 / 6 节点 / 4 材质 / 校验通过无警告）',
      base.id === 'render-demo' && base.version === 2 && base.nodes === 6 && base.mats === 4 && base.ok === true && base.errs.length === 0 && base.warns.length === 0,
      JSON.stringify({ id: base.id, v: base.version, n: base.nodes, mats: base.mats, ok: base.ok, e: base.errs.length, w: base.warns.length }));
    check('Studio 基线 dataset：renderQuality=high + IBL 生效（studio / 128 / 1.1 / 35° / 0.2）',
      base.ds.renderQuality === 'high' && base.ds.ibl?.enabled === true && base.ds.ibl?.preset === 'studio' && base.ds.ibl?.size === 128
      && base.ds.ibl?.intensity === 1.1 && base.ds.ibl?.rotationY === 35 && base.ds.ibl?.blur === 0.2 && base.ds.ibl?.ready === true,
      JSON.stringify(base.ds.ibl));
    check('Studio 基线 dataset：阴影生成器（pcf / high / 2048 / 浓度 0.32 / 17 投影 18 接收）',
      base.ds.shadows?.enabled === true && base.ds.shadows?.filter === 'pcf' && base.ds.shadows?.quality === 'high'
      && base.ds.shadows?.mapSize === 2048 && base.ds.shadows?.darkness === 0.32 && base.ds.shadows?.bias === 0.003
      && base.ds.shadows?.normalBias === 0.04 && base.ds.shadows?.frustumEdgeFalloff === 0.3
      && base.ds.shadows?.casters === 17 && base.ds.shadows?.receivers === 18,
      JSON.stringify({ f: base.ds.shadows?.filter, q: base.ds.shadows?.quality, m: base.ds.shadows?.mapSize, c: base.ds.shadows?.casters }));
    check('Studio 基线 dataset：三灯扩展（hemi 高光 / dir 高光 / point range 45）+ 辉光（核 96 / 采样 2）',
      base.ds.lights?.hemi?.enabled === true && base.ds.lights?.hemi?.intensity === 0.68 && base.ds.lights?.hemi?.specular === '#2a3444'
      && base.ds.lights?.dir?.specular === '#fff6e8' && base.ds.lights?.dir?.intensity === 2.4
      && base.ds.lights?.point?.range === 45 && base.ds.lights?.point?.intensity === 0.7
      && base.ds.glow?.enabled === true && base.ds.glow?.intensity === 0.6 && base.ds.glow?.blurKernelSize === 96 && base.ds.glow?.samples === 2,
      JSON.stringify({ lights: base.ds.lights, glow: base.ds.glow }));
    check('Studio 基线渲染态：后处理管线（MSAA 4 / FXAA / 锐化 0.35 / 对比度 1.15 / ACES 曝光 1.2）',
      base.ds.renderState?.quality === 'high' && base.ds.renderState?.postFx?.active === true && base.ds.renderState?.postFx?.samples === 4
      && base.ds.renderState?.postFx?.fxaa === true && base.ds.renderState?.postFx?.sharpen === true && base.ds.renderState?.postFx?.sharpenEdge === 0.35
      && base.ds.renderState?.postFx?.contrast === 1.15 && base.ds.renderState?.postFx?.exposure === 1.2 && base.ds.renderState?.postFx?.toneMapping === true,
      JSON.stringify(base.ds.renderState?.postFx));

    // ================= Studio：环境/相机面板控件 =================
    check('切换到环境/相机页', await clickTab(cdp, '环境/相机'));
    await sleep(800);
    await screenshot(cdp, 'p4m3-render-studio-env.png');
    const ui = await evalExpr(cdp, `(() => {
      const q = (t) => document.querySelector('[data-testid="' + t + '"]');
      const ids = ['render-quality','ibl-enabled','ibl-preset','ibl-intensity','ibl-rotation','ibl-blur','ibl-size',
        'hemi-enabled','hemi-specular','dir-enabled','dir-specular','point-enabled','point-specular','point-range',
        'glow-kernel','glow-samples','shadows-enabled','shadows-filter','shadows-quality','shadows-mapsize',
        'shadows-darkness','shadows-bias','shadows-normalbias','shadows-blurscale','shadows-blurbox','shadows-falloff','shadows-transparency'];
      const missing = ids.filter((t) => !q(t));
      return {
        missing, idsCount: ids.length,
        rq: q('render-quality')?.value, iblOn: q('ibl-enabled')?.checked, preset: q('ibl-preset')?.value,
        intensity: q('ibl-intensity')?.value, rotation: q('ibl-rotation')?.value, blur: q('ibl-blur')?.value, size: q('ibl-size')?.value,
        hemiSpec: q('hemi-specular')?.value, dirSpec: q('dir-specular')?.value, pointRange: q('point-range')?.value,
        glowKernel: q('glow-kernel')?.value, glowSamples: q('glow-samples')?.value,
        shOn: q('shadows-enabled')?.checked, shFilter: q('shadows-filter')?.value, shQuality: q('shadows-quality')?.value,
        shMap: q('shadows-mapsize')?.value, shDark: q('shadows-darkness')?.value, shBias: q('shadows-bias')?.value, shNB: q('shadows-normalbias')?.value,
        shFalloff: q('shadows-falloff')?.value, shBlurDisabled: q('shadows-blurscale')?.disabled, shBlurScale: q('shadows-blurscale')?.value,
      };
    })()`);
    check('环境面板 ③ 新控件完整（27 个 testid）', ui.missing.length === 0 && ui.idsCount === 27, JSON.stringify({ missing: ui.missing }));
    check('环境面板回显场景值（IBL / 灯光 / 辉光 / 阴影）',
      ui.rq === 'high' && ui.iblOn === true && ui.preset === 'studio' && String(ui.intensity) === '1.1' && String(ui.rotation) === '35'
      && String(ui.blur) === '0.2' && String(ui.size) === '128' && ui.hemiSpec === '#2a3444' && ui.dirSpec === '#fff6e8' && String(ui.pointRange) === '45'
      && String(ui.glowKernel) === '96' && String(ui.glowSamples) === '2' && ui.shOn === true && ui.shFilter === 'pcf' && ui.shQuality === 'high'
      && String(ui.shMap) === '2048' && String(ui.shDark) === '0.32' && String(ui.shBias) === '0.003' && String(ui.shNB) === '0.04'
      && String(ui.shFalloff) === '0.3' && ui.shBlurDisabled === true && String(ui.shBlurScale) === '2',
      JSON.stringify({ rq: ui.rq, preset: ui.preset, shFilter: ui.shFilter, shMap: ui.shMap, glowKernel: ui.glowKernel, pointRange: ui.pointRange }));

    // ================= Studio：IBL 面板交互 =================
    await setInput(cdp, '[data-testid="ibl-preset"]', 'night');
    await setInput(cdp, '[data-testid="ibl-intensity"]', 1.5, 'input');
    await setInput(cdp, '[data-testid="ibl-rotation"]', 90, 'input');
    await setInput(cdp, '[data-testid="ibl-blur"]', 0.5, 'input');
    await setInput(cdp, '[data-testid="ibl-size"]', 256);
    await sleep(700);
    const iblReady1 = await waitStudio(cdp, "return q.ibl && q.ibl.ready === true && q.ibl.preset === 'night' && q.ibl.size === 256;", 20000);
    const iblEdit = await evalExpr(cdp, `(() => {
      const S = window.__DT_STUDIO__; const sc = S.state.scene; const tex = S.editor.scene.environmentTexture;
      return JSON.parse(JSON.stringify({
        scene: sc.environment.ibl, ds: null,
        tex: tex ? { name: tex.name, width: tex.getSize().width, lod: tex.lodGenerationScale, ready: tex.isReady() } : null,
        envIntensity: S.editor.scene.environmentIntensity, ok: S.state.validation.ok,
      }));
    })()`);
    iblEdit.ds = await evalExpr(cdp, STUDIO_DS);
    check('面板改 IBL（night / 强度 1.5 / 旋转 90° / 模糊 0.5 / 尺寸 256）→ scene 回写',
      iblReady1 && iblEdit.scene.preset === 'night' && iblEdit.scene.intensity === 1.5 && iblEdit.scene.rotationY === 90
      && iblEdit.scene.blur === 0.5 && iblEdit.scene.size === 256 && iblEdit.ok === true,
      JSON.stringify(iblEdit.scene));
    check('IBL 重建生效（环境贴图 ibl.night / 256 / LOD≈1.2 / 强度 1.5 / dataset 同步）',
      iblEdit.tex?.name === 'ibl.night' && iblEdit.tex?.width === 256 && iblEdit.tex?.ready === true
      && Math.abs((iblEdit.tex?.lod ?? 0) - 1.2) < 0.001 && iblEdit.envIntensity === 1.5
      && iblEdit.ds.ibl?.preset === 'night' && iblEdit.ds.ibl?.size === 256 && iblEdit.ds.ibl?.intensity === 1.5 && iblEdit.ds.ibl?.ready === true,
      JSON.stringify({ tex: iblEdit.tex, envIntensity: iblEdit.envIntensity, ds: iblEdit.ds.ibl }));

    // ================= Studio：阴影面板交互 =================
    await setInput(cdp, '[data-testid="shadows-filter"]', 'pcss');
    await setInput(cdp, '[data-testid="shadows-quality"]', 'medium');
    await setInput(cdp, '[data-testid="shadows-mapsize"]', 1024);
    await setInput(cdp, '[data-testid="shadows-darkness"]', 0.5, 'input');
    await setInput(cdp, '[data-testid="shadows-bias"]', 0.01, 'input');
    await setInput(cdp, '[data-testid="shadows-normalbias"]', 0.08, 'input');
    await setInput(cdp, '[data-testid="shadows-falloff"]', 0.15, 'input');
    await setCheck(cdp, '[data-testid="shadows-transparency"]', true);
    await sleep(900);
    const shEdit = await evalExpr(cdp, `(() => {
      const S = window.__DT_STUDIO__; const sc = S.state.scene; const sg = S.editor.shadow;
      return JSON.parse(JSON.stringify({
        scene: sc.environment.shadows, ds: null, ok: S.state.validation.ok, warns: S.state.validation.warnings || [],
        gen: sg ? { mapW: sg.getShadowMap().getSize().width, pcss: sg.useContactHardeningShadow, pcf: sg.usePercentageCloserFiltering, darkness: sg.darkness, bias: sg.bias, normalBias: sg.normalBias, falloff: sg.frustumEdgeFalloff, transparency: sg.transparencyShadow, quality: sg.filteringQuality, list: sg.getShadowMap().renderList.length } : null,
      }));
    })()`);
    shEdit.ds = await evalExpr(cdp, STUDIO_DS);
    check('面板改阴影（pcss / medium / 1024 / 浓度 0.5 / bias 0.01 / normalBias 0.08 / 淡出 0.15 / 半透明）→ scene 回写',
      shEdit.scene.filter === 'pcss' && shEdit.scene.quality === 'medium' && shEdit.scene.mapSize === 1024 && shEdit.scene.darkness === 0.5
      && shEdit.scene.bias === 0.01 && shEdit.scene.normalBias === 0.08 && shEdit.scene.frustumEdgeFalloff === 0.15
      && shEdit.scene.transparencyShadow === true && shEdit.ok === true,
      JSON.stringify(shEdit.scene));
    check('阴影生成器重建生效（1024 / PCSS / QUALITY_MEDIUM=1 / 17 投影 / dataset 同步）',
      shEdit.gen?.mapW === 1024 && shEdit.gen?.pcss === true && shEdit.gen?.pcf === false && shEdit.gen?.quality === 1
      && shEdit.gen?.darkness === 0.5 && shEdit.gen?.bias === 0.01 && shEdit.gen?.normalBias === 0.08 && shEdit.gen?.falloff === 0.15
      && shEdit.gen?.transparency === true && shEdit.gen?.list === 17
      && shEdit.ds.shadows?.filter === 'pcss' && shEdit.ds.shadows?.mapSize === 1024 && shEdit.ds.shadows?.quality === 'medium' && shEdit.ds.shadows?.casters === 17,
      JSON.stringify({ gen: shEdit.gen, ds: shEdit.ds.shadows }));

    // PCSS + 4096 → 仅警告（不阻断）
    await setInput(cdp, '[data-testid="shadows-mapsize"]', 4096);
    await sleep(700);
    const warnPcss = await evalExpr(cdp, `(() => { const S = window.__DT_STUDIO__; return JSON.parse(JSON.stringify({ ok: S.state.validation.ok, warns: S.state.validation.warnings || [] })); })()`);
    check('PCSS + 4096 贴图 → 警告不阻断（ok=true）',
      warnPcss.ok === true && warnPcss.warns.some((w) => /PCSS \+ 4096/.test(w.message)), JSON.stringify(warnPcss.warns).slice(0, 200));
    await setInput(cdp, '[data-testid="shadows-mapsize"]', 1024);
    await sleep(600);

    // blurredExponential：blurScale / blurBoxOffset 可编辑并生效
    await setInput(cdp, '[data-testid="shadows-filter"]', 'blurredExponential');
    await sleep(600);
    const blurEnable = await evalExpr(cdp, `document.querySelector('[data-testid="shadows-blurscale"]').disabled`);
    await setInput(cdp, '[data-testid="shadows-blurscale"]', 4, 'input');
    await setInput(cdp, '[data-testid="shadows-blurbox"]', 3, 'input');
    await sleep(700);
    const blurEdit = await evalExpr(cdp, `(() => {
      const S = window.__DT_STUDIO__; const sg = S.editor.shadow;
      return JSON.parse(JSON.stringify({ scene: S.state.scene.environment.shadows, ds: null, blurExp: sg.useBlurExponentialShadowMap, blurScale: sg.blurScale, blurBoxOffset: sg.blurBoxOffset }));
    })()`);
    blurEdit.ds = await evalExpr(cdp, STUDIO_DS);
    check('blurredExponential：blurScale/box 输入解锁并写回 + 生成器启用 blurExp',
      blurEnable === false && blurEdit.scene.filter === 'blurredExponential' && blurEdit.scene.blurScale === 4 && blurEdit.scene.blurBoxOffset === 3
      && blurEdit.blurExp === true && blurEdit.blurScale === 4 && blurEdit.blurBoxOffset === 3
      && blurEdit.ds.shadows?.filter === 'blurredExponential' && blurEdit.ds.shadows?.blurScale === 4 && blurEdit.ds.shadows?.blurBoxOffset === 3,
      JSON.stringify({ scene: blurEdit.scene, gen: { blurExp: blurEdit.blurExp, blurScale: blurEdit.blurScale, blurBoxOffset: blurEdit.blurBoxOffset } }));

    // 恢复阴影基线（pcf / high / 2048 / 0.32 / 0.003 / 0.04 / 0.3）
    await setInput(cdp, '[data-testid="shadows-blurscale"]', 2, 'input');
    await setInput(cdp, '[data-testid="shadows-blurbox"]', 1, 'input');
    await setInput(cdp, '[data-testid="shadows-filter"]', 'pcf');
    await setInput(cdp, '[data-testid="shadows-quality"]', 'high');
    await setInput(cdp, '[data-testid="shadows-mapsize"]', 2048);
    await setInput(cdp, '[data-testid="shadows-darkness"]', 0.32, 'input');
    await setInput(cdp, '[data-testid="shadows-bias"]', 0.003, 'input');
    await setInput(cdp, '[data-testid="shadows-normalbias"]', 0.04, 'input');
    await setInput(cdp, '[data-testid="shadows-falloff"]', 0.3, 'input');
    await setCheck(cdp, '[data-testid="shadows-transparency"]', false);
    await sleep(900);
    const shRestore = await evalExpr(cdp, STUDIO_DS);
    check('阴影恢复基线（pcf / high / 2048 / 投影 17 接收 18 / 校验通过）',
      shRestore.validation === 'ok' && shRestore.shadows?.filter === 'pcf' && shRestore.shadows?.quality === 'high'
      && shRestore.shadows?.mapSize === 2048 && shRestore.shadows?.casters === 17 && shRestore.shadows?.receivers === 18,
      JSON.stringify({ v: shRestore.validation, f: shRestore.shadows?.filter, m: shRestore.shadows?.mapSize }));

    // ================= Studio：灯光 / 辉光面板交互 =================
    // 平行光禁用 + 阴影启用 → 语义错误
    await setCheck(cdp, '[data-testid="dir-enabled"]', false);
    await sleep(800);
    const dirOff = await evalExpr(cdp, `(() => {
      const S = window.__DT_STUDIO__; const b = document.body.dataset;
      return JSON.parse(JSON.stringify({
        ok: S.state.validation.ok, val: b.validation, errs: S.state.validation.errors.map((e) => e.path + ' ' + e.message),
        enabled: S.state.scene.environment.directionalLight.enabled, shadowOff: b.shadows === 'off',
        editorShadow: S.editor.shadow === null, hint: !!document.querySelector('.hint.warn'),
        dirLightEnabled: S.editor.scene.lights.find((l) => l.name === 'dir')?.isEnabled?.() ?? null,
      }));
    })()`);
    check('平行光禁用 + 阴影启用 → 校验错误「阴影依赖平行光」+ 面板提示 + 阴影移除',
      dirOff.ok === false && dirOff.val === 'error' && dirOff.errs.some((e) => /阴影依赖平行光/.test(e))
      && dirOff.enabled === false && dirOff.shadowOff === true && dirOff.editorShadow === true && dirOff.hint === true && dirOff.dirLightEnabled === false,
      JSON.stringify(dirOff).slice(0, 320));
    await setCheck(cdp, '[data-testid="dir-enabled"]', true);
    await sleep(900);
    const dirBack = await evalExpr(cdp, STUDIO_DS);
    check('平行光重新启用 → 校验恢复通过且阴影重新生成',
      dirBack.validation === 'ok' && dirBack.shadows?.filter === 'pcf' && dirBack.shadows?.mapSize === 2048 && dirBack.shadows?.casters === 17 && dirBack.lights?.dir?.enabled === true,
      JSON.stringify({ v: dirBack.validation, f: dirBack.shadows?.filter, c: dirBack.shadows?.casters, dir: dirBack.lights?.dir?.enabled }));

    // 高光色 / range / 灯光开关
    await setInput(cdp, '[data-testid="hemi-specular"]', '#ff0000', 'input');
    await setInput(cdp, '[data-testid="dir-specular"]', '#00ff00', 'input');
    await setInput(cdp, '[data-testid="point-range"]', 60);
    await sleep(900);
    const lightEdit = await evalExpr(cdp, `(() => {
      const S = window.__DT_STUDIO__; const sc = S.state.scene.environment;
      const L = (n) => S.editor.scene.lights.find((l) => l.name === n);
      return JSON.parse(JSON.stringify({
        scene: { hemi: sc.hemisphericLight.specular, dir: sc.directionalLight.specular, range: sc.pointLight.range }, ds: null,
        hemiSpec: L('hemi')?.specular?.toHexString?.() ?? null, dirSpec: L('dir')?.specular?.toHexString?.() ?? null, accentRange: L('accent')?.range ?? null,
      }));
    })()`);
    lightEdit.ds = await evalExpr(cdp, STUDIO_DS);
    check('面板改灯光高光/点光 range → scene + 真实灯光（#FF0000 / #00FF00 / range 60）',
      lightEdit.scene.hemi === '#ff0000' && lightEdit.scene.dir === '#00ff00' && lightEdit.scene.range === 60
      && lightEdit.hemiSpec === '#FF0000' && lightEdit.dirSpec === '#00FF00' && lightEdit.accentRange === 60
      && lightEdit.ds.lights?.hemi?.specular === '#ff0000' && lightEdit.ds.lights?.dir?.specular === '#00ff00' && lightEdit.ds.lights?.point?.range === 60,
      JSON.stringify({ scene: lightEdit.scene, ds: { hemi: lightEdit.ds.lights?.hemi?.specular, dir: lightEdit.ds.lights?.dir?.specular, range: lightEdit.ds.lights?.point?.range } }));

    await setCheck(cdp, '[data-testid="hemi-enabled"]', false);
    await setCheck(cdp, '[data-testid="point-enabled"]', false);
    await sleep(800);
    const lightOff = await evalExpr(cdp, STUDIO_DS);
    const lightOffEd = await evalExpr(cdp, `(() => {
      const S = window.__DT_STUDIO__; const L = (n) => S.editor.scene.lights.find((l) => l.name === n);
      return { hemi: L('hemi')?.isEnabled?.() ?? null, point: L('accent')?.isEnabled?.() ?? null, ok: S.state.validation.ok };
    })()`);
    check('半球/点光开关关闭 → 灯光禁用且 dataset.lights 同步（校验仍通过）',
      lightOff.lights?.hemi?.enabled === false && lightOff.lights?.point?.enabled === false && lightOff.lights?.dir?.enabled === true
      && lightOffEd.hemi === false && lightOffEd.point === false && lightOffEd.ok === true,
      JSON.stringify({ ds: { hemi: lightOff.lights?.hemi?.enabled, point: lightOff.lights?.point?.enabled, dir: lightOff.lights?.dir?.enabled }, ed: lightOffEd }));

    // 恢复灯光基线
    await setCheck(cdp, '[data-testid="hemi-enabled"]', true);
    await setCheck(cdp, '[data-testid="point-enabled"]', true);
    await setInput(cdp, '[data-testid="hemi-specular"]', '#2a3444', 'input');
    await setInput(cdp, '[data-testid="dir-specular"]', '#fff6e8', 'input');
    await setInput(cdp, '[data-testid="point-range"]', 45);
    await sleep(800);

    // 辉光核 / 采样
    await setInput(cdp, '[data-testid="glow-kernel"]', 128, 'input');
    await setInput(cdp, '[data-testid="glow-samples"]', 4);
    await sleep(800);
    const glowEdit = await evalExpr(cdp, `(() => {
      const S = window.__DT_STUDIO__; const sc = S.state.scene.environment.glow; const gl = S.editor.glow;
      return JSON.parse(JSON.stringify({ scene: sc, ds: null, layerKernel: gl ? gl.blurKernelSize : null, layerCount: (S.editor.scene.effectLayers || []).filter((l) => l.name === 'glow').length, ok: S.state.validation.ok }));
    })()`);
    glowEdit.ds = await evalExpr(cdp, STUDIO_DS);
    check('面板改辉光核/采样（128 / 4）→ scene + GlowLayer（单一实例）+ dataset 同步',
      glowEdit.scene.blurKernelSize === 128 && glowEdit.scene.samples === 4 && glowEdit.layerKernel === 128 && glowEdit.layerCount === 1 && glowEdit.ok === true
      && glowEdit.ds.glow?.blurKernelSize === 128 && glowEdit.ds.glow?.samples === 4 && glowEdit.ds.glow?.intensity === 0.6,
      JSON.stringify({ scene: glowEdit.scene, layer: glowEdit.layerKernel, n: glowEdit.layerCount, ds: glowEdit.ds.glow }));

    // ================= Studio：后处理面板（特效页签） =================
    check('切换到特效页', await clickTab(cdp, '特效'));
    await sleep(800);
    const ppUi = await evalExpr(cdp, `(() => {
      const q = (t) => document.querySelector('[data-testid="' + t + '"]');
      return {
        samples: q('pp-samples')?.value, fxaa: q('pp-fxaa')?.checked, sharpen: q('pp-sharpen-enabled')?.checked,
        edge: q('pp-sharpen-edge')?.value, ip: q('pp-ip-enabled')?.checked, contrast: q('pp-contrast')?.value,
      };
    })()`);
    check('后处理面板 ③ 控件回显（MSAA 4 / FXAA / 锐化 0.35 / 图像处理 / 对比度 1.15）',
      ppUi.samples === '4' && ppUi.fxaa === true && ppUi.sharpen === true && String(ppUi.edge) === '0.35' && ppUi.ip === true && String(ppUi.contrast) === '1.15',
      JSON.stringify(ppUi));

    await setInput(cdp, '[data-testid="pp-samples"]', '2');
    await setCheck(cdp, '[data-testid="pp-fxaa"]', false);
    await setInput(cdp, '[data-testid="pp-sharpen-edge"]', 0.6, 'input');
    await setInput(cdp, '[data-testid="pp-contrast"]', 1.3, 'input');
    await sleep(700);
    const ppEdit = await evalExpr(cdp, `(() => {
      const S = window.__DT_STUDIO__; const pp = S.state.scene.postProcessing; const pipe = S.editor.postFx.pipeline;
      return JSON.parse(JSON.stringify({
        scene: { samples: pp.samples, fxaa: pp.fxaa, edge: pp.sharpen?.edgeAmount, contrast: pp.imageProcessing?.contrast },
        ds: null,
        pipe: pipe ? { samples: pipe.samples, fxaa: pipe.fxaaEnabled, sharpen: pipe.sharpenEnabled, edge: pipe.sharpen.edgeAmount, contrast: pipe.imageProcessing.contrast, ip: pipe.imageProcessingEnabled } : null,
        rs: S.editor.postFx.state(),
      }));
    })()`);
    ppEdit.ds = await evalExpr(cdp, STUDIO_DS);
    check('面板改后处理（MSAA 2 / FXAA 关 / 锐化 0.6 / 对比度 1.3）→ scene + 管线 + 渲染态同步',
      ppEdit.scene.samples === 2 && ppEdit.scene.fxaa === false && ppEdit.scene.edge === 0.6 && ppEdit.scene.contrast === 1.3
      && ppEdit.pipe?.samples === 2 && ppEdit.pipe?.fxaa === false && ppEdit.pipe?.sharpen === true && Math.abs((ppEdit.pipe?.edge ?? 0) - 0.6) < 1e-6
      && Math.abs((ppEdit.pipe?.contrast ?? 0) - 1.3) < 1e-6 && ppEdit.rs.samples === 2 && ppEdit.rs.fxaa === false
      && ppEdit.ds.renderState?.postFx?.samples === 2 && ppEdit.ds.renderState?.postFx?.fxaa === false
      && Math.abs((ppEdit.ds.renderState?.postFx?.sharpenEdge ?? 0) - 0.6) < 1e-6 && Math.abs((ppEdit.ds.renderState?.postFx?.contrast ?? 0) - 1.3) < 1e-6,
      JSON.stringify({ pipe: ppEdit.pipe, rs: ppEdit.rs }));

    // 关闭后处理总开关 → 警告「后处理未启用」+ 管线释放
    await setCheck(cdp, '[data-testid="pp-enabled"]', false);
    await sleep(600);
    const ppOff = await evalExpr(cdp, `(() => {
      const S = window.__DT_STUDIO__; return { ok: S.state.validation.ok, warns: (S.state.validation.warnings || []).map((w) => w.message), pipe: S.editor.postFx.pipeline === null, rs: S.editor.postFx.state(), ds: null };
    })()`);
    ppOff.ds = await evalExpr(cdp, STUDIO_DS);
    check('后处理关闭 → 警告「后处理未启用，MSAA / 锐化 / 对比度不会生效」+ pipeline 释放',
      ppOff.ok === true && ppOff.warns.some((w) => /后处理未启用/.test(w)) && ppOff.pipe === true && ppOff.rs.active === false
      && ppOff.ds.renderState?.postFx?.active === false,
      JSON.stringify({ warns: ppOff.warns, pipe: ppOff.pipe, active: ppOff.rs.active }));
    await setCheck(cdp, '[data-testid="pp-enabled"]', true);
    await sleep(700);
    const ppOn = await evalExpr(cdp, `(() => {
      const S = window.__DT_STUDIO__; return { ok: S.state.validation.ok, warns: (S.state.validation.warnings || []).map((w) => w.message), active: S.editor.postFx.state().active, samples: S.editor.postFx.pipeline?.samples };
    })()`);
    check('后处理重新开启 → 警告清除且管线恢复（samples 2）',
      ppOn.ok === true && ppOn.warns.length === 0 && ppOn.active === true && ppOn.samples === 2, JSON.stringify(ppOn));

    // 后处理代码模式：正例（关闭图像处理 → 警告）+ 恢复；负例（schema 拒绝）
    await click(cdp, '[data-testid="pp-code"]');
    check('后处理代码弹窗就绪', await waitFor(cdp, "document.body.dataset.jsonCodeReady==='1'"));
    await sleep(450);
    const ppCode = await evalExpr(cdp, `(async () => {
      const ed = window.__DT_JSON_EDITOR__;
      const obj = JSON.parse(ed.getValue());
      obj.imageProcessing = { enabled: false, contrast: 1.3 };
      ed.setValue(JSON.stringify(obj, null, 2));
      await ed.apply();
      const S = window.__DT_STUDIO__;
      return JSON.parse(JSON.stringify({
        closed: !window.__DT_JSON_EDITOR__, ip: S.state.scene.postProcessing.imageProcessing,
        warns: (S.state.validation.warnings || []).map((w) => w.message), ok: S.state.validation.ok,
        pipeIp: S.editor.postFx.pipeline ? S.editor.postFx.pipeline.imageProcessingEnabled : null,
      }));
    })()`);
    check('代码模式：关闭图像处理 → 警告「色调映射与暗角不会生效」+ 管线 imageProcessingEnabled=false',
      ppCode.closed === true && ppCode.ip?.enabled === false && ppCode.ip?.contrast === 1.3 && ppCode.ok === true
      && ppCode.warns.some((w) => /图像处理已关闭/.test(w)) && ppCode.pipeIp === false,
      JSON.stringify(ppCode));

    await click(cdp, '[data-testid="pp-code"]');
    await waitFor(cdp, "document.body.dataset.jsonCodeReady==='1'");
    await sleep(400);
    const ppCodeRestore = await evalExpr(cdp, `(async () => {
      const ed = window.__DT_JSON_EDITOR__;
      const obj = JSON.parse(ed.getValue());
      obj.imageProcessing = { enabled: true, contrast: 1.3 };
      ed.setValue(JSON.stringify(obj, null, 2));
      await ed.apply();
      const S = window.__DT_STUDIO__;
      return JSON.parse(JSON.stringify({ closed: !window.__DT_JSON_EDITOR__, ok: S.state.validation.ok, warns: (S.state.validation.warnings || []).length, pipeIp: S.editor.postFx.pipeline ? S.editor.postFx.pipeline.imageProcessingEnabled : null }));
    })()`);
    check('代码模式：恢复图像处理 → 警告清除、管线 imageProcessingEnabled=true',
      ppCodeRestore.closed === true && ppCodeRestore.ok === true && ppCodeRestore.warns === 0 && ppCodeRestore.pipeIp === true,
      JSON.stringify(ppCodeRestore));

    const ppNeg = async (mutExpr, name, pattern, keepSamples) => {
      await click(cdp, '[data-testid="pp-code"]');
      await waitFor(cdp, "document.body.dataset.jsonCodeReady==='1'");
      await sleep(350);
      const out = await evalExpr(cdp, `(async () => {
        const ed = window.__DT_JSON_EDITOR__;
        const obj = JSON.parse(ed.getValue());
        ${mutExpr}
        ed.setValue(JSON.stringify(obj, null, 2));
        await ed.apply();
        const errs = window.__DT_JSON_EDITOR__?.errors?.() || [];
        const S = window.__DT_STUDIO__;
        return JSON.parse(JSON.stringify({ open: !!window.__DT_JSON_EDITOR__, text: JSON.stringify(errs), samples: S.state.scene.postProcessing.samples, edge: S.state.scene.postProcessing.sharpen?.edgeAmount }));
      })()`);
      check(name, out.open === true && new RegExp(pattern).test(out.text) && out.samples === keepSamples && out.edge === 0.6, out.text.slice(0, 220));
      await evalExpr(cdp, `(() => window.__DT_JSON_EDITOR__?.close())()`);
      await sleep(300);
    };
    await ppNeg('obj.samples = 3;', '代码模式负例：samples=3 非法被 schema 拒', 'samples|allowed values|enum', 2);
    await ppNeg('obj.sharpen.edgeAmount = 2;', '代码模式负例：sharpen.edgeAmount=2 越界被拒', 'edgeAmount|less than or equal|maximum', 2);
    await ppNeg('obj.unknownField = 1;', '代码模式负例：postProcessing 未知字段被拒', 'additional properties|unknownField|不允许', 2);

    // ================= Studio：渲染质量档位（不写场景） =================
    // 先切到 pcss 验证低档位 pcss→pcf
    check('切换到环境/相机页（质量档位测试）', await clickTab(cdp, '环境/相机'));
    await sleep(600);
    await setInput(cdp, '[data-testid="shadows-filter"]', 'pcss');
    await sleep(700);
    await setInput(cdp, '[data-testid="render-quality"]', 'low');
    await sleep(400);
    const lowWait = await waitStudio(cdp, "return q.rq === 'low' && q.rs && q.rs.quality === 'low' && q.ibl && q.ibl.ready === true && q.ibl.size === 64 && q.shadows && q.shadows.mapSize === 1024 && q.glow && q.glow.samples === 1;", 25000);
    const studioLow = await evalExpr(cdp, `(() => {
      const S = window.__DT_STUDIO__; const sg = S.editor.shadow; const tex = S.editor.scene.environmentTexture; const pipe = S.editor.postFx.pipeline;
      return JSON.parse(JSON.stringify({
        inScene: (() => { const has = (o, seen = new Set()) => { if (!o || typeof o !== 'object' || seen.has(o)) return false; seen.add(o); return Object.keys(o).some((k) => k === 'renderQuality' || has(o[k], seen)); }; return has(S.state.scene); })(), ok: S.state.validation.ok, ds: null,
        gen: sg ? { mapW: sg.getShadowMap().getSize().width, pcf: sg.usePercentageCloserFiltering, pcss: sg.useContactHardeningShadow, quality: sg.filteringQuality, list: sg.getShadowMap().renderList.length } : null,
        tex: tex ? { name: tex.name, width: tex.getSize().width } : null,
        glowKernel: S.editor.glow?.blurKernelSize ?? null, glowCount: (S.editor.scene.effectLayers || []).filter((l) => l.name === 'glow').length,
        pipeSamples: pipe?.samples ?? null, envIntensity: S.editor.scene.environmentIntensity,
      }));
    })()`);
    studioLow.ds = await evalExpr(cdp, STUDIO_DS);
    check('Studio 渲染质量 low：dataset + 阴影（pcss→pcf / low / 1024）+ IBL 64 + 辉光采样 1 + MSAA 1',
      lowWait && studioLow.ds.renderQuality === 'low' && studioLow.ds.renderState?.quality === 'low'
      && studioLow.ds.shadows?.filter === 'pcf' && studioLow.ds.shadows?.quality === 'low' && studioLow.ds.shadows?.mapSize === 1024
      && studioLow.ds.shadows?.casters === 17 && studioLow.ds.ibl?.size === 64 && studioLow.ds.ibl?.baseSize === 256 && studioLow.ds.ibl?.ready === true
      && studioLow.ds.glow?.samples === 1 && studioLow.ds.glow?.blurKernelSize === 128
      && studioLow.ds.renderState?.postFx?.samples === 1 && studioLow.ds.renderState?.postFx?.fxaa === false && studioLow.ds.renderState?.postFx?.sharpen === true
      && Math.abs((studioLow.ds.renderState?.postFx?.contrast ?? 0) - 1.3) < 1e-6,
      JSON.stringify({ ds: { rq: studioLow.ds.renderQuality, sh: studioLow.ds.shadows, ibl: studioLow.ds.ibl, glow: studioLow.ds.glow, pp: studioLow.ds.renderState?.postFx } }).slice(0, 420));
    check('Studio 低档位真实生效（生成器 pcf/low/1024 · 贴图 64 · 单一辉光层核 128 · pipeline.samples 1）',
      studioLow.gen?.mapW === 1024 && studioLow.gen?.pcf === true && studioLow.gen?.pcss === false && studioLow.gen?.quality === 2 && studioLow.gen?.list === 17
      && studioLow.tex?.name === 'ibl.night' && studioLow.tex?.width === 64 && studioLow.glowKernel === 128 && studioLow.glowCount === 1
      && studioLow.pipeSamples === 1 && studioLow.envIntensity === 1.5 && studioLow.ok === true,
      JSON.stringify({ gen: studioLow.gen, tex: studioLow.tex, glowKernel: studioLow.glowKernel, pipe: studioLow.pipeSamples }));
    check('渲染质量档位不写入 scene.json（仅编辑视口）', studioLow.inScene === false && studioLow.ok === true, JSON.stringify({ inScene: studioLow.inScene }));
    await screenshot(cdp, 'p4m3-render-studio-low.png');

    // 回到 high：pcss / 2048 恢复 + IBL 256 + 辉光采样 4 + MSAA 2 / FXAA 关 保留（场景配置不变）
    await setInput(cdp, '[data-testid="render-quality"]', 'high');
    await sleep(400);
    const highWait = await waitStudio(cdp, "return q.rq === 'high' && q.shadows && q.shadows.filter === 'pcss' && q.shadows.mapSize === 2048 && q.ibl && q.ibl.ready === true && q.ibl.size === 256 && q.glow && q.glow.samples === 4 && q.rs && q.rs.postFx && q.rs.postFx.samples === 2;", 25000);
    const studioHigh = await evalExpr(cdp, STUDIO_DS);
    check('Studio 渲染质量回 high：阴影 pcss/2048、IBL 256、辉光采样 4、MSAA 2 / FXAA 关（场景配置保留）',
      highWait && studioHigh.renderQuality === 'high' && studioHigh.shadows?.filter === 'pcss' && studioHigh.shadows?.quality === 'high' && studioHigh.shadows?.mapSize === 2048
      && studioHigh.ibl?.size === 256 && studioHigh.ibl?.ready === true && studioHigh.glow?.samples === 4
      && studioHigh.renderState?.postFx?.samples === 2 && studioHigh.renderState?.postFx?.fxaa === false && studioHigh.validation === 'ok',
      JSON.stringify({ rq: studioHigh.renderQuality, sh: studioHigh.shadows?.filter, m: studioHigh.shadows?.mapSize, ibl: studioHigh.ibl?.size, glow: studioHigh.glow?.samples, pp: studioHigh.renderState?.postFx?.samples }));

    // IBL 强度 0 → 仅警告
    await setInput(cdp, '[data-testid="ibl-intensity"]', 0, 'input');
    await sleep(900);
    const warnIbl = await evalExpr(cdp, `(() => { const S = window.__DT_STUDIO__; return JSON.parse(JSON.stringify({ ok: S.state.validation.ok, warns: (S.state.validation.warnings || []).map((w) => w.message), envI: S.editor.scene.environmentIntensity })); })()`);
    check('IBL 强度 0 → 警告「环境反射与漫反射不可见」（ok=true，环境强度 0）',
      warnIbl.ok === true && warnIbl.warns.some((w) => /IBL 强度为 0/.test(w)) && warnIbl.envI === 0,
      JSON.stringify(warnIbl).slice(0, 220));
    await setInput(cdp, '[data-testid="ibl-intensity"]', 1.5, 'input');
    await sleep(700);

    // ================= 服务端校验（与前端同一底线） =================
    const sceneJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'viewer', 'public', 'scenes', SCENE_FILE), 'utf8'));
    const validateApi = async (scene) => {
      const res = await fetch('http://127.0.0.1:5190/api/scene/validate', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scene }),
      });
      return { status: res.status, ...(await res.json()) };
    };
    const clone = () => JSON.parse(JSON.stringify(sceneJson));
    const good = await validateApi(clone());
    check('服务端正例：render-demo 校验通过（无错误/无警告）',
      good.status === 200 && good.valid === true && good.errors.length === 0 && (good.warnings || []).length === 0,
      JSON.stringify({ valid: good.valid, errs: good.errors.length, warns: (good.warnings || []).length }));

    const negCases = [
      ['阴影启用但平行光禁用', (s) => { s.environment.shadows.enabled = true; s.environment.directionalLight.enabled = false; }, '阴影依赖平行光'],
      ['postProcessing.samples=3', (s) => { s.postProcessing.samples = 3; }, 'samples|allowed values|enum'],
      ['shadows.filter 非法', (s) => { s.environment.shadows.filter = 'bogus'; }, 'filter|allowed values|enum'],
      ['ibl.preset 非法', (s) => { s.environment.ibl.preset = 'disco'; }, 'preset|allowed values|enum'],
      ['ibl.intensity 越界 5', (s) => { s.environment.ibl.intensity = 5; }, 'ibl/intensity.*must be <= 3'],
      ['shadows.mapSize 过小 100', (s) => { s.environment.shadows.mapSize = 100; }, 'mapSize.*must be >= 256'],
      ['sharpen.edgeAmount 越界 1.5', (s) => { s.postProcessing.sharpen.edgeAmount = 1.5; }, 'edgeAmount.*must be <= 1'],
      ['glow.samples 非法 3', (s) => { s.environment.glow.samples = 3; }, 'glow|samples|allowed values|enum'],
    ];
    for (const [name, mut, pattern] of negCases) {
      const s = clone();
      mut(s);
      const r = await validateApi(s);
      check(`服务端负例：${name} 被拒`, r.valid === false && r.errors.some((e) => new RegExp(pattern, 'i').test(`${e.path} ${e.message}`)),
        JSON.stringify(r.errors).slice(0, 220));
    }

    const warnCases = [
      ['PCSS + 4096 贴图', (s) => { s.environment.shadows.filter = 'pcss'; s.environment.shadows.mapSize = 4096; }, 'PCSS \\+ 4096'],
      ['IBL 强度 0', (s) => { s.environment.ibl.intensity = 0; }, 'IBL 强度为 0'],
      ['后处理未启用但配置了 MSAA/锐化/对比度', (s) => { s.postProcessing.enabled = false; }, '后处理未启用'],
      ['图像处理关闭但色调映射/暗角仍开启', (s) => { s.postProcessing.imageProcessing = { enabled: false, contrast: 1 }; }, '图像处理已关闭'],
    ];
    for (const [name, mut, pattern] of warnCases) {
      const s = clone();
      mut(s);
      const r = await validateApi(s);
      check(`服务端警告例：${name} → valid=true 且有警告`,
        r.status === 200 && r.valid === true && (r.warnings || []).some((w) => new RegExp(pattern).test(w.message)),
        JSON.stringify({ valid: r.valid, warns: (r.warnings || []).map((w) => w.message) }).slice(0, 220));
    }

    const saveBad = clone();
    saveBad.postProcessing.samples = 3;
    const saveRes = await fetch('http://127.0.0.1:5190/api/scene', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ file: 'render-verify-should-not-exist.scene.json', scene: saveBad }),
    });
    const saveData = await saveRes.json().catch(() => ({}));
    const leaked = fs.existsSync(path.join(ROOT, 'viewer', 'public', 'scenes', 'render-verify-should-not-exist.scene.json'));
    check('保存 API 拒绝非法渲染配置（400，未写盘）', saveRes.status === 400 && saveData.ok === false && !leaked,
      JSON.stringify({ status: saveRes.status, error: saveData.error, leaked }));

    // ================= Runtime（high） =================
    await cdp.send('Page.navigate', { url: VIEWER });
    check('Runtime 加载 render-demo', await waitFor(cdp, "!!window.__DT_RUNTIME__ && window.__DT_RUNTIME__?.scene?.isReady?.() === true"), VIEWER);
    const iblWaitH = await waitFor(cdp, "(() => { try { const i = JSON.parse(document.body.dataset.ibl || 'null'); return !!i && i.ready === true && i.preset === 'studio' && i.size === 128; } catch { return false; } })()", 25000);
    await sleep(2600);
    const rt = await evalExpr(cdp, RT_INFO);

    check('Runtime 高画质：dataset 基线（renderQuality high / IBL studio 128 / 阴影 pcf 2048 / 辉光 96·2 / 后处理 active）',
      rt.ds.renderQuality === 'high' && iblWaitH
      && rt.ds.ibl?.enabled === true && rt.ds.ibl?.preset === 'studio' && rt.ds.ibl?.size === 128 && rt.ds.ibl?.intensity === 1.1 && rt.ds.ibl?.rotationY === 35 && rt.ds.ibl?.blur === 0.2 && rt.ds.ibl?.ready === true && rt.ds.ibl?.error === null
      && rt.ds.shadows?.enabled === true && rt.ds.shadows?.filter === 'pcf' && rt.ds.shadows?.quality === 'high' && rt.ds.shadows?.mapSize === 2048 && rt.ds.shadows?.casters === 17 && rt.ds.shadows?.receivers === 18
      && rt.ds.glow?.enabled === true && rt.ds.glow?.blurKernelSize === 96 && rt.ds.glow?.samples === 2
      && rt.ds.postFx?.active === true && rt.ds.postFx?.samples === 4,
      JSON.stringify({ ibl: rt.ds.ibl, sh: rt.ds.shadows?.mapSize, glow: rt.ds.glow, pp: rt.ds.postFx?.samples }));
    check('Runtime IBL 贴图：EquiRectangularCubeTexture(ibl.studio)·128·LOD≈0.72·球谐·强度 1.1',
      rt.envTex?.cls === 'EquiRectangularCubeTexture' && rt.envTex?.name === 'ibl.studio' && rt.envTex?.ready === true
      && rt.envTex?.size?.width === 128 && Math.abs((rt.envTex?.lod ?? 0) - 0.72) < 0.001 && rt.envTex?.spherical === true && rt.envIntensity === 1.1,
      JSON.stringify({ tex: rt.envTex, envIntensity: rt.envIntensity }));
    check('Runtime 阴影生成器：2048 / PCF / QUALITY_HIGH=0 / 浓度 0.32 / bias 0.003 / normalBias 0.04 / 淡出 0.3 / 17 投影 18 接收',
      rt.shadow?.mapW === 2048 && rt.shadow?.mapH === 2048 && rt.shadow?.list === 17 && rt.shadow?.pcf === true && rt.shadow?.pcss === false
      && rt.shadow?.quality === 0 && rt.shadow?.darkness === 0.32 && rt.shadow?.bias === 0.003 && rt.shadow?.normalBias === 0.04
      && rt.shadow?.falloff === 0.3 && rt.shadow?.transparency === false
      && rt.shadow?.lightName === 'dir' && rt.shadow?.lightShadowEnabled === true && rt.shadow?.autoZ === true && rt.sceneState.meshShadows === 18,
      JSON.stringify(rt.shadow));
    check('Runtime 三灯扩展：hemi(#2A3444/0.68)·dir(#FFF6E8/2.4)·accent(range 45/0.7)，唯一实例',
      rt.lights.hemi?.length === 1 && rt.lights.dir?.length === 1 && rt.lights.accent?.length === 1
      && rt.lights.hemi[0].enabled === true && rt.lights.hemi[0].intensity === 0.68 && rt.lights.hemi[0].specular === '#2A3444'
      && rt.lights.dir[0].intensity === 2.4 && rt.lights.dir[0].specular === '#FFF6E8'
      && rt.lights.accent[0].intensity === 0.7 && rt.lights.accent[0].range === 45
      && rt.ds.lights?.point?.range === 45 && rt.ds.lights?.hemi?.specular === '#2a3444',
      JSON.stringify({ hemi: rt.lights.hemi?.[0], dir: rt.lights.dir?.[0], accent: rt.lights.accent?.[0] }));
    check('Runtime 辉光：单一 GlowLayer(glow)·核 96·强度 0.6·dataset 采样 2',
      rt.glowLayers.filter((l) => l.name === 'glow').length === 1 && rt.glowLayers.find((l) => l.name === 'glow')?.blurKernelSize === 96
      && rt.ds.glow?.intensity === 0.6 && rt.ds.glow?.samples === 2,
      JSON.stringify(rt.glowLayers));
    check('Runtime 后处理管线：MSAA 4 / FXAA / 锐化 0.35 / 对比度 1.15 / ACES 曝光 1.2 / Bloom·暗角·图像处理开启',
      rt.pipeline?.samples === 4 && rt.pipeline?.fxaa === true && rt.pipeline?.sharpen === true && Math.abs((rt.pipeline?.sharpenEdge ?? 0) - 0.35) < 1e-6
      && Math.abs((rt.pipeline?.contrast ?? 0) - 1.15) < 1e-6 && Math.abs((rt.pipeline?.exposure ?? 0) - 1.2) < 1e-6
      && rt.pipeline?.imageProcessing === true && rt.pipeline?.bloom === true && rt.pipeline?.vignette === true && rt.pipeline?.toneMapping === true && rt.pipeline?.toneType === 1,
      JSON.stringify(rt.pipeline));
    check('aux.render.state() 与 dataset 一致（high / pcf / studio / postFx.samples 4）',
      rt.state?.quality === 'high' && rt.state?.shadows?.filter === 'pcf' && rt.state?.shadows?.casters === 17
      && rt.state?.ibl?.preset === 'studio' && rt.state?.ibl?.ready === true && rt.state?.postFx?.samples === 4
      && rt.state?.lights?.hemi?.intensity === 0.68 && rt.state?.glow?.blurKernelSize === 96,
      JSON.stringify({ q: rt.state?.quality, sh: rt.state?.shadows?.filter, ibl: rt.state?.ibl?.preset, pp: rt.state?.postFx?.samples }));

    // 阴影落地像素断言：同一视角/场景，开/关阴影对比（阴影区域暗像素占比）
    const SHADOW_REGION = { x0: 0.45, y0: 0.45, x1: 0.62, y1: 0.63 };
    const shotOn = await screenshot(cdp, 'p4m3-render-runtime.png');
    const onStats = pngLumaStats(fs.readFileSync(shotOn), SHADOW_REGION);
    const allStats = pngLumaStats(fs.readFileSync(shotOn), { x0: 0.05, y0: 0.2, x1: 0.95, y1: 0.95 });
    check('Runtime 3D 画布非黑屏（整屏 mean / brightFrac）', allStats.mean > 15 && allStats.brightFrac > 0.2, JSON.stringify(allStats));

    await evalExpr(cdp, `(() => { const R = window.__DT_RUNTIME__; R.sceneJson.environment.shadows.enabled = false; R.aux.render.setQuality('high'); return true; })()`);
    const offIbl = await waitFor(cdp, "(() => { try { const i = JSON.parse(document.body.dataset.ibl || 'null'); return document.body.dataset.shadows === 'off' && !!i && i.ready === true; } catch { return false; } })()", 20000);
    await sleep(1600);
    const shotOff = await screenshot(cdp, 'p4m3-render-runtime-shadow-off.png');
    const offStats = pngLumaStats(fs.readFileSync(shotOff), SHADOW_REGION);
    check('阴影确实落到地面（关阴影后暗像素占比显著下降、区域均值上升）',
      offIbl && onStats.darkFrac > offStats.darkFrac + 0.02 && onStats.mean < offStats.mean,
      JSON.stringify({ on: onStats, off: offStats }));

    // 还原阴影并重建
    await evalExpr(cdp, `(() => { const R = window.__DT_RUNTIME__; R.sceneJson.environment.shadows.enabled = true; R.aux.render.setQuality('high'); return true; })()`);
    const backOn = await waitFor(cdp, "(() => { try { const i = JSON.parse(document.body.dataset.ibl || 'null'); const sh = JSON.parse(document.body.dataset.shadows || 'null'); return !!i && i.ready === true && !!sh && sh.enabled === true && sh.casters === 17; } catch { return false; } })()", 20000);
    await sleep(1200);
    const restoredInfo = await evalExpr(cdp, RT_INFO);
    check('恢复阴影：生成器重建（pcf / 2048 / 17 投影 / IBL ready）',
      backOn && restoredInfo.shadow?.mapW === 2048 && restoredInfo.shadow?.pcf === true && restoredInfo.shadow?.list === 17 && restoredInfo.envTex?.ready === true,
      JSON.stringify({ sh: restoredInfo.shadow, ibl: restoredInfo.envTex }));

    // ================= Runtime：运行时切换质量档位（含 pcss→pcf） =================
    await evalExpr(cdp, `(() => { const R = window.__DT_RUNTIME__; R.sceneJson.environment.shadows.filter = 'pcss'; R.aux.render.setQuality('high'); return true; })()`);
    const pcssBack = await waitFor(cdp, "(() => { try { const i = JSON.parse(document.body.dataset.ibl || 'null'); const sh = JSON.parse(document.body.dataset.shadows || 'null'); return !!i && i.ready === true && !!sh && sh.filter === 'pcss' && sh.mapSize === 2048; } catch { return false; } })()", 20000);
    await sleep(1000);
    const pcssInfo = await evalExpr(cdp, RT_INFO);
    check('高画质 PCSS：生成器 useContactHardeningShadow=true / PCF=false / mapSize 2048',
      pcssBack && pcssInfo.shadow?.pcss === true && pcssInfo.shadow?.pcf === false && pcssInfo.shadow?.mapW === 2048 && pcssInfo.ds.shadows?.filter === 'pcss',
      JSON.stringify({ pcss: pcssInfo.shadow?.pcss, pcf: pcssInfo.shadow?.pcf, m: pcssInfo.shadow?.mapW }));

    const lowState = await evalExpr(cdp, `(() => { const R = window.__DT_RUNTIME__; return JSON.parse(JSON.stringify(R.aux.render.setQuality('low'))); })()`);
    const lowIbl = await waitFor(cdp, "(() => { try { const i = JSON.parse(document.body.dataset.ibl || 'null'); const sh = JSON.parse(document.body.dataset.shadows || 'null'); return document.body.dataset.renderQuality === 'low' && !!i && i.ready === true && i.size === 64 && !!sh && sh.mapSize === 1024 && sh.filter === 'pcf'; } catch { return false; } })()", 25000);
    await sleep(1400);
    const lowRt = await evalExpr(cdp, RT_INFO);
    check('aux.render.setQuality(low)：阴影（pcss→pcf / 低质量 / 1024 / 投影 17）+ IBL 64/128 + 辉光采样 1 + MSAA 1',
      lowIbl && lowState?.quality === 'low' && lowRt.ds.renderQuality === 'low'
      && lowRt.ds.shadows?.filter === 'pcf' && lowRt.ds.shadows?.quality === 'low' && lowRt.ds.shadows?.mapSize === 1024 && lowRt.ds.shadows?.casters === 17
      && lowRt.shadow?.mapW === 1024 && lowRt.shadow?.pcf === true && lowRt.shadow?.pcss === false && lowRt.shadow?.quality === 2 && lowRt.shadow?.list === 17
      && lowRt.ds.ibl?.size === 64 && lowRt.ds.ibl?.baseSize === 128 && lowRt.ds.ibl?.ready === true && lowRt.ds.ibl?.preset === 'studio' && lowRt.ds.ibl?.intensity === 1.1
      && lowRt.envTex?.size?.width === 64 && lowRt.envTex?.ready === true
      && lowRt.ds.glow?.samples === 1 && lowRt.ds.glow?.blurKernelSize === 96
      && lowRt.ds.postFx?.quality === 'low' && lowRt.ds.postFx?.samples === 1 && lowRt.ds.postFx?.fxaa === true && lowRt.ds.postFx?.sharpen === true
      && lowRt.pipeline?.samples === 1 && lowRt.pipeline?.fxaa === true && lowRt.pipeline?.sharpen === true && Math.abs((lowRt.pipeline?.contrast ?? 0) - 1.15) < 1e-6,
      JSON.stringify({ sh: lowRt.shadow, ibl: lowRt.envTex, glow: lowRt.ds.glow, pp: lowRt.pipeline }));
    check('低档位不泄漏（灯光各 1 / 辉光层 1 / envIntensity 保留 1.1）',
      lowRt.lights.hemi?.length === 1 && lowRt.lights.dir?.length === 1 && lowRt.lights.accent?.length === 1
      && lowRt.glowLayers.filter((l) => l.name === 'glow').length === 1 && lowRt.envIntensity === 1.1,
      JSON.stringify({ lights: Object.fromEntries(Object.entries(lowRt.lights).map(([k, v]) => [k, v.length])), glow: lowRt.glowLayers.length, envI: lowRt.envIntensity }));
    await screenshot(cdp, 'p4m3-render-runtime-low.png');
    const lowLuma = pngLumaStats(fs.readFileSync(path.join(LOGS, 'p4m3-render-runtime-low.png')), { x0: 0.05, y0: 0.2, x1: 0.95, y1: 0.95 });
    check('低档位画布正常渲染（非黑屏）', lowLuma.mean > 15 && lowLuma.brightFrac > 0.2, JSON.stringify(lowLuma));

    // 运行时回 high
    await evalExpr(cdp, `(() => { window.__DT_RUNTIME__.aux.render.setQuality('high'); return true; })()`);
    const highIbl = await waitFor(cdp, "(() => { try { const i = JSON.parse(document.body.dataset.ibl || 'null'); const sh = JSON.parse(document.body.dataset.shadows || 'null'); return document.body.dataset.renderQuality === 'high' && !!i && i.ready === true && i.size === 128 && !!sh && sh.mapSize === 2048 && sh.filter === 'pcss'; } catch { return false; } })()", 25000);
    await sleep(1400);
    const highRt = await evalExpr(cdp, RT_INFO);
    check('运行时回 setQuality(high)：PCSS/2048/质量 0、IBL 128、辉光采样 2、MSAA 4 / FXAA / 锐化 0.35',
      highIbl && highRt.ds.renderQuality === 'high' && highRt.shadow?.mapW === 2048 && highRt.shadow?.pcss === true && highRt.shadow?.pcf === false && highRt.shadow?.quality === 0 && highRt.shadow?.list === 17
      && highRt.ds.ibl?.size === 128 && highRt.ds.ibl?.ready === true && highRt.envTex?.size?.width === 128
      && highRt.ds.glow?.samples === 2 && highRt.ds.postFx?.samples === 4 && highRt.pipeline?.samples === 4
      && highRt.pipeline?.fxaa === true && highRt.pipeline?.sharpen === true && Math.abs((highRt.pipeline?.sharpenEdge ?? 0) - 0.35) < 1e-6,
      JSON.stringify({ sh: highRt.shadow, ibl: highRt.envTex, pp: highRt.pipeline }));
    await screenshot(cdp, 'p4m3-render-runtime-restored.png');

    // ================= Runtime：?renderQuality=low 初始档位 =================
    await cdp.send('Page.navigate', { url: VIEWER_LOW });
    check('Runtime 低档位 URL 加载', await waitFor(cdp, "!!window.__DT_RUNTIME__ && window.__DT_RUNTIME__?.scene?.isReady?.() === true"), VIEWER_LOW);
    const lowInitIbl = await waitFor(cdp, "(() => { try { const i = JSON.parse(document.body.dataset.ibl || 'null'); const sh = JSON.parse(document.body.dataset.shadows || 'null'); return document.body.dataset.renderQuality === 'low' && !!i && i.ready === true && i.size === 64 && !!sh && sh.mapSize === 1024; } catch { return false; } })()", 25000);
    await sleep(1800);
    const lowUrl = await evalExpr(cdp, RT_INFO);
    check('?renderQuality=low：阴影 pcf/low/1024、IBL 64/128、辉光采样 1、MSAA 1（FXAA 保留）、画布非黑屏',
      lowInitIbl && lowUrl.ds.renderQuality === 'low' && lowUrl.state?.quality === 'low'
      && lowUrl.ds.shadows?.filter === 'pcf' && lowUrl.ds.shadows?.quality === 'low' && lowUrl.ds.shadows?.mapSize === 1024 && lowUrl.ds.shadows?.casters === 17
      && lowUrl.shadow?.mapW === 1024 && lowUrl.shadow?.quality === 2
      && lowUrl.ds.ibl?.size === 64 && lowUrl.ds.ibl?.baseSize === 128 && lowUrl.ds.ibl?.ready === true && lowUrl.envTex?.size?.width === 64
      && lowUrl.ds.glow?.samples === 1 && lowUrl.ds.postFx?.quality === 'low' && lowUrl.ds.postFx?.samples === 1 && lowUrl.ds.postFx?.fxaa === true
      && lowUrl.pipeline?.samples === 1 && lowUrl.pipeline?.fxaa === true && lowUrl.pipeline?.sharpen === true && lowUrl.pipeline?.bloom === true,
      JSON.stringify({ sh: lowUrl.shadow, ibl: lowUrl.envTex, pp: lowUrl.pipeline, glow: lowUrl.ds.glow }));
    await screenshot(cdp, 'p4m3-render-runtime-url-low.png');
    const urlLowLuma = pngLumaStats(fs.readFileSync(path.join(LOGS, 'p4m3-render-runtime-url-low.png')), { x0: 0.05, y0: 0.2, x1: 0.95, y1: 0.95 });
    check('低档位初始画面非黑屏', urlLowLuma.mean > 15 && urlLowLuma.brightFrac > 0.2, JSON.stringify(urlLowLuma));

    // 低档位起步 → 运行时切 high 恢复
    await evalExpr(cdp, `(() => { window.__DT_RUNTIME__.aux.render.setQuality('high'); return true; })()`);
    const fromLowHigh = await waitFor(cdp, "(() => { try { const i = JSON.parse(document.body.dataset.ibl || 'null'); const sh = JSON.parse(document.body.dataset.shadows || 'null'); return document.body.dataset.renderQuality === 'high' && !!i && i.ready === true && i.size === 128 && !!sh && sh.mapSize === 2048; } catch { return false; } })()", 25000);
    await sleep(1000);
    const fromLow = await evalExpr(cdp, RT_INFO);
    check('低档位启动 → setQuality(high) 恢复（2048 / IBL 128 / MSAA 4 / 辉光采样 2）',
      fromLowHigh && fromLow.shadow?.mapW === 2048 && fromLow.envTex?.size?.width === 128 && fromLow.pipeline?.samples === 4 && fromLow.ds.glow?.samples === 2,
      JSON.stringify({ m: fromLow.shadow?.mapW, ibl: fromLow.envTex?.size, pp: fromLow.pipeline?.samples, glow: fromLow.ds.glow?.samples }));

    // ================= 非破坏性：旧场景（无 IBL/阴影/后处理）仍正常 =================
    await cdp.send('Page.navigate', { url: VIEWER_FACTORY });
    check('旧场景 factory 加载', await waitFor(cdp, "!!window.__DT_RUNTIME__ && window.__DT_RUNTIME__?.scene?.isReady?.() === true"), VIEWER_FACTORY);
    await sleep(1800);
    const legacy = await evalExpr(cdp, `(() => {
      const R = window.__DT_RUNTIME__; const b = document.body.dataset; const s = R.scene;
      return {
        rq: b.renderQuality, shadows: b.shadows, ibl: b.ibl, postFx: b.postFx, glow: b.glow,
        shadowGen: !!(s.metadata && s.metadata.shadowGenerator), envTex: !!s.environmentTexture,
        pipe: !!R.aux.postFx.pipeline, stateQ: R.aux.render.state().quality, lights: s.lights.length,
        lowRes: R.aux.render.setQuality('low').quality, rqLow: document.body.dataset.renderQuality,
        highRes: R.aux.render.setQuality('high').quality, rqHigh: document.body.dataset.renderQuality,
      };
    })()`);
    check('旧场景向后兼容（无 IBL/阴影时 dataset off、不建 pipeline、档位切换无异常）',
      legacy.rq === 'high' && legacy.shadows === 'off' && legacy.ibl === 'off' && legacy.postFx === 'off'
      && legacy.shadowGen === false && legacy.envTex === false && legacy.pipe === false && legacy.stateQ === 'high' && legacy.lights >= 2
      && legacy.lowRes === 'low' && legacy.rqLow === 'low' && legacy.highRes === 'high' && legacy.rqHigh === 'high',
      JSON.stringify(legacy));
    await screenshot(cdp, 'p4m3-render-legacy-factory.png');
    const legacyLuma = pngLumaStats(fs.readFileSync(path.join(LOGS, 'p4m3-render-legacy-factory.png')), { x0: 0.05, y0: 0.2, x1: 0.95, y1: 0.95 });
    check('旧场景画面正常（非黑屏）', legacyLuma.mean > 5 && legacyLuma.brightFrac > 0.02, JSON.stringify(legacyLuma));

    check('全程无页面异常 / console.error', pageErrors.length === 0, JSON.stringify(pageErrors.slice(0, 6)).slice(0, 500));
  } catch (err) {
    failures += 1;
    console.error('FATAL', err);
    try {
      if (cdp) await screenshot(cdp, 'p4m3-render-fatal.png');
    } catch { /* ignore */ }
  } finally {
    try { chrome.kill(); } catch { /* 已退出 */ }
    await sleep(600);
    fs.rmSync(PROFILE, { recursive: true, force: true });
  }

  console.log(`\n结果：${results.length - failures}/${results.length} 通过，失败 ${failures}`);
  console.log('截图目录：' + LOGS);
  fs.writeFileSync(path.join(LOGS, 'verify-render-summary.txt'),
    results.map((r) => `${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  · ' + r.detail : ''}`).join('\n')
    + `\n\n结果：${results.length - failures}/${results.length} 通过，失败 ${failures}\n`);
  process.exit(failures ? 1 : 0);
})();
