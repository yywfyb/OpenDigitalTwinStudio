// schema v1.8：节点组件启用状态（Inspector 组件列表）门控。
// 约定：仅显式 { enabled:false } 视为禁用；字段缺省 / 旧场景一律视为启用。
// target 既可能是节点 id，也可能是子网格名（如 motor01.shaft），按最长节点前缀解析。
export function componentEnabled(node, comp) {
  const st = node && node.componentState && node.componentState[comp];
  return !(st && st.enabled === false);
}

export function findNodeByTarget(sceneJson, target) {
  const text = String(target || '').trim();
  if (!text) return null;
  const nodes = (sceneJson && sceneJson.nodes) || [];
  let best = null;
  for (const n of nodes) {
    if (text === n.id) {
      if (!best || n.id.length > best.id.length) best = n;
    } else if (text.startsWith(n.id + '.') && (!best || n.id.length > best.id.length)) {
      best = n;
    }
  }
  return best;
}

// 目标无对应节点（世界坐标 / 外部网格）时不门控，保持旧行为
export function targetComponentEnabled(sceneJson, target, comp) {
  const node = findNodeByTarget(sceneJson, target);
  return !node || componentEnabled(node, comp);
}

export function nodeComponentEnabled(sceneJson, nodeId, comp) {
  const node = ((sceneJson && sceneJson.nodes) || []).find((n) => n.id === nodeId);
  return !node || componentEnabled(node, comp);
}

// 实体可能映射多个节点：只要仍有启用该组件的节点，事件/绑定照常生效
export function entityComponentEnabled(sceneJson, entity, comp) {
  const lower = String(entity || '').toLowerCase();
  if (!lower) return true;
  const nodes = ((sceneJson && sceneJson.nodes) || [])
    .filter((n) => n.entityRef && String(n.entityRef).toLowerCase() === lower);
  if (!nodes.length) return true;
  return nodes.some((n) => componentEnabled(n, comp));
}
