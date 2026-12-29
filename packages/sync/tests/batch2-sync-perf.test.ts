import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import type {
  SyncAiConfigPayload,
  SyncInterpretationPayload,
  SyncReadingPayload,
  SyncVerificationPayload
} from '@yijing/contracts';
import {
  CloudPreconditionError,
  CloudSyncEngine,
  MemoryLocalRepository,
  SqlLocalRepository,
  mergeSyncChanges,
  type CloudBlobStore,
  type CloudGetResult,
  type CloudObjectEntry,
  type CloudPutOptions,
  type CloudPutResult,
  type LocalRepository,
  type SqlExecutor,
  type SqlParam
} from '../src/index.js';

/**
 * Node 22 node:sqlite executor that counts executed statements and returned rows per query.
 */
interface CountingExecutor extends SqlExecutor {
  stats: { queries: number; executes: number; rows: number; maxRowsPerQuery: number };
  reset(): void;
}

/**
 * Create a counting SQLite executor around a real `node:sqlite` database.
 *
 * @param db Open DatabaseSync handle.
 * @returns Executor plus query/row statistics.
 */
function createCountingExecutor(db: DatabaseSync): CountingExecutor {
  const stats = { queries: 0, executes: 0, rows: 0, maxRowsPerQuery: 0 };
  return {
    stats,
    reset() {
      stats.queries = 0;
      stats.executes = 0;
      stats.rows = 0;
      stats.maxRowsPerQuery = 0;
    },
    query<T = Record<string, unknown>>(sql: string, params: readonly SqlParam[] = []): T[] {
      const rows = db.prepare(sql).all(...params) as T[];
      stats.queries += 1;
      stats.rows += rows.length;
      stats.maxRowsPerQuery = Math.max(stats.maxRowsPerQuery, rows.length);
      return rows;
    },
    execute(sql: string, params: readonly SqlParam[] = []) {
      const result = db.prepare(sql).run(...params);
      stats.executes += 1;
      return { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid };
    }
  };
}

/**
 * Build a minimal reading payload for pagination and merge tests.
 *
 * @param chartId Reading chart id.
 * @param overrides Partial field overrides.
 * @returns Complete reading payload.
 */
function makeReading(chartId: string, overrides: Partial<SyncReadingPayload> = {}): SyncReadingPayload {
  return {
    chartId,
    createdAt: '2026-06-01T08:00:00.000Z',
    updatedAt: '2026-06-01T08:00:00.000Z',
    deletedAt: null,
    mode: 'liuyao',
    method: 'coins',
    question: `问题 ${chartId}`,
    categoryId: 'general',
    categoryName: '综合占问',
    benName: '乾为天',
    bianName: '',
    ruleSummary: '测试摘要',
    strategyVersion: 1,
    chart: { chartId, lines: [7, 7, 7, 7, 7, 7] },
    ...overrides
  };
}

/**
 * Build a minimal verification payload.
 *
 * @param chartId Parent reading chart id.
 * @param overrides Partial field overrides.
 * @returns Complete verification payload.
 */
function makeVerification(chartId: string, overrides: Partial<SyncVerificationPayload> = {}): SyncVerificationPayload {
  return {
    chartId,
    outcome: 'accurate',
    accuracyScore: 5,
    timingMatch: 'exact',
    actualEvent: '如期发生',
    feedbackTags: ['应期准确'],
    userNotes: '验证备注',
    createdAt: '2026-06-02T08:00:00.000Z',
    updatedAt: '2026-06-02T08:00:00.000Z',
    deletedAt: null,
    ...overrides
  };
}

/**
 * Build a minimal interpretation payload.
 *
 * @param clientUid Stable interpretation uid.
 * @param chartId Parent reading chart id.
 * @param overrides Partial field overrides.
 * @returns Complete interpretation payload.
 */
