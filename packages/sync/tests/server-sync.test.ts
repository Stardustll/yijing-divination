import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STRATEGY_CONFIG,
  SYNC_PROTOCOL_VERSION,
  SyncPreflightRequestSchema,
  SyncPushPullRequestSchema,
  type SyncAiConfigPayload,
  type SyncInterpretationPayload,
  type SyncReadingPayload,
  type SyncVerificationPayload
} from '@yijing/contracts';
import {
  assertSafeSyncUrl,
  buildEntityKeySummaries,
  computePreflightConflicts,
  encodeSyncPushPullBatches,
  MemoryLocalRepository,
  mergeSyncChanges,
  ServerSyncEngine
} from '../src/index.js';

function makeReading(chartId: string, overrides: Partial<SyncReadingPayload> = {}): SyncReadingPayload {
  return {
    chartId,
    createdAt: '2026-02-01T10:00:00.000Z',
    updatedAt: '2026-02-01T10:00:00.000Z',
    deletedAt: null,
    mode: 'liuyao',
    method: 'coins',
    question: `问题 ${chartId}`,
    categoryId: 'wealth',
    categoryName: '求财经营',
    benName: '火天大有',
    bianName: '火风鼎',
    ruleSummary: '妻财持世旺相。',
    strategyVersion: 1,
    chart: { chartId, lines: [7, 8, 7, 7, 7, 7] },
    ...overrides
  };
}

function makeVerification(chartId: string, overrides: Partial<SyncVerificationPayload> = {}): SyncVerificationPayload {
  return {
    chartId,
    outcome: 'accurate',
    accuracyScore: 4,
    timingMatch: 'exact',
    actualEvent: '如期回款',
    feedbackTags: ['用神准确'],
    userNotes: '验卦笔记',
    createdAt: '2026-02-02T10:00:00.000Z',
    updatedAt: '2026-02-02T10:00:00.000Z',
    deletedAt: null,
    ...overrides
  };
}

function makeInterp(clientUid: string, chartId: string, overrides: Partial<SyncInterpretationPayload> = {}): SyncInterpretationPayload {
  return {
    clientUid,
    chartId,
    role: 'assistant',
    content: 'AI 解卦回复内容',
    providerName: 'OpenAI',
    model: 'gpt-5',
    strategyVersion: 1,
    promptSnapshot: null,
    usage: null,
    createdAt: '2026-02-01T10:05:00.000Z',
    ...overrides
  };
}

function makeAiConfig(name: string, overrides: Partial<SyncAiConfigPayload> = {}): SyncAiConfigPayload {
  return {
    name,
    provider: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'sk-local-key-1111',
    hasApiKey: true,
    model: 'gpt-5',
    contextWindow: 128000,
    reasoningEffort: 'medium',
    isActive: true,
    createdAt: '2026-02-01T08:00:00.000Z',
    updatedAt: '2026-02-01T08:00:00.000Z',
    deletedAt: null,
    ...overrides
  };
}

