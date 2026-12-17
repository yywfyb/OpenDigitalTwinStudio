<script setup>
// P4-M6：发布中心（Web 静态导出 v1）
// - 目标：Web（EXE / Android / iOS 后续接入）
// - 构建任务后台队列（并发 1），实时日志轮询；历史记录支持下载 / 删除
// - 服务地址由表单注入 runtime-config.json，不写死在产物里
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { state as studioState } from '../editor/store.js';

const TARGETS = [
  { id: 'web', label: 'Web', hint: '静态包 / zip', enabled: true },
  { id: 'exe', label: 'EXE', hint: '后续接入', enabled: false },
  { id: 'android', label: 'Android', hint: '后续接入', enabled: false },
  { id: 'ios', label: 'iOS', hint: '后续接入', enabled: false },
];
const STATUS_LABEL = { pending: '排队中', running: '构建中', success: '成功', failed: '失败' };

const target = ref('web');
const scene = ref('');
const version = ref('1.0.0');
const name = ref('OpenDigitalTwinStudio 大屏');
const tbRest = ref('http://localhost:8080');
const tbWs = ref('ws://localhost:8080/api/ws');
const mqttWs = ref('');
const studioBase = ref('');
const aiBase = ref('');
const demo = ref(false);
const includeAssets = ref(true);

const jobs = ref([]);
const selectedId = ref('');
const logText = ref('');
const message = ref('');
const messageLevel = ref('info');
const loading = ref(false);
let timer = null;

const active = computed(() => jobs.value.some((j) => j.status === 'running' || j.status === 'pending'));
const selectedJob = computed(() => jobs.value.find((j) => j.id === selectedId.value) || null);
const sceneOptions = computed(() => {
  const list = [...(studioState.sceneList || [])];
  if (studioState.file && studioState.file.endsWith('.json') && !list.includes(studioState.file)) list.unshift(studioState.file);
  return list;
});

function formatSize(n) {
  const v = Number(n) || 0;
  if (v >= 1024 * 1024) return (v / 1024 / 1024).toFixed(2) + ' MB';
  if (v >= 1024) return (v / 1024).toFixed(1) + ' KB';
  return v ? v + ' B' : '—';
}
function formatTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (x) => String(x).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
function setMsg(text, level = 'info') {
  message.value = text;
  messageLevel.value = level;
  if (level !== 'error') {
    setTimeout(() => {
      if (message.value === text) message.value = '';
    }, 4000);
  }
}

function syncDataset() {
  document.body.dataset.releases = String(jobs.value.length);
  document.body.dataset.releaseStatus = selectedJob.value?.status || '';
  document.body.dataset.releaseId = selectedJob.value?.id || '';
}

async function refreshJobs() {
  try {
    const res = await fetch('/api/releases', { cache: 'no-store' });
    const data = await res.json();
    if (!data.ok) return;
    const prev = new Map(jobs.value.map((j) => [j.id, j.status]));
    jobs.value = Array.isArray(data.jobs) ? data.jobs : [];
    if (!selectedId.value || !jobs.value.some((j) => j.id === selectedId.value)) {
      selectedId.value = jobs.value[0]?.id || '';
    }
    const cur = selectedJob.value;
    const before = cur ? prev.get(cur.id) : '';
    if (cur && (cur.status === 'running' || cur.status === 'pending' || before === 'running' || before === 'pending')) {
      await refreshLog();
    }
    syncDataset();
  } catch { /* 轮询失败静默，下一轮重试 */ }
}

async function refreshLog() {
  const job = selectedJob.value;
  if (!job) {
    logText.value = '';
    return;
  }
  try {
    const res = await fetch(`/api/releases/log?id=${encodeURIComponent(job.id)}`, { cache: 'no-store' });
    const data = await res.json();
    if (data.ok) logText.value = data.log || '';
  } catch { /* 下一轮重试 */ }
}

