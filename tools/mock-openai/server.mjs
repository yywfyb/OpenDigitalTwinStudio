// P3-AI 测试用本地 Mock OpenAI 服务：不访问外网，按 DT-AI-CAPABILITY 返回固定样例。
// 仅用于 tools/verify/verify-ai.mjs；真实使用请配置自己的 OpenAI 兼容服务。
import http from 'node:http';

const PORT = Number(process.env.MOCK_OPENAI_PORT ?? 5299);
const HOST = '127.0.0.1';
const stats = { total: 0, byCapability: {}, startedAt: new Date().toISOString(), lastCapability: null };

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS });
  res.end(JSON.stringify(data));
}

function readBody(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function detectCapability(messages) {
  for (const message of messages || []) {
    if (message?.role !== 'system') continue;
    const match = /DT-AI-CAPABILITY:\s*([a-z]+)/i.exec(String(message.content || ''));
    if (match) return match[1].toLowerCase();
  }
  const user = (messages || []).find((m) => m.role === 'user')?.content || '';
  if (user.includes('大屏')) return 'screen';
  if (user.includes('脚本')) return 'script';
  if (user.includes('诊断')) return 'diagnose';
  return 'scene';
}

function extractScene(userText) {
  const marker = '当前 scene.json：';
  const index = String(userText).indexOf(marker);
  if (index < 0) return null;
  const jsonText = String(userText).slice(index + marker.length).trim();
  try {
    return JSON.parse(jsonText);
  } catch {
    return null;
  }
}

function sceneResult(messages) {
  const userText = (messages || []).filter((m) => m.role === 'user').map((m) => m.content).join('\n');
  const scene = extractScene(userText);
  const nodes = Array.isArray(scene?.nodes) ? scene.nodes : [];
  const hasCoolingTower = nodes.some((n) => n?.id === 'coolingtower01');
  const patch = [];
  if (!hasCoolingTower) {
    patch.push({
      op: 'add',
      path: '/nodes/-',
      value: {
        id: 'coolingtower01',
        name: '冷却塔（AI mock）',
        kind: 'procedural.tank',
        transform: {
          position: [-12.5, 0, 8],
          rotation: [0, 0, 0],
          scaling: [1.15, 1.6, 1.15],
        },
        params: {
          platform: [9, 9],
        },
      },
    });
    patch.push({
      op: 'add',
      path: '/nodes/-',
      value: {
        id: 'pipe-cooling01',
        name: '冷却塔回水管（AI mock）',
        kind: 'procedural.pipe',
        params: {
          radius: 0.17,
          points: [
            [13, 3.2, 0],
            [8, 3.2, 4.5],
            [-3, 3.2, 7],
            [-11.2, 3.2, 8],
          ],
        },
      },
    });
  }
  return {
    type: 'scene',
    summary: hasCoolingTower
      ? '场景中已存在 coolingtower01，未重复添加（mock）'
      : '已新增冷却塔 coolingtower01，并用回水管连接到 Tank-01（mock 样例）',
    patch,
  };
}

function screenResult() {
  return {
    type: 'ui',
    summary: '已生成 1920×1080 工业冷却系统监控大屏（mock 样例）',
    ui: {
      canvas: { width: 1920, height: 1080, mode: 'screen', background: '#05080f', backgroundAlpha: 1, fit: 'contain' },
      components: [
        {
          id: 'ai-title',
          type: 'text',
          x: 60,
          y: 34,
          w: 1000,
          h: 64,
          zIndex: 20,
          style: { background: 'transparent', borderWidth: 0, padding: 0 },
          config: { text: 'OpenDigitalTwinStudio · 冷却系统实时监控（AI mock）', fontSize: 30, color: '#eaf6ff', bold: true, align: 'left' },
        },
        {
          id: 'ai-metric-rpm',
          type: 'metric',
          x: 60,
          y: 124,
          w: 300,
          h: 140,
          zIndex: 10,
          style: { background: 'rgba(10,20,34,.86)', borderColor: '#1e3a52', borderWidth: 1, borderRadius: 10, padding: 14 },
          config: { title: '1# 电机转速', unit: 'rpm', precision: 0, fontSize: 40, color: '#4fd1ff' },
          bindings: [{ entity: 'Motor-01', key: 'rpm', unit: 'rpm', color: '#4fd1ff' }],
        },
        {
          id: 'ai-metric-level',
          type: 'metric',
          x: 390,
          y: 124,
          w: 300,
          h: 140,
          zIndex: 10,
          style: { background: 'rgba(10,20,34,.86)', borderColor: '#1e3a52', borderWidth: 1, borderRadius: 10, padding: 14 },
          config: { title: '3# 储罐液位', unit: '%', precision: 1, fontSize: 40, color: '#4ade80' },
          bindings: [{ entity: 'Tank-01', key: 'level', unit: '%', color: '#4ade80' }],
        },
        {
          id: 'ai-gauge-temp',
          type: 'echarts.gauge',
          x: 60,
          y: 300,
          w: 360,
          h: 300,
          zIndex: 10,
          style: { background: 'rgba(10,20,34,.86)', borderColor: '#1e3a52', borderWidth: 1, borderRadius: 10, padding: 10 },
          config: { title: '1# 电机温度', min: 0, max: 120, unit: '°C' },
          bindings: [{ entity: 'Motor-01', key: 'temperature', label: '温度', unit: '°C', color: '#ffb454' }],
        },
        {
          id: 'ai-line-rpm',
          type: 'echarts.line',
          x: 450,
          y: 300,
          w: 900,
          h: 300,
          zIndex: 10,
          style: { background: 'rgba(10,20,34,.86)', borderColor: '#1e3a52', borderWidth: 1, borderRadius: 10, padding: 10 },
          config: { title: '转速趋势（实时）', smooth: true, area: true, showLegend: true, maxPoints: 60 },
          bindings: [
            { entity: 'Motor-01', key: 'rpm', label: '1# 电机', unit: 'rpm', color: '#4fd1ff' },
            { entity: 'Pump-01', key: 'rpm', label: '2# 循环泵', unit: 'rpm', color: '#ffb454' },
          ],
        },
        {
          id: 'ai-progress-level',
          type: 'progress',
          x: 60,
          y: 650,
          w: 540,
          h: 120,
          zIndex: 10,
          style: { background: 'rgba(10,20,34,.86)', borderColor: '#1e3a52', borderWidth: 1, borderRadius: 10, padding: 16 },
          config: { title: '3# 储罐液位', max: 100, height: 14, color: '#4ade80' },
          bindings: [{ entity: 'Tank-01', key: 'level', label: '液位', unit: '%', color: '#4ade80' }],
        },
        {
          id: 'ai-metric-tower',
          type: 'metric',
          x: 630,
          y: 650,
          w: 300,
          h: 120,
          zIndex: 10,
          style: { background: 'rgba(10,20,34,.86)', borderColor: '#1e3a52', borderWidth: 1, borderRadius: 10, padding: 14 },
          config: { title: '冷却塔出水温度', unit: '°C', precision: 1, fontSize: 38, color: '#ffb454' },
          bindings: [{ entity: 'Tank-01', key: 'temperature', unit: '°C', color: '#ffb454' }],
        },
      ],
    },
  };
}

function scriptContent() {
  return `// AI 生成（mock）· 转速联动提示
const rpm = ctx.get('Motor-01', 'rpm');
if (rpm == null) {
  ctx.toast('未获取到 Motor-01 转速', 'warning');
} else {
  ctx.log('当前 Motor-01 转速', rpm);
  ctx.highlight('motor01', { color: '#4fd1ff', ttlMs: 1500 });
  if (Number(rpm) > 1200) {
    ctx.toast('电机转速偏高：' + rpm + ' rpm', 'warning');
  }
}`;
}

function diagnosisResult(messages) {
  const text = (messages || []).filter((m) => m.role === 'user').map((m) => m.content).join('\n');
  const hasErrors = /"(errors|consoleErrors)"\s*:\s*\[\s*\{/.test(text);
  return {
    type: 'diagnosis',
    summary: hasErrors
      ? '检测到错误记录：可能与事件脚本访问空遥测值或节点 id 不匹配有关（mock 分析）'
      : '未发现阻断性错误；存在若干可优化项（mock 分析）',
    severity: hasErrors ? 'error' : 'warning',
    causes: [
      '脚本或事件动作引用了不存在/尚未上报的遥测 key，运行时会得到 undefined。',
      '绑定 target.node 指向的节点可能已被重命名或删除。',
    ],
    suggestions: [
      '在脚本中先对 ctx.get() 结果判空，再执行计算或提示。',
      '打开右侧「校验」面板，按问题路径修复节点/组件 id，再保存。',
      '对关键事件增加 ctx.log，复现一次后查看事件日志摘要。',
    ],
    refs: ['Motor-01', 'Tank-01'],
  };
}

function contentFor(capability, messages) {
  if (capability === 'script') return scriptContent();
  if (capability === 'diagnose') return JSON.stringify(diagnosisResult(messages));
  if (capability === 'screen') return JSON.stringify(screenResult());
  return JSON.stringify(sceneResult(messages));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS_HEADERS);
    res.end();
    return;
  }
  if (url.pathname === '/health' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, service: 'mock-openai', stats });
  }
  if (url.pathname === '/debug/stats' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, stats });
  }
  if (url.pathname === '/debug/reset' && req.method === 'POST') {
    stats.total = 0;
    stats.byCapability = {};
    stats.lastCapability = null;
    return sendJson(res, 200, { ok: true });
  }
  if (url.pathname !== '/v1/chat/completions' || req.method !== 'POST') {
    return sendJson(res, 404, { ok: false, error: 'mock endpoint not found' });
  }
  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    return sendJson(res, 400, { error: { message: 'invalid body' } });
  }
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const capability = detectCapability(messages);
  stats.total += 1;
  stats.byCapability[capability] = (stats.byCapability[capability] || 0) + 1;
  stats.lastCapability = capability;
  const content = contentFor(capability, messages);
  console.log(`[mock-openai] #${stats.total} capability=${capability} model=${body.model || '-'}`);
  sendJson(res, 200, {
    id: `chatcmpl-mock-${stats.total}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: body.model || 'mock-model',
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content },
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 120, completion_tokens: 260, total_tokens: 380 },
  });
});

server.listen(PORT, HOST, () => {
  const actual = server.address().port;
  console.log(`[mock-openai] listening http://${HOST}:${actual}`);
  console.log(`MOCK_OPENAI_READY ${actual}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  });
}
