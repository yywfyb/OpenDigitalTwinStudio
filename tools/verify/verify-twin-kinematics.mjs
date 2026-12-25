// 孪生体运动学验证（P3-M1 扩展）：
//   A) Node 纯引擎单测：validateTwinType kinematics 校验、二阶/一阶积分（加速度驱动 + 阻尼 + 速度上限 + 边界夹紧 + 偏航 wrap）、
//      默认参数、enabled:false / 无 kinematics 不做求解、initial.position 与 adoptNodePositions、activeIds 门控、schema 字段
//   B) Studio（CDP）：TwinPanel kinematics JSON 编辑（回显 / 非法 JSON 与语义错误阻断 / 合法修改保存回环 / 清除草稿 / 还原）
//   C) API 负向校验：未知驱动属性、bounds 反向、未知字段、类型错误均 400
//   D) Runtime（CDP）：twin-demo 中 pump-01 位姿积分（速度/位移/边界夹紧/偏航）派生 posX..accelZ 进 twin 伪实体、
//      场景节点位置与 rotation.y 同步、业务属性回归；factory 回归：未激活实例不做运动学求解、节点位置不变；零 console 错误
// 前置：Studio dev 5190、Viewer 5180（vite preview，需已 build）运行中。
// 用法：node tools/verify/verify-twin-kinematics.mjs
import puppeteer from 'puppeteer-core';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { setupStudioAuth, setBrowserCookie } from './lib/studio-auth.mjs';
import {
  TwinEngine,
  validateTwinType,
  TWIN_KINEMATICS_KEYS,
  TWIN_KINEMATICS_DEFAULTS,
} from '../../viewer/src/runtime/twins.js';

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const STUDIO = process.env.STUDIO_URL || 'http://127.0.0.1:5190';
const RUNTIME = process.env.RUNTIME_URL || 'http://127.0.0.1:5180';
const OUT = path.resolve(process.env.OUT_DIR || REPO_ROOT + '/logs');
const TYPE_ID = 'centrifugal-pump';
fs.mkdirSync(OUT, { recursive: true });

let total = 0;
const failures = [];
function check(name, ok, detail = '') {
  total++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  · ' + detail : ''}`);
  if (!ok) failures.push(name + (detail ? ': ' + detail : ''));
}
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ==================== A) Node 纯引擎单测 ====================
console.log('\n--- A) 引擎纯函数单测 ---');
const typeFile = REPO_ROOT + '/data/twins/types/centrifugal-pump.json';
const pumpType = JSON.parse(fs.readFileSync(typeFile, 'utf8'));
const typeErrs = validateTwinType(pumpType);
check('示例类型 centrifugal-pump（含 kinematics）校验通过', typeErrs.length === 0, JSON.stringify(typeErrs).slice(0, 160));
check('示例类型 kinematics 由 loadPercent 驱动且 bounds 生效',
  pumpType.kinematics?.accel?.attr === 'loadPercent' && pumpType.kinematics?.yawRate?.attr === 'loadPercent'
  && pumpType.kinematics?.bounds?.max?.[0] > pumpType.kinematics?.bounds?.min?.[0],
  JSON.stringify(pumpType.kinematics?.accel));

function kinErr(typeWithKin) {
  return validateTwinType({ ...pumpType, kinematics: typeWithKin }).filter((e) => /^\/kinematics/.test(e.path));
}
check('kinematics 非对象被拒绝', kinErr('fast').some((e) => e.path === '/kinematics'));
check('kinematics 无（undefined）合法', validateTwinType({ ...pumpType, kinematics: undefined }).length === 0);
check('未知驱动属性被拒绝',
  kinErr({ ...pumpType.kinematics, accel: { attr: 'ghost' } }).some((e) => e.path === '/kinematics/accel/attr' && /不存在/.test(e.message)));
check('零加速度方向被拒绝',
  kinErr({ ...pumpType.kinematics, accel: { attr: 'loadPercent', axis: [0, 0, 0] } }).some((e) => e.path === '/kinematics/accel/axis' && /零向量/.test(e.message)));
check('bounds max ≤ min 被拒绝',
  kinErr({ ...pumpType.kinematics, bounds: { min: [1, 0, 0], max: [0, 1, 1] } }).some((e) => e.path === '/kinematics/bounds'));
