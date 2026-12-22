<script setup>
// v1.9 事件编排 v2：编排列表 / 触发器配置 / 可视化动作树 / 变量面板 / RPC 白名单 /
// 代码模式（Monaco 编辑 variables+orchestrations JSON，校验后应用）/ Play 运行调试。
import { computed, ref, watch } from 'vue';
import {
  state,
  variables,
  orchestrations,
  addVariable,
  removeVariable,
  addOrchestration,
  addOrchestrationFromTemplate,
  duplicateOrchestration,
  removeOrchestration,
  setDeviceRpcEnabled,
  addDeviceRpcAllow,
  removeDeviceRpcAllow,
  orchestrationCodeValue,
  applyOrchestrationJson,
  validateNow,
} from '../editor/store.js';
import {
  ORCH_TRIGGER_TYPES,
  ORCH_TRIGGER_LABELS,
  ORCH_WHEN_OPTIONS,
  ORCH_VARIABLE_TYPES,
  ORCH_FLOW_TEMPLATES,
  KEY_SUGGESTIONS,
  defaultOrchTrigger,
} from '../editor/defaults.js';
import { openScriptEditor } from '../editor/scriptEditor.js';
import {
  playState,
  triggerOrchestrationInPlay,
  emitOrchestrationEventInPlay,
  fetchOrchestrationLogs,
} from '../editor/playMode.js';
import OrchActionTree from './OrchActionTree.vue';
import OrchFlowCanvas from './OrchFlowCanvas.vue';

const selectedId = ref('');
const debugEvent = ref('my-event');
const debugLog = ref(null);
const debugBusy = ref(false);

function normalize() {
  for (const orch of state.scene?.orchestrations || []) {
    orch.trigger = orch.trigger || { type: 'click' };
    const type = orch.trigger.type;
    if ((type === 'click' || type === 'hover') && !orch.trigger.match) {
      orch.trigger.match = { nodePattern: '*', component: '' };
    }
    if (!Array.isArray(orch.actions)) orch.actions = [];
  }
}
normalize();
watch(() => state.scene?.orchestrations, normalize, { deep: true });

const orchList = computed(() => orchestrations());
const varList = computed(() => variables());
const rpc = computed(() => state.scene?.orchestrationConfig?.deviceRpc || { enabled: false, allow: [] });
const playing = computed(() => playState.status !== 'stopped');

const current = computed(() => {
  const list = orchList.value;
  return list.find((o) => o.id === selectedId.value) || list[0] || null;
});

const orchIssues = computed(() => {
  const all = [
    ...(state.validation?.errors || []).map((e) => ({ ...e, level: 'error' })),
    ...(state.validation?.warnings || []).map((w) => ({ ...w, level: 'warn' })),
  ];
  return all.filter((e) => /^\/(variables|orchestrations|orchestrationConfig)/.test(e.path || ''));
});

function triggerLabel(orch) {
  return ORCH_TRIGGER_LABELS[orch?.trigger?.type] || orch?.trigger?.type || '—';
}

function onAddOrch() {
  const orch = addOrchestration();
  if (orch) selectedId.value = orch.id;
}

function onDuplicate(orch) {
  const copy = duplicateOrchestration(orch);
  if (copy) selectedId.value = copy.id;
}

function onAddFromTemplate(key) {
  const orch = addOrchestrationFromTemplate(key);
  if (orch) selectedId.value = orch.id;
}

function onRemove(orch) {
  removeOrchestration(orch);
  if (selectedId.value === orch.id) selectedId.value = '';
}

function changeTriggerType(orch, type) {
  orch.trigger = defaultOrchTrigger(type);
}

function parseValue(raw) {
  if (raw === '') return undefined;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  const n = Number(raw);
  return Number.isFinite(n) ? n : raw;
}

function setTriggerValue(orch, e) {
  const v = parseValue(e.target.value);
  if (v === undefined) delete orch.trigger.value;
  else orch.trigger.value = v;
  validateNow();
}

function setInitial(v, raw) {
  if (v.type === 'number') v.initial = Number(raw) || 0;
  else if (v.type === 'boolean') v.initial = raw === true || raw === 'true';
  else if (v.type === 'json') {
    try { v.initial = raw === '' ? {} : JSON.parse(raw); } catch (_) { v.initial = {}; }
  } else v.initial = String(raw ?? '');
  validateNow();
}

