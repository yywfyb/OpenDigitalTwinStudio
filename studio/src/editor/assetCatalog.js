// 2D 资源库内置目录（P2.6-M1）。
// - 基础组件 / 图表预设是虚拟资源，拖入后创建 ui.components
// - 工业图标 / 背景装饰是自绘 SVG，以 data URI 形式仅通过 <img> 引用，不内联执行
// - 上传资源由 /api/assets 持久化到 data/library/manifest.json，运行时文件在 /assets/library/uploads
import { COMPONENT_TYPES } from '@viewer/src/runtime/ui2d.js';

export const ASSET_CATEGORIES = [
  { id: 'all', label: '全部' },
  { id: 'base', label: '基础组件' },
  { id: 'chart', label: '图表预设' },
  { id: 'icon', label: '工业图标' },
  { id: 'background', label: '背景装饰' },
  { id: 'upload', label: '我的上传' },
];

const svg = (body, { viewBox = '0 0 64 64', extra = '' } = {}) => {
  const doc = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" fill="none" ${extra}>${body}</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(doc)}`;
};

const stroke = (d, opts = {}) => `<path d="${d}" stroke="${opts.color || '#4fd1ff'}" stroke-width="${opts.width || 2.4}" stroke-linecap="round" stroke-linejoin="round" ${opts.dash ? `stroke-dasharray="${opts.dash}"` : ''}/>`;
const circle = (cx, cy, r, opts = {}) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${opts.fill || 'none'}" stroke="${opts.color || '#4fd1ff'}" stroke-width="${opts.width || 2.4}"/>`;
const rect = (x, y, w, h, opts = {}) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${opts.rx || 3}" fill="${opts.fill || 'none'}" stroke="${opts.color || '#4fd1ff'}" stroke-width="${opts.width || 2.4}"/>`;
const line = (x1, y1, x2, y2, opts = {}) => `<path d="M${x1} ${y1} L${x2} ${y2}" stroke="${opts.color || '#4fd1ff'}" stroke-width="${opts.width || 2.2}" stroke-linecap="round" ${opts.dash ? `stroke-dasharray="${opts.dash}"` : ''}/>`;
const dot = (cx, cy, r, color = '#4fd1ff') => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}"/>`;

function iconAsset(id, name, tags, src, size = 96) {
  return {
    id,
    category: 'icon',
    kind: 'image',
    name,
    subtitle: '工业图标',
    tags,
    src,
    thumbnail: src,
    w: size,
    h: size,
    fit: 'contain',
    builtin: true,
  };
}

const PUMP_ICON = svg(`
  ${circle(32, 34, 15)}
  ${circle(32, 34, 5, { color: '#9fe8ff' })}
  ${stroke('M32 19v-9M32 19l9 5')}
  ${stroke('M17 34h-8M32 49v7')}
  ${stroke('M8 51h13v6H8z', { color: '#2f8cff' })}
  ${dot(17, 34, 2.2)}
`, { extra: 'stroke-linejoin="round"' });

const VALVE_ICON = svg(`
  ${stroke('M12 22l18 11-18 11z')}
  ${stroke('M52 22L34 33l18 11z')}
  ${stroke('M30 33h4')}
  ${stroke('M32 22V10')}
  ${circle(32, 11, 7, { color: '#ffb454' })}
  ${stroke('M20 22v22M44 22v22', { color: '#2f8cff', width: 2 })}
`);

const TANK_ICON = svg(`
  ${stroke('M15 20c0-4 7.6-7 17-7s17 3 17 7v29c0 4-7.6 7-17 7s-17-3-17-7z')}
  ${stroke('M15 39c0 4 7.6 7 17 7s17-3 17-7')}
  ${stroke('M15 20c0 4 7.6 7 17 7s17-3 17-7')}
  ${stroke('M20 34c3-4 7-6 12-6s9 2 12 6v15c0 2-5.4 4-12 4s-12-2-12-4z', { color: '#4ade80', width: 1.8 })}
  ${line(32, 8, 32, 13, { color: '#9fe8ff' })}
  ${dot(32, 7, 2, '#9fe8ff')}
`);

