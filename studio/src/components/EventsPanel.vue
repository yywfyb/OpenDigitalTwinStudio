<script setup>
import { computed, watch } from 'vue';
import {
  state,
  addEvent,
  removeEvent,
  addAction,
  removeAction,
  changeActionType,
  addScriptEntry,
  removeScriptEntry,
  renameScriptEntry,
  validateNow,
} from '../editor/store.js';
import {
  defaultEvent,
  KEY_SUGGESTIONS,
  DEFAULT_SCRIPT,
} from '../editor/defaults.js';
import { ensureV13 } from '../editor/defaults.js';
import { openScriptEditor } from '../editor/scriptEditor.js';
import ActionEditorList from './ActionEditorList.vue';

function normalize() {
  for (const evt of state.scene?.events || []) {
    evt.trigger = evt.trigger || { type: 'click' };
    evt.trigger.match = evt.trigger.match || {};
    evt.actions = evt.actions || [];
  }
}
normalize();
watch(() => state.scene, normalize, { deep: false });

const events = computed(() => state.scene?.events || []);
const scripts = computed(() => state.scene?.scripts || {});
const scriptIds = computed(() => Object.keys(scripts.value));
const scriptCount = computed(() => scriptIds.value.length);

function changeTrigger(evt, type) {
  evt.trigger = defaultEvent(type).trigger;
}

function parseValue(raw) {
  if (raw === '') return undefined;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  const n = Number(raw);
  return Number.isFinite(n) ? n : raw;
}

function setTriggerValue(evt, e) {
  const v = parseValue(e.target.value);
  if (v === undefined) delete evt.trigger.value;
  else evt.trigger.value = v;
}

function scriptPreview(code) {
  const lines = String(code || '').split('\n').filter((l) => l.trim()).slice(0, 3);
  const text = lines.join('\n');
  return text.length > 180 ? text.slice(0, 180) + ' …' : text || '（空脚本）';
}

function onRenameScript(id, e) {
  if (!renameScriptEntry(id, e.target.value)) e.target.value = id;
}

function editTableScript(id) {
  if (!id) return;
  ensureV13(state.scene);
  openScriptEditor({
    title: `复用脚本 · ${id}`,
    code: scripts.value[id] || DEFAULT_SCRIPT,
    aiContext: { kind: 'table-script', scriptId: id },
    apply(code) {
      if (!state.scene.scripts) state.scene.scripts = {};
      state.scene.scripts[id] = code;
      validateNow();
    },
  });
}
</script>

<template>
  <div class="form-stack">
    <div class="section-title">
      事件 events（{{ events.length }}）
      <span class="title-actions">
        <button class="small" @click="addEvent('click')">+ 点击事件</button>
        <button class="small" @click="addEvent('telemetry')">+ 遥测事件</button>
      </span>
    </div>

    <div v-for="evt in events" :key="evt.id" class="card">
      <div class="card-head">
        <input v-model="evt.id" class="mono grow" />
        <label class="check-line"><input v-model="evt.enabled" type="checkbox" />启用</label>
        <button class="icon danger" title="删除事件" @click="removeEvent(evt)">×</button>
      </div>

      <div class="field-row">
        <label>触发方式</label>
        <select :value="evt.trigger.type" @change="changeTrigger(evt, $event.target.value)">
          <option value="click">click 点击</option>
          <option value="telemetry">telemetry 遥测</option>
        </select>
      </div>

      <template v-if="evt.trigger.type === 'click'">
        <div class="field-row">
          <label>节点通配</label>
          <input v-model="evt.trigger.match.nodePattern" placeholder="* / motor01 / procedural.motor" />
        </div>
        <div class="field-row">
          <label>设备通配</label>
          <input v-model="evt.trigger.match.entityPattern" placeholder="Motor-*（可留空）" />
        </div>
      </template>

      <template v-else>
        <div class="field-row">
          <label>设备通配</label>
          <input v-model="evt.trigger.match.entityPattern" placeholder="* / Motor-*" />
        </div>
        <div class="field-row">
          <label>测点 key</label>
          <input v-model="evt.trigger.match.key" list="event-keys" placeholder="alarm" />
        </div>
        <div class="field-row">
          <label>条件 when</label>
          <select v-model="evt.trigger.when">
            <option value="truthy">truthy</option>
            <option value="falsy">falsy</option>
            <option value="gt">gt &gt;</option>
            <option value="gte">gte ≥</option>
            <option value="lt">lt &lt;</option>
            <option value="lte">lte ≤</option>
            <option value="eq">eq =</option>
            <option value="neq">neq ≠</option>
          </select>
        </div>
        <div class="field-row" v-if="!['truthy', 'falsy'].includes(evt.trigger.when)">
          <label>阈值 value</label>
          <input :value="evt.trigger.value ?? ''" @change="setTriggerValue(evt, $event)" />
        </div>
        <div class="hint">遥测事件按上升沿触发：条件从未满足变为满足时执行一次。</div>
      </template>

      <div class="subsection-title">动作 actions</div>
      <ActionEditorList
        :actions="evt.actions"
        :owner-label="evt.id"
        :ai-context="{
          kind: 'event-action',
          eventId: evt.id,
          trigger: evt.trigger,
          nodePattern: evt.trigger?.match?.nodePattern || null,
          entityPattern: evt.trigger?.match?.entityPattern || null,
        }"
        @add="addAction(evt, $event)"
        @remove="removeAction(evt, $event)"
        @change-type="(action, type) => changeActionType(action, type)"
      />
    </div>
    <div v-if="!events.length" class="empty-hint">暂无事件。</div>

    <div class="section-title">
      复用脚本 scripts（{{ scriptCount }}）
      <span class="title-actions">
        <button class="small" data-testid="script-add-entry" @click="addScriptEntry()">+ 新建脚本</button>
      </span>
    </div>
    <div v-for="sid in scriptIds" :key="sid" class="card script-entry" :data-script="sid">
      <div class="card-head">
        <input class="mono grow" :value="sid" @change="onRenameScript(sid, $event)" />
        <button class="small" :data-edit-script="sid" @click="editTableScript(sid)">编辑</button>
        <button class="icon danger" title="删除脚本" @click="removeScriptEntry(sid)">×</button>
      </div>
      <pre class="script-preview mono">{{ scriptPreview(scripts[sid]) }}</pre>
    </div>
    <div v-if="!scriptCount" class="empty-hint">scripts 表用于跨事件复用脚本：脚本动作里选「引用 scripts 表」，或点「+ 新建脚本」。</div>

    <datalist id="event-keys">
      <option v-for="k in KEY_SUGGESTIONS" :key="k" :value="k" />
    </datalist>
  </div>
</template>
