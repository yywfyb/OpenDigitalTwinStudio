// MCP resources：scene://list、scene://<id|file>、schema://scene。
import { ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { loadSchemaText } from './config.mjs';
import { resolveScene } from './tools.mjs';

const SCAN_TTL_MS = 15000;

export function registerResources(server, { config, client }) {
  let cache = null;

  async function scanScenes(force = false) {
    if (!force && cache && Date.now() - cache.at < SCAN_TTL_MS) return cache.entries;
    const files = await client.listScenes();
    const entries = await Promise.all(files.map(async (file) => {
      try {
        const data = await client.getScene(file);
        return { file, scene: data.scene || null };
      } catch (err) {
        return { file, scene: null, error: err.message };
      }
    }));
    cache = { at: Date.now(), entries };
    return entries;
  }

  server.registerResource('scene-list', 'scene://list', {
    title: '场景列表',
    description: '所有场景文件及 scene id / 标题 / 版本。',
    mimeType: 'application/json',
  }, async (uri) => {
    const entries = await scanScenes(true);
    const scenes = entries.map(({ file, scene, error }) => ({
      file,
      id: scene && scene.id ? scene.id : null,
      title: scene && scene.title ? scene.title : null,
      version: scene && scene.version !== undefined ? scene.version : null,
      error: error || undefined,
    }));
    return {
      contents: [{
        uri: uri.href,
        mimeType: 'application/json',
        text: JSON.stringify({ ok: true, count: scenes.length, scenes }, null, 2),
      }],
    };
  });

  const template = new ResourceTemplate('scene://{id}', {
    list: async () => {
      const entries = await scanScenes(true);
      const used = new Set();
      const resources = entries.map(({ file, scene }) => {
        let handle = scene && scene.id ? String(scene.id) : file;
        if (used.has(handle)) handle = file;
        used.add(handle);
        return {
          uri: `scene://${encodeURIComponent(handle)}`,
          name: scene && scene.title ? `${handle} · ${scene.title}` : handle,
          description: `场景文件：${file}`,
          mimeType: 'application/json',
        };
      });
      return { resources };
    },
    complete: {
      id: async (value) => {
        try {
          const entries = await scanScenes();
          const candidates = [];
          for (const { file, scene } of entries) {
            if (scene && scene.id) candidates.push(String(scene.id));
            candidates.push(file);
          }
          const prefix = String(value || '').toLowerCase();
          return [...new Set(candidates)]
            .filter((item) => item.toLowerCase().startsWith(prefix))
            .slice(0, 30);
        } catch {
          return [];
        }
      },
    },
  });

  server.registerResource('scene-by-id', template, {
    title: '场景内容',
    description: '按 scene id 或文件名读取完整场景 JSON；支持 scene://factory-mvp 与 scene://factory.scene.json。',
    mimeType: 'application/json',
  }, async (uri, variables) => {
    const handle = variables && variables.id ? decodeURIComponent(String(variables.id)) : '';
    if (!handle) throw new Error('缺少 scene id');
    const data = await resolveScene(client, { id: handle });
    return {
      contents: [{
        uri: uri.href,
        mimeType: 'application/json',
        text: JSON.stringify(data.scene, null, 2),
      }],
    };
  });

  server.registerResource('scene-schema', 'schema://scene', {
    title: '场景 JSON Schema',
    description: 'viewer/public/schemas/scene.schema.json（当前 schema v1.6，向后兼容 v1.0–v1.5）。',
    mimeType: 'application/json',
  }, async (uri) => ({
    contents: [{
      uri: uri.href,
      mimeType: 'application/json',
      text: loadSchemaText(config),
    }],
  }));

  return { resourceCount: 3 };
}
