<script setup>
import { computed } from 'vue';
import { changeRuleType } from '../editor/store.js';
import { RULE_TYPES, RULE_TYPE_LABELS } from '../editor/defaults.js';

const props = defineProps({ rule: { type: Object, required: true } });

const p = computed(() => {
  const r = props.rule;
  const q = r.params || (r.params = {});
  if (r.type === 'color' && !Array.isArray(q.stops)) {
    q.stops = [{ at: 0, color: '#1a4dd9' }, { at: 1, color: '#ff3814' }];
  }
  if (r.type === 'color' && !q.channel) q.channel = 'emissive';
  return q;
});

const PROPERTY_PATHS = [
  'rotation.x', 'rotation.y', 'rotation.z',
  'position.x', 'position.y', 'position.z',
  'scaling.x', 'scaling.y', 'scaling.z',
  'material.alpha', 'material.emissiveColor',
];
</script>

<template>
  <div class="rule-common">
    <div class="field-row">
      <label>类型</label>
      <select :value="rule.type" @change="changeRuleType(rule, $event.target.value)">
        <option v-for="t in RULE_TYPES" :key="t" :value="t">{{ RULE_TYPE_LABELS[t] }}</option>
      </select>
    </div>

    <template v-if="rule.type === 'spin'">
      <div class="field-row">
        <label>倍率 factor</label>
        <input v-model.number="p.factor" type="number" step="0.005" />
      </div>
      <div class="field-row">
        <label>轴 axis</label>
        <select v-model="p.axis">
          <option value="x">x</option>
          <option value="y">y</option>
          <option value="z">z</option>
        </select>
      </div>
    </template>

    <template v-else-if="rule.type === 'heat'">
      <div class="field-row">
        <label>量程 min / max</label>
        <div class="inline-2">
          <input v-model.number="p.min" type="number" step="1" />
          <input v-model.number="p.max" type="number" step="1" />
        </div>
      </div>
      <div class="field-row">
        <label>冷 / 热色</label>
        <div class="color-line">
          <input v-model="p.cold" type="color" />
          <input v-model="p.hot" type="color" />
        </div>
      </div>
    </template>

    <template v-else-if="rule.type === 'blink'">
      <div class="field-row">
        <label>闪烁颜色</label>
        <input v-model="p.color" type="color" />
      </div>
    </template>

    <template v-else-if="rule.type === 'level'">
      <div class="field-row">
        <label>满高 height</label>
        <input v-model.number="p.height" type="number" step="0.1" />
      </div>
      <div class="field-row">
        <label>基准 baseY</label>
        <input v-model.number="p.baseY" type="number" step="0.1" />
      </div>
    </template>

    <template v-else-if="rule.type === 'property'">
      <div class="field-row">
        <label>属性 path</label>
        <input v-model="p.path" list="property-paths" placeholder="rotation.y / material.alpha" />
        <datalist id="property-paths">
          <option v-for="path in PROPERTY_PATHS" :key="path" :value="path" />
        </datalist>
      </div>
      <div class="field-row">
        <label>测点 min / max</label>
        <div class="inline-2">
          <input v-model.number="p.min" type="number" step="1" />
          <input v-model.number="p.max" type="number" step="1" />
        </div>
      </div>
      <div class="field-row">
        <label>映射 from / to</label>
        <div class="inline-2">
          <input v-model.number="p.from" type="number" step="0.1" />
          <input v-model.number="p.to" type="number" step="0.1" />
        </div>
      </div>
    </template>

    <template v-else-if="rule.type === 'color'">
      <div class="field-row">
        <label>测点 min / max</label>
        <div class="inline-2">
          <input v-model.number="p.min" type="number" step="1" />
          <input v-model.number="p.max" type="number" step="1" />
        </div>
      </div>
      <div class="field-row">
        <label>材质通道</label>
        <select v-model="p.channel">
          <option value="emissive">emissive</option>
          <option value="diffuse">diffuse</option>
        </select>
      </div>
      <div class="field-row">
        <label>色标 stops</label>
        <div class="stops">
          <div v-for="(stop, i) in p.stops" :key="i" class="stop-row">
            <input v-model.number="stop.at" type="number" min="0" max="1" step="0.05" />
            <input v-model="stop.color" type="color" />
            <button class="icon danger" @click="p.stops.splice(i, 1)">×</button>
          </div>
          <button class="ghost" @click="p.stops.push({ at: 0.5, color: '#ffd447' })">+ 色标</button>
        </div>
      </div>
    </template>
  </div>
</template>
