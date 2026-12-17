#!/usr/bin/env node
// M1 接入扩展：ThingsBoard 网关一键初始化（幂等）
//   1. 登录 TB（复用 provision.mjs 的密码文件约定）
//   2. 创建/复用「Gateway」设备（additionalInfo.gateway=true），导出访问令牌
//   3. 生成 deploy/gateway/config/tb_gateway.yaml（含令牌，勿提交）
//   4. 创建/复用「接入实验室 · 网关链路」仪表盘（3D Widget → scenes/gateway-lab.scene.json）
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TB_URL = (process.env.TB_URL || 'http://localhost:8080').replace(/\/$/, '');
const ADMIN_EMAIL = 'tenant@thingsboard.org';
const NEW_PASSWORD = process.env.TB_ADMIN_PASSWORD || 'DigitalTwin2026';
const PASSWORD_FILE = path.join(ROOT, 'logs', '.tenant-password');
const GATEWAY_CONFIG = path.join(ROOT, 'deploy', 'gateway', 'config', 'tb_gateway.yaml');

let TOKEN = null;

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
  if (text) { try { json = JSON.parse(text); } catch { /* keep text */ } }
  if (!res.ok) {
    const err = new Error(`${method} ${pathname} -> HTTP ${res.status}: ${text.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  return json;
}

async function login() {
  const candidates = [];
  if (fs.existsSync(PASSWORD_FILE)) candidates.push(fs.readFileSync(PASSWORD_FILE, 'utf8').trim());
  if (!candidates.includes(NEW_PASSWORD)) candidates.push(NEW_PASSWORD);
  candidates.push('tenant');
  for (const pw of candidates) {
    try {
      const r = await api('/api/auth/login', { method: 'POST', token: null, body: { username: ADMIN_EMAIL, password: pw } });
      return r.token;
    } catch (e) { if (e.status !== 401) throw e; }
  }
  throw new Error('TB 登录失败（已尝试密码文件/新密码/默认密码）');
}

async function ensureGatewayDevice() {
  let found = null;
  try {
    found = await api(`/api/tenant/devices?deviceName=${encodeURIComponent('Gateway')}`);
  } catch (e) { if (e.status !== 404) throw e; }
  if (found && found.id && found.id.id) return found;
  found = await api('/api/device', {
    method: 'POST',
    body: { name: 'Gateway', type: 'gateway', label: '接入网关', additionalInfo: { gateway: true } },
  });
  console.log('[tb] 创建网关设备: Gateway');
  return found;
}

function buildDashboardConfiguration(twinFqn, devices) {
  const aliasIds = {};
  const entityAliases = {};
  for (const [name, dev] of Object.entries(devices)) {
    const id = crypto.randomUUID();
    aliasIds[name] = id;
    entityAliases[id] = {
      id,
      alias: name,
      filter: { type: 'singleEntity', resolveMultiple: false, singleEntity: { entityType: 'DEVICE', id: dev.id.id } },
    };
  }

  const tsKey = (name) => ({
    name, type: 'timeseries', label: name, color: null,
    settings: { yAxisId: 'default', showInLegend: true, dataHiddenByDefault: false, type: 'line' },
    units: null, decimals: null,
  });

  const twinId = crypto.randomUUID();
  const twinConfig = {
    datasources: Object.entries(devices).map(([name]) => ({
      type: 'entity', name: '', entityAliasId: aliasIds[name],
      dataKeys: ['rpm', 'temperature', 'alarm', 'level'].map(tsKey),
    })),
    timewindow: {
      hideAggregation: false, hideAggInterval: false, hideTimezone: false, selectedTab: 0,
      realtime: { realtimeType: 0, timewindowMs: 60000, quickInterval: 'CURRENT_DAY', interval: 30000 },
      aggregation: { type: 'AVG', limit: 25000 }, timezone: null,
    },
    showTitle: false, backgroundColor: 'rgba(11, 18, 32, 1)', color: 'rgba(215, 227, 244, 1)',
    padding: '0px', settings: { sceneUrl: 'http://localhost:5180/?embed=1&scene=scenes/gateway-lab.scene.json' },
    title: '接入实验室', dropShadow: false, enableFullscreen: true, useDashboardTimewindow: false,
    showLegend: false, displayTimewindow: false, actions: {}, widgetStyle: {},
  };

  return {
    widgets: {
      [twinId]: { id: twinId, typeFullFqn: twinFqn, type: 'latest', sizeX: 24, sizeY: 24, config: twinConfig },
    },
    states: {
      default: {
        name: 'default', root: true,
        layouts: {
          main: {
            widgets: { [twinId]: { sizeX: 24, sizeY: 24, row: 0, col: 0, mobileOrder: 1, mobileHeight: 12 } },
            gridSettings: {
              backgroundColor: '#070d18', color: 'rgba(215, 227, 244, 0.87)', columns: 24,
              backgroundSizeMode: '100%', autoFillHeight: true, mobileAutoFillHeight: false,
              mobileRowHeight: 70, margin: 0, outerMargin: false,
            },
          },
        },
      },
    },
    entityAliases,
    filters: [],
    timewindow: {
      displayValue: '', selectedTab: 0, hideAggregation: false, hideAggInterval: false, hideTimezone: false,
      realtime: { realtimeType: 0, timewindowMs: 600000, quickInterval: 'CURRENT_DAY', interval: 30000 },
      aggregation: { type: 'AVG', limit: 25000 }, timezone: null,
    },
    settings: {
      stateControllerId: 'entity', showTitle: false, showDashboardsSelect: true, showEntitiesSelect: false,
      showDashboardTimewindow: false, showDashboardExport: true, toolbarAlwaysOpen: false,
      showDashboardLogo: false, hideToolbar: true, showFilters: false, showUpdateDashboardImage: false,
    },
  };
}

async function ensureDashboard(twinFqn) {
  const title = '接入实验室 · 网关链路';
  const page = await api(`/api/tenant/dashboards?textSearch=${encodeURIComponent('接入实验室')}&pageSize=100&page=0`);
  const list = page && Array.isArray(page.data) ? page.data : Array.isArray(page) ? page : [];
  const existing = list.find((d) => d.title === title || d.name === title);

  const devices = {};
  for (const name of ['Modbus-Motor-01', 'Opcua-Pump-01', 'Tank-01']) {
    try {
      devices[name] = await api(`/api/tenant/devices?deviceName=${encodeURIComponent(name)}`);
    } catch (e) {
      if (e.status === 404) continue;
      throw e;
    }
  }
  if (!Object.keys(devices).length) throw new Error('网关仪表盘缺少设备：请先启动模拟器与网关，让 TB 自动创建设备');

  const configuration = buildDashboardConfiguration(twinFqn, devices);

  if (existing) {
    // 幂等修复：复用仪表盘 id/version，整体刷新 aliases/widgets（设备后创建也能补齐）
    const full = await api(`/api/dashboard/${existing.id.id}`);
    const updated = await api('/api/dashboard', {
      method: 'POST',
      body: {
        ...full,
        name: 'gateway-lab',
        title,
        configuration,
      },
    });
    console.log('[tb] 仪表盘已更新（实体别名 %d 个）:', Object.keys(devices).length, title);
    return updated;
  }

  const dashboard = {
    title,
    name: 'gateway-lab',
    image: null,
    mobileHide: false,
    mobileOrder: null,
    resources: [],
    configuration,
  };
  const created = await api('/api/dashboard', { method: 'POST', body: dashboard });
  console.log('[tb] 创建仪表盘:', title);
  return created;
}

async function main() {
  console.log('[gateway] 目标:', TB_URL);
  TOKEN = await login();

  const gw = await ensureGatewayDevice();
  const creds = await api(`/api/device/${gw.id.id}/credentials`);
  const accessToken = creds.credentialsId;

  const example = fs.readFileSync(path.join(ROOT, 'deploy', 'gateway', 'config', 'tb_gateway.example.yaml'), 'utf8');
  fs.writeFileSync(GATEWAY_CONFIG, example.replace('<由 provision-gateway.mjs 写入>', accessToken));
  console.log('[gateway] 已写入', path.relative(ROOT, GATEWAY_CONFIG), '（含访问令牌，勿外泄/勿提交）');

  // 3D Widget 类型需已存在（由 provision.mjs 创建）
  let twinFqn = 'tenant.dt_twin.twin_3d';
  try {
    const wt = await api(`/api/widgetType?fqn=${encodeURIComponent(twinFqn)}`);
    if (wt && wt.fqn) {
      twinFqn = wt.fqn.startsWith('tenant.') || wt.fqn.startsWith('system.') ? wt.fqn : 'tenant.' + wt.fqn;
    }
  } catch (e) {
    console.warn('[gateway] 未找到 3D Widget 类型（请先运行 node scripts/provision.mjs）:', e.message);
  }

  const dash = await ensureDashboard(twinFqn);
  console.log('\n========== 网关初始化完成 ==========');
  console.log('网关设备 : Gateway（MQTT 令牌已写入网关配置）');
  console.log('仪表盘   :', `${TB_URL}/dashboards/${dash.id.id}`);
  console.log('启动     : docker compose -f deploy/gateway/docker-compose.yml up -d');
  console.log('模拟器   : node simulator/plc/modbus-sim.mjs  +  node simulator/plc/opcua-sim.mjs');
  process.exit(0);
}

main().catch((e) => {
  console.error('\n[provision-gateway] 失败:', e.message);
  process.exit(1);
});
