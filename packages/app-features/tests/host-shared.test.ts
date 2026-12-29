import { describe, expect, it, vi } from 'vitest';
import { divine } from '@yijing/core';
import type { AiSseEvent, AiInterpretationRecord, SyncInterpretationPayload } from '@yijing/contracts';
import {
  buildQueryString,
  createHostAdminApi,
  createMemoryHost,
  createSingleFlight,
  persistOnlineSseDone,
  runOfflineAiStream,
  type HostApiRequester,
  type OnlineSseTurnStore,
  type RunOfflineAiStreamParams
} from '../src/index';

/** 记录 API 调用路径与请求选项的宿主请求桩。 */
function createAdminRecorder(handler: (path: string, init?: RequestInit) => unknown) {
  const calls: { path: string; init?: RequestInit }[] = [];
  const apiRequest = (async <T>(path: string, init?: RequestInit): Promise<T> => {
    calls.push({ path, init });
    return handler(path, init) as T;
  }) as HostApiRequester;
  return { calls, admin: createHostAdminApi(apiRequest) };
}

/** 内存中的在线轮次仓储桩（与 LocalRepository 结构兼容）。 */
function createTurnStore(): OnlineSseTurnStore & {
  rows: SyncInterpretationPayload[];
  upserts: { payload: SyncInterpretationPayload; options?: { markDirty?: boolean } }[];
} {
  const rows: SyncInterpretationPayload[] = [];
  const upserts: { payload: SyncInterpretationPayload; options?: { markDirty?: boolean } }[] = [];
  return {
    rows,
    upserts,
    async upsertInterpretation(payload, options) {
      upserts.push({ payload, options });
      const idx = rows.findIndex((r) => r.clientUid === payload.clientUid);
      if (idx >= 0) rows[idx] = payload;
      else rows.push(payload);
      return payload;
    },
    async listInterpretations(chartId?: string) {
      return rows.filter((r) => !chartId || r.chartId === chartId);
    }
  };
}

/** 记录离线轮次落库的内存存储桩。 */
function createOfflineStorage() {
  const appended: Omit<AiInterpretationRecord, 'id'>[] = [];
  let nextId = 1;
  return {
    appended,
    storage: {
      async appendInterpretation(record: Omit<AiInterpretationRecord, 'id'>): Promise<AiInterpretationRecord> {
        appended.push(record);
        return { ...record, id: nextId++ } as AiInterpretationRecord;
      }
    }
  };
}

const baseStrategy = { id: 3, version: 2, name: '默认策略' };
const baseRuntime = {
  name: 'DeepSeek 主渠道',
  provider: 'deepseek' as const,
  protocol: 'openai',
  model: 'deepseek-chat',
  contextWindow: 65536,
  reasoningEffort: 'medium' as const
};

/** 组装离线执行器最小参数。 */
function baseOfflineParams(overrides: Partial<RunOfflineAiStreamParams>): RunOfflineAiStreamParams {
  const { storage } = createOfflineStorage();
  return {
    chartId: 'chart-1',
    strategy: baseStrategy,
    runtime: baseRuntime,
    clientUidPrefix: 'mem',
    onEvent: () => undefined,
    storage,
    buildLocalRuleText: () => '本地规则解读全文',
    ...overrides
  };
}

describe('buildQueryString', () => {
  it('skips empty values, appends arrays, and URL-encodes query params', () => {
    expect(buildQueryString(undefined)).toBe('');
    expect(buildQueryString({})).toBe('');
    expect(buildQueryString({ a: undefined, b: null, c: '' })).toBe('');
    expect(buildQueryString({ q: '梅花 易数', page: 2, tags: ['a', 'b'], skip: undefined })).toBe(
      '?q=%E6%A2%85%E8%8A%B1+%E6%98%93%E6%95%B0&page=2&tags=a&tags=b'
    );
  });
});

