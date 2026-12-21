// 视觉轨 ④ 自定义片段着色器 E2E：无头 Chrome 驱动 Studio + Runtime + 服务端校验 API。
// 运行：node tools/verify/verify-shader.mjs
// 前置：Studio 5190、Viewer 5180 已启动；场景 shader-demo.scene.json 已存在。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { setupStudioAuth, setCdpCookie } from './lib/studio-auth.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOGS = path.join(ROOT, 'logs');
const PROFILE = path.join(LOGS, 'chrome-shader-v2');
const PORT = 9223;
const STUDIO = 'http://127.0.0.1:5190/?scene=shader-demo.scene.json';
const VIEWER = 'http://127.0.0.1:5180/?demo=1&scene=/scenes/shader-demo.scene.json';
const STUDIO_BASE = 'http://127.0.0.1:5190';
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

// 给受控输入框/下拉/文本域赋值并派发事件（Vue v-model / @change / @input）
async function setField(cdp, selector, value, eventName = 'input') {
  return evalExpr(cdp, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    el.value = ${JSON.stringify(value)};
    el.dispatchEvent(new Event(${JSON.stringify(eventName)}, { bubbles: true }));
    return true;
  })()`);
}

const PRESET_KEYS = ['scanline', 'hologram', 'pulse', 'hazard', 'fresnel', 'dissolve', 'grid', 'plasma'];
const CUSTOM_FRAGMENT = `uniform vec3 uTintColor;
uniform float uGain;