function makeInterpretation(
  clientUid: string,
  chartId: string,
  overrides: Partial<SyncInterpretationPayload> = {}
): SyncInterpretationPayload {
  return {
    clientUid,
    chartId,
    role: 'assistant',
    content: `解读正文 ${clientUid}`,
    providerName: 'DeepSeek',
    model: 'deepseek-chat',
    strategyVersion: 1,
    promptSnapshot: null,
    usage: null,
    createdAt: '2026-06-03T08:00:00.000Z',
    ...overrides
  };
}

/**
 * Build a minimal AI config payload.
 *
 * @param name Config name.
 * @returns Complete AI config payload.
 */
function makeAiConfig(name: string): SyncAiConfigPayload {
  return {
    name,
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: 'sk-test-key',
    hasApiKey: true,
    model: 'deepseek-chat',
    contextWindow: 131072,
    reasoningEffort: 'auto',
    isActive: true,
    createdAt: '2026-06-04T08:00:00.000Z',
    updatedAt: '2026-06-04T08:00:00.000Z',
    deletedAt: null
  };
}

/**
 * In-memory CloudBlobStore for cloud sync cache tests.
 */
class MemoryCloudStore implements CloudBlobStore {
  readonly objects = new Map<string, { body: string; etag: string }>();
  private counter = 0;
  readonly targetKey?: string;

  constructor(targetKey?: string) {
    this.targetKey = targetKey;
  }

  async ensureLayout(): Promise<void> {}

  async getObject(relativePath: string): Promise<CloudGetResult | null> {
    const found = this.objects.get(relativePath);
    return found ? { body: found.body, etag: found.etag } : null;
  }

  async putObject(relativePath: string, body: string | Uint8Array, options: CloudPutOptions = {}): Promise<CloudPutResult> {
    const existing = this.objects.get(relativePath);
    if (options.ifNoneMatch === '*' && existing) throw new CloudPreconditionError();
    if (options.ifMatch && existing?.etag !== options.ifMatch) throw new CloudPreconditionError();
    const text = typeof body === 'string' ? body : new TextDecoder().decode(body);
    const etag = `"etag-${++this.counter}"`;
    this.objects.set(relativePath, { body: text, etag });
    return { etag };
  }

  async deleteObject(relativePath: string): Promise<void> {
    this.objects.delete(relativePath);
  }

  async listObjects(prefix: string): Promise<CloudObjectEntry[]> {
    return [...this.objects.entries()]
      .filter(([path]) => path.startsWith(prefix))
      .map(([path, value]) => ({ path, etag: value.etag }));
  }
}

