// 2D 自由画布渲染层（scene.schema.json v1.1 · ui.canvas / ui.components）。
// Runtime 与 Studio 共用：ECharts 折线/柱状/仪表盘、文本、图片、进度条、指标卡。
// 数据侧由 UiDataStore 维护「最新值 + 滚动历史」，Runtime 吃 postMessage/demo，Studio 吃预览定时器。
import * as echarts from 'echarts/core';
import { LineChart, BarChart, GaugeChart } from 'echarts/charts';
import { GridComponent, TooltipComponent, LegendComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { clamp } from './util.js';

echarts.use([LineChart, BarChart, GaugeChart, GridComponent, TooltipComponent, LegendComponent, CanvasRenderer]);

const FONT = '"Segoe UI", "Microsoft YaHei", system-ui, sans-serif';
const PALETTE = ['#4fd1ff', '#ffb454', '#4ade80', '#c084fc', '#ff7d9c', '#facc15'];

// 场景级主题（scene.ui.theme）：只影响本场景的面板/标题/图表配色，其他场景保持默认
export const DEFAULT_THEME = {
  accent: '#4fd1ff',
  text: '#d7e3f4',
  titleColor: '#9fb3c8',
  panelBackground: 'rgba(10,20,34,.78)',
  panelBorder: 'rgba(88,166,255,.22)',
  panelRadius: 10,
  tech: false,
  chart: {
    axis: '#6d8299',
    split: 'rgba(88,166,255,.10)',
    legend: '#9fb3c8',
    tooltipBg: 'rgba(8,14,24,.92)',
    tooltipBorder: '#264866',
  },
};

export function resolveTheme(sceneJson) {
  const t = (sceneJson && sceneJson.ui && sceneJson.ui.theme) || {};
  return { ...DEFAULT_THEME, ...t, chart: { ...DEFAULT_THEME.chart, ...(t.chart || {}) } };
}

export const COMPONENT_TYPES = [
  { type: 'echarts.line', label: 'ECharts 折线图', short: '折线', w: 520, h: 260 },
  { type: 'echarts.bar', label: 'ECharts 柱状图', short: '柱状', w: 420, h: 260 },
  { type: 'echarts.gauge', label: 'ECharts 仪表盘', short: '仪表', w: 260, h: 260 },
  { type: 'text', label: '文本', short: '文本', w: 320, h: 64 },
  { type: 'image', label: '图片', short: '图片', w: 320, h: 200 },
  { type: 'progress', label: '进度条', short: '进度', w: 360, h: 96 },
  { type: 'metric', label: '数字指标卡', short: '指标', w: 240, h: 120 },
];

export const COMPONENT_LABELS = Object.fromEntries(COMPONENT_TYPES.map((t) => [t.type, t.label]));

export function getCanvasConfig(sceneJson) {
  const c = (sceneJson && sceneJson.ui && sceneJson.ui.canvas) || {};
  const mode = c.mode === 'screen' ? 'screen' : 'overlay';
  return {
    width: Number(c.width) || 1920,
    height: Number(c.height) || 1080,
    mode,
    background: c.background || null,
    backgroundAlpha: typeof c.backgroundAlpha === 'number' ? c.backgroundAlpha : mode === 'screen' ? 1 : 0,
    fit: c.fit === 'cover' ? 'cover' : 'contain',
    layout: c.layout === 'flex' ? 'flex' : 'absolute',
  };
}

export function hexToRgba(hex, alpha = 1) {
  const m = /^#([0-9a-fA-F]{6})$/.exec(String(hex || ''));
  if (!m) return `rgba(5,8,15,${alpha})`;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

export function formatComponentValue(binding, v) {
  if (v === undefined || v === null) return '--';
  if (typeof v === 'boolean') return v ? '告警' : '正常';
  const p = binding && binding.precision;
  if (p !== undefined && p !== null && !Number.isNaN(Number(v))) return Number(v).toFixed(Number(p));
  if (binding && binding.key === 'rpm') return String(Math.round(Number(v)));
  if (binding && binding.key === 'temperature') return Number(v).toFixed(1);
  if (binding && binding.key === 'level') return Number(v).toFixed(1);
  if (typeof v === 'number') return String(Math.round(v * 10) / 10);
  return String(v);
}

function bindingLabel(b) {
  return b.label || `${b.entity || '—'} · ${b.key || '—'}`;
}

function el(tag, cls, styles) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (styles) Object.assign(node.style, styles);
  return node;
}

function applyShell(root, comp, theme = DEFAULT_THEME) {
  const st = comp.style || {};
  root.style.position = 'absolute';
  root.style.left = '0';
  root.style.top = '0';
  root.style.width = '100%';
  root.style.height = '100%';
  root.style.boxSizing = 'border-box';
  root.style.background = st.background || theme.panelBackground;
  root.style.border = `${st.borderWidth ?? 1}px solid ${st.borderColor || theme.panelBorder}`;
  root.style.borderRadius = `${st.borderRadius ?? theme.panelRadius}px`;
  root.style.padding = `${st.padding ?? 12}px`;
  root.style.color = st.color || theme.text;
  root.style.overflow = 'hidden';
  root.style.backdropFilter = 'blur(4px)';
  root.style.webkitBackdropFilter = 'blur(4px)';
  root.style.fontFamily = FONT;
}

function header(title, theme = DEFAULT_THEME) {
  const h = el('div', 'dt-ui-head', {
    fontSize: '12.5px',
    color: theme.titleColor,
    letterSpacing: '.02em',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: '6px',
    flex: 'none',
  });
  h.textContent = title || '';
  return h;
}

function chartView(comp, chartType, dispatch, theme = DEFAULT_THEME) {
  const root = el('div', 'dt-ui-comp dt-ui-chart-comp');
  applyShell(root, comp, theme);
  root.style.display = 'flex';
  root.style.flexDirection = 'column';
  const head = header((comp.config && comp.config.title) || `${bindingLabel((comp.bindings || [])[0] || {})}`, theme);
  head.classList.add('dt-ui-chart-title');
  if (!(comp.config && comp.config.hideHeader)) root.appendChild(head);
  const chartEl = el('div', 'dt-ui-chart', { flex: '1', minHeight: '0' });
  root.appendChild(chartEl);
  let chart = null;
  let lastKey = '';
  let lastEntries = [];

  function ensure() {
    if (!chart) {
      chart = echarts.init(chartEl, null, { renderer: 'canvas' });
      // P2.5-M1：图表元素点击（seriesIndex/dataIndex）→ 组件事件
      if (dispatch) {
        chart.on('click', (params) => {
          const idx = Number(params && params.seriesIndex) || 0;
          const entry = lastEntries[idx] || {};
          const b = entry.binding || (comp.bindings || [])[idx] || null;
          dispatch({
            triggerType: 'click',
            source: 'series',
            binding: b,
            bindingIndex: idx,
            dataIndex: params && params.dataIndex,
            seriesName: params && params.name,
            value: params && params.value !== undefined ? params.value : entry.value,
          });
        });
      }
    }
    return chart;
  }

  function update(entries) {
    const cfg = comp.config || {};
    const list = entries || [];
    lastEntries = list;
    const texts = (comp.bindings || []).map((b, i) => b.label || `${b.entity} · ${b.key}`);
    head.textContent = cfg.title || texts[0] || comp.name || '趋势';
    const labels = list.length && list[0].history.length
      ? list[0].history.map((p) => {
          const d = new Date(p.t);
          return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
        })
      : [];
    const series = list.map((entry, i) => {
      const b = entry.binding || {};
      const color = b.color || PALETTE[i % PALETTE.length];
      const data = entry.history.map((p) => Math.round(p.v * 1000) / 1000);
      // 历史长度可能与最长序列不同：右侧对齐（末尾对齐）
      const pad = Math.max(0, labels.length - data.length);
      return {
        name: bindingLabel(b),
        type: chartType,
        smooth: cfg.smooth !== false,
        showSymbol: false,
        data: pad ? new Array(pad).fill(null).concat(data) : data,
        lineStyle: { width: 2, color },
        itemStyle: chartType === 'bar' ? { color, borderRadius: [3, 3, 0, 0] } : { color },
        areaStyle: chartType === 'line' && cfg.area
          ? { opacity: 0.16, color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color },
              { offset: 1, color: 'rgba(0,0,0,0)' },
            ]) }
          : undefined,
        barMaxWidth: chartType === 'bar' ? 18 : undefined,
      };
    });
    const yAxis = {
      type: 'value',
      axisLabel: { color: theme.chart.axis, fontSize: 10 },
      splitLine: { lineStyle: { color: theme.chart.split } },
    };
    if (typeof cfg.yMin === 'number') yAxis.min = cfg.yMin;
    if (typeof cfg.yMax === 'number') yAxis.max = cfg.yMax;
    const option = {
      animation: false,
      backgroundColor: 'transparent',
      grid: { top: 26, left: 42, right: 14, bottom: 22 },
      tooltip: {
        trigger: 'axis',
        backgroundColor: theme.chart.tooltipBg,
        borderColor: theme.chart.tooltipBorder,
        textStyle: { color: theme.text, fontSize: 11 },
      },
      legend: {
        show: list.length > 1 && cfg.showLegend !== false,
        top: 0,
        right: 4,
        itemWidth: 10,
        itemHeight: 8,
        textStyle: { color: theme.chart.legend, fontSize: 10 },
      },
      xAxis: {
        type: 'category',
        data: labels,
        boundaryGap: chartType === 'bar',
        axisLabel: { color: theme.chart.axis, fontSize: 10, hideOverlap: true },
        axisLine: { lineStyle: { color: theme.chart.split } },
        axisTick: { show: false },
      },
      yAxis,
      series,
    };
    const key = JSON.stringify([labels.length, series.map((s) => s.data[s.data.length - 1]), comp.w, comp.h, cfg]);
    if (key === lastKey) return;
    lastKey = key;
    ensure().setOption(option, { notMerge: true });
  }

  function resize() { chart && chart.resize(); }
  function destroy() { chart && chart.dispose(); chart = null; root.remove(); }

  return { el: root, update, resize, destroy, getChart: () => chart };
}

