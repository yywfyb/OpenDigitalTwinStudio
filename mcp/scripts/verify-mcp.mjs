#!/usr/bin/env node
// MCP Server v1 验证：官方 SDK Client + stdio，覆盖工具/资源/读写/安全/AI mock/审计。
// 运行前需启动 Studio 5190、viewer 5180、ThingsBoard 8080（与平台常规状态一致）。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MCP_DIR = path.resolve(HERE, '..');
const ROOT = path.resolve(MCP_DIR, '..');
const STUDIO = 'http://127.0.0.1:5190';
const VIEWER = 'http://127.0.0.1:5180';
const TB = (process.env.TB_URL || 'http://localhost:8080').replace(/\/$/, '');
const TOKEN = 'mcp-verify-' + Math.random().toString(36).slice(2, 12);
const STAMP = Date.now();
const TEMP_FILE = `mcp-verify-${STAMP}.scene.json`;
const TEMP_ID = `mcp-verify-${STAMP}`;
const INVALID_FILE = `mcp-verify-invalid-${STAMP}.scene.json`;
const AUDIT_REL = 'logs/mcp-verify-audit.log';
const AUDIT_PATH = path.join(ROOT, AUDIT_REL);
const PUBLIC_SCENES = path.join(ROOT, 'viewer/public/scenes');
const DIST_SCENES = path.join(ROOT, 'viewer/dist/scenes');
const AI_CONFIG = path.join(ROOT, 'data/ai/config.json');
const SCHEMA_PATH = path.join(ROOT, 'viewer/public/schemas/scene.schema.json');
const EXPECTED_TOOLS = [
  'scene.list', 'scene.get', 'scene.validate', 'scene.create', 'scene.update', 'scene.publish',
  'twin.listTypes', 'twin.get', 'twin.listInstances', 'twin.bindInstance',
  'device.list', 'telemetry.query', 'analysis.query',
  'ai.generateScene', 'ai.generateBoard', 'ai.generateScript', 'ai.diagnose',
  'runtime.status', 'model.list',
];

let passed = 0;
const failures = [];
let mock = null;
let aiOriginal = null;
let aiHadConfig = false;
let cleaned = false;

function check(name, ok, detail = '') {
  if (ok) {
    passed += 1;
    console.log(`PASS  ${name}`);
  } else {
    failures.push({ name, detail });
    console.log(`FAIL  ${name}${detail ? `  (${detail})` : ''}`);
  }
}

function toolText(result) {
  if (!result || !Array.isArray(result.content)) return '';
  return result.content.filter((c) => c && c.type === 'text').map((c) => c.text).join('\n');
}

function toolJson(result) {
  try {
    return JSON.parse(toolText(result));
  } catch {
    return null;
  }
}

function isToolError(result) {
  return Boolean(result && result.isError === true);
}

function exists(file) {
  return fs.existsSync(file);
}

function cleanupTemp() {
  for (const dir of [PUBLIC_SCENES, DIST_SCENES]) {
    for (const file of [TEMP_FILE, INVALID_FILE]) {
      try {
        fs.rmSync(path.join(dir, file), { force: true });
      } catch {
        // ignore
      }
    }
  }
}

function restoreAiSync() {
  try {
    if (aiOriginal !== null) {
      fs.mkdirSync(path.dirname(AI_CONFIG), { recursive: true });
      fs.writeFileSync(AI_CONFIG, aiOriginal);
    } else if (!aiHadConfig) {
      fs.rmSync(AI_CONFIG, { force: true });
    }
  } catch (err) {
    console.error(`[verify-mcp] 恢复 AI 配置失败：${err.message}`);
  }
}

function cleanupAllSync() {
  if (cleaned) return;
  cleaned = true;
  cleanupTemp();
  restoreAiSync();
  if (mock && mock.child) {
    try {
      mock.child.kill();
    } catch {
      // ignore
    }
  }
}

