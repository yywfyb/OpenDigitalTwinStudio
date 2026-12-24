// 视觉轨 ④ 着色器扩展 E2E（自定义顶点阶段 / uniform 数组 / 自定义 sampler2D / 遥测·孪生体属性绑定）：
//   - 纯函数：validateCustomShader（新语法通过 + 非法组合拒绝）/ parseUniformBind（设备与 twin://）/ applyUniformBinding（scale/offset/min/max/component）/ resolveShaderUniforms / collectShaderBindEntities
//   - Runtime：shader-ext-demo.scene.json 的 ShaderMaterial 使用自定义顶点源码 + float[3] 数组 + 自定义 sampler2D 纹理 + uGain/uTint 遥测绑定每帧刷新
//   - 服务端 /api/scene/validate 与 Studio 同源语义校验；Studio 材质面板新控件（顶点/数组/采样器/绑定输入）
// 运行：node tools/verify/verify-shader-ext.mjs
// 前置：Studio 5190、Viewer 5180 已启动；shader-ext-demo.scene.json 已存在（viewer/public/scenes 与 dist）。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setupStudioAuth, setCdpCookie } from './lib/studio-auth.mjs';
import {
  applyUniformBinding,
  buildVertexSource,
  collectShaderBindEntities,
  parseUniformBind,
  resolveShaderUniforms,
  SHADER_VERTEX_SOURCE,
  validateCustomShader,
} from '../../viewer/src/runtime/shaderSource.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOGS = path.join(ROOT, 'logs');
const PROFILE = path.join(LOGS, 'chrome-shaderext');
const PORT = 9238;
const SCENE_FILE = 'shader-ext-demo.scene.json';
const SCENE_PATH = path.join(ROOT, 'viewer', 'public', 'scenes', SCENE_FILE);
const STUDIO_BASE = 'http://127.0.0.1:5190';
const STUDIO = `${STUDIO_BASE}/?scene=${SCENE_FILE}`;
const VIEWER = `http://127.0.0.1:5180/?demo=1&scene=/scenes/${SCENE_FILE}`;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const results = [];
let failures = 0;
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  · ' + detail : ''}`);
}

// ================= 1) 纯函数（Node 内直接单测） =================
const extScene = JSON.parse(fs.readFileSync(SCENE_PATH, 'utf8'));
const extMat = extScene.materials.find((m) => m.id === 'mat-shader-ext');
const okRes = validateCustomShader(extMat.shader);
check('validateCustomShader 接受自定义顶点 + 数组 + sampler2D + 绑定', okRes.errors.length === 0, JSON.stringify(okRes.errors).slice(0, 300));

const badArr = validateCustomShader({ ...extMat.shader, uniforms: { ...extMat.shader.uniforms, uBands: { type: 'float', value: [1, 2] } } });
check('拒绝 float[3] 数组长度不符（需 3 个数字）', badArr.errors.some((e) => /uBands/.test(e.message) && /合法/.test(e.message)), JSON.stringify(badArr.errors.map((e) => e.message)).slice(0, 200));

const badFragVar = validateCustomShader({ fragment: 'varying vec2 vX;\nvoid main(void){ gl_FragColor = vec4(vX,0.0,1.0); }', uniforms: {} });
check('未提供 vertex 时片段声明 varying 被拒绝', badFragVar.errors.some((e) => /varying/.test(e.message) && /vertex/.test(e.message)), JSON.stringify(badFragVar.errors.map((e) => e.message)).slice(0, 200));

const badVarPair = validateCustomShader({
  vertex: 'varying vec2 vA;\nvoid main(void){ vUV=uv; vNormalW=vec3(0.0); vPositionW=vec3(0.0); vPositionL=vec3(0.0); vNormalL=vec3(0.0); vA=uv; gl_Position=worldViewProjection*vec4(position,1.0); }',
  fragment: 'varying vec2 vB;\nvoid main(void){ gl_FragColor = vec4(vB,0.0,1.0); }',
  uniforms: {},
});
check('片段 varying 未在顶点声明（或类型不一致）被拒绝', badVarPair.errors.some((e) => /vB/.test(e.message) && /顶点着色器/.test(e.message)), JSON.stringify(badVarPair.errors.map((e) => e.message)).slice(0, 200));

