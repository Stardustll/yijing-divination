import { divine } from '@yijing/core';
import { MemoryLocalRepository } from '@yijing/sync';
import type { AiSseEvent } from '@yijing/contracts';
import { describe, expect, it } from 'vitest';
import { createWebHost } from '../src/host/webHost';

function makeJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function getHeader(headers: HeadersInit | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  const lower = name.toLowerCase();
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  if (Array.isArray(headers)) {
    return headers.find(([k]) => k.toLowerCase() === lower)?.[1];
  }
  const record = headers as Record<string, string>;
  const key = Object.keys(record).find((k) => k.toLowerCase() === lower);
  return key ? record[key] : undefined;
}

function makeSseResponse(parts: AiSseEvent[]): Response {
  const body = parts.map((ev) => `data: ${JSON.stringify(ev)}\n\n`).join('');
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' }
  });
}

describe('web host batch0 fixes (P1-17 / P1-29 / P0-01)', () => {
  it('P1-17 resets server cursor on server switch and clears cloudWatermarks only when the cloud target changes', async () => {
    const repo = new MemoryLocalRepository({ ownerId: 'local' });
    await repo.init();
    await repo.updateSyncState({ cursor: 42, cloudWatermarks: { deviceA: 15 } });

    const host = createWebHost({
      repository: repo,
      initialServerUrl: 'https://server-a.example.com'
    });
    const status = await host.syncBridge.setServerUrl('https://server-b.example.com');
    expect(status.cursor).toBe(0);
    expect((await repo.getSyncState()).cursor).toBe(0);

    await repo.updateSyncState({ cursor: 42, cloudWatermarks: { deviceA: 15 } });
    const targetA = {
      provider: 'webdav' as const,
      endpointUrl: 'https://dav-a.example.com',
      basePath: '/yijing-sync',
      username: 'taoist',
      password: 'pass-a'
    };
    const targetB = { ...targetA, endpointUrl: 'https://dav-b.example.com' };

    await host.syncBridge.saveCloudTarget(targetA, 'e2ee-pass');
    expect((await repo.getSyncState()).cloudWatermarks).toEqual({});

    await repo.updateSyncState({ cloudWatermarks: { deviceA: 15 } });
    await host.syncBridge.saveCloudTarget({ ...targetA }, 'e2ee-pass');
    expect((await repo.getSyncState()).cloudWatermarks).toEqual({ deviceA: 15 });

    await host.syncBridge.saveCloudTarget(targetB, 'e2ee-pass');
    expect((await repo.getSyncState()).cloudWatermarks).toEqual({});
  });

  it('P1-29 filters relatedCases to the same divination school before building the prompt', async () => {
    let capturedBody = '';
    const mockFetch: typeof fetch = async (_input, init) => {
      capturedBody = typeof init?.body === 'string' ? init.body : '';
      return new Response(
        'data: {"choices":[{"delta":{"content":"模型回答"}}]}\n\ndata: [DONE]\n\n',
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      );
    };
    const host = createWebHost({
      repository: new MemoryLocalRepository({ ownerId: 'local' }),
      fetchImpl: mockFetch
    });
    await host.storage.upsertAiConfig({
      name: '直连模型',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-test-related-1234',
      model: 'deepseek-chat',
      isActive: true
    });

    const crossMeihua = divine({
      mode: 'meihua',
      method: 'numbers',
      numbers: [4, 5, 6],
      question: '跨派梅花案例',
      category: 'general'
    });
    await host.storage.saveReading(crossMeihua);
    await host.storage.upsertVerification(crossMeihua.chartId, {
      outcome: 'accurate',
      accuracyScore: 5,
      timingMatch: 'exact',
      actualEvent: 'CROSS_SCHOOL_LEAK_999',
      feedbackTags: [],
      userNotes: '不应进入六爻提示词'
    });

    const sameLiuyao = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'web-related-liuyao-case',
      question: '同派六爻案例',
      category: 'general'
    });
    await host.storage.saveReading(sameLiuyao);
    await host.storage.upsertVerification(sameLiuyao.chartId, {
      outcome: 'accurate',
      accuracyScore: 5,
      timingMatch: 'exact',
      actualEvent: 'SAME_LIUYAO_MARKER_888',
      feedbackTags: [],
      userNotes: '同派标记'
    });

    const mainChart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'web-related-main',
      question: '六爻主盘',
      category: 'general'
    });
    await host.storage.saveReading(mainChart);
    await host.apiClient.streamInterpret(
      { chartId: mainChart.chartId, stream: true },
      () => {}
    );

    expect(capturedBody).toContain('SAME_LIUYAO_MARKER_888');
    expect(capturedBody).not.toContain('CROSS_SCHOOL_LEAK_999');
  });

  it('P0-01 rejects server AI without credentials with login guidance instead of returning a template answer', async () => {
    const fetchCalls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      fetchCalls.push(String(input));
      return makeJson({ error: 'must not call server' }, 500);
    };
    const host = createWebHost({
      repository: new MemoryLocalRepository({ ownerId: 'local' }),
      initialServerUrl: 'http://127.0.0.1:3999',
      fetchImpl: mockFetch
    });
    await host.storage.upsertAiConfig({
      name: 'DeepSeek 直连',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-web-unauth-test',
      model: 'deepseek-chat',
      isActive: true
    });
    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'p0-web-unauth',
      question: '未登录禁止调用服务端 AI'
    });
    await host.storage.saveReading(chart);

    const events: AiSseEvent[] = [];
    await expect(
      host.apiClient.streamInterpret({ chartId: chart.chartId, stream: true }, (ev) => events.push(ev))
    ).rejects.toThrow('尚未登录自建服务器');
    await expect(
      host.apiClient.streamFollowUp(
        { chartId: chart.chartId, question: '未登录追问', stream: true },
        () => undefined
      )
    ).rejects.toThrow('尚未登录自建服务器');
    expect(
      fetchCalls.filter((c) => !c.includes('/api/v1/system/health') && !c.includes('/api/v1/system/info'))
    ).toEqual([]);
    expect(events).toEqual([]);
  });

  it('P0-01 propagates server 401 ACCESS_REQUIRED and keeps authenticated online path', async () => {
    const calls: Array<{ url: string; auth?: string }> = [];
    let mode: '401' | 'sse' = '401';
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      calls.push({ url, auth: getHeader(init?.headers, 'Authorization') });
      if (url.endsWith('/api/v1/auth/login')) {
        return makeJson({ ok: true, token: 'tok-web-login' });
      }
      if (url.endsWith('/api/v1/auth/me')) {
        return makeJson({
          ok: true,
          user: { id: 'u1', username: 'alice', displayName: 'Alice', role: 'user' },
          accessPass: null,
          policy: null
        });
      }
      if (url.endsWith('/api/v1/system/announcements')) return makeJson({ ok: true, items: [] });
      if (url.endsWith('/api/v1/auth/policy')) return makeJson({ ok: true, policy: null });
      if (url.endsWith('/api/v1/ai/interpret')) {
        if (mode === '401') {
          return makeJson({ error: '请先登录账号', code: 'ACCESS_REQUIRED' }, 401);
        }
        return makeSseResponse([
          { type: 'meta', chartId: null, strategy: null, isManaged: false, provider: 'deepseek', model: 'deepseek-chat', contextWindow: 131072, reasoningEffort: 'off' },
          { type: 'delta', text: '服务端回答' },
          {
            type: 'done',
            chartId: null,
            interpretation: '服务端回答',
            provider: 'deepseek',
            model: 'deepseek-chat',
            latencyMs: 12,
            isManaged: false
          }
        ]);
      }
      throw new Error(`Unexpected fetch ${url}`);
    };
    const host = createWebHost({
      repository: new MemoryLocalRepository({ ownerId: 'local' }),
      initialServerUrl: 'http://127.0.0.1:3998',
      fetchImpl: mockFetch
    });
    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'p0-web-auth',
      question: '登录后 401 透传'
    });
    await host.storage.saveReading(chart);

    const auth = await host.apiClient.login({ account: 'alice', password: 'pw' });
    expect(auth.user?.username).toBe('alice');

    const events: AiSseEvent[] = [];
    let streamError: (Error & { status?: number; code?: string }) | null = null;
    try {
      await host.apiClient.streamInterpret({ chartId: chart.chartId, stream: true }, (ev) => events.push(ev));
    } catch (err) {
      streamError = err as Error & { status?: number; code?: string };
    }
    expect(streamError?.message).toBe('请先登录账号');
    expect(streamError?.status).toBe(401);
    expect(streamError?.code).toBe('ACCESS_REQUIRED');
    expect(events).toEqual([]);

    mode = 'sse';
    const onlineEvents: AiSseEvent[] = [];
    await host.apiClient.streamInterpret({ chartId: chart.chartId, stream: true }, (ev) => onlineEvents.push(ev));
    expect(onlineEvents.filter((e) => e.type === 'delta').map((e) => e.text).join('')).toBe('服务端回答');
    const onlineDone = onlineEvents.find((e) => e.type === 'done');
    expect(onlineDone).toMatchObject({ type: 'done', provider: 'deepseek', model: 'deepseek-chat' });
    const aiCalls = calls.filter((c) => c.url.includes('/api/v1/ai/interpret'));
    expect(aiCalls).toHaveLength(2);
    expect(aiCalls.every((c) => Boolean(c.auth?.startsWith('Bearer ')))).toBe(true);
  });

  it('COND-1 rethrows 403 CUSTOM_AI_DISABLED without fallback and only retries AI probes directly on 401', async () => {
    let probeMode: '403' | '401' = '403';
    const calledPaths: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      calledPaths.push(url.pathname);
      if (url.pathname === '/api/v1/auth/login') return makeJson({ ok: true, token: 'tok-web-policy' });
      if (url.pathname === '/api/v1/auth/me') {
        return makeJson({
          ok: true,
          user: { id: 'u1', username: 'alice', displayName: 'Alice', role: 'user' },
          accessPass: null,
          policy: null
        });
      }
      if (url.pathname === '/api/v1/system/announcements') return makeJson({ ok: true, items: [] });
      if (url.pathname === '/api/v1/auth/policy') return makeJson({ ok: true, policy: null });
      if (url.pathname === '/api/v1/ai/interpret') {
        expect(getHeader(init?.headers, 'Authorization')).toBe('Bearer tok-web-policy');
        return makeJson(
          { error: '管理员已禁用自定义 AI', code: 'CUSTOM_AI_DISABLED' },
          403
        );
      }
      if (url.pathname === '/api/v1/ai/test' || url.pathname === '/api/v1/ai/models') {
        return probeMode === '403'
          ? makeJson({ error: '管理员已禁用自定义 AI', code: 'CUSTOM_AI_DISABLED' }, 403)
          : makeJson({ error: '请先登录账号', code: 'ACCESS_REQUIRED' }, 401);
      }
      if (url.hostname === 'api.deepseek.com') {
        if (url.pathname.endsWith('/models')) {
          return makeJson({ data: [{ id: 'deepseek-chat' }] });
        }
        return makeJson({
          choices: [{ message: { content: '连接正常' } }],
          usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 }
        });
      }
      throw new Error(`Unexpected fetch ${url.pathname}`);
    };
    const host = createWebHost({
      repository: new MemoryLocalRepository({ ownerId: 'local' }),
      initialServerUrl: 'http://127.0.0.1:3997',
      fetchImpl: mockFetch
    });
    await host.storage.upsertAiConfig({
      name: 'DeepSeek 直连',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-web-test-key',
      model: 'deepseek-chat',
      isActive: true
    });
    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'cond1-web-policy-403',
      question: '策略拒绝不回退'
    });
    await host.storage.saveReading(chart);
    await host.apiClient.login({ account: 'alice', password: 'pw' });

    const events: AiSseEvent[] = [];
    let streamError: (Error & { status?: number; code?: string }) | null = null;
    try {
      await host.apiClient.streamInterpret(
        { chartId: chart.chartId, stream: true },
        (ev) => events.push(ev)
      );
    } catch (err) {
      streamError = err as Error & { status?: number; code?: string };
    }
    expect(streamError?.message).toContain('管理员已禁用自定义 AI');
    expect(streamError?.status).toBe(403);
    expect(streamError?.code).toBe('CUSTOM_AI_DISABLED');
    expect(events.some((e) => e.type === 'delta' || e.type === 'done')).toBe(false);
    expect(calledPaths.filter((p) => p === '/api/v1/ai/interpret')).toHaveLength(1);

    const probeConfig = {
      provider: 'deepseek' as const,
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-web-probe',
      model: 'deepseek-chat'
    };
    await expect(host.apiClient.testAiConnection(probeConfig)).rejects.toThrow('管理员已禁用自定义 AI');
    await expect(host.apiClient.fetchAiModels(probeConfig)).rejects.toThrow('管理员已禁用自定义 AI');

    probeMode = '401';
    const probe = await host.apiClient.testAiConnection(probeConfig);
    expect(probe.ok).toBe(true);
    expect(probe.provider).toBe('deepseek');
    const models = await host.apiClient.fetchAiModels(probeConfig);
    expect(models.ok).toBe(true);
    expect(models.provider).toBe('deepseek');
    expect(models.source).toBe('remote');
    expect(models.models).toContain('deepseek-chat');
  });

  it('COND-1 web cookie-only access-pass and user sessions keep server AI with credentials include and propagate 401', async () => {
    let mePayload: { user: unknown; accessPass: unknown } = {
      user: null,
      accessPass: {
        id: 'gs-cookie',
        accessCodeId: 'ac-1',
        code: 'YIJING-GUEST',
        usedCount: 1,
        remainingUses: 4,
        expiresAt: '2026-12-31T00:00:00.000Z',
        createdAt: '2026-06-01T00:00:00.000Z'
      }
    };
    let aiMode: '200' | '401' = '200';
    const interpretCalls: Array<{
      credentials?: RequestCredentials;
      auth?: string;
      xAccess?: string;
    }> = [];
    const probeCalls: Array<{ path: string; credentials?: RequestCredentials }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/v1/auth/me') return makeJson({ ok: true, ...mePayload, policy: null });
      if (url.pathname === '/api/v1/system/announcements') return makeJson({ ok: true, items: [] });
      if (url.pathname === '/api/v1/auth/policy') return makeJson({ ok: true, policy: null });
      if (url.pathname === '/api/v1/ai/interpret') {
        interpretCalls.push({
          credentials: init?.credentials,
          auth: getHeader(init?.headers, 'Authorization'),
          xAccess: getHeader(init?.headers, 'X-Access-Pass')
        });
        if (aiMode === '401') {
          return makeJson({ error: '请先登录账号', code: 'ACCESS_REQUIRED' }, 401);
        }
        return makeSseResponse([
          {
            type: 'meta',
            chartId: null,
            strategy: null,
            isManaged: false,
            provider: 'deepseek',
            model: 'deepseek-chat',
            contextWindow: 131072,
            reasoningEffort: 'off'
          },
          { type: 'delta', text: '服务端访问码回答' },
          {
            type: 'done',
            chartId: null,
            interpretation: '服务端访问码回答',
            provider: 'deepseek',
            model: 'deepseek-chat',
            latencyMs: 10,
            isManaged: false
          }
        ]);
      }
      if (url.pathname === '/api/v1/ai/test' || url.pathname === '/api/v1/ai/models') {
        probeCalls.push({ path: url.pathname, credentials: init?.credentials });
        if (url.pathname === '/api/v1/ai/test') {
          return makeJson({ ok: true, provider: 'deepseek', model: 'deepseek-chat', latencyMs: 1, reply: '连接正常' });
        }
        return makeJson({ ok: true, provider: 'deepseek', models: ['deepseek-chat'], source: 'remote' });
      }
      throw new Error(`Unexpected fetch ${url.pathname}`);
    };

    const host = createWebHost({
      repository: new MemoryLocalRepository({ ownerId: 'local' }),
      initialServerUrl: 'http://127.0.0.1:3996',
      fetchImpl: mockFetch
    });
    await host.storage.upsertAiConfig({
      name: 'DeepSeek 直连',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-web-test-key',
      model: 'deepseek-chat',
      isActive: true
    });
    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'cond1-cookie-access-pass',
      question: 'Cookie 访问码会话'
    });
    await host.storage.saveReading(chart);

    const authState = await host.apiClient.getAuthState();
    expect(authState.accessSession?.code).toBe('YIJING-GUEST');
    expect(authState.user).toBeNull();

    const onlineEvents: AiSseEvent[] = [];
    await host.apiClient.streamInterpret(
      { chartId: chart.chartId, stream: true },
      (ev) => onlineEvents.push(ev)
    );
    expect(interpretCalls).toHaveLength(1);
    expect(interpretCalls[0]?.credentials).toBe('include');
    expect(interpretCalls[0]?.auth).toBeUndefined();
    expect(interpretCalls[0]?.xAccess).toBeUndefined();
    expect(onlineEvents.filter((e) => e.type === 'delta').map((e) => e.text).join('')).toBe('服务端访问码回答');
    const onlineDone = onlineEvents.find((e) => e.type === 'done');
    expect(onlineDone).toMatchObject({ type: 'done', provider: 'deepseek', model: 'deepseek-chat' });

    const probe = await host.apiClient.testAiConnection({
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat'
    });
    expect(probe.ok).toBe(true);
    const models = await host.apiClient.fetchAiModels({
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1'
    });
    expect(models.ok).toBe(true);
    expect(probeCalls).toEqual([
      { path: '/api/v1/ai/test', credentials: 'include' },
      { path: '/api/v1/ai/models', credentials: 'include' }
    ]);

    aiMode = '401';
    const rejectEvents: AiSseEvent[] = [];
    await expect(
      host.apiClient.streamInterpret(
        { chartId: chart.chartId, stream: true },
        (ev) => rejectEvents.push(ev)
      )
    ).rejects.toThrow('请先登录账号');
    expect(interpretCalls).toHaveLength(2);
    expect(rejectEvents).toEqual([]);

    // 普通 Cookie-only 用户会话：凭据来自 /auth/me 的 user，仍走服务端 AI
    mePayload = {
      user: { id: 'u-cookie', username: 'cookie-user', displayName: 'Cookie User', role: 'user' },
      accessPass: null
    };
    aiMode = '200';
    const userHost = createWebHost({
      repository: new MemoryLocalRepository({ ownerId: 'local' }),
      initialServerUrl: 'http://127.0.0.1:3995',
      fetchImpl: mockFetch
    });
    await userHost.storage.upsertAiConfig({
      name: 'DeepSeek 直连',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-web-test-key',
      model: 'deepseek-chat',
      isActive: true
    });
    await userHost.storage.saveReading(chart);
    const userAuth = await userHost.apiClient.getAuthState();
    expect(userAuth.user?.username).toBe('cookie-user');
    const userEvents: AiSseEvent[] = [];
    await userHost.apiClient.streamInterpret(
      { chartId: chart.chartId, stream: true },
      (ev) => userEvents.push(ev)
    );
    expect(interpretCalls).toHaveLength(3);
    expect(interpretCalls[2]?.credentials).toBe('include');
    expect(userEvents.filter((e) => e.type === 'delta').map((e) => e.text).join('')).toBe('服务端访问码回答');
    const userDone = userEvents.find((e) => e.type === 'done');
    expect(userDone).toMatchObject({ type: 'done', provider: 'deepseek', model: 'deepseek-chat' });
  });

  it('P2 loopback unauthenticated web-server uses server AI via health/info probe, while cloud-server still requires login', async () => {
    const interpretCalls: Array<{ auth: string | null; body: Record<string, unknown> }> = [];
    const makeLoopbackFetch = (runtimeMode: string): typeof fetch => async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/v1/system/health') {
        return makeJson({ ok: true, service: 'yijing-divination', runtimeMode });
      }
      if (url.pathname === '/api/v1/system/info') {
        return makeJson({ ok: true, runtimeMode, authPolicy: { requireLoginToAccess: false } });
      }
      if (url.pathname === '/api/v1/auth/me') {
        return makeJson({ ok: true, user: null, accessPass: null, policy: { requireLoginToAccess: false } });
      }
      if (url.pathname === '/api/v1/system/announcements') return makeJson({ ok: true, items: [] });
      if (url.pathname === '/api/v1/auth/policy') return makeJson({ ok: true, policy: { requireLoginToAccess: false } });
      if (url.pathname === '/api/v1/ai/interpret') {
        interpretCalls.push({
          auth: getHeader(init?.headers, 'Authorization') ?? null,
          body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        });
        return makeSseResponse([
          { type: 'meta', chartId: null, strategy: null, isManaged: false, provider: 'deepseek', model: 'deepseek-chat', contextWindow: 131072, reasoningEffort: 'off' },
          { type: 'delta', text: '回环免登回答' },
          { type: 'done', chartId: null, interpretation: '回环免登回答', provider: 'deepseek', model: 'deepseek-chat', latencyMs: 9, isManaged: false }
        ]);
      }
      throw new Error(`Unexpected fetch ${url.pathname}`);
    };

    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'p2-loopback-web',
      question: '回环免登走服务端'
    });

    // web-server 模式：未登录也走服务端 SSE
    const localHost = createWebHost({
      repository: new MemoryLocalRepository({ ownerId: 'local' }),
      initialServerUrl: 'http://127.0.0.1:3998',
      fetchImpl: makeLoopbackFetch('web-server')
    });
    await localHost.storage.saveReading(chart);
    const events: AiSseEvent[] = [];
    await localHost.apiClient.streamInterpret(
      { chartId: chart.chartId, stream: true },
      (ev) => events.push(ev)
    );
    expect(events.filter((e) => e.type === 'delta').map((e) => e.text).join('')).toBe('回环免登回答');
    expect(interpretCalls).toHaveLength(1);
    expect(interpretCalls[0]?.auth ?? null).toBeNull();
    expect(interpretCalls[0]?.body?.chart).toBeTruthy();

    // cloud-server 模式：未登录回环地址仍引导登录，不静默降级本地
    const cloudHost = createWebHost({
      repository: new MemoryLocalRepository({ ownerId: 'local' }),
      initialServerUrl: 'http://127.0.0.1:3998',
      fetchImpl: makeLoopbackFetch('cloud-server')
    });
    await cloudHost.storage.saveReading(chart);
    await expect(
      cloudHost.apiClient.streamInterpret({ chartId: chart.chartId, stream: true }, () => undefined)
    ).rejects.toThrow('尚未登录自建服务器或缺少有效访问凭据');
    expect(interpretCalls).toHaveLength(1);
  });

  it('P2 loopback guest uses server-backed AI configs end-to-end (upsert → status → interpret with chart auto-fill)', async () => {
    const store = {
      configs: [] as Array<Record<string, unknown>>,
      nextId: 1,
      postBodies: [] as Array<Record<string, unknown>>
    };
    const buildStatus = () => {
      const active = store.configs.find((c) => c.isActive === true) ?? store.configs[0];
      return active
        ? {
            configured: true,
            provider: active.provider,
            model: active.model,
            name: active.name,
            id: active.id,
            contextWindow: 131072,
            reasoningEffort: 'auto',
            source: 'personal',
            isManaged: false,
            allowUserCustomAi: true,
            managedQuota: { dailyLimit: 0, usedToday: 0, remaining: null }
          }
        : {
            configured: false,
            provider: null,
            model: '',
            name: '',
            id: null,
            contextWindow: 1048576,
            reasoningEffort: 'auto',
            source: 'none',
            isManaged: false,
            allowUserCustomAi: true,
            managedQuota: { dailyLimit: 0, usedToday: 0, remaining: null }
          };
    };
    const toRecord = (c: Record<string, unknown>) => ({
      description: '',
      enabled: true,
      distributionScope: 'all_users',
      targetUserIds: [],
      deletedAt: null,
      ...c
    });
    const mockFetch: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/v1/system/health') return makeJson({ ok: true, runtimeMode: 'web-server' });
      if (url.pathname === '/api/v1/system/info') return makeJson({ authPolicy: { requireLoginToAccess: false } });
      if (url.pathname === '/api/v1/ai/configs' && (init?.method ?? 'GET') === 'GET') {
        return makeJson({ items: store.configs.map(toRecord), aiStatus: buildStatus() });
      }
      if (url.pathname === '/api/v1/ai/configs' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
        store.postBodies.push(body);
        const existing = body.id ? store.configs.find((c) => c.id === body.id) : null;
        if (body.isActive) for (const c of store.configs) c.isActive = false;
        const record = {
          id: existing ? (existing.id as number) : store.nextId++,
          name: body.name,
          provider: body.provider,
          baseUrl: body.baseUrl ?? '',
          apiKey: '',
          hasApiKey: Boolean(body.apiKey) || Boolean(existing?.hasApiKey),
          model: body.model ?? '',
          contextWindow: 131072,
          reasoningEffort: 'auto',
          isActive: body.isActive ?? false,
          createdAt: (existing?.createdAt as string) ?? '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:01.000Z'
        };
        if (existing) Object.assign(existing, record);
        else store.configs.push(record);
        return makeJson({ items: store.configs.map(toRecord), config: toRecord(record) });
      }
      if (url.pathname === '/api/v1/ai/interpret' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
        store.postBodies.push(body);
        return makeSseResponse([
          { type: 'meta', chartId: (body.chartId as string) ?? null, strategy: null, isManaged: false, provider: 'custom', model: 'm1', contextWindow: 131072, reasoningEffort: 'auto' },
          { type: 'delta', text: '服务端流式解卦' },
          { type: 'done', chartId: (body.chartId as string) ?? null, interpretation: '服务端流式解卦', provider: 'custom', model: 'm1', latencyMs: 11, isManaged: false }
        ]);
      }
      throw new Error(`Unexpected fetch ${url.pathname} ${init?.method ?? 'GET'}`);
    };
    const host = createWebHost({
      repository: new MemoryLocalRepository({ ownerId: 'local' }),
      initialServerUrl: 'http://127.0.0.1:3997',
      fetchImpl: mockFetch
    });

    // 免登回环：配置直接落服务端 SQLite（真实 id）
    const saved = await host.storage.upsertAiConfig({
      name: '本机回环渠道',
      provider: 'custom',
      baseUrl: 'http://127.0.0.1:3425/v1',
      apiKey: 'sk-loopback',
      model: 'm1',
      isActive: true
    });
    expect(saved.id).toBe(1);
    // 真实断言：配置确实落在服务端 mock 存储而非本地 IndexedDB
    expect(store.configs).toHaveLength(1);
    expect(store.postBodies.some((b) => b.name === '本机回环渠道')).toBe(true);
    const listed = await host.storage.listAiConfigs();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.id).toBe(saved.id);
    const status = await host.storage.getAiStatus();
    expect(status.configured).toBe(true);
    expect(status.id).toBe(saved.id);

    // 本地起盘 → 解卦：自动补齐 chart 让服务端落盘，同一 chartId 贯通追问
    const chart = divine({ mode: 'liuyao', method: 'coins', seed: 'p2-loopback-guest', question: '回环免登闭环' });
    await host.storage.saveReading(chart);
    const events: AiSseEvent[] = [];
    await host.apiClient.streamInterpret({ chartId: chart.chartId, stream: true }, (ev) => events.push(ev));
    const interpretBody = store.postBodies.find((b) => 'chartId' in b);
    expect(interpretBody?.chartId).toBe(chart.chartId);
    expect(interpretBody?.chart).toBeTruthy();
    expect(events.find((e) => e.type === 'done')?.type).toBe('done');
  });
});
