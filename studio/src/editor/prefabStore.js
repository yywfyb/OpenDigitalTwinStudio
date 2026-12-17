// P4-M4：Prefab / 模板库（复制式，无实时联动）。
// - 3D：选中节点 + 子树 → data/prefabs/<id>.json（nodes + effects/events/animations/rules/overlays）
// - 2D：选中组件 → 组件模板（components 数组）
// - 实例化：节点/组件全部重新分配 id，并改写内部引用（parent、effects.node、events 目标与动画引用、
//   bindings.rules.target.node、ui.overlays.anchor、playAnimation、scriptId）
// 模板文件仅 Studio 使用，Runtime 永远加载实例化后的普通 scene.json。
import { reactive } from 'vue';
import { matchPattern } from '@viewer/src/runtime/util.js';
import { ensureV18 } from './defaults.js';
import {
  state,
  markUndoLabel,
  rebuildScene,
  validateNow,
  setMessage,
  captureViewportThumbnail,
} from './store.js';

export const prefabState = reactive({
  items: [],
  ready: false,
  loading: false,
  error: '',
});

const clone = (v) => JSON.parse(JSON.stringify(v));
const rand = () => Math.random().toString(36).slice(2, 5);

function timestamp() {
  return Date.now().toString(36).slice(-6);
}

function componentStem(type) {
  return String(type || 'comp').replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'comp';
}

function uniqueFrom(base, used) {
  let id = base;
  let i = 2;
  while (used.has(id)) {
    id = `${base}-${i}`;
    i += 1;
  }
  used.add(id);
  return id;
}

function uiThumb(title, count) {
  try {
    const c = document.createElement('canvas');
    c.width = 320;
    c.height = 180;
    const ctx = c.getContext('2d');
    const g = ctx.createLinearGradient(0, 0, 320, 180);
    g.addColorStop(0, '#0b1826');
    g.addColorStop(1, '#0b1220');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 320, 180);
    ctx.strokeStyle = '#1f3b57';
    ctx.strokeRect(10, 10, 300, 160);
    ctx.fillStyle = '#58d0ff';
    ctx.fillRect(110, 68, 100, 44);
    ctx.fillStyle = '#0b1826';
    ctx.font = 'bold 22px Consolas, monospace';
    ctx.fillText('2D', 143, 98);
    ctx.fillStyle = '#eaf6ff';
    ctx.font = '16px "Microsoft YaHei", sans-serif';
    ctx.fillText(String(title || '2D 组件模板').slice(0, 22), 24, 38);
    ctx.fillStyle = '#7d93aa';
    ctx.font = '12px "Microsoft YaHei", sans-serif';
    ctx.fillText(`${count} 个组件 · 拖入画布实例化`, 24, 158);
    return c.toDataURL('image/jpeg', 0.75);
  } catch {
    return '';
  }
}

export async function refreshPrefabs() {
  prefabState.loading = true;
  try {
    const res = await fetch('/api/prefabs');
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
    prefabState.items = data.prefabs || [];
    prefabState.error = '';
    prefabState.ready = true;
  } catch (e) {
    prefabState.error = e.message || String(e);
  } finally {
    prefabState.loading = false;
  }
  return prefabState.items;
}

export function prefabById(id) {
  return prefabState.items.find((p) => p.id === id) || null;
}

// ---- 收集选中节点子树 ----
function topLevelIds(scene, ids) {
  const byId = new Map((scene.nodes || []).map((n) => [n.id, n]));
  const set = new Set((ids || []).filter((id) => byId.has(id)));
  return [...set].filter((id) => {
    let p = byId.get(id)?.parent;
    while (p) {
      if (set.has(p)) return false;
      p = byId.get(p)?.parent;
    }
    return true;
  });
}

function subtreeIds(scene, roots) {
  const all = new Set(roots);
  let grew = true;
  while (grew) {
    grew = false;
    for (const n of scene.nodes || []) {
      if (n.parent && all.has(n.parent) && !all.has(n.id)) {
        all.add(n.id);
        grew = true;
      }
    }
  }
  return all;
}

function eventTargetsNode(evt, ids, entities) {
  const p = evt.trigger?.match?.nodePattern;
  if (!p || p === '*') return false;
  for (const id of ids) {
    if (matchPattern(p, id)) return true;
  }
  for (const entity of entities) {
    if (matchPattern(p, entity)) return true;
  }
  return false;
}

