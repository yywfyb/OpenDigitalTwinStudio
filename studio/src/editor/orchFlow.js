// P3-M2：LogicFlow 可视化编排画布 —— 纯函数图模型（不依赖 DOM / LogicFlow，可在组件与测试中复用）。
// 把 v1.9 的 orchestrations[] 展开为「触发 → 动作」有向图：
//   - 顶层 actions 顺序串联：trigger → action0 → action1 → …；
//   - if 节点分出 then / else 两条边（空分支以带标签的直连边落到下一动作），
//     分支最后一个节点的出口汇合到父列表的下一动作；
//   - sequence 节点以 sequence 边进入子列表，子列表执行完再汇合到父列表的下一动作。
// 坐标：优先 orchestrations[].layout[key]（画布拖动后持久化到场景 JSON），否则分层自动布局。
// 结构编辑（增删动作、改条件）仍由右侧动作树 / 代码模式完成，画布只负责展示、选中联动与坐标布局。
import { ORCH_ACTION_LABELS, ORCH_TRIGGER_LABELS } from './defaults.js';

export const ORCH_FLOW = {
  nodeW: 190,
  nodeH: 56,
  colGap: 46,
  rowGap: 14,
  orchGap: 34,
  marginX: 26,
  marginY: 22,
  maxDetail: 32,
};

const WHEN_SYMBOL = { gt: '>', gte: '≥', lt: '<', lte: '≤', eq: '==', neq: '!=' };

/** 画布节点 id：`<编排 id>::<编排内节点 key>`（key 形如 trigger / 0 / 0.then.1 / 0.seq.0） */
export function orchNodeId(orchId, key) {
  return `${orchId}::${key}`;
}

function shorten(text, max = ORCH_FLOW.maxDetail) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** 触发器摘要（节点副标题） */
export function triggerSummary(trigger) {
  const t = trigger || {};
  const m = t.match || {};
  switch (t.type) {
    case 'load':
      return '场景加载时';
    case 'click':
    case 'hover':
      return `节点 ${m.nodePattern || '*'}${m.component ? ` · 组件 ${m.component}` : ''}`;
    case 'selection':
      return t.mode === 'cleared' ? '清除选中时' : t.mode === 'any' ? '选中任意变化' : '产生选中时';
    case 'telemetry': {
      const key = m.key || '*';
      let cond;
      if (t.when === 'falsy') cond = '为假';
      else if (!t.when || t.when === 'truthy') cond = '为真';
      else cond = `${WHEN_SYMBOL[t.when] || t.when} ${t.value ?? ''}`.trim();
      return `${m.entityPattern || '*'} · ${key} ${cond} (${t.edge || 'rising'})`;
    }
    case 'variable':
      return `variables.${t.name || '?'} (${t.edge || 'change'})`;
    case 'interval':
      return `每 ${t.ms ?? '?'} ms`;
    case 'custom':
      return `事件 ${t.name || '?'}`;
    default:
      return '';
  }
}

function valueText(v) {
  if (v === undefined || v === null) return '';
  if (typeof v === 'object') {
    try { return JSON.stringify(v); } catch (_) { return ''; }
  }
  return String(v);
}

/** 动作摘要（节点副标题） */
export function actionSummary(action) {
  if (!action || typeof action !== 'object') return '';
  switch (action.type) {
    case 'toast':
      return action.message || '（无文案）';
    case 'jump':
      return action.url || '';
    case 'select':
    case 'selectNode':
    case 'highlight':
    case 'highlightNode':
    case 'flyTo':
    case 'setNodeVisible':
    case 'setNodeProperty':
      return `目标 ${action.node || action.entity || '—'}`;
    case 'playAnimation':
      return action.animation || '—';
    case 'effect':
      return `${action.effect || '—'}${action.param ? ` · ${action.param}` : ''}`;
    case 'script':
      return action.scriptId ? `引用脚本 ${action.scriptId}` : '内联脚本';
    case 'setVariable': {
      const right = action.valueExpr ? action.valueExpr : valueText(action.value);
      return `${action.variable || '?'} = ${right || '—'}`;
    }
    case 'setComponentProp': {
      const right = action.valueExpr ? action.valueExpr : valueText(action.value);
      return `${action.component || '?'}.${action.path || '?'} = ${right || '—'}`;
    }
    case 'deviceRpc':
      return `${action.device || '?'}.${action.method || '?'}()`;
    case 'emitEvent':
      return `事件 ${action.event || '?'}`;
    case 'delay':
      return `延时 ${action.ms ?? '?'} ms`;
    case 'clearSelection':
      return '清除全部选中';
    default:
      return '';
  }
}

