<script setup>
import { computed } from 'vue';
import {
  state,
  applyEnvironmentSoon,
  applyCameraNow,
  captureCameraView,
  setCameraField,
  setCameraTarget,
  setRenderQuality,
  setRenderQualityPersist,
} from '../editor/store.js';

function init() {
  const s = state.scene;
  if (!s) return;
  s.environment = s.environment || {};
  const e = s.environment;
  e.clearColor = e.clearColor || '#05080f';
  e.fog = e.fog || { mode: 'exp2', density: 0.006, start: 10, end: 80, color: e.clearColor };
  e.fog.mode = e.fog.mode || 'none';
  e.fog.color = e.fog.color || e.clearColor;
  e.hemisphericLight = e.hemisphericLight || { direction: [0.2, 1, 0.1], intensity: 0.75, diffuse: '#bfd1f2', groundColor: '#1a2433' };
  e.hemisphericLight.direction = e.hemisphericLight.direction || [0.2, 1, 0.1];
  e.directionalLight = e.directionalLight || { direction: [0.35, -1, 0.25], intensity: 0.5, diffuse: '#fff5e0' };
  e.directionalLight.direction = e.directionalLight.direction || [0.35, -1, 0.25];
  e.pointLight = e.pointLight || { position: [0, 9, -8], intensity: 0.5, diffuse: '#2673ff' };
  e.pointLight.position = e.pointLight.position || [0, 9, -8];
  e.glow = e.glow || { enabled: true, intensity: 0.55 };
  if (typeof e.glow.blurKernelSize !== 'number') e.glow.blurKernelSize = 64;
  if (![1, 2, 4].includes(e.glow.samples)) e.glow.samples = 1;
  e.skybox = e.skybox || { type: 'none' };
  // ③ 阴影：缺省关闭，参数给全量默认值，勾选即可用
  e.shadows = e.shadows || {};
  const sh = e.shadows;
  if (typeof sh.enabled !== 'boolean') sh.enabled = false;
  if (typeof sh.mapSize !== 'number') sh.mapSize = 2048;
  if (typeof sh.darkness !== 'number') sh.darkness = 0.35;
  sh.filter = sh.filter || 'pcf';
  sh.quality = sh.quality || 'medium';
  if (typeof sh.bias !== 'number') sh.bias = 0.004;
  if (typeof sh.normalBias !== 'number') sh.normalBias = 0.05;
  if (typeof sh.blurScale !== 'number') sh.blurScale = 2;
  if (typeof sh.blurBoxOffset !== 'number') sh.blurBoxOffset = 1;
  if (typeof sh.frustumEdgeFalloff !== 'number') sh.frustumEdgeFalloff = 0;
  if (typeof sh.transparencyShadow !== 'boolean') sh.transparencyShadow = false;
  if (![0, 2, 3, 4].includes(sh.cascades)) sh.cascades = 0;
  if (typeof sh.cascadeLambda !== 'number') sh.cascadeLambda = 0.5;
  if (typeof sh.pointEnabled !== 'boolean') sh.pointEnabled = false;
  // ③ IBL：程序化全景 / 外部 HDRI 文件
  e.ibl = e.ibl || {};
  const ibl = e.ibl;
  if (typeof ibl.enabled !== 'boolean') ibl.enabled = false;
  ibl.source = ibl.source === 'file' ? 'file' : 'procedural';
  if (typeof ibl.url !== 'string') ibl.url = '';
  ibl.preset = ibl.preset || 'studio';
  if (typeof ibl.intensity !== 'number') ibl.intensity = 1;
  if (typeof ibl.rotationY !== 'number') ibl.rotationY = 0;
  if (typeof ibl.blur !== 'number') ibl.blur = 0.25;
  if (![64, 128, 256].includes(ibl.size)) ibl.size = 128;
  s.camera = s.camera || { type: 'arcRotate' };
  const c = s.camera;
  if (typeof c.alpha !== 'number') c.alpha = -1.5325;
  if (typeof c.beta !== 'number') c.beta = 0.952;
  if (typeof c.radius !== 'number') c.radius = 44;
  c.target = c.target || [0, 2.6, 0];
}
init();

const env = computed(() => state.scene.environment);
const camera = computed(() => state.scene.camera);
const fogDisabled = computed(() => env.value.fog.mode === 'none');
const shadows = computed(() => env.value.shadows);
const ibl = computed(() => env.value.ibl);
const dirEnabled = computed(() => env.value.directionalLight && env.value.directionalLight.enabled !== false);
const shadowDisabled = computed(() => !shadows.value.enabled || !dirEnabled.value);
const blurShadow = computed(() => shadows.value.filter === 'blurredExponential');

