// M1 接入扩展 E2E：模拟 PLC → ThingsBoard 网关 → TB 设备/遥测 → Viewer 3D 场景标签实时刷新
//   A. 链路层：Modbus(5020)/OPC UA(4840) 模拟器可达（缺失则临时拉起，结束后回收）
//   B. 网关层：dt-tb-gateway 容器运行、connector 无加载错误、双协议设备节点已添加
//   C. 平台层：TB REST 双设备遥测随时间变化（网关 MQTT 上行），Tank-01 MQTT 直连不受影响
//   D. 呈现层：登录 TB → 打开「接入实验室 · 网关链路」→ 3D iframe 内标签两采样刷新 + 无 console 错误
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Chrome 可执行文件：CI 或非默认安装路径可用 CHROME_PATH 覆盖
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TB = (process.env.TB_URL || 'http://localhost:8080').replace(/\/$/, '');
const OUT = path.resolve(process.env.OUT_DIR || path.join(ROOT, 'logs'));
const SHOT = process.env.SHOT_PREFIX || 'verify-gateway';
const DASH_TITLE = '接入实验室 · 网关链路';
fs.mkdirSync(OUT, { recursive: true });

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, pass: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  · ' + detail : ''}`);
  if (!cond) process.exitCode = 1;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function portOpen(port, host = '127.0.0.1', timeout = 1500) {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host });
    const done = (ok) => { try { sock.destroy(); } catch { /* ignore */ } resolve(ok); };
    sock.setTimeout(timeout);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false));
    sock.once('error', () => done(false));
  });
}

async function waitPort(port, ms) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await portOpen(port)) return true;
    await sleep(500);
  }
  return false;
}

function docker(args, timeout = 60000) {
  const r = spawnSync('docker', args, { cwd: ROOT, encoding: 'utf8', timeout });
  return { code: r.status, text: `${r.stdout || ''}\n${r.stderr || ''}` };
}

// ============================================================
// A. 链路层：模拟器
// ============================================================
const sims = [];
async function ensureSim(script, port, { fresh = false, waitMs = 40000 } = {}) {
  const open = await portOpen(port);
  if (open && !fresh) return { port, reused: true };
  if (open && fresh) return { port, reused: true };
  console.log(`[sim] 启动 simulator/plc/${script}（端口 ${port} 未监听）`);
  const child = spawn(process.execPath, [path.join(ROOT, 'simulator', 'plc', script)], {
    cwd: ROOT, stdio: 'ignore', windowsHide: true,
  });
  sims.push(child);
  return { port, reused: false, up: await waitPort(port, waitMs) };
}