const badVertex = validateCustomShader({
  vertex: 'attribute vec3 position;\nvoid main(void){ }',
  fragment: 'void main(void){ gl_FragColor = vec4(1.0); }',
  uniforms: {},
});
check('顶点缺少 gl_Position / 重复声明内置 attribute 被拒绝',
  badVertex.errors.some((e) => /gl_Position/.test(e.message)) && badVertex.errors.some((e) => /attribute/.test(e.message)),
  JSON.stringify(badVertex.errors.map((e) => e.message)).slice(0, 200));

const badBind = validateCustomShader({ ...extMat.shader, uniforms: { ...extMat.shader.uniforms, uGain: { type: 'float', value: 1, bind: { source: 'no-dot' } } } });
check('非法 bind.source 被拒绝', badBind.errors.some((e) => /bind\.source/.test(e.message)), JSON.stringify(badBind.errors.map((e) => e.message)).slice(0, 200));

const badComp = validateCustomShader({ ...extMat.shader, uniforms: { ...extMat.shader.uniforms, uGain: { type: 'float', value: 1, bind: { source: 'Motor-01.rpm', component: 2 } } } });
check('float uniform 的 bind.component 越界被拒绝', badComp.errors.some((e) => /component/.test(e.message)), JSON.stringify(badComp.errors.map((e) => e.message)).slice(0, 200));

const bDev = parseUniformBind({ source: 'Motor-01.temperature', scale: 0.01, min: 0, max: 1 });
const bTwin = parseUniformBind({ source: 'twin://pump-1/rpm' });
check('parseUniformBind：设备实体与 twin:// 伪实体',
  bDev && bDev.entity === 'Motor-01' && bDev.key === 'temperature' && bDev.scale === 0.01 && bDev.max === 1
  && bTwin && bTwin.entity === 'twin:pump-1' && bTwin.key === 'rpm' && !parseUniformBind({ source: 'bad' }),
  JSON.stringify({ bDev, bTwin }));

const near = (a, b) => Math.abs(a - b) < 1e-9;
const vTintBind = applyUniformBinding([0.2, 0.5, 1], 'vec3', 70, { ...bDev, component: 1 });
const vVec2Bind = applyUniformBinding([0, 0], 'vec2', [3, 4], { ...bDev, scale: 2, offset: 1, min: null, max: null });
check('applyUniformBinding：float scale/offset/clamp 与 vec3 component 分量写入',
  applyUniformBinding(0, 'float', 1491, bTwin) === 1491
  && near(applyUniformBinding(1, 'float', 70, bDev), 0.7)
  && applyUniformBinding(1, 'float', 500, bDev) === 1
  && near(vTintBind[0], 0.2) && near(vTintBind[1], 0.7) && near(vTintBind[2], 1)
  && near(vVec2Bind[0], 7) && near(vVec2Bind[1], 9),
  JSON.stringify({ vTintBind, vVec2Bind }));

const resolved = resolveShaderUniforms(extMat.shader);
const rBands = resolved.find((u) => u.name === 'uBands');
const rMask = resolved.find((u) => u.name === 'uMask');
check('resolveShaderUniforms：数组扁平值 / sampler2D URL / 默认值',
  rBands && rBands.array === true && rBands.count === 3 && JSON.stringify(rBands.value) === '[0.5,1,0.5]'
  && rMask && rMask.type === 'sampler2D' && /^data:image\/png;base64,/.test(rMask.value)
  && buildVertexSource({ vertex: extMat.shader.vertex }).includes('varying float vWave;')
  && buildVertexSource({}) === SHADER_VERTEX_SOURCE,
  JSON.stringify({ bands: rBands, maskType: rMask?.type }));