function gaugeView(comp, theme = DEFAULT_THEME) {
  const root = el('div', 'dt-ui-comp dt-ui-gauge-comp');
  applyShell(root, comp, theme);
  root.style.display = 'flex';
  root.style.flexDirection = 'column';
  const head = header((comp.config && comp.config.title) || '仪表盘', theme);
  if (!(comp.config && comp.config.hideHeader)) root.appendChild(head);
  const chartEl = el('div', 'dt-ui-chart', { flex: '1', minHeight: '0' });
  root.appendChild(chartEl);
  let chart = null;
  let lastKey = '';

  function update(entries) {
    const cfg = comp.config || {};
    const entry = (entries || [])[0];
    const b = (entry && entry.binding) || {};
    const value = entry && entry.value !== undefined && entry.value !== null ? Number(entry.value) : 0;
    const min = typeof cfg.min === 'number' ? cfg.min : 0;
    const max = typeof cfg.max === 'number' ? cfg.max : 100;
    const unit = b.unit || cfg.unit || '';
    head.textContent = cfg.title || bindingLabel(b);
    const key = `${value}|${min}|${max}|${unit}|${comp.w}|${comp.h}`;
    if (key === lastKey) return;
    lastKey = key;
    if (!chart) chart = echarts.init(chartEl, null, { renderer: 'canvas' });
    chart.setOption({
      animation: true,
      animationDurationUpdate: 350,
      backgroundColor: 'transparent',
      series: [{
        type: 'gauge',
        min,
        max,
        startAngle: 210,
        endAngle: -30,
        radius: '92%',
        center: ['50%', '58%'],
        progress: { show: true, width: 9, itemStyle: { color: b.color || theme.accent } },
        axisLine: { lineStyle: { width: 9, color: [[1, theme.chart.split]] } },
        axisTick: { show: false },
        splitLine: { length: 6, distance: 2, lineStyle: { color: theme.chart.legend, width: 1 } },
        axisLabel: { color: theme.chart.axis, fontSize: 9, distance: 12 },
        pointer: { width: 3.5, itemStyle: { color: '#cfe3f7' } },
        anchor: { show: true, size: 7, itemStyle: { color: '#cfe3f7' } },
        title: { show: false },
        detail: {
          valueAnimation: true,
          offsetCenter: [0, '72%'],
          formatter: (v) => `${formatComponentValue({ ...b, precision: b.precision ?? 1 }, v)}${unit ? ' ' + unit : ''}`,
          color: theme.text,
          fontSize: Math.max(14, Math.min(24, Math.round((comp.h || 260) / 11))),
          fontFamily: FONT,
        },
        data: [{ value }],
      }],
    });
  }
  function resize() { chart && chart.resize(); }
  function destroy() { chart && chart.dispose(); chart = null; root.remove(); }
  return { el: root, update, resize, destroy, getChart: () => chart };
}

