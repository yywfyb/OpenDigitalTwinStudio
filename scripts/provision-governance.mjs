// M3 数据治理 provision（幂等，可重复执行）
// 1) 在 TB 创建/复用演示设备 Gov-Demo-01（type=governance-demo），令牌写入 logs/.gov-demo-device.json（logs/ 已被 .gitignore 忽略）
// 2) 种子规则合并进 data/governance/rules.json（已存在的同 id 规则保留不覆盖；变更自动记录版本快照）
// 3) 种子资产映射写入 data/governance/registry.json，并在 TB 创建/复用 Asset（name=code, type=equipment）+ Contains 关系
// 用法：node scripts/provision-governance.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGovernanceApi, SEED_RULES, SEED_REGISTRY } from '../studio/server/governance.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEMO_DEVICE = { name: 'Gov-Demo-01', type: 'governance-demo', label: '数据治理演示传感器' };
const TOKEN_FILE = path.join(ROOT, 'logs', '.gov-demo-device.json');

function fail(msg) {
  process.stderr.write(`[provision-governance] ${msg}\n`);
  process.exit(1);
}

async function ensureDemoDevice(tb) {
  const devices = await tb.listDevices();
  let dev = devices.find((d) => d.name === DEMO_DEVICE.name) || null;
  let created = false;
  if (!dev) {
    dev = await tb.createDevice(DEMO_DEVICE);
    created = true;
  }
  const cred = await tb.getDeviceCredentials(dev.id);
  if (cred.credentialsType !== 'ACCESS_TOKEN' || !cred.credentialsId) {
    throw new Error(`演示设备 ${DEMO_DEVICE.name} 凭据不是 ACCESS_TOKEN（${cred.credentialsType}）`);
  }
  const info = { name: dev.name, id: dev.id, token: cred.credentialsId, credentialsType: cred.credentialsType, updatedAt: new Date().toISOString() };
  fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true });
  fs.writeFileSync(TOKEN_FILE, JSON.stringify(info, null, 2) + '\n', 'utf8');
  return { device: info, created };
}

async function main() {
  const api = createGovernanceApi({ projectDir: ROOT });
  const tb = api.tb;
  await tb.login();

  // 1) 演示设备
  const demo = await ensureDemoDevice(tb);

  // 2) 种子规则（按 id 合并，已存在的不覆盖）
  const current = api.loadRulesDoc();
  const existingRules = Array.isArray(current.rules) ? current.rules : [];
  const have = new Set(existingRules.map((r) => r && r.id));
  const addRules = SEED_RULES.filter((r) => !have.has(r.id));
  let rulesInfo;
  if (addRules.length || !fs.existsSync(api.paths.RULES_FILE)) {
    const doc = {
      schemaVersion: 1,
      defaults: current.defaults || undefined,
      rules: [...existingRules, ...addRules],
    };
    const saved = api.saveRulesDoc(doc, { actor: 'provision', summary: `种子规则合并：新增 ${addRules.length} 条，共 ${have.size + addRules.length} 条` });
    if (!saved.ok) throw new Error('规则校验失败：' + saved.errors.join('；'));
    rulesInfo = { total: saved.doc.rules.length, added: addRules.map((r) => r.id), version: saved.version || null };
  } else {
    rulesInfo = { total: existingRules.length, added: [], version: null, unchanged: true };
  }

  // 3) 种子注册表（upsert，TB 资产 + Contains 关系）
  const assetsInfo = [];
  for (const seed of SEED_REGISTRY) {
    const r = await api.upsertRegistryAsset(seed, { actor: 'provision' });
    if (!r.ok) throw new Error(`资产映射 ${seed.code} 失败：${r.error}`);
    assetsInfo.push({ code: seed.code, id: r.asset.id, assetId: r.tb.assetId, assetCreated: r.tb.assetCreated, relationCreated: r.tb.relationCreated, unchanged: !!r.unchanged });
  }

  const summary = {
    ok: true,
    demoDevice: { name: demo.device.name, id: demo.device.id, created: demo.created, tokenFile: 'logs/.gov-demo-device.json' },
    rules: rulesInfo,
    registry: assetsInfo,
    files: ['data/governance/rules.json', 'data/governance/registry.json'],
  };
  process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
}

main().catch((e) => fail(e && e.stack ? e.stack : String(e)));
