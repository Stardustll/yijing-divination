import { afterEach, describe, expect, it } from 'vitest';
import { divine, type ChartResult } from '@yijing/core';
import type { HttpTransport } from '@yijing/ai';
import { AdminRestoreBackupRequestSchema } from '@yijing/contracts';
import { createServerApp, type ServerAppInstance } from '../src/app.js';

const ADMIN_PASSWORD = 'AdminPass123456';
const apps: ServerAppInstance[] = [];

interface CapturedCall {
  url: string;
  body: string;
  headers?: Record<string, string>;
}

function spawnApp(opts: Parameters<typeof createServerApp>[0] = {}): ServerAppInstance {
  const inst = createServerApp({
    dbPath: ':memory:',
    keyring: false,
    masterKey: 'test-batch0-server-master-key-0123456789',
    adminUsername: 'rootadmin',
    adminPassword: ADMIN_PASSWORD,
    rateLimit: false,
    ...opts
  });
  apps.push(inst);
  return inst;
}

async function reqJson(
  app: ServerAppInstance['app'],
  path: string,
  init: RequestInit = {}
): Promise<{ status: number; headers: Headers; body: Record<string, unknown>; raw: string }> {
  const headers = new Headers(init.headers);
  if (init.body && typeof init.body === 'string' && !headers.has('content-type')) headers.set('content-type', 'application/json');
  const res = await app.request(path, { ...init, headers });
  const text = await res.text();
  return {
    status: res.status,
    headers: res.headers,
    body: text ? (JSON.parse(text) as Record<string, unknown>) : {},
    raw: text
  };
}

async function loginAdmin(app: ServerAppInstance['app']): Promise<{ Authorization: string }> {
  const res = await reqJson(app, '/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({ account: 'rootadmin', password: ADMIN_PASSWORD })
  });
  expect(res.status).toBe(200);
  return { Authorization: `Bearer ${String(res.body.token)}` };
}

async function registerUser(
  app: ServerAppInstance['app'],
  username: string
): Promise<{ headers: { Authorization: string }; userId: string; token: string }> {
  const res = await reqJson(app, '/api/v1/auth/register', {
    method: 'POST',
    body: JSON.stringify({ username, password: 'Password123' })
  });
  expect(res.status).toBe(200);
  const token = String(res.body.token);
  return {
    headers: { Authorization: `Bearer ${token}` },
    userId: String((res.body.user as Record<string, unknown>).id),
    token
  };
}

function createJsonTransport(
  calls: CapturedCall[],
  responder?: (call: CapturedCall) => string
): HttpTransport {
  return {
    async request(opts) {
      const call: CapturedCall = {
        url: opts.url,
        body: String(opts.body || ''),
        headers: opts.headers
      };
      calls.push(call);
      const body = responder
        ? responder(call)
        : JSON.stringify({
            model: 'mock',
            choices: [{ message: { content: '连接正常' } }],
            usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9 }
          });
      return {
        status: 200,
        ok: true,
        headers: { 'content-type': 'application/json' },
        text: async () => body,
        json: async <T = unknown>() => JSON.parse(body) as T
      };
    },
    async stream() {
      throw new Error('stream transport is not used in this test');
    }
  };
}

function makeLiuyaoChart(chartId: string, summary: string, seed: string): ChartResult {
  const chart = divine({ mode: 'liuyao', method: 'coins', seed, question: `问题 ${seed}` });
  chart.chartId = chartId;
  chart.liuyao!.diagnosis.summary = summary;
  return chart;
}

function makeMeihuaChart(chartId: string, summary: string, numbers: [number, number]): ChartResult {
  const chart = divine({ mode: 'meihua', method: 'numbers', numbers, question: `梅花 ${chartId}` });
  chart.chartId = chartId;
  chart.meihua!.diagnosis.summary = summary;
  return chart;
}

function saveVerifiedCase(
  db: ServerAppInstance['db'],
  ownerId: string,
  chart: ChartResult,
  aiExcerpt: string
): void {
  db.readings.saveReading(ownerId, chart);
  db.readings.upsertVerification(ownerId, chart.chartId, {
    outcome: 'inaccurate',
    accuracyScore: 2,
    timingMatch: 'late',
    feedbackTags: ['应期偏晚'],
    actualEvent: `应验-${chart.chartId}`,
    userNotes: `备注-${chart.chartId}`
  });
  db.readings.saveInterpretation(ownerId, {
    chartId: chart.chartId,
    role: 'assistant',
    content: aiExcerpt
  });
}

