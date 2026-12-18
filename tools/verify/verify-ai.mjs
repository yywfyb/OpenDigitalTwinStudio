// P3-AI 端到端验证：本地随机端口 Mock OpenAI（绝不访问外网）+ Studio UI 四项能力 + 应用结果 + 安全回归。
// 运行前提：Studio 127.0.0.1:5190 已启动；Node 24；系统 Chrome。
// 配置安全：测试会自动备份并在结束时按字节恢复 data/ai/config.json；测试中只使用临时测试 Key。
import puppeteer from 'puppeteer-core';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setupStudioAuth, setBrowserCookie } from './lib/studio-auth.mjs';

// Chrome 可执行文件：CI 或非默认安装路径可用 CHROME_PATH 覆盖
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

// 仓库根目录（由脚本自身位置推导，兼容 Windows / Linux CI）
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const ROOT = REPO_ROOT;
const STUDIO = process.env.STUDIO_URL || 'http://127.0.0.1:5190';
const OUT = path.resolve(process.env.OUT_DIR || path.join(ROOT, 'logs'));
const CONFIG_PATH = path.join(ROOT, 'data/ai/config.json');
const TEST_KEY = 'sk-test-AI-1234';
const LOCAL_SCENE = JSON.parse(fs.readFileSync(path.join(ROOT, 'viewer/public/scenes/factory.scene.json'), 'utf8'));
fs.mkdirSync(OUT, { recursive: true });

// 权限管理 v1：登录 Studio（宿主 fetch 自动带会话；浏览器注入 Cookie）
const AUTH = await setupStudioAuth();

