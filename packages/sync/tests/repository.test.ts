import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STRATEGY_CONFIG,
  type SyncAiConfigPayload,
  type SyncInterpretationPayload,
  type SyncReadingPayload,
  type SyncStrategyPayload,
  type SyncVerificationPayload
} from '@yijing/contracts';
import {
  IndexedDbLocalRepository,
  MemoryLocalRepository,
  SqlLocalRepository,
  type LocalRepository,
  type SqlExecutor,
  type SqlParam
} from '../src/repository/index.js';

function createNodeSqliteExecutor(db: DatabaseSync): SqlExecutor {
  return {
    query<T = Record<string, unknown>>(sql: string, params: readonly SqlParam[] = []): T[] {
      return db.prepare(sql).all(...params) as T[];
    },
    execute(sql: string, params: readonly SqlParam[] = []) {
      const result = db.prepare(sql).run(...params);
      return {
        changes: Number(result.changes),
        lastInsertRowid: result.lastInsertRowid
      };
    }
  };
}

/**
 * Lightweight spec-compatible in-memory IDBFactory shim to verify IndexedDbLocalRepository in Node tests.
 */
function createFakeIdbFactory(): IDBFactory {
  const databases = new Map<string, Map<string, { keyPath: string; rows: Map<unknown, unknown> }>>();

  const makeReq = <T>(executor: () => T): IDBRequest<T> => {
    const req: Record<string, unknown> = {
      result: undefined,
      error: null,
      onsuccess: null,
      onerror: null
    };
    queueMicrotask(() => {
      try {
        req.result = executor();
        if (typeof req.onsuccess === 'function') (req.onsuccess as () => void)();
      } catch (err) {
        req.error = err;
        if (typeof req.onerror === 'function') (req.onerror as () => void)();
      }
    });
    return req as unknown as IDBRequest<T>;
  };

  return {
    open(name: string): IDBOpenDBRequest {
      const req: Record<string, unknown> = {
        result: undefined,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null
      };
      const isNew = !databases.has(name);
      if (isNew) databases.set(name, new Map());
      const storeMap = databases.get(name)!;

      const db: Record<string, unknown> = {
        objectStoreNames: {
          contains: (storeName: string) => storeMap.has(storeName)
        },
        createObjectStore: (storeName: string, opts?: { keyPath?: string }) => {
          storeMap.set(storeName, { keyPath: opts?.keyPath ?? 'id', rows: new Map() });
          return { createIndex: () => ({}) };
        },
        close: () => undefined,
        transaction: (storeNames: string | string[]) => {
          const names = Array.isArray(storeNames) ? storeNames : [storeNames];
          const tx: Record<string, unknown> = {
            oncomplete: null,
            onerror: null,
            onabort: null,
            error: null,
            objectStore: (storeName: string) => {
              if (!names.includes(storeName)) throw new Error(`Store ${storeName} not in transaction`);
              const store = storeMap.get(storeName)!;
              return {
                getAll: () => makeReq(() => [...store.rows.values()].map((v) => structuredClone(v))),
                get: (key: unknown) => makeReq(() => {
                  const val = store.rows.get(key);
                  return val === undefined ? undefined : structuredClone(val);
                }),
                put: (value: Record<string, unknown>) => makeReq(() => {
                  const key = value[store.keyPath];
                  store.rows.set(key, structuredClone(value));
                  return key;
                }),
                delete: (key: unknown) => makeReq(() => {
                  store.rows.delete(key);
                }),
                clear: () => makeReq(() => {
                  store.rows.clear();
                }),
                index: (indexName: string) => ({
                  getAll: (query?: unknown) => makeReq(() => {
                    const all = [...store.rows.values()].map((v) => structuredClone(v));
                    if (query === undefined) return all;
                    return all.filter((item) => (item as Record<string, unknown>)[indexName] === query);
                  })
                })
              };
            }
          };
          queueMicrotask(() => {
            queueMicrotask(() => {
              if (typeof tx.oncomplete === 'function') (tx.oncomplete as () => void)();
            });
          });
          return tx;
        }
      };

      queueMicrotask(() => {
        req.result = db;
        if (isNew && typeof req.onupgradeneeded === 'function') {
          (req.onupgradeneeded as () => void)();
        }
        if (typeof req.onsuccess === 'function') {
          (req.onsuccess as () => void)();
        }
      });

      return req as unknown as IDBOpenDBRequest;
    }
  } as unknown as IDBFactory;
}

