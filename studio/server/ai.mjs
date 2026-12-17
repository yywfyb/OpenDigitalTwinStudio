// P3-AI 服务端：OpenAI 兼容代理、配置存储、结果校验。
// 安全边界：
// - apiKey 只从 data/ai/config.json 或服务端环境变量读取，所有 GET 接口只返回掩码；
// - 不写任何日志中的请求头/密钥；上游请求走服务端，浏览器不接触 Key；
// - 上游 URL 仅允许 http/https，禁止内嵌用户名/密码；AI 结果只作为候选返回，不直接写盘。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import Ajv2020 from 'ajv/dist/2020.js';
import { checkScriptSyntax } from '../../viewer/src/runtime/scriptSandbox.js';
import { applyJsonPatch } from '../../viewer/src/runtime/scenePatch.js';

const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_AI_RESPONSE_BYTES = 6 * 1024 * 1024;
const MAX_INSTRUCTION = 6000;
const MAX_DIAGNOSTICS_TEXT = 200 * 1024;
const UPSTREAM_TIMEOUT_MS = 120000;

const COMPONENT_TYPES = new Set([
  'echarts.line',
  'echarts.bar',
  'echarts.gauge',
  'text',
  'image',
  'progress',
  'metric',
]);

const DEFAULT_CONFIG = {
  schemaVersion: 1,
  enabled: true,
  baseUrl: '',
  apiKey: '',
  model: 'deepseek-chat',
  temperature: 0.2,
  maxTokens: 4096,
};

const NODE_CHILDREN = {
  group: ['children'],
  ground: [],
  grid: [],
  gltf: [],
  'procedural.motor': ['rotor'],
  'procedural.pump': ['impeller'],
  'procedural.tank': [],
  'procedural.pipe': [],
  'procedural.crate': [],
};

class AiError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

function sendJson(res, code, data) {
  if (res.writableEnded) return;
  const body = JSON.stringify(data);
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(body);
}

function readBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new AiError(413, 'PAYLOAD_TOO_LARGE', `请求体超过 ${Math.round(limit / 1024 / 1024)}MB 限制`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.trim()) return resolve({});
      try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new AiError(400, 'BAD_JSON', '请求体必须是 JSON 对象'));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new AiError(400, 'BAD_JSON', '请求体不是合法 JSON'));
      }
    });
    req.on('error', (err) => reject(new AiError(400, 'BAD_REQUEST', err.message)));
  });
}

function maskKey(apiKey) {
  const key = String(apiKey || '');
  if (!key) return '';
  if (key.length <= 4) return '••••';
  return `••••••••${key.slice(-4)}`;
}

function clampNumber(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function normalizeBaseUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new AiError(400, 'BAD_BASE_URL', 'baseURL 不是合法 URL');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new AiError(400, 'BAD_BASE_URL', 'baseURL 只支持 http/https');
  }
  if (url.username || url.password) {
    throw new AiError(400, 'BAD_BASE_URL', 'baseURL 不允许包含用户名/密码');
  }
  return text;
}

function buildEndpoint(baseUrl) {
  const url = new URL(baseUrl);
  let pathname = url.pathname.replace(/\/+$/, '');
  if (!/\/chat\/completions$/i.test(pathname)) pathname = `${pathname}/chat/completions`;
  url.pathname = pathname.replace(/\/{2,}/g, '/');
  url.hash = '';
  return url.toString();
}