const MOTOR_ICON = svg(`
  ${rect(12, 22, 34, 26, { rx: 4 })}
  ${stroke('M17 28h24M17 33h24M17 38h24', { color: '#2f8cff', width: 1.4 })}
  ${circle(46, 35, 7, { color: '#9fe8ff' })}
  ${stroke('M53 35h5M26 22V10h10v12')}
  ${dot(20, 42, 2.4, '#4ade80')}
`);

const FAN_ICON = svg(`
  ${circle(32, 32, 24)}
  ${circle(32, 32, 5, { color: '#9fe8ff' })}
  ${stroke('M32 27c-10-12-20-9-17 0 1 4 9 5 17 0z', { color: '#4fd1ff' })}
  ${stroke('M37 34c13-7 16 3 9 9-4 3-10-1-9-9z', { color: '#ffb454' })}
  ${stroke('M27 36c-9 10-18 5-13-3 3-4 9-3 13 3z', { color: '#4ade80' })}
  ${dot(32, 32, 2.4)}
`);

const PIPE_ICON = svg(`
  ${stroke('M12 16h13v13c0 6 5 11 11 11h16', { width: 7, color: '#1e4d6b' })}
  ${stroke('M12 16h13v13c0 6 5 11 11 11h16', { width: 2.2 })}
  ${line(12, 10, 12, 22, { color: '#ffb454' })}
  ${line(25, 10, 25, 22, { color: '#ffb454' })}
  ${line(46, 40, 46, 52, { color: '#ffb454' })}
  ${line(58, 40, 58, 52, { color: '#ffb454' })}
`);

const SENSOR_ICON = svg(`
  ${stroke('M32 12v15')}
  ${circle(32, 34, 9)}
  ${circle(32, 34, 3, { fill: '#4ade80' })}
  ${stroke('M20 48c0-7 5-12 12-12s12 5 12 12', { color: '#2f8cff', width: 2 })}
  ${stroke('M14 54c0-10 8-18 18-18s18 8 18 18', { color: '#1e4d6b', width: 1.8, dash: '3 4' })}
  ${line(32, 43, 32, 51, { color: '#9fe8ff' })}
`);

const CONVEYOR_ICON = svg(`
  ${rect(8, 36, 48, 12, { rx: 6 })}
  ${circle(17, 42, 3.5, { color: '#9fe8ff' })}
  ${circle(32, 42, 3.5, { color: '#9fe8ff' })}
  ${circle(47, 42, 3.5, { color: '#9fe8ff' })}
  ${rect(18, 22, 12, 11, { color: '#ffb454' })}
  ${rect(36, 25, 9, 8, { color: '#4ade80' })}
  ${stroke('M11 20h7M44 17h9')}
`);

const ROBOT_ICON = svg(`
  ${rect(20, 48, 24, 8, { rx: 3 })}
  ${stroke('M32 48V38')}
  ${circle(32, 35, 5, { color: '#ffb454' })}
  ${stroke('M32 30l11-9')}
  ${circle(46, 19, 4, { color: '#4ade80' })}
  ${stroke('M46 15l5-6')}
  ${stroke('M51 9l7 3M51 9l-2 7', { width: 2 })}
  ${line(14, 48, 14, 54, { color: '#2f8cff' })}
  ${line(50, 48, 50, 54, { color: '#2f8cff' })}
`);

const GAUGE_ICON = svg(`
  ${circle(32, 34, 23)}
  ${circle(32, 34, 16, { color: '#1e4d6b', width: 1.6 })}
  ${stroke('M32 34L43 23', { color: '#ffb454', width: 2.6 })}
  ${dot(32, 34, 3)}
  ${line(18, 50, 46, 50, { color: '#2f8cff', width: 2 })}
  ${dot(20, 22, 1.8, '#4ade80')}
`);