function toDeg(rad) {
  return Number((rad * 180 / Math.PI).toFixed(1));
}
function fromDeg(value) {
  return Number(value) * Math.PI / 180;
}
function setAlpha(e) {
  camera.value.alpha = fromDeg(e.target.value);
  applyCameraNow();
}
function setBeta(e) {
  camera.value.beta = fromDeg(e.target.value);
  applyCameraNow();
}
function setRadius(e) {
  camera.value.radius = Number(e.target.value) || 1;
  applyCameraNow();
}
function onTarget(i, e) {
  setCameraTarget(i, e.target.value);
}
function lightEnabled(key) {
  const l = env.value[key];
  return !l || l.enabled !== false;
}
function setLightEnabled(key, e) {
  const l = env.value[key];
  if (!l) return;
  l.enabled = !!e.target.checked;
  applyEnvironmentSoon();
}
function setSpecular(key, e) {
  const l = env.value[key];
  if (!l) return;
  l.specular = e.target.value;
  applyEnvironmentSoon();
}
function specularOf(key) {
  const l = env.value[key];
  return (l && l.specular) || '#ffffff';
}
function setPointRange(e) {
  const l = env.value.pointLight;
  if (!l) return;
  l.range = Number(e.target.value) || 80;
  applyEnvironmentSoon();
}
function onRenderQuality(e) {
  setRenderQuality(e.target.value);
}
function onRenderQualityPersist(e) {
  setRenderQualityPersist(e.target.checked);
}
</script>