function textView(comp, theme = DEFAULT_THEME) {
  const root = el('div', 'dt-ui-comp dt-ui-text-comp');
  applyShell(root, comp, theme);
  root.style.display = 'flex';
  root.style.alignItems = 'center';
  const cfg = comp.config || {};
  const content = el('div', 'dt-ui-text', {
    width: '100%',
    fontSize: `${cfg.fontSize || 20}px`,
    fontWeight: cfg.bold === false ? '400' : '600',
    color: cfg.color || '#eaf6ff',
    textAlign: cfg.align || 'left',
    whiteSpace: 'pre-wrap',
    lineHeight: '1.35',
  });
  root.appendChild(content);
  // v1.9：编排 setComponentProp 运行时覆盖（不写回 scene.json）
  let manualText = null;

  function update(entries) {
    if (manualText !== null) {
      content.textContent = manualText;
      return;
    }
    const entry = (entries || [])[0];
    const b = (entry && entry.binding) || {};
    const value = entry ? formatComponentValue(b, entry.value) : '--';
    let text = String(cfg.text || '文本');
    if (entry) {
      text = text
        .replaceAll('{value}', value)
        .replaceAll('{unit}', b.unit || '')
        .replaceAll('{entity}', b.entity || '')
        .replaceAll('{key}', b.key || '');
    }
    content.textContent = text;
    content.style.fontSize = `${cfg.fontSize || 20}px`;
    content.style.color = cfg.color || '#eaf6ff';
    content.style.fontWeight = cfg.bold === false ? '400' : '600';
    content.style.textAlign = cfg.align || 'left';
  }
  function setText(text) {
    manualText = String(text ?? '');
    content.textContent = manualText;
  }
  function setTextStyle(prop, value) {
    if (prop === 'color') content.style.color = String(value);
    else if (prop === 'fontSize') content.style.fontSize = typeof value === 'number' ? `${value}px` : String(value);
    else if (prop === 'opacity') content.style.opacity = String(value);
  }
  function resize() {}
  function destroy() { root.remove(); }
  return { el: root, update, resize, destroy, setText, setTextStyle };
}

