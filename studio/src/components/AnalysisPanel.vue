<script setup>
// M4 分析面板：告警 / 趋势 / 规则 / 事件
// - 告警：状态机结果（持续中 pending + 活跃 active / 已恢复 resolved 记录），支持状态/级别过滤，「分析一次」触发服务端分析轮次
// - 趋势：关注测点的滑动窗口统计、z-score/突变异常检测与线性外推预测；关注测点 JSON 可编辑
// - 规则：阈值告警规则（设备/测点/条件/阈值/回差/持续时间/级别），启用开关 + JSON 编辑
// - 事件：告警状态迁移事件 + 事件钩子执行结果（通知 / 回环 Webhook / vm 沙箱脚本）+ 通知列表
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

const SUBS = [
  { id: 'alarms', label: '告警' },
  { id: 'trends', label: '趋势' },
  { id: 'rules', label: '规则' },
  { id: 'events', label: '事件' },
];

const sub = ref('alarms');
const message = ref('');
const messageLevel = ref('info');
let msgTimer = null;

const busy = ref(false);
const running = ref(false);

const alarmStatus = ref('all');
const alarmLevel = ref('');
const alarms = ref({ updatedAt: null, lastRun: null, active: 0, total: 0, pending: [], items: [] });

const trends = ref({ updatedAt: null, lastRun: null, items: [] });
const watchDefaults = ref({ windowMs: 60000, expectedIntervalMs: 2000, zThreshold: 3, spikePct: 20, forecastHorizonMs: 10000, minSamples: 5 });
const watchesJson = ref('');
const watchesErrors = ref([]);
const watchCount = ref(0);

const rulesDefaults = ref({ forMs: 0, hysteresis: 0 });
const draftRules = ref([]);
const rulesJson = ref('');
const rulesErrors = ref([]);

const hooks = ref([]);
const hooksJson = ref('');
const hooksErrors = ref([]);
const events = ref([]);
const notifications = ref([]);

const lastRunText = computed(() => {
  const r = alarms.value.lastRun;
  if (!r) return '尚未运行';
  return `上次 ${fmtIso(r.startedAt)} · 评估 ${r.evaluatedPoints} 点 · 触发 ${r.triggered} / 恢复 ${r.resolved} · 活跃 ${r.activeAlarms} · 钩子 ${r.hooksExecuted}${r.hookFailures ? '(失败 ' + r.hookFailures + ')' : ''} · ${r.durationMs}ms`;
});

function subCount(id) {
  if (id === 'alarms') return alarms.value.active + alarms.value.pending.length;
  if (id === 'trends') return trends.value.items.length;
  if (id === 'rules') return draftRules.value.length;
  return events.value.length;
}

function setMsg(text, level = 'info') {
  message.value = text;
  messageLevel.value = level;
  if (msgTimer) clearTimeout(msgTimer);
  if (level !== 'error') {
    msgTimer = setTimeout(() => { if (message.value === text) message.value = ''; }, 5000);
  }
}

