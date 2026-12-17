// P4-M4：从 factory.scene.json 生成内置 Prefab 模板（泵组 / 储罐组）+ manifest。
// 运行：node tools/gen-builtin-prefabs.mjs
// 说明：内置模板只读（manifest.builtin=true），Runtime 不直接加载，Studio 实例化为普通节点。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCENE = path.join(ROOT, 'viewer', 'public', 'scenes', 'factory.scene.json');
const DIR = path.join(ROOT, 'data', 'prefabs');
const MANIFEST = path.join(DIR, 'manifest.json');
const NOW = new Date().toISOString();

const scene = JSON.parse(fs.readFileSync(SCENE, 'utf8'));
const node = (id) => {
  const def = (scene.nodes || []).find((n) => n.id === id);
  if (!def) throw new Error('节点不存在: ' + id);
  return JSON.parse(JSON.stringify(def));
};

function bundle({ id, name, description, nodes, ruleIds, overlayIds }) {
  const ids = new Set(nodes);
  const rules = (scene.bindings?.rules || []).filter((r) => ruleIds.includes(r.id) && !ids.size || ruleIds.includes(r.id));
  const overlays = (scene.ui?.overlays || []).filter((o) => overlayIds.includes(o.id));
  return {
    schema: 'dt-prefab@1',
    id,
    name,
    kind: 'node',
    builtin: true,
    description,
    createdAt: NOW,
    updatedAt: NOW,
    data: {
      nodes: nodes.map(node),
      effects: [],
      events: [],
      animations: [],
      rules: JSON.parse(JSON.stringify(rules)),
      overlays: JSON.parse(JSON.stringify(overlays)),
      scripts: {},
    },
  };
}

const pump = bundle({
  id: 'pf-builtin-pump',
  name: '循环泵组（内置）',
  description: '泵体 + 转速绑定 + 3D 标签；实例化为普通节点，无实时联动',
  nodes: ['pump01'],
  ruleIds: ['pump01-rpm-spin'],
  overlayIds: ['pump01-label'],
});
const tank = bundle({
  id: 'pf-builtin-tank',
  name: '储罐组（内置）',
  description: '储罐 + 液位绑定 + 3D 标签；实例化为普通节点，可继续编辑',
  nodes: ['tank01'],
  ruleIds: ['tank01-level'],
  overlayIds: ['tank01-label'],
});

const PUMP_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180">
  <rect width="320" height="180" fill="#0a1420"/>
  <rect x="10" y="10" width="300" height="160" rx="10" fill="none" stroke="#1f3b57"/>
  <circle cx="150" cy="92" r="36" fill="none" stroke="#58d0ff" stroke-width="4"/>
  <circle cx="150" cy="92" r="12" fill="#1d4b66" stroke="#9fe3ff" stroke-width="2"/>
  <path d="M150 92 L208 92 L216 70 L228 114 L240 92 L262 92" fill="none" stroke="#3b82a8" stroke-width="4"/>
  <path d="M86 128 L150 128" stroke="#2b6f97" stroke-width="6"/>
  <text x="24" y="38" fill="#eaf6ff" font-family="Microsoft YaHei, sans-serif" font-size="16">循环泵组</text>
  <text x="24" y="158" fill="#7d93aa" font-family="Microsoft YaHei, sans-serif" font-size="12">3D 节点模板 · 1 节点 · 1 绑定 · 1 标签</text>
</svg>
`;

const TANK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180">
  <rect width="320" height="180" fill="#0a1420"/>
  <rect x="10" y="10" width="300" height="160" rx="10" fill="none" stroke="#1f3b57"/>
  <path d="M112 46 L112 132 Q112 146 126 146 L206 146 Q220 146 220 132 L220 46" fill="none" stroke="#58d0ff" stroke-width="4"/>
  <path d="M120 104 L212 104 L212 132 Q212 138 206 138 L126 138 Q120 138 120 132 Z" fill="#1d6f8f" opacity="0.7"/>
  <path d="M142 46 L142 30 L190 30 L190 46" fill="none" stroke="#3b82a8" stroke-width="3"/>
  <text x="24" y="38" fill="#eaf6ff" font-family="Microsoft YaHei, sans-serif" font-size="16">储罐组</text>
  <text x="24" y="158" fill="#7d93aa" font-family="Microsoft YaHei, sans-serif" font-size="12">3D 节点模板 · 1 节点 · 1 绑定 · 1 标签</text>
</svg>
`;

fs.mkdirSync(DIR, { recursive: true });
fs.writeFileSync(path.join(DIR, `${pump.id}.json`), JSON.stringify(pump, null, 2) + '\n', 'utf8');
fs.writeFileSync(path.join(DIR, `${tank.id}.json`), JSON.stringify(tank, null, 2) + '\n', 'utf8');
fs.writeFileSync(path.join(DIR, `${pump.id}.svg`), PUMP_SVG, 'utf8');
fs.writeFileSync(path.join(DIR, `${tank.id}.svg`), TANK_SVG, 'utf8');

let others = [];
try {
  const old = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  others = (old.prefabs || []).filter((p) => p && !p.builtin);
} catch { /* 首次生成 */ }
const builtins = [
  {
    id: pump.id, name: pump.name, kind: 'node', builtin: true,
    file: `${pump.id}.json`, thumb: `${pump.id}.svg`,
    description: pump.description,
    counts: { nodes: 1, effects: 0, events: 0, animations: 0, rules: 1, overlays: 1 },
    createdAt: NOW, updatedAt: NOW,
  },
  {
    id: tank.id, name: tank.name, kind: 'node', builtin: true,
    file: `${tank.id}.json`, thumb: `${tank.id}.svg`,
    description: tank.description,
    counts: { nodes: 1, effects: 0, events: 0, animations: 0, rules: 1, overlays: 1 },
    createdAt: NOW, updatedAt: NOW,
  },
];
fs.writeFileSync(MANIFEST, JSON.stringify({ version: 1, prefabs: [...builtins, ...others] }, null, 2) + '\n', 'utf8');
console.log('builtin prefabs written:', path.join(DIR, 'manifest.json'));
