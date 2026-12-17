// OPC UA 模拟 server（M1 链路级验证用，基于官方开源 SDK node-opcua）
// 地址空间：Objects/Pump01，ns=1 变量：
//   ns=1;s=PumpRpm          Double   1500..1900 正弦
//   ns=1;s=PumpTemperature  Double   45..60 正弦
//   ns=1;s=PumpAlarm        Boolean  常态 false
// 用法：node simulator/plc/opcua-sim.mjs [--port 4840] [--host 127.0.0.1]
import {
  OPCUAServer, Variant, DataType, StatusCodes,
} from 'node-opcua';

function arg(name, dflt) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}

const PORT = Number(arg('port', process.env.OPCUA_PORT || 4840));
const HOST = arg('host', process.env.OPCUA_HOST || '127.0.0.1');

const server = new OPCUAServer({
  port: PORT,
  hostname: HOST,
  resourcePath: '',
  buildInfo: { productName: 'dt-opcua-sim', buildNumber: '1', buildDate: new Date() },
});

await server.initialize();
const addressSpace = server.engine.addressSpace;
const ns = addressSpace.getOwnNamespace();

const device = ns.addObject({
  organizedBy: addressSpace.rootFolder.objects,
  browseName: 'Pump01',
  nodeId: 's=Pump01',
});

const vars = {};
function addVar(browseName, dataType, value) {
  vars[browseName] = ns.addVariable({
    componentOf: device,
    browseName,
    nodeId: `s=${browseName}`,
    dataType,
    value: { dataType, value },
  });
}
addVar('PumpRpm', DataType.Double, 1700);
addVar('PumpTemperature', DataType.Double, 52);
addVar('PumpAlarm', DataType.Boolean, false);

const t0 = Date.now();
setInterval(() => {
  const t = (Date.now() - t0) / 1000;
  const rpm = Math.round(1500 + 400 * (0.5 + 0.5 * Math.sin(t / 9 + 2)));
  const temp = Math.round((45 + 15 * (0.5 + 0.5 * Math.sin(t / 13))) * 10) / 10;
  vars.PumpRpm.setValueFromSource(new Variant({ dataType: DataType.Double, value: rpm }));
  vars.PumpTemperature.setValueFromSource(new Variant({ dataType: DataType.Double, value: temp }));
}, 1000);

setInterval(() => {
  console.log(`[opcua-sim] ${new Date().toLocaleTimeString()} Pump01 rpm=${vars.PumpRpm.readValue().value.value} temp=${vars.PumpTemperature.readValue().value.value}`);
}, 5000);

await server.start();
console.log(`[opcua-sim] listening on opc.tcp://${HOST}:${PORT} (ns=1;s=Pump01 / PumpRpm / PumpTemperature / PumpAlarm)`);

process.on('SIGINT', async () => { await server.shutdown(); process.exit(0); });
process.on('SIGTERM', async () => { await server.shutdown(); process.exit(0); });
