#!/usr/bin/env node
// ThingsBoard CE 一键初始化（幂等，可重复执行）：
//   1. 登录 → 若仍是默认密码则修改（tenant / tenant → DigitalTwin2026）
//   2. 创建设备 Motor-01 / Pump-01 / Tank-01，导出 MQTT 访问令牌到 simulator/devices.json
//   3. 创建 Widgets 包 dt_twin + 自定义 Widget 类型 twin_3d（读 widget/template.html/js）
//   4. 创建演示仪表盘：3D 视口 + 时序折线图 + 最新值卡片
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TB_URL = (process.env.TB_URL || 'http://localhost:8080').replace(/\/$/, '');
const ADMIN_EMAIL = 'tenant@thingsboard.org';
const DEFAULT_PASSWORD = 'tenant';
const NEW_PASSWORD = process.env.TB_ADMIN_PASSWORD || 'DigitalTwin2026';
const LOG_DIR = path.join(ROOT, 'logs');
const PASSWORD_FILE = path.join(LOG_DIR, '.tenant-password');

const DEVICES = [
  { name: 'Motor-01', kind: 'motor', label: '1# 主电机', keys: ['rpm', 'temperature', 'alarm'] },
  { name: 'Pump-01', kind: 'pump', label: '2# 循环泵', keys: ['rpm', 'temperature', 'alarm'] },
  { name: 'Tank-01', kind: 'tank', label: '3# 储液罐', keys: ['level', 'temperature'] },
  // 数字水厂（kind 与 viewer/src/runtime/telemetryModel.js 对应）
  { name: 'WP-Inlet', kind: 'wp-inlet', label: '取水泵房 · 进水总管', keys: ['flow', 'pressure', 'turbidity', 'temperature', 'alarm'] },
  { name: 'WP-Floc', kind: 'wp-floc', label: '絮凝反应池', keys: ['ph', 'turbidity', 'dosing', 'temperature', 'alarm'] },
  { name: 'WP-Sediment', kind: 'wp-sediment', label: '平流沉淀池', keys: ['turbidity', 'sludge', 'alarm'] },
  { name: 'WP-Filter', kind: 'wp-filter', label: 'V 型滤池', keys: ['turbidity', 'headLoss', 'flow', 'alarm'] },
  { name: 'WP-Disinfect', kind: 'wp-disinfect', label: '消毒接触池', keys: ['chlorine', 'uv', 'alarm'] },
  { name: 'WP-ClearTank', kind: 'wp-cleartank', label: '清水池', keys: ['level', 'temperature', 'alarm'] },
  { name: 'WP-Pump-1', kind: 'wp-pump', label: '1# 送水泵', keys: ['rpm', 'temperature', 'flow', 'pressure', 'alarm'] },
  { name: 'WP-Pump-2', kind: 'wp-pump', label: '2# 送水泵', keys: ['rpm', 'temperature', 'flow', 'pressure', 'alarm'] },
  { name: 'WP-Pump-3', kind: 'wp-pump', label: '3# 送水泵', keys: ['rpm', 'temperature', 'flow', 'pressure', 'alarm'] },
];

let TOKEN = null;

