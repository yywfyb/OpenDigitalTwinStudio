// 视觉轨 ④ 自定义片段着色器（schema v2.0 material.shader）——纯函数模块（不依赖 Babylon）。
// 被以下位置共用，保证「编辑态 / 服务端 / 运行时」同一套规则：
//   - viewer/src/runtime/customShader.js  → 构建 ShaderMaterial（运行时 + Studio 视口）
//   - studio/src/editor/store.js          → 材质面板、代码模式、validateNow 语义校验
//   - studio/vite.config.js               → /api/scene/validate 与保存前语义校验（前后端同源）
//
// 约定：scene.materials[].shader = { enabled?, preset?, fragment, uniforms? }
//   - fragment：内联 GLSL 片段源码（ES 1.0 写法：varying / texture2D / gl_FragColor），必须包含 void main()；
//   - uniforms：{ [name]: { type: 'float'|'vec2'|'vec3'|'vec4', value: number|number[] } }，
//     与源码里的 `uniform <type> <name>;` 一一对应（源码为准，面板自动同步默认值）。

export const SHADER_LIMITS = { maxFragment: 6000, maxUniforms: 16, maxUniformsBytes: 16000 };

// uniform 类型 → 分量数
export const UNIFORM_TYPES = { float: 1, vec2: 2, vec3: 3, vec4: 4 };

// 运行时自动注入的内置 uniform（用户片段可直接使用，不能重复声明）
export const BUILTIN_UNIFORMS = [
  'uTime',            // float  场景运行秒数（逐帧递增）
  'uBaseColor',       // vec3   材质 params.baseColor
  'uEmissiveColor',   // vec3   材质 params.emissiveColor（已乘 emissiveIntensity）
  'uAlpha',           // float  材质 params.alpha
  'uMetallic',        // float  材质 params.metallic
  'uRoughness',       // float  材质 params.roughness
  'uCameraPos',       // vec3   当前相机世界坐标
  'uAlbedo',          // sampler2D 材质 textures.albedo（未设置时为 1x1 白色贴图）
  'uHasAlbedo',       // float  1=存在 albedo 纹理，0=无
];

// 内置 varying（顶点着色器输出）
export const BUILTIN_VARYINGS = ['vUV', 'vNormalW', 'vPositionW', 'vPositionL', 'vNormalL'];

// 内置辅助函数（前缀 dt 避免与用户函数冲突）
export const BUILTIN_FUNCTIONS = ['dtHash21', 'dtNoise21'];

export const SHADER_VERTEX_SOURCE = `precision highp float;
attribute vec3 position;
attribute vec3 normal;
attribute vec2 uv;
uniform mat4 worldViewProjection;
uniform mat4 world;
varying vec2 vUV;
varying vec3 vNormalW;
varying vec3 vPositionW;
varying vec3 vPositionL;
varying vec3 vNormalL;
void main(void) {
  vUV = uv;
  vPositionL = position;
  vNormalL = normal;
  vec4 wp = world * vec4(position, 1.0);
  vPositionW = wp.xyz;
  vNormalW = normalize(mat3(world) * normal);
  gl_Position = worldViewProjection * vec4(position, 1.0);
}`;

export const SHADER_FRAGMENT_PRELUDE = `precision highp float;
varying vec2 vUV;
varying vec3 vNormalW;
varying vec3 vPositionW;
varying vec3 vPositionL;
varying vec3 vNormalL;
uniform float uTime;
uniform vec3 uBaseColor;
uniform vec3 uEmissiveColor;
uniform float uAlpha;
uniform float uMetallic;
uniform float uRoughness;
uniform vec3 uCameraPos;
uniform sampler2D uAlbedo;
uniform float uHasAlbedo;
float dtHash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float dtNoise21(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = dtHash21(i);
  float b = dtHash21(i + vec2(1.0, 0.0));
  float c = dtHash21(i + vec2(0.0, 1.0));
  float d = dtHash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
// ---- 用户片段源码 ----
`;

/** 拼接完整片段着色器源码（内置前缀 + 用户片段） */
export function buildFragmentSource(fragment) {
  return SHADER_FRAGMENT_PRELUDE + String(fragment || '');
}

