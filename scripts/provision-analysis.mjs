// M4 分析 provision（幂等，可重复执行）
// 将种子告警规则 / 关注测点 / 事件钩子按 id 合并进 data/analysis/*.json（已存在的同 id 保留不覆盖）
// 分析层只读 TB 遥测，provision 不访问 ThingsBoard、不修改 data/governance
// 用法：node scripts/provision-analysis.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createAnalysisApi, SEED_ALARM_RULES, SEED_WATCHES, SEED_HOOKS,
  DEFAULT_ALARM_DEFAULTS, DEFAULT_WATCH_DEFAULTS,
} from '../studio/server/analysis.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function fail(msg) {
  process.stderr.write(`[provision-analysis] ${msg}\n`);
  process.exit(1);
}

function mergeKind({ file, currentDoc, listField, seeds, defaults, save, label }) {
  const existing = Array.isArray(currentDoc[listField]) ? currentDoc[listField] : [];
  const have = new Set(existing.map((x) => x && x.id));
  const add = seeds.filter((s) => !have.has(s.id));
  if (!add.length && fs.existsSync(file)) {
    return { total: existing.length, added: [], unchanged: true };
  }
  const doc = {
    schemaVersion: 1,
    ...(defaults ? { defaults: currentDoc.defaults || defaults } : {}),
    [listField]: [...existing, ...add],
  };
  const saved = save(doc);
  if (!saved.ok) throw new Error(`${label}校验失败：${saved.errors.join('；')}`);
  return { total: saved.doc[listField].length, added: add.map((s) => s.id), unchanged: false };
}

function main() {
  const api = createAnalysisApi({ projectDir: ROOT });
  const { paths } = api;

  const alarmRules = mergeKind({
    file: paths.ALARM_RULES_FILE,
    currentDoc: api.loadAlarmRulesDoc(),
    listField: 'rules',
    seeds: SEED_ALARM_RULES,
    defaults: DEFAULT_ALARM_DEFAULTS,
    save: api.saveAlarmRulesDoc,
    label: '告警规则',
  });
  const watches = mergeKind({
    file: paths.WATCHES_FILE,
    currentDoc: api.loadWatchesDoc(),
    listField: 'watches',
    seeds: SEED_WATCHES,
    defaults: DEFAULT_WATCH_DEFAULTS,
    save: api.saveWatchesDoc,
    label: '关注测点',
  });
  const hooks = mergeKind({
    file: paths.HOOKS_FILE,
    currentDoc: api.loadHooksDoc(),
    listField: 'hooks',
    seeds: SEED_HOOKS,
    defaults: null,
    save: api.saveHooksDoc,
    label: '事件钩子',
  });

  const summary = {
    ok: true,
    alarmRules,
    watches,
    hooks,
    files: [
      'data/analysis/alarm-rules.json',
      'data/analysis/watches.json',
      'data/analysis/hooks.json',
    ],
  };
  process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
}

try {
  main();
} catch (e) {
  fail(e && e.stack ? e.stack : String(e));
}