function collectNodeData(scene, selected) {
  const roots = topLevelIds(scene, selected);
  if (!roots.length) return null;
  const ids = subtreeIds(scene, roots);
  const entities = new Set((scene.nodes || []).filter((n) => ids.has(n.id) && n.entityRef).map((n) => n.entityRef));
  const nodes = (scene.nodes || [])
    .filter((n) => ids.has(n.id))
    .map((n) => {
      const def = clone(n);
      if (def.parent && !ids.has(def.parent)) delete def.parent;
      return def;
    });
  const under = (t) => {
    const text = String(t || '');
    for (const id of ids) {
      if (text === id || text.startsWith(id + '.')) return true;
    }
    return false;
  };
  const events = (scene.events || []).filter((evt) => eventTargetsNode(evt, ids, entities)).map(clone);
  const animations = (scene.animations || [])
    .filter((a) => (a.tracks || []).some((tr) => under(tr.node)))
    .map(clone);
  const rules = (scene.bindings?.rules || []).filter((r) => under(r.target?.node)).map(clone);
  const overlays = (scene.ui?.overlays || []).filter((o) => ids.has(o.anchor)).map(clone);
  const effects = (scene.effects || []).filter((fx) => under(fx.node)).map(clone);
  const scripts = {};
  for (const evt of events) {
    for (const action of evt.actions || []) {
      if (action.type !== 'script' || !action.scriptId) continue;
      if (scene.scripts?.[action.scriptId] !== undefined) scripts[action.scriptId] = scene.scripts[action.scriptId];
    }
  }
  return { nodes, effects, events, animations, rules, overlays, scripts };
}

function collectComponentData(scene, ids) {
  const set = new Set(ids || []);
  const components = (scene.ui?.components || []).filter((c) => set.has(c.id)).map(clone);
  return components.length ? { components } : null;
}

// ---- 另存为模板 ----
export async function saveSelectionAsPrefab(name, { thumbnail = '', description = '' } = {}) {
  const scene = state.scene;
  if (!scene) return null;
  const nodeIds = [...(state.selectedIds || [])];
  const compIds = [...(state.selectedComponentIds || [])];
  let kind = 'node';
  let data = null;
  if (nodeIds.length) {
    kind = 'node';
    data = collectNodeData(scene, nodeIds);
  }
  if (!data && compIds.length) {
    kind = 'ui';
    data = collectComponentData(scene, compIds);
  }
  if (!data) {
    setMessage('请先在场景树/视口中选中 3D 节点或 2D 组件', 'warning', 2600);
    return null;
  }
  const fallbackName = kind === 'ui'
    ? `组件模板 ${compIds[0] || ''}`
    : `节点模板 ${[...(data.nodes.map((n) => n.id))].slice(0, 2).join('+')}`;
  const title = String(name || '').trim() || fallbackName;
  let thumb = thumbnail;
  if (!thumb) {
    thumb = kind === 'node'
      ? (captureViewportThumbnail() || uiThumb(title, data.nodes.length))
      : uiThumb(title, data.components.length);
  }
  try {
    const res = await fetch('/api/prefabs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: title, kind, data, thumbnail: thumb, description }),
    });
    const out = await res.json();
    if (!res.ok || !out.ok) throw new Error(out.error || `HTTP ${res.status}`);
    await refreshPrefabs();
    setMessage(`已保存模板「${out.prefab?.name || title}」`, 'info', 2600);
    return out.prefab;
  } catch (e) {
    setMessage('保存模板失败：' + e.message, 'error', 5000);
    return null;
  }
}

export async function renamePrefabItem(id, name) {
  const next = String(name || '').trim();
  if (!id || !next) return false;
  try {
    const res = await fetch('/api/prefabs?id=' + encodeURIComponent(id), {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: next }),
    });
    const out = await res.json();
    if (!res.ok || !out.ok) throw new Error(out.error || `HTTP ${res.status}`);
    await refreshPrefabs();
    setMessage(`模板已重命名为「${next}」`, 'info', 2200);
    return true;
  } catch (e) {
    setMessage('重命名模板失败：' + e.message, 'error', 4000);
    return false;
  }
}

export async function deletePrefabItem(id) {
  if (!id) return false;
  try {
    const res = await fetch('/api/prefabs?id=' + encodeURIComponent(id), { method: 'DELETE' });
    const out = await res.json();
    if (!res.ok || !out.ok) throw new Error(out.error || `HTTP ${res.status}`);
    await refreshPrefabs();
    setMessage('模板已删除', 'info', 2200);
    return true;
  } catch (e) {
    setMessage('删除模板失败：' + e.message, 'error', 4000);
    return false;
  }
}

// ---- 实例化：引用改写 ----
function makeMapper(map) {
  const pairs = [...map.entries()].sort((a, b) => b[0].length - a[0].length);
  return (text) => {
    const s = String(text || '');
    if (!s) return text;
    for (const [oldId, newId] of pairs) {
      if (s === oldId) return newId;
      if (s.startsWith(oldId + '.')) return newId + s.slice(oldId.length);
    }
    return text;
  };
}

