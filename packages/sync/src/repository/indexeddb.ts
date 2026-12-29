import type {
  SyncAiConfigPayload,
  SyncEntityType,
  SyncInterpretationPayload,
  SyncReadingPayload,
  SyncStrategyPayload,
  SyncTombstone,
  SyncVerificationPayload
} from '@yijing/contracts';
import {
  createDefaultSyncState,
  sanitizeAiConfigsForExport,
  type DeleteReadingOptions,
  type DirtyChangeEntry,
  type ExportSnapshotOptions,
  type ListReadingsOptions,
  type LocalRepository,
  type LocalSnapshot,
  type LocalSyncState,
  type WriteEntityOptions
} from './types.js';

export const IDB_SCHEMA_VERSION = 1;
export const DEFAULT_IDB_PREFIX = 'yijing_sync_v2';

const STORES = [
  'readings',
  'verifications',
  'interpretations',
  'strategies',
  'aiConfigs',
  'tombstones',
  'dirtyChanges',
  'syncState'
] as const;

type StoreName = (typeof STORES)[number];

interface StoredTombstone extends SyncTombstone {
  compositeKey: string;
}

interface StoredDirty extends DirtyChangeEntry {
  compositeKey: string;
}

interface StoredSyncState extends LocalSyncState {
  id: 'state';
}

export interface IndexedDbRepositoryOptions {
  ownerId?: string;
  deviceId?: string;
  dbNamePrefix?: string;
  indexedDB?: IDBFactory;
}

function requestToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * Normalize a stored sync state object, filling fields introduced after older IndexedDB records were written.
 *
 * @param stored Stored state record or undefined.
 * @param initialDeviceId Optional fallback device identifier.
 * @returns Complete LocalSyncState.
 */
function normalizeSyncState(stored: StoredSyncState | undefined, initialDeviceId?: string): LocalSyncState {
  if (!stored) return createDefaultSyncState(initialDeviceId);
  const { id: _id, ...rest } = stored;
  return {
    ...createDefaultSyncState(rest.deviceId ?? initialDeviceId),
    ...rest,
    cloudWatermarks: { ...(rest.cloudWatermarks ?? {}) },
    cloudTargetKey: rest.cloudTargetKey ?? null,
    cursorServerUrl: rest.cursorServerUrl ?? null
  };
}

/**
 * Zero-dependency typed IndexedDB implementation of `LocalRepository` scoped by `ownerId` for PWA offline mode.
 */
export class IndexedDbLocalRepository implements LocalRepository {
  readonly ownerId: string;
  readonly dbName: string;
  private readonly idbFactory: IDBFactory | undefined;
  private readonly initialDeviceId?: string;
  private dbPromise: Promise<IDBDatabase> | null = null;
  private txChain: Promise<unknown> = Promise.resolve();
  private txContext: IDBTransaction | null = null;

  constructor(options: IndexedDbRepositoryOptions = {}) {
    this.ownerId = options.ownerId ?? 'local';
    this.dbName = `${options.dbNamePrefix ?? DEFAULT_IDB_PREFIX}:${this.ownerId}`;
    this.idbFactory = options.indexedDB ?? globalThis.indexedDB;
    this.initialDeviceId = options.deviceId;
  }