function makeReading(chartId: string, overrides: Partial<SyncReadingPayload> = {}): SyncReadingPayload {
  return {
    chartId,
    createdAt: '2026-01-10T08:00:00.000Z',
    updatedAt: '2026-01-10T08:00:00.000Z',
    deletedAt: null,
    mode: 'liuyao',
    method: 'coins',
    question: `测试占问 ${chartId}`,
    categoryId: 'career',
    categoryName: '事业功名',
    benName: '乾为天',
    bianName: '天风姤',
    ruleSummary: '世爻旺相，动而化进。',
    strategyVersion: 1,
    chart: { chartId, mode: 'liuyao', lines: [9, 7, 7, 7, 7, 7] },
    ...overrides
  };
}

function makeVerification(chartId: string, overrides: Partial<SyncVerificationPayload> = {}): SyncVerificationPayload {
  return {
    chartId,
    outcome: 'accurate',
    accuracyScore: 5,
    timingMatch: 'exact',
    actualEvent: '如期推进成功',
    feedbackTags: ['用神准确', '应期准确'],
    userNotes: '与实际进展一致',
    createdAt: '2026-01-11T09:00:00.000Z',
    updatedAt: '2026-01-11T09:00:00.000Z',
    deletedAt: null,
    ...overrides
  };
}

function makeInterpretation(clientUid: string, chartId: string): SyncInterpretationPayload {
  return {
    clientUid,
    chartId,
    role: 'assistant',
    content: '初爻动化巽风，主事情起动迅速。',
    providerName: 'DeepSeek',
    model: 'deepseek-reasoner',
    strategyVersion: 1,
    promptSnapshot: null,
    usage: { promptTokens: 120, completionTokens: 240, totalTokens: 360 },
    createdAt: '2026-01-10T08:05:00.000Z'
  };
}

function makeStrategy(version: number): SyncStrategyPayload {
  return {
    version,
    name: `策略 v${version}`,
    isActive: version === 1,
    config: structuredClone(DEFAULT_STRATEGY_CONFIG),
    changeSummary: '基线策略',
    rationale: '正统古法基线',
    evidenceChartIds: [],
    createdBy: 'system',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  };
}

function makeAiConfig(name: string): SyncAiConfigPayload {
  return {
    name,
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: 'sk-test-secret-123456',
    hasApiKey: true,
    model: 'deepseek-chat',
    contextWindow: 131072,
    reasoningEffort: 'auto',
    isActive: true,
    createdAt: '2026-01-05T10:00:00.000Z',
    updatedAt: '2026-01-05T10:00:00.000Z',
    deletedAt: null
  };
}