const FILTER_ICON = svg(`
  ${stroke('M20 14h24v8l-7 9v16H27V31l-7-9z')}
  ${stroke('M27 33h10M27 38h10M27 43h10', { color: '#4ade80', width: 1.6 })}
  ${line(16, 14, 48, 14, { color: '#ffb454' })}
  ${line(32, 47, 32, 55, { color: '#9fe8ff' })}
  ${dot(32, 55, 2, '#9fe8ff')}
`);

const COMPRESSOR_ICON = svg(`
  ${stroke('M10 44c0-7 6-13 13-13h18c7 0 13 6 13 13s-6 13-13 13H23c-7 0-13-6-13-13z')}
  ${circle(32, 44, 6, { color: '#9fe8ff' })}
  ${stroke('M32 10v17M24 10h16')}
  ${stroke('M18 23h9M18 28h9', { color: '#4ade80', width: 1.8 })}
  ${line(10, 57, 54, 57, { color: '#2f8cff', width: 2 })}
`);

const GRID_BG = svg(`
  <defs>
    <pattern id="g" width="32" height="32" patternUnits="userSpaceOnUse">
      <path d="M32 0H0V32" fill="none" stroke="#1d4a63" stroke-width="1"/>
    </pattern>
    <radialGradient id="r" cx="50%" cy="45%" r="65%">
      <stop offset="0" stop-color="#0e2a3d" stop-opacity=".9"/>
      <stop offset="1" stop-color="#05080f" stop-opacity=".15"/>
    </radialGradient>
  </defs>
  <rect width="640" height="360" fill="url(#r)"/>
  <rect width="640" height="360" fill="url(#g)" opacity=".7"/>
  <path d="M0 270h640M480 0v360" stroke="#4fd1ff" stroke-opacity=".22" stroke-width="1"/>
  <circle cx="480" cy="270" r="5" fill="#4fd1ff"/>
`, { viewBox: '0 0 640 360', extra: 'preserveAspectRatio="xMidYMid slice"' });

const CIRCUIT_BG = svg(`
  <defs>
    <linearGradient id="l" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#07111d"/>
      <stop offset="1" stop-color="#0b2333"/>
    </linearGradient>
    <radialGradient id="glow" cx="50%" cy="50%" r="60%">
      <stop offset="0" stop-color="#4fd1ff" stop-opacity=".18"/>
      <stop offset="1" stop-color="#4fd1ff" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="480" height="240" fill="url(#l)"/>
  <rect width="480" height="240" fill="url(#glow)"/>
  <g fill="none" stroke="#2f8cff" stroke-opacity=".55" stroke-width="2">
    <path d="M24 60h92l26 26h72"/><path d="M24 180h64l34-34h104"/>
    <path d="M176 24v42l32 32v58"/><path d="M304 60h88l28 28h36"/>
    <path d="M360 180h52l26-26h18"/>
  </g>
  <g fill="#4ade80">
    <circle cx="24" cy="60" r="3"/><circle cx="236" cy="86" r="3"/><circle cx="176" cy="24" r="3"/>
    <circle cx="304" cy="60" r="3"/><circle cx="456" cy="88" r="3"/><circle cx="360" cy="180" r="3"/>
  </g>
`, { viewBox: '0 0 480 240', extra: 'preserveAspectRatio="xMidYMid slice"' });

const FRAME_DECO = svg(`
  <rect x="8" y="8" width="504" height="284" rx="14" fill="none" stroke="#2f8cff" stroke-opacity=".45" stroke-width="2"/>
  <path d="M8 48V22c0-8 6-14 14-14h26M472 8h26c8 0 14 6 14 14v26M512 252v26c0 8-6 14-14 14h-26M56 292H22c-8 0-14-6-14-14v-26"
        fill="none" stroke="#4fd1ff" stroke-width="3" stroke-linecap="round"/>
  <path d="M140 22h240M140 278h240" stroke="#1d4a63" stroke-width="1" stroke-dasharray="4 8"/>
  <circle cx="256" cy="8" r="3" fill="#4fd1ff"/><circle cx="256" cy="292" r="3" fill="#4fd1ff"/>
`, { viewBox: '0 0 520 300', extra: 'preserveAspectRatio="none"' });

