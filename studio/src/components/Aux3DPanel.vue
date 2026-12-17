<script setup>
import { computed, ref } from 'vue';
import {
  state,
  setClipping,
  clearClipping,
  addAnnotation,
  setAnnotationField,
  removeAnnotation,
  setTourField,
  captureTourPoint,
  removeTourPoint,
  playTourPreview,
  stopTourPreview,
  addEffect,
  setEffectField,
  removeEffect,
  convertEffectToCustom,
} from '../editor/store.js';
import { EFFECT_TYPES } from '../editor/defaults.js';

const sub = ref('clip');
const SUBS = [
  { id: 'clip', label: '剖切' },
  { id: 'anno', label: '标注' },
  { id: 'tour', label: '漫游' },
  { id: 'fx', label: '特效' },
];

const clip = computed(() => state.scene?.clipping || null);
const clipOn = computed(() => !!clip.value?.enabled);
const nodeOptions = computed(() => (state.scene?.nodes || []).map((n) => n.id));
const annotations = computed(() => state.scene?.annotations || []);
const tour = computed(() => state.scene?.tour || null);
const tourPoints = computed(() => state.scene?.tour?.points || []);
const effects = computed(() => state.scene?.effects || []);
const selectedId = computed(() => state.selectedId || '');

// ---- 剖切 ----
function onClipToggle(e) {
  if (e.target.checked) setClipping({ enabled: true });
  else clearClipping();
}
function onClipAxis(e) { setClipping({ axis: e.target.value }); }
function onClipPos(e) { setClipping({ position: Math.round(Number(e.target.value) * 10) / 10 }); }
function onClipScope(e) { setClipping({ scope: e.target.value }); }
function onClipFlip(e) { setClipping({ flip: e.target.checked }); }

// ---- 标注 ----
function onAnnoText(a, e) { setAnnotationField(a.id, 'text', e.target.value); }
function onAnnoIcon(a, e) { setAnnotationField(a.id, 'icon', e.target.value); }
function onAnnoAnchor(a, e) { setAnnotationField(a.id, 'anchor', e.target.value); }
function onAnnoColor(a, e) { setAnnotationField(a.id, 'color', e.target.value); }
function onAnnoVisible(a, e) { setAnnotationField(a.id, 'visible', e.target.checked); }
function onAnnoOffset(a, i, e) {
  const arr = [...(a.offset || [0, 0, 0])];
  arr[i] = Number(e.target.value) || 0;
  setAnnotationField(a.id, 'offset', arr);
}

// ---- 漫游 ----
function onTourEnabled(e) { setTourField('enabled', e.target.checked); }
function onTourSegment(e) { setTourField('segmentSeconds', Math.max(0.5, Number(e.target.value) || 4)); }
function onTourLoop(e) { setTourField('loop', e.target.checked); }
function onTourPointName(p, e) { p.name = e.target.value; }

// ---- 特效 ----
function onFxType(fx, e) {
  const type = e.target.value;
  if (type === 'custom') convertEffectToCustom(fx.id);
  else setEffectField(fx.id, 'type', type);
}
function onFxNode(fx, e) { setEffectField(fx.id, 'node', e.target.value); }
function onFxIntensity(fx, e) { setEffectField(fx.id, 'intensity', Math.round(Number(e.target.value) * 100) / 100); }
function onFxOffset(fx, i, e) {
  const arr = [...(fx.offset || [0, 0, 0])];
  arr[i] = Number(e.target.value) || 0;
  setEffectField(fx.id, 'offset', arr);
}
</script>