process.once('SIGINT', () => {
  cleanupAllSync();
  process.exit(130);
});
process.once('SIGTERM', () => {
  cleanupAllSync();
  process.exit(143);
});
process.once('exit', cleanupAllSync);

function writeAiConfig(config) {
  fs.mkdirSync(path.dirname(AI_CONFIG), { recursive: true });
  fs.writeFileSync(AI_CONFIG, JSON.stringify(config, null, 2) + '\n', 'utf8');
}

function startMock() {
  const script = path.join(ROOT, 'tools/mock-openai/server.mjs');
  const child = spawn(process.execPath, [script], {
    cwd: ROOT,
    env: { ...process.env, MOCK_OPENAI_PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`mock OpenAI 启动超时：${err.slice(-400)}`));
    }, 10000);
    child.stdout.on('data', (chunk) => {
      out += chunk.toString('utf8');
      const match = /MOCK_OPENAI_READY\s+(\d+)/.exec(out);
      if (match) {
        clearTimeout(timer);
        resolve({ child, port: Number(match[1]) });
      }
    });
    child.stderr.on('data', (chunk) => {
      err += chunk.toString('utf8');
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`mock OpenAI 提前退出：code=${code} ${err.slice(-400)}`));
    });
  });
}

async function waitStudio() {
  const deadline = Date.now() + 20000;
  let last = '';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${STUDIO}/api/scenes`, { signal: AbortSignal.timeout(2000) });
      // Studio 启用鉴权后，未认证请求返回 401 同样说明服务在线
      if (res.ok || res.status === 401) return;
      last = `HTTP ${res.status}`;
    } catch (err) {
      last = err.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(`Studio 5190 不可用：${last}`);
}

async function mockStats() {
  const res = await fetch(`http://127.0.0.1:${mock.port}/debug/stats`);
  return res.json();
}

