<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { state as studioState } from '../editor/store.js';
import {
  twinState,
  loadTwins,
  selectType,
  selectInstance,
  newType,
  newInstance,
  saveType,
  saveInstance,
  deleteType,
  deleteInstance,
  fetchTbDevices,
  exportTwin,
  importTwinFile,
  setTwinMessage,
} from '../editor/twinsStore.js';
import {
  allTwinAttrs,
  TWIN_ATTR_GROUPS,
  TWIN_BEHAVIOR_TYPES,
  TWIN_DATA_TYPES,
  TWIN_EVENT_LEVELS,
  TWIN_EVENT_OPS,
  TWIN_EVENT_OPS_LABEL,
  validateTwinType,
} from '@viewer/src/runtime/twins.js';

const importInput = ref(null);
const sub = ref('type');
const behaviorParamErrors = ref({});
const kinText = ref('');
const kinError = ref('');
const behaviorText = new Map();
const SUBS = [
  { id: 'type', label: '类型' },
  { id: 'instance', label: '实例' },
];

onMounted(() => {
  if (!twinState.ready) loadTwins();
});

watch(() => twinState.typeDraft, (t) => {
  behaviorText.clear();
  behaviorParamErrors.value = {};
  kinText.value = t && t.kinematics ? JSON.stringify(t.kinematics, null, 2) : '';
  kinError.value = '';
});

function onApplyKinematics() {
  const t = twinState.typeDraft;
  if (!t) return;
  const txt = String(kinText.value || '').trim();
  if (!txt) {
    delete t.kinematics;
    kinError.value = '';
    setTwinMessage('已清除 kinematics（该类型不做运动学求解）', 'info');
    return;
  }
  try {
    const parsed = JSON.parse(txt);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('kinematics 必须是 JSON 对象（或留空清除）');
    const errs = validateTwinType({ ...t, kinematics: parsed }).filter((e) => /^\/kinematics/.test(e.path));
    if (errs.length) {
      kinError.value = errs.map((e) => e.message).join('；');
      return;
    }
    t.kinematics = parsed;
    kinError.value = '';
    setTwinMessage('kinematics 已写入草稿（记得保存类型）', 'info');
  } catch (e) {
    kinError.value = e.message;
  }
}

const types = computed(() => twinState.types);
const instances = computed(() => twinState.instances);
const typeDraft = computed(() => twinState.typeDraft);
const instanceDraft = computed(() => twinState.instanceDraft);
const attrGroups = TWIN_ATTR_GROUPS;
const allAttrKeys = computed(() => (typeDraft.value ? allTwinAttrs(typeDraft.value).map((a) => a.key) : []));
const sceneNodeOptions = computed(() =>
  (studioState.scene?.nodes || []).map((n) => ({ id: n.id, entityRef: n.entityRef || '', name: n.name || '' }))
);
const instanceType = computed(() =>
  types.value.find((t) => t.id === (instanceDraft.value && instanceDraft.value.typeId)) || null
);
const instanceConstants = computed(() =>
  (instanceType.value && instanceType.value.attributes && instanceType.value.attributes.constant) || []
);
const typeDirty = computed(() => {
  if (!typeDraft.value) return false;
  const saved = twinState.types.find((t) => t.id === twinState.savedTypeId);
  if (!saved) return true;
  return JSON.stringify(saved) !== JSON.stringify(typeDraft.value);
});
const instanceDirty = computed(() => {
  if (!instanceDraft.value) return false;
  const saved = twinState.instances.find((i) => i.id === twinState.savedInstanceId);
  if (!saved) return true;
  return JSON.stringify(saved) !== JSON.stringify(instanceDraft.value);
});

function instancesOf(typeId) {
  return instances.value.filter((i) => i.typeId === typeId);
}
const orphanInstances = computed(() =>
  instances.value.filter((i) => !types.value.some((t) => t.id === i.typeId))
);

function attrCount(t) {
  return allTwinAttrs(t).length;
}