afterEach(() => {
  while (apps.length > 0) apps.pop()?.close();
});

describe('Batch 0 server-http: anonymous ownership gate (P0-01 / SS-01)', () => {
  it('rejects anonymous personal business routes in cloud-server mode while keeping auth/system and access-pass flows', async () => {
    const { app, db } = spawnApp({ runtimeMode: 'cloud-server' });

    expect((await reqJson(app, '/api/v1/system/health')).status).toBe(200);
    expect((await reqJson(app, '/api/v1/auth/policy')).status).toBe(200);
    expect((await reqJson(app, '/openapi.json')).status).toBe(200);

    const blockedRequests: Array<[string, RequestInit?]> = [
      ['/api/v1/readings'],
      ['/api/v1/readings', { method: 'POST', body: JSON.stringify({ mode: 'liuyao', method: 'coins', seed: 'anon-cast', question: '匿名非法落盘' }) }],
      ['/api/v1/strategies/current'],
      ['/api/v1/ai/configs'],
      ['/api/v1/ai/configs', { method: 'POST', body: JSON.stringify({ name: 'Anon AI', provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-anon-test-123456' }) }],
      ['/api/v1/ai/interpret', { method: 'POST', body: JSON.stringify({ chartId: 'YJ-20260101-000001', stream: false }) }]
    ];
    for (const [path, init] of blockedRequests) {
      const res = await reqJson(app, path, init);
      expect(res.status).toBe(401);
      expect(res.body.code).toBe('UNAUTHORIZED');
      expect(String(res.body.requestId || '').length).toBeGreaterThan(0);
    }
    const anonCount = db.client.sqlite.prepare('SELECT COUNT(*) AS cnt FROM readings').get() as { cnt: number };
    expect(Number(anonCount.cnt)).toBe(0);

    const adminHeaders = await loginAdmin(app);
    expect((await reqJson(app, '/api/v1/readings', { headers: adminHeaders })).status).toBe(200);
    expect((await reqJson(app, '/api/v1/ai/configs', { headers: adminHeaders })).status).toBe(200);
    const adminCast = await reqJson(app, '/api/v1/readings', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ mode: 'liuyao', method: 'coins', seed: 'admin-cast', question: '管理员正常落盘' })
    });
    expect(adminCast.status).toBe(200);

    await reqJson(app, '/api/v1/admin/users-access/policy', {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ requireLoginToAccess: false, allowAccessCode: true })
    });
    const codeRes = await reqJson(app, '/api/v1/admin/users-access/access-codes', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ count: 1, maxUses: 1, sessionHours: 12, note: 'batch0 guest' })
    });
    const code = String((codeRes.body.accessCode as Record<string, unknown>).code);
    const redeem = await reqJson(app, '/api/v1/auth/access-code/verify', {
      method: 'POST',
      body: JSON.stringify({ code })
    });
    expect(redeem.status).toBe(200);
    const passRes = await reqJson(app, '/api/v1/readings', {
      headers: { 'X-Access-Pass': String(redeem.body.passToken) }
    });
    expect(passRes.status).toBe(200);
  });

  it('rejects anonymous local writes when a non-cloud client is not loopback', async () => {
    const { app } = spawnApp({ runtimeMode: 'web-server', trustProxy: true });
    const remote = await reqJson(app, '/api/v1/readings', { headers: { 'x-real-ip': '203.0.113.9' } });
    expect(remote.status).toBe(401);
    expect(remote.body.code).toBe('UNAUTHORIZED');

    const remoteSocketEnv = {
      incoming: { socket: { remoteAddress: '10.20.30.40', remotePort: 41000, remoteFamily: 'IPv4' } }
    };
    const remoteSocket = await app.request('/api/v1/readings', undefined, remoteSocketEnv as never);
    expect(remoteSocket.status).toBe(401);

    const loopback = await reqJson(app, '/api/v1/readings', { headers: { 'x-real-ip': '127.0.0.1' } });
    expect(loopback.status).toBe(200);
  });
});

