// 写操作审计：每次写工具调用先落 start（失败即拒绝执行），再落结果。
// 只记录摘要；token、脚本源码、完整 scene/ui 不进入审计日志。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { TwinError } from './http.mjs';
import { isPathInside } from './config.mjs';

const SECRET_KEY = /token|authorization|api[-_]?key|password|secret/i;

function sanitize(value, depth = 0) {
  if (depth > 4) return '[depth-limit]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return value.length > 200 ? `${value.slice(0, 200)}…(${value.length})` : value;
  }
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitize(item, depth + 1));
  }
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (SECRET_KEY.test(key)) {
      out[key] = '[redacted]';
      continue;
    }
    out[key] = sanitize(item, depth + 1);
  }
  return out;
}

function sceneSummary(scene) {
  if (!scene || typeof scene !== 'object' || Array.isArray(scene)) return scene;
  const nodes = Array.isArray(scene.nodes) ? scene.nodes : [];
  const components = scene.ui && Array.isArray(scene.ui.components) ? scene.ui.components : [];
  const events = (Array.isArray(scene.events) ? scene.events.length : 0)
    + nodes.reduce((sum, node) => sum + (Array.isArray(node?.events) ? node.events.length : 0), 0);
  const componentEvents = components.reduce((sum, comp) => sum + (Array.isArray(comp?.events) ? comp.events.length : 0), 0);
  return {
    id: scene.id,
    title: scene.title,
    version: scene.version,
    nodes: nodes.length,
    components: components.length,
    events,
    componentEvents,
  };
}

function summarizeArgs(tool, args) {
  const raw = args && typeof args === 'object' ? args : {};
  const out = {};
  for (const key of ['file', 'id', 'kind', 'instanceId', 'device', 'deviceId', 'keys', 'startTs', 'endTs', 'limit', 'dryRun', 'instruction', 'sceneFile']) {
    if (raw[key] !== undefined) out[key] = sanitize(raw[key]);
  }
  if (raw.scene !== undefined) out.scene = sceneSummary(raw.scene);
  if (raw.deviceName !== undefined) out.deviceName = sanitize(raw.deviceName);
  if (raw.sceneNode !== undefined) out.sceneNode = sanitize(raw.sceneNode);
  if (raw.diagnostics !== undefined) {
    out.diagnostics = {
      keys: raw.diagnostics && typeof raw.diagnostics === 'object' ? Object.keys(raw.diagnostics).slice(0, 20) : typeof raw.diagnostics,
    };
  }
  return out;
}

function summarizeResult(data) {
  if (!data || typeof data !== 'object') return data;
  const out = {};
  for (const key of ['ok', 'file', 'written', 'bytes', 'publishedAt', 'valid', 'version', 'stats', 'dryRun', 'id', 'kind', 'name', 'total', 'counts', 'summary', 'severity', 'code']) {
    if (data[key] !== undefined) out[key] = sanitize(data[key]);
  }
  if (Array.isArray(data.errors)) out.errors = data.errors.length;
  if (Array.isArray(data.warnings)) out.warnings = data.warnings.length;
  if (Array.isArray(data.scenes)) out.scenes = data.scenes.length;
  return Object.keys(out).length ? out : { ok: true };
}

function writeLine(file, line) {
  return fsp.appendFile(file, line, { encoding: 'utf8' });
}

export function createAuditLogger(config) {
  if (!config.allowedRoots.some((root) => isPathInside(root, config.auditPath))) {
    throw new TwinError(`审计日志不在 allowedRoots 内：${config.auditPath}`, { code: 'AUDIT_PATH_DENIED' });
  }
  // 身份由 server.mjs 在 whoami 后注入；未认证时按只读（无租户）记录。
  let identity = { tenantId: null, actor: null, role: null };

  function auditPathFor(tenantId) {
    // default 租户沿用配置的日志文件（向后兼容）；其它租户写入 tenants/<id>/ 子目录。
    if (!tenantId || tenantId === 'default') return config.auditPath;
    const base = path.dirname(config.auditPath);
    const file = path.join(base, 'tenants', String(tenantId).replace(/[^a-z0-9-]/gi, '_'), path.basename(config.auditPath));
    if (!config.allowedRoots.some((root) => isPathInside(root, file))) return config.auditPath;
    return file;
  }

  fs.mkdirSync(path.dirname(config.auditPath), { recursive: true });

  function setIdentity(next) {
    identity = {
      tenantId: next && next.tenantId ? String(next.tenantId) : null,
      actor: next && next.actor ? String(next.actor) : null,
      role: next && next.role ? String(next.role) : null,
    };
  }

  async function append(entry) {
    const file = auditPathFor(identity.tenantId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    return writeLine(file, JSON.stringify(entry) + '\n');
  }

  async function begin(tool, args) {
    const entry = {
      ts: new Date().toISOString(),
      phase: 'start',
      tool,
      tenantId: identity.tenantId,
      actor: identity.actor,
      role: identity.role,
      args: summarizeArgs(tool, args),
    };
    try {
      await append(entry);
    } catch (err) {
      throw new TwinError(`审计日志不可写，已拒绝写操作：${err.message}`, {
        code: 'AUDIT_UNAVAILABLE',
      });
    }
  }

  async function finish(tool, args, { ok, result, error, durationMs }) {
    const entry = {
      ts: new Date().toISOString(),
      phase: 'finish',
      tool,
      ok: Boolean(ok),
      durationMs,
      tenantId: identity.tenantId,
      actor: identity.actor,
      role: identity.role,
      args: summarizeArgs(tool, args),
    };
    if (ok) entry.result = summarizeResult(result);
    else entry.error = sanitize(error && error.message ? error.message : String(error));
    try {
      await append(entry);
    } catch (err) {
      // 至少 start 已经落盘；这里只提示，不把已完成的写操作伪装成失败
      console.error(`[mcp] 审计结果写入失败：${err.message}`);
    }
  }

  return { auditPath: config.auditPath, auditPathFor, setIdentity, begin, finish };
}