const ents = collectShaderBindEntities(extScene);
check('collectShaderBindEntities 收集场景着色器绑定实体', ents.length === 1 && ents[0] === 'Motor-01', JSON.stringify(ents));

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

async function click(cdp, selector) {
  return evalExpr(cdp, `(() => { const el=document.querySelector(${JSON.stringify(selector)}); if(!el) return false; el.scrollIntoView({block:'center'}); el.click(); return true; })()`);
}

async function clickTab(cdp, label) {
  const ok = await evalExpr(cdp, `(() => { const b=Array.from(document.querySelectorAll('.tabs button, .tabbar button, nav button, button')).find(x=>x.textContent.trim()===${JSON.stringify(label)}); if(!b) return false; b.click(); return true; })()`);
  await sleep(450);
  return ok;
}

const MAT_EXPR = `(() => {
  const R = window.__DT_RUNTIME__;
  const mesh = R.scene.meshes.find((m) => m.material && m.material.metadata && m.material.metadata.dtShader && m.material.name.includes('mat-shader-ext'));
  const mat = mesh ? mesh.material : null;
  if (!mat) return JSON.parse(JSON.stringify({ found: false }));
  const st = mat.__dtBindingState || {};
  const tex = mat._textures || {};
  return JSON.parse(JSON.stringify({
    found: true,
    name: mat.getClassName ? mat.getClassName() : mat.constructor.name,
    meta: mat.metadata,
    vertexSource: mat._shaderPath && mat._shaderPath.vertexElement ? mat._shaderPath.vertexElement : null,
    uniforms: mat.__dtUniforms,
    bindingState: st,
    hasMaskTex: !!(tex.uMask || (mat._textures && Object.keys(mat._textures).includes('uMask'))),
    engineNames: R.bindingEngine && R.bindingEngine.entityMap ? [...R.bindingEngine.entityMap.values()] : [],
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

    // ================= Runtime：自定义顶点 / 数组 / 采样器 / 绑定 =================
    await cdp.send('Page.navigate', { url: VIEWER });
    check('Runtime 加载 shader-ext-demo', await waitFor(cdp, "!!window.__DT_RUNTIME__ && window.__DT_RUNTIME__?.scene?.isReady?.() === true"), VIEWER);
    check('mat-shader-ext 材质已创建（ShaderMaterial）', await waitFor(cdp, "(() => { const R = window.__DT_RUNTIME__; return R.scene.meshes.some((m) => m.material && m.material.metadata && m.material.metadata.dtShader && m.material.name.includes('mat-shader-ext')); })()", 20000));
    check('遥测绑定生效（uGain 已从 Motor-01.rpm 取到值）',
      await waitFor(cdp, "(() => { const R = window.__DT_RUNTIME__; const m = R.scene.meshes.find((x) => x.material && x.material.metadata && x.material.metadata.dtShader && x.material.name.includes('mat-shader-ext')); const s = m && m.material.__dtBindingState; return !!(s && s.uGain && typeof s.uGain.raw === 'number'); })()", 20000));
    await sleep(500);
    let snap = await evalExpr(cdp, MAT_EXPR);
    check('ShaderMaterial 元数据：自定义顶点已启用 / 2 条数据绑定',
      snap.found && snap.meta?.dtShaderVertex === true && snap.meta?.dtShaderBindings === 2, JSON.stringify(snap.meta));
    check('uniform 数组 float[3]：uBands 扁平值 [0.5,1,0.5]',
      snap.uniforms?.uBands?.array === true && JSON.stringify(snap.uniforms?.uBands?.value) === '[0.5,1,0.5]', JSON.stringify(snap.uniforms?.uBands));
    check('自定义 sampler2D：uMask 为 data URL 且材质持有 uMask 纹理',
      snap.uniforms?.uMask?.type === 'sampler2D' && /^data:image\/png/.test(snap.uniforms?.uMask?.value || '') && snap.hasMaskTex === true,
      JSON.stringify({ v: (snap.uniforms?.uMask?.value || '').slice(0, 40), has: snap.hasMaskTex }));
    const s1 = snap.bindingState || {};
    const rpm = s1.uGain?.raw;
    const temp = s1.uTint?.raw;
    const expectGain = Math.max(0.2, Math.min(3, rpm * 0.001 + 0.1));
    const expectTint1 = Math.max(0, Math.min(1, temp * 0.01));
    check('uGain 绑定 Motor-01.rpm：value = clamp(raw*0.001+0.1, 0.2, 3)',
      typeof rpm === 'number' && rpm > 1000 && rpm < 2000
      && Math.abs(snap.uniforms?.uGain?.value - expectGain) < 1e-6 && snap.uniforms?.uGain?.bound === true,
      JSON.stringify({ raw: rpm, value: snap.uniforms?.uGain?.value, expect: expectGain }));
    check('uTint 绑定 Motor-01.temperature（component=1）：仅第 2 分量更新，其余保持静态',
      typeof temp === 'number' && Math.abs((snap.uniforms?.uTint?.value?.[1] ?? -1) - expectTint1) < 1e-6
      && snap.uniforms?.uTint?.value?.[0] === 0.2 && snap.uniforms?.uTint?.value?.[2] === 1 && snap.uniforms?.uTint?.bound === true,
      JSON.stringify({ temp, tint: snap.uniforms?.uTint?.value, expect1: expectTint1 }));
    check('BindingEngine 已纳入着色器绑定实体 Motor-01', Array.isArray(snap.engineNames) && snap.engineNames.some((n) => String(n).toLowerCase() === 'motor-01'), JSON.stringify(snap.engineNames?.slice(0, 6)));
    await screenshot(cdp, 'p4m4-shader-ext-runtime.png');

    // 等待下一拍遥测，确认 uniform 随遥测刷新
    await sleep(1600);
    const snap2 = await evalExpr(cdp, MAT_EXPR);
    const raw1 = snap.bindingState?.uGain?.raw;
    const raw2 = snap2.bindingState?.uGain?.raw;
    check('遥测刷新驱动 uniform 变化（两拍 rpm 原始值不同且 uGain 跟随）',
      typeof raw1 === 'number' && typeof raw2 === 'number' && raw1 !== raw2 && snap2.uniforms?.uGain?.value !== snap.uniforms?.uGain?.value,
      JSON.stringify({ raw1, raw2, v1: snap.uniforms?.uGain?.value, v2: snap2.uniforms?.uGain?.value }));

    // ================= 服务端 /api/scene/validate =================
    async function postValidate(scene) {
      const res = await fetch(`${STUDIO_BASE}/api/scene/validate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ scene }),
      });
      return { status: res.status, body: await res.json() };
    }
    const vOk = await postValidate(extScene);
    check('服务端 /api/scene/validate 接受 shader-ext-demo（含顶点/数组/sampler/绑定）',
      vOk.status === 200 && vOk.body.valid === true && (vOk.body.errors || []).length === 0,
      JSON.stringify({ status: vOk.status, valid: vOk.body.valid, errors: (vOk.body.errors || []).slice(0, 2) }));

    const clone = () => JSON.parse(JSON.stringify(extScene));
    const badScenes = [
      ['数组长度不符', (s) => { s.materials.find((m) => m.id === 'mat-shader-ext').shader.uniforms.uBands.value = [1, 2]; }, /uBands/],
      ['bind.source 非法', (s) => { s.materials.find((m) => m.id === 'mat-shader-ext').shader.uniforms.uGain.bind.source = 'bad'; }, /bind/],
      ['顶点缺少 gl_Position', (s) => { s.materials.find((m) => m.id === 'mat-shader-ext').shader.vertex = 'void main(void) { }'; }, /gl_Position/],
    ];
    for (const [label, mutate, re] of badScenes) {
      const sc = clone();
      mutate(sc);
      const r = await postValidate(sc);
      check(`服务端拒绝非法着色器扩展（${label}）`,
        r.status === 200 && r.body.valid === false && (r.body.errors || []).some((e) => re.test(e.message) || re.test(e.path || '')),
        JSON.stringify((r.body.errors || []).slice(0, 2)).slice(0, 260));
    }

    // ================= Studio：材质面板新控件 =================
    await cdp.send('Page.navigate', { url: STUDIO });
    check('Studio 加载 shader-ext-demo', await waitFor(cdp, "document.body.dataset.studioReady==='1'"), STUDIO);
    await sleep(600);
    await clickTab(cdp, '材质');
    const rowOk = await click(cdp, '[data-testid="material-row-mat-shader-ext"]');
    await sleep(700);
    const ui = await evalExpr(cdp, `(() => {
      const S = window.__DT_STUDIO__;
      const q = (id) => !!document.querySelector('[data-testid="' + id + '"]');
      const val = (id) => { const el = document.querySelector('[data-testid="' + id + '"]'); return el ? el.value : null; };
      const mat = (S.state.scene.materials || []).find((m) => m.id === 'mat-shader-ext');
      return JSON.parse(JSON.stringify({
        rowOk: ${!!rowOk},
        valid: S.state.validation && S.state.validation.ok,
        errors: S.state.validation && S.state.validation.errors ? S.state.validation.errors.slice(0, 2) : [],
        hasVertex: !!mat && !!mat.shader.vertex,
        uiVertex: q('mat-shader-vertex'), uiVertexApply: q('mat-shader-vertex-apply'),
        uiBands: q('mat-shader-uniform-uBands'), bandsVal: val('mat-shader-uniform-uBands'),
        uiMask: q('mat-shader-uniform-uMask'), uiBindGain: q('mat-shader-bind-uGain'), bindVal: val('mat-shader-bind-uGain'),
        bindTint: val('mat-shader-bind-uTint'),
      }));
    })()`);
    check('Studio 场景校验通过并识别自定义顶点', ui.valid === true && ui.hasVertex === true && ui.errors.length === 0, JSON.stringify({ valid: ui.valid, errors: ui.errors }));
    check('材质面板新控件：顶点源码编辑 / 数组输入 / sampler URL / 绑定输入回显',
      ui.uiVertex && ui.uiVertexApply && ui.uiBands && ui.bandsVal === '0.5, 1, 0.5'
      && ui.uiMask && ui.uiBindGain && ui.bindVal === 'Motor-01.rpm' && ui.bindTint === 'Motor-01.temperature',
      JSON.stringify(ui).slice(0, 400));
    await screenshot(cdp, 'p4m4-shader-ext-studio.png');

    check('全程无页面异常 / console.error', pageErrors.length === 0, JSON.stringify(pageErrors.slice(0, 6)).slice(0, 500));
  } catch (err) {
    failures += 1;
    console.error('FATAL', err);
    try {
      if (cdp) await screenshot(cdp, 'p4m4-shader-ext-fatal.png');
    } catch { /* ignore */ }
  } finally {
    try { chrome.kill(); } catch { /* 已退出 */ }
    await sleep(600);
    fs.rmSync(PROFILE, { recursive: true, force: true });
  }

  console.log(`\n结果：${results.length - failures}/${results.length} 通过，失败 ${failures}`);
  console.log('截图目录：' + LOGS);
  fs.writeFileSync(path.join(LOGS, 'verify-shader-ext-summary.txt'),
    results.map((r) => `${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  · ' + r.detail : ''}`).join('\n')
    + `\n\n结果：${results.length - failures}/${results.length} 通过，失败 ${failures}\n`);
  process.exit(failures ? 1 : 0);
})();