describe('Batch 0 server-http: AI key retention boundary (P0-01 / SS-14)', () => {
  it('clears stored ciphertext when baseUrl or provider changes without a new plaintext key and rejects enc:v1 input', async () => {
    const calls: CapturedCall[] = [];
    const { app, db } = spawnApp({ aiTransport: createJsonTransport(calls) });
    const user = await registerUser(app, 'keyuser');
    const firstSecret = 'sk-keyuser-secret-11112222';
    const secondSecret = 'sk-keyuser-secret-33334444';

    const created = await reqJson(app, '/api/v1/ai/configs', {
      method: 'POST',
      headers: user.headers,
      body: JSON.stringify({
        name: 'Key Config',
        provider: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: firstSecret,
        model: 'deepseek-chat',
        isActive: true
      })
    });
    expect(created.status).toBe(200);
    const config = created.body.config as Record<string, unknown>;
    const configId = Number(config.id);
    expect(config.hasApiKey).toBe(true);
    const storedKey = db.client.sqlite.prepare('SELECT api_key FROM ai_configs WHERE id = ?').get(configId) as { api_key: string };
    expect(storedKey.api_key.startsWith('enc:v1:')).toBe(true);

    // Same endpoint + masked key keeps stored ciphertext.
    const sameEndpointUpdate = await reqJson(app, '/api/v1/ai/configs', {
      method: 'POST',
      headers: user.headers,
      body: JSON.stringify({
        id: configId,
        name: 'Key Config',
        provider: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: String(config.apiKey),
        model: 'deepseek-chat'
      })
    });
    expect(sameEndpointUpdate.status).toBe(200);
    expect((sameEndpointUpdate.body.config as Record<string, unknown>).hasApiKey).toBe(true);
    const stillStored = db.client.sqlite.prepare('SELECT api_key FROM ai_configs WHERE id = ?').get(configId) as { api_key: string };
    expect(stillStored.api_key).toBe(storedKey.api_key);

    // Changing baseUrl without a plaintext key clears the stored ciphertext.
    const changedBaseUrl = await reqJson(app, '/api/v1/ai/configs', {
      method: 'POST',
      headers: user.headers,
      body: JSON.stringify({
        id: configId,
        name: 'Key Config',
        provider: 'deepseek',
        baseUrl: 'https://1.1.1.1/v1',
        model: 'deepseek-chat'
      })
    });
    expect(changedBaseUrl.status).toBe(200);
    expect((changedBaseUrl.body.config as Record<string, unknown>).hasApiKey).toBe(false);
    const cleared = db.client.sqlite.prepare('SELECT api_key FROM ai_configs WHERE id = ?').get(configId) as { api_key: string };
    expect(cleared.api_key).toBe('');

    calls.length = 0;
    const probeAfterClear = await reqJson(app, '/api/v1/ai/test', {
      method: 'POST',
      headers: user.headers,
      body: JSON.stringify({ id: configId })
    });
    expect(probeAfterClear.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(calls[0]!.headers || {})).not.toContain(firstSecret);

    // Changing provider without a plaintext key also clears ciphertext.
    const second = await reqJson(app, '/api/v1/ai/configs', {
      method: 'POST',
      headers: user.headers,
      body: JSON.stringify({
        name: 'Second Config',
        provider: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: secondSecret,
        model: 'deepseek-chat',
        isActive: true
      })
    });
    const secondId = Number((second.body.config as Record<string, unknown>).id);
    const changedProvider = await reqJson(app, '/api/v1/ai/configs', {
      method: 'POST',
      headers: user.headers,
      body: JSON.stringify({
        id: secondId,
        name: 'Second Config',
        provider: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o'
      })
    });
    expect(changedProvider.status).toBe(200);
    expect((changedProvider.body.config as Record<string, unknown>).hasApiKey).toBe(false);

    // Reject pseudo-ciphertext pasted by users.
    const encryptedPrefix = await reqJson(app, '/api/v1/ai/configs', {
      method: 'POST',
      headers: user.headers,
      body: JSON.stringify({
        name: 'Bad Cipher',
        provider: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'enc:v1:111111111111111111111111:22222222222222222222222222222222:abcd',
        model: 'gpt-4o'
      })
    });
    expect(encryptedPrefix.status).toBe(400);

    // Admin draft probe must not reuse a stored key against a changed baseUrl.
    const adminHeaders = await loginAdmin(app);
    const managed = await reqJson(app, '/api/v1/admin/managed-ai/configs', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        name: 'Managed Key',
        provider: 'custom',
        baseUrl: 'https://8.8.8.8/v1',
        apiKey: 'sk-managed-secret-55667788',
        model: 'm1',
        enabled: true,
        isActive: true
      })
    });
    expect(managed.status).toBe(200);
    const managedId = Number((managed.body.config as Record<string, unknown>).id);
    calls.length = 0;
    const draftOverride = await reqJson(app, '/api/v1/admin/managed-ai/test', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ id: managedId, baseUrl: 'https://1.1.1.1/v1' })
    });
    expect(draftOverride.status).toBe(400);
    expect(calls).toHaveLength(0);

    const sameEndpointProbe = await reqJson(app, '/api/v1/admin/managed-ai/test', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ id: managedId })
    });
    expect(sameEndpointProbe.status).toBe(200);
    expect(sameEndpointProbe.body.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(calls[0]!.headers || {})).toContain('sk-managed-secret-55667788');
  });
});

