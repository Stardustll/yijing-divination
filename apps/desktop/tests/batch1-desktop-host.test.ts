// @vitest-environment node
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { divine } from '@yijing/core';
import {
  DEFAULT_STRATEGY_CONFIG,
  type AiSseEvent,
  type OptimizationRunRecord,
  type ReadingDetail,
  type StrategyProfileRecord
} from '@yijing/contracts';
import { describe, expect, it } from 'vitest';
import { createDesktopHost } from '../src/host/desktopHost';
import {
  createTauriBridge,
  type RustHttpRequest,
  type RustHttpResponse,
  type RustStreamChunk,
  type RustStreamRequest
} from '../src/host/tauriBridge';

/**
 * 构造 JSON HTTP 响应。
 *
 * @param status HTTP 状态码
 * @param body 响应体
 * @returns RustHttpResponse
 */
function makeJsonResponse(status: number, body: unknown): RustHttpResponse {
  const text = JSON.stringify(body);
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { 'content-type': 'application/json' },
    body: text,
    bodyBase64: Buffer.from(text, 'utf8').toString('base64')
  };
}

/**
 * 构造内存 SQLite + TauriBridge 测试替身。
 *
 * @param options 可选 HTTP 与流处理回调
 * @returns mock 后端对象
 */
function createMockTauriBackend(options: {
  httpHandler?: (req: RustHttpRequest) => Promise<RustHttpResponse> | RustHttpResponse;
  streamHandler?: (
    req: RustStreamRequest,
    emit: (chunk: RustStreamChunk) => void,
    onAbort: (cb: () => void) => void
  ) => void;
} = {}) {
  const db = new DatabaseSync(':memory:');
  const vault = new Map<string, string>();
  const abortCallbacks = new Map<string, () => void>();
  let streamSeq = 1;

  const toSqliteParams = (raw: unknown): SQLInputValue[] => {
    if (!Array.isArray(raw)) return [];
    return raw.map((item) => {
      if (item === null || item === undefined) return null;
      if (typeof item === 'boolean') return item ? 1 : 0;
      if (typeof item === 'number' || typeof item === 'string') return item;
      if (Array.isArray(item)) return new Uint8Array(item as number[]);
      return String(item);
    });
  };

  const bridge = createTauriBridge({
    createChannel: (onMessage) => ({ onmessage: onMessage }),
    invokeImpl: async <T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> => {
      if (cmd === 'db_query') {
        const stmt = db.prepare(String(args.sql));
        const rows = stmt.all(...toSqliteParams(args.params)) as Record<string, unknown>[];
        return rows.map((r) => ({ ...r })) as T;
      }
      if (cmd === 'db_execute') {
        const stmt = db.prepare(String(args.sql));
        const res = stmt.run(...toSqliteParams(args.params));
        return { changes: Number(res.changes), lastInsertRowid: Number(res.lastInsertRowid) } as T;
      }
      if (cmd === 'db_batch_transaction') {
        const stmts = (args.statements as Array<{ sql: string; params?: unknown[] }>) ?? [];
        db.exec('BEGIN IMMEDIATE');
        try {
          const results = stmts.map((s) => {
            const res = db.prepare(s.sql).run(...toSqliteParams(s.params));
            return { changes: Number(res.changes), lastInsertRowid: Number(res.lastInsertRowid) };
          });
          db.exec('COMMIT');
          return results as T;
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        }
      }
      if (cmd === 'vault_get') return (vault.get(String(args.key)) ?? null) as T;
      if (cmd === 'vault_set') {
        vault.set(String(args.key), String(args.value));
        return undefined as T;
      }
      if (cmd === 'vault_delete') return vault.delete(String(args.key)) as T;
      if (cmd === 'http_request') {
        const req = args.req as RustHttpRequest;
        if (!options.httpHandler) return makeJsonResponse(200, { ok: true }) as T;
        return (await options.httpHandler(req)) as T;
      }
      if (cmd === 'http_stream_start') {
        const req = args.req as RustStreamRequest;
        const ch = args.onEvent as { onmessage: (chunk: RustStreamChunk) => void };
        const streamId = req.streamId || `mock-stream-${streamSeq++}`;
        if (!options.streamHandler) throw new Error(`未配置 mock streamHandler: ${req.url}`);
        options.streamHandler(
          { ...req, streamId },
          (chunk) => ch.onmessage(chunk),
          (cb) => {
            abortCallbacks.set(streamId, cb);
          }
        );
        return { streamId } as T;
      }
      if (cmd === 'http_stream_abort') {
        const streamId = String(args.streamId);
        const cb = abortCallbacks.get(streamId);
        abortCallbacks.delete(streamId);
        cb?.();
        return Boolean(cb) as T;
      }
      if (cmd === 'desktop_window_minimize' || cmd === 'desktop_window_close') return undefined as T;
      if (cmd === 'desktop_window_toggle_maximize') return false as T;
      if (cmd === 'desktop_window_state') return { maximized: false, alwaysOnTop: false } as T;
      throw new Error(`Unhandled mock Tauri command: ${cmd}`);
    }
  });

  return { db, vault, bridge };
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
    sampleCount: 2,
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

describe('desktop host batch1 fixes (P1-41 / P1-47)', () => {
  it('P1-41 uses remote optimization list/IDs for online run/apply/reject', async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    const mock = createMockTauriBackend({
      httpHandler: (req) => {
        const method = (req.method ?? 'GET').toUpperCase();
        calls.push({ url: req.url, method, body: req.body });
        const u = new URL(req.url);
        if (u.pathname === '/api/v1/auth/me') {
          return makeJsonResponse(200, {
            ok: true,
            user: { id: 'u1', username: 'alice', displayName: 'Alice', role: 'user' },
            accessPass: null,
            policy: null
          });
        }
        if (u.pathname === '/api/v1/system/announcements') return makeJsonResponse(200, { ok: true, items: [] });
        if (u.pathname === '/api/v1/strategies/optimizations' && method === 'GET') {
          return makeJsonResponse(200, {
            ok: true,
            items: [makeRun(77)],
            total: 1,
            statusCounts: { proposed: 1 },
            limit: 200,
            offset: 0
          });
        }
        if (u.pathname === '/api/v1/strategies/optimize' && method === 'POST') {
          return makeJsonResponse(200, {
            ok: true,
            run: makeRun(78),
            appliedStrategy: null,
            warnings: [],
            clampedFields: [],
            analyzerMode: 'statistical'
          });
        }
        if (u.pathname === '/api/v1/strategies/optimizations/77/apply' && method === 'POST') {
          return makeJsonResponse(200, {
            ok: true,
            run: makeRun(77, 'applied'),
            appliedStrategy: makeStrategy(5)
          });
        }
        if (u.pathname === '/api/v1/strategies/optimizations/78/reject' && method === 'POST') {
          return makeJsonResponse(200, { ok: true, run: makeRun(78, 'rejected') });
        }
        return makeJsonResponse(404, { error: `unexpected ${method} ${u.pathname}` });
      }
    });
    const host = createDesktopHost({ bridge: mock.bridge, initialServerUrl: 'https://server.example' });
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
  });

  it('P1-41 online SSE persists user and assistant turns before done forwarding with markDirty=false and unchanged reading updatedAt', async () => {
    const chart = divine({ mode: 'liuyao', method: 'coins', seed: 'desktop-sse-persist-chart', question: '桌面在线流落库' });
    const makeDoneFrames = (
      streamId: string,
      clientUid: string,
      content: string,
      createdAt: string,
      userUid: string,
      userContent: string,
      userCreatedAt: string
    ): RustStreamChunk[] => {
      const sseDone = {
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
      } as AiSseEvent;
      return [
        { type: 'meta', streamId, status: 200, ok: true, headers: { 'content-type': 'text/event-stream' } },
        {
          type: 'data',
          streamId,
          chunk: `data: ${JSON.stringify({
            type: 'meta',
            chartId: chart.chartId,
            strategy: { id: 7, version: 1, name: '正统基线策略 v1' },
            isManaged: false,
            provider: 'deepseek',
            model: 'deepseek-chat',
            contextWindow: 131072,
            reasoningEffort: 'off'
          })}\n\n`
        },
        { type: 'data', streamId, chunk: `data: ${JSON.stringify({ type: 'delta', text: content })}\n\n` },
        { type: 'data', streamId, chunk: `data: ${JSON.stringify(sseDone)}\n\n` },
        { type: 'done', streamId }
      ];
    };
    const mock = createMockTauriBackend({
      httpHandler: (req) => {
        const u = new URL(req.url);
        if (u.pathname === '/api/v1/auth/me') {
          return makeJsonResponse(200, {
            ok: true,
            user: { id: 'u1', username: 'alice', displayName: 'Alice', role: 'user' },
            accessPass: null,
            policy: null
          });
        }
        if (u.pathname === '/api/v1/system/announcements') return makeJsonResponse(200, { ok: true, items: [] });
        return makeJsonResponse(404, { error: `unexpected ${u.pathname}` });
      },
      streamHandler: (req, emit) => {
        const streamId = req.streamId!;
        const frames = req.url.endsWith('/ai/followup')
          ? makeDoneFrames(
              streamId,
              'srv-asst-1',
              '服务器回答内容',
              '2026-06-01T12:00:05.000Z',
              'srv-user-1',
              '追问：何时应验？',
              '2026-06-01T12:00:04.500Z'
            )
          : makeDoneFrames(
              streamId,
              'srv-asst-2',
              '新解读内容',
              '2026-06-01T12:00:10.000Z',
              'srv-user-2',
              '再问一次',
              '2026-06-01T12:00:09.500Z'
            );
        for (const frame of frames) emit(frame);
      }
    });
    const host = createDesktopHost({ bridge: mock.bridge, initialServerUrl: 'https://server.example' });
    await host.storage.saveReading(chart);
    await host.apiClient.getAuthState();
    mock.db.prepare('DELETE FROM sync_dirty_changes').run();
    const beforeRow = mock.db
      .prepare('SELECT updated_at FROM sync_readings WHERE chart_id = ?')
      .get(chart.chartId) as { updated_at: string };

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
    const doneEvent = events.find((ev) => ev.type === 'done');
    expect(doneEvent?.type).toBe('done');
    if (doneEvent?.type !== 'done') throw new Error('missing done');
    expect(doneEvent.interpretationRecord?.clientUid).toBe('srv-asst-1');
    expect(doneEvent.interpretationRecord?.content).toBe('服务器回答内容');
    expect(detailAtDone?.interpretations.map((item) => item.role)).toEqual(['user', 'assistant']);
    expect(detailAtDone?.interpretations.map((item) => item.clientUid)).toEqual([
      'srv-user-1',
      'srv-asst-1'
    ]);
    expect(detailAtDone?.interpretations.map((item) => item.strategyVersion)).toEqual([1, 1]);
    expect(detailAtDone?.interpretations[0]?.content).toBe('追问：何时应验？');
    expect(detailAtDone?.interpretations[1]?.content).toBe('服务器回答内容');

    const rows = mock.db
      .prepare('SELECT role, content, client_uid, strategy_version FROM sync_interpretations WHERE chart_id = ? ORDER BY created_at ASC, client_uid ASC')
      .all(chart.chartId) as Array<{ role: string; content: string; client_uid: string; strategy_version: number }>;
    expect(rows.map((r) => r.role)).toEqual(['user', 'assistant']);
    expect(rows.map((r) => r.client_uid)).toEqual(['srv-user-1', 'srv-asst-1']);
    expect(rows.map((r) => r.strategy_version)).toEqual([1, 1]);
    const afterRow = mock.db
      .prepare('SELECT updated_at FROM sync_readings WHERE chart_id = ?')
      .get(chart.chartId) as { updated_at: string };
    expect(afterRow.updated_at).toBe(beforeRow.updated_at);
    expect(mock.db.prepare('SELECT COUNT(*) AS cnt FROM sync_dirty_changes').get()).toEqual({ cnt: 0 });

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
    const secondDone = secondEvents.find((ev) => ev.type === 'done');
    expect(secondDone?.type === 'done' && secondDone.interpretationRecord?.clientUid).toBe('srv-asst-2');
    const detail = await host.storage.getReadingDetail(chart.chartId);
    expect(detail?.interpretations.map((item) => item.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(detail?.interpretations.map((item) => item.clientUid)).toEqual([
      'srv-user-1',
      'srv-asst-1',
      'srv-user-2',
      'srv-asst-2'
    ]);
    expect(detail?.interpretations.map((item) => item.strategyVersion)).toEqual([1, 1, 1, 1]);
    expect(detail?.interpretations[2]?.content).toBe('再问一次');
    const afterSecond = mock.db
      .prepare('SELECT updated_at FROM sync_readings WHERE chart_id = ?')
      .get(chart.chartId) as { updated_at: string };
    expect(afterSecond.updated_at).toBe(beforeRow.updated_at);
    expect(mock.db.prepare('SELECT COUNT(*) AS cnt FROM sync_dirty_changes').get()).toEqual({ cnt: 0 });
  });

  it('P1-41 online SSE falls back to local active strategy version when meta/record omit strategyVersion', async () => {
    const chart = divine({ mode: 'liuyao', method: 'coins', seed: 'desktop-sse-fallback-version', question: '版本回退' });
    const mock = createMockTauriBackend({
      httpHandler: (req) => {
        const u = new URL(req.url);
        if (u.pathname === '/api/v1/auth/me') {
          return makeJsonResponse(200, {
            ok: true,
            user: { id: 'u1', username: 'alice', displayName: 'Alice', role: 'user' },
            accessPass: null,
            policy: null
          });
        }
        if (u.pathname === '/api/v1/system/announcements') return makeJsonResponse(200, { ok: true, items: [] });
        return makeJsonResponse(404, { error: `unexpected ${u.pathname}` });
      },
      streamHandler: (req, emit) => {
        const streamId = req.streamId!;
        const sseDone = {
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
        } as AiSseEvent;
        const frames: RustStreamChunk[] = [
          { type: 'meta', streamId, status: 200, ok: true, headers: { 'content-type': 'text/event-stream' } },
          {
            type: 'data',
            streamId,
            chunk: `data: ${JSON.stringify({
              type: 'meta',
              chartId: chart.chartId,
              strategy: null,
              isManaged: false,
              provider: 'deepseek',
              model: 'deepseek-chat',
              contextWindow: 131072,
              reasoningEffort: 'off'
            })}\n\n`
          },
          { type: 'data', streamId, chunk: `data: ${JSON.stringify(sseDone)}\n\n` },
          { type: 'done', streamId }
        ];
        for (const frame of frames) emit(frame);
      }
    });
    const host = createDesktopHost({ bridge: mock.bridge, initialServerUrl: 'https://server.example' });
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

  it('P1-47 desktop rollback prefers actual restoredVersion and forwards admin user pagination query', async () => {
    const calls: string[] = [];
    const mock = createMockTauriBackend({
      httpHandler: (req) => {
        calls.push(req.url);
        const u = new URL(req.url);
        if (u.pathname === '/api/v1/admin/strategy-cohort/optimizations/42/rollback') {
          return makeJsonResponse(200, {
            ok: true,
            changed: true,
            restoredVersion: 2,
            globalStrategy: makeStrategy(1)
          });
        }
        if (u.pathname === '/api/v1/admin/users-access/users') {
          return makeJsonResponse(200, {
            ok: true,
            items: [],
            total: 250,
            statusCounts: { active: 250 },
            limit: 200,
            offset: 100
          });
        }
        return makeJsonResponse(404, { error: `unexpected ${u.pathname}` });
      }
    });
    const host = createDesktopHost({ bridge: mock.bridge, initialServerUrl: 'https://server.example' });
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
});