function readFileConfig(configPath) {
  let raw;
  try {
    raw = fs.readFileSync(configPath, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') console.warn('[ai] 读取 data/ai/config.json 失败（不会输出文件内容）');
    return { ...DEFAULT_CONFIG };
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not object');
    return {
      schemaVersion: 1,
      enabled: parsed.enabled !== false,
      baseUrl: typeof parsed.baseUrl === 'string' ? parsed.baseUrl : '',
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
      model: typeof parsed.model === 'string' && parsed.model.trim() ? parsed.model.trim() : DEFAULT_CONFIG.model,
      temperature: clampNumber(parsed.temperature, DEFAULT_CONFIG.temperature, 0, 2),
      maxTokens: Math.round(clampNumber(parsed.maxTokens, DEFAULT_CONFIG.maxTokens, 256, 16384)),
    };
  } catch {
    console.warn('[ai] data/ai/config.json 不是合法 JSON，已按未配置处理');
    return { ...DEFAULT_CONFIG };
  }
}

function parseEnvFlag(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return { value: fallback, used: false };
  const normalized = String(raw).trim().toLowerCase();
  return { value: !['0', 'false', 'no', 'off'].includes(normalized), used: true };
}

function effectiveConfig(configPath) {
  const file = readFileConfig(configPath);
  const env = process.env;
  const envOverrides = [];
  let enabled = file.enabled;
  let baseUrl = file.baseUrl;
  let apiKey = file.apiKey;
  let model = file.model;
  let temperature = file.temperature;
  let maxTokens = file.maxTokens;

  const flag = parseEnvFlag('DT_AI_ENABLED', enabled);
  if (flag.used) {
    enabled = flag.value;
    envOverrides.push('enabled');
  }
  for (const [name, apply] of [
    ['DT_AI_BASE_URL', (v) => { baseUrl = v; }],
    ['DT_AI_API_KEY', (v) => { apiKey = v; }],
    ['DT_AI_MODEL', (v) => { model = v; }],
  ]) {
    const raw = env[name];
    if (raw !== undefined) {
      apply(String(raw).trim());
      envOverrides.push(name.replace('DT_AI_', '').toLowerCase());
    }
  }
  if (env.DT_AI_TEMPERATURE !== undefined && env.DT_AI_TEMPERATURE !== '') {
    temperature = clampNumber(env.DT_AI_TEMPERATURE, temperature, 0, 2);
    envOverrides.push('temperature');
  }
  if (env.DT_AI_MAX_TOKENS !== undefined && env.DT_AI_MAX_TOKENS !== '') {
    maxTokens = Math.round(clampNumber(env.DT_AI_MAX_TOKENS, maxTokens, 256, 16384));
    envOverrides.push('maxTokens');
  }

  return { enabled, baseUrl, apiKey, model, temperature, maxTokens, envOverrides };
}

function publicConfig(configPath) {
  const cfg = effectiveConfig(configPath);
  return {
    ok: true,
    config: {
      schemaVersion: 1,
      enabled: cfg.enabled,
      baseUrl: cfg.baseUrl,
      model: cfg.model,
      temperature: cfg.temperature,
      maxTokens: cfg.maxTokens,
      hasKey: !!cfg.apiKey,
      apiKeyMasked: maskKey(cfg.apiKey),
      configured: !!(cfg.enabled && cfg.baseUrl && cfg.model),
      envOverrides: cfg.envOverrides,
      configFile: 'data/ai/config.json',
    },
  };
}

function saveConfig(configPath, body) {
  const current = readFileConfig(configPath);
  const next = { ...current };
  if (typeof body.enabled === 'boolean') next.enabled = body.enabled;
  if (typeof body.baseUrl === 'string') next.baseUrl = normalizeBaseUrl(body.baseUrl);
  if (typeof body.model === 'string') next.model = body.model.trim() || DEFAULT_CONFIG.model;
  if (body.temperature !== undefined) next.temperature = clampNumber(body.temperature, current.temperature, 0, 2);
  if (body.maxTokens !== undefined) {
    next.maxTokens = Math.round(clampNumber(body.maxTokens, current.maxTokens, 256, 16384));
  }
  if (body.clearApiKey === true) {
    next.apiKey = '';
  } else if (typeof body.apiKey === 'string' && body.apiKey.trim()) {
    next.apiKey = body.apiKey.trim();
  }
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, `${JSON.stringify({ ...next, schemaVersion: 1 }, null, 2)}\n`, 'utf8');
  return publicConfig(configPath);
}

function ensureConfigured(configPath) {
  const cfg = effectiveConfig(configPath);
  if (!cfg.enabled) {
    throw new AiError(409, 'AI_DISABLED', 'AI 辅助已停用：请在「AI 设置」中启用，或在 data/ai/config.json 设置 enabled=true');
  }
  if (!cfg.baseUrl) {
    throw new AiError(409, 'AI_NOT_CONFIGURED', '尚未配置 AI 服务：打开 Studio 顶部「AI」→「设置」，填写 baseURL / apiKey / model（也可用环境变量覆盖）。');
  }
  try {
    buildEndpoint(cfg.baseUrl);
  } catch {
    throw new AiError(409, 'AI_BAD_CONFIG', 'AI 服务的 baseURL 无效，请检查「AI 设置」');
  }
  return cfg;
}

function cleanInstruction(value, label = '指令') {
  const text = String(value || '').trim();
  if (!text) throw new AiError(400, 'MISSING_INSTRUCTION', `请填写${label}`);
  if (text.length > MAX_INSTRUCTION) {
    throw new AiError(400, 'INSTRUCTION_TOO_LONG', `${label}过长（>${MAX_INSTRUCTION} 字）`);
  }
  return text;
}

function safeMeta(cfg, result, startedAt) {
  return {
    model: result.model || cfg.model,
    usage: result.usage || null,
    durationMs: Date.now() - startedAt,
  };
}

async function callChat(cfg, messages) {
  const endpoint = buildEndpoint(cfg.baseUrl);
  const body = {
    model: cfg.model,
    messages,
    temperature: cfg.temperature,
    max_tokens: cfg.maxTokens,
    stream: false,
  };
  const headers = { 'Content-Type': 'application/json' };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      redirect: 'error',
    });
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw new AiError(504, 'AI_TIMEOUT', `AI 服务响应超时（>${Math.round(UPSTREAM_TIMEOUT_MS / 1000)}s）`);
    }
    const detail = err?.cause?.code || err?.code || 'network error';
    throw new AiError(502, 'AI_NETWORK', `无法连接 AI 服务（${detail}）。请检查 baseURL 与本机网络/网关。`);
  }

  let text;
  try {
    text = await response.text();
  } catch {
    throw new AiError(502, 'AI_BAD_RESPONSE', '读取 AI 服务响应失败');
  }
  if (Buffer.byteLength(text, 'utf8') > MAX_AI_RESPONSE_BYTES) {
    throw new AiError(502, 'AI_RESPONSE_TOO_LARGE', 'AI 服务响应过大（>6MB）');
  }
  if (!response.ok) {
    // 不回显上游响应体，避免其中意外包含请求头/密钥回显。
    const hint = response.status === 401 || response.status === 403
      ? '鉴权失败，请检查 API Key'
      : response.status === 404
        ? '接口不存在，请检查 baseURL 是否包含正确的 /v1 前缀'
        : '请检查服务地址、模型名与配额';
    throw new AiError(502, 'AI_UPSTREAM_HTTP', `AI 服务返回 HTTP ${response.status}：${hint}`);
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new AiError(502, 'AI_BAD_RESPONSE', 'AI 服务返回的不是 JSON（可能不是 OpenAI 兼容接口）');
  }
  const content = data?.choices?.[0]?.message?.content;
  const normalized = Array.isArray(content)
    ? content.map((part) => (typeof part === 'string' ? part : part?.text || '')).join('')
    : typeof content === 'string'
      ? content
      : '';
  if (!normalized.trim()) {
    throw new AiError(502, 'AI_EMPTY_RESPONSE', 'AI 服务未返回 choices[0].message.content');
  }
  return { content: normalized.trim(), model: data.model, usage: data.usage };
}

