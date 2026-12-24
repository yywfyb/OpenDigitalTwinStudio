// 视觉轨 ④ 自定义片段着色器（schema v2.0 material.shader）——纯函数模块（不依赖 Babylon）。
// 被以下位置共用，保证「编辑态 / 服务端 / 运行时」同一套规则：
//   - viewer/src/runtime/customShader.js  → 构建 ShaderMaterial（运行时 + Studio 视口）
//   - studio/src/editor/store.js          → 材质面板、代码模式、validateNow 语义校验
//   - studio/vite.config.js               → /api/scene/validate 与保存前语义校验（前后端同源）
//
// 约定：scene.materials[].shader = { enabled?, preset?, vertex?, fragment, uniforms? }
//   - fragment：内联 GLSL 片段源码（ES 1.0 写法：varying / texture2D / gl_FragColor），必须包含 void main()；
//   - vertex（可选）：自定义顶点阶段 GLSL，必须写 gl_Position 并为内置 varying（vUV/vNormalW/vPositionW/vPositionL/vNormalL）赋值；
//     不提供时使用内置固定顶点模板 SHADER_VERTEX_SOURCE；
//   - uniforms：{ [name]: { type: 'float'|'vec2'|'vec3'|'vec4'|'sampler2D', value, bind? } }，
//     与源码里的 `uniform <type> <name>[N];` 一一对应（源码为准，面板自动同步默认值）；
//     - 数组（float/vec2/vec3/vec4 的 [N]）：value 为扁平数字数组，长度 = N × 分量数；
//     - 自定义 sampler2D：value 为图片 URL 字符串（空串时绑定 1x1 白色占位贴图）；
//     - bind：{ source: 'device-entity.key' | 'twin://<id>/<attr>', scale?, offset?, min?, max?, component? }，
//       Runtime 每帧从遥测/孪生体取值写入 uniform（scale/offset 线性映射，min/max 钳制，component 指定 vecN 分量）。

export const SHADER_LIMITS = { maxFragment: 6000, maxVertex: 4000, maxUniforms: 16, maxUniformsBytes: 16000, maxArrayLength: 16 };

// uniform 类型 → 分量数
export const UNIFORM_TYPES = { float: 1, vec2: 2, vec3: 3, vec4: 4 };
export const SAMPLER_TYPE = 'sampler2D';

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

// 内置顶点属性 / 顶点阶段由前缀提供的 uniform（用户自定义顶点源码中不能重复声明）
export const BUILTIN_VERTEX_ATTRIBUTES = ['position', 'normal', 'uv'];
export const BUILTIN_VERTEX_UNIFORMS = ['worldViewProjection', 'world', 'uTime', 'uCameraPos'];

// 自定义顶点阶段前缀：声明属性 / 内置 uniform / 内置 varying；用户源码中写自己的辅助函数与 void main()
export const SHADER_VERTEX_PRELUDE = `precision highp float;
attribute vec3 position;
attribute vec3 normal;
attribute vec2 uv;
uniform mat4 worldViewProjection;
uniform mat4 world;
uniform float uTime;
uniform vec3 uCameraPos;
varying vec2 vUV;
varying vec3 vNormalW;
varying vec3 vPositionW;
varying vec3 vPositionL;
varying vec3 vNormalL;
// ---- 用户顶点源码 ----
`;

// 自定义顶点源码拼接（未提供 vertex 时返回内置固定模板）
export function buildVertexSource(shader) {
  const v = shader && typeof shader.vertex === 'string' ? shader.vertex : '';
  return v.trim() ? SHADER_VERTEX_PRELUDE + v : SHADER_VERTEX_SOURCE;
}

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