describe('Batch 0 server-http: per-owner snapshot isolation (P1-05 / SS-06, P1-29)', () => {
  it('isolates analytics, interpret prompts, and optimize prompts for two users sharing a chartId', async () => {
    const calls: CapturedCall[] = [];
    const transport = createJsonTransport(calls, (call) => {
      const parsed = JSON.parse(call.body) as { response_format?: { type?: string } };
      const content = parsed.response_format?.type === 'json_object'
        ? JSON.stringify({
            diagnosisMarkdown: '## 策略诊断',
            proposedPatch: { liuyaoWeights: { xunkongPenalty: 1.35 } },
            changeSummary: '优化测试',
            rationale: '测试理由',
            targetedIssues: ['测试问题'],
            evidenceChartIds: []
          })
        : 'MOCK_INTERPRET_REPLY';
      return JSON.stringify({
        model: 'mock',
        choices: [{ message: { content } }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
      });
    });
    const { app, db } = spawnApp({ aiTransport: transport });
    const userA = await registerUser(app, 'snapA');
    const userB = await registerUser(app, 'snapB');

    const chartIdX1 = 'YJ-20260406-AAA111';
    const chartIdX2 = 'YJ-20260406-BBB222';
    const chartIdY = 'YJ-20260406-YYY333';
    const A_SUMMARY_X1 = 'A_SUMMARY_X1_UNIQUE';
    const B_SUMMARY_X1 = 'B_SUMMARY_X1_UNIQUE';
    const A_SUMMARY_X2 = 'A_SUMMARY_X2_UNIQUE';
    const B_SUMMARY_X2 = 'B_SUMMARY_X2_UNIQUE';
    const A_AI_X1 = 'A_AI_X1_UNIQUE';
    const B_AI_X1 = 'B_AI_X1_UNIQUE';
    const A_AI_X2 = 'A_AI_X2_UNIQUE';
    const B_AI_X2 = 'B_AI_X2_UNIQUE';

    saveVerifiedCase(db, userB.userId, makeLiuyaoChart(chartIdX1, B_SUMMARY_X1, 'seed-b-x1'), B_AI_X1);
    saveVerifiedCase(db, userA.userId, makeLiuyaoChart(chartIdX1, A_SUMMARY_X1, 'seed-a-x1'), A_AI_X1);
    saveVerifiedCase(db, userA.userId, makeLiuyaoChart(chartIdX2, A_SUMMARY_X2, 'seed-a-x2'), A_AI_X2);
    saveVerifiedCase(db, userB.userId, makeLiuyaoChart(chartIdX2, B_SUMMARY_X2, 'seed-b-x2'), B_AI_X2);
    db.readings.saveReading(userA.userId, makeLiuyaoChart(chartIdY, 'A_ACTIVE_Y_SUMMARY', 'seed-a-y'));

    const aAnalytics = await reqJson(app, '/api/v1/readings/analytics', { headers: userA.headers });
    expect(aAnalytics.status).toBe(200);
    const aCases = ((aAnalytics.body.analytics as Record<string, unknown>).recentVerifiedCases as Array<Record<string, unknown>>);
    const aCaseX1 = aCases.find((c) => c.chartId === chartIdX1)!;
    const aCaseX2 = aCases.find((c) => c.chartId === chartIdX2)!;
    expect(String(aCaseX1.diagnosisSummary)).toContain(A_SUMMARY_X1);
    expect(String(aCaseX1.diagnosisSummary)).not.toContain(B_SUMMARY_X1);
    expect(String(aCaseX2.lastAiReadingExcerpt)).toContain(A_AI_X2);
    expect(String(aCaseX2.lastAiReadingExcerpt)).not.toContain(B_AI_X2);

    const bAnalytics = await reqJson(app, '/api/v1/readings/analytics', { headers: userB.headers });
    expect(bAnalytics.status).toBe(200);
    const bCases = ((bAnalytics.body.analytics as Record<string, unknown>).recentVerifiedCases as Array<Record<string, unknown>>);
    const bCaseX1 = bCases.find((c) => c.chartId === chartIdX1)!;
    const bCaseX2 = bCases.find((c) => c.chartId === chartIdX2)!;
    expect(String(bCaseX1.diagnosisSummary)).toContain(B_SUMMARY_X1);
    expect(String(bCaseX1.lastAiReadingExcerpt)).toContain(B_AI_X1);
    expect(String(bCaseX2.diagnosisSummary)).toContain(B_SUMMARY_X2);
    expect(String(bCaseX2.lastAiReadingExcerpt)).toContain(B_AI_X2);

    const aiConfig = await reqJson(app, '/api/v1/ai/configs', {
      method: 'POST',
      headers: userA.headers,
      body: JSON.stringify({
        name: 'User A AI',
        provider: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'sk-usera-secret-12345678',
        model: 'deepseek-chat',
        isActive: true
      })
    });
    expect(aiConfig.status).toBe(200);

    calls.length = 0;
    const interpret = await reqJson(app, '/api/v1/ai/interpret', {
      method: 'POST',
      headers: userA.headers,
      body: JSON.stringify({ chartId: chartIdY, stream: false })
    });
    expect(interpret.status).toBe(200);
    expect(calls.length).toBeGreaterThan(0);
    const interpretPrompt = calls.map((c) => c.body).join('\n');
    expect(interpretPrompt).toContain(A_SUMMARY_X1);
    for (const forbidden of [B_SUMMARY_X1, B_SUMMARY_X2, B_AI_X1, B_AI_X2]) {
      expect(interpretPrompt).not.toContain(forbidden);
    }

    calls.length = 0;
    const optimize = await reqJson(app, '/api/v1/strategies/optimize', {
      method: 'POST',
      headers: userA.headers,
      body: JSON.stringify({ preferAi: true, apply: false })
    });
    expect(optimize.status).toBe(200);
    expect(optimize.body.analyzerMode, JSON.stringify(optimize.body.run)).toBe('ai');
    expect(calls.length).toBeGreaterThan(0);
    const optimizePrompt = calls.map((c) => c.body).join('\n');
    expect(optimizePrompt).toContain(A_SUMMARY_X1);
    for (const forbidden of [B_SUMMARY_X1, B_SUMMARY_X2, B_AI_X1, B_AI_X2]) {
      expect(optimizePrompt).not.toContain(forbidden);
    }
  });

  it('filters related verified cases to the active school before slicing (P1-29)', async () => {
    const calls: CapturedCall[] = [];
    const { app, db } = spawnApp({ aiTransport: createJsonTransport(calls) });
    const user = await registerUser(app, 'schooluser');
    db.readings.saveReading(user.userId, makeMeihuaChart('YJ-20260406-MMM111', 'MEIHUA_ACTIVE_SUMMARY', [3, 6]));
    const liuyao = makeLiuyaoChart('YJ-20260406-LLL222', 'CROSS_SCHOOL_SUMMARY_MARKER', 'seed-liuyao');
    liuyao.category = { id: 'general', name: '综合占问' };
    saveVerifiedCase(db, user.userId, liuyao, 'CROSS_SCHOOL_AI_MARKER');

    const aiConfig = await reqJson(app, '/api/v1/ai/configs', {
      method: 'POST',
      headers: user.headers,
      body: JSON.stringify({
        name: 'Meihua AI',
        provider: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'sk-school-secret-12345678',
        model: 'deepseek-chat',
        isActive: true
      })
    });
    expect(aiConfig.status).toBe(200);

    calls.length = 0;
    const interpret = await reqJson(app, '/api/v1/ai/interpret', {
      method: 'POST',
      headers: user.headers,
      body: JSON.stringify({ chartId: 'YJ-20260406-MMM111', stream: false })
    });
    expect(interpret.status).toBe(200);
    const prompt = calls.map((c) => c.body).join('\n');
    expect(prompt).not.toContain('CROSS_SCHOOL_SUMMARY_MARKER');
    expect(prompt).not.toContain('CROSS_SCHOOL_AI_MARKER');
  });
});

describe('Batch 0 server-http: request body size limit (P1-11 / SS-31)', () => {
  it('returns 413 PAYLOAD_TOO_LARGE for oversized Content-Length and chunked bodies', async () => {
    const { app } = spawnApp();
    const oversized = JSON.stringify({
      mode: 'liuyao',
      method: 'coins',
      question: 'x'.repeat(2 * 1024 * 1024 + 256)
    });
    const lengthRes = await reqJson(app, '/api/v1/readings', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(oversized))
      },
      body: oversized
    });
    expect(lengthRes.status).toBe(413);
    expect(lengthRes.body.code).toBe('PAYLOAD_TOO_LARGE');
    expect(String(lengthRes.body.requestId || '').length).toBeGreaterThan(0);

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('{"question":"'));
        for (let i = 0; i < 3; i += 1) controller.enqueue(encoder.encode('y'.repeat(1024 * 1024)));
        controller.enqueue(encoder.encode('"}'));
        controller.close();
      }
    });
    const chunkedInit = {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'transfer-encoding': 'chunked'
      },
      body: stream,
      duplex: 'half'
    } as RequestInit;
    const chunkedRes = await app.request('/api/v1/readings', chunkedInit);
    expect(chunkedRes.status).toBe(413);
    const chunkedBody = (await chunkedRes.json()) as Record<string, unknown>;
    expect(chunkedBody.code).toBe('PAYLOAD_TOO_LARGE');
    expect(String(chunkedBody.requestId || '').length).toBeGreaterThan(0);
  });

  it('allows >=3.2MB admin archive import requests on relaxed routes', async () => {
    const { app } = spawnApp();
    const adminHeaders = await loginAdmin(app);
    const largeBody = JSON.stringify({
      confirm: 'IMPORT_LEGACY_V1_CONFIRMED',
      sourceType: 'account_json_v1',
      dryRun: true,
      payload: { readings: [], padding: 'z'.repeat(3_500_000) }
    });
    expect(Buffer.byteLength(largeBody)).toBeGreaterThan(3.2 * 1024 * 1024);
    const res = await reqJson(app, '/api/v1/admin/system-data/import-legacy-v1', {
      method: 'POST',
      headers: adminHeaders,
      body: largeBody
    });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);

    const backupRes = await reqJson(app, '/api/v1/admin/system-data/backup', { headers: adminHeaders });
    expect(backupRes.status).toBe(200);
    const paddedBackup = { ...backupRes.body, padding: 'w'.repeat(3_500_000) };
    const restoreBody = JSON.stringify({
      confirm: AdminRestoreBackupRequestSchema.shape.confirm.value,
      mode: 'merge',
      dryRun: true,
      backup: paddedBackup
    });
    expect(Buffer.byteLength(restoreBody)).toBeGreaterThan(3.2 * 1024 * 1024);
    const restoreRes = await reqJson(app, '/api/v1/admin/system-data/restore', {
      method: 'POST',
      headers: adminHeaders,
      body: restoreBody
    });
    expect(restoreRes.status).toBe(200);
    expect(restoreRes.body.ok).toBe(true);
  });
});