check('负阻尼 / 非布尔 syncNode / 非法 initial.position 被拒绝', (() => {
  const errs = kinErr({
    enabled: true, syncNode: 'yes', damping: -1, maxSpeed: -5,
    initial: { position: [1, 2], yaw: 'north' },
  });
  const paths = errs.map((e) => e.path);
  return paths.includes('/kinematics/syncNode') && paths.includes('/kinematics/damping')
    && paths.includes('/kinematics/maxSpeed') && paths.includes('/kinematics/initial/position')
    && paths.includes('/kinematics/initial/yaw');
})(), JSON.stringify(kinErr({ enabled: true, syncNode: 'yes', damping: -1, initial: { position: [1, 2] } }).map((e) => e.path)));

const schemaJson = JSON.parse(fs.readFileSync(REPO_ROOT + '/viewer/public/schemas/twin-type.schema.json', 'utf8'));
const kinSchema = schemaJson.properties.kinematics;
check('twin-type.schema.json 含 kinematics（enabled/syncNode/initial/accel/yawRate/damping/maxSpeed/bounds，additionalProperties:false）',
  !!kinSchema && kinSchema.additionalProperties === false
  && ['enabled', 'syncNode', 'initial', 'accel', 'yawRate', 'damping', 'maxSpeed', 'bounds'].every((k) => k in (kinSchema.properties || {})),
  Object.keys(kinSchema?.properties || {}).join(','));
check('TWIN_KINEMATICS_KEYS 含 11 个派生键',
  TWIN_KINEMATICS_KEYS.length === 11 && ['posX', 'posY', 'posZ', 'velX', 'velY', 'velZ', 'speed', 'yaw', 'accelX', 'accelY', 'accelZ'].every((k) => TWIN_KINEMATICS_KEYS.includes(k)),
  TWIN_KINEMATICS_KEYS.join(','));

function mkType(kinRef) {
  const t = {
    schemaVersion: 1, id: 'kin-rig', name: 'Kin Rig', version: 1,
    attributes: {
      constant: [],
      sensed: [{ key: 'drive', name: '驱动', dataType: 'number', unit: '', telemetryKey: 'drive' }],
      business: [],
    },
    events: [], behaviors: [],
  };
  if (kinRef !== undefined) t.kinematics = kinRef;
  return t;
}
function mkEngine(kinRef, inst = {}) {
  return new TwinEngine({
    schemaVersion: 1,
    types: [mkType(kinRef)],
    instances: [{ schemaVersion: 1, id: 'rig-1', name: 'Rig 1', typeId: 'kin-rig', deviceName: 'Rig', sceneNode: 'rigNode', ...inst }],
  });
}
function step(eng, drive, dt, n) {
  let out = null;
  for (let i = 0; i < n; i += 1) out = eng.ingest({ Rig: { drive } }, { dtSec: dt });
  return out;
}

const kMain = {
  accel: { attr: 'drive', axis: [1, 0, 0], scale: 0.1 },
  damping: 0.5, maxSpeed: 2,
  bounds: { min: [-10, -10, -10], max: [10, 10, 10] },
};
const eng1 = mkEngine(kMain);
eng1.adoptNodePositions((id) => (id === 'rigNode' ? { position: { x: 1, y: 0.5, z: -2 } } : null));
const snap0 = eng1.kinematicsSnapshot()['rig-1'];
check('adoptNodePositions：未给 initial.position 时采用场景节点位置',
  JSON.stringify(snap0.position) === JSON.stringify([1, 0.5, -2]) && snap0.sceneNode === 'rigNode' && snap0.syncNode === true,
  JSON.stringify(snap0));
const out1 = step(eng1, 100, 0.1, 10);
const ent1 = out1.Rig || {};
const tv1 = out1['twin:rig-1'] || {};
const snap1 = eng1.kinematicsSnapshot()['rig-1'];
check('加速度驱动 + 阻尼 + 速度上限：10 步后速度夹到 maxSpeed=2、沿 +X 位移且 y/z 不变',
  near(snap1.speed, 2, 1e-6) && snap1.position[0] > 2.5 && snap1.position[0] < 3.2
  && near(snap1.position[1], 0.5) && near(snap1.position[2], -2)
  && snap1.velocity[0] > 1.8 && snap1.accel[0] > 0,
  JSON.stringify({ pos: snap1.position, vel: snap1.velocity, accel: snap1.accel, speed: snap1.speed }));