function initialText(v) {
  if (v.type === 'json') {
    try { return JSON.stringify(v.initial); } catch (_) { return ''; }
  }
  return v.initial === undefined || v.initial === null ? '' : String(v.initial);
}

function setVarType(v, type) {
  v.type = type;
  if (type === 'number') v.initial = Number(v.initial) || 0;
  else if (type === 'boolean') v.initial = v.initial === true || v.initial === 'true';
  else if (type === 'json') v.initial = (v.initial && typeof v.initial === 'object') ? v.initial : {};
  else v.initial = String(v.initial ?? '');
  validateNow();
}

function openCodeMode(text, failure) {
  const entry = text === undefined ? orchestrationCodeValue() : text;
  openScriptEditor({
    title: failure ? '编排 JSON · 校验未通过（修改后重新应用）' : '编排 JSON · 代码模式（' + `${orchList.value.length} 个编排 / ${varList.value.length} 个变量` + '）',
    code: entry,
    aiContext: { kind: 'orchestration-json', error: failure || null },
    apply: applyCode,
  });
}

function applyCode(text) {
  const res = applyOrchestrationJson(text);
  if (res && res.ok) return;
  const first = res?.errors?.[0];
  const detail = first ? `${first.path || '/'} ${first.message}` : 'schema 或语义校验未通过';
  // 弹窗关闭后带着失败内容重新打开，避免用户丢失编辑
  setTimeout(() => openCodeMode(text, detail), 40);
}

async function debugTrigger() {
  if (!current.value || !playing.value) return;
  debugBusy.value = true;
  try {
    debugLog.value = await triggerOrchestrationInPlay(current.value.id, {});
  } finally {
    debugBusy.value = false;
  }
}

async function debugCustom() {
  if (!playing.value) return;
  debugBusy.value = true;
  try {
    debugLog.value = await emitOrchestrationEventInPlay(debugEvent.value || 'my-event', null);
  } finally {
    debugBusy.value = false;
  }
}

async function refreshLogs() {
  if (!playing.value) return;
  debugBusy.value = true;
  try {
    debugLog.value = await fetchOrchestrationLogs();
  } finally {
    debugBusy.value = false;
  }
}

const debugRows = computed(() => {
  const logs = debugLog.value?.logs;
  return Array.isArray(logs) ? logs.slice().reverse() : [];
});

const debugVars = computed(() => {
  const vars = debugLog.value?.variables;
  if (!vars) return '';
  try { return JSON.stringify(vars, null, 2); } catch (_) { return ''; }
});
</script>

