// @vitest-environment node
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { divine } from '@yijing/core';
import { computeRecordContentHash } from '@yijing/sync';
import type { AiSseEvent, SyncPreflightRequest, SyncPushPullRequest } from '@yijing/contracts';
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
  windowCalls: string[];
  abortedStreams: string[];
  lastStreamReq: RustStreamRequest | null;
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
  const windowCalls: string[] = [];
  const abortedStreams: string[] = [];
  const abortCallbacks = new Map<string, () => void>();
  let maximized = false;
  let streamSeq = 1;

  const backend: MockTauriBackend = {
    db,
    vault,
    windowCalls,
    abortedStreams,
    lastStreamReq: null,
    bridge: null as unknown as ReturnType<typeof createTauriBridge>
  };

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

  backend.bridge = createTauriBridge({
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
      if (cmd === 'vault_get') {
        return (vault.get(String(args.key)) ?? null) as T;
      }
      if (cmd === 'vault_set') {
        vault.set(String(args.key), String(args.value));
        return undefined as T;
      }
      if (cmd === 'vault_delete') {
        return vault.delete(String(args.key)) as T;
      }
      if (cmd === 'http_request') {
        if (!options.httpHandler) {
          throw new Error(`未配置 mock httpHandler: ${(args.req as RustHttpRequest)?.url}`);
        }
        return (await options.httpHandler(args.req as RustHttpRequest)) as T;
      }
      if (cmd === 'http_stream_start') {
        const req = args.req as RustStreamRequest;
        const ch = args.onEvent as { onmessage: (chunk: RustStreamChunk) => void };
        const streamId = req.streamId || `mock-stream-${streamSeq++}`;
        backend.lastStreamReq = req;
        if (!options.streamHandler) {
          throw new Error(`未配置 mock streamHandler: ${req.url}`);
        }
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
        abortedStreams.push(streamId);
        const cb = abortCallbacks.get(streamId);
        abortCallbacks.delete(streamId);
        cb?.();
        return Boolean(cb) as T;
      }
      if (cmd === 'desktop_window_minimize') {
        windowCalls.push('minimize');
        return undefined as T;
      }
      if (cmd === 'desktop_window_toggle_maximize') {
        maximized = !maximized;
        windowCalls.push(`toggleMaximize:${maximized}`);
        return maximized as T;
      }
      if (cmd === 'desktop_window_close') {
        windowCalls.push('close');
        return undefined as T;
      }
      if (cmd === 'desktop_window_state') {
        windowCalls.push('state');
        return { maximized, alwaysOnTop: false } as T;
      }
      throw new Error(`Unhandled mock Tauri command: ${cmd}`);
    }
  });

  return backend;
}

function makeJsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): RustHttpResponse {
  const text = JSON.stringify(body);
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { 'content-type': 'application/json', ...headers },
    body: text,
    bodyBase64: Buffer.from(text, 'utf8').toString('base64')
  };
}

function collectFilesRecursive(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'target' || entry === 'node_modules' || entry === 'dist') continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) collectFilesRecursive(full, out);
    else out.push(full);
  }
  return out;
}

