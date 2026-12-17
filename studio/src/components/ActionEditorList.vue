<script setup>
// 动作编辑器（P2.5-M1）：场景事件与 2D 组件事件共用。
// actions 直接使用响应式对象；字段修改由父级 store 的深度 watch 触发校验。
import { computed } from 'vue';
import {
  state,
  setScriptSource,
  validateNow,
} from '../editor/store.js';
import { ensureV13, EVENT_ACTION_TYPES, EVENT_ACTION_LABELS, DEFAULT_SCRIPT } from '../editor/defaults.js';
import { openScriptEditor } from '../editor/scriptEditor.js';

const props = defineProps({
  actions: { type: Array, default: () => [] },
  ownerLabel: { type: String, default: '' },
  aiContext: { type: Object, default: null },
});
const emit = defineEmits(['add', 'remove', 'change-type']);

const scripts = computed(() => state.scene?.scripts || {});
const scriptIds = computed(() => Object.keys(scripts.value));
const effectsList = computed(() => state.scene?.effects || []);

function scriptPreview(code) {
  const lines = String(code || '').split('\n').filter((l) => l.trim()).slice(0, 3);
  const text = lines.join('\n');
  return text.length > 180 ? text.slice(0, 180) + ' …' : text || '（空脚本）';
}

function editActionScript(action) {
  ensureV13(state.scene);
  openScriptEditor({
    title: `脚本动作 · ${props.ownerLabel || '事件'}`,
    code: action.script || DEFAULT_SCRIPT,
    aiContext: {
      ...(props.aiContext || {}),
      actionIndex: props.actions.indexOf(action),
    },
    apply(code) {
      action.script = code;
      delete action.scriptId;
      validateNow();
    },
  });
}

function editTableScript(id) {
  if (!id) return;
  openScriptEditor({
    title: `复用脚本 · ${id}`,
    code: scripts.value[id] || DEFAULT_SCRIPT,
    aiContext: { ...(props.aiContext || {}), kind: 'table-script', scriptId: id },
    apply(code) {
      if (!state.scene.scripts) state.scene.scripts = {};
      state.scene.scripts[id] = code;
      validateNow();
    },
  });
}

function isLinkAction(action) {
  return ['selectNode', 'highlightNode', 'flyTo'].includes(action.type);
}

function isHighlightLink(action) {
  return action.type === 'highlightNode' || action.type === 'highlight';
}
</script>