describe('createHostAdminApi', () => {
  it('exposes the full 43-method HostAdminApi surface', () => {
    const { admin } = createAdminRecorder(() => ({}));
    expect(Object.keys(admin)).toHaveLength(43);
  });

  it('maps routes, unwraps payloads, and encodes path params consistently across workspaces', async () => {
    const { calls, admin } = createAdminRecorder((path) => {
      if (path === '/api/v1/admin/system-data/overview') return { overview: { totalUsers: 3 } };
      if (path.startsWith('/api/v1/admin/users-access/users?')) {
        return { items: [{ id: 'u1' }], total: 1 };
      }
      if (path === '/api/v1/admin/users-access/users/batch-action') return { affectedCount: 4 };
      if (path === '/api/v1/admin/users-access/policy') return { policy: { allowRegister: true } };
      if (path === '/api/v1/admin/users-access/guest-sessions') return { items: [{ id: 'g1' }] };
      if (path === '/api/v1/admin/managed-ai/configs' || path === '/api/v1/admin/managed-ai/configs/9') {
        return { config: { id: 9 } };
      }
      if (path === '/api/v1/admin/managed-ai/configs/9/test') return { result: { ok: true, latencyMs: 12 } };
      if (path === '/api/v1/admin/managed-ai/test') return { ok: true, latencyMs: 34 };
      if (path === '/api/v1/admin/managed-ai/stats') return { stats: { totalManagedConfigs: 2 } };
      if (path === '/api/v1/admin/strategy-cohort/optimizations/42/rollback') {
        return { ok: true, changed: true, globalStrategy: { version: 5 } };
      }
      if (path === '/api/v1/system/health') return { ok: true, status: 'ok', service: 'yijing' };
      if (path === '/api/v1/system/ready') return { ok: true, ready: true, checks: { database: true, corpus: true } };
      if (path === '/api/v1/admin/system-data/restore') return { ok: true, dryRun: false, restored: { readings: 2 } };
      if (path === '/api/v1/admin/system-data/import-legacy-v1') return { ok: true, dryRun: true, users: 1 };
      return {};
    });

    expect(await admin.getOverview()).toEqual({ totalUsers: 3 });
    expect(await admin.listUsers({ limit: 5, offset: 10, search: 'a b' })).toEqual({
      items: [{ id: 'u1' }],
      total: 1
    });
    expect(await admin.batchUsers({ action: 'disable', userIds: ['u1'] } as never)).toEqual({ affected: 4 });
    expect(await admin.getAuthPolicy()).toEqual({ allowRegister: true });
    expect(await admin.listAccessCodeSessions()).toEqual([{ id: 'g1' }]);
    expect(await admin.upsertManagedAiConfig({ name: 'new' } as never)).toEqual({ id: 9 });
    expect(await admin.upsertManagedAiConfig({ id: 9, name: 'edit' } as never)).toEqual({ id: 9 });
    expect(await admin.probeManagedAi({ id: 9 } as never)).toEqual({ ok: true, latencyMs: 12 });
    expect(await admin.probeManagedAi({ provider: 'deepseek', apiKey: 'k' } as never)).toEqual({
      ok: true,
      latencyMs: 34
    });
    expect(await admin.getManagedAiStats()).toEqual({ totalManagedConfigs: 2 });
    expect(await admin.rollbackCohortProposal(42)).toEqual({ ok: true, restoredVersion: 5 });
    expect(await admin.getHealth()).toEqual({ ok: true, status: 'ok', service: 'yijing' });
    expect(await admin.getReady()).toEqual({ ok: true, ready: true, checks: { database: true, corpus: true } });
    expect(await admin.restoreSanitizedBackup({ dryRun: false } as never)).toEqual({
      ok: true,
      dryRun: false,
      summary: 'readings=2'
    });
    expect(await admin.importLegacyV1({} as never)).toEqual({
      ok: true,
      dryRun: true,
      summary: JSON.stringify({ ok: true, dryRun: true, users: 1 })
    });

    expect(calls.map((c) => `${c.init?.method ?? 'GET'} ${c.path}`)).toEqual([
      'GET /api/v1/admin/system-data/overview',
      'GET /api/v1/admin/users-access/users?limit=5&offset=10&search=a+b',
      'POST /api/v1/admin/users-access/users/batch-action',
      'GET /api/v1/admin/users-access/policy',
      'GET /api/v1/admin/users-access/guest-sessions',
      'POST /api/v1/admin/managed-ai/configs',
      'PUT /api/v1/admin/managed-ai/configs/9',
      'POST /api/v1/admin/managed-ai/configs/9/test',
      'POST /api/v1/admin/managed-ai/test',
      'GET /api/v1/admin/managed-ai/stats',
      'POST /api/v1/admin/strategy-cohort/optimizations/42/rollback',
      'GET /api/v1/system/health',
      'GET /api/v1/system/ready',
      'POST /api/v1/admin/system-data/restore',
      'POST /api/v1/admin/system-data/import-legacy-v1'
    ]);
  });
});