async function runRepositoryContractSuite(createRepo: () => Promise<LocalRepository>): Promise<void> {
  const repo = await createRepo();
  await repo.init();

  // 1. Sync state defaults and updates
  const initialState = await repo.getSyncState();
  expect(initialState.cursor).toBe(0);
  expect(initialState.deviceId.length).toBeGreaterThan(3);
  const updatedState = await repo.updateSyncState({
    cursor: 12,
    lastSyncedAt: '2026-01-12T00:00:00.000Z',
    cloudWatermarks: { 'dev-a': 3 }
  });
  expect(updatedState.cursor).toBe(12);
  expect(updatedState.cloudWatermarks['dev-a']).toBe(3);

  // 2. Full CRUD across all 5 entity collections + dirty tracking
  await repo.upsertStrategy(makeStrategy(1));
  await repo.upsertReading(makeReading('c-1'));
  await repo.upsertReading(makeReading('c-2', { mode: 'meihua', method: 'time', question: '梅花测天气' }));
  await repo.upsertVerification(makeVerification('c-1'));
  await repo.upsertInterpretation(makeInterpretation('uid-1', 'c-1'));
  await repo.upsertAiConfig(makeAiConfig('DeepSeek-Main'));

  expect((await repo.listReadings()).length).toBe(2);
  expect((await repo.listReadings({ mode: 'meihua' })).map((r) => r.chartId)).toEqual(['c-2']);
  expect((await repo.listReadings({ search: '天气' })).map((r) => r.chartId)).toEqual(['c-2']);
  expect((await repo.getVerification('c-1'))?.outcome).toBe('accurate');
  expect((await repo.listInterpretations('c-1')).length).toBe(1);
  expect((await repo.listStrategies()).length).toBe(1);
  expect((await repo.getAiConfig('DeepSeek-Main'))?.apiKey).toBe('sk-test-secret-123456');

  const dirty = await repo.listDirtyChanges();
  expect(dirty.length).toBe(6);

  // API key sanitization when includeAiKeys = false
  const dirtyNoKeys = await repo.exportDirtyChanges({ includeAiKeys: false });
  expect(dirtyNoKeys.changes.aiConfigs[0]?.apiKey).toBeUndefined();
  expect(dirtyNoKeys.changes.aiConfigs[0]?.hasApiKey).toBe(true);

  const dirtyWithKeys = await repo.exportDirtyChanges({ includeAiKeys: true });
  expect(dirtyWithKeys.changes.aiConfigs[0]?.apiKey).toBe('sk-test-secret-123456');

  await repo.clearDirtyChanges();
  expect((await repo.listDirtyChanges()).length).toBe(0);

  // Remote-applied write with markDirty: false does not pollute dirty queue
  await repo.upsertReading(makeReading('c-remote'), { markDirty: false });
  expect((await repo.listDirtyChanges()).length).toBe(0);

  // 3. Soft-delete cascades tombstone + verification tombstone
  const deleted = await repo.deleteReading('c-1', '2026-01-13T10:00:00.000Z');
  expect(deleted).toBe(true);
  expect((await repo.listReadings()).map((r) => r.chartId)).not.toContain('c-1');
  expect((await repo.getReading('c-1'))?.deletedAt).toBe('2026-01-13T10:00:00.000Z');
  expect((await repo.getVerification('c-1'))?.deletedAt).toBe('2026-01-13T10:00:00.000Z');
  expect((await repo.getTombstone('readings', 'c-1'))?.deletedAt).toBe('2026-01-13T10:00:00.000Z');
  expect((await repo.getTombstone('verifications', 'c-1'))?.deletedAt).toBe('2026-01-13T10:00:00.000Z');

  // 4. Hard clear receipt removes reading + verification + interpretations and keeps cleared tombstone
  await repo.deleteReading('c-1', '2026-01-14T10:00:00.000Z', { cleared: true });
  expect(await repo.getReading('c-1')).toBeNull();
  expect(await repo.getVerification('c-1')).toBeNull();
  expect((await repo.listInterpretations('c-1')).length).toBe(0);
  expect((await repo.getTombstone('readings', 'c-1'))?.cleared).toBe(true);

  // 5. clearAll resets state while preserving deviceId
  await repo.clearAll();
  expect((await repo.listReadings({ includeDeleted: true })).length).toBe(0);
  expect((await repo.listTombstones()).length).toBe(0);
  const resetState = await repo.getSyncState();
  expect(resetState.cursor).toBe(0);
  expect(resetState.deviceId).toBe(initialState.deviceId);
}

