import { divine } from '@yijing/core';
import {
  DEFAULT_STRATEGY_CONFIG,
  type AiSseEvent,
  type OptimizationRunRecord,
  type ReadingDetail,
  type StrategyProfileRecord
} from '@yijing/contracts';
import { MemoryLocalRepository } from '@yijing/sync';
import { describe, expect, it } from 'vitest';
import { createWebHost } from '../src/host/webHost';

/**
 * 构造 JSON 响应。
 *
 * @param body 响应体
 * @param status HTTP 状态码
 * @returns Response
 */
function makeJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

/**
 * 构造 SSE 响应。
 *
 * @param parts SSE 事件列表
 * @returns Response
 */
function makeSseResponse(parts: AiSseEvent[]): Response {
  const body = parts.map((ev) => `data: ${JSON.stringify(ev)}\n\n`).join('');
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' }
  });
}

/**
 * 构造远端优化提案记录。
 *
 * @param id 远端 ID
 * @param status 状态
 * @returns OptimizationRunRecord
 */
function makeRun(id: number, status: OptimizationRunRecord['status'] = 'proposed'): OptimizationRunRecord {
  return {
    id,
    ownerId: 'u1',
    triggerType: 'manual',
    analyzerMode: 'statistical',
    scopeType: 'self',
    targetScope: null,
    selectedUserIds: [],
    selectedChartIds: [],
    sampleCount: 3,
    metrics: {},
    diagnosisMarkdown: '远端诊断',
    proposedConfig: structuredClone(DEFAULT_STRATEGY_CONFIG),
    diff: [],
    rationale: '远端提案',
    evidenceChartIds: [],
    appliedStrategyId: status === 'applied' ? 5 : null,
    status,
    createdAt: '2026-06-01T12:00:00.000Z',
    resolvedAt: status === 'proposed' ? null : '2026-06-01T12:01:00.000Z'
  };
}

/**
 * 构造策略版本记录。
 *
 * @param version 版本号
 * @returns StrategyProfileRecord
 */
function makeStrategy(version: number): StrategyProfileRecord {
  return {
    id: version,
    version,
    name: `策略 v${version}`,
    isActive: true,
    parentVersionId: version > 1 ? version - 1 : null,
    config: structuredClone(DEFAULT_STRATEGY_CONFIG),
    changeSummary: '测试策略',
    rationale: '测试',
    evidenceChartIds: [],
    createdBy: 'admin-optimizer',
    createdAt: '2026-06-01T12:00:00.000Z',
    updatedAt: '2026-06-01T12:00:00.000Z'
  };
}

