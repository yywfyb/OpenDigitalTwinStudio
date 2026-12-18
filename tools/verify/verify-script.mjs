// P2-M3 脚本动作 + Monaco + 沙箱执行 端到端验证：
// Studio(5190)：events 面板新增「遥测 rpm>1500 → 内联脚本」+ scripts 复用表「tank-level-toast」+「点击 tank01 → 引用脚本」；
//   Monaco 弹窗编辑（补全上下文）、调试面板手动运行、应用；保存 script-demo.scene.json（public+dist）。
// Runtime(5180)：?demo=1&scene=script-demo —— 遥测上升沿触发脚本（高亮+toast）、点击储罐触发液位 toast；
//   沙箱安全：全局遮蔽逃逸面、死循环 300ms 超时强制终止、语法错误回显；服务端非法脚本 POST 400。
import puppeteer from 'puppeteer-core';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { setupStudioAuth, setBrowserCookie } from './lib/studio-auth.mjs';

// Chrome 可执行文件：CI 或非默认安装路径可用 CHROME_PATH 覆盖
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

// 仓库根目录（由脚本自身位置推导，兼容 Windows / Linux CI）
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const STUDIO = process.env.STUDIO_URL || 'http://127.0.0.1:5190';
const RUNTIME = process.env.RUNTIME_URL || 'http://127.0.0.1:5180';
const OUT = path.resolve(process.env.OUT_DIR || REPO_ROOT + '/logs');
fs.mkdirSync(OUT, { recursive: true });

// 权限管理 v1：登录 Studio（宿主 fetch 自动带会话；浏览器注入 Cookie）
const AUTH = await setupStudioAuth();

const results = [];
function ok(name, cond, detail = '') {
  results.push({ name, pass: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  · ' + detail : ''}`);
  if (!cond) process.exitCode = 1;
}

const CODE_RPM = `// 示例 1：转速 > 1500 高亮电机 3 秒 + 提示
const rpm = Number(ctx.get(ctx.event.entity, 'rpm'));
ctx.log('转速', ctx.event.entity, rpm);
if (rpm > 1500) {
  ctx.highlight(ctx.event.entity, { color: '#ffb454', ttlMs: 3000 });
  ctx.toast(ctx.event.entity + ' 转速超限：' + rpm.toFixed(0) + ' rpm', 'warning', 3000);
}
`;

const CODE_TANK = `// 示例 2：点击储罐选中并弹出液位 toast
const level = ctx.get(ctx.event.entity, 'level');
const node = ctx.event.node;
if (node) ctx.select(node);
ctx.toast('储罐液位：' + (level == null ? '--' : Number(level).toFixed(1) + '%'), 'info', 4000);
`;

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: [
    '--no-first-run',
    '--disable-extensions',
    '--enable-unsafe-swiftshader',
    '--use-angle=swiftshader',
    '--window-size=1680,1050',
  ],
  defaultViewport: { width: 1680, height: 1050 },
});
await setBrowserCookie(browser, AUTH.sid);