check('派生键写入设备增强值 / twin: 与 twin:// 伪实体',
  TWIN_KINEMATICS_KEYS.every((k) => typeof ent1[k] === 'number' && typeof tv1[k] === 'number')
  && ent1.posX === tv1.posX && out1['twin://rig-1'].posX === tv1.posX && ent1.drive === 100,
  JSON.stringify({ posX: ent1.posX, speed: ent1.speed, yaw: ent1.yaw }));
const engClamp = mkEngine({ ...kMain, bounds: { min: [-10, -10, -10], max: [1.25, 10, 10] } });
engClamp.adoptNodePositions(() => ({ position: { x: 0, y: 0, z: 0 } }));
step(engClamp, 100, 0.1, 300);
const snapClamp = engClamp.kinematicsSnapshot()['rig-1'];
check('边界夹紧：posX 停在 bounds.max[0]=1.25 且触界清零同向速度（加速度仍为正）',
  snapClamp.position[0] === 1.25 && snapClamp.velocity[0] === 0 && snapClamp.accel[0] > 0 && snapClamp.speed === 0,
  JSON.stringify({ pos: snapClamp.position, vel: snapClamp.velocity, accel: snapClamp.accel }));
const engDecay = mkEngine({ ...kMain, bounds: { min: [-100, -10, -10], max: [100, 10, 10] } });
engDecay.adoptNodePositions(() => ({ position: { x: 0, y: 0, z: 0 } }));
step(engDecay, 100, 0.1, 5);
const peakSpeed = engDecay.kinematicsSnapshot()['rig-1'].speed;
step(engDecay, 0, 0.1, 200);
const snapDecay = engDecay.kinematicsSnapshot()['rig-1'];
check('drive=0 后阻尼衰减：速度从峰值衰减到 ~0、位置不再明显变化',
  peakSpeed > 1 && snapDecay.speed < 0.01 && snapDecay.position[0] > 2.5 && snapDecay.position[0] < 5.5,
  JSON.stringify({ peak: peakSpeed, finalSpeed: snapDecay.speed, x: snapDecay.position[0] }));

const engYaw = mkEngine({ yawRate: { attr: 'drive', scale: 2 }, maxSpeed: 50, damping: 0 });
engYaw.adoptNodePositions(() => ({ position: { x: 0, y: 0, z: 0 } }));
engYaw.ingest({ Rig: { drive: 100 } }, { dtSec: 1 }); // 200°/s × 1s = 200° → wrap -160°
const yaw1 = engYaw.kinematicsSnapshot()['rig-1'].yaw;
engYaw.ingest({ Rig: { drive: 100 } }, { dtSec: 1 }); // → 40°
const yaw2 = engYaw.kinematicsSnapshot()['rig-1'].yaw;
check('偏航角速度驱动 + wrap(-180..180)：200°/s 积分 1s → -160°，再 1s → 40°',
  near(yaw1, -160, 1e-6) && near(yaw2, 40, 1e-6), `${yaw1} → ${yaw2}`);

const engDef = mkEngine({ accel: { attr: 'drive', axis: [0, 1, 0], scale: 1 }, damping: 0 });
engDef.adoptNodePositions(() => ({ position: { x: 0, y: 0, z: 0 } }));
step(engDef, 3, 1, 60);
const snapDef = engDef.kinematicsSnapshot()['rig-1'];
const engDefDamp = mkEngine({ accel: { attr: 'drive', axis: [0, 1, 0], scale: 1 } });
engDefDamp.adoptNodePositions(() => ({ position: { x: 0, y: 0, z: 0 } }));
step(engDefDamp, 3, 1, 30);
const snapDefDamp = engDefDamp.kinematicsSnapshot()['rig-1'];
check('默认参数：damping 缺省 0.2（终速→15）、maxSpeed 缺省 50 夹紧（TWIN_KINEMATICS_DEFAULTS）',
  snapDef.speed === TWIN_KINEMATICS_DEFAULTS.maxSpeed && snapDef.velocity[1] === 50
  && snapDefDamp.speed > 14 && snapDefDamp.speed < 15 && TWIN_KINEMATICS_DEFAULTS.damping === 0.2,
  JSON.stringify({ clampSpeed: snapDef.speed, dampSpeed: snapDefDamp.speed }));