function parseJsonContent(raw) {
  let text = String(raw || '').trim();
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) text = fence[1].trim();
  if (!text.startsWith('{')) {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) text = text.slice(start, end + 1);
  }
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not object');
    return parsed;
  } catch {
    throw new AiError(502, 'AI_BAD_JSON', 'AI 返回内容不是合法 JSON 对象，请重试或调整指令');
  }
}

function parseCodeContent(raw) {
  let text = String(raw || '').trim();
  const fence = text.match(/```(?:javascript|js)?\s*([\s\S]*?)```/i);
  if (fence) return fence[1].trim();
  return text;
}

function nodeChildren(node) {
  const out = [];
  if (Array.isArray(node.children)) out.push(...node.children);
  for (const field of NODE_CHILDREN[node.kind] || []) {
    if (Array.isArray(node[field])) out.push(...node[field]);
    else if (node[field] && typeof node[field] === 'object') out.push(node[field]);
  }
  return out;
}

function collectNodes(nodes) {
  const map = new Map();
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.id) map.set(node.id, node);
    for (const child of nodeChildren(node)) visit(child);
  };
  (Array.isArray(nodes) ? nodes : []).forEach(visit);
  return map;
}

function collectEntities(scene) {
  const set = new Set();
  for (const binding of Array.isArray(scene.bindings) ? scene.bindings : []) {
    if (binding?.source?.entity) set.add(binding.source.entity);
    if (binding?.source?.twin) set.add(`twin://${binding.source.twin}`);
  }
  if (Array.isArray(scene.ui?.components)) {
    for (const comp of scene.ui.components) {
      const list = Array.isArray(comp?.bindings) ? comp.bindings : [];
      for (const binding of list) {
        if (binding?.entity && binding.entity !== '$selection') set.add(binding.entity);
      }
    }
  }
  for (const [entity, values] of Object.entries(scene.mockTelemetry || {})) {
    set.add(entity);
    void values;
  }
  return set;
}

function pushIssue(list, pathText, message) {
  const key = `${pathText}|${message}`;
  if (list.some((item) => item._key === key)) return;
  if (list.length >= 60) return;
  list.push({ _key: key, path: pathText || '/', message });
}

function stripKeys(list) {
  return list.map(({ path: p, message }) => ({ path: p, message }));
}

