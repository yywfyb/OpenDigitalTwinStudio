#!/usr/bin/env node
// OpenDigitalTwinStudio 数字孪生平台 MCP Server v1（stdio）。
// 设计：stdout 只跑 MCP 协议，日志一律写 stderr；工具复用 Studio API，不直接改文件。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig } from './lib/config.mjs';
import { StudioClient } from './lib/http.mjs';
import { createAuditLogger } from './lib/audit.mjs';
import { registerTools } from './lib/tools.mjs';
import { registerResources } from './lib/resources.mjs';

const BASE_DIR = path.dirname(fileURLToPath(import.meta.url));
const VERSION = '1.0.0';

async function main() {
  const config = await loadConfig(BASE_DIR);
  const audit = createAuditLogger(config);
  const client = new StudioClient(config);

  // 解析 Studio Bearer 身份（服务密钥 / API 令牌 / DT_MCP_API_TOKEN）。
  // Studio 未启动时不阻塞启动：工具调用时再报 AUTH_REQUIRED / UPSTREAM_UNREACHABLE。
  let identityLine = 'identity=未解析（Studio 未启动或无 apiToken）';
  if (config.apiToken) {
    try {
      const me = await client.whoami();
      audit.setIdentity(me);
      identityLine = `identity=${me.actor} role=${me.role} tenant=${me.tenantId} kind=${me.authKind} token来源=${config.apiTokenSource}`;
    } catch (err) {
      identityLine = `identity 解析失败（${err.code || 'ERROR'}）：${err.message}`;
    }
  }

  const server = new McpServer(
    { name: 'digital-twin-mcp', version: VERSION },
    {
      instructions:
        'OpenDigitalTwinStudio 数字孪生平台 MCP 接口。建议先读 scene://list 与 schema://scene；修改场景优先 scene.update 的 dryRun 预检。'
        + ' 所有写工具（scene.create/update/publish、twin.bindInstance）必须携带 token；AI 工具需要 Studio 已配置 AI。',
    },
  );
  const tools = registerTools(server, { config, client, audit });
  const resources = registerResources(server, { config, client });

  const transport = new StdioServerTransport();
  await server.connect(transport);

  console.error(`[mcp] digital-twin-mcp v${VERSION} 已启动（stdio）`);
  console.error(`[mcp] studio=${config.studioBaseUrl} viewer=${config.viewerBaseUrl} tb=${config.tbBaseUrl}`);
  console.error(`[mcp] ${identityLine}`);
  console.error(`[mcp] token=${config.token ? '已配置（写工具启用）' : '空（只读模式）'} audit=${audit.auditPath}`);
  console.error(`[mcp] tools=${tools.toolCount} resources=${resources.resourceCount} config=${config.configFile}`);

  const shutdown = async (signal) => {
    console.error(`[mcp] 收到 ${signal}，正在退出`);
    try {
      await server.close();
    } catch (err) {
      console.error(`[mcp] 关闭失败：${err && err.message ? err.message : err}`);
    }
    process.exit(0);
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error(`[mcp] 启动失败：${err && err.stack ? err.stack : err}`);
  process.exit(1);
});
