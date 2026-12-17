<script setup>
import { computed } from 'vue';
import {
  state,
  selectedComponents,
  changeComponentType,
  addComponentBinding,
  removeComponentBinding,
  groupSelected,
  ungroupSelected,
  toggleLockSelected,
  duplicateComponents,
  removeComponents,
  layerAction,
  setComponentBindingFollow,
  addComponentEvent,
  removeComponentEvent,
  addComponentEventAction,
  removeComponentEventAction,
  changeComponentEventActionType,
} from '../editor/store.js';
import { COMPONENT_TYPES } from '@viewer/src/runtime/ui2d.js';
import { COMPONENT_TYPE_LABELS, KEY_SUGGESTIONS } from '../editor/defaults.js';
import ActionEditorList from './ActionEditorList.vue';

const list = computed(() => selectedComponents());
const comp = computed(() => (list.value.length === 1 ? list.value[0] : null));
const compEvents = computed(() => comp.value?.events || []);

function isFollow(binding) {
  return binding.entity === '$selection';
}
function toggleFollow(i, checked) {
  if (comp.value) setComponentBindingFollow(comp.value.id, i, checked);
}
function eventActions(evt) {
  if (!evt.actions) evt.actions = [];
  return evt.actions;
}
function removeComponentEventActionAt(evt, action) {
  if (!comp.value) return;
  removeComponentEventAction(comp.value.id, evt.id, evt.actions.indexOf(action));
}
function changeComponentEventActionTypeAt(evt, action, type) {
  if (!comp.value) return;
  changeComponentEventActionType(comp.value.id, evt.id, evt.actions.indexOf(action), type);
}
function addComponentEventActionTo(evt, type) {
  if (comp.value) addComponentEventAction(comp.value.id, evt.id, type);
}

const entityOptions = computed(() => {
  const set = new Set(['Motor-01', 'Pump-01', 'Tank-01']);
  for (const n of state.scene?.nodes || []) if (n.entityRef) set.add(n.entityRef);
  return [...set];
});

const isChart = computed(() => comp.value && comp.value.type.startsWith('echarts.'));
const cfg = computed(() => comp.value?.config || {});

function clearGroup() {
  if (!comp.value) return;
  delete comp.value.groupId;
}
function transparentBg() {
  if (comp.value) comp.value.style = { ...(comp.value.style || {}), background: 'transparent' };
}
</script>

