// MCP v1 工具面：场景 / 孪生体 / 设备遥测 / AI / 运行状态 / 模型。
// 所有写工具都必须携带 config/env 中的 token，并先写审计 start 再执行。
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { TwinError, formatToolError, probeUrl } from './http.mjs';

const READ_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
const WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

const sceneFileSchema = z.string()
  .min(5)
  .max(120)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/, '文件名仅允许字母数字._-，且必须以 .json 结尾');

function safeSceneFile(file) {
  const result = sceneFileSchema.safeParse(file);
  if (!result.success) {
    throw new TwinError(result.error.issues[0]?.message || '非法场景文件名', {
      code: 'INVALID_FILE',
      hints: ['示例：factory.scene.json（不允许路径分隔符或 ..）'],
    });
  }
  return result.data;
}

function requireWriteToken(provided, config) {
  if (!config.token) {
    throw new TwinError('写操作未启用：mcp/config.json 或 DT_MCP_TOKEN 中 token 为空。', {
      code: 'WRITE_DISABLED',
      hints: ['设置至少 8 位 token 后重启 MCP Server；读取类工具不受影响。'],
    });
  }
  if (typeof provided !== 'string' || provided.length === 0) {
    throw new TwinError('写操作缺少 token。', {
      code: 'WRITE_TOKEN_REQUIRED',
      hints: ['在工具参数 token 中提供与服务端一致的 MCP token。'],
    });
  }
  const given = Buffer.from(provided, 'utf8');
  const expected = Buffer.from(config.token, 'utf8');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    throw new TwinError('写操作 token 不正确。', {
      code: 'WRITE_TOKEN_INVALID',
      hints: ['检查 MCP 客户端环境变量 DT_MCP_TOKEN 是否与服务端配置一致。'],
    });
  }
}

function success(data) {
  const payload = data && typeof data === 'object' ? data : { ok: true, data };
  return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
}

function failure(err) {
  return { content: [{ type: 'text', text: formatToolError(err) }], isError: true };
}

function notFound(message) {
  return new TwinError(message, {
    code: 'NOT_FOUND',
    status: 404,
    hints: ['先调用 scene.list / twin.listInstances 确认可用的 file 或 id。'],
  });
}

export async function resolveScene(client, { file, id }) {
  if (file) return client.getScene(safeSceneFile(file));
  if (!id || typeof id !== 'string') {
    throw new TwinError('必须提供 file 或 id 之一。', { code: 'INVALID_ARGUMENT' });
  }
  if (id.endsWith('.json')) return client.getScene(safeSceneFile(id));
  const files = await client.listScenes();
  for (const candidate of files) {
    try {
      const data = await client.getScene(candidate);
      if (data.scene && data.scene.id === id) return data;
    } catch {
      // 单个场景损坏不影响按 id 继续查找
    }
  }
  throw notFound(`未找到 id 为 ${id} 的场景。`);
}

async function sceneExists(client, file) {
  try {
    await client.getScene(file);
    return true;
  } catch (err) {
    if (err instanceof TwinError && err.status === 404) return false;
    throw err;
  }
}

function assertValidScene(report) {
  if (!report.valid) {
    throw new TwinError('场景校验失败，未写入。', {
      code: 'SCENE_INVALID',
      details: { errors: report.errors || [], warnings: report.warnings || [] },
      hints: ['可先调用 scene.validate 查看完整问题；修复后重试。'],
    });
  }
}

function withAiHints(err) {
  if (!(err instanceof TwinError)) return err;
  if (String(err.code).startsWith('AI_') || err.status === 409) {
    return new TwinError(err.message, {
      code: err.code || 'AI_ERROR',
      status: err.status,
      details: err.details,
      hints: [
        '在 Studio 右侧 AI 助手面板配置 baseUrl / apiKey / model，或设置 DT_AI_* 环境变量。',
        '改完配置无需重启 Studio（每次请求读取 data/ai/config.json）。',
      ],
    });
  }
  return err;
}

