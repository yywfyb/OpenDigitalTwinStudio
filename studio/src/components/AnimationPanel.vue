<script setup>
// 动画时间线（schema v1.7）：轨道关键帧编辑 + 编辑视口预览（播放/暂停/拖动）。
// 结构变更通过 store.syncAnimations 重建编辑视口 TimelineEngine；预览不写回 scene.json。
import { computed, ref, watch, onUnmounted } from 'vue';
import {
  state,
  getEditor,
  addAnimation,
  duplicateAnimation,
  removeAnimation,
  selectAnimation,
  setAnimationField,
  addAnimationTrack,
  removeAnimationTrack,
  setAnimationTrackField,
  addAnimationKeyframe,
  setAnimationKeyframeField,
  setAnimationKeyframeVec,
  removeAnimationKeyframe,
  addAnimationMarker,
  setAnimationMarkerField,
  removeAnimationMarker,
  playAnimationPreview,
  pauseAnimationPreview,
  resumeAnimationPreview,
  stopAnimationPreview,
  seekAnimationPreview,
  applyAnimationJson,
} from '../editor/store.js';
import {
  ANIMATION_EASINGS,
  ANIMATION_TRIGGERS,
  ANIMATION_TRACK_OPTIONS,
  ANIMATION_BLENDS,
  ANIMATION_INTERPS,
  collectNodeNames,
  isVecChannel,
  isColorChannel,
} from '../editor/defaults.js';
import { openJsonCode } from '../editor/jsonCodeStore.js';

const animations = computed(() => state.scene?.animations || []);
const current = computed(() => {
  const list = animations.value;
  if (!list.length) return null;
  return list.find((a) => a.id === state.animationId) || list[0];
});
const preview = computed(() => state.animationPreview || null);
const previewPlaying = computed(() => preview.value?.status === 'playing');

// 拖动时间轴（0..duration）
const scrub = ref(0);
watch(current, (a) => {
  scrub.value = 0;
  if (a && preview.value && preview.value.id !== a.id && preview.value.status === 'playing') {
    stopAnimationPreview(preview.value.id);
  }
});

// 预览时间读数（播放中轮询 TimelineEngine）
const liveTime = ref(0);
let liveTimer = null;
function ensureLiveTimer() {
  if (liveTimer) return;
  liveTimer = setInterval(() => {
    const id = current.value?.id;
    const st = id ? getEditor()?.getTimeline()?.states?.get(id) : null;
    if (st) {
      liveTime.value = Math.round(st.time * 100) / 100;
      if (previewPlaying.value) scrub.value = liveTime.value;
    }
  }, 120);
}
onUnmounted(() => { if (liveTimer) clearInterval(liveTimer); });
ensureLiveTimer();

function fmt(n) { return (Math.round((Number(n) || 0) * 100) / 100).toFixed(2); }

// ---- 动画设置 ----
function onName(e) { setAnimationField(current.value.id, 'name', e.target.value); }
function onDuration(e) { setAnimationField(current.value.id, 'duration', e.target.value); }
function onLoop(e) { setAnimationField(current.value.id, 'loop', e.target.checked); }
function onTrigger(e) {
  const a = current.value;
  a.trigger = { ...(a.trigger || {}), type: e.target.value };
  if (a.trigger.type !== 'click' && !a.trigger.nodePattern) delete a.trigger.nodePattern;
  setAnimationField(a.id, 'trigger', a.trigger);
}
function onPattern(e) {
  const a = current.value;
  a.trigger = { ...(a.trigger || { type: 'click' }), nodePattern: e.target.value || undefined };
  if (!a.trigger.nodePattern) delete a.trigger.nodePattern;
  setAnimationField(a.id, 'trigger', a.trigger);
}
// v2：混合方式 / 合成层
function onBlend(e) { setAnimationField(current.value.id, 'blend', e.target.value); }
function onLayer(e) { setAnimationField(current.value.id, 'layer', e.target.value); }

