// M5 仿真 provision（幂等，可重复执行）
// 将种子仿真场景合并进 data/simulation/config.json（按 id 合并，已存在同 id 保留不覆盖），
// 将种子事件钩子合并进 data/simulation/hooks.json；providers/defaults 仅在文件缺失时写入默认值。
// 不访问 ThingsBoard、不改 data/governance / data/analysis。
// 用法：node scripts/provision-simulation.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createSimulationApi, SEED_SCENARIOS, SEED_SIM_HOOKS, DEFAULT_SIM_DEFAULTS, DEFAULT_SIM_PROVIDERS,
} from '../studio/server/simulation.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function fail(msg) {
  process.stderr.write(`[provision-simulation] ${msg}\n`);
  process.exit(1);
}

function mergeScenarios(api) {
  const { paths } = api;
  const cur = api.loadConfigDoc();
  const existing = Array.isArray(cur.scenarios) ? cur.scenarios : [];
  const have = new Set(existing.map((s) => s && s.id));
  const add = SEED_SCENARIOS.filter((s) => !have.has(s.id));
  if (!add.length && fs.existsSync(paths.CONFIG_FILE)) {
    return { total: existing.length, added: [], unchanged: true };
  }
  const doc = {
    schemaVersion: 1,
    defaults: cur.defaults || { ...DEFAULT_SIM_DEFAULTS },
    providers: cur.providers || DEFAULT_SIM_PROVIDERS.map((p) => ({ ...p })),
    scenarios: [...existing, ...add],
  };
  const saved = api.saveConfigDoc(doc);
  if (!saved.ok) throw new Error(`仿真配置校验失败：${saved.errors.join('；')}`);
  return { total: saved.doc.scenarios.length, added: add.map((s) => s.id), unchanged: false };
}

function mergeHooks(api) {
  const { paths } = api;
  const cur = api.loadHooksDoc();
  const existing = Array.isArray(cur.hooks) ? cur.hooks : [];
  const have = new Set(existing.map((h) => h && h.id));
  const add = SEED_SIM_HOOKS.filter((h) => !have.has(h.id));
  if (!add.length && fs.existsSync(paths.HOOKS_FILE)) {
    return { total: existing.length, added: [], unchanged: true };
  }
  const doc = { schemaVersion: 1, hooks: [...existing, ...add] };
  const saved = api.saveHooksDoc(doc);
  if (!saved.ok) throw new Error(`仿真钩子校验失败：${saved.errors.join('；')}`);
  return { total: saved.doc.hooks.length, added: add.map((h) => h.id), unchanged: false };
}

function main() {
  const api = createSimulationApi({ projectDir: ROOT });
  const scenarios = mergeScenarios(api);
  const hooks = mergeHooks(api);
  const cfg = api.loadConfigNormalized();
  if (cfg.errors.length) throw new Error(`仿真配置校验失败：${cfg.errors.join('；')}`);
  const summary = {
    ok: true,
    scenarios,
    hooks,
    providers: cfg.providers.map((p) => (p.kind === 'http' ? { id: p.id, kind: p.kind, enabled: p.enabled, url: p.url } : { id: p.id, kind: p.kind, enabled: p.enabled })),
    defaults: cfg.defaults,
    files: ['data/simulation/config.json', 'data/simulation/hooks.json'],
  };
  process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
}

try {
  main();
} catch (e) {
  fail(e && e.stack ? e.stack : String(e));
}
