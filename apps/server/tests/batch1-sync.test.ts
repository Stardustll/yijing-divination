import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_STRATEGY_CONFIG,
  SYNC_PROTOCOL_VERSION,
  SyncPushPullResponseSchema,
  type SyncAiConfigPayload,
  type SyncReadingPayload,
  type SyncStrategyPayload
} from '@yijing/contracts';
import {
  MemoryLocalRepository,
  ServerSyncEngine,
  computeRecordContentHashSync,
  type LocalRepository
} from '@yijing/sync';
import { createServerApp, type ServerAppInstance } from '../src/app.js';

const apps: ServerAppInstance[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  while (apps.length > 0) apps.pop()?.close();
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function spawnApp(dbPath = ':memory:'): ServerAppInstance {
  const inst = createServerApp({
    dbPath,
    keyring: false,
    masterKey: 'batch1-sync-master-key-abcdef123456',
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

async function registerUser(app: ServerAppInstance['app'], username: string): Promise<{ token: string; userId: string }> {
  const reg = await reqJson(app, '/api/v1/auth/register', {
    method: 'POST',
    body: JSON.stringify({ username, password: 'Password123' })
  });
  expect(reg.status).toBe(200);
  return { token: String(reg.body.token), userId: String((reg.body.user as Record<string, unknown>).id) };
}

function makeReading(chartId: string, question: string, updatedAt: string, overrides: Partial<SyncReadingPayload> = {}): SyncReadingPayload {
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


function makeAiConfig(overrides: Partial<SyncAiConfigPayload> = {}): SyncAiConfigPayload {
  return {
    name: 'Batch1 AI',
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: 'sk-batch1-plain-key',
    hasApiKey: true,
    model: 'deepseek-chat',
    contextWindow: 131072,
    reasoningEffort: 'auto',
    isActive: true,
    createdAt: '2026-06-01T10:00:00.000Z',
    updatedAt: '2026-06-01T10:00:00.000Z',
    deletedAt: null,
    ...overrides
  };
}

function makeStrategy(version: number, name: string, updatedAt: string): SyncStrategyPayload {
  return {
    version,
    name,
    isActive: version === 1,
    config: structuredClone(DEFAULT_STRATEGY_CONFIG),
    changeSummary: 'summary',
    rationale: 'rationale',
    evidenceChartIds: [],
    createdBy: 'system',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt
  };
}

function makeEngine(
  repo: LocalRepository,
  app: ServerAppInstance['app'],
  token: string,
  options: { serverUrl?: string; includeAiKeys?: boolean; maxBatchBytes?: number } = {}
): ServerSyncEngine {
  return new ServerSyncEngine({
    repository: repo,
    serverUrl: options.serverUrl ?? 'http://127.0.0.1:8788',
    authToken: token,
    includeAiKeys: options.includeAiKeys ?? true,
    maxBatchBytes: options.maxBatchBytes,
    fetch: createServerFetch(app),
    maxRetries: 0
  });
}

describe('Batch 1 sync server E2E invariants', () => {
  it('both conflict converges to exactly two copies across repeated syncs and a fresh device', async () => {
    const { app } = spawnApp();
    const { token } = await registerUser(app, 'b1_both');
    const repoA = new MemoryLocalRepository({ ownerId: 'b1-both-a', deviceId: 'dev-a' });
    const repoB = new MemoryLocalRepository({ ownerId: 'b1-both-b', deviceId: 'dev-b' });
    const repoC = new MemoryLocalRepository({ ownerId: 'b1-both-c', deviceId: 'dev-c' });
    await repoA.init();
    await repoB.init();
    await repoC.init();
    const syncA = makeEngine(repoA, app, token);
    const syncB = makeEngine(repoB, app, token);
    const syncC = makeEngine(repoC, app, token);

    await repoA.upsertReading(makeReading('both-1', 'A 初始版本', '2026-06-01T10:00:00.000Z'));
    await syncA.sync();
    await syncB.sync();
    await repoB.upsertReading(makeReading('both-1', 'B 版本', '2026-06-01T11:00:00.000Z'));
    await syncB.sync();
    await repoA.upsertReading(makeReading('both-1', 'A 分支保留版本', '2026-06-01T12:00:00.000Z'));
    const resA = await syncA.sync({
      conflictDecisions: [{ entity: 'readings', key: 'both-1', decision: 'both' }]
    });
    expect(resA.mergeResult.duplicatedKeys).toHaveLength(1);
    const duplicated = resA.mergeResult.duplicatedKeys[0]!;
    expect(duplicated.entity).toBe('readings');
    expect(duplicated.originalKey).toBe('both-1');
    expect(duplicated.copyKey).not.toBe('both-1');
    expect(duplicated.copyKey.length).toBeLessThanOrEqual(64);

    await syncB.sync();
    await syncA.sync();
    await syncB.sync();
    await syncC.sync();
    for (const repo of [repoA, repoB, repoC]) {
      const rows = await repo.listReadings();
      const forChart = rows.filter((r) => r.chartId === 'both-1' || r.chartId === duplicated.copyKey);
      expect(forChart).toHaveLength(2);
      expect(new Set(forChart.map((r) => r.chartId)).size).toBe(2);
      expect(forChart.map((r) => r.question).sort()).toEqual(['A 分支保留版本', 'B 版本'].sort());
    }
    expect((await repoA.listDirtyChanges())).toHaveLength(0);
    expect((await repoB.listDirtyChanges())).toHaveLength(0);
  });

  it('bounds both copy IDs to <=64 for 56/57/63/64 chart ids and fresh pulls still parse', async () => {
    const { app } = spawnApp();
    const { token } = await registerUser(app, 'b1_long');
    const repoA = new MemoryLocalRepository({ ownerId: 'b1-long-a', deviceId: 'dev-long-a' });
    const repoB = new MemoryLocalRepository({ ownerId: 'b1-long-b', deviceId: 'dev-long-b' });
    const repoC = new MemoryLocalRepository({ ownerId: 'b1-long-c', deviceId: 'dev-long-c' });
    for (const repo of [repoA, repoB, repoC]) await repo.init();
    const syncA = makeEngine(repoA, app, token);
    const syncB = makeEngine(repoB, app, token);
    const syncC = makeEngine(repoC, app, token);

    const ids = [56, 57, 63, 64].map((len, index) => `${String.fromCharCode(65 + index)}`.repeat(len));
    for (const id of ids) {
      await repoA.upsertReading(makeReading(id, `A ${id.length}`, '2026-06-01T10:00:00.000Z'));
    }
    await syncA.sync();
    for (const id of ids) {
      await repoB.upsertReading(makeReading(id, `B ${id.length}`, '2026-06-01T11:00:00.000Z'));
    }
    const resB = await syncB.sync({
      conflictDecisions: ids.map((id) => ({ entity: 'readings' as const, key: id, decision: 'both' as const }))
    });
    expect(resB.mergeResult.duplicatedKeys).toHaveLength(4);
    for (const dup of resB.mergeResult.duplicatedKeys) {
      expect(dup.copyKey.length).toBeLessThanOrEqual(64);
    }
    await syncA.sync();
    await syncC.sync();
    const cRows = await repoC.listReadings();
    expect(cRows).toHaveLength(8);
    expect(cRows.every((r) => r.chartId.length <= 64)).toBe(true);
    for (const row of cRows) {
      if (ids.includes(row.chartId)) continue;
      expect(row.chart.chartId).toBe(row.chartId);
    }
    const pc = await syncC.preflight();
    expect(pc.conflicts).toHaveLength(0);
  });

  it('migrates legacy overlong chartId rows on server startup with child references intact', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'yijing-b1-migrate-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'server.db');
    const app1 = spawnApp(dbPath);
    const { token, userId } = await registerUser(app1.app, 'b1_migrate');
    const oldId = 'M'.repeat(70);
    const sqlite = app1.db.client.sqlite;
    sqlite.prepare(`INSERT INTO readings (
      chart_id, owner_id, created_at, updated_at, deleted_at, sync_seq, mode, method,
      question, category_id, category_name, ben_name, bian_name, chart_json, rule_summary, strategy_version_id
    ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`).run(
      oldId, userId, '2026-06-01T10:00:00.000Z', '2026-06-01T10:00:00.000Z', 10,
      'liuyao', 'coins', '超长ID历史记录', 'general', '综合占问', '乾为天', '',
      JSON.stringify({ chartId: oldId }), '摘要'
    );
    sqlite.prepare(`INSERT INTO verifications (
      chart_id, owner_id, outcome, accuracy_score, timing_match, actual_event,
      feedback_tags_json, user_notes, created_at, updated_at, deleted_at, sync_seq
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`).run(
      oldId, userId, 'accurate', 5, 'exact', '应验', '["用神准确"]', '历史验卦',
      '2026-06-01T10:00:00.000Z', '2026-06-01T10:00:00.000Z', 10
    );
    sqlite.prepare(`INSERT INTO ai_interpretations (
      owner_id, client_uid, chart_id, role, content, provider_name, model,
      strategy_version_id, prompt_snapshot, usage_json, created_at, sync_seq
    ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`).run(
      userId, 'uid-migrate', oldId, 'assistant', '历史解读', 'deepseek', 'deepseek-chat',
      '2026-06-01T10:00:00.000Z', 10
    );
    sqlite.prepare('INSERT INTO sync_sequences (owner_id, last_seq) VALUES (?, ?) ON CONFLICT(owner_id) DO UPDATE SET last_seq = 10')
      .run(userId, 10);
    app1.close();
    apps.pop();

    const app2 = spawnApp(dbPath);
    const login = await reqJson(app2.app, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ account: 'b1_migrate', password: 'Password123' })
    });
    expect(login.status).toBe(200);
    const headers = { Authorization: `Bearer ${String(login.body.token)}` };
    const pull = await reqJson(app2.app, '/api/v1/sync/push-pull', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        protocolVersion: SYNC_PROTOCOL_VERSION,
        cursor: 0,
        deviceId: 'fresh-after-migrate',
        changes: { readings: [], verifications: [], interpretations: [], strategies: [], aiConfigs: [] }
      })
    });
    expect(pull.status).toBe(200);
    const parsed = SyncPushPullResponseSchema.parse(pull.body);
    expect(parsed.changes.readings).toHaveLength(1);
    const migrated = parsed.changes.readings[0]!;
    expect(migrated.chartId.length).toBeLessThanOrEqual(64);
    expect(migrated.chartId).not.toBe(oldId);
    expect(migrated.chartId.startsWith('M'.repeat(51))).toBe(true);
    expect(migrated.chart.chartId).toBe(migrated.chartId);
    expect(parsed.changes.verifications[0]?.chartId).toBe(migrated.chartId);
    expect(parsed.changes.interpretations[0]?.chartId).toBe(migrated.chartId);
    expect(token.length).toBeGreaterThan(0);
  });

  it('converges same-millisecond conflicts deterministically and preflight reports zero everywhere', async () => {
    const { app } = spawnApp();
    const { token } = await registerUser(app, 'b1_tie');
    const repoA = new MemoryLocalRepository({ ownerId: 'b1-tie-a', deviceId: 'dev-tie-a' });
    const repoB = new MemoryLocalRepository({ ownerId: 'b1-tie-b', deviceId: 'dev-tie-b' });
    const repoC = new MemoryLocalRepository({ ownerId: 'b1-tie-c', deviceId: 'dev-tie-c' });
    for (const repo of [repoA, repoB, repoC]) await repo.init();
    const syncA = makeEngine(repoA, app, token);
    const syncB = makeEngine(repoB, app, token);
    const syncC = makeEngine(repoC, app, token);

    await repoA.upsertReading(makeReading('tie-1', '初始', '2026-06-01T10:00:00.000Z'));
    await syncA.sync();
    await syncB.sync();

    const same = '2026-06-01T12:00:00.000Z';
    await repoA.upsertReading(makeReading('tie-1', 'A 同毫秒版本', same));
    await repoB.upsertReading(makeReading('tie-1', 'B 同毫秒版本', same));
    await syncA.sync();
    await syncB.sync();
    await syncA.sync();
    await syncC.sync();

    const expectedQuestion = (await repoA.getReading('tie-1'))?.question;
    expect(expectedQuestion).toBeTruthy();
    expect((await repoB.getReading('tie-1'))?.question).toBe(expectedQuestion);
    expect((await repoC.getReading('tie-1'))?.question).toBe(expectedQuestion);
    for (const repo of [repoA, repoB, repoC]) {
      expect(await repo.listDirtyChanges()).toHaveLength(0);
    }
    for (const engine of [syncA, syncB, syncC]) {
      const pf = await engine.preflight();
      expect(pf.conflicts).toHaveLength(0);
      expect(pf.toPushCount).toBe(0);
      expect(pf.toPullCount).toBe(0);
    }
  });

  it('converges 50/50 strategies both conflicts with server-assigned versions', async () => {
    const { app } = spawnApp();
    const { token } = await registerUser(app, 'b1_strat');
    const repoA = new MemoryLocalRepository({ ownerId: 'b1-strat-a', deviceId: 'dev-strat-a' });
    const repoB = new MemoryLocalRepository({ ownerId: 'b1-strat-b', deviceId: 'dev-strat-b' });
    await repoA.init();
    await repoB.init();
    const syncA = makeEngine(repoA, app, token);
    const syncB = makeEngine(repoB, app, token);

    for (let i = 0; i < 50; i += 1) {
      const pf = await syncA.preflight();
      const versions = pf.cloudKeys
        .filter((item) => item.entity === 'strategies')
        .map((item) => Number(item.key));
      const nextVersion = Math.max(0, ...versions) + 1;
      const t = `2026-07-01T10:${String(i).padStart(2, '0')}:00.000Z`;
      await repoA.upsertStrategy(makeStrategy(nextVersion, `策略A_${i}`, t));
      await syncA.sync();
      await syncB.sync();
      await repoB.upsertStrategy(makeStrategy(nextVersion, `策略B_${i}`, t));
      const resB = await syncB.sync({
        conflictDecisions: [{ entity: 'strategies', key: String(nextVersion), decision: 'both' }]
      });
      expect(resB.mergeResult.duplicatedKeys.some((d) => d.entity === 'strategies' && d.originalKey === String(nextVersion))).toBe(true);
      await syncA.sync();

      const aList = await repoA.listStrategies();
      const bList = await repoB.listStrategies();
      const serverKeys = (await syncA.preflight()).cloudKeys
        .filter((item) => item.entity === 'strategies')
        .map((item) => `${item.key}|${item.contentHash}`)
        .sort();
      const aKeys = aList
        .map((item) => `${item.version}|${computeRecordContentHashSync('strategies', item as unknown as Record<string, unknown>)}`)
        .sort();
      const bKeys = bList
        .map((item) => `${item.version}|${computeRecordContentHashSync('strategies', item as unknown as Record<string, unknown>)}`)
        .sort();
      expect(aKeys).toEqual(bKeys);
      expect(aKeys).toEqual(serverKeys);
      expect(aList.some((item) => item.name.includes('(本地副本)'))).toBe(false);
      expect(bList.some((item) => item.name.includes('(本地副本)'))).toBe(false);
    }
  });

  it('resets effective cursor on server URL change without cursor regression and pulls full history', async () => {
    const { app } = spawnApp();
    const { token } = await registerUser(app, 'b1_switch');
    const repoA = new MemoryLocalRepository({ ownerId: 'b1-switch-a', deviceId: 'dev-switch-a' });
    const repoB = new MemoryLocalRepository({ ownerId: 'b1-switch-b', deviceId: 'dev-switch-b' });
    await repoA.init();
    await repoB.init();
    const engineA1 = makeEngine(repoA, app, token, { serverUrl: 'http://127.0.0.1:1111' });
    const engineB = makeEngine(repoB, app, token);
    await repoA.upsertReading(makeReading('switch-1', '旧服记录', '2026-06-01T10:00:00.000Z'));
    await engineA1.sync();
    expect((await repoA.getSyncState()).cursorServerUrl).toBe('http://127.0.0.1:1111');
    await repoB.upsertReading(makeReading('switch-2', '新服记录', '2026-06-01T11:00:00.000Z'));
    await engineB.sync();

    await repoA.updateSyncState({ cursor: 99999 });
    const engineA2 = makeEngine(repoA, app, token, { serverUrl: 'http://127.0.0.1:2222' });
    const res = await engineA2.sync();
    expect(res.cursor).toBeLessThan(99999);
    expect((await repoA.getSyncState()).cursorServerUrl).toBe('http://127.0.0.1:2222');
    expect((await repoA.getReading('switch-2'))?.question).toBe('新服记录');
  });

  it('keeps preflight at zero for includeAiKeys true/false clients and retains server key on metadata edits', async () => {
    const { app, db } = spawnApp();
    const { token } = await registerUser(app, 'b1_keys');
    const repoA = new MemoryLocalRepository({ ownerId: 'b1-keys-a', deviceId: 'dev-keys-a' });
    const repoB = new MemoryLocalRepository({ ownerId: 'b1-keys-b', deviceId: 'dev-keys-b' });
    const repoC = new MemoryLocalRepository({ ownerId: 'b1-keys-c', deviceId: 'dev-keys-c' });
    for (const repo of [repoA, repoB, repoC]) await repo.init();
    const syncA = makeEngine(repoA, app, token, { includeAiKeys: true });
    const syncB = makeEngine(repoB, app, token, { includeAiKeys: false });
    const syncC = makeEngine(repoC, app, token, { includeAiKeys: true });

    await repoA.upsertReading(makeReading('key-read-1', '带 Key 卦', '2026-06-01T10:00:00.000Z'));
    await repoA.upsertAiConfig(makeAiConfig());
    await syncA.sync();
    const serverRow = db.client.sqlite
      .prepare("SELECT api_key FROM ai_configs WHERE name = 'Batch1 AI'")
      .get() as { api_key: string };
    expect(serverRow.api_key.startsWith('enc:v1:')).toBe(true);

    await syncB.sync();
    expect((await repoB.getAiConfig('Batch1 AI'))?.apiKey).toBeUndefined();
    expect((await repoB.getAiConfig('Batch1 AI'))?.hasApiKey).toBe(true);
    await syncC.sync();
    expect((await repoC.getAiConfig('Batch1 AI'))?.apiKey).toBe('sk-batch1-plain-key');

    for (const engine of [syncA, syncB, syncC]) {
      const pf = await engine.preflight();
      expect(pf.toPushCount).toBe(0);
      expect(pf.toPullCount).toBe(0);
      expect(pf.conflicts).toHaveLength(0);
    }

    await repoB.upsertAiConfig({
      ...(await repoB.getAiConfig('Batch1 AI'))!,
      model: 'deepseek-reasoner',
      updatedAt: '2026-06-02T10:00:00.000Z'
    });
    await syncB.sync();
    await syncA.sync();
    await syncC.sync();
    const preserved = db.client.sqlite
      .prepare("SELECT api_key, model FROM ai_configs WHERE name = 'Batch1 AI'")
      .get() as { api_key: string; model: string };
    expect(preserved.model).toBe('deepseek-reasoner');
    expect(preserved.api_key.startsWith('enc:v1:')).toBe(true);
    expect((await repoC.getAiConfig('Batch1 AI'))?.apiKey).toBe('sk-batch1-plain-key');
    for (const engine of [syncA, syncB, syncC]) {
      const pf = await engine.preflight();
      expect(pf.toPushCount + pf.toPullCount + pf.conflicts.length).toBe(0);
    }
  });

  it('isolates 400 poison records in multi-batch sync while persisting legal records and retaining poison dirty', async () => {
    const { app, db } = spawnApp();
    const { token } = await registerUser(app, 'b1_poison');
    const repo = new MemoryLocalRepository({ ownerId: 'b1-poison', deviceId: 'dev-poison' });
    await repo.init();
    const engine = makeEngine(repo, app, token, { maxBatchBytes: 2000 });
    const poisonId = 'P'.repeat(65);
    await repo.upsertReading(makeReading('poison-valid-1', '合法一', '2026-06-01T10:00:00.000Z', {
      ruleSummary: '甲'.repeat(220)
    }));
    await repo.upsertReading(makeReading(poisonId, '毒记录', '2026-06-01T10:01:00.000Z'));
    await repo.upsertReading(makeReading('poison-valid-2', '合法二', '2026-06-01T10:02:00.000Z', {
      ruleSummary: '乙'.repeat(220)
    }));
    await repo.upsertReading(makeReading('poison-valid-3', '合法三', '2026-06-01T10:03:00.000Z', {
      ruleSummary: '丙'.repeat(220)
    }));
    const res = await engine.sync();
    expect(res.rejectedKeys.some((item) => item.entity === 'readings' && item.key === poisonId)).toBe(true);
    expect(res.rejectedKeys.find((item) => item.key === poisonId)?.status).toBe(400);
    const validIds = ['poison-valid-1', 'poison-valid-2', 'poison-valid-3'];
    const serverRows = db.client.sqlite
      .prepare("SELECT chart_id FROM readings WHERE owner_id = (SELECT id FROM users WHERE username = 'b1_poison')")
      .all() as Array<{ chart_id: string }>;
    expect(serverRows.map((r) => r.chart_id).sort()).toEqual(validIds.sort());
    const dirty = await repo.listDirtyChanges();
    expect(dirty.some((entry) => entry.key === poisonId)).toBe(true);
    expect(dirty.some((entry) => validIds.includes(entry.key))).toBe(false);
    expect((await repo.getSyncState()).cursor).toBeGreaterThan(0);
  });

  it('preserves SyncHttpError code/details on non-retryable 401', async () => {
    const { app } = spawnApp();
    const { token } = await registerUser(app, 'b1_err');
    const repo = new MemoryLocalRepository({ ownerId: 'b1-err', deviceId: 'dev-err' });
    await repo.init();
    const engine = new ServerSyncEngine({
      repository: repo,
      serverUrl: 'http://127.0.0.1:8788',
      authToken: token,
      maxRetries: 0,
      fetch: async () => new Response(JSON.stringify({
        error: '未授权',
        code: 'UNAUTHORIZED',
        details: { reason: 'session-expired' }
      }), { status: 401, headers: { 'Content-Type': 'application/json' } })
    });
    await expect(engine.sync()).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
      details: { reason: 'session-expired' }
    });
  });

  it('does not rewrite local-decision updatedAt to server wall clock, so a slow-clock device can edit again', async () => {
    const { app, db } = spawnApp();
    const { token } = await registerUser(app, 'b1_slow');
    const repoA = new MemoryLocalRepository({ ownerId: 'b1-slow-a', deviceId: 'dev-slow-a' });
    const repoB = new MemoryLocalRepository({ ownerId: 'b1-slow-b', deviceId: 'dev-slow-b' });
    await repoA.init();
    await repoB.init();
    const syncA = makeEngine(repoA, app, token);
    const syncB = makeEngine(repoB, app, token);

    await repoA.upsertReading(makeReading('slow-1', '初始慢时钟', '2026-01-01T00:00:00.000Z'));
    await syncA.sync();
    await syncB.sync();
    await repoB.upsertReading(makeReading('slow-1', 'B 较快修改', '2026-01-01T00:05:00.000Z'));
    await syncB.sync();
    await repoA.upsertReading(makeReading('slow-1', 'A 慢时钟选择本地', '2026-01-01T00:04:00.000Z'));
    await syncA.sync({
      conflictDecisions: [{ entity: 'readings', key: 'slow-1', decision: 'local' }]
    });
    const rowAfterLocal = db.client.sqlite
      .prepare("SELECT question, updated_at FROM readings WHERE chart_id = 'slow-1'")
      .get() as { question: string; updated_at: string };
    expect(rowAfterLocal.question).toBe('A 慢时钟选择本地');
    expect(rowAfterLocal.updated_at).not.toMatch(/^2026-12/);
    expect(rowAfterLocal.updated_at >= '2026-01-01T00:05:00.000Z' && rowAfterLocal.updated_at < '2026-01-02').toBe(true);

    await repoA.upsertReading(makeReading('slow-1', 'A 慢时钟后续编辑', '2026-01-01T00:06:00.000Z'));
    await syncA.sync();
    const rowAfterEdit = db.client.sqlite
      .prepare("SELECT question, updated_at FROM readings WHERE chart_id = 'slow-1'")
      .get() as { question: string; updated_at: string };
    expect(rowAfterEdit.question).toBe('A 慢时钟后续编辑');
    expect(rowAfterEdit.updated_at).toBe('2026-01-01T00:06:00.000Z');
  });

  it('keeps same-millisecond interpretations and server soft-deleted reading interpretations without hard deletion', async () => {
    const { app, db } = spawnApp();
    const { token } = await registerUser(app, 'b1_soft');
    const repoA = new MemoryLocalRepository({ ownerId: 'b1-soft-a', deviceId: 'dev-soft-a' });
    const repoB = new MemoryLocalRepository({ ownerId: 'b1-soft-b', deviceId: 'dev-soft-b' });
    await repoA.init();
    await repoB.init();
    const syncA = makeEngine(repoA, app, token);
    const syncB = makeEngine(repoB, app, token);

    await repoA.upsertReading(makeReading('soft-1', '软删卦', '2026-06-01T10:00:00.000Z'));
    const sameCreated = '2026-06-01T10:05:00.000Z';
    await repoA.upsertInterpretation({
      clientUid: 'uid-soft-1',
      chartId: 'soft-1',
      role: 'user',
      content: '同毫秒消息一',
      providerName: 'p',
      model: 'm',
      strategyVersion: null,
      promptSnapshot: null,
      usage: null,
      createdAt: sameCreated
    });
    await repoA.upsertInterpretation({
      clientUid: 'uid-soft-2',
      chartId: 'soft-1',
      role: 'user',
      content: '同毫秒消息二',
      providerName: 'p',
      model: 'm',
      strategyVersion: null,
      promptSnapshot: null,
      usage: null,
      createdAt: sameCreated
    });
    await syncA.sync();
    const countAfterPush = db.client.sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM ai_interpretations WHERE chart_id = 'soft-1'")
      .get() as { cnt: number };
    expect(countAfterPush.cnt).toBe(2);

    await syncB.sync();
    expect((await repoB.listInterpretations('soft-1')).map((item) => item.clientUid).sort()).toEqual(['uid-soft-1', 'uid-soft-2']);

    await repoA.deleteReading('soft-1', '2026-06-02T10:00:00.000Z');
    await syncA.sync();
    const rowsAfterSoftDelete = db.client.sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM ai_interpretations WHERE chart_id = 'soft-1'")
      .get() as { cnt: number };
    expect(rowsAfterSoftDelete.cnt).toBe(2);
    const repoC = new MemoryLocalRepository({ ownerId: 'b1-soft-c', deviceId: 'dev-soft-c' });
    await repoC.init();
    const syncC = makeEngine(repoC, app, token);
    await syncC.sync();
    expect(await repoC.listInterpretations('soft-1')).toHaveLength(0);
    expect((await repoC.getReading('soft-1'))?.deletedAt).toBe('2026-06-02T10:00:00.000Z');
  });

  it('reports tombstones without server rows as accepted so client dirty tombstones clear', async () => {
    const { app } = spawnApp();
    const { token } = await registerUser(app, 'b1_ghost');
    const repo = new MemoryLocalRepository({ ownerId: 'b1-ghost', deviceId: 'dev-ghost' });
    await repo.init();
    const engine = makeEngine(repo, app, token);
    const tombstones = [
      { entity: 'readings' as const, key: 'ghost-reading', deletedAt: '2026-06-03T10:00:00.000Z' },
      { entity: 'verifications' as const, key: 'ghost-verification', deletedAt: '2026-06-03T10:00:00.000Z' },
      { entity: 'aiConfigs' as const, key: 'ghost-config', deletedAt: '2026-06-03T10:00:00.000Z' }
    ];
    for (const tomb of tombstones) {
      await repo.upsertTombstone(tomb, { markDirty: true });
    }
    const res = await engine.sync();
    expect(res.rejectedKeys).toHaveLength(0);
    expect(await repo.listDirtyChanges()).toHaveLength(0);

    const direct = await reqJson(app, '/api/v1/sync/push-pull', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        protocolVersion: SYNC_PROTOCOL_VERSION,
        cursor: 0,
        deviceId: 'dev-ghost-direct',
        changes: { readings: [], verifications: [], interpretations: [], strategies: [], aiConfigs: [] },
        tombstones
      })
    });
    expect(direct.status).toBe(200);
    const accepted = (direct.body.report as { acceptedKeys: Array<{ entity: string; key: string }> }).acceptedKeys;
    expect(accepted.map((item) => `${item.entity}:${item.key}`).sort()).toEqual([
      'aiConfigs:ghost-config',
      'readings:ghost-reading',
      'verifications:ghost-verification'
    ]);
  });
});

