import { afterEach, describe, expect, it } from 'vitest';
import { divine } from '@yijing/core';
import {
  SYNC_PROTOCOL_VERSION,
  SyncPushPullResponseSchema,
  type SyncReadingPayload
} from '@yijing/contracts';
import {
  MemoryLocalRepository,
  ServerSyncEngine,
  mergeSyncChanges
} from '@yijing/sync';
import { createServerApp, type ServerAppInstance } from '../src/app.js';

const apps: ServerAppInstance[] = [];

afterEach(() => {
  while (apps.length > 0) apps.pop()?.close();
});

function spawnApp(): ServerAppInstance {
  const inst = createServerApp({
    dbPath: ':memory:',
    keyring: false,
    masterKey: 'batch0-sync-master-key-1234567890',
    adminUsername: 'admin',
    adminPassword: 'AdminPassword123!',
    rateLimit: false,
    webDistDir: false
  });
  apps.push(inst);
  return inst;
}

async function reqJson(app: ServerAppInstance['app'], path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
  const res = await app.request(path, { ...init, headers });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

function createServerFetch(app: ServerAppInstance['app']): typeof fetch {
  return async (input, init) => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    return app.fetch(req);
  };
}

function makeReadingPayload(
  chartId: string,
  question: string,
  updatedAt: string,
  overrides: Partial<SyncReadingPayload> = {}
): SyncReadingPayload {
  return {
    chartId,
    createdAt: '2026-06-01T10:00:00.000Z',
    updatedAt,
    deletedAt: null,
    mode: 'liuyao',
    method: 'coins',
    question,
    categoryId: 'general',
    categoryName: '综合占问',
    benName: '乾为天',
    bianName: '',
    ruleSummary: '测试规则摘要',
    strategyVersion: 1,
    chart: { chartId, mode: 'liuyao', lines: [7, 7, 7, 7, 7, 7] },
    ...overrides
  };
}