describe('persistOnlineSseDone', () => {
  it('persists online turns with markDirty:false, reuses server clientUid, and falls back to active strategy version', async () => {
    const store = createTurnStore();
    const done = {
      type: 'done',
      chartId: 'chart-1',
      interpretation: '解读全文',
      provider: 'deepseek',
      model: 'deepseek-chat',
      interpretationRecord: {
        id: 7,
        clientUid: 'server-a-1',
        chartId: 'chart-1',
        role: 'assistant',
        content: '解读全文',
        providerName: 'deepseek',
        model: 'deepseek-chat',
        strategyVersion: null,
        promptSnapshot: null,
        usage: null,
        createdAt: '2026-01-02T03:04:05.000Z'
      },
      userInterpretationRecord: {
        id: 6,
        clientUid: 'server-u-1',
        chartId: 'chart-1',
        role: 'user',
        content: '这次考试如何？',
        providerName: 'deepseek',
        model: 'deepseek-chat',
        strategyVersion: null,
        promptSnapshot: null,
        usage: null,
        createdAt: '2026-01-02T03:04:00.000Z'
      }
    } as unknown as Extract<AiSseEvent, { type: 'done' }>;

    const result = (await persistOnlineSseDone({
      event: done,
      store,
      chartId: 'chart-1',
      followUpQuestion: '这次考试如何？',
      metaStrategyVersion: null,
      getActiveStrategyVersion: async () => 4,
      clientUidPrefix: 'mem'
    })) as Extract<AiSseEvent, { type: 'done' }>;

    expect(store.upserts).toHaveLength(2);
    expect(store.upserts.every((u) => u.options?.markDirty === false)).toBe(true);
    expect(store.upserts.map((u) => [u.payload.role, u.payload.clientUid])).toEqual([
      ['user', 'server-u-1'],
      ['assistant', 'server-a-1']
    ]);
    expect(store.upserts.map((u) => u.payload.strategyVersion)).toEqual([4, 4]);
    expect(result.chartId).toBe('chart-1');
    expect(result.interpretationRecord).toMatchObject({
      id: 2,
      clientUid: 'server-a-1',
      role: 'assistant',
      content: '解读全文',
      strategyVersion: 4,
      providerName: 'deepseek'
    });
  });

  it('synths user turn from followUpQuestion and returns original event when content is empty', async () => {
    const store = createTurnStore();
    const withFollowUp = {
      type: 'done',
      chartId: 'chart-2',
      interpretation: '回复',
      provider: 'openai',
      model: 'gpt',
      interpretationRecord: {
        clientUid: 'srv-a-2',
        chartId: 'chart-2',
        role: 'assistant',
        content: '回复',
        providerName: 'openai',
        model: 'gpt',
        strategyVersion: 1,
        promptSnapshot: null,
        usage: { promptTokens: 1, completionTokens: 2, totalTokens: 3 },
        createdAt: '2026-01-02T03:04:05.000Z'
      }
    } as unknown as Extract<AiSseEvent, { type: 'done' }>;
    const out = (await persistOnlineSseDone({
      event: withFollowUp,
      store,
      followUpQuestion: '  追问文本  ',
      getActiveStrategyVersion: async () => null,
      clientUidPrefix: 'web'
    })) as Extract<AiSseEvent, { type: 'done' }>;
    expect(store.upserts[0]?.payload).toMatchObject({
      role: 'user',
      content: '追问文本',
      createdAt: '2026-01-02T03:04:04.999Z'
    });
    expect(store.upserts[0]?.payload.clientUid).toMatch(/^web-u-/);
    expect(out.interpretationRecord?.id).toBe(2);

    const emptyStore = createTurnStore();
    const emptyDone = { type: 'done', chartId: 'chart-3', interpretation: '   ' } as Extract<
      AiSseEvent,
      { type: 'done' }
    >;
    expect(
      await persistOnlineSseDone({
        event: emptyDone,
        store: emptyStore,
        getActiveStrategyVersion: async () => null,
        clientUidPrefix: 'desktop'
      })
    ).toBe(emptyDone);
    expect(emptyStore.upserts).toHaveLength(0);
  });
});