function nextAttrKey(prefix) {
  const used = new Set(allTwinAttrs(typeDraft.value || {}).map((a) => a.key));
  let n = 1;
  while (used.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

function addAttr(group) {
  const t = typeDraft.value;
  if (!t) return;
  if (group === 'constant') {
    t.attributes.constant.push({ key: nextAttrKey('const'), name: '新常数属性', dataType: 'string', value: '' });
  } else if (group === 'sensed') {
    t.attributes.sensed.push({ key: nextAttrKey('sensed'), name: '新感知属性', dataType: 'number', unit: '' });
  } else {
    t.attributes.business.push({ key: nextAttrKey('biz'), name: '新业务属性', dataType: 'number', expr: '0' });
  }
}

function removeAttr(group, index) {
  const t = typeDraft.value;
  if (t) t.attributes[group].splice(index, 1);
}

function setConstantValue(attr, raw) {
  if (attr.dataType === 'number') attr.value = raw === '' ? 0 : Number(raw);
  else if (attr.dataType === 'boolean') attr.value = raw === 'true';
  else attr.value = raw;
}

function nextId(prefix, list, field = 'id') {
  const used = new Set((list || []).map((x) => x && x[field]));
  let n = 1;
  while (used.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

function addEvent() {
  const t = typeDraft.value;
  if (!t) return;
  t.events.push({
    id: nextId('event', t.events),
    name: '新事件',
    attr: allAttrKeys.value[0] || '',
    op: 'gt',
    threshold: 0,
    level: 'warning',
    message: '{name} {attr}={value}（阈值 {threshold}）',
    cooldownMs: 5000,
  });
}

function removeEvent(index) {
  typeDraft.value?.events.splice(index, 1);
}

function setEventThreshold(ev, raw) {
  const text = String(raw).trim();
  ev.threshold = text !== '' && !Number.isNaN(Number(text)) && /^[-+]?\d+(\.\d+)?$/.test(text) ? Number(text) : text;
}

function addBehavior() {
  const t = typeDraft.value;
  if (!t) return;
  t.behaviors.push({ id: nextId('behavior', t.behaviors), name: '新行为', type: 'control', description: '', params: {} });
}

function removeBehavior(index) {
  typeDraft.value?.behaviors.splice(index, 1);
}

function behaviorParamsText(b) {
  if (behaviorText.has(b)) return behaviorText.get(b);
  try {
    return JSON.stringify(b.params || {}, null, 2);
  } catch {
    return '{}';
  }
}

function setBehaviorParams(b, text) {
  behaviorText.set(b, text);
  const errors = { ...behaviorParamErrors.value };
  try {
    const parsed = JSON.parse(text || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('params 必须是 JSON 对象');
    b.params = parsed;
    delete errors[b.id];
  } catch (e) {
    errors[b.id] = e.message;
  }
  behaviorParamErrors.value = errors;
}

function onSaveType() {
  const invalid = Object.values(behaviorParamErrors.value);
  if (invalid.length) {
    setTwinMessage(`行为 params JSON 无效（${invalid.length} 项），未保存`, 'error', 6000);
    return;
  }
  saveType();
}

function overrideValue(def) {
  const overrides = instanceDraft.value?.constantOverrides || {};
  return Object.prototype.hasOwnProperty.call(overrides, def.key) ? overrides[def.key] : '';
}

function setOverride(def, raw) {
  const draft = instanceDraft.value;
  if (!draft) return;
  if (raw === '') {
    delete draft.constantOverrides[def.key];
    return;
  }
  if (def.dataType === 'number') draft.constantOverrides[def.key] = Number(raw);
  else if (def.dataType === 'boolean') draft.constantOverrides[def.key] = raw === 'true' || raw === true;
  else draft.constantOverrides[def.key] = raw;
}

function onInstanceTypeChange() {
  if (instanceDraft.value) instanceDraft.value.constantOverrides = {};
}

function onExport(kind, id) {
  const result = exportTwin(kind, id);
  if (!result) return;
  const blob = new Blob([result.text], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = result.filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

function openImport() {
  importInput.value?.click();
}

async function onImportFile(e) {
  const file = e.target.files?.[0];
  if (file) await importTwinFile(file);
  e.target.value = '';
}
</script>

<template>
  <div class="twin-panel" data-testid="twin-panel">
    <div class="twin-toolbar">
      <div class="section-title" style="border-top:0;margin:0;padding:0">
        孪生体语义层
        <span class="twin-count mono">{{ types.length }} 类型 / {{ instances.length }} 实例</span>
      </div>
      <div class="twin-toolbar-actions">
        <button class="small" data-testid="twin-reload" :disabled="twinState.loading" @click="loadTwins">刷新</button>
        <button class="small" data-testid="twin-import" @click="openImport">导入 JSON…</button>
        <input ref="importInput" data-testid="twin-import-input" type="file" accept=".json,application/json" hidden @change="onImportFile" />
      </div>
    </div>

    <nav class="tabs tabs-mini twin-tabs">
      <button v-for="s in SUBS" :key="s.id" :class="{ active: sub === s.id }" :data-twin-tab="s.id" @click="sub = s.id">
        {{ s.label }}<span v-if="s.id === 'type' && types.length" class="tab-badge">{{ types.length }}</span>
        <span v-if="s.id === 'instance' && instances.length" class="tab-badge">{{ instances.length }}</span>
      </button>
    </nav>

    <div v-if="twinState.error" class="twin-errors">
      <div class="twin-error-line">{{ twinState.error }}</div>
    </div>

    <!-- ============ 类型 ============ -->
    <template v-if="sub === 'type'">
      <div class="twin-list-head">
        <span>类型列表</span>
        <button class="small" data-testid="twin-new-type" @click="newType">+ 新建类型</button>
      </div>
      <div class="twin-list" data-testid="twin-type-list">
        <button
          v-for="t in types"
          :key="t.id"
          class="twin-row"
          :class="{ active: t.id === twinState.selectedTypeId }"
          data-testid="twin-type-row"
          :data-id="t.id"
          @click="selectType(t.id)"
        >
          <span class="twin-row-name">{{ t.name }}</span>
          <span class="mono dim">{{ t.id }}</span>
          <span class="twin-chip">{{ attrCount(t) }} 属性</span>
        </button>
        <div v-if="!types.length" class="twin-empty">暂无孪生体类型，点击「新建类型」或导入 JSON。</div>
      </div>

      <template v-if="typeDraft">
        <div class="twin-editor-head">
          <span>类型编辑 <span class="mono dim">{{ typeDraft.id || '（草稿）' }}</span></span>
          <span v-if="typeDirty" class="twin-dirty">● 未保存</span>
        </div>
        <div class="form-stack">
          <div class="field-row">
            <label>类型 id</label>
            <input v-model.trim="typeDraft.id" class="mono" data-testid="twin-type-id" spellcheck="false" />
          </div>
          <div class="field-row">
            <label>名称</label>
            <input v-model="typeDraft.name" data-testid="twin-type-name" />
          </div>
          <div class="field-row">
            <label>描述</label>
            <input v-model="typeDraft.description" placeholder="可选" />
          </div>

          <div v-for="g in attrGroups" :key="g.id" class="twin-attr-group" :data-attr-group="g.id">
            <div class="twin-subhead">
              <span>{{ g.label }}<span class="dim"> · {{ g.hint }}</span></span>
              <button class="small" :data-testid="'twin-add-' + g.id" @click="addAttr(g.id)">+ 属性</button>
            </div>
            <div v-for="(a, i) in typeDraft.attributes[g.id]" :key="g.id + i" class="twin-attr" :data-attr="a.key" :data-group="g.id">
              <div class="twin-attr-line">
                <input v-model.trim="a.key" class="mono twin-key" placeholder="key" spellcheck="false" />
                <input v-model="a.name" class="twin-name" placeholder="名称" />
                <select v-model="a.dataType">
                  <option v-for="dt in TWIN_DATA_TYPES" :key="dt" :value="dt">{{ dt }}</option>
                </select>
                <button class="icon danger" title="删除属性" @click="removeAttr(g.id, i)">×</button>
              </div>
              <div v-if="g.id === 'constant'" class="twin-attr-line">
                <label class="twin-mini-label">值</label>
                <select v-if="a.dataType === 'boolean'" :value="String(a.value)" :data-constant-value="a.key" @change="setConstantValue(a, $event.target.value)">
                  <option value="true">true</option>
                  <option value="false">false</option>
                </select>
                <input
                  v-else-if="a.dataType === 'number'"
                  type="number"
                  :value="a.value"
                  :data-constant-value="a.key"
                  @input="setConstantValue(a, $event.target.value)"
                />
                <input v-else :value="a.value" :data-constant-value="a.key" @input="setConstantValue(a, $event.target.value)" />
                <label class="twin-mini-label">单位</label>
                <input v-model="a.unit" class="twin-unit" placeholder="可选" />
              </div>
              <div v-else-if="g.id === 'sensed'" class="twin-attr-line">
                <label class="twin-mini-label">遥测 key</label>
                <input v-model.trim="a.telemetryKey" class="mono" :placeholder="a.key || '默认同名'" />
                <label class="twin-mini-label">单位</label>
                <input v-model="a.unit" class="twin-unit" placeholder="可选" />
              </div>
              <div v-else class="twin-attr-line">
                <input
                  v-model.trim="a.expr"
                  class="mono grow"
                  :data-expr="a.key"
                  placeholder="表达式，如 rpm >= 1100 ? 'A' : 'B'"
                  spellcheck="false"
                />
                <label class="twin-mini-label">单位</label>
                <input v-model="a.unit" class="twin-unit" placeholder="可选" />
              </div>
            </div>
            <div v-if="!typeDraft.attributes[g.id].length" class="twin-empty twin-empty-inline">暂无属性</div>
          </div>

          <div class="twin-subhead">
            <span>事件 events<span class="dim"> · 阈值/状态判断（Runtime 上升沿 + 冷却）</span></span>
            <button class="small" data-testid="twin-add-event" @click="addEvent">+ 事件</button>
          </div>
          <div v-for="(ev, i) in typeDraft.events" :key="'ev' + i" class="twin-card" data-twin-event>
            <div class="twin-attr-line">
              <input v-model.trim="ev.id" class="mono twin-key" placeholder="id" />
              <input v-model="ev.name" class="twin-name" placeholder="事件名" />
              <button class="icon danger" @click="removeEvent(i)">×</button>
            </div>
            <div class="twin-attr-line">
              <label class="twin-mini-label">属性</label>
              <select v-model="ev.attr">
                <option v-for="k in allAttrKeys" :key="k" :value="k">{{ k }}</option>
              </select>
              <select v-model="ev.op" class="twin-op">
                <option v-for="op in TWIN_EVENT_OPS" :key="op" :value="op">{{ TWIN_EVENT_OPS_LABEL[op] }}</option>
              </select>
              <input :value="ev.threshold" class="twin-threshold" placeholder="阈值" @input="setEventThreshold(ev, $event.target.value)" />
              <select v-model="ev.level">
                <option v-for="lv in TWIN_EVENT_LEVELS" :key="lv" :value="lv">{{ lv }}</option>
              </select>
            </div>
            <div class="twin-attr-line">
              <input v-model="ev.message" class="grow" placeholder="消息模板：{name} {attr}={value}，阈值 {threshold}" />
            </div>
          </div>
          <div v-if="!typeDraft.events.length" class="twin-empty twin-empty-inline">暂无事件</div>

          <div class="twin-subhead">
            <span>行为 behaviors<span class="dim"> · control / notify / script（执行编排在 P3-M2）</span></span>
            <button class="small" data-testid="twin-add-behavior" @click="addBehavior">+ 行为</button>
          </div>
          <div v-for="(b, i) in typeDraft.behaviors" :key="'bh' + i" class="twin-card" data-twin-behavior>
            <div class="twin-attr-line">
              <input v-model.trim="b.id" class="mono twin-key" placeholder="id" />
              <input v-model="b.name" class="twin-name" placeholder="行为名" />
              <select v-model="b.type">
                <option v-for="bt in TWIN_BEHAVIOR_TYPES" :key="bt" :value="bt">{{ bt }}</option>
              </select>
              <button class="icon danger" @click="removeBehavior(i)">×</button>
            </div>
            <div class="twin-attr-line">
              <input v-model="b.description" class="grow" placeholder="说明（可选）" />
            </div>
            <div class="twin-attr-line">
              <textarea
                class="grow twin-params mono"
                rows="2"
                :value="behaviorParamsText(b)"
                placeholder='params JSON（可选），如 {"rpc":"setPower","value":false}'
                @input="setBehaviorParams(b, $event.target.value)"
              ></textarea>
            </div>
            <div v-if="behaviorParamErrors[b.id]" class="twin-hint err">params JSON 无效：{{ behaviorParamErrors[b.id] }}</div>
          </div>
          <div v-if="!typeDraft.behaviors.length" class="twin-empty twin-empty-inline">暂无行为</div>

          <div class="twin-subhead">
            <span>运动学 kinematics<span class="dim"> · 可选；驱动属性 → 加速度 → 积分位姿（派生 posX/posY/posZ、velX/velY/velZ、speed、yaw）</span></span>
          </div>
          <div class="twin-card" data-twin-kinematics>
            <textarea
              v-model="kinText"
              class="grow twin-params mono"
              rows="5"
              data-testid="twin-type-kinematics"
              spellcheck="false"
              placeholder='可选 JSON，如 {"accel":{"attr":"rpm","axis":[1,0,0],"scale":0.001},"damping":0.5,"maxSpeed":2}（留空 = 不做运动学求解）'
            ></textarea>
            <div class="twin-actions">
              <button class="small" data-testid="twin-type-kinematics-apply" @click="onApplyKinematics">应用 kinematics</button>
            </div>
            <div v-if="kinError" class="twin-hint err" data-testid="twin-type-kinematics-error">kinematics 无效：{{ kinError }}</div>
          </div>

          <div class="twin-actions">
            <button class="primary" data-testid="twin-save-type" :disabled="twinState.saving" @click="onSaveType">
              {{ twinState.saving ? '保存中…' : '保存类型' }}
            </button>
            <button data-testid="twin-export-type" @click="onExport('type', twinState.savedTypeId || typeDraft.id)">导出 JSON</button>
            <button v-if="twinState.savedTypeId" class="danger" data-testid="twin-delete-type" @click="deleteType(twinState.savedTypeId)">删除类型</button>
          </div>
        </div>
      </template>
    </template>

    <!-- ============ 实例 ============ -->
    <template v-else>
      <div class="twin-list-head">
        <span>实例树（按类型分组）</span>
        <button class="small" data-testid="twin-new-instance" @click="newInstance()">+ 新建实例</button>
      </div>
      <div class="twin-list" data-testid="twin-instance-list">
        <div v-for="t in types" :key="'grp-' + t.id" class="twin-group">
          <div class="twin-group-head">
            <span>{{ t.name }}</span>
            <span class="mono dim">{{ t.id }}</span>
            <span class="count">{{ instancesOf(t.id).length }}</span>
          </div>
          <button
            v-for="i in instancesOf(t.id)"
            :key="i.id"
            class="twin-row"
            :class="{ active: i.id === twinState.selectedInstanceId }"
            data-testid="twin-instance-row"
            :data-id="i.id"
            @click="selectInstance(i.id)"
          >
            <span class="twin-row-name">{{ i.name }}</span>
            <span class="twin-device-chip mono">{{ i.deviceName }}</span>
            <span v-if="i.enabled === false" class="twin-chip">停用</span>
          </button>
          <div v-if="!instancesOf(t.id).length" class="twin-empty twin-empty-inline">暂无实例</div>
        </div>
        <div v-if="orphanInstances.length" class="twin-group">
          <div class="twin-group-head"><span class="warn-text">类型缺失</span></div>
          <button v-for="i in orphanInstances" :key="i.id" class="twin-row" data-testid="twin-instance-row" :data-id="i.id" @click="selectInstance(i.id)">
            <span class="twin-row-name">{{ i.name }}</span>
            <span class="mono dim">{{ i.typeId }}</span>
          </button>
        </div>
        <div v-if="!instances.length" class="twin-empty">暂无实例。先创建类型，再绑定 ThingsBoard 设备。</div>
      </div>

      <template v-if="instanceDraft">
        <div class="twin-editor-head">
          <span>实例编辑 <span class="mono dim">{{ instanceDraft.id || '（草稿）' }}</span></span>
          <span v-if="instanceDirty" class="twin-dirty">● 未保存</span>
        </div>
        <div class="form-stack">
          <div class="field-row">
            <label>实例 id</label>
            <input v-model.trim="instanceDraft.id" class="mono" data-testid="twin-inst-id" spellcheck="false" />
          </div>
          <div class="field-row">
            <label>名称</label>
            <input v-model="instanceDraft.name" data-testid="twin-inst-name" />
          </div>
          <div class="field-row">
            <label>类型</label>
            <select v-model="instanceDraft.typeId" data-testid="twin-inst-type" @change="onInstanceTypeChange">
              <option v-for="t in types" :key="t.id" :value="t.id">{{ t.name }}（{{ t.id }}）</option>
              <option v-if="!types.length" value="">（无类型）</option>
            </select>
          </div>
          <div class="field-row">
            <label>TB 设备</label>
            <input
              v-model.trim="instanceDraft.deviceName"
              class="mono grow"
              list="twin-tb-device-list"
              data-testid="twin-inst-device"
              placeholder="Pump-01 / Asset 名称"
            />
            <datalist id="twin-tb-device-list">
              <option v-for="d in twinState.tbDevices" :key="d.id" :value="d.name">{{ d.label || d.type }}</option>
            </datalist>
            <button class="small" data-testid="twin-fetch-devices" :disabled="twinState.tbLoading" @click="fetchTbDevices">
              {{ twinState.tbLoading ? '拉取中…' : '从 TB 拉取' }}
            </button>
          </div>
          <div v-if="twinState.tbDevices.length" class="twin-hint">
            TB 设备 {{ twinState.tbDevices.length }} 个：<span class="mono">{{ twinState.tbDevices.map((d) => d.name).join(' / ') }}</span>
          </div>
          <div v-if="twinState.tbError" class="twin-hint err">{{ twinState.tbError }}</div>
          <div class="field-row">
            <label>场景节点</label>
            <select v-model="instanceDraft.sceneNode" data-testid="twin-inst-node">
              <option value="">（可选）</option>
              <option v-for="n in sceneNodeOptions" :key="n.id" :value="n.id">{{ n.id }}{{ n.entityRef ? ' · ' + n.entityRef : '' }}</option>
            </select>
            <label class="check-line">
              <input v-model="instanceDraft.enabled" type="checkbox" />启用
            </label>
          </div>

          <div class="twin-subhead"><span>常数属性覆盖 constantOverrides</span></div>
          <div v-for="c in instanceConstants" :key="c.key" class="twin-attr-line">
            <label class="twin-mini-label mono">{{ c.key }}</label>
            <select v-if="c.dataType === 'boolean'" :data-override="c.key" :value="String(overrideValue(c))" @change="setOverride(c, $event.target.value)">
              <option value="">（默认 {{ c.value }}）</option>
              <option value="true">true</option>
              <option value="false">false</option>
            </select>
            <input
              v-else
              :type="c.dataType === 'number' ? 'number' : 'text'"
              :data-override="c.key"
              :value="overrideValue(c)"
              :placeholder="'默认 ' + c.value"
              @input="setOverride(c, $event.target.value)"
            />
            <button class="small" title="恢复默认值" @click="setOverride(c, '')">清除</button>
          </div>
          <div v-if="!instanceConstants.length" class="twin-empty twin-empty-inline">该类型没有常数属性</div>

          <div class="twin-actions">
            <button class="primary" data-testid="twin-save-instance" :disabled="twinState.saving" @click="saveInstance">
              {{ twinState.saving ? '保存中…' : '保存实例' }}
            </button>
            <button data-testid="twin-export-instance" @click="onExport('instance', twinState.savedInstanceId || instanceDraft.id)">导出 JSON</button>
            <button v-if="twinState.savedInstanceId" class="danger" data-testid="twin-delete-instance" @click="deleteInstance(twinState.savedInstanceId)">删除实例</button>
          </div>
        </div>
      </template>
    </template>

    <div v-if="twinState.errors.length" class="twin-errors" data-testid="twin-errors">
      <div class="twin-errors-title">校验错误 {{ twinState.errors.length }}</div>
      <div v-for="(e, i) in twinState.errors.slice(0, 12)" :key="i" class="twin-error-line">
        <span class="mono">{{ e.path }}</span> {{ e.message }}
      </div>
    </div>

    <div v-if="twinState.message" class="twin-message" :class="'msg-' + twinState.messageLevel" data-testid="twin-message">
      {{ twinState.message }}
    </div>
  </div>
</template>
