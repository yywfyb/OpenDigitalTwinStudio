// 视觉轨 ②粒子增强 E2E：无头 Chrome 驱动 Studio 特效面板/校验 + Runtime 粒子引擎与数据驱动。
// 运行：node tools/verify/verify-effects.mjs
// 前置：Studio 5190、Viewer 5180 已启动；effects-demo.scene.json 已存在（viewer/public/scenes 与 dist）。
// 覆盖：新预设一键添加、参数覆盖（颜色/寿命/尺寸/发射率/上限/方向锥/重力/混合）、代码模式正负例、
//       前端与服务端语义校验、质量档位、enabled 延迟构建、burst 与 manualEmitCount 复位、
//       param 映射（rpm→强度、温度→颜色）、事件/编排/脚本三路驱动、?fxQuality=low。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { setupStudioAuth, setCdpCookie } from './lib/studio-auth.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOGS = path.join(ROOT, 'logs');
const PROFILE = path.join(LOGS, 'chrome-p4m2fx');
const PORT = 9225;
const SCENE_FILE = 'effects-demo.scene.json';
const STUDIO = `http://127.0.0.1:5190/?scene=${SCENE_FILE}`;
const VIEWER = `http://127.0.0.1:5180/?demo=1&scene=/scenes/${SCENE_FILE}`;
const VIEWER_LOW = `http://127.0.0.1:5180/?demo=1&fxQuality=low&scene=/scenes/${SCENE_FILE}`;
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

// 页面异常 / console.error 收集（用于最终「无运行时报错」断言）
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
  // 限定右侧面板页签（底部 Console 过滤器也有「事件」按钮，避免误点）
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

// 与 runtime aux3d.js fxHeatColor 同公式（用于断言温度→颜色映射结果）
function heatColor(k) {
  const t = Math.max(0, Math.min(1, Number(k) || 0));
  const cold = [58, 160, 255];
  const mid = [255, 210, 74];
  const hot = [255, 59, 31];
  const lerp = (a, b, m) => Math.round(a + (b - a) * m);
  const from = t < 0.5 ? cold : mid;
  const to = t < 0.5 ? mid : hot;
  const m = t < 0.5 ? t / 0.5 : (t - 0.5) / 0.5;
  return '#' + [0, 1, 2].map((i) => lerp(from[i], to[i], m).toString(16).padStart(2, '0')).join('');
}

// Runtime 侧读取：dataset + 指定特效状态 + 粒子存活数 / manualEmitCount / 贴图名
const RT_INFO = (id) => `(() => {
  const R = window.__DT_RUNTIME__;
  const b = document.body.dataset;
  const rec = R.aux.effects.records.find(r => r.id === ${JSON.stringify(id)});
  const ps = rec && rec.ps && !rec.isSet ? rec.ps : null;
  return {
    ds: { effects: +b.effects, types: b.effectTypes, quality: b.fxQuality, bursts: +b.fxBursts, burstParticles: +b.fxBurstParticles },
    states: R.aux.effects.states(),
    state: R.aux.effects.state(${JSON.stringify(id)}),
    live: {
      activeCount: ps ? ps.getActiveCount() : null,
      manualEmitCount: ps ? ps.manualEmitCount : null,
      texture: ps && ps.particleTexture ? String(ps.particleTexture.name) : null,
      alpha1: ps && ps.color1 ? Math.round(ps.color1.a * 1000) / 1000 : null,
      started: ps ? ps.isStarted() : null,
    },
  };
})()`;