<template>
  <div class="form-stack">
    <template v-if="!list.length">
      <div class="empty-hint pad">未选中 2D 组件。<br />在画布中点击组件，或从左侧图层列表选择。</div>
    </template>

    <template v-else-if="list.length > 1">
      <div class="section-title">多选（{{ list.length }} 个组件）</div>
      <div class="multi-box">
        <div v-for="c in list" :key="c.id" class="multi-row">
          <span class="mono">{{ c.id }}</span>
          <span class="dim">{{ COMPONENT_TYPE_LABELS[c.type] || c.type }}</span>
        </div>
      </div>
      <div class="action-add">
        <button class="small" @click="groupSelected">成组</button>
        <button class="small" @click="ungroupSelected">解组</button>
        <button class="small" @click="toggleLockSelected">锁定/解锁</button>
        <button class="small" @click="duplicateComponents(state.selectedComponentIds)">复制</button>
        <button class="small" @click="layerAction('front')">置顶</button>
        <button class="small" @click="layerAction('back')">置底</button>
        <button class="small danger" @click="removeComponents()">删除</button>
      </div>
      <p class="hint">多选状态下仅支持批量操作；单选后才能拖拽/缩放/旋转并编辑样式与绑定。</p>
    </template>

    <template v-else-if="comp">
      <div class="section-title">
        组件属性
        <span class="mono dim">{{ comp.id }}</span>
      </div>

      <div class="field-row">
        <label>类型</label>
        <select :value="comp.type" @change="changeComponentType(comp.id, $event.target.value)">
          <option v-for="t in COMPONENT_TYPES" :key="t.type" :value="t.type">{{ t.label }}</option>
        </select>
      </div>
      <div class="field-row">
        <label>名称</label>
        <input v-model="comp.name" />
      </div>

      <div class="field-row">
        <label>位置 X / Y</label>
        <div class="inline-2">
          <input v-model.number="comp.x" type="number" step="1" />
          <input v-model.number="comp.y" type="number" step="1" />
        </div>
      </div>
      <div class="field-row">
        <label>尺寸 W / H</label>
        <div class="inline-2">
          <input v-model.number="comp.w" type="number" step="1" min="8" />
          <input v-model.number="comp.h" type="number" step="1" min="8" />
        </div>
      </div>
      <div class="field-row">
        <label>旋转（deg）</label>
        <input v-model.number="comp.rotation" type="number" step="1" />
      </div>
      <div class="field-row">
        <label>图层 zIndex</label>
        <input v-model.number="comp.zIndex" type="number" step="1" />
      </div>
      <div class="field-row">
        <label>状态</label>
        <label class="check-line"><input v-model="comp.visible" type="checkbox" :true-value="true" :false-value="false" />可见</label>
        <label class="check-line"><input v-model="comp.locked" type="checkbox" :true-value="true" :false-value="false" />锁定</label>
      </div>
      <div class="field-row">
        <label>组合 groupId</label>
        <input :value="comp.groupId || ''" readonly placeholder="（未分组）" />
        <button class="small" :disabled="!comp.groupId" @click="clearGroup">解组</button>
      </div>

      <div class="section-title">卡片样式</div>
      <div class="field-row">
        <label>背景</label>
        <input v-model="comp.style.background" placeholder="rgba(10,20,34,.82) / transparent" />
        <button class="small" title="设为透明" @click="transparentBg">透明</button>
      </div>
      <div class="field-row">
        <label>边框色</label>
        <input v-model="comp.style.borderColor" type="color" />
        <input v-model.number="comp.style.borderWidth" type="number" min="0" step="1" />
        <span class="dim">px</span>
      </div>
      <div class="field-row">
        <label>圆角 / 内边距</label>
        <div class="inline-2">
          <input v-model.number="comp.style.borderRadius" type="number" min="0" step="1" />
          <input v-model.number="comp.style.padding" type="number" min="0" step="1" />
        </div>
      </div>

      <div class="section-title">组件配置</div>
      <template v-if="comp.type === 'echarts.line' || comp.type === 'echarts.bar'">
        <div class="field-row">
          <label>标题</label>
          <input v-model="cfg.title" />
        </div>
        <div class="field-row">
          <label>选项</label>
          <label class="check-line"><input v-model="cfg.smooth" type="checkbox" />平滑</label>
          <label class="check-line" v-if="comp.type === 'echarts.line'"><input v-model="cfg.area" type="checkbox" />面积</label>
          <label class="check-line"><input v-model="cfg.showLegend" type="checkbox" />图例</label>
        </div>
        <div class="field-row">
          <label>历史点数</label>
          <input v-model.number="cfg.maxPoints" type="number" min="5" max="300" step="5" />
        </div>
        <div class="field-row">
          <label>Y 轴 min / max</label>
          <div class="inline-2">
            <input v-model.number="cfg.yMin" type="number" placeholder="auto" />
            <input v-model.number="cfg.yMax" type="number" placeholder="auto" />
          </div>
        </div>
      </template>

      <template v-else-if="comp.type === 'echarts.gauge'">
        <div class="field-row"><label>标题</label><input v-model="cfg.title" /></div>
        <div class="field-row">
          <label>量程 min / max</label>
          <div class="inline-2">
            <input v-model.number="cfg.min" type="number" />
            <input v-model.number="cfg.max" type="number" />
          </div>
        </div>
        <div class="field-row"><label>单位</label><input v-model="cfg.unit" /></div>
      </template>

      <template v-else-if="comp.type === 'text'">
        <div class="field-row">
          <label>文本</label>
          <textarea v-model="cfg.text" rows="3" placeholder="支持 {value} {unit} {entity} {key}"></textarea>
        </div>
        <div class="field-row">
          <label>字号 / 颜色</label>
          <input v-model.number="cfg.fontSize" type="number" min="8" step="1" />
          <input v-model="cfg.color" type="color" />
        </div>
        <div class="field-row">
          <label>对齐</label>
          <select v-model="cfg.align">
            <option value="left">左对齐</option>
            <option value="center">居中</option>
            <option value="right">右对齐</option>
          </select>
          <label class="check-line"><input v-model="cfg.bold" type="checkbox" />加粗</label>
        </div>
      </template>

      <template v-else-if="comp.type === 'image'">
        <div class="field-row">
          <label>图片 URL</label>
          <input v-model="cfg.src" placeholder="https://… 或 data:image/…" />
        </div>
        <div class="field-row">
          <label>填充方式</label>
          <select v-model="cfg.fit">
            <option value="contain">contain</option>
            <option value="cover">cover</option>
          </select>
          <input v-model.number="cfg.opacity" type="number" min="0" max="1" step="0.05" />
        </div>
      </template>

      <template v-else-if="comp.type === 'progress'">
        <div class="field-row"><label>标题</label><input v-model="cfg.title" /></div>
        <div class="field-row">
          <label>最大值</label>
          <input v-model.number="cfg.max" type="number" min="1" step="1" />
          <label class="check-line">条高 <input v-model.number="cfg.height" type="number" min="4" step="1" style="width: 56px" /></label>
        </div>
        <div class="field-row">
          <label>进度颜色</label>
          <input v-model="cfg.color" type="color" />
        </div>
      </template>

      <template v-else-if="comp.type === 'metric'">
        <div class="field-row"><label>标题</label><input v-model="cfg.title" /></div>
        <div class="field-row">
          <label>单位 / 精度</label>
          <input v-model="cfg.unit" placeholder="rpm / %" />
          <input v-model.number="cfg.precision" type="number" min="0" max="6" step="1" />
        </div>
        <div class="field-row">
          <label>字号 / 颜色</label>
          <input v-model.number="cfg.fontSize" type="number" min="12" step="1" />
          <input v-model="cfg.color" type="color" />
        </div>
        <div class="field-row">
          <label>前缀</label>
          <input v-model="cfg.prefix" placeholder="如 ¥ / 总计" />
        </div>
      </template>

      <div class="section-title">
        数据绑定（{{ comp.bindings?.length || 0 }}）
        <button class="small" @click="addComponentBinding(comp.id)">+ 绑定</button>
      </div>
      <div v-if="!comp.bindings?.length" class="empty-hint">未绑定遥测：组件显示占位值。</div>
      <div v-for="(b, i) in comp.bindings" :key="i" class="binding-card">
        <div class="card-head">
          <span class="dim">#{{ i + 1 }}</span>
          <span class="grow mono dim">{{ b.entity || '—' }} · {{ b.key || '—' }}</span>
          <button class="icon danger" title="删除绑定" @click="removeComponentBinding(comp.id, i)">×</button>
        </div>
        <div class="field-row">
          <label>设备 entity</label>
          <input v-model="b.entity" list="comp-entity-list" placeholder="Motor-01 或 $selection" :disabled="isFollow(b)" />
          <label class="check-line" :title="'跟随 Runtime 当前选中设备的数据（3D 点击自动切换）'">
            <input
              type="checkbox"
              data-testid="comp-follow"
              :data-binding-index="i"
              :checked="isFollow(b)"
              @change="toggleFollow(i, $event.target.checked)"
            />跟随选中
          </label>
        </div>
        <div class="field-row">
          <label>测点 key</label>
          <input v-model="b.key" list="comp-key-list" placeholder="rpm" />
        </div>
        <div class="field-row">
          <label>显示名</label>
          <input v-model="b.label" placeholder="默认 entity · key" />
        </div>
        <div class="field-row">
          <label>单位 / 精度</label>
          <input v-model="b.unit" placeholder="rpm / %" />
          <input v-model.number="b.precision" type="number" min="0" max="6" step="1" placeholder="auto" />
        </div>
        <div class="field-row">
          <label>颜色</label>
          <input v-model="b.color" type="color" />
        </div>
      </div>
      <p v-if="isChart" class="hint">折线/柱状图每个绑定 = 一条序列；仪表盘/进度条/指标卡使用绑定顺序（指标卡支持多绑定分行展示）。</p>
      <p v-if="comp.bindings?.some(isFollow)" class="hint">「跟随选中」绑定的 entity 写作 <span class="mono">$selection</span>：Runtime 中 3D 点击设备或图表联动后会切换到对应设备数据（详情卡/图表常用）。</p>

      <div class="section-title">
        组件事件（{{ compEvents.length }}）
        <span class="title-actions">
          <button class="small" data-testid="comp-event-add" @click="addComponentEvent(comp.id, 'click')">+ 点击事件</button>
          <button class="small" data-testid="comp-event-add-hover" @click="addComponentEvent(comp.id, 'hover')">+ 悬停事件</button>
        </span>
      </div>
      <div v-if="!compEvents.length" class="empty-hint">无组件事件：2D 图表/指标卡点击默认只做选中，不触发 3D 联动。可添加 click（选中节点/高亮/相机聚焦/脚本）或 hover（提示）。</div>
      <div v-for="evt in compEvents" :key="evt.id" class="card" :data-comp-event="evt.id">
        <div class="card-head">
          <input v-model="evt.id" class="mono grow" data-testid="comp-event-id" />
          <label class="check-line"><input v-model="evt.enabled" type="checkbox" />启用</label>
          <button class="icon danger" title="删除组件事件" @click="removeComponentEvent(comp.id, evt.id)">×</button>
        </div>
        <div class="field-row">
          <label>触发</label>
          <select v-model="evt.trigger.type">
            <option value="click">click 点击</option>
            <option value="hover">hover 悬停</option>
          </select>
        </div>
        <div class="subsection-title">动作 actions</div>
        <ActionEditorList
          :actions="eventActions(evt)"
          :owner-label="`${comp.id} · ${evt.id}`"
          :ai-context="{ kind: 'component-event', componentId: comp.id, componentType: comp.type, componentEventId: evt.id, triggerType: evt.trigger?.type || 'click' }"
          @add="addComponentEventActionTo(evt, $event)"
          @remove="(action) => removeComponentEventActionAt(evt, action)"
          @change-type="(action, type) => changeComponentEventActionTypeAt(evt, action, type)"
        />
      </div>
    </template>

    <datalist id="comp-entity-list">
      <option v-for="e in entityOptions" :key="e" :value="e" />
    </datalist>
    <datalist id="comp-key-list">
      <option v-for="k in KEY_SUGGESTIONS" :key="k" :value="k" />
    </datalist>
  </div>
</template>
