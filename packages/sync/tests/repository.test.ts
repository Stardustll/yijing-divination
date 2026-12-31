import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STRATEGY_CONFIG,
  LEGACY_LOCAL_RULE_PROVIDER,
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
import { mergeSyncChanges } from '../src/merge.js';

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
interface IdbTestFactory {
  indexedDB: IDBFactory;
  transactions: Array<{ stores: string[]; mode: IDBTransactionMode }>;
}

interface FakeStoreDef {
  keyPath: string;
  rows: Map<unknown, unknown>;
}

interface FakeDbState {
  stores: Map<string, FakeStoreDef>;
  queue: FakeTransaction[];
  active: FakeTransaction | null;
}

interface FakeRequest<T = unknown> {
  result: T | undefined;
  error: unknown;
  onsuccess: (() => void) | null;
  onerror: (() => void) | null;
}

interface PendingOp {
  kind: 'get' | 'getAll' | 'indexGetAll' | 'put' | 'delete' | 'clear';
  store: string;
  key?: unknown;
  value?: unknown;
  indexName?: string;
  req: FakeRequest;
}

interface FakeTransaction {
  oncomplete: (() => void) | null;
  onerror: (() => void) | null;
  onabort: (() => void) | null;
  error: unknown;
  start: () => void;
  abort: () => void;
  objectStore: (name: string) => {
    getAll: () => IDBRequest;
    get: (key: unknown) => IDBRequest;
    put: (value: unknown) => IDBRequest;
    delete: (key: unknown) => IDBRequest;
    clear: () => IDBRequest;
    index: (indexName: string) => { getAll: (query?: unknown) => IDBRequest };
  };
}

/**
 * Spec-shaped single-transaction IndexedDB test double: one native-style transaction covers
 * all requested stores, stages writes in a working copy, commits only on oncomplete, and
 * discards the entire working copy on onabort/request error. Transactions are queued FIFO
 * to model IndexedDB readwrite scope locking.
 */