const engInit = mkEngine({ ...kMain, initial: { position: [5, 0, 0], velocity: [0.5, 0, 0], yaw: 12 }, syncNode: false });
engInit.adoptNodePositions(() => ({ position: { x: 999, y: 999, z: 999 } }));
const snapInit = engInit.kinematicsSnapshot()['rig-1'];
step(engInit, 100, 0.1, 1);
const snapInit2 = engInit.kinematicsSnapshot()['rig-1'];
check('initial.position/velocity/yaw 优先于节点位置，syncNode:false 透出快照',
  JSON.stringify(snapInit.position) === JSON.stringify([5, 0, 0]) && snapInit.yaw === 12
  && snapInit2.position[0] > 5 && snapInit.syncNode === false,
  JSON.stringify({ pos0: snapInit.position, pos1: snapInit2.position, syncNode: snapInit.syncNode }));

const engOff = mkEngine({ ...kMain, enabled: false });
engOff.adoptNodePositions(() => ({ position: { x: 0, y: 0, z: 0 } }));
const outOff = step(engOff, 100, 0.5, 10);
check('enabled:false / 无 kinematics：不做求解（无 posX 键、快照为空）',
  !('posX' in outOff.Rig) && Object.keys(engOff.kinematicsSnapshot()).length === 0
  && Object.keys(mkEngine(undefined).kinematicsSnapshot()).length === 0);

const engGate = mkEngine(kMain);
engGate.adoptNodePositions(() => ({ position: { x: 0, y: 0, z: 0 } }));
engGate.setActiveIds(new Set());
const outGate = step(engGate, 100, 0.5, 10);
const recGate = engGate.instances[0];
const posGate = engGate.kinematicsSnapshot()['rig-1'].position;
check('activeIds 门控：场景未引用实例时不积分（未 stepped、位置不变、无 posX 键）',
  recGate.kin.stepped === false && JSON.stringify(posGate) === JSON.stringify([0, 0, 0]) && !('posX' in outGate.Rig),
  JSON.stringify({ stepped: recGate.kin.stepped, pos: posGate }));
engGate.setActiveIds(new Set(['rig-1']));
step(engGate, 100, 0.5, 2);
check('activeIds 包含实例后开始积分并标记 stepped',
  recGate.kin.stepped === true && engGate.kinematicsSnapshot()['rig-1'].position[0] > 0,
  JSON.stringify(engGate.kinematicsSnapshot()['rig-1'].position));

// ==================== 浏览器准备 ====================
const AUTH = await setupStudioAuth();
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: [
    '--no-first-run', '--disable-extensions', '--enable-unsafe-swiftshader',
    '--use-angle=swiftshader', '--window-size=1680,1050',
  ],
  defaultViewport: { width: 1680, height: 1050 },
});
await setBrowserCookie(browser, AUTH.sid);

