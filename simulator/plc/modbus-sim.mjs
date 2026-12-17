// Modbus TCP 模拟从站（M1 链路级验证用，基于开源库 jsmodbus 的 server API）
// 寄存器映射（unit 1，holding registers）：
//   HR0 = rpm (uint16)          1000..1400 正弦
//   HR1 = temperature (°C)      42..54 正弦（整数）
//   HR2 = alarm (0/1)           常态 0
// 用法：node simulator/plc/modbus-sim.mjs [--port 5020] [--host 127.0.0.1]
import net from 'node:net';
import { server as ModbusServer } from 'jsmodbus';

function arg(name, dflt) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}

const PORT = Number(arg('port', process.env.MODBUS_PORT || 5020));
const HOST = arg('host', process.env.MODBUS_HOST || '127.0.0.1');

const netServer = new net.Server();
// 客户端粗暴断开时 jsmodbus 会冒出 ECONNRESET，兜底防止进程崩溃
netServer.on('connection', (socket) => socket.on('error', () => {}));
const server = new ModbusServer.TCP(netServer, {
  coils: Buffer.alloc(1024),
  discrete: Buffer.alloc(1024),
  holding: Buffer.alloc(1024),
  input: Buffer.alloc(1024),
});

const t0 = Date.now();
function write(reg, value) {
  server.holding.writeUInt16BE(value & 0xffff, reg * 2);
}

function tick() {
  const t = (Date.now() - t0) / 1000;
  const rpm = Math.round(1000 + 400 * (0.5 + 0.5 * Math.sin(t / 10)));
  const temp = Math.round(42 + 12 * (0.5 + 0.5 * Math.sin(t / 17 + 1)));
  write(0, rpm);
  write(1, temp);
  write(2, 0);
  return { rpm, temperature: temp, alarm: 0 };
}

tick();
setInterval(tick, 500);
setInterval(() => {
  const v = tick();
  console.log(`[modbus-sim] ${new Date().toLocaleTimeString()} HR0=${v.rpm} HR1=${v.temperature} HR2=${v.alarm}`);
}, 5000);

netServer.listen(PORT, HOST, () => {
  console.log(`[modbus-sim] listening on tcp://${HOST}:${PORT} (unit 1, HR0=rpm HR1=temp HR2=alarm)`);
});

process.on('SIGINT', () => { netServer.close(); process.exit(0); });
process.on('SIGTERM', () => { netServer.close(); process.exit(0); });
