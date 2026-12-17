<script setup>
import { state, validateNow } from '../editor/store.js';
import { openAssistant } from '../editor/aiStore.js';
</script>

<template>
  <div class="form-stack validation-panel">
    <div class="section-title">
      校验结果
      <span class="title-actions">
        <button class="small accent" data-testid="ai-diagnose-open" @click="openAssistant('diagnose')">AI 诊断</button>
        <button class="small" @click="validateNow()">重新校验</button>
      </span>
    </div>
    <div class="validation-banner" :class="state.validation.ok ? 'ok' : 'bad'">
      <strong>{{ state.validation.ok ? '通过' : '未通过' }}</strong>
      <span>错误 {{ state.validation.errors.length }} · 警告 {{ state.validation.warnings.length }}</span>
    </div>
    <div class="hint">保存/应用前必须 0 错误；警告不阻塞，但建议处理目标节点/批量命中问题。</div>

    <template v-if="state.validation.errors.length">
      <div class="subsection-title">错误 Errors</div>
      <div v-for="(e, i) in state.validation.errors" :key="'e' + i" class="issue bad">
        <span class="issue-path mono">{{ e.path }}</span>
        <span>{{ e.message }}</span>
      </div>
    </template>

    <template v-if="state.validation.warnings.length">
      <div class="subsection-title">警告 Warnings</div>
      <div v-for="(w, i) in state.validation.warnings" :key="'w' + i" class="issue warn">
        <span class="issue-path mono">{{ w.path }}</span>
        <span>{{ w.message }}</span>
      </div>
    </template>

    <div v-if="state.validation.ok && !state.validation.warnings.length" class="empty-hint">
      schema 与引用完整性检查全部通过。
    </div>
  </div>
</template>