// ============================================================
// TB REST
// ============================================================
let TOKEN = null;
async function api(pathname, { method = 'GET', token = TOKEN, body } = {}) {
  const res = await fetch(TB + pathname, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { 'X-Authorization': 'Bearer ' + token } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  if (text) { try { json = JSON.parse(text); } catch { /* keep text */ } }
  if (!res.ok) {
    const err = new Error(`${method} ${pathname} -> HTTP ${res.status}: ${text.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
  return json;
}

async function login() {
  const candidates = [];
  const pwFile = path.join(ROOT, 'logs', '.tenant-password');
  if (fs.existsSync(pwFile)) candidates.push(fs.readFileSync(pwFile, 'utf8').trim());
  for (const pw of ['DigitalTwin2026', 'tenant']) if (!candidates.includes(pw)) candidates.push(pw);
  for (const pw of candidates) {
    try {
      const r = await api('/api/auth/login', {
        method: 'POST', token: null,
        body: { username: 'tenant@thingsboard.org', password: pw },
      });
      return r.token;
    } catch (e) { if (e.status !== 401) throw e; }
  }
  throw new Error('TB 登录失败');
}

async function getDevice(name) {
  try {
    return await api(`/api/tenant/devices?deviceName=${encodeURIComponent(name)}`);
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

async function latestValues(deviceId, keys = 'rpm,temperature,alarm,level') {
  return api(`/api/plugins/telemetry/DEVICE/${deviceId}/values/timeseries?keys=${keys}`);
}

const num = (v) => (v === undefined || v === null || v === '' ? NaN : Number(v));

// ============================================================
// 主流程
// ============================================================
try {
  // ---------- A. 模拟器 ----------
  const modbusSim = await ensureSim('modbus-sim.mjs', 5020);
  check('Modbus 模拟器可达（127.0.0.1:5020）', modbusSim.up !== false, modbusSim.reused ? '复用已运行实例' : '本套件临时启动');
  const opcuaSim = await ensureSim('opcua-sim.mjs', 4840, { waitMs: 60000 });
  check('OPC UA 模拟器可达（127.0.0.1:4840）', opcuaSim.up !== false, opcuaSim.reused ? '复用已运行实例' : '本套件临时启动');

  // ---------- B. 网关容器 ----------
  const ps = docker(['ps', '--filter', 'name=dt-tb-gateway', '--filter', 'status=running', '--format', '{{.Names}}']);
  let gatewayRunning = ps.text.includes('dt-tb-gateway');
  if (!gatewayRunning) {
    console.log('[gateway] 容器未运行，执行 docker compose up -d ...');
    const up = docker(['compose', '-f', path.join(ROOT, 'deploy', 'gateway', 'docker-compose.yml'), 'up', '-d'], 180000);
    console.log(up.text.trim().split('\n').slice(-3).join('\n'));
    gatewayRunning = docker(['ps', '--filter', 'name=dt-tb-gateway', '--filter', 'status=running', '--format', '{{.Names}}']).text.includes('dt-tb-gateway');
  }
  check('网关容器 dt-tb-gateway 运行中', gatewayRunning);

  // 等待 connector 就绪（最长 120s）：双协议设备节点 + 无加载错误
  let gwLogs = '';
  const gwDeadline = Date.now() + 120000;
  while (Date.now() < gwDeadline) {
    // 日志窗口放宽到 5000 行：连接器会在启动后持续打印统计行，窗口过窄会把
    // '已连接 / 已订阅' 的启动行挤出窗口，造成误判
    gwLogs = docker(['logs', '--tail', '5000', 'dt-tb-gateway']).text;
    if (gwLogs.includes('Connected to Modbus-Motor-01') && gwLogs.includes('Added device node: Opcua-Pump-01')) break;
    await sleep(3000);
  }
  check('网关已连接 Modbus 从站（slave 日志）', gwLogs.includes('Connected to Modbus-Motor-01'));
  check('网关 OPC UA 会话建立（Connector 日志）', gwLogs.includes('Connected to OPC-UA Server'));
  check('网关已添加 OPC UA 设备节点 Opcua-Pump-01', gwLogs.includes('Added device node: Opcua-Pump-01'));
  check('网关 OPC UA 订阅成功（3 节点）', /Successfully subscribed to 3 nodes/.test(gwLogs));
  check('网关无 connector 加载错误（当前日志窗口）', !gwLogs.includes('Error on loading connector'));
  check('网关无 OPC UA 连接失败循环（当前日志窗口）', !gwLogs.includes('Failed to connect to server'));

  // ---------- C. 平台层：TB 设备与遥测变化 ----------
  TOKEN = await login();
  const modbusDev = await getDevice('Modbus-Motor-01');
  const opcuaDev = await getDevice('Opcua-Pump-01');
  const tankDev = await getDevice('Tank-01');
  check('TB 设备 Modbus-Motor-01 存在（网关自动创建）', !!modbusDev, modbusDev && modbusDev.id.id);
  check('TB 设备 Opcua-Pump-01 存在（网关自动创建）', !!opcuaDev, opcuaDev && opcuaDev.id.id);

  const ts1a = modbusDev ? await latestValues(modbusDev.id.id) : {};
  const ts2a = opcuaDev ? await latestValues(opcuaDev.id.id) : {};
  const tank1 = tankDev ? await latestValues(tankDev.id.id) : {};
  await sleep(6500); // 覆盖 Modbus 2s 轮询 + OPC UA 1s 订阅 + MQTT 上行
  const ts1b = modbusDev ? await latestValues(modbusDev.id.id) : {};
  const ts2b = opcuaDev ? await latestValues(opcuaDev.id.id) : {};
  const tank2 = tankDev ? await latestValues(tankDev.id.id) : {};

  const mbRpmA = num(ts1a.rpm?.[0]?.value); const mbRpmB = num(ts1b.rpm?.[0]?.value);
  const opRpmA = num(ts2a.rpm?.[0]?.value); const opRpmB = num(ts2b.rpm?.[0]?.value);
  check('Modbus 遥测 rpm/temperature 已入库', Number.isFinite(mbRpmA) && Number.isFinite(num(ts1a.temperature?.[0]?.value)),
    `rpm=${ts1a.rpm?.[0]?.value} temperature=${ts1a.temperature?.[0]?.value}`);
  check('Modbus rpm 随时间变化（轮询刷新）', Number.isFinite(mbRpmA) && Number.isFinite(mbRpmB) && mbRpmA !== mbRpmB, `${mbRpmA} -> ${mbRpmB}`);
  check('OPC UA 遥测 rpm/temperature 已入库', Number.isFinite(opRpmA) && Number.isFinite(num(ts2a.temperature?.[0]?.value)),
    `rpm=${ts2a.rpm?.[0]?.value} temperature=${ts2a.temperature?.[0]?.value}`);
  check('OPC UA rpm 随时间变化（订阅刷新）', Number.isFinite(opRpmA) && Number.isFinite(opRpmB) && opRpmA !== opRpmB, `${opRpmA} -> ${opRpmB}`);
  const tankLvlA = num(tank1.level?.[0]?.value); const tankLvlB = num(tank2.level?.[0]?.value);
  check('Tank-01 MQTT 直连链路保持（level 变化）', Number.isFinite(tankLvlA) && Number.isFinite(tankLvlB) && tankLvlA !== tankLvlB,
    `${tankLvlA} -> ${tankLvlB}`);

  // ---------- 场景文件契约 ----------
  const scenePath = path.join(ROOT, 'viewer', 'public', 'scenes', 'gateway-lab.scene.json');
  const scene = JSON.parse(fs.readFileSync(scenePath, 'utf8'));
  const nodeById = Object.fromEntries((scene.nodes || []).map((n) => [n.id, n]));
  check('gateway-lab 场景实体映射（motor/pump/tank）',
    nodeById.motor01?.entityRef === 'Modbus-Motor-01'
    && nodeById.pump01?.entityRef === 'Opcua-Pump-01'
    && nodeById.tank01?.entityRef === 'Tank-01',
    `${nodeById.motor01?.entityRef}/${nodeById.pump01?.entityRef}/${nodeById.tank01?.entityRef}`);
  const labelOverlays = (scene.ui?.overlays || []).filter((o) => o.type === 'label');
  check('gateway-lab 场景含 3 个浮动标签锚点', labelOverlays.length === 3, labelOverlays.map((o) => o.id).join(','));

  // ---------- 仪表盘就绪（缺失则自动补齐） ----------
  async function findDashboard() {
    const page = await api(`/api/tenant/dashboards?textSearch=${encodeURIComponent('接入实验室')}&pageSize=100&page=0`);
    const list = page && Array.isArray(page.data) ? page.data : [];
    return list.find((d) => d.title === DASH_TITLE) || null;
  }
  let dash = await findDashboard();
  if (!dash) {
    console.log('[gateway] 仪表盘缺失，运行 provision-gateway.mjs 自动补齐...');
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'provision-gateway.mjs')], { cwd: ROOT, encoding: 'utf8', timeout: 120000 });
    console.log((r.stdout || '').trim().split('\n').slice(-3).join('\n'));
    dash = await findDashboard();
  }
  check('仪表盘「接入实验室 · 网关链路」存在', !!dash, dash && dash.id.id);
  if (!dash) throw new Error('仪表盘缺失，无法进行 UI 端到端验证');

  const dashFull = await api(`/api/dashboard/${dash.id.id}`);
  const widgetCount = Object.keys(dashFull.configuration?.widgets || {}).length;
  const aliases = Object.values(dashFull.configuration?.entityAliases || {});
  check('仪表盘含 1 个 3D 场景 Widget', widgetCount === 1, `widgets=${widgetCount}`);
  check('仪表盘实体别名覆盖双协议设备 + MQTT 设备（3 个）',
    aliases.length === 3 && ['Modbus-Motor-01', 'Opcua-Pump-01', 'Tank-01'].every((n) => aliases.some((a) => a.alias === n)),
    aliases.map((a) => a.alias).join(','));

  // ---------- D. UI 端到端 ----------
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--no-first-run', '--disable-extensions', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--window-size=1680,1050'],
    defaultViewport: { width: 1680, height: 1050 },
  });
  const consoleErrors = [];
  try {
    const page = await browser.newPage();
    page.on('console', (m) => {
      if (m.type() === 'error' && !/favicon/i.test(m.text())) consoleErrors.push(m.text().slice(0, 240));
    });
    page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + String(e).slice(0, 240)));

    const pwFile = path.join(ROOT, 'logs', '.tenant-password');
    const pws = [];
    if (fs.existsSync(pwFile)) pws.push(fs.readFileSync(pwFile, 'utf8').trim());
    for (const pw of ['DigitalTwin2026', 'tenant']) if (!pws.includes(pw)) pws.push(pw);
    let pw = pws[0];
    for (const cand of pws) {
      const probe = await api('/api/auth/login', { method: 'POST', token: null, body: { username: 'tenant@thingsboard.org', password: cand } }).catch(() => null);
      if (probe) { pw = cand; break; }
    }

    await page.goto(TB + '/login', { waitUntil: 'networkidle2', timeout: 60000 });
    await page.waitForSelector('input[formcontrolname="username"]', { timeout: 30000 });
    await page.type('input[formcontrolname="username"]', 'tenant@thingsboard.org', { delay: 10 });
    await page.type('input[formcontrolname="password"]', pw, { delay: 10 });
    await Promise.all([
      page.click('button[type="submit"]'),
      page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 60000 }),
    ]);
    check('登录 ThingsBoard 成功', page.url().includes('/home'), page.url());

    await page.goto(`${TB}/dashboards/${dash.id.id}`, { waitUntil: 'networkidle2', timeout: 90000 });
    await sleep(8000);
    await page.evaluate(() => {
      const b = [...document.querySelectorAll('button')].find((x) => x.innerText.trim() === '以后再说');
      if (b) b.click();
    });
    await sleep(6000);

    const info = await page.evaluate(() => ({
      widgets: document.querySelectorAll('tb-widget').length,
      iframes: [...document.querySelectorAll('iframe')].map((f) => f.src),
    }));
    check('仪表盘渲染 3D Widget', info.widgets >= 1, `widgets=${info.widgets}`);
    const frame = page.frames().find((f) => f.url().includes('5180'));
    check('3D iframe 指向 gateway-lab 场景', !!frame && /\bscene=scenes\/gateway-lab\.scene\.json/.test(frame.url()), frame && frame.url());

    if (!frame) throw new Error('3D iframe 未找到');
    await frame.waitForFunction(() => document.body?.dataset?.sceneReady === '1', { timeout: 45000 });
    check('场景 runtime 就绪（sceneReady）', true);

    const sample = () => frame.evaluate(() => {
      const rt = window.__DT_RUNTIME__;
      return {
        sceneId: rt.sceneJson.id,
        embed: document.body.classList.contains('embed'),
        status: (document.querySelector('#statusText') || {}).textContent || '',
        labels: rt.labels.map((l) => ({ id: l.overlay.id, entity: l.entity || '', line: l.lastLine || '' })),
        values: rt.bindingEngine ? rt.bindingEngine.allValues() : {},
      };
    });
    const s1 = await sample();
    check('场景 id 为 gateway-lab', s1.sceneId === 'gateway-lab', s1.sceneId);
    check('嵌入模式（embed）生效', s1.embed === true);
    check('遥测状态条为「ThingsBoard 实时遥测」', s1.status.includes('ThingsBoard 实时遥测'), s1.status);

    const labelMap = Object.fromEntries(s1.labels.map((l) => [l.id, l.entity]));
    check('3D 标签锚定双协议设备与 MQTT 设备',
      s1.labels.length === 3
      && labelMap['motor01-label'] === 'Modbus-Motor-01'
      && labelMap['pump01-label'] === 'Opcua-Pump-01'
      && labelMap['tank01-label'] === 'Tank-01',
      JSON.stringify(labelMap));

    const entities = Object.keys(s1.values);
    check('绑定引擎收到 3 个实体遥测（Modbus/OPC UA/MQTT）',
      ['Modbus-Motor-01', 'Opcua-Pump-01', 'Tank-01'].every((n) => entities.includes(n)),
      entities.join(','));

    await sleep(6500);
    const s2 = await sample();
    const lineOf = (s, id) => (s.labels.find((l) => l.id === id) || {}).line || '';
    const motorLine1 = lineOf(s1, 'motor01-label'); const motorLine2 = lineOf(s2, 'motor01-label');
    const pumpLine1 = lineOf(s1, 'pump01-label'); const pumpLine2 = lineOf(s2, 'pump01-label');
    const tankLine1 = lineOf(s1, 'tank01-label'); const tankLine2 = lineOf(s2, 'tank01-label');
    check('Modbus 标签行随时间刷新', motorLine1 !== '' && motorLine1 !== motorLine2, `${motorLine1} -> ${motorLine2}`);
    check('OPC UA 标签行随时间刷新', pumpLine1 !== '' && pumpLine1 !== pumpLine2, `${pumpLine1} -> ${pumpLine2}`);
    check('Tank 标签行随时间刷新（MQTT 链路未回归）', tankLine1 !== '' && tankLine1 !== tankLine2, `${tankLine1} -> ${tankLine2}`);
    check('UI 无 console 错误', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));

    await page.screenshot({ path: path.join(OUT, `${SHOT}.png`) });
    const iframeEl = await page.$('iframe');
    if (iframeEl) {
      try { await iframeEl.screenshot({ path: path.join(OUT, `${SHOT}-3d.png`) }); } catch (e) { console.warn('iframe 截图失败:', e.message); }
    }
  } finally {
    await browser.close();
  }
} catch (e) {
  check('套件执行未抛异常', false, e.message);
} finally {
  for (const child of sims) {
    try { child.kill(); } catch { /* ignore */ }
  }
  if (sims.length) console.log(`[sim] 已回收本套件临时启动的模拟器进程 ${sims.length} 个`);
}

const failed = results.filter((r) => !r.pass);
console.log(`\n===== M1 接入扩展验证：${results.length - failed.length}/${results.length} 通过 =====`);
if (failed.length) {
  console.error('失败项：');
  for (const f of failed) console.error(' - ' + f.name + (f.detail ? '  · ' + f.detail : ''));
  process.exitCode = 1;
}
