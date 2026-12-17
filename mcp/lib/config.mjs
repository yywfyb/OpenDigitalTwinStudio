// MCP Server 配置：mcp/config.json + DT_MCP_* 环境变量覆盖。
// 安全前置：配置文件、审计日志、允许根目录都必须落在项目目录内。
import fs from 'node:fs';
import path from 'node:path';

const DEFAULTS = {
  studioBaseUrl: 'http://127.0.0.1:5190',
  tbBaseUrl: 'http://localhost:8080',
  viewerBaseUrl: 'http://127.0.0.1:5180',
  token: '',
  apiToken: '',
  requestTimeoutMs: 15000,
  aiTimeoutMs: 130000,
  auditLog: 'data/mcp/audit.log',
  allowedRoots: [],
};

// Studio 启动时自动生成的 MCP 服务密钥（Bearer），默认 default 租户 editor 角色。
const SERVICE_KEY_REL = 'data/auth/mcp-service.key';
const SERVICE_KEY_RE = /^mcp_[a-f0-9]{48}$/;

export function isPathInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function normalizeOrigin(value, name) {
  let url;
  try {
    url = new URL(String(value));
  } catch {
    throw new Error(`${name} 不是合法 URL：${value}`);
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error(`${name} 只支持 http/https：${value}`);
  }
  if (url.username || url.password) {
    throw new Error(`${name} 不允许包含用户名/密码：${value}`);
  }
  if ((url.pathname && url.pathname !== '/') || url.search || url.hash) {
    throw new Error(`${name} 只允许服务根地址（不要携带路径/查询/锚点）：${value}`);
  }
  return url.origin;
}

function toInt(value, name, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${name} 必须是 ${min}..${max} 的整数`);
  }
  return n;
}

function readConfigFile(configFile, projectRoot) {
  if (!isPathInside(projectRoot, configFile)) {
    throw new Error(`配置文件必须位于项目目录内：${configFile}`);
  }
  if (!fs.existsSync(configFile)) {
    return { data: {}, source: 'defaults' };
  }
  const text = fs.readFileSync(configFile, 'utf8');
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new Error(`配置文件 JSON 解析失败：${configFile}（${err.message}）`);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(`配置文件必须是 JSON 对象：${configFile}`);
  }
  return { data, source: configFile };
}

export async function loadConfig(baseDir) {
  const projectRoot = path.resolve(baseDir, '..');
  const configFile = path.resolve(
    projectRoot,
    process.env.DT_MCP_CONFIG || path.join('mcp', 'config.json'),
  );
  const { data, source } = readConfigFile(configFile, projectRoot);
  const raw = { ...DEFAULTS, ...data };

  if (process.env.DT_MCP_STUDIO_BASE_URL) raw.studioBaseUrl = process.env.DT_MCP_STUDIO_BASE_URL;
  if (process.env.DT_MCP_TB_BASE_URL) raw.tbBaseUrl = process.env.DT_MCP_TB_BASE_URL;
  if (process.env.DT_MCP_VIEWER_BASE_URL) raw.viewerBaseUrl = process.env.DT_MCP_VIEWER_BASE_URL;
  if (process.env.DT_MCP_TOKEN !== undefined) raw.token = process.env.DT_MCP_TOKEN;
  if (process.env.DT_MCP_API_TOKEN !== undefined) raw.apiToken = process.env.DT_MCP_API_TOKEN;
  if (process.env.DT_MCP_REQUEST_TIMEOUT_MS) raw.requestTimeoutMs = process.env.DT_MCP_REQUEST_TIMEOUT_MS;
  if (process.env.DT_MCP_AI_TIMEOUT_MS) raw.aiTimeoutMs = process.env.DT_MCP_AI_TIMEOUT_MS;
  if (process.env.DT_MCP_AUDIT_LOG) raw.auditLog = process.env.DT_MCP_AUDIT_LOG;
  if (process.env.DT_MCP_ALLOWED_ROOTS) {
    raw.allowedRoots = process.env.DT_MCP_ALLOWED_ROOTS
      .split(path.delimiter)
      .flatMap((part) => part.split(','))
      .map((part) => part.trim())
      .filter(Boolean);
  }

  const configuredRoots = Array.isArray(raw.allowedRoots) && raw.allowedRoots.length > 0
    ? raw.allowedRoots
    : [projectRoot];
  const allowedRoots = [];
  for (const root of configuredRoots) {
    const abs = path.resolve(projectRoot, String(root));
    if (!isPathInside(projectRoot, abs)) {
      throw new Error(`allowedRoots 只允许项目目录内的路径：${root}`);
    }
    if (!allowedRoots.includes(abs)) allowedRoots.push(abs);
  }
  if (!allowedRoots.some((root) => isPathInside(root, projectRoot))) {
    throw new Error('allowedRoots 必须包含项目根目录');
  }

  const auditPath = path.resolve(projectRoot, String(raw.auditLog || DEFAULTS.auditLog));
  if (!allowedRoots.some((root) => isPathInside(root, auditPath))) {
    throw new Error(`auditLog 必须位于 allowedRoots 内：${auditPath}`);
  }

  const token = String(raw.token ?? '').trim();
  if (token && token.length < 8) {
    throw new Error('token 至少 8 位；建议使用 32 位以上随机字符串。留空表示只读模式。');
  }

  // Studio Bearer 身份：DT_MCP_API_TOKEN > mcp/config.json apiToken > data/auth/mcp-service.key
  let apiToken = String(raw.apiToken ?? '').trim();
  let apiTokenSource = apiToken ? (process.env.DT_MCP_API_TOKEN !== undefined ? 'env' : 'config') : 'none';
  if (!apiToken) {
    const serviceKeyPath = path.resolve(projectRoot, SERVICE_KEY_REL);
    if (isPathInside(projectRoot, serviceKeyPath) && fs.existsSync(serviceKeyPath)) {
      const key = fs.readFileSync(serviceKeyPath, 'utf8').trim();
      if (SERVICE_KEY_RE.test(key)) {
        apiToken = key;
        apiTokenSource = 'service-key';
      }
    }
  }

  return {
    projectRoot,
    configFile: source,
    configFileExists: fs.existsSync(configFile),
    studioBaseUrl: normalizeOrigin(raw.studioBaseUrl, 'studioBaseUrl'),
    tbBaseUrl: normalizeOrigin(raw.tbBaseUrl, 'tbBaseUrl'),
    viewerBaseUrl: normalizeOrigin(raw.viewerBaseUrl, 'viewerBaseUrl'),
    token,
    apiToken,
    apiTokenSource,
    requestTimeoutMs: toInt(raw.requestTimeoutMs, 'requestTimeoutMs', 1000, 600000),
    aiTimeoutMs: toInt(raw.aiTimeoutMs, 'aiTimeoutMs', 5000, 900000),
    auditPath,
    allowedRoots,
  };
}

export function loadSchemaText(cfg) {
  const schemaPath = path.resolve(cfg.projectRoot, 'viewer/public/schemas/scene.schema.json');
  if (!cfg.allowedRoots.some((root) => isPathInside(root, schemaPath))) {
    throw new Error(`schema 路径不在 allowedRoots 内：${schemaPath}`);
  }
  if (!fs.existsSync(schemaPath)) {
    throw new Error(`scene schema 不存在：${schemaPath}`);
  }
  return fs.readFileSync(schemaPath, 'utf8');
}