<template>
  <div class="action-list">
    <div v-for="(action, i) in actions" :key="i" class="action-card">
      <div class="card-head">
        <select :value="action.type" @change="emit('change-type', action, $event.target.value)">
          <option v-for="t in EVENT_ACTION_TYPES" :key="t" :value="t">{{ EVENT_ACTION_LABELS[t] }}</option>
        </select>
        <button class="icon danger" title="删除动作" @click="emit('remove', action)">×</button>
      </div>

      <template v-if="action.type === 'select'">
        <div class="field-row">
          <label>面板 panel</label>
          <input v-model="action.panel" placeholder="entity-detail" />
        </div>
      </template>

      <template v-else-if="isLinkAction(action)">
        <div class="field-row">
          <label>目标 node</label>
          <input
            v-model="action.node"
            list="dt-action-targets"
            placeholder="$binding / $selection / 节点 id / 实体名"
          />
        </div>
        <div class="field-row" v-if="isHighlightLink(action)">
          <label>高亮颜色</label>
          <input v-model="action.color" type="color" />
        </div>
        <div class="field-row" v-if="isHighlightLink(action)">
          <label>持续 ms</label>
          <input v-model.number="action.ttlMs" type="number" step="500" />
        </div>
        <template v-if="action.type === 'flyTo'">
          <div class="field-row">
            <label>动画 ms</label>
            <input v-model.number="action.durationMs" type="number" step="100" min="100" max="10000" />
          </div>
          <div class="field-row">
            <label>距离系数</label>
            <input v-model.number="action.radiusFactor" type="number" step="0.1" min="0.2" max="5" />
          </div>
        </template>
        <div class="hint">
          $binding = 当前组件/图表元素的数据实体，$selection = Runtime 当前选中；点击图表柱子/指标卡会自带绑定实体。
        </div>
      </template>

      <template v-else-if="action.type === 'toast'">
        <div class="field-row">
          <label>级别</label>
          <select v-model="action.level">
            <option value="info">info</option>
            <option value="warning">warning</option>
            <option value="error">error</option>
          </select>
        </div>
        <div class="field-row">
          <label>文案</label>
          <input v-model="action.message" placeholder="{label} 告警（{key}）" />
        </div>
        <div class="field-row">
          <label>持续 ms</label>
          <input v-model.number="action.ttlMs" type="number" step="500" />
        </div>
        <div class="hint">可用占位：{entity} {key} {value} {label} {nodeId} {component}</div>
      </template>

      <template v-else-if="action.type === 'highlight'">
        <div class="field-row">
          <label>高亮颜色</label>
          <input v-model="action.color" type="color" />
        </div>
        <div class="field-row">
          <label>持续 ms</label>
          <input v-model.number="action.ttlMs" type="number" step="500" />
        </div>
      </template>

      <template v-else-if="action.type === 'jump'">
        <div class="field-row">
          <label>跳转 URL</label>
          <input v-model="action.url" placeholder="http://localhost:8080/dashboards" />
        </div>
        <div class="field-row">
          <label>窗口</label>
          <select v-model="action.target">
            <option value="_blank">_blank 新窗口</option>
            <option value="_self">_self 当前窗口</option>
          </select>
        </div>
      </template>

      <template v-else-if="action.type === 'script'">
        <div class="field-row">
          <label>来源</label>
          <select :value="action.scriptId ? 'ref' : 'inline'" data-testid="script-source" @change="setScriptSource(action, $event.target.value)">
            <option value="inline">内联脚本</option>
            <option value="ref">引用 scripts 表</option>
          </select>
        </div>
        <template v-if="action.scriptId">
          <div class="field-row">
            <label>scriptId</label>
            <select v-model="action.scriptId" data-testid="script-id">
              <option v-for="sid in scriptIds" :key="sid" :value="sid">{{ sid }}</option>
            </select>
            <button class="small" :disabled="!scripts[action.scriptId]" @click="editTableScript(action.scriptId)">编辑</button>
          </div>
        </template>
        <template v-else>
          <div class="field-row">
            <label>脚本</label>
            <button class="small primary" data-testid="script-edit" @click="editActionScript(action)">编辑脚本…</button>
          </div>
          <pre class="script-preview mono">{{ scriptPreview(action.script) }}</pre>
        </template>
        <div class="field-row">
          <label>超时 ms</label>
          <input v-model.number="action.timeoutMs" type="number" min="100" max="5000" step="100" />
        </div>
        <div class="script-note">Web Worker 沙箱 · ctx API（选中/高亮/提示/读测点/改属性） · 超时强制终止</div>
      </template>

      <template v-else-if="action.type === 'effect'">
        <div class="field-row">
          <label>特效</label>
          <select v-model="action.effect" data-testid="action-effect-id">
            <option value="">（选择粒子特效）</option>
            <option v-for="fx in effectsList" :key="fx.id" :value="fx.id">{{ fx.id }} · {{ fx.type }}</option>
          </select>
        </div>
        <div class="field-row">
          <label>激活开关</label>
          <select :value="action.enabled === false ? 'off' : 'on'" data-testid="action-effect-enabled"
            @change="action.enabled = $event.target.value !== 'off'">
            <option value="on">启用 enabled=true</option>
            <option value="off">禁用 enabled=false</option>
          </select>
        </div>
        <div class="field-row">
          <label>一次性 burst</label>
          <input v-model.number="action.burst" type="number" min="1" max="500" step="1"
            placeholder="留空不触发" data-testid="action-effect-burst" />
        </div>
        <div class="field-row">
          <label>强度 intensity</label>
          <input v-model.number="action.intensity" type="number" min="0" max="4" step="0.1" placeholder="留空不变" />
          <label>发射率</label>
          <input v-model.number="action.emitRate" type="number" min="0" max="5000" step="1" placeholder="留空不变" />
        </div>
        <div class="field-row">
          <label>颜色 start / end</label>
          <input v-model="action.color" type="color" title="color 起始颜色" />
          <input v-model="action.colorEnd" type="color" title="colorEnd 结束颜色" />
          <span class="hint">改动后覆盖颜色（使用中性贴图着色）</span>
        </div>
        <div class="field-row">
          <label>参数映射</label>
          <select v-model="action.param" data-testid="action-effect-param">
            <option value="">（不映射）</option>
            <option value="intensity">intensity（→ 强度）</option>
            <option value="emitRate">emitRate（→ 发射率）</option>
            <option value="color">color（数值 → 冷蓝/暖黄/热红）</option>
          </select>
          <input v-model="action.value" placeholder="value（数值或 #RRGGBB）" data-testid="action-effect-value" />
        </div>
        <div v-if="action.param" class="field-row">
          <label>映射区间</label>
          <input v-model.number="action.min" type="number" step="1" placeholder="min" />
          <input v-model.number="action.max" type="number" step="1" placeholder="max" />
          <input v-model.number="action.outMin" type="number" step="0.1" placeholder="outMin" />
          <input v-model.number="action.outMax" type="number" step="0.1" placeholder="outMax" />
        </div>
        <div class="hint">事件动作使用静态 value；编排动作可用 valueExpr（遥测/变量/选中）动态映射，如 rpm→强度、温度→颜色。burst 仅对已启用内置预设生效。</div>
      </template>

      <div v-else class="hint">clearSelection 无参数。</div>
    </div>

    <div class="action-add">
      <button class="small" @click="emit('add', 'toast')">+ 弹窗</button>
      <button class="small" @click="emit('add', 'highlight')">+ 高亮</button>
      <button class="small" @click="emit('add', 'jump')">+ 跳转</button>
      <button class="small" @click="emit('add', 'select')">+ 选中</button>
      <button class="small" @click="emit('add', 'clearSelection')">+ 清除选中</button>
      <button class="small" @click="emit('add', 'selectNode')">+ 选中节点</button>
      <button class="small" @click="emit('add', 'highlightNode')">+ 高亮节点</button>
      <button class="small" @click="emit('add', 'flyTo')">+ 聚焦</button>
      <button class="small" data-testid="add-effect-action" @click="emit('add', 'effect')">+ 粒子特效</button>
      <button class="small accent" data-testid="add-script-action" @click="emit('add', 'script')">+ 脚本</button>
    </div>

    <datalist id="dt-action-targets">
      <option v-for="node in (state.scene?.nodes || [])" :key="node.id" :value="node.id" />
    </datalist>
  </div>
</template>