function watch(page, label) {
  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push({ text: m.text().slice(0, 400), loc: m.location().url || '' });
  });
  page.on('pageerror', (e) => errors.push({ text: 'pageerror: ' + String(e).slice(0, 400) }));
  return () => {
    console.log(`${label} console errors:`, JSON.stringify(errors.slice(0, 8), null, 1));
    return errors;
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 无头 Chrome（SwiftShader）下 Page.captureScreenshot 偶发 ProtocolError「Unable to capture screenshot」；
// 截图只是留档证据、不是断言：失败时短暂等待重试（最多 3 次），仍失败仅告警、不中止套件
async function shot(pg, file) {
  for (let i = 0; i < 3; i += 1) {
    try {
      await pg.screenshot({ path: file });
      return true;
    } catch (e) {
      console.log(`WARN  截图失败（第 ${i + 1} 次）：${String((e && e.message) || e).slice(0, 160)}`);
      await sleep(600);
    }
  }
  return false;
}

// ============ Studio ============
const page = await browser.newPage();
const flushStudio = watch(page, 'studio');
await page.goto(STUDIO + '/', { waitUntil: 'networkidle2', timeout: 120000 });
await page.waitForFunction(() => document.body.dataset.studioReady === '1', { timeout: 90000 });
await page.evaluate(() => window.__DT_STUDIO__.loadSceneFile('factory.scene.json'));
await page.waitForFunction(() => window.__DT_STUDIO__.state.scene?.id === 'factory-mvp', { timeout: 30000 });
await page.evaluate(() => { window.__DT_STUDIO__.state.tab = 'events'; });
await page.waitForSelector('[data-testid="script-add-entry"]', { timeout: 20000 });

// 1) 遥测事件：Motor-* rpm > 1500（上升沿）
await page.evaluate(() => {
  const S = window.__DT_STUDIO__;
  S.addEvent('telemetry');
  const evts = S.state.scene.events;
  const evt = evts[evts.length - 1];
  evt.id = 'rpm-over-speed';
  evt.trigger = { type: 'telemetry', match: { entityPattern: 'Motor-*', key: 'rpm' }, when: 'gt', value: 1500 };
  evt.actions = [];
  S.validateNow();
});
await page.waitForFunction(() => {
  return [...document.querySelectorAll('.card')].some((c) => {
    const inp = c.querySelector(':scope > .card-head input');
    return inp && inp.value === 'rpm-over-speed';
  });
}, { timeout: 15000 });

// 2) UI 点击「+ 脚本」→ 打开 Monaco 弹窗 → 写入示例 1 → 调试运行 → 应用
await page.evaluate(() => {
  const card = [...document.querySelectorAll('.card')].find((c) => {
    const inp = c.querySelector(':scope > .card-head input');
    return inp && inp.value === 'rpm-over-speed';
  });
  card.querySelector('[data-testid="add-script-action"]').click();
});
await page.waitForFunction(() => {
  const card = [...document.querySelectorAll('.card')].find((c) => {
    const inp = c.querySelector(':scope > .card-head input');
    return inp && inp.value === 'rpm-over-speed';
  });
  return !!(card && card.querySelector('[data-testid="script-edit"]'));
}, { timeout: 15000 });
await page.evaluate(() => {
  const card = [...document.querySelectorAll('.card')].find((c) => {
    const inp = c.querySelector(':scope > .card-head input');
    return inp && inp.value === 'rpm-over-speed';
  });
  card.querySelector('[data-testid="script-edit"]').click();
});
await page.waitForFunction(
  () => document.body.dataset.scriptEditorOpen === '1' && document.body.dataset.scriptEditorReady === '1',
  { timeout: 120000 },
);
ok('Studio: Monaco 编辑器就绪（动态加载）', true);

// ctx. 补全提示：extraLib 类型声明生效（triggerSuggest 确定性触发，worker 就绪前重试）
await page.evaluate(() => window.__DT_SCRIPT_EDITOR__.setValue('ctx.'));
await page.evaluate(() => window.__DT_SCRIPT_EDITOR__.triggerSuggest());
let completionOk = false;
for (let i = 0; i < 8 && !completionOk; i++) {
  await sleep(1200);
  completionOk = await page.evaluate(() => {
    const w = document.querySelector('.suggest-widget');
    return !!(w && /highlight/.test(w.textContent));
  });
  if (!completionOk) await page.evaluate(() => window.__DT_SCRIPT_EDITOR__.triggerSuggest());
}
ok('Studio: ctx. 补全提示（类型声明生效）', completionOk);

await page.evaluate((code) => window.__DT_SCRIPT_EDITOR__.setValue(code), CODE_RPM);
await sleep(600);
await shot(page, path.join(OUT, 'p2m3-studio-mono.png'));

await page.click('[data-testid="script-run"]');
await page.waitForFunction(() => {
  const log = document.querySelector('[data-testid="script-log"]');
  return log && log.textContent.includes('完成');
}, { timeout: 20000 });
const dbgLines = await page.evaluate(() => window.__DT_SCRIPT_EDITOR__.logs());
const dbgText = dbgLines.join('\n');
ok('Studio: 调试面板回显 ctx.log', dbgText.includes('log') && dbgText.includes('转速'), dbgLines[0] || '');
ok('Studio: 调试运行动作含 highlight+toast', dbgText.includes('highlight') && dbgText.includes('toast'), dbgLines[dbgLines.length - 1] || '');
await shot(page, path.join(OUT, 'p2m3-studio-debug.png'));

await page.click('[data-testid="script-apply"]');
await page.waitForFunction(() => document.body.dataset.scriptEditorOpen === '0', { timeout: 10000 });
const applied = await page.evaluate(() => {
  const S = window.__DT_STUDIO__;
  const evt = S.state.scene.events.find((e) => e.id === 'rpm-over-speed');
  return { script: evt.actions[0].script, version: S.state.scene.version };
});
ok('Studio: 内联脚本已应用且场景升级 v1.3', applied.script.trim() === CODE_RPM.trim() && applied.version === 1.3, `v${applied.version}`);

// 3) scripts 复用表：新建 → 重命名 tank-level-toast → Monaco 编辑示例 2
await page.click('[data-testid="script-add-entry"]');
await page.waitForSelector('.script-entry[data-script="script-1"]', { timeout: 10000 });
await page.evaluate(() => {
  const entry = document.querySelector('.script-entry[data-script="script-1"]');
  const input = entry.querySelector('.card-head input');
  input.value = 'tank-level-toast';
  input.dispatchEvent(new Event('change', { bubbles: true }));
});
await page.waitForSelector('.script-entry[data-script="tank-level-toast"]', { timeout: 10000 });
await page.click('[data-edit-script="tank-level-toast"]');
await page.waitForFunction(
  () => document.body.dataset.scriptEditorOpen === '1' && document.body.dataset.scriptEditorReady === '1',
  { timeout: 60000 },
);
await page.evaluate((code) => window.__DT_SCRIPT_EDITOR__.setValue(code), CODE_TANK);
await page.click('[data-testid="script-apply"]');
await page.waitForFunction(() => document.body.dataset.scriptEditorOpen === '0', { timeout: 10000 });

const tableScript = await page.evaluate(() => window.__DT_STUDIO__.state.scene.scripts['tank-level-toast']);
ok('Studio: scripts 表脚本已保存', String(tableScript).trim() === CODE_TANK.trim());

// 4) 点击事件：tank01 → 引用 scripts 表（UI 切换来源）
await page.evaluate(() => {
  const S = window.__DT_STUDIO__;
  S.addEvent('click');
  const evts = S.state.scene.events;
  const evt = evts[evts.length - 1];
  evt.id = 'tank-click-level';
  evt.trigger = { type: 'click', match: { nodePattern: 'tank01' } };
  evt.actions = [];
  S.validateNow();
});
await page.waitForFunction(() => {
  return [...document.querySelectorAll('.card')].some((c) => {
    const inp = c.querySelector(':scope > .card-head input');
    return inp && inp.value === 'tank-click-level';
  });
}, { timeout: 15000 });
await page.evaluate(() => {
  const card = [...document.querySelectorAll('.card')].find((c) => {
    const inp = c.querySelector(':scope > .card-head input');
    return inp && inp.value === 'tank-click-level';
  });
  card.querySelector('[data-testid="add-script-action"]').click();
});
await page.waitForFunction(() => {
  const card = [...document.querySelectorAll('.card')].find((c) => {
    const inp = c.querySelector(':scope > .card-head input');
    return inp && inp.value === 'tank-click-level';
  });
  return !!(card && card.querySelector('[data-testid="script-source"]'));
}, { timeout: 15000 });
await page.evaluate(() => {
  const card = [...document.querySelectorAll('.card')].find((c) => {
    const inp = c.querySelector(':scope > .card-head input');
    return inp && inp.value === 'tank-click-level';
  });
  const sel = card.querySelector('[data-testid="script-source"]');
  sel.value = 'ref';
  sel.dispatchEvent(new Event('change', { bubbles: true }));
});
await page.waitForFunction(() => {
  const S = window.__DT_STUDIO__;
  const evt = S.state.scene.events.find((e) => e.id === 'tank-click-level');
  return evt && evt.actions[0] && evt.actions[0].scriptId === 'tank-level-toast';
}, { timeout: 10000 });
ok('Studio: 点击事件引用 scriptId', true);

// 5) 客户端校验能拦截脚本语法错误（validateNow）
const clientCheck = await page.evaluate(() => {
  const S = window.__DT_STUDIO__;
  const scripts = S.state.scene.scripts;
  const saved = scripts['tank-level-toast'];
  scripts['tank-level-toast'] = 'function (';
  S.validateNow();
  const bad = { ok: S.state.validation.ok, errors: S.state.validation.errors.map((e) => e.message) };
  scripts['tank-level-toast'] = saved;
  S.validateNow();
  return { bad, restored: S.state.validation.ok };
});
ok('Studio: 客户端语法校验拦截非法脚本', !clientCheck.bad.ok && clientCheck.bad.errors.some((m) => m.includes('语法')), JSON.stringify(clientCheck.bad.errors).slice(0, 160));
ok('Studio: 恢复后校验通过', clientCheck.restored === true);

// 6) 保存 script-demo.scene.json（public + dist）
const saveRes = await page.evaluate(async () => {
  const S = window.__DT_STUDIO__;
  S.state.file = 'script-demo.scene.json';
  const saved = await S.saveScene();
  return {
    saved,
    file: S.state.file,
    dirty: S.state.dirty,
    version: S.state.scene.version,
    scripts: Object.keys(S.state.scene.scripts || {}).length,
    scriptActions: (S.state.scene.events || []).reduce((n, e) => n + (e.actions || []).filter((a) => a.type === 'script').length, 0),
  };
});
ok('Studio: 保存成功', saveRes.saved === true && saveRes.dirty === false, saveRes.file);
ok('Studio: 场景统计（scripts=1, scriptActions=2, v1.3）', saveRes.scripts === 1 && saveRes.scriptActions === 2 && saveRes.version === 1.3, JSON.stringify(saveRes));
await shot(page, path.join(OUT, 'p2m3-studio-events.png'));

// 7) 服务端脚本语法校验：非法脚本 POST → 400
const badPost = await page.evaluate(async () => {
  const S = window.__DT_STUDIO__;
  const scene = JSON.parse(JSON.stringify(S.snapshot()));
  scene.scripts = { bad: 'function (' };
  const res = await fetch('/api/scene', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ file: 'bad-script-test.scene.json', scene }),
  });
  const data = await res.json();
  return { status: res.status, error: data.error, errors: data.errors };
});
ok('Server: 非法脚本保存被拒（400 脚本校验失败）', badPost.status === 400 && badPost.error === '脚本校验失败', JSON.stringify(badPost.errors).slice(0, 200));