function remapPattern(pattern, mapRef) {
  if (!pattern || pattern === '*') return pattern;
  if (pattern.includes('*')) return pattern;
  return mapRef(pattern);
}

function uniqueAnimId(scene, used) {
  let i = 1;
  while (used.has(`anim-${String(i).padStart(2, '0')}`) || (scene.animations || []).some((a) => a.id === `anim-${String(i).padStart(2, '0')}`)) i += 1;
  const id = `anim-${String(i).padStart(2, '0')}`;
  used.add(id);
  return id;
}

function uniqueFxId(used) {
  let id = `fx-${timestamp()}-${rand()}`;
  while (used.has(id)) id = `fx-${timestamp()}-${rand()}`;
  used.add(id);
  return id;
}

function instantiateNode(record, opts = {}) {
  const scene = state.scene;
  const data = record.data || {};
  const defs = (data.nodes || []).filter((n) => n && n.id && n.kind);
  if (!defs.length) throw new Error('模板没有有效节点');
  const nodeIds = new Set((scene.nodes || []).map((n) => n.id));
  let seq = 1;
  while ((scene.nodes || []).some((n) => String(n.id).endsWith(`-p${seq}`))) seq += 1;
  const map = new Map();
  const newDefs = [];
  for (const def of defs) {
    const copy = clone(def);
    const nextId = uniqueFrom(`${def.id}-p${seq}`, nodeIds);
    map.set(def.id, nextId);
    copy.id = nextId;
    copy.name = `${def.name || def.id}（模板）`;
    delete copy.parent;
    newDefs.push(copy);
  }
  for (let i = 0; i < defs.length; i += 1) {
    const parent = defs[i].parent;
    if (parent && map.has(parent)) newDefs[i].parent = map.get(parent);
  }
  const mapRef = makeMapper(map);
  const pos = Array.isArray(opts.position) ? opts.position : null;
  const rootDefs = newDefs.filter((n) => !n.parent);
  if (rootDefs.length) {
    const base = rootDefs[0].transform?.position || [0, 0, 0];
    // 拖放点通常在地面/台面上：X/Z 对齐落点，Y 保留模板原始离地高度
    const delta = pos
      ? [pos[0] - base[0], pos[1], pos[2] - base[2]]
      : [3, 0, 0];
    for (const def of rootDefs) {
      const cur = def.transform?.position || [0, 0, 0];
      def.transform = {
        ...(def.transform || {}),
        position: [cur[0] + delta[0], cur[1] + delta[1], cur[2] + delta[2]],
      };
    }
  }

  const usedFx = new Set((scene.effects || []).map((f) => f.id));
  const usedAnim = new Set((scene.animations || []).map((a) => a.id));
  const animMap = new Map();
  const animations = (data.animations || []).map((anim) => {
    const copy = clone(anim);
    const nextId = uniqueAnimId(scene, usedAnim);
    animMap.set(anim.id, nextId);
    copy.id = nextId;
    copy.tracks = (copy.tracks || []).map((tr) => ({
      ...tr,
      node: tr.node ? mapRef(tr.node) : tr.node,
    }));
    return copy;
  });

  const usedRule = new Set((scene.bindings?.rules || []).map((r) => r.id));
  const rules = (data.rules || []).map((rule) => {
    const copy = clone(rule);
    copy.id = uniqueFrom(`${rule.id}-p${seq}`, usedRule);
    if (copy.target?.node) copy.target.node = mapRef(copy.target.node);
    return copy;
  });

  const usedOverlay = new Set((scene.ui?.overlays || []).map((o) => o.id));
  const overlays = (data.overlays || []).map((ov) => {
    const copy = clone(ov);
    copy.id = uniqueFrom(`${ov.id}-p${seq}`, usedOverlay);
    if (copy.anchor) copy.anchor = mapRef(copy.anchor);
    return copy;
  });

  const usedEvent = new Set((scene.events || []).map((e) => e.id));
  const scriptMap = new Map();
  if (data.scripts && Object.keys(data.scripts).length) {
    scene.scripts = scene.scripts || {};
    for (const [sid, code] of Object.entries(data.scripts)) {
      if (scene.scripts[sid] === undefined) {
        scene.scripts[sid] = code;
      } else if (scene.scripts[sid] !== code) {
        let next = `${sid}-p${seq}`;
        let i = 2;
        while (scene.scripts[next] !== undefined && scene.scripts[next] !== code) {
          next = `${sid}-p${seq}-${i}`;
          i += 1;
        }
        if (scene.scripts[next] === undefined) scene.scripts[next] = code;
        scriptMap.set(sid, next);
      }
    }
  }
  const events = (data.events || []).map((evt) => {
    const copy = clone(evt);
    copy.id = uniqueFrom(`${evt.id}-p${seq}`, usedEvent);
    if (copy.trigger?.match?.nodePattern) {
      copy.trigger.match.nodePattern = remapPattern(copy.trigger.match.nodePattern, mapRef);
    }
    copy.actions = (copy.actions || []).map((action) => {
      const a = { ...action };
      if (a.node) a.node = a.node === '$selection' || a.node === '$binding' ? a.node : mapRef(a.node);
      if (a.type === 'playAnimation' && a.animation && animMap.has(a.animation)) a.animation = animMap.get(a.animation);
      if (a.type === 'script' && a.scriptId && scriptMap.has(a.scriptId)) a.scriptId = scriptMap.get(a.scriptId);
      return a;
    });
    return copy;
  });

  // 结构写入（单次 markUndo，防抖生成一条历史）
  markUndoLabel(`实例化模板 ${record.name || record.id}`);
  scene.nodes.push(...newDefs);
  scene.effects = scene.effects || [];
  for (const fx of data.effects || []) {
    const copy = clone(fx);
    copy.id = uniqueFxId(usedFx);
    if (copy.node) copy.node = mapRef(copy.node);
    scene.effects.push(copy);
  }
  if (events.length) scene.events = [...(scene.events || []), ...events];
  if (animations.length) scene.animations = [...(scene.animations || []), ...animations];
  scene.bindings = scene.bindings || { rules: [] };
  scene.bindings.rules = scene.bindings.rules || [];
  scene.bindings.rules.push(...rules);
  if (overlays.length) {
    scene.ui = scene.ui || {};
    scene.ui.overlays = [...(scene.ui.overlays || []), ...overlays];
  }
  if (newDefs.some((n) => n.componentState)) ensureV18(scene);

  const newRoots = newDefs.filter((n) => !n.parent).map((n) => n.id);
  state.selectedIds = newRoots;
  state.selectedId = newRoots.length ? newRoots[newRoots.length - 1] : null;
  state.selectedComponentIds = [];
  state.tab = 'node';
  rebuildScene();
  validateNow();
  setMessage(`已实例化「${record.name || record.id}」：${newDefs.length} 个节点${events.length ? ` · ${events.length} 事件` : ''}${rules.length ? ` · ${rules.length} 绑定` : ''}`, 'info', 3000);
  return { ids: newDefs.map((n) => n.id), roots: newRoots };
}

