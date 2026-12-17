// MCP Server 与 Studio / ThingsBoard 之间的最小 HTTP 客户端。
// 只访问配置中的固定服务根地址；不接受工具参数里的任意 URL。
export class TwinError extends Error {
  constructor(message, { code = 'TOOL_ERROR', status = 0, details = null, hints = [] } = {}) {
    super(message);
    this.name = 'TwinError';
    this.code = code;
    this.status = status;
    this.details = details;
    this.hints = hints;
  }
}

function messageFromPayload(payload) {
  if (!payload) return '';
  if (typeof payload === 'string') return payload;
  if (typeof payload.error === 'string') return payload.error;
  if (payload.error && typeof payload.error.message === 'string') return payload.error.message;
  if (typeof payload.message === 'string') return payload.message;
  if (payload.error && typeof payload.error.code === 'string') return payload.error.code;
  return '';
}

function codeFromPayload(payload) {
  if (!payload) return '';
  if (typeof payload.code === 'string') return payload.code;
  if (payload.error && typeof payload.error.code === 'string') return payload.error.code;
  return '';
}

async function requestJson(baseUrl, pathName, { method = 'GET', body, timeoutMs = 15000, bearer = '' } = {}) {
  if (!pathName.startsWith('/')) throw new Error(`内部路径必须以 / 开头：${pathName}`);
  const url = new URL(pathName, baseUrl);
  if (url.origin !== baseUrl) {
    throw new Error(`拒绝访问配置之外的服务：${url.origin}`);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  let response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
      redirect: 'error',
    });
  } catch (err) {
    const reason = err && err.name === 'AbortError'
      ? `请求超时（${timeoutMs}ms）`
      : (err && err.message ? err.message : String(err));
    throw new TwinError(`无法访问 ${url.origin}：${reason}`, {
      code: 'UPSTREAM_UNREACHABLE',
      hints: ['确认对应服务已启动：npm run viewer / npm run studio / services.ps1 status'],
    });
  } finally {
    clearTimeout(timer);
  }

  const text = await response.text();
  let payload = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    const message = messageFromPayload(payload) || `HTTP ${response.status} ${response.statusText}`;
    const code = codeFromPayload(payload) || (response.status === 404 ? 'NOT_FOUND' : 'UPSTREAM_HTTP_ERROR');
    const hints = [];
    if (response.status === 401) {
      hints.push('Studio 已启用鉴权：确认 data/auth/mcp-service.key 存在（Studio 启动时自动生成）。');
      hints.push('如使用 API 令牌，请在 mcp/config.json 或 DT_MCP_API_TOKEN 中配置 apiToken。');
    } else if (response.status === 403 && code === 'FORBIDDEN') {
      hints.push('当前身份角色不足：写操作需要 editor 及以上角色。');
    }
    throw new TwinError(message, {
      code: response.status === 401 ? 'AUTH_REQUIRED' : code,
      status: response.status,
      details: payload,
      hints,
    });
  }
  if (payload === null) {
    throw new TwinError('上游返回了非 JSON 响应', { code: 'UPSTREAM_BAD_RESPONSE', status: response.status });
  }
  if (payload && payload.ok === false) {
    throw new TwinError(messageFromPayload(payload) || '上游返回失败', {
      code: codeFromPayload(payload) || 'UPSTREAM_ERROR',
      status: response.status,
      details: payload,
    });
  }
  return payload;
}

export class StudioClient {
  constructor(config) {
    this.config = config;
    this.studio = config.studioBaseUrl;
    this.tb = config.tbBaseUrl;
    this.bearer = config.apiToken || '';
    this.identity = null;
  }

  request(pathName, options = {}) {
    return requestJson(this.studio, pathName, {
      timeoutMs: this.config.requestTimeoutMs,
      bearer: this.bearer,
      ...options,
    });
  }

  // 调用 /api/auth/me 解析当前 Bearer 身份（角色/租户），供启动横幅与审计使用。
  async whoami() {
    const data = await this.request('/api/auth/me');
    this.identity = {
      actor: (data.user && (data.user.email || data.user.name)) || 'unknown',
      role: data.user ? data.user.role : null,
      tenantId: data.activeTenantId || null,
      authKind: data.authKind || null,
    };
    return this.identity;
  }

