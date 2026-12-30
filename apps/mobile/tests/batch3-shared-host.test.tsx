// @vitest-environment node
import { DatabaseSync } from 'node:sqlite';
import type { AiSseEvent } from '@yijing/contracts';
import { divine } from '@yijing/core';
import type { SqlExecutor, SqlParam } from '@yijing/sync';
import { describe, expect, it, vi } from 'vitest';
import { createMobileHost } from '../src/host/mobileHost';
import { createMobileSecureVault } from '../src/native/secureVault';

/**
 * Create a real Node 22 `node:sqlite` in-memory `SqlExecutor`.
 */
function createNodeSqliteExecutor(): SqlExecutor & { close(): void } {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  let txDepth = 0;
  return {
    query<T = Record<string, unknown>>(sql: string, params: readonly SqlParam[] = []): T[] {
      return db.prepare(sql).all(...params) as T[];
    },
    execute(sql: string, params: readonly SqlParam[] = []) {
      if (params.length === 0 && /^\s*(?:CREATE|PRAGMA|BEGIN|COMMIT|ROLLBACK)\b/i.test(sql)) {
        db.exec(sql);
        return { changes: 0 };
      }
      const res = db.prepare(sql).run(...params);
      return { changes: Number(res.changes ?? 0), lastInsertRowid: res.lastInsertRowid };
    },
    async transaction<T>(fn: () => Promise<T>): Promise<T> {
      const outer = txDepth === 0;
      txDepth += 1;
      if (outer) db.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn();
        if (outer) db.exec('COMMIT');
        return result;
      } catch (err) {
        if (outer) db.exec('ROLLBACK');
        throw err;
      } finally {
        txDepth -= 1;
      }
    },
    close() {
      db.close();
    }
  };
}

/**
 * Build a JSON fetch Response for mobile host tests.
 */
function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

/**
 * Build a chunked SSE Response from pre-formatted frame strings.
 */
function sseResponse(frames: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const frame of frames) controller.enqueue(encoder.encode(frame));
        controller.close();
      }
    }),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
  );
}