describe('web host batch1 fixes (P1-41 / P1-47)', () => {
  it('P1-41 uses remote optimization list/IDs for online run/apply/reject and keeps local-only IDs local', async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      const body = typeof init?.body === 'string' ? init.body : undefined;
      calls.push({ url, method, body });
      const u = new URL(url);
      if (u.pathname === '/api/v1/auth/me') {
        return makeJson({ ok: true, user: { id: 'u1', username: 'alice', displayName: 'Alice', role: 'user' }, accessPass: null, policy: null });
      }
      if (u.pathname === '/api/v1/auth/policy') return makeJson({ ok: true, policy: null });
      if (u.pathname === '/api/v1/system/announcements') return makeJson({ ok: true, items: [] });
      if (u.pathname === '/api/v1/strategies/optimizations' && method === 'GET') {
        return makeJson({ ok: true, items: [makeRun(77)], total: 1, statusCounts: { proposed: 1 }, limit: 200, offset: 0 });
      }
      if (u.pathname === '/api/v1/strategies/optimize' && method === 'POST') {
        return makeJson({ ok: true, run: makeRun(78), appliedStrategy: null, warnings: [], clampedFields: [], analyzerMode: 'statistical' });
      }
      if (u.pathname === '/api/v1/strategies/optimizations/77/apply' && method === 'POST') {
        return makeJson({ ok: true, run: makeRun(77, 'applied'), appliedStrategy: makeStrategy(5) });
      }
      if (u.pathname === '/api/v1/strategies/optimizations/78/reject' && method === 'POST') {
        return makeJson({ ok: true, run: makeRun(78, 'rejected') });
      }
      return makeJson({ error: `Unexpected ${method} ${u.pathname}` }, 404);
    };
    const host = createWebHost({
      repository: new MemoryLocalRepository({ ownerId: 'local' }),
      initialServerUrl: 'https://server.example',
      fetchImpl: mockFetch
    });
    await host.apiClient.getAuthState();

    const listed = await host.storage.listOptimizations();
    expect(listed.map((item) => item.id)).toEqual([77]);
    const created = await host.storage.runOptimization({
      triggerType: 'manual',
      apply: false,
      preferAi: false,
      focusNote: ''
    });
    expect(created.id).toBe(78);
    const applied = await host.storage.applyOptimization(77);
    expect(applied.strategy.version).toBe(5);
    expect((await host.storage.listStrategies()).some((s) => s.version === 5)).toBe(true);
    const rejected = await host.storage.rejectOptimization(78);
    expect(rejected.status).toBe('rejected');

    expect(calls.some((c) => c.method === 'GET' && c.url.includes('/api/v1/strategies/optimizations?limit=200'))).toBe(true);
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/api/v1/strategies/optimize'))).toBe(true);
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/api/v1/strategies/optimizations/77/apply'))).toBe(true);
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/api/v1/strategies/optimizations/78/reject'))).toBe(true);

    // 离线本地提案即使登录后也不得把本地生成 ID 发往远端
    const localRepo = new MemoryLocalRepository({ ownerId: 'local' });
    const remoteCalls: string[] = [];
    const mixedFetch: typeof fetch = async (input) => {
      const url = String(input);
      remoteCalls.push(url);
      const u = new URL(url);
      if (u.pathname === '/api/v1/auth/me') {
        return makeJson({ ok: true, user: { id: 'u1', username: 'alice', displayName: 'Alice', role: 'user' }, accessPass: null, policy: null });
      }
      if (u.pathname === '/api/v1/auth/policy') return makeJson({ ok: true, policy: null });
      if (u.pathname === '/api/v1/system/announcements') return makeJson({ ok: true, items: [] });
      if (u.pathname === '/api/v1/strategies/optimizations') {
        return makeJson({ ok: true, items: [makeRun(99)], total: 1, statusCounts: {}, limit: 200, offset: 0 });
      }
      return makeJson({ error: `Unexpected ${u.pathname}` }, 404);
    };
    const localHost = createWebHost({ repository: localRepo, fetchImpl: mixedFetch });
    const chart = divine({ mode: 'liuyao', method: 'coins', seed: 'web-local-opt-chart', question: '本地优化' });
    await localHost.storage.saveReading(chart);
    await localHost.storage.upsertVerification(chart.chartId, {
      outcome: 'accurate',
      accuracyScore: 5,
      timingMatch: 'exact',
      actualEvent: '本地验卦',
      feedbackTags: [],
      userNotes: ''
    });
    const localRun = await localHost.storage.runOptimization({
      triggerType: 'manual',
      apply: false,
      preferAi: false,
      focusNote: ''
    });
    expect(localRun.id).toBe(1);
    await localHost.syncBridge.setServerUrl('https://server.example');
    await localHost.apiClient.getAuthState();
    const mixedList = await localHost.storage.listOptimizations();
    expect(mixedList.map((item) => item.id)).toEqual([99]);
    const localApplied = await localHost.storage.applyOptimization(localRun.id);
    expect(localApplied.run.status).toBe('applied');
    expect(remoteCalls.some((u) => u.includes('/optimizations/1/apply'))).toBe(false);
  });

  it('P1-41 401 on remote optimization list falls back to local list without throwing', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const u = new URL(String(input));
      if (u.pathname === '/api/v1/auth/me') {
        return makeJson({ ok: true, user: { id: 'u1', username: 'alice', displayName: 'Alice', role: 'user' }, accessPass: null, policy: null });
      }
      if (u.pathname === '/api/v1/auth/policy') return makeJson({ ok: true, policy: null });
      if (u.pathname === '/api/v1/system/announcements') return makeJson({ ok: true, items: [] });
      if (u.pathname === '/api/v1/strategies/optimizations') {
        return makeJson({ error: '请先登录账号', code: 'ACCESS_REQUIRED' }, 401);
      }
      return makeJson({ error: 'unexpected' }, 404);
    };
    const host = createWebHost({
      repository: new MemoryLocalRepository({ ownerId: 'local' }),
      initialServerUrl: 'https://server.example',
      fetchImpl: mockFetch
    });
    await host.apiClient.getAuthState();
    await expect(host.storage.listOptimizations()).resolves.toEqual([]);
  });

  it('P1-41 online SSE persists user and assistant turns before done forwarding with markDirty=false and unchanged reading updatedAt', async () => {
    const chart = divine({ mode: 'liuyao', method: 'coins', seed: 'web-sse-persist-chart', question: '在线流落库' });
    const sseWithRecord = (
      clientUid: string,
      content: string,
      createdAt: string,
      userUid: string,
      userContent: string,
      userCreatedAt: string
    ): Response =>
      makeSseResponse([
        {
          type: 'meta',
          chartId: chart.chartId,
          strategy: { id: 7, version: 1, name: '正统基线策略 v1' },
          isManaged: false,
          provider: 'deepseek',
          model: 'deepseek-chat',
          contextWindow: 131072,
          reasoningEffort: 'off'
        },
        { type: 'delta', text: content },
        {
          type: 'done',
          chartId: chart.chartId,
          interpretation: content,
          interpretationRecord: {
            id: 99,
            clientUid,
            chartId: chart.chartId,
            role: 'assistant',
            content,
            providerName: 'deepseek',
            model: 'deepseek-chat',
            strategyVersionId: 7,
            promptSnapshot: null,
            usage: null,
            createdAt
          },
          userInterpretationRecord: {
            id: 98,
            clientUid: userUid,
            chartId: chart.chartId,
            role: 'user',
            content: userContent,
            providerName: 'deepseek',
            model: 'deepseek-chat',
            strategyVersionId: 7,
            promptSnapshot: null,
            usage: null,
            createdAt: userCreatedAt
          },
          provider: 'deepseek',
          model: 'deepseek-chat',
          latencyMs: 100,
          usedFallback: false,
          isManaged: false
        } as AiSseEvent
      ]);
    let streamPath = '';
    const mockFetch: typeof fetch = async (input) => {
      const u = new URL(String(input));
      if (u.pathname === '/api/v1/auth/me') {
        return makeJson({ ok: true, user: { id: 'u1', username: 'alice', displayName: 'Alice', role: 'user' }, accessPass: null, policy: null });
      }
      if (u.pathname === '/api/v1/auth/policy') return makeJson({ ok: true, policy: null });
      if (u.pathname === '/api/v1/system/announcements') return makeJson({ ok: true, items: [] });
      if (u.pathname === '/api/v1/ai/followup') {
        streamPath = 'followup';
        return sseWithRecord(
          'srv-asst-1',
          '服务器回答内容',
          '2026-06-01T12:00:05.000Z',
          'srv-user-1',
          '追问：何时应验？',
          '2026-06-01T12:00:04.500Z'
        );
      }
      if (u.pathname === '/api/v1/ai/interpret') {
        streamPath = 'interpret';
        return sseWithRecord(
          'srv-asst-2',
          '新解读内容',
          '2026-06-01T12:00:10.000Z',
          'srv-user-2',
          '再问一次',
          '2026-06-01T12:00:09.500Z'
        );
      }
      return makeJson({ error: `unexpected ${u.pathname}` }, 404);
    };
    const repo = new MemoryLocalRepository({ ownerId: 'local' });
    const host = createWebHost({
      repository: repo,
      initialServerUrl: 'https://server.example',
      fetchImpl: mockFetch
    });
    await host.storage.saveReading(chart);
    await repo.clearDirtyChanges();
    const before = await host.storage.getReadingDetail(chart.chartId);
    expect(before?.reading.updatedAt).toBeTruthy();
    await host.apiClient.getAuthState();

    const events: AiSseEvent[] = [];
    let resolveAtDone: ((detail: ReadingDetail | null) => void) | null = null;
    const atDone = new Promise<ReadingDetail | null>((resolve) => {
      resolveAtDone = resolve;
    });
    await host.apiClient.streamFollowUp(
      {
        chartId: chart.chartId,
        question: '追问：何时应验？',
        stream: true,
        allowLocalFallback: true
      },
      (ev) => {
        events.push(ev);
        if (ev.type === 'done') {
          void host.storage.getReadingDetail(chart.chartId).then((detail) => {
            resolveAtDone?.(detail);
          });
        }
      }
    );
    const detailAtDone = await atDone;
    expect(streamPath).toBe('followup');
    const doneEvent = events.find((ev) => ev.type === 'done');
    expect(doneEvent?.type).toBe('done');
    if (doneEvent?.type !== 'done') throw new Error('missing done');
    expect(doneEvent.interpretationRecord?.clientUid).toBe('srv-asst-1');
    expect(doneEvent.interpretationRecord?.content).toBe('服务器回答内容');
    expect(doneEvent.interpretationRecord?.role).toBe('assistant');
    expect(detailAtDone?.interpretations.map((item) => item.role)).toEqual(['user', 'assistant']);
    expect(detailAtDone?.interpretations.map((item) => item.clientUid)).toEqual([
      'srv-user-1',
      'srv-asst-1'
    ]);
    expect(detailAtDone?.interpretations.map((item) => item.strategyVersion)).toEqual([1, 1]);
    expect(detailAtDone?.interpretations[0]?.content).toBe('追问：何时应验？');
    expect(detailAtDone?.interpretations[1]?.content).toBe('服务器回答内容');

    const after = await host.storage.getReadingDetail(chart.chartId);
    expect(after?.interpretations.map((item) => item.role)).toEqual(['user', 'assistant']);
    expect(after?.reading.updatedAt).toBe(before?.reading.updatedAt);
    expect(await repo.listDirtyChanges()).toEqual([]);

    // streamInterpret 携带 followUpQuestion 同样先落 user/assistant 再转发 done
    const secondEvents: AiSseEvent[] = [];
    await host.apiClient.streamInterpret(
      {
        chartId: chart.chartId,
        stream: true,
        followUpQuestion: '再问一次',
        allowLocalFallback: true
      },
      (ev) => secondEvents.push(ev)
    );
    expect(streamPath).toBe('interpret');
    const secondDone = secondEvents.find((ev) => ev.type === 'done');
    expect(secondDone?.type === 'done' && secondDone.interpretationRecord?.clientUid).toBe('srv-asst-2');
    const secondAfter = await host.storage.getReadingDetail(chart.chartId);
    expect(secondAfter?.interpretations.map((item) => item.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant'
    ]);
    expect(secondAfter?.interpretations.map((item) => item.clientUid)).toEqual([
      'srv-user-1',
      'srv-asst-1',
      'srv-user-2',
      'srv-asst-2'
    ]);
    expect(secondAfter?.interpretations.map((item) => item.strategyVersion)).toEqual([1, 1, 1, 1]);
    expect(secondAfter?.interpretations[2]?.content).toBe('再问一次');
    expect(secondAfter?.reading.updatedAt).toBe(before?.reading.updatedAt);
    expect(await repo.listDirtyChanges()).toEqual([]);
  });

  it('P1-41 online SSE falls back to local active strategy version when meta/record omit strategyVersion', async () => {
    const chart = divine({ mode: 'liuyao', method: 'coins', seed: 'web-sse-fallback-version', question: '版本回退' });
    const mockFetch: typeof fetch = async (input) => {
      const u = new URL(String(input));
      if (u.pathname === '/api/v1/auth/me') {
        return makeJson({ ok: true, user: { id: 'u1', username: 'alice', displayName: 'Alice', role: 'user' }, accessPass: null, policy: null });
      }
      if (u.pathname === '/api/v1/auth/policy') return makeJson({ ok: true, policy: null });
      if (u.pathname === '/api/v1/system/announcements') return makeJson({ ok: true, items: [] });
      if (u.pathname === '/api/v1/ai/interpret') {
        return makeSseResponse([
          {
            type: 'meta',
            chartId: chart.chartId,
            strategy: null,
            isManaged: false,
            provider: 'deepseek',
            model: 'deepseek-chat',
            contextWindow: 131072,
            reasoningEffort: 'off'
          },
          { type: 'delta', text: '无策略元信息回答' },
          {
            type: 'done',
            chartId: chart.chartId,
            interpretation: '无策略元信息回答',
            interpretationRecord: {
              id: 99,
              clientUid: 'srv-asst-no-meta',
              chartId: chart.chartId,
              role: 'assistant',
              content: '无策略元信息回答',
              providerName: 'deepseek',
              model: 'deepseek-chat',
              strategyVersionId: 9,
              promptSnapshot: null,
              usage: null,
              createdAt: '2026-06-01T12:05:00.000Z'
            },
            provider: 'deepseek',
            model: 'deepseek-chat',
            latencyMs: 10,
            usedFallback: false,
            isManaged: false
          }
        ]);
      }
      return makeJson({ error: `unexpected ${u.pathname}` }, 404);
    };
    const host = createWebHost({
      repository: new MemoryLocalRepository({ ownerId: 'local' }),
      initialServerUrl: 'https://server.example',
      fetchImpl: mockFetch
    });
    await host.storage.saveReading(chart);
    await host.apiClient.getAuthState();
    const activeBefore = await host.storage.getActiveStrategy();
    await host.apiClient.streamInterpret(
      { chartId: chart.chartId, stream: true, allowLocalFallback: true },
      () => {}
    );
    const detail = await host.storage.getReadingDetail(chart.chartId);
    const assistant = detail?.interpretations.find((item) => item.role === 'assistant');
    expect(assistant?.strategyVersion).toBe(activeBefore.version);
    expect(assistant?.strategyVersion).not.toBe(9);
  });

  it('P1-47 web rollback uses actual restoredVersion and forwards admin user pagination query', async () => {
    const calls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      calls.push(url);
      const u = new URL(url);
      if (u.pathname === '/api/v1/admin/strategy-cohort/optimizations/42/rollback') {
        return makeJson({
          ok: true,
          changed: true,
          restoredVersion: 2,
          globalStrategy: makeStrategy(1)
        });
      }
      if (u.pathname === '/api/v1/admin/users-access/users') {
        return makeJson({ ok: true, items: [], total: 250, statusCounts: { active: 250 }, limit: 200, offset: 100 });
      }
      return makeJson({ error: `unexpected ${u.pathname}` }, 404);
    };
    const host = createWebHost({
      repository: new MemoryLocalRepository({ ownerId: 'local' }),
      initialServerUrl: 'https://server.example',
      fetchImpl: mockFetch
    });
    const rolled = await host.apiClient.admin!.rollbackCohortProposal(42);
    expect(rolled).toEqual({ ok: true, restoredVersion: 2 });
    const users = await host.apiClient.admin!.listUsers({ limit: 200, offset: 100, search: 'bo' });
    expect(users.total).toBe(250);
    const usersUrl = calls.find((url) => url.includes('/api/v1/admin/users-access/users'));
    expect(usersUrl).toBeTruthy();
    const params = new URL(usersUrl!).searchParams;
    expect(params.get('limit')).toBe('200');
    expect(params.get('offset')).toBe('100');
    expect(params.get('search')).toBe('bo');
  });

  it('P1-41 UV-38 keeps partial external delta without appending local-rule full text when stream fails mid-way', async () => {
    const encoder = new TextEncoder();
    const mockFetch: typeof fetch = async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode('data: {"choices":[{"delta":{"content":"外部模型已输出前半段"}}]}\n\n')
            );
            setTimeout(() => controller.error(new Error('模拟网络中断')), 5);
          }
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      );
    const host = createWebHost({
      repository: new MemoryLocalRepository({ ownerId: 'local' }),
      fetchImpl: mockFetch
    });
    await host.storage.upsertAiConfig({
      name: '直连模型',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-test-key',
      model: 'deepseek-chat',
      isActive: true
    });
    const chart = divine({ mode: 'liuyao', method: 'coins', seed: 'web-midstream-chart', question: '中途失败' });
    await host.storage.saveReading(chart);
    const events: AiSseEvent[] = [];
    await expect(
      host.apiClient.streamInterpret(
        { chartId: chart.chartId, stream: true, allowLocalFallback: true },
        (ev) => events.push(ev)
      )
    ).rejects.toThrow();
    const deltas = events
      .filter((ev): ev is Extract<AiSseEvent, { type: 'delta' }> => ev.type === 'delta')
      .map((ev) => ev.text)
      .join('');
    expect(deltas).toBe('外部模型已输出前半段');
    expect(events.some((ev) => ev.type === 'done')).toBe(false);
  });
});