const DIVIDER_DECO = svg(`
  <defs>
    <linearGradient id="d" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#4fd1ff" stop-opacity="0"/>
      <stop offset=".5" stop-color="#4fd1ff"/>
      <stop offset="1" stop-color="#4fd1ff" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <path d="M0 24h180M300 24h180" stroke="url(#d)" stroke-width="2"/>
  <path d="M228 24h24M236 16l8 8-8 8" stroke="#ffb454" stroke-width="2" fill="none"/>
  <circle cx="240" cy="24" r="12" fill="none" stroke="#4fd1ff" stroke-opacity=".45" stroke-width="1"/>
`, { viewBox: '0 0 480 48', extra: 'preserveAspectRatio="none"' });

const ICONS = [
  iconAsset('icon-pump', '离心泵', ['泵', 'pump', '液体', '输送'], PUMP_ICON),
  iconAsset('icon-valve', '闸阀', ['阀', 'valve', '开关', '管路'], VALVE_ICON),
  iconAsset('icon-tank', '储罐', ['罐', 'tank', '液位', '存储'], TANK_ICON),
  iconAsset('icon-motor', '电机', ['电机', 'motor', '驱动', '旋转'], MOTOR_ICON),
  iconAsset('icon-fan', '风机', ['风机', 'fan', '通风', '冷却'], FAN_ICON),
  iconAsset('icon-pipe', '管道', ['管道', 'pipe', '管路', '连接'], PIPE_ICON),
  iconAsset('icon-sensor', '传感器', ['传感器', 'sensor', '采集', '信号'], SENSOR_ICON),
  iconAsset('icon-conveyor', '传送带', ['传送带', 'conveyor', '物流', '产线'], CONVEYOR_ICON),
  iconAsset('icon-robot', '机械臂', ['机械臂', 'robot', '自动化', '产线'], ROBOT_ICON),
  iconAsset('icon-gauge', '压力表', ['仪表', 'gauge', '压力', '读数'], GAUGE_ICON),
  iconAsset('icon-filter', '过滤器', ['过滤', 'filter', '净化', '管路'], FILTER_ICON),
  iconAsset('icon-compressor', '空压机', ['空压机', 'compressor', '气源', '动力'], COMPRESSOR_ICON),
];

const BASE_ASSETS = COMPONENT_TYPES.map((t) => ({
  id: `base-${t.type.replace(/[^a-z0-9]+/gi, '-')}`,
  category: 'base',
  kind: 'component',
  name: t.label,
  subtitle: `${t.w}×${t.h}`,
  tags: [t.label, t.short, t.type],
  type: t.type,
  w: t.w,
  h: t.h,
  builtin: true,
}));

const CHART_PRESETS = [
  {
    id: 'preset-line-production',
    category: 'chart',
    kind: 'preset',
    name: '转速趋势',
    subtitle: '折线 · 双序列',
    tags: ['折线', '趋势', 'line', '转速', '温度'],
    type: 'echarts.line',
    w: 620,
    h: 300,
    config: { title: '设备转速趋势', smooth: true, area: true, showLegend: true, maxPoints: 90 },
    bindings: [
      { entity: 'Motor-01', key: 'rpm', label: '主电机', unit: 'rpm', color: '#4fd1ff' },
      { entity: 'Pump-01', key: 'rpm', label: '循环泵', unit: 'rpm', color: '#ffb454' },
    ],
    builtin: true,
  },
  {
    id: 'preset-bar-temperature',
    category: 'chart',
    kind: 'preset',
    name: '温度对比',
    subtitle: '柱状 · 多点位',
    tags: ['柱状', 'bar', '温度', '对比'],
    type: 'echarts.bar',
    w: 520,
    h: 300,
    config: { title: '设备温度对比', smooth: false, showLegend: true, maxPoints: 40, yMin: 0, yMax: 120 },
    bindings: [
      { entity: 'Motor-01', key: 'temperature', label: '主电机', unit: '°C', color: '#ffb454' },
      { entity: 'Pump-01', key: 'temperature', label: '循环泵', unit: '°C', color: '#4ade80' },
      { entity: 'Tank-01', key: 'temperature', label: '储液罐', unit: '°C', color: '#c084fc' },
    ],
    builtin: true,
  },
  {
    id: 'preset-gauge-temperature',
    category: 'chart',
    kind: 'preset',
    name: '温度仪表',
    subtitle: '仪表盘 · 0–120°C',
    tags: ['仪表盘', 'gauge', '温度', '读数'],
    type: 'echarts.gauge',
    w: 300,
    h: 300,
    config: { title: '储液罐温度', min: 0, max: 120, unit: '°C' },
    bindings: [{ entity: 'Tank-01', key: 'temperature', label: '储液罐', unit: '°C', color: '#ffb454' }],
    builtin: true,
  },
];