const studioErrors = flushStudio().filter((e) => !((e.loc || '').includes('/api/scene') && e.text.includes('400')));
ok('Studio: 无 console 错误', studioErrors.length === 0, JSON.stringify(studioErrors.slice(0, 3)));
await page.close();

// ============ Runtime ============
const rtPage = await browser.newPage();
const flushRt = watch(rtPage, 'runtime');
await rtPage.goto(`${RUNTIME}/?demo=1&scene=/scenes/script-demo.scene.json`, { waitUntil: 'networkidle2', timeout: 120000 });
await rtPage.waitForFunction(() => !!window.__DT_RUNTIME__, { timeout: 60000 });

// 遥测上升沿：demo 曲线 rpm = 1450+120·sin(t/7) 于 t≈3.0s 越过 1500
await rtPage.waitForFunction(() => Number(document.body.dataset.scriptRuns) >= 1, { timeout: 30000 });
// scriptRuns 在脚本入队时即 +1；scriptLast 在 Worker 回传后写入，等它落定避免采样竞态
await rtPage.waitForFunction(() => {
  try {
    const last = JSON.parse(document.body.dataset.scriptLast || 'null');
    return !!(last && last.ok === true);
  } catch (_) {
    return false;
  }
}, { timeout: 15000 }).catch(() => {});
const rtState = await rtPage.evaluate(() => {
  const b = document.body.dataset;
  const toast = document.getElementById('toast');
  return {
    runs: Number(b.scriptRuns),
    errors: Number(b.scriptErrors),
    actions: b.scriptLastActions || '',
    last: b.scriptLast ? JSON.parse(b.scriptLast) : null,
    table: b.scriptTable,
    scriptActions: b.scriptActions,
    toast: { text: toast.textContent, show: toast.classList.contains('show') },
  };
});
ok('Runtime: 遥测脚本已执行', rtState.runs >= 1, `runs=${rtState.runs}`);
ok('Runtime: 无脚本错误', rtState.errors === 0);
ok('Runtime: 脚本动作 highlight+toast', rtState.actions.includes('highlight') && rtState.actions.includes('toast'), rtState.actions);
ok('Runtime: scriptLast ok', !!rtState.last && rtState.last.ok === true, JSON.stringify(rtState.last));
ok('Runtime: 转速超限 toast 可见', rtState.toast.show && rtState.toast.text.includes('转速超限'), rtState.toast.text);
ok('Runtime: scripts 表加载', rtState.table === '1' && rtState.scriptActions === '2', `table=${rtState.table}`);
await shot(rtPage, path.join(OUT, 'p2m3-runtime-script.png'));