function createFakeIdbFactory(
  options: {
    failPut?: (storeName: string, value: unknown) => boolean;
    onPut?: (storeName: string, value: unknown) => Promise<void> | undefined;
  } = {}
): IdbTestFactory {
  const databases = new Map<string, FakeDbState>();
  const transactions: Array<{ stores: string[]; mode: IDBTransactionMode }> = [];

  const makeRequest = <T = unknown>(): FakeRequest<T> => ({
    result: undefined,
    error: null,
    onsuccess: null,
    onerror: null
  });

  const open = (name: string): IDBOpenDBRequest => {
    const req = {
      result: undefined,
      error: null,
      onupgradeneeded: null,
      onsuccess: null,
      onerror: null
    } as Record<string, unknown>;
    const isNew = !databases.has(name);
    if (isNew) databases.set(name, { stores: new Map(), queue: [], active: null });
    const dbState = databases.get(name)!;

    const createTransaction = (storeNames: string | string[], mode: IDBTransactionMode = 'readonly'): IDBTransaction => {
      const names = Array.isArray(storeNames) ? [...storeNames] : [storeNames];
      transactions.push({ stores: names, mode });
      for (const storeName of names) {
        if (!dbState.stores.has(storeName)) throw new Error(`Store ${storeName} not found`);
      }

      let finished = false;
      let started = false;
      let commitTimer: ReturnType<typeof setTimeout> | null = null;
      let rawError: unknown = null;
      const queue: PendingOp[] = [];
      const working = new Map<string, Map<unknown, unknown>>();

      const tx = {} as FakeTransaction;

      const finish = (kind: 'complete' | 'abort') => {
        if (finished) return;
        finished = true;
        if (commitTimer !== null) {
          clearTimeout(commitTimer);
          commitTimer = null;
        }
        if (kind === 'complete') {
          for (const storeName of names) {
            dbState.stores.get(storeName)!.rows = new Map(working.get(storeName)!);
          }
          tx.error = null;
          tx.oncomplete?.();
        } else {
          tx.error = rawError ?? new Error('AbortError');
          tx.onerror?.();
          tx.onabort?.();
        }
        dbState.active = null;
        const next = dbState.queue.shift();
        if (next) {
          dbState.active = next;
          queueMicrotask(next.start);
        }
      };

      const processNext = async () => {
        if (finished) return;
        if (queue.length === 0) {
          if (commitTimer === null) {
            commitTimer = setTimeout(() => {
              commitTimer = null;
              finish('complete');
            }, 0);
          }
          return;
        }
        if (commitTimer !== null) {
          clearTimeout(commitTimer);
          commitTimer = null;
        }
        const op = queue.shift()!;
        try {
          const storeRows = working.get(op.store)!;
          if (op.kind === 'getAll') {
            op.req.result = [...storeRows.values()].map((value) => structuredClone(value));
          } else if (op.kind === 'get') {
            const found = storeRows.get(op.key);
            op.req.result = found === undefined ? undefined : structuredClone(found);
          } else if (op.kind === 'indexGetAll') {
            op.req.result = [...storeRows.values()]
              .filter((value) => (value as Record<string, unknown>)[op.indexName!] === op.key)
              .map((value) => structuredClone(value));
          } else if (op.kind === 'put') {
            const gate = options.onPut?.(op.store, op.value);
            if (gate) await gate;
            if (finished) return;
            if (options.failPut?.(op.store, op.value)) {
              throw new Error(`QuotaExceededError: ${op.store}`);
            }
            const keyPath = dbState.stores.get(op.store)!.keyPath;
            const value = op.value as Record<string, unknown>;
            const key = value[keyPath];
            storeRows.set(key, structuredClone(value));
            op.req.result = key;
          } else if (op.kind === 'delete') {
            storeRows.delete(op.key);
            op.req.result = undefined;
          } else {
            storeRows.clear();
            op.req.result = undefined;
          }
          op.req.onsuccess?.();
        } catch (err) {
          op.req.error = err;
          op.req.onerror?.();
          rawError = err;
          finish('abort');
          return;
        }
        queueMicrotask(() => { void processNext(); });
      };

      const enqueue = (op: PendingOp): IDBRequest => {
        if (finished) throw new Error('TransactionInactiveError');
        if (commitTimer !== null) {
          clearTimeout(commitTimer);
          commitTimer = null;
        }
        queue.push(op);
        if (started) queueMicrotask(() => { void processNext(); });
        return op.req as unknown as IDBRequest;
      };

      tx.start = () => {
        started = true;
        for (const storeName of names) {
          const rows = dbState.stores.get(storeName)!.rows;
          working.set(
            storeName,
            new Map([...rows.entries()].map(([key, value]) => [key, structuredClone(value)]))
          );
        }
        queueMicrotask(() => { void processNext(); });
      };
      tx.abort = () => {
        rawError = new Error('AbortError');
        finish('abort');
      };
      tx.objectStore = (storeName: string) => {
        if (!names.includes(storeName)) throw new Error(`Store ${storeName} not in transaction`);
        return {
          getAll: () => enqueue({ kind: 'getAll', store: storeName, req: makeRequest() }),
          get: (key: unknown) => enqueue({ kind: 'get', store: storeName, key, req: makeRequest() }),
          put: (value: unknown) => enqueue({ kind: 'put', store: storeName, value, req: makeRequest() }),
          delete: (key: unknown) => enqueue({ kind: 'delete', store: storeName, key, req: makeRequest() }),
          clear: () => enqueue({ kind: 'clear', store: storeName, req: makeRequest() }),
          index: (indexName: string) => ({
            getAll: (query?: unknown) => enqueue({ kind: 'indexGetAll', store: storeName, indexName, key: query, req: makeRequest() })
          })
        };
      };

      if (dbState.active) {
        dbState.queue.push(tx);
      } else {
        dbState.active = tx;
        queueMicrotask(tx.start);
      }
      return tx as unknown as IDBTransaction;
    };

    const db = {
      objectStoreNames: {
        contains: (storeName: string) => dbState.stores.has(storeName)
      },
      createObjectStore: (storeName: string, opts?: { keyPath?: string }) => {
        dbState.stores.set(storeName, { keyPath: opts?.keyPath ?? 'id', rows: new Map() });
        return { createIndex: () => ({}) };
      },
      close: () => undefined,
      transaction: createTransaction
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
  };

  return {
    indexedDB: { open } as unknown as IDBFactory,
    transactions
  };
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

describe('local legacy AI config export filtering', () => {
  it('SqlLocalRepository exportSnapshot/exportDirtyChanges silently drop legacy local-rule rows', async () => {
    const db = new DatabaseSync(':memory:');
    const repo = new SqlLocalRepository(createNodeSqliteExecutor(db), { ownerId: 'legacy-owner', deviceId: 'dev-legacy' });
    await repo.init();

    await repo.upsertAiConfig(makeAiConfig('DeepSeek-Main'));
    await repo.upsertAiConfig({ ...makeAiConfig('Legacy-Local'), provider: LEGACY_LOCAL_RULE_PROVIDER as SyncAiConfigPayload['provider'] });

    const snapshot = await repo.exportSnapshot({ includeDeleted: false, includeAiKeys: true });
    expect(snapshot.changes.aiConfigs.map((cfg) => cfg.name)).toEqual(['DeepSeek-Main']);

    const dirty = await repo.exportDirtyChanges({ includeAiKeys: true });
    expect(dirty.changes.aiConfigs.map((cfg) => cfg.name)).toEqual(['DeepSeek-Main']);
    db.close();
  });

  it('MemoryLocalRepository exportSnapshot/exportDirtyChanges silently drop legacy local-rule rows', async () => {
    const repo = new MemoryLocalRepository({ ownerId: 'legacy-mem', deviceId: 'dev-legacy-mem' });
    await repo.init();

    await repo.upsertAiConfig(makeAiConfig('DeepSeek-Main'));
    await repo.upsertAiConfig({ ...makeAiConfig('Legacy-Local'), provider: LEGACY_LOCAL_RULE_PROVIDER as SyncAiConfigPayload['provider'] });

    const snapshot = await repo.exportSnapshot({ includeDeleted: false, includeAiKeys: true });
    expect(snapshot.changes.aiConfigs.map((cfg) => cfg.name)).toEqual(['DeepSeek-Main']);

    const dirty = await repo.exportDirtyChanges({ includeAiKeys: true });
    expect(dirty.changes.aiConfigs.map((cfg) => cfg.name)).toEqual(['DeepSeek-Main']);
  });

  it('IndexedDbLocalRepository exportSnapshot/exportDirtyChanges silently drop legacy local-rule rows', async () => {
    const { indexedDB: fakeIdb } = createFakeIdbFactory();
    const repo = new IndexedDbLocalRepository({ ownerId: 'legacy-idb', deviceId: 'dev-legacy-idb', indexedDB: fakeIdb });
    await repo.init();

    await repo.upsertAiConfig(makeAiConfig('DeepSeek-Main'));
    await repo.upsertAiConfig({ ...makeAiConfig('Legacy-Local'), provider: LEGACY_LOCAL_RULE_PROVIDER as SyncAiConfigPayload['provider'] });

    const snapshot = await repo.exportSnapshot({ includeDeleted: false, includeAiKeys: true });
    expect(snapshot.changes.aiConfigs.map((cfg) => cfg.name)).toEqual(['DeepSeek-Main']);

    const dirty = await repo.exportDirtyChanges({ includeAiKeys: true });
    expect(dirty.changes.aiConfigs.map((cfg) => cfg.name)).toEqual(['DeepSeek-Main']);
    await repo.close();
  });
});

describe('LocalRepository drivers', () => {
  it('passes full repository contract on MemoryLocalRepository', async () => {
    await runRepositoryContractSuite(async () => new MemoryLocalRepository({ ownerId: 'user-mem', deviceId: 'dev-mem' }));
  });

  it('passes full repository contract on SqlLocalRepository backed by real Node 22 node:sqlite', async () => {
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
      repoA.transaction(async (tx) => {
        await tx.upsertReading(makeReading('rollback-id'));
        throw new Error('forced failure');
      })
    ).rejects.toThrow('forced failure');
    expect(await repoA.getReading('rollback-id')).toBeNull();

    db.close();
  });

  it('passes full repository contract on IndexedDbLocalRepository with ownerId isolation', async () => {
    const { indexedDB: fakeIdb } = createFakeIdbFactory();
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
    const { indexedDB: fakeIdb } = createFakeIdbFactory();
    const factories: Array<() => Promise<LocalRepository>> = [
      async () => new MemoryLocalRepository({ ownerId: 'hard-mem', deviceId: 'dev-hard-mem' }),
      async () => new SqlLocalRepository(executor, { ownerId: 'hard-sql', deviceId: 'dev-hard-sql' }),
      async () => new IndexedDbLocalRepository({ ownerId: 'hard-idb', deviceId: 'dev-hard-idb', indexedDB: fakeIdb })
    ];

    for (const createRepo of factories) {
      const repo = await createRepo();
      await repo.init();

      // 事务失败回滚：写入的数据与 dirty 记录都不能残留
      await expect(repo.transaction(async (tx) => {
        await tx.upsertReading(makeReading('tx-rollback'));
        await tx.upsertVerification(makeVerification('tx-rollback'));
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
    let releasePut!: () => void;
    let markPutHeld!: () => void;
    const putGate = new Promise<void>((resolve) => { releasePut = resolve; });
    const putHeld = new Promise<void>((resolve) => { markPutHeld = resolve; });
    const { indexedDB: fakeIdb } = createFakeIdbFactory({
      onPut: (storeName, value) => {
        if (storeName === 'readings' && (value as SyncReadingPayload).chartId === 'concurrent-fail') {
          markPutHeld();
          return putGate;
        }
        return undefined;
      }
    });
    const repo = new IndexedDbLocalRepository({
      ownerId: 'idb-concurrent-tx',
      deviceId: 'dev-idb-concurrent-tx',
      indexedDB: fakeIdb
    });
    await repo.init();
    await repo.clearDirtyChanges();

    const firstTransaction = repo.transaction(async (tx) => {
      await tx.upsertReading(makeReading('concurrent-fail'));
      throw new Error('first transaction failed');
    });
    await putHeld;
    // While the transaction is active, an external UI write queues behind it (native scope lock).
    const uiWrite = repo.upsertReading(makeReading('concurrent-ui-write'));
    await new Promise((resolve) => setTimeout(resolve, 5));

    releasePut();
    await expect(firstTransaction).rejects.toThrow('first transaction failed');
    await uiWrite;
    expect(await repo.getReading('concurrent-fail')).toBeNull();
    expect((await repo.getReading('concurrent-ui-write'))?.chartId).toBe('concurrent-ui-write');
    expect((await repo.listDirtyChanges()).map((e) => `${e.entity}:${e.key}`)).toEqual([
      'readings:concurrent-ui-write'
    ]);

    // A failing transaction queued after a successful one must not roll back the earlier write.
    let markSecondReady!: () => void;
    const secondReady = new Promise<void>((resolve) => { markSecondReady = resolve; });
    const successfulFirst = repo.transaction(async (tx) => {
      await tx.upsertReading(makeReading('keep-success'));
      markSecondReady();
    });
    await secondReady;
    const failingSecond = repo.transaction(async (tx) => {
      await tx.upsertReading(makeReading('drop-rollback'));
      throw new Error('second transaction failed');
    });
    await expect(failingSecond).rejects.toThrow('second transaction failed');
    await successfulFirst;
    expect((await repo.getReading('keep-success'))?.chartId).toBe('keep-success');
    expect(await repo.getReading('drop-rollback')).toBeNull();

    await repo.close();
  });

  it('keeps IndexedDB transaction atomic: single multi-store transaction, rollback on callback error and request error', async () => {
    const { indexedDB: fakeIdb, transactions } = createFakeIdbFactory();
    const repo = new IndexedDbLocalRepository({
      ownerId: 'idb-atomic',
      deviceId: 'dev-idb-atomic',
      indexedDB: fakeIdb
    });
    await repo.init();
    await repo.clearDirtyChanges();
    transactions.length = 0;

    await repo.transaction(async (tx) => {
      await tx.upsertReading(makeReading('atomic-1'));
      await tx.upsertVerification(makeVerification('atomic-1'));
      await tx.upsertInterpretation(makeInterpretation('uid-atomic-1', 'atomic-1'));
    });
    expect(transactions).toHaveLength(1);
    expect(transactions[0]!.mode).toBe('readwrite');
    expect(transactions[0]!.stores).toEqual(expect.arrayContaining([
      'readings',
      'verifications',
      'interpretations',
      'dirtyChanges'
    ]));
    expect(await repo.getReading('atomic-1')).not.toBeNull();
    expect((await repo.listInterpretations('atomic-1')).length).toBe(1);

    await expect(repo.transaction(async (tx) => {
      await tx.upsertReading(makeReading('atomic-fail'));
      await tx.upsertVerification(makeVerification('atomic-fail'));
      throw new Error('atomic abort');
    })).rejects.toThrow('atomic abort');
    expect(await repo.getReading('atomic-fail')).toBeNull();
    expect(await repo.getVerification('atomic-fail')).toBeNull();
    expect((await repo.listDirtyChanges()).some((entry) => entry.key === 'atomic-fail')).toBe(false);

    const { indexedDB: failingIdb } = createFakeIdbFactory({
      failPut: (storeName, value) => storeName === 'readings' && (value as SyncReadingPayload).chartId === 'quota-fail'
    });
    const failingRepo = new IndexedDbLocalRepository({
      ownerId: 'idb-quota',
      deviceId: 'dev-idb-quota',
      indexedDB: failingIdb
    });
    await failingRepo.init();
    await expect(failingRepo.transaction(async (tx) => {
      await tx.upsertReading(makeReading('quota-ok'));
      await tx.upsertReading(makeReading('quota-fail'));
    })).rejects.toThrow(/QuotaExceededError/);
    expect(await failingRepo.getReading('quota-ok')).toBeNull();
    expect((await failingRepo.listDirtyChanges()).length).toBe(0);
    await repo.close();
    await failingRepo.close();
  });

  it('mergeSyncChanges runs inside one IDB write transaction and rolls back completely on a late IDB failure', async () => {
    const { indexedDB: fakeIdb, transactions } = createFakeIdbFactory();
    const repo = new IndexedDbLocalRepository({
      ownerId: 'idb-merge',
      deviceId: 'dev-idb-merge',
      indexedDB: fakeIdb
    });
    await repo.init();
    await repo.clearDirtyChanges();
    transactions.length = 0;

    const merged = await mergeSyncChanges(repo, {
      changes: {
        readings: [makeReading('merge-idb-1')],
        verifications: [makeVerification('merge-idb-1')],
        interpretations: [],
        strategies: [],
        aiConfigs: []
      }
    }, { markAppliedDirty: false });
    expect(merged.report.byEntity.readings.pulled).toBe(1);
    expect(transactions.filter((item) => item.mode === 'readwrite')).toHaveLength(1);
    expect(await repo.getReading('merge-idb-1')).not.toBeNull();
    expect(await repo.getVerification('merge-idb-1')).not.toBeNull();

    const { indexedDB: failingIdb } = createFakeIdbFactory({
      failPut: (storeName, value) => storeName === 'dirtyChanges'
        && (value as { compositeKey?: string }).compositeKey === 'interpretations:uid-late'
    });
    const failingRepo = new IndexedDbLocalRepository({
      ownerId: 'idb-merge-fail',
      deviceId: 'dev-idb-merge-fail',
      indexedDB: failingIdb
    });
    await failingRepo.init();
    await expect(mergeSyncChanges(failingRepo, {
      changes: {
        readings: [makeReading('merge-fail-1')],
        verifications: [],
        interpretations: [makeInterpretation('uid-late', 'merge-fail-1')],
        strategies: [],
        aiConfigs: []
      }
    }, { markAppliedDirty: true })).rejects.toThrow(/QuotaExceededError/);
    expect(await failingRepo.getReading('merge-fail-1')).toBeNull();
    expect((await failingRepo.listInterpretations()).length).toBe(0);
    expect((await failingRepo.listDirtyChanges()).length).toBe(0);
    await repo.close();
    await failingRepo.close();
  });

  it('cleared receipts respect timestamps, keep newer offline edits dirty, and preserve same-batch live readings with children', async () => {
    const db = new DatabaseSync(':memory:');
    const executor = createNodeSqliteExecutor(db);
    const createDrivers: Array<() => Promise<LocalRepository>> = [
      async () => new MemoryLocalRepository({ ownerId: 'syn1-mem', deviceId: 'dev-syn1-mem' }),
      async () => new SqlLocalRepository(executor, { ownerId: 'syn1-sql', deviceId: 'dev-syn1-sql' }),
      async () => {
        const { indexedDB } = createFakeIdbFactory();
        return new IndexedDbLocalRepository({ ownerId: 'syn1-idb', deviceId: 'dev-syn1-idb', indexedDB });
      }
    ];

    for (const createRepo of createDrivers) {
      const repo = await createRepo();
      await repo.init();

      // 1. Stale cleared receipt must not wipe a newer local reading or its dirty child queue.
      await repo.upsertReading(makeReading('syn1-newer', {
        updatedAt: '2026-06-10T10:00:00.000Z',
        question: '离线较新编辑'
      }));
      await repo.upsertVerification(makeVerification('syn1-newer', {
        updatedAt: '2026-06-10T10:00:00.000Z',
        userNotes: '较新验卦'
      }));
      await repo.upsertInterpretation({
        ...makeInterpretation('uid-syn1-newer', 'syn1-newer'),
        content: '较新解读',
        createdAt: '2026-06-10T10:05:00.000Z'
      });
      const mergedStale = await mergeSyncChanges(repo, {
        tombstones: [{ entity: 'readings', key: 'syn1-newer', deletedAt: '2026-06-05T10:00:00.000Z', cleared: true }]
      }, { markAppliedDirty: false, now: '2026-06-11T00:00:00.000Z' });
      expect(mergedStale.report.byEntity.readings.serverWins).toBe(1);
      expect((await repo.getReading('syn1-newer'))?.question).toBe('离线较新编辑');
      expect((await repo.getVerification('syn1-newer'))?.userNotes).toBe('较新验卦');
      expect((await repo.listInterpretations('syn1-newer')).map((i) => i.content)).toEqual(['较新解读']);
      const dirtyAfterStale = (await repo.listDirtyChanges()).map((entry) => `${entry.entity}:${entry.key}`);
      expect(dirtyAfterStale).toEqual(expect.arrayContaining([
        'readings:syn1-newer',
        'verifications:syn1-newer',
        'interpretations:uid-syn1-newer'
      ]));

      // 2. Same batch: cleared tombstone + newer live reading + verification + interpretation keeps all live data.
      await repo.upsertReading(makeReading('syn1-batch', {
        updatedAt: '2026-06-01T10:00:00.000Z',
        question: '旧卦'
      }));
      await repo.upsertVerification(makeVerification('syn1-batch', {
        updatedAt: '2026-06-01T10:00:00.000Z',
        userNotes: '旧验卦'
      }));
      await repo.upsertInterpretation({
        ...makeInterpretation('uid-syn1-batch-old', 'syn1-batch'),
        content: '旧解读',
        createdAt: '2026-06-01T10:05:00.000Z'
      });
      await mergeSyncChanges(repo, {
        changes: {
          readings: [makeReading('syn1-batch', {
            updatedAt: '2026-06-10T10:00:00.000Z',
            question: '清空后同名重建活卦'
          })],
          verifications: [makeVerification('syn1-batch', {
            updatedAt: '2026-06-10T11:00:00.000Z',
            userNotes: '重建验卦'
          })],
          interpretations: [{
            ...makeInterpretation('uid-syn1-batch-new', 'syn1-batch'),
            content: '重建解读',
            createdAt: '2026-06-10T12:00:00.000Z'
          }],
          strategies: [],
          aiConfigs: []
        },
        tombstones: [{ entity: 'readings', key: 'syn1-batch', deletedAt: '2026-06-05T10:00:00.000Z', cleared: true }]
      }, { markAppliedDirty: false, now: '2026-06-11T00:00:00.000Z' });
      expect((await repo.getReading('syn1-batch'))?.question).toBe('清空后同名重建活卦');
      expect((await repo.getTombstone('readings', 'syn1-batch'))).toBeNull();
      expect((await repo.getVerification('syn1-batch'))?.userNotes).toBe('重建验卦');
      expect((await repo.listInterpretations('syn1-batch')).map((i) => i.content)).toEqual(['重建解读']);

    if (repo instanceof IndexedDbLocalRepository) await repo.close();
    }
    db.close();
  });

  it('IndexedDB clearDirtyChanges honors optimistic expectations and updateSyncState merges concurrent patches atomically', async () => {
    const { indexedDB } = createFakeIdbFactory();
    const repo = new IndexedDbLocalRepository({ ownerId: 'idb-opt', deviceId: 'dev-idb-opt', indexedDB });
    await repo.init();
    await repo.init();
    await repo.upsertReading(makeReading('idb-opt-1'));
    const dirty = (await repo.listDirtyChanges()).find((e) => e.entity === 'readings' && e.key === 'idb-opt-1');
    expect(dirty).toBeDefined();
    await repo.clearDirtyChanges([{
      entity: 'readings',
      key: 'idb-opt-1',
      expectedUpdatedAt: '1999-01-01T00:00:00.000Z',
      expectedDeleted: false
    }]);
    expect((await repo.listDirtyChanges()).some((e) => e.key === 'idb-opt-1')).toBe(true);
    await repo.clearDirtyChanges([{
      entity: 'readings',
      key: 'idb-opt-1',
      expectedUpdatedAt: dirty!.updatedAt,
      expectedDeleted: dirty!.deleted
    }]);
    expect((await repo.listDirtyChanges()).some((e) => e.key === 'idb-opt-1')).toBe(false);

    await Promise.all([
      repo.updateSyncState({ cursor: 321 }),
      repo.updateSyncState({
        lastSyncedAt: '2026-06-30T00:00:00.000Z',
        cloudWatermarks: { 'dev-peer': 7 },
        cloudTargetKey: 's3|bucket|prefix',
        cursorServerUrl: 'http://127.0.0.1:8787'
      })
    ]);
    const state = await repo.getSyncState();
    expect(state.cursor).toBe(321);
    expect(state.lastSyncedAt).toBe('2026-06-30T00:00:00.000Z');
    expect(state.cloudWatermarks['dev-peer']).toBe(7);
    expect(state.cloudTargetKey).toBe('s3|bucket|prefix');
    expect(state.cursorServerUrl).toBe('http://127.0.0.1:8787');
    await repo.close();
  });

  it('IndexedDB merge keeps tombstones monotonic and cleared flag sticky across ordering', async () => {
    const { indexedDB } = createFakeIdbFactory();
    const repo = new IndexedDbLocalRepository({ ownerId: 'idb-tomb', deviceId: 'dev-idb-tomb', indexedDB });
    await repo.init();
    await mergeSyncChanges(repo, {
      tombstones: [{ entity: 'readings', key: 'tomb-1', deletedAt: '2026-06-10T10:00:00.000Z', cleared: true }]
    }, { markAppliedDirty: false });
    await mergeSyncChanges(repo, {
      tombstones: [{ entity: 'readings', key: 'tomb-1', deletedAt: '2026-06-01T10:00:00.000Z' }]
    }, { markAppliedDirty: false });
    let tomb = await repo.getTombstone('readings', 'tomb-1');
    expect(tomb?.deletedAt).toBe('2026-06-10T10:00:00.000Z');
    expect(tomb?.cleared).toBe(true);
    await mergeSyncChanges(repo, {
      tombstones: [{ entity: 'readings', key: 'tomb-1', deletedAt: '2026-06-12T10:00:00.000Z' }]
    }, { markAppliedDirty: false });
    tomb = await repo.getTombstone('readings', 'tomb-1');
    expect(tomb?.deletedAt).toBe('2026-06-12T10:00:00.000Z');
    expect(tomb?.cleared).toBe(true);
    await repo.close();
  });

  it('upsertTombstone keeps cleared sticky across Memory, SQL and IndexedDB drivers', async () => {
    const db = new DatabaseSync(':memory:');
    const executor = createNodeSqliteExecutor(db);
    const { indexedDB } = createFakeIdbFactory();
    const factories: Array<() => Promise<LocalRepository>> = [
      async () => new MemoryLocalRepository({ ownerId: 'sticky-mem', deviceId: 'dev-sticky-mem' }),
      async () => new SqlLocalRepository(executor, { ownerId: 'sticky-sql', deviceId: 'dev-sticky-sql' }),
      async () => new IndexedDbLocalRepository({ ownerId: 'sticky-idb', deviceId: 'dev-sticky-idb', indexedDB })
    ];

    for (const createRepo of factories) {
      const repo = await createRepo();
      await repo.init();
      await repo.upsertTombstone(
        { entity: 'readings', key: 'sticky-1', deletedAt: '2026-06-05T10:00:00.000Z', cleared: true },
        { markDirty: false }
      );
      const returned = await repo.upsertTombstone(
        { entity: 'readings', key: 'sticky-1', deletedAt: '2026-06-06T10:00:00.000Z', cleared: false },
        { markDirty: false }
      );
      expect(returned.cleared).toBe(true);
      const stored = await repo.getTombstone('readings', 'sticky-1');
      expect(stored?.deletedAt).toBe('2026-06-06T10:00:00.000Z');
      expect(stored?.cleared).toBe(true);
      if (repo instanceof IndexedDbLocalRepository) await repo.close();
    }
    db.close();
  });

  it('IndexedDB cleared delete uses one transaction and rolls back staged deletions on failure', async () => {
    const { indexedDB, transactions } = createFakeIdbFactory();
    const repo = new IndexedDbLocalRepository({ ownerId: 'idb-clear-tx', deviceId: 'dev-idb-clear-tx', indexedDB });
    await repo.init();
    await repo.upsertReading(makeReading('clear-tx-1'));
    await repo.upsertVerification(makeVerification('clear-tx-1'));
    await repo.upsertInterpretation(makeInterpretation('uid-clear-tx-1', 'clear-tx-1'));
    transactions.length = 0;

    await repo.deleteReading('clear-tx-1', '2026-06-07T10:00:00.000Z', { cleared: true });
    expect(transactions.filter((item) => item.mode === 'readwrite')).toHaveLength(1);
    expect(await repo.getReading('clear-tx-1')).toBeNull();
    expect(await repo.getVerification('clear-tx-1')).toBeNull();
    expect(await repo.getInterpretation('uid-clear-tx-1')).toBeNull();
    expect((await repo.getTombstone('readings', 'clear-tx-1'))?.cleared).toBe(true);
    const dirtyAfterClear = await repo.listDirtyChanges();
    expect(dirtyAfterClear.map((entry) => `${entry.entity}:${entry.key}`)).toEqual(['readings:clear-tx-1']);
    expect(dirtyAfterClear[0]?.deleted).toBe(true);
    await repo.close();

    const { indexedDB: failingIdb, transactions: failingTransactions } = createFakeIdbFactory({
      failPut: (storeName) => storeName === 'tombstones'
    });
    const failingRepo = new IndexedDbLocalRepository({
      ownerId: 'idb-clear-fail',
      deviceId: 'dev-idb-clear-fail',
      indexedDB: failingIdb
    });
    await failingRepo.init();
    await failingRepo.upsertReading(makeReading('clear-fail-1'));
    await failingRepo.upsertVerification(makeVerification('clear-fail-1'));
    await failingRepo.upsertInterpretation(makeInterpretation('uid-clear-fail-1', 'clear-fail-1'));
    const dirtyBefore = (await failingRepo.listDirtyChanges())
      .map((entry) => `${entry.entity}:${entry.key}`)
      .sort();
    failingTransactions.length = 0;

    await expect(
      failingRepo.deleteReading('clear-fail-1', '2026-06-07T10:00:00.000Z', { cleared: true })
    ).rejects.toThrow(/QuotaExceededError/);
    expect(failingTransactions.filter((item) => item.mode === 'readwrite')).toHaveLength(1);
    expect((await failingRepo.getReading('clear-fail-1'))?.chartId).toBe('clear-fail-1');
    expect((await failingRepo.getVerification('clear-fail-1'))?.chartId).toBe('clear-fail-1');
    expect((await failingRepo.getInterpretation('uid-clear-fail-1'))?.clientUid).toBe('uid-clear-fail-1');
    expect(await failingRepo.getTombstone('readings', 'clear-fail-1')).toBeNull();
    const dirtyAfter = (await failingRepo.listDirtyChanges())
      .map((entry) => `${entry.entity}:${entry.key}`)
      .sort();
    expect(dirtyAfter).toEqual(dirtyBefore);
    await failingRepo.close();
  });
});