  async listScenes() {
    const data = await this.request('/api/scenes');
    return Array.isArray(data.scenes) ? data.scenes : [];
  }

  async getScene(file) {
    const data = await this.request(`/api/scene?${new URLSearchParams({ file })}`);
    return data;
  }

  async validateScene(scene) {
    return this.request('/api/scene/validate', { method: 'POST', body: { scene } });
  }

  async saveScene(file, scene) {
    return this.request('/api/scene', { method: 'POST', body: { file, scene } });
  }

  async publishScene(file) {
    return this.request('/api/scene/publish', { method: 'POST', body: { file } });
  }

  async listTwins() {
    return this.request('/api/twins');
  }

  async getTwin(kind, id) {
    return this.request(`/api/twin?${new URLSearchParams({ kind, id })}`);
  }

  async saveTwin(kind, data) {
    return this.request('/api/twin', { method: 'POST', body: { kind, data } });
  }

  async listDevices() {
    return this.request('/api/tb/devices');
  }

  async queryTelemetry({ device, deviceId, keys, startTs, endTs, limit }) {
    const params = new URLSearchParams();
    if (device) params.set('device', device);
    if (deviceId) params.set('deviceId', deviceId);
    params.set('keys', keys.join(','));
    if (startTs !== undefined) params.set('startTs', String(startTs));
    if (endTs !== undefined) params.set('endTs', String(endTs));
    if (limit !== undefined) params.set('limit', String(limit));
    return this.request(`/api/tb/telemetry?${params}`);
  }

  // M4 分析层只读查询（GET /api/analysis/<kind>），kind 走白名单，避免拼接任意路径。
  async queryAnalysis(kind, params = {}) {
    if (!['alarms', 'trends', 'events', 'notifications'].includes(kind)) {
      throw new TwinError(`未知分析数据类型：${kind}`, { code: 'INVALID_ARGUMENT' });
    }
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params || {})) {
      if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
    }
    const suffix = qs.toString() ? `?${qs}` : '';
    return this.request(`/api/analysis/${kind}${suffix}`);
  }

  ai(kind, body) {
    return this.request(`/api/ai/${kind}`, {
      method: 'POST',
      body,
      timeoutMs: this.config.aiTimeoutMs,
    });
  }

  async listModels() {
    const data = await this.request('/api/models');
    return Array.isArray(data.models) ? data.models : [];
  }
}

export async function probeUrl(baseUrl, timeoutMs = 3000) {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(new URL('/', baseUrl), {
      method: 'GET',
      signal: controller.signal,
      redirect: 'manual',
    });
    return {
      ok: response.status >= 200 && response.status < 400,
      status: response.status,
      latencyMs: Date.now() - started,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      latencyMs: Date.now() - started,
      error: err && err.name === 'AbortError' ? 'timeout' : (err && err.message ? err.message : String(err)),
    };
  } finally {
    clearTimeout(timer);
  }
}

export function formatToolError(err) {
  const code = err instanceof TwinError ? err.code : 'TOOL_ERROR';
  const lines = [`[${code}] ${err && err.message ? err.message : String(err)}`];
  if (err instanceof TwinError) {
    if (err.status) lines.push(`HTTP 状态：${err.status}`);
    const details = err.details;
    const errors = details && Array.isArray(details.errors) ? details.errors : null;
    if (errors && errors.length) {
      lines.push('详细信息：');
      for (const item of errors.slice(0, 10)) {
        lines.push(`- ${item.path || '/'}：${item.message || JSON.stringify(item)}`);
      }
    } else if (details && typeof details === 'object' && code !== 'UPSTREAM_HTTP_ERROR') {
      const text = JSON.stringify(details);
      if (text.length <= 1200) lines.push(`详细信息：${text}`);
    }
    if (err.hints && err.hints.length) {
      lines.push('建议：');
      for (const hint of err.hints) lines.push(`- ${hint}`);
    }
  }
  return lines.join('\n');
}