<template>
  <div class="form-stack orch-panel" data-testid="orchestration-panel">
    <div class="section-title">
      事件编排 orchestrations（{{ orchList.length }}）
      <span class="title-actions">
        <button class="small" data-testid="orch-add" @click="onAddOrch">+ 编排</button>
        <button class="small" @click="openCodeMode()">代码模式</button>
      </span>
    </div>

    <div class="card orch-flow-card" data-testid="orch-flow-card">
      <div class="orch-flow-tpl-row">
        <span class="dim">模板新建：</span>
        <button
          v-for="tpl in ORCH_FLOW_TEMPLATES"
          :key="tpl.key"
          class="small"
          :title="tpl.description"
          :data-testid="'orch-flow-tpl-' + tpl.key"
          @click="onAddFromTemplate(tpl.key)"
        >{{ tpl.label }}</button>
      </div>
      <OrchFlowCanvas :selected-id="current ? current.id : ''" @select="selectedId = $event" />
    </div>

    <div class="orch-list" data-testid="orch-list">
      <div
        v-for="orch in orchList"
        :key="orch.id"
        class="orch-row"
        :class="{ active: current && orch.id === current.id, disabled: orch.enabled === false }"
        :data-orch="orch.id"
        @click="selectedId = orch.id"
      >
        <input
          v-model="orch.enabled"
          type="checkbox"
          title="启用/禁用"
          @click.stop
          @change="validateNow()"
        />
        <span class="orch-row-name">{{ orch.name || orch.id }}</span>
        <span class="mono dim">{{ orch.id }}</span>
        <span class="orch-trigger-tag">{{ triggerLabel(orch) }}</span>
        <span class="grow"></span>
        <button class="icon" title="复制" @click.stop="onDuplicate(orch)">⧉</button>
        <button class="icon danger" title="删除编排" @click.stop="onRemove(orch)">×</button>
      </div>
      <div v-if="!orchList.length" class="empty-hint">
        暂无编排。点「+ 编排」创建：触发（点击/遥测/定时/自定义事件…）→ 动作（含 if/delay/sequence）。
      </div>
    </div>

    <div v-if="current" class="card" data-testid="orch-editor">
      <div class="card-head">
        <input v-model="current.name" class="grow" placeholder="编排名称" @change="validateNow()" />
        <input v-model="current.id" class="mono" style="max-width: 170px" title="编排 id（emitEvent 可引用）" @change="validateNow()" />
      </div>

      <div class="subsection-title">触发器 trigger</div>
      <div class="field-row">
        <label>类型</label>
        <select :value="current.trigger.type" data-testid="orch-trigger-type" @change="changeTriggerType(current, $event.target.value); validateNow()">
          <option v-for="t in ORCH_TRIGGER_TYPES" :key="t.value" :value="t.value">{{ t.label }}</option>
        </select>
      </div>

      <template v-if="current.trigger.type === 'click' || current.trigger.type === 'hover'">
        <div class="field-row">
          <label>节点通配</label>
          <input v-model="current.trigger.match.nodePattern" placeholder="* / motor01" @change="validateNow()" />
        </div>
        <div class="field-row">
          <label>设备通配</label>
          <input v-model="current.trigger.match.entityPattern" placeholder="Pump-*（可留空）" @change="validateNow()" />
        </div>
        <div class="field-row">
          <label>2D 组件</label>
          <input v-model="current.trigger.match.component" placeholder="组件 id 通配（可留空）" @change="validateNow()" />
        </div>
      </template>

      <template v-else-if="current.trigger.type === 'selection'">
        <div class="field-row">
          <label>模式</label>
          <select v-model="current.trigger.mode" @change="validateNow()">
            <option value="selected">selected：产生选中</option>
            <option value="cleared">cleared：清除选中</option>
            <option value="any">any：任意变化</option>
          </select>
        </div>
      </template>

      <template v-else-if="current.trigger.type === 'telemetry'">
        <div class="field-row">
          <label>设备通配</label>
          <input v-model="current.trigger.match.entityPattern" placeholder="* / Pump-*" @change="validateNow()" />
        </div>
        <div class="field-row">
          <label>测点 key</label>
          <input v-model="current.trigger.match.key" list="orch-telemetry-keys" placeholder="temperature" @change="validateNow()" />
        </div>
        <div class="field-row">
          <label>条件 when</label>
          <select v-model="current.trigger.when" @change="validateNow()">
            <option v-for="w in ORCH_WHEN_OPTIONS" :key="w.value" :value="w.value">{{ w.label }}</option>
          </select>
        </div>
        <div class="field-row" v-if="!['truthy', 'falsy'].includes(current.trigger.when || 'truthy')">
          <label>阈值 value</label>
          <input :value="current.trigger.value ?? ''" @change="setTriggerValue(current, $event)" />
        </div>
        <div class="field-row">
          <label>边沿 edge</label>
          <select v-model="current.trigger.edge" @change="validateNow()">
            <option value="rising">rising：条件由假变真触发</option>
            <option value="change">change：数值变化触发</option>
            <option value="each">each：每条数据都触发</option>
          </select>
        </div>
      </template>

      <template v-else-if="current.trigger.type === 'variable'">
        <div class="field-row">
          <label>变量名</label>
          <input v-model.trim="current.trigger.name" list="orch-var-names" placeholder="var1" @change="validateNow()" />
        </div>
        <div class="field-row">
          <label>边沿</label>
          <select v-model="current.trigger.edge" @change="validateNow()">
            <option value="change">change：每次变化</option>
            <option value="rising">rising：变为真值时</option>
          </select>
        </div>
      </template>

      <template v-else-if="current.trigger.type === 'interval'">
        <div class="field-row">
          <label>周期 ms</label>
          <input v-model.number="current.trigger.ms" type="number" min="100" max="3600000" @change="validateNow()" />
        </div>
        <div class="hint">最小 100ms；Runtime 会按渲染帧调度，不保证严格周期。</div>
      </template>

      <template v-else-if="current.trigger.type === 'custom'">
        <div class="field-row">
          <label>事件名</label>
          <input v-model.trim="current.trigger.name" placeholder="my-event" @change="validateNow()" />
        </div>
        <div class="hint">用其他编排的 emitEvent 动作或 Play 调试「模拟事件」触发。</div>
      </template>

      <div class="field-row">
        <label>执行条件</label>
        <input v-model.trim="current.condition" class="mono grow" placeholder="可选：variables.alarm == true" @change="validateNow()" />
      </div>

      <div class="subsection-title">动作 actions（按顺序执行）</div>
      <OrchActionTree :actions="current.actions" :depth="0" />
    </div>

    <div class="section-title">
      会话变量 variables（{{ varList.length }}）
      <span class="title-actions">
        <button class="small" data-testid="var-add" @click="addVariable()">+ 变量</button>
      </span>
    </div>
    <div class="card var-table" data-testid="var-table">
      <div v-for="(v, i) in varList" :key="v.id || i" class="var-row" :data-var="v.name">
        <input v-model.trim="v.name" class="mono" placeholder="name" title="变量名（表达式里 variables.name）" @change="validateNow()" />
        <select v-model="v.type" @change="setVarType(v, $event.target.value)">
          <option v-for="t in ORCH_VARIABLE_TYPES" :key="t" :value="t">{{ t }}</option>
        </select>
        <input
          v-if="v.type === 'boolean'"
          :value="String(!!v.initial)"
          @change="setInitial(v, $event.target.value === 'true')"
          title="初始值"
        />
        <input
          v-else
          :value="initialText(v)"
          :type="v.type === 'number' ? 'number' : 'text'"
          :placeholder="v.type === 'json' ? '{}' : '初始值'"
          title="初始值"
          @change="setInitial(v, $event.target.value)"
        />
        <input v-model="v.description" placeholder="说明（可选）" @change="validateNow()" />
        <button class="icon danger" title="删除变量" @click="removeVariable(v.name)">×</button>
      </div>
      <div v-if="!varList.length" class="empty-hint">暂无变量。变量存于 Runtime 会话内存，刷新页面恢复初始值。</div>
    </div>

    <div class="section-title">设备 RPC 白名单 orchestrationConfig</div>
    <div class="card">
      <label class="check-line">
        <input
          :checked="rpc.enabled === true"
          type="checkbox"
          data-testid="rpc-enable"
          @change="setDeviceRpcEnabled($event.target.checked)"
        />
        允许编排调用 ThingsBoard RPC（默认关闭）
      </label>
      <div class="hint">仅当开启且命中下表白名单时执行；参数只允许 JSON 数据，无 URL/命令执行。</div>
      <div v-for="(row, i) in rpc.allow || []" :key="i" class="rpc-row">
        <input v-model="row.devicePattern" class="mono" placeholder="设备通配 Pump-*" @change="validateNow()" />
        <input v-model="row.methodPattern" class="mono" placeholder="方法通配 toggle" @change="validateNow()" />
        <button class="icon danger" title="删除" @click="removeDeviceRpcAllow(i)">×</button>
      </div>
      <button class="small" data-testid="rpc-add" @click="addDeviceRpcAllow()">+ 白名单规则</button>
    </div>

    <div class="section-title">
      Play 运行调试
      <span class="title-actions">
        <button class="small" :disabled="!playing" data-testid="orch-debug-trigger" @click="debugTrigger">触发当前编排</button>
        <button class="small" :disabled="!playing" @click="refreshLogs">刷新日志</button>
      </span>
    </div>
    <div class="card">
      <div v-if="!playing" class="hint">先点顶部「Play」进入运行态，再用 Studio 直接触发编排或模拟自定义事件（结果含 Runtime 执行日志）。</div>
      <template v-else>
        <div class="field-row">
          <label>自定义事件</label>
          <input v-model.trim="debugEvent" placeholder="my-event" />
          <button class="small" :disabled="debugBusy" data-testid="orch-debug-custom" @click="debugCustom">模拟事件</button>
        </div>
        <div v-if="debugLog" class="debug-out">
          <div class="debug-head mono">
            {{ debugLog.type === 'timeout' ? '请求超时（Runtime 未响应）' : `triggered=${debugLog.triggered ?? '—'} runs=${debugLog.runs ?? '—'} errors=${debugLog.errors ?? '—'}` }}
          </div>
          <div v-for="(row, i) in debugRows" :key="i" class="debug-row" :class="row.ok ? 'ok' : 'bad'">
            <span class="mono">{{ new Date(row.ts).toLocaleTimeString() }}</span>
            <span class="mono">{{ row.orchestration }}</span>
            <span>{{ row.trigger }}</span>
            <span>{{ row.durationMs }}ms / {{ row.steps }} 步</span>
            <span v-if="!row.ok" class="mono">{{ (row.errors || []).join('；') }}</span>
            <span v-else>OK</span>
          </div>
          <div v-if="!debugRows.length" class="hint">暂无执行日志。</div>
          <pre v-if="debugVars" class="mono debug-vars">{{ debugVars }}</pre>
        </div>
      </template>
    </div>

    <div v-if="orchIssues.length" class="section-title">编排校验（{{ orchIssues.length }}）</div>
    <div v-for="(e, i) in orchIssues.slice(0, 12)" :key="'oi' + i" class="issue" :class="e.level === 'error' ? 'bad' : 'warn'">
      <span class="mono">{{ e.path }}</span>
      <span>{{ e.message }}</span>
    </div>

    <datalist id="orch-var-names">
      <option v-for="v in varList" :key="v.name" :value="v.name" />
    </datalist>
    <datalist id="orch-telemetry-keys">
      <option v-for="k in KEY_SUGGESTIONS" :key="k" :value="k" />
    </datalist>
  </div>
