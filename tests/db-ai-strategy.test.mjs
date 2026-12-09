import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createDatabase } from '../src/db/database.mjs';
import {
  DEFAULT_STRATEGY_CONFIG,
  FEEDBACK_TAGS,
  IMMUTABLE_LAWS,
  STRATEGY_BOUNDS,
  computeStrategyDiff,
  validateAndClampStrategyPatch
} from '../src/ai/strategy-schema.mjs';
import { createAppServer } from '../src/server.mjs';
import { divine } from '../src/core/divine.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKSPACE_ROOT = join(HERE, '..', '..');
const TEMP_DIR = join(WORKSPACE_ROOT, 'temp', 'verifier-p3');

/**
 * 清理指定 SQLite 数据库及其 WAL/SHM 附属文件。
 * @param {string} dbPath 数据库文件路径
 */
function cleanupDbFiles(dbPath) {
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${dbPath}${suffix}`;
    if (existsSync(file)) rmSync(file, { force: true });
  }
}

/**
 * 启动本地 OpenAI-Compatible Mock 服务器，支持普通 JSON 与真实 SSE 分片流式响应。
 * @param {(body: object, req: import('node:http').IncomingMessage) => { content?: string, chunks?: string[] }} handler 请求处理回调
 * @returns {Promise<{ url: string, baseUrl: string, requests: Array<{ path: string, headers: object, body: object }>, close: () => Promise<void> }>} Mock 服务句柄
 */
async function startMockOpenAiServer(handler) {
  const requests = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw ? JSON.parse(raw) : {};
      requests.push({ path: req.url, headers: req.headers, body });

      const result = handler(body, req);
      const model = body.model || 'mock-yijing-gpt';

      if (body.stream) {
        const parts = result.chunks || [result.content || ''];
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive'
        });
        let idx = 0;
        const sendNext = () => {
          if (idx < parts.length) {
            const payload = {
              id: `chatcmpl-mock-${Date.now()}`,
              object: 'chat.completion.chunk',
              model,
              choices: [{ index: 0, delta: { content: parts[idx] }, finish_reason: null }]
            };
            res.write(`data: ${JSON.stringify(payload)}\n\n`);
            idx += 1;
            setTimeout(sendNext, 15);
            return;
          }
          const finalPayload = {
            id: `chatcmpl-mock-done`,
            object: 'chat.completion.chunk',
            model,
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 180, completion_tokens: 96, total_tokens: 276 }
          };
          res.write(`data: ${JSON.stringify(finalPayload)}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
        };
        sendNext();
        return;
      }

      const responsePayload = {
        id: `chatcmpl-mock-${Date.now()}`,
        object: 'chat.completion',
        model,
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: result.content || '' },
            finish_reason: 'stop'
          }
        ],
        usage: { prompt_tokens: 160, completion_tokens: 88, total_tokens: 248 }
      };
      const out = JSON.stringify(responsePayload);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(out)
      });
      res.end(out);
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () => new Promise((resolve) => {
      server.closeIdleConnections?.();
      server.close(resolve);
    })
  };
}

/**
 * 在随机空闲端口启动注入独立 SQLite 路径的 App Server。
 * @param {string} dbPath 独立临时数据库路径
 * @returns {Promise<{ server: import('node:http').Server, baseUrl: string, close: () => Promise<void> }>} 服务句柄
 */