// ---- 轨道 ----
const trackPick = ref('node|position');
const gltfNodes = computed(() => (state.scene?.nodes || []).filter((n) => n.kind === 'gltf').map((n) => n.id));
const allNodeNames = computed(() => [...collectNodeNames(state.scene || {})]);
const materialIds = computed(() => (state.scene?.materials || []).map((m) => m.id));

function trackLabel(tr) {
  const found = ANIMATION_TRACK_OPTIONS.find((o) => o.kind === tr.kind && o.channel === tr.channel);
  return found ? found.label : `${tr.kind} · ${tr.channel}`;
}
function onAddTrack() {
  const [kind, channel] = trackPick.value.split('|');
  addAnimationTrack(current.value.id, kind, channel);
}
function onTrkNode(tr, e) { setAnimationTrackField(current.value.id, tr.id, 'node', e.target.value); }
function onTrkMaterial(tr, e) { setAnimationTrackField(current.value.id, tr.id, 'material', e.target.value); }
function onTrkGroup(tr, e) { setAnimationTrackField(current.value.id, tr.id, 'group', e.target.value); }

// ---- 关键帧 ----
function trackKeyframes(tr) {
  return Array.isArray(tr.keyframes) ? tr.keyframes : [];
}
function kfAdd(tr, capture) {
  addAnimationKeyframe(current.value.id, tr.id, scrub.value, { capture, easing: 'linear' });
}
function onKfTime(tr, i, e) { setAnimationKeyframeField(current.value.id, tr.id, i, 't', e.target.value); }
function onKfNum(tr, i, e) { setAnimationKeyframeField(current.value.id, tr.id, i, 'v', Number(e.target.value)); }
function onKfVec(tr, i, axis, e) { setAnimationKeyframeVec(current.value.id, tr.id, i, axis, e.target.value); }
function onKfColor(tr, i, e) { setAnimationKeyframeField(current.value.id, tr.id, i, 'v', e.target.value); }
function onKfEasing(tr, i, e) { setAnimationKeyframeField(current.value.id, tr.id, i, 'easing', e.target.value); }
function onKfInterp(tr, i, e) { setAnimationKeyframeField(current.value.id, tr.id, i, 'interp', e.target.value); }
function kfRemove(tr, i) { removeAnimationKeyframe(current.value.id, tr.id, i); }

// ---- v2：标记 markers ----
function onAddMarker() {
  if (!current.value) return;
  addAnimationMarker(current.value.id, scrub.value);
}
function onMarkerTime(i, e) { setAnimationMarkerField(current.value.id, i, 't', e.target.value); }
function onMarkerName(i, e) { setAnimationMarkerField(current.value.id, i, 'name', e.target.value); }
function markerRemove(i) { removeAnimationMarker(current.value.id, i); }
function markerSummary(m) {
  const acts = Array.isArray(m?.actions) ? m.actions : [];
  return acts.map((a) => {
    if (!a) return '?';
    if (a.type === 'playAnimation') return `playAnimation:${a.animation || '?'}`;
    if (a.type === 'script') return 'script';
    if (a.type === 'toast') return `toast「${String(a.message || '').slice(0, 16)}」`;
    return String(a.type || '?');
  }).join(' + ');
}

// ---- 预览 ----
function onScrub(e) {
  const t = Number(e.target.value) || 0;
  scrub.value = t;
  if (current.value) seekAnimationPreview(current.value.id, t);
}
function onPlay() {
  if (!current.value) return;
  playAnimationPreview(current.value.id);
}
function onPause() {
  if (!current.value) return;
  if (previewPlaying.value) pauseAnimationPreview(current.value.id);
  else resumeAnimationPreview(current.value.id);
}
function onStop() {
  if (!current.value) return;
  stopAnimationPreview(current.value.id);
  scrub.value = 0;
}