function watch(page, label, allowExpectedHttp = false) {
  const errors = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text().slice(0, 300);
    if (allowExpectedHttp && /Failed to load resource.*status of (400|409)/.test(text)) return;
    errors.push({ text, loc: m.location().url || '' });
  });
  page.on('pageerror', (e) => errors.push({ text: 'pageerror: ' + String(e).slice(0, 300) }));
  return () => {
    check(`${label} 无 console/page 错误`, errors.length === 0, errors.slice(0, 5).map((e) => e.text).join(' | '));
  };
}
async function setInput(page, selector, value) {
  await page.$eval(selector, (el, v) => {
    el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
}
async function api(page, pathname, options) {
  return page.evaluate(async ({ p, o }) => {
    const res = await fetch(p, o || {});
    let body = null;
    try { body = await res.json(); } catch { body = null; }
    return { status: res.status, body };
  }, { p: pathname, o: options });
}
async function waitState(page, expression, arg, timeout = 20000) {
  await page.waitForFunction(expression, { timeout }, arg);
}
const KIN_SEL = '[data-testid="twin-type-kinematics"]';
const APPLY_SEL = '[data-testid="twin-type-kinematics-apply"]';
const KIN_ERR_SEL = '[data-testid="twin-type-kinematics-error"]';
const MSG_SEL = '[data-testid="twin-message"]';

// ==================== B) Studio 面板 ====================
console.log('\n--- B) Studio：TwinPanel kinematics 编辑 ---');
const page = await browser.newPage();
const flushStudio = watch(page, 'Studio', true);
await page.goto(`${STUDIO}/?scene=twin-demo.scene.json`, { waitUntil: 'networkidle2', timeout: 60000 });
await page.waitForFunction(() => document.body.dataset.studioReady === '1', { timeout: 30000 });
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('.right-panel .tabs button')].find((b) => b.textContent.includes('孪生体'));
  if (btn) btn.click();
});
await page.waitForSelector('[data-testid="twin-panel"]', { timeout: 10000 });
await waitState(page, () => window.__DT_TWINS__?.state?.ready === true);
await sleep(300);
await page.click(`[data-testid="twin-type-row"][data-id="${TYPE_ID}"]`);
await page.waitForSelector(KIN_SEL, { timeout: 10000 });
await sleep(350);
const origText = await page.$eval(KIN_SEL, (el) => el.value);
check('TwinPanel 渲染 kinematics 文本域并回显类型草稿（含 loadPercent / bounds）',
  origText.includes('"loadPercent"') && origText.includes('"bounds"') && origText.includes('"maxSpeed"'),
  origText.replace(/\s+/g, ' ').slice(0, 100));

// 非法 JSON：阻断且不改草稿
await setInput(page, KIN_SEL, '{bad json');
await page.click(APPLY_SEL);
await page.waitForSelector(KIN_ERR_SEL, { timeout: 5000 });
const errBadJson = await page.$eval(KIN_ERR_SEL, (el) => el.textContent);
const draftAfterBad = await page.evaluate(() => window.__DT_TWINS__.state.typeDraft.kinematics?.damping);
check('非法 JSON 被拦截并提示错误，草稿 kinematics 不变',
  errBadJson.includes('kinematics 无效') && draftAfterBad === 0.5, `${errBadJson.replace(/\s+/g, ' ').slice(0, 90)} · damping=${draftAfterBad}`);

// 语义非法：未知属性 / 零方向 / 负阻尼 / bounds 反向
await setInput(page, KIN_SEL, JSON.stringify({
  accel: { attr: 'ghost', axis: [0, 0, 0] }, damping: -1, bounds: { min: [1, 1, 1], max: [0, 0, 0] },
}, null, 2));
await page.click(APPLY_SEL);
await sleep(200);
const errSem = await page.$eval(KIN_ERR_SEL, (el) => el.textContent);
const draftAfterSem = await page.evaluate(() => window.__DT_TWINS__.state.typeDraft.kinematics?.damping);
check('语义非法 kinematics 被拦截（未知驱动属性 / 零向量 / 负阻尼 / bounds）',
  errSem.includes('加速度驱动属性不存在') && errSem.includes('零向量') && errSem.includes('damping') && errSem.includes('bounds')
  && draftAfterSem === 0.5,
  errSem.replace(/\s+/g, ' ').slice(0, 140));

// 合法修改：damping 0.5→0.75，应用 + 保存 → 服务端与 bundle 落盘
const modKin = JSON.parse(origText);
modKin.damping = 0.75;
await setInput(page, KIN_SEL, JSON.stringify(modKin, null, 2));
await page.click(APPLY_SEL);
await page.waitForFunction(() => (document.querySelector('[data-testid="twin-message"]')?.textContent || '').includes('已写入草稿'), { timeout: 5000 });
await page.click('[data-testid="twin-save-type"]');
await page.waitForFunction(() => (document.querySelector('[data-testid="twin-message"]')?.textContent || '').includes('类型已保存'), { timeout: 8000 });
await sleep(300);
const savedType = await api(page, `/api/twin?kind=type&id=${TYPE_ID}`);
const bundleAfterSave = JSON.parse(fs.readFileSync(REPO_ROOT + '/viewer/public/twins/twins.json', 'utf8'));
check('应用 + 保存类型：服务端 kinematics.damping=0.75 且 twins.json bundle 同步重建',
  savedType.body?.data?.kinematics?.damping === 0.75
  && bundleAfterSave.types?.find((t) => t.id === TYPE_ID)?.kinematics?.damping === 0.75,
  JSON.stringify({ api: savedType.body?.data?.kinematics?.damping, bundle: bundleAfterSave.types?.find((t) => t.id === TYPE_ID)?.kinematics?.damping }));