async function startAppWithDb(dbPath) {
  const server = createAppServer({ dbPath });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    server,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

/**
 * 解析标准 SSE 响应流为事件数组。
 * @param {Response} response Fetch 响应对象
 * @returns {Promise<Array<{ event: string, data: any }>>} 解析后的事件列表
 */
async function consumeSseEvents(response) {
  const text = await response.text();
  const events = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    let eventName = 'message';
    const dataLines = [];
    for (const line of trimmed.split(/\r?\n/)) {
      if (line.startsWith('event:')) eventName = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
    const rawData = dataLines.join('\n');
    let parsed = rawData;
    try {
      parsed = JSON.parse(rawData);
    } catch {
      parsed = rawData;
    }
    events.push({ event: eventName, data: parsed });
  }
  return events;
}

test('门禁1：原生 SQLite 6表建库、CRUD、外键级联删除、重启持久化、密钥脱敏与旧数据迁入', async (t) => {
  mkdirSync(TEMP_DIR, { recursive: true });
  const dbPath = join(TEMP_DIR, `gate1-${process.pid}-${Date.now()}.db`);
  cleanupDbFiles(dbPath);

  let db = createDatabase(dbPath);
  let app = null;
  t.after(async () => {
    try {
      db?.close();
    } catch {
      // ignore already closed
    }
    if (app) await app.close();
    cleanupDbFiles(dbPath);
  });

  const rawInspect = new DatabaseSync(dbPath);
  const tableRows = rawInspect.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
  rawInspect.close();
  const tableNames = tableRows.map((r) => r.name);
  for (const expected of ['readings', 'ai_interpretations', 'verifications', 'strategy_profiles', 'optimization_runs', 'ai_configs']) {
    assert.ok(tableNames.includes(expected), `SQLite 必须建齐表 ${expected}，实际表：${tableNames.join(', ')}`);
  }

  const initialStrategy = db.getActiveStrategy();
  assert.ok(initialStrategy, '建库后必须自动初始化激活策略');
  assert.equal(initialStrategy.version, 1, '初始策略版本应为 v1');

  const chart1 = divine({
    mode: 'liuyao',
    method: 'manual',
    lines: [8, 6, 7, 7, 7, 7],
    question: '门禁1持久化测试-遁之姤',
    category: 'health',
    ganzhiOverride: { monthBranch: '申', dayGanZhi: '戊午' }
  });
  const chart2 = divine({
    mode: 'meihua',
    method: 'numbers',
    numbers: [1, 1, 3],
    question: '门禁1级联删除测试-乾之履',
    category: 'wealth'
  });

  db.saveReading(chart1, initialStrategy.id);
  db.saveReading(chart2, initialStrategy.id);

  db.saveInterpretation({
    chartId: chart1.chartId,
    role: 'assistant',
    content: '初爻与二爻回头克之象，宜重调养。',
    providerName: 'mock-openai',
    model: 'mock-gpt',
    strategyVersionId: initialStrategy.id,
    usage: { total_tokens: 120 }
  });
  db.saveInterpretation({
    chartId: chart2.chartId,
    role: 'assistant',
    content: '乾坤无互，互其变卦风火家人。',
    providerName: 'mock-openai',
    model: 'mock-gpt',
    strategyVersionId: initialStrategy.id
  });

  db.upsertVerification(chart1.chartId, {
    outcome: 'accurate',
    accuracyScore: 5,
    timingMatch: 'exact',
    actualEvent: '次周复查印证',
    feedbackTags: ['用神准确', '应期准确'],
    userNotes: '完全符合古法判断'
  });
  db.upsertVerification(chart2.chartId, {
    outcome: 'partial',
    accuracyScore: 3,
    timingMatch: 'late',
    actualEvent: '签约推迟一周',
    feedbackTags: ['应期偏晚'],
    userNotes: '方向对但时间晚'
  });

  const v2Created = db.createStrategyVersion({
    name: '测试修订版 v2',
    config: {
      ...DEFAULT_STRATEGY_CONFIG,
      liuyaoWeights: { ...DEFAULT_STRATEGY_CONFIG.liuyaoWeights, xunkongPenalty: 1.4 }
    },
    changeSummary: '测试上调空亡权重',
    rationale: '门禁1策略 CRUD 校验',
    evidenceChartIds: [chart1.chartId],
    createdBy: 'verifier',
    parentVersionId: initialStrategy.id,
    activate: false
  });
  assert.equal(v2Created.version, 2, '新建策略版本应自增为 v2');

  const optRun = db.createOptimizationRun({
    triggerType: 'manual',
    analyzerMode: 'statistical',
    sampleCount: 2,
    metrics: { verifiedCount: 2 },
    diagnosisMarkdown: '测试诊断',
    proposedConfig: v2Created.config,
    diff: computeStrategyDiff(DEFAULT_STRATEGY_CONFIG, v2Created.config),
    rationale: '测试记录',
    evidenceChartIds: [chart1.chartId],
    status: 'proposed'
  });
  assert.ok(optRun.id, 'optimization_runs 创建应返回 id');

  const secretKey = 'sk-super-secret-verify-key-9876543210';
  const savedCfg = db.upsertAiConfig({
    name: '门禁1密钥配置',
    provider: 'openai',
    baseUrl: 'http://127.0.0.1:19999/v1',
    apiKey: secretKey,
    model: 'gpt-4o-mini',
    temperature: 0.3,
    maxTokens: 1200,
    isActive: true
  });
  assert.ok(savedCfg.id, 'ai_configs 创建应返回 id');

  const maskedList = db.listAiConfigs();
  assert.equal(maskedList.length, 1);
  assert.ok(!JSON.stringify(maskedList).includes(secretKey), 'listAiConfigs 严禁泄露明文 API Key');
  assert.equal(maskedList[0].hasApiKey, true, 'listAiConfigs 必须标明 hasApiKey=true');
  assert.ok(maskedList[0].apiKey.includes('****') || maskedList[0].apiKeyMasked?.includes('****'), '脱敏 API Key 应含掩码符号');

  const maskedValue = maskedList[0].apiKey;
  db.upsertAiConfig({
    id: savedCfg.id,
    name: '门禁1密钥配置',
    provider: 'openai',
    baseUrl: 'http://127.0.0.1:19999/v1',
    apiKey: '',
    model: 'gpt-4.1-mini',
    temperature: 0.25,
    maxTokens: 1500,
    isActive: true
  });
  let activeSecret = db.getActiveAiConfig({ includeSecret: true });
  assert.equal(activeSecret.apiKey, secretKey, '编辑配置 apiKey 留空时必须保留数据库原明文密钥');
  assert.equal(activeSecret.model, 'gpt-4.1-mini', '其余字段应正常更新');

  db.upsertAiConfig({
    id: savedCfg.id,
    name: '门禁1密钥配置',
    provider: 'openai',
    baseUrl: 'http://127.0.0.1:19999/v1',
    apiKey: maskedValue,
    model: 'gpt-4.1',
    temperature: 0.2,
    maxTokens: 1600,
    isActive: true
  });
  activeSecret = db.getActiveAiConfig({ includeSecret: true });
  assert.equal(activeSecret.apiKey, secretKey, '编辑配置回传脱敏掩码时必须保留数据库原明文密钥');

  db.deleteReading(chart2.chartId);
  assert.equal(db.getReading(chart2.chartId), null, '删除 readings 后查无此盘');
  assert.equal(db.listInterpretations(chart2.chartId).length, 0, '外键级联删除必须清空关联 ai_interpretations');

  db.close();

  db = createDatabase(dbPath);
  const reloaded = db.getReading(chart1.chartId);
  assert.ok(reloaded, '关闭重开数据库后 readings 必须 100% 保留');
  assert.equal(reloaded.verification.outcome, 'accurate', '关闭重开后 verifications 必须保留');
  assert.equal(reloaded.interpretations.length, 1, '关闭重开后 ai_interpretations 必须保留');
  assert.equal(db.listStrategies().length, 2, '关闭重开后 strategy_profiles 必须保留');
  assert.equal(db.listOptimizationRuns().length, 1, '关闭重开后 optimization_runs 必须保留');
  assert.equal(db.getActiveAiConfig({ includeSecret: true }).apiKey, secretKey, '关闭重开后 ai_configs 与原密钥必须保留');
  db.close();
  db = null;

  app = await startAppWithDb(dbPath);

  const legacyChart = divine({
    mode: 'zhouyi',
    method: 'manual',
    lines: [7, 7, 7, 7, 7, 7],
    question: '旧版 localStorage 迁移记录'
  });
  const importRes = await fetch(`${app.baseUrl}/api/readings/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      items: [
        {
          savedAt: new Date().toISOString(),
          chart: legacyChart,
          verifyStatus: '已验·吻合',
          verifyNote: '从旧 localStorage 迁移并映射为 accurate'
        }
      ]
    })
  });
  assert.equal(importRes.status, 200, 'POST /api/readings/import 应返回 200');
  const readImported = await fetch(`${app.baseUrl}/api/readings/${encodeURIComponent(legacyChart.chartId)}`);
  assert.equal(readImported.status, 200, '迁入记录应可通过 GET /api/readings/:chartId 查询');
  const importedDetail = await readImported.json();
  assert.equal(importedDetail.chart.question, '旧版 localStorage 迁移记录');
  assert.equal(importedDetail.verification?.outcome, 'accurate', '旧 localStorage verifyStatus=已验·吻合 必须映射为 accurate');
  assert.ok(importedDetail.verification?.userNotes.includes('localStorage'), '旧 localStorage verifyNote 必须迁入 userNotes');

  const apiConfigsRes = await fetch(`${app.baseUrl}/api/ai/configs`);
  assert.equal(apiConfigsRes.status, 200);
  const apiConfigsText = await apiConfigsRes.text();
  assert.ok(!apiConfigsText.includes(secretKey), 'HTTP GET /api/ai/configs 绝不可泄露明文密钥');
});

test('门禁2：真实 HTTP OpenAI-Compatible Mock 服务接入、普通与 SSE 流式解卦及同盘多轮追问', async (t) => {
  mkdirSync(TEMP_DIR, { recursive: true });
  const dbPath = join(TEMP_DIR, `gate2-${process.pid}-${Date.now()}.db`);
  cleanupDbFiles(dbPath);

  const mockAi = await startMockOpenAiServer((body) => {
    const allText = (body.messages || []).map((m) => `${m.role}:${m.content}`).join('\n');
    if (allText.includes('ping') || allText.includes('连通') || (body.max_tokens && body.max_tokens <= 32 && body.messages.length <= 2)) {
      return { content: 'PONG-易学AI连通正常' };
    }
    if (allText.includes('推迟到下月签约')) {
      return {
        content: '【同盘续断·一事不二占】仍守原盘天山遁之天风姤，不必重占。若推迟至下月酉金旺相之期，可缓午火回头克之势。',
        chunks: [
          '【同盘续断·一事不二占】',
          '仍守原盘天山遁之天风姤，不必重占。',
          '若推迟至下月酉金旺相之期，可缓午火回头克之势。'
        ]
      };
    }
    if (body.stream) {
      return {
        chunks: [
          '### 一、结论总纲\n此卦天山遁之天风姤，',
          '二爻世爻午火化回头克，宜守不宜躁进。\n\n',
          '### 二、流式依据\n严格依据排盘干支与策略规则推演。'
        ]
      };
    }
    return {
      content: '### 一、结论总纲\n天山遁之天风姤，二爻动化丑土或午火回头克，切忌冒进。\n### 二、建议\n静观待时，谨防空破。'
    };
  });
  const app = await startAppWithDb(dbPath);
  t.after(async () => {
    await app.close();
    await mockAi.close();
    cleanupDbFiles(dbPath);
  });

  const apiKey = 'sk-mock-live-test-key-002';
  const createCfgRes = await fetch(`${app.baseUrl}/api/ai/configs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: '本地Mock OpenAI',
      provider: 'openai',
      baseUrl: mockAi.baseUrl,
      apiKey,
      model: 'mock-yijing-v1',
      temperature: 0.3,
      maxTokens: 1200,
      isActive: true
    })
  });
  assert.equal(createCfgRes.status, 200, 'POST /api/ai/configs 应成功保存配置');

  const testRes = await fetch(`${app.baseUrl}/api/ai/test`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({})
  });
  assert.equal(testRes.status, 200);
  const testData = await testRes.json();
  assert.equal(testData.ok, true, `AI 连通性测试应成功，实得: ${JSON.stringify(testData)}`);
  assert.ok(typeof testData.latencyMs === 'number' && testData.latencyMs >= 0, '应返回有效毫秒延迟');

  const divineRes = await fetch(`${app.baseUrl}/api/divine`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: 'liuyao',
      method: 'manual',
      lines: [8, 6, 7, 7, 7, 7],
      question: '门禁2测试：本月签约合作能否顺利？',
      category: 'wealth',
      ganzhiOverride: { monthBranch: '申', dayGanZhi: '戊午' }
    })
  });
  assert.equal(divineRes.status, 200);
  const chart = await divineRes.json();
  assert.ok(chart.chartId);
  assert.equal(chart.strategy.version, 1, '默认排盘应附带当前激活策略 v1');

  const reqCountBeforeNonStream = mockAi.requests.length;
  const nonStreamRes = await fetch(`${app.baseUrl}/api/ai/interpret`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chartId: chart.chartId, stream: false })
  });
  assert.equal(nonStreamRes.status, 200);
  const nonStreamData = await nonStreamRes.json();
  assert.ok(nonStreamData.interpretation.includes('天山遁'), '非流式解卦应返回 AI 内容');
  assert.equal(nonStreamData.usedFallback, false, '有可用 Mock AI 时不应回退到本地兜底');

  const sentNonStream = mockAi.requests[reqCountBeforeNonStream];
  const promptDump = JSON.stringify(sentNonStream.body.messages);
  assert.ok(promptDump.includes('天山遁') && promptDump.includes('天风姤'), '发给 AI 的提示词必须注入精确本变卦名');
  assert.ok(promptDump.includes('戊午') && promptDump.includes('申'), '发给 AI 的提示词必须注入精确日辰月建');
  assert.ok(promptDump.includes('策略') || promptDump.includes('铁律') || promptDump.includes('v1'), '提示词必须注入当前策略规则与古法铁律');

  const streamRes = await fetch(`${app.baseUrl}/api/ai/interpret`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chartId: chart.chartId, stream: true })
  });
  assert.equal(streamRes.status, 200);
  assert.ok((streamRes.headers.get('content-type') || '').includes('text/event-stream'), 'stream:true 必须返回 text/event-stream');
  const sseEvents = await consumeSseEvents(streamRes);
  const deltaEvents = sseEvents.filter((e) => e.event === 'delta');
  const doneEvent = sseEvents.find((e) => e.event === 'done');
  assert.ok(deltaEvents.length >= 2, `SSE 必须逐块返回多个 delta 分片，实得 ${deltaEvents.length}`);
  assert.ok(doneEvent, 'SSE 必须以 done 事件结束');
  const joinedDelta = deltaEvents.map((e) => e.data.text || '').join('');
  assert.ok(joinedDelta.includes('天山遁之天风姤') && joinedDelta.includes('流式依据'), 'SSE 分片拼接文本必须完整');

  const reqCountBeforeFollowUp = mockAi.requests.length;
  const followUpRes = await fetch(`${app.baseUrl}/api/ai/interpret`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chartId: chart.chartId,
      followUpQuestion: '若推迟到下月签约如何？',
      stream: false
    })
  });
  assert.equal(followUpRes.status, 200);
  const followUpData = await followUpRes.json();
  assert.ok(followUpData.interpretation.includes('同盘续断'), '追问应返回针对追问的续断回复');

  const followUpSent = mockAi.requests[reqCountBeforeFollowUp];
  const followUpMsgsJson = JSON.stringify(followUpSent.body.messages);
  assert.ok(followUpMsgsJson.includes('推迟到下月签约'), '追问必须发送用户追问内容');
  assert.ok(followUpMsgsJson.includes('流式依据') || followUpMsgsJson.includes('静观待时'), '追问必须携带历史 AI 解卦上下文');

  const readingsListRes = await fetch(`${app.baseUrl}/api/readings`);
  const readingsList = await readingsListRes.json();
  assert.equal(readingsList.total, 1, '同盘追问严守“一事不二占”，不得新增重复卦盘');

  const readingDetailRes = await fetch(`${app.baseUrl}/api/readings/${encodeURIComponent(chart.chartId)}`);
  const readingDetail = await readingDetailRes.json();
  assert.ok(readingDetail.interpretations.length >= 4, `数据库应完整持久化初解、流式解、追问与续断（实得 ${readingDetail.interpretations.length} 条）`);
  assert.ok(
    readingDetail.interpretations.some((item) => item.role === 'user' && item.content.includes('推迟到下月签约')),
    '数据库应留存用户追问记录'
  );

  const exportRes = await fetch(`${app.baseUrl}/api/export-html`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chartId: chart.chartId })
  });
  assert.equal(exportRes.status, 200, '按 chartId 导出卷宗 HTML 应返回 200');
  const exportHtml = await exportRes.text();
  assert.ok(exportHtml.includes('天山遁') && exportHtml.includes('同盘续断'), '导出卷宗 HTML 应自动嵌入库中 AI 解卦对话记录');
});

