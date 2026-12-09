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
import * as providerMod from '../src/ai/provider.mjs';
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

const TEMP_DIR_P4 = join(WORKSPACE_ROOT, 'temp', 'verifier-p4');

/**
 * 启动第四阶段增强型本地 OpenAI-Compatible Mock 服务器：
 * 支持 GET /v1/models 模型列表拉取、按需对含 reasoning_effort 请求返回 HTTP 400 降级测试、慢速 SSE 流与请求体录制。
 *
 * @param {(ctx: { method: string, path: string, headers: object, body: object, requests: Array<object> }) => { status?: number, json?: object, content?: string, chunks?: string[], chunkDelayMs?: number }} handler 请求处理回调
 * @returns {Promise<{ url: string, baseUrl: string, requests: Array<{ method: string, path: string, headers: object, body: object }>, close: () => Promise<void> }>} Mock 服务句柄
 */
async function startModernMockOpenAiServer(handler) {
  const requests = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw ? JSON.parse(raw) : {};
      const record = { method: req.method, path: req.url, headers: req.headers, body };
      requests.push(record);

      const result = handler({ ...record, requests }) || {};
      const status = result.status ?? 200;

      if (result.json !== undefined) {
        const out = JSON.stringify(result.json);
        res.writeHead(status, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(out)
        });
        res.end(out);
        return;
      }

      if (status !== 200) {
        const errBody = JSON.stringify({ error: { message: result.content || 'Bad Request' } });
        res.writeHead(status, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(errBody)
        });
        res.end(errBody);
        return;
      }

      const model = body.model || 'mock-modern-gpt5';
      if (body.stream) {
        const parts = result.chunks || [result.content || ''];
        const delayMs = result.chunkDelayMs ?? 15;
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive'
        });
        let idx = 0;
        let closed = false;
        res.on('close', () => {
          if (!res.writableEnded) closed = true;
        });
        const sendNext = () => {
          if (closed || res.writableEnded) return;
          if (idx < parts.length) {
            const payload = {
              id: `chatcmpl-p4-${Date.now()}-${idx}`,
              object: 'chat.completion.chunk',
              model,
              choices: [{ index: 0, delta: { content: parts[idx] }, finish_reason: null }]
            };
            res.write(`data: ${JSON.stringify(payload)}\n\n`);
            idx += 1;
            setTimeout(sendNext, delayMs);
            return;
          }
          res.write(`data: ${JSON.stringify({
            id: 'chatcmpl-p4-done',
            object: 'chat.completion.chunk',
            model,
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 210, completion_tokens: 95, total_tokens: 305 }
          })}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
        };
        sendNext();
        return;
      }

      const out = JSON.stringify({
        id: `chatcmpl-p4-${Date.now()}`,
        object: 'chat.completion',
        model,
        choices: [{ index: 0, message: { role: 'assistant', content: result.content || '' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 200, completion_tokens: 80, total_tokens: 280 }
      });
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

test('第四阶段门禁1A：旧版 SQLite ai_configs 表无损自动迁移（保留原密钥且不再暴露 maxOutputTokens/maxTokens）', (t) => {
  mkdirSync(TEMP_DIR_P4, { recursive: true });
  const oldDbPath = join(TEMP_DIR_P4, `legacy-migrate-${process.pid}-${Date.now()}.db`);
  cleanupDbFiles(oldDbPath);

  let db = null;
  t.after(() => {
    try { db?.close(); } catch { /* ignore */ }
    cleanupDbFiles(oldDbPath);
  });

  const legacySecret = 'sk-legacy-preserved-secret-99887766';
  const raw = new DatabaseSync(oldDbPath);
  raw.exec(`
    CREATE TABLE ai_configs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL,
      provider TEXT NOT NULL,
      base_url TEXT NOT NULL DEFAULT '',
      api_key TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      temperature REAL NOT NULL DEFAULT 0.4,
      max_tokens INTEGER NOT NULL DEFAULT 2400,
      is_active INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  raw.prepare(`
    INSERT INTO ai_configs (name, provider, base_url, api_key, model, temperature, max_tokens, is_active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    '旧版深求配置',
    'deepseek',
    'https://api.deepseek.com/v1',
    legacySecret,
    'deepseek-chat',
    0.35,
    3600,
    1,
    '2026-01-01T00:00:00.000Z',
    '2026-01-01T00:00:00.000Z'
  );
  raw.close();

  // 使用新版 createDatabase 打开旧库，触发幂等自动迁移
  db = createDatabase(oldDbPath);

  const inspect = new DatabaseSync(oldDbPath);
  const cols = new Set(inspect.prepare('PRAGMA table_info(ai_configs)').all().map((c) => c.name));
  inspect.close();
  assert.ok(cols.has('context_window'), '自动迁移必须补齐 context_window 列');
  assert.ok(cols.has('max_output_tokens'), '自动迁移必须补齐 max_output_tokens 列');
  assert.ok(cols.has('reasoning_effort'), '自动迁移必须补齐 reasoning_effort 列');

  const migrated = db.getActiveAiConfig({ includeSecret: true });
  assert.ok(migrated, '旧库激活配置必须完整保留');
  assert.equal(migrated.apiKey, legacySecret, '旧库明文 API Key 必须无损保留');
  assert.equal(Object.hasOwn(migrated, 'maxOutputTokens'), false, 'formatAiConfigRow 不再对外暴露 maxOutputTokens');
  assert.equal(Object.hasOwn(migrated, 'maxTokens'), false, 'formatAiConfigRow 不再对外暴露 maxTokens');
  assert.equal(migrated.contextWindow, 1048576, '旧库补齐的默认 contextWindow 应为 1M (1048576)');
  assert.equal(migrated.reasoningEffort, 'auto', '旧库补齐的默认 reasoningEffort 应为 auto');

  // 验证迁移后的旧表（即使原 temperature 为 NOT NULL）仍可不传 temperature 正常更新与新增，历史 maxOutputTokens 入参被静默忽略
  const updated = db.upsertAiConfig({
    id: migrated.id,
    name: migrated.name,
    provider: 'deepseek',
    baseUrl: migrated.baseUrl,
    apiKey: '',
    model: 'deepseek-reasoner',
    contextWindow: 524288,
    maxOutputTokens: 16384,
    reasoningEffort: 'high',
    isActive: true
  });
  assert.equal(updated.contextWindow, 524288);
  assert.equal(Object.hasOwn(updated, 'maxOutputTokens'), false, 'upsertAiConfig 静默忽略旧 maxOutputTokens 且不再暴露');
  assert.equal(Object.hasOwn(updated, 'maxTokens'), false, 'upsertAiConfig 静默忽略旧 maxTokens 且不再暴露');
  assert.equal(updated.reasoningEffort, 'high');
  assert.equal(db.getActiveAiConfig({ includeSecret: true }).apiKey, legacySecret, '旧库更新留空密钥后原密钥仍须无损保留');

  const addedOnLegacy = db.upsertAiConfig({
    name: '迁移后新增无温度配置',
    provider: 'openai',
    baseUrl: 'http://127.0.0.1:18888/v1',
    apiKey: 'sk-new-on-legacy-1234',
    model: 'gpt-5',
    contextWindow: 1048576,
    maxOutputTokens: 16384,
    reasoningEffort: 'medium',
    isActive: false
  });
  assert.ok(addedOnLegacy.id, '旧库迁移后插入不带 temperature 的新配置不得报错');
  assert.equal(Object.hasOwn(addedOnLegacy, 'maxOutputTokens'), false, '新增配置亦不得暴露 maxOutputTokens');
});

test('第四阶段门禁1B：无 temperature 传输、1M/512K 预设与落库、reasoning_effort 400 降级重试、在线模型拉取与大上下文验卦预算', async (t) => {
  mkdirSync(TEMP_DIR_P4, { recursive: true });
  const dbPath = join(TEMP_DIR_P4, `modern-ai-${process.pid}-${Date.now()}.db`);
  cleanupDbFiles(dbPath);

  let rejectReasoningOnce = false;
  const mockAi = await startModernMockOpenAiServer(({ method, path, headers, body }) => {
    if (method === 'GET' && path.endsWith('/models')) {
      const auth = headers.authorization || '';
      if (!auth.startsWith('Bearer sk-')) {
        return { status: 401, json: { error: { message: 'Missing Bearer API Key' } } };
      }
      return {
        status: 200,
        json: {
          object: 'list',
          data: [
            { id: 'gpt-5', object: 'model' },
            { id: 'gpt-4.1', object: 'model' },
            { id: 'o4-mini', object: 'model' }
          ]
        }
      };
    }

    if (rejectReasoningOnce && body.reasoning_effort !== undefined) {
      return {
        status: 400,
        json: { error: { message: 'Unsupported parameter: reasoning_effort is not supported by this endpoint' } }
      };
    }

    const joined = (body.messages || []).map((m) => `${m.role}:${m.content}`).join('\n');
    if (body.response_format?.type === 'json_object' || joined.includes('proposedPatch')) {
      return {
        content: JSON.stringify({
          diagnosisMarkdown: '### 现代化 AI 策略诊断\n确认无 temperature 参数并按大上下文纳入历史样本。',
          targetedIssues: ['应期偏晚', '忽视空破'],
          changeSummary: '上调旬空权重并优化应期口径',
          rationale: '基于历史验卦统计校准',
          proposedPatch: {
            liuyaoWeights: { xunkongPenalty: 1.5, yingqiBias: 'conservative' }
          }
        })
      };
    }

    if (body.stream) {
      return {
        chunks: [
          '### 现代流式解卦\n',
          '已按高上下文档位与策略规则推演，',
          '未传递过时 temperature 字段。'
        ],
        chunkDelayMs: 25
      };
    }

    return {
      content: '### 现代同步解卦\n天山遁之天风姤，理法清晰。'
    };
  });

  const app = await startAppWithDb(dbPath);
  t.after(async () => {
    await app.close();
    await mockAi.close();
    cleanupDbFiles(dbPath);
  });

  // 1. 校验 GET /api/meta 与 GET /api/ai/presets 返回精简现代 aiPresets，不再暴露任何最大输出字段
  assert.equal(Object.hasOwn(providerMod, 'MAX_OUTPUT_PRESETS'), false, 'provider.mjs 不得再导出 MAX_OUTPUT_PRESETS');
  for (const [providerId, preset] of Object.entries(providerMod.PROVIDER_PRESETS)) {
    assert.equal(Object.hasOwn(preset, 'defaultMaxOutputTokens'), false, `PROVIDER_PRESETS.${providerId} 不得暴露 defaultMaxOutputTokens`);
  }

  const metaRes = await fetch(`${app.baseUrl}/api/meta`);
  assert.equal(metaRes.status, 200);
  const meta = await metaRes.json();
  assert.ok(meta.aiPresets, 'GET /api/meta 必须返回 aiPresets');
  const ctxMap = new Map(meta.aiPresets.contextWindows.map((item) => [item.label, item.tokens]));
  assert.equal(ctxMap.get('1M'), 1048576, 'contextWindows 必须包含 1M = 1048576');
  assert.equal(ctxMap.get('512K'), 524288, 'contextWindows 必须包含 512K = 524288');
  assert.equal(ctxMap.get('256K'), 262144, 'contextWindows 必须包含 256K = 262144');
  assert.equal(ctxMap.get('128K'), 131072, 'contextWindows 必须包含 128K = 131072');
  assert.equal(ctxMap.get('64K'), 65536, 'contextWindows 必须包含 64K = 65536');
  assert.equal(ctxMap.get('32K'), 32768, 'contextWindows 必须包含 32K = 32768');
  for (const forbiddenKey of ['maxOutputTokens', 'maxTokens', 'maxOutputs', 'maxOutputPresets']) {
    assert.equal(Object.hasOwn(meta.aiPresets, forbiddenKey), false, `/api/meta aiPresets 不得暴露 ${forbiddenKey}`);
    assert.equal(Object.hasOwn(meta.aiStatus, forbiddenKey), false, `/api/meta aiStatus 不得暴露 ${forbiddenKey}`);
  }
  assert.ok(Array.isArray(meta.aiPresets.reasoningEfforts) && meta.aiPresets.reasoningEfforts.some((r) => r.id === 'high'), 'reasoningEfforts 必须包含 high');

  const presetsRes = await fetch(`${app.baseUrl}/api/ai/presets`);
  assert.equal(presetsRes.status, 200);
  const presetsData = await presetsRes.json();
  for (const forbiddenKey of ['maxOutputTokens', 'maxTokens', 'maxOutputs', 'maxOutputPresets']) {
    assert.equal(Object.hasOwn(presetsData, forbiddenKey), false, `/api/ai/presets 不得暴露 ${forbiddenKey}`);
  }

  // 2. 保存 1M / high 现代化配置（即使入参附带旧 maxOutputTokens 也不对外暴露），校验落库与返回
  const savedKey = 'sk-modern-1m-key-202604';
  const createRes = await fetch(`${app.baseUrl}/api/ai/configs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: '现代 1M 旗舰档案',
      provider: 'openai',
      baseUrl: mockAi.baseUrl,
      apiKey: savedKey,
      model: 'gpt-5',
      contextWindow: 1048576,
      maxOutputTokens: 16384,
      reasoningEffort: 'high',
      isActive: true
    })
  });
  assert.equal(createRes.status, 200);
  const created = await createRes.json();
  assert.equal(created.config.contextWindow, 1048576);
  assert.equal(Object.hasOwn(created.config, 'maxOutputTokens'), false, 'formatAiConfigRow 不得暴露 maxOutputTokens');
  assert.equal(Object.hasOwn(created.config, 'maxTokens'), false, 'formatAiConfigRow 不得暴露 maxTokens');
  assert.equal(created.config.reasoningEffort, 'high');
  assert.equal(created.aiStatus.contextWindow, 1048576);
  assert.equal(Object.hasOwn(created.aiStatus, 'maxOutputTokens'), false, 'buildAiStatus 不得暴露 maxOutputTokens');
  assert.equal(Object.hasOwn(created.aiStatus, 'maxTokens'), false, 'buildAiStatus 不得暴露 maxTokens');
  assert.equal(created.aiStatus.reasoningEffort, 'high');

  const metaAfterSave = await (await fetch(`${app.baseUrl}/api/meta`)).json();
  assert.equal(metaAfterSave.aiStatus.contextWindow, 1048576);
  assert.equal(Object.hasOwn(metaAfterSave.aiStatus, 'maxOutputTokens'), false, '/api/meta aiStatus 保存后不得暴露 maxOutputTokens');
  assert.equal(Object.hasOwn(metaAfterSave.aiStatus, 'maxTokens'), false, '/api/meta aiStatus 保存后不得暴露 maxTokens');
  assert.equal(metaAfterSave.aiStatus.reasoningEffort, 'high');

  // 3. 在线拉取模型列表（POST /api/ai/models）：分别测试 configId（库中密钥）与直传配置
  const modelsByIdRes = await fetch(`${app.baseUrl}/api/ai/models`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ configId: created.config.id })
  });
  assert.equal(modelsByIdRes.status, 200);
  const modelsById = await modelsByIdRes.json();
  assert.equal(modelsById.ok, true, `configId 拉取模型应成功，实得: ${JSON.stringify(modelsById)}`);
  assert.equal(modelsById.source, 'remote');
  assert.deepEqual(modelsById.models, ['gpt-5', 'gpt-4.1', 'o4-mini']);

  const modelsDirectRes = await fetch(`${app.baseUrl}/api/ai/models`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      provider: 'openai',
      baseUrl: mockAi.baseUrl,
      apiKey: 'sk-direct-fetch-models-999'
    })
  });
  assert.equal(modelsDirectRes.status, 200);
  const modelsDirect = await modelsDirectRes.json();
  assert.equal(modelsDirect.ok, true);
  assert.equal(modelsDirect.source, 'remote');
  assert.deepEqual(modelsDirect.models, ['gpt-5', 'gpt-4.1', 'o4-mini']);
  const lastModelReq = mockAi.requests[mockAi.requests.length - 1];
  assert.equal(lastModelReq.headers.authorization, 'Bearer sk-direct-fetch-models-999', '直传配置应携带直传 API Key 拉取模型');

  // 4. 构造 8 条同类（wealth / liuyao）历史已验卦，用于验证 1M vs 32K 上下文预算与策略优化请求体
  for (let i = 1; i <= 8; i++) {
    const dRes = await fetch(`${app.baseUrl}/api/divine`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'liuyao',
        method: 'manual',
        lines: [8, 6, 7, 7, 7, 7],
        category: 'wealth',
        question: `历史验卦样本-${i}`,
        ganzhiOverride: { monthBranch: '申', dayGanZhi: '甲子' }
      })
    });
    const c = await dRes.json();
    await fetch(`${app.baseUrl}/api/readings/${encodeURIComponent(c.chartId)}/verify`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        outcome: i <= 4 ? 'inaccurate' : 'accurate',
        accuracyScore: i <= 4 ? 2 : 5,
        timingMatch: i <= 4 ? 'late' : 'exact',
        actualEvent: `CASE-MARKER-${i} 实际应验记录`,
        feedbackTags: i <= 4 ? ['应期偏晚', '忽视空破'] : ['应期准确'],
        userNotes: `样本 ${i} 复盘笔记`
      })
    });
  }

  // 生成本次目标待解卦盘
  const targetChart = await (await fetch(`${app.baseUrl}/api/divine`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: 'liuyao',
      method: 'manual',
      lines: [8, 6, 7, 7, 7, 7],
      category: 'wealth',
      question: '第四阶段上下文预算与无温度协议验证',
      ganzhiOverride: { monthBranch: '申', dayGanZhi: '戊午' }
    })
  })).json();

  // 5. 测试 reasoning_effort 400 优雅降级重试（同步模式 + SSE 流式模式）并校验 1M 注入 8 条关联验卦
  rejectReasoningOnce = true;
  const syncStartIdx = mockAi.requests.length;
  const syncRes = await fetch(`${app.baseUrl}/api/ai/interpret`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chartId: targetChart.chartId, stream: false })
  });
  assert.equal(syncRes.status, 200, '当上游对 reasoning_effort 返回 400 时，同步解卦必须自动剥离重试成功');
  const syncData = await syncRes.json();
  assert.equal(syncData.contextWindow, 1048576);
  assert.equal(Object.hasOwn(syncData, 'maxOutputTokens'), false, '解卦响应不得再包含 maxOutputTokens');
  assert.equal(syncData.reasoningEffort, 'high');
  assert.ok(typeof syncData.latencyMs === 'number' && syncData.latencyMs >= 0);

  const syncReqs = mockAi.requests.slice(syncStartIdx).filter((r) => r.path.includes('/chat/completions'));
  assert.equal(syncReqs.length, 2, '400 降级重试应产生 2 次上游请求（首次带 reasoning_effort，次次剥离）');
  assert.equal(syncReqs[0].body.reasoning_effort, 'high', '首次请求应按配置携带 reasoning_effort=high');
  assert.equal(Object.hasOwn(syncReqs[1].body, 'reasoning_effort'), false, '400 重试请求必须已剥离 reasoning_effort');
  const markersIn1M = (JSON.stringify(syncReqs[1].body.messages).match(/CASE-MARKER-\d+/g) || []).length;
  assert.equal(markersIn1M, 8, `1M 上下文档位应注入全部 8 条同类验卦参考，实得 ${markersIn1M}`);

  // SSE 流式模式也验证 400 自动剥离重试 + meta/done 含现代字段
  const sseStartIdx = mockAi.requests.length;
  const sseRes = await fetch(`${app.baseUrl}/api/ai/interpret`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chartId: targetChart.chartId, stream: true })
  });
  assert.equal(sseRes.status, 200);
  const sseEvents = await consumeSseEvents(sseRes);
  const metaEvt = sseEvents.find((e) => e.event === 'meta');
  const doneEvt = sseEvents.find((e) => e.event === 'done');
  assert.equal(metaEvt?.data?.contextWindow, 1048576);
  assert.equal(metaEvt?.data?.reasoningEffort, 'high');
  assert.ok(doneEvt && doneEvt.data.interpretation.includes('未传递过时 temperature'), 'SSE 400 自动剥离重试后应完整输出流式结果');
  const sseReqs = mockAi.requests.slice(sseStartIdx).filter((r) => r.path.includes('/chat/completions'));
  assert.equal(sseReqs.length, 2, 'SSE 流式遇 400 也应自动剥离 reasoning_effort 重试一次');
  assert.equal(sseReqs[0].body.reasoning_effort, 'high');
  assert.equal(Object.hasOwn(sseReqs[1].body, 'reasoning_effort'), false);

  // 6. 切换至紧凑 32K 配置对比关联验卦注入量（必须明显少于 1M）
  rejectReasoningOnce = false;
  const compactCfg = await (await fetch(`${app.baseUrl}/api/ai/configs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: '紧凑 32K 本地档案',
      provider: 'openai',
      baseUrl: mockAi.baseUrl,
      apiKey: savedKey,
      model: 'gpt-4.1',
      contextWindow: 32768,
      maxOutputTokens: 4096,
      reasoningEffort: 'auto',
      isActive: true
    })
  })).json();
  assert.equal(compactCfg.config.contextWindow, 32768);

  const compactStartIdx = mockAi.requests.length;
  const compactRes = await fetch(`${app.baseUrl}/api/ai/interpret`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chartId: targetChart.chartId, stream: false })
  });
  assert.equal(compactRes.status, 200);
  const compactReq = mockAi.requests.slice(compactStartIdx).find((r) => r.path.includes('/chat/completions'));
  const markersIn32K = (JSON.stringify(compactReq.body.messages).match(/CASE-MARKER-\d+/g) || []).length;
  assert.equal(markersIn32K, 3, `32K 紧凑上下文应仅注入 3 条同类验卦参考，实得 ${markersIn32K}`);
  assert.ok(markersIn1M > markersIn32K, `1M 注入验卦数 (${markersIn1M}) 必须大于 32K (${markersIn32K})`);

  // 7. 调用 /api/strategy/optimize (AI 驱动)，同样校验绝不发送 temperature
  const optRes = await fetch(`${app.baseUrl}/api/strategy/optimize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ triggerType: 'manual', apply: false, preferAi: true })
  });
  assert.equal(optRes.status, 200);
  const optData = await optRes.json();
  assert.equal(optData.analyzerMode, 'ai');

  // 8. 验证 SSE 流式生成中途通过客户端 AbortController 实时中断，且半截输出不会误写入 SQLite
  const beforeAbortCount = (await (await fetch(`${app.baseUrl}/api/readings/${encodeURIComponent(targetChart.chartId)}`)).json()).interpretations.length;
  const abortCtrl = new AbortController();
  try {
    const abortRes = await fetch(`${app.baseUrl}/api/ai/interpret`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chartId: targetChart.chartId, stream: true }),
      signal: abortCtrl.signal
    });
    const reader = abortRes.body.getReader();
    await reader.read();
    abortCtrl.abort();
    await reader.cancel().catch(() => {});
  } catch (err) {
    assert.equal(err.name, 'AbortError');
  }
  await new Promise((r) => setTimeout(r, 120));
  const afterAbortCount = (await (await fetch(`${app.baseUrl}/api/readings/${encodeURIComponent(targetChart.chartId)}`)).json()).interpretations.length;
  assert.equal(afterAbortCount, beforeAbortCount, 'SSE 中途停止生成不得将半截文本误写入 ai_interpretations');

  // 9. 全面断言本次捕获的每一条 /chat/completions 请求体均不含 temperature / max_tokens / maxOutputTokens
  const chatRequests = mockAi.requests.filter((r) => r.path.includes('/chat/completions'));
  assert.ok(chatRequests.length >= 6, `应捕获足够样本验证协议请求体，实得 ${chatRequests.length}`);
  for (const [idx, reqItem] of chatRequests.entries()) {
    assert.equal(
      Object.hasOwn(reqItem.body, 'temperature'),
      false,
      `第 ${idx + 1} 次 /chat/completions 请求体严禁包含过时 temperature 字段，实际 body keys: ${Object.keys(reqItem.body).join(', ')}`
    );
    assert.equal(
      Object.hasOwn(reqItem.body, 'max_tokens'),
      false,
      `第 ${idx + 1} 次 OpenAI 请求体不得发送 max_tokens，实际 body keys: ${Object.keys(reqItem.body).join(', ')}`
    );
    assert.equal(
      Object.hasOwn(reqItem.body, 'maxOutputTokens'),
      false,
      `第 ${idx + 1} 次 OpenAI 请求体不得发送 maxOutputTokens，实际 body keys: ${Object.keys(reqItem.body).join(', ')}`
    );
  }

  // 10. 三大协议实发请求体校验：OpenAI 与 Gemini 不发 max_tokens / maxOutputTokens，Anthropic 内部自动补齐协议必填 max_tokens
  const protoCaptured = [];
  const protoMock = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      protoCaptured.push({ url: req.url, body: parsed });
      if (req.url.includes('/v1/messages')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ content: [{ type: 'text', text: '连接正常' }], model: parsed.model }));
      } else if (req.url.includes('generateContent')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: '连接正常' }] } }] }));
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: '连接正常' } }], model: parsed.model }));
      }
    });
  });
  await new Promise((r) => protoMock.listen(0, '127.0.0.1', r));
  const protoUrl = `http://127.0.0.1:${protoMock.address().port}`;
  try {
    await providerMod.callAiCompletion(
      { provider: 'openai', baseUrl: `${protoUrl}/v1`, apiKey: 'sk-p', model: 'gpt-5', maxOutputTokens: 2048 },
      { messages: [{ role: 'user', content: 'ping' }] }
    );
    const oaBody = protoCaptured.at(-1).body;
    assert.equal(Object.hasOwn(oaBody, 'max_tokens'), false, 'OpenAI 实发请求体不得包含 max_tokens');
    assert.equal(Object.hasOwn(oaBody, 'maxOutputTokens'), false, 'OpenAI 实发请求体不得包含 maxOutputTokens');

    await providerMod.callAiCompletion(
      { provider: 'gemini', baseUrl: `${protoUrl}/v1beta`, apiKey: 'gm-p', model: 'gemini-2.5-pro', reasoningEffort: 'medium', maxOutputTokens: 2048 },
      { messages: [{ role: 'user', content: 'ping' }] }
    );
    const gmBody = protoCaptured.at(-1).body;
    assert.equal(gmBody.generationConfig?.maxOutputTokens, undefined, 'Gemini 实发请求体不得包含 generationConfig.maxOutputTokens');
    assert.equal(Object.hasOwn(gmBody, 'max_tokens'), false, 'Gemini 实发请求体不得包含 max_tokens');

    await providerMod.callAiCompletion(
      { provider: 'anthropic', baseUrl: protoUrl, apiKey: 'ak-p', model: 'claude-sonnet-4-5' },
      { messages: [{ role: 'user', content: 'ping' }] }
    );
    assert.equal(protoCaptured.at(-1).body.max_tokens, 16384, 'Anthropic 常规补全必须内部自动补齐协议必填 max_tokens=16384');

    const probe = await providerMod.testAiConnection(
      { provider: 'anthropic', baseUrl: protoUrl, apiKey: 'ak-p', model: 'claude-sonnet-4-5' }
    );
    assert.equal(probe.ok, true);
    assert.equal(protoCaptured.at(-1).body.max_tokens, 64, 'Anthropic 内部连通探针必须自动补齐 max_tokens=64');
  } finally {
    await new Promise((r) => protoMock.close(r));
  }
});