function syncDataset() {
  document.body.dataset.anaAlarms = String(alarms.value.active);
  document.body.dataset.anaPending = String(alarms.value.pending.length);
  document.body.dataset.anaAlarmsTotal = String(alarms.value.total);
  document.body.dataset.anaTrends = String(trends.value.items.length);
  document.body.dataset.anaAlarmRules = String(draftRules.value.length);
  document.body.dataset.anaWatches = String(watchCount.value);
  document.body.dataset.anaHooks = String(hooks.value.length);
  document.body.dataset.anaEvents = String(events.value.length);
  document.body.dataset.anaNotifications = String(notifications.value.length);
  document.body.dataset.anaLastRun = alarms.value.updatedAt || '';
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

function prettyRules(rules, defaults) {
  return JSON.stringify({ schemaVersion: 1, defaults, rules }, null, 2);
}
function prettyWatches(watches, defaults) {
  return JSON.stringify({ schemaVersion: 1, defaults, watches }, null, 2);
}
function prettyHooks(list) {
  return JSON.stringify({ schemaVersion: 1, hooks: list }, null, 2);
}

async function loadAlarms() {
  try {
    const params = new URLSearchParams({ status: alarmStatus.value, limit: '200' });
    if (alarmLevel.value) params.set('level', alarmLevel.value);
    const data = await api('/api/analysis/alarms?' + params.toString());
    alarms.value = {
      updatedAt: data.updatedAt || null,
      lastRun: data.lastRun || null,
      active: Number(data.active) || 0,
      total: Number(data.total) || 0,
      pending: Array.isArray(data.pending) ? data.pending : [],
      items: Array.isArray(data.items) ? data.items : [],
    };
    syncDataset();
  } catch (e) {
    setMsg('告警列表加载失败：' + e.message, 'error');
  }
}

async function loadTrends() {
  try {
    const data = await api('/api/analysis/trends');
    trends.value = {
      updatedAt: data.updatedAt || null,
      lastRun: data.lastRun || null,
      items: Array.isArray(data.items) ? data.items : [],
    };
    syncDataset();
  } catch (e) {
    setMsg('趋势指标加载失败：' + e.message, 'error');
  }
}

async function loadRules() {
  try {
    const data = await api('/api/analysis/alarm-rules');
    rulesDefaults.value = data.defaults || rulesDefaults.value;
    const rules = Array.isArray(data.rules) ? data.rules : [];
    draftRules.value = JSON.parse(JSON.stringify(rules));
    rulesJson.value = prettyRules(rules, rulesDefaults.value);
    rulesErrors.value = Array.isArray(data.errors) ? data.errors : [];
    syncDataset();
  } catch (e) {
    setMsg('告警规则加载失败：' + e.message, 'error');
  }
}

async function loadWatches() {
  try {
    const data = await api('/api/analysis/watches');
    watchDefaults.value = data.defaults || watchDefaults.value;
    const watches = Array.isArray(data.watches) ? data.watches : [];
    watchCount.value = watches.length;
    watchesJson.value = prettyWatches(watches, watchDefaults.value);
    watchesErrors.value = Array.isArray(data.errors) ? data.errors : [];
    syncDataset();
  } catch (e) {
    setMsg('关注测点加载失败：' + e.message, 'error');
  }
}

async function loadEvents() {
  try {
    const [ev, nt, hk] = await Promise.all([
      api('/api/analysis/events?limit=100'),
      api('/api/analysis/notifications?limit=100'),
      api('/api/analysis/hooks'),
    ]);
    events.value = Array.isArray(ev.items) ? ev.items : [];
    notifications.value = Array.isArray(nt.items) ? nt.items : [];
    hooks.value = Array.isArray(hk.hooks) ? hk.hooks : [];
    hooksJson.value = prettyHooks(hooks.value);
    hooksErrors.value = Array.isArray(hk.errors) ? hk.errors : [];
    syncDataset();
  } catch (e) {
    setMsg('事件/钩子加载失败：' + e.message, 'error');
  }
}

function switchSub(id) {
  sub.value = id;
  if (id === 'alarms') loadAlarms();
  else if (id === 'trends') { loadTrends(); loadWatches(); }
  else if (id === 'rules') loadRules();
  else if (id === 'events') loadEvents();
}

async function refreshAll() {
  if (busy.value) return;
  busy.value = true;
  try {
    await Promise.all([loadAlarms(), loadTrends(), loadRules(), loadWatches(), loadEvents()]);
    setMsg('已刷新', 'info');
  } finally {
    busy.value = false;
  }
}

async function runNow() {
  if (running.value) return;
  running.value = true;
  setMsg('分析执行中…', 'info');
  try {
    const data = await api('/api/analysis/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trigger: 'studio' }),
    });
    const r = data.run;
    setMsg(`分析完成：告警规则 ${r.enabledAlarmRules} · 评估 ${r.evaluatedPoints} 点 · 触发 ${r.triggered} · 恢复 ${r.resolved} · 活跃 ${r.activeAlarms} · 关注测点 ${r.watchItems} · 钩子 ${r.hooksExecuted}${r.hookFailures ? '(失败 ' + r.hookFailures + ')' : ''} · 事件 ${r.events}（${r.durationMs}ms）`, 'info');
    await Promise.all([loadAlarms(), loadTrends(), loadEvents()]);
  } catch (e) {
    const run = e.data && e.data.run;
    setMsg('分析失败：' + e.message + (run ? `（触发 ${run.triggered} · 缺失 ${run.missingKeys.length}）` : ''), 'error');
    await Promise.all([loadAlarms(), loadTrends()]);
  } finally {
    running.value = false;
  }
}

// ---------------- 告警规则 ----------------
function toggleRule(idx, checked) {
  if (draftRules.value[idx]) draftRules.value[idx].enabled = !!checked;
}

function resetRulesJson() {
  rulesJson.value = prettyRules(draftRules.value, rulesDefaults.value);
  rulesErrors.value = [];
}

async function putRules(doc, okLabel) {
  const data = await api('/api/analysis/alarm-rules', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(doc),
  });
  rulesDefaults.value = data.doc.defaults || rulesDefaults.value;
  const rules = Array.isArray(data.rules) ? data.rules : [];
  draftRules.value = JSON.parse(JSON.stringify(rules));
  rulesJson.value = prettyRules(rules, rulesDefaults.value);
  rulesErrors.value = [];
  setMsg(okLabel, 'info');
  syncDataset();
}

async function saveRulesToggles() {
  if (busy.value) return;
  busy.value = true;
  try {
    await putRules({ schemaVersion: 1, defaults: rulesDefaults.value, rules: draftRules.value }, '告警规则已保存');
  } catch (e) {
    const errs = (e.data && e.data.errors) || [];
    rulesErrors.value = errs;
    setMsg('告警规则保存失败：' + (errs[0] || e.message), 'error');
  } finally {
    busy.value = false;
  }
}

async function applyRulesJson() {
  if (busy.value) return;
  let parsed;
  try { parsed = JSON.parse(rulesJson.value); } catch (e) { setMsg('JSON 解析失败：' + e.message, 'error'); return; }
  busy.value = true;
  try {
    await putRules(parsed, '告警规则已应用');
  } catch (e) {
    const errs = (e.data && e.data.errors) || [];
    rulesErrors.value = errs;
    setMsg('告警规则校验失败：' + (errs[0] || e.message), 'error');
  } finally {
    busy.value = false;
  }
}

// ---------------- 关注测点 ----------------
function resetWatchesJson() {
  loadWatches();
}

async function applyWatchesJson() {
  if (busy.value) return;
  let parsed;
  try { parsed = JSON.parse(watchesJson.value); } catch (e) { setMsg('JSON 解析失败：' + e.message, 'error'); return; }
  busy.value = true;
  try {
    const data = await api('/api/analysis/watches', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(parsed),
    });
    watchDefaults.value = data.doc.defaults || watchDefaults.value;
    const watches = Array.isArray(data.watches) ? data.watches : [];
    watchCount.value = watches.length;
    watchesJson.value = prettyWatches(watches, watchDefaults.value);
    watchesErrors.value = [];
    setMsg(`关注测点已保存（${watches.length} 条），点击「分析一次」刷新指标`, 'info');
    syncDataset();
  } catch (e) {
    const errs = (e.data && e.data.errors) || [];
    watchesErrors.value = errs;
    setMsg('关注测点校验失败：' + (errs[0] || e.message), 'error');
  } finally {
    busy.value = false;
  }
}