function openCode() {
  const a = current.value;
  openJsonCode({
    title: `动画代码模式 · ${a.id}`,
    description: 'schema v2 animation：关键帧 t 秒 / v 值（数字、[x,y,z]、#RRGGBB），easing 作用于进入该帧的区间；interp=spline 为 Catmull-Rom 平滑；支持 blend(replace/additive)、layer、markers',
    value: JSON.stringify(a, null, 2),
    apply: (text) => applyAnimationJson(a.id, text),
  });
}
</script>

<template>
  <div class="anim-panel">
    <div class="section-title" style="border-top:0;margin-top:0;padding-top:0">
      动画时间线 Animations <span class="aux-badge">{{ animations.length }}</span>
    </div>
    <div class="field-row">
      <label>动画</label>
      <select :value="current?.id || ''" data-testid="anim-select" @change="selectAnimation($event.target.value)">
        <option v-if="!animations.length" value="">（无动画）</option>
        <option v-for="a in animations" :key="a.id" :value="a.id">{{ a.name || a.id }} · {{ a.id }}</option>
      </select>
      <button class="small accent" data-testid="anim-add" @click="addAnimation()">添加</button>
      <button class="small" :disabled="!current" data-testid="anim-duplicate" @click="duplicateAnimation(current.id)">复制</button>
      <button class="small danger" :disabled="!current" data-testid="anim-remove" @click="removeAnimation(current.id)">删除</button>
    </div>
    <div class="hint">
      轨道支持节点 position/rotation/scaling、材质 color/alpha、相机 alpha/beta/radius/target、glTF AnimationGroup；
      关键帧缓动作用于进入该帧的区间（step 保持前一帧）。v2：interp=spline 样条平滑、blend=additive 叠加、layer 合成层、
      markers 标记（播放头穿过时由 Runtime 执行其动作）。预览只在编辑视口播放，不写回场景。
    </div>
    <div v-if="!animations.length" class="empty-hint">点击「添加」创建动画，再添加轨道与关键帧。</div>

    <template v-if="current">
      <div class="aux-card" :data-anim="current.id" data-testid="anim-card">
        <div class="field-row">
          <label>id</label>
          <span class="aux-badge">{{ current.id }}</span>
          <label class="hint">名称</label>
          <input class="grow" :value="current.name || current.id" data-testid="anim-name" @change="onName" />
          <button class="small" data-testid="anim-code" @click="openCode">代码模式 JSON…</button>
        </div>
        <div class="field-row">
          <label>时长 s</label>
          <input type="number" min="0.1" max="3600" step="0.1" style="width:90px"
            :value="current.duration" data-testid="anim-duration" @change="onDuration" />
          <label class="check-line">
            <input type="checkbox" :checked="!!current.loop" data-testid="anim-loop" @change="onLoop" />
            <span>循环播放</span>
          </label>
          <label>触发</label>
          <select :value="current.trigger?.type || 'script'" data-testid="anim-trigger" @change="onTrigger">
            <option v-for="t in ANIMATION_TRIGGERS" :key="t.value" :value="t.value">{{ t.label }}</option>
          </select>
        </div>
        <div v-if="current.trigger?.type === 'click' || current.trigger?.type === 'select'" class="field-row">
          <label>匹配模式</label>
          <input class="grow" placeholder="*（匹配 nodeId / 实体名 / kind，支持通配）"
            :value="current.trigger?.nodePattern || ''" data-testid="anim-pattern" @change="onPattern" />
        </div>
        <div class="field-row">
          <label>混合</label>
          <select :value="current.blend || 'replace'" data-testid="anim-blend" @change="onBlend">
            <option v-for="b in ANIMATION_BLENDS" :key="b.value" :value="b.value">{{ b.label }}</option>
          </select>
          <label>合成层</label>
          <input type="number" min="0" max="100" step="1" style="width:76px" :value="current.layer ?? 0"
            data-testid="anim-layer" title="同属性多条动画按 layer 升序依次合成" @change="onLayer" />
          <span class="hint">layer 越小越先合成</span>
        </div>

        <div class="section-title" style="margin-top:10px">轨道 Tracks <span class="aux-badge">{{ (current.tracks || []).length }}</span></div>
        <div class="field-row">
          <label>添加轨道</label>
          <select v-model="trackPick" data-testid="trk-add-kind">
            <option v-for="o in ANIMATION_TRACK_OPTIONS" :key="o.kind + o.channel" :value="`${o.kind}|${o.channel}`">{{ o.label }}</option>
          </select>
          <button class="small accent" data-testid="trk-add" @click="onAddTrack">添加轨道</button>
        </div>

        <div v-for="tr in current.tracks || []" :key="tr.id" class="aux-card" :data-track="tr.id" data-testid="trk-card"
          style="background:rgba(255,255,255,0.02)">
          <div class="field-row">
            <label>{{ trackLabel(tr) }}</label>
            <span class="aux-badge">{{ tr.id }}</span>
            <button class="small danger" data-testid="trk-remove" @click="removeAnimationTrack(current.id, tr.id)">删除轨道</button>
          </div>

          <div v-if="tr.kind === 'node'" class="field-row">
            <label>目标节点</label>
            <select :value="tr.node" data-testid="trk-node" @change="onTrkNode(tr, $event)">
              <option v-for="id in allNodeNames" :key="id" :value="id">{{ id }}</option>
            </select>
          </div>
          <div v-else-if="tr.kind === 'material'" class="field-row">
            <label>目标材质</label>
            <select :value="tr.material" data-testid="trk-material" @change="onTrkMaterial(tr, $event)">
              <option v-for="id in materialIds" :key="id" :value="id">{{ id }}</option>
            </select>
          </div>
          <div v-else-if="tr.kind === 'gltf'" class="field-row">
            <label>glTF 节点</label>
            <select :value="tr.node" data-testid="trk-node" @change="onTrkNode(tr, $event)">
              <option v-for="id in gltfNodes" :key="id" :value="id">{{ id }}</option>
            </select>
            <label>动画组</label>
            <input style="width:150px" placeholder="AnimationGroup 名（空=第一个）"
              :value="tr.group || ''" data-testid="trk-group" @change="onTrkGroup(tr, $event)" />
          </div>

          <template v-if="tr.kind !== 'gltf'">
            <div class="field-row">
              <label>关键帧</label>
              <button class="small" data-testid="kf-add" @click="kfAdd(tr, false)">+ 在 {{ fmt(scrub) }}s 添加</button>
              <button class="small" data-testid="kf-capture" @click="kfAdd(tr, true)">+ 捕获当前值</button>
            </div>
            <div v-for="(kf, i) in trackKeyframes(tr)" :key="i" class="field-row" data-testid="kf-row">
              <label class="hint">#{{ i }}</label>
              <input type="number" min="0" step="0.05" style="width:76px" :value="kf.t" data-testid="kf-time"
                title="时间 t（秒）" @change="onKfTime(tr, i, $event)" />
              <template v-if="isVecChannel(tr.channel)">
                <div class="inline-3" data-testid="kf-vec">
                  <input v-for="axis in 3" :key="axis" type="number" step="0.1"
                    :value="(Array.isArray(kf.v) ? kf.v : [0, 0, 0])[axis - 1]"
                    @change="onKfVec(tr, i, axis - 1, $event)" />
                </div>
              </template>
              <template v-else-if="isColorChannel(tr.kind, tr.channel)">
                <input type="color" :value="/^#[0-9a-fA-F]{6}$/.test(String(kf.v)) ? kf.v : '#ffffff'"
                  data-testid="kf-color" @input="onKfColor(tr, i, $event)" />
                <span class="hint">{{ kf.v }}</span>
              </template>
              <template v-else>
                <input type="number" step="0.05" class="grow" :value="kf.v" data-testid="kf-value"
                  @change="onKfNum(tr, i, $event)" />
              </template>
              <select :value="kf.easing || 'linear'" data-testid="kf-easing" @change="onKfEasing(tr, i, $event)">
                <option v-for="e in ANIMATION_EASINGS" :key="e.value" :value="e.value">{{ e.label }}</option>
              </select>
              <select :value="kf.interp || 'linear'" data-testid="kf-interp" title="插值方式（进入该帧的区间）"
                @change="onKfInterp(tr, i, $event)">
                <option v-for="it in ANIMATION_INTERPS" :key="it.value" :value="it.value">{{ it.label }}</option>
              </select>
              <button class="small danger" data-testid="kf-remove" @click="kfRemove(tr, i)">删</button>
            </div>
            <div v-if="!trackKeyframes(tr).length" class="empty-hint">尚无关键帧：拖动下方时间轴到目标时间，再点「捕获当前值」。</div>
          </template>
          <div v-else class="hint">glTF 轨道按动画时长线性映射 AnimationGroup 进度（from → to），无需关键帧；需模型自带动画。</div>
        </div>

        <div class="section-title" style="margin-top:10px">标记 Markers <span class="aux-badge">{{ (current.markers || []).length }}</span></div>
        <div class="field-row">
          <label>添加标记</label>
          <button class="small accent" data-testid="anim-add-marker" @click="onAddMarker">+ 在 {{ fmt(scrub) }}s 添加标记</button>
          <span class="hint">播放头向前穿过标记时间时触发（循环每圈触发，seek 不触发）；动作由 Runtime 执行，Studio 预览仅提示触发</span>
        </div>
        <div v-for="(m, mi) in current.markers || []" :key="mi" class="field-row mk-row" data-testid="mk-row"
          :data-marker="m.name || ''" style="background:rgba(255,255,255,0.02)">
          <label class="hint">#{{ mi }}</label>
          <input type="number" min="0.05" step="0.05" style="width:76px" :value="m.t" data-testid="mk-time"
            title="标记时间 t（秒，>0）" @change="onMarkerTime(mi, $event)" />
          <input style="width:130px" :value="m.name || ''" data-testid="mk-name" placeholder="标记名"
            @change="onMarkerName(mi, $event)" />
          <span class="hint grow" data-testid="mk-summary">{{ markerSummary(m) }}</span>
          <button class="small danger" data-testid="mk-remove" @click="markerRemove(mi)">删</button>
        </div>
      </div>

      <div class="section-title">预览 Preview</div>
      <div class="field-row">
        <label>时间轴</label>
        <input type="range" class="grow aux-range" min="0" :max="current.duration || 3" step="0.01"
          :value="scrub" data-testid="anim-scrub" @input="onScrub" />
        <span class="hint" data-testid="anim-time">{{ fmt(scrub) }} / {{ fmt(current.duration) }}s</span>
      </div>
      <div class="field-row">
        <label></label>
        <button class="small accent" data-testid="anim-play" @click="onPlay">播放</button>
        <button class="small" data-testid="anim-pause" @click="onPause">{{ previewPlaying ? '暂停' : '继续' }}</button>
        <button class="small" data-testid="anim-stop" @click="onStop">停止（还原）</button>
        <span class="aux-badge" :class="{ on: previewPlaying }" data-testid="anim-preview-state">
          {{ preview && preview.id === current.id ? preview.status : 'idle' }}
          <template v-if="previewPlaying && liveTime"> · {{ fmt(liveTime) }}s</template>
        </span>
      </div>
      <div v-if="preview && preview.id === current.id && preview.marker" class="hint" data-testid="anim-preview-marker">
        预览标记触发：{{ preview.marker }} @ {{ fmt(preview.markerT) }}s（仅提示；动作由 Runtime 执行）
      </div>
      <div class="hint">
        触发：load 在 Runtime 场景加载后自动播放；click 按匹配模式命中节点/实体/kind；select 在选中变化时命中；
        script 由事件动作 playAnimation 或脚本 ctx.playAnimation 驱动。v2：playAnimation 可带 weight(0..1)/speed(0.1..8)；
        additive 动画叠加与首帧的差值；停止会按属性通道还原变换/材质/相机基线。
      </div>
    </template>
  </div>
</template>