describe('HTTPS guard & Sync v3 batching', () => {
  it('enforces HTTPS for public hosts while permitting loopback and RFC1918 LAN HTTP', () => {
    expect(assertSafeSyncUrl('https://sync.yijing.app/')).toBe('https://sync.yijing.app');
    expect(assertSafeSyncUrl('http://localhost:3000/')).toBe('http://localhost:3000');
    expect(assertSafeSyncUrl('http://127.0.0.1:8787')).toBe('http://127.0.0.1:8787');
    expect(assertSafeSyncUrl('http://192.168.1.42:8080')).toBe('http://192.168.1.42:8080');
    expect(assertSafeSyncUrl('http://10.0.0.8:3000')).toBe('http://10.0.0.8:3000');
    expect(assertSafeSyncUrl('http://172.16.4.9:3000')).toBe('http://172.16.4.9:3000');

    expect(() => assertSafeSyncUrl('http://sync.example.com')).toThrow(/HTTPS/);
    expect(() => assertSafeSyncUrl('http://8.8.8.8:8080')).toThrow(/HTTPS/);
    expect(() => assertSafeSyncUrl('https://user:pass@sync.example.com')).toThrow();
    expect(() => assertSafeSyncUrl('http://169.254.169.254/latest')).toThrow();
    expect(() => assertSafeSyncUrl('https://sync.example.com/?a=1')).toThrow();
  });

  it('splits large payloads into UTF-8 byte-bounded batches and rejects single oversized records with 413', () => {
    const bigReadings = Array.from({ length: 6 }, (_, i) =>
      makeReading(`r-${i}`, { ruleSummary: '甲'.repeat(120) })
    );
    const batches = encodeSyncPushPullBatches(
      {
        protocolVersion: SYNC_PROTOCOL_VERSION,
        cursor: 0,
        deviceId: 'dev-1',
        changes: {
          readings: bigReadings,
          verifications: [],
          interpretations: [],
          strategies: [],
          aiConfigs: []
        },
        tombstones: [],
        conflictDecisions: [],
        includeAiKeys: false
      },
      1400
    );
    expect(batches.length).toBeGreaterThan(1);
    const encoder = new TextEncoder();
    for (const batch of batches) {
      expect(encoder.encode(JSON.stringify(batch)).length).toBeLessThanOrEqual(1400);
    }
    const totalReadings = batches.reduce((acc, b) => acc + b.changes.readings.length, 0);
    expect(totalReadings).toBe(6);

    expect(() =>
      encodeSyncPushPullBatches(
        {
          protocolVersion: SYNC_PROTOCOL_VERSION,
          cursor: 0,
          deviceId: 'dev-1',
          changes: {
            readings: [makeReading('huge', { ruleSummary: '乙'.repeat(1000) })],
            verifications: [],
            interpretations: [],
            strategies: [],
            aiConfigs: []
          },
          tombstones: [],
          conflictDecisions: [],
          includeAiKeys: false
        },
        600
      )
    ).toThrow(/超过单批字节上限/);
  });
});