function imageView(comp) {
  const root = el('div', 'dt-ui-comp dt-ui-image-comp');
  applyShell(root, comp);
  root.style.padding = '0';
  const cfg = comp.config || {};
  const img = document.createElement('img');
  img.className = 'dt-ui-image';
  // 组件自身声明透明底时，去掉图片默认的深色衬底（SVG 面板外框需要）
  if (comp.style && comp.style.background === 'transparent') img.style.background = 'transparent';
  Object.assign(img.style, {
    width: '100%', height: '100%', display: 'block',
    objectFit: cfg.fit || 'contain', opacity: String(cfg.opacity ?? 1),
  });
  img.alt = comp.name || 'image';
  const placeholder = el('div', 'dt-ui-image-empty', {
    position: 'absolute', inset: '0', display: 'grid', placeItems: 'center',
    color: '#5d6e84', fontSize: '12px',
  });
  placeholder.textContent = '图片组件 · 在属性面板填写图片 URL';
  root.appendChild(placeholder);
  root.appendChild(img);

  function update() {
    const src = cfg.src || '';
    if (src) {
      if (img.getAttribute('src') !== src) img.src = src;
      img.style.display = 'block';
      placeholder.style.display = 'none';
    } else {
      img.style.display = 'none';
      placeholder.style.display = 'grid';
    }
    img.style.objectFit = cfg.fit || 'contain';
    img.style.opacity = String(cfg.opacity ?? 1);
  }
  update();
  function resize() {}
  function destroy() { root.remove(); }
  return { el: root, update, resize, destroy };
}

function progressView(comp, theme = DEFAULT_THEME) {
  const root = el('div', 'dt-ui-comp dt-ui-progress-comp');
  applyShell(root, comp, theme);
  root.style.display = 'flex';
  root.style.flexDirection = 'column';
  root.style.justifyContent = 'center';
  root.style.gap = '8px';
  const cfg = comp.config || {};
  const line = el('div', 'dt-ui-progress-head', {
    display: 'flex', justifyContent: 'space-between', alignItems: 'baseline',
    fontSize: '12.5px', color: '#9fb3c8',
  });
  const titleEl = el('span', 'dt-ui-progress-title');
  titleEl.textContent = cfg.title || '进度';
  const valueEl = el('span', 'dt-ui-progress-value', { color: cfg.color || '#4fd1ff', fontSize: '15px', fontWeight: '600' });
  line.appendChild(titleEl);
  line.appendChild(valueEl);
  const track = el('div', 'dt-ui-progress-track', {
    height: `${cfg.height || 10}px`, borderRadius: '999px',
    background: 'rgba(88,166,255,.12)', overflow: 'hidden',
  });
  const fill = el('div', 'dt-ui-progress-fill', {
    height: '100%', width: '0%', borderRadius: '999px',
    background: cfg.color || '#4fd1ff', transition: 'width .45s ease',
  });
  track.appendChild(fill);
  root.appendChild(line);
  root.appendChild(track);
  let lastWidth = -1;

  function update(entries) {
    const entry = (entries || [])[0];
    const b = (entry && entry.binding) || {};
    const max = typeof cfg.max === 'number' && cfg.max > 0 ? cfg.max : 100;
    const value = entry && entry.value !== undefined && entry.value !== null ? Number(entry.value) : 0;
    const pct = clamp((value / max) * 100, 0, 100);
    const w = Math.round(pct * 10) / 10;
    if (w === lastWidth) return;
    lastWidth = w;
    titleEl.textContent = cfg.title || bindingLabel(b);
    valueEl.textContent = `${formatComponentValue({ ...b, precision: b.precision ?? 1 }, value)}${b.unit ? ' ' + b.unit : cfg.unit ? ' ' + cfg.unit : ''}`;
    valueEl.style.color = cfg.color || '#4fd1ff';
    fill.style.width = w + '%';
    fill.style.background = cfg.color || b.color || '#4fd1ff';
    track.style.height = `${cfg.height || 10}px`;
  }
  function resize() {}
  function destroy() { root.remove(); }
  return { el: root, update, resize, destroy };
}

