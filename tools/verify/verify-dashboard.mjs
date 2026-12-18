// 首次登录并用无头 Chrome 打开仪表盘，截图 + 检查 3D iframe 与图表数据
import puppeteer from 'puppeteer-core';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

// Chrome 可执行文件：CI 或非默认安装路径可用 CHROME_PATH 覆盖
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

// 仓库根目录（由脚本自身位置推导，兼容 Windows / Linux CI）
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const TB = 'http://localhost:8080';
const DASH = process.env.DASH_ID || '464e6390-f52a-11f1-810a-61d81892f74d';
const OUT = path.resolve(process.env.OUT_DIR || REPO_ROOT + '/logs');
const SHOT = process.env.SHOT_PREFIX || 'verify-dashboard';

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

const page = await browser.newPage();
const consoleErrors = [];
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push({ text: m.text().slice(0, 240), loc: m.location().url || '' });
});
page.on('pageerror', (e) => consoleErrors.push({ text: 'pageerror: ' + String(e).slice(0, 240) }));

// 1) 登录
await page.goto(TB + '/login', { waitUntil: 'networkidle2', timeout: 60000 });
await page.waitForSelector('input[formcontrolname="username"]', { timeout: 30000 });
await page.type('input[formcontrolname="username"]', 'tenant@thingsboard.org', { delay: 10 });
await page.type('input[formcontrolname="password"]', 'DigitalTwin2026', { delay: 10 });
await Promise.all([
  page.click('button[type="submit"]'),
  page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 60000 }),
]);
console.log('login ->', page.url());

// 2) 打开仪表盘
await page.goto(`${TB}/dashboards/${DASH}`, { waitUntil: 'networkidle2', timeout: 90000 });
await new Promise((r) => setTimeout(r, 8000));

// 关闭 AI 助手引导弹窗（若存在）
await page.evaluate(() => {
  const btns = [...document.querySelectorAll('button')];
  const b = btns.find((x) => x.innerText.trim() === '以后再说');
  if (b) b.click();
});
await new Promise((r) => setTimeout(r, 6000)); // 等遥测 ws 首帧与图表重绘

const info = await page.evaluate(() => {
  const widgets = [...document.querySelectorAll('tb-widget')];
  return {
    widgetCount: widgets.length,
    iframeSrcs: [...document.querySelectorAll('iframe')].map((f) => f.src),
    detail: widgets.map((w) => {
      const r = w.getBoundingClientRect();
      return {
        rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
        canvas: w.querySelectorAll('canvas').length,
        svg: w.querySelectorAll('svg').length,
        iframe: !!w.querySelector('iframe'),
        text: (w.innerText || '').replace(/\s+/g, ' ').slice(0, 120),
      };
    }),
  };
});
console.log('widgets:', JSON.stringify(info, null, 1));

// 3) 3D iframe 内部检查
const frame = page.frames().find((f) => f.url().includes('5180'));
let sceneInfo = null;
if (frame) {
  try {
    sceneInfo = await frame.evaluate(() => ({
      canvas: !!document.querySelector('canvas'),
      bodyClass: document.body.className,
      status: (document.querySelector('#status') || {}).innerText || '',
      title: document.title,
    }));
  } catch (e) {
    sceneInfo = { error: String(e) };
  }
}
console.log('babylon frame:', JSON.stringify(sceneInfo));

fs.mkdirSync(OUT, { recursive: true });
await page.screenshot({ path: path.join(OUT, `${SHOT}.png`), fullPage: false });
if (frame) {
  const el = await page.$('iframe');
  if (el) {
    try { await el.screenshot({ path: path.join(OUT, `${SHOT}-3d.png`) }); } catch (e) { console.log('iframe shot failed', e.message); }
  }
}
const watermark = await page.evaluate(() => document.body.innerText.includes('Development mode'));
console.log('watermark(Development mode):', watermark);
console.log('console.errors:', JSON.stringify(consoleErrors.slice(0, 14), null, 1));

await browser.close();
