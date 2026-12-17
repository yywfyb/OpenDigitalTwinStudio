// 材质库预设（Studio 低代码面板使用；Runtime 只读取 scene.materials，不依赖本文件）。
// 12 个工业场景常用预设：11 个 PBR + 1 个 Standard 对照。
export const MATERIAL_PRESETS = [
  {
    key: 'brushed-steel', name: '拉丝钢', type: 'pbr',
    params: { baseColor: '#8b949e', metallic: 0.95, roughness: 0.36, emissiveColor: '#000000', alpha: 1 },
  },
  {
    key: 'polished-steel', name: '抛光钢', type: 'pbr',
    params: { baseColor: '#d8dee9', metallic: 1, roughness: 0.12, emissiveColor: '#000000', alpha: 1 },
  },
  {
    key: 'painted-steel', name: '喷涂钢', type: 'pbr',
    params: { baseColor: '#2f6f8f', metallic: 0.42, roughness: 0.52, emissiveColor: '#000000', alpha: 1 },
  },
  {
    key: 'copper', name: '紫铜', type: 'pbr',
    params: { baseColor: '#b87333', metallic: 1, roughness: 0.28, emissiveColor: '#000000', alpha: 1 },
  },
  {
    key: 'aluminum', name: '铝材', type: 'pbr',
    params: { baseColor: '#b8c0c8', metallic: 0.9, roughness: 0.45, emissiveColor: '#000000', alpha: 1 },
  },
  {
    key: 'industrial-plastic', name: '工业塑料', type: 'pbr',
    params: { baseColor: '#3a4a5c', metallic: 0, roughness: 0.55, emissiveColor: '#000000', alpha: 1 },
  },
  {
    key: 'rubber', name: '橡胶', type: 'pbr',
    params: { baseColor: '#1b1e24', metallic: 0, roughness: 0.95, emissiveColor: '#000000', alpha: 1 },
  },
  {
    key: 'glass', name: '玻璃', type: 'pbr',
    params: { baseColor: '#a8d8ff', metallic: 0, roughness: 0.08, emissiveColor: '#000000', alpha: 0.28 },
  },
  {
    key: 'concrete', name: '混凝土', type: 'pbr',
    params: { baseColor: '#7a7d80', metallic: 0, roughness: 0.9, emissiveColor: '#000000', alpha: 1 },
  },
  {
    key: 'wood', name: '木材', type: 'pbr',
    params: { baseColor: '#8a5a33', metallic: 0, roughness: 0.7, emissiveColor: '#000000', alpha: 1 },
  },
  {
    key: 'emissive-cyan', name: '发光青', type: 'pbr',
    params: { baseColor: '#0a2a33', metallic: 0.2, roughness: 0.4, emissiveColor: '#22d3ee', emissiveIntensity: 2.2, alpha: 1 },
  },
  {
    key: 'warning-orange', name: '警示橙（Standard）', type: 'standard',
    params: { baseColor: '#ff8a3d', specularColor: '#5c6675', metallic: 0.3, roughness: 0.35, emissiveColor: '#ff5a1f', emissiveIntensity: 0.3, alpha: 1 },
  },
];

export function findPreset(key) {
  return MATERIAL_PRESETS.find((p) => p.key === key) || null;
}

export function materialIdFromPreset(scene, key) {
  const used = new Set((scene?.materials || []).map((m) => m.id));
  const stem = String(key || 'mat').replace(/[^A-Za-z0-9_-]+/g, '-');
  let i = 1;
  let id = `mat-${stem}`;
  while (used.has(id)) {
    i += 1;
    id = `mat-${stem}-${i}`;
  }
  return id;
}

export function materialFromPreset(scene, key, { name, id } = {}) {
  const preset = findPreset(key);
  if (!preset) return null;
  const matId = id || materialIdFromPreset(scene, key);
  return {
    id: matId,
    name: name || preset.name,
    type: preset.type,
    params: { ...preset.params },
    textures: {},
  };
}

export function cloneMaterialDef(scene, def, name) {
  const used = new Set((scene?.materials || []).map((m) => m.id));
  let base = `${def.id}-copy`;
  let id = base;
  let i = 2;
  while (used.has(id)) {
    id = `${base}-${i}`;
    i += 1;
  }
  return {
    ...JSON.parse(JSON.stringify(def)),
    id,
    name: name || `${def.name || def.id} 副本`,
  };
}