const BACKGROUND_ASSETS = [
  {
    id: 'bg-grid',
    category: 'background',
    kind: 'image',
    name: '网格背景',
    subtitle: '640×360 · 可拉伸',
    tags: ['背景', '网格', 'grid', '科技'],
    src: GRID_BG,
    thumbnail: GRID_BG,
    w: 640,
    h: 360,
    fit: 'cover',
    builtin: true,
  },
  {
    id: 'deco-circuit',
    category: 'background',
    kind: 'image',
    name: '电路装饰',
    subtitle: '480×240 · 装饰',
    tags: ['装饰', '电路', 'circuit', '背景'],
    src: CIRCUIT_BG,
    thumbnail: CIRCUIT_BG,
    w: 480,
    h: 240,
    fit: 'cover',
    builtin: true,
  },
  {
    id: 'deco-frame',
    category: 'background',
    kind: 'image',
    name: '科技边框',
    subtitle: '520×300 · 边框',
    tags: ['装饰', '边框', 'frame', '面板'],
    src: FRAME_DECO,
    thumbnail: FRAME_DECO,
    w: 520,
    h: 300,
    fit: 'fill',
    builtin: true,
  },
  {
    id: 'deco-divider',
    category: 'background',
    kind: 'image',
    name: '标题分隔线',
    subtitle: '480×48 · 装饰',
    tags: ['装饰', '分隔线', 'divider', '标题'],
    src: DIVIDER_DECO,
    thumbnail: DIVIDER_DECO,
    w: 480,
    h: 48,
    fit: 'fill',
    builtin: true,
  },
];

export const BUILTIN_ASSETS = [...BASE_ASSETS, ...CHART_PRESETS, ...ICONS, ...BACKGROUND_ASSETS];

export function uploadToAsset(upload) {
  if (!upload || !upload.id) return null;
  return {
    ...upload,
    category: 'upload',
    kind: 'image',
    name: upload.name || upload.originalName || upload.file || '上传图片',
    subtitle: upload.format ? String(upload.format).toUpperCase() : '上传',
    tags: [upload.name, upload.originalName, upload.format].filter(Boolean),
    src: upload.url,
    thumbnail: upload.url,
    w: upload.w || 320,
    h: upload.h || 200,
    fit: 'contain',
    builtin: false,
  };
}

export function allAssets(uploads = []) {
  const list = uploads.map(uploadToAsset).filter(Boolean);
  return [...BUILTIN_ASSETS, ...list];
}

export function findAsset(id, uploads = []) {
  if (!id) return null;
  return allAssets(uploads).find((a) => a.id === id) || null;
}

export function filterAssets(list, category = 'all', query = '') {
  const q = String(query || '').trim().toLowerCase();
  return list.filter((asset) => {
    if (category !== 'all' && asset.category !== category) return false;
    if (!q) return true;
    const haystack = [
      asset.id,
      asset.name,
      asset.subtitle,
      asset.type,
      asset.category,
      ...(asset.tags || []),
    ].filter(Boolean).join(' ').toLowerCase();
    return haystack.includes(q);
  });
}
