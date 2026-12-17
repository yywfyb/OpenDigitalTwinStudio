<script setup>
// Unity-like Console（P4-M3）：收集 error/warn/info/event/cmd，级别过滤 + 搜索 + 清空 + 错误角标。
// 点击带 nodeId/componentId 的条目可定位选择对象（在场景树/Inspector 同步）。
import { computed } from 'vue';
import { selectNode, selectComponent } from '../editor/store.js';
import {
  consoleState,
  clearConsole,
  filteredEntries,
  consoleCounts,
} from '../editor/consoleStore.js';

const counts = computed(() => consoleCounts());
const entries = computed(() => filteredEntries());
const FILTERS = [
  { id: 'all', label: '全部' },
  { id: 'error', label: '错误' },
  { id: 'warn', label: '警告' },
  { id: 'info', label: '信息' },
  { id: 'event', label: '事件' },
  { id: 'cmd', label: '命令' },
];

function locate(e) {
  if (e.nodeId) selectNode(e.nodeId);
  else if (e.componentId) selectComponent(e.componentId);
}

function fmtTime(ts) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
</script>

<template>
  <section class="console-panel" :class="{ open: consoleState.open }" data-testid="console-panel">
    <header class="console-head" @click="consoleState.open = !consoleState.open">
      <span class="console-title">Console</span>
      <span v-if="counts.error" class="console-badge error" data-testid="console-error-badge">{{ counts.error }}</span>
      <span v-if="counts.warn" class="console-badge warn">{{ counts.warn }}</span>
      <span class="dim">{{ counts.total }} 条</span>
      <span class="grow"></span>
      <input
        v-model="consoleState.search"
        class="console-search"
        placeholder="搜索日志…"
        data-testid="console-search"
        @click.stop
      />
      <button class="ghost mini" data-testid="console-clear" @click.stop="clearConsole">清空</button>
      <button class="ghost mini console-toggle" @click.stop="consoleState.open = !consoleState.open">
        {{ consoleState.open ? '收起 ▾' : '展开 ▴' }}
      </button>
    </header>
    <div v-if="consoleState.open" class="console-body">
      <nav class="console-filters">
        <button
          v-for="f in FILTERS"
          :key="f.id"
          :class="{ active: consoleState.filter === f.id }"
          :data-testid="`console-filter-${f.id}`"
          @click="consoleState.filter = f.id"
        >{{ f.label }}</button>
      </nav>
      <ul class="console-list" data-testid="console-list">
        <li
          v-for="e in entries"
          :key="e.id"
          class="console-entry"
          :class="[e.level, { locatable: !!(e.nodeId || e.componentId) }]"
          @click="locate(e)"
        >
          <span class="console-time mono">{{ fmtTime(e.ts) }}</span>
          <span class="console-level">{{ e.level }}</span>
          <span class="console-text">{{ e.text }}</span>
          <span v-if="e.nodeId || e.componentId" class="console-locate mono">{{ e.nodeId || e.componentId }}</span>
        </li>
        <li v-if="!entries.length" class="console-empty">暂无日志</li>
      </ul>
    </div>
  </section>
</template>