// 留空清除草稿（不保存），再恢复原值并保存
await setInput(page, KIN_SEL, '');
await page.click(APPLY_SEL);
await page.waitForFunction(() => (document.querySelector('[data-testid="twin-message"]')?.textContent || '').includes('已清除'), { timeout: 5000 });
const clearedDraft = await page.evaluate(() => 'kinematics' in (window.__DT_TWINS__.state.typeDraft || {}));
check('留空应用 = 清除草稿 kinematics（提示已清除）', clearedDraft === false, String(clearedDraft));

await setInput(page, KIN_SEL, origText);
await page.click(APPLY_SEL);
await sleep(200);
await page.click('[data-testid="twin-save-type"]');
await page.waitForFunction(() => (document.querySelector('[data-testid="twin-message"]')?.textContent || '').includes('类型已保存'), { timeout: 8000 });
await sleep(350);
const restoredType = await api(page, `/api/twin?kind=type&id=${TYPE_ID}`);
check('还原原始 kinematics 并保存（damping=0.5）',
  restoredType.body?.data?.kinematics?.damping === 0.5
  && restoredType.body?.data?.kinematics?.accel?.attr === 'loadPercent'
  && restoredType.body?.data?.kinematics?.bounds?.max?.[0] === 1.2,
  JSON.stringify(restoredType.body?.data?.kinematics?.bounds));

await page.screenshot({ path: path.join(OUT, 'twin-kinematics-studio.png') });

// ==================== C) API 负向校验 ====================
console.log('\n--- C) API 负向校验 ---');
const negative = await page.evaluate(async () => {
  const get = await (await fetch('/api/twin?kind=type&id=centrifugal-pump')).json();
  async function post(mut) {
    const t = JSON.parse(JSON.stringify(get.data));
    mut(t);
    const r = await fetch('/api/twin', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'type', data: t }),
    });
    const b = await r.json();
    return { status: r.status, errors: (b.errors || []).map((e) => `${e.path} ${e.message}`).join(' ; ') };
  }
  return {
    ghost: await post((t) => { t.kinematics.accel.attr = 'ghost'; }),
    bounds: await post((t) => { t.kinematics.bounds = { min: [5, 0, 0], max: [0, 1, 1] }; }),
    extra: await post((t) => { t.kinematics.extraField = 1; }),
    badType: await post((t) => { t.kinematics.damping = 'fast'; }),
    stillOld: await (await fetch('/api/twin?kind=type&id=centrifugal-pump')).json(),
  };
});
check('API 拒绝未知加速度驱动属性（400）',
  negative.ghost.status === 400 && negative.ghost.errors.includes('加速度驱动属性不存在'),
  `${negative.ghost.status} ${negative.ghost.errors.slice(0, 90)}`);
check('API 拒绝 bounds 反向（400）',
  negative.bounds.status === 400 && negative.bounds.errors.includes('/kinematics/bounds'),
  `${negative.bounds.status} ${negative.bounds.errors.slice(0, 90)}`);
check('API 拒绝 kinematics 未知字段（schema additionalProperties，400）',
  negative.extra.status === 400 && /additional/i.test(negative.extra.errors),
  `${negative.extra.status} ${negative.extra.errors.slice(0, 90)}`);
check('API 拒绝 kinematics 字段类型错误（damping 非数字，400）',
  negative.badType.status === 400 && /damping/.test(negative.badType.errors),
  `${negative.badType.status} ${negative.badType.errors.slice(0, 90)}`);
check('负向请求未改动服务端类型（kinematics 保持原值）',
  negative.stillOld?.data?.kinematics?.damping === 0.5 && negative.stillOld?.data?.kinematics?.accel?.attr === 'loadPercent');