// ---------- HTTP helpers ----------
async function api(pathname, { method = 'GET', token = TOKEN, body } = {}) {
  const res = await fetch(TB_URL + pathname, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { 'X-Authorization': 'Bearer ' + token } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  if (text) {
    try { json = JSON.parse(text); } catch { /* keep text */ }
  }
  if (!res.ok) {
    const err = new Error(`${method} ${pathname} -> HTTP ${res.status}: ${text.slice(0, 400)}`);
    err.status = res.status;
    err.body = json || text;
    throw err;
  }
  return json;
}

async function login(password) {
  const r = await api('/api/auth/login', { method: 'POST', token: null, body: { username: ADMIN_EMAIL, password } });
  return r.token;
}

// ---------- 1. 管理员登录 & 改密 ----------
async function changePassword(token) {
  const shapes = [
    { currentPassword: DEFAULT_PASSWORD, newPassword: NEW_PASSWORD },
    { oldPassword: DEFAULT_PASSWORD, newPassword: NEW_PASSWORD },
  ];
  for (const body of shapes) {
    try {
      await api('/api/auth/changePassword', { method: 'POST', token, body });
      return true;
    } catch (e) {
      if ([400, 404, 405].includes(e.status)) continue;
      throw e;
    }
  }
  return false;
}

async function ensureAdminToken() {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  try {
    TOKEN = await login(DEFAULT_PASSWORD);
    console.log('[tb] 默认密码登录成功，修改密码中…');
    const ok = await changePassword(TOKEN);
    if (ok) {
      fs.writeFileSync(PASSWORD_FILE, NEW_PASSWORD);
      console.log('[tb] 密码已修改为:', NEW_PASSWORD);
    } else {
      console.warn('[tb] 密码修改接口不匹配，暂保持默认密码');
      fs.writeFileSync(PASSWORD_FILE, DEFAULT_PASSWORD);
    }
    return;
  } catch (e) {
    if (e.status !== 401) throw e;
  }
  TOKEN = await login(NEW_PASSWORD);
  console.log('[tb] 使用已设置的新密码登录成功');
}

// ---------- 2. 设备 & 令牌 ----------
async function ensureDevice(dev) {
  let found = null;
  try {
    found = await api(`/api/tenant/devices?deviceName=${encodeURIComponent(dev.name)}`);
  } catch (e) {
    if (e.status !== 404) throw e;
  }
  if (found && found.id && found.id.id) return found;
  found = await api('/api/device', {
    method: 'POST',
    body: { name: dev.name, label: dev.label, type: 'digital-twin' },
  });
  console.log('[tb] 创建设备:', dev.name);
  return found;
}

async function getDeviceToken(device) {
  const creds = await api(`/api/device/${device.id.id}/credentials`);
  return creds.credentialsId;
}

// ---------- 3. Widgets 包 & Widget 类型 ----------
async function ensureBundle() {
  const list = (await api('/api/widgetsBundles?textSearch=dt_twin')) || [];
  const found = list.find((b) => b.alias === 'dt_twin');
  if (found) {
    // 品牌改名：包标题同步（别名 dt_twin 属技术标识，保持不变）
    if (found.title !== 'OpenDigitalTwinStudio') {
      try {
        const upd = await api('/api/widgetsBundle', { method: 'POST', body: { id: found.id, title: 'OpenDigitalTwinStudio', alias: 'dt_twin' } });
        console.log('[tb] Widgets 包标题已更新为: OpenDigitalTwinStudio');
        return upd || found;
      } catch (e) {
        console.warn('[tb] Widgets 包标题更新失败:', e.message);
      }
    }
    return found;
  }
  const created = await api('/api/widgetsBundle', {
    method: 'POST',
    body: { title: 'OpenDigitalTwinStudio', alias: 'dt_twin' },
  });
  console.log('[tb] 创建 Widgets 包: dt_twin（OpenDigitalTwinStudio）');
  return created;
}

function buildWidgetDescriptor() {
  const templateHtml = fs.readFileSync(path.join(ROOT, 'widget', 'template.html'), 'utf8');
  const templateJs = fs.readFileSync(path.join(ROOT, 'widget', 'template.js'), 'utf8');
  const defaultConfig = JSON.stringify({
    settings: { sceneUrl: 'http://localhost:5180/?embed=1' },
  });
  // 4.4.2 描述符字段为 controllerScript/defaultConfig；
  // 同时带上旧字段 templateJs/settings 以兼容仍读取旧字段的渲染逻辑。
  return {
    type: 'latest',
    sizeX: 12,
    sizeY: 10,
    resources: [],
    templateHtml,
    templateCss: '',
    controllerScript: templateJs,
    defaultConfig,
    templateJs,
    settings: defaultConfig,
  };
}

// 4.4.x：Widget 类型的唯一键是 fqn（= widgetsBundle.alias + '.' + 类型别名），
// 与 Widgets 包的关联存放在 widgets_bundle_widget 关联表中，需单独调用
// POST /api/widgetsBundle/{id}/widgetTypes 维护。
async function ensureWidgetType(bundle) {
  const alias = 'twin_3d';
  const fqn = `${bundle.alias}.${alias}`;
  const descriptor = buildWidgetDescriptor();

  let existing = null;
  try {
    existing = await api(`/api/widgetType?fqn=${encodeURIComponent('tenant.' + fqn)}`);
  } catch (e) {
    if (e.status !== 404) throw e;
    // 兼容早期异常数据（fqn 生成错误）：按名称兜底查找后更新修正
    try {
      const page = await api('/api/widgetTypes?pageSize=100&page=0&tenantOnly=true');
      existing = ((page && page.data) || []).find((t) => t.name === 'OpenDigitalTwinStudio 3D 视口' && t.fqn !== fqn) || null;
    } catch (e2) { /* ignore */ }
  }

  // 4.4.x 禁止修改已存在 Widget 类型的 fqn；早期异常记录直接删除重建（尚无仪表盘引用）
  if (existing && existing.fqn !== fqn) {
    console.log('[tb] 删除 fqn 异常的旧 Widget 类型:', existing.fqn);
    await api(`/api/widgetType/${existing.id.id}`, { method: 'DELETE' });
    existing = null;
  }

  const body = {
    ...(existing ? { id: existing.id, createdTime: existing.createdTime, version: existing.version } : {}),
    fqn,
    name: 'OpenDigitalTwinStudio 3D 视口',
    deprecated: false,
    scada: false,
    descriptor,
    image: null,
    description: 'Babylon.js 3D 场景（iframe），通过 postMessage 接收遥测驱动动画',
    tags: ['digital twin', 'babylonjs'],
  };
  const saved = await api('/api/widgetType', { method: 'POST', body });
  console.log(`[tb] ${existing ? '更新' : '创建'} Widget 类型: ${fqn} (typeFullFqn = tenant.${fqn})`);
  fs.writeFileSync(path.join(ROOT, 'widget', 'descriptor.generated.json'), JSON.stringify(body, null, 2) + '\n');

  // 维护 Widgets 包关联表：保证该类型出现在 dt_twin 包中
  try {
    const inBundle = (await api(`/api/widgetTypes?widgetsBundleId=${bundle.id.id}`)) || [];
    const ids = inBundle.map((t) => t.id.id);
    if (!ids.includes(saved.id.id)) {
      ids.push(saved.id.id);
      await api(`/api/widgetsBundle/${bundle.id.id}/widgetTypes`, { method: 'POST', body: ids });
      console.log('[tb] 已将 Widget 类型加入 Widgets 包: dt_twin');
    }
  } catch (e) {
    console.warn('[tb] Widget 包关联失败:', e.message);
  }

  return saved;
}

// ---------- 4. 仪表盘 ----------
// 在系统包中找指定 Widget 类型；返回带 fqn 的信息对象。
// 4.4.2 列表接口要求 isSystem=bundleAlias 组合：/api/widgetTypes?isSystem=true&bundleAlias=charts
async function findSystemWidgetType(candidates) {
  for (const { bundleAlias, fqn, descriptorType, allowTypeFallback = false } of candidates) {
    let list = [];
    try {
      list = (await api(`/api/widgetTypes?isSystem=true&bundleAlias=${bundleAlias}`)) || [];
    } catch (e) {
      continue;
    }
    const typeOf = (t) => (t && (t.descriptor ? t.descriptor.type : t.widgetType)) || null;
    let pick = fqn ? list.find((t) => t.fqn === fqn) : null;
    if (!pick && allowTypeFallback) pick = list.find((t) => typeOf(t) === descriptorType);
    if (!pick) continue;
    pick._bundleAlias = bundleAlias;
    pick._type = typeOf(pick) || descriptorType;
    console.log(`[tb] 选中 Widget: bundle=${bundleAlias} fqn=${pick.fqn} type=${pick._type}`);
    return pick;
  }
  return null;
}

// 从 API 返回的 WidgetTypeInfo 计算仪表盘用的完整 FQN（scope + fqn，scope 为 system/tenant）。
// 规则源自 TB 源码 fullWidgetTypeFqn：系统租户常量 13814000-... 或全零 UUID 视为 system。
function widgetFqn(info, fallback) {
  const NULL_UUID = '00000000-0000-0000-0000-000000000000';
  const SYS_TENANT = '13814000-1dd2-11b2-8080-808080808080';
  if (info && info.fqn) {
    if (info.fqn.startsWith('system.') || info.fqn.startsWith('tenant.')) return info.fqn;
    const tid = info.tenantId && info.tenantId.id;
    const scope = !tid || tid === NULL_UUID || tid === SYS_TENANT ? 'system' : 'tenant';
    return `${scope}.${info.fqn}`;
  }
  if (info && info.bundleAlias && info.alias) return `tenant.${info.bundleAlias}.${info.alias}`;
  return fallback;
}

function tsKey(name, color, extra = {}) {
  return {
    name,
    type: 'timeseries',
    label: name,
    color: color || null,
    settings: { yAxisId: 'default', showInLegend: true, dataHiddenByDefault: false, type: 'line' },
    units: extra.units ?? null,
    decimals: extra.decimals ?? null,
  };
}

function widgetTimewindow(ms) {
  return {
    hideAggregation: false,
    hideAggInterval: false,
    hideTimezone: false,
    selectedTab: 0,
    realtime: { realtimeType: 0, timewindowMs: ms, quickInterval: 'CURRENT_DAY', interval: 30000 },
    aggregation: { type: 'AVG', limit: 25000 },
    timezone: null,
  };
}

function baseWidgetConfig(title, datasources, timewindowMs) {
  return {
    datasources,
    timewindow: widgetTimewindow(timewindowMs),
    showTitle: true,
    backgroundColor: 'rgba(11, 18, 32, 1)',
    color: 'rgba(215, 227, 244, 1)',
    padding: '8px',
    settings: {},
    title,
    dropShadow: false,
    enableFullscreen: true,
    titleStyle: { fontSize: '16px', fontWeight: 500 },
    useDashboardTimewindow: false,
    showLegend: true,
    displayTimewindow: true,
    actions: {},
    widgetStyle: {},
  };
}

function buildDashboard(devs, twinFqn, chartInfo, cardInfo) {
  const aliasIds = {};
  const entityAliases = {};
  for (const d of devs) {
    const id = crypto.randomUUID();
    aliasIds[d.name] = id;
    entityAliases[id] = {
      id,
      alias: d.name,
      filter: {
        type: 'singleEntity',
        resolveMultiple: false,
        singleEntity: { entityType: 'DEVICE', id: d.id.id },
      },
    };
  }

  const ds = (d, keys) => ({
    type: 'entity',
    name: '',
    entityAliasId: aliasIds[d.name],
    dataKeys: keys,
  });

  const twinId = crypto.randomUUID();
  const chartId = crypto.randomUUID();
  const cardId = crypto.randomUUID();

  const motor = devs.find((d) => d.kind === 'motor');
  const tank = devs.find((d) => d.kind === 'tank');

  const twinConfig = {
    ...baseWidgetConfig('3D OpenDigitalTwinStudio', devs.map((d) => ds(d, d.keys.map((k) => tsKey(k, null)))), 60000),
    showTitle: false,
    showLegend: false,
    displayTimewindow: false,
    settings: { sceneUrl: 'http://localhost:5180/?embed=1' },
  };

  const chartConfig = {
    ...baseWidgetConfig('1# 主电机 · 转速 / 温度', [
      ds(motor, [tsKey('rpm', '#4fd1ff', { units: 'rpm' }), tsKey('temperature', '#ff9f43', { units: '°C' })]),
    ], 300000),
    settings: {
      showLegend: true,
      legendConfig: { direction: 'column', position: 'bottom', sortDataKeys: false, showMin: true, showMax: true, showAvg: false, showTotal: false, showLatest: true },
    },
  };

  const isHtmlCard = !!(cardInfo && cardInfo.fqn === 'cards.html_value_card');
  const cardSettings = {};
  if (isHtmlCard) {
    cardSettings.cardHtml = [
      '<div class="dt-card">',
      '  <div class="dt-val">${level:1}<span class="dt-unit">%</span></div>',
      '  <div class="dt-lbl">3# 储液罐 · 实时液位</div>',
      '</div>',
    ].join('\n');
    cardSettings.cardCss = [
      '.dt-card{width:100%;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;}',
      '.dt-val{font-size:2.6em;font-weight:600;color:#3adb8c;line-height:1.1;font-variant-numeric:tabular-nums;}',
      '.dt-unit{font-size:.45em;margin-left:4px;color:#8aa0b8;}',
      '.dt-lbl{font-size:12px;color:#8aa0b8;letter-spacing:.5px;}',
    ].join('\n');
  }

  const cardConfig = {
    ...baseWidgetConfig('3# 储液罐 · 液位', [
      ds(tank, [tsKey('level', '#3adb8c', { units: '%', decimals: 1 })]),
    ], 60000),
    settings: cardSettings,
  };
  if (isHtmlCard) {
    Object.assign(cardConfig, { showTitle: false, showLegend: false, displayTimewindow: false, padding: '0px' });
  }

  const widget = (id, fqn, type, sizeX, sizeY, config) => ({
    id,
    typeFullFqn: fqn,
    type,
    sizeX,
    sizeY,
    config,
  });

  const chartType = (chartInfo && chartInfo._type) || 'timeseries';
  const cardType = (cardInfo && cardInfo._type) || 'timeseries';

  const chartFqn = widgetFqn(chartInfo, 'system.time_series_chart');
  const cardFqn = widgetFqn(cardInfo, 'system.time_series_chart');

  const widgets = {
    [twinId]: widget(twinId, twinFqn, 'latest', 24, 16, twinConfig),
    [chartId]: widget(chartId, chartFqn, chartType, 16, 11, chartConfig),
    [cardId]: widget(cardId, cardFqn, cardType, 8, 11, cardConfig),
  };

  return {
    title: 'OpenDigitalTwinStudio MVP 大屏',
    name: 'digital-twin-mvp',
    image: null,
    mobileHide: false,
    mobileOrder: null,
    resources: [],
    configuration: {
      widgets,
      states: {
        default: {
          name: 'default',
          root: true,
          layouts: {
            main: {
              widgets: {
                [twinId]: { sizeX: 24, sizeY: 16, row: 0, col: 0, mobileOrder: 1, mobileHeight: 8 },
                [chartId]: { sizeX: 16, sizeY: 11, row: 16, col: 0, mobileOrder: 2, mobileHeight: 6 },
                [cardId]: { sizeX: 8, sizeY: 11, row: 16, col: 16, mobileOrder: 3, mobileHeight: 6 },
              },
              gridSettings: {
                backgroundColor: '#070d18',
                color: 'rgba(215, 227, 244, 0.87)',
                columns: 24,
                backgroundSizeMode: '100%',
                autoFillHeight: true,
                mobileAutoFillHeight: false,
                mobileRowHeight: 70,
                margin: 10,
                outerMargin: true,
              },
            },
          },
        },
      },
      entityAliases,
      filters: [],
      timewindow: {
        displayValue: '',
        selectedTab: 0,
        hideAggregation: false,
        hideAggInterval: false,
        realtime: { realtimeType: 0, timewindowMs: 600000, quickInterval: 'CURRENT_DAY', interval: 30000 },
        history: {
          historyType: 0,
          interval: 1000,
          timewindowMs: 60000,
          fixedTimewindow: { startTimeMs: Date.now() - 3600000, endTimeMs: Date.now() },
        },
        aggregation: { type: 'AVG', limit: 25000 },
      },
      settings: {
        stateControllerId: 'entity',
        showTitle: false,
        showDashboardsSelect: true,
        showEntitiesSelect: true,
        showDashboardTimewindow: true,
        showDashboardExport: true,
        toolbarAlwaysOpen: true,
        showDashboardLogo: false,
        hideToolbar: false,
        showFilters: false,
        showUpdateDashboardImage: false,
      },
    },
  };
}

async function ensureDashboard(devs, twinFqn) {
  const title = 'OpenDigitalTwinStudio MVP 大屏';
  const legacyTitles = ['数字孪生 MVP 大屏', '航天云网 MVP 大屏'];
  const page = await api(`/api/tenant/dashboards?textSearch=${encodeURIComponent('OpenDigitalTwinStudio')}&pageSize=100&page=0`);
  const list = page && Array.isArray(page.data) ? page.data : Array.isArray(page) ? page : [];
  const existing = list.find((d) => d.title === title || d.name === title);
  if (existing) {
    console.log('[tb] 仪表盘已存在:', title);
    return existing;
  }
  // 品牌改名兼容：旧标题的仪表盘就地改名，避免重复创建两个大屏
  for (const legacyTitle of legacyTitles) {
    try {
      const legacyPage = await api(`/api/tenant/dashboards?textSearch=${encodeURIComponent(legacyTitle)}&pageSize=100&page=0`);
      const legacyList = legacyPage && Array.isArray(legacyPage.data) ? legacyPage.data : Array.isArray(legacyPage) ? legacyPage : [];
      const legacy = legacyList.find((d) => legacyTitles.includes(d.title) || legacyTitles.includes(d.name));
      if (!legacy) continue;
      const upd = await api('/api/dashboard', { method: 'POST', body: { id: legacy.id, title } });
      console.log('[tb] 仪表盘已改名为:', title, upd && upd.title ? `(${upd.title})` : '');
      return upd || { ...legacy, title };
    } catch (e) {
      console.warn('[tb] 旧仪表盘改名失败（' + legacyTitle + '）:', e.message);
    }
  }

  let chartInfo = null;
  let cardInfo = null;
  try {
    chartInfo = await findSystemWidgetType([
      { bundleAlias: 'charts', fqn: 'time_series_chart', descriptorType: 'timeseries' },
      { bundleAlias: 'charts', descriptorType: 'timeseries', allowTypeFallback: true },
    ]);
  } catch (e) {
    console.warn('[tb] 未取到时序图 Widget 类型:', e.message);
  }
  try {
    cardInfo = await findSystemWidgetType([
      { bundleAlias: 'cards', fqn: 'cards.html_value_card', descriptorType: 'latest' },
    ]);
  } catch (e) {
    console.warn('[tb] 未取到卡片 Widget 类型:', e.message);
  }
  if (!cardInfo) {
    console.warn('[tb] 未找到合适的最新值卡片，降级使用第二个时序图展示液位');
    cardInfo = chartInfo;
  }

  const dashboard = buildDashboard(devs, twinFqn, chartInfo, cardInfo);
  const created = await api('/api/dashboard', { method: 'POST', body: dashboard });
  console.log('[tb] 创建仪表盘:', title);
  return created;
}

// ---------- 5. 数字水厂大屏（整屏 3D 视口，数据源 = WP-* 设备） ----------
function buildWaterPlantDashboard(devs, twinFqn) {
  const aliasIds = {};
  const entityAliases = {};
  for (const d of devs) {
    const id = crypto.randomUUID();
    aliasIds[d.name] = id;
    entityAliases[id] = {
      id,
      alias: d.name,
      filter: {
        type: 'singleEntity',
        resolveMultiple: false,
        singleEntity: { entityType: 'DEVICE', id: d.id.id },
      },
    };
  }

  const twinId = crypto.randomUUID();
  const twinConfig = {
    ...baseWidgetConfig('数字水厂 · 3D 孪生', devs.map((d) => ({
      type: 'entity',
      name: '',
      entityAliasId: aliasIds[d.name],
      dataKeys: d.keys.map((k) => tsKey(k, null)),
    })), 60000),
    showTitle: false,
    showLegend: false,
    displayTimewindow: false,
    padding: '0px',
    settings: { sceneUrl: 'http://localhost:5180/?embed=1&scene=scenes/waterplant.scene.json' },
  };

  return {
    title: '数字水厂 · 孪生监控',
    name: 'digital-water-plant',
    image: null,
    mobileHide: false,
    mobileOrder: null,
    resources: [],
    configuration: {
      widgets: {
        [twinId]: { id: twinId, typeFullFqn: twinFqn, type: 'latest', sizeX: 24, sizeY: 24, config: twinConfig },
      },
      states: {
        default: {
          name: 'default',
          root: true,
          layouts: {
            main: {
              widgets: {
                [twinId]: { sizeX: 24, sizeY: 24, row: 0, col: 0, mobileOrder: 1, mobileHeight: 12 },
              },
              gridSettings: {
                backgroundColor: '#eaf3fb',
                color: 'rgba(20, 40, 70, 0.87)',
                columns: 24,
                backgroundSizeMode: '100%',
                autoFillHeight: true,
                mobileAutoFillHeight: false,
                mobileRowHeight: 70,
                margin: 0,
                outerMargin: false,
              },
            },
          },
        },
      },
      entityAliases,
      filters: [],
      timewindow: {
        displayValue: '',
        selectedTab: 0,
        hideAggregation: false,
        hideAggInterval: false,
        hideTimezone: false,
        realtime: { realtimeType: 0, timewindowMs: 600000, quickInterval: 'CURRENT_DAY', interval: 30000 },
        aggregation: { type: 'AVG', limit: 25000 },
        timezone: null,
      },
      settings: {
        stateControllerId: 'entity',
        showTitle: false,
        showDashboardsSelect: true,
        showEntitiesSelect: false,
        showDashboardTimewindow: false,
        showDashboardExport: true,
        toolbarAlwaysOpen: false,
        showDashboardLogo: false,
        hideToolbar: true,
        showFilters: false,
        showUpdateDashboardImage: false,
      },
    },
  };
}

async function ensureWaterPlantDashboard(devices, twinFqn) {
  const title = '数字水厂 · 孪生监控';
  const page = await api(`/api/tenant/dashboards?textSearch=${encodeURIComponent('数字水厂')}&pageSize=100&page=0`);
  const list = page && Array.isArray(page.data) ? page.data : Array.isArray(page) ? page : [];
  const existing = list.find((d) => d.title === title || d.name === title);
  if (existing) {
    console.log('[tb] 仪表盘已存在:', title);
    return existing;
  }
  const wpDevices = devices.filter((d) => d.name.startsWith('WP-'));
  const created = await api('/api/dashboard', { method: 'POST', body: buildWaterPlantDashboard(wpDevices, twinFqn) });
  console.log('[tb] 创建仪表盘:', title);
  return created;
}

// ---------- main ----------
async function main() {
  console.log('[tb] 目标:', TB_URL);
  await ensureAdminToken();

  // 设备
  const devices = [];
  for (const dev of DEVICES) {
    const d = await ensureDevice(dev);
    devices.push({ ...d, ...dev, keys: dev.keys });
  }

  // 模拟器配置
  const simDevices = [];
  for (const d of devices) {
    const token = await getDeviceToken(d);
    simDevices.push({ name: d.name, kind: d.kind, token });
  }
  fs.mkdirSync(path.join(ROOT, 'simulator'), { recursive: true });
  fs.writeFileSync(
    path.join(ROOT, 'simulator', 'devices.json'),
    JSON.stringify({ mqttHost: 'mqtt://127.0.0.1:1883', devices: simDevices }, null, 2) + '\n'
  );
  console.log('[tb] 已写入 simulator/devices.json（含设备 MQTT 令牌，勿外泄）');

  // Widget 包 & 类型
  const bundle = await ensureBundle();
  const twinType = await ensureWidgetType(bundle);
  const twinFqn = widgetFqn(twinType, 'tenant.dt_twin.twin_3d');
  console.log('[tb] 自定义 3D Widget FQN:', twinFqn);

  // 仪表盘
  const dashboard = await ensureDashboard(devices, twinFqn);
  const wpDashboard = await ensureWaterPlantDashboard(devices, twinFqn);

  const dashUrl = `${TB_URL}/dashboards/${dashboard.id.id}`;
  console.log('\n========== 初始化完成 ==========');
  console.log('Web UI   :', TB_URL);
  console.log('主账号   :', ADMIN_EMAIL, '/', fs.existsSync(PASSWORD_FILE) ? fs.readFileSync(PASSWORD_FILE, 'utf8') : '(未知)');
  console.log('仪表盘   :', dashUrl);
  console.log('水厂大屏 :', `${TB_URL}/dashboards/${wpDashboard.id.id}`);
  console.log('设备列表 :', devices.map((d) => d.name).join(', '));
  process.exit(0);
}

main().catch((e) => {
  console.error('\n[provision] 失败:', e.message);
  process.exit(1);
});