describe('@yijing/desktop Tauri 2 host & zero-sidecar suite', () => {
  it('persists readings, verifications, strategies, optimizer runs, and isolates API keys in OS Keyring vault', async () => {
    const mock = createMockTauriBackend();
    const host = createDesktopHost({ bridge: mock.bridge });

    expect(host.platform).toBe('desktop');

    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'desktop-sqlite-seed-1',
      question: '桌面端本地 SQLite WAL 排盘验证'
    });

    const saved = await host.storage.saveReading(chart);
    expect(saved.chartId).toBe(chart.chartId);

    const listed = await host.storage.listReadings({ mode: 'liuyao', search: 'SQLite' });
    expect(listed.total).toBe(1);
    expect(listed.items[0]!.chartId).toBe(chart.chartId);

    const ver = await host.storage.upsertVerification(chart.chartId, {
      outcome: 'accurate',
      accuracyScore: 5,
      timingMatch: 'late',
      actualEvent: '三日后圆满达成',
      feedbackTags: ['应期偏晚'],
      userNotes: '桌面端验卦'
    });
    expect(ver.outcome).toBe('accurate');

    const analytics = await host.storage.getAnalytics();
    expect(analytics.verifiedCount).toBe(1);
    expect(analytics.accuracyRate).toBe(1);

    const v2 = await host.storage.saveStrategy({
      name: '桌面定制策略 v2',
      patch: { liuyaoWeights: { monthWeight: 1.3 } },
      recordProposal: false
    });
    expect(v2.version).toBe(2);
    expect(v2.config.liuyaoWeights.monthWeight).toBe(1.3);

    const rolledBack = await host.storage.activateStrategy(1);
    expect(rolledBack.version).toBe(1);

    const optRun = await host.storage.runOptimization({
      triggerType: 'manual',
      apply: false,
      preferAi: false,
      focusNote: '关注应期校准'
    });
    expect(optRun.sampleCount).toBe(1);
    expect((await host.storage.listOptimizations()).length).toBe(1);

    // Save AI config -> API key MUST go into OS Keyring vault and NEVER plaintext in SQLite!
    const aiSecret = 'sk-desktop-os-keyring-only-987654';
    const savedAi = await host.storage.upsertAiConfig({
      name: '主力 DeepSeek',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: aiSecret,
      model: 'deepseek-flash',
      isActive: true
    });
    expect(savedAi.hasApiKey).toBe(true);
    expect(savedAi.apiKey).not.toContain(aiSecret);
    expect(savedAi.apiKey).toContain('****');

    const rawSqliteRows = mock.db
      .prepare('SELECT name, api_key, has_api_key FROM sync_ai_configs WHERE name = ?')
      .all('主力 DeepSeek') as Array<{ name: string; api_key: string | null; has_api_key: number }>;
    expect(rawSqliteRows[0]?.api_key).toBeNull();
    expect(rawSqliteRows[0]?.has_api_key).toBe(1);
    expect([...mock.vault.values()]).toContain(aiSecret);

    // Soft delete reading
    await host.storage.deleteReading(chart.chartId);
    expect((await host.storage.listReadings()).total).toBe(0);
  });

  it('round-trips encrypted .yijing v2 archives cleanly', async () => {
    const srcMock = createMockTauriBackend();
    const srcHost = createDesktopHost({ bridge: srcMock.bridge, deviceId: 'dev-desktop-src' });

    const chart = divine({
      mode: 'zhouyi',
      method: 'dayan',
      seed: 'desktop-archive-seed',
      question: '便携加密归档往返验证'
    });
    await srcHost.storage.saveReading(chart);
    await srcHost.storage.upsertVerification(chart.chartId, {
      outcome: 'partial',
      accuracyScore: 4,
      timingMatch: 'exact',
      actualEvent: '基本符合预期',
      feedbackTags: [],
      userNotes: '归档样本'
    });
    await srcHost.storage.upsertAiConfig({
      name: '归档携带密钥通道',
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-archive-secret-554433',
      model: 'gpt-5',
      isActive: false
    });

    const encrypted = await srcHost.syncBridge.exportArchive({
      scope: 'full',
      includeAiKeys: true,
      passphrase: 'archive-strong-passphrase'
    });
    expect(encrypted.format).toBe('yijing-archive-encrypted');
    expect(encrypted.encrypted).toBe(true);
    expect(JSON.stringify(encrypted)).not.toContain('sk-archive-secret-554433');
    // Source SQLite column must never store plaintext API key even during export
    const srcSqliteAi = srcMock.db
      .prepare('SELECT api_key FROM sync_ai_configs WHERE name = ?')
      .get('归档携带密钥通道') as { api_key: string | null };
    expect(srcSqliteAi.api_key).toBeNull();

    const dstMock = createMockTauriBackend();
    const dstHost = createDesktopHost({ bridge: dstMock.bridge, deviceId: 'dev-desktop-dst' });
    const summary = await dstHost.syncBridge.importArchive(encrypted, 'archive-strong-passphrase');
    expect(summary.readings).toBe(1);
    expect(summary.verifications).toBe(1);
    expect(summary.aiConfigs).toBeGreaterThanOrEqual(1);

    const restoredDetail = await dstHost.storage.getReadingDetail(chart.chartId);
    expect(restoredDetail?.reading.question).toBe('便携加密归档往返验证');
    expect([...dstMock.vault.values()]).toContain('sk-archive-secret-554433');
    // SQLite column must remain scrubbed after importing into vault
    const dstSqliteAi = dstMock.db
      .prepare('SELECT api_key FROM sync_ai_configs WHERE name = ?')
      .get('归档携带密钥通道') as { api_key: string | null };
    expect(dstSqliteAi.api_key).toBeNull();
  });

  it('preserves existing vault API key when upsertAiConfig receives masked **** placeholder', async () => {
    const mock = createMockTauriBackend();
    const host = createDesktopHost({ bridge: mock.bridge, deviceId: 'dev-desktop-mask' });
    const created = await host.storage.upsertAiConfig({
      name: '掩码保护渠道',
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-real-desktop-secret-9988',
      model: 'gpt-5',
      isActive: true
    });
    expect(created.hasApiKey).toBe(true);
    expect(created.apiKey).toContain('****');

    await host.storage.upsertAiConfig({
      id: created.id,
      name: '掩码保护渠道',
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: created.apiKey,
      model: 'gpt-5-mini',
      isActive: true
    });
    expect([...mock.vault.values()]).toContain('sk-real-desktop-secret-9988');
    expect([...mock.vault.values()].some((v) => v.includes('****'))).toBe(false);

    // Renaming tombstones the old config name and removes the old vault key
    await host.storage.upsertAiConfig({
      id: created.id,
      name: '掩码保护渠道-重命名',
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: created.apiKey,
      model: 'gpt-5-mini',
      isActive: true
    });
    const activeNames = (await host.storage.listAiConfigs()).map((c) => c.name);
    expect(activeNames).toContain('掩码保护渠道-重命名');
    expect(activeNames).not.toContain('掩码保护渠道');
    expect([...mock.vault.values()]).toContain('sk-real-desktop-secret-9988');
  });

  it('syncs via self-hosted Server Sync v3 with dynamic server binding and vault-stored Bearer token', async () => {
    const remoteChart = divine({
      mode: 'meihua',
      method: 'numbers',
      numbers: [3, 8, 2],
      question: '远端服务端下发梅花卦'
    });
    const receivedPaths: string[] = [];
    let pushedBody: SyncPushPullRequest | null = null;
    let preflightBody: SyncPreflightRequest | null = null;

    const mock = createMockTauriBackend({
      httpHandler(req) {
        const url = new URL(req.url);
        receivedPaths.push(`${req.method ?? 'GET'} ${url.pathname}`);
        if (url.pathname === '/api/v1/auth/login') {
          return makeJsonResponse(200, {
            ok: true,
            token: 'tok-desktop-sync-v3',
            user: {
              id: 'u-1',
              username: 'alice',
              displayName: 'Alice',
              email: 'alice@example.com',
              role: 'user',
              status: 'active',
              avatarUrl: null,
              bio: '',
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z'
            }
          });
        }
        if (url.pathname === '/api/v1/auth/me') {
          expect(req.headers?.authorization ?? req.headers?.Authorization).toBe('Bearer tok-desktop-sync-v3');
          return makeJsonResponse(200, {
            ok: true,
            user: {
              id: 'u-1',
              username: 'alice',
              displayName: 'Alice',
              email: 'alice@example.com',
              role: 'user',
              status: 'active',
              avatarUrl: null,
              bio: '',
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z'
            },
            accessPass: null,
            policy: null
          });
        }
        if (url.pathname === '/api/v1/system/announcements') {
          return makeJsonResponse(200, { ok: true, items: [] });
        }
        if (url.pathname === '/api/v1/sync/preflight') {
          expect(req.headers?.authorization ?? req.headers?.Authorization).toBe('Bearer tok-desktop-sync-v3');
          preflightBody = JSON.parse(req.body || '{}') as SyncPreflightRequest;
          return makeJsonResponse(200, {
            ok: true,
            protocolVersion: 3,
            serverCursor: 10,
            serverTime: '2026-06-01T00:00:00.000Z',
            toPushCount: 1,
            toPullCount: 1,
            conflicts: [],
            cloudKeys: []
          });
        }
        if (url.pathname === '/api/v1/sync/push-pull') {
          pushedBody = JSON.parse(req.body || '{}') as SyncPushPullRequest;
          return makeJsonResponse(200, {
            ok: true,
            protocolVersion: 3,
            nextCursor: 11,
            serverTime: '2026-06-01T00:01:00.000Z',
            report: {
              pushed: pushedBody.changes.readings.length,
              pulled: 1,
              merged: pushedBody.changes.readings.length + 1,
              conflictCount: 0,
              unchangedCount: 0,
              idempotent: false,
              byEntity: {
                readings: { accepted: pushedBody.changes.readings.length, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 1 },
                verifications: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
                interpretations: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
                strategies: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
                aiConfigs: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 }
              }
            },
            changes: {
              readings: [
                {
                  chartId: remoteChart.chartId,
                  createdAt: remoteChart.createdAt,
                  updatedAt: remoteChart.createdAt,
                  deletedAt: null,
                  syncSeq: 11,
                  mode: 'meihua',
                  method: 'numbers',
                  question: remoteChart.question,
                  categoryId: 'general',
                  categoryName: remoteChart.category.name,
                  benName: remoteChart.hexagrams.ben.fullName,
                  bianName: remoteChart.hexagrams.bian?.fullName ?? '',
                  ruleSummary: remoteChart.meihua!.diagnosis.summary,
                  strategyVersion: 1,
                  chart: remoteChart as unknown as Record<string, unknown>
                }
              ],
              verifications: [],
              interpretations: [],
              strategies: [],
              aiConfigs: []
            },
            tombstones: [],
            strategyDeployment: null
          });
        }
        return makeJsonResponse(404, { error: `Unknown path ${url.pathname}` });
      }
    });

    const host = createDesktopHost({ bridge: mock.bridge });
    const localChart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'sync-local-seed',
      question: '本地待上传六爻卦'
    });
    await host.storage.saveReading(localChart);

    // Dynamic server binding
    const bound = await host.syncBridge.setServerUrl('https://sync.yijing.example/');
    expect(bound.mode).toBe('server');
    expect(bound.serverUrl).toBe('https://sync.yijing.example');
    expect(host.apiClient.isOnline()).toBe(true);

    const auth = await host.apiClient.login({ account: 'alice', password: 'password1234' });
    expect(auth.user?.username).toBe('alice');
    expect(mock.vault.get('auth:bearer_token')).toBe('tok-desktop-sync-v3');

    const savedAi = await host.storage.upsertAiConfig({
      name: 'Preflight 校验通道',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-preflight-hash-secret-777',
      model: 'deepseek-flash',
      isActive: false
    });

    const pf = await host.syncBridge.preflightServerSync();
    expect(pf.protocolVersion).toBe(3);
    expect(pf.toPullCount).toBe(1);

    // Preflight MUST hydrate vault API key into contentHash calculation AND scrub SQLite afterward!
    const preflightAiKey = preflightBody!.localKeys.find(
      (k) => k.entity === 'aiConfigs' && k.key === 'Preflight 校验通道'
    );
    expect(preflightAiKey).toBeDefined();
    const expectedHashWithKey = await computeRecordContentHash('aiConfigs', {
      name: 'Preflight 校验通道',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-preflight-hash-secret-777',
      hasApiKey: true,
      model: 'deepseek-flash',
      contextWindow: savedAi.contextWindow,
      reasoningEffort: savedAi.reasoningEffort,
      isActive: false,
      createdAt: savedAi.createdAt,
      updatedAt: savedAi.updatedAt,
      deletedAt: null
    });
    expect(preflightAiKey!.contentHash).toBe(expectedHashWithKey);
    const scrubbedAfterPreflight = mock.db
      .prepare('SELECT api_key FROM sync_ai_configs WHERE name = ?')
      .get('Preflight 校验通道') as { api_key: string | null };
    expect(scrubbedAfterPreflight.api_key).toBeNull();

    const syncRes = await host.syncBridge.runServerSync();
    expect(syncRes.nextCursor).toBe(11);
    expect(pushedBody!.changes.readings.some((r) => r.chartId === localChart.chartId)).toBe(true);

    // Remote chart merged into local SQLite
    const pulled = await host.storage.getReadingDetail(remoteChart.chartId);
    expect(pulled?.reading.question).toBe('远端服务端下发梅花卦');
    expect(receivedPaths).toContain('POST /api/v1/sync/preflight');
    expect(receivedPaths).toContain('POST /api/v1/sync/push-pull');

    // Unbind server -> clears auth vault tokens, clears server targetConfig, returns offline
    const offline = await host.syncBridge.setServerUrl(null);
    expect(offline.mode).toBe('offline');
    expect(host.apiClient.isOnline()).toBe(false);
    expect(mock.vault.has('auth:bearer_token')).toBe(false);
    const stateRow = mock.db.prepare('SELECT target_config_json FROM sync_state').get() as {
      target_config_json: string | null;
    };
    expect(stateRow.target_config_json).toBeNull();
  });

  it('authenticates guest access codes via X-Access-Pass header, SSE vault header, and /access-code/logout', async () => {
    const requests: Array<{ method: string; path: string; auth?: string; accessPass?: string }> = [];
    const mock = createMockTauriBackend({
      httpHandler(req) {
        const url = new URL(req.url);
        const auth = req.headers?.authorization ?? req.headers?.Authorization;
        const accessPass = req.headers?.['x-access-pass'] ?? req.headers?.['X-Access-Pass'];
        requests.push({ method: req.method ?? 'GET', path: url.pathname, auth, accessPass });
        if (url.pathname === '/api/v1/auth/access-code/verify') {
          return makeJsonResponse(200, {
            ok: true,
            passToken: 'guest-pass-tok-999',
            accessPass: {
              id: 'gs-1',
              accessCodeId: 'ac-1',
              code: 'YIJING-GUEST',
              usedCount: 1,
              remainingUses: 4,
              expiresAt: '2026-12-31T00:00:00.000Z',
              createdAt: '2026-06-01T00:00:00.000Z'
            }
          });
        }
        if (url.pathname === '/api/v1/auth/me') {
          return makeJsonResponse(200, {
            ok: true,
            user: null,
            accessPass: accessPass
              ? {
                  id: 'gs-1',
                  accessCodeId: 'ac-1',
                  code: 'YIJING-GUEST',
                  usedCount: 1,
                  remainingUses: 4,
                  expiresAt: '2026-12-31T00:00:00.000Z',
                  createdAt: '2026-06-01T00:00:00.000Z'
                }
              : null,
            policy: null
          });
        }
        if (url.pathname === '/api/v1/system/announcements') {
          return makeJsonResponse(200, { ok: true, items: [] });
        }
        if (url.pathname === '/api/v1/auth/access-code/logout') {
          return makeJsonResponse(200, { ok: true });
        }
        return makeJsonResponse(404, { error: `Unhandled ${url.pathname}` });
      },
      streamHandler(req, emit) {
        expect(req.vaultHeaders).toEqual([
          { headerName: 'X-Access-Pass', vaultKey: 'auth:access_pass_token', prefix: '' }
        ]);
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
            chunk: 'data: {"type":"delta","text":"访客流式解卦"}\n\n'
          });
          emit({ type: 'done', streamId: req.streamId! });
        });
      }
    });

    const host = createDesktopHost({
      bridge: mock.bridge,
      initialServerUrl: 'https://guest.yijing.example'
    });
    await mock.bridge.vaultSet('auth:bearer_token', 'stale-user-token');

    const authState = await host.apiClient.redeemAccessCode({ code: 'YIJING-GUEST' });
    expect(authState.accessSession?.code).toBe('YIJING-GUEST');
    expect(mock.vault.get('auth:access_pass_token')).toBe('guest-pass-tok-999');
    expect(mock.vault.has('auth:bearer_token')).toBe(false);

    const meCall = requests.find((r) => r.path === '/api/v1/auth/me');
    expect(meCall?.auth).toBeUndefined();
    expect(meCall?.accessPass).toBe('guest-pass-tok-999');

    // Server SSE stream also injects X-Access-Pass via Rust vaultHeaders
    const sseEvents: AiSseEvent[] = [];
    await host.apiClient.streamInterpret(
      { chartId: 'YJ-GUEST-1', stream: true },
      (ev) => sseEvents.push(ev)
    );
    expect(sseEvents.some((e) => e.type === 'delta' && e.text === '访客流式解卦')).toBe(true);

    // Guest logout must hit /api/v1/auth/access-code/logout (NOT /api/v1/auth/logout) and clear vault
    const afterLogout = await host.apiClient.logout();
    expect(afterLogout.accessSession).toBeNull();
    expect(mock.vault.has('auth:access_pass_token')).toBe(false);
    const logoutCall = requests.find((r) => r.path === '/api/v1/auth/access-code/logout');
    expect(logoutCall?.accessPass).toBe('guest-pass-tok-999');
    expect(requests.some((r) => r.path === '/api/v1/auth/logout')).toBe(false);
  });

  it('syncs server-less WebDAV E2EE across two desktop instances through Rust CORS-free HTTP', async () => {
    // Minimal stateful in-memory WebDAV server with ETag CAS
    const objects = new Map<string, { body: string; etag: string }>();
    let etagSeq = 1;

    const webdavHandler = (req: RustHttpRequest): RustHttpResponse => {
      const url = new URL(req.url);
      const method = (req.method ?? 'GET').toUpperCase();
      const key = decodeURIComponent(url.pathname).replace(/^\/+/, '');
      const auth = req.headers?.Authorization ?? req.headers?.authorization ?? '';
      if (!auth.startsWith('Basic ')) {
        return makeJsonResponse(401, { error: 'Unauthorized' });
      }
      if (method === 'MKCOL') {
        return { status: 201, ok: true, headers: {}, body: '', bodyBase64: '' };
      }
      if (method === 'GET') {
        const found = objects.get(key);
        if (!found) return { status: 404, ok: false, headers: {}, body: '', bodyBase64: '' };
        return {
          status: 200,
          ok: true,
          headers: { etag: found.etag, 'content-type': 'application/json' },
          body: found.body,
          bodyBase64: Buffer.from(found.body, 'utf8').toString('base64')
        };
      }
      if (method === 'PUT') {
        const existing = objects.get(key);
        const ifNoneMatch = req.headers?.['If-None-Match'] ?? req.headers?.['if-none-match'];
        const ifMatch = req.headers?.['If-Match'] ?? req.headers?.['if-match'];
        if (ifNoneMatch === '*' && existing) {
          return { status: 412, ok: false, headers: {}, body: 'Precondition Failed', bodyBase64: '' };
        }
        if (ifMatch && (!existing || existing.etag !== ifMatch)) {
          return { status: 412, ok: false, headers: {}, body: 'Precondition Failed', bodyBase64: '' };
        }
        const etag = `"etag-${etagSeq++}"`;
        const body = req.body ?? Buffer.from(req.bodyBase64 ?? '', 'base64').toString('utf8');
        objects.set(key, { body, etag });
        return { status: 201, ok: true, headers: { etag }, body: '', bodyBase64: '' };
      }
      if (method === 'DELETE') {
        objects.delete(key);
        return { status: 204, ok: true, headers: {}, body: '', bodyBase64: '' };
      }
      if (method === 'PROPFIND') {
        const prefix = key.endsWith('/') ? key : `${key}/`;
        const responses = [...objects.entries()]
          .filter(([k]) => k.startsWith(prefix))
          .map(
            ([k, v]) =>
              `<d:response><d:href>/${k}</d:href><d:propstat><d:prop><d:getetag>${v.etag}</d:getetag></d:prop></d:propstat></d:response>`
          )
          .join('');
        const xml = `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:">${responses}</d:multistatus>`;
        return {
          status: 207,
          ok: true,
          headers: { 'content-type': 'application/xml' },
          body: xml,
          bodyBase64: Buffer.from(xml, 'utf8').toString('base64')
        };
      }
      return { status: 405, ok: false, headers: {}, body: '', bodyBase64: '' };
    };

    const mockA = createMockTauriBackend({ httpHandler: webdavHandler });
    const mockB = createMockTauriBackend({ httpHandler: webdavHandler });
    const desktopA = createDesktopHost({ bridge: mockA.bridge, deviceId: 'dev-a' });
    const desktopB = createDesktopHost({ bridge: mockB.bridge, deviceId: 'dev-b' });

    const chart = divine({
      mode: 'meihua',
      method: 'numbers',
      numbers: [5, 7, 4],
      question: '个人云 WebDAV 端到端加密同步密文校验'
    });
    await desktopA.storage.saveReading(chart);

    const target = {
      provider: 'webdav' as const,
      endpointUrl: 'https://dav.example.com/dav',
      basePath: '/yijing-sync',
      username: 'taoist',
      password: 'app-password-xyz'
    };
    await desktopA.syncBridge.saveCloudTarget(target, 'e2ee-pass-2026');
    const syncA = await desktopA.syncBridge.runCloudSync();
    expect(syncA.ok).toBe(true);

    // Ensure WebDAV stored delta objects are encrypted (never plaintext question!)
    const deltaEntries = [...objects.entries()].filter(([k]) => k.includes('/deltas/'));
    expect(deltaEntries.length).toBe(1);
    expect(deltaEntries[0]![1].body).not.toContain('个人云 WebDAV 端到端加密同步密文校验');

    // Desktop B syncs from same WebDAV and recovers the reading transparently
    await desktopB.syncBridge.saveCloudTarget(target, 'e2ee-pass-2026');
    const syncB = await desktopB.syncBridge.runCloudSync();
    expect(syncB.ok).toBe(true);

    const detailOnB = await desktopB.storage.getReadingDetail(chart.chartId);
    expect(detailOnB?.reading.question).toBe('个人云 WebDAV 端到端加密同步密文校验');
  });

  it('streams direct AI via Rust http_stream_start Tauri Channel with vault header injection and real abort', async () => {
    const secretKey = 'sk-vault-injected-only-never-in-js-headers';
    let abortableEmit: ((chunk: RustStreamChunk) => void) | null = null;
    let streamCount = 0;

    const mock = createMockTauriBackend({
      streamHandler(req, emit, onAbort) {
        streamCount += 1;
        if (streamCount === 1) {
          // Verify key is injected via Rust vaultHeaders and NOT exposed in JS headers!
          expect(req.headers?.Authorization).toBeUndefined();
          expect(req.vaultHeaders?.[0]?.headerName).toBe('Authorization');
          expect(req.vaultHeaders?.[0]?.prefix).toBe('Bearer ');
          expect(mock.vault.get(req.vaultHeaders![0]!.vaultKey)).toBe(secretKey);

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
              chunk: 'data: {"choices":[{"delta":{"reasoning_content":"审察月建与世应"}}]}\n'
            });
            emit({
              type: 'data',
              streamId: req.streamId!,
              chunk: 'data: {"choices":[{"delta":{"content":"用神旺相，"}}]}\n'
            });
            emit({
              type: 'data',
              streamId: req.streamId!,
              chunk: 'data: {"choices":[{"delta":{"content":"事可徐图。"}}],"usage":{"prompt_tokens":120,"completion_tokens":30,"total_tokens":150}}\n'
            });
            emit({ type: 'done', streamId: req.streamId! });
          });
          return;
        }

        // Second stream stays open until aborted via AbortSignal -> http_stream_abort
        abortableEmit = emit;
        onAbort(() => {
          emit({ type: 'aborted', streamId: req.streamId! });
        });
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
            chunk: 'data: {"choices":[{"delta":{"content":"首段推演"}}]}\n'
          });
        });
      }
    });

    const host = createDesktopHost({ bridge: mock.bridge });
    await host.storage.upsertAiConfig({
      name: 'Rust Channel DeepSeek',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: secretKey,
      model: 'deepseek-flash',
      isActive: true
    });

    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'rust-channel-stream-seed',
      question: '测试 Rust Channel 直连流式解卦'
    });
    await host.storage.saveReading(chart);

    const events: AiSseEvent[] = [];
    await host.apiClient.streamInterpret(
      { chartId: chart.chartId, stream: true },
      (ev) => events.push(ev)
    );

    expect(events.filter((e) => e.type === 'reasoning').map((e) => e.text).join('')).toBe('审察月建与世应');
    expect(events.filter((e) => e.type === 'delta').map((e) => e.text).join('')).toBe('用神旺相，事可徐图。');
    const done = events.find((e) => e.type === 'done');
    expect(done?.type).toBe('done');

    // Abort mid-stream test
    const controller = new AbortController();
    const abortedDeltas: string[] = [];
    const streamPromise = host.apiClient.streamFollowUp(
      { chartId: chart.chartId, question: '追问应期', stream: true },
      (ev) => {
        if (ev.type === 'delta') {
          abortedDeltas.push(ev.text);
          controller.abort();
        }
      },
      controller.signal
    );

    await expect(streamPromise).rejects.toThrow();
    expect(abortableEmit).not.toBeNull();
    expect(abortedDeltas).toEqual(['首段推演']);
    expect(mock.abortedStreams.length).toBe(1);
  });

  it('supports symmetric 5-workspace Admin API routes and native desktop window controls', async () => {
    const calledRoutes: string[] = [];
    const mock = createMockTauriBackend({
      httpHandler(req) {
        const url = new URL(req.url);
        calledRoutes.push(`${req.method ?? 'GET'} ${url.pathname}`);
        if (url.pathname === '/api/v1/admin/system-data/overview') {
          return makeJsonResponse(200, { ok: true, overview: { totalUsers: 3, activeUsers: 3 } });
        }
        if (url.pathname === '/api/v1/admin/users-access/users') {
          return makeJsonResponse(200, { ok: true, items: [], total: 0 });
        }
        if (url.pathname === '/api/v1/admin/managed-ai/configs') {
          return makeJsonResponse(200, { ok: true, items: [] });
        }
        if (url.pathname === '/api/v1/admin/strategy-cohort/analytics') {
          return makeJsonResponse(200, { ok: true, totalReadings: 10, verifiedCount: 5 });
        }
        if (url.pathname === '/api/v1/admin/announcements-audit/announcements') {
          return makeJsonResponse(200, { ok: true, items: [] });
        }
        if (url.pathname === '/api/v1/admin/announcements-audit/audit-logs') {
          return makeJsonResponse(200, { ok: true, items: [], total: 0 });
        }
        if (url.pathname === '/api/v1/system/health') {
          return makeJsonResponse(200, { ok: true, status: 'healthy', service: 'yijing-divination' });
        }
        if (url.pathname === '/api/v1/system/ready') {
          return makeJsonResponse(200, { ok: true, ready: true, checks: { database: true, corpus: true } });
        }
        if (url.pathname === '/api/v1/admin/system-data/reconciliation') {
          return makeJsonResponse(200, { ok: true, reconciliation: { orphanVerifications: 0 } });
        }
        if (url.pathname === '/api/v1/admin/system-data/backup') {
          return makeJsonResponse(200, { format: 'yijing-admin-backup', schemaVersion: 2, users: [] });
        }
        if (url.pathname === '/api/v1/admin/strategy-cohort/optimizations/42/rollback') {
          return makeJsonResponse(200, {
            ok: true,
            changed: true,
            globalStrategy: { version: 3, name: 'v3' }
          });
        }
        return makeJsonResponse(404, { error: `Unhandled ${url.pathname}` });
      }
    });

    const host = createDesktopHost({
      bridge: mock.bridge,
      initialServerUrl: 'https://admin.yijing.example'
    });
    const admin = host.apiClient.admin!;

    await admin.getOverview();
    await admin.listUsers();
    await admin.listManagedAiConfigs();
    await admin.getCohortAnalytics();
    await admin.listAnnouncements();
    await admin.listAuditLogs();
    await admin.getHealth();
    await admin.getReady();
    await admin.getReconciliation();
    await admin.exportSanitizedBackup();
    const rolled = await admin.rollbackCohortProposal(42);
    expect(rolled).toEqual({ ok: true, restoredVersion: 3 });

    expect(calledRoutes).toEqual([
      'GET /api/v1/admin/system-data/overview',
      'GET /api/v1/admin/users-access/users',
      'GET /api/v1/admin/managed-ai/configs',
      'POST /api/v1/admin/strategy-cohort/analytics',
      'GET /api/v1/admin/announcements-audit/announcements',
      'GET /api/v1/admin/announcements-audit/audit-logs',
      'GET /api/v1/system/health',
      'GET /api/v1/system/ready',
      'GET /api/v1/admin/system-data/reconciliation',
      'GET /api/v1/admin/system-data/backup',
      'POST /api/v1/admin/strategy-cohort/optimizations/42/rollback'
    ]);

    // Native window controls
    await host.windowControls!.minimize();
    await host.windowControls!.toggleMaximize();
    expect(await host.windowControls!.isMaximized!()).toBe(true);
    await host.windowControls!.close();
    expect(mock.windowCalls).toEqual(['minimize', 'toggleMaximize:true', 'state', 'close']);
  });

  it('verifies Vite dist splits AdminShell into an async chunk and contains ZERO sidecar, CLI, or Agent Skill code', () => {
    const desktopRoot = resolve(process.cwd());
    const distDir = resolve(desktopRoot, 'dist');
    expect(existsSync(distDir)).toBe(true);
    expect(existsSync(resolve(distDir, 'index.html'))).toBe(true);

    const assetsDir = resolve(distDir, 'assets');
    const jsFiles = readdirSync(assetsDir).filter((f) => f.endsWith('.js'));
    const adminChunk = jsFiles.find((f) => /AdminShell|admin/i.test(f));
    expect(adminChunk).toBeDefined();

    const adminChunkContent = readFileSync(resolve(assetsDir, adminChunk!), 'utf8');
    expect(adminChunkContent).toContain('RESTORE_CONFIRMED');

    const entryChunk = jsFiles.find((f) => f.startsWith('index-'));
    expect(entryChunk).toBeDefined();
    const entryContent = readFileSync(resolve(assetsDir, entryChunk!), 'utf8');
    expect(entryContent).not.toContain('RESTORE_CONFIRMED');
    expect(entryContent).not.toMatch(new RegExp(`from\\s*["']\\.\\/${adminChunk!.replace('.', '\\.')}["']`));

    const indexHtml = readFileSync(resolve(distDir, 'index.html'), 'utf8');
    expect(indexHtml).not.toContain(adminChunk!);

    // Strictly zero Node sidecar, zero CLI, and zero Agent Skill installer/harness scanning
    const forbiddenTokens = [
      'launcher.mjs',
      'tauri-sidecar',
      'resolve_node_binary',
      'install-skill',
      'detect-harnesses',
      'menu-open-skill-install',
      '.agents/',
      '.claude/',
      'src/cli.mjs'
    ];
    const sourceFiles = [
      ...collectFilesRecursive(resolve(desktopRoot, 'src')),
      ...collectFilesRecursive(resolve(desktopRoot, 'src-tauri'))
    ].filter((f) => /\.(ts|tsx|rs|json|toml)$/i.test(f));

    expect(sourceFiles.length).toBeGreaterThan(5);
    for (const file of sourceFiles) {
      const text = readFileSync(file, 'utf8');
      for (const token of forbiddenTokens) {
        expect(text, `Forbidden token "${token}" found in ${file}`).not.toContain(token);
      }
    }
  });
  it('falls back to defaultServerUrl only when no persisted server_url, no initialServerUrl, and no manual disconnect exists', async () => {
    const mockA = createMockTauriBackend();
    // ① 有持久化 server_url 时忽略 defaultServerUrl（先让 host 初始化建表，再直接写库验证读取路径）
    const hostA = createDesktopHost({ bridge: mockA.bridge, defaultServerUrl: 'https://default.example.com' });
    await hostA.syncBridge.getStatus(); // 触发 ensureInitialized 建表并写入 defaultServerUrl
    mockA.db.prepare('UPDATE desktop_meta SET value = ? WHERE key = ?').run('https://persisted.example.com', 'server_url');
    const hostA2 = createDesktopHost({ bridge: mockA.bridge, defaultServerUrl: 'https://default.example.com' });
    expect((await hostA2.syncBridge.getStatus()).serverUrl).toBe('https://persisted.example.com');

    // ② 有 initialServerUrl 时忽略 defaultServerUrl
    const mockB = createMockTauriBackend();
    const hostB = createDesktopHost({
      bridge: mockB.bridge,
      initialServerUrl: 'https://initial.example.com',
      defaultServerUrl: 'https://default.example.com'
    });
    expect((await hostB.syncBridge.getStatus()).serverUrl).toBe('https://initial.example.com');

    // ③ 无持久化、无 initialServerUrl 时使用 defaultServerUrl
    const mockC = createMockTauriBackend();
    const hostC = createDesktopHost({ bridge: mockC.bridge, defaultServerUrl: 'https://default.example.com' });
    expect((await hostC.syncBridge.getStatus()).serverUrl).toBe('https://default.example.com');
    const rowC = mockC.db.prepare('SELECT value FROM desktop_meta WHERE key = ?').get('server_url') as { value: string } | undefined;
    expect(rowC?.value).toBe('https://default.example.com');

    // ④ 主动断开后防回弹（stub window.localStorage 模拟 Tauri webview 环境）
    const memLocalStorage = new Map<string, string>();
    const origWindow = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = {
      localStorage: {
        getItem: (k: string) => memLocalStorage.get(k) ?? null,
        setItem: (k: string, v: string) => void memLocalStorage.set(k, v),
        removeItem: (k: string) => void memLocalStorage.delete(k)
      }
    };
    try {
      await hostC.syncBridge.setServerUrl(null);
      expect((await hostC.syncBridge.getStatus()).serverUrl).toBeNull();
      expect(memLocalStorage.get('yijing:default_server_disabled')).toBe('1');
      // 防回弹标记存在，重开后 defaultServerUrl 不再生效
      const hostC2 = createDesktopHost({ bridge: mockC.bridge, defaultServerUrl: 'https://default.example.com' });
      expect((await hostC2.syncBridge.getStatus()).serverUrl).toBeNull();

      // ⑤ 再次配置后清除防回弹标记，defaultServerUrl 恢复生效
      await hostC2.syncBridge.setServerUrl('https://custom.example.com');
      expect((await hostC2.syncBridge.getStatus()).serverUrl).toBe('https://custom.example.com');
      expect(memLocalStorage.get('yijing:default_server_disabled')).toBeUndefined();
      const hostC3 = createDesktopHost({ bridge: mockC.bridge, defaultServerUrl: 'https://default.example.com' });
      expect((await hostC3.syncBridge.getStatus()).serverUrl).toBe('https://custom.example.com');
    } finally {
      (globalThis as Record<string, unknown>).window = origWindow;
    }
  });

  it('preserves existing WebDAV/S3 targetConfig and silently ignores invalid defaultServerUrl', async () => {
    // ① 已有 WebDAV targetConfig 时不被 defaultServerUrl 覆盖
    const mockW = createMockTauriBackend();
    const hostW = createDesktopHost({ bridge: mockW.bridge, defaultServerUrl: 'https://default.example.com' });
    await hostW.syncBridge.getStatus(); // 触发初始化建表
    // 模拟已有 WebDAV 云同步目标（通过 saveCloudTarget 写入 targetConfig）
    await hostW.syncBridge.saveCloudTarget(
      { provider: 'webdav', endpointUrl: 'https://dav.example.com', basePath: '/sync', username: 'u', password: 'p' },
      'test-pass'
    );
    // 清除 defaultServerUrl 写入的 server_url，模拟老用户升级后首次打开
    mockW.db.prepare('DELETE FROM desktop_meta WHERE key = ?').run('server_url');
    const hostW2 = createDesktopHost({ bridge: mockW.bridge, defaultServerUrl: 'https://default.example.com' });
    expect((await hostW2.syncBridge.getStatus()).serverUrl).toBeNull();

    // ② 非法 defaultServerUrl 静默忽略不抛错
    const mockBad1 = createMockTauriBackend();
    const hostBad1 = createDesktopHost({ bridge: mockBad1.bridge, defaultServerUrl: 'not-a-url' });
    expect((await hostBad1.syncBridge.getStatus()).serverUrl).toBeNull();

    const mockBad2 = createMockTauriBackend();
    const hostBad2 = createDesktopHost({ bridge: mockBad2.bridge, defaultServerUrl: 'http://public.example.com' });
    expect((await hostBad2.syncBridge.getStatus()).serverUrl).toBeNull();
  });
});

