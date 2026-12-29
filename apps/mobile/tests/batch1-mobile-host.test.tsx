// @vitest-environment node
import { DatabaseSync } from 'node:sqlite';
import type { AiSseEvent } from '@yijing/contracts';
import { divine } from '@yijing/core';
import type { SqlExecutor, SqlParam } from '@yijing/sync';
import { describe, expect, it, vi } from 'vitest';
import { createMobileHost } from '../src/host/mobileHost';
import { createMobileSecureVault } from '../src/native/secureVault';

/**
 * Create a real Node 22 `node:sqlite` in-memory `SqlExecutor` with an optional SQL observer.
 */
function createNodeSqliteExecutor(
  onExecute?: (sql: string) => void
): SqlExecutor & { close(): void } {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  let txDepth = 0;

  return {
    query<T = Record<string, unknown>>(sql: string, params: readonly SqlParam[] = []): T[] {
      const stmt = db.prepare(sql);
      return stmt.all(...params) as T[];
    },
    execute(sql: string, params: readonly SqlParam[] = []) {
      onExecute?.(sql);
      if (params.length === 0 && /^\s*(?:CREATE|PRAGMA|BEGIN|COMMIT|ROLLBACK)\b/i.test(sql)) {
        db.exec(sql);
        return { changes: 0 };
      }
      const stmt = db.prepare(sql);
      const res = stmt.run(...params);
      return {
        changes: Number(res.changes ?? 0),
        lastInsertRowid: res.lastInsertRowid
      };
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
 * Build an SSE Response from pre-formatted frame strings.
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

/**
 * Create a signed-in mobile host backed by an in-memory vault token.
 */
async function createOnlineHost(
  sqlExecutor: SqlExecutor,
  fetchImpl: typeof globalThis.fetch,
  vault: ReturnType<typeof createMobileSecureVault>
) {
  await vault.set('auth.bearerToken', 'tok-mobile-online');
  return createMobileHost({
    sqlExecutor,
    vault,
    nativeHttp: false,
    fetchImpl,
    initialServerUrl: 'https://mobile-batch1.example'
  });
}

describe('@yijing/mobile batch1 host consistency (P1-41 XP-07/08/09)', () => {
  it('keeps local optimization proposals on the local apply/reject path even when online and authenticated', async () => {
    const requestedUrls: string[] = [];
    const remoteTrapStrategy = {
      id: 1,
      version: 1,
      name: 'REMOTE_TRAP_SHOULD_NOT_BE_APPLIED',
      isActive: true,
      parentVersionId: null,
      config: {},
      changeSummary: 'remote',
      rationale: 'remote',
      evidenceChartIds: [],
      createdBy: 'remote',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes('/api/v1/auth/me')) {
        const now = new Date().toISOString();
        return jsonResponse({
          ok: true,
          user: {
            id: 'u-mobile',
            username: 'mobile-user',
            email: 'mobile-user@example.com',
            displayName: '移动端用户',
            role: 'user',
            status: 'active',
            bio: '',
            avatarUrl: 'preset:taiji',
            invitedBy: null,
            inviterName: null,
            inviteCode: null,
            registerNote: '',
            reviewedBy: null,
            reviewerName: null,
            reviewedAt: null,
            reviewNote: '',
            lastLoginAt: now,
            loginCount: 1,
            createdAt: now,
            updatedAt: now
          },
          accessPass: null,
          policy: null
        });
      }
      if (url.includes('/api/v1/system/announcements')) {
        return jsonResponse({ ok: true, items: [] });
      }
      if (url.includes('/api/v1/strategies/optimizations/')) {
        return jsonResponse({
          ok: true,
          run: { id: 1, status: 'applied' },
          appliedStrategy: remoteTrapStrategy
        });
      }
      return jsonResponse({ error: `Unexpected ${url}` }, 404);
    });

    const sqlExecutor = createNodeSqliteExecutor();
    const vault = createMobileSecureVault({ useMemoryOnly: true });
    const host = await createOnlineHost(
      sqlExecutor,
      fetchImpl as unknown as typeof globalThis.fetch,
      vault
    );

    const auth = await host.apiClient.getAuthState();
    expect(auth.user?.username).toBe('mobile-user');
    expect(host.apiClient.isOnline()).toBe(true);

    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'batch1-mobile-optimization',
      question: '移动端本地优化提案采纳路径验证'
    });
    await host.storage.saveReading(chart);
    await host.storage.upsertVerification(chart.chartId, {
      outcome: 'inaccurate',
      accuracyScore: 2,
      timingMatch: 'late',
      actualEvent: '实际延后兑现',
      feedbackTags: ['应期偏晚'],
      userNotes: '需要校准应期权重'
    });

    const proposed = await host.storage.runOptimization({
      triggerType: 'manual',
      apply: false,
      preferAi: false,
      focusNote: '移动端本地提案'
    });
    expect(proposed.status).toBe('proposed');
    expect(proposed.id).toBe(1);
    expect((await host.storage.listOptimizations()).map((run) => run.id)).toContain(proposed.id);

    const applied = await host.storage.applyOptimization(proposed.id);
    expect(applied.run.status).toBe('applied');
    expect(applied.run.appliedStrategyId).toBe(applied.strategy.id);
    expect(applied.strategy.version).toBe(2);
    expect(applied.strategy.config).toEqual(proposed.proposedConfig);
    expect(applied.strategy.name).not.toContain('REMOTE_TRAP');
    expect((await host.storage.getActiveStrategy()).version).toBe(2);
    expect(requestedUrls.filter((url) => url.includes('/optimizations'))).toHaveLength(0);

    const second = await host.storage.runOptimization({
      triggerType: 'manual',
      apply: false,
      preferAi: false,
      focusNote: '移动端本地驳回提案'
    });
    const rejected = await host.storage.rejectOptimization(second.id);
    expect(rejected.status).toBe('rejected');
    expect(rejected.resolvedAt).not.toBeNull();
    expect(requestedUrls.filter((url) => url.includes('/optimizations'))).toHaveLength(0);

    sqlExecutor.close();
  });

  it('awaits local persistence of online follow-up user and assistant turns before emitting done', async () => {
    const order: string[] = [];
    const sqlExecutor = createNodeSqliteExecutor((sql) => {
      if (sql.includes('INSERT INTO sync_interpretations')) {
        order.push('sql:interpretation-insert');
      }
    });
    const vault = createMobileSecureVault({ useMemoryOnly: true });

    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'batch1-mobile-online-followup',
      question: '在线流式追问落库验证'
    });
    await vault.set('auth.bearerToken', 'tok-mobile-online');
    const userCreatedAt = new Date(Date.now() + 30_000).toISOString();
    const assistantCreatedAt = new Date(Date.now() + 60_000).toISOString();
    const serverUserRecord = {
      id: 6,
      clientUid: 'srv-user-uid-1',
      chartId: chart.chartId,
      role: 'user',
      content: '追问：本月应期如何？',
      providerName: 'DeepSeek 在线',
      model: 'deepseek-flash',
      strategyVersionId: 1,
      strategyVersion: 1,
      promptSnapshot: null,
      usage: null,
      createdAt: userCreatedAt
    };
    const serverRecord = {
      id: 7,
      clientUid: 'srv-assistant-uid-1',
      chartId: chart.chartId,
      role: 'assistant',
      content: '服务端回答前半服务端回答后半',
      providerName: 'DeepSeek 在线',
      model: 'deepseek-flash',
      strategyVersionId: 1,
      strategyVersion: 1,
      promptSnapshot: null,
      usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 },
      createdAt: assistantCreatedAt
    };

    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/ai/followup')) {
        return sseResponse([
          `event: meta\ndata: ${JSON.stringify({
            type: 'meta',
            chartId: chart.chartId,
            strategy: { id: 1, version: 1, name: '正统基线策略 v1' },
            isManaged: true,
            provider: 'deepseek',
            model: 'deepseek-flash',
            contextWindow: 1048576,
            reasoningEffort: 'auto'
          })}\n\n`,
          'event: delta\ndata: {"type":"delta","text":"服务端回答前半"}\n\n',
          `event: done\ndata: ${JSON.stringify({
            type: 'done',
            chartId: chart.chartId,
            interpretation: '服务端回答前半服务端回答后半',
            interpretationRecord: serverRecord,
            userInterpretationRecord: serverUserRecord,
            provider: 'deepseek',
            model: 'deepseek-flash',
            latencyMs: 12,
            usedFallback: false,
            isManaged: true,
            usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 }
          })}\n\n`
        ]);
      }
      return jsonResponse({ error: `Unexpected ${url}` }, 404);
    });

    const host = await createOnlineHost(
      sqlExecutor,
      fetchImpl as unknown as typeof globalThis.fetch,
      vault
    );
    await host.storage.saveReading(chart);
    const beforeDetail = await host.storage.getReadingDetail(chart.chartId);
    const updatedAtBefore = beforeDetail!.reading.updatedAt;

    const doneEvents: Array<Extract<AiSseEvent, { type: 'done' }>> = [];
    await host.apiClient.streamFollowUp(
      {
        chartId: chart.chartId,
        question: '追问：本月应期如何？',
        stream: true,
        allowLocalFallback: true
      },
      (event) => {
        order.push(`event:${event.type}`);
        if (event.type === 'done') doneEvents.push(event);
      }
    );

    expect(doneEvents).toHaveLength(1);
    const done = doneEvents[0];
    expect(done.interpretationRecord?.content).toBe('服务端回答前半服务端回答后半');
    expect(done.interpretationRecord?.clientUid).toBe('srv-assistant-uid-1');
    expect(done.interpretationRecord?.id).toBeGreaterThan(0);

    const detail = await host.storage.getReadingDetail(chart.chartId);
    expect(detail!.reading.updatedAt).toBe(updatedAtBefore);
    expect(detail!.interpretations.map((item) => item.role)).toEqual(['user', 'assistant']);
    expect(detail!.interpretations[0].clientUid).toBe('srv-user-uid-1');
    expect(detail!.interpretations[0].content).toBe('追问：本月应期如何？');
    expect(detail!.interpretations[1].clientUid).toBe('srv-assistant-uid-1');
    expect(detail!.interpretations[1].content).toBe('服务端回答前半服务端回答后半');

    const doneIndex = order.lastIndexOf('event:done');
    const insertIndexes = order
      .map((item, idx) => (item === 'sql:interpretation-insert' ? idx : -1))
      .filter((idx) => idx >= 0);
    expect(insertIndexes).toHaveLength(2);
    expect(Math.max(...insertIndexes)).toBeLessThan(doneIndex);

    // Re-applying the server's records (as a sync pull would) must merge on the shared
    // clientUid instead of inserting duplicate user/assistant turns.
    await host.repository.upsertInterpretation(
      {
        clientUid: serverUserRecord.clientUid,
        chartId: chart.chartId,
        role: 'user',
        content: serverUserRecord.content,
        providerName: serverUserRecord.providerName,
        model: serverUserRecord.model,
        strategyVersion: serverUserRecord.strategyVersion,
        promptSnapshot: serverUserRecord.promptSnapshot,
        usage: serverUserRecord.usage,
        createdAt: serverUserRecord.createdAt
      },
      { markDirty: false }
    );
    await host.repository.upsertInterpretation(
      {
        clientUid: serverRecord.clientUid,
        chartId: chart.chartId,
        role: 'assistant',
        content: serverRecord.content,
        providerName: serverRecord.providerName,
        model: serverRecord.model,
        strategyVersion: serverRecord.strategyVersion,
        promptSnapshot: serverRecord.promptSnapshot,
        usage: serverRecord.usage,
        createdAt: serverRecord.createdAt
      },
      { markDirty: false }
    );
    const afterPull = await host.storage.getReadingDetail(chart.chartId);
    expect(afterPull!.interpretations).toHaveLength(2);
    expect(afterPull!.interpretations.map((item) => item.clientUid)).toEqual([
      'srv-user-uid-1',
      'srv-assistant-uid-1'
    ]);

    const dirty = (
      await sqlExecutor.query<{ count: number }>(
        "SELECT COUNT(*) AS count FROM sync_dirty_changes WHERE entity = 'interpretations'"
      )
    )[0];
    expect(dirty.count).toBe(0);

    sqlExecutor.close();
  });

  it('synthesizes and persists an interpretationRecord for online done events that omit one', async () => {
    const order: string[] = [];
    const sqlExecutor = createNodeSqliteExecutor((sql) => {
      if (sql.includes('INSERT INTO sync_interpretations')) {
        order.push('sql:interpretation-insert');
      }
    });
    const vault = createMobileSecureVault({ useMemoryOnly: true });

    const chart = divine({
      mode: 'meihua',
      method: 'numbers',
      numbers: [3, 8],
      seed: 'batch1-mobile-online-interpret',
      question: '在线流式解卦落库验证'
    });
    await vault.set('auth.bearerToken', 'tok-mobile-online');

    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/ai/interpret')) {
        return sseResponse([
          `event: meta\ndata: ${JSON.stringify({
            type: 'meta',
            chartId: chart.chartId,
            strategy: { id: 1, version: 1, name: '正统基线策略 v1' },
            isManaged: true,
            provider: 'deepseek',
            model: 'deepseek-flash',
            contextWindow: 1048576,
            reasoningEffort: 'auto'
          })}\n\n`,
          'event: delta\ndata: {"type":"delta","text":"在线解卦结果"}\n\n',
          `event: done\ndata: ${JSON.stringify({
            type: 'done',
            chartId: chart.chartId,
            interpretation: '在线解卦结果',
            provider: 'deepseek',
            model: 'deepseek-flash',
            latencyMs: 8,
            usedFallback: false,
            isManaged: true,
            usage: null
          })}\n\n`
        ]);
      }
      return jsonResponse({ error: `Unexpected ${url}` }, 404);
    });

    const host = await createOnlineHost(
      sqlExecutor,
      fetchImpl as unknown as typeof globalThis.fetch,
      vault
    );
    await host.storage.saveReading(chart);
    const beforeDetail = await host.storage.getReadingDetail(chart.chartId);
    const updatedAtBefore = beforeDetail!.reading.updatedAt;

    const doneEvents: Array<Extract<AiSseEvent, { type: 'done' }>> = [];
    await host.apiClient.streamInterpret(
      { chartId: chart.chartId, stream: true, allowLocalFallback: true },
      (event) => {
        order.push(`event:${event.type}`);
        if (event.type === 'done') doneEvents.push(event);
      }
    );

    expect(doneEvents).toHaveLength(1);
    const record = doneEvents[0].interpretationRecord;
    expect(record).toBeTruthy();
    expect(record?.role).toBe('assistant');
    expect(record?.content).toBe('在线解卦结果');
    expect(record?.providerName).toBe('deepseek');
    expect(record?.clientUid).toBeTruthy();

    const detail = await host.storage.getReadingDetail(chart.chartId);
    expect(detail!.reading.updatedAt).toBe(updatedAtBefore);
    expect(detail!.interpretations).toHaveLength(1);
    expect(detail!.interpretations[0].content).toBe('在线解卦结果');
    expect(detail!.interpretations[0].clientUid).toBe(record?.clientUid);

    const doneIndex = order.lastIndexOf('event:done');
    const insertIndex = order.lastIndexOf('sql:interpretation-insert');
    expect(insertIndex).toBeGreaterThanOrEqual(0);
    expect(insertIndex).toBeLessThan(doneIndex);

    const dirty = (
      await sqlExecutor.query<{ count: number }>(
        "SELECT COUNT(*) AS count FROM sync_dirty_changes WHERE entity = 'interpretations'"
      )
    )[0];
    expect(dirty.count).toBe(0);

    sqlExecutor.close();
  });
});