// 沙箱安全：网络/DOM/逃逸面遮蔽
const escape = await rtPage.evaluate(async () => {
  const rt = window.__DT_RUNTIME__;
  const res = await rt.sandbox.run(
    "ctx.log([typeof fetch, typeof document, typeof window, typeof self, typeof importScripts, typeof WebAssembly, typeof XMLHttpRequest, typeof localStorage].join(','));",
    { event: { type: 'manual', entity: null, key: null, value: null, node: null, ts: Date.now() }, entities: {}, nodes: [], timeoutMs: 1500 },
  );
  return { ok: res.ok, logs: res.logs, error: res.error };
});
ok('Sandbox: 全局逃逸面已遮蔽', escape.ok && escape.logs[0] === 'undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined', escape.logs[0] || escape.error);

// 死循环 300ms 强制终止
const timeoutRun = await rtPage.evaluate(async () => {
  const rt = window.__DT_RUNTIME__;
  const t0 = performance.now();
  const res = await rt.sandbox.run('while (true) {}', { event: { type: 'manual' }, entities: {}, nodes: [], timeoutMs: 300 });
  return { ok: res.ok, timedOut: res.timedOut, error: res.error, ms: Math.round(performance.now() - t0) };
});
ok('Sandbox: 死循环超时强制终止', timeoutRun.ok === false && timeoutRun.timedOut === true && timeoutRun.ms < 1500 && String(timeoutRun.error).includes('>300ms'), `ms=${timeoutRun.ms} ${timeoutRun.error || ''}`);