flushStudio();

// ==================== D) Runtime：twin-demo 运动学 + factory 回归 ====================
console.log('\n--- D) Runtime：twin-demo 位姿积分与节点同步 ---');
const rt = await browser.newPage();
const flushRt = watch(rt, 'Runtime twin-demo');
await rt.goto(`${RUNTIME}/?demo=1&scene=/scenes/twin-demo.scene.json`, { waitUntil: 'networkidle2', timeout: 90000 });
await rt.waitForFunction(() => document.body.dataset.sceneReady === '1', { timeout: 45000 });
await rt.waitForFunction(() => {
  const s = window.__DT_RUNTIME__.twinEngine?.kinematicsSnapshot?.() || {};
  return !!s['pump-01'];
}, { timeout: 15000 });
// 采样 4.5s：记录最大速度 / 初末位姿
const samples = await rt.evaluate(async () => {
  const eng = window.__DT_RUNTIME__.twinEngine;
  const t0 = performance.now();
  const rows = [];
  while (performance.now() - t0 < 4500) {
    const s = eng.kinematicsSnapshot()['pump-01'];
    rows.push({ t: Math.round(performance.now() - t0), posX: s.position[0], posY: s.position[1], velX: s.velocity[0], speed: s.speed, yaw: s.yaw, accelX: s.accel[0] });
    await new Promise((r) => setTimeout(r, 80));
  }
  return rows;
});
const maxSpeed = Math.max(...samples.map((r) => r.speed));
const first = samples[0];
const last = samples[samples.length - 1];
check('kickoff：启动时 pump-01 采用场景节点位置 [0, 0.5, 0]',
  near(first.posX, 0, 1e-3) && near(first.posY, 0.5, 1e-3), JSON.stringify(first));
const maxAccel = Math.max(...samples.map((r) => r.accelX));
check('加速度驱动：accelX = (loadPercent − 1.5)·0.02 > 0.5（驱动来自业务属性），观测速度不超 maxSpeed=2',
  maxAccel > 0.5 && maxAccel < 5 && maxSpeed <= 2 + 1e-6, `maxAccel=${maxAccel} maxSpeed=${maxSpeed}`);
check('位移 + 边界夹紧：posX 沿 +X 移动到 bounds.max[0]=1.2 后停住（之后 velX=0、accelX>0）',
  last.posX === 1.2 && last.velX === 0 && last.accelX > 1 && near(last.posY, 0.5, 1e-6)
  && samples.every((r) => r.posX <= 1.2 && r.posX >= -1.2),
  JSON.stringify({ final: last }));
check('偏航积分：yaw 随时间增长且保持在 [-180, 180]',
  last.yaw > 3 && samples.every((r) => r.yaw >= -180 && r.yaw <= 180), `yaw=${last.yaw}`);

const snap = await rt.evaluate(() => {
  const eng = window.__DT_RUNTIME__.twinEngine;
  const s = eng.kinematicsSnapshot()['pump-01'];
  const node = window.__DT_RUNTIME__.scene.getTransformNodeByName('pump01');
  const values = eng.valuesSnapshot()['pump-01'] || {};
  let twinLast = null;
  try { twinLast = JSON.parse(document.body.dataset.twinLast || 'null'); } catch { /* ignore */ }
  return {
    s, values, twinLast,
    node: node ? { x: node.position.x, y: node.position.y, z: node.position.z, ry: node.rotation.y } : null,
  };
});
const normDeg = (d) => { let a = d; while (a > 180) a -= 360; while (a < -180) a += 360; return a; };
check('场景节点同步：pump01.position = 运动学位姿、rotation.y = yaw(rad)',
  !!snap.node && near(snap.node.x, snap.s.position[0], 1e-3) && near(snap.node.y, 0.5, 1e-3) && near(snap.node.z, 0, 1e-3)
  && near(normDeg((snap.node.ry * 180) / Math.PI), snap.s.yaw, 0.6),
  JSON.stringify({ node: snap.node, pos: snap.s.position, yaw: snap.s.yaw }));
