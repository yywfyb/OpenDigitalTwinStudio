// 通用工具：布尔归一、通配符匹配
export function toBool(v) {
  return v === true || v === 1 || v === '1' || v === 'true' || v === 'True';
}

export function matchPattern(pattern, name) {
  const p = String(pattern || '').trim().toLowerCase();
  const n = String(name || '').trim().toLowerCase();
  if (!p) return false;
  if (p === '*') return true;
  const escaped = p.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp('^' + escaped.join('.*') + '$').test(n);
}

export function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}