describe('Batch 2 sync performance & merge convergence (SYN-19 / SYN-20 / SYN-29)', () => {
  it('SYN-19: SQL listReadings pushes LIMIT/OFFSET to SQL and only parses page rows', async () => {
    const db = new DatabaseSync(':memory:');
    const executor = createCountingExecutor(db);
    const repo = new SqlLocalRepository(executor, { ownerId: 'page-sql', deviceId: 'dev-page-sql' });
    const memory = new MemoryLocalRepository({ ownerId: 'page-mem', deviceId: 'dev-page-mem' });
    await repo.init();
    await memory.init();

    // Mixed createdAt, with ties at the same timestamp to exercise the chartId ASC tie-break.
    for (let i = 0; i < 60; i += 1) {
      const reading = makeReading(`chart-${String(i).padStart(3, '0')}`, {
        createdAt: `2026-06-${String(Math.floor(i / 3) % 28 + 1).padStart(2, '0')}T08:00:00.000Z`,
        mode: i % 3 === 0 ? 'meihua' : 'liuyao',
        categoryId: i % 2 === 0 ? 'career' : 'general',
        question: `第 ${i} 卦 关键词${i % 7}`
      });
      await repo.upsertReading(reading, { markDirty: false });
      await memory.upsertReading(reading, { markDirty: false });
    }

    const full = await repo.listReadings();
    expect(full).toHaveLength(60);
    // createdAt DESC with chartId ASC tie-break, identical to the Memory driver.
    expect(full.map((r) => r.chartId)).toEqual((await memory.listReadings()).map((r) => r.chartId));

    executor.reset();
    const parseSpy = vi.spyOn(JSON, 'parse');
    const page = await repo.listReadings({ limit: 20, offset: 0 });
    expect(page.map((r) => r.chartId)).toEqual(full.slice(0, 20).map((r) => r.chartId));
    // Only the 20 page rows were read (chart_json parsed) instead of all 60.
    expect(executor.stats.queries).toBe(1);
    expect(executor.stats.rows).toBe(20);
    expect(parseSpy).toHaveBeenCalledTimes(20);
    parseSpy.mockRestore();

    // Deep page and open-ended offset keep the full-order slice semantics.
    const deep = await repo.listReadings({ limit: 20, offset: 40 });
    expect(deep.map((r) => r.chartId)).toEqual(full.slice(40, 60).map((r) => r.chartId));
    const tail = await repo.listReadings({ offset: 50 });
    expect(tail.map((r) => r.chartId)).toEqual(full.slice(50).map((r) => r.chartId));
    const zero = await repo.listReadings({ limit: 0 });
    expect(zero).toEqual([]);

    // Paging across every page visits each reading exactly once.
    const seen: string[] = [];
    for (let offset = 0; offset < 60; offset += 7) {
      seen.push(...(await repo.listReadings({ limit: 7, offset })).map((r) => r.chartId));
    }
    expect(seen).toEqual(full.map((r) => r.chartId));
    expect(new Set(seen).size).toBe(60);

    // Filters stay pushed down and combine with pagination.
    const meihua = full.filter((r) => r.mode === 'meihua');
    expect((await repo.listReadings({ mode: 'meihua', limit: 5 })).map((r) => r.chartId))
      .toEqual(meihua.slice(0, 5).map((r) => r.chartId));
    const career = full.filter((r) => r.categoryId === 'career');
    expect((await repo.listReadings({ categoryId: 'career', limit: 4, offset: 4 })).map((r) => r.chartId))
      .toEqual(career.slice(4, 8).map((r) => r.chartId));

    // Search keeps exact JS `includes` semantics and only JSON.parses the returned page.
    const normalized = full.map((r) => ({
      chartId: r.chartId,
      hay: `${r.chartId} ${r.question} ${r.benName} ${r.bianName} ${r.categoryName} ${r.ruleSummary}`.toLowerCase()
    }));
    const expectedSearch = normalized.filter((r) => r.hay.includes('关键词3')).map((r) => r.chartId);
    executor.reset();
    const searchSpy = vi.spyOn(JSON, 'parse');
    const searched = await repo.listReadings({ search: '关键词3', limit: 5, offset: 0 });
    expect(searched.map((r) => r.chartId)).toEqual(expectedSearch.slice(0, 5));
    expect(searchSpy).toHaveBeenCalledTimes(5);
    searchSpy.mockRestore();
    // Candidate scan returned lightweight rows only; one batched page fetch completed the result.
    expect(executor.stats.queries).toBe(2);
    expect(executor.stats.rows).toBeGreaterThan(60);

    // includeDeleted filter and no-limit callers keep their full-list semantics.
    await repo.deleteReading('chart-000', '2026-06-20T08:00:00.000Z', { markDirty: false });
    expect((await repo.listReadings()).some((r) => r.chartId === 'chart-000')).toBe(false);
    const withDeleted = await repo.listReadings({ includeDeleted: true });
    expect(withDeleted.some((r) => r.chartId === 'chart-000')).toBe(true);
    expect(withDeleted).toHaveLength(60);
    db.close();
  });

  it('SYN-19: SQL exportDirtyChanges batches per-entity reads instead of per-entry point queries', async () => {
    const db = new DatabaseSync(':memory:');
    const executor = createCountingExecutor(db);
    const repo = new SqlLocalRepository(executor, { ownerId: 'dirty-sql', deviceId: 'dev-dirty-sql' });
    await repo.init();
    for (let i = 0; i < 20; i += 1) {
      await repo.upsertReading(makeReading(`d-${String(i).padStart(2, '0')}`));
      await repo.markDirty({
        entity: 'readings',
        key: `d-${String(i).padStart(2, '0')}`,
        updatedAt: '2026-06-01T08:00:00.000Z',
        deleted: false
      });
    }
    await repo.upsertInterpretation(makeInterpretation('uid-dirty-1', 'd-00'));
    await repo.upsertAiConfig(makeAiConfig('MainAI'));
    await repo.deleteReading('d-19', '2026-06-05T08:00:00.000Z');

    executor.reset();
    const snapshot = await repo.exportDirtyChanges({ includeAiKeys: true });
    expect(snapshot.changes.readings.map((r) => r.chartId).sort()).toEqual(
      Array.from({ length: 20 }, (_, i) => `d-${String(i).padStart(2, '0')}`)
    );
    expect(snapshot.changes.readings.find((r) => r.chartId === 'd-19')?.deletedAt).toBe('2026-06-05T08:00:00.000Z');
    expect(snapshot.changes.interpretations.map((i) => i.clientUid)).toEqual(['uid-dirty-1']);
    expect(snapshot.changes.aiConfigs.map((c) => c.name)).toEqual(['MainAI']);
    expect(snapshot.changes.aiConfigs[0]?.apiKey).toBe(makeAiConfig('MainAI').apiKey);
    expect(snapshot.tombstones.map((t) => t.key)).toEqual(['d-19']);
    // 1 dirty-list query + reads for 5 entity tables + 1 tombstone table: flat in dirty-queue size.
    expect(executor.stats.queries).toBeLessThanOrEqual(8);
    db.close();
  });

  it('SYN-20: incremental merge reads scale with the incoming batch, not the whole database', async () => {
    const db = new DatabaseSync(':memory:');
    const executor = createCountingExecutor(db);
    const repo = new SqlLocalRepository(executor, { ownerId: 'merge-budget', deviceId: 'dev-merge-budget' });
    await repo.init();
    for (let i = 0; i < 150; i += 1) {
      await repo.upsertReading(makeReading(`base-${String(i).padStart(3, '0')}`, {
        updatedAt: '2026-06-01T08:00:00.000Z'
      }), { markDirty: false });
    }
    for (let i = 0; i < 40; i += 1) {
      await repo.upsertInterpretation(makeInterpretation(`uid-base-${i}`, `base-${String(i).padStart(3, '0')}`), { markDirty: false });
    }

    // Merging one brand-new reading must not read every stored chart/interpretation.
    executor.reset();
    const incomingNew = makeReading('incoming-new', { updatedAt: '2026-06-10T08:00:00.000Z' });
    const merged = await mergeSyncChanges(repo, {
      changes: { readings: [incomingNew], verifications: [], interpretations: [], strategies: [], aiConfigs: [] }
    }, { markAppliedDirty: false });
    expect(merged.report.byEntity.readings).toMatchObject({ accepted: 1, pulled: 1, unchanged: 0 });
    expect(executor.stats.maxRowsPerQuery).toBeLessThanOrEqual(1);
    expect(executor.stats.rows).toBeLessThanOrEqual(3);

    // Merging previously stored records that are byte-identical reports unchanged and reads only them.
    const unchangedBatch = [0, 1, 2, 3, 4].map((i) => makeReading(`base-${String(i).padStart(3, '0')}`, {
      updatedAt: '2026-06-01T08:00:00.000Z'
    }));
    executor.reset();
    const noop = await mergeSyncChanges(repo, {
      changes: { readings: unchangedBatch, verifications: [], interpretations: [], strategies: [], aiConfigs: [] }
    }, { markAppliedDirty: false });
    expect(noop.report.byEntity.readings.unchanged).toBe(5);
    expect(noop.report.pulled).toBe(0);
    expect(executor.stats.maxRowsPerQuery).toBeLessThanOrEqual(1);
    expect(executor.stats.rows).toBeLessThanOrEqual(10);

    // A single new interpretation does not clone the stored conversation table.
    executor.reset();
    const mergedInterp = await mergeSyncChanges(repo, {
      changes: {
        readings: [], verifications: [],
        interpretations: [makeInterpretation('uid-brand-new', 'base-001')],
        strategies: [], aiConfigs: []
      }
    }, { markAppliedDirty: false });
    expect(mergedInterp.report.byEntity.interpretations).toMatchObject({ accepted: 1, pulled: 1 });
    expect(executor.stats.maxRowsPerQuery).toBeLessThanOrEqual(1);
    expect(executor.stats.rows).toBeLessThanOrEqual(2);

    // Re-merging the same interpretation is an idempotent no-op via primary-key point lookup.
    executor.reset();
    const deduped = await mergeSyncChanges(repo, {
      changes: {
        readings: [], verifications: [],
        interpretations: [makeInterpretation('uid-brand-new', 'base-001')],
        strategies: [], aiConfigs: []
      }
    }, { markAppliedDirty: false });
    expect(deduped.report.byEntity.interpretations.unchanged).toBe(1);
    expect(executor.stats.rows).toBeLessThanOrEqual(1);
    db.close();
  });

  it('SYN-20: Memory and SQL drivers converge to identical state and reports for the same mixed bundle', async () => {
    const db = new DatabaseSync(':memory:');
    const executor = createCountingExecutor(db);
    const sqlRepo = new SqlLocalRepository(executor, { ownerId: 'equiv-sql', deviceId: 'dev-equiv' });
    const memRepo = new MemoryLocalRepository({ ownerId: 'equiv-mem', deviceId: 'dev-equiv' });
    const repos: LocalRepository[] = [sqlRepo, memRepo];

    for (const repo of repos) {
      await repo.init();
      await repo.upsertReading(makeReading('shared', { updatedAt: '2026-06-05T08:00:00.000Z', question: '本地版本' }), { markDirty: false });
      await repo.upsertReading(makeReading('unchanged', { updatedAt: '2026-06-05T08:00:00.000Z' }), { markDirty: false });
      await repo.upsertVerification(makeVerification('shared', { updatedAt: '2026-06-05T09:00:00.000Z' }), { markDirty: false });
      await repo.upsertInterpretation(makeInterpretation('uid-existing', 'shared'), { markDirty: false });
      await repo.upsertAiConfig(makeAiConfig('MainAI'), { markDirty: false });
    }

    const bundle = {
      changes: {
        readings: [
          makeReading('shared', { updatedAt: '2026-06-06T08:00:00.000Z', question: '远端版本' }),
          makeReading('unchanged', { updatedAt: '2026-06-05T08:00:00.000Z' }),
          makeReading('fresh', { updatedAt: '2026-06-06T09:00:00.000Z', question: '新增卦' })
        ],
        verifications: [
          makeVerification('fresh', { updatedAt: '2026-06-06T09:30:00.000Z' })
        ],
        interpretations: [
          makeInterpretation('uid-existing', 'shared'),
          makeInterpretation('uid-new', 'fresh'),
          makeInterpretation('uid-new', 'fresh')
        ],
        strategies: [],
        aiConfigs: [
          { ...makeAiConfig('MainAI'), updatedAt: '2026-06-06T10:00:00.000Z', model: 'deepseek-reasoner' }
        ]
      },
      tombstones: [
        { entity: 'readings' as const, key: 'gone', deletedAt: '2026-06-06T11:00:00.000Z' }
      ]
    };
    const options = {
      markAppliedDirty: false,
      now: '2026-06-07T00:00:00.000Z',
      conflictDecisions: [{ entity: 'readings' as const, key: 'shared', decision: 'both' as const }]
    };

    const sqlResult = await mergeSyncChanges(sqlRepo, bundle, options);
    const memResult = await mergeSyncChanges(memRepo, bundle, options);
    expect(sqlResult.report).toEqual(memResult.report);
    expect(sqlResult.duplicatedKeys).toEqual(memResult.duplicatedKeys);

    const sqlSnapshot = await sqlRepo.exportSnapshot({ includeDeleted: true, includeAiKeys: true });
    const memSnapshot = await memRepo.exportSnapshot({ includeDeleted: true, includeAiKeys: true });
    const normalize = (snapshot: typeof sqlSnapshot) => ({
      readings: snapshot.changes.readings
        .map((r) => ({ id: r.chartId, question: r.question, updatedAt: r.updatedAt, deletedAt: r.deletedAt }))
        .sort((a, b) => a.id.localeCompare(b.id)),
      verifications: snapshot.changes.verifications
        .map((v) => ({ id: v.chartId, updatedAt: v.updatedAt, deletedAt: v.deletedAt }))
        .sort((a, b) => a.id.localeCompare(b.id)),
      interpretations: snapshot.changes.interpretations
        .map((i) => ({ uid: i.clientUid, chartId: i.chartId }))
        .sort((a, b) => a.uid.localeCompare(b.uid)),
      aiConfigs: snapshot.changes.aiConfigs
        .map((c) => ({ name: c.name, model: c.model, isActive: c.isActive, updatedAt: c.updatedAt }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      tombstones: snapshot.tombstones
        .map((t) => ({ id: `${t.entity}:${t.key}`, deletedAt: t.deletedAt }))
        .sort((a, b) => a.id.localeCompare(b.id))
    });
    expect(normalize(sqlSnapshot)).toEqual(normalize(memSnapshot));
    expect(sqlResult.duplicatedKeys).toEqual([{ entity: 'readings', originalKey: 'shared', copyKey: 'shared-copy-1' }]);

    // Re-merging the identical bundle is idempotent on both drivers.
    const sqlAgain = await mergeSyncChanges(sqlRepo, bundle, options);
    const memAgain = await mergeSyncChanges(memRepo, bundle, options);
    expect(sqlAgain.report.pulled).toBe(0);
    expect(memAgain.report.pulled).toBe(0);
    expect(sqlAgain.report.pulled).toBe(memAgain.report.pulled);
    db.close();
  });

  it('SYN-29: CloudSyncEngine reuses PBKDF2-derived space keys for the same passphrase and KDF params', async () => {
    const subtle = globalThis.crypto.subtle;
    const realDeriveKey = subtle.deriveKey.bind(subtle);
    let deriveCalls = 0;
    subtle.deriveKey = ((...args: Parameters<SubtleCrypto['deriveKey']>) => {
      deriveCalls += 1;
      return realDeriveKey(...args);
    }) as SubtleCrypto['deriveKey'];

    try {
      const store = new MemoryCloudStore('cache-target');
      const passphrase = `syn29-${Math.random().toString(36).slice(2)}`;
      const repoA = new MemoryLocalRepository({ ownerId: 'cache-a', deviceId: 'dev-cache-a' });
      await repoA.init();
      await repoA.upsertReading(makeReading('cache-1'));

      const firstEngine = new CloudSyncEngine({ repository: repoA, store, passphrase, kdfIterations: 100000 });
      await firstEngine.sync();
      expect(deriveCalls).toBe(1);

      // Same passphrase + same manifest KDF (salt/iterations) => cache hit even for a new engine instance.
      await repoA.upsertReading(makeReading('cache-2'));
      const secondEngine = new CloudSyncEngine({ repository: repoA, store, passphrase, kdfIterations: 100000 });
      await secondEngine.sync();
      expect(deriveCalls).toBe(1);
      await firstEngine.sync();
      expect(deriveCalls).toBe(1);

      // Wrong passphrase must still derive a fresh key and be rejected by keyCheck (never reuses the cache).
      const wrongRepo = new MemoryLocalRepository({ ownerId: 'cache-b', deviceId: 'dev-cache-b' });
      await wrongRepo.init();
      const wrongEngine = new CloudSyncEngine({
        repository: wrongRepo,
        store,
        passphrase: `${passphrase}-wrong`,
        kdfIterations: 100000
      });
      await expect(wrongEngine.sync()).rejects.toThrow(/解密失败/);
      expect(deriveCalls).toBe(2);
    } finally {
      subtle.deriveKey = realDeriveKey;
    }
  });
});
