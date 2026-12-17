<script setup>
// M3 数据治理面板：规则 / 质量 / 注册表 / 版本快照
// - 规则：可配置管线（单位换算 → 时间戳对齐 → 异常值 → 死区），保存即版本快照；「治理一次」触发服务端预处理层
// - 质量：观测 / 治理 / 异常率 / 缺失率 / 最后原始时间 / 最后治理值 / 陈旧标记（GET /api/governance/quality，可按 device/key/ruleId 过滤）
// - 注册表：设备 ↔ TB Asset + Contains 关系 ↔ 场景节点 ↔ 模型
// - 版本：scene / rules / registry 快照列表，scene 与 rules 可恢复
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

const SUBS = [
  { id: 'rules', label: '规则' },
  { id: 'quality', label: '质量' },
  { id: 'registry', label: '注册表' },
  { id: 'versions', label: '版本' },
];

const sub = ref('rules');
const message = ref('');
const messageLevel = ref('info');
let msgTimer = null;

const busy = ref(false);
const running = ref(false);

const defaults = ref({ windowMs: 60000, expectedIntervalMs: 2000, outputPrefix: 'gov_' });
const draftRules = ref([]);
const rulesJson = ref('');
const rulesErrors = ref([]);

const quality = ref({ updatedAt: null, lastRun: null, items: [] });
const assets = ref([]);
const devices = ref([]);
const sceneOptions = ref([]);
const assetForm = ref({ code: '', name: '', category: 'equipment', deviceName: '', sceneFile: '', sceneNode: '', modelUrl: '', tags: '' });
const versions = ref([]);
const versionType = ref('');

const qualityItems = computed(() => quality.value.items || []);
const qualityUpdatedText = computed(() => (quality.value.updatedAt ? '更新于 ' + fmtIso(quality.value.updatedAt) : '尚未运行'));
const lastRunText = computed(() => {
  const r = quality.value.lastRun;
  if (!r) return '尚未运行';
  return `上次 ${fmtIso(r.startedAt)} · 写入 ${r.written} 点 · 规则 ${r.rules} · ${r.durationMs}ms`;
});

function subCount(id) {
  if (id === 'rules') return draftRules.value.length;
  if (id === 'quality') return qualityItems.value.length;
  if (id === 'registry') return assets.value.length;
  return versions.value.length;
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
  document.body.dataset.govRules = String(draftRules.value.length);
  document.body.dataset.govQuality = String(qualityItems.value.length);
  document.body.dataset.govAssets = String(assets.value.length);
  document.body.dataset.govVersions = String(versions.value.length);
  document.body.dataset.govLastRun = quality.value.updatedAt || '';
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

async function loadRules() {
  try {
    const data = await api('/api/governance/rules');
    defaults.value = data.defaults || defaults.value;
    const rules = Array.isArray(data.rules) ? data.rules : [];
    draftRules.value = JSON.parse(JSON.stringify(rules));
    rulesJson.value = JSON.stringify({ schemaVersion: 1, defaults: defaults.value, rules }, null, 2);
    rulesErrors.value = Array.isArray(data.errors) ? data.errors : [];
    syncDataset();
  } catch (e) {
    setMsg('规则加载失败：' + e.message, 'error');
  }
}

async function loadQuality() {
  try {
    const data = await api('/api/governance/quality');
    quality.value = {
      updatedAt: data.updatedAt || null,
      lastRun: data.lastRun || null,
      items: Array.isArray(data.items) ? data.items : [],
    };
    syncDataset();
  } catch (e) {
    setMsg('质量统计加载失败：' + e.message, 'error');
  }
}

async function loadRegistry() {
  try {
    const data = await api('/api/governance/registry');
    assets.value = Array.isArray(data.assets) ? data.assets : [];
    syncDataset();
  } catch (e) {
    setMsg('注册表加载失败：' + e.message, 'error');
  }
}

async function loadRegistryMeta() {
  if (!devices.value.length) {
    try { const d = await api('/api/tb/devices'); devices.value = Array.isArray(d.devices) ? d.devices : []; } catch { /* TB 不可用时保留空列表 */ }
  }
  if (!sceneOptions.value.length) {
    try { const s = await api('/api/scenes'); sceneOptions.value = Array.isArray(s.scenes) ? s.scenes : []; } catch { /* ignore */ }
  }
}

async function refreshRegistry() {
  await Promise.all([loadRegistry(), loadRegistryMeta()]);
}

async function loadVersions() {
  try {
    const params = new URLSearchParams({ limit: '100' });
    if (versionType.value) params.set('type', versionType.value);
    const data = await api('/api/governance/versions?' + params.toString());
    versions.value = Array.isArray(data.items) ? data.items : [];
    syncDataset();
  } catch (e) {
    setMsg('版本列表加载失败：' + e.message, 'error');
  }
}

function switchSub(id) {
  sub.value = id;
  if (id === 'rules') loadRules();
  else if (id === 'quality') loadQuality();
  else if (id === 'registry') { loadRegistry(); loadRegistryMeta(); }
  else if (id === 'versions') loadVersions();
}

async function refreshAll() {
  if (busy.value) return;
  busy.value = true;
  try {
    await Promise.all([loadRules(), loadQuality(), loadRegistry(), loadVersions()]);
    setMsg('已刷新', 'info');
  } finally {
    busy.value = false;
  }
}

async function runNow() {
  if (running.value) return;
  running.value = true;
  setMsg('治理执行中…', 'info');
  try {
    const data = await api('/api/governance/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trigger: 'studio' }),
    });
    const r = data.run;
    setMsg(`治理完成：规则 ${r.rules} · 设备 ${r.devices} · 观测 ${r.observed} · 写入 ${r.written} 点 · 异常 ${r.anomaly} · 死区 ${r.deadband}（${r.durationMs}ms）`, 'info');
    await loadQuality();
  } catch (e) {
    const run = e.data && e.data.run;
    setMsg('治理失败：' + e.message + (run ? `（规则 ${run.rules} · 写入 ${run.written}）` : ''), 'error');
    await loadQuality();
  } finally {
    running.value = false;
  }
}