async function build() {
  if (loading.value) return;
  loading.value = true;
  message.value = '';
  try {
    const payload = {
      target: target.value,
      scene: scene.value,
      version: version.value.trim(),
      name: name.value.trim(),
      tbRest: tbRest.value.trim(),
      tbWs: tbWs.value.trim(),
      mqttWs: mqttWs.value.trim(),
      studioBase: studioBase.value.trim(),
      aiBase: aiBase.value.trim(),
      demo: demo.value,
      includeAssets: includeAssets.value,
    };
    const res = await fetch('/api/releases', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({ ok: false, error: `响应解析失败（HTTP ${res.status}）` }));
    if (!res.ok || !data.ok) {
      setMsg(data.error || `提交失败（HTTP ${res.status}）`, 'error');
      return;
    }
    selectedId.value = data.job.id;
    jobs.value = [data.job, ...jobs.value.filter((j) => j.id !== data.job.id)];
    logText.value = '';
    setMsg('发布任务已提交，构建中…', 'info');
    syncDataset();
    refreshLog();
  } catch (e) {
    setMsg('提交失败：' + (e && e.message ? e.message : String(e)), 'error');
  } finally {
    loading.value = false;
  }
}

function selectJob(job) {
  selectedId.value = job.id;
  refreshLog();
  syncDataset();
}

