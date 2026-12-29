// @vitest-environment node
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { divine } from '@yijing/core';
import type { AiSseEvent } from '@yijing/contracts';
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
 * @param options HTTP 与流式处理回调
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
      throw new Error(`Unhandled mock Tauri command: ${cmd}`);
    }
  });
  return { db, vault, bridge };
}

/** 认证路由响应（登录态 / 公告）。 */
function authResponse(u: URL): RustHttpResponse | null {
  if (u.pathname === '/api/v1/auth/me') {
    return makeJsonResponse(200, {
      ok: true,
      user: { id: 'u1', username: 'alice', displayName: 'Alice', role: 'user' },
      accessPass: null,
      policy: null
    });
  }
  if (u.pathname === '/api/v1/auth/policy') return makeJsonResponse(200, { ok: true, policy: null });
  if (u.pathname === '/api/v1/system/announcements') return makeJsonResponse(200, { ok: true, items: [] });
  return null;
}

describe('desktop host batch3 shared host layer contract', () => {
  it('parses ping/CRLF/incomplete tails/[DONE] via shared SSE and persists turns with markDirty:false', async () => {
    const chart = divine({ mode: 'liuyao', method: 'coins', seed: 'desktop-b3-sse', question: '桌面共享 SSE' });
    const doneFrame = `data: ${JSON.stringify({
      type: 'done',
      chartId: chart.chartId,
      interpretation: '桌面完整回答',
      interpretationRecord: {
        id: 1,
        clientUid: 'srv-desk-b3-a',
        chartId: chart.chartId,
        role: 'assistant',
        content: '桌面完整回答',
        providerName: 'deepseek',
        model: 'deepseek-chat',
        strategyVersion: 3,
        promptSnapshot: null,
        usage: null,
        createdAt: '2026-06-01T12:00:05.000Z'
      },
      provider: 'deepseek',
      model: 'deepseek-chat',
      latencyMs: 20,
      usedFallback: false,
      isManaged: false
    } as AiSseEvent)}\r\n\r\n`;
    const mock = createMockTauriBackend({
      httpHandler: (req) => {
        const u = new URL(req.url);
        return authResponse(u) ?? makeJsonResponse(404, { error: `unexpected ${u.pathname}` });
      },
      streamHandler: (req, emit) => {
        const streamId = req.streamId!;
        const meta = `data: ${JSON.stringify({
          type: 'meta',
          chartId: chart.chartId,
          strategy: { id: 5, version: 3, name: '策略' },
          isManaged: false,
          provider: 'deepseek',
          model: 'deepseek-chat',
          contextWindow: 131072,
          reasoningEffort: 'off'
        })}\r\n\r\n`;
        const chunks = [
          `: keep-alive\r\n\r\n`,
          `data: ping\r\n\r\n`,
          meta,
          `data: {"type":"delta","te`,
          `xt":"桌面完整"}\r\n\r\n`,
          doneFrame,
          `data: [DONE]\n\n`,
          `data: {"type":"delta","text":"after-done"}\n\n`,
          `data: {"type":"delta","text":"broken-tail`
        ];
        queueMicrotask(() => {
          emit({ type: 'meta', streamId, status: 200, ok: true, headers: { 'content-type': 'text/event-stream' } });
          for (const chunk of chunks) emit({ type: 'data', streamId, chunk });
          emit({ type: 'done', streamId });
        });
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
    await host.apiClient.streamInterpret(
      { chartId: chart.chartId, stream: true, allowLocalFallback: false },
      (ev) => events.push(ev)
    );
    expect(events.map((e) => e.type)).toEqual(['meta', 'delta', 'done']);
    expect(events[1]).toEqual({ type: 'delta', text: '桌面完整' });
    const detail = await host.storage.getReadingDetail(chart.chartId);
    expect(detail?.interpretations.map((x) => x.clientUid)).toEqual(['srv-desk-b3-a']);
    expect(detail?.interpretations[0]?.strategyVersion).toBe(3);
    const afterRow = mock.db
      .prepare('SELECT updated_at FROM sync_readings WHERE chart_id = ?')
      .get(chart.chartId) as { updated_at: string };
    expect(afterRow.updated_at).toBe(beforeRow.updated_at);
    expect(mock.db.prepare('SELECT COUNT(*) AS cnt FROM sync_dirty_changes').get()).toEqual({ cnt: 0 });
  });

  it('propagates callback errors and stops consuming remaining SSE frames', async () => {
    const chart = divine({ mode: 'liuyao', method: 'coins', seed: 'desktop-b3-sse-throw', question: '回调抛错' });
    const mock = createMockTauriBackend({
      httpHandler: (req) => {
        const u = new URL(req.url);
        return authResponse(u) ?? makeJsonResponse(404, { error: `unexpected ${u.pathname}` });
      },
      streamHandler: (req, emit) => {
        const streamId = req.streamId!;
        queueMicrotask(() => {
          emit({ type: 'meta', streamId, status: 200, ok: true, headers: { 'content-type': 'text/event-stream' } });
          emit({ type: 'data', streamId, chunk: 'data: {"type":"delta","text":"first"}\n\n' });
          emit({ type: 'data', streamId, chunk: 'data: {"type":"delta","text":"second"}\n\n' });
          emit({ type: 'done', streamId });
        });
      }
    });
    const host = createDesktopHost({ bridge: mock.bridge, initialServerUrl: 'https://server.example' });
    await host.storage.saveReading(chart);
    await host.apiClient.getAuthState();
    const seen: string[] = [];
    await expect(
      host.apiClient.streamInterpret(
        { chartId: chart.chartId, stream: true, allowLocalFallback: false },
        (ev) => {
          if (ev.type === 'delta') {
            seen.push(ev.text);
            throw new Error('callback boom');
          }
        }
      )
    ).rejects.toThrow('callback boom');
    expect(seen).toEqual(['first']);
    const detail = await host.storage.getReadingDetail(chart.chartId);
    expect(detail?.interpretations).toEqual([]);
  });

  it('shares buildQueryString and adminApi routing/unwrapping across workspaces', async () => {
    const calls: { url: string; method: string }[] = [];
    const mock = createMockTauriBackend({
      httpHandler: (req) => {
        const u = new URL(req.url);
        calls.push({ url: req.url, method: req.method ?? 'GET' });
        if (u.pathname === '/api/v1/admin/users-access/users') {
          return makeJsonResponse(200, { items: [{ id: 'u1' }], total: 1 });
        }
        if (u.pathname === '/api/v1/admin/managed-ai/configs/7/test') {
          return makeJsonResponse(200, { result: { ok: true, latencyMs: 11 } });
        }
        if (u.pathname === '/api/v1/system/health') {
          return makeJsonResponse(200, { ok: true, status: 'healthy', service: 'yijing' });
        }
        return makeJsonResponse(404, { error: `unexpected ${u.pathname}` });
      }
    });
    const host = createDesktopHost({ bridge: mock.bridge, initialServerUrl: 'https://server.example' });
    const admin = host.apiClient.admin!;
    await admin.listUsers({ limit: 10, offset: 20, search: '易 经', status: undefined });
    const usersCall = calls.find((c) => c.url.includes('/users-access/users'))!;
    const query = new URL(usersCall.url).searchParams;
    expect(query.get('limit')).toBe('10');
    expect(query.get('offset')).toBe('20');
    expect(query.get('search')).toBe('易 经');
    expect(query.has('status')).toBe(false);
    expect(await admin.probeManagedAi({ id: 7 } as never)).toEqual({ ok: true, latencyMs: 11 });
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/managed-ai/configs/7/test'))).toBe(true);
    expect(await admin.getHealth()).toEqual({ ok: true, status: 'healthy', service: 'yijing' });
    expect(calls.some((c) => c.method === 'GET' && c.url.endsWith('/api/v1/system/health'))).toBe(true);
  });

  it('offline fallback appends local-rule text only when explicitly allowed and marks local provider', async () => {
    const chart = divine({ mode: 'liuyao', method: 'coins', seed: 'desktop-b3-fallback', question: '离线回退' });
    const mock = createMockTauriBackend({
      streamHandler: (req, emit) => {
        const streamId = req.streamId!;
        queueMicrotask(() => {
          emit({ type: 'meta', streamId, status: 200, ok: true, headers: { 'content-type': 'text/event-stream' } });
          emit({ type: 'error', streamId, error: '外部模型不可达' });
        });
      }
    });
    const host = createDesktopHost({ bridge: mock.bridge });
    await host.storage.saveReading(chart);
    await host.storage.upsertAiConfig({
      name: '直连模型',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'k-desktop-test',
      model: 'deepseek-chat',
      isActive: true
    });

    const allowEvents: AiSseEvent[] = [];
    await host.apiClient.streamInterpret(
      { chartId: chart.chartId, stream: true, allowLocalFallback: true, followUpQuestion: '追问一句' },
      (ev) => allowEvents.push(ev)
    );
    const allowDone = allowEvents.at(-1);
    expect(allowDone).toMatchObject({
      type: 'done',
      provider: 'local-rule',
      model: 'classical-rule-engine',
      usedFallback: true
    });
    const detail = await host.storage.getReadingDetail(chart.chartId);
    expect(detail?.interpretations.map((x) => x.role).sort()).toEqual(['assistant', 'user']);
    expect(detail?.interpretations.find((x) => x.role === 'assistant')?.providerName).toBe('local-rule');

    const rejectEvents: AiSseEvent[] = [];
    await expect(
      host.apiClient.streamInterpret(
        { chartId: chart.chartId, stream: true, allowLocalFallback: false, followUpQuestion: '不允许回退' },
        (ev) => rejectEvents.push(ev)
      )
    ).rejects.toThrow();
    expect(rejectEvents.some((e) => e.type === 'delta')).toBe(false);
    expect((await host.storage.getReadingDetail(chart.chartId))?.interpretations).toHaveLength(2);
  });
});