function toggleRule(idx, checked) {
  if (draftRules.value[idx]) draftRules.value[idx].enabled = !!checked;
}

function resetJson() {
  rulesJson.value = JSON.stringify({ schemaVersion: 1, defaults: defaults.value, rules: draftRules.value }, null, 2);
  rulesErrors.value = [];
}

async function putRules(doc, okLabel) {
  const data = await api('/api/governance/rules', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(doc),
  });
  defaults.value = data.doc.defaults || defaults.value;
  const rules = Array.isArray(data.rules) ? data.rules : [];
  draftRules.value = JSON.parse(JSON.stringify(rules));
  rulesJson.value = JSON.stringify({ schemaVersion: 1, defaults: defaults.value, rules }, null, 2);
  rulesErrors.value = [];
  setMsg(data.version ? `${okLabel}，版本快照 ${data.version.id}` : `${okLabel}（内容未变化，未产生新快照）`, 'info');
  syncDataset();
  loadVersions();
}

async function saveToggles() {
  if (busy.value) return;
  busy.value = true;
  try {
    await putRules({ schemaVersion: 1, defaults: defaults.value, rules: draftRules.value }, '规则已保存');
  } catch (e) {
    const errs = (e.data && e.data.errors) || [];
    rulesErrors.value = errs;
    setMsg('规则保存失败：' + (errs[0] || e.message), 'error');
  } finally {
    busy.value = false;
  }
}

async function applyJson() {
  if (busy.value) return;
  let parsed;
  try { parsed = JSON.parse(rulesJson.value); } catch (e) { setMsg('JSON 解析失败：' + e.message, 'error'); return; }
  busy.value = true;
  try {
    await putRules(parsed, '规则已应用');
  } catch (e) {
    const errs = (e.data && e.data.errors) || [];
    rulesErrors.value = errs;
    setMsg('规则校验失败：' + (errs[0] || e.message), 'error');
  } finally {
    busy.value = false;
  }
}