describe('Deterministic merge engine (LWW, tombstones, clientUid dedup, conflictDecisions)', () => {
  it('computes preflight conflicts and resolves local / cloud / both decisions cleanly', async () => {
    const repo = new MemoryLocalRepository({ deviceId: 'dev-local' });
    await repo.init();
    await repo.upsertReading(makeReading('r-local', { question: '本地保留', updatedAt: '2026-02-01T10:00:00.000Z' }));
    await repo.upsertReading(makeReading('r-cloud', { question: '本地旧版', updatedAt: '2026-02-01T12:00:00.000Z' }));
    await repo.upsertReading(makeReading('r-both', { question: '本地双留版', updatedAt: '2026-02-01T10:00:00.000Z' }));
    await repo.upsertVerification(makeVerification('r-both', { userNotes: '本地验卦' }));
    await repo.upsertInterpretation(makeInterp('uid-both-1', 'r-both', { content: '本地解卦' }));
    await repo.upsertAiConfig(makeAiConfig('DefaultAI', { model: 'local-model', apiKey: 'sk-local-keep' }));

    const cloudChanges = {
      readings: [
        makeReading('r-local', { question: '云端较新但选本地', updatedAt: '2026-02-05T10:00:00.000Z' }),
        makeReading('r-cloud', { question: '云端较旧但选云端', updatedAt: '2026-02-01T09:00:00.000Z' }),
        makeReading('r-both', { question: '云端双留版', updatedAt: '2026-02-05T10:00:00.000Z' })
      ],
      verifications: [makeVerification('r-both', { userNotes: '云端验卦', updatedAt: '2026-02-05T10:00:00.000Z' })],
      interpretations: [],
      strategies: [],
      aiConfigs: [makeAiConfig('DefaultAI', { model: 'cloud-model', apiKey: 'sk-cloud-new', updatedAt: '2026-02-05T10:00:00.000Z' })]
    };

    const localSnap = await repo.exportSnapshot({ includeDeleted: true, includeAiKeys: true });
    const remoteKeys = await buildEntityKeySummaries(cloudChanges);
    const conflicts = await computePreflightConflicts(localSnap, remoteKeys);
    expect(conflicts.map((c) => `${c.entity}:${c.key}`).sort()).toEqual([
      'aiConfigs:DefaultAI',
      'readings:r-both',
      'readings:r-cloud',
      'readings:r-local',
      'verifications:r-both'
    ]);

    const merged = await mergeSyncChanges(
      repo,
      { changes: cloudChanges },
      {
        conflictDecisions: [
          { entity: 'readings', key: 'r-local', decision: 'local' },
          { entity: 'readings', key: 'r-cloud', decision: 'cloud' },
          { entity: 'readings', key: 'r-both', decision: 'both' },
          { entity: 'aiConfigs', key: 'DefaultAI', decision: 'both' }
        ],
        now: '2026-02-06T00:00:00.000Z'
      }
    );

    expect((await repo.getReading('r-local'))?.question).toBe('本地保留');
    expect((await repo.getReading('r-cloud'))?.question).toBe('云端较旧但选云端');
    expect((await repo.getReading('r-both'))?.question).toBe('云端双留版');

    const dupReading = merged.duplicatedKeys.find((d) => d.entity === 'readings' && d.originalKey === 'r-both');
    expect(dupReading).toBeDefined();
    expect(dupReading!.copyKey).not.toBe('r-both');
    expect((await repo.getReading(dupReading!.copyKey))?.question).toBe('本地双留版');
    expect((await repo.getVerification(dupReading!.copyKey))?.userNotes).toBe('本地验卦');
    expect((await repo.listInterpretations(dupReading!.copyKey)).length).toBe(1);

    const dupAi = merged.duplicatedKeys.find((d) => d.entity === 'aiConfigs' && d.originalKey === 'DefaultAI');
    expect(dupAi).toBeDefined();
    expect((await repo.getAiConfig('DefaultAI'))?.model).toBe('cloud-model');
    expect((await repo.getAiConfig(dupAi!.copyKey))?.model).toBe('local-model');
  });

  it('propagates soft-delete tombstones, prevents stale resurrection, and deduplicates interpretations by clientUid', async () => {
    const repo = new MemoryLocalRepository({ deviceId: 'dev-1' });
    await repo.init();
    await repo.upsertReading(makeReading('r-del', { updatedAt: '2026-02-01T10:00:00.000Z' }));
    await repo.upsertInterpretation(makeInterp('uid-same', 'r-alive', { content: '第一版内容' }));

    // Apply newer tombstone
    await mergeSyncChanges(repo, {
      tombstones: [{ entity: 'readings', key: 'r-del', deletedAt: '2026-02-02T10:00:00.000Z' }]
    });
    expect((await repo.getReading('r-del'))?.deletedAt).toBe('2026-02-02T10:00:00.000Z');

    // Older stale reading must NOT resurrect deleted record
    await mergeSyncChanges(repo, {
      changes: {
        readings: [makeReading('r-del', { updatedAt: '2026-02-01T12:00:00.000Z', deletedAt: null })],
        interpretations: [
          makeInterp('uid-same', 'r-alive', { content: '重复推送不应双写' }),
          makeInterp('uid-new', 'r-alive', { content: '新追问', createdAt: '2026-02-01T10:10:00.000Z' })
        ]
      }
    });
    expect((await repo.getReading('r-del'))?.deletedAt).toBe('2026-02-02T10:00:00.000Z');
    const interps = await repo.listInterpretations('r-alive');
    expect(interps.map((i) => i.clientUid)).toEqual(['uid-same', 'uid-new']);
    expect(interps[0]?.content).toBe('第一版内容');
  });
});

