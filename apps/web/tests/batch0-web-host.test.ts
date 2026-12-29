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
      { chartId: mainChart.chartId, stream: true, allowLocalFallback: false },
      () => {}
    );

    expect(capturedBody).toContain('SAME_LIUYAO_MARKER_888');
    expect(capturedBody).not.toContain('CROSS_SCHOOL_LEAK_999');
  });

  it('P0-01 skips server AI without credentials and falls back locally only when allowed', async () => {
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
      name: '本地古典理法引擎',
      provider: 'local-rule',
      baseUrl: '',
      apiKey: '',
      model: 'classical-rule-engine',
      isActive: true
    });
    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'p0-web-unauth',
      question: '未登录本地回退'
    });
    await host.storage.saveReading(chart);

    const events: AiSseEvent[] = [];
    await host.apiClient.streamInterpret(
      { chartId: chart.chartId, stream: true, allowLocalFallback: true },
      (ev) => events.push(ev)
    );
    expect(fetchCalls).toEqual([]);
    expect(events.some((e) => e.type === 'delta')).toBe(true);
    const done = events.find((e) => e.type === 'done');
    expect(done?.type === 'done' && done.usedFallback).toBe(true);

    await expect(
      host.apiClient.streamInterpret(
        { chartId: chart.chartId, stream: true, allowLocalFallback: false },
        () => {}
      )
    ).rejects.toThrow(/登录|访问码/);

    const followEvents: AiSseEvent[] = [];
    await host.apiClient.streamFollowUp(
      { chartId: chart.chartId, question: '未登录追问', stream: true, allowLocalFallback: true },
      (ev) => followEvents.push(ev)
    );
    expect(fetchCalls).toEqual([]);
    expect(followEvents.some((e) => e.type === 'done')).toBe(true);
  });

  it('P0-01 falls back locally on 401 ACCESS_REQUIRED when allowed and keeps authenticated online path', async () => {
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
            usedFallback: false,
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
    await host.storage.upsertAiConfig({
      name: '本地古典理法引擎',
      provider: 'local-rule',
      baseUrl: '',
      apiKey: '',
      model: 'classical-rule-engine',
      isActive: true
    });
    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'p0-web-auth',
      question: '登录后 401 回退'
    });
    await host.storage.saveReading(chart);

    const auth = await host.apiClient.login({ account: 'alice', password: 'pw' });
    expect(auth.user?.username).toBe('alice');

    const events: AiSseEvent[] = [];
    await host.apiClient.streamInterpret(
      { chartId: chart.chartId, stream: true, allowLocalFallback: true },
      (ev) => events.push(ev)
    );
    expect(events.some((e) => e.type === 'delta')).toBe(true);
    const done = events.find((e) => e.type === 'done');
    expect(done?.type === 'done' && done.usedFallback).toBe(true);

    await expect(
      host.apiClient.streamInterpret(
        { chartId: chart.chartId, stream: true, allowLocalFallback: false },
        () => {}
      )
    ).rejects.toThrow('请先登录账号');

    mode = 'sse';
    const onlineEvents: AiSseEvent[] = [];
    await host.apiClient.streamInterpret(
      { chartId: chart.chartId, stream: true, allowLocalFallback: true },
      (ev) => onlineEvents.push(ev)
    );
    expect(onlineEvents.filter((e) => e.type === 'delta').map((e) => e.text).join('')).toBe('服务端回答');
    const onlineDone = onlineEvents.find((e) => e.type === 'done');
    expect(onlineDone?.type === 'done' && onlineDone.usedFallback).toBe(false);
    const aiCalls = calls.filter((c) => c.url.includes('/api/v1/ai/interpret'));
    expect(aiCalls).toHaveLength(3);
    expect(aiCalls.every((c) => c.auth === 'Bearer tok-web-login')).toBe(true);
  });

  it('COND-1 rethrows 403 CUSTOM_AI_DISABLED without local fallback and only falls back AI probes on 401', async () => {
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
      throw new Error(`Unexpected fetch ${url.pathname}`);
    };
    const host = createWebHost({
      repository: new MemoryLocalRepository({ ownerId: 'local' }),
      initialServerUrl: 'http://127.0.0.1:3997',
      fetchImpl: mockFetch
    });
    await host.storage.upsertAiConfig({
      name: '本地古典理法引擎',
      provider: 'local-rule',
      baseUrl: '',
      apiKey: '',
      model: 'classical-rule-engine',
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
        { chartId: chart.chartId, stream: true, allowLocalFallback: true },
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

    await expect(
      host.apiClient.testAiConnection({
        provider: 'local-rule',
        baseUrl: '',
        apiKey: '',
        model: 'classical-rule-engine'
      })
    ).rejects.toThrow('管理员已禁用自定义 AI');
    await expect(
      host.apiClient.fetchAiModels({ provider: 'local-rule', baseUrl: '', apiKey: '' })
    ).rejects.toThrow('管理员已禁用自定义 AI');

    probeMode = '401';
    const probe = await host.apiClient.testAiConnection({
      provider: 'local-rule',
      baseUrl: '',
      apiKey: '',
      model: 'classical-rule-engine'
    });
    expect(probe.ok).toBe(true);
    expect(probe.provider).toBe('local-rule');
    const models = await host.apiClient.fetchAiModels({ provider: 'local-rule', baseUrl: '', apiKey: '' });
    expect(models.ok).toBe(true);
    expect(models.provider).toBe('local-rule');
    expect(models.models).toContain('classical-rule-engine');
  });

  it('COND-1 web cookie-only access-pass and user sessions keep server AI with credentials include and fall back only on 401', async () => {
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
            usedFallback: false,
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
      name: '本地古典理法引擎',
      provider: 'local-rule',
      baseUrl: '',
      apiKey: '',
      model: 'classical-rule-engine',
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
      { chartId: chart.chartId, stream: true, allowLocalFallback: true },
      (ev) => onlineEvents.push(ev)
    );
    expect(interpretCalls).toHaveLength(1);
    expect(interpretCalls[0]?.credentials).toBe('include');
    expect(interpretCalls[0]?.auth).toBeUndefined();
    expect(interpretCalls[0]?.xAccess).toBeUndefined();
    expect(onlineEvents.filter((e) => e.type === 'delta').map((e) => e.text).join('')).toBe('服务端访问码回答');
    const onlineDone = onlineEvents.find((e) => e.type === 'done');
    expect(onlineDone?.type === 'done' && onlineDone.usedFallback).toBe(false);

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
    const fallbackEvents: AiSseEvent[] = [];
    await host.apiClient.streamInterpret(
      { chartId: chart.chartId, stream: true, allowLocalFallback: true },
      (ev) => fallbackEvents.push(ev)
    );
    expect(interpretCalls).toHaveLength(2);
    expect(fallbackEvents.some((e) => e.type === 'delta')).toBe(true);
    const fallbackDone = fallbackEvents.find((e) => e.type === 'done');
    expect(fallbackDone?.type === 'done' && fallbackDone.usedFallback).toBe(true);
    await expect(
      host.apiClient.streamInterpret(
        { chartId: chart.chartId, stream: true, allowLocalFallback: false },
        () => {}
      )
    ).rejects.toThrow('请先登录账号');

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
      name: '本地古典理法引擎',
      provider: 'local-rule',
      baseUrl: '',
      apiKey: '',
      model: 'classical-rule-engine',
      isActive: true
    });
    await userHost.storage.saveReading(chart);
    const userAuth = await userHost.apiClient.getAuthState();
    expect(userAuth.user?.username).toBe('cookie-user');
    const userEvents: AiSseEvent[] = [];
    await userHost.apiClient.streamInterpret(
      { chartId: chart.chartId, stream: true, allowLocalFallback: true },
      (ev) => userEvents.push(ev)
    );
    expect(interpretCalls).toHaveLength(4);
    expect(interpretCalls[3]?.credentials).toBe('include');
    expect(userEvents.filter((e) => e.type === 'delta').map((e) => e.text).join('')).toBe('服务端访问码回答');
    const userDone = userEvents.find((e) => e.type === 'done');
    expect(userDone?.type === 'done' && userDone.usedFallback).toBe(false);
  });
});
