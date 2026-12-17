// P4-M2 动画时间线 E2E：无头 Chrome 驱动 Studio 编辑 + Runtime 播放，截图与断言。
// 运行：node tools/verify/verify-animation.mjs
// 前置：Studio 5190、Viewer 5180 已启动；animation-demo.scene.json 与 /models/pulse.gltf 已存在。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { setupStudioAuth, setCdpCookie } from './lib/studio-auth.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOGS = path.join(ROOT, 'logs');
const PROFILE = path.join(LOGS, 'chrome-p4m2');
const PORT = 9223;
const STUDIO = 'http://127.0.0.1:5190/?scene=animation-demo.scene.json';
const VIEWER = 'http://127.0.0.1:5180/?demo=1&scene=/scenes/animation-demo.scene.json';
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
  const ok = await evalExpr(cdp, `(() => { const b=Array.from(document.querySelectorAll('.tabs button, .tabbar button, nav button, button')).find(x=>x.textContent.trim()===${JSON.stringify(label)}); if(!b) return false; b.click(); return true; })()`);
  await sleep(450);
  return ok;
}

async function setInput(cdp, selector, value, event = 'change') {
  return evalExpr(cdp, `(() => { const el=document.querySelector(${JSON.stringify(selector)}); if(!el) return false; el.value=${JSON.stringify(String(value))}; el.dispatchEvent(new Event('${event}',{bubbles:true})); return true; })()`);
}

