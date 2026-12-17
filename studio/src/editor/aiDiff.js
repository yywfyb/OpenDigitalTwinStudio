// AI 结果 diff：面向场景对象的语义差异（按 id 对齐节点/组件/绑定），用于应用前预览。
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stableKey(item) {
  if (!isPlainObject(item)) return null;
  if (typeof item.id === 'string' && item.id) return `id:${item.id}`;
  return null;
}

function brief(value, max = 220) {
  if (value === undefined) return '(不存在)';
  if (typeof value === 'string') return value.length > max ? `"${value.slice(0, max)}…"` : JSON.stringify(value);
  let text;
  try {
    text = JSON.stringify(value);
  } catch {
    text = String(value);
  }
  if (text === undefined) text = String(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function joinPath(base, token) {
  const text = String(token).replace(/~/g, '~0').replace(/\//g, '~1');
  return `${base}/${text}`;
}

/**
 * @param {any} before
 * @param {any} after
 * @param {{ maxRows?: number, root?: string, maxVisits?: number }} [options]
 */
export function diffJson(before, after, options = {}) {
  const maxRows = options.maxRows ?? 100;
  const maxVisits = options.maxVisits ?? 6000;
  const rows = [];
  const counts = { added: 0, removed: 0, changed: 0, total: 0 };
  let visits = 0;

  function push(kind, path, oldValue, newValue) {
    counts[kind] += 1;
    counts.total += 1;
    if (rows.length < maxRows) {
      rows.push({ kind, path: path || '/', before: brief(oldValue), after: brief(newValue) });
    }
  }

  function walk(oldValue, newValue, path) {
    if (visits >= maxVisits) return;
    visits += 1;
    if (oldValue === newValue) return;
    if (isPlainObject(oldValue) && isPlainObject(newValue)) {
      const keys = new Set([...Object.keys(oldValue), ...Object.keys(newValue)]);
      for (const key of keys) {
        const hasOld = Object.prototype.hasOwnProperty.call(oldValue, key);
        const hasNew = Object.prototype.hasOwnProperty.call(newValue, key);
        const nextPath = joinPath(path, key);
        if (!hasOld) push('added', nextPath, undefined, newValue[key]);
        else if (!hasNew) push('removed', nextPath, oldValue[key], undefined);
        else walk(oldValue[key], newValue[key], nextPath);
      }
      return;
    }
    if (Array.isArray(oldValue) && Array.isArray(newValue)) {
      const oldKeys = oldValue.map(stableKey);
      const newKeys = newValue.map(stableKey);
      const keyed = oldKeys.every(Boolean) && newKeys.every(Boolean);
      if (keyed) {
        const oldMap = new Map();
        oldValue.forEach((item, i) => oldMap.set(oldKeys[i], item));
        const newMap = new Map();
        newValue.forEach((item, i) => newMap.set(newKeys[i], item));
        for (const [key, item] of oldMap) {
          if (!newMap.has(key)) push('removed', joinPath(path, key.slice(3)), item, undefined);
        }
        for (const [key, item] of newMap) {
          if (!oldMap.has(key)) push('added', joinPath(path, key.slice(3)), undefined, item);
          else walk(oldMap.get(key), item, joinPath(path, key.slice(3)));
        }
        return;
      }
      const maxLength = Math.max(oldValue.length, newValue.length);
      for (let i = 0; i < maxLength; i++) {
        const nextPath = joinPath(path, i);
        if (i >= oldValue.length) push('added', nextPath, undefined, newValue[i]);
        else if (i >= newValue.length) push('removed', nextPath, oldValue[i], undefined);
        else walk(oldValue[i], newValue[i], nextPath);
      }
      return;
    }
    push('changed', path, oldValue, newValue);
  }

  walk(before, after, options.root || '');
  return { rows, counts, truncated: rows.length >= maxRows || visits >= maxVisits };
}

export function diffSummary(diff) {
  const c = diff?.counts || { added: 0, removed: 0, changed: 0, total: 0 };
  if (!c.total) return '与当前场景一致';
  const parts = [];
  if (c.added) parts.push(`新增 ${c.added}`);
  if (c.removed) parts.push(`删除 ${c.removed}`);
  if (c.changed) parts.push(`修改 ${c.changed}`);
  return parts.join(' · ');
}