const originalConfig = fs.existsSync(CONFIG_PATH) ? fs.readFileSync(CONFIG_PATH) : null;
const results = [];
function ok(name, cond, detail = '') {
  results.push({ name, pass: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  · ' + detail : ''}`);
  if (!cond) process.exitCode = 1;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function restoreConfig() {
  try {
    if (originalConfig === null) {
      if (fs.existsSync(CONFIG_PATH)) fs.unlinkSync(CONFIG_PATH);
    } else {
      fs.writeFileSync(CONFIG_PATH, originalConfig);
    }
    console.log('config restored:', fs.existsSync(CONFIG_PATH) ? fs.statSync(CONFIG_PATH).size + ' bytes' : 'absent');
  } catch (e) {
    console.error('config restore failed:', e.message);
    process.exitCode = 1;
  }
}

async function api(pathname, options) {
  const res = await fetch(STUDIO + pathname, options);
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  return { status: res.status, data };
}

async function startMock() {
  const child = spawn(process.execPath, [path.join(ROOT, 'tools/mock-openai/server.mjs')], {
    cwd: ROOT,
    env: { ...process.env, MOCK_OPENAI_PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('mock start timeout\n' + output)), 15000);
    child.stdout.on('data', (chunk) => {
      output += chunk.toString();
      const match = /MOCK_OPENAI_READY (\d+)/.exec(output);
      if (match) {
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    });
    child.stderr.on('data', (chunk) => { output += chunk.toString(); });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`mock exited ${code}\n${output}`));
    });
  });
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`);
      if (res.ok) return { child, port, output: () => output };
    } catch { /* retry */ }
    await sleep(100);
  }
  throw new Error('mock health check failed');
}

async function setInput(page, selector, value) {
  await page.waitForSelector(selector, { visible: true, timeout: 15000 });
  await page.$eval(selector, (el, v) => {
    el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

let browser = null;
let page = null;
let mock = null;
const browserErrors = [];
const expectedConsole = [];
const aiRequests = [];

try {
  // ===== 0) 启动本地 mock（随机端口）=====
  mock = await startMock();
  const mockBase = `http://127.0.0.1:${mock.port}/v1`;
  console.log('mock port:', mock.port);
  ok('mock OpenAI 启动在随机端口', mock.port > 0 && mock.port !== 5299, `port=${mock.port}`);

  // ===== 1) 未配置引导 + 服务端拒绝 =====
  const reset = await api('/api/ai/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: true, baseUrl: '', model: 'deepseek-chat', apiKey: '', clearApiKey: true }),
  });
  ok('测试前重置 AI 配置为空', reset.status === 200 && reset.data?.config?.configured === false);
  ok('配置 GET 不回显 apiKey 字段', reset.data?.config && !('apiKey' in reset.data.config));
  const blocked = await api('/api/ai/scene', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ instruction: '无配置不应调用上游', scene: LOCAL_SCENE }),
  });
  ok('无配置时 API 返回 409 引导且不崩溃', blocked.status === 409 && blocked.data?.code === 'AI_NOT_CONFIGURED', blocked.data?.error || '');
  const statsBefore = await (await fetch(`http://127.0.0.1:${mock.port}/debug/stats`)).json();
  ok('无配置请求没有触达 mock 上游', statsBefore.stats.total === 0);

  browser = await puppeteer.launch({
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
  page = await browser.newPage();
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (expectedConsole.some((p) => text.includes(p))) return;
    browserErrors.push({ kind: 'console', text: text.slice(0, 500) });
  });
  page.on('pageerror', (e) => browserErrors.push({ kind: 'pageerror', text: String(e).slice(0, 500) }));
  page.on('request', (req) => {
    if (!req.url().includes('/api/ai/')) return;
    aiRequests.push({ url: req.url(), method: req.method(), postData: req.postData() || '' });
  });

  await page.goto(STUDIO + '/', { waitUntil: 'networkidle2', timeout: 120000 });
  await page.waitForFunction(() => document.body.dataset.studioReady === '1', { timeout: 90000 });
  await page.evaluate(() => window.__DT_STUDIO__.loadSceneFile('factory.scene.json'));
  await page.waitForFunction(() => window.__DT_STUDIO__.state.scene?.id === 'factory-mvp', { timeout: 30000 });

  await page.click('[data-testid="ai-open"]');
  await page.waitForSelector('[data-testid="ai-drawer"]', { visible: true, timeout: 15000 });
  await page.waitForSelector('[data-testid="ai-config-guide"]', { visible: true, timeout: 15000 });
  await page.screenshot({ path: path.join(OUT, 'p3ai-ai-no-config.png') });
  ok('UI：未配置时显示引导（不崩溃）', true);
  ok('UI：未配置状态标记', await page.$eval('[data-testid="ai-config-status"]', (el) => el.dataset.configured === '0'));

  // ===== 2) 通过 UI 保存 mock 配置 =====
  await page.click('[data-testid="ai-open-settings"]');
  await setInput(page, '[data-testid="ai-config-baseurl"]', mockBase);
  await setInput(page, '[data-testid="ai-config-model"]', 'mock-model');
  await setInput(page, '[data-testid="ai-config-key"]', TEST_KEY);
  await setInput(page, '[data-testid="ai-config-temperature"]', '0.1');
  await page.click('[data-testid="ai-config-save"]');
  await page.waitForFunction(() => document.querySelector('[data-testid="ai-config-status"]')?.dataset.configured === '1', { timeout: 20000 });
  const cfg = await api('/api/ai/config');
  ok('API：配置已保存且 configured=true', cfg.data?.config?.configured === true, cfg.data?.config?.model || '');
  ok('API：GET 仍不回显 apiKey', cfg.data?.config && !('apiKey' in cfg.data.config));
  ok('API：Key 仅显示尾号掩码', typeof cfg.data?.config?.apiKeyMasked === 'string' && cfg.data.config.apiKeyMasked.endsWith('1234') && !cfg.data.config.apiKeyMasked.includes(TEST_KEY), cfg.data?.config?.apiKeyMasked || '');
  const savedFile = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  ok('配置文件中保存测试 Key（仅本机、不回显）', savedFile.apiKey === TEST_KEY);
  await sleep(300);
  await page.screenshot({ path: path.join(OUT, 'p3ai-ai-settings.png') });
  ok('UI：设置保存后状态为已配置', true);

  // ===== 3) 场景生成 → diff → 应用 =====
  await page.click('[data-ai-tab="scene"]');
  await setInput(page, '[data-testid="ai-instruction"]', '给工厂加一台冷却塔连到 Tank-01');
  await page.click('[data-testid="ai-generate"]');
  await page.waitForFunction(() => window.__DT_AI__?.state?.result?.type === 'scene' && !window.__DT_AI__.state.busy, { timeout: 30000 });
  const sceneResult = await page.evaluate(() => {
    const s = window.__DT_AI__.state;
    return {
      valid: s.result?.validation?.valid,
      errors: s.result?.validation?.errors || [],
      summary: s.result?.summary,
      patch: s.result?.patch?.length || 0,
      diffTotal: s.diff?.counts?.total || 0,
      hasTower: (s.result?.candidate?.nodes || []).some((n) => n.id === 'coolingtower01'),
      hasPipe: (s.result?.candidate?.nodes || []).some((n) => n.id === 'pipe-cooling01'),
    };
  });
  ok('场景：AI 候选通过 Ajv + 语义校验', sceneResult.valid === true, JSON.stringify(sceneResult.errors));
  ok('场景：返回 patch 并生成 diff 预览', sceneResult.patch === 2 && sceneResult.diffTotal > 0, `patch=${sceneResult.patch}, diff=${sceneResult.diffTotal}`);
  ok('场景：候选包含冷却塔与连接管道', sceneResult.hasTower && sceneResult.hasPipe, sceneResult.summary);
  ok('UI：diff 预览 DOM 已渲染', Number(await page.$eval('[data-testid="ai-diff"]', (el) => el.dataset.count)) > 0);
  await page.screenshot({ path: path.join(OUT, 'p3ai-ai-scene-diff.png') });

  await page.click('[data-testid="ai-apply"]');
  await page.waitForFunction(() => {
    const nodes = window.__DT_STUDIO__.state.scene?.nodes || [];
    return nodes.some((n) => n.id === 'coolingtower01') && nodes.some((n) => n.id === 'pipe-cooling01');
  }, { timeout: 20000 });
  const sceneApplied = await page.evaluate(() => ({
    dirty: window.__DT_STUDIO__.state.dirty,
    ok: window.__DT_STUDIO__.state.validation.ok,
    nodes: window.__DT_STUDIO__.state.scene.nodes.length,
    applied: window.__DT_AI__.state.applied,
  }));
  ok('场景：用户确认后写入草稿（尚未保存）', sceneApplied.dirty === true && sceneApplied.applied === true, `nodes=${sceneApplied.nodes}`);
  ok('场景：应用后编辑器校验通过', sceneApplied.ok === true);
  await page.waitForFunction(() => {
    const names = (window.__DT_STUDIO__.editor?.scene?.meshes || []).map((m) => m.name);
    return names.includes('coolingtower01.shell') && names.includes('pipe-cooling01');
  }, { timeout: 20000 }).catch(() => {});
  const meshBuilt = await page.evaluate(() => {
    const names = (window.__DT_STUDIO__.editor?.scene?.meshes || []).map((m) => m.name);
    return {
      tower: names.includes('coolingtower01.shell'),
      pipe: names.includes('pipe-cooling01'),
      meshCount: names.length,
    };
  });
  ok('场景：3D 视图已重建并包含冷却塔/管道网格', meshBuilt.tower && meshBuilt.pipe, `meshes=${meshBuilt.meshCount}`);
  await sleep(900);
  await page.screenshot({ path: path.join(OUT, 'p3ai-ai-scene-applied.png') });

  // ===== 4) 大屏生成 → diff → 应用 2D =====
  await page.click('[data-ai-tab="screen"]');
  await setInput(page, '[data-testid="ai-instruction"]', '生成冷却系统监控大屏：标题、转速/液位指标、趋势图、温度仪表和液位进度条');
  await page.click('[data-testid="ai-generate"]');
  await page.waitForFunction(() => window.__DT_AI__?.state?.result?.type === 'screen' && !window.__DT_AI__.state.busy, { timeout: 30000 });
  const screenResult = await page.evaluate(() => {
    const s = window.__DT_AI__.state;
    const ui = s.result?.candidate?.ui;
    const types = [...new Set((ui?.components || []).map((c) => c.type))];
    return {
      valid: s.result?.validation?.valid,
      errors: s.result?.validation?.errors || [],
      canvas: ui?.canvas,
      count: ui?.components?.length || 0,
      types,
      diffTotal: s.diff?.counts?.total || 0,
    };
  });
  ok('大屏：候选通过校验且固定 1920×1080 screen', screenResult.valid === true && screenResult.canvas?.width === 1920 && screenResult.canvas?.height === 1080 && screenResult.canvas?.mode === 'screen', JSON.stringify(screenResult.errors));
  ok('大屏：仅使用现有组件类型并生成布局', screenResult.count === 7 && screenResult.types.every((t) => ['echarts.line', 'echarts.bar', 'echarts.gauge', 'text', 'image', 'progress', 'metric'].includes(t)), screenResult.types.join(','));
  ok('大屏：diff 预览存在', screenResult.diffTotal > 0, `diff=${screenResult.diffTotal}`);
  await page.screenshot({ path: path.join(OUT, 'p3ai-ai-screen-diff.png') });

  await page.click('[data-testid="ai-apply"]');
  await page.waitForFunction(() => window.__DT_STUDIO__.state.viewMode === '2d', { timeout: 20000 });
  await page.waitForFunction(() => document.querySelectorAll('.canvas2d-item').length >= 7, { timeout: 30000 });
  const screenApplied = await page.evaluate(() => ({
    count: window.__DT_STUDIO__.state.scene?.ui?.components?.length || 0,
    mode: window.__DT_STUDIO__.state.scene?.ui?.canvas?.mode,
    bodyComponents: document.body.dataset.uiComponents,
    dirty: window.__DT_STUDIO__.state.dirty,
  }));
  ok('大屏：应用到 2D 画布并切换视图', screenApplied.count === 7 && screenApplied.mode === 'screen' && screenApplied.bodyComponents === '7', `dirty=${screenApplied.dirty}`);
  await sleep(700);
  await page.screenshot({ path: path.join(OUT, 'p3ai-ai-screen-applied.png') });

  // ===== 5) 事件脚本生成 → 插入 Monaco → 应用事件 =====
  await page.click('[data-testid="ai-close"]');
  await page.evaluate(() => {
    const S = window.__DT_STUDIO__;
    S.state.tab = 'events';
    const evt = (S.state.scene.events || []).find((e) => e.id === 'select-on-click');
    if (evt && !evt.actions.some((a) => a.type === 'script')) S.addAction(evt, 'script');
    S.validateNow();
  });
  await page.waitForSelector('[data-testid="script-edit"]', { visible: true, timeout: 15000 });
  await page.click('[data-testid="script-edit"]');
  await page.waitForFunction(
    () => document.body.dataset.scriptEditorOpen === '1' && document.body.dataset.scriptEditorReady === '1',
    { timeout: 120000 },
  );
  await page.click('[data-testid="script-ai"]');
  await page.waitForSelector('[data-testid="ai-drawer"]', { visible: true, timeout: 15000 });
  await page.waitForFunction(() => window.__DT_AI__.state.mode === 'script', { timeout: 10000 });
  const scriptContext = await page.$eval('.ai-context', (el) => el.textContent.replace(/\s+/g, ' '));
  ok('脚本：从 Monaco 唤起并带入事件上下文', scriptContext.includes('select-on-click') && scriptContext.includes('click'), scriptContext.slice(0, 140));
  await setInput(page, '[data-testid="ai-instruction"]', '点击电机时高亮电机；转速超过 1200 时弹出警告');
  await page.click('[data-testid="ai-generate"]');
  await page.waitForFunction(() => window.__DT_AI__?.state?.result?.type === 'script' && !window.__DT_AI__.state.busy, { timeout: 30000 });
  const scriptResult = await page.evaluate(() => ({
    valid: window.__DT_AI__.state.result?.validation?.valid,
    marker: window.__DT_AI__.state.result?.code?.includes('AI 生成（mock）'),
    code: window.__DT_AI__.state.result?.code || '',
  }));
  ok('脚本：服务端语法校验通过并含 mock 标记', scriptResult.valid === true && scriptResult.marker === true);
  await page.screenshot({ path: path.join(OUT, 'p3ai-ai-script-preview.png') });

  await page.click('[data-testid="ai-insert-script"]');
  await page.waitForFunction(() => (window.__DT_SCRIPT_EDITOR__?.getValue?.() || '').includes('AI 生成（mock）'), { timeout: 10000 });
  const inserted = await page.evaluate(() => ({
    editor: window.__DT_SCRIPT_EDITOR__.getValue(),
    applied: window.__DT_AI__.state.applied,
    syntaxOk: typeof window.__DT_SCRIPT_EDITOR__.getValue === 'function',
  }));
  ok('脚本：校验通过后插入 Monaco（保留事件弹窗）', inserted.editor.includes('AI 生成（mock）') && inserted.applied === true);
  await page.screenshot({ path: path.join(OUT, 'p3ai-ai-script-insert.png') });

  await page.click('[data-testid="ai-close"]');
  await page.click('[data-testid="script-apply"]');
  await page.waitForFunction(() => document.body.dataset.scriptEditorOpen === '0', { timeout: 10000 });
  const scriptApplied = await page.evaluate(() => {
    const evt = window.__DT_STUDIO__.state.scene.events.find((e) => e.id === 'select-on-click');
    const action = evt?.actions.find((a) => a.type === 'script');
    return { hasMarker: !!action?.script?.includes('AI 生成（mock）'), valid: window.__DT_STUDIO__.state.validation.ok };
  });
  ok('脚本：应用代码后写回事件动作并保持校验通过', scriptApplied.hasMarker && scriptApplied.valid);

  // ===== 6) 诊断助手（console 错误 + 校验/事件摘要）=====
  expectedConsole.push('AI 诊断验证错误');
  await page.evaluate(() => console.error('AI 诊断验证错误：Tank-01 level undefined'));
  await page.evaluate(() => { window.__DT_STUDIO__.state.tab = 'validation'; });
  await page.waitForSelector('[data-testid="ai-diagnose-open"]', { visible: true, timeout: 15000 });
  await page.click('[data-testid="ai-diagnose-open"]');
  await page.waitForSelector('[data-testid="ai-drawer"]', { visible: true, timeout: 15000 });
  await page.waitForFunction(() => window.__DT_AI__.state.mode === 'diagnose', { timeout: 10000 });
  const diagContext = await page.$eval('[data-testid="ai-diag-context"]', (el) => el.textContent.replace(/\s+/g, ' '));
  ok('诊断：收集 console 错误与校验/事件摘要', /console 错误 [1-9]/.test(diagContext), diagContext.slice(0, 140));
  await page.click('[data-testid="ai-generate"]');
  await page.waitForFunction(() => window.__DT_AI__?.state?.result?.type === 'diagnosis' && !window.__DT_AI__.state.busy, { timeout: 30000 });
  const diagnosis = await page.evaluate(() => ({
    severity: window.__DT_AI__.state.result?.severity,
    causes: window.__DT_AI__.state.result?.causes?.length || 0,
    suggestions: window.__DT_AI__.state.result?.suggestions?.length || 0,
    text: document.querySelector('[data-testid="ai-diagnosis"]')?.textContent?.replace(/\s+/g, ' ') || '',
  }));
  ok('诊断：返回原因与修复建议（无自动修改）', diagnosis.causes >= 1 && diagnosis.suggestions >= 1 && diagnosis.text.includes('修复建议'), `severity=${diagnosis.severity}`);
  await page.screenshot({ path: path.join(OUT, 'p3ai-ai-diagnosis.png') });

  // ===== 7) 安全与 mock 调用统计 =====
  const requestsWithKey = aiRequests.filter((r) => !r.url.endsWith('/api/ai/config') && r.postData.includes(TEST_KEY));
  ok('安全：生成请求不包含 API Key（仅配置保存接口例外）', requestsWithKey.length === 0, `checked=${aiRequests.length}`);
  const configRequests = aiRequests.filter((r) => r.url.endsWith('/api/ai/config'));
  ok('安全：配置保存请求与读取请求分离', configRequests.length >= 1);
  const stats = await (await fetch(`http://127.0.0.1:${mock.port}/debug/stats`)).json();
  const caps = stats.stats.byCapability || {};
  ok(
    'mock：四项能力各至少调用一次（无真实外部 API）',
    caps.scene >= 1 && caps.screen >= 1 && caps.script >= 1 && caps.diagnose >= 1 && stats.stats.total === 4,
    JSON.stringify(caps),
  );

  ok('浏览器：无未预期 console/page 错误', browserErrors.length === 0, JSON.stringify(browserErrors.slice(0, 4)));

  await page.evaluate(() => window.__DT_STUDIO__.loadSceneFile('factory.scene.json'));
  await page.waitForFunction(() => window.__DT_STUDIO__.state.scene?.id === 'factory-mvp' && window.__DT_STUDIO__.state.scene?.nodes.length === 12, { timeout: 20000 });
  console.log('scene draft restored to factory.scene.json');
} catch (e) {
  ok('验证脚本执行完成（未抛异常）', false, e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : String(e));
} finally {
  try {
    if (page) await page.evaluate(() => window.__DT_STUDIO__?.loadSceneFile?.('factory.scene.json'));
  } catch { /* ignore */ }
  try { await browser?.close(); } catch { /* ignore */ }
  try { mock?.child?.kill(); } catch { /* ignore */ }
  restoreConfig();
}

const passed = results.filter((r) => r.pass).length;
console.log(`\nP3-AI verify: ${passed}/${results.length} PASS`);
console.log('screenshots:', OUT);
if (passed !== results.length) process.exitCode = 1;