function validateSceneCandidate(scene, validateScene) {
  const errors = [];
  const warnings = [];
  let schemaOk = false;
  if (!scene || typeof scene !== 'object' || Array.isArray(scene)) {
    pushIssue(errors, '/', '场景必须是一个 JSON 对象');
  } else {
    schemaOk = validateScene(scene);
    if (!schemaOk) {
      for (const err of validateScene.errors || []) {
        pushIssue(errors, err.instancePath || '/', `${err.message || 'schema 校验失败'}（${err.keyword || 'schema'}）`);
      }
    }
  }
  if (scene && typeof scene === 'object' && !Array.isArray(scene)) {
    const nodes = collectNodes(scene.nodes);
    const seenNodeIds = new Set();
    const visitNodes = (list, basePath) => {
      (Array.isArray(list) ? list : []).forEach((node, index) => {
        if (!node || typeof node !== 'object') return;
        const p = `${basePath}/${index}`;
        if (node.id) {
          if (seenNodeIds.has(node.id)) pushIssue(errors, p, `节点 id 重复：${node.id}`);
          seenNodeIds.add(node.id);
        }
        if (node.parent && !nodes.has(node.parent)) {
          pushIssue(warnings, p, `父节点不存在：${node.parent}`);
        }
        // 与 Runtime/Studio 构建器保持兼容：以下参数结构会导致 3D 构建抛错，必须在应用前拦截。
        if (node.params !== undefined && (!node.params || typeof node.params !== 'object' || Array.isArray(node.params))) {
          pushIssue(errors, `${p}/params`, 'params 必须是对象');
        }
        if (['procedural.motor', 'procedural.pump', 'procedural.tank'].includes(node.kind)
          && node.params?.platform !== undefined) {
          const platform = node.params.platform;
          const validPlatform = Array.isArray(platform)
            && platform.length === 2
            && platform.every((v) => typeof v === 'number' && Number.isFinite(v) && v > 0);
          if (!validPlatform) {
            pushIssue(errors, `${p}/params/platform`, 'platform 必须是 [width,depth] 正数数组（不能是对象）');
          }
        }
        if (node.kind === 'procedural.pipe' && node.params?.points !== undefined) {
          const points = node.params.points;
          const validPoints = Array.isArray(points)
            && points.length >= 2
            && points.every((pt) => Array.isArray(pt)
              && pt.length >= 3
              && pt.slice(0, 3).every((v) => typeof v === 'number' && Number.isFinite(v)));
          if (!validPoints) {
            pushIssue(errors, `${p}/params/points`, 'points 必须是至少 2 个 [x,y,z] 数字数组');
          }
        }
        for (const field of NODE_CHILDREN[node.kind] || []) {
          if (Array.isArray(node[field])) visitNodes(node[field], `${p}/${field}`);
          else if (node[field] && typeof node[field] === 'object') visitNodes([node[field]], p);
        }
      });
    };
    visitNodes(scene.nodes, '/nodes');

    for (const [index, binding] of (Array.isArray(scene.bindings) ? scene.bindings : []).entries()) {
      const p = `/bindings/${index}`;
      if (binding?.target?.node && !nodes.has(binding.target.node)) {
        pushIssue(warnings, `${p}/target`, `绑定目标节点不存在：${binding.target.node}`);
      }
    }

    const entities = collectEntities(scene);
    for (const [index, event] of (Array.isArray(scene.events) ? scene.events : []).entries()) {
      for (const [actionIndex, action] of (Array.isArray(event?.actions) ? event.actions : []).entries()) {
        const p = `/events/${index}/actions/${actionIndex}`;
        const linkTarget = action?.node !== undefined ? action.node : action?.entity;
        if (['selectNode', 'highlightNode', 'flyTo'].includes(action?.type)
          && typeof linkTarget === 'string'
          && linkTarget
          && !linkTarget.startsWith('$')
          && !nodes.has(linkTarget)
          && !entities.has(linkTarget)) {
          pushIssue(warnings, p, `联动目标不存在：${linkTarget}`);
        }
        if (action?.type === 'script' && !action.script && !action.scriptId) {
          pushIssue(errors, p, 'script 动作缺少 script/scriptId');
        }
      }
    }

    if (scene.scripts && typeof scene.scripts === 'object' && !Array.isArray(scene.scripts)) {
      for (const [id, entry] of Object.entries(scene.scripts)) {
        const source = typeof entry === 'string' ? entry : entry?.code;
        if (typeof source !== 'string') continue;
        const problem = checkScriptSyntax(source);
        if (problem) pushIssue(errors, `/scripts/${id}`, problem);
      }
    }

    const componentIds = new Set();
    const components = Array.isArray(scene.ui?.components) ? scene.ui.components : [];
    if (components.length > 40) pushIssue(warnings, '/ui/components', `组件数量 ${components.length} 较多（建议 ≤40）`);
    for (const [index, comp] of components.entries()) {
      const p = `/ui/components/${index}`;
      if (!comp || typeof comp !== 'object') continue;
      if (!comp.id) pushIssue(errors, p, '组件缺少 id');
      else if (componentIds.has(comp.id)) pushIssue(errors, p, `组件 id 重复：${comp.id}`);
      else componentIds.add(comp.id);
      if (comp.type && !COMPONENT_TYPES.has(comp.type)) {
        pushIssue(errors, `${p}/type`, `不支持的组件类型：${comp.type}`);
      }
      for (const field of ['x', 'y', 'w', 'h']) {
        if (!Number.isFinite(Number(comp[field]))) pushIssue(errors, `${p}/${field}`, `${field} 必须是数字`);
      }
      if (Number(comp.w) <= 0 || Number(comp.h) <= 0) pushIssue(errors, p, '组件宽高必须大于 0');
      const compBindings = Array.isArray(comp.bindings) ? comp.bindings : [];
      for (const [bindingIndex, binding] of compBindings.entries()) {
        if (!binding?.entity || binding.entity === '$selection') continue;
        if (entities.size && !entities.has(binding.entity)) {
          pushIssue(warnings, `${p}/bindings/${bindingIndex}`, `组件绑定的实体未在场景中出现：${binding.entity}`);
        }
      }
      const compEvents = Array.isArray(comp.events) ? comp.events : [];
      const seenEventIds = new Set();
      for (const [eventIndex, cevt] of compEvents.entries()) {
        const ep = `${p}/events/${eventIndex}`;
        if (!cevt?.id) pushIssue(errors, ep, '组件事件缺少 id');
        else if (seenEventIds.has(cevt.id)) pushIssue(errors, ep, `组件事件 id 重复：${cevt.id}`);
        else seenEventIds.add(cevt.id);
        const triggerType = cevt?.trigger?.type;
        if (triggerType !== undefined && !['click', 'hover'].includes(triggerType)) {
          pushIssue(errors, `${ep}/trigger/type`, `组件事件触发方式不支持：${triggerType}`);
        }
        const actions = Array.isArray(cevt?.actions) ? cevt.actions : [];
        for (const [actionIndex, action] of actions.entries()) {
          const ap = `${ep}/actions/${actionIndex}`;
          const target = action?.node !== undefined ? action.node : action?.entity;
          if (['selectNode', 'highlightNode', 'flyTo'].includes(action?.type)
            && typeof target === 'string'
            && target
            && !target.startsWith('$')
            && !nodes.has(target)
            && !entities.has(target)) {
            pushIssue(warnings, ap, `联动目标不存在：${target}`);
          }
          if (action?.type === 'script' && !action.script && !action.scriptId) {
            pushIssue(errors, ap, 'script 动作缺少 script/scriptId');
          }
          if (action?.type === 'script' && action.script) {
            const problem = checkScriptSyntax(action.script);
            if (problem) pushIssue(errors, ap, problem);
          }
        }
      }
    }

    for (const [key, overlay] of Object.entries(scene.overlays || {})) {
      if (overlay?.anchor && !nodes.has(overlay.anchor)) {
        pushIssue(warnings, `/overlays/${key}`, `overlay 锚点节点不存在：${overlay.anchor}`);
      }
    }
    for (const [key, annotation] of Object.entries(scene.annotations || {})) {
      if (annotation?.anchor && !nodes.has(annotation.anchor)) {
        pushIssue(warnings, `/annotations/${key}`, `标注锚点节点不存在：${annotation.anchor}`);
      }
    }
  }
  return {
    valid: errors.length === 0,
    schemaOk,
    errors: stripKeys(errors),
    warnings: stripKeys(warnings),
  };
}

