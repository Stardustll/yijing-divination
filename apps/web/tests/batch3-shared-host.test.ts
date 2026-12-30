import { divine } from '@yijing/core';
import { LEGACY_LOCAL_RULE_PROVIDER, type AiSseEvent, type SyncAiConfigPayload } from '@yijing/contracts';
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
 * 构造可逐块推送的 SSE 响应。
 *
 * @param chunks 文本块列表
 * @returns Response
 */
function makeChunkedSse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      }
    }),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
  );
}

const authRoutes = (u: URL): Response | null => {
  if (u.pathname === '/api/v1/auth/me') {
    return makeJson({
      ok: true,
      user: { id: 'u1', username: 'alice', displayName: 'Alice', role: 'user' },
      accessPass: null,
      policy: null
    });
  }
  if (u.pathname === '/api/v1/auth/policy') return makeJson({ ok: true, policy: null });
  if (u.pathname === '/api/v1/system/announcements') return makeJson({ ok: true, items: [] });
  return null;
};

describe('web host batch3 shared host layer contract', () => {
  it('parses ping/CRLF/incomplete tails/[DONE] through shared SSE and persists online turns without dirty marks', async () => {
    const chart = divine({ mode: 'liuyao', method: 'coins', seed: 'web-b3-sse', question: '共享 SSE 合同' });
    const doneEvent = {
      type: 'done',
      chartId: chart.chartId,
      interpretation: '完整回答',
      interpretationRecord: {
        id: 1,
        clientUid: 'srv-web-b3-a',
        chartId: chart.chartId,
        role: 'assistant',
        content: '完整回答',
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
    const mockFetch: typeof fetch = async (input) => {
      const u = new URL(String(input));
      const auth = authRoutes(u);
      if (auth) return auth;
      if (u.pathname === '/api/v1/ai/interpret') {
        return makeChunkedSse([
          ': keep-alive\r\n\r\n',
          'data: ping\r\n\r\n',
          `data: ${JSON.stringify({
            type: 'meta',
            chartId: chart.chartId,
            strategy: { id: 4, version: 2, name: '策略' },
            isManaged: false,
            provider: 'deepseek',
            model: 'deepseek-chat',
            contextWindow: 131072,
            reasoningEffort: 'off'
          })}\r\n\r\n`,
          'data: {"type":"delta","te',
          'xt":"完整"}\r\n\r\n',
          `data: ${JSON.stringify(doneEvent)}\n\n`,
          'data: [DONE]\n\n',
          'data: {"type":"delta","text":"after-done"}\n\n',
          'data: {"type":"delta","text":"broken-tail'
        ]);
      }
      return makeJson({ error: `unexpected ${u.pathname}` }, 404);
    };
    const repo = new MemoryLocalRepository({ ownerId: 'local' });
    const host = createWebHost({ repository: repo, initialServerUrl: 'https://server.example', fetchImpl: mockFetch });
    await host.storage.saveReading(chart);
    await repo.clearDirtyChanges();
    const before = await host.storage.getReadingDetail(chart.chartId);
    await host.apiClient.getAuthState();

    const events: AiSseEvent[] = [];
    await host.apiClient.streamInterpret(
      { chartId: chart.chartId, stream: true },
      (ev) => events.push(ev)
    );
    expect(events.map((e) => e.type)).toEqual(['meta', 'delta', 'done']);
    expect(events[1]).toEqual({ type: 'delta', text: '完整' });
    const after = await host.storage.getReadingDetail(chart.chartId);
    expect(after?.interpretations.map((x) => x.clientUid)).toEqual(['srv-web-b3-a']);
    expect(after?.reading.updatedAt).toBe(before?.reading.updatedAt);
    expect(await repo.listDirtyChanges()).toEqual([]);
  });

  it('propagates callback errors and stops consuming remaining SSE frames', async () => {
    const chart = divine({ mode: 'liuyao', method: 'coins', seed: 'web-b3-sse-throw', question: '回调抛错' });
    const mockFetch: typeof fetch = async (input) => {
      const u = new URL(String(input));
      const auth = authRoutes(u);
      if (auth) return auth;
      if (u.pathname === '/api/v1/ai/interpret') {
        return makeChunkedSse([
          `data: ${JSON.stringify({ type: 'delta', text: 'first' })}\n\n`,
          `data: ${JSON.stringify({ type: 'delta', text: 'second' })}\n\n`,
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
      return makeJson({ error: `unexpected ${u.pathname}` }, 404);
    };
    const repo = new MemoryLocalRepository({ ownerId: 'local' });
    const host = createWebHost({ repository: repo, initialServerUrl: 'https://server.example', fetchImpl: mockFetch });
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
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const u = new URL(url);
      calls.push({ url, method: (init?.method ?? 'GET').toUpperCase() });
      if (u.pathname === '/api/v1/admin/users-access/users') {
        return makeJson({ items: [{ id: 'u1' }], total: 1 });
      }
      if (u.pathname === '/api/v1/admin/managed-ai/configs/7/test') {
        return makeJson({ result: { ok: true, latencyMs: 11 } });
      }
      if (u.pathname === '/api/v1/system/health') {
        return makeJson({ ok: true, status: 'healthy', service: 'yijing' });
      }
      return makeJson({ error: `unexpected ${u.pathname}` }, 404);
    };
    const host = createWebHost({
      repository: new MemoryLocalRepository({ ownerId: 'local' }),
      initialServerUrl: 'https://server.example',
      fetchImpl: mockFetch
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
    const chart = divine({ mode: 'liuyao', method: 'coins', seed: 'web-b3-unreachable', question: '外部模型不可达' });
    const externalFetch: typeof fetch = async () => {
      throw new Error('外部模型不可达');
    };
    const host = createWebHost({
      repository: new MemoryLocalRepository({ ownerId: 'local' }),
      fetchImpl: externalFetch
    });
    await host.storage.saveReading(chart);
    await host.storage.upsertAiConfig({
      name: '直连模型',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'k-test',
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
    const detail = await host.storage.getReadingDetail(chart.chartId);
    expect(detail?.interpretations).toHaveLength(0);
  });

  it('offline streaming guides to settings when no external AI channel is configured', async () => {
    const chart = divine({ mode: 'liuyao', method: 'coins', seed: 'web-b3-unconfigured', question: '未配置渠道' });
    const host = createWebHost({ repository: new MemoryLocalRepository({ ownerId: 'local' }) });
    await host.storage.saveReading(chart);
    await expect(
      host.apiClient.streamInterpret({ chartId: chart.chartId, stream: true }, () => undefined)
    ).rejects.toThrow('尚未配置并激活外部 AI 服务');
    await expect(host.storage.getAiStatus()).resolves.toMatchObject({
      configured: false,
      provider: null,
      model: '',
      source: 'none'
    });
  });

  it('silently filters legacy local template AI config rows when reading local configs', async () => {
    const chart = divine({ mode: 'liuyao', method: 'coins', seed: 'web-b3-legacy-row', question: '历史渠道过滤' });
    const repo = new MemoryLocalRepository({ ownerId: 'local' });
    const ts = '2025-01-01T00:00:00.000Z';
    await repo.upsertAiConfig({
      name: '旧本地引擎',
      provider: LEGACY_LOCAL_RULE_PROVIDER as SyncAiConfigPayload['provider'],
      baseUrl: '',
      hasApiKey: false,
      model: 'legacy-engine',
      contextWindow: 1048576,
      reasoningEffort: 'off',
      isActive: true,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null
    });
    const host = createWebHost({ repository: repo });
    await host.storage.saveReading(chart);
    expect(await host.storage.listAiConfigs()).toEqual([]);
    await expect(host.storage.getAiStatus()).resolves.toMatchObject({
      configured: false,
      provider: null,
      source: 'none'
    });
    await expect(
      host.apiClient.streamInterpret({ chartId: chart.chartId, stream: true }, () => undefined)
    ).rejects.toThrow('尚未配置并激活外部 AI 服务');
  });
});