describe('LocalRepository drivers', () => {
  it('passes full repository contract on MemoryLocalRepository', async () => {
    await runRepositoryContractSuite(async () => new MemoryLocalRepository({ ownerId: 'user-mem', deviceId: 'dev-mem' }));
  });

  it('passes full repository contract on SqlLocalRepository backed by real Node 24 node:sqlite', async () => {
    const db = new DatabaseSync(':memory:');
    const executor = createNodeSqliteExecutor(db);
    const repo = new SqlLocalRepository(executor, { ownerId: 'user-sql', deviceId: 'dev-sql' });

    // initSchema must be idempotent
    await repo.initSchema();
    await repo.initSchema();

    await runRepositoryContractSuite(async () => repo);

    // Verify ownerId isolation on shared SQLite database
    const repoA = new SqlLocalRepository(executor, { ownerId: 'owner-a', deviceId: 'dev-a' });
    const repoB = new SqlLocalRepository(executor, { ownerId: 'owner-b', deviceId: 'dev-b' });
    await repoA.init();
    await repoB.init();
    await repoA.upsertReading(makeReading('shared-id', { question: 'A 的问题' }));
    await repoB.upsertReading(makeReading('shared-id', { question: 'B 的问题' }));
    expect((await repoA.getReading('shared-id'))?.question).toBe('A 的问题');
    expect((await repoB.getReading('shared-id'))?.question).toBe('B 的问题');

    // Verify SQLite transaction rollback on failure
    await expect(
      repoA.transaction(async () => {
        await repoA.upsertReading(makeReading('rollback-id'));
        throw new Error('forced failure');
      })
    ).rejects.toThrow('forced failure');
    expect(await repoA.getReading('rollback-id')).toBeNull();

    db.close();
  });

  it('passes full repository contract on IndexedDbLocalRepository with ownerId isolation', async () => {
    const fakeIdb = createFakeIdbFactory();
    await runRepositoryContractSuite(async () => new IndexedDbLocalRepository({
      ownerId: 'user-idb-1',
      deviceId: 'dev-idb-1',
      indexedDB: fakeIdb
    }));

    const repo1 = new IndexedDbLocalRepository({ ownerId: 'acct-1', deviceId: 'd1', indexedDB: fakeIdb });
    const repo2 = new IndexedDbLocalRepository({ ownerId: 'acct-2', deviceId: 'd2', indexedDB: fakeIdb });
    await repo1.init();
    await repo2.init();
    expect(repo1.dbName).not.toBe(repo2.dbName);
    await repo1.upsertReading(makeReading('only-1'));
    expect(await repo2.getReading('only-1')).toBeNull();
    await repo1.close();
    await repo2.close();
  });

  it('handles transaction rollback, tombstone resurrection and clear-receipt dirty cleanup across all drivers', async () => {
    const db = new DatabaseSync(':memory:');
    const executor = createNodeSqliteExecutor(db);
    const fakeIdb = createFakeIdbFactory();
    const factories: Array<() => Promise<LocalRepository>> = [
      async () => new MemoryLocalRepository({ ownerId: 'hard-mem', deviceId: 'dev-hard-mem' }),
      async () => new SqlLocalRepository(executor, { ownerId: 'hard-sql', deviceId: 'dev-hard-sql' }),
      async () => new IndexedDbLocalRepository({ ownerId: 'hard-idb', deviceId: 'dev-hard-idb', indexedDB: fakeIdb })
    ];

    for (const createRepo of factories) {
      const repo = await createRepo();
      await repo.init();

      // 事务失败回滚：写入的数据与 dirty 记录都不能残留
      await expect(repo.transaction(async () => {
        await repo.upsertReading(makeReading('tx-rollback'));
        await repo.upsertVerification(makeVerification('tx-rollback'));
        throw new Error('forced tx rollback');
      })).rejects.toThrow('forced tx rollback');
      expect(await repo.getReading('tx-rollback')).toBeNull();
      expect(await repo.getVerification('tx-rollback')).toBeNull();
      expect((await repo.listDirtyChanges()).length).toBe(0);

      // 复活的活动记录应移除陈旧墓碑
      await repo.upsertReading(makeReading('resurrect-1'));
      await repo.deleteReading('resurrect-1', '2026-01-11T00:00:00.000Z');
      expect(await repo.getTombstone('readings', 'resurrect-1')).not.toBeNull();
      await repo.upsertReading(
        makeReading('resurrect-1', { updatedAt: '2026-01-12T00:00:00.000Z' }),
        { markDirty: false }
      );
      expect(await repo.getTombstone('readings', 'resurrect-1')).toBeNull();

      // 清空回执删除级联数据后，不应残留 verification/interpretation 的脏队列
      await repo.clearDirtyChanges();
      await repo.upsertReading(makeReading('clear-1'));
      await repo.upsertVerification(makeVerification('clear-1'));
      await repo.upsertInterpretation(makeInterpretation('uid-clear-1', 'clear-1'));
      await repo.deleteReading('clear-1', '2026-01-13T00:00:00.000Z', { cleared: true, markDirty: false });
      expect(await repo.getReading('clear-1')).toBeNull();
      expect(await repo.getVerification('clear-1')).toBeNull();
      expect(await repo.listInterpretations('clear-1')).toEqual([]);
      expect(await repo.listDirtyChanges()).toEqual([]);

      if (repo instanceof IndexedDbLocalRepository) await repo.close();
    }

    db.close();
  });

  it('serializes concurrent IndexedDB transactions so one rollback cannot overwrite another transaction writes', async () => {
    const fakeIdb = createFakeIdbFactory();
    const repo = new IndexedDbLocalRepository({
      ownerId: 'idb-concurrent-tx',
      deviceId: 'dev-idb-concurrent-tx',
      indexedDB: fakeIdb
    });
    await repo.init();

    let releaseFirst!: () => void;
    let markFirstReady!: () => void;
    const firstPaused = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const firstReady = new Promise<void>((resolve) => { markFirstReady = resolve; });
    const firstTransaction = repo.transaction(async () => {
      await repo.upsertReading(makeReading('concurrent-fail'));
      markFirstReady();
      await firstPaused;
      throw new Error('first transaction failed');
    });
    await firstReady;

    const secondTransaction = repo.transaction(async () => {
      await repo.upsertReading(makeReading('concurrent-success'));
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    // A concurrent top-level transaction must stay queued until the first finishes rollback.
    expect(await repo.getReading('concurrent-success')).toBeNull();

    releaseFirst();
    await expect(firstTransaction).rejects.toThrow('first transaction failed');
    await secondTransaction;
    expect(await repo.getReading('concurrent-fail')).toBeNull();
    expect((await repo.getReading('concurrent-success'))?.chartId).toBe('concurrent-success');
    expect((await repo.listDirtyChanges()).map((e) => `${e.entity}:${e.key}`)).toEqual([
      'readings:concurrent-success'
    ]);

    // A failing transaction queued after a successful one must not roll back the earlier write.
    let markSecondReady!: () => void;
    const secondReady = new Promise<void>((resolve) => { markSecondReady = resolve; });
    const successfulFirst = repo.transaction(async () => {
      await repo.upsertReading(makeReading('keep-success'));
      markSecondReady();
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    await secondReady;
    const failingSecond = repo.transaction(async () => {
      await repo.upsertReading(makeReading('drop-rollback'));
      throw new Error('second transaction failed');
    });
    await expect(failingSecond).rejects.toThrow('second transaction failed');
    await successfulFirst;
    expect((await repo.getReading('keep-success'))?.chartId).toBe('keep-success');
    expect(await repo.getReading('drop-rollback')).toBeNull();

    await repo.close();
  });
});