check('派生值写入孪生体数值（valuesSnapshot 含全部 11 个运动学键，posX 与快照一致）',
  TWIN_KINEMATICS_KEYS.every((k) => typeof snap.values[k] === 'number')
  && near(snap.values.posX, snap.s.position[0], 1e-6) && snap.values.yaw === snap.s.yaw,
  JSON.stringify({ posX: snap.values.posX, yaw: snap.values.yaw, speed: snap.values.speed }));
check('设备实体增强值 / dataset.twinLast 含运动学派生（posX → 1.2）',
  !!snap.twinLast && near(snap.twinLast.values?.posX, 1.2, 1e-6) && typeof snap.twinLast.values?.speed === 'number',
  JSON.stringify(snap.twinLast?.values?.posX));
check('业务属性回归：loadPercent = rpm/ratedRpm·100 ∈ (50,130]、efficiencyGrade ∈ {A,B,C}',
  typeof snap.values.loadPercent === 'number' && snap.values.loadPercent > 50 && snap.values.loadPercent <= 130
  && ['A', 'B', 'C'].includes(snap.values.efficiencyGrade),
  JSON.stringify({ loadPercent: snap.values.loadPercent, efficiencyGrade: snap.values.efficiencyGrade }));
const ui = await rt.evaluate(() => ({
  metrics: [...document.querySelectorAll('.dt-ui-metric-value')].map((el) => el.textContent.trim()),
  labels: window.__DT_RUNTIME__.labels.map((l) => ({ title: l.overlay?.title || '', line: l.lastLine || '' })),
}));
const pumpLabel = ui.labels.find((l) => l.title.includes('循环泵')) || {};
check('2D 指标卡与 3D 标签回归（业务属性仍正常显示）',
  ui.metrics.length >= 3 && pumpLabel.line.includes(snap.values.efficiencyGrade || '__'),
  JSON.stringify({ metrics: ui.metrics, line: pumpLabel.line }));
await rt.screenshot({ path: path.join(OUT, 'twin-kinematics-runtime.png') });
flushRt();

console.log('\n--- D2) Runtime：factory 回归（未激活实例不做运动学求解） ---');
const fac = await browser.newPage();
const flushFac = watch(fac, 'Runtime factory');
await fac.goto(`${RUNTIME}/?demo=1&scene=/scenes/factory.scene.json`, { waitUntil: 'networkidle2', timeout: 90000 });
await fac.waitForFunction(() => document.body.dataset.sceneReady === '1', { timeout: 45000 });
await sleep(3200);
const facInfo = await fac.evaluate(() => {
  const rec = window.__DT_RUNTIME__.twinEngine?.instances?.find((r) => r.id === 'pump-01');
  const node = window.__DT_RUNTIME__.scene.getTransformNodeByName('pump01');
  const values = window.__DT_RUNTIME__.twinEngine?.valuesSnapshot?.()['pump-01'] || {};
  return {
    stepped: !!(rec && rec.kin && rec.kin.stepped),
    node: node ? { x: node.position.x, y: node.position.y, z: node.position.z, ry: node.rotation.y } : null,
    hasPosX: 'posX' in values,
  };
});
const facScene = JSON.parse(fs.readFileSync(REPO_ROOT + '/viewer/public/scenes/factory.scene.json', 'utf8'));
const facPump = (facScene.nodes || []).find((n) => n.id === 'pump01');
const facPos = facPump?.transform?.position || [0, 0.5, 0.0094];
check('factory：pump-01 未被场景激活 → 不积分（stepped=false、无 posX 派生）',
  facInfo.stepped === false && facInfo.hasPosX === false, JSON.stringify(facInfo));
check('factory：pump01 节点位置/旋转保持场景原值（未被运动学同步覆盖）',
  !!facInfo.node && near(facInfo.node.x, facPos[0], 1e-4) && near(facInfo.node.y, facPos[1], 1e-4)
  && near(facInfo.node.z, facPos[2], 1e-4) && near(facInfo.node.ry, 0, 1e-6),
  JSON.stringify({ node: facInfo.node, expect: facPos }));
flushFac();

await browser.close();
console.log(`\n===== 孪生体运动学验证：${total - failures.length}/${total} 通过 =====`);
if (failures.length) {
  console.error('失败项：');
  for (const f of failures) console.error(' - ' + f);
  process.exit(1);
}