async function submitAsset() {
  if (busy.value) return;
  const f = assetForm.value;
  const payload = {
    code: String(f.code || '').trim(),
    name: String(f.name || '').trim(),
    category: String(f.category || '').trim() || 'equipment',
    deviceName: f.deviceName,
  };
  if (f.sceneFile) payload.scene = { file: f.sceneFile, nodeId: String(f.sceneNode || '').trim() };
  if (String(f.modelUrl || '').trim()) payload.model = { url: String(f.modelUrl).trim() };
  const tags = String(f.tags || '').split(',').map((t) => t.trim()).filter(Boolean);
  if (tags.length) payload.tags = tags;
  busy.value = true;
  try {
    const data = await api('/api/governance/registry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const tb = data.tb || {};
    setMsg(`资产 ${data.asset.code} 已保存（${data.asset.name}）· TB 资产${tb.assetCreated ? '新建' : '复用'} · 关系${tb.relationCreated ? '新建' : '已存在'}${data.version ? ' · 版本 ' + data.version.id : ''}`, 'info');
    await loadRegistry();
    loadVersions();
  } catch (e) {
    setMsg('资产保存失败：' + e.message, 'error');
  } finally {
    busy.value = false;
  }
}

async function removeAsset(a) {
  if (busy.value) return;
  if (!window.confirm(`删除资产映射 ${a.code}（${a.name}）？\n将同时删除 TB 中的 Asset 与 Contains 关系，不可恢复。`)) return;
  busy.value = true;
  try {
    const data = await api(`/api/governance/registry?id=${encodeURIComponent(a.id)}`, { method: 'DELETE' });
    const tb = data.tb || {};
    setMsg(`资产 ${a.code} 已删除（TB 资产${tb.assetDeleted ? '已删' : '未删/不存在'}，关系 ${tb.relationsRemoved || 0} 条）`, 'info');
    await loadRegistry();
    loadVersions();
  } catch (e) {
    setMsg('资产删除失败：' + e.message, 'error');
  } finally {
    busy.value = false;
  }
}

async function restoreVersion(v) {
  if (busy.value) return;
  if (!window.confirm(`恢复 ${typeLabel(v.type)} 版本 ${v.id} → ${v.target}？\n当前内容会被覆盖（恢复动作本身也会记录为新快照）。`)) return;
  busy.value = true;
  try {
    const data = await api('/api/governance/versions/restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: v.id }),
    });
    setMsg(data.skipped ? `已是当前内容（${v.target}），未产生新快照` : `已恢复 ${v.target}（${typeLabel(v.type)}）${data.version ? '，新快照 ' + data.version.id : ''}`, 'info');
    if (v.type === 'rules') { await loadRules(); await loadQuality(); }
    await loadVersions();
  } catch (e) {
    setMsg('恢复失败：' + e.message, 'error');
  } finally {
    busy.value = false;
  }
}