describe('Batch 0 sync-data server regressions (SS-09 / P0-02 / P1-08 / P1-48)', () => {
  it('clears cleared_readings on live reading rebuild, filters stale cleared receipts, and lets a fresh device pull complete subtables', async () => {
    const { app, db } = spawnApp();
    const reg = await reqJson(app, '/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username: 'sync_rebuild', password: 'Password123' })
    });
    expect(reg.status).toBe(200);
    const token = String(reg.body.token);
    const userId = String((reg.body.user as Record<string, unknown>).id);
    const authHeaders = { Authorization: `Bearer ${token}` };
    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'batch0-rebuild',
      question: '服务端重建测试',
      datetime: '2026-06-01T10:00:00+08:00'
    });
    const chartId = chart.chartId;
    const t1 = '2026-06-01T10:00:00.000Z';
    const clearTs = '2026-06-02T10:00:00.000Z';
    const t3 = '2026-06-03T10:00:00.000Z';

    const repoA = new MemoryLocalRepository({ ownerId: userId, deviceId: 'device-A' });
    await repoA.init();
    const syncA = new ServerSyncEngine({
      repository: repoA,
      serverUrl: 'http://127.0.0.1:8788',
      authToken: token,
      fetch: createServerFetch(app),
      maxRetries: 0
    });

    await repoA.upsertReading(makeReadingPayload(chartId, '初始活卦', t1));
    await repoA.upsertVerification({
      chartId,
      outcome: 'accurate',
      accuracyScore: 5,
      timingMatch: 'exact',
      actualEvent: '初始应验',
      feedbackTags: ['用神准确'],
      userNotes: '初始验卦',
      createdAt: t1,
      updatedAt: t1,
      deletedAt: null
    });
    await repoA.upsertInterpretation({
      clientUid: 'uid-batch0-old',
      chartId,
      role: 'assistant',
      content: '初始解读',
      providerName: 'DeepSeek 渠道',
      model: 'deepseek-chat',
      strategyVersion: 1,
      promptSnapshot: null,
      usage: null,
      createdAt: t1
    });
    await syncA.sync();

    await repoA.deleteReading(chartId, clearTs, { cleared: true, markDirty: true });
    await syncA.sync();
    const sqlite = db.client.sqlite;
    const clearedAfterDelete = sqlite.prepare(
      'SELECT chart_id, cleared_at FROM cleared_readings WHERE owner_id = ? AND chart_id = ?'
    ).get(userId, chartId) as { chart_id: string; cleared_at: string } | undefined;
    expect(clearedAfterDelete?.cleared_at).toBe(clearTs);
    expect(sqlite.prepare('SELECT 1 FROM readings WHERE owner_id = ? AND chart_id = ?').get(userId, chartId)).toBeUndefined();

    // Recreate the same chartId as a live reading together with new verification and interpretation.
    await repoA.upsertReading(makeReadingPayload(chartId, '清空后重建活卦', t3));
    await repoA.upsertVerification({
      chartId,
      outcome: 'accurate',
      accuracyScore: 5,
      timingMatch: 'exact',
      actualEvent: '重建应验',
      feedbackTags: ['用神准确'],
      userNotes: '重建验卦',
      createdAt: t3,
      updatedAt: t3,
      deletedAt: null
    });
    await repoA.upsertInterpretation({
      clientUid: 'uid-batch0-new',
      chartId,
      role: 'assistant',
      content: '重建解读',
      providerName: 'DeepSeek 渠道',
      model: 'deepseek-chat',
      strategyVersion: 1,
      promptSnapshot: null,
      usage: null,
      createdAt: t3
    });
    await syncA.sync();

    const clearedAfterRebuild = sqlite.prepare(
      'SELECT chart_id FROM cleared_readings WHERE owner_id = ? AND chart_id = ?'
    ).all(userId, chartId);
    expect(clearedAfterRebuild).toHaveLength(0);
    const liveRow = sqlite.prepare(
      'SELECT question, deleted_at FROM readings WHERE owner_id = ? AND chart_id = ?'
    ).get(userId, chartId) as { question: string; deleted_at: string | null };
    expect(liveRow.question).toBe('清空后重建活卦');
    expect(liveRow.deleted_at).toBeNull();

    // Simulate a legacy/inconsistent stale cleared row; export must filter it because reading.updated_at >= cleared_at.
    sqlite.prepare(
      'INSERT OR REPLACE INTO cleared_readings (owner_id, chart_id, cleared_at, sync_seq) VALUES (?, ?, ?, ?)'
    ).run(userId, chartId, clearTs, 900000);
    const pullD = await reqJson(app, '/api/v1/sync/push-pull', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        protocolVersion: SYNC_PROTOCOL_VERSION,
        cursor: 0,
        deviceId: 'device-D',
        changes: { readings: [], verifications: [], interpretations: [], strategies: [], aiConfigs: [] }
      })
    });
    expect(pullD.status).toBe(200);
    const responseD = SyncPushPullResponseSchema.parse(pullD.body);
    expect(responseD.changes.readings.some((r) => r.chartId === chartId && r.question === '清空后重建活卦')).toBe(true);
    expect(responseD.changes.verifications.some((v) => v.chartId === chartId && v.userNotes === '重建验卦')).toBe(true);
    expect(responseD.changes.interpretations.some((i) => i.chartId === chartId && i.content === '重建解读')).toBe(true);
    expect(responseD.tombstones.some((t) => t.entity === 'readings' && t.key === chartId && t.cleared === true)).toBe(false);

    // Fresh device merges the same cursor=0 response twice without losing rebuilt reading or subtables.
    const repoD = new MemoryLocalRepository({ ownerId: userId, deviceId: 'device-D' });
    await repoD.init();
    const incomingBundle = { changes: responseD.changes, tombstones: responseD.tombstones };
    await mergeSyncChanges(repoD, incomingBundle, {
      markAppliedDirty: false,
      acceptClearReceipts: true,
      now: '2026-06-04T00:00:00.000Z'
    });
    await mergeSyncChanges(repoD, incomingBundle, {
      markAppliedDirty: false,
      acceptClearReceipts: true,
      now: '2026-06-05T00:00:00.000Z'
    });
    expect((await repoD.getReading(chartId))?.question).toBe('清空后重建活卦');
    expect((await repoD.getVerification(chartId))?.userNotes).toBe('重建验卦');
    expect((await repoD.listInterpretations(chartId)).map((i) => i.content)).toEqual(['重建解读']);
  });

  it('keeps an offline newer reading edited after an older cleared receipt and clears stale receipts on push', async () => {
    const { app, db } = spawnApp();
    const reg = await reqJson(app, '/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username: 'sync_offline', password: 'Password123' })
    });
    const token = String(reg.body.token);
    const userId = String((reg.body.user as Record<string, unknown>).id);
    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'batch0-offline',
      question: '离线新编辑',
      datetime: '2026-06-05T10:00:00+08:00'
    });
    const chartId = chart.chartId;
    const t1 = '2026-06-05T10:00:00.000Z';
    const clearTs = '2026-06-06T10:00:00.000Z';
    const t4 = '2026-06-10T10:00:00.000Z';

    const repoA = new MemoryLocalRepository({ ownerId: userId, deviceId: 'device-A' });
    await repoA.init();
    const syncA = new ServerSyncEngine({
      repository: repoA,
      serverUrl: 'http://127.0.0.1:8788',
      authToken: token,
      fetch: createServerFetch(app),
      maxRetries: 0
    });
    await repoA.upsertReading(makeReadingPayload(chartId, '初始版本', t1));
    await repoA.upsertVerification({
      chartId,
      outcome: 'pending',
      accuracyScore: null,
      timingMatch: 'na',
      actualEvent: '',
      feedbackTags: [],
      userNotes: '旧验卦',
      createdAt: t1,
      updatedAt: t1,
      deletedAt: null
    });
    await syncA.sync();
    await repoA.deleteReading(chartId, clearTs, { cleared: true, markDirty: true });
    await syncA.sync();

    const sqlite = db.client.sqlite;
    expect(sqlite.prepare(
      'SELECT 1 FROM cleared_readings WHERE owner_id = ? AND chart_id = ?'
    ).get(userId, chartId)).toBeTruthy();

    const repoB = new MemoryLocalRepository({ ownerId: userId, deviceId: 'device-B' });
    await repoB.init();
    await repoB.upsertReading(makeReadingPayload(chartId, '离线较新编辑', t4));
    await repoB.upsertVerification({
      chartId,
      outcome: 'accurate',
      accuracyScore: 5,
      timingMatch: 'exact',
      actualEvent: '离线验准',
      feedbackTags: ['用神准确'],
      userNotes: '离线新验卦',
      createdAt: t4,
      updatedAt: t4,
      deletedAt: null
    });
    await repoB.upsertInterpretation({
      clientUid: 'uid-offline-new',
      chartId,
      role: 'assistant',
      content: '离线新解读',
      providerName: 'DeepSeek 渠道',
      model: 'deepseek-chat',
      strategyVersion: 1,
      promptSnapshot: null,
      usage: null,
      createdAt: t4
    });
    const syncB = new ServerSyncEngine({
      repository: repoB,
      serverUrl: 'http://127.0.0.1:8788',
      authToken: token,
      fetch: createServerFetch(app),
      maxRetries: 0
    });
    await syncB.sync();

    expect((await repoB.getReading(chartId))?.question).toBe('离线较新编辑');
    expect((await repoB.getVerification(chartId))?.userNotes).toBe('离线新验卦');
    expect((await repoB.listInterpretations(chartId)).map((i) => i.content)).toEqual(['离线新解读']);
    const serverRow = sqlite.prepare(
      'SELECT question, updated_at, deleted_at FROM readings WHERE owner_id = ? AND chart_id = ?'
    ).get(userId, chartId) as { question: string; updated_at: string; deleted_at: string | null };
    expect(serverRow.question).toBe('离线较新编辑');
    expect(serverRow.updated_at).toBe(t4);
    expect(serverRow.deleted_at).toBeNull();
    expect(sqlite.prepare(
      'SELECT 1 FROM cleared_readings WHERE owner_id = ? AND chart_id = ?'
    ).get(userId, chartId)).toBeUndefined();
  });

  it('preserves post-backup child rows and strategy_version_id on merge restore, and clears cleared_readings on replace', async () => {
    const { app, db } = spawnApp();
    const adminLogin = await reqJson(app, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ account: 'admin', password: 'AdminPassword123!' })
    });
    const adminHeaders = { Authorization: `Bearer ${String(adminLogin.body.token)}` };
    const reg = await reqJson(app, '/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username: 'backup_user', password: 'Password123' })
    });
    const token = String(reg.body.token);
    const userId = String((reg.body.user as Record<string, unknown>).id);
    const userHeaders = { Authorization: `Bearer ${token}` };
    const sqlite = db.client.sqlite;

    const cast = await reqJson(app, '/api/v1/readings', {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({
        mode: 'liuyao',
        method: 'coins',
        seed: 'batch0-backup-cast',
        question: '备份恢复关联保留测试'
      })
    });
    expect(cast.status).toBe(200);
    const chartId = String((cast.body.chart as Record<string, unknown>).chartId);
    const readingRow = sqlite.prepare(
      'SELECT strategy_version_id FROM readings WHERE owner_id = ? AND chart_id = ?'
    ).get(userId, chartId) as { strategy_version_id: number };
    const strategyId = Number(readingRow.strategy_version_id);
    expect(strategyId).toBeGreaterThan(0);

    sqlite.prepare(`
      INSERT INTO ai_interpretations (
        owner_id, client_uid, chart_id, role, content, provider_name, model,
        strategy_version_id, prompt_snapshot, usage_json, created_at, sync_seq
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)
    `).run(
      userId, 'pre-backup-uid', chartId, 'assistant', '备份前AI回答',
      'deepseek', 'deepseek-chat', strategyId, '2026-06-01T10:05:00.000Z', 1
    );

    const backup = await reqJson(app, '/api/v1/admin/system-data/backup', { headers: adminHeaders });
    expect(backup.status).toBe(200);
    expect((backup.body.readings as Array<Record<string, unknown>>).some(
      (r) => r.chartId === chartId && Number(r.strategyVersionId) === strategyId
    )).toBe(true);

    // Post-backup additions that merge restore must not wipe (post-backup verification + AI turn).
    sqlite.prepare(`
      INSERT INTO verifications (
        chart_id, owner_id, outcome, accuracy_score, timing_match, actual_event,
        feedback_tags_json, user_notes, created_at, updated_at, deleted_at, sync_seq
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
    `).run(
      chartId, userId, 'accurate', 5, 'exact', '备份后应验', '["用神准确"]',
      '备份后新增验卦', '2026-06-06T10:00:00.000Z', '2026-06-07T10:00:00.000Z', 2
    );
    sqlite.prepare(`
      INSERT INTO ai_interpretations (
        owner_id, client_uid, chart_id, role, content, provider_name, model,
        strategy_version_id, prompt_snapshot, usage_json, created_at, sync_seq
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)
    `).run(
      userId, 'post-backup-uid', chartId, 'assistant', '备份后新增AI回答',
      'deepseek', 'deepseek-chat', strategyId, '2026-06-08T10:00:00.000Z', 3
    );
    sqlite.prepare(
      'INSERT OR REPLACE INTO cleared_readings (owner_id, chart_id, cleared_at, sync_seq) VALUES (?, ?, ?, ?)'
    ).run(userId, chartId, '2026-06-02T00:00:00.000Z', 50);

    const mergeRestore = await reqJson(app, '/api/v1/admin/system-data/restore', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        confirm: 'RESTORE_CONFIRMED',
        mode: 'merge',
        dryRun: false,
        backup: backup.body
      })
    });
    expect(mergeRestore.status).toBe(200);

    const readingAfterMerge = sqlite.prepare(
      'SELECT strategy_version_id FROM readings WHERE owner_id = ? AND chart_id = ?'
    ).get(userId, chartId) as { strategy_version_id: number | null };
    expect(readingAfterMerge.strategy_version_id).toBe(strategyId);
    const interpretationsAfterMerge = sqlite.prepare(
      'SELECT client_uid, content, strategy_version_id FROM ai_interpretations WHERE owner_id = ? AND chart_id = ? ORDER BY id ASC'
    ).all(userId, chartId) as Array<{ client_uid: string; content: string; strategy_version_id: number | null }>;
    expect(interpretationsAfterMerge.map((r) => r.content)).toEqual(['备份前AI回答', '备份后新增AI回答']);
    expect(interpretationsAfterMerge.every((r) => Number(r.strategy_version_id) === strategyId)).toBe(true);
    const verificationAfterMerge = sqlite.prepare(
      'SELECT user_notes FROM verifications WHERE owner_id = ? AND chart_id = ?'
    ).get(userId, chartId) as { user_notes: string } | undefined;
    expect(verificationAfterMerge?.user_notes).toBe('备份后新增验卦');
    expect(sqlite.prepare(
      'SELECT 1 FROM cleared_readings WHERE owner_id = ? AND chart_id = ?'
    ).get(userId, chartId)).toBeUndefined();

    // Replace mode must clear cleared_readings so the restored live reading and sync tombstones never contradict.
    sqlite.prepare(
      'INSERT OR REPLACE INTO cleared_readings (owner_id, chart_id, cleared_at, sync_seq) VALUES (?, ?, ?, ?)'
    ).run(userId, chartId, '2026-06-20T00:00:00.000Z', 999999);
    const replaceRestore = await reqJson(app, '/api/v1/admin/system-data/restore', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        confirm: 'RESTORE_CONFIRMED',
        mode: 'replace',
        dryRun: false,
        backup: backup.body
      })
    });
    expect(replaceRestore.status).toBe(200);
    const rowsCleared = sqlite.prepare(
      "SELECT chart_id FROM cleared_readings WHERE owner_id = ? AND owner_id NOT LIKE 'guest_%'"
    ).all(userId);
    expect(rowsCleared).toEqual([]);
    const rowsReadings = sqlite.prepare(
      'SELECT chart_id, deleted_at, strategy_version_id FROM readings WHERE owner_id = ?'
    ).all(userId) as Array<{ chart_id: string; deleted_at: string | null; strategy_version_id: number | null }>;
    expect(rowsReadings).toHaveLength(1);
    expect(rowsReadings[0]?.chart_id).toBe(chartId);
    expect(rowsReadings[0]?.deleted_at).toBeNull();
    expect(rowsReadings[0]?.strategy_version_id).toBe(strategyId);

    const freshPull = await reqJson(app, '/api/v1/sync/push-pull', {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({
        protocolVersion: SYNC_PROTOCOL_VERSION,
        cursor: 0,
        deviceId: 'fresh-device-after-replace',
        changes: { readings: [], verifications: [], interpretations: [], strategies: [], aiConfigs: [] }
      })
    });
    expect(freshPull.status).toBe(200);
    const freshResponse = SyncPushPullResponseSchema.parse(freshPull.body);
    expect(freshResponse.changes.readings.some(
      (r) => r.chartId === chartId && r.deletedAt === null && r.question === '备份恢复关联保留测试'
    )).toBe(true);
    expect(freshResponse.tombstones.some(
      (t) => t.entity === 'readings' && t.key === chartId && t.cleared === true
    )).toBe(false);
  });

  it('returns 400/413 rather than 500 for oversized sync arrays/strings, unsafe baseUrl, and malformed cursor', async () => {
    const { app } = spawnApp();
    const reg = await reqJson(app, '/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username: 'sync_limits', password: 'Password123' })
    });
    const headers = { Authorization: `Bearer ${String(reg.body.token)}` };

    const oversizedTombstones = await reqJson(app, '/api/v1/sync/push-pull', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        protocolVersion: SYNC_PROTOCOL_VERSION,
        cursor: 0,
        deviceId: 'dev-limits',
        changes: { readings: [], verifications: [], interpretations: [], strategies: [], aiConfigs: [] },
        tombstones: Array.from({ length: 20001 }, (_, i) => ({
          entity: 'readings',
          key: `k${i}`,
          deletedAt: '2026-01-01T00:00:00.000Z'
        }))
      })
    });
    expect([400, 413]).toContain(oversizedTombstones.status);

    const unsafeBaseUrl = await reqJson(app, '/api/v1/sync/push-pull', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        protocolVersion: SYNC_PROTOCOL_VERSION,
        cursor: 0,
        deviceId: 'dev-limits',
        changes: {
          readings: [],
          verifications: [],
          interpretations: [],
          strategies: [],
          aiConfigs: [{
            name: '坏渠道',
            provider: 'custom',
            baseUrl: 'http://169.254.169.254/latest/meta-data',
            hasApiKey: false,
            model: 'm',
            contextWindow: 32768,
            reasoningEffort: 'auto',
            isActive: true,
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
            deletedAt: null
          }]
        }
      })
    });
    expect([400, 413]).toContain(unsafeBaseUrl.status);

    const oversizedContent = await reqJson(app, '/api/v1/sync/push-pull', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        protocolVersion: SYNC_PROTOCOL_VERSION,
        cursor: 0,
        deviceId: 'dev-limits',
        changes: {
          readings: [],
          verifications: [],
          interpretations: [{
            clientUid: 'uid-oversized-content',
            chartId: 'chart-limits',
            role: 'assistant',
            content: 'x'.repeat(1_000_001),
            providerName: 'p',
            model: 'm',
            strategyVersion: null,
            promptSnapshot: null,
            usage: null,
            createdAt: '2026-01-01T00:00:00.000Z'
          }],
          strategies: [],
          aiConfigs: []
        }
      })
    });
    expect([400, 413]).toContain(oversizedContent.status);

    const badCursor = await reqJson(app, '/api/v1/sync/preflight?cursor=0x10', { headers });
    expect(badCursor.status).toBe(400);
    const goodPreflight = await reqJson(app, '/api/v1/sync/preflight?cursor=0', { headers });
    expect(goodPreflight.status).toBe(200);
  });
});