  private async getDb(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    const factory = this.idbFactory;
    if (!factory) {
      throw new Error('当前运行时不提供 IndexedDB，请改用 SqlLocalRepository 或 MemoryLocalRepository');
    }
    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = factory.open(this.dbName, IDB_SCHEMA_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('readings')) {
          const store = db.createObjectStore('readings', { keyPath: 'chartId' });
          store.createIndex('createdAt', 'createdAt', { unique: false });
          store.createIndex('updatedAt', 'updatedAt', { unique: false });
        }
        if (!db.objectStoreNames.contains('verifications')) {
          db.createObjectStore('verifications', { keyPath: 'chartId' });
        }
        if (!db.objectStoreNames.contains('interpretations')) {
          const store = db.createObjectStore('interpretations', { keyPath: 'clientUid' });
          store.createIndex('chartId', 'chartId', { unique: false });
        }
        if (!db.objectStoreNames.contains('strategies')) {
          db.createObjectStore('strategies', { keyPath: 'version' });
        }
        if (!db.objectStoreNames.contains('aiConfigs')) {
          db.createObjectStore('aiConfigs', { keyPath: 'name' });
        }
        if (!db.objectStoreNames.contains('tombstones')) {
          db.createObjectStore('tombstones', { keyPath: 'compositeKey' });
        }
        if (!db.objectStoreNames.contains('dirtyChanges')) {
          db.createObjectStore('dirtyChanges', { keyPath: 'compositeKey' });
        }
        if (!db.objectStoreNames.contains('syncState')) {
          db.createObjectStore('syncState', { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return this.dbPromise;
  }

  private async runStoreRequest<T>(
    store: StoreName,
    mode: IDBTransactionMode,
    run: (objectStore: IDBObjectStore) => IDBRequest<T>
  ): Promise<T> {
    const activeTx = this.txContext;
    if (activeTx) {
      return requestToPromise(run(activeTx.objectStore(store)));
    }
    const db = await this.getDb();
    const tx = db.transaction(store, mode);
    return new Promise<T>((resolve, reject) => {
      let result: T;
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
      const req = run(tx.objectStore(store));
      req.onsuccess = () => {
        result = req.result;
      };
    });
  }

  private async getAll<T>(store: StoreName): Promise<T[]> {
    return this.runStoreRequest<T[]>(store, 'readonly', (s) => s.getAll() as IDBRequest<T[]>);
  }

  private async getOne<T>(store: StoreName, key: IDBValidKey): Promise<T | undefined> {
    return this.runStoreRequest<T | undefined>(store, 'readonly', (s) => s.get(key) as IDBRequest<T | undefined>);
  }

  private async putOne<T>(store: StoreName, value: T): Promise<void> {
    await this.runStoreRequest<IDBValidKey>(store, 'readwrite', (s) => s.put(value));
  }

  private async deleteOne(store: StoreName, key: IDBValidKey): Promise<void> {
    await this.runStoreRequest<undefined>(store, 'readwrite', (s) => s.delete(key));
  }

  async init(): Promise<void> {
    await this.getDb();
    const existing = await this.getOne<StoredSyncState>('syncState', 'state');
    if (!existing) {
      await this.putOne<StoredSyncState>('syncState', {
        id: 'state',
        ...createDefaultSyncState(this.initialDeviceId)
      });
    }
  }

  /**
   * Close the underlying IndexedDB database handle if open.
   */
  async close(): Promise<void> {
    if (!this.dbPromise) return;
    const db = await this.dbPromise;
    db.close();
    this.dbPromise = null;
  }

  async clearAll(): Promise<void> {
    const curState = await this.getSyncState();
    const db = await this.getDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([...STORES], 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
      for (const store of STORES) tx.objectStore(store).clear();
    });
    await this.putOne<StoredSyncState>('syncState', {
      id: 'state',
      ...createDefaultSyncState(curState.deviceId)
    });
  }

  async listReadings(options: ListReadingsOptions = {}): Promise<SyncReadingPayload[]> {
    const kw = options.search?.trim().toLowerCase() ?? '';
    const tagFilter = options.tag?.trim() ?? '';
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const verMap = options.dueRemindOnly
      ? new Map((await this.getAll<SyncVerificationPayload>('verifications')).filter((v) => !v.deletedAt).map((v) => [v.chartId, v]))
      : null;
    let rows = (await this.getAll<SyncReadingPayload>('readings'))
      .filter((r) => options.includeDeleted || !r.deletedAt)
      .filter((r) => !options.mode || r.mode === options.mode)
      .filter((r) => !options.categoryId || r.categoryId === options.categoryId)
      .filter((r) => options.starred === undefined || Boolean(r.starred) === options.starred)
      .filter((r) => !tagFilter || Boolean(r.tags?.includes(tagFilter)))
      .filter((r) => !options.from || r.createdAt.slice(0, 10) >= options.from)
      .filter((r) => !options.to || r.createdAt.slice(0, 10) <= options.to)
      .filter((r) => {
        if (!options.dueRemindOnly) return true;
        if (!r.remindAt || r.remindAt > today) return false;
        const ver = verMap?.get(r.chartId);
        return !ver || ver.outcome === 'pending';
      })
      .filter((r) => {
        if (!kw) return true;
        const hay = `${r.chartId} ${r.question} ${r.benName} ${r.bianName} ${r.categoryName} ${r.ruleSummary}`.toLowerCase();
        return hay.includes(kw);
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || (a.chartId < b.chartId ? -1 : a.chartId > b.chartId ? 1 : 0));

    const offset = options.offset ?? 0;
    if (offset > 0 || options.limit !== undefined) {
      rows = rows.slice(offset, options.limit !== undefined ? offset + options.limit : undefined);
    }
    return rows;
  }

  async getReading(chartId: string): Promise<SyncReadingPayload | null> {
    return (await this.getOne<SyncReadingPayload>('readings', chartId)) ?? null;
  }

  async upsertReading(reading: SyncReadingPayload, options: WriteEntityOptions = {}): Promise<SyncReadingPayload> {
    const copy = structuredClone(reading);
    await this.putOne('readings', copy);
    if (copy.deletedAt) {
      await this.upsertTombstone(
        {
          entity: 'readings',
          key: copy.chartId,
          deletedAt: copy.deletedAt,
          ...(copy.syncSeq !== undefined ? { syncSeq: copy.syncSeq } : {}),
          ...(copy.cleared ? { cleared: true } : {})
        },
        { markDirty: false }
      );
    } else {
      await this.deleteOne('tombstones', `readings:${copy.chartId}`);
    }
    if (options.markDirty !== false) {
      await this.markDirty({
        entity: 'readings',
        key: copy.chartId,
        updatedAt: copy.updatedAt,
        deleted: Boolean(copy.deletedAt)
      });
    }
    return copy;
  }

  /**
   * 在既有事务上下文内直接复用，否则开启单个多 store 读写事务执行多步删除。
   *
   * @param fn 使用事务视图执行的删除逻辑
   */
  private async withTransaction<T>(fn: (repo: IndexedDbLocalRepository) => Promise<T>): Promise<T> {
    if (this.txContext) return fn(this);
    return this.transaction((txRepo) => fn(txRepo as IndexedDbLocalRepository));
  }

  async deleteReading(
    chartId: string,
    deletedAt = new Date().toISOString(),
    options: DeleteReadingOptions = {}
  ): Promise<boolean> {
    return this.withTransaction(async (repo) => {
      const existing = await repo.getReading(chartId);
      const markDirty = options.markDirty !== false;

      if (options.cleared) {
        const interps = await repo.listInterpretations(chartId);
        await repo.deleteOne('dirtyChanges', `readings:${chartId}`);
        await repo.deleteOne('dirtyChanges', `verifications:${chartId}`);
        for (const item of interps) {
          await repo.deleteOne('dirtyChanges', `interpretations:${item.clientUid}`);
        }
        await repo.deleteOne('readings', chartId);
        await repo.deleteOne('verifications', chartId);
        await repo.deleteInterpretationsByChart(chartId);
        await repo.upsertTombstone({ entity: 'readings', key: chartId, deletedAt, cleared: true }, { markDirty });
        return Boolean(existing);
      }

      if (!existing) return false;
      await repo.putOne('readings', { ...existing, deletedAt, updatedAt: deletedAt });
      await repo.upsertTombstone({ entity: 'readings', key: chartId, deletedAt }, { markDirty });
      const verification = await repo.getVerification(chartId);
      if (verification && !verification.deletedAt) {
        await repo.putOne('verifications', { ...verification, deletedAt, updatedAt: deletedAt });
        await repo.upsertTombstone({ entity: 'verifications', key: chartId, deletedAt }, { markDirty });
      }
      return true;
    });
  }

  async listVerifications(options: { includeDeleted?: boolean } = {}): Promise<SyncVerificationPayload[]> {
    return (await this.getAll<SyncVerificationPayload>('verifications'))
      .filter((v) => options.includeDeleted || !v.deletedAt)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getVerification(chartId: string): Promise<SyncVerificationPayload | null> {
    return (await this.getOne<SyncVerificationPayload>('verifications', chartId)) ?? null;
  }

  async upsertVerification(
    verification: SyncVerificationPayload,
    options: WriteEntityOptions = {}
  ): Promise<SyncVerificationPayload> {
    const copy = structuredClone(verification);
    await this.putOne('verifications', copy);
    if (copy.deletedAt) {
      await this.upsertTombstone(
        {
          entity: 'verifications',
          key: copy.chartId,
          deletedAt: copy.deletedAt,
          ...(copy.syncSeq !== undefined ? { syncSeq: copy.syncSeq } : {})
        },
        { markDirty: false }
      );
    } else {
      await this.deleteOne('tombstones', `verifications:${copy.chartId}`);
    }
    if (options.markDirty !== false) {
      await this.markDirty({
        entity: 'verifications',
        key: copy.chartId,
        updatedAt: copy.updatedAt,
        deleted: Boolean(copy.deletedAt)
      });
    }
    return copy;
  }

  async deleteVerification(
    chartId: string,
    deletedAt = new Date().toISOString(),
    options: WriteEntityOptions = {}
  ): Promise<boolean> {
    return this.withTransaction(async (repo) => {
      const existing = await repo.getVerification(chartId);
      if (!existing) return false;
      await repo.putOne('verifications', { ...existing, deletedAt, updatedAt: deletedAt });
      await repo.upsertTombstone({ entity: 'verifications', key: chartId, deletedAt }, { markDirty: options.markDirty !== false });
      return true;
    });
  }

  async listInterpretations(chartId?: string): Promise<SyncInterpretationPayload[]> {
    const rows = chartId
      ? await this.runStoreRequest<SyncInterpretationPayload[]>(
        'interpretations',
        'readonly',
        (s) => s.index('chartId').getAll(chartId) as IDBRequest<SyncInterpretationPayload[]>
      )
      : await this.getAll<SyncInterpretationPayload>('interpretations');
    return rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.clientUid.localeCompare(b.clientUid));
  }

  async getInterpretation(clientUid: string): Promise<SyncInterpretationPayload | null> {
    return (await this.getOne<SyncInterpretationPayload>('interpretations', clientUid)) ?? null;
  }

  async upsertInterpretation(
    interpretation: SyncInterpretationPayload,
    options: WriteEntityOptions = {}
  ): Promise<SyncInterpretationPayload> {
    const copy = structuredClone(interpretation);
    await this.putOne('interpretations', copy);
    if (options.markDirty !== false) {
      await this.markDirty({
        entity: 'interpretations',
        key: copy.clientUid,
        updatedAt: copy.createdAt,
        deleted: false
      });
    }
    return copy;
  }

  async deleteInterpretationsByChart(chartId: string): Promise<number> {
    return this.withTransaction(async (repo) => {
      const rows = await repo.listInterpretations(chartId);
      for (const item of rows) {
        await repo.deleteOne('interpretations', item.clientUid);
        await repo.deleteOne('dirtyChanges', `interpretations:${item.clientUid}`);
      }
      return rows.length;
    });
  }

  async listStrategies(): Promise<SyncStrategyPayload[]> {
    return (await this.getAll<SyncStrategyPayload>('strategies')).sort((a, b) => a.version - b.version);
  }

  async getStrategy(version: number): Promise<SyncStrategyPayload | null> {
    return (await this.getOne<SyncStrategyPayload>('strategies', version)) ?? null;
  }

  async upsertStrategy(strategy: SyncStrategyPayload, options: WriteEntityOptions = {}): Promise<SyncStrategyPayload> {
    const copy = structuredClone(strategy);
    await this.putOne('strategies', copy);
    if (options.markDirty !== false) {
      await this.markDirty({
        entity: 'strategies',
        key: String(copy.version),
        updatedAt: copy.updatedAt,
        deleted: false
      });
    }
    return copy;
  }

  async listAiConfigs(options: { includeDeleted?: boolean } = {}): Promise<SyncAiConfigPayload[]> {
    return (await this.getAll<SyncAiConfigPayload>('aiConfigs'))
      .filter((c) => options.includeDeleted || !c.deletedAt)
      .sort((a, b) => Number(b.isActive) - Number(a.isActive) || a.name.localeCompare(b.name));
  }

  async getAiConfig(name: string): Promise<SyncAiConfigPayload | null> {
    return (await this.getOne<SyncAiConfigPayload>('aiConfigs', name)) ?? null;
  }

  async upsertAiConfig(config: SyncAiConfigPayload, options: WriteEntityOptions = {}): Promise<SyncAiConfigPayload> {
    const copy = structuredClone(config);
    await this.putOne('aiConfigs', copy);
    if (copy.deletedAt) {
      await this.upsertTombstone(
        {
          entity: 'aiConfigs',
          key: copy.name,
          deletedAt: copy.deletedAt,
          ...(copy.syncSeq !== undefined ? { syncSeq: copy.syncSeq } : {})
        },
        { markDirty: false }
      );
    } else {
      await this.deleteOne('tombstones', `aiConfigs:${copy.name}`);
    }
    if (options.markDirty !== false) {
      await this.markDirty({
        entity: 'aiConfigs',
        key: copy.name,
        updatedAt: copy.updatedAt,
        deleted: Boolean(copy.deletedAt)
      });
    }
    return copy;
  }

  async deleteAiConfig(
    name: string,
    deletedAt = new Date().toISOString(),
    options: WriteEntityOptions = {}
  ): Promise<boolean> {
    return this.withTransaction(async (repo) => {
      const existing = await repo.getAiConfig(name);
      if (!existing) return false;
      await repo.putOne('aiConfigs', { ...existing, isActive: false, deletedAt, updatedAt: deletedAt });
      await repo.upsertTombstone({ entity: 'aiConfigs', key: name, deletedAt }, { markDirty: options.markDirty !== false });
      return true;
    });
  }

  async listTombstones(): Promise<SyncTombstone[]> {
    return (await this.getAll<StoredTombstone>('tombstones'))
      .sort((a, b) => a.deletedAt.localeCompare(b.deletedAt))
      .map(({ compositeKey: _unused, ...rest }) => rest);
  }

  async getTombstone(entity: SyncEntityType, key: string): Promise<SyncTombstone | null> {
    const found = await this.getOne<StoredTombstone>('tombstones', `${entity}:${key}`);
    if (!found) return null;
    const { compositeKey: _unused, ...rest } = found;
    return rest;
  }

  async upsertTombstone(tombstone: SyncTombstone, options: WriteEntityOptions = {}): Promise<SyncTombstone> {
    return this.withTransaction(async (repo) => {
      const existing = await repo.getTombstone(tombstone.entity, tombstone.key);
      const merged: SyncTombstone = {
        ...structuredClone(tombstone),
        ...(existing?.cleared || tombstone.cleared ? { cleared: true } : {})
      };
      if (!merged.cleared) delete (merged as { cleared?: boolean }).cleared;
      const record: StoredTombstone = {
        ...merged,
        compositeKey: `${tombstone.entity}:${tombstone.key}`
      };
      await repo.putOne('tombstones', record);
      if (options.markDirty !== false) {
        await repo.markDirty({
          entity: tombstone.entity,
          key: tombstone.key,
          updatedAt: tombstone.deletedAt,
          deleted: true
        });
      }
      return merged;
    });
  }

  async getSyncState(): Promise<LocalSyncState> {
    const found = await this.getOne<StoredSyncState>('syncState', 'state');
    if (!found) {
      const def = createDefaultSyncState(this.initialDeviceId);
      await this.putOne<StoredSyncState>('syncState', { id: 'state', ...def });
      return def;
    }
    return normalizeSyncState(found, this.initialDeviceId);
  }

  async updateSyncState(patch: Partial<LocalSyncState>): Promise<LocalSyncState> {
    const merge = (cur: LocalSyncState): LocalSyncState => ({
      ...cur,
      ...patch,
      cloudWatermarks: patch.cloudWatermarks
        ? { ...patch.cloudWatermarks }
        : { ...cur.cloudWatermarks },
      cloudTargetKey: patch.cloudTargetKey !== undefined ? patch.cloudTargetKey : cur.cloudTargetKey,
      cursorServerUrl: patch.cursorServerUrl !== undefined ? patch.cursorServerUrl : cur.cursorServerUrl
    });
    if (this.txContext) {
      const cur = await this.getSyncState();
      const next = merge(cur);
      await this.putOne<StoredSyncState>('syncState', { id: 'state', ...next });
      return next;
    }
    const db = await this.getDb();
    const initialDeviceId = this.initialDeviceId;
    return new Promise<LocalSyncState>((resolve, reject) => {
      let next: LocalSyncState | null = null;
      let failed: unknown = null;
      const tx = db.transaction('syncState', 'readwrite');
      tx.oncomplete = () => resolve(next!);
      tx.onerror = () => reject(failed ?? tx.error ?? new Error('IndexedDB transaction failed'));
      tx.onabort = () => reject(failed ?? tx.error ?? new Error('IndexedDB transaction aborted'));
      const store = tx.objectStore('syncState');
      const getReq = store.get('state');
      getReq.onsuccess = () => {
        const cur = normalizeSyncState(getReq.result as StoredSyncState | undefined, initialDeviceId);
        next = merge(cur);
        store.put({ id: 'state', ...next });
      };
      getReq.onerror = () => {
        failed = getReq.error;
        try {
          tx.abort();
        } catch {
          // Transaction already finished.
        }
      };
    });
  }

  async listDirtyChanges(): Promise<DirtyChangeEntry[]> {
    return (await this.getAll<StoredDirty>('dirtyChanges')).map(({ compositeKey: _unused, ...rest }) => rest);
  }

  async markDirty(entry: DirtyChangeEntry): Promise<void> {
    await this.putOne<StoredDirty>('dirtyChanges', {
      ...structuredClone(entry),
      compositeKey: `${entry.entity}:${entry.key}`
    });
  }

  async clearDirtyChanges(
    entries?: ReadonlyArray<{
      entity: SyncEntityType;
      key: string;
      expectedUpdatedAt?: string;
      expectedDeleted?: boolean;
    }>
  ): Promise<void> {
    if (!entries) {
      await this.runStoreRequest<undefined>('dirtyChanges', 'readwrite', (s) => s.clear());
      return;
    }
    if (!this.txContext) {
      await this.transaction(async (txRepo) => {
        await txRepo.clearDirtyChanges(entries);
      });
      return;
    }
    for (const item of entries) {
      const id = `${item.entity}:${item.key}`;
      const current = await this.getOne<StoredDirty>('dirtyChanges', id);
      if (!current) continue;
      if (item.expectedUpdatedAt !== undefined && current.updatedAt !== item.expectedUpdatedAt) continue;
      if (item.expectedDeleted !== undefined && current.deleted !== item.expectedDeleted) continue;
      await this.deleteOne('dirtyChanges', id);
    }
  }

  async exportSnapshot(options: ExportSnapshotOptions = {}): Promise<LocalSnapshot> {
    const includeDeleted = options.includeDeleted ?? true;
    const includeAiKeys = options.includeAiKeys ?? false;
    const [readings, verifications, interpretations, strategies, rawAiConfigs, tombstones] = await Promise.all([
      this.listReadings({ includeDeleted }),
      this.listVerifications({ includeDeleted }),
      this.listInterpretations(),
      this.listStrategies(),
      this.listAiConfigs({ includeDeleted }),
      includeDeleted ? this.listTombstones() : Promise.resolve([])
    ]);
    return {
      changes: {
        readings,
        verifications,
        interpretations,
        strategies,
        aiConfigs: sanitizeAiConfigsForExport(rawAiConfigs, includeAiKeys)
      },
      tombstones
    };
  }

  async exportDirtyChanges(options: { includeAiKeys?: boolean } = {}): Promise<LocalSnapshot> {
    const includeAiKeys = options.includeAiKeys ?? false;
    const dirtyEntries = await this.listDirtyChanges();
    const readings: SyncReadingPayload[] = [];
    const verifications: SyncVerificationPayload[] = [];
    const interpretations: SyncInterpretationPayload[] = [];
    const strategies: SyncStrategyPayload[] = [];
    const aiConfigs: SyncAiConfigPayload[] = [];
    const tombstones: SyncTombstone[] = [];

    for (const entry of dirtyEntries) {
      if (entry.deleted) {
        const tomb = await this.getTombstone(entry.entity, entry.key);
        if (tomb) tombstones.push(tomb);
      }
      if (entry.entity === 'readings') {
        const rec = await this.getReading(entry.key);
        if (rec) readings.push(rec);
      } else if (entry.entity === 'verifications') {
        const rec = await this.getVerification(entry.key);
        if (rec) verifications.push(rec);
      } else if (entry.entity === 'interpretations') {
        const rec = await this.getInterpretation(entry.key);
        if (rec) interpretations.push(rec);
      } else if (entry.entity === 'strategies') {
        const rec = await this.getStrategy(Number(entry.key));
        if (rec) strategies.push(rec);
      } else if (entry.entity === 'aiConfigs') {
        const rec = await this.getAiConfig(entry.key);
        if (rec) aiConfigs.push(...sanitizeAiConfigsForExport([rec], includeAiKeys));
      }
    }

    return {
      changes: { readings, verifications, interpretations, strategies, aiConfigs },
      tombstones
    };
  }

  /**
   * Run the callback inside one native multi-store `readwrite` IndexedDB transaction.
   * The callback receives a transactional repository view whose methods reuse the same
   * transaction; all non-IDB async work (WebCrypto hashing/decryption) must finish before
   * entering the callback. Resolves only after `oncomplete`, rejects on `onerror`/`onabort`,
   * and relies on native IDB rollback instead of snapshot replay.
   */
  async transaction<T>(fn: (txRepo: LocalRepository) => Promise<T>): Promise<T> {
    if (this.txContext) {
      return fn(this);
    }
    const run = async (): Promise<T> => {
      const db = await this.getDb();
      return new Promise<T>((resolve, reject) => {
        const tx = db.transaction([...STORES], 'readwrite');
        const txRepo = Object.create(this) as IndexedDbLocalRepository;
        txRepo.txContext = tx;
        let settled = false;
        let fnResult: T;
        let fnFailed = false;
        let fnError: unknown;

        tx.oncomplete = () => {
          if (settled) return;
          settled = true;
          if (fnFailed) reject(fnError);
          else resolve(fnResult);
        };
        tx.onerror = () => {
          if (settled) return;
          settled = true;
          reject(fnFailed ? fnError : (tx.error ?? new Error('IndexedDB transaction failed')));
        };
        tx.onabort = () => {
          if (settled) return;
          settled = true;
          reject(fnFailed ? fnError : (tx.error ?? new Error('IndexedDB transaction aborted')));
        };

        fn(txRepo).then(
          (value) => {
            fnResult = value;
          },
          (err) => {
            fnFailed = true;
            fnError = err;
            if (settled) return;
            try {
              tx.abort();
            } catch {
              settled = true;
              reject(err);
            }
          }
        );
      });
    };
    const next = this.txChain.then(run);
    this.txChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }
}