/**
 * 把 orchestrations[] 展开为语义图（与坐标无关）。
 * @returns {{nodes: Array, edges: Array}}
 *   node: { id, orchId, orchKey, order, kind: 'trigger'|'action'|'if'|'seq', actionType?, title, detail, disabled }
 *   edge: { id, orchId, source, target, label }
 */
export function buildOrchGraph(orchestrations) {
  const nodes = [];
  const edges = [];
  const edgeKeys = new Set();
  const addEdge = (orchId, source, target, label = '') => {
    if (!source || !target || source === target) return;
    const id = `${source}=>${target}`;
    if (edgeKeys.has(id)) return;
    edgeKeys.add(id);
    edges.push({ id, orchId, source, target, label });
  };

  (orchestrations || []).forEach((orch, order) => {
    if (!orch || !orch.id) return;
    const oid = orch.id;
    const disabled = orch.enabled === false;
    const triggerId = orchNodeId(oid, 'trigger');
    const trigType = orch.trigger?.type || 'click';
    nodes.push({
      id: triggerId,
      orchId: oid,
      orchKey: 'trigger',
      order,
      kind: 'trigger',
      actionType: '',
      title: `触发 ${ORCH_TRIGGER_LABELS[trigType] || trigType}`,
      detail: shorten(orch.condition ? `${triggerSummary(orch.trigger)} · 当 ${orch.condition}` : triggerSummary(orch.trigger)),
      disabled,
    });

    // 返回该列表的出口链接 [{ source, label }]；inLinks 为进入列表首节点的上游边 [{ source, label }]
    const buildList = (list, prefix, inLinks) => {
      let carry = (inLinks || []).slice();
      let exitLinks = [];
      (list || []).forEach((action, i) => {
        if (!action || typeof action !== 'object') return;
        const key = `${prefix}${i}`;
        const id = orchNodeId(oid, key);
        const isIf = action.type === 'if';
        const isSeq = action.type === 'sequence';
        const kind = isIf ? 'if' : isSeq ? 'seq' : 'action';
        nodes.push({
          id,
          orchId: oid,
          orchKey: key,
          order,
          kind,
          actionType: action.type || '',
          title: ORCH_ACTION_LABELS[action.type] || action.type || '动作',
          detail: shorten(isIf ? action.condition || '（未填条件）' : actionSummary(action)),
          disabled,
        });
        for (const link of carry) addEdge(oid, link.source, id, link.label || '');
        if (isIf) {
          const thenList = Array.isArray(action.then) ? action.then : [];
          const elseList = Array.isArray(action.else) ? action.else : [];
          const out = [];
          if (thenList.length) out.push(...buildList(thenList, `${key}.then.`, [{ source: id, label: 'then' }]));
          else out.push({ source: id, label: 'then' });
          if (elseList.length) out.push(...buildList(elseList, `${key}.else.`, [{ source: id, label: 'else' }]));
          else out.push({ source: id, label: 'else' });
          exitLinks = out;
        } else if (isSeq) {
          const sub = Array.isArray(action.actions) ? action.actions : [];
          const out = sub.length ? buildList(sub, `${key}.seq.`, [{ source: id, label: 'sequence' }]) : [];
          exitLinks = out.length ? out : [{ source: id, label: '' }];
        } else {
          exitLinks = [{ source: id, label: '' }];
        }
        // 顺序流入下一动作的连线不带分支标签
        carry = exitLinks.map((l) => ({ source: l.source }));
      });
      return exitLinks;
    };

    buildList(orch.actions || [], '', [{ source: triggerId, label: '' }]);
  });

  return { nodes, edges };
}

/**
 * 分层自动布局：深度 = 从触发器出发的最长路径列号；同列按创建顺序取前驱行最大值，冲突顺延；
 * 每个编排占一个纵向区块。
 * @returns {Object<string, {x:number, y:number}>} nodeId → 节点中心坐标
 */