describe('@yijing/mobile batch3 shared host layer contract', () => {
  it('parses ping/CRLF/incomplete tails/[DONE] via shared SSE and persists online turns before done', async () => {
    const chart = divine({ mode: 'liuyao', method: 'coins', seed: 'mobile-b3-sse', question: '移动共享 SSE' });
    const doneEvent = {
      type: 'done',
      chartId: chart.chartId,
      interpretation: '移动完整回答',
      interpretationRecord: {
        id: 1,
        clientUid: 'srv-mob-b3-a',
        chartId: chart.chartId,
        role: 'assistant',
        content: '移动完整回答',
        providerName: 'deepseek',
        model: 'deepseek-chat',
        strategyVersion: 2,
        promptSnapshot: null,
        usage: null,
        createdAt: '2026-06-01T12:00:05.000Z'
      },
      provider: 'deepseek',
      model: 'deepseek-chat',
      latencyMs: 20,
      isManaged: false
    } as AiSseEvent;
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input));
      if (u.pathname === '/api/v1/auth/me') {
        return jsonResponse({ ok: true, user: { id: 'u1', username: 'mob', role: 'user' }, accessPass: null, policy: null });
      }
      if (u.pathname === '/api/v1/auth/policy') return jsonResponse({ ok: true, policy: null });
      if (u.pathname === '/api/v1/system/announcements') return jsonResponse({ ok: true, items: [] });
      if (u.pathname === '/api/v1/ai/interpret') {
        return sseResponse([
          ': keep-alive\r\n\r\n',
          'data: ping\r\n\r\n',
          `data: ${JSON.stringify({
            type: 'meta',
            chartId: chart.chartId,
            strategy: { id: 6, version: 2, name: '策略' },
            isManaged: false,
            provider: 'deepseek',
            model: 'deepseek-chat',
            contextWindow: 131072,
            reasoningEffort: 'off'
          })}\r\n\r\n`,
          'data: {"type":"delta","te',
          'xt":"移动完整"}\r\n\r\n',
          `data: ${JSON.stringify(doneEvent)}\n\n`,
          'data: [DONE]\n\n',
          'data: {"type":"delta","text":"after-done"}\n\n',
          'data: {"type":"delta","text":"broken-tail'
        ]);
      }
      return jsonResponse({ error: `unexpected ${u.pathname}` }, 404);
    });
    const executor = createNodeSqliteExecutor();
    const vault = createMobileSecureVault({ useMemoryOnly: true });
    await vault.set('auth.bearerToken', 'tok-mobile-b3');
    const host = createMobileHost({
      sqlExecutor: executor,
      vault,
      nativeHttp: false,
      fetchImpl,
      initialServerUrl: 'https://mobile-b3.example'
    });
    await host.storage.saveReading(chart);
    const before = await host.storage.getReadingDetail(chart.chartId);
    await host.apiClient.getAuthState();

    const events: AiSseEvent[] = [];
    await host.apiClient.streamInterpret(
      { chartId: chart.chartId, stream: true },
      (ev) => events.push(ev)
    );
    expect(events.map((e) => e.type)).toEqual(['meta', 'delta', 'done']);
    expect(events[1]).toEqual({ type: 'delta', text: '移动完整' });
    const after = await host.storage.getReadingDetail(chart.chartId);
    expect(after?.interpretations.map((x) => x.clientUid)).toEqual(['srv-mob-b3-a']);
    expect(after?.reading.updatedAt).toBe(before?.reading.updatedAt);
    const dirtyRows = await executor.query<{ count: number }>(
      "SELECT COUNT(*) AS count FROM sync_dirty_changes WHERE entity = 'interpretations'"
    );
    expect(dirtyRows[0]?.count).toBe(0);
  });

  it('propagates callback errors and stops consuming remaining SSE frames', async () => {
    const chart = divine({ mode: 'liuyao', method: 'coins', seed: 'mobile-b3-sse-throw', question: '回调抛错' });
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input));
      if (u.pathname === '/api/v1/auth/me') {
        return jsonResponse({ ok: true, user: { id: 'u1', username: 'mob', role: 'user' }, accessPass: null, policy: null });
      }
      if (u.pathname === '/api/v1/auth/policy') return jsonResponse({ ok: true, policy: null });
      if (u.pathname === '/api/v1/system/announcements') return jsonResponse({ ok: true, items: [] });
      if (u.pathname === '/api/v1/ai/interpret') {
        return sseResponse([
          'data: {"type":"delta","text":"first"}\n\n',
          'data: {"type":"delta","text":"second"}\n\n',
          `data: ${JSON.stringify({
            type: 'done',
            chartId: chart.chartId,
            interpretation: 'x',
            provider: 'deepseek',
            model: 'deepseek-chat',
            latencyMs: 1,
            isManaged: false
          })}\n\n`
        ]);
      }
      return jsonResponse({ error: `unexpected ${u.pathname}` }, 404);
    });
    const executor = createNodeSqliteExecutor();
    const vault = createMobileSecureVault({ useMemoryOnly: true });
    await vault.set('auth.bearerToken', 'tok-mobile-b3-throw');
    const host = createMobileHost({
      sqlExecutor: executor,
      vault,
      nativeHttp: false,
      fetchImpl,
      initialServerUrl: 'https://mobile-b3.example'
    });
    await host.storage.saveReading(chart);
    await host.apiClient.getAuthState();
    const seen: string[] = [];
    await expect(
      host.apiClient.streamInterpret(
        { chartId: chart.chartId, stream: true },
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
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const u = new URL(url);
      calls.push({ url, method: (init?.method ?? 'GET').toUpperCase() });
      if (u.pathname === '/api/v1/admin/users-access/users') {
        return jsonResponse({ items: [{ id: 'u1' }], total: 1 });
      }
      if (u.pathname === '/api/v1/admin/managed-ai/configs/7/test') {
        return jsonResponse({ result: { ok: true, latencyMs: 11 } });
      }
      if (u.pathname === '/api/v1/system/health') {
        return jsonResponse({ ok: true, status: 'healthy', service: 'yijing' });
      }
      return jsonResponse({ error: `unexpected ${u.pathname}` }, 404);
    });
    const executor = createNodeSqliteExecutor();
    const vault = createMobileSecureVault({ useMemoryOnly: true });
    await vault.set('auth.bearerToken', 'tok-mobile-b3-admin');
    const host = createMobileHost({
      sqlExecutor: executor,
      vault,
      nativeHttp: false,
      fetchImpl,
      initialServerUrl: 'https://mobile-b3.example'
    });
    const admin = host.apiClient.admin!;
    await admin.listUsers({ limit: 10, offset: 20, search: '梅 花', status: undefined });
    const usersCall = calls.find((c) => c.url.includes('/users-access/users'))!;
    const query = new URL(usersCall.url).searchParams;
    expect(query.get('limit')).toBe('10');
    expect(query.get('offset')).toBe('20');
    expect(query.get('search')).toBe('梅 花');
    expect(query.has('status')).toBe(false);
    expect(await admin.probeManagedAi({ id: 7 } as never)).toEqual({ ok: true, latencyMs: 11 });
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/managed-ai/configs/7/test'))).toBe(true);
    expect(await admin.getHealth()).toEqual({ ok: true, status: 'healthy', service: 'yijing' });
    expect(calls.some((c) => c.method === 'GET' && c.url.endsWith('/api/v1/system/health'))).toBe(true);
  });

  it('offline external stream failure rejects without persisting orphan turns', async () => {
    const chart = divine({ mode: 'liuyao', method: 'coins', seed: 'mobile-b3-unreachable', question: '外部模型不可达' });
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input));
      if (u.hostname === 'api.deepseek.com') {
        throw new Error('外部模型不可达');
      }
      return jsonResponse({ error: `unexpected ${u.pathname}` }, 404);
    });
    const executor = createNodeSqliteExecutor();
    const vault = createMobileSecureVault({ useMemoryOnly: true });
    const host = createMobileHost({
      sqlExecutor: executor,
      vault,
      nativeHttp: false,
      fetchImpl
    });
    await host.storage.saveReading(chart);
    await host.storage.upsertAiConfig({
      name: '直连模型',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'k-mobile-test',
      model: 'deepseek-chat',
      isActive: true
    });

    const events: AiSseEvent[] = [];
    await expect(
      host.apiClient.streamInterpret(
        { chartId: chart.chartId, stream: true, followUpQuestion: '追问一句' },
        (ev) => events.push(ev)
      )
    ).rejects.toThrow('外部模型不可达');
    expect(events.some((e) => e.type === 'delta')).toBe(false);
    expect(events.some((e) => e.type === 'done')).toBe(false);
    expect((await host.storage.getReadingDetail(chart.chartId))?.interpretations).toHaveLength(0);
  });

  it('offline streaming guides to settings when no external AI channel is configured', async () => {
    const chart = divine({ mode: 'liuyao', method: 'coins', seed: 'mobile-b3-unconfigured', question: '未配置渠道' });
    const executor = createNodeSqliteExecutor();
    const vault = createMobileSecureVault({ useMemoryOnly: true });
    const host = createMobileHost({
      sqlExecutor: executor,
      vault,
      nativeHttp: false,
      fetchImpl: vi.fn(async () => jsonResponse({ error: 'unexpected' }, 404))
    });
    await host.storage.saveReading(chart);
    expect(await host.storage.listAiConfigs()).toEqual([]);
    await expect(host.storage.getAiStatus()).resolves.toMatchObject({
      configured: false,
      provider: null,
      model: '',
      source: 'none'
    });
    await expect(
      host.apiClient.streamInterpret({ chartId: chart.chartId, stream: true }, () => undefined)
    ).rejects.toThrow('尚未配置并激活外部 AI 服务');
  });
});