</template>

<style scoped>
.orch-flow-card { display: flex; flex-direction: column; gap: 6px; }
.orch-flow-tpl-row { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; font-size: 11px; }
.orch-list { display: flex; flex-direction: column; gap: 4px; }
.orch-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 8px;
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-radius: 6px;
  cursor: pointer;
  background: rgba(255, 255, 255, 0.025);
}
.orch-row:hover { background: rgba(120, 170, 255, 0.08); }
.orch-row.active { border-color: rgba(120, 170, 255, 0.55); background: rgba(120, 170, 255, 0.1); }
.orch-row.disabled .orch-row-name { opacity: 0.5; text-decoration: line-through; }
.orch-row-name { font-weight: 600; font-size: 12px; }
.orch-trigger-tag {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 8px;
  background: rgba(120, 170, 255, 0.14);
  white-space: nowrap;
}
.var-table { display: flex; flex-direction: column; gap: 5px; }
.var-row { display: flex; align-items: center; gap: 5px; }
.var-row > input { flex: 1; min-width: 0; }
.var-row > input.mono { max-width: 110px; }
.var-row > select { flex: 0 0 84px; }
.rpc-row { display: flex; align-items: center; gap: 5px; margin: 4px 0; }
.rpc-row > input { flex: 1; min-width: 0; }
.debug-out {
  margin-top: 8px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  padding-top: 6px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.debug-head { font-size: 11px; opacity: 0.75; }
.debug-row { display: flex; flex-wrap: wrap; gap: 8px; font-size: 11px; }
.debug-row.ok { color: #7ddb8a; }
.debug-row.bad { color: #ff8f7a; }
.debug-vars {
  font-size: 10px;
  max-height: 140px;
  overflow: auto;
  background: rgba(0, 0, 0, 0.25);
  padding: 6px;
  border-radius: 5px;
  margin: 4px 0 0;
}
.issue { font-size: 11px; display: flex; gap: 8px; padding: 2px 4px; border-radius: 4px; }
.issue.bad { background: rgba(255, 90, 70, 0.1); }
.issue.warn { background: rgba(255, 190, 80, 0.1); }
</style>