const SCHEMA_SUMMARY = `场景 schema 摘要（scene v1.5）：
- 顶层必填 version,id,bindings；version 可为 1 / 1.1 / 1.2 / 1.3 / 1.4 / 1.5。nodes、bindings、events、scripts、ui 等均不能出现 schema 之外的未知顶层字段。
- node：{id,name,kind,gltf,parent,entityRef,visible,transform, material, params, metadata}。kind 仅限 group, ground, grid, gltf, procedural.motor, procedural.pump, procedural.tank, procedural.pipe, procedural.crate。
- transform：position / rotation / scaling 均为 [x,y,z] 数字数组（rotation 单位弧度）。pipe 的 params.points 至少 2 个 [x,y,z] 世界坐标点；motor/pump/tank 的平台尺寸必须写 params.platform:[width,depth] 数字数组（不能是对象）。tank 的 radius/height 不被 Runtime 使用，可省略。
- binding：{id?,name?,enabled?,rule:{type:spin|heat|blink|level|property|color,...}, source:{entity,key} 或 {twin,attr}, target:{node,path}}。
- event：{id,name,enabled,trigger:{type:click|telemetry,...}, actions:[...]}；action 类型 select / clearSelection / toast / highlight / jump / script / selectNode / highlightNode / flyTo。selectNode/highlightNode/flyTo 用 node 指定目标，支持 $selection（当前选中）与 $binding（组件/图表元素的绑定实体）。
- ui.canvas：{width,height,mode:'overlay'|'screen',background,backgroundAlpha,fit}。
- ui.components[]：{id,type,x,y,w,h,zIndex,visible,locked,rotation,config,style,bindings,events}；type 仅限 echarts.line, echarts.bar, echarts.gauge, text, image, progress, metric。
- v1.5 组件绑定 bindings[].entity 可写 "$selection"（跟随 Runtime 当前选中设备取数，用于详情卡/图表联动）。
- v1.5 组件事件 events[]：{id,enabled,trigger:{type:'click'|'hover'},actions:[...]}；动作与场景事件同一套（selectNode/highlightNode/flyTo/toast/script 等）。图表点击的 $binding 会解析到被点击序列（seriesIndex）对应的 bindings[index] 实体。`;

function sceneSystemPrompt() {
  return `你是OpenDigitalTwinStudio 数字孪生平台的场景编辑器助手。根据用户指令修改现有 scene JSON。
[DT-AI-CAPABILITY: scene]
${SCHEMA_SUMMARY}
输出要求（必须严格遵守）：
1. 只输出一个 JSON 对象，禁止 Markdown 代码块、注释、解释文字。
2. 优先输出最小 RFC6902 patch：
   {"type":"scene","summary":"一句话中文摘要","patch":[{"op":"add","path":"/nodes/-","value":{...}}]}
   若修改范围过大，也可输出 {"type":"scene","summary":"...","scene":{完整场景对象}}。
3. patch 只改与指令相关的内容；保留 id、既有节点与绑定；add 新节点时 id 唯一、kind 合法、transform 完整。
4. 不输出 API Key、密钥或与本任务无关的字段。若指令无法安全完成，仍返回 JSON：{"type":"scene","summary":"无法完成的原因","patch":[]}。`;
}

function sceneUserPrompt(instruction, scene) {
  return `用户指令：\n${instruction}\n\n当前 scene.json：\n${JSON.stringify(scene)}`;
}

const SCREEN_SYSTEM = `你是OpenDigitalTwinStudio 数字孪生平台的工业大屏设计助手，只输出 JSON。
[DT-AI-CAPABILITY: screen]
输出契约：
{"type":"ui","summary":"中文摘要","ui":{"canvas":{"width":1920,"height":1080,"mode":"screen","background":"#05080f","backgroundAlpha":1,"fit":"contain"},"components":[...]}}

约束：
- 画布固定 1920×1080，mode=screen；组件使用绝对像素坐标。
- 组件 type 只能是：echarts.line, echarts.bar, echarts.gauge, text, image, progress, metric。
- 每个组件必填 id（唯一、ASCII）、type、x、y、w、h；可带 zIndex、config、style、bindings。
- 科技风深色背景；布局要避免重叠；标题/指标/趋势/仪表组合合理。
- echarts.* 的 config 可直接给 ECharts option（title、xAxis、yAxis、series 等）；text 的 config 可给 text；metric 可给 label/unit/precision；progress 可给 max/unit。
- bindings 可给 {entity,key,label,unit,color,precision}，entity 必须来自用户提供的实体列表。
- 只输出 JSON，不要 Markdown、注释或密钥。`;

