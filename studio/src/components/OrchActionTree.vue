<script setup>
// v1.9：编排动作树（递归）：普通动作 / if(then/else) / delay / sequence；
// 支持添加、类型切换、上下移动、拖拽排序（同一列表内）。
import { ref } from 'vue';
import {
  ORCH_ACTION_TYPES,
  ORCH_ACTION_LABELS,
  ORCH_NODE_PATHS,
  ORCH_STYLE_PATHS,
  DEFAULT_SCRIPT,
  defaultOrchAction,
} from '../editor/defaults.js';
import {
  state,
  addOrchAction,
  removeOrchAction,
  moveOrchAction,
} from '../editor/store.js';
import { openScriptEditor } from '../editor/scriptEditor.js';

const props = defineProps({
  actions: { type: Array, required: true },
  depth: { type: Number, default: 0 },
});

const dragFrom = ref(-1);

const TARGET_ACTIONS = new Set(['select', 'selectNode', 'highlight', 'highlightNode', 'flyTo']);

function scene() {
  return state.scene || {};
}

function variables() {
  return scene().variables || [];
}

function components() {
  return scene().ui?.components || [];
}

function animations() {
  return scene().animations || [];
}

function scriptIds() {
  return Object.keys(scene().scripts || {});
}

function effects() {
  return scene().effects || [];
}

function changeType(action, type) {
  const next = defaultOrchAction(type, scene());
  for (const key of Object.keys(action)) delete action[key];
  Object.assign(action, next);
}

function add(list, type) {
  addOrchAction(list, type);
}

function ensureSub(action, key) {
  if (!Array.isArray(action[key])) action[key] = [];
  return action[key];
}

function onDragStart(index) {
  dragFrom.value = index;
}
function onDrop(index) {
  if (dragFrom.value >= 0 && dragFrom.value !== index) {
    moveOrchAction(props.actions, dragFrom.value, index);
  }
  dragFrom.value = -1;
}