async function main() {
  fs.mkdirSync(path.dirname(AUDIT_PATH), { recursive: true });
  fs.rmSync(AUDIT_PATH, { force: true });
  cleanupTemp();
  if (exists(AI_CONFIG)) {
    aiOriginal = fs.readFileSync(AI_CONFIG);
    aiHadConfig = true;
  }

  await waitStudio();
  mock = await startMock();
  console.log(`[verify-mcp] mock OpenAI: http://127.0.0.1:${mock.port}`);

  const env = Object.fromEntries(
    Object.entries(process.env).filter(([, value]) => typeof value === 'string'),
  );
  Object.assign(env, {
    DT_MCP_STUDIO_BASE_URL: STUDIO,
    DT_MCP_VIEWER_BASE_URL: VIEWER,
    DT_MCP_TB_BASE_URL: TB,
    DT_MCP_TOKEN: TOKEN,
    DT_MCP_AUDIT_LOG: AUDIT_REL,
    DT_MCP_REQUEST_TIMEOUT_MS: '20000',
  });

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(MCP_DIR, 'server.mjs')],
    cwd: ROOT,
    env,
    stderr: 'pipe',
  });
  let stderr = '';
  transport.stderr?.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });
  const client = new Client({ name: 'verify-mcp', version: '1.0.0' });
  await client.connect(transport);
  const call = (name, args = {}) => client.callTool({ name, arguments: args });

  try {
    // ---------- 1. 工具与资源枚举 ----------
    const listed = await client.listTools();
    const tools = listed.tools || [];
    const names = new Set(tools.map((tool) => tool.name));
    const missing = EXPECTED_TOOLS.filter((name) => !names.has(name));
    check('工具数量 ≥ 19', tools.length >= 19, `实际 ${tools.length}`);
    check('19 个约定工具全部存在', missing.length === 0, `缺失 ${missing.join(', ')}`);
    check(
      '每个工具都有描述与 inputSchema',
      tools.every((tool) => tool.description && tool.inputSchema && typeof tool.inputSchema === 'object'),
    );

    const resources = await client.listResources();
    const uris = new Set((resources.resources || []).map((item) => item.uri));
    check('资源包含 scene://list', uris.has('scene://list'));
    check('资源包含 schema://scene', uris.has('schema://scene'));
    check(
      '场景模板资源 ≥ 8',
      [...uris].filter((uri) => uri.startsWith('scene://') && uri !== 'scene://list').length >= 8,
      [...uris].join(','),
    );

    const listResource = await client.readResource({ uri: 'scene://list' });
    const listDoc = JSON.parse(listResource.contents[0].text);
    check('scene://list 可读且包含工厂场景', listDoc.count >= 8 && listDoc.scenes.some((s) => s.file === 'factory.scene.json'));
    const fileResource = await client.readResource({ uri: 'scene://factory.scene.json' });
    const fileScene = JSON.parse(fileResource.contents[0].text);
    check('scene://<file> 可读取完整场景', fileScene.id === 'factory-mvp' && Array.isArray(fileScene.nodes));
    const idResource = await client.readResource({ uri: 'scene://factory-mvp' });
    const idScene = JSON.parse(idResource.contents[0].text);
    check('scene://<id> 可按场景 id 读取', idScene.id === 'factory-mvp');
    const schemaResource = await client.readResource({ uri: 'schema://scene' });
    const schemaDoc = JSON.parse(schemaResource.contents[0].text);
    const schemaVersions = schemaDoc?.properties?.version?.enum || [];
    check(
      'schema://scene 为含 1.5 的 scene schema',
      schemaDoc.type === 'object' && (schemaVersions.includes(1.5) || schemaVersions.includes('1.5')),
      `enum=${JSON.stringify(schemaVersions)}`,
    );

    // ---------- 2. 场景读取与校验 ----------
    const sceneList = await call('scene.list');
    const sceneListData = toolJson(sceneList);
    check('scene.list 返回 8 个场景', sceneListData?.count >= 8 && sceneListData.scenes.includes('factory.scene.json'));

    const getByFile = await call('scene.get', { file: 'factory.scene.json' });
    const getByFileData = toolJson(getByFile);
    check(
      'scene.get(file) 返回 factory-mvp',
      !isToolError(getByFile) && getByFileData?.scene?.id === 'factory-mvp' && getByFileData.scene.nodes.length >= 12,
    );
    const getById = await call('scene.get', { id: 'factory-mvp' });
    const getByIdData = toolJson(getById);
    check('scene.get(id) 解析到文件', !isToolError(getById) && getByIdData?.file === 'factory.scene.json');

    const validateGood = await call('scene.validate', { file: 'factory.scene.json' });
    const validateGoodData = toolJson(validateGood);
    check('scene.validate 正常场景 valid=true', !isToolError(validateGood) && validateGoodData?.valid === true);
    const validateBad = await call('scene.validate', { scene: { version: 2, id: 'bad', nodes: [] } });
    const validateBadData = toolJson(validateBad);
    check(
      'scene.validate 非法场景返回 valid=false（工具调用本身成功）',
      !isToolError(validateBad) && validateBadData?.valid === false && validateBadData.errors.length > 0,
    );

    const traversal = await call('scene.get', { file: '../package.json' });
    check('路径穿越文件名被拒绝', isToolError(traversal));
    const missingScene = await call('scene.get', { file: 'no-such.scene.json' });
    check('不存在场景返回 NOT_FOUND', isToolError(missingScene) && toolText(missingScene).includes('NOT_FOUND'));

    // ---------- 3. 场景写入（token / dryRun / 发布） ----------
    const baseScene = getByFileData.scene;
    const tempScene = {
      ...baseScene,
      id: TEMP_ID,
      title: 'MCP 验证临时场景',
      nodes: baseScene.nodes.map((node) => ({ ...node })),
    };

    const noToken = await call('scene.create', { file: TEMP_FILE, scene: tempScene });
    check('写操作缺 token 被拒绝', isToolError(noToken) && toolText(noToken).includes('WRITE_TOKEN_REQUIRED'));
    const wrongToken = await call('scene.create', { file: TEMP_FILE, scene: tempScene, token: 'wrong-token-123' });
    check('写操作错误 token 被拒绝', isToolError(wrongToken) && toolText(wrongToken).includes('WRITE_TOKEN_INVALID'));

    const invalidCreate = await call('scene.create', {
      file: INVALID_FILE,
      scene: { version: 2, id: 'invalid', nodes: [] },
      token: TOKEN,
    });
    check(
      'scene.create 校验失败不下盘',
      isToolError(invalidCreate) && toolText(invalidCreate).includes('SCENE_INVALID') && !exists(path.join(PUBLIC_SCENES, INVALID_FILE)),
    );

    const created = await call('scene.create', { file: TEMP_FILE, scene: tempScene, token: TOKEN });
    const createdData = toolJson(created);
    check(
      'scene.create 成功写 public + dist',
      !isToolError(created)
        && createdData?.file === TEMP_FILE
        && createdData.written.length >= 2
        && exists(path.join(PUBLIC_SCENES, TEMP_FILE))
        && exists(path.join(DIST_SCENES, TEMP_FILE)),
    );

    const duplicate = await call('scene.create', { file: TEMP_FILE, scene: tempScene, token: TOKEN });
    check('scene.create 已存在文件被拒绝', isToolError(duplicate) && toolText(duplicate).includes('SCENE_EXISTS'));

    const afterCreate = toolJson(await call('scene.get', { file: TEMP_FILE }));
    check('新建场景可按文件读回', afterCreate?.scene?.id === TEMP_ID && afterCreate.scene.title === 'MCP 验证临时场景');

    const dryTitle = 'MCP 验证 dryRun 标题';
    const dryRun = await call('scene.update', {
      file: TEMP_FILE,
      scene: { ...tempScene, title: dryTitle },
      dryRun: true,
      token: TOKEN,
    });
    const dryRunData = toolJson(dryRun);
    check('scene.update dryRun 返回校验报告', !isToolError(dryRun) && dryRunData?.dryRun === true && dryRunData.valid === true);
    const afterDry = toolJson(await call('scene.get', { file: TEMP_FILE }));
    check('dryRun 未写盘', afterDry?.scene?.title === 'MCP 验证临时场景');

    const updatedTitle = 'MCP 验证已更新';
    const updated = await call('scene.update', {
      file: TEMP_FILE,
      scene: { ...tempScene, title: updatedTitle },
      token: TOKEN,
    });
    const updatedData = toolJson(updated);
    check('scene.update 正常写入', !isToolError(updated) && updatedData?.dryRun === false && updatedData.written.length >= 2);
    const afterUpdate = toolJson(await call('scene.get', { file: TEMP_FILE }));
    check('更新后标题生效', afterUpdate?.scene?.title === updatedTitle);

    const published = await call('scene.publish', { file: TEMP_FILE, token: TOKEN });
    const publishedData = toolJson(published);
    const distDoc = JSON.parse(fs.readFileSync(path.join(DIST_SCENES, TEMP_FILE), 'utf8'));
    check(
      'scene.publish 写入 dist 且内容一致',
      !isToolError(published) && publishedData.written.some((item) => item.endsWith(TEMP_FILE)) && distDoc.title === updatedTitle,
    );

    const updateMissing = await call('scene.update', { file: 'no-such.scene.json', scene: tempScene, token: TOKEN });
    check('scene.update 不存在文件返回 NOT_FOUND', isToolError(updateMissing) && toolText(updateMissing).includes('NOT_FOUND'));
    const publishMissing = await call('scene.publish', { file: 'no-such.scene.json', token: TOKEN });
    check('scene.publish 不存在文件返回 NOT_FOUND', isToolError(publishMissing) && toolText(publishMissing).includes('NOT_FOUND'));

    const tempResource = await client.readResource({ uri: `scene://${TEMP_ID}` });
    const tempResourceDoc = JSON.parse(tempResource.contents[0].text);
    check('MCP 资源可按新场景 id 读取', tempResourceDoc.id === TEMP_ID && tempResourceDoc.title === updatedTitle);
    const resourcesAfterCreate = await client.listResources();
    check(
      '新增场景立即出现在资源列表',
      (resourcesAfterCreate.resources || []).some((item) => item.uri === `scene://${TEMP_ID}`),
    );

    // ---------- 4. 孪生体 ----------
    const types = toolJson(await call('twin.listTypes'));
    check(
      'twin.listTypes 包含 centrifugal-pump',
      Array.isArray(types?.types) && types.types.some((type) => type.id === 'centrifugal-pump'),
    );
    const typeOne = toolJson(await call('twin.get', { kind: 'type', id: 'centrifugal-pump' }));
    check('twin.get(type) 返回类型定义', typeOne?.data?.id === 'centrifugal-pump');
    const instances = toolJson(await call('twin.listInstances'));
    const pump = instances?.instances?.find((item) => item.id === 'pump-01');
    check('twin.listInstances 包含 pump-01', Boolean(pump));
    const instanceOne = toolJson(await call('twin.get', { kind: 'instance', id: 'pump-01' }));
    check('twin.get(instance) 返回实例', instanceOne?.data?.id === 'pump-01' && instanceOne.data.deviceName === 'Pump-01');

    const bindNoToken = await call('twin.bindInstance', { instanceId: 'pump-01', deviceName: 'Pump-01' });
    check('twin.bindInstance 缺 token 被拒绝', isToolError(bindNoToken) && toolText(bindNoToken).includes('WRITE_TOKEN_REQUIRED'));
    const bound = await call('twin.bindInstance', {
      instanceId: 'pump-01',
      deviceName: pump?.deviceName || 'Pump-01',
      sceneNode: pump?.sceneNode || 'pump01',
      token: TOKEN,
    });
    const boundData = toolJson(bound);
    check(
      'twin.bindInstance 保存实例',
      !isToolError(bound) && boundData?.id === 'pump-01' && boundData.instance.deviceName === (pump?.deviceName || 'Pump-01'),
    );

    // ---------- 5. 设备与遥测 ----------
    const devices = toolJson(await call('device.list'));
    const motor = devices?.devices?.find((item) => item.name === 'Motor-01');
    check(
      'device.list 包含 Motor-01 / Pump-01 / Tank-01',
      ['Motor-01', 'Pump-01', 'Tank-01'].every((name) => devices?.devices?.some((item) => item.name === name)),
    );

    const telemetry = await call('telemetry.query', { device: 'Motor-01', keys: ['rpm', 'temperature'], limit: 5 });
    const telemetryData = toolJson(telemetry);
    check(
      'telemetry.query 返回 rpm 与 temperature',
      !isToolError(telemetry)
        && telemetryData?.device?.name === 'Motor-01'
        && telemetryData.counts?.rpm > 0
        && telemetryData.counts?.temperature > 0
        && Array.isArray(telemetryData.telemetry?.rpm)
        && telemetryData.telemetry.rpm.length > 0,
    );
    check('telemetry.query 标注 TB 来源', typeof telemetryData?.source === 'string' && telemetryData.source.includes('8080'));

    const telemetryByUuid = await call('telemetry.query', {
      deviceId: motor?.id,
      keys: ['rpm'],
      limit: 3,
    });
    const telemetryByUuidData = toolJson(telemetryByUuid);
    check(
      'telemetry.query 支持设备 UUID',
      !isToolError(telemetryByUuid)
        && telemetryByUuidData?.device?.id === motor?.id
        && telemetryByUuidData.counts?.rpm > 0,
      toolText(telemetryByUuid).slice(0, 200),
    );

    const badKeys = await call('telemetry.query', { device: 'Motor-01', keys: ['rpm;drop table'] });
    check('telemetry.query 非法 key 被拒绝', isToolError(badKeys));
    const noDevice = await call('telemetry.query', { keys: ['rpm'] });
    check('telemetry.query 缺设备被拒绝', isToolError(noDevice));
    const badRange = await call('telemetry.query', {
      device: 'Motor-01',
      keys: ['rpm'],
      startTs: 2000,
      endTs: 1000,
    });
    check('telemetry.query 起止时间倒置被拒绝', isToolError(badRange));

    // ---------- 5b. M4 分析结果（只读） ----------
    const anaTrends = await call('analysis.query', { kind: 'trends' });
    const anaTrendsData = toolJson(anaTrends);
    check(
      'analysis.query trends 返回统计列表',
      !isToolError(anaTrends)
        && anaTrendsData?.ok === true
        && anaTrendsData.kind === 'trends'
        && Array.isArray(anaTrendsData.items)
        && typeof anaTrendsData.total === 'number'
        && (anaTrendsData.items.length === 0
          || (typeof anaTrendsData.items[0].watchId === 'string'
            && 'mean' in anaTrendsData.items[0]
            && typeof anaTrendsData.items[0].stale === 'boolean')),
      toolText(anaTrends).slice(0, 200),
    );
    const anaTrendsDemo = toolJson(await call('analysis.query', {
      kind: 'trends',
      device: 'Gov-Demo-01',
      key: 'gov_temperature',
    }));
    check(
      'analysis.query trends 支持 device + key 过滤',
      anaTrendsDemo?.ok === true
        && Array.isArray(anaTrendsDemo.items)
        && anaTrendsDemo.items.every((i) => i.device === 'Gov-Demo-01' && i.key === 'gov_temperature')
        && anaTrendsDemo.total === anaTrendsDemo.items.length,
    );
    const anaAlarms = await call('analysis.query', { kind: 'alarms', status: 'resolved', limit: 1 });
    const anaAlarmsData = toolJson(anaAlarms);
    check(
      'analysis.query alarms 支持 status + limit',
      !isToolError(anaAlarms)
        && anaAlarmsData?.ok === true
        && Array.isArray(anaAlarmsData.items)
        && anaAlarmsData.items.length <= 1
        && Array.isArray(anaAlarmsData.pending)
        && typeof anaAlarmsData.pendingCount === 'number'
        && typeof anaAlarmsData.active === 'number'
        && anaAlarmsData.items.every((a) => a.status === 'resolved'),
    );
    const anaEvents = await call('analysis.query', { kind: 'events', limit: 5 });
    const anaEventsData = toolJson(anaEvents);
    check(
      'analysis.query events 返回事件列表',
      !isToolError(anaEvents)
        && anaEventsData?.ok === true
        && Array.isArray(anaEventsData.items)
        && anaEventsData.items.length <= 5,
    );
    const anaNotifs = await call('analysis.query', { kind: 'notifications', limit: 5 });
    const anaNotifsData = toolJson(anaNotifs);
    check(
      'analysis.query notifications 返回通知列表',
      !isToolError(anaNotifs) && anaNotifsData?.ok === true && Array.isArray(anaNotifsData.items),
    );
    const anaBadKind = await call('analysis.query', { kind: 'config' });
    check('analysis.query 非法 kind 被拒绝', isToolError(anaBadKind));

    // ---------- 6. AI（mock + 无配置路径） ----------
    const mockConfig = {
      schemaVersion: 1,
      enabled: true,
      baseUrl: `http://127.0.0.1:${mock.port}/v1`,
      apiKey: '',
      model: 'mock-model',
      temperature: 0.2,
      maxTokens: 4096,
    };
    writeAiConfig(mockConfig);

    const aiScene = await call('ai.generateScene', {
      instruction: '增加一台冷却塔并用管道连接到储罐',
      sceneFile: 'factory.scene.json',
    });
    const aiSceneData = toolJson(aiScene);
    check(
      'ai.generateScene 返回 patch 与候选场景',
      !isToolError(aiScene)
        && aiSceneData?.type === 'scene'
        && aiSceneData.patch.length === 2
        && aiSceneData.candidate?.nodes?.some((node) => node.id === 'coolingtower01')
        && aiSceneData.validation?.valid === true,
      toolText(aiScene).slice(0, 300),
    );

    const aiBoard = await call('ai.generateBoard', {
      instruction: '生成一张 1920×1080 冷却系统监控大屏',
      sceneFile: 'factory.scene.json',
    });
    const aiBoardData = toolJson(aiBoard);
    check(
      'ai.generateBoard 返回 7 个 2D 组件',
      !isToolError(aiBoard) && aiBoardData?.ui?.components?.length === 7 && aiBoardData.ui.canvas?.width === 1920,
      toolText(aiBoard).slice(0, 300),
    );

    const aiScript = await call('ai.generateScript', {
      instruction: '转速超过 1200 时提示并高亮电机',
      sceneFile: 'factory.scene.json',
      context: { nodeId: 'motor01', trigger: { type: 'telemetry', key: 'rpm', op: 'gt', value: 1200 } },
      currentCode: '// 原脚本（验证上下文透传）',
    });
    const aiScriptData = toolJson(aiScript);
    check(
      'ai.generateScript 返回可校验脚本',
      !isToolError(aiScript)
        && aiScriptData?.type === 'script'
        && aiScriptData.code.includes('AI 生成（mock）')
        && aiScriptData.validation?.valid === true,
      toolText(aiScript).slice(0, 300),
    );

    const aiDiagnose = await call('ai.diagnose', {
      diagnostics: {
        errors: [{ path: '/nodes/0', message: 'rpm undefined' }],
        consoleErrors: [{ message: 'ctx.get returned undefined' }],
        scene: { id: 'factory-mvp' },
      },
    });
    const aiDiagnoseData = toolJson(aiDiagnose);
    check(
      'ai.diagnose 返回原因与建议',
      !isToolError(aiDiagnose)
        && Array.isArray(aiDiagnoseData?.causes)
        && aiDiagnoseData.causes.length >= 2
        && aiDiagnoseData.suggestions.length >= 2,
      toolText(aiDiagnose).slice(0, 300),
    );

    const stats = await mockStats();
    check('mock AI 收到 4 类能力调用', stats.stats.total >= 4, JSON.stringify(stats.stats.byCapability));

    writeAiConfig({ ...mockConfig, baseUrl: '' });
    const aiNoConfig = await call('ai.generateScene', {
      instruction: '无配置测试',
      sceneFile: 'factory.scene.json',
    });
    check(
      'AI 无配置返回清晰错误而非崩溃',
      isToolError(aiNoConfig) && toolText(aiNoConfig).includes('AI_NOT_CONFIGURED'),
      toolText(aiNoConfig).slice(0, 300),
    );
    const afterAiError = await call('scene.list');
    check('AI 错误后 MCP Server 仍可用', !isToolError(afterAiError) && toolJson(afterAiError)?.count >= 8);

    // 恢复 AI 配置，避免影响后续人工使用
    restoreAiSync();

    // ---------- 7. 运行状态 / 模型 ----------
    const status = await call('runtime.status');
    const statusData = toolJson(status);
    check(
      'runtime.status 三项服务可达',
      !isToolError(status)
        && statusData?.services?.studio?.ok === true
        && statusData.services.viewer?.ok === true
        && statusData.services.tb?.ok === true,
      toolText(status).slice(0, 300),
    );
    const models = toolJson(await call('model.list'));
    check(
      'model.list 包含 duck.glb 与 robot.glb',
      Array.isArray(models?.models)
        && ['duck.glb', 'robot.glb'].every((name) => models.models.some((model) => model.name === name)),
    );

    // ---------- 8. 审计日志 ----------
    const auditText = fs.readFileSync(AUDIT_PATH, 'utf8');
    const lines = auditText.trim().split('\n').filter(Boolean).map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    });
    const validLines = lines.filter(Boolean);
    check('审计日志逐行 JSON 且数量 ≥ 20', validLines.length >= 20 && validLines.length === lines.length, `${validLines.length} 行`);
    check(
      '审计覆盖 4 类写工具',
      ['scene.create', 'scene.update', 'scene.publish', 'twin.bindInstance'].every((name) => validLines.some((line) => line.tool === name)),
    );
    check(
      '审计同时记录成功与拒绝',
      validLines.some((line) => line.phase === 'finish' && line.ok === true)
        && validLines.some((line) => line.phase === 'finish' && line.ok === false),
    );
    check(
      '审计写入身份与租户（default / mcp-service）',
      validLines.every((line) => line.tenantId === 'default')
        && validLines.every((line) => typeof line.actor === 'string' && line.actor.startsWith('mcp-service')),
      JSON.stringify({ tenantId: validLines[0]?.tenantId, actor: validLines[0]?.actor }),
    );
    check('审计不含 token 明文', !auditText.includes(TOKEN));
    check('审计不含脚本源码', !auditText.includes('ctx.get('));
    const createStarts = validLines
      .map((line, index) => ({ line, index }))
      .filter(({ line }) => line.tool === 'scene.create' && line.phase === 'start');
    const createFinishes = validLines
      .map((line, index) => ({ line, index }))
      .filter(({ line }) => line.tool === 'scene.create' && line.phase === 'finish' && line.ok === true);
    check(
      '写操作先写 start 再写 finish',
      createStarts.length > 0
        && createFinishes.length > 0
        && createStarts[0].index < createFinishes[createFinishes.length - 1].index,
    );
    const createSummary = validLines.find((line) => line.tool === 'scene.create' && line.phase === 'start' && line.args?.scene?.nodes);
    check(
      '审计仅记录场景摘要（节点数/组件数）',
      Boolean(createSummary)
        && typeof createSummary.args.scene.nodes === 'number'
        && !Array.isArray(createSummary.args.scene.nodes)
        && !Array.isArray(createSummary.args.scene.components),
    );

    // ---------- 9. 稳定性 ----------
    const finalList = await client.listTools();
    check('全部错误路径后 Server 仍可枚举工具', (finalList.tools || []).length === tools.length);
    check('MCP stderr 无启动失败', !stderr.includes('启动失败') && !stderr.includes('UnhandledPromiseRejection'), stderr.slice(-300));
    check(
      'MCP stderr 显示 Bearer 身份（服务密钥）',
      /identity=mcp-service@service role=editor tenant=default/.test(stderr),
      stderr.split('\n').find((line) => line.includes('identity=')) || stderr.slice(-300),
    );
    check('临时场景已写入且可被验证（清理前）', exists(path.join(PUBLIC_SCENES, TEMP_FILE)) && exists(path.join(DIST_SCENES, TEMP_FILE)));
  } finally {
    await client.close().catch(() => {});
    if (mock && mock.child) mock.child.kill();
    restoreAiSync();
    cleanupTemp();
    cleaned = true;
  }

  // 清理后再断言一次
  check('临时场景文件已清理', !exists(path.join(PUBLIC_SCENES, TEMP_FILE)) && !exists(path.join(DIST_SCENES, TEMP_FILE)));
  const restoredAiBytes = fs.existsSync(AI_CONFIG) ? fs.readFileSync(AI_CONFIG) : null;
  check(
    'AI 配置已恢复（逐字节一致）',
    aiOriginal !== null
      ? Boolean(restoredAiBytes) && aiOriginal.equals(restoredAiBytes)
      : !aiHadConfig && restoredAiBytes === null,
  );

  console.log(`\n[verify-mcp] PASS ${passed} / ${passed + failures.length}`);
  if (failures.length) {
    console.log('[verify-mcp] 失败项：');
    for (const failure of failures) {
      console.log(` - ${failure.name}${failure.detail ? `：${failure.detail}` : ''}`);
    }
    process.exit(1);
  }
  console.log(`[verify-mcp] 审计日志：${AUDIT_PATH}`);
  process.exit(0);
}

main().catch((err) => {
  console.error('[verify-mcp] 运行失败：', err && err.stack ? err.stack : err);
  cleanupAllSync();
  process.exit(1);
});