function screenUserPrompt(instruction, scene) {
  const entities = [...collectEntities(scene)];
  return `用户大屏需求：\n${instruction}\n\n可用遥测实体：${entities.length ? entities.join(', ') : '（暂无，可留空 bindings 或使用演示实体）'}\n当前画布：${JSON.stringify(scene.ui?.canvas || {})}\n场景节点：${JSON.stringify((Array.isArray(scene.nodes) ? scene.nodes : []).map((n) => ({ id: n.id, kind: n.kind, name: n.name })))}`;
}

const SCRIPT_SYSTEM = `你是OpenDigitalTwinStudio 数字孪生平台的事件脚本助手。生成在受限 Web Worker 沙箱中执行的 JavaScript。
[DT-AI-CAPABILITY: script]
可用 ctx API 白名单（禁止假设其他 API）：
- ctx.event：{type:'click'|'telemetry'|'manual', entity, key, value, node, ts, component?, componentTrigger?, bindingIndex?}（只读；2D 组件事件触发时带 component/componentTrigger）
- ctx.selection / ctx.getSelection()：选中总线快照 {nodeId,entity,dataEntity,twinId} 或 null（只读）
- ctx.setSelection(target)：切换选中（节点 id / 实体名 / twin:<id>），经受控动作执行
- ctx.snapshot()：全部实体最新遥测只读快照 Record<string,Record<string,any>>
- ctx.get(entity, key)：读取单点值
- ctx.getNodes()：节点信息数组 [{id,kind,entityRef,visible}]
- ctx.log(...args)：运行日志
- ctx.select(target)、ctx.clearSelection()
- ctx.highlight(target,{color,ttlMs})
- ctx.toast(message,level,ttlMs)，level=info|warning|error
- ctx.setNodeProperty(target,path,value)，path 白名单：visible / position.x|y|z / rotation.x|y|z / scaling.x|y|z / material.alpha|baseColor|emissiveColor
禁止 DOM、window、document、fetch、XMLHttpRequest、eval、Function、import/require、setTimeout/setInterval。
要求：
1. 只输出可执行 JavaScript 代码，不要 Markdown 代码块、不要解释、不要密钥。
2. 代码必须语法完整；优先短小、幂等、无副作用扩散；建议使用 ctx.log 输出关键信息。
3. 需要判断空值时使用可选链或显式判断。`;

function scriptUserPrompt(body) {
  const context = body.context && typeof body.context === 'object' ? body.context : {};
  const summary = {
    trigger: context.trigger || null,
    eventId: context.eventId || null,
    actionIndex: context.actionIndex ?? null,
    sceneId: body.scene?.id || null,
    entities: [...collectEntities(body.scene || {})],
  };
  return `脚本需求：\n${cleanInstruction(body.instruction, '脚本需求')}\n\n事件上下文：${JSON.stringify(summary)}\n当前脚本（可能为空）：\n${String(body.currentCode || '').slice(0, 20000)}\n选中片段（可能为空）：\n${String(body.selection || '').slice(0, 4000)}`;
}

const DIAGNOSE_SYSTEM = `你是OpenDigitalTwinStudio 数字孪生平台 Studio 的运行诊断助手。根据提供的控制台错误、场景校验问题、事件与脚本日志，给出解释和修复建议。
[DT-AI-CAPABILITY: diagnose]
只输出 JSON：
{"type":"diagnosis","summary":"总体结论","severity":"info|warning|error","causes":["原因1"],"suggestions":["可执行的修复建议1"],"refs":["相关节点/组件/脚本 id"]}
要求：只基于给定信息推断；不确定时明确说明“可能”；建议要具体到节点/字段/脚本；不要输出密钥；最多 6 条原因、8 条建议。`;

function diagnoseUserPrompt(body) {
  const diagnostics = body.diagnostics && typeof body.diagnostics === 'object' ? body.diagnostics : {};
  let text = JSON.stringify(diagnostics);
  if (text.length > MAX_DIAGNOSTICS_TEXT) text = text.slice(0, MAX_DIAGNOSTICS_TEXT);
  const scene = body.scene && typeof body.scene === 'object' ? body.scene : {};
  const sceneSummary = {
    id: scene.id,
    version: scene.version,
    nodes: (Array.isArray(scene.nodes) ? scene.nodes : []).slice(0, 80).map((n) => ({ id: n.id, kind: n.kind, entityRef: n.entityRef })),
    components: (Array.isArray(scene.ui?.components) ? scene.ui.components : []).slice(0, 40).map((c) => ({ id: c.id, type: c.type, bindings: c.bindings })),
    scripts: Object.keys(scene.scripts || {}),
  };
  return `场景摘要：${JSON.stringify(sceneSummary)}\n\n诊断素材（JSON）：\n${text}\n\n用户补充说明：${String(body.note || '').slice(0, 1500)}`;
}

