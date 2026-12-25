<script setup>
// M5 仿真面板：推演 / 回放 / 配置
// - 推演（What-if）：选择场景 → POST /api/simulation/whatif → 展示每个目标的基线 vs 场景曲线（内联 SVG）、数值对比（终值/Δ/Δ%/最大偏差）、阈值越限与事件钩子结果、历史记录
// - 回放：选择设备 / gov_* 测点 / 时间窗 → GET /api/simulation/replay → 时间轴播放（播放/暂停/停止/1–8 倍速/拖动），按 registry 绑定驱动 3D 回放高亮 + 节点浮动数值标签
// - 配置：providers（builtin / http 外接适配）/ 场景 / 事件钩子 JSON 编辑、仿真通知与适配器契约说明
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';

const SUBS = [
  { id: 'whatif', label: '推演' },
  { id: 'replay', label: '回放' },
  { id: 'config', label: '配置' },
];
const WINDOW_OPTIONS = [
  { label: '5 分钟', ms: 300000 },
  { label: '15 分钟', ms: 900000 },
  { label: '30 分钟', ms: 1800000 },
  { label: '60 分钟', ms: 3600000 },
];
const SPEEDS = [1, 2, 4, 8];
const FALLBACK_GOV_KEYS = ['gov_rpm', 'gov_temperature', 'gov_level', 'gov_pressure'];
const DEFAULT_KEY_BY_DEVICE = {
  'Modbus-Motor-01': 'gov_rpm',
  'Opcua-Pump-01': 'gov_rpm',
  'Tank-01': 'gov_level',
  'Gov-Demo-01': 'gov_temperature',
};
const REPLAY_STATE_LABEL = { idle: '空闲', ready: '就绪', playing: '播放中', paused: '已暂停', ended: '已结束', stopped: '已停止' };

const sub = ref('whatif');
const message = ref('');
const messageLevel = ref('info');
let msgTimer = null;

const busy = ref(false);
const running = ref(false);

const defaults = ref({ dtMs: 2000, steps: 30, provider: 'builtin', lookbackMs: 60000, fetchWindowMs: 900000, replayWindowMs: 900000, replayMaxPoints: 2000 });
const providers = ref([]);
const scenarios = ref([]);
const configErrors = ref([]);
const configErrorsJson = ref([]);
const configJson = ref('');

const hooks = ref([]);
const hooksJson = ref('');
const hooksErrors = ref([]);
const notifications = ref([]);
const runs = ref([]);
const selectedRunId = ref('');
const bindings = ref([]);
const selectedScenarioId = ref('');

// ---- 回放状态 ----
const replayDevice = ref('');
const replayKey = ref('');
const replayWindowMs = ref(1800000);
const replay = ref(null);
const replayState = ref('idle');
const replayIndex = ref(0);
const replaySpeed = ref(1);
const replayLink3d = ref(true);
const cursorTs = ref(0);
const tagPos = ref({ x: 0, y: 0, visible: false });
const editorHighlightOk = ref(false);
const sceneFileNow = ref('');
let replayTimer = null;
let tagTimer = null;
let lastTickMs = 0;

const selectedScenario = computed(() => scenarios.value.find((s) => s.id === selectedScenarioId.value) || null);
const selectedRun = computed(() => runs.value.find((r) => r.id === selectedRunId.value) || null);
const deviceOptions = computed(() => {
  const map = new Map();
  for (const b of bindings.value) {
    if (b && b.deviceName && !map.has(b.deviceName)) {
      map.set(b.deviceName, { deviceName: b.deviceName, nodeId: b.nodeId || '', sceneFile: b.sceneFile || '', name: b.name || '', bound: true });
    }
  }
  for (const s of scenarios.value) {
    for (const t of s.targets || []) {
      if (t && t.device && !map.has(t.device)) map.set(t.device, { deviceName: t.device, nodeId: '', sceneFile: '', name: '', bound: false });
    }
  }
  return [...map.values()];
});
const keyOptions = computed(() => {
  const out = [];
  const push = (k) => { if (k && !out.includes(k)) out.push(k); };
  push(DEFAULT_KEY_BY_DEVICE[replayDevice.value]);
  for (const s of scenarios.value) {
    for (const t of s.targets || []) if (t && t.device === replayDevice.value) push(t.key);
  }
  for (const k of FALLBACK_GOV_KEYS) push(k);
  return out;
});
const sceneMismatch = computed(() => {
  const b = replay.value && replay.value.binding;
  if (!b || !b.sceneFile || !sceneFileNow.value) return false;
  return baseName(b.sceneFile) !== baseName(sceneFileNow.value);
});
const showReplayTag = computed(() => !!(replay.value && replay.value.points && replay.value.points.length && replayState.value !== 'idle' && replayState.value !== 'stopped'));

watch(replayDevice, () => {
  const keys = keyOptions.value;
  if (!keys.includes(replayKey.value)) {
    const def = DEFAULT_KEY_BY_DEVICE[replayDevice.value];
    replayKey.value = def && keys.includes(def) ? def : (keys[0] || '');
  }
});

const replayLine = computed(() => {
  const r = replay.value;
  const pts = (r && r.points) || [];
  const W = 320; const H = 100; const PX = 6; const PY = 8;
  if (!pts.length) return { line: '', x: () => 0, y: () => 50 };
  let lo = r.stats ? r.stats.min : 0;
  let hi = r.stats ? r.stats.max : 1;
  if (hi - lo < 1e-9) { hi += 1; lo -= 1; }
  const span = hi - lo; lo -= span * 0.08; hi += span * 0.08;
  const n = pts.length;
  const x = (i) => PX + (n <= 1 ? 0 : (i * (W - PX * 2)) / (n - 1));
  const y = (v) => H - PY - ((v - lo) / (hi - lo)) * (H - PY * 2);
  return { line: pts.map((p, i) => `${x(i).toFixed(2)},${y(p.v).toFixed(2)}`).join(' '), x, y };
});
const playhead = computed(() => {
  const r = replay.value;
  const pts = (r && r.points) || [];
  if (!pts.length) return { cx: 0, cy: 50 };
  const idx = Math.max(0, Math.min(pts.length - 1, replayIndex.value));
  return { cx: replayLine.value.x(idx), cy: replayLine.value.y(pts[idx].v) };
});

function baseName(p) { return String(p || '').replace(/\\/g, '/').split('/').pop(); }
function fmtIso(v) {
  if (!v) return '—';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  return d.toLocaleTimeString('zh-CN', { hour12: false });
}
function fmtTs(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toLocaleTimeString('zh-CN', { hour12: false });
}
function fmtNum(v) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '—';
  return String(Math.round(Number(v) * 1000) / 1000);
}
function setMsg(text, level = 'info') {
  message.value = text;
  messageLevel.value = level;
  if (msgTimer) clearTimeout(msgTimer);
  if (level !== 'error') {
    msgTimer = setTimeout(() => { if (message.value === text) message.value = ''; }, 6000);
  }
}

function subCount(id) {
  if (id === 'whatif') return scenarios.value.length;
  if (id === 'replay') return replay.value ? replay.value.count : 0;
  return hooks.value.length;
}

function syncDataset() {
  const b = document.body.dataset;
  b.simSub = sub.value;
  b.simScenarios = String(scenarios.value.length);
  b.simProviders = String(providers.value.length);
  b.simHooks = String(hooks.value.length);
  b.simRuns = String(runs.value.length);
  b.simNotifications = String(notifications.value.length);
  b.simLastRun = selectedRun.value ? selectedRun.value.id : '';
  b.simLastAlerts = selectedRun.value ? String(selectedRun.value.alerts || 0) : '';
  b.simLastProvider = selectedRun.value ? String(selectedRun.value.provider || '') : '';
  const r = replay.value;
  const pts = (r && r.points) || [];
  const idx = Math.max(0, Math.min(pts.length - 1, replayIndex.value));
  b.simReplayState = replayState.value;
  b.simReplayIndex = pts.length ? String(idx) : '0';
  b.simReplayCount = String(pts.length);
  b.simReplayTotal = r ? String(r.total || 0) : '0';
  b.simReplaySpeed = String(replaySpeed.value);
  b.simReplayDevice = r ? r.device : '';
  b.simReplayKey = r ? r.key : '';
  b.simReplayNode = r && r.binding && r.binding.nodeId ? r.binding.nodeId : '';
  b.simReplayScene = r && r.binding && r.binding.sceneFile ? r.binding.sceneFile : '';
  b.simReplayTs = pts.length ? String(Math.round(cursorTs.value)) : '';
  b.simReplayPointTs = pts.length ? String(pts[idx].ts) : '';
  b.simReplayValue = pts.length ? String(pts[idx].v) : '';
  b.simReplayHighlight = editorHighlightOk.value ? '1' : '0';
  b.simReplayLink = replayLink3d.value ? '1' : '0';
  b.simReplayTagVisible = tagPos.value.visible ? '1' : '0';
}

