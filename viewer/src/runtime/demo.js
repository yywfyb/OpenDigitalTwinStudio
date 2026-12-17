// 本地演示数据（?demo=1 与 Studio 2D 预览共用），t 单位为秒。
// 数据模型见 telemetryModel.js（与 simulator 共用）。
import { demoEntities } from './telemetryModel.js';

export { demoEntities };

export function startDemoFeed(ingest, intervalMs = 1000) {
  const t0 = Date.now();
  const timer = setInterval(() => {
    const t = (Date.now() - t0) / 1000;
    ingest(demoEntities(t));
  }, intervalMs);
  return () => clearInterval(timer);
}