function instantiateUi(record, opts = {}) {
  const scene = state.scene;
  const comps = (record.data?.components || []).filter((c) => c && c.id && c.type);
  if (!comps.length) throw new Error('模板没有有效组件');
  const used = new Set((scene.ui?.components || []).map((c) => c.id));
  const canvas = scene.ui?.canvas || { width: 1920, height: 1080 };
  const anchor = comps[0];
  const drop = opts.canvasPos || { x: (canvas.width || 1920) / 2, y: (canvas.height || 1080) / 2 };
  const dx = drop.x - (anchor.x || 0);
  const dy = drop.y - (anchor.y || 0);
  const created = [];
  markUndoLabel(`实例化模板 ${record.name || record.id}`);
  scene.ui = scene.ui || {};
  scene.ui.components = scene.ui.components || [];
  for (const comp of comps) {
    const copy = clone(comp);
    copy.id = uniqueFrom(`${componentStem(comp.type)}-${timestamp()}`, used);
    copy.name = `${comp.name || comp.id}（模板）`;
    copy.x = Math.round((comp.x || 0) + dx);
    copy.y = Math.round((comp.y || 0) + dy);
    created.push(copy);
  }
  scene.ui.components.push(...created);
  state.selectedComponentIds = created.map((c) => c.id);
  state.selectedId = null;
  state.selectedIds = [];
  state.tab = 'component';
  validateNow();
  setMessage(`已实例化 2D 模板「${record.name || record.id}」：${created.length} 个组件`, 'info', 2800);
  return { ids: created.map((c) => c.id) };
}

export async function instantiatePrefab(id, opts = {}) {
  if (!state.scene || !id) return null;
  try {
    const res = await fetch('/api/prefabs?id=' + encodeURIComponent(id));
    const out = await res.json();
    if (!res.ok || !out.ok) throw new Error(out.error || `HTTP ${res.status}`);
    const record = out.prefab;
    const result = record.kind === 'ui'
      ? instantiateUi(record, opts)
      : instantiateNode(record, opts);
    return { ...result, kind: record.kind, name: record.name };
  } catch (e) {
    setMessage('实例化模板失败：' + e.message, 'error', 5000);
    return null;
  }
}

// 拖拽 mime 常量（与 PrefabLibrary / 画布处理保持一致）
export const PREFAB_MIME = 'application/x-dt-prefab';