function normalizeScreen(raw, currentScene, validateScene) {
  const ui = raw.ui && typeof raw.ui === 'object' ? raw.ui : raw;
  if (!ui || !Array.isArray(ui.components)) {
    throw new AiError(502, 'AI_BAD_SCREEN', 'AI 返回的大屏结果缺少 ui.components 数组');
  }
  const warnings = [];
  const seen = new Set();
  const components = ui.components.slice(0, 40).map((comp, index) => {
    if (!comp || typeof comp !== 'object') {
      throw new AiError(502, 'AI_BAD_SCREEN', `ui.components[${index}] 不是对象`);
    }
    const type = String(comp.type || '');
    if (!COMPONENT_TYPES.has(type)) {
      throw new AiError(502, 'AI_BAD_SCREEN', `组件类型不受支持：${type || '(空)'}`);
    }
    let id = String(comp.id || `ai-${type.replace(/\W+/g, '-')}-${index + 1}`).replace(/[^\w.-]/g, '-');
    if (!id) id = `ai-component-${index + 1}`;
    if (seen.has(id)) {
      const next = `${id}-${index + 1}`;
      warnings.push(`组件 id 重复，已重命名为 ${next}`);
      id = next;
    }
    seen.add(id);
    const out = {
      ...comp,
      id,
      type,
      x: Math.round(clampNumber(comp.x, 40, -10000, 10000)),
      y: Math.round(clampNumber(comp.y, 40, -10000, 10000)),
      w: Math.max(40, Math.round(clampNumber(comp.w, 320, 40, 1900))),
      h: Math.max(40, Math.round(clampNumber(comp.h, 200, 40, 1060))),
      zIndex: Math.round(clampNumber(comp.zIndex, index + 1, 0, 999)),
    };
    for (const field of ['visible', 'locked', 'rotation', 'config', 'style', 'bindings']) {
      if (comp[field] !== undefined) out[field] = comp[field];
    }
    return out;
  });

  const rawCanvas = ui.canvas && typeof ui.canvas === 'object' ? ui.canvas : {};
  const canvas = {
    width: 1920,
    height: 1080,
    mode: 'screen',
    background: /^#[0-9a-f]{3,8}$/i.test(String(rawCanvas.background || '')) ? rawCanvas.background : '#05080f',
    backgroundAlpha: 1,
    fit: rawCanvas.fit === 'cover' ? 'cover' : 'contain',
  };
  if (Number(rawCanvas.width) !== 1920 || Number(rawCanvas.height) !== 1080) {
    warnings.push('AI 返回的画布尺寸不是 1920×1080，已强制归一化');
  }
  const candidate = JSON.parse(JSON.stringify(currentScene));
  candidate.ui = { ...(candidate.ui || {}), canvas, components };
  const validation = validateSceneCandidate(candidate, validateScene);
  return {
    summary: String(raw.summary || '已生成 2D 大屏布局'),
    ui: { canvas, components },
    candidate,
    validation: {
      ...validation,
      warnings: [...validation.warnings, ...warnings.map((message) => ({ path: '/ui', message }))],
    },
  };
}

function normalizeDiagnosis(raw) {
  const toList = (value) => {
    if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean).slice(0, 8);
    if (typeof value === 'string' && value.trim()) return [value.trim()];
    return [];
  };
  const severity = ['info', 'warning', 'error'].includes(raw.severity) ? raw.severity : 'warning';
  const causes = toList(raw.causes).slice(0, 6);
  const suggestions = toList(raw.suggestions);
  if (!raw.summary && !causes.length && !suggestions.length) {
    throw new AiError(502, 'AI_BAD_DIAGNOSIS', 'AI 诊断结果为空');
  }
  return {
    summary: String(raw.summary || '诊断完成').slice(0, 3000),
    severity,
    causes,
    suggestions,
    refs: toList(raw.refs).slice(0, 10),
  };
}

async function generateScene(body, deps) {
  const scene = body.scene;
  if (!scene || typeof scene !== 'object' || Array.isArray(scene)) {
    throw new AiError(400, 'MISSING_SCENE', '缺少当前场景 JSON');
  }
  const instruction = cleanInstruction(body.instruction, '场景修改指令');
  const cfg = ensureConfigured(deps.configPath);
  const startedAt = Date.now();
  const result = await callChat(cfg, [
    { role: 'system', content: sceneSystemPrompt() },
    { role: 'user', content: sceneUserPrompt(instruction, scene) },
  ]);
  const raw = parseJsonContent(result.content);
  if (raw.type !== 'scene') throw new AiError(502, 'AI_BAD_SCENE', 'AI 返回 type 不是 scene');
  let candidate;
  let patch = null;
  if (Array.isArray(raw.patch)) {
    candidate = applyJsonPatch(scene, raw.patch);
    patch = raw.patch;
  } else if (raw.scene && typeof raw.scene === 'object' && !Array.isArray(raw.scene)) {
    candidate = raw.scene;
  } else {
    throw new AiError(502, 'AI_BAD_SCENE', 'AI 返回既没有 patch 也没有 scene');
  }
  const validation = validateSceneCandidate(candidate, deps.validateScene);
  return {
    ok: true,
    type: 'scene',
    summary: String(raw.summary || 'AI 场景修改建议'),
    patch,
    candidate,
    validation,
    meta: safeMeta(cfg, result, startedAt),
  };
}