function auditWrapper(audit, config, tool, handler) {
  return async (args) => {
    const started = Date.now();
    try {
      await audit.begin(tool, args);
    } catch (err) {
      return failure(err);
    }
    try {
      requireWriteToken(args && args.token, config);
      const data = await handler(args || {});
      await audit.finish(tool, args, { ok: true, result: data, durationMs: Date.now() - started });
      return success(data);
    } catch (err) {
      await audit.finish(tool, args, {
        ok: false,
        error: err,
        durationMs: Date.now() - started,
      });
      return failure(err);
    }
  };
}

export function registerTools(server, { config, client, audit }) {
  const write = (tool, handler) => auditWrapper(audit, config, tool, handler);

  const readTool = (name, meta, handler) => {
    server.registerTool(name, { ...meta, annotations: READ_ANNOTATIONS }, async (args) => {
      try {
        return success(await handler(args || {}));
      } catch (err) {
        return failure(err);
      }
    });
  };

  // ---------- 场景 ----------
  readTool('scene.list', {
    title: '列出场景文件',
    description: '列出 viewer/public/scenes 下可用的场景文件名（不返回场景内容）。',
    inputSchema: {},
  }, async () => {
    const scenes = await client.listScenes();
    return { ok: true, count: scenes.length, scenes };
  });

  readTool('scene.get', {
    title: '读取场景',
    description: '按文件名（file，如 factory.scene.json）或场景 id（id，如 factory-mvp）读取完整 scene JSON。',
    inputSchema: {
      file: sceneFileSchema.optional().describe('场景文件名，例如 factory.scene.json'),
      id: z.string().min(1).max(120).optional().describe('场景 JSON 内的 id，例如 factory-mvp'),
    },
  }, async ({ file, id }) => {
    const data = await resolveScene(client, { file, id });
    return { ok: true, file: data.file, scene: data.scene, scenes: data.scenes };
  });

  readTool('scene.validate', {
    title: '校验场景',
    description: '对传入的 scene 对象或已保存的 file 做 schema + 脚本 + 语义校验，返回 errors/warnings/stats；不写盘。',
    inputSchema: {
      scene: z.record(z.any()).optional().describe('待校验的场景对象；与 file 二选一'),
      file: sceneFileSchema.optional().describe('读取已保存场景后校验'),
    },
  }, async ({ scene, file }) => {
    let target = scene;
    if (!target && file) target = (await client.getScene(safeSceneFile(file))).scene;
    if (!target || typeof target !== 'object' || Array.isArray(target)) {
      throw new TwinError('必须提供 scene 对象或 file。', { code: 'INVALID_ARGUMENT' });
    }
    return client.validateScene(target);
  });

  server.registerTool('scene.create', {
    title: '新建场景（写）',
    description: '校验并保存一个新场景到 public + dist。目标文件已存在时拒绝；必须提供写 token。',
    inputSchema: {
      file: sceneFileSchema.describe('新场景文件名，例如 agent-demo.scene.json'),
      scene: z.record(z.any()).describe('完整 scene JSON（schema v1.0–v1.6）'),
      token: z.string().optional().describe('写操作 token（服务端 config/env）'),
    },
    annotations: WRITE_ANNOTATIONS,
  }, write('scene.create', async ({ file, scene }) => {
    const safeFile = safeSceneFile(file);
    if (!scene || typeof scene !== 'object' || Array.isArray(scene)) {
      throw new TwinError('scene 必须是对象。', { code: 'INVALID_ARGUMENT' });
    }
    if (await sceneExists(client, safeFile)) {
      throw new TwinError(`场景已存在：${safeFile}`, {
        code: 'SCENE_EXISTS',
        hints: ['改用 scene.update，或换一个文件名。'],
      });
    }
    const report = await client.validateScene(scene);
    assertValidScene(report);
    const saved = await client.saveScene(safeFile, scene);
    return {
      ok: true,
      file: saved.file || safeFile,
      written: saved.written || [],
      validation: {
        valid: report.valid,
        warnings: report.warnings || [],
        stats: report.stats,
        version: report.version,
      },
    };
  }));

  server.registerTool('scene.update', {
    title: '更新场景（写，支持 dryRun）',
    description: '校验并覆盖已有场景；dryRun=true 只返回校验报告不写盘。必须提供写 token。',
    inputSchema: {
      file: sceneFileSchema.describe('已有场景文件名'),
      scene: z.record(z.any()).describe('完整的新 scene JSON'),
      dryRun: z.boolean().optional().describe('true = 只校验不写盘'),
      token: z.string().optional().describe('写操作 token'),
    },
    annotations: { ...WRITE_ANNOTATIONS, idempotentHint: true },
  }, write('scene.update', async ({ file, scene, dryRun }) => {
    const safeFile = safeSceneFile(file);
    if (!scene || typeof scene !== 'object' || Array.isArray(scene)) {
      throw new TwinError('scene 必须是对象。', { code: 'INVALID_ARGUMENT' });
    }
    if (!(await sceneExists(client, safeFile))) {
      throw notFound(`场景不存在：${safeFile}`);
    }
    const report = await client.validateScene(scene);
    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        file: safeFile,
        valid: Boolean(report.valid),
        errors: report.errors || [],
        warnings: report.warnings || [],
        stats: report.stats,
        version: report.version,
      };
    }
    assertValidScene(report);
    const saved = await client.saveScene(safeFile, scene);
    return {
      ok: true,
      dryRun: false,
      file: saved.file || safeFile,
      written: saved.written || [],
      validation: {
        valid: report.valid,
        warnings: report.warnings || [],
        stats: report.stats,
        version: report.version,
      },
    };
  }));

  server.registerTool('scene.publish', {
    title: '发布场景到 viewer/dist（写）',
    description: '把已保存且校验通过的 public 场景复制到 viewer/dist/scenes，供 5180 运行时直接使用。必须提供写 token。',
    inputSchema: {
      file: sceneFileSchema.describe('已保存的场景文件名'),
      token: z.string().optional().describe('写操作 token'),
    },
    annotations: { ...WRITE_ANNOTATIONS, idempotentHint: true },
  }, write('scene.publish', async ({ file }) => {
    const safeFile = safeSceneFile(file);
    const published = await client.publishScene(safeFile);
    return {
      ok: true,
      file: published.file || safeFile,
      written: published.written || [],
      bytes: published.bytes,
      publishedAt: published.publishedAt,
    };
  }));

  // ---------- 孪生体 ----------
  readTool('twin.listTypes', {
    title: '列出孪生体类型',
    description: '列出 data/twins/types 下的孪生体类型定义。',
    inputSchema: {},
  }, async () => {
    const data = await client.listTwins();
    return { ok: true, count: Array.isArray(data.types) ? data.types.length : 0, types: data.types || [] };
  });

  readTool('twin.listInstances', {
    title: '列出孪生体实例',
    description: '列出 data/twins/instances 下的实例（含 typeId / deviceName / sceneNode）。',
    inputSchema: {},
  }, async () => {
    const data = await client.listTwins();
    return {
      ok: true,
      count: Array.isArray(data.instances) ? data.instances.length : 0,
      instances: data.instances || [],
      bundle: data.bundle,
    };
  });

  readTool('twin.get', {
    title: '读取孪生体',
    description: '按 kind（type / instance）与 id 读取单个孪生体定义。',
    inputSchema: {
      kind: z.enum(['type', 'instance']).describe('type = 类型，instance = 实例'),
      id: z.string().min(1).max(80).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, 'id 仅允许字母数字._-').describe('孪生体 id，例如 centrifugal-pump / pump-01'),
    },
  }, async ({ kind, id }) => {
    const data = await client.getTwin(kind, id);
    return { ok: true, kind: data.kind, id: data.id, data: data.data };
  });

  server.registerTool('twin.bindInstance', {
    title: '绑定孪生体实例（写）',
    description: '修改实例的 deviceName（ThingsBoard 设备名）和/或 sceneNode（场景节点 id），并保存与重建 bundle。必须提供写 token。',
    inputSchema: {
      instanceId: z.string().min(1).max(80).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/).describe('实例 id，例如 pump-01'),
      deviceName: z.string().min(1).max(120).optional().describe('ThingsBoard 设备名，例如 Pump-01'),
      sceneNode: z.string().min(1).max(120).optional().describe('场景节点 id，例如 pump01'),
      token: z.string().optional().describe('写操作 token'),
    },
    annotations: WRITE_ANNOTATIONS,
  }, write('twin.bindInstance', async ({ instanceId, deviceName, sceneNode }) => {
    if (deviceName === undefined && sceneNode === undefined) {
      throw new TwinError('至少提供 deviceName 或 sceneNode 之一。', { code: 'INVALID_ARGUMENT' });
    }
    const current = await client.getTwin('instance', instanceId);
    const updated = { ...current.data };
    if (deviceName !== undefined) updated.deviceName = deviceName;
    if (sceneNode !== undefined) updated.sceneNode = sceneNode;
    const saved = await client.saveTwin('instance', updated);
    return {
      ok: true,
      id: saved.id || instanceId,
      written: saved.written || [],
      instance: updated,
    };
  }));

  // ---------- 数据 ----------
  readTool('device.list', {
    title: '列出 ThingsBoard 设备',
    description: '通过 Studio 服务端代理登录 ThingsBoard，列出设备（id/name/label/type）。',
    inputSchema: {},
  }, async () => {
    const data = await client.listDevices();
    return { ok: true, total: data.total, devices: data.devices || [], source: data.source };
  });

  readTool('telemetry.query', {
    title: '查询设备遥测',
    description: '按设备名或设备 UUID 查询 TB 时序遥测；默认最近 1 小时、最多 200 点。',
    inputSchema: {
      device: z.string().min(1).max(120).optional().describe('设备名，例如 Motor-01'),
      deviceId: z.string().uuid().optional().describe('设备 UUID（与 device 二选一）'),
      keys: z.array(z.string().min(1).max(64).regex(/^[A-Za-z0-9_.:-]+$/))
        .min(1)
        .max(20)
        .describe('遥测 key 列表，例如 ["rpm","temperature"]'),
      startTs: z.number().int().nonnegative().optional().describe('开始时间（毫秒时间戳）'),
      endTs: z.number().int().nonnegative().optional().describe('结束时间（毫秒时间戳）'),
      limit: z.number().int().min(1).max(1000).optional().describe('每个 key 最多返回点数，默认 200'),
    },
  }, async ({ device, deviceId, keys, startTs, endTs, limit }) => {
    if (!device && !deviceId) {
      throw new TwinError('必须提供 device 或 deviceId。', { code: 'INVALID_ARGUMENT' });
    }
    if (startTs !== undefined && endTs !== undefined && startTs > endTs) {
      throw new TwinError('startTs 不能大于 endTs。', { code: 'INVALID_ARGUMENT' });
    }
    const data = await client.queryTelemetry({ device, deviceId, keys, startTs, endTs, limit });
    return {
      ok: true,
      device: data.device,
      keys: data.keys,
      startTs: data.startTs,
      endTs: data.endTs,
      limit: data.limit,
      counts: data.counts,
      telemetry: data.telemetry,
      source: data.source,
    };
  });

  // ---------- M4 分析（只读） ----------
  readTool('analysis.query', {
    title: '查询分析结果（告警 / 趋势 / 事件 / 通知）',
    description: '只读查询 M4 分析层产物：告警列表（含活跃/已恢复/持续中 pending）、趋势统计（均值/最值/斜率/变化率/z-score/突变/线性外推）、告警事件与通知。数据属于 default 租户；非默认租户身份只返回空集（restricted=true）。',
    inputSchema: {
      kind: z.enum(['alarms', 'trends', 'events', 'notifications']).describe('查询类型：alarms | trends | events | notifications'),
      status: z.enum(['all', 'active', 'resolved']).optional().describe('仅 alarms：按告警状态过滤，默认 all'),
      level: z.enum(['info', 'warning', 'critical']).optional().describe('alarms / events：按级别过滤'),
      device: z.string().min(1).max(120).optional().describe('alarms / trends / events：按设备名过滤，例如 Gov-Demo-01'),
      ruleId: z.string().min(1).max(64).optional().describe('alarms / events：按告警规则 id 过滤'),
      key: z.string().min(1).max(64).optional().describe('仅 trends：按遥测 key 过滤，例如 pressure'),
      watchId: z.string().min(1).max(64).optional().describe('仅 trends：按关注测点 watchId 过滤'),
      type: z.enum(['alarm.triggered', 'alarm.resolved']).optional().describe('仅 events：按事件类型过滤'),
      limit: z.number().int().min(1).max(200).optional().describe('alarms / events / notifications：最多返回条数'),
    },
  }, async (args) => {
    const allowedByKind = {
      alarms: ['status', 'level', 'device', 'ruleId', 'limit'],
      trends: ['device', 'key', 'watchId'],
      events: ['type', 'level', 'device', 'ruleId', 'limit'],
      notifications: ['limit'],
    };
    const params = {};
    for (const field of allowedByKind[args.kind] || []) {
      if (args[field] !== undefined) params[field] = args[field];
    }
    const data = await client.queryAnalysis(args.kind, params);
    return { ...data, kind: args.kind };
  });

  // ---------- AI ----------
  readTool('ai.generateScene', {
    title: 'AI 生成场景修改',
    description: '调用 Studio /api/ai/scene，根据指令生成场景 patch 与候选 scene；不落盘，需由 Agent 决定是否 update。',
    inputSchema: {
      instruction: z.string().min(1).max(4000).describe('自然语言需求，例如“增加一台冷却塔并用管道连到储罐”'),
      sceneFile: sceneFileSchema.optional().describe('作为上下文的已保存场景，默认 factory.scene.json'),
      scene: z.record(z.any()).optional().describe('直接传入当前场景（优先于 sceneFile）'),
    },
  }, async ({ instruction, sceneFile, scene }) => {
    let current = scene;
    if (!current) {
      const file = sceneFile || 'factory.scene.json';
      current = (await client.getScene(safeSceneFile(file))).scene;
    }
    try {
      const data = await client.ai('scene', { scene: current, instruction });
      return {
        ok: true,
        type: data.type,
        summary: data.summary,
        patch: data.patch || [],
        candidate: data.candidate,
        validation: data.validation,
        meta: data.meta,
      };
    } catch (err) {
      throw withAiHints(err);
    }
  });

  readTool('ai.generateBoard', {
    title: 'AI 生成 2D 大屏',
    description: '调用 Studio /api/ai/screen 生成 2D UI（canvas + components）；不落盘，需由 Agent 合并进 scene.ui 后 update。',
    inputSchema: {
      instruction: z.string().min(1).max(4000).describe('大屏需求，例如“做一张 1920×1080 冷却系统监控大屏”'),
      sceneFile: sceneFileSchema.optional().describe('作为上下文的已保存场景，默认 factory.scene.json'),
      scene: z.record(z.any()).optional().describe('直接传入当前场景（优先于 sceneFile）'),
    },
  }, async ({ instruction, sceneFile, scene }) => {
    let current = scene;
    if (!current) {
      const file = sceneFile || 'factory.scene.json';
      current = (await client.getScene(safeSceneFile(file))).scene;
    }
    try {
      const data = await client.ai('screen', { scene: current, instruction });
      return {
        ok: true,
        type: data.type,
        summary: data.summary,
        ui: data.ui,
        candidate: data.candidate,
        validation: data.validation,
        meta: data.meta,
      };
    } catch (err) {
      throw withAiHints(err);
    }
  });

  readTool('ai.generateScript', {
    title: 'AI 生成事件脚本',
    description: '调用 Studio /api/ai/script 生成脚本源码；不落盘，由 Agent 写入场景事件动作。',
    inputSchema: {
      instruction: z.string().min(1).max(4000).describe('脚本需求，例如“转速超过 1200 时提示并高亮电机”'),
      sceneFile: sceneFileSchema.optional().describe('可选的场景上下文文件'),
      scene: z.record(z.any()).optional().describe('直接传入场景上下文（优先于 sceneFile）'),
      context: z.record(z.any()).optional().describe('可选事件上下文，与 Studio /api/ai/script 的 context 一致，例如 {nodeId, trigger}'),
      currentCode: z.string().max(20000).optional().describe('当前脚本源码（用于改写）'),
      selection: z.string().max(4000).optional().describe('选中的脚本片段（用于局部改写）'),
    },
  }, async ({ instruction, sceneFile, scene, context, currentCode, selection }) => {
    let current = scene;
    if (!current && sceneFile) {
      current = (await client.getScene(safeSceneFile(sceneFile))).scene;
    }
    try {
      const data = await client.ai('script', { instruction, scene: current, context, currentCode, selection });
      return {
        ok: true,
        type: data.type,
        summary: data.summary,
        code: data.code,
        validation: data.validation,
        meta: data.meta,
      };
    } catch (err) {
      throw withAiHints(err);
    }
  });

  readTool('ai.diagnose', {
    title: 'AI 诊断',
    description: '调用 Studio /api/ai/diagnose，输入诊断上下文（错误、控制台、场景摘要等）返回原因与修复建议。',
    inputSchema: {
      diagnostics: z.record(z.any()).describe('诊断上下文对象，例如 {errors:[...], consoleErrors:[...], scene:{...}}'),
    },
  }, async ({ diagnostics }) => {
    if (!diagnostics || typeof diagnostics !== 'object') {
      throw new TwinError('diagnostics 必须是对象。', { code: 'INVALID_ARGUMENT' });
    }
    try {
      const data = await client.ai('diagnose', { diagnostics });
      return {
        ok: true,
        type: data.type,
        summary: data.summary,
        severity: data.severity,
        causes: data.causes,
        suggestions: data.suggestions,
        refs: data.refs,
        meta: data.meta,
      };
    } catch (err) {
      throw withAiHints(err);
    }
  });

  // ---------- 运行状态 / 模型 ----------
  readTool('runtime.status', {
    title: '运行状态',
    description: '检查 Studio API（/api/scenes）、viewer（5180）与 ThingsBoard（8080）可达性，返回状态和延迟。',
    inputSchema: {},
  }, async () => {
    const viewerPromise = probeUrl(config.viewerBaseUrl);
    const tbPromise = probeUrl(config.tbBaseUrl);
    const studioStarted = Date.now();
    const studioPromise = client.listScenes()
      .then((scenes) => ({ ok: true, api: '/api/scenes', scenes: scenes.length, latencyMs: Date.now() - studioStarted }))
      .catch((err) => ({ ok: false, api: '/api/scenes', error: err.message, code: err.code, latencyMs: Date.now() - studioStarted }));
    const [studio, viewer, tb] = await Promise.all([studioPromise, viewerPromise, tbPromise]);
    return {
      ok: Boolean(studio.ok && viewer.ok && tb.ok),
      services: { studio, viewer, tb },
      checkedAt: new Date().toISOString(),
    };
  });

  readTool('model.list', {
    title: '列出模型',
    description: '列出 viewer/public/models 下的 glb 模型（name/size/url）。',
    inputSchema: {},
  }, async () => {
    const models = await client.listModels();
    return { ok: true, count: models.length, models };
  });

  return { toolCount: 19 };
}