// 语法错误回显
const syntaxRun = await rtPage.evaluate(async () => {
  const rt = window.__DT_RUNTIME__;
  const res = await rt.sandbox.run('function (', { event: { type: 'manual' }, entities: {}, nodes: [], timeoutMs: 1000 });
  return { ok: res.ok, error: res.error };
});
ok('Sandbox: 语法错误回显', syntaxRun.ok === false && String(syntaxRun.error).includes('语法错误'), syntaxRun.error);

// 点击储罐（真实 canvas 点击，投影 tank01 包围球中心）
const clickInfo = await rtPage.evaluate(() => {
  const rt = window.__DT_RUNTIME__;
  const root = rt.roots.get('tank01');
  let best = root;
  let bestR = -1;
  for (const m of [root, ...(root.getChildMeshes ? root.getChildMeshes() : [])]) {
    if (!m.getBoundingInfo) continue;
    const r = m.getBoundingInfo().boundingSphere.radiusWorld;
    if (r > bestR) { bestR = r; best = m; }
  }
  const center = best.getBoundingInfo().boundingSphere.centerWorld;
  const engine = rt.engine;
  const cam = rt.scene.activeCamera;
  const V3 = center.constructor;
  const M = rt.scene.getTransformMatrix().constructor;
  const w = engine.getRenderWidth();
  const h = engine.getRenderHeight();
  const p = V3.Project(center, M.Identity(), rt.scene.getTransformMatrix(), cam.viewport.toGlobal(w, h));
  const canvas = document.getElementById('renderCanvas');
  const rect = canvas.getBoundingClientRect();
  return {
    x: rect.left + (p.x / w) * rect.width,
    y: rect.top + (p.y / h) * rect.height,
    cssX: p.x, cssY: p.y,
    mesh: best.name,
    w, h,
  };
});
const runsBeforeClick = await rtPage.evaluate(() => Number(document.body.dataset.scriptRuns));
await rtPage.mouse.click(clickInfo.x, clickInfo.y);
let clickOk = false;
try {
  await rtPage.waitForFunction(() => {
    const t = document.getElementById('toast');
    return t && t.classList.contains('show') && t.textContent.includes('储罐液位');
  }, { timeout: 6000 });
  clickOk = true;
} catch (_) { /* fallback below */ }