async function generateScreen(body, deps) {
  const scene = body.scene;
  if (!scene || typeof scene !== 'object' || Array.isArray(scene)) {
    throw new AiError(400, 'MISSING_SCENE', '缺少当前场景 JSON');
  }
  const instruction = cleanInstruction(body.instruction, '大屏生成需求');
  const cfg = ensureConfigured(deps.configPath);
  const startedAt = Date.now();
  const result = await callChat(cfg, [
    { role: 'system', content: SCREEN_SYSTEM },
    { role: 'user', content: screenUserPrompt(instruction, scene) },
  ]);
  const raw = parseJsonContent(result.content);
  if (raw.type !== 'ui' && raw.type !== 'screen') {
    throw new AiError(502, 'AI_BAD_SCREEN', 'AI 返回 type 不是 ui/screen');
  }
  const normalized = normalizeScreen(raw, scene, deps.validateScene);
  return {
    ok: true,
    type: 'screen',
    summary: normalized.summary,
    ui: normalized.ui,
    candidate: normalized.candidate,
    validation: normalized.validation,
    meta: safeMeta(cfg, result, startedAt),
  };
}

async function generateScript(body, deps) {
  const instruction = cleanInstruction(body.instruction, '脚本需求');
  const scene = body.scene && typeof body.scene === 'object' && !Array.isArray(body.scene) ? body.scene : {};
  const cfg = ensureConfigured(deps.configPath);
  const startedAt = Date.now();
  const result = await callChat(cfg, [
    { role: 'system', content: SCRIPT_SYSTEM },
    { role: 'user', content: scriptUserPrompt({ ...body, instruction, scene }) },
  ]);
  const code = parseCodeContent(result.content);
  if (!code) throw new AiError(502, 'AI_BAD_SCRIPT', 'AI 未返回脚本代码');
  const problem = checkScriptSyntax(code);
  const validation = {
    valid: !problem,
    errors: problem ? [{ path: '/code', message: problem }] : [],
    warnings: [],
  };
  return {
    ok: true,
    type: 'script',
    summary: typeof body.rawSummary === 'string' ? body.rawSummary : 'AI 生成脚本',
    code,
    validation,
    meta: safeMeta(cfg, result, startedAt),
  };
}

async function diagnose(body, deps) {
  const diagnostics = body.diagnostics;
  if (!diagnostics || typeof diagnostics !== 'object' || Array.isArray(diagnostics)) {
    throw new AiError(400, 'MISSING_DIAGNOSTICS', '缺少诊断素材');
  }
  const cfg = ensureConfigured(deps.configPath);
  const startedAt = Date.now();
  const result = await callChat(cfg, [
    { role: 'system', content: DIAGNOSE_SYSTEM },
    { role: 'user', content: diagnoseUserPrompt(body) },
  ]);
  const raw = parseJsonContent(result.content);
  if (raw.type !== 'diagnosis') throw new AiError(502, 'AI_BAD_DIAGNOSIS', 'AI 返回 type 不是 diagnosis');
  return {
    ok: true,
    type: 'diagnosis',
    ...normalizeDiagnosis(raw),
    meta: safeMeta(cfg, result, startedAt),
  };
}

export function createAiApi({ projectDir }) {
  const configPath = path.resolve(projectDir, 'data/ai/config.json');
  const schemaPath = path.resolve(projectDir, 'viewer/public/schemas/scene.schema.json');
  const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  const validateScene = ajv.compile(schema);
  const deps = { configPath, validateScene };
  const capabilities = { scene: generateScene, screen: generateScreen, script: generateScript, diagnose };

  return {
    async handle(req, res, url) {
      if (!url.pathname.startsWith('/api/ai/')) return false;
      const method = (req.method || 'GET').toUpperCase();
      const route = url.pathname.slice('/api/ai/'.length).replace(/\/+$/, '');
      try {
        if (route === 'config') {
          if (method === 'GET') {
            sendJson(res, 200, publicConfig(configPath));
            return true;
          }
          if (method === 'POST') {
            const body = await readBody(req, 256 * 1024);
            sendJson(res, 200, saveConfig(configPath, body));
            return true;
          }
          sendJson(res, 405, { ok: false, error: '只支持 GET/POST' });
          return true;
        }
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'AI 生成接口只支持 POST' });
          return true;
        }
        const handler = capabilities[route];
        if (!handler) {
          sendJson(res, 404, { ok: false, error: '未知 AI 接口' });
          return true;
        }
        const body = await readBody(req);
        const result = await handler(body, deps);
        sendJson(res, 200, result);
        return true;
      } catch (err) {
        const status = err instanceof AiError ? err.statusCode : 500;
        const code = err instanceof AiError ? err.code : 'AI_SERVER_ERROR';
        const message = err instanceof AiError ? err.message : 'AI 服务内部错误（详情见 Studio 服务端控制台）';
        if (!(err instanceof AiError)) {
          // 只输出请求 id 与错误类型，避免请求体/密钥进入日志。
          console.warn(`[ai] 内部错误 ${crypto.randomUUID().slice(0, 8)}：${err?.name || 'Error'}`);
        }
        sendJson(res, status, { ok: false, code, error: message });
        return true;
      }
    },
  };
}

export const AI_CONFIG_FIELDS = ['baseUrl', 'apiKey', 'model', 'temperature', 'maxTokens', 'enabled'];
