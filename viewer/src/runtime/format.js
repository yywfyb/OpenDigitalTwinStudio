// 遥测值显示格式（标签/HUD 共用）
import { toBool } from './util.js';

export function fmtVal(key, v) {
  if (v === undefined || v === null) return '--';
  if (key === 'temperature') return Number(v).toFixed(1) + ' °C';
  if (key === 'rpm') return Math.round(Number(v)) + ' rpm';
  if (key === 'level') return Number(v).toFixed(1) + ' %';
  if (key === 'alarm') return toBool(v) ? '告警' : '正常';
  if (typeof v === 'number') return String(Math.round(v * 10) / 10);
  return String(v);
}
