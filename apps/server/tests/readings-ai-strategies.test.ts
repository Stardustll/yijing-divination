import { afterEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { AiSseEventSchema } from '@yijing/contracts';
import type { HttpTransport } from '@yijing/ai';
import { createServerApp, type ServerAppInstance } from '../src/app.js';
import { readings as readingsTable } from '../src/db/schema/index.js';

const apps: ServerAppInstance[] = [];

function createMockAiTransport(): HttpTransport {
  return {
    async request(opts) {
      const parsed = opts.body ? (JSON.parse(opts.body) as { response_format?: { type?: string } }) : {};
      const content = parsed.response_format?.type === 'json_object'
        ? JSON.stringify({
            diagnosisMarkdown: '## AI 优化诊断\n提升旬空警示权重',
            proposedPatch: { liuyaoWeights: { xunkongPenalty: 1.35 } },
            changeSummary: 'AI 调优旬空警示权重',
            rationale: '历史案例多次忽视空破',
            targetedIssues: ['忽视空破'],
            evidenceChartIds: []
          })
        : '连接正常';
      const body = JSON.stringify({
        model: 'deepseek-v4-pro',
        choices: [{ message: { content } }],
        usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 }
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
      const chunks = [
        'data: {"model":"deepseek-v4-pro","choices":[{"delta":{"reasoning_content":"审察世应与用神"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"### 一、卦象总览\\n用神旺相"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"，主线吉利。"}}],"usage":{"prompt_tokens":120,"completion_tokens":45,"total_tokens":165}}\n\n',
        'data: [DONE]\n\n'
      ];
      return {
        status: 200,
        ok: true,
        headers: { 'content-type': 'text/event-stream' },
        text: async () => '',
        async *stream() {
          for (const c of chunks) yield c;
        }
      };
    }
  };
}

function spawnApp(opts: Parameters<typeof createServerApp>[0] = {}): ServerAppInstance {
  const inst = createServerApp({
    dbPath: ':memory:',
    keyring: false,
    masterKey: 'test-master-key-ai-suite-123456',
    adminUsername: 'admin',
    adminPassword: 'AdminPassword123!',
    rateLimit: false,
    aiTransport: createMockAiTransport(),
    ...opts
  });
  apps.push(inst);
  return inst;
}

async function reqJson(app: ServerAppInstance['app'], path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
  const res = await app.request(path, { ...init, headers });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

afterEach(() => {
  while (apps.length > 0) apps.pop()?.close();
});

describe('Drizzle ORM, Readings, Managed AI Pool/Quota/SSE, Admin Privacy Boundary, Strategies & OpenAPI', () => {
  it('exposes valid OpenAPI 3.1 JSON at /openapi.json and executes Drizzle ORM typed queries on node:sqlite', async () => {
    const { app, db } = spawnApp();
    const docRes = await reqJson(app, '/openapi.json');
    expect(docRes.status).toBe(200);
    expect(docRes.body.openapi).toBe('3.1.0');
    const paths = docRes.body.paths as Record<string, unknown>;
    expect(paths['/api/v1/system/health']).toBeDefined();
    expect(paths['/api/v1/sync/preflight']).toBeDefined();
    expect(paths['/api/v1/sync/push-pull']).toBeDefined();
    expect(paths['/api/v1/admin/managed-ai/configs']).toBeDefined();

    // Cast via API and read back directly using Drizzle ORM query builder
    const castRes = await reqJson(app, '/api/v1/readings', {
      method: 'POST',
      body: JSON.stringify({ mode: 'liuyao', method: 'coins', seed: 'drizzle-check', question: '测试 Drizzle 查询' })
    });
    expect(castRes.status).toBe(200);
    const chartId = String((castRes.body.chart as Record<string, unknown>).chartId);

    const rows = await db.client.drizzle.select().from(readingsTable).where(eq(readingsTable.chartId, chartId));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.question).toBe('测试 Drizzle 查询');
    expect(rows[0]?.syncSeq).toBeGreaterThan(0);

    // HTML export enforces strict CSP
    const htmlRes = await app.request(`/api/v1/readings/${chartId}/export/html`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('content-security-policy')).toContain("default-src 'none'");
  });

  it('enforces Managed AI pool, daily quota 429, SSE streaming, follow-up thread, and admin private-key isolation', async () => {
    const { app, db } = spawnApp();
    const adminLogin = await reqJson(app, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ account: 'admin', password: 'AdminPassword123!' })
    });
    const adminHeaders = { Authorization: `Bearer ${String(adminLogin.body.token)}` };

    const userReg = await reqJson(app, '/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username: 'user1', password: 'Password123' })
    });
    const userToken = String(userReg.body.token);
    const userId = String((userReg.body.user as Record<string, unknown>).id);
    const userHeaders = { Authorization: `Bearer ${userToken}` };

    // User saves a personal private API key -> encrypted at rest (enc:v1:...)
    const secretKey = 'sk-private-user-secret-999999999';
    const savePersonal = await reqJson(app, '/api/v1/ai/configs', {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({
        name: 'My Personal DeepSeek',
        provider: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: secretKey,
        model: 'deepseek-v4-pro',
        isActive: true
      })
    });
    expect(savePersonal.status).toBe(200);
    expect((savePersonal.body.config as Record<string, unknown>).apiKey).toBe('sk-****9999');

    // Verify encrypted at rest in SQLite
    const rawRow = db.client.sqlite.prepare('SELECT api_key FROM ai_configs WHERE owner_id = ?').get(userId) as { api_key: string };
    expect(rawRow.api_key.startsWith('enc:v1:')).toBe(true);
    expect(rawRow.api_key).not.toContain(secretKey);

    // ADMIN PRIVACY BOUNDARY: admin managed-ai list, user detail, and full-site backup MUST NOT leak private user AI configs/keys!
    const adminManaged = await reqJson(app, '/api/v1/admin/managed-ai/configs', { headers: adminHeaders });
    expect(JSON.stringify(adminManaged.body)).not.toContain('My Personal DeepSeek');
    expect(JSON.stringify(adminManaged.body)).not.toContain(secretKey);

    const adminUserDetail = await reqJson(app, `/api/v1/admin/users-access/users/${userId}/data`, { headers: adminHeaders });
    expect(JSON.stringify(adminUserDetail.body)).not.toContain('My Personal DeepSeek');
    expect(JSON.stringify(adminUserDetail.body)).not.toContain(secretKey);

    const backupRes = await reqJson(app, '/api/v1/admin/system-data/backup', { headers: adminHeaders });
    expect(JSON.stringify(backupRes.body)).not.toContain('My Personal DeepSeek');
    expect(JSON.stringify(backupRes.body)).not.toContain(secretKey);

    // Admin adds a managed AI channel & enables force-managed mode with dailyLimitPerUser = 1
    const createManaged = await reqJson(app, '/api/v1/admin/managed-ai/configs', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        name: 'Site Managed DeepSeek',
        provider: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'sk-managed-pool-secret-88888888',
        model: 'deepseek-v4-pro',
        distributionScope: 'all_users',
        isActive: true
      })
    });
    expect(createManaged.status).toBe(200);

    await reqJson(app, '/api/v1/admin/managed-ai/policy', {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ enabled: true, allowUserCustomAi: false, dailyLimitPerUser: 1 })
    });

    // User sees managed channel with baseUrl & apiKey stripped
    const userAiList = await reqJson(app, '/api/v1/ai/configs', { headers: userHeaders });
    const managedItem = (userAiList.body.items as Array<Record<string, unknown>>).find((i) => i.isManaged === true);
    expect(managedItem).toBeDefined();
    expect(managedItem?.baseUrl).toBe('');
    expect(managedItem?.apiKey).toBe('');

    // User cannot create personal config while force-managed
    const blockedCustom = await reqJson(app, '/api/v1/ai/configs', {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ name: 'Blocked', provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-1234567890' })
    });
    expect(blockedCustom.status).toBe(403);
    expect(blockedCustom.body.code).toBe('CUSTOM_AI_DISABLED');

    // Cast reading and run SSE streaming interpretation (consumes quota 1/1)
    const cast = await reqJson(app, '/api/v1/readings', {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ mode: 'liuyao', method: 'coins', seed: 'sse-seed-1', question: '项目能否顺利上线？' })
    });
    const chartId = String((cast.body.chart as Record<string, unknown>).chartId);

    const sseRes = await app.request('/api/v1/ai/interpret', {
      method: 'POST',
      headers: { ...userHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ chartId, stream: true })
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');
    const sseText = await sseRes.text();
    const events = sseText
      .split('\n\n')
      .map((block) => block.split('\n').find((l) => l.startsWith('data:'))?.slice(5).trim())
      .filter((x): x is string => Boolean(x))
      .map((raw) => JSON.parse(raw) as Record<string, unknown>);

    expect(events[0]?.type).toBe('meta');
    expect(events[events.length - 1]?.type).toBe('done');
    expect(events.map((e) => e.type)).toEqual(['meta', 'reasoning', 'delta', 'delta', 'done']);
    for (const ev of events) {
      expect(AiSseEventSchema.safeParse(ev).success).toBe(true);
    }
    const doneEvent = events[events.length - 1] as Record<string, unknown>;
    expect(doneEvent.userInterpretationRecord ?? null).toBeNull();
    const doneAssistantRecord = doneEvent.interpretationRecord as Record<string, unknown>;
    expect(typeof doneAssistantRecord.clientUid).toBe('string');
    const initialDbRow = db.client.sqlite.prepare(
      "SELECT client_uid FROM ai_interpretations WHERE chart_id = ? AND role = 'assistant' ORDER BY id DESC LIMIT 1"
    ).get(chartId) as { client_uid: string };
    expect(doneAssistantRecord.clientUid).toBe(initialDbRow.client_uid);

    // Second managed call hits daily quota 429 on BOTH /api/v1/ai/followup AND /api/v1/strategies/optimize!
    await reqJson(app, `/api/v1/readings/${chartId}/verification`, {
      method: 'PUT',
      headers: userHeaders,
      body: JSON.stringify({ outcome: 'inaccurate', accuracyScore: 2, timingMatch: 'late', feedbackTags: ['忽视空破', '应期偏晚'], actualEvent: '延期一周' })
    });
    const optQuotaHit = await reqJson(app, '/api/v1/strategies/optimize', {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ preferAi: true, apply: false })
    });
    expect(optQuotaHit.status).toBe(429);
    expect(optQuotaHit.body.code).toBe('MANAGED_AI_QUOTA_EXCEEDED');

    const quotaHit = await reqJson(app, '/api/v1/ai/followup', {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ chartId, question: '下周二合适吗？', stream: false })
    });
    expect(quotaHit.status).toBe(429);
    expect(quotaHit.body.code).toBe('MANAGED_AI_QUOTA_EXCEEDED');

    // Increase quota -> /api/v1/strategies/optimize succeeds with AI & records ai_usage_logs (action='optimize')
    await reqJson(app, '/api/v1/admin/managed-ai/policy', {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ dailyLimitPerUser: 5 })
    });
    const aiOptOk = await reqJson(app, '/api/v1/strategies/optimize', {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ preferAi: true, apply: false })
    });
    expect(aiOptOk.status).toBe(200);
    expect(aiOptOk.body.analyzerMode).toBe('ai');
    const usageAfterOpt = await reqJson(app, '/api/v1/ai/usage', { headers: userHeaders });
    expect((usageAfterOpt.body.items as Array<Record<string, unknown>>).some((u) => u.action === 'optimize' && u.status === 'ok')).toBe(true);

    const followOk = await reqJson(app, '/api/v1/ai/followup', {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ chartId, question: '下周二合适吗？', stream: false })
    });
    expect(followOk.status).toBe(200);
    const followUser = followOk.body.userInterpretationRecord as Record<string, unknown>;
    const followAssistant = followOk.body.interpretationRecord as Record<string, unknown>;
    expect(followUser?.role).toBe('user');
    expect(followUser?.content).toBe('下周二合适吗？');
    expect(followAssistant?.role).toBe('assistant');
    expect(typeof followUser?.clientUid).toBe('string');
    expect(typeof followAssistant?.clientUid).toBe('string');
    expect(followUser?.clientUid).not.toBe(followAssistant?.clientUid);
    const thread = await reqJson(app, `/api/v1/readings/${chartId}/interpretations`, { headers: userHeaders });
    expect((thread.body.items as unknown[]).length).toBe(3); // assistant + user followup + assistant reply
    const threadItems = thread.body.items as Array<Record<string, unknown>>;
    expect(threadItems[1]?.clientUid).toBe(followUser?.clientUid);
    expect(threadItems[2]?.clientUid).toBe(followAssistant?.clientUid);
    const followDbRows = db.client.sqlite.prepare(
      'SELECT role, client_uid FROM ai_interpretations WHERE chart_id = ? ORDER BY id ASC'
    ).all(chartId) as Array<{ role: string; client_uid: string }>;
    expect(followDbRows.map((row) => row.client_uid)).toEqual(threadItems.map((item) => item.clientUid));

    const streamFollowRes = await app.request('/api/v1/ai/followup', {
      method: 'POST',
      headers: { ...userHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ chartId, question: '如果改到周三下午呢？', stream: true })
    });
    expect(streamFollowRes.status).toBe(200);
    const streamFollowEvents = (await streamFollowRes.text())
      .split('\n\n')
      .map((block) => block.split('\n').find((l) => l.startsWith('data:'))?.slice(5).trim())
      .filter((x): x is string => Boolean(x))
      .map((raw) => JSON.parse(raw) as Record<string, unknown>);
    const streamDone = streamFollowEvents[streamFollowEvents.length - 1] as Record<string, unknown>;
    expect(streamDone.type).toBe('done');
    const streamUser = streamDone.userInterpretationRecord as Record<string, unknown>;
    const streamAssistant = streamDone.interpretationRecord as Record<string, unknown>;
    expect(streamUser?.role).toBe('user');
    expect(streamUser?.content).toBe('如果改到周三下午呢？');
    expect(streamAssistant?.role).toBe('assistant');
    expect(typeof streamUser?.clientUid).toBe('string');
    expect(typeof streamAssistant?.clientUid).toBe('string');
    expect(streamUser?.clientUid).not.toBe(streamAssistant?.clientUid);
    const streamDbRows = db.client.sqlite.prepare(
      'SELECT role, client_uid FROM ai_interpretations WHERE chart_id = ? ORDER BY id DESC LIMIT 2'
    ).all(chartId) as Array<{ role: string; client_uid: string }>;
    expect(streamDbRows[1]).toEqual({ role: 'user', client_uid: streamUser?.clientUid });
    expect(streamDbRows[0]).toEqual({ role: 'assistant', client_uid: streamAssistant?.clientUid });

    // Run statistical strategy optimization + apply + rollback
    const opt = await reqJson(app, '/api/v1/strategies/optimize', {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ preferAi: false, apply: false })
    });
    expect(opt.status).toBe(200);
    const runId = Number((opt.body.run as Record<string, unknown>).id);
    const applied = await reqJson(app, `/api/v1/strategies/optimizations/${runId}/apply`, { method: 'POST', headers: userHeaders });
    expect(applied.status).toBe(200);
    expect((applied.body.appliedStrategy as Record<string, unknown>).version).toBe(2);

    const rolled = await reqJson(app, `/api/v1/strategies/optimizations/${runId}/rollback`, { method: 'POST', headers: userHeaders });
    expect(rolled.status).toBe(200);
    expect((rolled.body.activeStrategy as Record<string, unknown>).version).toBe(1);

    // Filter readings by followUp=with_followup & sort=verified_desc
    const filteredReadings = await reqJson(
      app,
      '/api/v1/readings?followUp=with_followup&sort=verified_desc',
      { headers: userHeaders }
    );
    expect(filteredReadings.status).toBe(200);
    expect(filteredReadings.body.total).toBe(1);
  });

  it('blocks cloud metadata & private SSRF URLs in cloud-server mode and guards concurrent managed AI quota slots', async () => {
    const gate = Promise.withResolvers<void>();
    const slowTransport: HttpTransport = {
      async request() {
        await gate.promise;
        const body = JSON.stringify({ model: 'deepseek-v4-pro', choices: [{ message: { content: '慢响应完成' } }] });
        return {
          status: 200,
          ok: true,
          headers: { 'content-type': 'application/json' },
          text: async () => body,
          json: async <T = unknown>() => JSON.parse(body) as T
        };
      },
      async stream() {
        throw new Error('unused');
      }
    };

    const { app } = spawnApp({
      runtimeMode: 'cloud-server',
      adminPassword: 'CloudAdminPassword1234!',
      aiTransport: slowTransport
    });
    const adminLogin = await reqJson(app, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ account: 'admin', password: 'CloudAdminPassword1234!' })
    });
    const adminHeaders = { Authorization: `Bearer ${String(adminLogin.body.token)}` };

    const reg = await reqJson(app, '/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username: 'clouduser', password: 'Password123' })
    });
    const cookieHeader = String(reg.headers.get('set-cookie') || '').split(';')[0]!;
    expect(cookieHeader).toContain('yijing_session=');
    const cookieAuthHeaders = { Cookie: cookieHeader };

    // Cookie dual-auth works cleanly & SSRF blocks metadata + private loopback in cloud-server mode
    const ssrfMeta = await reqJson(app, '/api/v1/ai/configs', {
      method: 'POST',
      headers: cookieAuthHeaders,
      body: JSON.stringify({ name: 'Meta', provider: 'custom', baseUrl: 'http://169.254.169.254/latest', apiKey: 'sk-123456789' })
    });
    expect(ssrfMeta.status).toBe(400);

    const ssrfLoopback = await reqJson(app, '/api/v1/ai/configs', {
      method: 'POST',
      headers: cookieAuthHeaders,
      body: JSON.stringify({ name: 'Local', provider: 'custom', baseUrl: 'http://127.0.0.1:11434/v1', apiKey: 'sk-123456789' })
    });
    expect(ssrfLoopback.status).toBe(400);

    // Concurrent managed AI quota guard: dailyLimit=1 blocks second concurrent in-flight call immediately!
    await reqJson(app, '/api/v1/admin/managed-ai/configs', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        name: 'Slow Managed',
        provider: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'sk-managed-1234567890',
        model: 'deepseek-v4-pro',
        isActive: true
      })
    });
    await reqJson(app, '/api/v1/admin/managed-ai/policy', {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ enabled: true, allowUserCustomAi: false, dailyLimitPerUser: 1 })
    });

    const cast = await reqJson(app, '/api/v1/readings', {
      method: 'POST',
      headers: cookieAuthHeaders,
      body: JSON.stringify({ mode: 'zhouyi', method: 'dayan', seed: 'concurrency-test', question: '并发额度验证' })
    });
    const chartId = String((cast.body.chart as Record<string, unknown>).chartId);

    const firstPromise = reqJson(app, '/api/v1/ai/interpret', {
      method: 'POST',
      headers: cookieAuthHeaders,
      body: JSON.stringify({ chartId, stream: false })
    });
    // Yield microtasks so first call reserves its in-flight slot
    await new Promise((r) => setTimeout(r, 20));

    const secondRes = await reqJson(app, '/api/v1/ai/interpret', {
      method: 'POST',
      headers: cookieAuthHeaders,
      body: JSON.stringify({ chartId, stream: false })
    });
    expect(secondRes.status).toBe(429);
    expect(secondRes.body.code).toBe('MANAGED_AI_QUOTA_EXCEEDED');

    gate.resolve();
    const firstRes = await firstPromise;
    expect(firstRes.status).toBe(200);
  });
});