export function autoLayoutOrch(graph) {
  const { nodes, edges } = graph;
  const depth = new Map();
  for (const n of nodes) if (n.kind === 'trigger') depth.set(n.id, 0);
  for (let round = 0; round < nodes.length; round += 1) {
    let changed = false;
    for (const e of edges) {
      const ds = depth.get(e.source);
      if (ds === undefined) continue;
      const cur = depth.get(e.target);
      if (cur === undefined || cur < ds + 1) {
        depth.set(e.target, ds + 1);
        changed = true;
      }
    }
    if (!changed) break;
  }

  const incoming = new Map(nodes.map((n) => [n.id, []]));
  for (const e of edges) incoming.get(e.target)?.push(e.source);

  const positions = {};
  const rows = new Map();
  const orchIds = [];
  for (const n of nodes) if (!orchIds.includes(n.orchId)) orchIds.push(n.orchId);

  const stepX = ORCH_FLOW.nodeW + ORCH_FLOW.colGap;
  const stepY = ORCH_FLOW.nodeH + ORCH_FLOW.rowGap;
  let cursorY = ORCH_FLOW.marginY;

  for (const oid of orchIds) {
    const list = nodes.filter((n) => n.orchId === oid);
    const cols = new Map();
    let maxRow = 0;
    for (const n of list) {
      const d = depth.get(n.id) ?? 0;
      let row = 0;
      for (const src of incoming.get(n.id) || []) {
        if (rows.has(src)) row = Math.max(row, rows.get(src));
      }
      if (!cols.has(d)) cols.set(d, new Set());
      const colSet = cols.get(d);
      while (colSet.has(row)) row += 1;
      colSet.add(row);
      rows.set(n.id, row);
      maxRow = Math.max(maxRow, row);
      positions[n.id] = {
        x: Math.round(ORCH_FLOW.marginX + ORCH_FLOW.nodeW / 2 + d * stepX),
        y: Math.round(cursorY + ORCH_FLOW.nodeH / 2 + row * stepY),
      };
    }
    cursorY += (maxRow + 1) * stepY + ORCH_FLOW.orchGap;
  }
  return positions;
}

/** 有效持久化坐标：{x,y} 均为有限数 */
export function validFlowPosition(pos) {
  return !!(pos && typeof pos === 'object' && Number.isFinite(pos.x) && Number.isFinite(pos.y));
}

/**
 * 生成 LogicFlow 可 render() 的图数据（坐标优先取 orchestrations[].layout[key]，否则自动布局）。
 * @returns {{ nodes: Array, edges: Array, stats: { nodes: number, edges: number, orchestrations: number } }}
 */
export function buildOrchFlowData(orchestrations) {
  const graph = buildOrchGraph(orchestrations);
  const auto = autoLayoutOrch(graph);
  const layoutByOrch = new Map();
  for (const o of orchestrations || []) {
    if (o && o.id) layoutByOrch.set(o.id, o.layout && typeof o.layout === 'object' ? o.layout : {});
  }

  const nodes = graph.nodes.map((n) => {
    const saved = layoutByOrch.get(n.orchId)?.[n.orchKey];
    const pos = validFlowPosition(saved)
      ? { x: Math.round(saved.x), y: Math.round(saved.y) }
      : (auto[n.id] || { x: 0, y: 0 });
    return {
      id: n.id,
      type: 'orch-node',
      x: pos.x,
      y: pos.y,
      properties: {
        width: ORCH_FLOW.nodeW,
        height: ORCH_FLOW.nodeH,
        kind: n.kind,
        title: n.title,
        detail: n.detail,
        orchId: n.orchId,
        orchKey: n.orchKey,
        actionType: n.actionType || '',
        disabled: n.disabled === true,
      },
    };
  });

  const edges = graph.edges.map((e) => ({
    id: e.id,
    type: 'polyline',
    sourceNodeId: e.source,
    targetNodeId: e.target,
    text: e.label || '',
    properties: { label: e.label || '', orchId: e.orchId },
  }));

  return {
    nodes,
    edges,
    stats: {
      nodes: nodes.length,
      edges: edges.length,
      orchestrations: layoutByOrch.size,
    },
  };
}