function download(job) {
  const a = document.createElement('a');
  a.href = job.downloadUrl || `/api/releases/download?id=${encodeURIComponent(job.id)}`;
  a.download = '';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

async function remove(job) {
  if (job.status === 'running') {
    setMsg('任务正在构建，暂不能删除', 'error');
    return;
  }
  if (!window.confirm(`删除发布记录 ${job.id}？\n将同时删除产物 zip / 目录 / 日志，不可恢复。`)) return;
  try {
    const res = await fetch(`/api/releases?id=${encodeURIComponent(job.id)}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      setMsg(data.error || `删除失败（HTTP ${res.status}）`, 'error');
      return;
    }
    setMsg('已删除发布记录', 'info');
    await refreshJobs();
  } catch (e) {
    setMsg('删除失败：' + (e && e.message ? e.message : String(e)), 'error');
  }
}

function tick() {
  if (!active.value && !selectedJob.value) {
    // 面板空闲时降频刷新（仍有历史可查看）
    if (!jobs.value.length) refreshJobs();
    return;
  }
  refreshJobs();
}

watch(selectedId, () => {
  refreshLog();
  syncDataset();
});

onMounted(async () => {
  if (studioState.file && studioState.file.endsWith('.json')) scene.value = studioState.file;
  await refreshJobs();
  if (!scene.value && sceneOptions.value.length) scene.value = sceneOptions.value[0];
  timer = setInterval(tick, 1500);
});

onBeforeUnmount(() => {
  if (timer) clearInterval(timer);
  timer = null;
});
</script>

<template>
  <div class="form-stack release-panel" data-testid="release-panel">
    <div class="section-title" style="border-top:0;margin:0;padding:0">
      发布中心
      <span class="dim">Web 静态导出 v1</span>
    </div>
    <div class="hint">
      构建 Viewer 生产包并生成 runtime-config.json，产物可直接静态托管；构建在本机后台队列执行（并发 1）。
    </div>

    <div class="release-targets" data-testid="release-targets">
      <button
        v-for="t in TARGETS"
        :key="t.id"
        class="release-target"
        :class="{ active: target === t.id, disabled: !t.enabled }"
        :disabled="!t.enabled"
        :data-testid="'release-target-' + t.id"
        @click="target = t.id"
      >
        <b>{{ t.label }}</b>
        <span>{{ t.hint }}</span>
      </button>
    </div>

    <div class="field-row">
      <label>场景</label>
      <select v-model="scene" data-testid="release-scene">
        <option v-for="f in sceneOptions" :key="f" :value="f">{{ f }}</option>
      </select>
    </div>
    <div class="field-row">
      <label>版本号</label>
      <input v-model="version" class="mono" data-testid="release-version" spellcheck="false" placeholder="1.0.0" />
      <label>名称</label>
      <input v-model="name" data-testid="release-name" placeholder="产品名称 / 大屏名称" />
    </div>

    <div class="release-subhead">服务地址（写入 runtime-config.json，不写死在代码里）</div>
    <div class="field-row">
      <label>TB REST</label>
      <input v-model="tbRest" class="mono grow" data-testid="release-tb-rest" spellcheck="false" placeholder="http://localhost:8080" />
    </div>
    <div class="field-row">
      <label>TB WS</label>
      <input v-model="tbWs" class="mono grow" data-testid="release-tb-ws" spellcheck="false" placeholder="ws://localhost:8080/api/ws" />
    </div>
    <div class="field-row">
      <label>MQTT WS</label>
      <input v-model="mqttWs" class="mono grow" data-testid="release-mqtt" spellcheck="false" placeholder="ws://localhost:8083/mqtt（可选）" />
    </div>
    <div class="field-row">
      <label>Studio</label>
      <input v-model="studioBase" class="mono grow" data-testid="release-studio-base" spellcheck="false" placeholder="http://localhost:5190（可选）" />
    </div>
    <div class="field-row">
      <label>AI 服务</label>
      <input v-model="aiBase" class="mono grow" data-testid="release-ai-base" spellcheck="false" placeholder="http://localhost:5200（可选）" />
    </div>

    <div class="release-checks">
      <label class="check-line"><input v-model="demo" type="checkbox" data-testid="release-demo" />演示数据模式（无 TB 也可展示）</label>
      <label class="check-line"><input v-model="includeAssets" type="checkbox" data-testid="release-include-assets" />包含资源包（全部纹理 / 图片资源）</label>
    </div>

    <div class="release-actions">
      <button class="primary" data-testid="release-build" :disabled="loading || !scene" @click="build">
        {{ loading ? '提交中…' : '构建发布包' }}
      </button>
      <button class="small" :disabled="!selectedJob" @click="selectedJob && refreshLog()">刷新日志</button>
    </div>
    <div v-if="message" class="release-message" :class="'msg-' + messageLevel" data-testid="release-message">{{ message }}</div>

    <div class="release-detail" v-if="selectedJob" data-testid="release-detail">
      <div class="release-detail-head">
        <span class="release-status-pill" :class="'st-' + selectedJob.status" data-testid="release-status">
          {{ STATUS_LABEL[selectedJob.status] || selectedJob.status }}
        </span>
        <span class="mono dim">{{ selectedJob.id }}</span>
        <span class="grow"></span>
        <span v-if="selectedJob.status === 'success'" class="dim">
          {{ selectedJob.fileCount }} 文件 · {{ formatSize(selectedJob.size) }}
        </span>
      </div>
      <div v-if="selectedJob.error" class="release-error" data-testid="release-error">{{ selectedJob.error }}</div>
      <div v-if="(selectedJob.errorDetails || []).length" class="release-error-details" data-testid="release-error-details">
        <div v-for="(e, i) in selectedJob.errorDetails.slice(0, 12)" :key="i" class="release-error-line">
          <span class="mono">{{ e.path }}</span> {{ e.message }}
        </div>
      </div>
      <div v-if="(selectedJob.warnings || []).length" class="release-warnings">
        <div v-for="(w, i) in selectedJob.warnings.slice(0, 6)" :key="i" class="release-warning-line">⚠ {{ w }}</div>
      </div>
      <div v-if="selectedJob.config" class="release-config mono">
        defaultScene: {{ selectedJob.config.defaultScene }} · demo: {{ selectedJob.config.demo ? 'on' : 'off' }} ·
        TB REST: {{ selectedJob.config.tbRest || '—' }} · TB WS: {{ selectedJob.config.tbWs || '—' }}
      </div>
      <pre class="release-log" data-testid="release-log">{{ logText || '（暂无日志）' }}</pre>
    </div>

    <div class="release-history-head">
      <span>构建历史 <span class="count">{{ jobs.length }}</span></span>
      <button class="small" :disabled="loading" @click="refreshJobs">刷新</button>
    </div>
    <div class="release-history" data-testid="release-jobs">
      <div
        v-for="job in jobs"
        :key="job.id"
        class="release-job"
        :class="{ active: job.id === selectedId }"
        :data-status="job.status"
        :data-id="job.id"
        data-testid="release-job"
        @click="selectJob(job)"
      >
        <span class="release-status-pill" :class="'st-' + job.status">{{ STATUS_LABEL[job.status] || job.status }}</span>
        <span class="release-job-main">
          <b>{{ job.name }}</b>
          <span class="mono dim">v{{ job.version }} · {{ job.scene }}</span>
        </span>
        <span class="release-job-meta">{{ formatTime(job.createdAt) }} · {{ formatSize(job.size) }}</span>
        <span class="release-job-actions" @click.stop>
          <button
            v-if="job.status === 'success'"
            class="small"
            data-testid="release-download"
            title="下载发布包 zip"
            @click="download(job)"
          >下载</button>
          <button
            class="small danger"
            data-testid="release-delete"
            :disabled="job.status === 'running'"
            title="删除产物与记录"
            @click="remove(job)"
          >删除</button>
        </span>
      </div>
      <div v-if="!jobs.length" class="release-empty">暂无发布记录，填写参数后点击「构建发布包」。</div>
    </div>
  </div>
</template>

<style scoped>
.release-panel { gap: 8px; }
.release-subhead { margin-top: 4px; font-size: 11.5px; color: var(--muted); letter-spacing: 0.02em; }
.release-targets { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; }
.release-target {
  display: flex; flex-direction: column; align-items: flex-start; gap: 2px;
  padding: 7px 9px; border-radius: 7px; border: 1px solid var(--line);
  background: rgba(10, 22, 34, 0.55); color: var(--text); cursor: pointer; text-align: left;
}
.release-target span { font-size: 10.5px; color: var(--muted); }
.release-target.active { border-color: var(--accent); background: rgba(56, 160, 255, 0.12); }
.release-target.disabled { opacity: 0.45; cursor: not-allowed; }
.release-checks { display: flex; flex-direction: column; gap: 5px; margin-top: 2px; }
.release-actions { display: flex; gap: 8px; align-items: center; margin-top: 3px; }
.release-message { font-size: 12px; padding: 6px 9px; border-radius: 6px; background: rgba(20, 40, 60, 0.6); }
.release-message.msg-error { color: #ff9d9d; background: rgba(120, 30, 30, 0.25); }
.release-message.msg-info { color: #9fd8ff; }
.release-detail { border: 1px solid var(--line); border-radius: 8px; padding: 8px 9px; display: flex; flex-direction: column; gap: 6px; background: rgba(8, 18, 28, 0.55); }
.release-detail-head { display: flex; align-items: center; gap: 7px; }
.release-status-pill { display: inline-block; flex: none; padding: 2px 7px; border-radius: 999px; font-size: 10.5px; border: 1px solid var(--line); color: var(--muted); }
.release-status-pill.st-running { color: #8fd0ff; border-color: rgba(80, 170, 255, 0.5); background: rgba(40, 110, 180, 0.18); }
.release-status-pill.st-pending { color: #ffd58f; border-color: rgba(210, 160, 60, 0.5); background: rgba(160, 110, 20, 0.15); }
.release-status-pill.st-success { color: #8fffb0; border-color: rgba(70, 190, 110, 0.5); background: rgba(30, 120, 60, 0.18); }
.release-status-pill.st-failed { color: #ff9d9d; border-color: rgba(200, 80, 80, 0.5); background: rgba(120, 30, 30, 0.2); }
.release-error { color: #ff9d9d; font-size: 12px; }
.release-error-details { display: flex; flex-direction: column; gap: 2px; max-height: 130px; overflow: auto; }
.release-error-line { font-size: 11px; color: #ffb7b7; }
.release-warnings { display: flex; flex-direction: column; gap: 2px; }
.release-warning-line { font-size: 11px; color: #ffd58f; }
.release-config { font-size: 10.5px; color: var(--muted); word-break: break-all; }
.release-log {
  margin: 0; max-height: 220px; overflow: auto; padding: 7px 8px; border-radius: 6px;
  background: #060d15; border: 1px solid var(--line); color: #b9d6ea;
  font-family: var(--mono); font-size: 11px; line-height: 1.5; white-space: pre-wrap; word-break: break-word;
}
.release-history-head { display: flex; align-items: center; justify-content: space-between; margin-top: 6px; color: var(--muted); font-size: 12px; }
.release-history { display: flex; flex-direction: column; gap: 5px; }
.release-job {
  display: grid; grid-template-columns: auto minmax(0, 1fr) auto; grid-template-areas: 'status main actions' 'status meta actions';
  gap: 1px 8px; align-items: center; padding: 6px 8px; border: 1px solid var(--line);
  border-radius: 7px; cursor: pointer; background: rgba(10, 22, 34, 0.4);
}
.release-job:hover { border-color: rgba(90, 150, 200, 0.55); }
.release-job.active { border-color: var(--accent); background: rgba(40, 100, 160, 0.14); }
.release-job > .release-status-pill { grid-area: status; }
.release-job-main { grid-area: main; display: flex; flex-direction: column; min-width: 0; }
.release-job-main b { font-size: 12px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.release-job-main .dim { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.release-job-meta { grid-area: meta; font-size: 10.5px; color: var(--muted); }
.release-job-actions { grid-area: actions; display: flex; gap: 5px; }
.release-empty { color: var(--muted); font-size: 12px; padding: 8px 2px; }
</style>