describe('Batch 0 server-http: secret sanitization in metrics (P1-12)', () => {
  it('sanitizes and bounds metrics_json on persistence and return', () => {
    const { db } = spawnApp();
    const rawSecret = 'sk-metrics-secret-987654';
    const bearerSecret = 'Bearer abcdefgh123456';
    const created = db.strategies.createOptimizationRun({
      ownerId: 'local',
      metrics: {
        aiFallbackReason: `调用失败 https://x.test/?api_key=${rawSecret} ${bearerSecret}`,
        longNote: 'n'.repeat(900),
        nested: { token: rawSecret }
      }
    });
    const returned = JSON.stringify(created.metrics);
    expect(returned).not.toContain(rawSecret);
    expect(returned).not.toContain('Bearer abcdefgh123456');
    expect(String(created.metrics.longNote).length).toBeLessThanOrEqual(500);
    const row = db.client.sqlite.prepare('SELECT metrics_json FROM optimization_runs WHERE id = ?').get(created.id) as { metrics_json: string };
    expect(row.metrics_json).not.toContain(rawSecret);
    expect(row.metrics_json).not.toContain('Bearer abcdefgh123456');

    const stored = db.strategies.getOptimizationRun(created.id)!;
    expect(JSON.stringify(stored.metrics)).not.toContain(rawSecret);
  });

  it('does not expose upstream errors with keys through strategies and admin optimization routes', async () => {
    const transport: HttpTransport = {
      async request() {
        throw new Error('upstream failed https://ai.example.test/v1?api_key=sk-route-secret-445566');
      },
      async stream() {
        throw new Error('unused');
      }
    };
    const { app, db } = spawnApp({ aiTransport: transport });
    const user = await registerUser(app, 'metricuser');
    const cast = await reqJson(app, '/api/v1/readings', {
      method: 'POST',
      headers: user.headers,
      body: JSON.stringify({ mode: 'liuyao', method: 'coins', seed: 'metric-seed', question: '脱敏测试' })
    });
    expect(cast.status).toBe(200);
    const chartId = String((cast.body.chart as Record<string, unknown>).chartId);
    await reqJson(app, `/api/v1/readings/${chartId}/verification`, {
      method: 'PUT',
      headers: user.headers,
      body: JSON.stringify({ outcome: 'inaccurate', accuracyScore: 2, timingMatch: 'late', feedbackTags: ['应期偏晚'], actualEvent: '延迟' })
    });
    const config = await reqJson(app, '/api/v1/ai/configs', {
      method: 'POST',
      headers: user.headers,
      body: JSON.stringify({
        name: 'Metric AI',
        provider: 'custom',
        baseUrl: 'https://ai.example.test/v1',
        apiKey: 'sk-route-secret-445566',
        model: 'm1',
        isActive: true
      })
    });
    expect(config.status).toBe(200);
    const opt = await reqJson(app, '/api/v1/strategies/optimize', {
      method: 'POST',
      headers: user.headers,
      body: JSON.stringify({ preferAi: true, apply: false })
    });
    expect(opt.status).toBe(200);
    expect(JSON.stringify(opt.body)).not.toContain('sk-route-secret-445566');
    const run = (opt.body.run as Record<string, unknown>) || {};
    const runId = Number(run.id);
    const row = db.client.sqlite.prepare('SELECT metrics_json FROM optimization_runs WHERE id = ?').get(runId) as { metrics_json: string };
    expect(row.metrics_json).not.toContain('sk-route-secret-445566');
    const logs = db.client.sqlite.prepare("SELECT error_message FROM ai_usage_logs WHERE action = 'optimize' AND status = 'error'").all() as Array<{ error_message: string }>;
    for (const log of logs) expect(log.error_message).not.toContain('sk-route-secret-445566');

    // Admin cohort optimization route also sanitizes fallback reasons.
    const adminHeaders = await loginAdmin(app);
    const adminLogin = await reqJson(app, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ account: 'rootadmin', password: ADMIN_PASSWORD })
    });
    const adminId = String((adminLogin.body.user as Record<string, unknown>).id);
    saveVerifiedCase(db, adminId, makeLiuyaoChart('YJ-20260406-ADM111', 'ADMIN_SUMMARY', 'admin-seed'), 'ADMIN_AI');
    const managed = await reqJson(app, '/api/v1/admin/managed-ai/configs', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        name: 'Admin Metric Managed',
        provider: 'custom',
        baseUrl: 'https://ai.example.test/v1',
        apiKey: 'sk-route-secret-445566',
        model: 'm1',
        enabled: true,
        isActive: true
      })
    });
    expect(managed.status).toBe(200);
    const adminOpt = await reqJson(app, '/api/v1/admin/strategy-cohort/optimize', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ userIds: [adminId], preferAi: true, apply: false, targetScope: 'global_default' })
    });
    expect(adminOpt.status).toBe(200);
    expect(JSON.stringify(adminOpt.body)).not.toContain('sk-route-secret-445566');
    const adminRun = adminOpt.body.run as Record<string, unknown>;
    const adminRow = db.client.sqlite.prepare('SELECT metrics_json FROM optimization_runs WHERE id = ?').get(Number(adminRun.id)) as { metrics_json: string };
    expect(adminRow.metrics_json).not.toContain('sk-route-secret-445566');
  });
});