void main(void) {
  vec3 base = uHasAlbedo > 0.5 ? texture2D(uAlbedo, vUV).rgb : uBaseColor;
  vec3 col = base * (0.6 + 0.4 * sin(uTime * 2.0 + vUV.y * 6.0)) + uTintColor * uGain;
  gl_FragColor = vec4(col, uAlpha);
}`;

function matStateExpr(id) {
  return `(() => {
    const s = window.__DT_STUDIO__;
    const m = s.state.scene.materials.find(x => x.id === ${JSON.stringify(id)});
    if (!m) return null;
    const root = s.editor.roots.get(${JSON.stringify(id === 'mat-shader-hazard-2' ? 'shader-grid' : '')});
    return { material: JSON.parse(JSON.stringify(m)) };
  })()`;
}
void matStateExpr;

function editorMeshMaterialExpr(nodeId) {
  return `(() => {
    const s = window.__DT_STUDIO__;
    const root = s.editor.roots.get(${JSON.stringify(nodeId)});
    if (!root) return null;
    const meshes = root.getClassName && root.getClassName() === 'Mesh' ? [root] : root.getChildMeshes();
    const mesh = meshes.find(m => m && m.material);
    if (!mesh) return { cls: null };
    const mat = mesh.material;
    return {
      cls: mat.getClassName ? mat.getClassName() : null,
      dtShader: !!(mat.metadata && mat.metadata.dtShader),
      preset: mat.metadata && mat.metadata.dtShaderPreset,
      uniforms: mat.__dtUniforms ? JSON.parse(JSON.stringify(mat.__dtUniforms)) : null,
      alpha: mat.alpha,
      backFaceCulling: mat.backFaceCulling,
    };
  })()`;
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

    // ================= Studio =================
    await cdp.send('Page.navigate', { url: STUDIO });
    check('Studio 加载 shader-demo', await waitFor(cdp, "document.body.dataset.studioReady==='1'"), STUDIO);
    await sleep(2500);

    const base = await evalExpr(cdp, `(() => {
      const s = window.__DT_STUDIO__; const sc = s.state.scene;
      const shaders = (sc.materials || []).filter(m => m.shader);
      const ids = ${JSON.stringify(PRESET_KEYS)}.map(k => 'shader-' + k);
      const editorCls = ids.map(id => {
        const root = s.editor.roots.get(id);
        if (!root) return null;
        const meshes = root.getClassName && root.getClassName() === 'Mesh' ? [root] : root.getChildMeshes();
        const mesh = meshes.find(m => m && m.material);
        const mat = mesh && mesh.material;
        return mat ? { cls: mat.getClassName(), dt: !!(mat.metadata && mat.metadata.dtShader), preset: mat.metadata && mat.metadata.dtShaderPreset, ready: true } : null;
      });
      const disRoot = s.editor.roots.get('shader-disabled');
      const disMesh = disRoot ? (disRoot.getClassName && disRoot.getClassName() === 'Mesh' ? disRoot : disRoot.getChildMeshes().find(m => m && m.material)) : null;
      return {
        version: sc.version,
        materials: sc.materials.length,
        shaderCount: shaders.length,
        enabledCount: shaders.filter(m => m.shader.enabled !== false).length,
        validationOk: s.state.validation.ok,
        errors: (s.state.validation.errors || []).slice(0, 5),
        warnings: (s.state.validation.warnings || []).slice(0, 5),
        editorCls,
        disabledCls: disMesh?.material?.getClassName?.() || null,
      };
    })()`);
    check('Studio 加载 schema v2.0 场景且校验通过（0 错误 0 警告）',
      base.version === 2 && base.validationOk && base.errors.length === 0 && base.warnings.length === 0,
      JSON.stringify({ v: base.version, ok: base.validationOk, errors: base.errors, warnings: base.warnings }));
    check('场景含 9 个材质（8 启用着色器 + 1 停用对照）',
      base.materials === 9 && base.shaderCount === 9 && base.enabledCount === 8,
      JSON.stringify({ materials: base.materials, shaderCount: base.shaderCount, enabledCount: base.enabledCount }));
    check('Studio 视口 8 个节点均渲染为 ShaderMaterial（预设元数据正确）',
      base.editorCls.every((c, i) => c && c.cls === 'ShaderMaterial' && c.dt === true && c.preset === PRESET_KEYS[i]),
      JSON.stringify(base.editorCls));
    check('Studio 视口 enabled=false 对照材质回退 PBR', base.disabledCls === 'PBRMaterial', String(base.disabledCls));

    // 材质面板
    check('切换到材质页', await clickTab(cdp, '材质'));
    await sleep(700);
    const panelBase = await evalExpr(cdp, `(() => ({
      presetBtns: document.querySelectorAll('[data-testid="mat-shader-presets"] button').length,
      hasNewScanline: !!document.querySelector('[data-testid="mat-shader-new-scanline"]'),
      rows: document.querySelectorAll('[data-testid="material-list"] .mat-row').length,
    }))()`);
    check('着色器预设区展示 8 个预设按钮', panelBase.presetBtns === 8 && panelBase.hasNewScanline && panelBase.rows === 9, JSON.stringify(panelBase));

    // 选中 shader-scanline 材质：UI 回显源码 / 参数
    check('选中材质 mat-shader-scanline', await click(cdp, '[data-testid="material-row-mat-shader-scanline"]'));
    await sleep(500);
    const uiScan = await evalExpr(cdp, `(() => {
      const m = window.__DT_STUDIO__.state.scene.materials.find(x => x.id === 'mat-shader-scanline');
      const ta = document.querySelector('[data-testid="mat-shader-fragment"]');
      const cb = document.querySelector('[data-testid="mat-shader-enabled"]');
      const sel = document.querySelector('[data-testid="mat-shader-preset-select"]');
      const badge = document.querySelector('[data-testid="mat-shader-preset-badge"]');
      const dens = document.querySelector('[data-testid="mat-shader-uniform-uDensity"]');
      return {
        fragmentLoaded: !!ta && ta.value === m.shader.fragment && ta.value.includes('gl_FragColor'),
        enabled: !!cb && cb.checked === true,
        presetValue: sel?.value,
        badge: badge?.textContent?.trim(),
        uniformRows: document.querySelectorAll('[data-shader-uniform]').length,
        densValue: dens ? Number(dens.value) : null,
        hasColorPicker: !!document.querySelector('[data-testid="mat-shader-uniform-uColor-color"]'),
        hasApply: !!document.querySelector('[data-testid="mat-shader-apply"]'),
        hasClear: !!document.querySelector('[data-testid="mat-shader-clear"]'),
      };
    })()`);
    check('材质面板回显着色器源码 / 启用状态 / 预设 / 4 个参数',
      uiScan.fragmentLoaded && uiScan.enabled && uiScan.presetValue === 'scanline' && uiScan.badge === 'scanline'
      && uiScan.uniformRows === 4 && uiScan.densValue === 18 && uiScan.hasColorPicker && uiScan.hasApply && uiScan.hasClear,
      JSON.stringify(uiScan));
    await evalExpr(cdp, `(() => { document.querySelector('[data-testid="mat-shader-fragment"]')?.scrollIntoView({ block: 'center' }); return true; })()`);
    await sleep(400);
    await screenshot(cdp, 'verify-shader-studio-panel.png');

    // 从预设新建（hazard 已存在 → id 去重为 mat-shader-hazard-2），并赋给选中节点 shader-grid
    await evalExpr(cdp, `(() => { window.__DT_STUDIO__.selectNode('shader-grid'); return true; })()`);
    await sleep(500);
    // 选中 3D 节点后右侧面板会切到 Inspector，重新切回材质页
    await clickTab(cdp, '材质');
    await sleep(400);
    check('点击预设按钮新建「警戒条纹」着色器材质', await click(cdp, '[data-testid="mat-shader-new-hazard"]'));
    await sleep(700);
    const created = await evalExpr(cdp, `(() => {
      const s = window.__DT_STUDIO__; const sc = s.state.scene;
      const node = sc.nodes.find(n => n.id === 'shader-grid');
      const m = sc.materials.find(x => x.id === 'mat-shader-hazard-2');
      return {
        count: sc.materials.length,
        selected: s.state.materialId,
        nodeRef: node?.materialRef,
        exists: !!m,
        preset: m?.shader?.preset,
        enabled: m?.shader?.enabled,
        uniforms: m ? Object.keys(m.shader.uniforms || {}) : [],
        validationOk: s.state.validation.ok,
      };
    })()`);
    check('新材质 id 去重（mat-shader-hazard-2）并赋给 shader-grid，校验通过',
      created.count === 10 && created.selected === 'mat-shader-hazard-2' && created.nodeRef === 'mat-shader-hazard-2'
      && created.exists && created.preset === 'hazard' && created.enabled === true
      && created.uniforms.join(',') === 'uColorA,uColorB,uStripeScale,uSpeed' && created.validationOk,
      JSON.stringify(created));
    const edCreated = await evalExpr(cdp, editorMeshMaterialExpr('shader-grid'));
    check('Studio 视口 shader-grid 立即切换为 hazard ShaderMaterial',
      edCreated.cls === 'ShaderMaterial' && edCreated.dtShader === true && edCreated.preset === 'hazard'
      && Math.abs(edCreated.uniforms?.uStripeScale?.value - 6) < 1e-6,
      JSON.stringify({ cls: edCreated.cls, preset: edCreated.preset, u: edCreated.uniforms?.uStripeScale }));

    // 切换预设 → plasma
    check('预设下拉切到 plasma', await setField(cdp, '[data-testid="mat-shader-preset-select"]', 'plasma', 'change'));
    await sleep(500);
    const sw = await evalExpr(cdp, `(() => {
      const m = window.__DT_STUDIO__.state.scene.materials.find(x => x.id === 'mat-shader-hazard-2');
      return { preset: m.shader.preset, uniforms: Object.keys(m.shader.uniforms || {}), hasUScale: m.shader.fragment.includes('uScale'), ok: window.__DT_STUDIO__.state.validation.ok };
    })()`);
    check('切换预设后源码/参数/预设名同步为 plasma',
      sw.preset === 'plasma' && sw.uniforms.join(',') === 'uScale,uSpeed,uIntensity' && sw.hasUScale && sw.ok, JSON.stringify(sw));
    const edPlasma = await evalExpr(cdp, editorMeshMaterialExpr('shader-grid'));
    check('视口 ShaderMaterial 同步为 plasma（uScale=3）',
      edPlasma.preset === 'plasma' && Math.abs(edPlasma.uniforms?.uScale?.value - 3) < 1e-6, JSON.stringify({ preset: edPlasma.preset, u: edPlasma.uniforms?.uScale }));

    // 应用自定义源码（含 2 个新 uniform：vec3 + float）
    await setField(cdp, '[data-testid="mat-shader-fragment"]', CUSTOM_FRAGMENT, 'input');
    await sleep(200);
    check('点击「应用源码」', await click(cdp, '[data-testid="mat-shader-apply"]'));
    await sleep(600);
    const customApplied = await evalExpr(cdp, `(() => {
      const s = window.__DT_STUDIO__; const m = s.state.scene.materials.find(x => x.id === 'mat-shader-hazard-2');
      const sh = m.shader;
      return {
        preset: sh.preset,
        uniforms: JSON.parse(JSON.stringify(sh.uniforms || {})),
        fragmentOk: sh.fragment.includes('uTintColor') && sh.fragment.includes('uGain'),
        errorsShown: !!document.querySelector('[data-testid="mat-shader-errors"]'),
        dirtyText: document.querySelector('[data-testid="mat-shader-dirty"]')?.textContent?.trim(),
        uiHasTint0: !!document.querySelector('[data-testid="mat-shader-uniform-uTintColor-0"]'),
        uiHasTintColor: !!document.querySelector('[data-testid="mat-shader-uniform-uTintColor-color"]'),
        uiHasGain: !!document.querySelector('[data-testid="mat-shader-uniform-uGain"]'),
        ok: s.state.validation.ok,
      };
    })()`);
    check('自定义源码应用成功：自动识别 uTintColor(vec3)/uGain(float) 并默认 0',
      customApplied.preset === 'custom' && customApplied.fragmentOk
      && customApplied.uniforms.uTintColor?.type === 'vec3' && JSON.stringify(customApplied.uniforms.uTintColor?.value) === '[0,0,0]'
      && customApplied.uniforms.uGain?.type === 'float' && customApplied.uniforms.uGain?.value === 0
      && Object.keys(customApplied.uniforms).length === 2,
      JSON.stringify({ preset: customApplied.preset, uniforms: customApplied.uniforms }));
    check('参数区自动出现新 uniform 控件且无错误提示',
      !customApplied.errorsShown && customApplied.dirtyText === '与已应用源码一致'
      && customApplied.uiHasTint0 && customApplied.uiHasTintColor && customApplied.uiHasGain && customApplied.ok,
      JSON.stringify(customApplied));
    const edCustom = await evalExpr(cdp, editorMeshMaterialExpr('shader-grid'));
    check('视口 ShaderMaterial 同步为 custom（__dtUniforms 含 uTintColor/uGain）',
      edCustom.cls === 'ShaderMaterial' && edCustom.preset === 'custom'
      && Array.isArray(edCustom.uniforms?.uTintColor?.value) && edCustom.uniforms?.uGain?.type === 'float',
      JSON.stringify({ cls: edCustom.cls, preset: edCustom.preset, keys: Object.keys(edCustom.uniforms || {}) }));

    // 非法源码被拒绝
    const badFragment = 'uniform float uGain;\nvoid main(void) {\n  gl_FragColor = vec4(1.0);\n}\n#define X 1\n';
    await setField(cdp, '[data-testid="mat-shader-fragment"]', badFragment, 'input');
    await sleep(200);
    await click(cdp, '[data-testid="mat-shader-apply"]');
    await sleep(500);
    const rejected = await evalExpr(cdp, `(() => {
      const s = window.__DT_STUDIO__; const m = s.state.scene.materials.find(x => x.id === 'mat-shader-hazard-2');
      const errEl = document.querySelector('[data-testid="mat-shader-errors"]');
      return {
        fragmentUnchanged: m.shader.fragment.includes('uTintColor'),
        errText: errEl?.textContent || '',
        dirtyText: document.querySelector('[data-testid="mat-shader-dirty"]')?.textContent?.trim(),
        ok: s.state.validation.ok,
      };
    })()`);
    check('非法源码（#define 预处理指令）被拒绝：保留原源码并显示错误',
      rejected.fragmentUnchanged && /预处理指令/.test(rejected.errText) && rejected.dirtyText === '有未应用的修改' && rejected.ok,
      JSON.stringify(rejected));
    // 恢复为合法源码并重新应用 → 错误提示清除
    await setField(cdp, '[data-testid="mat-shader-fragment"]', CUSTOM_FRAGMENT, 'input');
    await sleep(200);
    await click(cdp, '[data-testid="mat-shader-apply"]');
    await sleep(500);
    const errCleared = await evalExpr(cdp, `(() => ({
      errorsShown: !!document.querySelector('[data-testid="mat-shader-errors"]'),
      dirtyText: document.querySelector('[data-testid="mat-shader-dirty"]')?.textContent?.trim(),
    }))()`);
    check('重新应用合法源码后错误提示清除', errCleared.errorsShown === false && errCleared.dirtyText === '与已应用源码一致', JSON.stringify(errCleared));

    // 修改 uniform 参数
    await setField(cdp, '[data-testid="mat-shader-uniform-uGain"]', '2.5', 'change');
    await sleep(300);
    await setField(cdp, '[data-testid="mat-shader-uniform-uTintColor-0"]', '0.9', 'change');
    await sleep(300);
    await setField(cdp, '[data-testid="mat-shader-uniform-uTintColor-color"]', '#ff8800', 'input');
    await sleep(400);
    const uniEdit = await evalExpr(cdp, `(() => {
      const m = window.__DT_STUDIO__.state.scene.materials.find(x => x.id === 'mat-shader-hazard-2');
      return JSON.parse(JSON.stringify(m.shader.uniforms));
    })()`);
    const tint = uniEdit.uTintColor?.value || [];
    check('材质面板修改 uniform：uGain=2.5、uTintColor≈[1,0.533,0]（色板写回 vec3）',
      Math.abs(uniEdit.uGain?.value - 2.5) < 1e-6 && Math.abs(tint[0] - 1) < 0.01 && Math.abs(tint[1] - 0.533) < 0.01 && Math.abs(tint[2] - 0) < 0.01,
      JSON.stringify(uniEdit));
    const edUni = await evalExpr(cdp, editorMeshMaterialExpr('shader-grid'));
    check('视口 ShaderMaterial 实时收到 uniform 新值（uGain=2.5 / uTintColor[0]≈1）',
      Math.abs(edUni.uniforms?.uGain?.value - 2.5) < 1e-6 && Math.abs((edUni.uniforms?.uTintColor?.value || [])[0] - 1) < 0.01,
      JSON.stringify(edUni.uniforms));

    // 回归：编辑重建 shader-grid 材质（forceDisposeTextures）不得波及其它着色器材质的共享资源
    const intact = await evalExpr(cdp, `(() => {
      const s = window.__DT_STUDIO__; const keys = ${JSON.stringify(PRESET_KEYS)};
      return keys.map(k => {
        const root = s.editor.roots.get('shader-' + k);
        if (!root) return { k, ok: false, why: 'no root' };
        const meshes = root.getClassName && root.getClassName() === 'Mesh' ? [root] : root.getChildMeshes();
        const mesh = meshes.find(m => m && m.material);
        if (!mesh) return { k, ok: false, why: 'no mesh' };
        const mat = mesh.material;
        const texs = typeof mat.getActiveTextures === 'function' ? mat.getActiveTextures() : [];
        const disposedTex = texs.some(t => t && t.isDisposed && t.isDisposed());
        const ready = typeof mat.isReady === 'function' ? mat.isReady(mesh) : null;
        return { k, cls: mat.getClassName(), ready, texs: texs.length, disposedTex, ok: mat.getClassName() === 'ShaderMaterial' && ready === true && !disposedTex };
      });
    })()`);
    check('编辑重建 shader-grid 材质后，其余 7 个着色器材质仍就绪且贴图未被释放',
      Array.isArray(intact) && intact.every((x) => x.ok), JSON.stringify(intact));

    await evalExpr(cdp, `(() => { document.querySelector('[data-testid="mat-shader-fragment"]')?.scrollIntoView({ block: 'center' }); return true; })()`);
    await sleep(400);
    await screenshot(cdp, 'verify-shader-studio-custom.png');

    // 启停开关 → 回退 PBR → 再启用恢复 ShaderMaterial
    await click(cdp, '[data-testid="mat-shader-enabled"]');
    await sleep(500);
    const off = await evalExpr(cdp, `(() => {
      const m = window.__DT_STUDIO__.state.scene.materials.find(x => x.id === 'mat-shader-hazard-2');
      return { enabled: m.shader.enabled, ok: window.__DT_STUDIO__.state.validation.ok };
    })()`);
    const edOff = await evalExpr(cdp, editorMeshMaterialExpr('shader-grid'));
    check('停用着色器：shader.enabled=false，视口回退 PBRMaterial',
      off.enabled === false && off.ok && edOff.cls === 'PBRMaterial' && edOff.dtShader === false, JSON.stringify({ off, cls: edOff.cls }));
    await click(cdp, '[data-testid="mat-shader-enabled"]');
    await sleep(500);
    const edOn = await evalExpr(cdp, editorMeshMaterialExpr('shader-grid'));
    check('再次启用：视口恢复 ShaderMaterial', edOn.cls === 'ShaderMaterial' && edOn.dtShader === true, JSON.stringify({ cls: edOn.cls }));

    // 移除着色器
    await click(cdp, '[data-testid="mat-shader-clear"]');
    await sleep(600);
    const cleared = await evalExpr(cdp, `(() => {
      const s = window.__DT_STUDIO__; const m = s.state.scene.materials.find(x => x.id === 'mat-shader-hazard-2');
      return { hasShader: !!m.shader, emptyHint: !!document.querySelector('[data-testid="mat-shader-empty"]'), ok: s.state.validation.ok };
    })()`);
    const edCleared = await evalExpr(cdp, editorMeshMaterialExpr('shader-grid'));
    check('移除着色器：删除 shader 字段并回退 PBRMaterial',
      cleared.hasShader === false && cleared.emptyHint && cleared.ok && edCleared.cls === 'PBRMaterial',
      JSON.stringify({ ...cleared, cls: edCleared.cls }));

    // 代码模式：材质 JSON 含 shader；非法 shader 被拒绝；合法应用成功
    await click(cdp, '[data-testid="material-row-mat-shader-scanline"]');
    await sleep(350);
    check('打开材质代码模式', await click(cdp, '[data-testid="material-code"]'));
    check('材质代码弹窗就绪', await waitFor(cdp, "document.body.dataset.jsonCodeReady==='1'"));
    await sleep(700);
    const codeInfo = await evalExpr(cdp, `(() => {
      const v = window.__DT_JSON_EDITOR__.getValue();
      return { hasShader: v.includes('"shader"'), hasScan: v.includes('scanline') && v.includes('gl_FragColor') };
    })()`);
    check('材质代码模式展示 shader 字段', codeInfo.hasShader && codeInfo.hasScan, JSON.stringify(codeInfo));
    await screenshot(cdp, 'verify-shader-code-mode.png');

    const codeReject1 = await evalExpr(cdp, `(async () => {
      const ed = window.__DT_JSON_EDITOR__;
      const obj = JSON.parse(ed.getValue());
      obj.shader.fragment = 'void main(void) { }';
      ed.setValue(JSON.stringify(obj, null, 2));
      await ed.apply();
      const errs = ed.errors ? ed.errors() : [];
      const still = window.__DT_STUDIO__.state.scene.materials.find(x => x.id === 'mat-shader-scanline').shader.fragment;
      return { open: !!window.__DT_JSON_EDITOR__, errs: JSON.parse(JSON.stringify(errs)).slice(0, 3), unchanged: still.includes('scanline') || still.includes('gl_FragColor') };
    })()`);
    check('代码模式拒绝缺少 gl_FragColor 的 shader',
      codeReject1.open === true && codeReject1.errs.length > 0 && /gl_FragColor/.test(JSON.stringify(codeReject1.errs)) && codeReject1.unchanged,
      JSON.stringify(codeReject1.errs));

    const codeReject2 = await evalExpr(cdp, `(async () => {
      const ed = window.__DT_JSON_EDITOR__;
      const obj = JSON.parse(ed.getValue());
      obj.shader.fragment = 'void main(void) { gl_FragColor = vec4(1.0); ';
      ed.setValue(JSON.stringify(obj, null, 2));
      await ed.apply();
      const errs = ed.errors ? ed.errors() : [];
      return { open: !!window.__DT_JSON_EDITOR__, errs: JSON.parse(JSON.stringify(errs)).slice(0, 3) };
    })()`);
    check('代码模式拒绝花括号不配平的 shader',
      codeReject2.open === true && codeReject2.errs.length > 0 && /配平|不匹配/.test(JSON.stringify(codeReject2.errs)),
      JSON.stringify(codeReject2.errs));

    const codeReject3 = await evalExpr(cdp, `(async () => {
      const ed = window.__DT_JSON_EDITOR__;
      const m = window.__DT_STUDIO__.state.scene.materials.find(x => x.id === 'mat-shader-scanline');
      const obj = JSON.parse(JSON.stringify(m));
      obj.shader.uniforms.uDensity = { type: 'vec4', value: [1, 2, 3, 4] };
      ed.setValue(JSON.stringify(obj, null, 2));
      await ed.apply();
      const errs = ed.errors ? ed.errors() : [];
      return { open: !!window.__DT_JSON_EDITOR__, errs: JSON.parse(JSON.stringify(errs)).slice(0, 3) };
    })()`);
    check('代码模式拒绝 uniform 类型与源码不一致',
      codeReject3.open === true && codeReject3.errs.length > 0 && /uDensity/.test(JSON.stringify(codeReject3.errs)),
      JSON.stringify(codeReject3.errs));

    const codeRestore = await evalExpr(cdp, `(async () => {
      const ed = window.__DT_JSON_EDITOR__;
      const obj = JSON.parse(ed.getValue());
      // 还原每次被拒绝的修改：逐个恢复原值（原 uniforms 来自材质状态）
      const m = window.__DT_STUDIO__.state.scene.materials.find(x => x.id === 'mat-shader-scanline');
      const clean = JSON.parse(JSON.stringify(m));
      ed.setValue(JSON.stringify(clean, null, 2));
      await ed.apply();
      return { closed: !window.__DT_JSON_EDITOR__, ok: window.__DT_STUDIO__.state.validation.ok };
    })()`);
    check('代码模式应用合法材质 JSON 成功并关闭弹窗', codeRestore.closed === true && codeRestore.ok, JSON.stringify(codeRestore));
    await sleep(400);

    // ================= 服务端语义校验 API（同源 validateCustomShader） =================
    const sceneSnap = await evalExpr(cdp, `window.__DT_STUDIO__.snapshot()`);
    const clone = () => JSON.parse(JSON.stringify(sceneSnap));
    async function postValidate(scene) {
      const res = await fetch(`${STUDIO_BASE}/api/scene/validate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ scene }),
      });
      return { status: res.status, body: await res.json() };
    }
    const vOk = await postValidate(clone());
    check('服务端 /api/scene/validate 接受 shader-demo', vOk.status === 200 && vOk.body.valid === true && (vOk.body.errors || []).length === 0,
      JSON.stringify({ status: vOk.status, valid: vOk.body.valid, errors: (vOk.body.errors || []).slice(0, 2) }));

    const sBad1 = clone();
    sBad1.materials.find((m) => m.id === 'mat-shader-scanline').shader.fragment = 'void main(void) { }';
    const vBad1 = await postValidate(sBad1);
    check('服务端拒绝缺少 gl_FragColor 的 shader 并返回路径',
      vBad1.status === 200 && vBad1.body.valid === false
      && (vBad1.body.errors || []).some((e) => e.path === '/materials/mat-shader-scanline/shader/fragment' && /gl_FragColor/.test(e.message)),
      JSON.stringify((vBad1.body.errors || []).slice(0, 2)));

    const sBad2 = clone();
    sBad2.materials.find((m) => m.id === 'mat-shader-pulse').shader.uniforms.uFrequency = { type: 'vec2', value: [1, 2] };
    const vBad2 = await postValidate(sBad2);
    check('服务端拒绝 uniform 类型与源码不一致',
      vBad2.status === 200 && vBad2.body.valid === false && (vBad2.body.errors || []).some((e) => /uFrequency/.test(e.path + e.message)),
      JSON.stringify((vBad2.body.errors || []).slice(0, 2)));

    const sWarn = clone();
    sWarn.materials.find((m) => m.id === 'mat-shader-grid').shader.fragment += '\nuniform float uExtra;\n';
    const vWarn = await postValidate(sWarn);
    check('服务端对未配置的 uniform 仅告警不报错',
      vWarn.status === 200 && vWarn.body.valid === true
      && (vWarn.body.warnings || []).some((w) => /uExtra/.test(w.path + w.message) && /按 0 处理/.test(w.message)),
      JSON.stringify((vWarn.body.warnings || []).slice(0, 2)));

    // ================= Runtime =================
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `window.__verifyErrors = [];
        window.addEventListener('error', (e) => window.__verifyErrors.push('error: ' + (e.message || String(e.error))));
        window.addEventListener('unhandledrejection', (e) => window.__verifyErrors.push('rejection: ' + ((e.reason && e.reason.message) || String(e.reason))));
        (function () {
          const orig = console.error.bind(console);
          console.error = function () {
            try { window.__verifyErrors.push('console.error: ' + Array.from(arguments).map(a => (a && a.message) || String(a)).join(' ')); } catch (err) {}
            orig.apply(null, arguments);
          };
        })();`,
    });
    await cdp.send('Page.navigate', { url: VIEWER });
    check('Runtime 加载 shader-demo', await waitFor(cdp, '!!window.__DT_RUNTIME__'), VIEWER);
    check('Runtime 场景就绪（scene.isReady）', await waitFor(cdp, 'window.__DT_RUNTIME__?.scene?.isReady?.() === true', 40000), '等待着色器编译完成');
    await sleep(1500);

    const rt = await evalExpr(cdp, `(() => {
      const r = window.__DT_RUNTIME__;
      const keys = ${JSON.stringify(PRESET_KEYS)};
      const pick = (id) => {
        const root = r.roots.get(id);
        if (!root) return null;
        const meshes = root.getClassName && root.getClassName() === 'Mesh' ? [root] : root.getChildMeshes();
        const withMat = meshes.filter(m => m && m.material);
        if (!withMat.length) return null;
        const mesh = withMat[0];
        const mat = mesh.material;
        return {
          cls: mat.getClassName ? mat.getClassName() : null,
          dt: !!(mat.metadata && mat.metadata.dtShader),
          preset: mat.metadata && mat.metadata.dtShaderPreset,
          uniforms: mat.__dtUniforms ? JSON.parse(JSON.stringify(mat.__dtUniforms)) : null,
          alpha: mat.alpha,
          backFaceCulling: mat.backFaceCulling,
          time: mat.__dtTime || 0,
          ready: typeof mat.isReady === 'function' ? mat.isReady(mesh) : null,
          meshCount: withMat.length,
        };
      };
      const shader = {}; for (const k of keys) shader[k] = pick('shader-' + k);
      const dis = pick('shader-disabled');
      const allShaderMats = r.scene.materials.filter(m => m && m.getClassName && m.getClassName() === 'ShaderMaterial');
      return {
        version: r.sceneJson.version,
        mats: r.sceneJson.materials.length,
        tickList: Array.isArray(r.scene.__dtShaderMats) ? r.scene.__dtShaderMats.length : -1,
        shaderMatCount: allShaderMats.length,
        shader, dis,
        disAlbedo: dis ? r.roots.get('shader-disabled').getChildMeshes()[0]?.material?.albedoColor?.toHexString?.() : null,
        t0: r.roots.get('shader-scanline') ? pick('shader-scanline').time : null,
      };
    })()`);
    const rtShot = await screenshot(cdp, 'verify-shader-runtime.png');
    const luma = pngLumaStats(fs.readFileSync(rtShot), { x0: 0.2, y0: 0.38, x1: 0.8, y1: 0.65 });

    check('Runtime 场景为 schema v2.0（9 材质）', rt.version === 2 && rt.mats === 9, JSON.stringify({ v: rt.version, mats: rt.mats }));
    const shaderChecks = PRESET_KEYS.map((k) => {
      const s = rt.shader[k];
      return s && s.cls === 'ShaderMaterial' && s.dt === true && s.preset === k && s.ready === true;
    });
    check('Runtime 8 个预设节点均为 ShaderMaterial 且着色器已就绪编译', shaderChecks.every(Boolean),
      JSON.stringify(PRESET_KEYS.map((k) => ({ k, cls: rt.shader[k]?.cls, preset: rt.shader[k]?.preset, ready: rt.shader[k]?.ready }))));
    check('ShaderMaterial 实例数 ≥ 8（含多网格节点）且逐帧 tick 列表登记', rt.shaderMatCount >= 8 && rt.tickList === rt.shaderMatCount,
      JSON.stringify({ count: rt.shaderMatCount, tickList: rt.tickList }));
    check('enabled=false 对照材质回退 PBRMaterial（#B87333）',
      rt.dis?.cls === 'PBRMaterial' && rt.dis?.dt === false && /B87333/i.test(rt.disAlbedo || ''), JSON.stringify({ cls: rt.dis?.cls, albedo: rt.disAlbedo }));
    check('预设 uniform 值还原（scanline uDensity=18 / dissolve uProgress=0.62）',
      rt.shader.scanline?.uniforms?.uDensity?.value === 18 && rt.shader.scanline?.uniforms?.uColor?.value?.length === 3
      && Math.abs((rt.shader.dissolve?.uniforms?.uProgress?.value ?? -1) - 0.62) < 1e-6,
      JSON.stringify({ scan: rt.shader.scanline?.uniforms, prog: rt.shader.dissolve?.uniforms?.uProgress }));
    check('hologram 半透明 0.86 并关闭背面剔除',
      Math.abs((rt.shader.hologram?.alpha ?? 1) - 0.86) < 1e-6 && rt.shader.hologram?.backFaceCulling === false,
      JSON.stringify({ alpha: rt.shader.hologram?.alpha, cull: rt.shader.hologram?.backFaceCulling }));
    check('Runtime 3D 画布非黑屏（着色器输出可见）', luma.brightFrac > 0.03 && luma.mean > 12, JSON.stringify(luma));

    // uTime 逐帧推进
    await sleep(800);
    const rt2 = await evalExpr(cdp, `(() => {
      const r = window.__DT_RUNTIME__;
      const root = r.roots.get('shader-scanline');
      const meshes = root.getClassName && root.getClassName() === 'Mesh' ? [root] : root.getChildMeshes();
      const mat = meshes.find(m => m && m.material).material;
      const cam = r.scene.activeCamera;
      return { t1: mat.__dtTime || 0, camPos: Array.isArray(mat.__dtUniforms && mat.__dtUniforms.uTime) ? mat.__dtUniforms.uTime : null, cam: cam ? cam.position.asArray() : null };
    })()`);
    check('uTime 逐帧递增（ShaderMaterial tick 生效）', rt.t0 !== null && rt2.t1 > rt.t0 + 0.3,
      JSON.stringify({ t0: rt.t0, t1: rt2.t1 }));

    const errs = await evalExpr(cdp, 'window.__verifyErrors || []');
    check('Runtime 零 console.error / 未捕获异常', Array.isArray(errs) && errs.length === 0, JSON.stringify((errs || []).slice(0, 3)));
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