// ---------------- 事件钩子 ----------------
function resetHooksJson() {
  hooksJson.value = prettyHooks(hooks.value);
  hooksErrors.value = [];
}

async function applyHooksJson() {
  if (busy.value) return;
  let parsed;
  try { parsed = JSON.parse(hooksJson.value); } catch (e) { setMsg('JSON 解析失败：' + e.message, 'error'); return; }
  busy.value = true;
  try {
    const data = await api('/api/analysis/hooks', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(parsed),
    });
    hooks.value = Array.isArray(data.hooks) ? data.hooks : [];
    hooksJson.value = prettyHooks(hooks.value);
    hooksErrors.value = [];
    setMsg(`事件钩子已保存（${hooks.value.length} 条）`, 'info');
    syncDataset();
  } catch (e) {
    const errs = (e.data && e.data.errors) || [];
    hooksErrors.value = errs;
    setMsg('事件钩子校验失败：' + (errs[0] || e.message), 'error');
  } finally {
    busy.value = false;
  }
}

// ---------------- 展示辅助 ----------------
function pad(x) { return String(x).padStart(2, '0'); }
function fmtIso(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
function fmtTs(ms) {
  if (ms === null || ms === undefined || ms === '') return '—';
  const d = new Date(Number(ms));
  if (Number.isNaN(d.getTime())) return String(ms);
  return fmtIso(d);
}
function fmtMs(ms) {
  if (ms === null || ms === undefined || ms === '') return '—';
  const v = Number(ms);
  if (!Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  if (a < 1000) return Math.round(v) + 'ms';
  if (a < 60000) return (v / 1000).toFixed(1) + 's';
  return Math.floor(v / 60000) + 'm' + Math.round((v % 60000) / 1000) + 's';
}
function fmtNum(v, digits = 3) {
  if (v === null || v === undefined || v === '') return '—';
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  if (Number.isInteger(n)) return String(n);
  return String(Number(n.toFixed(digits)));
}
function fmtSigned(v, digits = 2) {
  if (v === null || v === undefined) return '—';
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return (n > 0 ? '+' : '') + fmtNum(n, digits);
}
function fmtSlope(v) {
  if (v === null || v === undefined) return '—';
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return (n > 0 ? '+' : '') + n.toFixed(4);
}
function condText(r) {
  const t = fmtNum(r.threshold);
  const t2 = fmtNum(r.threshold2);
  if (r.condition === 'gt') return '> ' + t;
  if (r.condition === 'gte') return '≥ ' + t;
  if (r.condition === 'lt') return '< ' + t;
  if (r.condition === 'lte') return '≤ ' + t;
  if (r.condition === 'outside') return `∉ [${t}, ${t2}]`;
  if (r.condition === 'inside') return `∈ [${t}, ${t2}]`;
  return String(r.condition || '');
}
function trendLabel(t) { return t === 'rising' ? '上升' : t === 'falling' ? '下降' : '平稳'; }
function actionLabel(t) { return t === 'notify' ? '通知' : t === 'webhook' ? 'Webhook' : t === 'script' ? '脚本' : String(t); }
function actionDesc(action) {
  if (!action) return '';
  if (action.type === 'notify') return 'notify：' + action.message;
  if (action.type === 'webhook') return 'POST → ' + action.url;
  if (action.type === 'script') return 'script：' + String(action.source || '').replace(/\s+/g, ' ').slice(0, 120) + (String(action.source || '').length > 120 ? '…' : '');
  return String(action.type);
}

onMounted(async () => {
  await Promise.allSettled([loadAlarms(), loadTrends(), loadRules(), loadWatches(), loadEvents()]);
});

onBeforeUnmount(() => {
  if (msgTimer) clearTimeout(msgTimer);
  msgTimer = null;
});
</script>

<template>
  <div class="form-stack ana-panel" data-testid="ana-panel">
    <div class="section-title" style="border-top:0;margin:0;padding:0">
      分析
      <span class="dim">M4 · 告警状态机 / 趋势统计 / 异常检测与预测 / 事件钩子</span>
    </div>
    <div class="hint">
      只读 TB 遥测（<code>gov_*</code> 与原始测点，不回写 TB、不改治理数据）：阈值告警（触发→持续→恢复）、滑动窗口均值/最值/斜率/变化率、z-score 与突变检测、线性外推预测；告警状态迁移事件可驱动通知 / 回环 Webhook / vm 沙箱脚本。数据存于 <code>data/analysis/</code>。
    </div>

    <nav class="ana-subtabs">
      <button
        v-for="t in SUBS"
        :key="t.id"
        :class="{ active: sub === t.id }"
        :data-testid="'ana-sub-' + t.id"
        @click="switchSub(t.id)"
      >{{ t.label }}<span class="count">{{ subCount(t.id) }}</span></button>
    </nav>

    <div v-if="message" class="ana-message" :class="'msg-' + messageLevel" data-testid="ana-message">{{ message }}</div>

    <!-- ============ 告警 ============ -->
    <template v-if="sub === 'alarms'">
      <div class="ana-actions">
        <button class="primary" data-testid="ana-run" :disabled="running" @click="runNow">{{ running ? '分析中…' : '分析一次' }}</button>
        <button class="small" data-testid="ana-refresh" :disabled="busy" @click="refreshAll">刷新</button>
        <label class="ana-inline">状态
          <select v-model="alarmStatus" data-testid="ana-alarm-status-filter" @change="loadAlarms">
            <option value="all">全部</option>
            <option value="active">活跃 active</option>
            <option value="resolved">已恢复 resolved</option>
          </select>
        </label>
        <label class="ana-inline">级别
          <select v-model="alarmLevel" data-testid="ana-alarm-level-filter" @change="loadAlarms">
            <option value="">全部</option>
            <option value="info">info</option>
            <option value="warning">warning</option>
            <option value="critical">critical</option>
          </select>
        </label>
        <span class="grow"></span>
        <span class="dim ana-last-run" data-testid="ana-last-run">{{ lastRunText }}</span>
      </div>

      <div class="ana-stat-line">
        活跃告警 <b data-testid="ana-alarms-active-count">{{ alarms.active }}</b> · 当前列表 <b data-testid="ana-alarms-total">{{ alarms.total }}</b> 条 · 持续中 pending <b data-testid="ana-alarms-pending-count">{{ alarms.pending.length }}</b>
      </div>

      <div class="ana-section-label">持续中（条件已满足，等待持续时间 forMs）</div>
      <div class="ana-pending-list">
        <div
          v-for="p in alarms.pending"
          :key="p.ruleId + '@' + p.device"
          class="ana-pending"
          data-testid="ana-alarm-pending"
          :data-rule="p.ruleId"
          :data-device="p.device"
          :data-key="p.key"
          :data-level="p.level"
          :data-pending-since="p.pendingSinceTs"
          :data-elapsed="p.elapsedMs ?? ''"
        >
          <span class="ana-pill" :class="'lv-' + p.level">{{ p.level }}</span>
          <b>{{ p.ruleName }}</b>
          <span class="mono dim">{{ p.device }} · {{ p.key }} {{ condText(p) }}</span>
          <span class="grow"></span>
          <span class="dim">自 {{ fmtTs(p.pendingSinceTs) }} · 已持续 {{ fmtMs(p.elapsedMs) }} / 需 {{ fmtMs(p.forMs) }}</span>
        </div>
        <div v-if="!alarms.pending.length" class="empty-hint">无持续中的告警。</div>
      </div>

      <div class="ana-section-label">告警记录（新 → 旧）</div>
      <div class="ana-alarm-list">
        <div
          v-for="a in alarms.items"
          :key="a.id"
          class="ana-alarm"
          :class="[a.status, 'lv-' + a.level]"
          data-testid="ana-alarm"
          :data-id="a.id"
          :data-rule="a.ruleId"
          :data-device="a.device"
          :data-key="a.key"
          :data-status="a.status"
          :data-level="a.level"
          :data-triggered-at="a.triggeredAt"
          :data-condition-since="a.conditionSinceTs"
          :data-resolved-at="a.resolvedAt === null || a.resolvedAt === undefined ? '' : a.resolvedAt"
          :data-duration="a.durationMs === null || a.durationMs === undefined ? '' : a.durationMs"
          :data-samples="a.samples"
          :data-triggered-value="a.triggeredValue"
          :data-last-value="a.lastValue"
          :data-resolved-value="a.resolvedValue === null || a.resolvedValue === undefined ? '' : a.resolvedValue"
          :data-peak="a.peakValue"
          :data-min="a.minValue"
        >
          <div class="ana-alarm-head">
            <span class="ana-pill" :class="'lv-' + a.level">{{ a.level }}</span>
            <span class="ana-pill" :class="a.status === 'active' ? 'st-bad' : 'st-ok'">{{ a.status === 'active' ? '活跃 active' : '已恢复 resolved' }}</span>
            <b>{{ a.ruleName }}</b>
            <span class="grow"></span>
            <span class="mono dim">{{ a.id }}</span>
          </div>
          <div class="ana-alarm-flow mono">
            {{ a.device }} · {{ a.key }} {{ condText(a) }}（回差 {{ a.hysteresis }} · 持续 {{ fmtMs(a.forMs) }}）
          </div>
          <div class="ana-alarm-stats">
            <span>触发值 <b>{{ a.triggeredValue }}</b> @ {{ fmtTs(a.triggeredAt) }}（条件起于 {{ fmtTs(a.conditionSinceTs) }}）</span>
            <span>最近值 <b>{{ a.lastValue }}</b></span>
            <span>峰值 <b>{{ a.peakValue }}</b> / 最小 <b>{{ a.minValue }}</b></span>
            <span>样本 {{ a.samples }}</span>
            <span v-if="a.status === 'resolved'">恢复值 <b>{{ a.resolvedValue }}</b> @ {{ fmtTs(a.resolvedAt) }}</span>
            <span>持续 {{ a.status === 'resolved' ? fmtMs(a.durationMs) : '进行中' }}</span>
          </div>
        </div>
        <div v-if="!alarms.items.length" class="empty-hint" data-testid="ana-alarms-empty">暂无告警记录。点击「分析一次」，或运行 npm run analysis:run 启动后台 worker。</div>
      </div>
    </template>

    <!-- ============ 趋势 ============ -->
    <template v-if="sub === 'trends'">
      <div class="ana-actions">
        <button class="small" data-testid="ana-trends-refresh" :disabled="busy" @click="loadTrends">刷新趋势</button>
        <span class="grow"></span>
        <span class="dim">窗口锚定该测点最新点；指标由服务端分析轮次计算（GET /api/analysis/trends）</span>
      </div>

      <div class="ana-trend-list">
        <div
          v-for="t in trends.items"
          :key="t.watchId"
          class="ana-trend"
          :class="{ stale: t.stale, anomaly: t.anomaly }"
          :data-testid="'ana-trend-' + t.watchId"
          :data-watch="t.watchId"
          :data-device="t.device"
          :data-key="t.key"
          :data-count="t.count"
          :data-last="t.lastValue === null ? '' : t.lastValue"
          :data-mean="t.mean === null ? '' : t.mean"
          :data-min="t.min === null ? '' : t.min"
          :data-max="t.max === null ? '' : t.max"
          :data-std="t.std === null ? '' : t.std"
          :data-slope="t.slopePerSec === null ? '' : t.slopePerSec"
          :data-change="t.changePct === null ? '' : t.changePct"
          :data-trend="t.trend"
          :data-z="t.zScore === null ? '' : t.zScore"
          :data-z-anomaly="t.zAnomaly ? '1' : '0'"
          :data-spike="t.spike ? '1' : '0'"
          :data-spikes="t.spikes"
          :data-anomaly="t.anomaly ? '1' : '0'"
          :data-stale="t.stale ? '1' : '0'"
          :data-forecast="t.forecast ? t.forecast.value : ''"
          :data-forecast-ts="t.forecast ? t.forecast.ts : ''"
          :data-forecast-method="t.forecast ? t.forecast.method : ''"
          :data-forecast-ma="t.forecast ? t.forecast.ma : ''"
          :data-window-ms="t.windowMs"
        >
          <div class="ana-trend-head">
            <b>{{ t.name }}</b>
            <span v-if="t.anomaly" class="ana-pill st-bad">异常</span>
            <span v-if="t.zAnomaly" class="ana-pill st-bad">z-score</span>
            <span v-if="t.spike" class="ana-pill st-warn">突变</span>
            <span class="ana-pill" :class="t.stale ? 'st-stale' : 'st-ok'">{{ t.count ? (t.stale ? '陈旧' : '新鲜') : '无数据' }}</span>
            <span class="grow"></span>
            <span class="mono dim">{{ t.device }} · {{ t.key }}</span>
          </div>
          <template v-if="t.count">
            <div class="ana-trend-stats">
              <span>窗口 <b>{{ t.count }}</b> 点</span>
              <span>最新 <b>{{ fmtNum(t.lastValue) }}</b></span>
              <span>均值 <b>{{ fmtNum(t.mean) }}</b></span>
              <span>最小 <b>{{ fmtNum(t.min) }}</b> / 最大 <b>{{ fmtNum(t.max) }}</b></span>
              <span>标准差 {{ fmtNum(t.std) }}</span>
              <span>斜率 <b>{{ fmtSlope(t.slopePerSec) }}</b>/s（{{ trendLabel(t.trend) }}）</span>
              <span>变化率 <b>{{ fmtSigned(t.changePct) }}%</b></span>
            </div>
            <div class="ana-trend-anom">
              <span>z-score <b>{{ t.zScore === null ? '—' : fmtNum(t.zScore, 3) }}</b>（阈值 {{ t.zThreshold }}）{{ t.zAnomaly ? '⚠ 异常' : '正常' }}</span>
              <span>末次跳变 <b>{{ t.lastJumpPct === null ? '—' : fmtSigned(t.lastJumpPct) + '%' }}</b>（阈值 {{ t.spikePct }}%，窗口突变 {{ t.spikes }} 次）{{ t.spike ? '⚠ 突变' : '正常' }}</span>
            </div>
            <div class="ana-trend-meta">
              <span>窗口 {{ Math.round(t.windowMs / 1000) }}s · 期望间隔 {{ t.expectedIntervalMs }}ms · 最新点 {{ fmtTs(t.lastTs) }}（{{ fmtMs(t.ageMs) }}前）</span>
              <span v-if="t.forecast">预测 +{{ Math.round(t.forecast.horizonMs / 1000) }}s → <b>{{ fmtNum(t.forecast.value) }}</b>（{{ t.forecast.method === 'linear' ? '线性外推' : '保持最新值' }} · Δ {{ fmtSigned(t.forecast.deltaPct) }}% · MA5 {{ fmtNum(t.forecast.ma) }}）@ {{ fmtTs(t.forecast.ts) }}</span>
            </div>
          </template>
          <div v-else class="dim small">窗口内无数据（测点未产生数据或治理层尚未输出 gov_*）。</div>
        </div>
        <div v-if="!trends.items.length" class="empty-hint">暂无趋势指标。点击「告警」页的「分析一次」，或在下方编辑关注测点 JSON 后保存。</div>
      </div>

      <details class="ana-json-box" data-testid="ana-watches-box">
        <summary>关注测点 JSON（PUT /api/analysis/watches）</summary>
        <div v-if="watchesErrors.length" class="ana-errors" data-testid="ana-watches-errors">
          <div v-for="(e, i) in watchesErrors.slice(0, 8)" :key="i">⚠ {{ e }}</div>
        </div>
        <textarea v-model="watchesJson" class="mono ana-json" data-testid="ana-watches-json" spellcheck="false"></textarea>
        <div class="ana-actions">
          <button class="small primary" data-testid="ana-watches-apply" :disabled="busy" @click="applyWatchesJson">应用 JSON</button>
          <button class="small" data-testid="ana-watches-reset" :disabled="busy" @click="resetWatchesJson">重置为当前关注测点</button>
          <span class="dim">保存后回到「告警」页点击「分析一次」刷新指标</span>
        </div>
      </details>
    </template>

    <!-- ============ 规则 ============ -->
    <template v-if="sub === 'rules'">
      <div class="ana-actions">
        <button class="small" data-testid="ana-rules-refresh" :disabled="busy" @click="loadRules">刷新规则</button>
        <span class="grow"></span>
        <span class="dim">阈值告警规则（GET/PUT /api/analysis/alarm-rules）· 条件 + 阈值 + 回差 hysteresis + 持续时间 forMs + 级别</span>
      </div>

      <div v-if="rulesErrors.length" class="ana-errors" data-testid="ana-rules-errors">
        <div v-for="(e, i) in rulesErrors.slice(0, 8)" :key="i">⚠ {{ e }}</div>
      </div>

      <div class="ana-rules">
        <div
          v-for="(r, idx) in draftRules"
          :key="r.id"
          class="ana-rule"
          :class="{ off: !r.enabled }"
          :data-testid="'ana-rule-' + r.id"
          :data-enabled="r.enabled ? '1' : '0'"
          :data-level="r.level"
          :data-condition="r.condition"
          :data-device="r.device"
          :data-key="r.key"
          :data-for-ms="r.forMs"
          :data-hysteresis="r.hysteresis"
          :data-threshold="r.threshold"
        >
          <div class="ana-rule-head">
            <label class="check-line">
              <input
                type="checkbox"
                :checked="r.enabled"
                :data-testid="'ana-rule-toggle-' + r.id"
                @change="toggleRule(idx, $event.target.checked)"
              />启用
            </label>
            <span class="ana-pill" :class="'lv-' + r.level">{{ r.level }}</span>
            <b>{{ r.name }}</b>
            <span class="grow"></span>
            <span class="mono dim">{{ r.id }}</span>
          </div>
          <div class="ana-rule-flow mono">{{ r.device }} · {{ r.key }} {{ condText(r) }}</div>
          <div class="ana-rule-chips">
            <span class="ana-chip">持续 forMs {{ r.forMs }}ms</span>
            <span class="ana-chip">回差 {{ r.hysteresis }}</span>
            <span class="ana-chip">级别 {{ r.level }}</span>
            <span class="ana-chip">恢复：{{ r.enabled ? '已启用' : '已停用' }}</span>
          </div>
        </div>
        <div v-if="!draftRules.length" class="empty-hint">暂无告警规则。运行 npm run analysis:provision 写入种子规则，或在下方 JSON 编辑器新增。</div>
      </div>

      <div class="ana-actions">
        <button data-testid="ana-rules-save" :disabled="busy" @click="saveRulesToggles">保存启用状态</button>
        <span class="dim">停用规则不再评估（不留历史告警；状态机水位保留）</span>
      </div>

      <details class="ana-json-box" data-testid="ana-rules-box">
        <summary>高级：直接编辑告警规则 JSON（PUT /api/analysis/alarm-rules）</summary>
        <textarea v-model="rulesJson" class="mono ana-json" data-testid="ana-rules-json" spellcheck="false"></textarea>
        <div class="ana-actions">
          <button class="small" data-testid="ana-rules-apply" :disabled="busy" @click="applyRulesJson">应用 JSON</button>
          <button class="small" data-testid="ana-rules-reset" :disabled="busy" @click="resetRulesJson">重置为当前规则</button>
        </div>
      </details>
    </template>

    <!-- ============ 事件 ============ -->
    <template v-if="sub === 'events'">
      <div class="ana-actions">
        <button class="small" data-testid="ana-events-refresh" :disabled="busy" @click="loadEvents">刷新事件</button>
        <span class="grow"></span>
        <span class="dim">告警状态迁移 → 事件 → 匹配钩子（notify / webhook 仅回环 / vm 沙箱脚本）</span>
      </div>

      <div class="ana-section-label">事件钩子（GET/PUT /api/analysis/hooks）</div>
      <div class="ana-hooks">
        <div
          v-for="h in hooks"
          :key="h.id"
          class="ana-hook"
          :class="{ off: !h.enabled }"
          :data-testid="'ana-hook-' + h.id"
          :data-enabled="h.enabled ? '1' : '0'"
          :data-type="h.action.type"
          :data-on="h.on.join(',')"
        >
          <div class="ana-hook-head">
            <span class="ana-pill" :class="'act-' + h.action.type">{{ actionLabel(h.action.type) }}</span>
            <b>{{ h.name }}</b>
            <span class="grow"></span>
            <span class="mono dim">{{ h.id }}{{ h.enabled ? '' : ' · 已停用' }}</span>
          </div>
          <div class="ana-hook-meta mono">订阅 {{ h.on.join(' / ') }} · 级别 {{ h.levels.length ? h.levels.join(',') : '全部' }} · 规则 {{ h.rules.length ? h.rules.join(',') : '全部' }} · 设备 {{ h.devices.length ? h.devices.join(',') : '全部' }}</div>
          <div class="ana-hook-action mono">{{ actionDesc(h.action) }}</div>
        </div>
        <div v-if="!hooks.length" class="empty-hint">暂无事件钩子。运行 npm run analysis:provision 写入种子钩子。</div>
      </div>

      <details class="ana-json-box" data-testid="ana-hooks-box">
        <summary>事件钩子 JSON（PUT /api/analysis/hooks）</summary>
        <div v-if="hooksErrors.length" class="ana-errors" data-testid="ana-hooks-errors">
          <div v-for="(e, i) in hooksErrors.slice(0, 8)" :key="i">⚠ {{ e }}</div>
        </div>
        <textarea v-model="hooksJson" class="mono ana-json" data-testid="ana-hooks-json" spellcheck="false"></textarea>
        <div class="ana-actions">
          <button class="small primary" data-testid="ana-hooks-apply" :disabled="busy" @click="applyHooksJson">应用 JSON</button>
          <button class="small" data-testid="ana-hooks-reset" :disabled="busy" @click="resetHooksJson">重置为当前钩子</button>
        </div>
      </details>

      <div class="ana-section-label">通知（{{ notifications.length }}）</div>
      <div class="ana-notifs">
        <div
          v-for="n in notifications"
          :key="n.id"
          class="ana-notif"
          data-testid="ana-notif"
          :data-event="n.eventId"
          :data-type="n.type"
          :data-device="n.device"
          :data-rule="n.ruleId || ''"
          :data-source="n.source || ''"
        >
          <span class="ana-pill" :class="'lv-' + n.level">{{ n.level }}</span>
          <span class="mono dim">{{ fmtIso(n.at) }}</span>
          <span>{{ n.message }}</span>
          <span class="grow"></span>
          <span class="dim mono">{{ n.hookId || '' }}</span>
        </div>
        <div v-if="!notifications.length" class="empty-hint">暂无通知。</div>
      </div>

      <div class="ana-section-label">事件（{{ events.length }}）</div>
      <div class="ana-events">
        <div
          v-for="ev in events"
          :key="ev.id"
          class="ana-event"
          data-testid="ana-event"
          :data-id="ev.id"
          :data-type="ev.type"
          :data-level="ev.level"
          :data-rule="ev.ruleId"
          :data-device="ev.device"
          :data-value="ev.value"
          :data-hooks-ok="ev.hookResults.filter((x) => x.ok).length"
          :data-hooks-failed="ev.hookResults.filter((x) => !x.ok).length"
        >
          <div class="ana-event-head">
            <span class="ana-pill" :class="ev.type === 'alarm.triggered' ? 'st-bad' : 'st-ok'">{{ ev.type === 'alarm.triggered' ? '触发 triggered' : '恢复 resolved' }}</span>
            <span class="ana-pill" :class="'lv-' + ev.level">{{ ev.level }}</span>
            <b>{{ ev.ruleName }}</b>
            <span class="mono dim">{{ ev.device }} · {{ ev.key }} = {{ ev.value }}</span>
            <span class="grow"></span>
            <span class="dim">{{ fmtTs(ev.ts) }}</span>
          </div>
          <div class="ana-event-hooks">
            <span v-if="!ev.hookResults.length" class="dim">未匹配钩子</span>
            <span
              v-for="(hr, i) in ev.hookResults"
              :key="i"
              class="ana-chip"
              :class="hr.ok ? 'ok' : 'fail'"
            >{{ hr.hookName || hr.hookId }} · {{ hr.action }} · {{ hr.ok ? '成功' : '失败' }} · {{ hr.ms }}ms{{ hr.detail ? ' · ' + hr.detail : '' }}{{ hr.output ? ' · ' + hr.output : '' }}</span>
          </div>
        </div>
        <div v-if="!events.length" class="empty-hint">暂无事件。告警触发/恢复时由分析轮次产生。</div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.ana-panel { gap: 8px; }
.ana-subtabs { display: flex; gap: 5px; flex-wrap: wrap; }
.ana-subtabs button {
  display: inline-flex; align-items: center; gap: 5px; padding: 4px 9px; border-radius: 7px;
  border: 1px solid var(--line); background: rgba(10, 22, 34, 0.55); color: var(--text); cursor: pointer; font-size: 12px;
}
.ana-subtabs button.active { border-color: var(--accent); background: rgba(56, 160, 255, 0.14); }
.ana-subtabs .count { font-size: 10px; color: var(--muted); background: rgba(255, 255, 255, 0.06); border-radius: 999px; padding: 0 5px; }
.ana-message { font-size: 12px; padding: 6px 9px; border-radius: 6px; background: rgba(20, 40, 60, 0.6); color: #9fd8ff; word-break: break-word; }
.ana-message.msg-error { color: #ff9d9d; background: rgba(120, 30, 30, 0.25); }
.ana-actions { display: flex; gap: 7px; align-items: center; flex-wrap: wrap; }
.ana-inline { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--muted); }
.ana-last-run { font-size: 11px; text-align: right; }
.ana-stat-line { font-size: 12px; color: var(--text); }
.ana-stat-line b { color: #9fd8ff; font-weight: 600; }
.ana-section-label { margin-top: 4px; font-size: 11.5px; color: var(--muted); }
.ana-errors { display: flex; flex-direction: column; gap: 2px; font-size: 11.5px; color: #ffb7b7; }
.ana-pill { display: inline-block; flex: none; padding: 1px 6px; border-radius: 999px; font-size: 10.5px; border: 1px solid var(--line); color: var(--muted); white-space: nowrap; }
.ana-pill.st-ok { color: #8fffb0; border-color: rgba(70, 190, 110, 0.5); background: rgba(30, 120, 60, 0.18); }
.ana-pill.st-bad { color: #ff9d9d; border-color: rgba(220, 90, 90, 0.55); background: rgba(140, 40, 40, 0.22); }
.ana-pill.st-warn { color: #ffd58f; border-color: rgba(210, 160, 60, 0.5); background: rgba(160, 110, 20, 0.15); }
.ana-pill.st-stale { color: #ffd58f; border-color: rgba(210, 160, 60, 0.5); background: rgba(160, 110, 20, 0.15); }
.ana-pill.lv-info { color: #8fd0ff; border-color: rgba(80, 170, 255, 0.5); }
.ana-pill.lv-warning { color: #ffd58f; border-color: rgba(210, 160, 60, 0.55); }
.ana-pill.lv-critical { color: #ff9d9d; border-color: rgba(220, 90, 90, 0.6); background: rgba(140, 40, 40, 0.2); }
.ana-pill.act-notify { color: #8fd0ff; border-color: rgba(80, 170, 255, 0.5); }
.ana-pill.act-webhook { color: #d6b3ff; border-color: rgba(160, 110, 255, 0.5); }
.ana-pill.act-script { color: #8fffb0; border-color: rgba(70, 190, 110, 0.5); }
.ana-pending-list, .ana-alarm-list, .ana-trend-list, .ana-rules, .ana-hooks, .ana-events, .ana-notifs { display: flex; flex-direction: column; gap: 6px; }
.ana-pending { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; border: 1px dashed rgba(210, 160, 60, 0.55); border-radius: 8px; padding: 6px 9px; font-size: 11.5px; background: rgba(60, 45, 12, 0.25); }
.ana-pending b { font-size: 12px; }
.ana-alarm { border: 1px solid var(--line); border-radius: 8px; padding: 7px 9px; display: flex; flex-direction: column; gap: 4px; background: rgba(10, 22, 34, 0.45); }
.ana-alarm.active { border-color: rgba(220, 90, 90, 0.6); }
.ana-alarm-head { display: flex; align-items: center; gap: 6px; min-width: 0; }
.ana-alarm-head b { font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ana-alarm-flow { font-size: 11.5px; color: #b9d6ea; word-break: break-all; }
.ana-alarm-stats { display: flex; flex-wrap: wrap; gap: 3px 12px; font-size: 11.5px; color: var(--text); }
.ana-alarm-stats b { color: #9fd8ff; font-weight: 600; }
.ana-trend { border: 1px solid var(--line); border-radius: 8px; padding: 7px 9px; display: flex; flex-direction: column; gap: 4px; background: rgba(10, 22, 34, 0.45); }
.ana-trend.anomaly { border-color: rgba(220, 90, 90, 0.6); }
.ana-trend.stale { border-color: rgba(210, 160, 60, 0.5); }
.ana-trend-head { display: flex; align-items: center; gap: 6px; min-width: 0; flex-wrap: wrap; }
.ana-trend-head b { font-size: 12px; }
.ana-trend-stats { display: flex; flex-wrap: wrap; gap: 3px 11px; font-size: 11.5px; color: var(--text); }
.ana-trend-stats b { color: #9fd8ff; font-weight: 600; }
.ana-trend-anom { display: flex; flex-wrap: wrap; gap: 3px 12px; font-size: 11.5px; color: #cfe2f0; }
.ana-trend-anom b { color: #ffd58f; font-weight: 600; }
.ana-trend-meta { display: flex; flex-wrap: wrap; gap: 2px 12px; font-size: 10.5px; color: var(--muted); }
.ana-trend-meta b { color: #8fffb0; font-weight: 600; }
.ana-rule { border: 1px solid var(--line); border-radius: 8px; padding: 7px 9px; display: flex; flex-direction: column; gap: 4px; background: rgba(10, 22, 34, 0.45); }
.ana-rule.off { opacity: 0.62; }
.ana-rule-head { display: flex; align-items: center; gap: 6px; min-width: 0; }
.ana-rule-head b { font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ana-rule-flow { font-size: 11.5px; color: #b9d6ea; word-break: break-all; }
.ana-rule-chips { display: flex; flex-wrap: wrap; gap: 4px; }
.ana-chip { font-size: 10.5px; padding: 1px 6px; border-radius: 999px; border: 1px solid var(--line); color: var(--muted); background: rgba(8, 18, 28, 0.5); word-break: break-all; }
.ana-chip.ok { color: #8fffb0; border-color: rgba(70, 190, 110, 0.45); }
.ana-chip.fail { color: #ff9d9d; border-color: rgba(220, 90, 90, 0.5); }
.ana-hook { border: 1px solid var(--line); border-radius: 8px; padding: 7px 9px; display: flex; flex-direction: column; gap: 3px; background: rgba(10, 22, 34, 0.45); }
.ana-hook.off { opacity: 0.62; }
.ana-hook-head { display: flex; align-items: center; gap: 6px; min-width: 0; }
.ana-hook-head b { font-size: 12px; }
.ana-hook-meta { font-size: 10.5px; color: #b9d6ea; word-break: break-all; }
.ana-hook-action { font-size: 10.5px; color: var(--muted); word-break: break-all; }
.ana-event { border: 1px solid var(--line); border-radius: 8px; padding: 7px 9px; display: flex; flex-direction: column; gap: 4px; background: rgba(10, 22, 34, 0.45); }
.ana-event-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; font-size: 11.5px; }
.ana-event-head b { font-size: 12px; }
.ana-event-hooks { display: flex; flex-wrap: wrap; gap: 4px; }
.ana-notif { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; border: 1px solid var(--line); border-radius: 8px; padding: 5px 9px; font-size: 11.5px; background: rgba(10, 22, 34, 0.4); word-break: break-word; }
.ana-json-box { border: 1px solid var(--line); border-radius: 8px; padding: 6px 9px; background: rgba(8, 18, 28, 0.45); }
.ana-json-box summary { cursor: pointer; font-size: 12px; color: var(--muted); }
.ana-json { width: 100%; box-sizing: border-box; min-height: 220px; margin: 6px 0; padding: 7px 8px; border-radius: 6px; background: #060d15; border: 1px solid var(--line); color: #b9d6ea; font-size: 11px; line-height: 1.5; resize: vertical; }
.ana-json-box .ana-errors { margin-top: 5px; }
</style>