<template>
  <div v-if="env && camera" class="form-stack">
    <div class="section-title">环境 Environment</div>
    <div class="field-row">
      <label>渲染质量</label>
      <select :value="state.renderQualityRequested || state.renderQuality" data-testid="render-quality" @change="onRenderQuality">
        <option value="high">high（完整质量）</option>
        <option value="medium">medium（阴影 75% / MSAA≤2 / IBL 128）</option>
        <option value="low">low（阴影减半 / MSAA 关 / IBL 64）</option>
        <option value="auto">auto（按设备能力自适应）</option>
      </select>
    </div>
    <div class="field-row">
      <label>写入场景</label>
      <label class="check-line">
        <input type="checkbox" data-testid="render-quality-persist" :checked="state.renderQualityPersist" @change="onRenderQualityPersist" />
        <span>保存时写入 environment.renderQuality</span>
      </label>
    </div>
    <div class="hint">质量档位影响预览与 Runtime（?renderQuality=low/medium/high/auto，URL 优先于场景字段，auto 按 CPU/内存/GPU/DPR 推断）；默认不写入 scene.json。</div>
    <div class="field-row">
      <label>背景色</label>
      <div class="color-line">
        <input v-model="env.clearColor" type="color" @input="applyEnvironmentSoon" />
        <input v-model="env.clearColor" class="mono grow" @change="applyEnvironmentSoon" />
      </div>
    </div>
    <div class="field-row">
      <label>天空盒</label>
      <select v-model="env.skybox.type" @change="applyEnvironmentSoon">
        <option value="none">none（纯色背景）</option>
      </select>
    </div>
    <div class="hint">skybox 贴图天空盒为后续阶段占位；当前用背景色 + 雾表现，环境反射见下方 IBL。</div>

    <div class="section-title">环境反射 IBL（③）</div>
    <div class="field-row">
      <label>启用</label>
      <label class="check-line">
        <input v-model="ibl.enabled" type="checkbox" data-testid="ibl-enabled" @change="applyEnvironmentSoon" />
        <span>环境贴图（IBL）</span>
      </label>
    </div>
    <div class="field-row">
      <label>来源</label>
      <select v-model="ibl.source" data-testid="ibl-source" :disabled="!ibl.enabled" @change="applyEnvironmentSoon">
        <option value="procedural">procedural（程序化全景）</option>
        <option value="file">file（HDRI .hdr / 等距柱状图片）</option>
      </select>
    </div>
    <div v-if="ibl.source === 'file'" class="field-row">
      <label>文件地址</label>
      <input v-model.trim="ibl.url" class="mono grow" placeholder="textures/ibl/studio.hdr 或 https://…/env.hdr" data-testid="ibl-url" :disabled="!ibl.enabled" @change="applyEnvironmentSoon" />
    </div>
    <div v-if="ibl.source === 'file'" class="hint">.hdr 使用 HDRCubeTexture（Radiance RGBE 全景）；png/jpg/webp 使用 EquiRectangularCubeTexture。示例资源：textures/ibl/demo.hdr</div>
    <div class="field-row">
      <label>预设</label>
      <select v-model="ibl.preset" data-testid="ibl-preset" :disabled="!ibl.enabled || ibl.source === 'file'" @change="applyEnvironmentSoon">
        <option value="studio">studio（摄影棚双柔光）</option>
        <option value="sky">sky（蓝天 + 太阳）</option>
        <option value="night">night（夜空 + 月光）</option>
        <option value="warm">warm（暖调黄昏）</option>
        <option value="neutral">neutral（中性灰）</option>
      </select>
    </div>
    <div class="field-row">
      <label>强度</label>
      <input v-model.number="ibl.intensity" type="number" step="0.1" min="0" max="3" data-testid="ibl-intensity" :disabled="!ibl.enabled" @input="applyEnvironmentSoon" />
    </div>
    <div class="field-row">
      <label>旋转° / 模糊</label>
      <div class="inline-2">
        <input v-model.number="ibl.rotationY" type="number" step="5" min="0" max="360" data-testid="ibl-rotation" :disabled="!ibl.enabled || ibl.source === 'file'" @input="applyEnvironmentSoon" />
        <input v-model.number="ibl.blur" type="number" step="0.05" min="0" max="1" data-testid="ibl-blur" :disabled="!ibl.enabled" @input="applyEnvironmentSoon" />
      </div>
    </div>
    <div class="field-row">
      <label>面尺寸</label>
      <select v-model.number="ibl.size" data-testid="ibl-size" :disabled="!ibl.enabled" @change="applyEnvironmentSoon">
        <option :value="64">64</option>
        <option :value="128">128</option>
        <option :value="256">256</option>
      </select>
    </div>
    <div class="hint">IBL 驱动 PBR 金属/粗糙度反射；blur 映射到反射 LOD（越大越模糊）。</div>

    <div class="section-title">雾 Fog</div>
    <div class="field-row">
      <label>模式</label>
      <select v-model="env.fog.mode" @change="applyEnvironmentSoon">
        <option value="none">none</option>
        <option value="exp">exp</option>
        <option value="exp2">exp2</option>
        <option value="linear">linear</option>
      </select>
    </div>
    <div class="field-row">
      <label>密度</label>
      <input v-model.number="env.fog.density" type="number" step="0.001" :disabled="fogDisabled" @input="applyEnvironmentSoon" />
    </div>
    <div class="field-row">
      <label>start / end</label>
      <div class="inline-2">
        <input v-model.number="env.fog.start" type="number" step="1" :disabled="fogDisabled" @input="applyEnvironmentSoon" />
        <input v-model.number="env.fog.end" type="number" step="1" :disabled="fogDisabled" @input="applyEnvironmentSoon" />
      </div>
    </div>
    <div class="field-row">
      <label>雾颜色</label>
      <div class="color-line">
        <input v-model="env.fog.color" type="color" :disabled="fogDisabled" @input="applyEnvironmentSoon" />
        <input v-model="env.fog.color" class="mono grow" :disabled="fogDisabled" @change="applyEnvironmentSoon" />
      </div>
    </div>

    <div class="section-title">灯光 Lights</div>
    <div class="field-row">
      <label>半球光强</label>
      <input v-model.number="env.hemisphericLight.intensity" type="number" step="0.05" @input="applyEnvironmentSoon" />
    </div>
    <div class="field-row">
      <label>半球方向</label>
      <div class="inline-3">
        <input v-for="(_, i) in 3" :key="'hd' + i" v-model.number="env.hemisphericLight.direction[i]" type="number" step="0.1" @input="applyEnvironmentSoon" />
      </div>
    </div>
    <div class="field-row">
      <label>半球颜色</label>
      <div class="color-line">
        <input v-model="env.hemisphericLight.diffuse" type="color" @input="applyEnvironmentSoon" />
        <input v-model="env.hemisphericLight.groundColor" type="color" @input="applyEnvironmentSoon" />
      </div>
    </div>
    <div class="field-row">
      <label>半球开关 / 高光</label>
      <label class="check-line">
        <input type="checkbox" data-testid="hemi-enabled" :checked="lightEnabled('hemisphericLight')" @change="setLightEnabled('hemisphericLight', $event)" />
        <span>启用</span>
      </label>
      <input type="color" data-testid="hemi-specular" :value="specularOf('hemisphericLight')" @input="setSpecular('hemisphericLight', $event)" />
    </div>
    <div class="field-row">
      <label>平行光强</label>
      <input v-model.number="env.directionalLight.intensity" type="number" step="0.05" @input="applyEnvironmentSoon" />
    </div>
    <div class="field-row">
      <label>平行方向</label>
      <div class="inline-3">
        <input v-for="(_, i) in 3" :key="'dd' + i" v-model.number="env.directionalLight.direction[i]" type="number" step="0.1" @input="applyEnvironmentSoon" />
      </div>
    </div>
    <div class="field-row">
      <label>平行颜色</label>
      <input v-model="env.directionalLight.diffuse" type="color" @input="applyEnvironmentSoon" />
    </div>
    <div class="field-row">
      <label>平行开关 / 高光</label>
      <label class="check-line">
        <input type="checkbox" data-testid="dir-enabled" :checked="lightEnabled('directionalLight')" @change="setLightEnabled('directionalLight', $event)" />
        <span>启用</span>
      </label>
      <input type="color" data-testid="dir-specular" :value="specularOf('directionalLight')" @input="setSpecular('directionalLight', $event)" />
    </div>
    <div class="field-row">
      <label>点光强度</label>
      <input v-model.number="env.pointLight.intensity" type="number" step="0.05" @input="applyEnvironmentSoon" />
    </div>
    <div class="field-row">
      <label>点光位置</label>
      <div class="inline-3">
        <input v-for="(_, i) in 3" :key="'pp' + i" v-model.number="env.pointLight.position[i]" type="number" step="0.5" @input="applyEnvironmentSoon" />
      </div>
    </div>
    <div class="field-row">
      <label>点光颜色</label>
      <input v-model="env.pointLight.diffuse" type="color" @input="applyEnvironmentSoon" />
    </div>
    <div class="field-row">
      <label>点光开关 / 高光</label>
      <label class="check-line">
        <input type="checkbox" data-testid="point-enabled" :checked="lightEnabled('pointLight')" @change="setLightEnabled('pointLight', $event)" />
        <span>启用</span>
      </label>
      <input type="color" data-testid="point-specular" :value="specularOf('pointLight')" @input="setSpecular('pointLight', $event)" />
    </div>
    <div class="field-row">
      <label>点光 range</label>
      <input type="number" step="1" min="1" max="500" data-testid="point-range" :value="env.pointLight.range ?? 80" @change="setPointRange" />
    </div>
    <div class="field-row">
      <label>辉光 Glow</label>
      <label class="check-line">
        <input v-model="env.glow.enabled" type="checkbox" @change="applyEnvironmentSoon" />
        <span>启用</span>
      </label>
      <input v-model.number="env.glow.intensity" type="number" step="0.05" @input="applyEnvironmentSoon" />
    </div>
    <div class="field-row">
      <label>辉光核 / MSAA</label>
      <div class="inline-2">
        <input v-model.number="env.glow.blurKernelSize" type="number" step="8" min="16" max="256" data-testid="glow-kernel" @input="applyEnvironmentSoon" />
        <select v-model.number="env.glow.samples" data-testid="glow-samples" @change="applyEnvironmentSoon">
          <option :value="1">1</option>
          <option :value="2">2</option>
          <option :value="4">4</option>
        </select>
      </div>
    </div>

    <div class="section-title">阴影 Shadows（③）</div>
    <div class="field-row">
      <label>启用</label>
      <label class="check-line">
        <input v-model="shadows.enabled" type="checkbox" data-testid="shadows-enabled" @change="applyEnvironmentSoon" />
        <span>方向光投影</span>
      </label>
    </div>
    <div v-if="!dirEnabled" class="hint warn">阴影依赖平行光：请先启用「平行开关」。</div>
    <div class="field-row">
      <label>过滤 / 质量</label>
      <div class="inline-2">
        <select v-model="shadows.filter" data-testid="shadows-filter" :disabled="shadowDisabled" @change="applyEnvironmentSoon">
          <option value="none">none（硬阴影）</option>
          <option value="pcf">pcf</option>
          <option value="pcss">pcss（接触硬化）</option>
          <option value="blurredExponential">blurredExponential</option>
          <option value="closeExponential">closeExponential</option>
        </select>
        <select v-model="shadows.quality" data-testid="shadows-quality" :disabled="shadowDisabled" @change="applyEnvironmentSoon">
          <option value="low">low</option>
          <option value="medium">medium</option>
          <option value="high">high</option>
        </select>
      </div>
    </div>
    <div class="field-row">
      <label>贴图 / 浓度</label>
      <div class="inline-2">
        <select v-model.number="shadows.mapSize" data-testid="shadows-mapsize" :disabled="shadowDisabled" @change="applyEnvironmentSoon">
          <option :value="256">256</option>
          <option :value="512">512</option>
          <option :value="1024">1024</option>
          <option :value="2048">2048</option>
          <option :value="4096">4096</option>
        </select>
        <input v-model.number="shadows.darkness" type="number" step="0.05" min="0" max="1" data-testid="shadows-darkness" :disabled="shadowDisabled" @input="applyEnvironmentSoon" />
      </div>
    </div>
    <div class="field-row">
      <label>bias / normalBias</label>
      <div class="inline-2">
        <input v-model.number="shadows.bias" type="number" step="0.001" min="0" max="0.05" data-testid="shadows-bias" :disabled="shadowDisabled" @input="applyEnvironmentSoon" />
        <input v-model.number="shadows.normalBias" type="number" step="0.01" min="0" max="0.2" data-testid="shadows-normalbias" :disabled="shadowDisabled" @input="applyEnvironmentSoon" />
      </div>
    </div>
    <div class="field-row">
      <label>blurScale / box</label>
      <div class="inline-2">
        <input v-model.number="shadows.blurScale" type="number" step="0.5" min="1" max="8" data-testid="shadows-blurscale" :disabled="shadowDisabled || !blurShadow" @input="applyEnvironmentSoon" />
        <input v-model.number="shadows.blurBoxOffset" type="number" step="1" min="1" max="16" data-testid="shadows-blurbox" :disabled="shadowDisabled || !blurShadow" @input="applyEnvironmentSoon" />
      </div>
    </div>
    <div class="field-row">
      <label>边缘淡出</label>
      <input v-model.number="shadows.frustumEdgeFalloff" type="number" step="0.1" min="0" max="1" data-testid="shadows-falloff" :disabled="shadowDisabled" @input="applyEnvironmentSoon" />
    </div>
    <div class="field-row">
      <label>半透明投影</label>
      <label class="check-line">
        <input v-model="shadows.transparencyShadow" type="checkbox" data-testid="shadows-transparency" :disabled="shadowDisabled" @change="applyEnvironmentSoon" />
        <span>transparencyShadow</span>
      </label>
    </div>
    <div class="field-row">
      <label>级联 / lambda</label>
      <div class="inline-2">
        <select v-model.number="shadows.cascades" data-testid="shadows-cascades" :disabled="shadowDisabled" @change="applyEnvironmentSoon">
          <option :value="0">0（单张 shadow map）</option>
          <option :value="2">2 级联（CSM）</option>
          <option :value="3">3 级联（CSM）</option>
          <option :value="4">4 级联（CSM）</option>
        </select>
        <input v-model.number="shadows.cascadeLambda" type="number" step="0.1" min="0" max="1" data-testid="shadows-cascade-lambda" :disabled="shadowDisabled || shadows.cascades < 2" @input="applyEnvironmentSoon" />
      </div>
    </div>
    <div class="field-row">
      <label>点光阴影</label>
      <label class="check-line">
        <input v-model="shadows.pointEnabled" type="checkbox" data-testid="shadows-point" :disabled="shadowDisabled" @change="applyEnvironmentSoon" />
        <span>点光 cube shadow map（accent）</span>
      </label>
    </div>
    <div class="hint">地面/道路/绿化只接收阴影；其余不透明网格投影。低质量档位：贴图减半、pcss→pcf；cascades≥2 使用级联阴影（CascadedShadowGenerator），pointEnabled 为点光启用全向 cube 阴影。</div>

    <div class="section-title">相机 Camera</div>
    <div class="field-row">
      <label>alpha° / beta°</label>
      <div class="inline-2">
        <input type="number" step="1" :value="toDeg(camera.alpha)" data-testid="cam-alpha" @change="setAlpha" />
        <input type="number" step="1" :value="toDeg(camera.beta)" @change="setBeta" />
      </div>
    </div>
    <div class="field-row">
      <label>半径 radius</label>
      <input type="number" step="1" :value="camera.radius" data-testid="cam-radius" @change="setRadius" />
    </div>
    <div class="field-row">
      <label>目标 target</label>
      <div class="inline-3">
        <input v-for="(_, i) in 3" :key="'ct' + i" type="number" step="0.5" :value="camera.target[i]" @change="onTarget(i, $event)" />
      </div>
    </div>
    <div class="field-row">
      <label></label>
      <button class="ghost" @click="captureCameraView">从当前视角捕获</button>
    </div>
    <div class="hint">在视口中旋转/缩放后点“捕获”，相机字段会写回 scene.json。</div>
  </div>
</template>