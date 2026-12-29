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

interface MockTauriBackend {
  db: DatabaseSync;
  vault: Map<string, string>;
  bridge: ReturnType<typeof createTauriBridge>;
}

function createMockTauriBackend(options: {
  httpHandler?: (req: RustHttpRequest) => Promise<RustHttpResponse> | RustHttpResponse;
  streamHandler?: (
    req: RustStreamRequest,
    emit: (chunk: RustStreamChunk) => void,
    onAbort: (cb: () => void) => void
  ) => void;
} = {}): MockTauriBackend {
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
        if (!options.httpHandler) throw new Error(`未配置 mock httpHandler: ${(args.req as RustHttpRequest)?.url}`);
        return (await options.httpHandler(args.req as RustHttpRequest)) as T;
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

function legacyVaultKeyOf(name: string): string {
  const bytes = new TextEncoder().encode(name.trim());
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) hex += bytes[i]!.toString(16).padStart(2, '0');
  return `ai:key:${hex.slice(0, 96)}`;
}

const SECRET_A = 'sk-web-audit-prod-111111';
const SECRET_B = 'sk-web-audit-test-222222';
const NAME_A = '公司主力 DeepSeek 官方推理模型渠道（生产环境）';
const NAME_B = '公司主力 DeepSeek 官方推理模型渠道（测试环境）';