if (!clickOk) {
  // 投影点击未命中时回退：同一点 scene.pick + handleClick（仍走同一事件链路）
  const fallback = await rtPage.evaluate(({ cssX, cssY }) => {
    const rt = window.__DT_RUNTIME__;
    const pick = rt.scene.pick(cssX, cssY);
    if (!pick || !pick.hit) return { hit: false };
    rt.events.handleClick(pick);
    return { hit: true, mesh: pick.pickedMesh && pick.pickedMesh.name };
  }, clickInfo);
  console.log('click fallback:', JSON.stringify(fallback));
  await rtPage.waitForFunction(() => {
    const t = document.getElementById('toast');
    return t && t.classList.contains('show') && t.textContent.includes('储罐液位');
  }, { timeout: 6000 });
}
const clickRes = await rtPage.evaluate(() => {
  const t = document.getElementById('toast');
  const insp = document.getElementById('inspector');
  return {
    toast: t.textContent,
    show: t.classList.contains('show'),
    runs: Number(document.body.dataset.scriptRuns),
    selected: insp.classList.contains('show'),
    selName: document.getElementById('inspName').textContent,
  };
});
ok('Runtime: 点击储罐脚本触发液位 toast', clickRes.show && clickRes.toast.includes('储罐液位'), clickRes.toast);
ok('Runtime: 点击后选中储罐', clickRes.selected, clickRes.selName);
ok('Runtime: 点击脚本计数递增', clickRes.runs > runsBeforeClick, `${runsBeforeClick} → ${clickRes.runs}`);
await shot(rtPage, path.join(OUT, 'p2m3-runtime-click.png'));

// v1 场景向后兼容：factory 仍可加载
const factoryPage = await browser.newPage();
const flushFactory = watch(factoryPage, 'factory');
await factoryPage.goto(`${RUNTIME}/?demo=1`, { waitUntil: 'networkidle2', timeout: 120000 });
await factoryPage.waitForFunction(() => !!window.__DT_RUNTIME__, { timeout: 60000 });
const factoryOk = await factoryPage.evaluate(() => ({
  sceneId: window.__DT_RUNTIME__.sceneJson.id,
  version: window.__DT_RUNTIME__.sceneJson.version,
  scripts: document.body.dataset.scriptTable ?? '0',
}));
ok('Runtime: v1 factory 场景向后兼容', factoryOk.sceneId === 'factory-mvp' && !factoryOk.scripts.includes('1'), JSON.stringify(factoryOk));
await factoryPage.close();

const rtErrors = flushRt();
ok('Runtime: 无 console 错误', rtErrors.length === 0, JSON.stringify(rtErrors.slice(0, 3)));

await browser.close();

// 留档 scene JSON（便于复查）
const scenePath = REPO_ROOT + '/viewer/public/scenes/script-demo.scene.json';
if (fs.existsSync(scenePath)) {
  fs.copyFileSync(scenePath, path.join(OUT, 'script-demo.scene.json'));
}

const passed = results.filter((r) => r.pass).length;
console.log(`\n===== P2-M3 验证：${passed}/${results.length} 通过 =====`);
process.exit(process.exitCode || 0);