test('门禁2B：无外部 AI 配置时显式本地策略兜底解卦（allowLocalFallback）', async (t) => {
  mkdirSync(TEMP_DIR, { recursive: true });
  const dbPath = join(TEMP_DIR, `gate2b-${process.pid}-${Date.now()}.db`);
  cleanupDbFiles(dbPath);
  const app = await startAppWithDb(dbPath);
  t.after(async () => {
    await app.close();
    cleanupDbFiles(dbPath);
  });

  const dRes = await fetch(`${app.baseUrl}/api/divine`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: 'meihua',
      method: 'numbers',
      numbers: [1, 1, 3],
      question: '离线兜底测试-梅花纯乾'
    })
  });
  const chart = await dRes.json();
  const fbRes = await fetch(`${app.baseUrl}/api/ai/interpret`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chartId: chart.chartId, allowLocalFallback: true, stream: false })
  });
  assert.equal(fbRes.status, 200);
  const fbData = await fbRes.json();
  assert.equal(fbData.usedFallback, true, '无外部密钥且开启 allowLocalFallback 时应标记 usedFallback=true');
  assert.ok(fbData.interpretation.includes('乾为天') || fbData.interpretation.includes('体卦'), '本地规则兜底解卦应基于真实盘面生成');
});

test('门禁3：离线统计优化、AI 驱动优化 + 安全越界护栏裁剪、生效影响排盘解卦与一键回滚', async (t) => {
  mkdirSync(TEMP_DIR, { recursive: true });
  const dbPath = join(TEMP_DIR, `gate3-${process.pid}-${Date.now()}.db`);
  cleanupDbFiles(dbPath);

  assert.ok(Array.isArray(IMMUTABLE_LAWS) && IMMUTABLE_LAWS.length >= 4, '应明示不可篡改古法铁律');
  assert.ok(FEEDBACK_TAGS.includes('应期偏晚') && FEEDBACK_TAGS.includes('忽视空破') && FEEDBACK_TAGS.includes('断语含糊'));

  const clampCheck = validateAndClampStrategyPatch(DEFAULT_STRATEGY_CONFIG, {
    hexagrams: { 1: 'attempt-tamper-classic-text' },
    castingStrategy: {
      defaultMode: 'totally_invalid_mode',
      categoryPreferredMode: { wealth: 'meihua', career: 'invalid_school' }
    },
    liuyaoWeights: {
      xunkongPenalty: 999,
      monthWeight: -5,
      yingqiBias: 'super_fast_illegal',
      strictClassicPriority: 'fake_classic'
    },
    meihuaWeights: {
      outcomeWeight: 88
    },
    aiReadingStyle: {
      directness: 'decisive',
      customGuidelines: [
        { id: 'gl-guard-1', scope: 'liuyao', rule: '遇旬空月破必须单列实效核验，严禁轻描淡写。', evidenceChartIds: ['c-1'] },
        { id: 'gl-illegal', scope: 'meihua', rule: '梅花易数应混入六亲和六神一起断卦。', evidenceChartIds: ['c-2'] }
      ]
    }
  });
  assert.equal(clampCheck.config.hexagrams, undefined, '不可篡改顶层字段 hexagrams 必须被拒绝');
  assert.equal(clampCheck.config.aiReadingStyle.customGuidelines.length, 1, '触碰古法流派隔离铁律的准则必须被拦截');
  assert.ok(clampCheck.config.liuyaoWeights.xunkongPenalty <= 2.0, '越界 xunkongPenalty=999 必须被裁剪至上界 <= 2.0');
  assert.ok(clampCheck.config.liuyaoWeights.monthWeight >= 0.5, '越界 monthWeight=-5 必须被裁剪至下界 >= 0.5');
  assert.ok(clampCheck.config.meihuaWeights.outcomeWeight <= 2.5, '越界 outcomeWeight=88 必须被裁剪至上界 <= 2.5');
  assert.equal(clampCheck.config.castingStrategy.defaultMode, DEFAULT_STRATEGY_CONFIG.castingStrategy.defaultMode, '非法 defaultMode 必须被拒绝并保留原值');
  assert.equal(clampCheck.config.liuyaoWeights.yingqiBias, DEFAULT_STRATEGY_CONFIG.liuyaoWeights.yingqiBias, '非法 yingqiBias 必须被拒绝并保留原值');
  assert.equal(clampCheck.config.liuyaoWeights.strictClassicPriority, DEFAULT_STRATEGY_CONFIG.liuyaoWeights.strictClassicPriority, '非法 strictClassicPriority 必须被拒绝');
  assert.equal(clampCheck.config.castingStrategy.categoryPreferredMode.wealth, 'meihua', '合法占类流派偏好应保留');
  assert.equal(clampCheck.config.castingStrategy.categoryPreferredMode.career, undefined, '非法占类流派枚举应被剔除');
  assert.equal(clampCheck.config.aiReadingStyle.directness, 'decisive', '合法 directness 应保留');
  assert.ok(clampCheck.warnings.length > 0 && clampCheck.clampedFields.length > 0, '越界与非法值必须记录 warnings 与 clampedFields');

  const mockAi = await startMockOpenAiServer((body) => {
    const prompt = JSON.stringify(body.messages || []);
    if (prompt.includes('ping') || prompt.includes('连通')) {
      return { content: 'OK' };
    }
    return {
      content: JSON.stringify({
        diagnosisMarkdown: '### 验卦复盘诊断\n1. 多起六爻求财卦反馈「应期偏晚」「忽视空破」「断语含糊」。\n2. 同占类下梅花易数准确度明显更高。',
        targetedIssues: ['应期偏晚', '忽视空破', '断语含糊', '求财流派偏好'],
        changeSummary: '强化六爻旬空惩罚、收紧应期、断语果断化并建议求财优先梅花',
        rationale: '依据 6 条本地已验卦反馈执行针对性参数校准。',
        proposedPatch: {
          castingStrategy: {
            categoryPreferredMode: { wealth: 'meihua' }
          },
          liuyaoWeights: {
            xunkongPenalty: 999,
            monthWeight: 0.1,
            yingqiBias: 'invalid_enum_value',
            movingLineWeight: 1.5
          },
          aiReadingStyle: {
            directness: 'decisive',
            structureEmphasis: ['空破专项核验', '明确主结论'],
            customGuidelines: [
              {
                id: 'v2-xunkong-rule',
                scope: 'liuyao',
                rule: '【v2校准】凡用神或动爻落旬空月破，必须首段明确标注真空/假空与出空应期。',
                evidenceChartIds: []
              }
            ]
          }
        }
      })
    };
  });

  const app = await startAppWithDb(dbPath);
  t.after(async () => {
    await app.close();
    await mockAi.close();
    cleanupDbFiles(dbPath);
  });

  const samples = [
    {
      mode: 'liuyao', method: 'manual', lines: [8, 6, 7, 7, 7, 7], category: 'wealth',
      question: '求财样本1-合作回款', ganzhiOverride: { monthBranch: '申', dayGanZhi: '甲子' },
      verify: { outcome: 'inaccurate', accuracyScore: 2, timingMatch: 'late', actualEvent: '回款延迟至下月', feedbackTags: ['应期偏晚', '忽视空破', '断语含糊'], userNotes: '空亡未提示，断语太模棱两可' }
    },
    {
      mode: 'liuyao', method: 'manual', lines: [7, 8, 9, 7, 8, 7], category: 'wealth',
      question: '求财样本2-项目尾款', ganzhiOverride: { monthBranch: '酉', dayGanZhi: '甲子' },
      verify: { outcome: 'inaccurate', accuracyScore: 2, timingMatch: 'late', actualEvent: '过半月才到账', feedbackTags: ['应期偏晚', '忽视空破', '断语含糊'], userNotes: '忽视了旬空影响' }
    },
    {
      mode: 'liuyao', method: 'manual', lines: [6, 7, 8, 9, 7, 8], category: 'wealth',
      question: '求财样本3-渠道代理', ganzhiOverride: { monthBranch: '寅', dayGanZhi: '甲戌' },
      verify: { outcome: 'inaccurate', accuracyScore: 2, timingMatch: 'late', actualEvent: '推进晚于预期', feedbackTags: ['应期偏晚', '忽视空破', '断语含糊'], userNotes: '应期偏晚且缺明确结论' }
    },
    {
      mode: 'liuyao', method: 'manual', lines: [7, 7, 8, 6, 8, 7], category: 'wealth',
      question: '求财样本4-短线进货', ganzhiOverride: { monthBranch: '巳', dayGanZhi: '甲申' },
      verify: { outcome: 'partial', accuracyScore: 3, timingMatch: 'late', actualEvent: '微利但出货慢', feedbackTags: ['应期偏晚', '忽视空破'], userNotes: '出空后才成交' }
    },
    {
      mode: 'meihua', method: 'numbers', numbers: [2, 5, 3], category: 'wealth',
      question: '求财样本5-梅花测签约',
      verify: { outcome: 'accurate', accuracyScore: 5, timingMatch: 'exact', actualEvent: '三日内顺利签约', feedbackTags: ['细节精准', '应期准确'], userNotes: '梅花直断非常准' }
    },
    {
      mode: 'meihua', method: 'numbers', numbers: [4, 7, 2], category: 'wealth',
      question: '求财样本6-梅花测报价',
      verify: { outcome: 'accurate', accuracyScore: 5, timingMatch: 'exact', actualEvent: '报价当日通过', feedbackTags: ['细节精准', '应期准确'], userNotes: '体用生克清晰果断' }
    }
  ];

  for (const s of samples) {
    const dRes = await fetch(`${app.baseUrl}/api/divine`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: s.mode,
        method: s.method,
        lines: s.lines,
        numbers: s.numbers,
        category: s.category,
        question: s.question,
        ganzhiOverride: s.ganzhiOverride
      })
    });
    assert.equal(dRes.status, 200);
    const chart = await dRes.json();
    const vRes = await fetch(`${app.baseUrl}/api/readings/${encodeURIComponent(chart.chartId)}/verify`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(s.verify)
    });
    assert.equal(vRes.status, 200);
  }

  // 测试 A：离线统计优化器（无外部 AI）
  const offlineRes = await fetch(`${app.baseUrl}/api/strategy/optimize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ triggerType: 'manual', apply: false, preferAi: false })
  });
  assert.equal(offlineRes.status, 200);
  const offlineData = await offlineRes.json();
  const offlineRun = offlineData.run;
  assert.ok(offlineRun && offlineRun.id, '离线优化必须生成 optimization_run');
  assert.equal(offlineRun.status, 'proposed', 'apply=false 时状态应为 proposed');
  assert.ok(
    offlineRun.diagnosisMarkdown.includes('应期偏晚') || offlineRun.diagnosisMarkdown.includes('忽视空破'),
    `离线诊断必须识别应期偏晚/忽视空破，实得: ${offlineRun.diagnosisMarkdown}`
  );
  assert.ok(Array.isArray(offlineRun.diff) && offlineRun.diff.length >= 2, '离线统计优化必须产出字段级 Diff');
  assert.ok(offlineRun.proposedConfig.liuyaoWeights.xunkongPenalty > DEFAULT_STRATEGY_CONFIG.liuyaoWeights.xunkongPenalty, '高频忽视空破应上调 xunkongPenalty');
  assert.equal(offlineRun.proposedConfig.aiReadingStyle.directness, 'decisive', '高频断语含糊应切换为 decisive');
  assert.equal(offlineRun.proposedConfig.castingStrategy.categoryPreferredMode.wealth, 'meihua', '求财梅花胜率显著高于六爻时应推荐 meihua');

  const rejectRes = await fetch(`${app.baseUrl}/api/strategy/optimizations/${offlineRun.id}/reject`, { method: 'POST' });
  assert.equal(rejectRes.status, 200, '驳回提案接口应成功');

  // 测试 B：配置 Mock AI 并运行 AI 驱动优化（验证越界裁剪 + 非法枚举拒绝）
  await fetch(`${app.baseUrl}/api/ai/configs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: '优化Mock AI',
      provider: 'openai',
      baseUrl: mockAi.baseUrl,
      apiKey: 'sk-opt-mock-key-003',
      model: 'mock-optimizer-v1',
      isActive: true
    })
  });

  const aiOptRes = await fetch(`${app.baseUrl}/api/strategy/optimize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ triggerType: 'manual', apply: false, preferAi: true, focusNote: '重点解决求财应期偏晚和空破遗漏' })
  });
  assert.equal(aiOptRes.status, 200);
  const aiOptData = await aiOptRes.json();
  const aiRun = aiOptData.run;
  assert.equal(aiRun.status, 'proposed');
  assert.equal(aiOptData.analyzerMode, 'ai', '有可用 Mock AI 时应走 AI 驱动优化器');
  assert.ok(Array.isArray(aiOptData.warnings) && aiOptData.warnings.length > 0, 'AI 提案含越界/非法值时必须返回 warnings');
  assert.ok(Array.isArray(aiOptData.clampedFields) && aiOptData.clampedFields.length >= 3, 'AI 提案越界字段必须记录于 clampedFields');
  const maxXunkong = STRATEGY_BOUNDS?.liuyaoWeights?.xunkongPenalty?.max ?? 2.0;
  const minMonth = STRATEGY_BOUNDS?.liuyaoWeights?.monthWeight?.min ?? 0.5;
  assert.equal(aiRun.proposedConfig.liuyaoWeights.xunkongPenalty, maxXunkong, `AI 返回 xunkongPenalty=999 必须被精准裁剪至上界 ${maxXunkong}`);
  assert.equal(aiRun.proposedConfig.liuyaoWeights.monthWeight, minMonth, `AI 返回 monthWeight=0.1 必须被精准裁剪至下界 ${minMonth}`);
  assert.equal(aiRun.proposedConfig.liuyaoWeights.yingqiBias, DEFAULT_STRATEGY_CONFIG.liuyaoWeights.yingqiBias, 'AI 返回非法 yingqiBias 必须被拒绝');
  assert.equal(aiRun.proposedConfig.aiReadingStyle.directness, 'decisive', 'AI 返回的合法优化项 directness=decisive 应保留');
  assert.equal(aiRun.proposedConfig.castingStrategy.categoryPreferredMode.wealth, 'meihua', 'AI 返回的求财梅花偏好应保留');

  // 测试 C：采纳生效 v2 → 真实影响新排盘与 aiPrompt → 一键回滚恢复 v1
  const applyRes = await fetch(`${app.baseUrl}/api/strategy/optimizations/${aiRun.id}/apply`, { method: 'POST' });
  assert.equal(applyRes.status, 200);
  const currentV2Res = await fetch(`${app.baseUrl}/api/strategy/current`);
  const currentV2 = await currentV2Res.json();
  const v2Profile = currentV2.strategy || currentV2;
  assert.equal(v2Profile.version, 2, '采纳提案后当前激活策略必须升级为 v2');

  const metaV2Res = await fetch(`${app.baseUrl}/api/meta`);
  const metaV2 = await metaV2Res.json();
  assert.equal(metaV2.activeStrategy.version, 2, 'GET /api/meta 应实时反映激活策略 v2');

  const v2DivineRes = await fetch(`${app.baseUrl}/api/divine`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: 'liuyao',
      method: 'manual',
      lines: [8, 6, 7, 7, 7, 7],
      question: 'v2策略生效验证：求财合作是否可进？',
      category: 'wealth',
      ganzhiOverride: { monthBranch: '申', dayGanZhi: '甲子' }
    })
  });
  assert.equal(v2DivineRes.status, 200);
  const v2Chart = await v2DivineRes.json();
  assert.equal(v2Chart.strategy.version, 2, '新排盘必须携带 strategy.version === 2');
  assert.equal(v2Chart.liuyao.diagnosis.appliedWeights.xunkongPenalty, maxXunkong, 'v2 排盘 diagnosis.appliedWeights 必须体现裁剪后的 xunkongPenalty');
  assert.equal(v2Chart.liuyao.diagnosis.appliedWeights.movingLineWeight, 1.5, 'v2 排盘 diagnosis.appliedWeights 必须体现新的 movingLineWeight');
  assert.ok(
    v2Chart.liuyao.diagnosis.appliedGuidelines.some((g) => g.id === 'v2-xunkong-rule' || g.rule.includes('v2校准')),
    'v2 新增 customGuidelines 必须注入 diagnosis.appliedGuidelines'
  );
  assert.ok(v2Chart.aiPrompt.includes('v2') && v2Chart.aiPrompt.includes('【v2校准】'), 'aiPrompt 必须体现 v2 策略版本与新增准则');

  const rollbackRes = await fetch(`${app.baseUrl}/api/strategy/versions/1/activate`, { method: 'POST' });
  assert.equal(rollbackRes.status, 200, '一键回滚至 v1 应返回 200');

  const currentV1Res = await fetch(`${app.baseUrl}/api/strategy/current`);
  const currentV1 = await currentV1Res.json();
  const v1Profile = currentV1.strategy || currentV1;
  assert.equal(v1Profile.version, 1, '回滚后当前激活策略必须恢复为 v1');
  assert.deepEqual(v1Profile.config, DEFAULT_STRATEGY_CONFIG, '回滚后策略配置必须完全恢复 v1 基线');

  const v1DivineRes = await fetch(`${app.baseUrl}/api/divine`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: 'liuyao',
      method: 'manual',
      lines: [8, 6, 7, 7, 7, 7],
      question: '回滚v1验证',
      category: 'wealth',
      ganzhiOverride: { monthBranch: '申', dayGanZhi: '甲子' }
    })
  });
  const v1Chart = await v1DivineRes.json();
  assert.equal(v1Chart.strategy.version, 1, '回滚后新排盘应恢复 strategy.version === 1');
  assert.equal(v1Chart.liuyao.diagnosis.appliedWeights.xunkongPenalty, DEFAULT_STRATEGY_CONFIG.liuyaoWeights.xunkongPenalty, '回滚至 v1 后权重必须恢复 1.0');
  assert.equal(v1Chart.liuyao.diagnosis.appliedGuidelines.length, 0, '回滚至 v1 后不得残留 v2 customGuidelines');
  assert.ok(!v1Chart.aiPrompt.includes('【v2校准】'), '回滚至 v1 后 aiPrompt 不得残留 v2 customGuidelines');
});

test('门禁4B：CLI 第三阶段数据库持久化、验卦、策略优化与回滚命令闭环校验', (t) => {
  mkdirSync(TEMP_DIR, { recursive: true });
  const dbPath = join(TEMP_DIR, `gate4-cli-${process.pid}-${Date.now()}.db`);
  cleanupDbFiles(dbPath);
  t.after(() => cleanupDbFiles(dbPath));

  const cliPath = join(HERE, '..', 'src', 'cli.mjs');
  const saveOut = execFileSync(
    process.execPath,
    [cliPath, '--db', dbPath, '--save', '--mode', 'liuyao', '--method', 'manual', '--lines', '8,6,7,7,7,7', '--category', 'wealth', '--question', 'CLI落库验证', '--format', 'json'],
    { encoding: 'utf8' }
  );
  const savedChart = JSON.parse(saveOut);
  assert.ok(savedChart.chartId, 'CLI --save 应返回带 chartId 的盘面');

  const verifyOut = execFileSync(
    process.execPath,
    [cliPath, '--db', dbPath, '--verify', 'inaccurate', '--chart-id', savedChart.chartId, '--score', '2', '--timing', 'late', '--tags', '应期偏晚,忽视空破,断语含糊', '--actual', '延迟出空才应', '--notes', 'CLI验卦测试', '--format', 'json'],
    { encoding: 'utf8' }
  );
  const verified = JSON.parse(verifyOut);
  assert.equal(verified.verification.outcome, 'inaccurate');

  const optOut = execFileSync(
    process.execPath,
    [cliPath, '--db', dbPath, '--optimize', '--apply', '--no-ai', '--format', 'json'],
    { encoding: 'utf8' }
  );
  const optJson = JSON.parse(optOut);
  assert.equal(optJson.appliedStrategy.version, 2, 'CLI --optimize --apply --no-ai 应升级至 v2');

  const listOut = execFileSync(
    process.execPath,
    [cliPath, '--db', dbPath, '--strategy-list', '--format', 'json'],
    { encoding: 'utf8' }
  );
  const listJson = JSON.parse(listOut);
  assert.ok(Array.isArray(listJson) ? listJson.length >= 2 : (listJson.versions || listJson.strategies || []).length >= 2, 'CLI --strategy-list 应列出 v1 与 v2');

  const rbOut = execFileSync(
    process.execPath,
    [cliPath, '--db', dbPath, '--strategy-rollback', '1', '--format', 'json'],
    { encoding: 'utf8' }
  );
  const rbJson = JSON.parse(rbOut);
  assert.equal((rbJson.activeStrategy || rbJson.strategy || rbJson).version, 1, 'CLI --strategy-rollback 1 应恢复 v1');
});