describe('runOfflineAiStream', () => {
  it('streams external deltas, persists only after completion, and reports provider metadata', async () => {
    const { appended, storage } = createOfflineStorage();
    const events: AiSseEvent[] = [];
    const params = baseOfflineParams({
      storage,
      followUpQuestion: '  本次项目能否顺利上线？ ',
      onEvent: (ev) => events.push(ev),
      streamExternal: async (emit) => {
        emit({ type: 'delta', text: '外部' });
        expect(appended).toHaveLength(0);
        return {
          text: '外部完整解读',
          provider: 'deepseek',
          model: 'deepseek-chat',
          usage: { promptTokens: 1, completionTokens: 2, totalTokens: 3 }
        };
      }
    });
    await runOfflineAiStream(params);
    expect(events.map((e) => e.type)).toEqual(['meta', 'delta', 'done']);
    expect(events[0]).toMatchObject({ type: 'meta', provider: 'deepseek', model: 'deepseek-chat' });
    expect(appended.map((r) => [r.role, r.content, r.providerName])).toEqual([
      ['user', '本次项目能否顺利上线？', 'DeepSeek 主渠道'],
      ['assistant', '外部完整解读', 'DeepSeek 主渠道']
    ]);
    expect(events[2]).toMatchObject({
      type: 'done',
      interpretation: '外部完整解读',
      provider: 'deepseek',
      usedFallback: false,
      usage: { totalTokens: 3 }
    });
  });

  it('falls back to the local rule text only before any delta when allowLocalFallback is explicit', async () => {
    const { appended, storage } = createOfflineStorage();
    const events: AiSseEvent[] = [];
    await runOfflineAiStream(
      baseOfflineParams({
        storage,
        followUpQuestion: '追问',
        allowLocalFallback: true,
        serverFallback: true,
        onEvent: (ev) => events.push(ev),
        streamExternal: async () => {
          throw new Error('network down');
        },
        buildLocalRuleText: () => '本地回退解读'
      })
    );
    expect(events.filter((e) => e.type === 'delta')).toEqual([{ type: 'delta', text: '本地回退解读' }]);
    expect(appended).toHaveLength(2);
    expect(appended[1]?.providerName).toBe('local-rule');
    expect(events.at(-1)).toMatchObject({
      type: 'done',
      interpretation: '本地回退解读',
      provider: 'local-rule',
      model: 'classical-rule-engine',
      usedFallback: true
    });
  });

  it('does not append fallback text after partial external deltas and rethrows the failure without orphan user', async () => {
    const { appended, storage } = createOfflineStorage();
    const events: AiSseEvent[] = [];
    await expect(
      runOfflineAiStream(
        baseOfflineParams({
          storage,
          followUpQuestion: '追问',
          allowLocalFallback: true,
          onEvent: (ev) => events.push(ev),
          streamExternal: async (emit) => {
            emit({ type: 'delta', text: '已输出半句' });
            throw new Error('中途断开');
          }
        })
      )
    ).rejects.toThrow('中途断开');
    expect(events.filter((e) => e.type === 'delta')).toEqual([{ type: 'delta', text: '已输出半句' }]);
    expect(events.some((e) => e.type === 'done')).toBe(false);
    expect(appended).toHaveLength(0);
  });

  it('rethrows AbortError without falling back and slices local deltas by localDeltaChunkSize', async () => {
    const { storage } = createOfflineStorage();
    const aborted = Object.assign(new Error('aborted'), { name: 'AbortError' });
    await expect(
      runOfflineAiStream(
        baseOfflineParams({
          storage,
          allowLocalFallback: true,
          streamExternal: async () => {
            throw aborted;
          }
        })
      )
    ).rejects.toMatchObject({ name: 'AbortError' });

    const events: AiSseEvent[] = [];
    await runOfflineAiStream(
      baseOfflineParams({
        storage,
        runtime: { ...baseRuntime, protocol: 'local-rule', provider: 'local-rule' },
        localDeltaChunkSize: 4,
        onEvent: (ev) => events.push(ev),
        buildLocalRuleText: () => '一二三四五六七八九'
      })
    );
    expect(events.map((e) => (e.type === 'delta' ? e.text : e.type))).toEqual([
      'meta',
      '一二三四',
      '五六七八',
      '九',
      'done'
    ]);
    expect(events[0]).toMatchObject({
      type: 'meta',
      provider: 'local-rule',
      model: 'classical-rule-engine',
      reasoningEffort: 'off'
    });
  });

  it('throws when an external runtime lacks a key/baseUrl and fallback is not explicitly allowed', async () => {
    const { storage } = createOfflineStorage();
    const events: AiSseEvent[] = [];
    await expect(
      runOfflineAiStream(
        baseOfflineParams({
          storage,
          onEvent: (ev) => events.push(ev)
        })
      )
    ).rejects.toThrow('当前激活 AI 渠道（DeepSeek 主渠道）缺少 API Key 或 Base URL');
    expect(events).toHaveLength(0);
  });

  it('throws AbortError before emitting local delta in non-chunked fallback when signal is already aborted', async () => {
    const { storage } = createOfflineStorage();
    const events: AiSseEvent[] = [];
    const controller = new AbortController();
    controller.abort();
    await expect(
      runOfflineAiStream(
        baseOfflineParams({
          storage,
          runtime: { ...baseRuntime, protocol: 'local-rule', provider: 'local-rule' },
          signal: controller.signal,
          onEvent: (ev) => events.push(ev)
        })
      )
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(events.some((ev) => ev.type === 'delta')).toBe(false);
  });
});

describe('memoryHost local-rule streaming without external transport', () => {
  it('still emits local-rule output when an external channel is active and allowLocalFallback is false', async () => {
    const chart = divine({ mode: 'liuyao', method: 'coins', seed: 'mem-external-channel', question: '外部渠道回归' });
    const host = createMemoryHost({ initialCharts: [chart] });
    await host.storage.upsertAiConfig({
      name: 'DeepSeek 外部渠道',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-mem-external-channel',
      model: 'deepseek-chat',
      isActive: true
    });
    const events: AiSseEvent[] = [];
    await expect(
      host.apiClient.streamInterpret(
        { chartId: chart.chartId, stream: true, allowLocalFallback: false },
        (ev) => events.push(ev)
      )
    ).resolves.toBeUndefined();
    expect(events.some((ev) => ev.type === 'delta' && ev.text.length > 0)).toBe(true);
    expect(events.at(-1)).toMatchObject({
      type: 'done',
      provider: 'local-rule',
      model: 'classical-rule-engine',
      usedFallback: true
    });
    const detail = await host.storage.getReadingDetail(chart.chartId);
    expect(detail?.interpretations.some((item) => item.role === 'assistant')).toBe(true);
  });
});

describe('createSingleFlight', () => {
  it('reuses the in-flight promise for concurrent callers and releases after settle', async () => {
    let resolveTask: (value: string) => void = () => undefined;
    let calls = 0;
    const task = vi.fn(() => {
      calls += 1;
      if (calls === 1) {
        return new Promise<string>((resolve) => {
          resolveTask = resolve;
        });
      }
      return Promise.resolve('second');
    });
    const runner = createSingleFlight(task);

    const first = runner.run();
    const second = runner.run();
    expect(first).toBe(second);
    expect(task).toHaveBeenCalledTimes(1);
    expect(runner.active).toBe(true);
    resolveTask('ok');
    await expect(first).resolves.toBe('ok');
    expect(runner.active).toBe(false);

    await expect(runner.run()).resolves.toBe('second');
    expect(task).toHaveBeenCalledTimes(2);
  });

  it('queues a concurrent call with non-empty decisions and re-runs it after the in-flight sync settles', async () => {
    let releaseFirst: (value: string) => void = () => undefined;
    const calls: string[][] = [];
    const task = vi.fn((decisions: string[]) => {
      calls.push(decisions);
      if (calls.length === 1) {
        return new Promise<string>((resolve) => {
          releaseFirst = resolve;
        });
      }
      return Promise.resolve('decided');
    });
    const runner = createSingleFlight(task, { shouldQueue: (decisions) => decisions.length > 0 });

    const first = runner.run([]);
    const auto = runner.run([]);
    const manual = runner.run(['resolve-conflict-1']);
    expect(auto).toBe(first);
    expect(task).toHaveBeenCalledTimes(1);
    releaseFirst('first');
    await expect(first).resolves.toBe('first');
    await expect(manual).resolves.toBe('decided');
    expect(calls).toEqual([[], ['resolve-conflict-1']]);
    expect(task).toHaveBeenCalledTimes(2);
  });
});
