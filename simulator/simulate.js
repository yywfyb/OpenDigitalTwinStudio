// 模拟遥测：每 2 秒通过 MQTT 向 ThingsBoard 发布一组设备数据
// 用法：node simulator/simulate.js（或通过 scripts/services.ps1 start 后台启动）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mqtt from 'mqtt';
import { deviceValues } from '../viewer/src/runtime/telemetryModel.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfgPath = path.join(ROOT, 'simulator', 'devices.json');

if (!fs.existsSync(cfgPath)) {
  console.error('[sim] 缺少 simulator/devices.json，请先运行: node scripts/provision.mjs');
  process.exit(1);
}

const config = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
const HOST = process.env.MQTT_URL || config.mqttHost || 'mqtt://127.0.0.1:1883';
const t0 = Date.now();
const clients = [];

for (const d of config.devices) {
  const client = mqtt.connect(HOST, {
    username: d.token,
    clientId: 'sim-' + d.name,
    reconnectPeriod: 3000,
    connectTimeout: 10000,
  });
  client.on('connect', () => console.log(`[sim] ${d.name} 已连接 ${HOST}`));
  client.on('error', (e) => console.error(`[sim] ${d.name} 连接错误:`, e.message));
  client.on('close', () => console.log(`[sim] ${d.name} 连接断开，自动重连中…`));
  clients.push({ client, d });
}

setInterval(() => {
  const t = (Date.now() - t0) / 1000;
  for (const { client, d } of clients) {
    if (!client.connected) continue;
    const values = deviceValues(d.kind, t, d.name);
    client.publish('v1/devices/me/telemetry', JSON.stringify(values), { qos: 0 });
    console.log(`[sim] ${new Date().toLocaleTimeString()} ${d.name}`, JSON.stringify(values));
  }
}, 2000);

process.on('SIGINT', () => {
  for (const { client } of clients) client.end(true);
  process.exit(0);
});