async function deleteVersionRow(v) {
  if (busy.value) return;
  if (!window.confirm(`删除版本快照 ${v.id}（${v.type} · ${v.target}）？`)) return;
  busy.value = true;
  try {
    await api(`/api/governance/versions/${encodeURIComponent(v.id)}`, { method: 'DELETE' });
    setMsg(`版本快照 ${v.id} 已删除`, 'info');
    await loadVersions();
  } catch (e) {
    setMsg('删除快照失败：' + e.message, 'error');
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
function fmtAge(ms) {
  const v = Number(ms) || 0;
  if (v < 1500) return v + 'ms';
  if (v < 90000) return (v / 1000).toFixed(1) + 's';
  if (v < 3600000) return Math.round(v / 60000) + 'min';
  return (v / 3600000).toFixed(1) + 'h';
}
function pct(r) {
  const v = Number(r);
  if (!Number.isFinite(v)) return '—';
  const p = v * 100;
  return (Math.abs(p - Math.round(p)) < 0.05 ? Math.round(p) : p.toFixed(1)) + '%';
}
function fmtBytes(n) {
  const v = Number(n) || 0;
  if (v >= 1024 * 1024) return (v / 1024 / 1024).toFixed(2) + ' MB';
  if (v >= 1024) return (v / 1024).toFixed(1) + ' KB';
  return v + ' B';
}
function typeLabel(t) { return t === 'scene' ? '场景' : t === 'rules' ? '规则' : t === 'registry' ? '注册表' : String(t); }
function stageUnit(r) {
  if (!r.unit) return '无单位换算';
  const { scale, offset, from, to } = r.unit;
  const parts = [];
  if (scale !== 1) parts.push('×' + scale);
  if (offset) parts.push((offset > 0 ? '+' : '') + offset);
  const expr = parts.length ? parts.join(' ') : '×1';
  return `单位 ${expr}${from || to ? ' ' + (from || '?') + '→' + (to || '?') : ''}`;
}
function stageTimestamp(r) {
  if (!r.timestamp) return '不对齐';
  const { bucketMs, skewMs } = r.timestamp;
  return `对齐 ${bucketMs}ms${skewMs ? `（偏移 ${skewMs}ms）` : ''}`;
}
function stageOutlier(r) {
  if (!r.outlier) return '无异常过滤';
  const p = [];
  if (r.outlier.min !== null && r.outlier.min !== undefined) p.push('≥' + r.outlier.min);
  if (r.outlier.max !== null && r.outlier.max !== undefined) p.push('≤' + r.outlier.max);
  if (r.outlier.maxDelta !== null && r.outlier.maxDelta !== undefined) p.push('Δ≤' + r.outlier.maxDelta);
  return '异常 ' + p.join(' ');
}
function stageDeadband(r) {
  if (!r.deadband) return '无死区';
  const p = [];
  if (r.deadband.abs !== null && r.deadband.abs !== undefined) p.push(r.deadband.abs + ' abs');
  if (r.deadband.pct !== null && r.deadband.pct !== undefined) p.push(r.deadband.pct + '%');
  return '死区 ' + p.join(' / ');
}

onMounted(async () => {
  await Promise.allSettled([loadRules(), loadQuality(), loadRegistry(), loadVersions()]);
});

onBeforeUnmount(() => {
  if (msgTimer) clearTimeout(msgTimer);
  msgTimer = null;
});
</script>

<template>
  <div class="form-stack gov-panel" data-testid="gov-panel">
    <div class="section-title" style="border-top:0;margin:0;padding:0">
      数据治理
      <span class="dim">M3 · 服务端预处理层</span>
    </div>
    <div class="hint">
      规则管线：单位换算 → 时间戳对齐 → 异常值过滤 → 死区过滤，结果回写 TB 同设备 <code>gov_&lt;key&gt;</code> 遥测（原始遥测保持不动，可溯源）。
    </div>

    <nav class="gov-subtabs">
      <button
        v-for="t in SUBS"
        :key="t.id"
        :class="{ active: sub === t.id }"
        :data-testid="'gov-sub-' + t.id"
        @click="switchSub(t.id)"
      >{{ t.label }}<span class="count">{{ subCount(t.id) }}</span></button>
    </nav>

    <div v-if="message" class="gov-message" :class="'msg-' + messageLevel" data-testid="gov-message">{{ message }}</div>

    <!-- ============ 规则 ============ -->
    <template v-if="sub === 'rules'">
      <div class="gov-actions">
        <button class="primary" data-testid="gov-run" :disabled="running" @click="runNow">{{ running ? '治理中…' : '治理一次' }}</button>
        <button class="small" data-testid="gov-refresh" :disabled="busy" @click="refreshAll">刷新</button>
        <span class="grow"></span>
        <span class="dim gov-last-run" data-testid="gov-last-run">{{ lastRunText }}</span>
      </div>

      <div v-if="rulesErrors.length" class="gov-errors" data-testid="gov-rules-errors">
        <div v-for="(e, i) in rulesErrors.slice(0, 8)" :key="i">⚠ {{ e }}</div>
      </div>

      <div class="gov-rules">
        <div
          v-for="(r, idx) in draftRules"
          :key="r.id"
          class="gov-rule"
          :class="{ off: !r.enabled }"
          :data-testid="'gov-rule-' + r.id"
          :data-enabled="r.enabled ? '1' : '0'"
        >
          <div class="gov-rule-head">
            <label class="check-line">
              <input
                type="checkbox"
                :checked="r.enabled"
                :data-testid="'gov-rule-toggle-' + r.id"
                @change="toggleRule(idx, $event.target.checked)"
              />启用
            </label>
            <b>{{ r.name }}</b>
            <span class="grow"></span>
            <span class="mono dim">{{ r.id }}</span>
          </div>
          <div class="gov-rule-flow mono">
            <span>{{ r.device }}</span> · <span>{{ r.key }}</span> → <span class="gov-out">{{ r.outputKey }}</span>
          </div>
          <div class="gov-rule-stages">
            <span class="gov-chip">{{ stageUnit(r) }}</span>
            <span class="gov-chip">{{ stageTimestamp(r) }}</span>
            <span class="gov-chip">{{ stageOutlier(r) }}</span>
            <span class="gov-chip">{{ stageDeadband(r) }}</span>
            <span class="gov-chip">窗口 {{ Math.round(r.windowMs / 1000) }}s / 期望 {{ r.expectedIntervalMs }}ms</span>
          </div>
        </div>
        <div v-if="!draftRules.length" class="empty-hint">暂无规则。运行 npm run governance:provision 写入种子规则，或在下方 JSON 编辑器中新增。</div>
      </div>

      <div class="gov-actions">
        <button data-testid="gov-rules-save" :disabled="busy" @click="saveToggles">保存启用状态</button>
        <span class="dim">保存后自动记录规则版本快照</span>
      </div>

      <details class="gov-json-box">
        <summary>高级：直接编辑规则 JSON（PUT /api/governance/rules）</summary>
        <textarea v-model="rulesJson" class="mono gov-json" data-testid="gov-rules-json" spellcheck="false"></textarea>
        <div class="gov-actions">
          <button class="small" data-testid="gov-rules-apply" :disabled="busy" @click="applyJson">应用 JSON</button>
          <button class="small" :disabled="busy" @click="resetJson">重置为当前规则</button>
        </div>
      </details>
    </template>

    <!-- ============ 质量 ============ -->
    <template v-if="sub === 'quality'">
      <div class="gov-actions">
        <button class="small" data-testid="gov-quality-refresh" @click="loadQuality">刷新质量</button>
        <span class="grow"></span>
        <span class="dim" data-testid="gov-quality-updated">{{ qualityUpdatedText }}</span>
      </div>
      <div class="gov-quality-list">
        <div
          v-for="q in qualityItems"
          :key="q.ruleId + '@' + q.device"
          class="gov-q-row"
          :class="{ stale: q.stale }"
          data-testid="gov-quality-row"
          :data-rule="q.ruleId"
          :data-device="q.device"
          :data-key="q.key"
          :data-output="q.outputKey"
          :data-expected="q.expected"
          :data-observed="q.observed"
          :data-governed="q.governed"
          :data-anomaly="q.anomaly"
          :data-deadband="q.deadband"
          :data-aligned="q.aligned"
          :data-deduped="q.deduped"
          :data-missing="q.missing"
          :data-missing-rate="q.missingRate"
          :data-anomaly-rate="q.anomalyRate"
          :data-deadband-rate="q.deadbandRate"
          :data-stale="q.stale ? '1' : '0'"
          :data-last-raw="q.lastRawTs === null || q.lastRawTs === undefined ? '' : q.lastRawTs"
          :data-last-governed-ts="q.lastGovernedTs === null || q.lastGovernedTs === undefined ? '' : q.lastGovernedTs"
          :data-last-governed-value="q.lastGovernedValue === null || q.lastGovernedValue === undefined ? '' : q.lastGovernedValue"
        >
          <div class="gov-q-head">
            <b>{{ q.ruleName }}</b>
            <span class="gov-pill" :class="q.stale ? 'st-stale' : 'st-ok'">{{ q.stale ? '陈旧' : '新鲜' }}</span>
            <span class="grow"></span>
            <span class="mono dim">{{ q.device }} · {{ q.key }} → {{ q.outputKey }}</span>
          </div>
          <div class="gov-q-stats">
            <span>观测 <b>{{ q.observed }}</b>/{{ q.expected }}</span>
            <span>治理 <b>{{ q.governed }}</b></span>
            <span>异常率 <b>{{ pct(q.anomalyRate) }}</b></span>
            <span>缺失率 <b>{{ pct(q.missingRate) }}</b></span>
            <span>死区 {{ q.deadband }}</span>
            <span>对齐 {{ q.aligned }} · 去重 {{ q.deduped }}</span>
          </div>
          <div class="gov-q-meta">
            <span>最后原始：{{ q.lastRawTs ? fmtTs(q.lastRawTs) + (q.ageMs !== null && q.ageMs !== undefined ? '（' + fmtAge(q.ageMs) + '前）' : '') : '—' }}</span>
            <span>最后治理：{{ q.lastGovernedTs ? fmtTs(q.lastGovernedTs) + ' = ' + (q.lastGovernedValue === null || q.lastGovernedValue === undefined ? '—' : q.lastGovernedValue) : '—' }}</span>
          </div>
        </div>
        <div v-if="!qualityItems.length" class="empty-hint">暂无质量统计。点击「规则」页的「治理一次」，或运行 npm run governance:run 启动后台 worker。</div>
      </div>
    </template>

    <!-- ============ 注册表 ============ -->
    <template v-if="sub === 'registry'">
      <div class="gov-actions">
        <button class="small" data-testid="gov-registry-refresh" @click="refreshRegistry">刷新注册表</button>
        <span class="grow"></span>
        <span class="dim">TB 原生：Asset（name=code, type=equipment）+ Contains 关系</span>
      </div>
      <div class="gov-assets">
        <div
          v-for="a in assets"
          :key="a.id"
          class="gov-asset"
          :data-testid="'gov-asset-' + a.id"
          :data-code="a.code"
          :data-device="a.deviceName"
          :data-tb-asset="a.tbAssetId || ''"
        >
          <div class="gov-asset-head">
            <b>{{ a.name }}</b>
            <span class="mono gov-code">{{ a.code }}</span>
            <span class="gov-pill">{{ a.category }}</span>
            <span class="grow"></span>
            <button class="small danger" :data-testid="'gov-asset-del-' + a.id" :disabled="busy" @click="removeAsset(a)">删除</button>
          </div>
          <div class="gov-asset-map mono">
            <div>设备：{{ a.deviceName }}</div>
            <div>场景：{{ a.scene ? a.scene.file + ' # ' + a.scene.nodeId : '—' }}</div>
            <div>模型：{{ a.model ? a.model.url + ' (' + a.model.format + ')' : '—' }}</div>
            <div class="dim">TB 资产：{{ a.tbAssetId || '—' }}{{ a.tags && a.tags.length ? ' · 标签 ' + a.tags.join(', ') : '' }}</div>
          </div>
        </div>
        <div v-if="!assets.length" class="empty-hint">暂无资产映射。运行 npm run governance:provision 写入种子资产，或在下方新增。</div>
      </div>

      <div class="gov-subhead">新增 / 更新资产映射（标识 = code；保存时同步 TB 资产与关系）</div>
      <div class="field-row">
        <label>code</label>
        <input v-model="assetForm.code" class="mono" data-testid="gov-asset-code" placeholder="AST-MOTOR-01" spellcheck="false" />
        <label>名称</label>
        <input v-model="assetForm.name" data-testid="gov-asset-name" placeholder="1# 电机" />
      </div>
      <div class="field-row">
        <label>类别</label>
        <input v-model="assetForm.category" data-testid="gov-asset-category" placeholder="equipment" />
        <label>TB 设备</label>
        <select v-model="assetForm.deviceName" data-testid="gov-asset-device">
          <option value="">— 选择设备 —</option>
          <option v-for="d in devices" :key="d.id" :value="d.name">{{ d.name }}</option>
          <option v-if="assetForm.deviceName && !devices.some((d) => d.name === assetForm.deviceName)" :value="assetForm.deviceName">{{ assetForm.deviceName }}</option>
        </select>
      </div>
      <div class="field-row">
        <label>场景文件</label>
        <select v-model="assetForm.sceneFile" data-testid="gov-asset-scene-file">
          <option value="">— 无 —</option>
          <option v-for="f in sceneOptions" :key="f" :value="f">{{ f }}</option>
          <option v-if="assetForm.sceneFile && !sceneOptions.includes(assetForm.sceneFile)" :value="assetForm.sceneFile">{{ assetForm.sceneFile }}</option>
        </select>
        <label>节点</label>
        <input v-model="assetForm.sceneNode" class="mono" data-testid="gov-asset-scene-node" placeholder="motor01" spellcheck="false" />
      </div>
      <div class="field-row">
        <label>模型 URL</label>
        <input v-model="assetForm.modelUrl" class="mono grow" data-testid="gov-asset-model" placeholder="/models/m2-impeller.stl（可选）" spellcheck="false" />
      </div>
      <div class="field-row">
        <label>标签</label>
        <input v-model="assetForm.tags" class="grow" data-testid="gov-asset-tags" placeholder="逗号分隔，如 gateway,modbus" />
      </div>
      <div class="gov-actions">
        <button class="primary" data-testid="gov-asset-add" :disabled="busy" @click="submitAsset">保存资产映射</button>
      </div>
    </template>

    <!-- ============ 版本 ============ -->
    <template v-if="sub === 'versions'">
      <div class="gov-actions">
        <label class="gov-inline">类型
          <select v-model="versionType" data-testid="gov-ver-filter" @change="loadVersions">
            <option value="">全部</option>
            <option value="scene">场景 scene</option>
            <option value="rules">规则 rules</option>
            <option value="registry">注册表 registry</option>
          </select>
        </label>
        <button class="small" data-testid="gov-versions-refresh" @click="loadVersions">刷新版本</button>
        <span class="grow"></span>
        <span class="dim">保留最近 100 条 · 相同内容不重复记录</span>
      </div>
      <div class="gov-versions">
        <div
          v-for="v in versions"
          :key="v.id"
          class="gov-ver"
          :data-testid="'gov-ver-' + v.id"
          :data-id="v.id"
          :data-type="v.type"
          :data-target="v.target"
          :data-sha="v.sha256"
        >
          <div class="gov-ver-head">
            <span class="gov-pill" :class="'vt-' + v.type">{{ typeLabel(v.type) }}</span>
            <b class="mono gov-ver-target">{{ v.target }}</b>
            <span class="grow"></span>
            <span class="dim">{{ fmtIso(v.ts) }}</span>
          </div>
          <div class="gov-ver-summary">{{ v.summary }}</div>
          <div class="gov-ver-meta mono dim">
            {{ v.id }} · {{ fmtBytes(v.bytes) }} · {{ v.actor || '—' }} · sha {{ String(v.sha256 || '').slice(0, 10) }}
          </div>
          <div class="gov-ver-actions">
            <button
              v-if="v.type === 'scene' || v.type === 'rules'"
              class="small"
              :data-testid="'gov-ver-restore-' + v.id"
              :disabled="busy"
              @click="restoreVersion(v)"
            >恢复此版本</button>
            <span v-else class="dim">仅留痕（注册表恢复需同步 TB 资产）</span>
            <span class="grow"></span>
            <button class="small danger" :data-testid="'gov-ver-del-' + v.id" :disabled="busy" @click="deleteVersionRow(v)">删除</button>
          </div>
        </div>
        <div v-if="!versions.length" class="empty-hint">暂无版本快照。场景保存（自动）、保存规则或变更注册表后自动记录。</div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.gov-panel { gap: 8px; }
.gov-subtabs { display: flex; gap: 5px; flex-wrap: wrap; }
.gov-subtabs button {
  display: inline-flex; align-items: center; gap: 5px; padding: 4px 9px; border-radius: 7px;
  border: 1px solid var(--line); background: rgba(10, 22, 34, 0.55); color: var(--text); cursor: pointer; font-size: 12px;
}
.gov-subtabs button.active { border-color: var(--accent); background: rgba(56, 160, 255, 0.14); }
.gov-subtabs .count { font-size: 10px; color: var(--muted); background: rgba(255, 255, 255, 0.06); border-radius: 999px; padding: 0 5px; }
.gov-message { font-size: 12px; padding: 6px 9px; border-radius: 6px; background: rgba(20, 40, 60, 0.6); color: #9fd8ff; word-break: break-word; }
.gov-message.msg-error { color: #ff9d9d; background: rgba(120, 30, 30, 0.25); }
.gov-actions { display: flex; gap: 7px; align-items: center; flex-wrap: wrap; }
.gov-last-run { font-size: 11px; text-align: right; }
.gov-errors { display: flex; flex-direction: column; gap: 2px; font-size: 11.5px; color: #ffb7b7; }
.gov-rules { display: flex; flex-direction: column; gap: 6px; }
.gov-rule { border: 1px solid var(--line); border-radius: 8px; padding: 7px 9px; display: flex; flex-direction: column; gap: 4px; background: rgba(10, 22, 34, 0.45); }
.gov-rule.off { opacity: 0.62; }
.gov-rule-head { display: flex; align-items: center; gap: 7px; min-width: 0; }
.gov-rule-head b { font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.gov-rule-flow { font-size: 11.5px; color: #b9d6ea; word-break: break-all; }
.gov-rule-flow .gov-out { color: #8fffb0; }
.gov-rule-stages { display: flex; flex-wrap: wrap; gap: 4px; }
.gov-chip { font-size: 10.5px; padding: 1px 6px; border-radius: 999px; border: 1px solid var(--line); color: var(--muted); background: rgba(8, 18, 28, 0.5); }
.gov-json-box { border: 1px solid var(--line); border-radius: 8px; padding: 6px 9px; background: rgba(8, 18, 28, 0.45); }
.gov-json-box summary { cursor: pointer; font-size: 12px; color: var(--muted); }
.gov-json { width: 100%; box-sizing: border-box; min-height: 220px; margin: 6px 0; padding: 7px 8px; border-radius: 6px; background: #060d15; border: 1px solid var(--line); color: #b9d6ea; font-size: 11px; line-height: 1.5; resize: vertical; }
.gov-quality-list { display: flex; flex-direction: column; gap: 6px; }
.gov-q-row { border: 1px solid var(--line); border-radius: 8px; padding: 7px 9px; display: flex; flex-direction: column; gap: 4px; background: rgba(10, 22, 34, 0.45); }
.gov-q-row.stale { border-color: rgba(210, 160, 60, 0.55); }
.gov-q-head { display: flex; align-items: center; gap: 6px; min-width: 0; }
.gov-q-head b { font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.gov-q-stats { display: flex; flex-wrap: wrap; gap: 4px 10px; font-size: 11.5px; color: var(--text); }
.gov-q-stats b { color: #9fd8ff; font-weight: 600; }
.gov-q-meta { display: flex; flex-wrap: wrap; gap: 2px 12px; font-size: 10.5px; color: var(--muted); }
.gov-pill { display: inline-block; flex: none; padding: 1px 6px; border-radius: 999px; font-size: 10.5px; border: 1px solid var(--line); color: var(--muted); }
.gov-pill.st-ok { color: #8fffb0; border-color: rgba(70, 190, 110, 0.5); background: rgba(30, 120, 60, 0.18); }
.gov-pill.st-stale { color: #ffd58f; border-color: rgba(210, 160, 60, 0.5); background: rgba(160, 110, 20, 0.15); }
.gov-pill.vt-scene { color: #8fd0ff; border-color: rgba(80, 170, 255, 0.5); }
.gov-pill.vt-rules { color: #d6b3ff; border-color: rgba(160, 110, 255, 0.5); }
.gov-pill.vt-registry { color: #8fffb0; border-color: rgba(70, 190, 110, 0.5); }
.gov-subhead { margin-top: 4px; font-size: 11.5px; color: var(--muted); }
.gov-assets { display: flex; flex-direction: column; gap: 6px; }
.gov-asset { border: 1px solid var(--line); border-radius: 8px; padding: 7px 9px; display: flex; flex-direction: column; gap: 4px; background: rgba(10, 22, 34, 0.45); }
.gov-asset-head { display: flex; align-items: center; gap: 6px; min-width: 0; }
.gov-asset-head b { font-size: 12px; }
.gov-code { font-size: 11px; color: #9fd8ff; }
.gov-asset-map { font-size: 11px; color: #b9d6ea; display: flex; flex-direction: column; gap: 1px; word-break: break-all; }
.gov-inline { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--muted); }
.gov-versions { display: flex; flex-direction: column; gap: 6px; }
.gov-ver { border: 1px solid var(--line); border-radius: 8px; padding: 7px 9px; display: flex; flex-direction: column; gap: 3px; background: rgba(10, 22, 34, 0.45); }
.gov-ver-head { display: flex; align-items: center; gap: 6px; min-width: 0; }
.gov-ver-target { font-size: 11.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.gov-ver-summary { font-size: 11.5px; color: var(--text); word-break: break-word; }
.gov-ver-meta { font-size: 10px; word-break: break-all; }
.gov-ver-actions { display: flex; align-items: center; gap: 7px; margin-top: 2px; }
</style>
