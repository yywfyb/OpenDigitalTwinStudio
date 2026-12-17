<script setup>
// Play 模式覆盖层（P4-M3）：在中心视口内嵌 Runtime iframe 运行当前场景。
// 顶部状态条展示运行状态/动画 runs，提供暂停/继续/停止；编辑面板在播放期间由 App 禁用。
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import {
  playState,
  pausePlay,
  resumePlay,
  stopPlay,
  registerPlayFrame,
} from '../editor/playMode.js';

const active = computed(() => playState.status !== 'stopped');
const frameEl = ref(null);

watch(
  () => playState.iframeUrl,
  async (url) => {
    if (url) {
      await nextTick();
      registerPlayFrame(frameEl.value);
    } else {
      registerPlayFrame(null);
    }
  }
);

onBeforeUnmount(() => registerPlayFrame(null));
</script>

<template>
  <div v-if="active" class="play-overlay" data-testid="play-overlay">
    <div class="play-statusbar">
      <span class="play-dot" :class="playState.status"></span>
      <b>Play</b>
      <span class="play-scene mono">{{ playState.sceneId }}</span>
      <span class="play-state" :class="playState.status" data-testid="play-status">{{ playState.status }}</span>
      <span v-if="playState.stats" class="play-stats mono">
        runs {{ playState.stats.animationRuns }} · {{ playState.stats.paused ? 'paused' : 'running' }}
      </span>
      <span class="grow"></span>
      <button
        v-if="playState.status === 'playing'"
        class="play-btn"
        data-testid="play-pause"
        @click="pausePlay"
      >暂停</button>
      <button
        v-else-if="playState.status === 'paused'"
        class="play-btn"
        data-testid="play-resume"
        @click="resumePlay"
      >继续</button>
      <button class="play-btn danger" data-testid="play-stop" @click="stopPlay">停止</button>
    </div>
    <iframe
      v-if="playState.iframeUrl"
      ref="frameEl"
      :src="playState.iframeUrl"
      class="play-frame"
      title="Runtime Play"
      data-testid="play-frame"
    ></iframe>
    <div v-else class="play-loading">
      正在校验场景并提交 Play 草稿…
    </div>
  </div>
</template>