/** 去掉 GLSL 注释（保留换行，便于定位预处理指令） */
export function stripGlslComments(source) {
  return String(source || '')
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, '');
}

/** 解析源码中的全部 `uniform <type> <name>;` 声明（按出现顺序） */
export function parseUniformDeclarations(source) {
  const out = [];
  const src = stripGlslComments(source);
  const re = /\buniform\s+([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(\[[^\]]*\])?\s*;/g;
  let m;
  while ((m = re.exec(src))) {
    if (out.some((d) => d.name === m[2])) continue;
    out.push({ type: m[1], name: m[2], array: !!m[3] });
  }
  return out;
}

/** 可绑定参数的「自定义 uniform」声明（排除内置 / 不支持的类型 / 数组） */
export function declaredCustomUniforms(source) {
  return parseUniformDeclarations(source).filter(
    (d) => !BUILTIN_UNIFORMS.includes(d.name) && Object.prototype.hasOwnProperty.call(UNIFORM_TYPES, d.type) && !d.array,
  );
}

export function defaultUniformValue(type) {
  const n = UNIFORM_TYPES[type] || 0;
  if (type === 'float') return 0;
  return Array.from({ length: n }, () => 0);
}

/** 归一化单个 uniform 值（类型不符的分量补 0） */
export function normalizeUniformValue(type, raw) {
  if (type === 'float') {
    const n = Number(raw);
    return Number.isFinite(n) ? n : 0;
  }
  const n = UNIFORM_TYPES[type] || 0;
  const arr = Array.isArray(raw) ? raw : [];
  return Array.from({ length: n }, (_, i) => {
    const v = Number(arr[i]);
    return Number.isFinite(v) ? v : 0;
  });
}

function uniformValueOk(type, value) {
  if (type === 'float') return typeof value === 'number' && Number.isFinite(value);
  const n = UNIFORM_TYPES[type] || 0;
  return Array.isArray(value) && value.length === n && value.every((v) => typeof v === 'number' && Number.isFinite(v));
}

/**
 * 组装运行时实际要设置的 uniform 列表：
 * 源码里声明的自定义 uniform 为准；shader.uniforms 中有值的取之，缺失按 0 处理。
 */
export function resolveShaderUniforms(shader) {
  const out = [];
  if (!shader || typeof shader.fragment !== 'string') return out;
  const map = shader.uniforms && typeof shader.uniforms === 'object' ? shader.uniforms : {};
  for (const d of declaredCustomUniforms(shader.fragment)) {
    const cfg = map[d.name];
    const value = cfg && cfg.type === d.type && uniformValueOk(d.type, cfg.value)
      ? normalizeUniformValue(d.type, cfg.value)
      : defaultUniformValue(d.type);
    out.push({ name: d.name, type: d.type, value });
  }
  return out;
}

function countChar(src, ch) {
  let n = 0;
  for (let i = 0; i < src.length; i += 1) if (src[i] === ch) n += 1;
  return n;
}

/**
 * 自定义 shader 语义校验（Ajv schema 之外的规则）。
 * 返回 { errors: [{path,message}], warnings: [{path,message}] }，path 相对于 material.shader。
 */
export function validateCustomShader(shader) {
  const errors = [];
  const warnings = [];
  if (shader === undefined || shader === null) return { errors, warnings };
  if (typeof shader !== 'object' || Array.isArray(shader)) {
    errors.push({ path: '', message: 'shader 必须是对象' });
    return { errors, warnings };
  }
  if (shader.enabled !== undefined && typeof shader.enabled !== 'boolean') {
    errors.push({ path: '/enabled', message: 'shader.enabled 必须是布尔值' });
  }
  if (shader.uniforms !== undefined && (typeof shader.uniforms !== 'object' || shader.uniforms === null || Array.isArray(shader.uniforms))) {
    errors.push({ path: '/uniforms', message: 'shader.uniforms 必须是对象' });
  }
  const uniforms = shader.uniforms && typeof shader.uniforms === 'object' && !Array.isArray(shader.uniforms) ? shader.uniforms : {};
  const uniformNames = Object.keys(uniforms);
  if (uniformNames.length > SHADER_LIMITS.maxUniforms) {
    errors.push({ path: '/uniforms', message: `自定义 uniform 数量超限（${uniformNames.length} > ${SHADER_LIMITS.maxUniforms}）` });
  }

  const fragment = shader.fragment;
  if (typeof fragment !== 'string' || !fragment.trim()) {
    errors.push({ path: '/fragment', message: '片段着色器源码不能为空（必须包含 void main()）' });
  } else {
    if (fragment.length > SHADER_LIMITS.maxFragment) {
      errors.push({ path: '/fragment', message: `片段着色器源码过长（${fragment.length} > ${SHADER_LIMITS.maxFragment} 字符）` });
    }
    const code = stripGlslComments(fragment);
    if (/(^|\n)\s*#\s*[a-z]/i.test(code)) {
      errors.push({ path: '/fragment', message: '片段着色器不支持预处理指令（#version / #extension / #define / #include 等）' });
    }
    if (countChar(code, '{') !== countChar(code, '}')) {
      errors.push({ path: '/fragment', message: '片段着色器花括号 { } 不匹配' });
    }
    if (countChar(code, '(') !== countChar(code, ')')) {
      errors.push({ path: '/fragment', message: '片段着色器圆括号 ( ) 不匹配' });
    }
    if (!/\bvoid\s+main\s*\(\s*(void\s*)?\)/.test(code)) {
      errors.push({ path: '/fragment', message: '片段着色器缺少入口 void main()' });
    }
    if (!/\bgl_FragColor\b/.test(code)) {
      errors.push({ path: '/fragment', message: '片段着色器必须写入 gl_FragColor（例如 gl_FragColor = vec4(col, uAlpha);）' });
    }
    if (/\bvarying\b/.test(code)) {
      errors.push({ path: '/fragment', message: `片段着色器不能声明 varying：${BUILTIN_VARYINGS.join(' / ')} 已由内置前缀提供` });
    }
    if (/\battribute\b/.test(code)) {
      errors.push({ path: '/fragment', message: '片段着色器不能声明 attribute（仅顶点着色器可用，内置 prefix 已提供 vUV / vNormalW / vPositionW 等）' });
    }
    if (/\bgl_Position\b/.test(code)) {
      errors.push({ path: '/fragment', message: '片段着色器不能写 gl_Position（顶点阶段由内置顶点着色器负责）' });
    }

    const declaredAll = parseUniformDeclarations(fragment);
    for (const d of declaredAll) {
      if (BUILTIN_UNIFORMS.includes(d.name)) {
        errors.push({ path: '/fragment', message: `内置 uniform 不能重复声明：${d.type} ${d.name}` });
      } else if (BUILTIN_VARYINGS.includes(d.name)) {
        errors.push({ path: '/fragment', message: `内置 varying 不能声明为 uniform：${d.name}` });
      } else if (!Object.prototype.hasOwnProperty.call(UNIFORM_TYPES, d.type)) {
        errors.push({ path: '/fragment', message: `自定义 uniform 仅支持 float / vec2 / vec3 / vec4：${d.type} ${d.name}` });
      } else if (d.array) {
        errors.push({ path: '/fragment', message: `自定义 uniform 暂不支持数组：${d.name}[]` });
      }
    }
    const custom = declaredCustomUniforms(fragment);
    const declaredNames = new Set(custom.map((d) => d.name));
    for (const d of custom) {
      const cfg = uniforms[d.name];
      if (!cfg) {
        warnings.push({ path: `/uniforms/${d.name}`, message: `uniform ${d.name} 未配置参数，运行时按 0 处理` });
        continue;
      }
      if (cfg.type !== d.type) {
        errors.push({ path: `/uniforms/${d.name}`, message: `uniform ${d.name} 类型不一致：源码为 ${d.type}，参数为 ${cfg.type || '（空）'}` });
      } else if (!uniformValueOk(d.type, cfg.value)) {
        errors.push({
          path: `/uniforms/${d.name}`,
          message: `uniform ${d.name} 参数值不合法：${d.type} 需要 ${d.type === 'float' ? '数字' : `${UNIFORM_TYPES[d.type]} 个数字的数组`}`,
        });
      }
    }
    for (const name of uniformNames) {
      if (BUILTIN_UNIFORMS.includes(name)) {
        errors.push({ path: `/uniforms/${name}`, message: `内置 uniform 不能被覆盖：${name}` });
        continue;
      }
      const cfg = uniforms[name];
      if (!cfg || typeof cfg !== 'object') {
        errors.push({ path: `/uniforms/${name}`, message: `uniform ${name} 配置必须是对象 { type, value }` });
        continue;
      }
      if (!Object.prototype.hasOwnProperty.call(UNIFORM_TYPES, cfg.type)) {
        errors.push({ path: `/uniforms/${name}`, message: `uniform ${name} 类型不支持：${cfg.type || '（空）'}（仅 float / vec2 / vec3 / vec4）` });
      } else if (declaredNames.has(name) && cfg.type === (custom.find((d) => d.name === name)?.type) && !uniformValueOk(cfg.type, cfg.value)) {
        // 已在源码声明分支报过错，不重复
      } else if (!declaredNames.has(name)) {
        warnings.push({ path: `/uniforms/${name}`, message: `uniforms.${name} 未在片段源码中声明，运行时忽略` });
      }
    }
  }
  return { errors, warnings };
}

// ======== 内置预设（8 个） ========
// 每个预设：key / name / description / alpha（新建材质默认 alpha）/ fragment / uniforms
export const SHADER_PRESETS = [
  {
    key: 'scanline',
    name: '扫描线',
    description: '水平扫描线 + 能量带，适合全息面板 / 机柜',
    alpha: 1,
    uniforms: {
      uColor: { type: 'vec3', value: [0.31, 0.82, 1] },
      uDensity: { type: 'float', value: 18 },
      uSpeed: { type: 'float', value: 0.6 },
      uStrength: { type: 'float', value: 0.85 },
    },
    fragment: `uniform vec3 uColor;
uniform float uDensity;
uniform float uSpeed;
uniform float uStrength;

void main(void) {
  vec3 base = uHasAlbedo > 0.5 ? texture2D(uAlbedo, vUV).rgb : uBaseColor;
  float scan = 0.5 + 0.5 * sin((vUV.y * uDensity - uTime * uSpeed) * 6.2831853);
  float bands = smoothstep(0.35, 0.95, scan) * uStrength;
  vec3 col = base * (0.72 + 0.28 * scan) + uColor * bands + uEmissiveColor * 0.5;
  gl_FragColor = vec4(col, uAlpha);
}`,
  },
  {
    key: 'hologram',
    name: '全息投影',
    description: '菲涅尔边缘光 + 扫描 + 闪烁，半透明投影效果',
    alpha: 0.86,
    uniforms: {
      uColor: { type: 'vec3', value: [0.2, 0.85, 1] },
      uFresnelPower: { type: 'float', value: 2.2 },
      uFlicker: { type: 'float', value: 0.6 },
    },
    fragment: `uniform vec3 uColor;
uniform float uFresnelPower;
uniform float uFlicker;

void main(void) {
  vec3 n = normalize(vNormalW);
  vec3 v = normalize(uCameraPos - vPositionW);
  float fres = pow(1.0 - clamp(dot(n, v), 0.0, 1.0), max(1.0, uFresnelPower));
  float scan = 0.5 + 0.5 * sin(vPositionW.y * 26.0 - uTime * 3.2);
  float flick = 1.0 - uFlicker * (0.5 + 0.5 * sin(uTime * 37.0)) * 0.25;
  vec3 base = uHasAlbedo > 0.5 ? texture2D(uAlbedo, vUV).rgb : uBaseColor;
  vec3 col = mix(base * 0.35, uColor, 0.55 + 0.45 * fres);
  col += uColor * fres * 0.9 + uEmissiveColor * 0.4;
  float alpha = clamp(uAlpha * (0.55 + 0.45 * scan) * flick + fres * 0.35, 0.0, 1.0);
  gl_FragColor = vec4(col * (0.75 + 0.45 * scan) * flick, alpha);
}`,
  },
  {
    key: 'pulse',
    name: '能量脉冲',
    description: '沿物体高度方向传播的脉冲波，适合电机 / 泵体',
    alpha: 1,
    uniforms: {
      uColor: { type: 'vec3', value: [1, 0.45, 0.2] },
      uSpeed: { type: 'float', value: 0.8 },
      uFrequency: { type: 'float', value: 1.6 },
      uSharpness: { type: 'float', value: 3 },
    },
    fragment: `uniform vec3 uColor;
uniform float uSpeed;
uniform float uFrequency;
uniform float uSharpness;

void main(void) {
  vec3 base = uHasAlbedo > 0.5 ? texture2D(uAlbedo, vUV).rgb : uBaseColor;
  float wave = 0.5 + 0.5 * sin((vPositionL.y * uFrequency - uTime * uSpeed) * 6.2831853);
  float pulse = pow(wave, max(0.1, uSharpness));
  vec3 col = base * 0.55 + uColor * pulse * 1.4 + uEmissiveColor * 0.4;
  gl_FragColor = vec4(col, uAlpha);
}`,
  },
  {
    key: 'hazard',
    name: '警戒条纹',
    description: '斜向黄黑警戒条纹（缓慢流动），适合护栏 / 危险区域',
    alpha: 1,
    uniforms: {
      uColorA: { type: 'vec3', value: [1, 0.72, 0.1] },
      uColorB: { type: 'vec3', value: [0.06, 0.07, 0.09] },
      uStripeScale: { type: 'float', value: 6 },
      uSpeed: { type: 'float', value: 0.35 },
    },
    fragment: `uniform vec3 uColorA;
uniform vec3 uColorB;
uniform float uStripeScale;
uniform float uSpeed;

void main(void) {
  float s = fract((vUV.x + vUV.y) * uStripeScale - uTime * uSpeed);
  vec3 col = mix(uColorA, uColorB, step(0.5, s));
  vec3 base = (uHasAlbedo > 0.5 ? texture2D(uAlbedo, vUV).rgb : uBaseColor) * 0.4;
  gl_FragColor = vec4(col * 0.85 + base, uAlpha);
}`,
  },
  {
    key: 'fresnel',
    name: '边缘光',
    description: '视角相关菲涅尔边缘光，适合能量护盾 / 高亮轮廓',
    alpha: 1,
    uniforms: {
      uColor: { type: 'vec3', value: [0.3, 0.6, 1] },
      uPower: { type: 'float', value: 2.6 },
      uIntensity: { type: 'float', value: 2.2 },
      uRimOnly: { type: 'float', value: 0.6 },
    },
    fragment: `uniform vec3 uColor;
uniform float uPower;
uniform float uIntensity;
uniform float uRimOnly;

void main(void) {
  vec3 n = normalize(vNormalW);
  vec3 v = normalize(uCameraPos - vPositionW);
  float fres = pow(1.0 - clamp(dot(n, v), 0.0, 1.0), max(0.5, uPower));
  vec3 base = uHasAlbedo > 0.5 ? texture2D(uAlbedo, vUV).rgb : uBaseColor;
  vec3 col = base * (1.0 - uRimOnly * 0.75) + uColor * fres * uIntensity + uEmissiveColor * 0.3;
  gl_FragColor = vec4(col, uAlpha);
}`,
  },
  {
    key: 'dissolve',
    name: '溶解',
    description: '噪声溶解（uProgress 控制保留比例）+ 发光边缘',
    alpha: 1,
    uniforms: {
      uEdgeColor: { type: 'vec3', value: [1, 0.35, 0.1] },
      uProgress: { type: 'float', value: 0.62 },
      uScale: { type: 'float', value: 6 },
    },
    fragment: `uniform vec3 uEdgeColor;
uniform float uProgress;
uniform float uScale;

void main(void) {
  float n = dtNoise21(vUV * max(1.0, uScale) + vPositionW.xz * 0.5) * 0.75
          + dtNoise21(vUV * max(1.0, uScale) * 2.7) * 0.25;
  if (n > uProgress) discard;
  float edge = smoothstep(uProgress - 0.12, uProgress, n);
  vec3 base = uHasAlbedo > 0.5 ? texture2D(uAlbedo, vUV).rgb : uBaseColor;
  vec3 col = mix(base, uEdgeColor, edge) + uEdgeColor * edge * 1.6 + uEmissiveColor * 0.3;
  gl_FragColor = vec4(col, uAlpha);
}`,
  },
  {
    key: 'grid',
    name: '数据网格',
    description: '流动网格线叠加，适合科技感底座 / 数据面板',
    alpha: 1,
    uniforms: {
      uColor: { type: 'vec3', value: [0.2, 1, 0.72] },
      uCells: { type: 'float', value: 10 },
      uLineWidth: { type: 'float', value: 0.08 },
      uSpeed: { type: 'float', value: 0.35 },
      uGlow: { type: 'float', value: 1.8 },
    },
    fragment: `uniform vec3 uColor;
uniform float uCells;
uniform float uLineWidth;
uniform float uSpeed;
uniform float uGlow;

void main(void) {
  vec2 uv = vUV * max(1.0, uCells) + vec2(0.0, -uTime * uSpeed);
  vec2 g = abs(fract(uv) - 0.5);
  float line = smoothstep(0.5 - max(0.01, uLineWidth), 0.5, max(g.x, g.y));
  vec3 base = uHasAlbedo > 0.5 ? texture2D(uAlbedo, vUV).rgb : uBaseColor;
  vec3 col = base * 0.35 + uColor * line * uGlow + uEmissiveColor * 0.3;
  gl_FragColor = vec4(col, uAlpha);
}`,
  },
  {
    key: 'plasma',
    name: '等离子流动',
    description: '多层正弦叠加的彩色等离子流动，适合演示 / 氛围',
    alpha: 1,
    uniforms: {
      uScale: { type: 'float', value: 3 },
      uSpeed: { type: 'float', value: 0.6 },
      uIntensity: { type: 'float', value: 1.1 },
    },
    fragment: `uniform float uScale;
uniform float uSpeed;
uniform float uIntensity;

void main(void) {
  vec2 p = vUV * max(1.0, uScale);
  float t = uTime * uSpeed;
  float w1 = sin(p.x * 3.1 + t);
  float w2 = sin(p.y * 2.7 - t * 0.8);
  float w3 = sin((p.x + p.y) * 2.3 + t * 0.6);
  float w4 = sin(length(p + vec2(sin(t * 0.5), cos(t * 0.4)) * 2.0) * 4.0 - t);
  vec3 c = 0.5 + 0.5 * vec3(sin(w1 + w2 + t), sin(w2 + w3 + t + 2.094), sin(w3 + w4 + t + 4.188));
  vec3 base = uHasAlbedo > 0.5 ? texture2D(uAlbedo, vUV).rgb : uBaseColor;
  vec3 col = base * (0.35 + 0.65 * c) * uIntensity + uEmissiveColor * 0.3;
  gl_FragColor = vec4(col, uAlpha);
}`,
  },
];

export function findShaderPreset(key) {
  return SHADER_PRESETS.find((p) => p.key === key) || null;
}

// 空白模板（面板「自定义」/ 代码模式参考）
export const SHADER_TEMPLATE = `uniform vec3 uColor;

void main(void) {
  vec3 base = uHasAlbedo > 0.5 ? texture2D(uAlbedo, vUV).rgb : uBaseColor;
  float rim = pow(1.0 - abs(vNormalW.y), 2.0);
  vec3 col = base * 0.7 + uColor * rim * (0.6 + 0.4 * sin(uTime * 3.0));
  gl_FragColor = vec4(col, uAlpha);
}`;

// 预设名（供 UI 显示）
export function shaderPresetLabel(key) {
  const p = findShaderPreset(key);
  return p ? p.name : (key ? String(key) : '自定义');
}
