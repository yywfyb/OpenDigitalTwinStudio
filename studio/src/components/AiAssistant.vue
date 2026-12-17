<script setup>
import { computed } from 'vue';
import {
  AI_MODES,
  aiState,
  aiConfigured,
  aiDiffLabel,
  aiPlaceholder,
  aiConfigGuide,
  setAiMode,
  loadAiConfig,
  saveAiConfig,
  generateWithAi,
  applyAiResult,
  insertAiScript,
  copyAiScript,
  resetAiResult,
  clearConsoleDiagnostics,
  closeAssistant,
} from '../editor/aiStore.js';
import { state } from '../editor/store.js';

const selectedMode = computed(() => AI_MODES.find((m) => m.id === aiState.mode) || AI_MODES[0]);
const result = computed(() => aiState.result);
const scriptResult = computed(() => (result.value?.type === 'script' ? result.value : null));
const layoutResult = computed(() => (result.value?.type === 'scene' || result.value?.type === 'screen' ? result.value : null));
const diagnosis = computed(() => (result.value?.type === 'diagnosis' ? result.value : null));
const validation = computed(() => result.value?.validation || null);
const keyPlaceholder = computed(() => {
  if (aiState.config?.hasKey) return `已保存 ${aiState.config.apiKeyMasked}，留空保持不变`;
  return '未设置（自建网关可留空）';
});
const configSourceText = computed(() => {
  if (!aiState.config) return '';
  const list = aiState.config.envOverrides || [];
  return list.length ? `环境变量覆盖中：${list.join(', ')}` : '当前仅使用 data/ai/config.json';
});
const contextText = computed(() => {
  const c = aiState.scriptContext;
  if (!c) return '';
  const parts = [];
  if (c.kind === 'event-action') parts.push(`事件 ${c.eventId || '?'}`);
  else if (c.kind === 'table-script') parts.push(`复用脚本 ${c.scriptId || '?'}`);
  else parts.push('临时脚本');
  if (c.trigger?.type) parts.push(`触发 ${c.trigger.type}`);
  if (c.actionIndex !== undefined && c.actionIndex >= 0) parts.push(`动作 #${c.actionIndex + 1}`);
  return parts.join(' · ');
});
const diagnosticPreview = computed(() => ({
  console: aiState.consoleErrorCount,
  validationErrors: state.validation.errors.length,
  validationWarnings: state.validation.warnings.length,
  events: (state.scene?.events || []).length,
}));
const applyDisabled = computed(() => {
  if (!layoutResult.value || aiState.busy) return true;
  if (aiState.applied) return true;
  return !layoutResult.value.validation?.valid;
});
const resultKindLabel = computed(() => {
  if (!result.value) return '';
  return {
    scene: '场景候选',
    screen: '大屏候选',
    script: '脚本候选',
    diagnosis: '诊断报告',
  }[result.value.type] || result.value.type;
});
const durationText = computed(() => {
  const ms = result.value?.meta?.durationMs;
  if (!ms && ms !== 0) return '';
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
});

function submit() {
  generateWithAi();
}
function onApply() {
  applyAiResult();
}
function onInsert(all = false) {
  insertAiScript();
}
function openSettings() {
  setAiMode('settings');
}
</script>