describe('ServerSyncEngine end-to-end Sync v3 transport', () => {
  it('runs preflight, push-pull with monotonic cursor, strategyDeployment, and 429/5xx exponential backoff', async () => {
    const repo = new MemoryLocalRepository({ deviceId: 'dev-client' });
    await repo.init();
    await repo.upsertReading(makeReading('r-local-1', { question: '本地新卦' }));
    await repo.upsertReading(makeReading('r-conflict', { question: '本地冲突版', updatedAt: '2026-02-01T10:00:00.000Z' }));

    const cloudReadingConflict = makeReading('r-conflict', {
      question: '云端冲突版',
      updatedAt: '2026-02-03T10:00:00.000Z',
      syncSeq: 5
    });
    const cloudReadingOnly = makeReading('r-cloud-only', {
      question: '云端独有卦',
      updatedAt: '2026-02-03T11:00:00.000Z',
      syncSeq: 6
    });
    const cloudKeys = await buildEntityKeySummaries({
      readings: [cloudReadingConflict, cloudReadingOnly],
      verifications: [],
      interpretations: [],
      strategies: [],
      aiConfigs: []
    });

    const sleepLog: number[] = [];
    let pushAttempts = 0;

    const mockFetch: typeof globalThis.fetch = async (input, init) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : {};

      if (url.endsWith('/api/v1/sync/preflight')) {
        const req = SyncPreflightRequestSchema.parse(body);
        const conflicts = await computePreflightConflicts(req.localKeys, cloudKeys);
        return new Response(JSON.stringify({
          ok: true,
          protocolVersion: 3,
          serverCursor: 6,
          serverTime: '2026-02-04T00:00:00.000Z',
          toPushCount: 1,
          toPullCount: 2,
          conflicts,
          cloudKeys
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }

      if (url.endsWith('/api/v1/sync/push-pull')) {
        SyncPushPullRequestSchema.parse(body);
        pushAttempts += 1;
        if (pushAttempts === 1) {
          return new Response(JSON.stringify({ error: 'Too Many Requests' }), {
            status: 429,
            headers: { 'Content-Type': 'application/json', 'Retry-After': '2' }
          });
        }
        if (pushAttempts === 2) {
          return new Response(JSON.stringify({ error: 'Upstream 503' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return new Response(JSON.stringify({
          ok: true,
          protocolVersion: 3,
          nextCursor: 10,
          serverTime: '2026-02-04T00:01:00.000Z',
          changes: {
            readings: [cloudReadingConflict, cloudReadingOnly],
            verifications: [],
            interpretations: [],
            strategies: [],
            aiConfigs: []
          },
          tombstones: [],
          duplicatedKeys: [
            { entity: 'readings', originalKey: 'r-conflict', copyKey: 'r-conflict_server-copy' }
          ],
          report: {
            pushed: 1,
            pulled: 2,
            merged: 3,
            conflictCount: 1,
            unchangedCount: 0,
            idempotent: false,
            byEntity: {
              readings: { accepted: 1, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 2 },
              verifications: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
              interpretations: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
              strategies: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
              aiConfigs: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 }
            }
          },
          strategyDeployment: {
            revision: 2,
            strategy: {
              id: 2,
              version: 2,
              name: '管理员下发策略 v2',
              isActive: true,
              parentVersionId: 1,
              config: structuredClone(DEFAULT_STRATEGY_CONFIG),
              changeSummary: '全站统一下发',
              rationale: '准确率提升校准',
              evidenceChartIds: ['r-cloud-only'],
              createdBy: 'admin',
              createdAt: '2026-02-03T12:00:00.000Z',
              updatedAt: '2026-02-03T12:00:00.000Z'
            }
          }
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }

      return new Response('Not Found', { status: 404 });
    };

    const engine = new ServerSyncEngine({
      repository: repo,
      serverUrl: 'https://sync.example.com',
      authToken: 'tok-abc',
      maxRetries: 3,
      baseDelayMs: 250,
      fetch: mockFetch,
      sleep: async (ms) => {
        sleepLog.push(ms);
      }
    });

    const pre = await engine.preflight();
    expect(pre.serverCursor).toBe(6);
    expect(pre.conflicts.length).toBe(1);
    expect(pre.conflicts[0]?.key).toBe('r-conflict');

    const result = await engine.sync({
      conflictDecisions: [{ entity: 'readings', key: 'r-conflict', decision: 'both' }]
    });

    expect(result.ok).toBe(true);
    expect(result.cursor).toBe(10);
    expect(result.attempts).toBe(3);
    expect(sleepLog).toEqual([2000, 500]);
    expect((await repo.getSyncState()).cursor).toBe(10);
    expect((await repo.getReading('r-cloud-only'))?.question).toBe('云端独有卦');
    expect((await repo.getReading('r-conflict'))?.question).toBe('云端冲突版');
    expect(result.mergeResult.duplicatedKeys.length).toBe(1);
    expect((await repo.getStrategy(2))?.isActive).toBe(true);
    expect((await repo.getSyncState()).appliedDeploymentRevision).toBe(2);
  });

  it('rejects cursor regression and does not retry HTTP 401', async () => {
    const repo = new MemoryLocalRepository({ deviceId: 'dev-auth' });
    await repo.init();
    await repo.updateSyncState({ cursor: 20 });

    let calls = 0;
    const engine401 = new ServerSyncEngine({
      repository: repo,
      serverUrl: 'http://127.0.0.1:8787',
      authToken: 'expired',
      maxRetries: 3,
      sleep: async () => undefined,
      fetch: async () => {
        calls += 1;
        return new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' }
        });
      }
    });
    await expect(engine401.sync()).rejects.toThrow(/Unauthorized/);
    expect(calls).toBe(1);

    const engineRegress = new ServerSyncEngine({
      repository: repo,
      serverUrl: 'http://127.0.0.1:8787',
      authToken: 'ok',
      fetch: async () => new Response(JSON.stringify({
        ok: true,
        protocolVersion: 3,
        nextCursor: 5,
        serverTime: '2026-02-05T00:00:00.000Z',
        changes: { readings: [], verifications: [], interpretations: [], strategies: [], aiConfigs: [] },
        tombstones: [],
        report: {
          pushed: 0,
          pulled: 0,
          merged: 0,
          conflictCount: 0,
          unchangedCount: 0,
          idempotent: true,
          byEntity: {
            readings: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
            verifications: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
            interpretations: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
            strategies: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
            aiConfigs: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 }
          }
        },
        strategyDeployment: null
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    });
    await expect(engineRegress.sync()).rejects.toThrow(/游标异常回退/);
    expect((await repo.getSyncState()).cursor).toBe(20);
  });

  it('batches multi-record sync payloads sequentially and chains monotonic cursors across batches', async () => {
    const repo = new MemoryLocalRepository({ deviceId: 'dev-batch' });
    await repo.init();
    for (let i = 0; i < 6; i += 1) {
      await repo.upsertReading(makeReading(`batch-${i}`, { ruleSummary: '丙'.repeat(120) }));
    }

    const receivedCursors: number[] = [];
    const receivedIds: string[] = [];
    let serverCursor = 0;

    const engine = new ServerSyncEngine({
      repository: repo,
      serverUrl: 'http://127.0.0.1:8787',
      maxBatchBytes: 1400,
      fetch: async (_url, init) => {
        const req = SyncPushPullRequestSchema.parse(JSON.parse(String(init?.body)));
        receivedCursors.push(req.cursor);
        for (const r of req.changes.readings) receivedIds.push(r.chartId);
        serverCursor += req.changes.readings.length;
        return new Response(JSON.stringify({
          ok: true,
          protocolVersion: 3,
          nextCursor: serverCursor,
          serverTime: '2026-02-06T00:00:00.000Z',
          changes: { readings: [], verifications: [], interpretations: [], strategies: [], aiConfigs: [] },
          tombstones: [],
          report: {
            pushed: req.changes.readings.length,
            pulled: 0,
            merged: req.changes.readings.length,
            conflictCount: 0,
            unchangedCount: 0,
            idempotent: false,
            byEntity: {
              readings: { accepted: req.changes.readings.length, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
              verifications: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
              interpretations: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
              strategies: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
              aiConfigs: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 }
            }
          },
          strategyDeployment: null
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
    });

    const result = await engine.sync();
    expect(result.batchCount).toBeGreaterThan(1);
    expect(result.cursor).toBe(6);
    expect(receivedIds.sort()).toEqual(['batch-0', 'batch-1', 'batch-2', 'batch-3', 'batch-4', 'batch-5']);
    for (let i = 1; i < receivedCursors.length; i += 1) {
      expect(receivedCursors[i]!).toBeGreaterThan(receivedCursors[i - 1]!);
    }
    expect((await repo.listDirtyChanges()).length).toBe(0);
  });
});