function metricView(comp, theme = DEFAULT_THEME) {
  const root = el('div', 'dt-ui-comp dt-ui-metric-comp');
  applyShell(root, comp, theme);
  root.style.display = 'flex';
  root.style.flexDirection = 'column';
  root.style.justifyContent = 'center';
  const cfg = comp.config || {};
  const titleEl = el('div', 'dt-ui-metric-title', {
    fontSize: '12px', color: theme.titleColor, marginBottom: '4px',
  });
  root.appendChild(titleEl);
  const body = el('div', 'dt-ui-metric-body', { flex: '1', display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: '4px' });
  root.appendChild(body);
  let lastValues = '';

  function update(entries) {
    const list = entries || [];
    titleEl.textContent = cfg.title || (list[0] && bindingLabel(list[0].binding)) || '指标';
    titleEl.style.display = cfg.hideTitle ? 'none' : (list.length > 1 || cfg.title ? 'block' : 'none');
    const sig = list.map((e) => `${e.value}`).join('|');
    if (sig === lastValues) return;
    lastValues = sig;
    body.innerHTML = '';
    if (list.length > 1) {
      for (const entry of list) {
        const row = el('div', 'dt-ui-metric-row', {
          display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '10px',
        });
        const lab = el('span', '', { fontSize: '11.5px', color: theme.chart.legend, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' });
        lab.textContent = bindingLabel(entry.binding);
        const val = el('span', '', {
          fontSize: `${Math.max(13, Math.min(18, (cfg.fontSize || 30) / 2))}px`,
          fontWeight: '700', color: entry.binding.color || cfg.color || theme.text,
          fontVariantNumeric: 'tabular-nums',
        });
        val.textContent = `${cfg.prefix || ''}${formatComponentValue({ ...entry.binding, precision: entry.binding.precision ?? cfg.precision ?? 0 }, entry.value)}${entry.binding.unit || cfg.unit || ''}`;
        row.appendChild(lab);
        row.appendChild(val);
        body.appendChild(row);
      }
    } else {
      const entry = list[0] || {};
      const b = entry.binding || {};
      const val = el('div', 'dt-ui-metric-value', {
        fontSize: `${cfg.fontSize || 34}px`,
        fontWeight: '700',
        color: b.color || cfg.color || theme.text,
        fontVariantNumeric: 'tabular-nums',
        lineHeight: '1.05',
        transition: 'color .2s',
      });
      val.textContent = `${cfg.prefix || ''}${formatComponentValue({ ...b, precision: b.precision ?? cfg.precision ?? 1 }, entry.value)}`;
      body.appendChild(val);
      if (b.unit || cfg.unit) {
        const unit = el('div', 'dt-ui-metric-unit', { fontSize: '11.5px', color: theme.chart.axis, marginTop: '2px' });
        unit.textContent = b.unit || cfg.unit;
        body.appendChild(unit);
      }
    }
    // 翻牌/闪烁动画
    root.classList.remove('dt-ui-flip');
    void root.offsetWidth;
    root.classList.add('dt-ui-flip');
  }
  function resize() {}
  function destroy() { root.remove(); }
  return { el: root, update, resize, destroy };
}

export function createComponentView(comp, dispatch, theme = DEFAULT_THEME) {
  switch (comp.type) {
    case 'echarts.line': return chartView(comp, 'line', dispatch, theme);
    case 'echarts.bar': return chartView(comp, 'bar', dispatch, theme);
    case 'echarts.gauge': return gaugeView(comp, theme);
    case 'text': return textView(comp, theme);
    case 'image': return imageView(comp);
    case 'progress': return progressView(comp, theme);
    case 'metric': return metricView(comp, theme);
    default: return textView({
      ...comp,
      config: { text: `未知组件类型\n${comp.type || '—'}`, fontSize: 13, color: '#ffb454', ...(comp.config || {}) },
    });
  }
}

// ======== 数据缓存：最新值 + 滚动历史（v1.5 支持 $selection 跟随） ========
export class UiDataStore {
  constructor(sceneJson, { fallbackMax = 60 } = {}) {
    this.sceneJson = sceneJson;
    this.fallbackMax = fallbackMax;
    this.latest = new Map();
    this.history = new Map();
    this.entityMap = new Map();
    // 全局按实体/测点缓存：$selection 切换时无需等待新数据即可回看历史
    this.globalLatest = new Map();
    this.globalHistory = new Map();
    this.globalMax = 300;
    this.selection = null;
    for (const comp of this.components()) {
      for (const b of comp.bindings || []) {
        if (b.entity && b.entity !== '$selection') this.entityMap.set(String(b.entity).toLowerCase(), b.entity);
      }
    }
  }

  components() {
    return (this.sceneJson && this.sceneJson.ui && this.sceneJson.ui.components) || [];
  }

  key(comp, b) {
    return `${comp.id}|${String(b.entity).toLowerCase()}|${b.key}`;
  }

  globalKey(entity, key) {
    return `${String(entity || '').toLowerCase()}|${key}`;
  }

  setSelection(selection) {
    this.selection = selection || null;
  }

  // 数据绑定解析：entity='$selection' → 当前选中实体（孪生体取绑定设备名）
  resolveBinding(b) {
    if (!b || b.entity !== '$selection') return b;
    const sel = this.selection;
    const entity = sel && (sel.dataEntity || (sel.twinId ? null : sel.entity)) || null;
    return {
      ...b,
      entity: entity || '$selection',
      followSelection: true,
      selectionEntity: entity,
    };
  }

  _maxPoints(comp) {
    return Math.max(2, Number(comp.config && comp.config.maxPoints) || this.fallbackMax);
  }

  push(entity, values, ts = Date.now()) {
    const src = values || {};
    const eLower = String(entity || '').toLowerCase();
    let touched = 0;

    // 全量缓存（供 $selection 切换与图表历史回放）
    for (const [key, value] of Object.entries(src)) {
      const gk = `${eLower}|${key}`;
      this.globalLatest.set(gk, value);
      let gh = this.globalHistory.get(gk);
      if (!gh) {
        gh = [];
        this.globalHistory.set(gk, gh);
      }
      if (typeof value === 'number' && Number.isFinite(value)) gh.push({ t: ts, v: value });
      else gh.push({ t: ts, v: value });
      if (gh.length > this.globalMax) gh.splice(0, gh.length - this.globalMax);
    }

    for (const comp of this.components()) {
      const maxPoints = this._maxPoints(comp);
      for (const b of comp.bindings || []) {
        if (b.entity === '$selection') continue;
        if (String(b.entity || '').toLowerCase() !== eLower) continue;
        if (src[b.key] === undefined) continue;
        const k = this.key(comp, b);
        this.latest.set(k, src[b.key]);
        let hist = this.history.get(k);
        if (!hist) {
          hist = [];
          this.history.set(k, hist);
        }
        hist.push({ t: ts, v: Number(src[b.key]) });
        if (hist.length > maxPoints) hist.splice(0, hist.length - maxPoints);
        touched++;
      }
    }
    return touched;
  }

  entriesFor(comp) {
    return (comp.bindings || []).map((raw) => {
      const b = this.resolveBinding(raw);
      if (raw.entity === '$selection' && b.entity !== '$selection') {
        const gk = this.globalKey(b.entity, raw.key);
        let hist = this.globalHistory.get(gk) || [];
        const max = this._maxPoints(comp);
        if (hist.length > max) hist = hist.slice(-max);
        return {
          binding: b,
          value: this.globalLatest.get(gk),
          history: hist,
          followSelection: true,
        };
      }
      return {
        binding: b,
        value: this.latest.get(this.key(comp, b)),
        history: this.history.get(this.key(comp, b)) || [],
      };
    });
  }
}

// ======== Runtime 渲染层 ========
export class UiLayer {
  constructor(host, sceneJson, options = {}) {
    this.host = host;
    this.sceneJson = sceneJson;
    this.config = getCanvasConfig(sceneJson);
    this.store = new UiDataStore(sceneJson);
    this.items = new Map();
    this.scale = 1;
    this._raf = 0;
    this.onComponentEvent = typeof options.onComponentEvent === 'function' ? options.onComponentEvent : null;
    this._lastSeriesClick = { id: '', at: 0 };
    this.componentEventCount = 0;
    this.store.setSelection(options.selection || null);

    this.theme = resolveTheme(sceneJson);
    this.host.classList.add('dt-ui-root');
    this.page = el('div', 'dt-ui-page');
    this.page.dataset.canvasMode = this.config.mode;
    this.slots = new Map();
    const layoutTree = sceneJson.ui && sceneJson.ui.layout;
    if (this.config.layout === 'flex' && layoutTree) {
      this.page.dataset.layout = 'flex';
      this.buildLayout(layoutTree, this.page);
    } else {
    this.page.style.setProperty('--dt-accent', this.theme.accent);
    this.page.style.setProperty('--dt-text', this.theme.text);
    this.page.style.setProperty('--dt-title', this.theme.titleColor);
    this.page.style.setProperty('--dt-panel-bg', this.theme.panelBackground);
    this.page.style.setProperty('--dt-panel-border', this.theme.panelBorder);
    this.page.style.setProperty('--dt-radius', this.theme.panelRadius + 'px');
    if (this.theme.tech) this.page.classList.add('dt-ui-tech');
      this.page.style.width = `${this.config.width}px`;
      this.page.style.height = `${this.config.height}px`;
    }
    this.page.style.background = this.config.background
      ? hexToRgba(this.config.background, this.config.backgroundAlpha)
      : this.config.mode === 'screen'
        ? '#05080f'
        : 'transparent';
    this.host.appendChild(this.page);

    for (const comp of (sceneJson.ui && sceneJson.ui.components) || []) {
      if (!comp || !comp.id) continue;
      this.addComponent(comp);
    }
    this.layout();
    this._onResize = () => this.layout();
    window.addEventListener('resize', this._onResize);
    if (typeof ResizeObserver !== 'undefined') {
      this._ro = new ResizeObserver(() => this.layout());
      this._ro.observe(this.host);
    }
    this.refresh();
  }

  addComponent(comp) {
    const wrap = el('div', 'dt-ui-item');
    wrap.dataset.compId = comp.id;
    const events = Array.isArray(comp.events) ? comp.events : [];
    wrap.dataset.compEvents = String(events.length);
    const hasClick = events.some((e) => e && e.enabled !== false && e.trigger && e.trigger.type === 'click');
    const hasHover = events.some((e) => e && e.enabled !== false && e.trigger && e.trigger.type === 'hover');
    if (hasClick) wrap.style.cursor = 'pointer';
    const rec = { comp, wrap, view: null };
    const dispatch = (payload) => {
      if (payload && payload.source === 'series') this._lastSeriesClick = { id: comp.id, at: performance.now() };
      this._dispatchComponent(rec, payload);
    };
    rec.view = createComponentView(comp, dispatch, this.theme);
    wrap.appendChild(rec.view.el);
    const slot = this.slots.get(comp.id);
    (slot ? slot.box : this.page).appendChild(wrap);
    // 图表组件的 ECharts series click 在 wrap click 之后派发（同一事件循环内）：
    // 延后 0ms 再按 _lastSeriesClick 去重，避免一次点击先用默认绑定再叠一次序列绑定。
    const isChartComp = typeof comp.type === 'string' && comp.type.startsWith('echarts.');
    wrap.addEventListener('click', () => {
      const fire = () => {
        const last = this._lastSeriesClick;
        if (last.id === comp.id && performance.now() - last.at < 350) return;
        this._dispatchComponent(rec, { triggerType: 'click', source: 'component' });
      };
      if (isChartComp) setTimeout(fire, 0);
      else fire();
    });
    if (hasHover) {
      wrap.addEventListener('pointerenter', () => {
        this._dispatchComponent(rec, { triggerType: 'hover', source: 'component' });
      });
    }
    this.items.set(comp.id, rec);
    this.position(rec);
    return rec;
  }

  _dispatchComponent(rec, payload = {}) {
    if (!this.onComponentEvent || !rec || !rec.comp) return false;
    const comp = rec.comp;
    const triggerType = payload.triggerType === 'hover' ? 'hover' : 'click';
    const hasRule = (comp.events || []).some(
      (e) => e && e.enabled !== false && e.trigger && e.trigger.type === triggerType,
    );
    if (!hasRule) return false;
    const entries = this.store.entriesFor(comp);
    const bindingIndex = Number.isInteger(payload.bindingIndex) ? payload.bindingIndex : 0;
    const rawBinding = payload.binding || (comp.bindings || [])[bindingIndex] || null;
    const entry = entries[bindingIndex] || {};
    const binding = rawBinding ? this.store.resolveBinding(rawBinding) : null;
    const entity = binding && binding.entity !== '$selection' ? binding.entity : null;
    const value = payload.value !== undefined ? payload.value : entry.value;
    this.componentEventCount++;
    if (typeof document !== 'undefined' && document.body) {
      document.body.dataset.uiComponentEvents = String(this.componentEventCount);
    }
    try {
      this.onComponentEvent({
        component: comp,
        triggerType,
        source: payload.source || 'component',
        binding,
        bindingIndex,
        entity,
        key: binding ? binding.key : null,
        value,
        dataIndex: payload.dataIndex,
        seriesName: payload.seriesName,
        selection: this.store.selection,
      });
    } catch (e) {
      console.warn('[ui2d] 组件事件处理失败:', comp.id, e);
    }
    return true;
  }

  // v1.9：编排动作 setComponentProp 的运行时属性写入（visible / text / style.*）
  setComponentProp(id, path, value) {
    const rec = this.items.get(String(id || ''));
    if (!rec) throw new Error(`2D 组件不存在：${id}`);
    const p = String(path || '');
    if (p === 'visible') {
      rec.comp.visible = value !== false;
      this.position(rec);
      if (rec.comp.visible) this.scheduleRefresh();
      return true;
    }
    if (p === 'text') {
      if (typeof rec.view.setText === 'function') {
        rec.view.setText(value);
      } else {
        rec.comp.config = { ...(rec.comp.config || {}), text: String(value ?? '') };
        this.scheduleRefresh();
      }
      return true;
    }
    const sm = /^style\.([A-Za-z]+)$/.exec(p);
    if (!sm) throw new Error(`setComponentProp 路径不支持：${p}`);
    const prop = sm[1];
    const STYLE_WHITELIST = new Set(['color', 'background', 'borderColor', 'opacity', 'fontSize']);
    if (!STYLE_WHITELIST.has(prop)) throw new Error(`setComponentProp 样式不在白名单：${prop}`);
    rec.view.el.style[prop] = prop === 'fontSize' && typeof value === 'number' ? `${value}px` : String(value ?? '');
    if (typeof rec.view.setTextStyle === 'function') rec.view.setTextStyle(prop, value);
    return true;
  }

  setSelection(selection) {
    this.store.setSelection(selection);
    for (const rec of this.items.values()) {
      const following = (rec.comp.bindings || []).some((b) => b && b.entity === '$selection');
      rec.wrap.classList.toggle('dt-ui-follow', following);
      rec.wrap.classList.toggle('dt-ui-follow-active', !!(following && selection));
    }
    this.scheduleRefresh();
  }

  buildLayout(node, parent) {
    const box = el('div', 'dt-ui-box');
    const isStack = node.type === 'stack';
    if (isStack) {
      box.dataset.box = 'stack';
      box.style.position = 'relative';
      box.style.flex = '0 0 auto';
      if (node.width) box.style.width = `${node.width}px`;
      if (node.height) box.style.height = `${node.height}px`;
    } else {
      box.style.display = 'flex';
      box.style.flexDirection = node.direction === 'column' ? 'column' : 'row';
      if (node.gap !== undefined) box.style.gap = `${node.gap}px`;
      if (node.padding !== undefined) box.style.padding = typeof node.padding === 'number' ? `${node.padding}px` : String(node.padding);
      if (node.width !== undefined) { box.style.flex = `0 0 ${node.width}px`; box.style.width = `${node.width}px`; }
      if (node.height !== undefined) { box.style.flex = `0 0 ${node.height}px`; box.style.height = `${node.height}px`; }
      if (node.grow) { box.style.flex = `${node.grow} 1 0`; box.style.minWidth = '0'; box.style.minHeight = '0'; }
      if (node.align) box.style.alignItems = node.align;
      if (node.justify) box.style.justifyContent = node.justify;
    }
    // 顶层容器撑满页面，flex 行/列才能拿到剩余空间
    if (parent === this.page) {
      box.style.flex = '1 1 auto';
      box.style.width = '100%';
      box.style.height = '100%';
    }
    parent.appendChild(box);
    for (const child of node.children || []) {
      if (typeof child === 'string') this.slots.set(child, { box, stack: isStack, x: node.x || 0, y: node.y || 0 });
      else this.buildLayout(child, box);
    }
    return box;
  }

  position(rec) {
    const { comp, wrap } = rec;
    const slot = this.slots.get(comp.id);
    if (slot && slot.stack) {
      // stack 容器内：按设计坐标相对容器绝对定位（面板外框 + 叠在上面的数据组件）
      Object.assign(wrap.style, {
        position: 'absolute',
        left: `${(comp.x || 0) - slot.x}px`,
        top: `${(comp.y || 0) - slot.y}px`,
        width: `${comp.w || 100}px`,
        height: `${comp.h || 100}px`,
        transform: comp.rotation ? `rotate(${comp.rotation}deg)` : '',
        transformOrigin: 'center center',
        zIndex: String(comp.zIndex ?? 1),
        display: comp.visible === false ? 'none' : 'block',
      });
      return;
    }
    if (slot) {
      // 直接作为 flex 项：按组件尺寸占位，可选伸缩参数
      const f = comp.flex || {};
      Object.assign(wrap.style, {
        position: 'relative',
        left: '',
        top: '',
        width: `${comp.w || 100}px`,
        height: `${comp.h || 100}px`,
        transform: comp.rotation ? `rotate(${comp.rotation}deg)` : '',
        zIndex: String(comp.zIndex ?? 1),
        display: comp.visible === false ? 'none' : 'block',
        flex: `${f.grow ?? 0} ${f.shrink ?? 0} ${f.basis ?? 'auto'}`,
        alignSelf: f.alignSelf || '',
      });
      return;
    }
    Object.assign(wrap.style, {
      position: 'absolute',
      left: `${comp.x || 0}px`,
      top: `${comp.y || 0}px`,
      width: `${comp.w || 100}px`,
      height: `${comp.h || 100}px`,
      transform: comp.rotation ? `rotate(${comp.rotation}deg)` : '',
      transformOrigin: 'center center',
      zIndex: String(comp.zIndex ?? 1),
      display: comp.visible === false ? 'none' : 'block',
    });
  }

  layout() {
    const rect = this.host.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    if (this.config.layout === 'flex') {
      // flex：页面铺满视口；屏幕小于设计尺寸时整体缩小，大于时保持原尺寸、3D 区域变大
      const zoom = Math.min(1, rect.width / this.config.width, rect.height / this.config.height);
      this.scale = zoom;
      Object.assign(this.page.style, {
        width: `${rect.width / zoom}px`,
        height: `${rect.height / zoom}px`,
        left: '0',
        top: '0',
        transform: `scale(${zoom})`,
        transformOrigin: '0 0',
      });
    } else {
      const sx = rect.width / this.config.width;
      const sy = rect.height / this.config.height;
      this.scale = this.config.fit === 'cover' ? Math.max(sx, sy) : Math.min(sx, sy);
      this.page.style.left = '50%';
      this.page.style.top = '50%';
      this.page.style.transform = `translate(-50%, -50%) scale(${this.scale})`;
    }
    for (const rec of this.items.values()) rec.view.resize();
  }

  push(entity, values, ts) {
    const touched = this.store.push(entity, values, ts);
    if (!touched) return 0;
    this.scheduleRefresh();
    return touched;
  }

  scheduleRefresh() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => {
      this._raf = 0;
      this.refresh();
    });
  }

  refresh() {
    for (const rec of this.items.values()) {
      if (rec.comp.visible === false) continue;
      try {
        rec.view.update(this.store.entriesFor(rec.comp));
      } catch (e) {
        console.warn('[ui2d] 组件更新失败:', rec.comp.id, e);
      }
    }
  }

  resizeAll() {
    for (const rec of this.items.values()) rec.view.resize();
  }

  destroy() {
    window.removeEventListener('resize', this._onResize);
    this._ro && this._ro.disconnect();
    for (const rec of this.items.values()) rec.view.destroy();
    this.items.clear();
    this.page.remove();
  }
}