const PREVIEW_DS = `document.body.dataset.animationPreview`;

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

    // ---------- Studio ----------
    await cdp.send('Page.navigate', { url: STUDIO });
    check('Studio 加载', await waitFor(cdp, "document.body.dataset.studioReady==='1'"), STUDIO);
    await sleep(2600);

    const base = await evalExpr(cdp, `(() => {
      const s=window.__DT_STUDIO__; const sc=s.state.scene;
      const anims=sc.animations||[];
      return {
        version: sc.version, count: anims.length,
        tracks: anims.reduce((n,a)=>n+((a.tracks||[]).length),0),
        keys: anims.reduce((n,a)=>n+((a.tracks||[]).reduce((m,tr)=>m+((tr.keyframes||[]).length),0)),0),
        ok: s.state.validation.ok, errs: (s.state.validation.errors||[]).length,
        ds: { anims: document.body.dataset.animations, tracks: document.body.dataset.animationTracks, keys: document.body.dataset.animationKeyframes },
      };
    })()`);
    check('Studio schema v1.7 + 校验通过', base.version === 1.7 && base.ok && base.errs === 0, JSON.stringify({ v: base.version, ok: base.ok, errs: base.errs }));
    check('动画/轨道/关键帧计数（5/7/15）', base.count === 5 && base.tracks === 7 && base.keys === 15, JSON.stringify(base));
    check('动画 dataset 同步（animations/tracks/keyframes）', base.ds.anims === '5' && base.ds.tracks === '7' && base.ds.keys === '15', JSON.stringify(base.ds));

    // 动画面板
    check('切换到动画页', await clickTab(cdp, '动画'));
    await sleep(700);
    await screenshot(cdp, 'p4m2-studio-animation.png');
    const ui = await evalExpr(cdp, `(() => ({
      select: !!document.querySelector('[data-testid="anim-select"]'),
      options: document.querySelectorAll('[data-testid="anim-select"] option').length,
      add: !!document.querySelector('[data-testid="anim-add"]'),
      cards: document.querySelectorAll('[data-testid="anim-card"]').length,
      trackCards: document.querySelectorAll('[data-testid="trk-card"]').length,
      kfRows: document.querySelectorAll('[data-testid="kf-row"]').length,
      scrub: !!document.querySelector('[data-testid="anim-scrub"]'),
      play: !!document.querySelector('[data-testid="anim-play"]'),
      stop: !!document.querySelector('[data-testid="anim-stop"]'),
      code: !!document.querySelector('[data-testid="anim-code"]'),
      trigger: !!document.querySelector('[data-testid="anim-trigger"]'),
      loop: !!document.querySelector('[data-testid="anim-loop"]'),
    }))()`);
    check('动画面板控件完整', ui.select && ui.add && ui.cards === 1 && ui.trackCards >= 1 && ui.kfRows >= 2
      && ui.scrub && ui.play && ui.stop && ui.code && ui.trigger && ui.loop, JSON.stringify(ui));
    check('动画下拉 5 项', ui.options === 5, JSON.stringify({ options: ui.options }));

    // 新增动画 + 轨道 + 捕获关键帧 + 删除
    await click(cdp, '[data-testid="anim-add"]');
    await sleep(400);
    const added = await evalExpr(cdp, `(() => {
      const s=window.__DT_STUDIO__; const anims=s.state.scene.animations;
      const cur=anims.find(a=>a.id===s.state.animationId);
      return { count: anims.length, id: cur?.id||'', tracks: (cur?.tracks||[]).length, ds: document.body.dataset.animations };
    })()`);
    check('UI 添加动画（6 个，已选中新动画）', added.count === 6 && !!added.id && added.tracks === 0 && added.ds === '6', JSON.stringify(added));

    check('添加 position 轨道', await click(cdp, '[data-testid="trk-add"]'));
    await sleep(400);
    const withTrack = await evalExpr(cdp, `(() => {
      const s=window.__DT_STUDIO__; const a=s.state.scene.animations.find(x=>x.id===s.state.animationId);
      const tr=a?.tracks?.[0];
      const t0=window.__DT_STUDIO__.editor.getTimeline();
      return { tracks: a.tracks.length, kfs: tr?.keyframes?.length||0, node: tr?.node||'', kfRows: document.querySelectorAll('[data-testid="kf-row"]').length, tlTracks: t0?.findAnimation(s.state.animationId)?.tracks?.length||0 };
    })()`);
    check('轨道默认目标/关键帧就绪', withTrack.tracks === 1 && withTrack.kfs === 2 && withTrack.node === 'motor01' && withTrack.kfRows === 2, JSON.stringify(withTrack));
    check('编辑视口时间线已重建（含新轨道）', withTrack.tlTracks === 1, JSON.stringify({ tlTracks: withTrack.tlTracks }));

    await setInput(cdp, '[data-testid="anim-scrub"]', 1, 'input');
    await sleep(250);
    check('捕获当前值添加关键帧', await click(cdp, '[data-testid="kf-capture"]'));
    await sleep(350);
    const captured = await evalExpr(cdp, `(() => {
      const s=window.__DT_STUDIO__; const a=s.state.scene.animations.find(x=>x.id===s.state.animationId);
      const kf=a.tracks[0].keyframes;
      const mid=kf.find(k=>Math.abs(k.t-1)<0.001)||null;
      return { n: kf.length, mid: mid ? { t: mid.t, v: Array.isArray(mid.v) ? mid.v.slice() : mid.v } : null };
    })()`);
    check('捕获关键帧（3 帧，mid 为拖动后的实时值）', captured.n === 3 && Array.isArray(captured.mid?.v)
      && Math.abs(captured.mid.v[0] + 6) < 0.01 && captured.mid.v[1] > 1.25 && captured.mid.v[1] < 2.4, JSON.stringify(captured.mid));

    await click(cdp, '[data-testid="anim-remove"]');
    await sleep(400);
    const removed = await evalExpr(cdp, `(() => ({
      count: window.__DT_STUDIO__.state.scene.animations.length,
      ds: document.body.dataset.animations,
    }))()`);
    check('删除动画（回到 5 个）', removed.count === 5 && removed.ds === '5', JSON.stringify(removed));

    // 预览：播放 → 暂停 → 停止还原 → 拖动
    await setInput(cdp, '[data-testid="anim-select"]', 'anim-load-motor');
    await sleep(350);
    await click(cdp, '[data-testid="anim-play"]');
    await sleep(800);
    const playing = await evalExpr(cdp, `(() => {
      const s=window.__DT_STUDIO__;
      const rot=s.editor.roots.get('motor01').rotation.y;
      return { rot:+rot.toFixed(3), prev: ${PREVIEW_DS}, dbg: s.editor.getTimeline().debug() };
    })()`);
    const prevPlay = JSON.parse(playing.prev || '{}');
    check('预览播放：电机旋转中', playing.rot > 0.15 && prevPlay.status === 'playing' && prevPlay.id === 'anim-load-motor', JSON.stringify({ rot: playing.rot, prev: prevPlay }));
    check('时间线引擎播放计数', (playing.dbg?.runs || 0) >= 1, JSON.stringify(playing.dbg?.states));

    await click(cdp, '[data-testid="anim-pause"]');
    await sleep(250);
    const rotPaused1 = await evalExpr(cdp, `window.__DT_STUDIO__.editor.roots.get('motor01').rotation.y`);
    await sleep(500);
    const paused = await evalExpr(cdp, `(() => ({
      rot: window.__DT_STUDIO__.editor.roots.get('motor01').rotation.y,
      prev: ${PREVIEW_DS},
    }))()`);
    const prevPaused = JSON.parse(paused.prev || '{}');
    check('暂停：旋转冻结且状态 paused', Math.abs(paused.rot - rotPaused1) < 0.02 && prevPaused.status === 'paused', JSON.stringify({ r1: rotPaused1, r2: paused.rot, prev: prevPaused }));

    await click(cdp, '[data-testid="anim-stop"]');
    await sleep(300);
    const stopped = await evalExpr(cdp, `(() => ({
      rot: window.__DT_STUDIO__.editor.roots.get('motor01').rotation.y,
      prev: ${PREVIEW_DS},
    }))()`);
    const prevStopped = JSON.parse(stopped.prev || '{}');
    check('停止：旋转还原基线 + 状态 stopped', Math.abs(stopped.rot) < 0.02 && prevStopped.status === 'stopped', JSON.stringify({ rot: stopped.rot, prev: prevStopped }));

    await setInput(cdp, '[data-testid="anim-scrub"]', 2, 'input');
    await sleep(300);
    const seeked = await evalExpr(cdp, `(() => ({
      rot: window.__DT_STUDIO__.editor.roots.get('motor01').rotation.y,
      prev: ${PREVIEW_DS},
    }))()`);
    const prevSeek = JSON.parse(seeked.prev || '{}');
    check('拖动时间轴 seek 至 2s（旋转≈π）', Math.abs(seeked.rot - Math.PI) < 0.09 && prevSeek.status === 'seek', JSON.stringify({ rot: seeked.rot, prev: prevSeek }));
    await click(cdp, '[data-testid="anim-stop"]');
    await sleep(250);

    // JSON 代码模式：合法应用 / 悬空节点拒绝 / id 不可改
    await click(cdp, '[data-testid="anim-code"]');
    check('动画代码弹窗就绪', await waitFor(cdp, "document.body.dataset.jsonCodeReady==='1'"));
    await sleep(500);
    await screenshot(cdp, 'p4m2-studio-json.png');
    const codeOk = await evalExpr(cdp, `(async () => {
      const ed=window.__DT_JSON_EDITOR__; const text=ed.getValue();
      const has=text.includes('anim-load-motor') && text.includes('keyframes');
      await ed.apply();
      return { has, closed: !window.__DT_JSON_EDITOR__ };
    })()`);
    check('动画 JSON 合法应用（弹窗关闭）', codeOk.has && codeOk.closed === true, JSON.stringify(codeOk));

    await click(cdp, '[data-testid="anim-code"]');
    await waitFor(cdp, "document.body.dataset.jsonCodeReady==='1'");
    await sleep(400);
    const badNode = await evalExpr(cdp, `(async () => {
      const ed=window.__DT_JSON_EDITOR__;
      const obj=JSON.parse(ed.getValue());
      obj.tracks[0].node='ghost01';
      ed.setValue(JSON.stringify(obj,null,2));
      await ed.apply();
      const errs=window.__DT_JSON_EDITOR__?.errors?.()||[];
      return { open:!!window.__DT_JSON_EDITOR__, count:errs.length, text:JSON.stringify(errs) };
    })()`);
    check('动画 JSON 悬空节点被拒绝', badNode.open === true && badNode.count > 0 && /目标节点不存在/.test(badNode.text), badNode.text.slice(0, 160));

    const badId = await evalExpr(cdp, `(async () => {
      const ed=window.__DT_JSON_EDITOR__;
      const obj=JSON.parse(ed.getValue());
      obj.id='anim-renamed';
      ed.setValue(JSON.stringify(obj,null,2));
      await ed.apply();
      const errs=window.__DT_JSON_EDITOR__?.errors?.()||[];
      return { open:!!window.__DT_JSON_EDITOR__, count:errs.length, text:JSON.stringify(errs) };
    })()`);
    check('动画 JSON id 不可修改', badId.open === true && badId.count > 0 && /id 不可/.test(badId.text), badId.text.slice(0, 160));
    await evalExpr(cdp, `(() => window.__DT_JSON_EDITOR__?.close())()`);
    await sleep(400);

    // 校验 + 保存
    const validateRes = await evalExpr(cdp, `(async () => {
      const s=window.__DT_STUDIO__;
      const v=s.validateNow();
      return { ok:v.ok, errs:v.errors.length, warns:v.warnings.length, ds:document.body.dataset.validation };
    })()`);
    check('场景校验通过（v1.7 含动画）', validateRes.ok === true && validateRes.errs === 0 && validateRes.ds === 'ok', JSON.stringify(validateRes));
    const saved = await evalExpr(cdp, `(async () => (await window.__DT_STUDIO__.saveScene()) === true)()`);
    check('保存场景动画（/api/scene）', saved === true);

    // ---------- Runtime ----------
    await cdp.send('Page.navigate', { url: VIEWER });
    check('Runtime 加载', await waitFor(cdp, "!!window.__DT_RUNTIME__"), VIEWER);
    check('Runtime 场景就绪（scene.isReady）', await waitFor(cdp, "window.__DT_RUNTIME__?.scene?.isReady?.() === true", 30000));
    await sleep(1400);

    const rt = await evalExpr(cdp, `(() => {
      const r=window.__DT_RUNTIME__; const b=document.body.dataset;
      const motor=r.roots.get('motor01');
      const pulse=r.roots.get('pulse01');
      const groups=(pulse?.metadata?.animationGroups||[]).map(g=>g.name);
      const ag=pulse?.metadata?.animationGroups?.[0];
      return {
        version: r.sceneJson.version,
        hasTl: !!r.timeline,
        list: r.timeline.list(),
        dsAnim: b.animations, dsRuns: +b.animationRuns, dsTrig: +b.animationTriggerRuns,
        dsLast: b.animationLast, dsState: b.animationState,
        rotY: motor ? +motor.rotation.y.toFixed(3) : null,
        gltfLoaded: b.gltfLoaded, gltfNodes: b.gltfNodes,
        groups, agStarted: ag?.isStarted === true, agPlaying: ag?.isPlaying === true,
        agFrame: ag ? +Number(ag.getCurrentFrame()).toFixed(3) : null,
        agFrom: ag?.from ?? null, agTo: ag?.to ?? null,
        lastError: r.timeline.debug().lastError,
      };
    })()`);
    const rtLast = JSON.parse(rt.dsLast || '{}');
    check('Runtime 场景版本 v1.7 + 时间线就绪', rt.version === 1.7 && rt.hasTl && rt.list.length === 5, JSON.stringify({ v: rt.version, n: rt.list?.length }));
    check('load 触发：统计/最后事件 load', rt.dsAnim === '5' && rt.dsRuns >= 2 && rt.dsTrig >= 2 && rtLast.type === 'load', JSON.stringify({ runs: rt.dsRuns, trig: rt.dsTrig, last: rtLast }));
    check('load 循环播放：电机旋转进行中', rt.rotY !== null && rt.rotY > 0.05 && /anim-load-motor/.test(rt.dsState || ''), JSON.stringify({ rotY: rt.rotY }));
    check('glTF AnimationGroup 复用（Pulse 已启动/按进度采样）',
      rt.gltfLoaded === '1' && rt.groups.some((n) => /Pulse/i.test(n)) && rt.agStarted === true && rt.agPlaying === false
      && rt.agFrame > rt.agFrom && rt.agFrame <= rt.agTo,
      JSON.stringify({ groups: rt.groups, frame: rt.agFrame, from: rt.agFrom, to: rt.agTo, started: rt.agStarted }));
    check('时间线无错误', !rt.lastError, String(rt.lastError || ''));

    // 点击触发（与 Runtime 指针命中相同的 handleClick 入口）
    const clickTrig = await evalExpr(cdp, `(() => {
      const r=window.__DT_RUNTIME__;
      return { runs: r.timeline.handleClick({ nodeId:'crate01', kind:'procedural.crate' }) };
    })()`);
    check('click 触发器命中 crate01', clickTrig.runs === 1, JSON.stringify(clickTrig));
    await sleep(500);
    const crateMid = await evalExpr(cdp, `(() => {
      const r=window.__DT_RUNTIME__;
      const st=r.timeline.debug().states.find(s=>s.id==='anim-click-crate');
      return { y:+r.roots.get('crate01').position.y.toFixed(3), st, last:JSON.parse(document.body.dataset.animationLast||'{}') };
    })()`);
    check('点击动画进行中（货箱升起）', crateMid.y > 1.2 && crateMid.st?.playing === true, JSON.stringify({ y: crateMid.y, st: crateMid.st }));
    await sleep(950);
    const crateEnd = await evalExpr(cdp, `(() => {
      const r=window.__DT_RUNTIME__;
      const st=r.timeline.debug().states.find(s=>s.id==='anim-click-crate');
      return { y:+r.roots.get('crate01').position.y.toFixed(3), st, finishes:+document.body.dataset.animationFinishes };
    })()`);
    check('播放一次后结束（货箱回位）', crateEnd.st?.finished === true && Math.abs(crateEnd.y - 0.8) < 0.06 && crateEnd.finishes >= 1, JSON.stringify({ y: crateEnd.y, st: crateEnd.st, finishes: crateEnd.finishes }));

    // 选中触发（selectionBus → 材质闪烁）
    await evalExpr(cdp, `(() => { window.__DT_RUNTIME__.selectionBus.select('motor01', { source:'e2e' }); return true; })()`);
    await sleep(450);
    const selMid = await evalExpr(cdp, `(() => {
      const r=window.__DT_RUNTIME__;
      const mat=r.roots.get('tank01')?.getChildMeshes()[0]?.material;
      const st=r.timeline.debug().states.find(s=>s.id==='anim-select-beacon');
      return { alpha: mat ? +Number(mat.alpha).toFixed(3) : null, color: mat?.albedoColor?.toHexString?.() || null, st, last:JSON.parse(document.body.dataset.animationLast||'{}') };
    })()`);
    check('select 触发：材质 alpha 闪烁动画', selMid.alpha !== null && selMid.alpha < 0.95 && selMid.alpha > 0.2 && selMid.st?.playing === true, JSON.stringify({ alpha: selMid.alpha, st: selMid.st }));
    check('最后事件为 select', selMid.last?.type === 'select', JSON.stringify(selMid.last));
    await sleep(1900);
    const selEnd = await evalExpr(cdp, `(() => {
      const r=window.__DT_RUNTIME__;
      const mat=r.roots.get('tank01')?.getChildMeshes()[0]?.material;
      const st=r.timeline.debug().states.find(s=>s.id==='anim-select-beacon');
      return { alpha: mat ? +Number(mat.alpha).toFixed(3) : null, color: mat?.albedoColor?.toHexString?.() || null, st };
    })()`);
    check('选中闪烁结束回到基线（alpha=1 / 颜色还原）', selEnd.st?.finished === true && Math.abs(selEnd.alpha - 1) < 0.02 && selEnd.color === '#39D2FF', JSON.stringify(selEnd));

    // 事件动作 playAnimation（真实 pickedMesh 进入 EventEngine）
    await evalExpr(cdp, `(() => {
      const r=window.__DT_RUNTIME__;
      const mesh=r.roots.get('crate01').getChildMeshes()[0];
      r.events.handleClick({ pickedMesh: mesh });
      return true;
    })()`);
    await sleep(1600);
    const actionMid = await evalExpr(cdp, `(() => {
      const r=window.__DT_RUNTIME__;
      const st=r.timeline.debug().states.find(s=>s.id==='anim-camera-orbit');
      return { alpha:+Number(r.camera.alpha).toFixed(3), st, last:JSON.parse(document.body.dataset.animationLast||'{}') };
    })()`);
    check('事件动作 playAnimation：相机环绕进行中', actionMid.alpha > -1.1 && actionMid.st?.playing === true, JSON.stringify({ alpha: actionMid.alpha, st: actionMid.st }));
    check('最后事件为 action（anim-camera-orbit）', actionMid.last?.type === 'action' && actionMid.last?.id === 'anim-camera-orbit', JSON.stringify(actionMid.last));
    await sleep(1700);
    await evalExpr(cdp, `(() => { window.__DT_RUNTIME__.timeline.stop('anim-camera-orbit'); return true; })()`);
    await sleep(250);
    const camRestored = await evalExpr(cdp, `(() => ({ alpha:+Number(window.__DT_RUNTIME__.camera.alpha).toFixed(3) }))()`);
    check('相机动画停止后还原基线（≈-1.53）', Math.abs(camRestored.alpha + 1.5325) < 0.06, JSON.stringify(camRestored));

    // 脚本动作 ctx.playAnimation（沙箱异步回主线程）
    const scriptClick = await evalExpr(cdp, `(() => {
      const r=window.__DT_RUNTIME__;
      const b=document.body.dataset;
      const prev = { runs:+b.animationRuns, sRuns:+b.scriptRuns, t0: Date.now() };
      const mesh=r.roots.get('pulse01').getChildMeshes()[0];
      r.events.handleClick({ pickedMesh: mesh });
      return prev;
    })()`);
    const scriptFired = await waitFor(cdp, `(() => {
      const b=document.body.dataset;
      let last=null; try { last=JSON.parse(b.animationLast||'null'); } catch {}
      return +b.scriptRuns > ${scriptClick.sRuns || 0} && +b.animationRuns > ${scriptClick.runs || 0}
        && last && last.type==='action' && last.id==='anim-camera-orbit' && last.ts >= ${scriptClick.t0};
    })()`, 8000);
    check('脚本沙箱 ctx.playAnimation 触发相机动画', scriptFired === true);
    await sleep(700);
    await screenshot(cdp, 'p4m2-runtime.png');
    const luma = pngLumaStats(fs.readFileSync(path.join(LOGS, 'p4m2-runtime.png')), { x0: 0.38, y0: 0.40, x1: 0.62, y1: 0.62 });
    check('Runtime 3D 画布非黑屏', luma.brightFrac > 0.01 && luma.mean > 9, JSON.stringify(luma));

    const finalRt = await evalExpr(cdp, `(() => {
      const b=document.body.dataset;
      const r=window.__DT_RUNTIME__;
      return {
        triggerRuns:+b.animationTriggerRuns, runs:+b.animationRuns, finishes:+b.animationFinishes,
        lastError:r.timeline.debug().lastError,
        editorChunks: performance.getEntriesByType('resource')
          .map(e=>e.name.split('/').pop())
          .filter(n=>/nodeEditor|nodeParticleEditor|nodeGeometryEditor|guiEditor|inspector|nodeRenderGraph|monaco/i.test(n)),
        gltfPulse: (r.roots.get('pulse01')?.metadata?.animationGroups||[]).length,
      };
    })()`);
    check('触发计数累计（load/click/select/action）', finalRt.triggerRuns >= 4 && finalRt.runs >= 6, JSON.stringify({ trig: finalRt.triggerRuns, runs: finalRt.runs, fin: finalRt.finishes }));
    check('时间线全程无错误', !finalRt.lastError, String(finalRt.lastError || ''));
    check('Runtime 首屏不加载编辑器 chunk', Array.isArray(finalRt.editorChunks) && finalRt.editorChunks.length === 0, JSON.stringify(finalRt.editorChunks));

    // ================= 动画 v2 阶段：合成/权重/叠加 + spline + 新缓动 + markers =================
    const V2_FILE = path.join(ROOT, 'viewer', 'public', 'scenes', 'animation-v2-demo.scene.json');
    const v2Json = JSON.parse(fs.readFileSync(V2_FILE, 'utf8'));
    const V2_ANIMS = (v2Json.animations || []).length;
    const V2_TRACKS = (v2Json.animations || []).reduce((n, a) => n + (a.tracks || []).length, 0);
    const V2_KEYS = (v2Json.animations || []).reduce((n, a) => n + (a.tracks || []).reduce((m, tr) => m + (tr.keyframes || []).length, 0), 0);
    const V2_MARKERS = (v2Json.animations || []).reduce((n, a) => n + (a.markers || []).length, 0);

    // ---------- Studio v2 ----------
    const STUDIO_V2 = 'http://127.0.0.1:5190/?scene=animation-v2-demo.scene.json';
    await cdp.send('Page.navigate', { url: STUDIO_V2 });
    check('v2 Studio 加载', await waitFor(cdp, "document.body.dataset.studioReady==='1'"), STUDIO_V2);
    await sleep(2600);

    const v2Base = await evalExpr(cdp, `(() => {
      const s=window.__DT_STUDIO__; const sc=s.state.scene;
      const anims=sc.animations||[];
      return {
        version: sc.version, count: anims.length,
        tracks: anims.reduce((n,a)=>n+((a.tracks||[]).length),0),
        keys: anims.reduce((n,a)=>n+((a.tracks||[]).reduce((m,tr)=>m+((tr.keyframes||[]).length),0)),0),
        markers: anims.reduce((n,a)=>n+((a.markers||[]).length),0),
        ok: s.state.validation.ok, errs: (s.state.validation.errors||[]).length,
        ds: { anims: document.body.dataset.animations, tracks: document.body.dataset.animationTracks, keys: document.body.dataset.animationKeyframes, markers: document.body.dataset.animationMarkerCount },
      };
    })()`);
    check('v2 Studio schema v2 + 校验通过', v2Base.version === 2 && v2Base.ok === true && v2Base.errs === 0, JSON.stringify({ v: v2Base.version, ok: v2Base.ok, errs: v2Base.errs }));
    check('v2 动画/轨道/关键帧/标记计数（7/6/15/3）',
      V2_ANIMS === 7 && V2_TRACKS === 6 && V2_KEYS === 15 && V2_MARKERS === 3
      && v2Base.count === 7 && v2Base.tracks === 6 && v2Base.keys === 15 && v2Base.markers === 3,
      JSON.stringify({ file: [V2_ANIMS, V2_TRACKS, V2_KEYS, V2_MARKERS], ui: v2Base }));
    check('v2 dataset 同步（含 animationMarkerCount=3）',
      v2Base.ds.anims === '7' && v2Base.ds.tracks === '6' && v2Base.ds.keys === '15' && v2Base.ds.markers === '3', JSON.stringify(v2Base.ds));

    check('v2 切换到动画页', await clickTab(cdp, '动画'));
    await sleep(700);

    // blend / layer 控件回显与修改
    await setInput(cdp, '[data-testid="anim-select"]', 'anim-v2-additive-bob');
    await sleep(400);
    const bobUi = await evalExpr(cdp, `(() => ({
      blend: document.querySelector('[data-testid="anim-blend"]')?.value,
      blendOpts: Array.from(document.querySelectorAll('[data-testid="anim-blend"] option')).map(o=>o.value),
      layer: document.querySelector('[data-testid="anim-layer"]')?.value,
    }))()`);
    check('v2 面板：additive 混合与合成层回显（layer=5）',
      bobUi.blend === 'additive' && JSON.stringify(bobUi.blendOpts) === JSON.stringify(['replace', 'additive']) && String(bobUi.layer) === '5',
      JSON.stringify(bobUi));
    await setInput(cdp, '[data-testid="anim-blend"]', 'replace');
    await sleep(350);
    const blendChanged = await evalExpr(cdp, `(() => {
      const s=window.__DT_STUDIO__; const a=s.state.scene.animations.find(x=>x.id==='anim-v2-additive-bob');
      return { blend:a?.blend, ok:s.state.validation.ok, errs:(s.state.validation.errors||[]).length };
    })()`);
    await setInput(cdp, '[data-testid="anim-blend"]', 'additive');
    await sleep(350);
    const blendBack = await evalExpr(cdp, `window.__DT_STUDIO__.state.scene.animations.find(x=>x.id==='anim-v2-additive-bob')?.blend`);
    check('v2 面板：blend 可改（additive→replace→additive）且校验通过', blendChanged.blend === 'replace' && blendChanged.ok === true && blendBack === 'additive', JSON.stringify({ changed: blendChanged, back: blendBack }));

    // interp / 新缓动回显
    await setInput(cdp, '[data-testid="anim-select"]', 'anim-v2-spline');
    await sleep(400);
    const splineUi = await evalExpr(cdp, `(() => {
      const rows=Array.from(document.querySelectorAll('[data-testid="kf-row"]'));
      return {
        rows: rows.length,
        interps: rows.map(r=>r.querySelector('[data-testid="kf-interp"]')?.value),
        interpOpts: rows[0] ? Array.from(rows[0].querySelectorAll('[data-testid="kf-interp"] option')).map(o=>o.value) : [],
        easings: Array.from(document.querySelectorAll('[data-testid="kf-easing"] option')).map(o=>o.value),
      };
    })()`);
    check('v2 面板：关键帧 interp 回显（linear/spline/spline）',
      splineUi.rows === 3 && JSON.stringify(splineUi.interps) === JSON.stringify(['linear', 'spline', 'spline']) && JSON.stringify(splineUi.interpOpts) === JSON.stringify(['linear', 'spline']),
      JSON.stringify({ interps: splineUi.interps, opts: splineUi.interpOpts }));
    check('v2 面板：缓动选项含 sineInOut/backOut/bounceOut/elasticOut',
      ['sineInOut', 'backOut', 'bounceOut', 'elasticOut'].every((v) => splineUi.easings.includes(v)), JSON.stringify(splineUi.easings));

    // markers UI：回显 / 添加 / 删除
    await setInput(cdp, '[data-testid="anim-select"]', 'anim-v2-showcase');
    await sleep(400);
    const showUi = await evalExpr(cdp, `(() => {
      const rows=Array.from(document.querySelectorAll('[data-testid="mk-row"]'));
      return {
        rows: rows.length,
        names: rows.map(r=>r.querySelector('[data-testid="mk-name"]')?.value),
        times: rows.map(r=>r.querySelector('[data-testid="mk-time"]')?.value),
        summaries: rows.map(r=>r.querySelector('[data-testid="mk-summary"]')?.textContent?.trim() || ''),
        add: !!document.querySelector('[data-testid="anim-add-marker"]'),
      };
    })()`);
    check('v2 面板：标记回显（3 条 m-toast/m-play/m-script）',
      showUi.rows === 3 && showUi.add === true && JSON.stringify(showUi.names) === JSON.stringify(['m-toast', 'm-play', 'm-script'])
      && showUi.summaries[1].includes('playAnimation:anim-v2-additive-bob') && showUi.summaries[2].includes('script'),
      JSON.stringify(showUi));
    await click(cdp, '[data-testid="anim-add-marker"]');
    await sleep(450);
    const mkAdded = await evalExpr(cdp, `(() => {
      const s=window.__DT_STUDIO__; const a=s.state.scene.animations.find(x=>x.id==='anim-v2-showcase');
      const rows=Array.from(document.querySelectorAll('[data-testid="mk-row"]'));
      const m=(a?.markers||[]).find(x=>x.name==='marker-1');
      return {
        count:(a?.markers||[]).length, rows:rows.length,
        names:(a?.markers||[]).map(x=>x.name), ds:document.body.dataset.animationMarkerCount,
        t:m?.t ?? null, acts:(m?.actions||[]).map(x=>x.type),
      };
    })()`);
    check('v2 标记：添加（4 条，marker-1 @1s，默认 toast 动作）',
      mkAdded.count === 4 && mkAdded.rows === 4 && mkAdded.ds === '4' && mkAdded.names.includes('marker-1')
      && Math.abs(mkAdded.t - 1) < 0.01 && JSON.stringify(mkAdded.acts) === JSON.stringify(['toast']),
      JSON.stringify(mkAdded));
    const mkRemoved = await evalExpr(cdp, `(async () => {
      const rows=Array.from(document.querySelectorAll('[data-testid="mk-row"]'));
      const row=rows.find(r=>r.querySelector('[data-testid="mk-name"]')?.value==='marker-1');
      if(!row) return { found:false };
      row.querySelector('[data-testid="mk-remove"]').click();
      await new Promise(r=>setTimeout(r,420));
      const s=window.__DT_STUDIO__; const a=s.state.scene.animations.find(x=>x.id==='anim-v2-showcase');
      const after=Array.from(document.querySelectorAll('[data-testid="mk-row"]')).map(r=>r.querySelector('[data-testid="mk-name"]')?.value);
      return { found:true, count:(a?.markers||[]).length, names:(a?.markers||[]).map(x=>x.name), rows:after, ds:document.body.dataset.animationMarkerCount };
    })()`);
    check('v2 标记：删除 marker-1 后回到 3 条',
      mkRemoved.found === true && mkRemoved.count === 3 && mkRemoved.ds === '3' && mkRemoved.rows.length === 3
      && JSON.stringify(mkRemoved.names) === JSON.stringify(['m-toast', 'm-play', 'm-script']),
      JSON.stringify(mkRemoved));

    // 代码模式拒绝：marker 动作悬空动画引用 / marker.t=0（schema）/ blend 非法值（schema）
    await click(cdp, '[data-testid="anim-code"]');
    check('v2 动画代码弹窗就绪', await waitFor(cdp, "document.body.dataset.jsonCodeReady==='1'"));
    await sleep(450);
    const codeDangling = await evalExpr(cdp, `(async () => {
      const ed=window.__DT_JSON_EDITOR__;
      const orig=ed.getValue();
      const obj=JSON.parse(orig);
      obj.markers[1].actions[0].animation='ghost-anim';
      ed.setValue(JSON.stringify(obj,null,2));
      await ed.apply();
      const errs=window.__DT_JSON_EDITOR__?.errors?.()||[];
      return { open:!!window.__DT_JSON_EDITOR__, count:errs.length, text:JSON.stringify(errs), orig };
    })()`);
    check('v2 代码模式：marker 动作引用不存在的动画被拒绝',
      codeDangling.open === true && codeDangling.count > 0 && /引用的动画不存在/.test(codeDangling.text),
      codeDangling.text.slice(0, 200));
    const codeBadT = await evalExpr(cdp, `(async () => {
      const ed=window.__DT_JSON_EDITOR__;
      const orig=${JSON.stringify(codeDangling.orig || '')};
      const obj=JSON.parse(orig);
      obj.markers[0].t=0;
      ed.setValue(JSON.stringify(obj,null,2));
      await ed.apply();
      const errs=window.__DT_JSON_EDITOR__?.errors?.()||[];
      const s=window.__DT_STUDIO__; const a=s.state.scene.animations.find(x=>x.id==='anim-v2-showcase');
      return { open:!!window.__DT_JSON_EDITOR__, count:errs.length, text:JSON.stringify(errs), stateT:a?.markers?.[0]?.t };
    })()`);
    check('v2 代码模式：marker.t=0 被 schema 拒绝（场景未变）',
      codeBadT.open === true && codeBadT.count > 0 && /markers\/0\/t|> 0|标记时间/.test(codeBadT.text) && Math.abs(codeBadT.stateT - 1) < 0.01,
      codeBadT.text.slice(0, 200));
    const codeBadBlend = await evalExpr(cdp, `(async () => {
      const ed=window.__DT_JSON_EDITOR__;
      const orig=${JSON.stringify(codeDangling.orig || '')};
      const obj=JSON.parse(orig);
      obj.blend='screen';
      ed.setValue(JSON.stringify(obj,null,2));
      await ed.apply();
      const errs=window.__DT_JSON_EDITOR__?.errors?.()||[];
      return { open:!!window.__DT_JSON_EDITOR__, count:errs.length, text:JSON.stringify(errs) };
    })()`);
    check('v2 代码模式：blend=screen 被 schema 拒绝',
      codeBadBlend.open === true && codeBadBlend.count > 0 && /blend/.test(codeBadBlend.text),
      codeBadBlend.text.slice(0, 200));
    await evalExpr(cdp, `(() => window.__DT_JSON_EDITOR__?.close())()`);
    await sleep(400);

    // 预览 markers（Studio 仅提示）：播放 showcase → m-toast → m-play → m-script
    const pmBase = await evalExpr(cdp, `+(document.body.dataset.animationPreviewMarkerRuns||0)`);
    await evalExpr(cdp, `(() => { document.body.dataset.animationPreviewMarker=''; return true; })()`);
    await click(cdp, '[data-testid="anim-play"]');
    const pmToast = await waitFor(cdp, `(() => { try { return JSON.parse(document.body.dataset.animationPreviewMarker||'{}').name==='m-toast'; } catch { return false; } })()`, 6000);
    const pmPlay = await waitFor(cdp, `(() => { try { const m=JSON.parse(document.body.dataset.animationPreviewMarker||'{}'); return m.name==='m-play' && m.actions===1; } catch { return false; } })()`, 6000);
    const pmScript = await waitFor(cdp, `(() => { try { return JSON.parse(document.body.dataset.animationPreviewMarker||'{}').name==='m-script'; } catch { return false; } })()`, 6000);
    await sleep(180);
    const pm = await evalExpr(cdp, `(() => ({
      runs:+(document.body.dataset.animationPreviewMarkerRuns||0),
      marker:JSON.parse(document.body.dataset.animationPreview||'{}').marker||'',
      hint:document.querySelector('[data-testid="anim-preview-marker"]')?.textContent?.trim()||'',
    }))()`);
    check('v2 预览：marker 依次触发 m-toast → m-play → m-script',
      pmToast && pmPlay && pmScript && pm.runs >= pmBase + 3 && pm.marker === 'm-script' && pm.hint.includes('m-script'),
      JSON.stringify({ ...pm, base: pmBase }));
    await screenshot(cdp, 'p4m2-studio-animation-v2.png');
    await click(cdp, '[data-testid="anim-stop"]');
    await sleep(300);

    // 预览一致性：spline seek / additive seek
    await setInput(cdp, '[data-testid="anim-select"]', 'anim-v2-spline');
    await sleep(400);
    await setInput(cdp, '[data-testid="anim-scrub"]', 0.5, 'input');
    await sleep(350);
    const spPrev = await evalExpr(cdp, `(() => ({
      y:+window.__DT_STUDIO__.editor.roots.get('motor01').rotation.y.toFixed(4),
      prev:JSON.parse(${PREVIEW_DS}||'{}'),
    }))()`);
    check('v2 预览 seek：样条旋转 0.5s≈0.8836（线性应为 0.7854）',
      Math.abs(spPrev.y - 0.8836) < 0.01 && spPrev.prev.status === 'seek', JSON.stringify(spPrev));
    await click(cdp, '[data-testid="anim-stop"]');
    await sleep(300);
    const spRest = await evalExpr(cdp, `+window.__DT_STUDIO__.editor.roots.get('motor01').rotation.y.toFixed(4)`);
    check('v2 预览停止：样条轨道还原旋转 0', Math.abs(spRest) < 0.01, JSON.stringify({ y: spRest }));

    await setInput(cdp, '[data-testid="anim-select"]', 'anim-v2-additive-bob');
    await sleep(400);
    await setInput(cdp, '[data-testid="anim-scrub"]', 1, 'input');
    await sleep(350);
    const bobPrev = await evalExpr(cdp, `(() => ({
      y:+window.__DT_STUDIO__.editor.roots.get('crateB').position.y.toFixed(3),
      blend:+document.body.dataset.animationKeyframes||0,
    }))()`);
    await click(cdp, '[data-testid="anim-stop"]');
    await sleep(300);
    const bobPrevRest = await evalExpr(cdp, `+window.__DT_STUDIO__.editor.roots.get('crateB').position.y.toFixed(3)`);
    check('v2 预览 seek：叠加起伏 1s → crateB.y=1.8，停止还原 0.8',
      Math.abs(bobPrev.y - 1.8) < 0.03 && Math.abs(bobPrevRest - 0.8) < 0.03, JSON.stringify({ y: bobPrev.y, rest: bobPrevRest }));

    // 校验 + 保存（服务端语义校验含 markers）
    const v2Val = await evalExpr(cdp, `(() => { const s=window.__DT_STUDIO__; const v=s.validateNow(); return { ok:v.ok, errs:v.errors.length, warns:v.warnings.length }; })()`);
    check('v2 场景校验通过', v2Val.ok === true && v2Val.errs === 0, JSON.stringify(v2Val));
    const v2Saved = await evalExpr(cdp, `(async () => (await window.__DT_STUDIO__.saveScene()) === true)()`);
    check('v2 场景保存（/api/scene）', v2Saved === true);

    // ---------- Runtime v2 ----------
    const VIEWER_V2 = 'http://127.0.0.1:5180/?demo=1&scene=/scenes/animation-v2-demo.scene.json';
    await cdp.send('Page.navigate', { url: VIEWER_V2 });
    check('Runtime v2 加载', await waitFor(cdp, '!!window.__DT_RUNTIME__'), VIEWER_V2);
    check('Runtime v2 场景就绪（scene.isReady）', await waitFor(cdp, 'window.__DT_RUNTIME__?.scene?.isReady?.() === true', 30000));
    await sleep(1200);

    const v2rt = await evalExpr(cdp, `(() => {
      const r=window.__DT_RUNTIME__; const b=document.body.dataset;
      const st=(id)=>{ const s=r.timeline.states.get(id); return s ? { playing:s.playing, finished:s.finished, active:!!s.active, weight:s.weight, speed:s.speed, layer:s.layer, blend:s.blend } : null; };
      const list=r.timeline.list();
      return {
        version: r.sceneJson.version,
        count: list.length,
        bob: list.find(a=>a.id==='anim-v2-additive-bob')||null,
        showcase: list.find(a=>a.id==='anim-v2-showcase')||null,
        bBase: st('anim-v2-b-base'),
        crateB: { x:+r.roots.get('crateB').position.x.toFixed(3), y:+r.roots.get('crateB').position.y.toFixed(3) },
        lastError: r.timeline.debug().lastError,
      };
    })()`);
    check('Runtime v2：版本 2 + 7 动画 + 动画元数据（blend/layer/markers）',
      v2rt.version === 2 && v2rt.count === 7 && v2rt.bob?.blend === 'additive' && v2rt.bob?.layer === 5
      && v2rt.showcase?.markers === 3 && v2rt.showcase?.tracks === 0,
      JSON.stringify({ v: v2rt.version, n: v2rt.count, bob: v2rt.bob, showcase: v2rt.showcase }));
    check('Runtime v2：load 触发 b-base 循环（crateB 基线 y≈0.8）',
      v2rt.bBase?.playing === true && Math.abs(v2rt.crateB.y - 0.8) < 0.03 && Math.abs(v2rt.crateB.x - 2.5) < 0.01,
      JSON.stringify({ st: v2rt.bBase, pos: v2rt.crateB }));

    // 合成层 + 权重混合（确定性：同一同步块内 play→pause→seek）
    const blendRes = await evalExpr(cdp, `(() => {
      const r=window.__DT_RUNTIME__; const tl=r.timeline; const crateA=r.roots.get('crateA');
      tl.play('anim-v2-base-move', { restart:true });
      tl.play('anim-v2-half-move', { restart:true, weight:0.5 });
      tl.pause('anim-v2-base-move'); tl.pause('anim-v2-half-move');
      tl.seek('anim-v2-base-move', 2); tl.seek('anim-v2-half-move', 2);
      const stH=tl.states.get('anim-v2-half-move');
      const mixed={ x:+crateA.position.x.toFixed(3), y:+crateA.position.y.toFixed(3), w:stH.weight, layer:stH.layer, active:!!stH.active };
      tl.stop('anim-v2-half-move');
      const onlyBase=+crateA.position.x.toFixed(3);
      tl.stop('anim-v2-base-move');
      const rest={ x:+crateA.position.x.toFixed(3), y:+crateA.position.y.toFixed(3) };
      return { mixed, onlyBase, rest };
    })()`);
    check('v2 混合：layer0 + layer1(weight 0.5) → crateA.x=2.5',
      Math.abs(blendRes.mixed.x - 2.5) < 0.01 && Math.abs(blendRes.mixed.y - 0.8) < 0.01 && blendRes.mixed.w === 0.5 && blendRes.mixed.layer === 1 && blendRes.mixed.active === true,
      JSON.stringify(blendRes.mixed));
    check('v2 混合：停止上层 → crateA.x=2.0（底层保持）', Math.abs(blendRes.onlyBase - 2.0) < 0.01, JSON.stringify({ x: blendRes.onlyBase }));
    check('v2 混合：全部停止 → 还原 crateA.x=-2', Math.abs(blendRes.rest.x + 2) < 0.01 && Math.abs(blendRes.rest.y - 0.8) < 0.01, JSON.stringify(blendRes.rest));

    // additive 叠加
    const addRes = await evalExpr(cdp, `(() => {
      const r=window.__DT_RUNTIME__; const tl=r.timeline; const crateB=r.roots.get('crateB');
      tl.pause('anim-v2-b-base'); tl.seek('anim-v2-b-base', 1);
      const base={ y:+crateB.position.y.toFixed(3), z:+crateB.position.z.toFixed(3) };
      tl.play('anim-v2-additive-bob', { restart:true, weight:1 });
      tl.pause('anim-v2-additive-bob'); tl.seek('anim-v2-additive-bob', 1);
      const st=tl.states.get('anim-v2-additive-bob');
      const add1={ y:+crateB.position.y.toFixed(3), z:+crateB.position.z.toFixed(3), blend:st.blend, layer:st.layer, w:st.weight };
      tl.play('anim-v2-additive-bob', { restart:true, weight:0.5 });
      tl.pause('anim-v2-additive-bob'); tl.seek('anim-v2-additive-bob', 0.5);
      const addHalf={ y:+crateB.position.y.toFixed(3), z:+crateB.position.z.toFixed(3) };
      tl.stop('anim-v2-additive-bob');
      const afterStop={ y:+crateB.position.y.toFixed(3), z:+crateB.position.z.toFixed(3) };
      return { base, add1, addHalf, afterStop };
    })()`);
    check('v2 叠加：b-base@1s(z=3) + bob@1s(weight 1) → y=1.8, z=3',
      Math.abs(addRes.base.z - 3) < 0.01 && Math.abs(addRes.add1.y - 1.8) < 0.01 && Math.abs(addRes.add1.z - 3) < 0.01
      && addRes.add1.blend === 'additive' && addRes.add1.layer === 5,
      JSON.stringify(addRes));
    check('v2 叠加：weight 0.5 @0.5s → y=1.05, z=3',
      Math.abs(addRes.addHalf.y - 1.05) < 0.01 && Math.abs(addRes.addHalf.z - 3) < 0.01, JSON.stringify(addRes.addHalf));
    check('v2 叠加：停止 bob → 底层保持 y=0.8, z=3',
      Math.abs(addRes.afterStop.y - 0.8) < 0.01 && Math.abs(addRes.afterStop.z - 3) < 0.01, JSON.stringify(addRes.afterStop));

    // bounceOut 缓动 + 静息还原
    const eases = await evalExpr(cdp, `(() => {
      const r=window.__DT_RUNTIME__; const tl=r.timeline; const tank=r.roots.get('tank01');
      tl.resume('anim-v2-b-base');
      tl.play('anim-v2-ease-bounce', { restart:true });
      tl.pause('anim-v2-ease-bounce'); tl.seek('anim-v2-ease-bounce', 0.5);
      const mid=+tank.scaling.y.toFixed(4);
      tl.seek('anim-v2-ease-bounce', 1);
      const end=+tank.scaling.y.toFixed(4);
      tl.stop('anim-v2-ease-bounce');
      const rest=+tank.scaling.y.toFixed(4);
      return { mid, end, rest };
    })()`);
    check('v2 缓动 bounceOut：0.5s≈1.3828，末帧 1.5，停止还原 1',
      Math.abs(eases.mid - 1.3828) < 0.01 && Math.abs(eases.end - 1.5) < 0.01 && Math.abs(eases.rest - 1) < 0.01, JSON.stringify(eases));

    // spline 样条
    const splineRes = await evalExpr(cdp, `(() => {
      const r=window.__DT_RUNTIME__; const tl=r.timeline; const motor=r.roots.get('motor01');
      tl.play('anim-v2-spline', { restart:true });
      tl.pause('anim-v2-spline'); tl.seek('anim-v2-spline', 0.5);
      const a=+motor.rotation.y.toFixed(4);
      tl.seek('anim-v2-spline', 1.5);
      const b=+motor.rotation.y.toFixed(4);
      tl.stop('anim-v2-spline');
      const rest=+motor.rotation.y.toFixed(4);
      return { a, b, rest };
    })()`);
    check('v2 样条 spline：0.5s / 1.5s rotation.y≈0.8836，停止还原 0',
      Math.abs(splineRes.a - 0.8836) < 0.01 && Math.abs(splineRes.b - 0.8836) < 0.01 && Math.abs(splineRes.rest) < 0.01, JSON.stringify(splineRes));
    check('v2 预览与 Runtime 预览一致性（样条旋转差 <0.01）',
      Math.abs(splineRes.a - spPrev.y) < 0.01, JSON.stringify({ studio: spPrev.y, runtime: splineRes.a }));

    // markers：真实时间播放 showcase → toast / playAnimation(weight/speed) / script
    const mkStart = await evalExpr(cdp, `(() => {
      const tl=window.__DT_RUNTIME__.timeline; const b=document.body.dataset;
      const prev={ runs:+b.animationMarkerRuns||0 };
      try { delete document.body.dataset.toast; } catch {}
      tl.play('anim-v2-showcase', { restart:true });
      return prev;
    })()`);
    const toast1 = await waitFor(cdp, `(() => { try { const t=JSON.parse(document.body.dataset.toast||'{}'); return typeof t.text==='string' && t.text.includes('动画标记：t=1'); } catch { return false; } })()`, 6000);
    check('v2 marker：t=1 toast 动作触发', toast1 === true);
    const bobStarted = await waitFor(cdp, `(() => {
      const s=window.__DT_RUNTIME__.timeline.states.get('anim-v2-additive-bob');
      return !!s && s.playing===true && s.weight===0.5 && s.speed===2 && s.active===true;
    })()`, 4000);
    check('v2 marker：t=1.5 playAnimation(weight 0.5 / speed 2) 启动叠加动画', bobStarted === true);
    const toast2 = await waitFor(cdp, `(() => { try { const t=JSON.parse(document.body.dataset.toast||'{}'); return typeof t.text==='string' && t.text.includes('脚本动作：标记触发'); } catch { return false; } })()`, 6000);
    check('v2 marker：t=2 脚本动作经沙箱触发 toast', toast2 === true);
    const bobRisen = await waitFor(cdp, `() => window.__DT_RUNTIME__.roots.get('crateB').position.y > 0.95`, 3000);
    check('v2 marker：叠加动画实时推进（crateB 升离基线 y>0.95）', bobRisen === true);
    await screenshot(cdp, 'p4m2-runtime-v2.png');
    const luma2 = pngLumaStats(fs.readFileSync(path.join(LOGS, 'p4m2-runtime-v2.png')), { x0: 0.38, y0: 0.40, x1: 0.62, y1: 0.62 });
    check('v2 Runtime 3D 画布非黑屏', luma2.brightFrac > 0.01 && luma2.mean > 9, JSON.stringify(luma2));
    await sleep(1200);
    const mkEnd = await evalExpr(cdp, `(() => {
      const r=window.__DT_RUNTIME__; const tl=r.timeline; const b=document.body.dataset; const dbg=tl.debug();
      const show=tl.states.get('anim-v2-showcase');
      const bob=tl.states.get('anim-v2-additive-bob');
      return {
        runs:+b.animationMarkerRuns||0,
        fired:(dbg.markersFired||[]).map(m=>m.name),
        show:{ playing:show.playing, finished:show.finished, active:!!show.active, time:show.time },
        bob:{ playing:bob.playing, weight:bob.weight, speed:bob.speed, blend:bob.blend, layer:bob.layer },
        lastError:dbg.lastError,
      };
    })()`);
    check('v2 markers：m-toast/m-play/m-script 全部记录，展示动画结束',
      mkEnd.runs >= mkStart.runs + 3 && ['m-toast', 'm-play', 'm-script'].every((n) => mkEnd.fired.includes(n)) && mkEnd.show.finished === true,
      JSON.stringify({ runs: mkEnd.runs, base: mkStart.runs, fired: mkEnd.fired, show: mkEnd.show }));
    check('v2 markers：playAnimation 参数生效（weight 0.5 / speed 2 / additive layer 5）',
      mkEnd.bob.playing === true && mkEnd.bob.weight === 0.5 && mkEnd.bob.speed === 2 && mkEnd.bob.blend === 'additive' && mkEnd.bob.layer === 5,
      JSON.stringify(mkEnd.bob));
    await evalExpr(cdp, `(() => { window.__DT_RUNTIME__.timeline.stop('anim-v2-additive-bob'); return true; })()`);
    await sleep(350);
    const v2After = await evalExpr(cdp, `(() => {
      const r=window.__DT_RUNTIME__; const dbg=r.timeline.debug(); const crateB=r.roots.get('crateB');
      return {
        x:+crateB.position.x.toFixed(3), y:+crateB.position.y.toFixed(3),
        lastError:dbg.lastError,
        editorChunks: performance.getEntriesByType('resource').map(e=>e.name.split('/').pop())
          .filter(n=>/nodeEditor|nodeParticleEditor|nodeGeometryEditor|guiEditor|inspector|nodeRenderGraph|monaco/i.test(n)),
      };
    })()`);
    check('v2 叠加动画停止后 crateB 还原 y=0.8（x 仍 2.5）',
      Math.abs(v2After.y - 0.8) < 0.02 && Math.abs(v2After.x - 2.5) < 0.02, JSON.stringify({ x: v2After.x, y: v2After.y }));
    check('v2 Runtime 全程无错误', !v2After.lastError, String(v2After.lastError || ''));
    check('v2 Runtime 首屏不加载编辑器 chunk', Array.isArray(v2After.editorChunks) && v2After.editorChunks.length === 0, JSON.stringify(v2After.editorChunks));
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