function valueText(action) {
  const v = action.value;
  if (v === undefined || v === null) return '';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

function parseLiteral(raw) {
  const text = String(raw ?? '');
  if (text === '') return '';
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (text === 'null') return null;
  if (/^-?\d+(\.\d+)?$/.test(text.trim())) return Number(text);
  if (/^[\[{]/.test(text.trim())) {
    try { return JSON.parse(text); } catch (_) { return text; }
  }
  return text;
}

function setValue(action, raw) {
  let val = parseLiteral(raw);
  if (action.type === 'setVariable') {
    const def = variables().find((v) => v.name === action.variable);
    if (def && def.type === 'number' && typeof val !== 'number') val = Number(val) || 0;
    if (def && def.type === 'boolean' && typeof val !== 'boolean') val = val === 'true' || val === true;
    if (def && def.type === 'string' && typeof val !== 'string') val = String(val ?? '');
    if (def && def.type === 'json' && typeof val !== 'object') {
      try { val = JSON.parse(String(raw)); } catch (_) { /* keep */ }
    }
  }
  action.value = val;
}

function setParams(action, raw) {
  try {
    const parsed = JSON.parse(String(raw || '{}'));
    action.params = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (_) {
    // 非法 JSON 暂存为原始文本节点便于继续编辑（校验会提示 schema 不通过）
    action.params = {};
  }
}

function scriptSource(action) {
  return action.scriptId ? 'ref' : 'inline';
}

function setScriptSource(action, mode) {
  if (mode === 'ref') {
    action.scriptId = scriptIds()[0] || '';
    action.script = '';
  } else {
    action.scriptId = '';
    action.script = action.script || DEFAULT_SCRIPT;
  }
}

function editScript(action) {
  openScriptEditor({
    title: '编排脚本动作',
    code: action.script || DEFAULT_SCRIPT,
    apply: (code) => {
      action.script = String(code || '');
      action.scriptId = '';
    },
    aiContext: { kind: 'orchestration-script' },
  });
}

function jump(action) {
  const prev = props.actions.indexOf(action);
  if (prev > 0) moveOrchAction(props.actions, prev, prev - 1);
}
function down(action) {
  const prev = props.actions.indexOf(action);
  if (prev >= 0 && prev < props.actions.length - 1) moveOrchAction(props.actions, prev, prev + 1);
}
function remove(action) {
  removeOrchAction(props.actions, action);
}
</script>

<template>
  <div class="orch-tree" :class="{ nested: depth > 0 }" :data-depth="depth">
    <div
      v-for="(action, index) in actions"
      :key="index"
      class="orch-act"
      :class="{ branch: action.type === 'if' || action.type === 'sequence' }"
      draggable="true"
      :data-testid="`orch-action-${depth}-${index}`"
      @dragstart="onDragStart(index)"
      @dragover.prevent
      @drop="onDrop(index)"
    >
      <div class="orch-act-head">
        <span class="orch-drag" title="拖拽排序">⋮⋮</span>
        <select class="orch-type" :value="action.type" @change="changeType(action, $event.target.value)">
          <option v-for="t in ORCH_ACTION_TYPES" :key="t" :value="t">{{ ORCH_ACTION_LABELS[t] || t }}</option>
        </select>
        <span class="grow"></span>
        <button class="icon" title="上移" @click="jump(action)">↑</button>
        <button class="icon" title="下移" @click="down(action)">↓</button>
        <button class="icon danger" title="删除动作" @click="remove(action)">×</button>
      </div>

      <div class="orch-act-body">
        <!-- 选择 / 高亮 / 聚焦 -->
        <template v-if="TARGET_ACTIONS.has(action.type)">
          <div class="row">
            <label>目标</label>
            <input v-model.trim="action.node" placeholder="$selection / 节点 id / 实体名" />
          </div>
          <div class="row" v-if="action.type === 'select'">
            <label>面板</label>
            <input v-model.trim="action.panel" placeholder="entity-detail（可选）" />
          </div>
          <div class="row" v-if="action.type === 'highlight' || action.type === 'highlightNode'">
            <label>颜色</label>
            <input v-model.trim="action.color" placeholder="#ffb454" />
            <label class="inline">ms</label>
            <input v-model.number="action.ttlMs" type="number" min="0" class="num" />
          </div>
          <div class="row" v-if="action.type === 'flyTo'">
            <label>时长 ms</label>
            <input v-model.number="action.durationMs" type="number" min="100" max="10000" class="num" />
            <label class="inline">系数</label>
            <input v-model.number="action.radiusFactor" type="number" min="0.2" max="5" step="0.1" class="num" />
          </div>
        </template>

        <!-- toast -->
        <template v-else-if="action.type === 'toast'">
          <div class="row">
            <label>文案</label>
            <input v-model="action.message" placeholder="{label} 告警（{key}）" />
          </div>
          <div class="row">
            <label>级别</label>
            <select v-model="action.level">
              <option value="info">info</option>
              <option value="warning">warning</option>
              <option value="error">error</option>
            </select>
            <label class="inline">ms</label>
            <input v-model.number="action.ttlMs" type="number" min="0" class="num" />
          </div>
        </template>

        <!-- jump -->
        <template v-else-if="action.type === 'jump'">
          <div class="row">
            <label>URL</label>
            <input v-model.trim="action.url" placeholder="http://localhost:8080/dashboards" />
          </div>
          <div class="row">
            <label>窗口</label>
            <select v-model="action.target">
              <option value="_blank">新窗口 _blank</option>
              <option value="_self">当前窗口 _self</option>
            </select>
          </div>
        </template>

        <!-- playAnimation -->
        <template v-else-if="action.type === 'playAnimation'">
          <div class="row">
            <label>动画</label>
            <select v-model="action.animation">
              <option value="">—</option>
              <option v-for="a in animations()" :key="a.id" :value="a.id">{{ a.name || a.id }}</option>
            </select>
            <label class="inline"><input v-model="action.restart" type="checkbox" /> 从头播放</label>
          </div>
        </template>

        <!-- effect（②粒子增强：激活 / burst / 参数映射） -->
        <template v-else-if="action.type === 'effect'">
          <div class="row">
            <label>特效</label>
            <select v-model="action.effect" data-testid="orch-effect-id">
              <option value="">—</option>
              <option v-for="fx in effects()" :key="fx.id" :value="fx.id">{{ fx.id }}（{{ fx.type }}）</option>
            </select>
            <label class="inline"><input v-model="action.enabled" type="checkbox" /> 启用</label>
            <label class="inline">burst</label>
            <input v-model.number="action.burst" type="number" min="1" max="500" class="num" placeholder="可选" />
          </div>
          <div class="row">
            <label>映射</label>
            <select v-model="action.param" data-testid="orch-effect-param">
              <option value="">（不映射）</option>
              <option value="intensity">intensity</option>
              <option value="emitRate">emitRate</option>
              <option value="color">color</option>
            </select>
            <label class="inline">值</label>
            <input :value="valueText(action)" placeholder="数值 / #RRGGBB" @change="setValue(action, $event.target.value)" />
          </div>
          <div class="row">
            <label>值表达式</label>
            <input v-model.trim="action.valueExpr" class="mono-input" placeholder="telemetry.pump01.rpm" data-testid="orch-effect-value-expr" />
          </div>
          <div class="row">
            <label>区间</label>
            <input v-model.number="action.min" type="number" class="num" placeholder="min" />
            <input v-model.number="action.max" type="number" class="num" placeholder="max" />
            <input v-model.number="action.outMin" type="number" class="num" placeholder="outMin" />
            <input v-model.number="action.outMax" type="number" class="num" placeholder="outMax" />
          </div>
        </template>

        <!-- script -->
        <template v-else-if="action.type === 'script'">
          <div class="row">
            <label>来源</label>
            <select :value="scriptSource(action)" @change="setScriptSource(action, $event.target.value)">
              <option value="inline">内联脚本</option>
              <option value="ref">引用脚本表</option>
            </select>
            <select v-if="scriptSource(action) === 'ref'" v-model="action.scriptId">
              <option v-for="sid in scriptIds()" :key="sid" :value="sid">{{ sid }}</option>
            </select>
            <button v-else class="mini-btn" data-testid="orch-script-edit" @click="editScript(action)">编辑脚本…</button>
            <label class="inline">超时 ms</label>
            <input v-model.number="action.timeoutMs" type="number" min="100" max="5000" class="num" />
          </div>
        </template>

        <!-- setVariable -->
        <template v-else-if="action.type === 'setVariable'">
          <div class="row">
            <label>变量</label>
            <select v-model="action.variable">
              <option value="">—</option>
              <option v-for="v in variables()" :key="v.name" :value="v.name">{{ v.name }}（{{ v.type }}）</option>
            </select>
            <label class="inline">值</label>
            <input :value="valueText(action)" placeholder="字面值或 JSON" @change="setValue(action, $event.target.value)" />
          </div>
          <div class="row">
            <label>值表达式</label>
            <input v-model.trim="action.valueExpr" placeholder="可选：variables.count + 1" class="mono-input" />
          </div>
        </template>

        <!-- setNodeVisible -->
        <template v-else-if="action.type === 'setNodeVisible'">
          <div class="row">
            <label>目标</label>
            <input v-model.trim="action.node" placeholder="$selection / 节点 id / 实体名" />
            <label class="inline"><input v-model="action.visible" type="checkbox" /> 可见</label>
          </div>
          <div class="row">
            <label>值表达式</label>
            <input v-model.trim="action.valueExpr" placeholder="可选" class="mono-input" />
          </div>
        </template>

        <!-- setNodeProperty -->
        <template v-else-if="action.type === 'setNodeProperty'">
          <div class="row">
            <label>目标</label>
            <input v-model.trim="action.node" placeholder="$selection / 节点 id / 实体名" />
            <label class="inline">路径</label>
            <select v-model="action.path">
              <option v-for="p in ORCH_NODE_PATHS" :key="p" :value="p">{{ p }}</option>
            </select>
          </div>
          <div class="row">
            <label>值</label>
            <input :value="valueText(action)" @change="setValue(action, $event.target.value)" />
            <label class="inline">值表达式</label>
            <input v-model.trim="action.valueExpr" class="mono-input" placeholder="可选" />
          </div>
        </template>

        <!-- setComponentProp -->
        <template v-else-if="action.type === 'setComponentProp'">
          <div class="row">
            <label>组件</label>
            <select v-model="action.component">
              <option value="">—</option>
              <option v-for="c in components()" :key="c.id" :value="c.id">{{ c.name || c.id }}（{{ c.id }}）</option>
            </select>
            <label class="inline">属性</label>
            <select v-model="action.path">
              <option v-for="p in ORCH_STYLE_PATHS" :key="p" :value="p">{{ p }}</option>
            </select>
          </div>
          <div class="row">
            <label>值</label>
            <input :value="valueText(action)" @change="setValue(action, $event.target.value)" />
            <label class="inline">值表达式</label>
            <input v-model.trim="action.valueExpr" class="mono-input" placeholder="可选" />
          </div>
        </template>

        <!-- deviceRpc -->
        <template v-else-if="action.type === 'deviceRpc'">
          <div class="row">
            <label>设备</label>
            <input v-model.trim="action.device" placeholder="Pump-01" />
            <label class="inline">方法</label>
            <input v-model.trim="action.method" placeholder="toggle" />
          </div>
          <div class="row">
            <label>参数 JSON</label>
            <input :value="JSON.stringify(action.params || {})" class="mono-input" @change="setParams(action, $event.target.value)" />
          </div>
          <div class="row">
            <label>结果写入变量</label>
            <input v-model.trim="action.assign" placeholder="可选：变量名" />
            <label class="inline">超时 ms</label>
            <input v-model.number="action.timeoutMs" type="number" min="100" max="10000" class="num" />
          </div>
        </template>

        <!-- emitEvent -->
        <template v-else-if="action.type === 'emitEvent'">
          <div class="row">
            <label>事件名</label>
            <input v-model.trim="action.event" placeholder="my-event" />
          </div>
          <div class="row">
            <label>数据</label>
            <input :value="action.detail === null || action.detail === undefined ? '' : JSON.stringify(action.detail)" class="mono-input" placeholder="可选 JSON" @change="action.detail = $event.target.value ? parseLiteral($event.target.value) : null" />
          </div>
        </template>

        <!-- delay -->
        <template v-else-if="action.type === 'delay'">
          <div class="row">
            <label>延时 ms</label>
            <input v-model.number="action.ms" type="number" min="0" max="60000" class="num" />
            <span class="hint">上限 60s；超时会被 Runtime 截断</span>
          </div>
        </template>

        <!-- if -->
        <template v-else-if="action.type === 'if'">
          <div class="row">
            <label>条件</label>
            <input v-model.trim="action.condition" class="mono-input" placeholder="telemetry['Pump-01'].temperature > 70" data-testid="orch-if-condition" />
          </div>
          <div class="orch-branch">
            <div class="orch-branch-head">then（条件为真）</div>
            <OrchActionTree :actions="ensureSub(action, 'then')" :depth="depth + 1" />
            <div class="orch-add-row">
              <button class="mini-btn" @click="add(ensureSub(action, 'then'), 'toast')">+ 动作</button>
              <button class="mini-btn" @click="add(ensureSub(action, 'then'), 'delay')">+ 延时</button>
              <button class="mini-btn" @click="add(ensureSub(action, 'then'), 'if')">+ if</button>
              <button class="mini-btn" @click="add(ensureSub(action, 'then'), 'sequence')">+ 序列</button>
            </div>
          </div>
          <div class="orch-branch">
            <div class="orch-branch-head">else（条件为假，可选）</div>
            <OrchActionTree :actions="ensureSub(action, 'else')" :depth="depth + 1" />
            <div class="orch-add-row">
              <button class="mini-btn" @click="add(ensureSub(action, 'else'), 'toast')">+ 动作</button>
              <button class="mini-btn" @click="add(ensureSub(action, 'else'), 'delay')">+ 延时</button>
              <button class="mini-btn" @click="add(ensureSub(action, 'else'), 'if')">+ if</button>
            </div>
          </div>
        </template>

        <!-- sequence -->
        <template v-else-if="action.type === 'sequence'">
          <div class="orch-branch">
            <div class="orch-branch-head">sequence（顺序执行）</div>
            <OrchActionTree :actions="ensureSub(action, 'actions')" :depth="depth + 1" />
            <div class="orch-add-row">
              <button class="mini-btn" @click="add(ensureSub(action, 'actions'), 'toast')">+ 动作</button>
              <button class="mini-btn" @click="add(ensureSub(action, 'actions'), 'delay')">+ 延时</button>
              <button class="mini-btn" @click="add(ensureSub(action, 'actions'), 'if')">+ if</button>
            </div>
          </div>
        </template>

        <div v-else class="hint">该动作类型无额外参数。</div>
      </div>
    </div>

    <div class="orch-add-row" v-if="actions.length === 0">
      <span class="hint">空列表</span>
    </div>
    <div class="orch-add-row">
      <button class="mini-btn" data-testid="orch-add-action" @click="add(actions, 'toast')">+ 动作</button>
      <button class="mini-btn" @click="add(actions, 'if')">+ if</button>
      <button class="mini-btn" @click="add(actions, 'delay')">+ 延时</button>
      <button class="mini-btn" @click="add(actions, 'sequence')">+ 序列</button>
      <button class="mini-btn" data-testid="orch-add-effect" @click="add(actions, 'effect')">+ 粒子特效</button>
    </div>
  </div>
</template>

<style scoped>
.orch-tree { display: flex; flex-direction: column; gap: 6px; }
.orch-tree.nested {
  border-left: 2px solid rgba(120, 170, 255, 0.25);
  padding-left: 8px;
  margin: 4px 0;
}
.orch-act {
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.025);
  padding: 6px;
}
.orch-act.branch { background: rgba(90, 140, 255, 0.05); }
.orch-act-head { display: flex; align-items: center; gap: 4px; }
.orch-drag { cursor: grab; opacity: 0.45; font-size: 11px; user-select: none; }
.orch-type { max-width: 190px; }
.orch-act-body { display: flex; flex-direction: column; gap: 4px; margin-top: 6px; }
.orch-act .row { display: flex; align-items: center; gap: 6px; }
.orch-act .row > label { min-width: 54px; font-size: 11px; opacity: 0.75; }
.orch-act .row > label.inline {
  min-width: 0;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  white-space: nowrap;
}
.orch-act .row > input, .orch-act .row > select { flex: 1; min-width: 0; }
.orch-act .row > input.num { flex: 0 0 72px; }
.orch-act .row > input.mono-input { font-family: ui-monospace, Consolas, monospace; font-size: 11px; }
.orch-branch {
  border: 1px dashed rgba(120, 170, 255, 0.28);
  border-radius: 5px;
  padding: 5px 6px;
  margin-top: 4px;
}
.orch-branch-head { font-size: 11px; opacity: 0.72; margin-bottom: 3px; }
.orch-add-row { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
.mini-btn {
  font-size: 11px;
  padding: 2px 7px;
  border-radius: 4px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.05);
  color: inherit;
  cursor: pointer;
}
.mini-btn:hover { background: rgba(120, 170, 255, 0.16); }
.orch-act .icon { padding: 0 5px; line-height: 1.3; }
.hint { font-size: 11px; opacity: 0.55; }
</style>