<template>
  <div class="aux-panel">
    <nav class="tabs tabs-mini aux-tabs">
      <button v-for="s in SUBS" :key="s.id" :class="{ active: sub === s.id }" :data-aux-tab="s.id" @click="sub = s.id">{{ s.label }}</button>
    </nav>

    <!-- ============ 剖切 ============ -->
    <div v-if="sub === 'clip'" class="form-stack">
      <div class="section-title" style="border-top:0;margin-top:0;padding-top:0">
        剖切平面 Clipping
        <span class="aux-badge" :class="{ on: clipOn }">{{ clipOn ? '已启用' : '关闭' }}</span>
      </div>
      <div class="field-row">
        <label>启用</label>
        <label class="check-line">
          <input type="checkbox" :checked="clipOn" data-testid="clip-enabled" @change="onClipToggle" />
          <span>开启剖切平面</span>
        </label>
      </div>
      <template v-if="clipOn && clip">
        <div class="field-row">
          <label>轴向</label>
          <select :value="clip.axis || 'x'" data-testid="clip-axis" @change="onClipAxis">
            <option value="x">X 轴</option>
            <option value="y">Y 轴</option>
            <option value="z">Z 轴</option>
          </select>
          <label class="check-line">
            <input type="checkbox" :checked="!!clip.flip" data-testid="clip-flip" @change="onClipFlip" />
            <span>翻转</span>
          </label>
        </div>
        <div class="field-row">
          <label>位置 {{ Number(clip.position || 0).toFixed(1) }}m</label>
          <input
            type="range" min="-15" max="15" step="0.1"
            :value="clip.position ?? 0"
            class="grow aux-range"
            data-testid="clip-position"
            @input="onClipPos"
          />
        </div>
        <div class="field-row">
          <label>作用范围</label>
          <select :value="clip.scope || 'global'" data-testid="clip-scope" @change="onClipScope">
            <option value="global">全局（所有网格）</option>
            <option v-for="id in nodeOptions" :key="id" :value="id">局部（{{ id }}）</option>
          </select>
        </div>
      </template>
      <div class="hint">全局剖切作用于整个场景（scene.clipPlane）；局部剖切只影响所选节点及其子网格（材质克隆隔离）。配置保存在 scene.json 的 clipping 字段。</div>
    </div>

    <!-- ============ 标注 ============ -->
    <div v-if="sub === 'anno'" class="form-stack">
      <div class="section-title" style="border-top:0;margin-top:0;padding-top:0">
        3D 标注 Annotations <span class="aux-badge">{{ annotations.length }}</span>
      </div>
      <div class="field-row">
        <label>锚点节点</label>
        <span class="mono aux-ellipsis">{{ selectedId || '（先选中一个节点）' }}</span>
        <button class="small" data-testid="anno-add" :disabled="!selectedId" @click="addAnnotation()">+ 添加标注</button>
      </div>
      <div v-for="a in annotations" :key="a.id" class="aux-card" :data-anno="a.id">
        <div class="field-row">
          <label>文本</label>
          <input :value="a.text" data-testid="anno-text" @change="onAnnoText(a, $event)" />
          <select :value="a.icon || 'dot'" style="max-width:70px" @change="onAnnoIcon(a, $event)">
            <option value="dot">● 点</option>
            <option value="warn">⚠ 警</option>
            <option value="info">i 信息</option>
          </select>
        </div>
        <div class="field-row">
          <label>锚点</label>
          <select :value="a.anchor" @change="onAnnoAnchor(a, $event)">
            <option v-for="id in nodeOptions" :key="id" :value="id">{{ id }}</option>
          </select>
          <input type="color" :value="a.color || '#ffb454'" title="颜色" @input="onAnnoColor(a, $event)" />
          <button class="small danger" @click="removeAnnotation(a.id)">删除</button>
        </div>
        <div class="field-row">
          <label>偏移 xyz</label>
          <div class="inline-3">
            <input
              v-for="(_, i) in 3" :key="'ao' + i"
              type="number" step="0.1" :value="(a.offset || [0, 0, 0])[i]"
              @change="onAnnoOffset(a, i, $event)"
            />
          </div>
        </div>
        <label class="check-line">
          <input type="checkbox" :checked="a.visible !== false" @change="onAnnoVisible(a, $event)" />
          <span>在 Runtime 可见</span>
        </label>
      </div>
      <div v-if="!annotations.length" class="empty-hint">选中节点后点「+ 添加标注」。标注以 HTML 标记跟随 3D 锚点投影，Runtime 同样生效。</div>
    </div>

    <!-- ============ 漫游 ============ -->
    <div v-if="sub === 'tour'" class="form-stack">
      <div class="section-title" style="border-top:0;margin-top:0;padding-top:0">
        相机漫游 Tour <span class="aux-badge">{{ tourPoints.length }} 点</span>
      </div>
      <div class="field-row">
        <label>启用</label>
        <label class="check-line">
          <input type="checkbox" :checked="tour?.enabled !== false" data-testid="tour-enabled" @change="onTourEnabled" />
          <span>Runtime 显示「漫游」按钮</span>
        </label>
      </div>
      <div class="field-row">
        <label>段时长(s)</label>
        <input type="number" min="0.5" step="0.5" :value="tour?.segmentSeconds ?? 4" data-testid="tour-segment" @change="onTourSegment" />
        <label class="check-line">
          <input type="checkbox" :checked="!!tour?.loop" @change="onTourLoop" />
          <span>循环播放</span>
        </label>
      </div>
      <div class="field-row">
        <label></label>
        <button class="small primary" data-testid="tour-capture" @click="captureTourPoint()">📷 捕获当前视角</button>
        <button class="small" data-testid="tour-play" :disabled="tourPoints.length < 2" @click="playTourPreview()">▶ 预览</button>
        <button class="small" @click="stopTourPreview()">■ 停止</button>
      </div>
      <div v-for="(p, i) in tourPoints" :key="p.id" class="aux-card tour-point" :data-tour-point="p.id">
        <div class="field-row">
          <span class="aux-index">{{ i + 1 }}</span>
          <input :value="p.name" @change="onTourPointName(p, $event)" />
          <button class="small danger" @click="removeTourPoint(p.id)">删除</button>
        </div>
        <div class="hint mono">
          α {{ Number(p.alpha).toFixed(2) }} · β {{ Number(p.beta).toFixed(2) }} · r {{ Number(p.radius).toFixed(1) }}
          · target [{{ (p.target || []).map((v) => Number(v).toFixed(1)).join(', ') }}]
        </div>
      </div>
      <div v-if="!tourPoints.length" class="empty-hint">调整相机视角后点「捕获当前视角」；至少 2 个点即可播放 A→B 平滑插值漫游。</div>
    </div>

    <!-- ============ 特效 ============ -->
    <div v-if="sub === 'fx'" class="form-stack">
      <div class="section-title" style="border-top:0;margin-top:0;padding-top:0">
        粒子特效 Effects <span class="aux-badge">{{ effects.length }}</span>
      </div>
      <div class="field-row">
        <label>添加模板</label>
        <button v-for="t in EFFECT_TYPES" :key="t.value" class="small" :data-add-fx="t.value" @click="addEffect(t.value)">{{ t.label }}</button>
      </div>
      <div v-for="fx in effects" :key="fx.id" class="aux-card" :data-fx="fx.id">
        <div class="field-row">
          <label>类型</label>
          <select :value="fx.type" data-testid="fx-type" @change="onFxType(fx, $event)">
            <option v-for="t in EFFECT_TYPES" :key="t.value" :value="t.value">{{ t.label }}</option>
          </select>
          <button class="small danger" @click="removeEffect(fx.id)">删除</button>
        </div>
        <div class="field-row">
          <label>挂载节点</label>
          <select :value="fx.node || ''" data-testid="fx-node" @change="onFxNode(fx, $event)">
            <option value="">（世界坐标）</option>
            <option v-for="id in nodeOptions" :key="id" :value="id">{{ id }}</option>
          </select>
        </div>
        <div class="field-row">
          <label>强度 {{ Number(fx.intensity ?? 1).toFixed(2) }}</label>
          <input
            type="range" min="0.1" max="2" step="0.05" class="grow aux-range"
            :value="fx.intensity ?? 1" data-testid="fx-intensity"
            @input="onFxIntensity(fx, $event)"
          />
        </div>
        <div class="field-row">
          <label>偏移 xyz</label>
          <div class="inline-3">
            <input
              v-for="(_, i) in 3" :key="'fxo' + i"
              type="number" step="0.1" :value="(fx.offset || [0, 0, 0])[i]"
              @change="onFxOffset(fx, i, $event)"
            />
          </div>
        </div>
      </div>
      <div v-if="!effects.length" class="empty-hint">添加 烟 / 火 / 雨 粒子模板，可挂到任意节点（选中节点后添加会自动挂载）并调强度 0.1~2。</div>
    </div>
  </div>
</template>