<template>
  <Teleport to="body">
    <aside v-if="aiState.open" class="ai-drawer" data-testid="ai-drawer" :data-ai-mode="aiState.mode">
      <header class="ai-head">
        <div class="ai-title">
          <strong>AI 辅助开发</strong>
          <span class="ai-sub">OpenAI 兼容 · 服务端代理</span>
        </div>
        <span
          class="ai-status-chip"
          :class="aiConfigured ? 'ok' : 'warn'"
          data-testid="ai-config-status"
          :data-configured="aiConfigured ? '1' : '0'"
          @click="openSettings"
        >
          {{ aiState.configLoading ? '读取配置…' : aiConfigured ? '已配置' : '未配置' }}
        </span>
        <button class="icon" data-testid="ai-close" title="关闭 AI 助手" @click="closeAssistant">×</button>
      </header>

      <nav class="ai-tabs">
        <button
          v-for="m in AI_MODES"
          :key="m.id"
          :class="{ active: aiState.mode === m.id }"
          :data-ai-tab="m.id"
          @click="setAiMode(m.id)"
        >{{ m.label }}</button>
      </nav>

      <div class="ai-body">
        <div v-if="!aiConfigured && aiState.mode !== 'settings'" class="ai-guide" data-testid="ai-config-guide">
          <div class="ai-guide-title">先完成 AI 服务配置</div>
          <p>{{ aiConfigGuide }}</p>
          <button class="small accent" data-testid="ai-open-settings" @click="openSettings">打开 AI 设置</button>
          <p class="hint">Key 只写入本机 <span class="mono">data/ai/config.json</span>，界面仅显示尾号；也可用环境变量覆盖。真实 Key 不会进入浏览器发起的生成请求。</p>
        </div>

        <template v-if="aiState.mode === 'settings'">
          <div class="section-title">AI 服务设置</div>
          <div v-if="aiState.configLoading && !aiState.configLoaded" class="hint" data-testid="ai-config-loading">
            正在读取本机 AI 配置…
          </div>
          <template v-else>
          <div class="ai-config-grid">
            <label class="ai-field">
              <span>启用 AI 辅助</span>
              <label class="check-line"><input v-model="aiState.form.enabled" type="checkbox" data-testid="ai-config-enabled" /> enabled</label>
            </label>
            <label class="ai-field ai-field-wide">
              <span>baseURL（OpenAI 兼容）</span>
              <input
                v-model="aiState.form.baseUrl"
                class="mono"
                data-testid="ai-config-baseurl"
                placeholder="https://api.deepseek.com  或  http://127.0.0.1:5299/v1"
                spellcheck="false"
              />
            </label>
            <label class="ai-field">
              <span>model</span>
              <input v-model="aiState.form.model" class="mono" data-testid="ai-config-model" placeholder="deepseek-chat" spellcheck="false" />
            </label>
            <label class="ai-field ai-field-wide">
              <span>apiKey（保存后不回显）</span>
              <input
                v-model="aiState.form.apiKey"
                type="password"
                class="mono"
                data-testid="ai-config-key"
                :placeholder="keyPlaceholder"
                autocomplete="new-password"
                spellcheck="false"
              />
            </label>
            <label class="ai-field">
              <span>temperature</span>
              <input v-model.number="aiState.form.temperature" type="number" min="0" max="2" step="0.1" data-testid="ai-config-temperature" />
            </label>
            <label class="ai-field">
              <span>maxTokens</span>
              <input v-model.number="aiState.form.maxTokens" type="number" min="256" max="16384" step="256" data-testid="ai-config-maxtokens" />
            </label>
          </div>
          <label class="check-line ai-clear-key">
            <input v-model="aiState.form.clearApiKey" type="checkbox" data-testid="ai-config-clear-key" :disabled="!aiState.config?.hasKey" />
            清除已保存的 API Key
          </label>
          <div class="ai-config-meta">
            <span class="mono">{{ aiState.config?.configFile || 'data/ai/config.json' }}</span>
            <span class="dim">{{ configSourceText }}</span>
            <span v-if="aiState.config?.hasKey" class="dim">Key：{{ aiState.config.apiKeyMasked }}</span>
          </div>
          <div class="ai-actions">
            <button class="primary" data-testid="ai-config-save" :disabled="aiState.configSaving" @click="saveAiConfig">
              {{ aiState.configSaving ? '保存中…' : '保存设置' }}
            </button>
            <button class="small" :disabled="aiState.configLoading" @click="loadAiConfig">重新读取</button>
            <button class="small" :disabled="aiState.busy" data-testid="ai-test-inline" @click="setAiMode('scene')">返回场景</button>
          </div>
          <p class="hint">
            支持 DeepSeek / Qwen / 自建网关等 OpenAI 兼容 <span class="mono">/chat/completions</span>；baseURL 会自动补全路径。
            测试时可用 <span class="mono">tools/mock-openai/server.mjs</span>，不要把真实 Key 配到公开示例服务。
          </p>
          <div v-if="aiState.configError" class="ai-error" data-testid="ai-config-error">{{ aiState.configError }}</div>
          <div v-if="aiState.notice" class="ai-notice" data-testid="ai-config-notice">{{ aiState.notice }}</div>
          </template>
        </template>

        <template v-else>
          <div class="ai-mode-hint">{{ selectedMode.hint }}</div>

          <div v-if="aiState.mode === 'script'" class="ai-context">
            <div class="ai-context-title">事件上下文</div>
            <div v-if="contextText" class="ai-context-line">
              <span class="ai-chip">{{ contextText }}</span>
              <span class="dim">{{ aiState.editorOpen ? '编辑器已打开，可插入/替换选区' : '未打开脚本编辑器，生成后可复制代码' }}</span>
            </div>
            <div v-else class="hint">建议从「事件 → 脚本 → 编辑脚本…」里点击「AI 生成」，自动带上事件上下文与当前代码。现在也可以生成独立代码。</div>
          </div>

          <div v-if="aiState.mode === 'diagnose'" class="ai-diag-context" data-testid="ai-diag-context">
            <span class="ai-chip">console 错误 {{ diagnosticPreview.console }}</span>
            <span class="ai-chip">校验错误 {{ diagnosticPreview.validationErrors }}</span>
            <span class="ai-chip">警告 {{ diagnosticPreview.validationWarnings }}</span>
            <span class="ai-chip">事件 {{ diagnosticPreview.events }}</span>
            <button class="small" @click="clearConsoleDiagnostics">清空捕获</button>
          </div>

          <label class="ai-instruction-label" :for="'ai-instruction-' + aiState.mode">指令</label>
          <textarea
            :id="'ai-instruction-' + aiState.mode"
            v-model="aiState.instruction[aiState.mode]"
            class="ai-instruction"
            data-testid="ai-instruction"
            :placeholder="aiPlaceholder"
            spellcheck="false"
          ></textarea>

          <div class="ai-actions">
            <button class="primary" data-testid="ai-generate" :disabled="aiState.busy || !aiConfigured" @click="submit">
              {{ aiState.busy ? '生成中…' : (aiState.mode === 'diagnose' ? '开始诊断' : '生成候选') }}
            </button>
            <button class="small" v-if="result" :disabled="aiState.busy" @click="resetAiResult">清空结果</button>
            <span class="ai-send-note">候选仅进入草稿，需你确认；不会自动保存到磁盘</span>
          </div>

          <div v-if="aiState.error" class="ai-error" data-testid="ai-error">{{ aiState.error }}</div>
          <div v-if="aiState.notice" class="ai-notice" data-testid="ai-notice">{{ aiState.notice }}</div>

          <section
            v-if="result"
            class="ai-result"
            data-testid="ai-result"
            :data-ai-valid="validation ? (validation.valid ? '1' : '0') : '1'"
            :data-ai-type="result.type"
          >
            <div class="ai-result-head">
              <strong>{{ resultKindLabel }}</strong>
              <span v-if="result.type === 'scene' || result.type === 'screen'" class="ai-valid-badge" :class="validation?.valid ? 'ok' : 'bad'">
                {{ validation?.valid ? '校验通过' : '校验未通过' }}
              </span>
              <span v-if="result.type === 'script' && validation" class="ai-valid-badge" :class="validation.valid ? 'ok' : 'bad'">
                {{ validation.valid ? '语法通过' : '语法错误' }}
              </span>
              <span v-if="diagnosis" class="ai-valid-badge" :class="diagnosis.severity === 'error' ? 'bad' : 'warn'">
                {{ diagnosis.severity }}
              </span>
              <span class="ai-result-meta dim">
                {{ result.meta?.model || '' }}<template v-if="durationText"> · {{ durationText }}</template>
              </span>
            </div>
            <p class="ai-summary">{{ result.summary }}</p>

            <template v-if="layoutResult">
              <div class="ai-stats">
                <span>节点 {{ result.candidate?.nodes?.length || 0 }}</span>
                <span>组件 {{ result.candidate?.ui?.components?.length || 0 }}</span>
                <span v-if="layoutResult.type === 'screen'">画布 {{ layoutResult.ui?.canvas?.width }}×{{ layoutResult.ui?.canvas?.height }}</span>
                <span v-if="layoutResult.patch">patch {{ layoutResult.patch.length }} 项</span>
              </div>

              <div class="ai-diff-head">
                <span>差异预览</span>
                <span class="dim">{{ aiDiffLabel }}</span>
              </div>
              <div class="ai-diff" data-testid="ai-diff" :data-count="aiState.diff?.counts?.total || 0">
                <div v-for="(row, i) in aiState.diff?.rows || []" :key="i" class="ai-diff-row" :class="row.kind">
                  <span class="ai-diff-op">{{ row.kind === 'added' ? '+' : row.kind === 'removed' ? '−' : '±' }}</span>
                  <div class="ai-diff-content">
                    <div class="ai-diff-path mono">{{ row.path }}</div>
                    <div v-if="row.kind !== 'added'" class="ai-diff-before mono">{{ row.before }}</div>
                    <div v-if="row.kind !== 'removed'" class="ai-diff-after mono">{{ row.after }}</div>
                  </div>
                </div>
                <div v-if="!aiState.diff?.rows?.length" class="empty-hint">没有可显示的差异</div>
                <div v-if="aiState.diff?.truncated" class="ai-diff-truncated">仅显示前 100 项差异</div>
              </div>

              <div v-if="validation" class="ai-validation">
                <div v-if="validation.errors?.length" class="ai-issues bad">
                  <div class="ai-issues-title">错误 {{ validation.errors.length }}</div>
                  <div v-for="(e, i) in validation.errors" :key="'e' + i" class="ai-issue">
                    <span class="mono">{{ e.path }}</span> {{ e.message }}
                  </div>
                </div>
                <div v-if="validation.warnings?.length" class="ai-issues warn">
                  <div class="ai-issues-title">警告 {{ validation.warnings.length }}</div>
                  <div v-for="(w, i) in validation.warnings.slice(0, 12)" :key="'w' + i" class="ai-issue">
                    <span class="mono">{{ w.path }}</span> {{ w.message }}
                  </div>
                  <div v-if="validation.warnings.length > 12" class="hint">仅显示前 12 条警告</div>
                </div>
              </div>

              <div class="ai-actions">
                <button
                  class="primary"
                  data-testid="ai-apply"
                  :disabled="applyDisabled"
                  @click="onApply"
                >
                  {{ aiState.applied ? '已应用到草稿' : (layoutResult.type === 'screen' ? '应用大屏到 2D 画布' : '应用到场景草稿') }}
                </button>
                <span v-if="layoutResult.type === 'screen'" class="hint">应用后切换到 2D 画布；记得检查并保存。</span>
                <span v-else-if="!aiState.applied" class="hint">应用只改编辑器草稿，保存前可「重载」场景恢复。</span>
              </div>
            </template>

            <template v-else-if="scriptResult">
              <pre class="ai-code mono" data-testid="ai-script-code">{{ scriptResult.code }}</pre>
              <div v-if="validation && !validation.valid" class="ai-issues bad">
                <div v-for="(e, i) in validation.errors" :key="i" class="ai-issue">{{ e.message }}</div>
              </div>
              <div class="ai-actions">
                <button
                  class="primary"
                  data-testid="ai-insert-script"
                  :disabled="aiState.applied || !aiState.editorOpen"
                  @click="onInsert(false)"
                >
                  {{ aiState.applied ? '已写入编辑器' : '应用到编辑器（替换选区/原代码）' }}
                </button>
                <button class="small" data-testid="ai-copy-script" @click="copyAiScript">复制代码</button>
              </div>
              <p v-if="!aiState.editorOpen" class="hint">插入前请先从事件面板打开脚本编辑器；也可以复制代码手动粘贴。</p>
            </template>

            <template v-else-if="diagnosis">
              <div class="ai-diagnosis" data-testid="ai-diagnosis">
                <div class="ai-diag-section">
                  <div class="ai-issues-title">可能原因</div>
                  <ul>
                    <li v-for="(c, i) in diagnosis.causes" :key="i">{{ c }}</li>
                    <li v-if="!diagnosis.causes?.length" class="dim">未给出明确原因</li>
                  </ul>
                </div>
                <div class="ai-diag-section">
                  <div class="ai-issues-title">修复建议</div>
                  <ol>
                    <li v-for="(s, i) in diagnosis.suggestions" :key="i">{{ s }}</li>
                    <li v-if="!diagnosis.suggestions?.length" class="dim">未给出修复建议</li>
                  </ol>
                </div>
                <div v-if="diagnosis.refs?.length" class="ai-diag-refs">
                  <span class="dim">相关：</span>
                  <span v-for="(r, i) in diagnosis.refs" :key="i" class="ai-chip">{{ r }}</span>
                </div>
              </div>
              <p class="hint">诊断只给建议，不会自动修改场景或配置。请按「校验」面板路径逐项确认。</p>
            </template>
          </section>
        </template>
      </div>
    </aside>
  </Teleport>
</template>