describe('desktop host batch0 fixes (P1-40 / P1-17 / P1-29 / P1-12 / P0-01)', () => {
  it('P1-40 uses full Sha-256 vault keys, deletes independently, and reports hasApiKey only when vault has the key', async () => {
    expect(legacyVaultKeyOf(NAME_A)).toBe(legacyVaultKeyOf(NAME_B));
    const mock = createMockTauriBackend();
    const host = createDesktopHost({ bridge: mock.bridge });

    await host.storage.upsertAiConfig({
      name: NAME_A,
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: SECRET_A,
      model: 'deepseek-chat',
      isActive: false
    });
    const savedB = await host.storage.upsertAiConfig({
      name: NAME_B,
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: SECRET_B,
      model: 'deepseek-chat',
      isActive: false
    });

    const aiKeys = [...mock.vault.keys()].filter((k) => k.startsWith('ai:key:'));
    expect(aiKeys).toHaveLength(2);
    expect(new Set(aiKeys).size).toBe(2);
    expect(aiKeys.every((k) => k.length === 7 + 64)).toBe(true);
    expect(aiKeys).not.toContain(legacyVaultKeyOf(NAME_A));

    let listed = await host.storage.listAiConfigs();
    expect(listed.find((c) => c.name === NAME_A)?.hasApiKey).toBe(true);
    expect(listed.find((c) => c.name === NAME_B)?.hasApiKey).toBe(true);

    await host.storage.deleteAiConfig(savedB.id);
    listed = await host.storage.listAiConfigs();
    expect(listed.find((c) => c.name === NAME_A)?.hasApiKey).toBe(true);
    expect([...mock.vault.values()]).toContain(SECRET_A);
    expect([...mock.vault.values()]).not.toContain(SECRET_B);

    // 共享槽/外部删除后，即使 SQLite has_api_key 仍为 1，也不得假阳性
    const keyA = [...mock.vault.entries()].find(([, v]) => v === SECRET_A)![0];
    mock.vault.delete(keyA);
    listed = await host.storage.listAiConfigs();
    expect(listed.find((c) => c.name === NAME_A)?.hasApiKey).toBe(false);
    const dbRow = mock.db
      .prepare('SELECT has_api_key FROM sync_ai_configs WHERE name = ?')
      .get(NAME_A) as { has_api_key: number };
    expect(dbRow.has_api_key).toBe(1);
  });

  it('P1-40 migrates legacy truncated vault keys on startup and removes the shared slot', async () => {
    const mock = createMockTauriBackend();
    const host1 = createDesktopHost({ bridge: mock.bridge });
    await host1.storage.upsertAiConfig({
      name: NAME_A,
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: SECRET_A,
      model: 'deepseek-chat',
      isActive: false
    });
    await host1.storage.upsertAiConfig({
      name: NAME_B,
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: SECRET_B,
      model: 'deepseek-chat',
      isActive: false
    });

    for (const key of [...mock.vault.keys()]) {
      if (key.startsWith('ai:key:')) mock.vault.delete(key);
    }
    const legacyKey = legacyVaultKeyOf(NAME_A);
    const migratedSecret = 'sk-legacy-migrated-333333';
    mock.vault.set(legacyKey, migratedSecret);
    mock.db
      .prepare('UPDATE sync_ai_configs SET updated_at = ? WHERE name = ?')
      .run('2026-01-01T00:00:00.000Z', NAME_A);
    mock.db
      .prepare('UPDATE sync_ai_configs SET updated_at = ? WHERE name = ?')
      .run('2026-06-01T00:00:00.000Z', NAME_B);

    const host2 = createDesktopHost({ bridge: mock.bridge });
    const listed = await host2.storage.listAiConfigs();
    expect(mock.vault.has(legacyKey)).toBe(false);
    expect(listed.find((c) => c.name === NAME_B)?.hasApiKey).toBe(true);
    expect(listed.find((c) => c.name === NAME_A)?.hasApiKey).toBe(false);
    expect([...mock.vault.values()]).toContain(migratedSecret);
  });

  it('P1-17 resets cursor on server switch and clears cloudWatermarks only when the cloud target changes', async () => {
    const mock = createMockTauriBackend();
    const host = createDesktopHost({
      bridge: mock.bridge,
      initialServerUrl: 'https://server-a.example.com'
    });
    await host.syncBridge.getStatus();
    mock.db
      .prepare('UPDATE sync_state SET cursor = ?, cloud_watermarks_json = ? WHERE owner_id = ?')
      .run(42, JSON.stringify({ deviceA: 15 }), 'local');

    await host.syncBridge.setServerUrl('https://server-b.example.com');
    expect((await host.syncBridge.getStatus()).cursor).toBe(0);

    const targetA = {
      provider: 'webdav' as const,
      endpointUrl: 'https://dav-a.example.com',
      basePath: '/yijing-sync',
      username: 'taoist',
      password: 'pass-a'
    };
    const targetB = { ...targetA, endpointUrl: 'https://dav-b.example.com' };
    await host.syncBridge.saveCloudTarget(targetA, 'e2ee-pass');
    mock.db
      .prepare('UPDATE sync_state SET cloud_watermarks_json = ? WHERE owner_id = ?')
      .run(JSON.stringify({ deviceA: 15 }), 'local');

    await host.syncBridge.saveCloudTarget({ ...targetA }, 'e2ee-pass');
    let row = mock.db
      .prepare('SELECT cloud_watermarks_json FROM sync_state WHERE owner_id = ?')
      .get('local') as { cloud_watermarks_json: string };
    expect(JSON.parse(row.cloud_watermarks_json)).toEqual({ deviceA: 15 });

    await host.syncBridge.saveCloudTarget(targetB, 'e2ee-pass');
    row = mock.db
      .prepare('SELECT cloud_watermarks_json FROM sync_state WHERE owner_id = ?')
      .get('local') as { cloud_watermarks_json: string };
    expect(JSON.parse(row.cloud_watermarks_json)).toEqual({});
  });

  it('P1-29 filters relatedCases to the same divination school before slicing', async () => {
    let capturedBody = '';
    const mock = createMockTauriBackend({
      streamHandler(req, emit) {
        capturedBody = req.body ?? '';
        queueMicrotask(() => {
          emit({
            type: 'meta',
            streamId: req.streamId!,
            status: 200,
            ok: true,
            headers: { 'content-type': 'text/event-stream' }
          });
          emit({
            type: 'data',
            streamId: req.streamId!,
            chunk: 'data: {"choices":[{"delta":{"content":"模型回答"}}]}\n\n'
          });
          emit({ type: 'done', streamId: req.streamId! });
        });
      }
    });
    const host = createDesktopHost({ bridge: mock.bridge });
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
      seed: 'related-liuyao-case',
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
      seed: 'related-main-chart',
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

  it('P0-01 skips server AI without credentials, falls back locally when allowed, and errors clearly when fallback is forbidden', async () => {
    const serverCalls: string[] = [];
    const mock = createMockTauriBackend({
      httpHandler(req) {
        serverCalls.push(req.url);
        return makeJsonResponse(500, { error: 'must not call server' });
      },
      streamHandler(req) {
        serverCalls.push(req.url);
      }
    });
    const host = createDesktopHost({
      bridge: mock.bridge,
      initialServerUrl: 'https://server.example.com'
    });
    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'p0-unauth-local',
      question: '未登录本地回退'
    });
    await host.storage.saveReading(chart);

    const events: AiSseEvent[] = [];
    await host.apiClient.streamInterpret(
      { chartId: chart.chartId, stream: true, allowLocalFallback: true },
      (ev) => events.push(ev)
    );
    expect(serverCalls.filter((url) => url.includes('/api/v1/ai/'))).toEqual([]);
    expect(events.some((e) => e.type === 'delta')).toBe(true);
    const done = events.find((e) => e.type === 'done');
    expect(done?.type === 'done' && done.usedFallback).toBe(true);

    await expect(
      host.apiClient.streamInterpret(
        { chartId: chart.chartId, stream: true, allowLocalFallback: false },
        () => {}
      )
    ).rejects.toThrow(/登录|访问码/);
    expect(serverCalls).toEqual([]);
  });

  it('P0-01/P1-12 falls back locally on 401 ACCESS_REQUIRED when allowed and sanitizes non-JSON HTTP errors', async () => {
    const leakedSecret = 'sk-desktop-401-leak-555555';
    let mode: 'auth' | 'bad-gateway' = 'auth';
    const streamCalls: string[] = [];
    const mock = createMockTauriBackend({
      streamHandler(req, emit) {
        streamCalls.push(req.url);
        queueMicrotask(() => {
          if (mode === 'auth') {
            emit({
              type: 'meta',
              streamId: req.streamId!,
              status: 401,
              ok: false,
              headers: { 'content-type': 'application/json' }
            });
            emit({
              type: 'data',
              streamId: req.streamId!,
              chunk: JSON.stringify({
                error: `请先登录账号 key=${leakedSecret}`,
                code: 'ACCESS_REQUIRED'
              })
            });
            emit({ type: 'done', streamId: req.streamId! });
            return;
          }
          emit({
            type: 'meta',
            streamId: req.streamId!,
            status: 502,
            ok: false,
            headers: { 'content-type': 'text/plain' }
          });
          emit({
            type: 'data',
            streamId: req.streamId!,
            chunk: `Bad Gateway: https://api.example.com/v1?key=${leakedSecret}`
          });
          emit({ type: 'done', streamId: req.streamId! });
        });
      }
    });
    const host = createDesktopHost({
      bridge: mock.bridge,
      initialServerUrl: 'https://server.example.com'
    });
    await mock.bridge.vaultSet('auth:bearer_token', 'tok-expired');
    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'p0-auth-fallback',
      question: '登录后 401 回退'
    });
    await host.storage.saveReading(chart);

    const events: AiSseEvent[] = [];
    await host.apiClient.streamInterpret(
      { chartId: chart.chartId, stream: true, allowLocalFallback: true },
      (ev) => events.push(ev)
    );
    expect(streamCalls).toHaveLength(1);
    expect(events.some((e) => e.type === 'delta')).toBe(true);
    const done = events.find((e) => e.type === 'done');
    expect(done?.type === 'done' && done.usedFallback).toBe(true);

    let authError: Error | null = null;
    try {
      await host.apiClient.streamInterpret(
        { chartId: chart.chartId, stream: true, allowLocalFallback: false },
        () => {}
      );
    } catch (err) {
      authError = err as Error;
    }
    expect(authError?.message).toContain('请先登录账号');
    expect(authError?.message).not.toContain(leakedSecret);
    expect((authError as Error & { status?: number })?.status).toBe(401);

    mode = 'bad-gateway';
    let gatewayError: Error | null = null;
    try {
      await host.apiClient.streamInterpret(
        { chartId: chart.chartId, stream: true, allowLocalFallback: false },
        () => {}
      );
    } catch (err) {
      gatewayError = err as Error;
    }
    expect(gatewayError?.message).toContain('HTTP 502');
    expect(gatewayError?.message).toContain('Bad Gateway');
    expect(gatewayError?.message).not.toContain(leakedSecret);
    expect((gatewayError as Error & { status?: number })?.status).toBe(502);
  });

  it('P1-12 keeps API keys out of direct stream errors/events while preserving context and AbortError semantics', async () => {
    const leakedKey = 'sk-desktop-stream-leak-777777';
    let holdOpen = false;
    const mock = createMockTauriBackend({
      streamHandler(req, emit, onAbort) {
        if (holdOpen) {
          onAbort(() => emit({ type: 'aborted', streamId: req.streamId! }));
          queueMicrotask(() => {
            emit({
              type: 'meta',
              streamId: req.streamId!,
              status: 200,
              ok: true,
              headers: { 'content-type': 'text/event-stream' }
            });
          });
          return;
        }
        queueMicrotask(() => {
          emit({
            type: 'meta',
            streamId: req.streamId!,
            status: 200,
            ok: true,
            headers: { 'content-type': 'text/event-stream' }
          });
          emit({
            type: 'error',
            streamId: req.streamId!,
            error: `流式连接失败: error sending request for url (https://api.example.com/models?alt=sse&key=${leakedKey})`
          });
        });
      }
    });
    const host = createDesktopHost({ bridge: mock.bridge });
    await host.storage.upsertAiConfig({
      name: '直连密钥通道',
      provider: 'deepseek',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-real-config-888888',
      model: 'deepseek-chat',
      isActive: true
    });
    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'p1-12-stream-error',
      question: '错误脱敏'
    });
    await host.storage.saveReading(chart);

    const events: AiSseEvent[] = [];
    let streamError: Error | null = null;
    try {
      await host.apiClient.streamInterpret(
        { chartId: chart.chartId, stream: true, allowLocalFallback: false },
        (ev) => events.push(ev)
      );
    } catch (err) {
      streamError = err as Error;
    }
    expect(streamError).toBeInstanceOf(Error);
    expect(streamError?.message).toContain('流式连接失败');
    expect(streamError?.message).not.toContain(leakedKey);
    expect(JSON.stringify(events)).not.toContain(leakedKey);

    holdOpen = true;
    const controller = new AbortController();
    const aborted = host.apiClient.streamFollowUp(
      { chartId: chart.chartId, question: '中止追问', stream: true, allowLocalFallback: false },
      (ev) => {
        if (ev.type === 'delta') controller.abort();
      },
      controller.signal
    );
    queueMicrotask(() => controller.abort());
    await expect(aborted).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('COND-1 rethrows 403 CUSTOM_AI_DISABLED without local fallback and only falls back AI probes on 401', async () => {
    let probeMode: '403' | '401' = '403';
    const calledPaths: string[] = [];
    const mock = createMockTauriBackend({
      httpHandler(req) {
        const path = new URL(req.url).pathname;
        calledPaths.push(path);
        if (path === '/api/v1/ai/test' || path === '/api/v1/ai/models') {
          return probeMode === '403'
            ? makeJsonResponse(403, {
                error: '管理员已禁用自定义 AI',
                code: 'CUSTOM_AI_DISABLED'
              })
            : makeJsonResponse(401, {
                error: '请先登录账号',
                code: 'ACCESS_REQUIRED'
              });
        }
        return makeJsonResponse(404, { error: `Unhandled ${path}` });
      },
      streamHandler(req, emit) {
        calledPaths.push(new URL(req.url).pathname);
        queueMicrotask(() => {
          emit({
            type: 'meta',
            streamId: req.streamId!,
            status: 403,
            ok: false,
            headers: { 'content-type': 'application/json' }
          });
          emit({
            type: 'data',
            streamId: req.streamId!,
            chunk: JSON.stringify({
              error: '管理员已禁用自定义 AI',
              code: 'CUSTOM_AI_DISABLED'
            })
          });
          emit({ type: 'done', streamId: req.streamId! });
        });
      }
    });
    const host = createDesktopHost({
      bridge: mock.bridge,
      initialServerUrl: 'https://server.example.com'
    });
    await mock.bridge.vaultSet('auth:bearer_token', 'tok-policy-check');
    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'cond1-policy-403',
      question: '策略拒绝不回退'
    });
    await host.storage.saveReading(chart);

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
});