(async () => {
  let cdp = null;
  let newFxId = '';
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

    // ================= Studio =================
    await cdp.send('Page.navigate', { url: STUDIO });
    check('Studio 加载', await waitFor(cdp, "document.body.dataset.studioReady==='1'"), STUDIO);
    await sleep(2600);

    const base = await evalExpr(cdp, `(() => {
      const S = window.__DT_STUDIO__; const sc = S.state.scene; const b = document.body.dataset;
      const states = JSON.parse(b.fxStates || '[]');
      return {
        version: sc.version, fx: (sc.effects || []).length, events: (sc.events || []).length,
        orch: (sc.orchestrations || []).length,
        ok: S.state.validation.ok, errs: (S.state.validation.errors || []).length,
        ds: { effects: b.effects, quality: b.fxQuality, n: states.length },
        pulse: states.find(s => s.id === 'fx-pulse') || null,
        flow: states.find(s => s.id === 'fx-flow') || null,
      };
    })()`);
    check('Studio 场景基线（v2 / 5 特效 / 5 事件 / 3 编排 / 校验通过）',
      base.version === 2 && base.fx === 5 && base.events === 5 && base.orch === 3 && base.ok && base.errs === 0,
      JSON.stringify({ v: base.version, fx: base.fx, ev: base.events, orch: base.orch, ok: base.ok, errs: base.errs }));
    check('Studio 预览 dataset（4 个生效 / 5 条状态 / high）',
      base.ds.effects === '4' && base.ds.n === 5 && base.ds.quality === 'high', JSON.stringify(base.ds));
    check('enabled:false 延迟构建（fx-pulse pending，未占渲染）',
      !!base.pulse && base.pulse.active === false && base.pulse.enabled === false && base.pulse.pending === true && base.pulse.emitRate === null,
      JSON.stringify(base.pulse));
    check('预览特效参数落地（fx-flow 60/s · 600 上限 · additive）',
      !!base.flow && base.flow.emitRate === 60 && base.flow.capacity === 600 && base.flow.blendMode === 'additive' && base.flow.neutralTexture === true,
      JSON.stringify({ rate: base.flow?.emitRate, cap: base.flow?.capacity, blend: base.flow?.blendMode }));

    check('切换到特效页', await clickTab(cdp, '特效'));
    await sleep(800);
    await screenshot(cdp, 'p4m2-fx-studio-panel.png');

    const ui = await evalExpr(cdp, `(() => {
      const q = (s) => !!document.querySelector(s);
      const card = '[data-fx="fx-flow"] ';
      return {
        addPlume: q('[data-testid="fx-add-smokePlume"]'), addFlow: q('[data-testid="fx-add-flow"]'),
        addPulse: q('[data-testid="fx-add-alarmPulse"]'), addSpark: q('[data-testid="fx-add-spark"]'),
        quality: q('[data-testid="fx-quality"]'), qualityValue: document.querySelector('[data-testid="fx-quality"]')?.value,
        cards: document.querySelectorAll('[data-testid^="fx-card-"]').length,
        color: q(card + '[data-testid="fx-color-start"]') && q(card + '[data-testid="fx-color-end"]'),
        alpha: q(card + '[data-testid="fx-alpha-start"]') && q(card + '[data-testid="fx-alpha-end"]'),
        life: q(card + '[data-testid="fx-life-min"]') && q(card + '[data-testid="fx-life-max"]'),
        size: q(card + '[data-testid="fx-size-min"]') && q(card + '[data-testid="fx-size-max"]'),
        rate: q(card + '[data-testid="fx-emit-rate"]'), cap: q(card + '[data-testid="fx-max-particles"]'),
        blend: q(card + '[data-testid="fx-blend-mode"]'),
        dir: q(card + '[data-testid="fx-dir-x"]') && q(card + '[data-testid="fx-dir-y"]') && q(card + '[data-testid="fx-dir-z"]'),
        spread: q(card + '[data-testid="fx-spread"]'),
        grav: q(card + '[data-testid="fx-grav-x"]') && q(card + '[data-testid="fx-grav-y"]') && q(card + '[data-testid="fx-grav-z"]'),
        reset: q(card + '[data-testid="fx-reset-params"]'),
        code: q(card + '[data-testid="fx-code"]'),
        lifeVal: document.querySelector(card + '[data-testid="fx-life-min"]')?.value,
        rateVal: document.querySelector(card + '[data-testid="fx-emit-rate"]')?.value,
        dirVal: document.querySelector(card + '[data-testid="fx-dir-x"]')?.value,
      };
    })()`);
    check('新预设一键添加按钮（smokePlume / flow / alarmPulse）',
      ui.addPlume && ui.addFlow && ui.addPulse && ui.addSpark, JSON.stringify({ plume: ui.addPlume, flow: ui.addFlow, pulse: ui.addPulse }));
    check('特效面板参数控件完整（颜色/alpha/寿命/尺寸/发射率/上限/混合/方向锥/重力/重置/代码）',
      ui.quality && ui.cards === 5 && ui.color && ui.alpha && ui.life && ui.size && ui.rate && ui.cap
      && ui.blend && ui.dir && ui.spread && ui.grav && ui.reset && ui.code, JSON.stringify(ui));
    check('面板回显场景参数（寿命 0.6 / 发射率 60 / 方向 x=1）',
      ui.qualityValue === 'high' && String(ui.lifeVal) === '0.6' && String(ui.rateVal) === '60' && String(ui.dirVal) === '1',
      JSON.stringify({ q: ui.qualityValue, life: ui.lifeVal, rate: ui.rateVal, dir: ui.dirVal }));

    // 一键添加新预设 → 预览立即生效（预设默认值 + 原色贴图）
    await click(cdp, '[data-testid="fx-add-alarmPulse"]');
    await sleep(600);
    const added = await evalExpr(cdp, `(() => {
      const S = window.__DT_STUDIO__; const list = S.state.scene.effects;
      const fx = list[list.length - 1];
      const st = S.editor.effectsEngine.state(fx.id);
      return { count: list.length, id: fx.id, type: fx.type, enabled: fx.enabled !== false, st, ds: document.body.dataset.effects };
    })()`);
    newFxId = added.id;
    check('一键添加 alarmPulse（6 个，预览即时构建）',
      added.count === 6 && added.type === 'alarmPulse' && added.enabled && added.ds === '5' && added.st?.started === true,
      JSON.stringify({ n: added.count, id: added.id, type: added.type, ds: added.ds, started: added.st?.started }));
    check('新特效使用预设默认（18/s · 1200 上限 · 原色环形贴图）',
      added.st?.emitRate === 18 && added.st?.capacity === 1200 && added.st?.blendMode === 'additive'
      && added.st?.neutralTexture === false && added.st?.color1 === '#ff6a4d',
      JSON.stringify({ rate: added.st?.emitRate, cap: added.st?.capacity, tex: added.st?.neutralTexture, c1: added.st?.color1 }));

    const card = `[data-fx="${newFxId}"] `;
    // Vue reactive Proxy 无法被 CDP returnByValue 正确序列化（数组→对象、嵌套→空），页面内先 JSON 归一化
    const sceneFx = (key) => `(() => {
      const S = window.__DT_STUDIO__;
      const plain = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v));
      const fx = S.state.scene.effects.find(x => x.id === ${JSON.stringify(newFxId)});
      return { value: plain(fx ? fx[${JSON.stringify(key)}] : null), st: S.editor.effectsEngine.state(${JSON.stringify(newFxId)}) };
    })()`;

    // 寿命 / 尺寸
    await setInput(cdp, card + '[data-testid="fx-life-min"]', 1.5);
    await setInput(cdp, card + '[data-testid="fx-life-max"]', 2.5);
    await sleep(450);
    const life = await evalExpr(cdp, sceneFx('lifetime'));
    check('面板改寿命 → scene + 预览（1.5~2.5s）',
      JSON.stringify(life.value) === '[1.5,2.5]' && life.st?.minLifeTime === 1.5 && life.st?.maxLifeTime === 2.5,
      JSON.stringify({ scene: life.value, min: life.st?.minLifeTime, max: life.st?.maxLifeTime }));

    await setInput(cdp, card + '[data-testid="fx-size-min"]', 0.4);
    await setInput(cdp, card + '[data-testid="fx-size-max"]', 0.9);
    await sleep(450);
    const size = await evalExpr(cdp, sceneFx('size'));
    check('面板改尺寸 → scene + 预览（0.4~0.9m）',
      JSON.stringify(size.value) === '[0.4,0.9]' && size.st?.minSize === 0.4 && size.st?.maxSize === 0.9,
      JSON.stringify({ scene: size.value, min: size.st?.minSize, max: size.st?.maxSize }));

    // 发射率 / 上限 / 混合模式
    await setInput(cdp, card + '[data-testid="fx-emit-rate"]', 40);
    await setInput(cdp, card + '[data-testid="fx-max-particles"]', 200);
    await setInput(cdp, card + '[data-testid="fx-blend-mode"]', 'standard');
    await sleep(500);
    const rate = await evalExpr(cdp, `(() => {
      const S = window.__DT_STUDIO__;
      const fx = S.state.scene.effects.find(x => x.id === ${JSON.stringify(newFxId)});
      return { rate: fx.emitRate, cap: fx.maxParticles, blend: fx.blendMode, st: S.editor.effectsEngine.state(${JSON.stringify(newFxId)}) };
    })()`);
    check('面板改发射率/上限/混合 → 预览（40/s · 200 · standard）',
      rate.rate === 40 && rate.cap === 200 && rate.blend === 'standard'
      && rate.st?.emitRate === 40 && rate.st?.capacity === 200 && rate.st?.blendMode === 'standard',
      JSON.stringify({ rate: rate.rate, cap: rate.cap, blend: rate.blend, stRate: rate.st?.emitRate, stCap: rate.st?.capacity }));

    // 颜色渐变 + alpha（覆盖后应改用中性贴图）
    await setInput(cdp, card + '[data-testid="fx-color-start"]', '#3366ff', 'input');
    await setInput(cdp, card + '[data-testid="fx-color-end"]', '#ff9900', 'input');
    await setInput(cdp, card + '[data-testid="fx-alpha-start"]', 0.35);
    await sleep(500);
    const color = await evalExpr(cdp, `(() => {
      const S = window.__DT_STUDIO__;
      const plain = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v));
      const fx = S.state.scene.effects.find(x => x.id === ${JSON.stringify(newFxId)});
      const rec = S.editor.effectsEngine.records.find(r => r.id === ${JSON.stringify(newFxId)});
      return { colors: plain(fx.colors), st: S.editor.effectsEngine.state(${JSON.stringify(newFxId)}), alpha1: rec?.ps?.color1?.a };
    })()`);
    check('面板改颜色渐变 → 中性贴图着色（#3366ff → #ff9900）',
      color.colors?.start === '#3366ff' && color.colors?.end === '#ff9900'
      && color.st?.color1 === '#3366ff' && color.st?.color2 === '#ff9900' && color.st?.neutralTexture === true,
      JSON.stringify({ colors: color.colors, c1: color.st?.color1, c2: color.st?.color2, neutral: color.st?.neutralTexture }));
    check('面板改 alphaStart → ps.color1.a=0.35',
      color.colors?.alphaStart === 0.35 && Math.abs((color.alpha1 ?? 0) - 0.35) < 0.002,
      JSON.stringify({ alphaStart: color.colors?.alphaStart, alpha1: color.alpha1 }));

    // 方向锥 + 半角 + 重力
    await setInput(cdp, card + '[data-testid="fx-dir-x"]', 0);
    await setInput(cdp, card + '[data-testid="fx-dir-y"]', 0);
    await setInput(cdp, card + '[data-testid="fx-dir-z"]', 1);
    await sleep(450);
    const dir20 = await evalExpr(cdp, sceneFx('direction'));
    await setInput(cdp, card + '[data-testid="fx-spread"]', 40);
    await setInput(cdp, card + '[data-testid="fx-grav-y"]', 2);
    await sleep(500);
    const dir40 = await evalExpr(cdp, `(() => {
      const S = window.__DT_STUDIO__;
      const plain = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v));
      const fx = S.state.scene.effects.find(x => x.id === ${JSON.stringify(newFxId)});
      return { dir: plain(fx.direction), spread: fx.spread, gravity: plain(fx.gravity), st: S.editor.effectsEngine.state(${JSON.stringify(newFxId)}) };
    })()`);
    check('面板改方向锥主轴 → 预览方向沿 +z',
      JSON.stringify(dir20.value) === '[0,0,1]' && dir20.st?.direction1?.[2] > 0.4 && dir20.st?.direction2?.[2] > 0.4
      && dir20.st?.direction1?.[0] === 0 && dir20.st?.direction2?.[0] === 0,
      JSON.stringify({ scene: dir20.value, d1: dir20.st?.direction1, d2: dir20.st?.direction2 }));
    check('面板改半角/重力 → 锥角变宽 + gravity=[0,2,0]',
      dir40.spread === 40 && JSON.stringify(dir40.gravity) === '[0,2,0]'
      && JSON.stringify(dir40.st?.gravity) === '[0,2,0]'
      && Math.abs(dir40.st?.direction1?.[1] ?? 0) > Math.abs(dir20.st?.direction1?.[1] ?? 0),
      JSON.stringify({ spread: dir40.spread, grav: dir40.st?.gravity, y20: dir20.st?.direction1?.[1], y40: dir40.st?.direction1?.[1] }));

    // 面板非法参数 → 前端语义校验拒绝
    await setInput(cdp, card + '[data-testid="fx-life-min"]', 5);
    await sleep(450);
    const badLife = await evalExpr(cdp, `(() => {
      const S = window.__DT_STUDIO__;
      return { ok: S.state.validation.ok, ds: document.body.dataset.validation, errs: S.state.validation.errors.map(e => e.path + ' ' + e.message) };
    })()`);
    check('面板非法寿命（min>max）被校验拒绝',
      badLife.ok === false && badLife.ds === 'error' && badLife.errs.some((e) => /lifetime 最小值不能大于最大值/.test(e)),
      JSON.stringify(badLife.errs).slice(0, 200));
    await setInput(cdp, card + '[data-testid="fx-life-min"]', 1.5);
    await sleep(400);
    const fixedLife = await evalExpr(cdp, `window.__DT_STUDIO__.state.validation.ok`);
    check('修正寿命后校验恢复通过', fixedLife === true);

    // 重置参数 → 回到预设默认
    await click(cdp, card + '[data-testid="fx-reset-params"]');
    await sleep(500);
    const reset = await evalExpr(cdp, `(() => {
      const S = window.__DT_STUDIO__;
      const fx = S.state.scene.effects.find(x => x.id === ${JSON.stringify(newFxId)});
      const keys = ['colors','lifetime','size','emitRate','maxParticles','direction','spread','gravity','blendMode'];
      return { left: keys.filter(k => fx[k] !== undefined), st: S.editor.effectsEngine.state(${JSON.stringify(newFxId)}), ok: S.state.validation.ok };
    })()`);
    check('重置参数 → 覆盖字段清空且预览回到预设默认',
      reset.left.length === 0 && reset.ok && reset.st?.emitRate === 18 && reset.st?.capacity === 1200
      && reset.st?.color1 === '#ff6a4d' && reset.st?.blendMode === 'additive' && reset.st?.neutralTexture === false,
      JSON.stringify({ left: reset.left, rate: reset.st?.emitRate, cap: reset.st?.capacity, c1: reset.st?.color1 }));

    // 代码模式：正例（全参数）
    await click(cdp, card + '[data-testid="fx-code"]');
    check('特效代码弹窗就绪', await waitFor(cdp, "document.body.dataset.jsonCodeReady==='1'"));
    await sleep(500);
    const codeOk = await evalExpr(cdp, `(async () => {
      const ed = window.__DT_JSON_EDITOR__;
      const obj = JSON.parse(ed.getValue());
      obj.colors = { start: '#ff00aa', end: '#00ffaa', alphaStart: 0.7, alphaEnd: 0.5 };
      obj.lifetime = [0.5, 1.5]; obj.size = [0.4, 0.9]; obj.emitRate = 33; obj.maxParticles = 150;
      obj.direction = [0, 1, 0]; obj.spread = 30; obj.gravity = [0, 0.5, 0]; obj.blendMode = 'additive';
      ed.setValue(JSON.stringify(obj, null, 2));
      await ed.apply();
      const S = window.__DT_STUDIO__;
      const fx = S.state.scene.effects.find(x => x.id === ${JSON.stringify(newFxId)});
      return { closed: !window.__DT_JSON_EDITOR__, fx: JSON.parse(JSON.stringify(fx)), st: S.editor.effectsEngine.state(${JSON.stringify(newFxId)}) };
    })()`);
    check('代码模式全参数正例应用成功（弹窗关闭 + 预览同步）',
      codeOk.closed === true && codeOk.fx?.emitRate === 33 && codeOk.fx?.maxParticles === 150
      && codeOk.st?.emitRate === 33 && codeOk.st?.capacity === 150 && codeOk.st?.color1 === '#ff00aa'
      && codeOk.st?.color2 === '#00ffaa' && codeOk.st?.minLifeTime === 0.5 && codeOk.st?.maxLifeTime === 1.5
      && codeOk.st?.blendMode === 'additive' && codeOk.st?.neutralTexture === true,
      JSON.stringify({ closed: codeOk.closed, rate: codeOk.st?.emitRate, cap: codeOk.st?.capacity, c1: codeOk.st?.color1 }));

    // 代码模式负例集合
    const codeNeg = async (mutExpr, name, pattern) => {
      await click(cdp, card + '[data-testid="fx-code"]');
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
        const fx = S.state.scene.effects.find(x => x.id === ${JSON.stringify(newFxId)});
        return { open: !!window.__DT_JSON_EDITOR__, text: JSON.stringify(errs), rate: fx.emitRate };
      })()`);
      check(name, out.open === true && new RegExp(pattern).test(out.text) && out.rate === 33, out.text.slice(0, 200));
      await evalExpr(cdp, `(() => window.__DT_JSON_EDITOR__?.close())()`);
      await sleep(300);
    };
    await codeNeg('obj.lifetime = [2, 1];', '代码模式负例：lifetime 反向被拒', 'lifetime 最小值不能大于最大值');
    await codeNeg('obj.size = [2, 1];', '代码模式负例：size 反向被拒', 'size 最小值不能大于最大值');
    await codeNeg('obj.direction = [0, 0, 0];', '代码模式负例：direction 零向量被拒', 'direction 不能为零向量');
    await codeNeg('obj.blendMode = "screen";', '代码模式负例：blendMode 非法被 schema 拒', 'blendMode|enum|screen');
    await codeNeg('obj.unknownField = 1;', '代码模式负例：未知字段被 schema 拒', 'additional properties|unknownField|不允许');
    await codeNeg('obj.node = "ghost01";', '代码模式负例：挂载节点不存在被拒', '挂载节点不存在');
    await codeNeg('obj.id = "fx-renamed";', '代码模式负例：id 不可修改', 'id 不可');

    // 质量档位：low → 预览容量/发射率减半，且不写入 scene.json
    await setInput(cdp, '[data-testid="fx-quality"]', 'low');
    await sleep(700);
    await screenshot(cdp, 'p4m2-fx-studio-quality-low.png');
    const low = await evalExpr(cdp, `(() => {
      const S = window.__DT_STUDIO__; const b = document.body.dataset;
      const st = (id) => S.editor.effectsEngine.state(id);
      return {
        ds: b.fxQuality, stateQuality: S.state.fxQuality,
        inScene: JSON.stringify(S.state.scene).includes('fxQuality'),
        flow: st('fx-flow'), plume: st('fx-plume'), mist: st('fx-mist'), added: st(${JSON.stringify(newFxId)}),
        effects: b.effects, ok: S.state.validation.ok,
      };
    })()`);
    check('预览质量 low：dataset + 容量/发射率减半（flow 300/30 · plume 400/18）',
      low.ds === 'low' && low.stateQuality === 'low' && low.effects === '5'
      && low.flow?.capacity === 300 && low.flow?.emitRate === 30
      && low.plume?.capacity === 400 && low.plume?.emitRate === 18
      && low.mist?.capacity === 250 && low.mist?.emitRate === 12
      && low.added?.capacity === 75 && low.added?.emitRate === 16.5,
      JSON.stringify({ ds: low.ds, flow: [low.flow?.capacity, low.flow?.emitRate], plume: [low.plume?.capacity, low.plume?.emitRate], added: [low.added?.capacity, low.added?.emitRate] }));
    check('预览质量不写入 scene.json（仅编辑视口）', low.inScene === false && low.ok === true, JSON.stringify({ inScene: low.inScene, ok: low.ok }));

    await setInput(cdp, '[data-testid="fx-quality"]', 'high');
    await sleep(600);
    const high = await evalExpr(cdp, `(() => {
      const S = window.__DT_STUDIO__;
      return { ds: document.body.dataset.fxQuality, flow: S.editor.effectsEngine.state('fx-flow'), added: S.editor.effectsEngine.state(${JSON.stringify(newFxId)}) };
    })()`);
    check('预览质量回 high：容量/发射率恢复（flow 600/60）',
      high.ds === 'high' && high.flow?.capacity === 600 && high.flow?.emitRate === 60 && high.added?.capacity === 150 && high.added?.emitRate === 33,
      JSON.stringify({ ds: high.ds, flow: [high.flow?.capacity, high.flow?.emitRate], added: [high.added?.capacity, high.added?.emitRate] }));

    // 事件面板：effect 动作 UI
    check('切换到事件页', await clickTab(cdp, '事件'));
    await sleep(700);
    const evtUi = await evalExpr(cdp, `(() => {
      const cards = Array.from(document.querySelectorAll('.card'));
      const alarm = cards.find(c => c.querySelector('input.mono')?.value === 'evt-alarm-pulse');
      if (!alarm) return { found: false };
      const sel = (t) => alarm.querySelector('[data-testid="' + t + '"]');
      return {
        found: true,
        id: sel('action-effect-id')?.value, enabled: sel('action-effect-enabled')?.value,
        burst: sel('action-effect-burst')?.value,
        options: sel('action-effect-id')?.options.length,
        addBtns: document.querySelectorAll('[data-testid="add-effect-action"]').length,
      };
    })()`);
    check('事件 effect 动作 UI 回显（fx-pulse / on / burst 12 / 6 个特效可选）',
      evtUi.found && evtUi.id === 'fx-pulse' && evtUi.enabled === 'on' && String(evtUi.burst) === '12'
      && evtUi.options === 7 && evtUi.addBtns >= 5,
      JSON.stringify(evtUi));

    const lastAdd = await evalExpr(cdp, `(() => {
      const btns = document.querySelectorAll('[data-testid="add-effect-action"]');
      btns[btns.length - 1].click();
      return btns.length;
    })()`);
    await sleep(500);
    const evtBad = await evalExpr(cdp, `(() => {
      const S = window.__DT_STUDIO__;
      return { ok: S.state.validation.ok, errs: S.state.validation.errors.map(e => e.path + ' ' + e.message) };
    })()`);
    check('事件「+ 粒子特效」空引用被校验拒绝',
      lastAdd >= 5 && evtBad.ok === false && evtBad.errs.some((e) => /effect 动作缺少 effect/.test(e)),
      JSON.stringify(evtBad.errs).slice(0, 200));
    const evtFixed = await evalExpr(cdp, `(async () => {
      const sels = document.querySelectorAll('[data-testid="action-effect-id"]');
      const el = sels[sels.length - 1];
      el.value = 'fx-burst';
      el.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(r => setTimeout(r, 500));
      const S = window.__DT_STUDIO__;
      const evts = S.state.scene.events;
      const last = evts[evts.length - 1];
      return { ok: S.state.validation.ok, errs: S.state.validation.errors.map(e => e.message), effect: last.actions[last.actions.length - 1].effect };
    })()`);
    check('事件 effect 动作选择特效后校验通过', evtFixed.ok === true && evtFixed.effect === 'fx-burst', JSON.stringify(evtFixed));

    // 编排面板：effect 动作 UI（valueExpr / 区间）
    check('切换到编排页', await clickTab(cdp, '编排'));
    await sleep(700);
    await click(cdp, '[data-orch="orch-rpm-flow"]');
    await sleep(600);
    const orchUi = await evalExpr(cdp, `(() => {
      const ed = document.querySelector('[data-testid="orch-editor"]');
      if (!ed) return { found: false };
      const ids = Array.from(ed.querySelectorAll('[data-testid="orch-effect-id"]')).map(e => e.value);
      const params = Array.from(ed.querySelectorAll('[data-testid="orch-effect-param"]')).map(e => e.value);
      const exprs = Array.from(ed.querySelectorAll('[data-testid="orch-effect-value-expr"]')).map(e => e.value);
      return { found: true, ids, params, exprs, add: !!ed.querySelector('[data-testid="orch-add-effect"]'), rows: document.querySelectorAll('[data-testid="orch-list"] .orch-row').length };
    })()`);
    check('编排 effect 动作 UI（2 个映射动作 / intensity+emitRate / valueExpr 回显）',
      orchUi.found && orchUi.rows === 3 && orchUi.add && JSON.stringify(orchUi.ids) === '["fx-flow","fx-flow"]'
      && JSON.stringify(orchUi.params) === '["intensity","emitRate"]'
      && orchUi.exprs.every((e) => e === "telemetry['Pump-01'].rpm"),
      JSON.stringify(orchUi));
    await screenshot(cdp, 'p4m2-fx-studio-orch.png');

    await click(cdp, '[data-testid="orch-editor"] [data-testid="orch-add-effect"]');
    await sleep(500);
    const orchBad = await evalExpr(cdp, `(() => {
      const S = window.__DT_STUDIO__;
      return { ok: S.state.validation.ok, errs: S.state.validation.errors.map(e => e.path + ' ' + e.message) };
    })()`);
    check('编排「+ 粒子特效」空引用被校验拒绝',
      orchBad.ok === false && orchBad.errs.some((e) => /effect 动作缺少 effect/.test(e)), JSON.stringify(orchBad.errs).slice(0, 200));
    const orchFixed = await evalExpr(cdp, `(async () => {
      const ed = document.querySelector('[data-testid="orch-editor"]');
      const sels = ed.querySelectorAll('[data-testid="orch-effect-id"]');
      const el = sels[sels.length - 1];
      el.value = 'fx-mist';
      el.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(r => setTimeout(r, 500));
      const S = window.__DT_STUDIO__;
      const o = S.state.scene.orchestrations.find(x => x.id === 'orch-rpm-flow');
      return { ok: S.state.validation.ok, errs: S.state.validation.errors.map(e => e.message), effect: o.actions[o.actions.length - 1].effect };
    })()`);
    check('编排 effect 动作选择特效后校验通过', orchFixed.ok === true && orchFixed.effect === 'fx-mist', JSON.stringify(orchFixed));

    // ================= 服务端语义校验（与前端同一底线） =================
    const sceneJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'viewer', 'public', 'scenes', SCENE_FILE), 'utf8'));
    const validateApi = async (scene) => {
      const res = await fetch('http://127.0.0.1:5190/api/scene/validate', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scene }),
      });
      return { status: res.status, ...(await res.json()) };
    };
    const clone = () => JSON.parse(JSON.stringify(sceneJson));
    const good = await validateApi(clone());
    check('服务端校验正例（effects-demo valid，无错误/警告）',
      good.status === 200 && good.valid === true && good.errors.length === 0, JSON.stringify({ valid: good.valid, errs: good.errors.length }));

    const negCases = [
      ['event effect 悬空引用', (s) => { s.events.find(e => e.id === 'evt-alarm-pulse').actions[0].effect = 'fx-ghost'; }, '引用的粒子特效不存在'],
      ['lifetime 反向', (s) => { s.effects.find(f => f.id === 'fx-flow').lifetime = [3, 1]; }, 'lifetime 最小值不能大于最大值'],
      ['direction 零向量', (s) => { s.effects.find(f => f.id === 'fx-flow').direction = [0, 0, 0]; }, 'direction 不能为零向量'],
      ['特效 id 重复', (s) => { s.effects.push(JSON.parse(JSON.stringify(s.effects[0]))); }, '特效 id 重复'],
      ['编排 effect 缺少 effect', (s) => { s.orchestrations[0].actions.push({ type: 'effect' }); }, "effect 动作缺少 effect|required property 'effect'"],
      ['特效挂载节点不存在', (s) => { s.effects.find(f => f.id === 'fx-mist').node = 'ghost-node'; }, '特效挂载节点不存在'],
    ];
    for (const [name, mut, pattern] of negCases) {
      const s = clone();
      mut(s);
      const r = await validateApi(s);
      check(`服务端负例：${name}被拒`, r.valid === false && r.errors.some((e) => new RegExp(pattern).test(e.message)),
        JSON.stringify(r.errors).slice(0, 200));
    }
    const saveBad = clone();
    saveBad.effects.find((f) => f.id === 'fx-flow').lifetime = [3, 1];
    const saveRes = await fetch('http://127.0.0.1:5190/api/scene', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ file: 'fx-verify-should-not-exist.scene.json', scene: saveBad }),
    });
    const saveData = await saveRes.json().catch(() => ({}));
    const leaked = fs.existsSync(path.join(ROOT, 'viewer', 'public', 'scenes', 'fx-verify-should-not-exist.scene.json'));
    check('保存 API 拒绝非法场景（400，未写盘）', saveRes.status === 400 && saveData.ok === false && !leaked,
      JSON.stringify({ status: saveRes.status, error: saveData.error, leaked }));

    // ================= Runtime（high） =================
    await cdp.send('Page.navigate', { url: VIEWER });
    check('Runtime 加载', await waitFor(cdp, "!!window.__DT_RUNTIME__ && window.__DT_RUNTIME__?.scene?.isReady?.() === true"), VIEWER);
    // 先冻结编排并按 scene.json 重建，验证静态参数落地（随后再开启做数据驱动验证）
    await evalExpr(cdp, `(() => {
      const R = window.__DT_RUNTIME__;
      R.orchestration.orchestrations.forEach(o => { o.enabled = false; });
      R.aux.effects.apply(R.sceneJson, R.roots);
      return true;
    })()`);
    await sleep(2600);

    const init = await evalExpr(cdp, RT_INFO('fx-flow'));
    const byId = (arr, id) => arr.find((s) => s.id === id) || null;
    check('Runtime 初始 dataset（4 生效 / 5 状态 / high / 类型序列）',
      init.ds.effects === 4 && init.states.length === 5 && init.ds.quality === 'high'
      && init.ds.types === 'flow,smokePlume,spark,steam',
      JSON.stringify(init.ds));
    const flow = byId(init.states, 'fx-flow');
    check('fx-flow 参数落地（60/s · 600 · additive · 中性贴图 · 冷蓝渐变）',
      flow?.active && flow?.started && flow?.emitRate === 60 && flow?.capacity === 600 && flow?.blendMode === 'additive'
      && flow?.neutralTexture === true && flow?.color1 === '#8feaff' && flow?.color2 === '#2f9bff'
      && flow?.minLifeTime === 0.6 && flow?.maxLifeTime === 1.1 && flow?.minSize === 0.08 && flow?.maxSize === 0.16
      && JSON.stringify(flow?.gravity) === '[0,0,0]',
      JSON.stringify({ rate: flow?.emitRate, cap: flow?.capacity, c1: flow?.color1, life: [flow?.minLifeTime, flow?.maxLifeTime], size: [flow?.minSize, flow?.maxSize] }));
    check('fx-flow 方向锥沿 +x（direction1/2 x>0.7，半角 18°）',
      flow?.direction1?.[0] > 0.7 && flow?.direction2?.[0] > 0.7
      && Math.abs(flow?.direction1?.[1] ?? 9) < 0.6 && Math.abs(flow?.direction2?.[1] ?? 9) < 0.6,
      JSON.stringify({ d1: flow?.direction1, d2: flow?.direction2 }));
    const plume = byId(init.states, 'fx-plume');
    const mist = byId(init.states, 'fx-mist');
    const burstFx = byId(init.states, 'fx-burst');
    const pulse = byId(init.states, 'fx-pulse');
    check('fx-plume / fx-mist 参数落地（standard 混合 · 36/s · 24/s，显式 emitRate 优先于 intensity）',
      plume?.blendMode === 'standard' && plume?.emitRate === 36 && plume?.capacity === 800
      && plume?.maxLifeTime === 4.6 && mist?.blendMode === 'standard' && mist?.emitRate === 24
      && mist?.capacity === 500 && mist?.intensity === 0.9,
      JSON.stringify({ plume: [plume?.emitRate, plume?.capacity, plume?.blendMode], mist: [mist?.emitRate, mist?.capacity, mist?.intensity] }));
    check('fx-burst 发射率 0（仅 burst）+ fx-pulse 延迟构建',
      burstFx?.emitRate === 0 && burstFx?.capacity === 300 && burstFx?.active === true
      && pulse?.active === false && pulse?.enabled === false && pulse?.pending === true && pulse?.emitRate === null,
      JSON.stringify({ burst: [burstFx?.emitRate, burstFx?.capacity], pulse: [pulse?.active, pulse?.pending] }));

    const live0 = await evalExpr(cdp, `(() => {
      const R = window.__DT_RUNTIME__;
      const c = (id) => { const r = R.aux.effects.records.find(x => x.id === id); return r?.ps ? r.ps.getActiveCount() : -1; };
      return { flow: c('fx-flow'), plume: c('fx-plume'), mist: c('fx-mist'), burst: c('fx-burst') };
    })()`);
    check('粒子真实存活（flow/plume/mist > 10，burst=0）',
      live0.flow > 10 && live0.plume > 10 && live0.mist > 5 && live0.burst === 0, JSON.stringify(live0));

    await screenshot(cdp, 'p4m2-fx-runtime.png');
    const luma = pngLumaStats(fs.readFileSync(path.join(LOGS, 'p4m2-fx-runtime.png')), { x0: 0.38, y0: 0.40, x1: 0.62, y1: 0.62 });
    check('Runtime 3D 画布非黑屏', luma.brightFrac > 0.01 && luma.mean > 9, JSON.stringify(luma));

    // 激活开关：enabled:false → 运行时构建
    const enabled = await evalExpr(cdp, `(() => {
      const R = window.__DT_RUNTIME__;
      const ok = R.aux.effects.setEnabled('fx-pulse', true);
      const rec = R.aux.effects.records.find(r => r.id === 'fx-pulse');
      return { ok, ds: document.body.dataset.effects, st: R.aux.effects.state('fx-pulse'), live: rec.ps.getActiveCount() };
    })()`);
    check('setEnabled 激活延迟构建特效（5 生效 / 16/s · 240 上限）',
      enabled.ok === true && enabled.ds === '5' && enabled.st?.active === true && enabled.st?.pending === false
      && enabled.st?.started === true && enabled.st?.emitRate === 16 && enabled.st?.capacity === 240,
      JSON.stringify({ ok: enabled.ok, ds: enabled.ds, rate: enabled.st?.emitRate, cap: enabled.st?.capacity }));

    // burst：瞬时发射 + manualEmitCount 复位（发射率 0 的特效）
    const burst1 = await evalExpr(cdp, `(() => {
      const R = window.__DT_RUNTIME__;
      const before = { bursts: +document.body.dataset.fxBursts, particles: +document.body.dataset.fxBurstParticles };
      const n = R.aux.effects.burst('fx-burst', 25);
      const rec = R.aux.effects.records.find(r => r.id === 'fx-burst');
      return { n, before, after: { bursts: +document.body.dataset.fxBursts, particles: +document.body.dataset.fxBurstParticles }, st: R.aux.effects.state('fx-burst'), manual: rec.ps.manualEmitCount };
    })()`);
    check('burst 一次性发射 25（全局与单特效计数递增）',
      burst1.n === 25 && burst1.after.bursts === burst1.before.bursts + 1
      && burst1.after.particles === burst1.before.particles + 25
      && burst1.st?.bursts === 1 && burst1.st?.burstParticles === 25,
      JSON.stringify({ n: burst1.n, before: burst1.before, after: burst1.after, st: [burst1.st?.bursts, burst1.st?.burstParticles] }));
    await sleep(120);
    const burstLive = await evalExpr(cdp, `(() => {
      const R = window.__DT_RUNTIME__;
      const rec = R.aux.effects.records.find(r => r.id === 'fx-burst');
      return { live: rec.ps.getActiveCount(), manual: rec.ps.manualEmitCount, rate: rec.ps.emitRate, reset: rec.resetManualAtTick };
    })()`);
    check('burst 粒子已生成且 manualEmitCount 复位 -1（不停留在手动模式）',
      burstLive.live >= 15 && burstLive.manual === -1 && burstLive.rate === 0 && burstLive.reset === 0,
      JSON.stringify(burstLive));
    await sleep(1300);
    const burstDecay = await evalExpr(cdp, `(() => {
      const R = window.__DT_RUNTIME__;
      const rec = R.aux.effects.records.find(r => r.id === 'fx-burst');
      return { live: rec.ps.getActiveCount(), rate: rec.ps.emitRate };
    })()`);
    check('发射率 0 的特效 burst 后粒子自然衰减（不持续发射）',
      burstDecay.live <= 3 && burstDecay.rate === 0, JSON.stringify(burstDecay));

    // 连续发射器 burst 后仍持续发射
    const pulseBurst = await evalExpr(cdp, `(() => {
      const R = window.__DT_RUNTIME__;
      const n = R.aux.effects.burst('fx-pulse', 12);
      return { n, st: R.aux.effects.state('fx-pulse') };
    })()`);
    await sleep(1200);
    const pulseLive = await evalExpr(cdp, `(() => {
      const R = window.__DT_RUNTIME__;
      const rec = R.aux.effects.records.find(r => r.id === 'fx-pulse');
      return { live: rec.ps.getActiveCount(), manual: rec.ps.manualEmitCount, rate: rec.ps.emitRate };
    })()`);
    check('连续发射器 burst 后恢复持续发射（16/s，粒子存活）',
      pulseBurst.n === 12 && pulseBurst.st?.burstParticles === 12 && pulseLive.manual === -1
      && pulseLive.rate === 16 && pulseLive.live > 5,
      JSON.stringify({ n: pulseBurst.n, live: pulseLive.live, manual: pulseLive.manual, rate: pulseLive.rate }));

    // setParam：颜色 / 强度
    const param = await evalExpr(cdp, `(() => {
      const R = window.__DT_RUNTIME__;
      const a = R.aux.effects.setParam('fx-flow', 'color', '#ff3366');
      const b = R.aux.effects.setParam('fx-flow', 'colorEnd', '#33ff99');
      const c = R.aux.effects.setParam('fx-flow', 'intensity', 2);
      return { a, b, c, st: R.aux.effects.state('fx-flow') };
    })()`);
    check('setParam 改色/改强度（color1/color2 + intensity 2，显式 emitRate 仍优先）',
      param.a === true && param.b === true && param.c === true
      && param.st?.color1 === '#ff3366' && param.st?.color2 === '#33ff99'
      && param.st?.intensity === 2 && param.st?.emitRate === 60,
      JSON.stringify({ c1: param.st?.color1, c2: param.st?.color2, it: param.st?.intensity, rate: param.st?.emitRate }));

    // runAction：param 映射
    const mapped = await evalExpr(cdp, `(() => {
      const R = window.__DT_RUNTIME__;
      const r1 = R.aux.effects.runAction({ type: 'effect', effect: 'fx-flow', param: 'intensity', value: 1025, min: 800, max: 1100, outMin: 0.4, outMax: 2 });
      const s1 = R.aux.effects.state('fx-flow');
      const r2 = R.aux.effects.runAction({ type: 'effect', effect: 'fx-flow', param: 'emitRate', value: 950, min: 800, max: 1100, outMin: 20, outMax: 180 });
      const s2 = R.aux.effects.state('fx-flow');
      const cold = R.aux.effects.runAction({ type: 'effect', effect: 'fx-plume', param: 'color', value: 45, min: 45, max: 85 });
      const c1 = R.aux.effects.state('fx-plume').color1;
      R.aux.effects.runAction({ type: 'effect', effect: 'fx-plume', param: 'color', value: 65, min: 45, max: 85 });
      const c2 = R.aux.effects.state('fx-plume').color1;
      R.aux.effects.runAction({ type: 'effect', effect: 'fx-plume', param: 'color', value: 85, min: 45, max: 85 });
      const c3 = R.aux.effects.state('fx-plume').color1;
      const ghost = R.aux.effects.runAction({ type: 'effect', effect: 'fx-ghost', burst: 10 });
      return { r1, r2, cold, ghost, i: s1.intensity, rate1: s1.emitRate, rate2: s2.emitRate, c1, c2, c3 };
    })()`);
    check('runAction rpm→强度映射（1025 → 1.6；显式 emitRate 60 仍优先）',
      mapped.r1 === true && Math.abs(mapped.i - 1.6) < 0.001 && mapped.rate1 === 60,
      JSON.stringify({ it: mapped.i, rate: mapped.rate1 }));
    check('runAction rpm→发射率映射（950 → 100/s）',
      mapped.r2 === true && Math.abs(mapped.rate2 - 100) < 0.01, JSON.stringify({ rate: mapped.rate2 }));
    check('runAction 温度→颜色三档（冷蓝 #3aa0ff / 暖黄 #ffd24a / 热红 #ff3b1f）',
      mapped.cold === true && mapped.c1 === heatColor(0) && mapped.c2 === heatColor(0.5) && mapped.c3 === heatColor(1),
      JSON.stringify({ c1: mapped.c1, c2: mapped.c2, c3: mapped.c3 }));
    check('runAction 引用不存在特效返回 false（不抛异常）', mapped.ghost === false);

    // 开启编排 → 遥测驱动（事件 + 编排）
    await evalExpr(cdp, `(() => { window.__DT_RUNTIME__.orchestration.orchestrations.forEach(o => { o.enabled = true; }); return true; })()`);
    await sleep(300);
    const alarmOn = await evalExpr(cdp, `(async () => {
      const R = window.__DT_RUNTIME__;
      const before = R.aux.effects.state('fx-pulse');
      R.aux.effects.setEnabled('fx-pulse', false);
      window.postMessage({ type: 'tb-telemetry', entities: { 'Motor-01': { alarm: true, rpm: 1500, temperature: 85 } } }, '*');
      await new Promise(r => setTimeout(r, 120));
      const rec = R.aux.effects.records.find(r => r.id === 'fx-pulse');
      return {
        beforeBursts: before.burstParticles, st: R.aux.effects.state('fx-pulse'),
        ds: +document.body.dataset.effects, live: rec?.ps ? rec.ps.getActiveCount() : -1,
        log: R.events.scriptLog.length,
      };
    })()`);
    check('遥测告警上升沿 → 事件 effect 动作激活 + burst 12 + 改色',
      alarmOn.ds === 5 && alarmOn.st?.active === true && alarmOn.st?.enabled === true
      && alarmOn.st?.burstParticles >= alarmOn.beforeBursts + 12 && alarmOn.st?.color1 === '#ff3b1f' && alarmOn.live > 0,
      JSON.stringify({ ds: alarmOn.ds, active: alarmOn.st?.active, bp: alarmOn.st?.burstParticles, before: alarmOn.beforeBursts, c1: alarmOn.st?.color1, live: alarmOn.live }));

    const alarmOff = await evalExpr(cdp, `(async () => {
      const R = window.__DT_RUNTIME__;
      window.postMessage({ type: 'tb-telemetry', entities: { 'Motor-01': { alarm: false, rpm: 1450, temperature: 60 } } }, '*');
      await new Promise(r => setTimeout(r, 150));
      return { st: R.aux.effects.state('fx-pulse'), ds: +document.body.dataset.effects };
    })()`);
    check('遥测告警恢复 → 事件 effect 动作关闭特效（4 生效）',
      alarmOff.st?.active === false && alarmOff.st?.enabled === false && alarmOff.ds === 4,
      JSON.stringify({ active: alarmOff.st?.active, enabled: alarmOff.st?.enabled, ds: alarmOff.ds }));

    const driven = await evalExpr(cdp, `(async () => {
      const R = window.__DT_RUNTIME__;
      window.postMessage({ type: 'tb-telemetry', entities: {
        'Pump-01': { rpm: 1050, temperature: 70, alarm: false },
        'Motor-01': { rpm: 1450, temperature: 85, alarm: false },
      } }, '*');
      await new Promise(r => setTimeout(r, 120));
      const snap = R.bindingEngine.allValues();
      return {
        flow: R.aux.effects.state('fx-flow'), plume: R.aux.effects.state('fx-plume'),
        pump: snap['Pump-01'] || null, motor: snap['Motor-01'] || null,
        logs: R.orchestration.logs.slice(-8).map(l => ({ o: l.orchestration, ok: l.ok })),
      };
    })()`);
    const rpm = Number(driven.pump?.rpm);
    const kRpm = Math.max(0, Math.min(1, (rpm - 800) / 300));
    const expIt = 0.4 + 1.6 * kRpm;
    const expRate = 20 + 160 * kRpm;
    const temp = Number(driven.motor?.temperature);
    const expColor = heatColor((temp - 45) / 40);
    check('遥测编排 rpm→flow 强度/发射率（valueExpr 动态映射）',
      Number.isFinite(rpm) && Math.abs((driven.flow?.intensity ?? -1) - expIt) < 0.02
      && Math.abs((driven.flow?.emitRate ?? -1) - expRate) < 0.5
      && driven.logs.some((l) => l.o === 'orch-rpm-flow' && l.ok === true),
      JSON.stringify({ rpm, it: driven.flow?.intensity, expIt: +expIt.toFixed(3), rate: driven.flow?.emitRate, expRate: +expRate.toFixed(2) }));
    check('遥测编排 温度→plume 颜色（冷蓝/暖黄/热红渐变）',
      Number.isFinite(temp) && driven.plume?.color1 === expColor && driven.plume?.neutralTexture === true
      && driven.logs.some((l) => l.o === 'orch-temp-plume-color' && l.ok === true),
      JSON.stringify({ temp, c1: driven.plume?.color1, exp: expColor }));

    const custom = await evalExpr(cdp, `(async () => {
      const R = window.__DT_RUNTIME__;
      const before = R.aux.effects.state('fx-burst').burstParticles;
      const runs = R.orchestration.handleCustom('fx-burst');
      await new Promise(r => setTimeout(r, 120));
      return { runs, before, st: R.aux.effects.state('fx-burst'), ds: +document.body.dataset.fxBurstParticles };
    })()`);
    check('编排 custom 触发 → effect burst 40',
      custom.runs >= 1 && custom.st?.burstParticles >= custom.before + 40,
      JSON.stringify({ runs: custom.runs, before: custom.before, bp: custom.st?.burstParticles }));

    // 点击事件 → 脚本沙箱 ctx.effect（冻结编排，避免演示遥测覆盖脚本刚写入的参数）
    await evalExpr(cdp, `(() => { window.__DT_RUNTIME__.orchestration.orchestrations.forEach(o => { o.enabled = false; }); return true; })()`);
    const script = await evalExpr(cdp, `(async () => {
      const R = window.__DT_RUNTIME__;
      const before = { burst: R.aux.effects.state('fx-burst').burstParticles, flow: R.aux.effects.state('fx-flow').intensity };
      const mesh = R.roots.get('motor01').getChildMeshes()[0];
      R.events.handleClick({ pickedMesh: mesh });
      const t0 = Date.now();
      while (Date.now() - t0 < 6000) {
        const log = R.events.scriptLog.filter(l => l.event && l.event.type === 'click' && l.event.node === 'motor01').pop();
        if (log) {
          const toast = document.getElementById('toast');
          return {
            ok: log.ok, error: log.error, actions: (log.actions || []).map(a => a.type + ':' + (a.effect || '')),
            burst: R.aux.effects.state('fx-burst'), flow: R.aux.effects.state('fx-flow'), mist: R.aux.effects.state('fx-mist'),
            toast: toast ? toast.textContent : '', before,
          };
        }
        await new Promise(r => setTimeout(r, 25));
      }
      return { ok: false, error: 'timeout', before };
    })()`);
    check('点击事件脚本 ctx.effect：burst 60 + 气流强度 1.9 + 蒸汽变色',
      script.ok === true && script.burst?.burstParticles >= script.before.burst + 60
      && Math.abs((script.flow?.intensity ?? 0) - 1.9) < 0.001
      && script.mist?.color1 === '#ffd24a' && script.mist?.color2 === '#ff731f'
      && (script.actions || []).filter((a) => a.startsWith('effect:')).length === 3,
      JSON.stringify({ ok: script.ok, err: script.error, actions: script.actions, bp: script.burst?.burstParticles, it: script.flow?.intensity, c1: script.mist?.color1 }));
    check('脚本 ctx.toast 提示可见', /粒子脚本/.test(script.toast || ''), String(script.toast).slice(0, 80));

    await sleep(600);
    await screenshot(cdp, 'p4m2-fx-runtime-driven.png');
    const lumaDriven = pngLumaStats(fs.readFileSync(path.join(LOGS, 'p4m2-fx-runtime-driven.png')), { x0: 0.38, y0: 0.40, x1: 0.62, y1: 0.62 });
    check('数据驱动后画布仍正常渲染', lumaDriven.brightFrac > 0.01 && lumaDriven.mean > 9, JSON.stringify(lumaDriven));

    // ================= Runtime（?fxQuality=low） =================
    await cdp.send('Page.navigate', { url: VIEWER_LOW });
    check('Runtime 低质量档位加载', await waitFor(cdp, "!!window.__DT_RUNTIME__ && window.__DT_RUNTIME__?.scene?.isReady?.() === true"), VIEWER_LOW);
    await evalExpr(cdp, `(() => {
      const R = window.__DT_RUNTIME__;
      R.orchestration.orchestrations.forEach(o => { o.enabled = false; });
      R.aux.effects.apply(R.sceneJson, R.roots);
      return true;
    })()`);
    await sleep(2200);
    const lowRt = await evalExpr(cdp, RT_INFO('fx-flow'));
    const lf = byId(lowRt.states, 'fx-flow');
    const lp = byId(lowRt.states, 'fx-plume');
    const lb = byId(lowRt.states, 'fx-burst');
    const lm = byId(lowRt.states, 'fx-mist');
    check('?fxQuality=low：dataset + 容量/发射率减半（flow 300/30 · plume 400/18 · burst 150/0）',
      lowRt.ds.quality === 'low' && lowRt.ds.effects === 4 && lowRt.states.length === 5
      && lf?.capacity === 300 && lf?.emitRate === 30 && lp?.capacity === 400 && lp?.emitRate === 18
      && lb?.capacity === 150 && lb?.emitRate === 0 && lm?.capacity === 250 && lm?.emitRate === 12,
      JSON.stringify({ q: lowRt.ds.quality, flow: [lf?.capacity, lf?.emitRate], plume: [lp?.capacity, lp?.emitRate], burst: [lb?.capacity, lb?.emitRate] }));
    const lowLive = await evalExpr(cdp, `(() => {
      const R = window.__DT_RUNTIME__;
      const c = (id) => { const r = R.aux.effects.records.find(x => x.id === id); return r?.ps ? r.ps.getActiveCount() : -1; };
      return { flow: c('fx-flow'), plume: c('fx-plume') };
    })()`);
    check('低档位仍正常发射粒子（flow/plume 存活 > 5）', lowLive.flow > 5 && lowLive.plume > 5, JSON.stringify(lowLive));
    const backHigh = await evalExpr(cdp, `(() => {
      const R = window.__DT_RUNTIME__;
      const q = R.aux.effects.setQuality('high');
      return { q, ds: document.body.dataset.fxQuality, flow: R.aux.effects.state('fx-flow') };
    })()`);
    check('运行时 setQuality(high) 恢复（600/60）',
      backHigh.q === 'high' && backHigh.ds === 'high' && backHigh.flow?.capacity === 600 && backHigh.flow?.emitRate === 60,
      JSON.stringify({ q: backHigh.q, cap: backHigh.flow?.capacity, rate: backHigh.flow?.emitRate }));
    await screenshot(cdp, 'p4m2-fx-runtime-low.png');
    const lumaLow = pngLumaStats(fs.readFileSync(path.join(LOGS, 'p4m2-fx-runtime-low.png')), { x0: 0.38, y0: 0.40, x1: 0.62, y1: 0.62 });
    check('低档位画布非黑屏', lumaLow.brightFrac > 0.01 && lumaLow.mean > 9, JSON.stringify(lumaLow));

    check('全程无页面异常 / console.error', pageErrors.length === 0, JSON.stringify(pageErrors.slice(0, 5)).slice(0, 400));
  } catch (err) {
    failures += 1;
    console.error('FATAL', err);
    try {
      if (cdp) await screenshot(cdp, 'p4m2-fx-fatal.png');
    } catch { /* ignore */ }
  } finally {
    try { chrome.kill(); } catch { /* 已退出 */ }
    await sleep(600);
    fs.rmSync(PROFILE, { recursive: true, force: true });
  }

  console.log(`\n结果：${results.length - failures}/${results.length} 通过，失败 ${failures}`);
  console.log('截图目录：' + LOGS);
  fs.writeFileSync(path.join(LOGS, 'verify-effects-summary.txt'),
    results.map((r) => `${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  · ' + r.detail : ''}`).join('\n')
    + `\n\n结果：${results.length - failures}/${results.length} 通过，失败 ${failures}\n`);
  process.exit(failures ? 1 : 0);
})();