describe('Batch 0 server-http: connectivity probe and empty reply handling (P1-34)', () => {
  it('returns ok:false for empty replies, 200-wrapped errors, and HTML bodies on admin connectivity probes', async () => {
    let mode: 'empty' | 'error' | 'html' = 'empty';
    const transport: HttpTransport = {
      async request() {
        if (mode === 'empty') {
          const body = JSON.stringify({ choices: [{ message: { content: '   ' } }] });
          return { status: 200, ok: true, headers: { 'content-type': 'application/json' }, text: async () => body, json: async <T = unknown>() => JSON.parse(body) as T };
        }
        if (mode === 'error') {
          const body = JSON.stringify({ error: { message: 'quota exceeded sk-probe-secret-1234' } });
          return { status: 200, ok: true, headers: { 'content-type': 'application/json' }, text: async () => body, json: async <T = unknown>() => JSON.parse(body) as T };
        }
        const body = '<html>bad gateway sk-probe-secret-1234</html>';
        return { status: 200, ok: true, headers: { 'content-type': 'text/html' }, text: async () => body, json: async <T = unknown>() => JSON.parse(body) as T };
      },
      async stream() {
        throw new Error('unused');
      }
    };
    const { app } = spawnApp({ aiTransport: transport });
    const adminHeaders = await loginAdmin(app);
    const managed = await reqJson(app, '/api/v1/admin/managed-ai/configs', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        name: 'Probe Managed',
        provider: 'custom',
        baseUrl: 'https://8.8.8.8/v1',
        apiKey: 'sk-probe-secret-1234',
        model: 'm1',
        enabled: true,
        isActive: true
      })
    });
    expect(managed.status).toBe(200);
    const managedId = Number((managed.body.config as Record<string, unknown>).id);

    for (const nextMode of ['empty', 'error', 'html'] as const) {
      mode = nextMode;
      const draft = await reqJson(app, '/api/v1/admin/managed-ai/test', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ provider: 'custom', baseUrl: 'https://8.8.8.8/v1', apiKey: 'sk-probe-secret-1234', model: 'm1' })
      });
      expect(draft.status).toBe(200);
      expect(draft.body.ok).toBe(false);
      expect(String(draft.body.error || '').length).toBeGreaterThan(0);
      expect(JSON.stringify(draft.body)).not.toContain('sk-probe-secret-1234');

      const saved = await reqJson(app, `/api/v1/admin/managed-ai/configs/${managedId}/test`, {
        method: 'POST',
        headers: adminHeaders
      });
      expect(saved.status).toBe(200);
      expect(saved.body.ok).toBe(false);
      expect(JSON.stringify(saved.body)).not.toContain('sk-probe-secret-1234');
    }
  });

  it('refuses to persist empty AI replies and never emits done on empty streams', async () => {
    const emptyJson = JSON.stringify({ choices: [{ message: { content: '   ' } }] });
    const transport: HttpTransport = {
      async request() {
        return { status: 200, ok: true, headers: { 'content-type': 'application/json' }, text: async () => emptyJson, json: async <T = unknown>() => JSON.parse(emptyJson) as T };
      },
      async stream() {
        return {
          status: 200,
          ok: true,
          headers: { 'content-type': 'application/json' },
          text: async () => emptyJson,
          json: async <T = unknown>() => JSON.parse(emptyJson) as T,
          async *stream() {
            yield '';
          }
        };
      }
    };
    const { app, db } = spawnApp({ aiTransport: transport });
    const user = await registerUser(app, 'emptyuser');
    const config = await reqJson(app, '/api/v1/ai/configs', {
      method: 'POST',
      headers: user.headers,
      body: JSON.stringify({
        name: 'Empty AI',
        provider: 'custom',
        baseUrl: 'https://ai.example.test/v1',
        apiKey: 'sk-empty-secret-12345678',
        model: 'm1',
        isActive: true
      })
    });
    expect(config.status).toBe(200);
    const cast = await reqJson(app, '/api/v1/readings', {
      method: 'POST',
      headers: user.headers,
      body: JSON.stringify({ mode: 'liuyao', method: 'coins', seed: 'empty-reply-seed', question: '空回复测试' })
    });
    expect(cast.status).toBe(200);
    const chartId = String((cast.body.chart as Record<string, unknown>).chartId);

    const nonStream = await reqJson(app, '/api/v1/ai/interpret', {
      method: 'POST',
      headers: user.headers,
      body: JSON.stringify({ chartId, stream: false })
    });
    expect(nonStream.status).toBe(502);
    const countAfterJson = db.client.sqlite.prepare('SELECT COUNT(*) AS cnt FROM ai_interpretations WHERE owner_id = ? AND chart_id = ?').get(user.userId, chartId) as { cnt: number };
    expect(Number(countAfterJson.cnt)).toBe(0);

    const streamRes = await app.request('/api/v1/ai/interpret', {
      method: 'POST',
      headers: { ...user.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ chartId, stream: true })
    });
    expect(streamRes.status).toBe(200);
    const sseText = await streamRes.text();
    const events = sseText
      .split('\n\n')
      .map((block) => block.split('\n').find((line) => line.startsWith('data:'))?.slice(5).trim())
      .filter((x): x is string => Boolean(x))
      .map((raw) => JSON.parse(raw) as Record<string, unknown>);
    expect(events.some((ev) => ev.type === 'error')).toBe(true);
    expect(events.some((ev) => ev.type === 'done')).toBe(false);
    const countAfterStream = db.client.sqlite.prepare('SELECT COUNT(*) AS cnt FROM ai_interpretations WHERE owner_id = ? AND chart_id = ?').get(user.userId, chartId) as { cnt: number };
    expect(Number(countAfterStream.cnt)).toBe(0);
  });
});
