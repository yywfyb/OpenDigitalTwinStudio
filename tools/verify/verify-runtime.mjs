// P1 Runtime 验证：?demo=1 场景渲染/动画 + ?debug=1 Inspector。
import puppeteer from 'puppeteer-core';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

// Chrome 可执行文件：CI 或非默认安装路径可用 CHROME_PATH 覆盖
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

// 仓库根目录（由脚本自身位置推导，兼容 Windows / Linux CI）
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const BASE = process.env.RUNTIME_URL || 'http://127.0.0.1:5180';
const OUT = path.resolve(process.env.OUT_DIR || REPO_ROOT + '/logs');
fs.mkdirSync(OUT, { recursive: true });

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

function watch(page, label) {
  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push({ text: m.text().slice(0, 300), loc: m.location().url || '' });
  });
  page.on('pageerror', (e) => errors.push({ text: 'pageerror: ' + String(e).slice(0, 300) }));
  return () => console.log(`${label} console.errors:`, JSON.stringify(errors.slice(0, 10), null, 1));
}

const page = await browser.newPage();
const flushDemo = watch(page, 'demo');
await page.goto(`${BASE}/?demo=1`, { waitUntil: 'networkidle2', timeout: 90000 });
await page.waitForFunction(() => document.body.dataset.sceneReady === '1', { timeout: 45000 });
await new Promise((r) => setTimeout(r, 4000));

const summary = await page.evaluate(() => {
  const rt = window.__DT_RUNTIME__;
  const find = (n) => rt.scene.getTransformNodeByName(n) || rt.scene.getMeshByName(n);
  const shaft = find('motor01.shaft');
  const liquid = find('tank01.liquid');
  return {
    dataset: {
      sceneReady: document.body.dataset.sceneReady,
      sceneId: document.body.dataset.sceneId,
      sceneUrl: document.body.dataset.sceneUrl,
      nodes: document.body.dataset.nodes,
      bindings: document.body.dataset.bindings,
      debug: document.body.dataset.debug || null,
    },
    status: (document.getElementById('statusText') || {}).textContent,
    nodesBuilt: rt.roots.size,
    entities: [...rt.entityRoots.values()].map((e) => `${e.entity}->${e.nodeId}`),
    bindingRules: rt.rules.length,
    labels: rt.labels.length,
    shaftRotationY: shaft ? shaft.rotation.y : null,
    liquidScaleY: liquid ? liquid.scaling.y : null,
  };
});

await new Promise((r) => setTimeout(r, 1500));
const shaftRotation2 = await page.evaluate(() => {
  const scene = window.__DT_RUNTIME__.scene;
  const shaft = scene.getTransformNodeByName('motor01.shaft') || scene.getMeshByName('motor01.shaft');
  return shaft ? shaft.rotation.y : null;
});
summary.shaftRotationY2 = shaftRotation2;
summary.shaftSpinning = shaftRotation2 !== summary.shaftRotationY;

await page.screenshot({ path: path.join(OUT, 'p1-runtime-demo.png') });
flushDemo();
console.log('runtime summary:', JSON.stringify(summary, null, 1));

// ---- Inspector 调试模式 ----
const debugPage = await browser.newPage();
const flushDebug = watch(debugPage, 'debug');
await debugPage.goto(`${BASE}/?demo=1&debug=1`, { waitUntil: 'networkidle2', timeout: 90000 });
await debugPage.waitForFunction(() => document.body.dataset.debug === '1', { timeout: 60000 });
await new Promise((r) => setTimeout(r, 2500));
const debugInfo = await debugPage.evaluate(() => ({
  visible: !!window.__DT_RUNTIME__?.scene?.debugLayer?.isVisible?.(),
  inspectorRoot:
    !!document.querySelector('.inspector') ||
    !!document.querySelector('[class*="inspector"]') ||
    !!document.querySelector('[data-babylon-inspector]'),
  title: document.title,
}));
console.log('debug info:', JSON.stringify(debugInfo, null, 1));
await debugPage.screenshot({ path: path.join(OUT, 'p1-runtime-debug.png') });
flushDebug();

await browser.close();
if (!summary.shaftSpinning) {
  console.error('FAIL: shaft 未旋转（遥测绑定未生效）');
  process.exit(1);
}
if (!debugInfo.visible) {
  console.error('FAIL: Babylon Inspector 未显示');
  process.exit(1);
}
console.log('PASS');