/** 解析源码中的全部 `uniform <type> <name>[N];` 声明（按出现顺序） */
export function parseUniformDeclarations(source) {
  const out = [];
  const src = stripGlslComments(source);
  const re = /\buniform\s+([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(\[[^\]]*\])?\s*;/g;
  let m;
  while ((m = re.exec(src))) {
    if (out.some((d) => d.name === m[2])) continue;
    const arrText = m[3] || '';
    const lenMatch = /^\[\s*(\d+)\s*\]$/.exec(arrText);
    out.push({ type: m[1], name: m[2], array: !!arrText, arrayLen: lenMatch ? Number(lenMatch[1]) : (arrText ? -1 : 0) });
  }
  return out;
}

/** 解析源码声明的 varying（name/type，按出现顺序） */
export function parseVaryingDeclarations(source) {
  const out = [];
  const src = stripGlslComments(source);
  const re = /\bvarying\s+([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/g;
  let m;
  while ((m = re.exec(src))) {
    if (!out.some((d) => d.name === m[2])) out.push({ type: m[1], name: m[2] });
  }
  return out;
}

/** 可绑定参数的「自定义 uniform」声明（排除内置 / 不支持类型；支持标量数组与 sampler2D） */
export function declaredCustomUniforms(source) {
  return parseUniformDeclarations(source).filter((d) => {
    if (BUILTIN_UNIFORMS.includes(d.name)) return false;
    if (d.type === SAMPLER_TYPE) return !d.array;
    if (!Object.prototype.hasOwnProperty.call(UNIFORM_TYPES, d.type)) return false;
    if (d.array && d.arrayLen <= 0) return false; // 非常量长度数组不支持
    return true;
  });
}

/** 合并片段 + 顶点两阶段声明的自定义 uniform（同名以先出现者为准，类型冲突由校验报错） */
export function collectDeclaredUniforms(shader) {
  const out = [];
  const seen = new Set();
  const frag = shader && typeof shader.fragment === 'string' ? shader.fragment : '';
  const vert = shader && typeof shader.vertex === 'string' ? shader.vertex : '';
  for (const d of [...declaredCustomUniforms(frag), ...declaredCustomUniforms(vert)]) {
    if (seen.has(d.name)) continue;
    seen.add(d.name);
    out.push(d);
  }
  return out;
}

export function defaultUniformValue(type, arrayLen = 0) {
  if (type === SAMPLER_TYPE) return '';
  const n = UNIFORM_TYPES[type] || 0;
  if (arrayLen > 0) return Array.from({ length: arrayLen * n }, () => 0);
  if (type === 'float') return 0;
  return Array.from({ length: n }, () => 0);
}

/** 归一化单个 uniform 值（arrayLen>0 时按扁平数组归一化；类型不符的分量补 0） */
export function normalizeUniformValue(type, raw, arrayLen = 0) {
  if (type === SAMPLER_TYPE) return typeof raw === 'string' ? raw.trim() : '';
  const n = UNIFORM_TYPES[type] || 0;
  if (arrayLen > 0) {
    const arr = Array.isArray(raw) ? raw : [];
    return Array.from({ length: arrayLen * n }, (_, i) => {
      const v = Number(arr[i]);
      return Number.isFinite(v) ? v : 0;
    });
  }
  if (type === 'float') {
    const n0 = Number(raw);
    return Number.isFinite(n0) ? n0 : 0;
  }
  const arr = Array.isArray(raw) ? raw : [];
  return Array.from({ length: n }, (_, i) => {
    const v = Number(arr[i]);
    return Number.isFinite(v) ? v : 0;
  });
}

function uniformValueOk(type, value, arrayLen = 0) {
  if (type === SAMPLER_TYPE) return typeof value === 'string';
  const n = UNIFORM_TYPES[type] || 0;
  if (arrayLen > 0) {
    return Array.isArray(value) && value.length === arrayLen * n && value.every((v) => typeof v === 'number' && Number.isFinite(v));
  }
  if (type === 'float') return typeof value === 'number' && Number.isFinite(value);
  return Array.isArray(value) && value.length === n && value.every((v) => typeof v === 'number' && Number.isFinite(v));
}

/**
 * 组装运行时实际要设置的 uniform 列表：
 * 源码（片段 + 顶点）里声明的自定义 uniform 为准；shader.uniforms 中有合法值的取之，缺失按默认值处理。
 */
export function resolveShaderUniforms(shader) {
  const out = [];
  if (!shader || typeof shader !== 'object') return out;
  const map = shader.uniforms && typeof shader.uniforms === 'object' ? shader.uniforms : {};
  for (const d of collectDeclaredUniforms(shader)) {
    const cfg = map[d.name];
    const arrayLen = d.array ? d.arrayLen : 0;
    const valid = cfg && cfg.type === d.type && uniformValueOk(d.type, cfg.value, arrayLen);
    const value = valid ? normalizeUniformValue(d.type, cfg.value, arrayLen) : defaultUniformValue(d.type, arrayLen);
    out.push({ name: d.name, type: d.type, value, array: arrayLen > 0, count: arrayLen });
  }
  return out;
}

// ======== uniform 数据绑定（遥测 / 孪生体属性） ========
// bind.source 语法：
//   - '<entity>.<key>'           设备实体遥测，如 demo-motor-01.temperature（实体名不能含点）
//   - 'twin://<instanceId>/<attr>' 孪生体伪实体（与 bindings v1.4 一致，映射为 twin:<id> 伪实体）
export function parseUniformBind(bind) {
  if (!bind || typeof bind !== 'object' || Array.isArray(bind)) return null;
  const source = typeof bind.source === 'string' ? bind.source.trim() : '';
  if (!source) return null;
  let entity = '';
  let key = '';
  if (/^twin:\/\//i.test(source)) {
    const rest = source.slice(7);
    const slash = rest.indexOf('/');
    if (slash <= 0 || slash >= rest.length - 1) return null;
    entity = `twin:${rest.slice(0, slash)}`;
    key = rest.slice(slash + 1);
  } else {
    const dot = source.lastIndexOf('.');
    if (dot <= 0 || dot >= source.length - 1) return null;
    entity = source.slice(0, dot);
    key = source.slice(dot + 1);
  }
  const num = (v, fb) => {
    if (v === undefined || v === null) return fb;
    const n = Number(v);
    return Number.isFinite(n) ? n : fb;
  };
  const min = bind.min === undefined || bind.min === null ? null : num(bind.min, null);
  const max = bind.max === undefined || bind.max === null ? null : num(bind.max, null);
  const component = bind.component === undefined || bind.component === null ? null : Math.floor(num(bind.component, 0));
  return {
    source,
    entity,
    key,
    scale: num(bind.scale, 1),
    offset: num(bind.offset, 0),
    min,
    max,
    component,
  };
}

// 从场景 JSON 收集所有着色器 uniform 绑定的实体名（供 BindingEngine 纳入订阅）
export function collectShaderBindEntities(sceneJson) {
  const set = new Set();
  const mats = (sceneJson && Array.isArray(sceneJson.materials)) ? sceneJson.materials : [];
  for (const m of mats) {
    const u = m && m.shader && m.shader.uniforms;
    if (!u || typeof u !== 'object') continue;
    for (const cfg of Object.values(u)) {
      const b = parseUniformBind(cfg && cfg.bind);
      if (b) set.add(b.entity);
    }
  }
  return [...set];
}

// 把一条遥测原始值按 bind 规则写入 uniform 静态基准值（不改动原对象）
export function applyUniformBinding(baseValue, type, raw, bind) {
  if (!bind || raw === undefined || raw === null) return baseValue;
  const scale = Number.isFinite(bind.scale) ? bind.scale : 1;
  const offset = Number.isFinite(bind.offset) ? bind.offset : 0;
  const map = (v) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    let n = v * scale + offset;
    if (Number.isFinite(bind.min) && bind.min !== null) n = Math.max(bind.min, n);
    if (Number.isFinite(bind.max) && bind.max !== null) n = Math.min(bind.max, n);
    return n;
  };
  if (type === 'float') {
    const num = typeof raw === 'number' ? map(raw) : null;
    return num === null ? baseValue : num;
  }
  const n = UNIFORM_TYPES[type] || 0;
  if (!n) return baseValue;
  const out = Array.isArray(baseValue) ? normalizeUniformValue(type, baseValue) : normalizeUniformValue(type, baseValue);
  if (Array.isArray(raw)) {
    for (let i = 0; i < n; i += 1) {
      const m = map(Number(raw[i]));
      if (m !== null) out[i] = m;
    }
  } else {
    const idx = Number.isInteger(bind.component) && bind.component >= 0 && bind.component < n ? bind.component : 0;
    const m = map(raw);
    if (m !== null) out[idx] = m;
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

  // ---- 顶点阶段（可选）----
  const hasVertex = typeof shader.vertex === 'string' && shader.vertex.trim().length > 0;
  if (shader.vertex !== undefined) {
    if (typeof shader.vertex !== 'string') {
      errors.push({ path: '/vertex', message: '顶点着色器源码必须是字符串' });
    } else if (shader.vertex.trim()) {
      const v = shader.vertex;
      if (v.length > SHADER_LIMITS.maxVertex) {
        errors.push({ path: '/vertex', message: `顶点着色器源码过长（${v.length} > ${SHADER_LIMITS.maxVertex} 字符）` });
      }
      const vc = stripGlslComments(v);
      if (/(^|\n)\s*#\s*[a-z]/i.test(vc)) {
        errors.push({ path: '/vertex', message: '顶点着色器不支持预处理指令（#version / #extension / #define / #include 等）' });
      }
      if (countChar(vc, '{') !== countChar(vc, '}')) errors.push({ path: '/vertex', message: '顶点着色器花括号 { } 不匹配' });
      if (countChar(vc, '(') !== countChar(vc, ')')) errors.push({ path: '/vertex', message: '顶点着色器圆括号 ( ) 不匹配' });
      if (!/\bvoid\s+main\s*\(\s*(void\s*)?\)/.test(vc)) errors.push({ path: '/vertex', message: '顶点着色器缺少入口 void main()' });
      if (!/\bgl_Position\b/.test(vc)) errors.push({ path: '/vertex', message: '顶点着色器必须写入 gl_Position' });
      if (/\bgl_FragColor\b/.test(vc)) errors.push({ path: '/vertex', message: '顶点着色器不能写 gl_FragColor（片段阶段负责输出颜色）' });
      const attrRe = /\battribute\s+[A-Za-z_][A-Za-z0-9_]*\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/g;
      let am;
      while ((am = attrRe.exec(vc))) {
        if (BUILTIN_VERTEX_ATTRIBUTES.includes(am[1])) {
          errors.push({ path: '/vertex', message: `顶点着色器不能重复声明 attribute：${am[1]}（内置前缀已提供 position / normal / uv）` });
        }
      }
      for (const d of parseUniformDeclarations(v)) {
        if (BUILTIN_VERTEX_UNIFORMS.includes(d.name)) {
          errors.push({ path: '/vertex', message: `内置 uniform 不能重复声明：${d.type} ${d.name}` });
        } else if (BUILTIN_UNIFORMS.includes(d.name)) {
          errors.push({ path: '/vertex', message: `内置 uniform 不能重复声明：${d.type} ${d.name}` });
        } else if (d.type !== SAMPLER_TYPE && !Object.prototype.hasOwnProperty.call(UNIFORM_TYPES, d.type)) {
          errors.push({ path: '/vertex', message: `自定义 uniform 仅支持 float / vec2 / vec3 / vec4 与 sampler2D：${d.type} ${d.name}` });
        } else if (d.array && (d.arrayLen <= 0 || d.arrayLen > SHADER_LIMITS.maxArrayLength)) {
          errors.push({ path: '/vertex', message: `uniform 数组长度必须为 1-${SHADER_LIMITS.maxArrayLength} 的整数常量：${d.name}[]` });
        } else if (d.type === SAMPLER_TYPE && d.array) {
          errors.push({ path: '/vertex', message: `不支持 sampler 数组：${d.name}[]` });
        }
      }
      for (const vd of parseVaryingDeclarations(v)) {
        if (BUILTIN_VARYINGS.includes(vd.name)) {
          errors.push({ path: '/vertex', message: `内置 varying 由内置前缀提供，不能重复声明：${vd.name}` });
        } else if (!['float', 'vec2', 'vec3', 'vec4'].includes(vd.type)) {
          errors.push({ path: '/vertex', message: `自定义 varying 仅支持 float / vec2 / vec3 / vec4：${vd.type} ${vd.name}` });
        }
      }
    }
  }
  const vertexVaryings = hasVertex ? parseVaryingDeclarations(shader.vertex) : [];

  // ---- 片段阶段 ----
  const fragment = shader.fragment;
  const declaredAllStages = [];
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
      if (!hasVertex) {
        errors.push({ path: '/fragment', message: `片段着色器不能声明 varying：${BUILTIN_VARYINGS.join(' / ')} 已由内置前缀提供（自定义 varying 需同时提供 vertex）` });
      } else {
        for (const fv of parseVaryingDeclarations(fragment)) {
          if (BUILTIN_VARYINGS.includes(fv.name)) {
            errors.push({ path: '/fragment', message: `内置 varying 由内置前缀提供，不能重复声明：${fv.name}` });
          } else if (!['float', 'vec2', 'vec3', 'vec4'].includes(fv.type)) {
            errors.push({ path: '/fragment', message: `自定义 varying 仅支持 float / vec2 / vec3 / vec4：${fv.type} ${fv.name}` });
          } else {
            const vd = vertexVaryings.find((x) => x.name === fv.name);
            if (!vd || vd.type !== fv.type) {
              errors.push({ path: '/fragment', message: `varying ${fv.name} 未在顶点着色器中声明（或类型不一致）：${fv.type} ${fv.name}` });
            }
          }
        }
      }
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
      } else if (d.type === SAMPLER_TYPE) {
        if (d.array) errors.push({ path: '/fragment', message: `不支持 sampler 数组：${d.name}[]` });
      } else if (!Object.prototype.hasOwnProperty.call(UNIFORM_TYPES, d.type)) {
        errors.push({ path: '/fragment', message: `自定义 uniform 仅支持 float / vec2 / vec3 / vec4 与 sampler2D：${d.type} ${d.name}` });
      } else if (d.array && (d.arrayLen <= 0 || d.arrayLen > SHADER_LIMITS.maxArrayLength)) {
        errors.push({ path: '/fragment', message: `uniform 数组长度必须为 1-${SHADER_LIMITS.maxArrayLength} 的整数常量：${d.name}[]` });
      }
    }
  }

  // 跨阶段同名 uniform 冲突
  declaredAllStages.push(...declaredCustomUniforms(typeof fragment === 'string' ? fragment : ''));
  const vertexDecl = hasVertex ? declaredCustomUniforms(shader.vertex) : [];
  for (const d of vertexDecl) {
    const same = declaredAllStages.find((x) => x.name === d.name);
    if (same && (same.type !== d.type || same.array !== d.array || same.arrayLen !== d.arrayLen)) {
      errors.push({ path: `/uniforms/${d.name}`, message: `uniform ${d.name} 在顶点与片段阶段声明不一致` });
    }
    if (!same) declaredAllStages.push(d);
  }
  const declaredNames = new Set(declaredAllStages.map((d) => d.name));

  for (const d of declaredAllStages) {
    const cfg = uniforms[d.name];
    if (!cfg) {
      warnings.push({ path: `/uniforms/${d.name}`, message: `uniform ${d.name} 未配置参数，运行时按 0 处理` });
      continue;
    }
    const arrayLen = d.array ? d.arrayLen : 0;
    if (d.type === SAMPLER_TYPE) {
      if (cfg.type !== SAMPLER_TYPE) {
        errors.push({ path: `/uniforms/${d.name}`, message: `uniform ${d.name} 类型不一致：源码为 sampler2D，参数为 ${cfg.type || '（空）'}` });
      } else if (typeof cfg.value !== 'string') {
        errors.push({ path: `/uniforms/${d.name}`, message: `sampler2D ${d.name} 参数值必须为图片 URL 字符串` });
      }
    } else if (cfg.type !== d.type) {
      errors.push({ path: `/uniforms/${d.name}`, message: `uniform ${d.name} 类型不一致：源码为 ${d.type}，参数为 ${cfg.type || '（空）'}` });
    } else if (!uniformValueOk(d.type, cfg.value, arrayLen)) {
      const need = arrayLen > 0
        ? `长度为 ${arrayLen * UNIFORM_TYPES[d.type]} 的数字数组（${d.type}[${arrayLen}] 扁平值）`
        : (d.type === 'float' ? '数字' : `${UNIFORM_TYPES[d.type]} 个数字的数组`);
      errors.push({ path: `/uniforms/${d.name}`, message: `uniform ${d.name} 参数值不合法：${d.type} 需要 ${need}` });
    }
    if (cfg.bind !== undefined && cfg.bind !== null) {
      if (d.type === SAMPLER_TYPE) {
        errors.push({ path: `/uniforms/${d.name}/bind`, message: `sampler2D ${d.name} 不支持数据绑定` });
      } else if (typeof cfg.bind !== 'object' || Array.isArray(cfg.bind)) {
        errors.push({ path: `/uniforms/${d.name}/bind`, message: 'bind 必须是对象 { source, scale?, offset?, min?, max?, component? }' });
      } else if (!parseUniformBind(cfg.bind)) {
        errors.push({ path: `/uniforms/${d.name}/bind`, message: 'bind.source 格式应为 <实体>.<属性>（如 demo-motor-01.temperature）或 twin://<实例id>/<属性>' });
      } else {
        for (const k of ['scale', 'offset', 'min', 'max']) {
          if (cfg.bind[k] !== undefined && cfg.bind[k] !== null && !Number.isFinite(Number(cfg.bind[k]))) {
            errors.push({ path: `/uniforms/${d.name}/bind/${k}`, message: `bind.${k} 必须是数字` });
          }
        }
        if (cfg.bind.component !== undefined && cfg.bind.component !== null) {
          const comps = UNIFORM_TYPES[d.type] || 1;
          const c = Number(cfg.bind.component);
          if (!Number.isInteger(c) || c < 0 || c >= comps) {
            errors.push({ path: `/uniforms/${d.name}/bind/component`, message: `bind.component 必须是 0-${comps - 1} 的整数（${d.type}）` });
          }
        }
        if (cfg.bind.min !== undefined && cfg.bind.min !== null && cfg.bind.max !== undefined && cfg.bind.max !== null && Number(cfg.bind.min) > Number(cfg.bind.max)) {
          errors.push({ path: `/uniforms/${d.name}/bind`, message: 'bind.min 不能大于 bind.max' });
        }
      }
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
    const typeOk = cfg.type === SAMPLER_TYPE || Object.prototype.hasOwnProperty.call(UNIFORM_TYPES, cfg.type);
    if (!typeOk) {
      errors.push({ path: `/uniforms/${name}`, message: `uniform ${name} 类型不支持：${cfg.type || '（空）'}（仅 float / vec2 / vec3 / vec4 / sampler2D）` });
    } else if (!declaredNames.has(name)) {
      warnings.push({ path: `/uniforms/${name}`, message: `uniforms.${name} 未在片段源码中声明，运行时忽略` });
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