async function api(pathname, opts = {}) {
  const res = await fetch(pathname, { cache: 'no-store', ...opts });
  let data = null;
  try { data = await res.json(); } catch { data = { ok: false, error: `响应解析失败（HTTP ${res.status}）` }; }
  if (!res.ok || (data && data.ok === false)) {
    const err = new Error((data && (data.error || (data.errors && data.errors[0]))) || `HTTP ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function prettyConfig() {
  return JSON.stringify({ schemaVersion: 1, defaults: defaults.value, providers: providers.value, scenarios: scenarios.value }, null, 2);
}
function prettyHooks(list = hooks.value) {
  return JSON.stringify({ schemaVersion: 1, hooks: list }, null, 2);
}

// ---------------- 加载 ----------------
async function loadConfig() {
  try {
    const data = await api('/api/simulation/config');
    defaults.value = data.defaults || defaults.value;
    providers.value = Array.isArray(data.providers) ? data.providers : [];
    scenarios.value = Array.isArray(data.scenarios) ? data.scenarios : [];
    configErrors.value = Array.isArray(data.errors) ? data.errors : [];
    configJson.value = prettyConfig();
    configErrorsJson.value = [];
    if (!selectedScenarioId.value || !scenarios.value.some((s) => s.id === selectedScenarioId.value && s.enabled !== false)) {
      selectedScenarioId.value = (scenarios.value.find((s) => s.enabled !== false) || scenarios.value[0] || {}).id || '';
    }
    syncDataset();
  } catch (e) {
    setMsg('仿真配置加载失败：' + e.message, 'error');
  }
}

async function loadHooks() {
  try {
    const data = await api('/api/simulation/hooks');
    hooks.value = Array.isArray(data.hooks) ? data.hooks : [];
    hooksJson.value = prettyHooks(hooks.value);
    hooksErrors.value = Array.isArray(data.errors) ? data.errors : [];
    syncDataset();
  } catch (e) {
    setMsg('仿真钩子加载失败：' + e.message, 'error');
  }
}

async function loadRuns() {
  try {
    const data = await api('/api/simulation/runs?limit=30');
    runs.value = Array.isArray(data.items) ? data.items : [];
    if (!selectedRunId.value || !runs.value.some((r) => r.id === selectedRunId.value)) {
      selectedRunId.value = runs.value.length ? runs.value[0].id : '';
    }
    syncDataset();
  } catch (e) {
    setMsg('推演历史加载失败：' + e.message, 'error');
  }
}

async function loadNotifications() {
  try {
    const data = await api('/api/simulation/notifications?limit=100');
    notifications.value = Array.isArray(data.items) ? data.items : [];
    syncDataset();
  } catch (e) {
    setMsg('仿真通知加载失败：' + e.message, 'error');
  }
}

function ensureReplayDefaults() {
  const devs = deviceOptions.value;
  if (!replayDevice.value || !devs.some((d) => d.deviceName === replayDevice.value)) {
    const preferred = devs.find((d) => d.deviceName === 'Modbus-Motor-01') || devs[0];
    replayDevice.value = preferred ? preferred.deviceName : '';
  }
  const keys = keyOptions.value;
  const def = DEFAULT_KEY_BY_DEVICE[replayDevice.value];
  if (!replayKey.value || !keys.includes(replayKey.value)) {
    replayKey.value = def && keys.includes(def) ? def : (keys[0] || '');
  }
}

async function loadBindings() {
  try {
    const data = await api('/api/simulation/bindings');
    bindings.value = Array.isArray(data.assets) ? data.assets : [];
    ensureReplayDefaults();
    syncDataset();
  } catch (e) {
    setMsg('场景绑定加载失败：' + e.message, 'error');
  }
}

function switchSub(id) {
  sub.value = id;
  if (id !== 'replay' && replayState.value === 'playing') {
    stopReplayTimer();
    replayState.value = 'paused';
  }
  syncDataset();
  if (id === 'whatif') loadRuns();
  else if (id === 'replay') { loadBindings(); updateTag(); }
  else if (id === 'config') { loadConfig(); loadHooks(); loadNotifications(); }
}

async function reloadWhatIf() {
  if (busy.value) return;
  busy.value = true;
  try {
    await Promise.all([loadConfig(), loadRuns(), loadNotifications()]);
    setMsg('已刷新', 'info');
  } finally { busy.value = false; }
}

function selectRun(id) { selectedRunId.value = id; syncDataset(); }

// ---------------- 推演 ----------------
async function runWhatIf() {
  if (running.value) return;
  if (!selectedScenarioId.value) { setMsg('请选择推演场景', 'error'); return; }
  running.value = true;
  setMsg('推演计算中…', 'info');
  try {
    const data = await api('/api/simulation/whatif', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scenarioId: selectedScenarioId.value, trigger: 'studio' }),
    });
    const run = data.run;
    selectedRunId.value = run.id;
    setMsg(`推演完成：${run.name} · ${run.targets.length} 个目标 · 预警 ${run.alerts} · 钩子 ${run.hooksExecuted}${run.hookFailures ? `(失败 ${run.hookFailures})` : ''} · ${run.durationMs}ms`, run.alerts ? 'warn' : 'info');
    await Promise.all([loadRuns(), loadNotifications()]);
    syncDataset();
  } catch (e) {
    const errs = e.data && Array.isArray(e.data.errors) ? `（${e.data.errors.slice(0, 3).join('；')}）` : '';
    setMsg('推演失败：' + e.message + errs, 'error');
  } finally {
    running.value = false;
  }
}

function adjustmentsText(a) {
  if (!a) return '无调整（与基线一致）';
  const parts = [];
  if (a.state) parts.push(`state=${a.state}`);
  if (a.drive !== undefined) parts.push(`drive=${a.drive}`);
  if (a.driveDelta !== undefined) parts.push(`driveΔ=${a.driveDelta > 0 ? '+' : ''}${a.driveDelta}`);
  if (a.driveScale !== undefined) parts.push(`drive×${a.driveScale}`);
  if (a.params) for (const [k, v] of Object.entries(a.params)) parts.push(`${k}=${v}`);
  return parts.length ? parts.join(' · ') : '无调整（与基线一致）';
}

function chart(t) {
  const base = (t.baseline || []).map((p) => p.v);
  const scn = (t.scenario || []).map((p) => p.v);
  const ths = (t.compare && t.compare.thresholds) || [];
  const all = [...base, ...scn, ...ths.map((x) => x.value)];
  let lo = Math.min(...all);
  let hi = Math.max(...all);
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) { lo = 0; hi = 1; }
  if (hi - lo < 1e-9) { hi += 1; lo -= 1; }
  const span = hi - lo;
  lo -= span * 0.08;
  hi += span * 0.08;
  const W = 320; const H = 120; const PX = 6; const PY = 8;
  const n = Math.max(base.length, scn.length, 1);
  const x = (i) => PX + (n <= 1 ? 0 : (i * (W - PX * 2)) / (n - 1));
  const y = (v) => H - PY - ((v - lo) / (hi - lo)) * (H - PY * 2);
  const line = (arr) => arr.map((v, i) => `${x(i).toFixed(2)},${y(v).toFixed(2)}`).join(' ');
  return {
    lo, hi,
    baseLine: line(base),
    scnLine: line(scn),
    lastBaseX: x(Math.max(base.length - 1, 0)), lastBaseY: y(base.length ? base[base.length - 1] : lo),
    lastScnX: x(Math.max(scn.length - 1, 0)), lastScnY: y(scn.length ? scn[scn.length - 1] : lo),
    thLines: ths.map((th) => ({ y: Number(y(th.value).toFixed(2)), level: th.level, value: th.value, alert: th.alert, crossed: th.scenarioCrossed })),
  };
}

function pointRows(t) {
  const base = t.baseline || [];
  const scn = t.scenario || [];
  const n = base.length;
  if (!n) return [];
  const maxRows = 12;
  const idxs = [];
  if (n <= maxRows) { for (let i = 0; i < n; i += 1) idxs.push(i); }
  else { for (let j = 0; j < maxRows; j += 1) idxs.push(Math.round((j * (n - 1)) / (maxRows - 1))); }
  return [...new Set(idxs)].map((i) => ({
    k: i, ts: base[i].ts, baseline: base[i].v,
    scenario: scn[i] ? scn[i].v : null,
    delta: scn[i] ? Math.round((scn[i].v - base[i].v) * 1e6) / 1e6 : null,
  }));
}

// ---------------- 配置 / 钩子 ----------------
async function applyConfigJson() {
  if (busy.value) return;
  busy.value = true;
  configErrorsJson.value = [];
  try {
    const doc = JSON.parse(configJson.value);
    const data = await api('/api/simulation/config', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(doc),
    });
    defaults.value = data.defaults || defaults.value;
    providers.value = Array.isArray(data.providers) ? data.providers : [];
    scenarios.value = Array.isArray(data.scenarios) ? data.scenarios : [];
    configErrors.value = [];
    configJson.value = prettyConfig();
    if (!scenarios.value.some((s) => s.id === selectedScenarioId.value && s.enabled !== false)) {
      selectedScenarioId.value = (scenarios.value.find((s) => s.enabled !== false) || scenarios.value[0] || {}).id || '';
    }
    setMsg(`仿真配置已保存：场景 ${scenarios.value.length} · provider ${providers.value.length}`, 'info');
    syncDataset();
  } catch (e) {
    if (e instanceof SyntaxError) {
      configErrorsJson.value = ['JSON 解析失败：' + e.message];
      setMsg('仿真配置校验失败：JSON 解析失败', 'error');
    } else {
      const errs = (e.data && Array.isArray(e.data.errors)) ? e.data.errors : [];
      configErrorsJson.value = errs.length ? errs : [e.message];
      setMsg('仿真配置校验失败：' + (errs[0] || e.message), 'error');
    }
  } finally {
    busy.value = false;
  }
}
function resetConfigJson() { configJson.value = prettyConfig(); configErrorsJson.value = []; }

async function applyHooksJson() {
  if (busy.value) return;
  busy.value = true;
  hooksErrors.value = [];
  try {
    const doc = JSON.parse(hooksJson.value);
    const data = await api('/api/simulation/hooks', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(doc),
    });
    hooks.value = Array.isArray(data.hooks) ? data.hooks : [];
    hooksJson.value = prettyHooks(hooks.value);
    setMsg(`仿真钩子已保存：${hooks.value.length} 条`, 'info');
    syncDataset();
  } catch (e) {
    if (e instanceof SyntaxError) {
      hooksErrors.value = ['JSON 解析失败：' + e.message];
      setMsg('仿真钩子校验失败：JSON 解析失败', 'error');
    } else {
      const errs = (e.data && Array.isArray(e.data.errors)) ? e.data.errors : [];
      hooksErrors.value = errs.length ? errs : [e.message];
      setMsg('仿真钩子校验失败：' + (errs[0] || e.message), 'error');
    }
  } finally {
    busy.value = false;
  }
}
function resetHooksJson() { hooksJson.value = prettyHooks(hooks.value); hooksErrors.value = []; }

// ---------------- 回放 ----------------
function getEditor() {
  const s = window.__DT_STUDIO__;
  return s && s.editor ? s.editor : null;
}
function currentSceneFile() {
  const s = window.__DT_STUDIO__;
  return s && s.state && s.state.file ? String(s.state.file) : '';
}
function clearEditorHighlight() {
  const ed = getEditor();
  if (ed && typeof ed.clearReplayHighlight === 'function') {
    try { ed.clearReplayHighlight(); } catch { /* 场景销毁时忽略 */ }
  }
  editorHighlightOk.value = false;
}
function updateTag() {
  sceneFileNow.value = currentSceneFile();
  const b = replay.value && replay.value.binding;
  const pts = (replay.value && replay.value.points) || [];
  const ed = getEditor();
  if (!b || !b.nodeId || !ed || typeof ed.screenPosition !== 'function' || !pts.length || replayState.value === 'idle' || replayState.value === 'stopped') {
    tagPos.value = { x: 0, y: 0, visible: false };
    return;
  }
  let p = null;
  try { p = ed.screenPosition(b.nodeId); } catch { p = null; }
  if (!p || !p.visible) { tagPos.value = { x: p ? Math.round(p.x) : 0, y: p ? Math.round(p.y) : 0, visible: false }; return; }
  tagPos.value = { x: Math.round(p.x), y: Math.round(p.y), visible: true };
}
function applyEditorHighlight() {
  const b = replay.value && replay.value.binding;
  const ed = getEditor();
  if (!replayLink3d.value || !b || !b.nodeId || !ed || typeof ed.setReplayHighlight !== 'function') {
    if (ed && typeof ed.clearReplayHighlight === 'function') {
      try { ed.clearReplayHighlight(); } catch { /* ignore */ }
    }
    editorHighlightOk.value = false;
  } else {
    let ok = false;
    try { ok = !!ed.setReplayHighlight(b.nodeId, '#ffb347'); } catch { ok = false; }
    editorHighlightOk.value = ok;
  }
  updateTag();
  syncDataset();
}
function switchReplayScene() {
  const s = window.__DT_STUDIO__;
  const b = replay.value && replay.value.binding;
  if (!s || !b || !b.sceneFile || typeof s.loadSceneFile !== 'function') {
    setMsg('当前环境不支持切换场景（仅 Studio 编辑态可用）', 'warn');
    return;
  }
  try {
    s.loadSceneFile(b.sceneFile);
    setMsg(`正在切换到场景 ${b.sceneFile}…`, 'info');
  } catch (e) {
    setMsg('切换场景失败：' + e.message, 'error');
  }
  setTimeout(() => { applyEditorHighlight(); }, 1200);
}
function stopReplayTimer() {
  if (replayTimer) { clearInterval(replayTimer); replayTimer = null; }
}
function indexAtTs(ts) {
  const pts = (replay.value && replay.value.points) || [];
  let idx = 0;
  for (let i = 0; i < pts.length; i += 1) {
    if (pts[i].ts <= ts) idx = i; else break;
  }
  return idx;
}
function tickReplay() {
  const r = replay.value;
  if (!r || !r.points.length) return;
  if (replayState.value !== 'playing') return;
  const now = performance.now();
  const dt = Math.min(500, Math.max(0, now - lastTickMs));
  lastTickMs = now;
  const lastTs = r.points[r.points.length - 1].ts;
  cursorTs.value += dt * replaySpeed.value;
  if (cursorTs.value >= lastTs) {
    cursorTs.value = lastTs;
    replayIndex.value = r.points.length - 1;
    replayState.value = 'ended';
    stopReplayTimer();
    updateTag();
    syncDataset();
    return;
  }
  const idx = indexAtTs(cursorTs.value);
  if (idx !== replayIndex.value) replayIndex.value = idx;
  updateTag();
  syncDataset();
}
async function loadReplay() {
  stopReplayTimer();
  if (!replayDevice.value || !replayKey.value) return;
  clearEditorHighlight();
  replay.value = null;
  replayState.value = 'idle';
  replayIndex.value = 0;
  cursorTs.value = 0;
  tagPos.value = { x: 0, y: 0, visible: false };
  syncDataset();
  busy.value = true;
  try {
    const to = Date.now();
    const from = to - Number(replayWindowMs.value);
    const qs = new URLSearchParams({ device: replayDevice.value, key: replayKey.value, from: String(from), to: String(to) });
    const data = await api('/api/simulation/replay?' + qs.toString());
    const points = Array.isArray(data.points) ? data.points : [];
    replay.value = {
      device: data.device, key: data.key, points, stats: data.stats || null, binding: data.binding || null,
      total: Number(data.total) || 0, count: points.length, stepMs: data.stepMs || 0, limited: !!data.limited,
      from: data.from, to: data.to, windowMs: Number(replayWindowMs.value),
    };
    replayIndex.value = 0;
    cursorTs.value = points.length ? points[0].ts : 0;
    replayState.value = points.length ? 'ready' : 'idle';
    if (!points.length) {
      setMsg(`回放窗口内无 ${replayDevice.value} · ${replayKey.value} 的 gov_* 数据（可换时间窗或测点）`, 'warn');
      applyEditorHighlight();
    } else {
      setMsg(`回放已加载：${data.count} 点（原始 ${data.total}${data.limited ? '，已抽稀' : ''}）· 步距 ${data.stepMs}ms · 节点 ${data.binding && data.binding.nodeId ? data.binding.nodeId : '未绑定'}`, 'info');
      applyEditorHighlight();
    }
  } catch (e) {
    setMsg('回放加载失败：' + e.message, 'error');
  } finally {
    busy.value = false;
    syncDataset();
  }
}
function playReplay() {
  const r = replay.value;
  if (!r || !r.points.length) return;
  if (replayState.value === 'playing') return;
  if (replayState.value === 'paused') {
    // 从暂停点继续（cursorTs / replayIndex 保留）
  } else {
    const idx = (replayState.value === 'ended' || replayState.value === 'stopped') ? 0 : Math.max(0, Math.min(r.points.length - 1, replayIndex.value));
    replayIndex.value = idx;
    cursorTs.value = r.points[idx].ts;
  }
  replayState.value = 'playing';
  lastTickMs = performance.now();
  stopReplayTimer();
  replayTimer = setInterval(tickReplay, 80);
  if (replayLink3d.value && r.binding && r.binding.nodeId && !editorHighlightOk.value) applyEditorHighlight();
  updateTag();
  syncDataset();
}
function pauseReplay() {
  if (replayState.value !== 'playing') return;
  stopReplayTimer();
  replayState.value = 'paused';
  updateTag();
  syncDataset();
}
function stopReplay() {
  stopReplayTimer();
  const r = replay.value;
  replayIndex.value = 0;
  cursorTs.value = r && r.points.length ? r.points[0].ts : 0;
  replayState.value = r && r.points.length ? 'stopped' : 'idle';
  clearEditorHighlight();
  updateTag();
  syncDataset();
}
function seekReplay(ev) {
  const r = replay.value;
  if (!r || !r.points.length) return;
  const idx = Math.max(0, Math.min(r.points.length - 1, Number(ev.target.value) || 0));
  replayIndex.value = idx;
  cursorTs.value = r.points[idx].ts;
  if (replayState.value === 'ended') replayState.value = 'paused';
  updateTag();
  syncDataset();
}
function setSpeed(n) { replaySpeed.value = n; syncDataset(); }
function setLink3d(checked) {
  replayLink3d.value = !!checked;
  if (replayLink3d.value) applyEditorHighlight();
  else { clearEditorHighlight(); syncDataset(); }
}
function replayProgressText() {
  const r = replay.value;
  const pts = (r && r.points) || [];
  if (!pts.length) return '—';
  const first = pts[0].ts;
  const last = pts[pts.length - 1].ts;
  const pct = last > first ? Math.max(0, Math.min(100, ((cursorTs.value - first) / (last - first)) * 100)) : 0;
  return `${pct.toFixed(1)}% · 游标 ${fmtTs(Math.round(cursorTs.value))}`;
}

onMounted(async () => {
  await Promise.allSettled([loadConfig(), loadHooks(), loadRuns(), loadNotifications(), loadBindings()]);
  tagTimer = setInterval(() => {
    if (sub.value === 'replay' && replay.value && replay.value.points.length) {
      updateTag();
      syncDataset();
    }
  }, 250);
});

onBeforeUnmount(() => {
  stopReplayTimer();
  if (tagTimer) { clearInterval(tagTimer); tagTimer = null; }
  if (msgTimer) { clearTimeout(msgTimer); msgTimer = null; }
  clearEditorHighlight();
});
</script>

<template>
  <div class="form-stack sim-panel" data-testid="sim-panel">
    <div class="section-title" style="border-top:0;margin:0;padding:0">
      仿真
      <span class="dim">M5 · What-if 推演 / 离线回放（3D 联动）/ 外接适配 / 事件钩子</span>
    </div>
    <div class="hint">
      只读 TB <code>gov_*</code> 遥测与治理 registry（不回写 TB、不改 <code>data/governance</code> / <code>data/analysis</code>）：内置轻量模型（一阶惯性 / 二阶惯性 / 一阶纯滞后 / 闭环 PID）按 <code>gov_*</code> 现状推演未来 N 步并与基线对比（演示与试算级，不替代专业仿真）；历史 <code>gov_*</code> 可按时间轴回放驱动 3D 场景（暂停 / 1–8 倍速）；可经事件钩子发通知 / 回环 Webhook。数据存于 <code>data/simulation/</code>。
    </div>

    <nav class="sim-subtabs">
      <button
        v-for="t in SUBS"
        :key="t.id"
        :class="{ active: sub === t.id }"
        :data-testid="'sim-sub-' + t.id"
        @click="switchSub(t.id)"
      >{{ t.label }}<span class="count">{{ subCount(t.id) }}</span></button>
    </nav>

    <div v-if="message" class="sim-message" :class="'msg-' + messageLevel" data-testid="sim-message">{{ message }}</div>

    <!-- ============ 推演 What-if ============ -->
    <template v-if="sub === 'whatif'">
      <div class="sim-actions">
        <button class="primary" data-testid="sim-run" :disabled="running" @click="runWhatIf">{{ running ? '推演中…' : '运行推演' }}</button>
        <button class="small" data-testid="sim-refresh" :disabled="busy" @click="reloadWhatIf">刷新</button>
        <label class="sim-inline">场景
          <select v-model="selectedScenarioId" data-testid="sim-scenario-select">
            <option v-for="s in scenarios" :key="s.id" :value="s.id" :disabled="s.enabled === false">{{ s.name }}{{ s.enabled === false ? '（已停用）' : '' }}</option>
          </select>
        </label>
      </div>
      <div v-if="selectedScenario" class="sim-scenario-desc">
        <span class="mono dim">{{ selectedScenario.id }}</span> · {{ selectedScenario.description || '—' }}
        <span class="sim-chip">dt {{ selectedScenario.dtMs }}ms × {{ selectedScenario.steps }} 步</span>
        <span class="sim-chip">provider {{ selectedScenario.provider }}</span>
        <span class="sim-chip">目标 {{ selectedScenario.targets.length }}</span>
      </div>

      <template v-if="selectedRun">
        <div
          class="sim-run-head"
          data-testid="sim-result"
          :data-run="selectedRun.id"
          :data-scenario="selectedRun.scenarioId"
          :data-provider="selectedRun.provider"
          :data-alerts="selectedRun.alerts"
          :data-targets="selectedRun.targets.length"
          :data-steps="selectedRun.steps"
          :data-dt="selectedRun.dtMs"
          :data-base-ts="selectedRun.baseTs"
          :data-hooks-ok="selectedRun.hooksExecuted - selectedRun.hookFailures"
          :data-hooks-failed="selectedRun.hookFailures"
        >
          <b>{{ selectedRun.name }}</b>
          <span class="sim-pill" :class="'pv-' + selectedRun.provider">{{ selectedRun.provider }}</span>
          <span v-if="selectedRun.alerts" class="sim-pill st-bad">预警 {{ selectedRun.alerts }}</span>
          <span v-else class="sim-pill st-ok">无预警</span>
          <span class="grow"></span>
          <span class="dim mono">{{ fmtIso(selectedRun.createdAt) }} · {{ selectedRun.durationMs }}ms</span>
        </div>
        <div class="sim-run-meta mono">
          基线 = 锚点 {{ fmtTs(selectedRun.baseTs) }} 的 gov_* 实测值 + 近 60s 斜率反推驱动（与现状一阶连续）；场景 = 同一起点按调整推演 · dt {{ selectedRun.dtMs }}ms × {{ selectedRun.steps }} 步
        </div>

        <div class="sim-targets">
          <div
            v-for="(t, ti) in selectedRun.targets"
            :key="t.id"
            class="sim-target"
            :data-testid="'sim-target-' + ti"
            :data-target="t.id"
            :data-device="t.device"
            :data-key="t.key"
            :data-model="t.model"
            :data-initial="t.initial"
            :data-slope="t.slopePerSec"
            :data-base-drive="t.baseDrive"
            :data-scenario-drive="t.scenarioDrive"
            :data-final-baseline="t.compare.finalBaseline"
            :data-final-scenario="t.compare.finalScenario"
            :data-final-delta="t.compare.finalDelta"
            :data-final-delta-pct="t.compare.finalDeltaPct === null ? '' : t.compare.finalDeltaPct"
            :data-max-abs-delta="t.compare.maxAbsDelta"
            :data-alerts="t.compare.alertCount"
            :data-crossings="t.compare.crossings.length"
            :data-node="t.binding && t.binding.nodeId ? t.binding.nodeId : ''"
          >
            <div class="sim-target-head">
              <b>{{ t.device }} · {{ t.key }}</b>
              <span class="sim-pill" :class="'md-' + t.model">{{ t.model }}</span>
              <span class="sim-pill" :class="t.compare.alertCount ? 'st-bad' : 'st-ok'">{{ t.compare.alertCount ? `越限预警 ${t.compare.alertCount}` : '无越限预警' }}</span>
              <span class="grow"></span>
              <span class="mono dim">{{ t.unit }}</span>
            </div>
            <div class="sim-target-meta mono">
              初值 {{ fmtNum(t.initial) }}（{{ fmtTs(t.anchorTs) }} · 窗口 {{ t.windowPoints }} 点 · 斜率 {{ fmtNum(t.slopePerSec) }}/s）· 基线驱动 {{ fmtNum(t.baseDrive) }}% → 场景驱动 {{ fmtNum(t.scenarioDrive) }}% · 调整：{{ adjustmentsText(t.adjustments) }}
            </div>

            <svg class="sim-chart" viewBox="0 0 320 120" preserveAspectRatio="none" role="img" :data-testid="'sim-chart-' + ti" :data-target="t.id" :data-points="t.baseline.length">
              <g class="sim-grid">
                <line v-for="gy in [24, 48, 72, 96]" :key="gy" x1="6" :y1="gy" x2="314" :y2="gy" />
              </g>
              <line
                v-for="(th, thi) in chart(t).thLines"
                :key="'th' + thi"
                class="sim-th-line"
                :class="'lv-' + th.level"
                x1="6" x2="314" :y1="th.y" :y2="th.y"
                :data-testid="'sim-chart-th-' + ti + '-' + thi"
              />
              <polyline :points="chart(t).baseLine" class="sim-line-base" fill="none" :data-testid="'sim-chart-baseline-' + ti" />
              <polyline :points="chart(t).scnLine" class="sim-line-scn" fill="none" :data-testid="'sim-chart-scenario-' + ti" />
              <circle :cx="chart(t).lastBaseX" :cy="chart(t).lastBaseY" r="2.4" class="sim-dot-base" />
              <circle :cx="chart(t).lastScnX" :cy="chart(t).lastScnY" r="2.4" class="sim-dot-scn" />
            </svg>
            <div class="sim-legend">
              <span><i class="sw sw-base"></i>基线</span>
              <span><i class="sw sw-scn"></i>场景</span>
              <span v-if="chart(t).thLines.length"><i class="sw sw-th"></i>阈值</span>
              <span class="grow"></span>
              <span class="mono dim">纵轴 {{ fmtNum(chart(t).lo) }} ~ {{ fmtNum(chart(t).hi) }} {{ t.unit }}</span>
            </div>

            <div class="sim-compare">
              <span>基线终值 <b data-testid="sim-final-baseline">{{ fmtNum(t.compare.finalBaseline) }}</b> {{ t.unit }}</span>
              <span>场景终值 <b data-testid="sim-final-scenario">{{ fmtNum(t.compare.finalScenario) }}</b> {{ t.unit }}</span>
              <span>差值 <b :class="t.compare.finalDelta < 0 ? 'down' : t.compare.finalDelta > 0 ? 'up' : ''">{{ t.compare.finalDelta > 0 ? '+' : '' }}{{ fmtNum(t.compare.finalDelta) }}</b>{{ t.compare.finalDeltaPct !== null ? `（${t.compare.finalDeltaPct > 0 ? '+' : ''}${fmtNum(t.compare.finalDeltaPct)}%）` : '' }}</span>
              <span>最大偏差 <b>{{ fmtNum(t.compare.maxAbsDelta) }}</b> @ 第 {{ t.compare.maxAbsDeltaIndex }} 步</span>
              <span>基线范围 <b>{{ fmtNum(t.compare.baselineMin) }} ~ {{ fmtNum(t.compare.baselineMax) }}</b></span>
              <span>场景范围 <b>{{ fmtNum(t.compare.scenarioMin) }} ~ {{ fmtNum(t.compare.scenarioMax) }}</b></span>
            </div>

            <div v-if="t.compare.crossings.length" class="sim-crossings">
              <div
                v-for="(c, ci) in t.compare.crossings"
                :key="ci"
                class="sim-crossing"
                :class="{ alert: c.alert }"
                :data-testid="'sim-crossing-' + ti + '-' + ci"
                :data-op="c.op"
                :data-threshold="c.threshold"
                :data-level="c.level"
                :data-index="c.index"
                :data-value="c.value"
                :data-baseline="c.baselineValue"
                :data-alert="c.alert ? '1' : '0'"
              >
                <span class="sim-pill" :class="'lv-' + c.level">{{ c.level }}</span>
                <span>
                  场景穿越阈值 <b>{{ c.op === 'gt' ? '>' : '<' }} {{ fmtNum(c.threshold) }}</b>：第 {{ c.index }} 步（{{ fmtTs(c.ts) }}）值 <b>{{ fmtNum(c.value) }}</b>，基线 {{ fmtNum(c.baselineValue) }}
                </span>
                <span class="grow"></span>
                <span class="sim-pill" :class="c.alert ? 'st-bad' : 'st-warn'">{{ c.alert ? '触发 sim.alert' : '基线已越限/同步，不告警' }}</span>
              </div>
            </div>

            <details class="sim-points">
              <summary>逐点数值（{{ t.baseline.length }} 点{{ t.baseline.length > 13 ? '，抽样展示 12 点' : '' }}）</summary>
              <table class="sim-table">
                <thead><tr><th>k</th><th>时刻</th><th>基线</th><th>场景</th><th>Δ</th></tr></thead>
                <tbody>
                  <tr v-for="row in pointRows(t)" :key="row.k">
                    <td>{{ row.k }}</td>
                    <td>{{ fmtTs(row.ts) }}</td>
                    <td>{{ fmtNum(row.baseline) }}</td>
                    <td>{{ fmtNum(row.scenario) }}</td>
                    <td>{{ row.delta > 0 ? '+' : '' }}{{ fmtNum(row.delta) }}</td>
                  </tr>
                </tbody>
              </table>
            </details>
          </div>
        </div>

        <div class="sim-section-label">事件与钩子（{{ selectedRun.events.length }} 事件 · 执行 {{ selectedRun.hooksExecuted }} 次{{ selectedRun.hookFailures ? ` · 失败 ${selectedRun.hookFailures}` : '' }}）</div>
        <div class="sim-events">
          <div
            v-for="ev in selectedRun.events"
            :key="ev.id"
            class="sim-event"
            data-testid="sim-event"
            :data-type="ev.type"
            :data-level="ev.level"
            :data-device="ev.device || ''"
            :data-key="ev.key || ''"
            :data-hooks-ok="ev.hookResults.filter((x) => x.ok).length"
            :data-hooks-failed="ev.hookResults.filter((x) => !x.ok).length"
          >
            <div class="sim-event-head">
              <span class="sim-pill" :class="ev.type === 'sim.alert' ? 'st-bad' : 'st-ok'">{{ ev.type }}</span>
              <span class="sim-pill" :class="'lv-' + ev.level">{{ ev.level }}</span>
              <span class="mono dim">{{ fmtTs(ev.ts) }}</span>
              <b v-if="ev.type === 'sim.alert'">{{ ev.device }} · {{ ev.key }} {{ ev.op === 'gt' ? '>' : '<' }} {{ fmtNum(ev.threshold) }} → {{ fmtNum(ev.value) }} {{ ev.unit || '' }}（基线 {{ fmtNum(ev.baselineValue) }}）</b>
              <b v-else>推演完成 · 预警 {{ ev.value }} 个 · provider {{ ev.provider }}</b>
            </div>
            <div class="sim-event-hooks">
              <span v-if="!ev.hookResults.length" class="dim">未匹配钩子</span>
              <span v-for="(hr, hi) in ev.hookResults" :key="hi" class="sim-chip" :class="hr.ok ? 'ok' : 'fail'">{{ hr.hookName || hr.hookId }} · {{ hr.action }} · {{ hr.ok ? '成功' : '失败' }} · {{ hr.ms }}ms{{ hr.detail ? ' · ' + hr.detail : '' }}</span>
            </div>
          </div>
        </div>
      </template>
      <div v-else class="empty-hint" data-testid="sim-result-empty">尚无推演结果。选择场景后点击「运行推演」：服务端读取 gov_* 现状推演 N 步，与基线逐点对比并输出曲线与数值。</div>

      <div class="sim-section-label">推演历史（{{ runs.length }}）</div>
      <div class="sim-runs">
        <div
          v-for="r in runs"
          :key="r.id"
          class="sim-run"
          :class="{ active: r.id === selectedRunId }"
          data-testid="sim-run-item"
          :data-id="r.id"
          :data-scenario="r.scenarioId"
          :data-provider="r.provider"
          :data-alerts="r.alerts"
          :data-targets="r.targets.length"
          @click="selectRun(r.id)"
        >
          <span class="sim-pill" :class="'pv-' + r.provider">{{ r.provider }}</span>
          <b>{{ r.name }}</b>
          <span v-if="r.alerts" class="sim-pill st-bad">{{ r.alerts }} 预警</span>
          <span class="grow"></span>
          <span class="dim mono">{{ fmtIso(r.createdAt) }} · {{ r.steps }} 步 × {{ r.dtMs }}ms</span>
        </div>
        <div v-if="!runs.length" class="empty-hint">暂无推演记录。运行一次推演后自动保存（data/simulation/runs.json，保留最近 30 条）。</div>
      </div>
    </template>

    <!-- ============ 回放 ============ -->
    <template v-if="sub === 'replay'">
      <div class="sim-actions">
        <label class="sim-inline">设备
          <select v-model="replayDevice" data-testid="sim-replay-device">
            <option v-for="d in deviceOptions" :key="d.deviceName" :value="d.deviceName">{{ d.deviceName }}{{ d.nodeId ? ' → ' + d.nodeId : '（未绑定节点）' }}</option>
          </select>
        </label>
        <label class="sim-inline">测点
          <select v-model="replayKey" data-testid="sim-replay-key">
            <option v-for="k in keyOptions" :key="k" :value="k">{{ k }}</option>
          </select>
        </label>
        <label class="sim-inline">时间窗
          <select v-model.number="replayWindowMs" data-testid="sim-replay-window">
            <option v-for="w in WINDOW_OPTIONS" :key="w.ms" :value="w.ms">{{ w.label }}</option>
          </select>
        </label>
        <button class="primary" data-testid="sim-replay-load" :disabled="busy" @click="loadReplay">{{ busy ? '加载中…' : '加载回放' }}</button>
        <label class="sim-inline"><input type="checkbox" data-testid="sim-replay-3d" :checked="replayLink3d" @change="setLink3d($event.target.checked)" />3D 联动</label>
      </div>

      <div
        v-if="replay && replay.points.length"
        class="sim-replay-box"
        data-testid="sim-replay-box"
        :data-device="replay.device"
        :data-key="replay.key"
        :data-count="replay.count"
        :data-total="replay.total"
        :data-step-ms="replay.stepMs"
        :data-node="replay.binding && replay.binding.nodeId ? replay.binding.nodeId : ''"
        :data-scene="replay.binding && replay.binding.sceneFile ? replay.binding.sceneFile : ''"
        :data-scene-mismatch="sceneMismatch ? '1' : '0'"
      >
        <div v-if="sceneMismatch" class="sim-scene-mismatch" data-testid="sim-replay-scene-mismatch">
          <span>回放绑定节点 <code>{{ replay.binding.nodeId }}</code> 属于场景 <code>{{ replay.binding.sceneFile }}</code>，当前场景为 <code>{{ sceneFileNow }}</code>。</span>
          <button class="small" data-testid="sim-replay-switch-scene" @click="switchReplayScene">切换到 {{ replay.binding.sceneFile }}</button>
        </div>
        <div class="sim-replay-stats">
          <span>点 <b data-testid="sim-replay-count">{{ replay.count }}</b> / 原始 {{ replay.total }}{{ replay.limited ? '（已抽稀）' : '' }}</span>
          <span>步距 <b>{{ replay.stepMs }}</b>ms</span>
          <span>范围 <b>{{ fmtNum(replay.stats.min) }} ~ {{ fmtNum(replay.stats.max) }}</b></span>
          <span>{{ fmtTs(replay.from) }} → {{ fmtTs(replay.to) }}</span>
          <span class="grow"></span>
          <span class="mono dim">节点 {{ replay.binding && replay.binding.nodeId ? replay.binding.nodeId : '未绑定' }} · 场景 {{ replay.binding && replay.binding.sceneFile ? replay.binding.sceneFile : '—' }}</span>
        </div>

        <svg class="sim-chart sim-replay-chart" viewBox="0 0 320 100" preserveAspectRatio="none" data-testid="sim-replay-chart" :data-points="replay.points.length">
          <polyline :points="replayLine.line" class="sim-line-base" fill="none" />
          <line :x1="playhead.cx" :x2="playhead.cx" y1="4" y2="96" class="sim-playhead" />
          <circle :cx="playhead.cx" :cy="playhead.cy" r="3" class="sim-dot-scn" />
        </svg>

        <div class="sim-replay-controls">
          <button class="small" data-testid="sim-replay-play" :disabled="replayState === 'playing'" @click="playReplay">▶ 播放</button>
          <button class="small" data-testid="sim-replay-pause" :disabled="replayState !== 'playing'" @click="pauseReplay">⏸ 暂停</button>
          <button class="small" data-testid="sim-replay-stop" :disabled="replayState === 'idle'" @click="stopReplay">⏹ 停止</button>
          <span class="sim-speed">
            <button v-for="sp in SPEEDS" :key="sp" class="small" :class="{ active: replaySpeed === sp }" :data-testid="'sim-replay-speed-' + sp" @click="setSpeed(sp)">{{ sp }}×</button>
          </span>
          <span class="grow"></span>
          <span class="sim-pill" :class="replayState === 'playing' ? 'st-ok' : replayState === 'paused' ? 'st-warn' : 'st-idle'" data-testid="sim-replay-state" :data-state="replayState">{{ REPLAY_STATE_LABEL[replayState] || replayState }}</span>
        </div>

        <input class="sim-seek" type="range" min="0" :max="replay.points.length - 1" step="1" :value="replayIndex" data-testid="sim-replay-seek" @input="seekReplay" />

        <div
          class="sim-replay-readout mono"
          data-testid="sim-replay-readout"
          :data-index="replayIndex"
          :data-ts="replay.points[replayIndex] ? replay.points[replayIndex].ts : ''"
          :data-value="replay.points[replayIndex] ? replay.points[replayIndex].v : ''"
          :data-cursor-ts="Math.round(cursorTs)"
          :data-state="replayState"
        >
          <span>#{{ replayIndex + 1 }}/{{ replay.count }}</span>
          <span>时刻 {{ fmtTs(replay.points[replayIndex] ? replay.points[replayIndex].ts : 0) }}</span>
          <span>{{ replay.device }} · {{ replay.key }} = <b>{{ fmtNum(replay.points[replayIndex] ? replay.points[replayIndex].v : 0) }}</b></span>
          <span class="grow"></span>
          <span>{{ replayProgressText() }}</span>
        </div>
      </div>
      <div v-else class="empty-hint" data-testid="sim-replay-empty">选择设备 / 测点 / 时间窗后点击「加载回放」：服务端只读拉取历史 gov_* 序列，浏览器按时间轴播放并驱动 3D（橙色回放高亮 + 节点浮动数值标签）。</div>

      <div class="sim-section-label">回放说明</div>
      <div class="sim-replay-help dim">
        <div>· 播放：按真实时间差 × 倍速推进时间游标（时间轴回放，非逐点等间隔）；到末尾自动结束；暂停冻结游标与索引。</div>
        <div>· 3D 联动：读取 <code>data/governance/registry.json</code>（只读）中设备 → 场景节点映射，调用编辑器回放高亮（独立于选中 / gizmo），标签每 250ms 用节点屏幕投影更新位置。</div>
        <div>· 边界：只读 TB <code>gov_*</code>，不回写 TB、不落盘（data/simulation 不变）。</div>
      </div>
    </template>

    <!-- ============ 配置 ============ -->
    <template v-if="sub === 'config'">
      <div class="sim-section-label">仿真 provider（GET/PUT /api/simulation/config）</div>
      <div class="sim-providers">
        <div
          v-for="p in providers"
          :key="p.id"
          class="sim-provider"
          :data-testid="'sim-provider-' + p.id"
          :data-id="p.id"
          :data-kind="p.kind"
          :data-enabled="p.enabled ? '1' : '0'"
          :data-url="p.url || ''"
        >
          <div class="sim-provider-head">
            <span class="sim-pill" :class="'pv-' + p.kind">{{ p.kind }}</span>
            <span class="sim-pill" :class="p.enabled ? 'st-ok' : 'st-idle'">{{ p.enabled ? '已启用' : '未启用' }}</span>
            <b>{{ p.name }}</b>
            <span class="grow"></span>
            <span class="mono dim">{{ p.id }}</span>
          </div>
          <div v-if="p.kind === 'http'" class="sim-provider-meta mono">{{ p.url }} · timeout {{ p.timeoutMs }}ms · 契约 dt-simulation-adapter/v1（仅回环地址；FMU 可经 FMPy 等 HTTP 网关接入）</div>
          <div v-else class="sim-provider-meta mono">内置 6 种模型：thermal / speed / pressure（一阶惯性 y[k+1]=y[k]+dt/τ·(bias+gain·drive−y[k])）、secondOrder（二阶惯性 τ²y″+2ζτy′+(y−target)=0，可超调）、fopdt（一阶 + 纯滞后 delayMs）、pid（闭环 kp/ki/kd 驱动一阶执行器）；输出夹在 [min,max]；基线驱动由 gov_* 现值与近窗斜率反推</div>
        </div>
        <div v-if="!providers.length" class="empty-hint">无 provider（运行 npm run simulation:provision 写入默认 builtin / http）。</div>
      </div>

      <div class="sim-section-label">推演场景（{{ scenarios.length }}）</div>
      <div class="sim-scenarios">
        <div
          v-for="s in scenarios"
          :key="s.id"
          class="sim-scenario"
          :class="{ off: s.enabled === false }"
          data-testid="sim-scenario-card"
          :data-id="s.id"
          :data-provider="s.provider"
          :data-targets="s.targets.length"
          :data-dt="s.dtMs"
          :data-steps="s.steps"
          :data-enabled="s.enabled === false ? '0' : '1'"
        >
          <div class="sim-scenario-head">
            <span class="sim-pill" :class="'pv-' + s.provider">{{ s.provider }}</span>
            <b>{{ s.name }}</b>
            <span class="sim-chip">dt {{ s.dtMs }}ms × {{ s.steps }} 步</span>
            <span class="grow"></span>
            <span class="mono dim">{{ s.id }}</span>
          </div>
          <div class="sim-scenario-desc">{{ s.description || '—' }}</div>
          <div v-for="t in s.targets" :key="t.id" class="sim-target-mini">
            <span class="mono">{{ t.device }} · {{ t.key }}（{{ t.model }} {{ t.unit }}）</span>
            <span class="dim">调整：{{ adjustmentsText(t.adjustments) }}</span>
            <span v-if="t.thresholds && t.thresholds.length" class="dim">阈值：{{ t.thresholds.map((x) => `${x.op === 'gt' ? '>' : '<'}${x.value}(${x.level})`).join(' / ') }}</span>
          </div>
        </div>
        <div v-if="!scenarios.length" class="empty-hint">暂无场景。运行 npm run simulation:provision 写入种子场景，或在下方 JSON 中新增。</div>
      </div>

      <details class="sim-json-box" data-testid="sim-config-box">
        <summary>编辑仿真配置 JSON（PUT /api/simulation/config：defaults / providers / scenarios）</summary>
        <div v-if="configErrors.length || configErrorsJson.length" class="sim-errors" data-testid="sim-config-errors">
          <div v-for="(e, i) in [...configErrors, ...configErrorsJson].slice(0, 10)" :key="i">⚠ {{ e }}</div>
        </div>
        <textarea v-model="configJson" class="mono sim-json" data-testid="sim-config-json" spellcheck="false"></textarea>
        <div class="sim-actions">
          <button class="small primary" data-testid="sim-config-apply" :disabled="busy" @click="applyConfigJson">应用配置 JSON</button>
          <button class="small" data-testid="sim-config-reset" :disabled="busy" @click="resetConfigJson">重置为当前配置</button>
        </div>
      </details>

      <details class="sim-json-box" data-testid="sim-hooks-box">
        <summary>仿真事件钩子（GET/PUT /api/simulation/hooks：sim.alert / sim.run.completed → notify / 回环 webhook）</summary>
        <div v-if="hooks.length" class="sim-hooks">
          <div
            v-for="h in hooks"
            :key="h.id"
            class="sim-hook"
            :class="{ off: !h.enabled }"
            :data-testid="'sim-hook-' + h.id"
            :data-enabled="h.enabled ? '1' : '0'"
            :data-type="h.action.type"
            :data-on="h.on.join(',')"
          >
            <div class="sim-hook-head">
              <span class="sim-pill" :class="'act-' + h.action.type">{{ h.action.type }}</span>
              <b>{{ h.name }}</b>
              <span class="grow"></span>
              <span class="mono dim">{{ h.id }}{{ h.enabled ? '' : ' · 已停用' }}</span>
            </div>
            <div class="sim-hook-meta mono">订阅 {{ h.on.join(' / ') }} · 级别 {{ h.levels.length ? h.levels.join(',') : '全部' }} · 设备 {{ h.devices.length ? h.devices.join(',') : '全部' }} · 场景 {{ h.scenarios.length ? h.scenarios.join(',') : '全部' }}</div>
            <div class="sim-hook-meta mono">{{ h.action.type === 'notify' ? '通知模板：' + h.action.message : 'Webhook：' + h.action.url }}</div>
          </div>
        </div>
        <div v-if="hooksErrors.length" class="sim-errors" data-testid="sim-hooks-errors">
          <div v-for="(e, i) in hooksErrors.slice(0, 10)" :key="i">⚠ {{ e }}</div>
        </div>
        <textarea v-model="hooksJson" class="mono sim-json" data-testid="sim-hooks-json" spellcheck="false"></textarea>
        <div class="sim-actions">
          <button class="small primary" data-testid="sim-hooks-apply" :disabled="busy" @click="applyHooksJson">应用钩子 JSON</button>
          <button class="small" data-testid="sim-hooks-reset" :disabled="busy" @click="resetHooksJson">重置为当前钩子</button>
        </div>
      </details>

      <div class="sim-section-label">仿真通知（{{ notifications.length }}，记于 data/simulation/notifications.json）</div>
      <div class="sim-notifs">
        <div
          v-for="n in notifications"
          :key="n.id"
          class="sim-notif"
          data-testid="sim-notif"
          :data-type="n.type"
          :data-level="n.level"
          :data-device="n.device || ''"
          :data-source="n.source || ''"
          :data-hook="n.hookId || ''"
        >
          <span class="sim-pill" :class="'lv-' + n.level">{{ n.level }}</span>
          <span class="mono dim">{{ fmtIso(n.at) }}</span>
          <span>{{ n.message }}</span>
          <span class="grow"></span>
          <span class="dim mono">{{ n.hookId || '' }}</span>
        </div>
        <div v-if="!notifications.length" class="empty-hint">暂无仿真通知。推演触发 sim.alert 且匹配 notify 钩子时写入（可在 hooks JSON 里加回环 webhook）。</div>
      </div>

      <details class="sim-json-box" data-testid="sim-adapter-doc">
        <summary>外接仿真适配器契约（dt-simulation-adapter/v1）</summary>
        <pre class="sim-pre mono">POST {provider.url}   Content-Type: application/json   X-DT-Simulation-Adapter: v1
请求: { contract, runId, scenarioId, scenarioName, target:{id,device,key,model,unit}, baseTs, dtMs, steps,
        initial, slopePerSec, baseParams:{tau,gain,bias,min,max}, baseDrive, params, adjustments, scenarioDrive,
        baseline: number[steps+1] }
响应: { ok: true, scenario: number[steps+1], meta?: object }   // scenario[0] 必须等于 initial；长度为 steps+1
说明: 仅允许回环地址（127.0.0.1 / localhost）；超时 502 PROVIDER_ERROR；基线始终由内置模型给出，外接仅替换场景曲线。
      FMU/FMI 可经本地 FMPy HTTP 网关封装为上述契约后接入（本项目不引入 FMU 重型依赖）。</pre>
      </details>
    </template>

    <!-- 3D 锚定浮动标签（fixed 定位，跟随节点屏幕投影） -->
    <div
      v-if="sub === 'replay' && showReplayTag && replay.binding && replay.binding.nodeId"
      class="sim-replay-tag"
      data-testid="sim-replay-tag"
      :class="{ off: !tagPos.visible }"
      :style="{ left: tagPos.x + 'px', top: tagPos.y + 'px' }"
      :data-node="replay.binding.nodeId"
      :data-index="replayIndex"
      :data-ts="replay.points[replayIndex] ? replay.points[replayIndex].ts : ''"
      :data-value="replay.points[replayIndex] ? replay.points[replayIndex].v : ''"
      :data-visible="tagPos.visible ? '1' : '0'"
      :data-highlight="editorHighlightOk ? '1' : '0'"
    >
      <span class="tag-node">{{ replay.binding.nodeId }}</span>
      <span class="tag-val">{{ replay.key }} <b>{{ fmtNum(replay.points[replayIndex] ? replay.points[replayIndex].v : 0) }}</b></span>
      <span class="tag-ts">{{ fmtTs(replay.points[replayIndex] ? replay.points[replayIndex].ts : 0) }}</span>
    </div>
  </div>
</template>

<style scoped>
.sim-panel { gap: 8px; }
.sim-subtabs { display: flex; gap: 5px; flex-wrap: wrap; }
.sim-subtabs button {
  display: inline-flex; align-items: center; gap: 5px; padding: 4px 9px; border-radius: 7px;
  border: 1px solid var(--line); background: rgba(10, 22, 34, 0.55); color: var(--text); cursor: pointer; font-size: 12px;
}
.sim-subtabs button.active { border-color: var(--accent); background: rgba(56, 160, 255, 0.14); }
.sim-subtabs .count { font-size: 10px; color: var(--muted); background: rgba(255, 255, 255, 0.06); border-radius: 999px; padding: 0 5px; }
.sim-message { font-size: 12px; padding: 6px 9px; border-radius: 6px; background: rgba(20, 40, 60, 0.6); color: #9fd8ff; word-break: break-word; }
.sim-message.msg-error { color: #ff9d9d; background: rgba(120, 30, 30, 0.25); }
.sim-message.msg-warn { color: #ffd58f; background: rgba(90, 68, 20, 0.28); }
.sim-actions { display: flex; gap: 7px; align-items: center; flex-wrap: wrap; }
.sim-inline { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--muted); }
.sim-section-label { margin-top: 4px; font-size: 11.5px; color: var(--muted); }
.sim-errors { display: flex; flex-direction: column; gap: 2px; font-size: 11.5px; color: #ffb7b7; margin-top: 5px; }
.sim-pill { display: inline-block; flex: none; padding: 1px 6px; border-radius: 999px; font-size: 10.5px; border: 1px solid var(--line); color: var(--muted); white-space: nowrap; }
.sim-pill.st-ok { color: #8fffb0; border-color: rgba(70, 190, 110, 0.5); background: rgba(30, 120, 60, 0.18); }
.sim-pill.st-bad { color: #ff9d9d; border-color: rgba(220, 90, 90, 0.55); background: rgba(140, 40, 40, 0.22); }
.sim-pill.st-warn { color: #ffd58f; border-color: rgba(210, 160, 60, 0.5); background: rgba(160, 110, 20, 0.15); }
.sim-pill.st-idle { color: #9fb3c4; border-color: rgba(140, 160, 180, 0.35); }
.sim-pill.lv-info { color: #8fd0ff; border-color: rgba(80, 170, 255, 0.5); }
.sim-pill.lv-warning { color: #ffd58f; border-color: rgba(210, 160, 60, 0.55); }
.sim-pill.lv-critical { color: #ff9d9d; border-color: rgba(220, 90, 90, 0.6); background: rgba(140, 40, 40, 0.2); }
.sim-pill.pv-builtin { color: #8fffb0; border-color: rgba(70, 190, 110, 0.5); }
.sim-pill.pv-http { color: #d6b3ff; border-color: rgba(160, 110, 255, 0.5); }
.sim-pill.md-thermal { color: #ffb38f; border-color: rgba(230, 130, 80, 0.5); }
.sim-pill.md-speed { color: #8fd0ff; border-color: rgba(80, 170, 255, 0.5); }
.sim-pill.md-pressure { color: #b6ffcf; border-color: rgba(90, 200, 140, 0.5); }
.sim-pill.md-secondOrder { color: #ffd88f; border-color: rgba(230, 180, 80, 0.5); }
.sim-pill.md-fopdt { color: #d7b3ff; border-color: rgba(160, 110, 230, 0.5); }
.sim-pill.md-pid { color: #8ff5e6; border-color: rgba(80, 200, 190, 0.5); }
.sim-pill.act-notify { color: #8fd0ff; border-color: rgba(80, 170, 255, 0.5); }
.sim-pill.act-webhook { color: #d6b3ff; border-color: rgba(160, 110, 255, 0.5); }
.sim-chip { font-size: 10.5px; padding: 1px 6px; border-radius: 999px; border: 1px solid var(--line); color: var(--muted); background: rgba(8, 18, 28, 0.5); word-break: break-all; }
.sim-chip.ok { color: #8fffb0; border-color: rgba(70, 190, 110, 0.45); }
.sim-chip.fail { color: #ff9d9d; border-color: rgba(220, 90, 90, 0.5); }

.sim-scenario-desc { font-size: 11.5px; color: #b9d6ea; word-break: break-word; display: flex; flex-wrap: wrap; gap: 4px 6px; align-items: center; }
.sim-run-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 12px; }
.sim-run-meta { font-size: 10.5px; color: var(--muted); word-break: break-all; }

.sim-targets { display: flex; flex-direction: column; gap: 8px; }
.sim-target { border: 1px solid var(--line); border-radius: 8px; padding: 8px 9px; display: flex; flex-direction: column; gap: 5px; background: rgba(10, 22, 34, 0.45); }
.sim-target-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
.sim-target-head b { font-size: 12px; }
.sim-target-meta { font-size: 10.5px; color: #b9d6ea; word-break: break-all; }

.sim-chart { width: 100%; height: 120px; display: block; background: rgba(6, 13, 21, 0.7); border: 1px solid var(--line); border-radius: 6px; box-sizing: border-box; }
.sim-replay-chart { height: 100px; }
.sim-grid line { stroke: rgba(255, 255, 255, 0.06); stroke-width: 1; vector-effect: non-scaling-stroke; }
.sim-line-base { stroke: #8aa4bb; stroke-width: 1.6; vector-effect: non-scaling-stroke; stroke-linejoin: round; }
.sim-line-scn { stroke: #4fd1ff; stroke-width: 1.9; vector-effect: non-scaling-stroke; stroke-linejoin: round; }
.sim-th-line { stroke: #ffd58f; stroke-width: 1; stroke-dasharray: 4 3; vector-effect: non-scaling-stroke; }
.sim-th-line.lv-critical { stroke: #ff9d9d; }
.sim-dot-base { fill: #8aa4bb; }
.sim-dot-scn { fill: #4fd1ff; }
.sim-playhead { stroke: #ffb347; stroke-width: 1.2; vector-effect: non-scaling-stroke; }
.sim-legend { display: flex; align-items: center; gap: 10px; font-size: 10.5px; color: var(--muted); flex-wrap: wrap; }
.sim-legend .sw { display: inline-block; width: 14px; height: 0; border-top: 2px solid #8aa4bb; margin-right: 4px; vertical-align: middle; }
.sim-legend .sw.sw-scn { border-top-color: #4fd1ff; }
.sim-legend .sw.sw-th { border-top: 1px dashed #ffd58f; }

.sim-compare { display: flex; flex-wrap: wrap; gap: 3px 12px; font-size: 11.5px; color: var(--text); }
.sim-compare b { color: #9fd8ff; font-weight: 600; }
.sim-compare b.up { color: #ff9d9d; }
.sim-compare b.down { color: #8fffb0; }
.sim-crossings { display: flex; flex-direction: column; gap: 4px; }
.sim-crossing { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; border: 1px dashed rgba(210, 160, 60, 0.5); border-radius: 7px; padding: 4px 7px; font-size: 11.5px; background: rgba(60, 45, 12, 0.22); }
.sim-crossing.alert { border-style: solid; border-color: rgba(220, 90, 90, 0.6); background: rgba(110, 30, 30, 0.22); }
.sim-crossing b { color: #9fd8ff; font-weight: 600; }
.sim-points summary { cursor: pointer; font-size: 11.5px; color: var(--muted); }
.sim-table { width: 100%; border-collapse: collapse; font-size: 10.5px; margin-top: 4px; }
.sim-table th, .sim-table td { border-bottom: 1px solid rgba(255, 255, 255, 0.06); padding: 2px 4px; text-align: right; color: #b9d6ea; }
.sim-table th { color: var(--muted); font-weight: 500; }

.sim-events, .sim-runs, .sim-providers, .sim-scenarios, .sim-notifs { display: flex; flex-direction: column; gap: 6px; }
.sim-event { border: 1px solid var(--line); border-radius: 8px; padding: 6px 9px; display: flex; flex-direction: column; gap: 4px; background: rgba(10, 22, 34, 0.45); }
.sim-event-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; font-size: 11.5px; }
.sim-event-head b { font-size: 11.5px; }
.sim-event-hooks { display: flex; flex-wrap: wrap; gap: 4px; }
.sim-run { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; border: 1px solid var(--line); border-radius: 8px; padding: 5px 9px; font-size: 11.5px; background: rgba(10, 22, 34, 0.4); cursor: pointer; }
.sim-run.active { border-color: var(--accent); background: rgba(56, 160, 255, 0.12); }
.sim-run b { font-size: 11.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }

.sim-replay-box { display: flex; flex-direction: column; gap: 6px; border: 1px solid var(--line); border-radius: 8px; padding: 8px 9px; background: rgba(10, 22, 34, 0.45); }
.sim-scene-mismatch { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; border: 1px dashed rgba(210, 160, 60, 0.55); border-radius: 7px; padding: 5px 8px; font-size: 11.5px; color: #ffd58f; background: rgba(60, 45, 12, 0.25); }
.sim-replay-stats { display: flex; flex-wrap: wrap; gap: 3px 12px; font-size: 11.5px; color: var(--text); align-items: center; }
.sim-replay-stats b { color: #9fd8ff; font-weight: 600; }
.sim-replay-controls { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.sim-speed { display: inline-flex; gap: 4px; }
.sim-speed button.active { border-color: var(--accent); background: rgba(56, 160, 255, 0.18); }
.sim-seek { width: 100%; accent-color: #4fd1ff; }
.sim-replay-readout { display: flex; flex-wrap: wrap; gap: 3px 12px; font-size: 11px; color: #cfe2f0; align-items: center; }
.sim-replay-readout b { color: #9fd8ff; }
.sim-replay-help { display: flex; flex-direction: column; gap: 3px; font-size: 11px; }

.sim-replay-tag {
  position: fixed; z-index: 40; pointer-events: none; transform: translate(12px, -50%);
  display: flex; flex-direction: column; gap: 1px; padding: 4px 8px; border-radius: 6px;
  background: rgba(12, 20, 28, 0.9); border: 1px solid #ffb347; color: #ffe2b8;
  font-size: 11px; line-height: 1.35; white-space: nowrap; box-shadow: 0 2px 12px rgba(0, 0, 0, 0.5);
}
.sim-replay-tag.off { opacity: 0.35; }
.sim-replay-tag .tag-node { font-weight: 600; color: #ffb347; }
.sim-replay-tag .tag-val b { color: #fff; font-weight: 600; }
.sim-replay-tag .tag-ts { color: var(--muted); font-size: 10px; }

.sim-provider { border: 1px solid var(--line); border-radius: 8px; padding: 7px 9px; display: flex; flex-direction: column; gap: 3px; background: rgba(10, 22, 34, 0.45); }
.sim-provider-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.sim-provider-head b { font-size: 12px; }
.sim-provider-meta { font-size: 10.5px; color: #b9d6ea; word-break: break-all; }
.sim-scenario { border: 1px solid var(--line); border-radius: 8px; padding: 7px 9px; display: flex; flex-direction: column; gap: 4px; background: rgba(10, 22, 34, 0.45); }
.sim-scenario.off { opacity: 0.62; }
.sim-scenario-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
.sim-scenario-head b { font-size: 12px; }
.sim-target-mini { display: flex; flex-wrap: wrap; gap: 2px 10px; font-size: 11px; color: #b9d6ea; }
.sim-hooks { display: flex; flex-direction: column; gap: 5px; margin-top: 5px; }
.sim-hook { border: 1px solid var(--line); border-radius: 8px; padding: 6px 9px; display: flex; flex-direction: column; gap: 3px; background: rgba(10, 22, 34, 0.45); }
.sim-hook.off { opacity: 0.62; }
.sim-hook-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.sim-hook-head b { font-size: 12px; }
.sim-hook-meta { font-size: 10.5px; color: #b9d6ea; word-break: break-all; }
.sim-notif { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; border: 1px solid var(--line); border-radius: 8px; padding: 5px 9px; font-size: 11.5px; background: rgba(10, 22, 34, 0.4); word-break: break-word; }
.sim-json-box { border: 1px solid var(--line); border-radius: 8px; padding: 6px 9px; background: rgba(8, 18, 28, 0.45); }
.sim-json-box summary { cursor: pointer; font-size: 12px; color: var(--muted); }
.sim-json { width: 100%; box-sizing: border-box; min-height: 200px; margin: 6px 0; padding: 7px 8px; border-radius: 6px; background: #060d15; border: 1px solid var(--line); color: #b9d6ea; font-size: 11px; line-height: 1.5; resize: vertical; }
.sim-pre { margin: 6px 0 0; padding: 7px 8px; border-radius: 6px; background: #060d15; border: 1px solid var(--line); color: #b9d6ea; font-size: 10.5px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; }
</style>
