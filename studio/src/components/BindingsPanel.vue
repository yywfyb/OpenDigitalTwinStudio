<script setup>
import { computed } from 'vue';
import RuleParams from './RuleParams.vue';
import {
  state,
  addRule,
  addBatchRule,
  removeRule,
  removeBatchRule,
  batchPreview,
} from '../editor/store.js';
import { collectNodeNames, KEY_SUGGESTIONS } from '../editor/defaults.js';
import { twinState } from '../editor/twinsStore.js';
import { allTwinAttrs } from '@viewer/src/runtime/twins.js';

function isTwinRule(rule) {
  return !!rule && !!rule.source && (rule.source.twin !== undefined || /^twin:\/\//.test(String(rule.source.entity || '')));
}

function normalize() {
  const b = state.scene?.bindings;
  if (!b) return;
  for (const rule of b.rules || []) {
    rule.source = rule.source || { entity: '', key: '' };
    if (rule.source.twin !== undefined) {
      delete rule.source.entity;
      delete rule.source.key;
    } else {
      rule.source.entity = rule.source.entity || '';
      rule.source.key = rule.source.key || '';
    }
    rule.target = rule.target || { node: '' };
    rule.params = rule.params || {};
  }
  for (const rule of b.batchRules || []) {
    rule.match = rule.match || { entityPattern: '*', key: '' };
    rule.target = rule.target || { nodeTemplate: '{root}.body' };
    rule.params = rule.params || {};
  }
}
normalize();

const rules = computed(() => state.scene?.bindings?.rules || []);
const batchRules = computed(() => state.scene?.bindings?.batchRules || []);
const entityOptions = computed(() => {
  const set = new Set(['Motor-01', 'Pump-01', 'Tank-01']);
  for (const n of state.scene?.nodes || []) if (n.entityRef) set.add(n.entityRef);
  for (const i of twinState.instances || []) set.add(`twin://${i.id}`);
  return [...set];
});
const twinOptions = computed(() => (twinState.instances || []).map((i) => i.id));
const twinAttrOptions = computed(() => {
  const keys = new Set();
  for (const t of twinState.types || []) for (const a of allTwinAttrs(t)) keys.add(a.key);
  return [...keys];
});
const targetNames = computed(() => [...collectNodeNames(state.scene || {})]);

function preview(rule) {
  return batchPreview(rule);
}

function toTwinSource(rule) {
  rule.source = { twin: twinOptions.value[0] || '', attr: twinAttrOptions.value[0] || '' };
}

function toDeviceSource(rule) {
  rule.source = { entity: '', key: '' };
}
</script>

<template>
  <div class="form-stack">
    <div class="section-title">
      直接规则 rules（{{ rules.length }}）
      <button class="small" @click="addRule">+ 添加</button>
    </div>
    <div v-for="rule in rules" :key="rule.id" class="card">
      <div class="card-head">
        <input v-model="rule.id" class="mono grow" />
        <span v-if="isTwinRule(rule)" class="twin-chip">twin</span>
        <label class="check-line"><input v-model="rule.enabled" type="checkbox" />启用</label>
        <button class="icon danger" title="删除规则" @click="removeRule(rule)">×</button>
      </div>
      <template v-if="rule.source.twin !== undefined">
        <div class="field-row">
          <label>孪生体实例</label>
          <input v-model.trim="rule.source.twin" list="twin-list" class="mono" placeholder="pump-01" />
        </div>
        <div class="field-row">
          <label>属性 attr</label>
          <input v-model.trim="rule.source.attr" list="twin-attr-list" class="mono" placeholder="rpm" />
        </div>
        <div class="field-row">
          <span class="hint grow">寻址：twin://{{ rule.source.twin || '…' }}/{{ rule.source.attr || '…' }}</span>
          <button class="small" @click="toDeviceSource(rule)">改为设备寻址</button>
        </div>
      </template>
      <template v-else>
        <div class="field-row">
          <label>设备 entity</label>
          <input v-model="rule.source.entity" list="entity-list" placeholder="Motor-01 / twin://pump-01" />
        </div>
        <div class="field-row">
          <label>测点 key</label>
          <input v-model="rule.source.key" list="key-list" placeholder="rpm" />
        </div>
        <div class="field-row">
          <span class="hint grow">支持孪生体寻址（entity 填 twin://&lt;实例&gt;）</span>
          <button class="small" :disabled="!twinOptions.length" @click="toTwinSource(rule)">改为孪生体寻址</button>
        </div>
      </template>
      <div class="field-row">
        <label>目标节点</label>
        <input v-model="rule.target.node" list="target-list" placeholder="motor01.shaft" />
      </div>
      <RuleParams :rule="rule" />
    </div>
    <div v-if="!rules.length" class="empty-hint">暂无直接规则，点击“添加”。</div>

    <div class="section-title">
      批量规则 batchRules（{{ batchRules.length }}）
      <button class="small" @click="addBatchRule">+ 添加</button>
    </div>
    <div v-for="rule in batchRules" :key="rule.id" class="card">
      <div class="card-head">
        <input v-model="rule.id" class="mono grow" />
        <label class="check-line"><input v-model="rule.enabled" type="checkbox" />启用</label>
        <button class="icon danger" title="删除规则" @click="removeBatchRule(rule)">×</button>
      </div>
      <div class="field-row">
        <label>设备通配</label>
        <input v-model="rule.match.entityPattern" placeholder="Motor-* / *" />
      </div>
      <div class="field-row">
        <label>测点 key</label>
        <input v-model="rule.match.key" list="key-list" placeholder="temperature" />
      </div>
      <div class="field-row">
        <label>目标模板</label>
        <input v-model="rule.target.nodeTemplate" class="mono" placeholder="{root}.body" />
      </div>
      <div class="batch-preview">
        <div class="batch-preview-title">命中预览（{root} → 节点 id，{entity} → 设备名）</div>
        <div v-if="!preview(rule).length" class="warn-text">没有匹配的实体</div>
        <div v-for="hit in preview(rule)" :key="hit.nodeId" class="batch-hit" :class="{ bad: !hit.exists }">
          {{ hit.entity }} → <span class="mono">{{ hit.target }}</span> {{ hit.exists ? '✓' : '× 目标不存在' }}
        </div>
      </div>
      <RuleParams :rule="rule" />
    </div>
    <div v-if="!batchRules.length" class="empty-hint">暂无批量规则。批量规则按设备名通配自动展开到多台设备。</div>

    <datalist id="entity-list">
      <option v-for="e in entityOptions" :key="e" :value="e" />
    </datalist>
    <datalist id="key-list">
      <option v-for="k in KEY_SUGGESTIONS" :key="k" :value="k" />
    </datalist>
    <datalist id="target-list">
      <option v-for="t in targetNames" :key="t" :value="t" />
    </datalist>
    <datalist id="twin-list">
      <option v-for="t in twinOptions" :key="t" :value="t" />
    </datalist>
    <datalist id="twin-attr-list">
      <option v-for="a in twinAttrOptions" :key="a" :value="a" />
    </datalist>
  </div>
</template>
