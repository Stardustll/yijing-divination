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
 * Zero-dependency typed IndexedDB implementation of `LocalRepository` scoped by `ownerId` for PWA offline mode.
 */
export class IndexedDbLocalRepository implements LocalRepository {
  readonly ownerId: string;
  readonly dbName: string;
  private readonly idbFactory: IDBFactory | undefined;
  private readonly initialDeviceId?: string;
  private dbPromise: Promise<IDBDatabase> | null = null;
  private txChain: Promise<unknown> = Promise.resolve();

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

  private async getAll<T>(store: StoreName): Promise<T[]> {
    const db = await this.getDb();
    return requestToPromise(db.transaction(store, 'readonly').objectStore(store).getAll() as IDBRequest<T[]>);
  }

  private async getOne<T>(store: StoreName, key: IDBValidKey): Promise<T | undefined> {
    const db = await this.getDb();
    return requestToPromise(db.transaction(store, 'readonly').objectStore(store).get(key) as IDBRequest<T | undefined>);
  }

  private async putOne<T>(store: StoreName, value: T): Promise<void> {
    const db = await this.getDb();
    await requestToPromise(db.transaction(store, 'readwrite').objectStore(store).put(value));
  }

  private async deleteOne(store: StoreName, key: IDBValidKey): Promise<void> {
    const db = await this.getDb();
    await requestToPromise(db.transaction(store, 'readwrite').objectStore(store).delete(key));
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
    let rows = (await this.getAll<SyncReadingPayload>('readings'))
      .filter((r) => options.includeDeleted || !r.deletedAt)
      .filter((r) => !options.mode || r.mode === options.mode)
      .filter((r) => !options.categoryId || r.categoryId === options.categoryId)
      .filter((r) => {
        if (!kw) return true;
        const hay = `${r.chartId} ${r.question} ${r.benName} ${r.bianName} ${r.categoryName} ${r.ruleSummary}`.toLowerCase();
        return hay.includes(kw);
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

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

  async deleteReading(
    chartId: string,
    deletedAt = new Date().toISOString(),
    options: DeleteReadingOptions = {}
  ): Promise<boolean> {
    const existing = await this.getReading(chartId);
    const markDirty = options.markDirty !== false;

    if (options.cleared) {
      const interps = await this.listInterpretations(chartId);
      await this.deleteOne('dirtyChanges', `readings:${chartId}`);
      await this.deleteOne('dirtyChanges', `verifications:${chartId}`);
      for (const item of interps) {
        await this.deleteOne('dirtyChanges', `interpretations:${item.clientUid}`);
      }
      await this.deleteOne('readings', chartId);
      await this.deleteOne('verifications', chartId);
      await this.deleteInterpretationsByChart(chartId);
      await this.upsertTombstone({ entity: 'readings', key: chartId, deletedAt, cleared: true }, { markDirty });
      return Boolean(existing);
    }

    if (!existing) return false;
    await this.putOne('readings', { ...existing, deletedAt, updatedAt: deletedAt });
    await this.upsertTombstone({ entity: 'readings', key: chartId, deletedAt }, { markDirty });
    const verification = await this.getVerification(chartId);
    if (verification && !verification.deletedAt) {
      await this.putOne('verifications', { ...verification, deletedAt, updatedAt: deletedAt });
      await this.upsertTombstone({ entity: 'verifications', key: chartId, deletedAt }, { markDirty });
    }
    return true;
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
    const existing = await this.getVerification(chartId);
    if (!existing) return false;
    await this.putOne('verifications', { ...existing, deletedAt, updatedAt: deletedAt });
    await this.upsertTombstone({ entity: 'verifications', key: chartId, deletedAt }, { markDirty: options.markDirty !== false });
    return true;
  }

  async listInterpretations(chartId?: string): Promise<SyncInterpretationPayload[]> {
    const rows = chartId
      ? await requestToPromise(
        (await this.getDb())
          .transaction('interpretations', 'readonly')
          .objectStore('interpretations')
          .index('chartId')
          .getAll(chartId) as IDBRequest<SyncInterpretationPayload[]>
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
    const rows = await this.listInterpretations(chartId);
    for (const item of rows) {
      await this.deleteOne('interpretations', item.clientUid);
      await this.deleteOne('dirtyChanges', `interpretations:${item.clientUid}`);
    }
    return rows.length;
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
    const existing = await this.getAiConfig(name);
    if (!existing) return false;
    await this.putOne('aiConfigs', { ...existing, isActive: false, deletedAt, updatedAt: deletedAt });
    await this.upsertTombstone({ entity: 'aiConfigs', key: name, deletedAt }, { markDirty: options.markDirty !== false });
    return true;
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
    const record: StoredTombstone = {
      ...structuredClone(tombstone),
      compositeKey: `${tombstone.entity}:${tombstone.key}`
    };
    await this.putOne('tombstones', record);
    if (options.markDirty !== false) {
      await this.markDirty({
        entity: tombstone.entity,
        key: tombstone.key,
        updatedAt: tombstone.deletedAt,
        deleted: true
      });
    }
    return structuredClone(tombstone);
  }

  async getSyncState(): Promise<LocalSyncState> {
    const found = await this.getOne<StoredSyncState>('syncState', 'state');
    if (!found) {
      const def = createDefaultSyncState(this.initialDeviceId);
      await this.putOne<StoredSyncState>('syncState', { id: 'state', ...def });
      return def;
    }
    const { id: _unused, ...state } = found;
    return state;
  }

  async updateSyncState(patch: Partial<LocalSyncState>): Promise<LocalSyncState> {
    const cur = await this.getSyncState();
    const next: LocalSyncState = {
      ...cur,
      ...patch,
      cloudWatermarks: patch.cloudWatermarks ? { ...patch.cloudWatermarks } : { ...cur.cloudWatermarks }
    };
    await this.putOne<StoredSyncState>('syncState', { id: 'state', ...next });
    return next;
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

  async clearDirtyChanges(entries?: ReadonlyArray<{ entity: SyncEntityType; key: string }>): Promise<void> {
    if (!entries) {
      const db = await this.getDb();
      await requestToPromise(db.transaction('dirtyChanges', 'readwrite').objectStore('dirtyChanges').clear());
      return;
    }
    for (const item of entries) {
      await this.deleteOne('dirtyChanges', `${item.entity}:${item.key}`);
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

  private async readAllStoresForRollback(): Promise<Record<StoreName, unknown[]>> {
    const snapshot = {} as Record<StoreName, unknown[]>;
    for (const store of STORES) {
      snapshot[store] = await this.getAll<unknown>(store);
    }
    return snapshot;
  }

  private async restoreAllStores(snapshot: Record<StoreName, unknown[]>): Promise<void> {
    const db = await this.getDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([...STORES], 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
      try {
        for (const storeName of STORES) {
          const objectStore = tx.objectStore(storeName);
          objectStore.clear();
          for (const value of snapshot[storeName]) {
            objectStore.put(value);
          }
        }
      } catch (err) {
        reject(err);
      }
    });
  }

  /**
   * Run a serialized top-level transaction. All calls (including concurrent callers)
   * are queued strictly in order so a failed transaction can only roll back its own
   * writes. Nested/re-entrant calls are intentionally not supported for IndexedDB
   * without an explicit transaction context; use a single transaction callback instead.
   */
  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      await this.getDb();
      const backup = await this.readAllStoresForRollback();
      try {
        return await fn();
      } catch (err) {
        try {
          await this.restoreAllStores(backup);
        } catch {
          // Preserve the original transaction failure if rollback itself fails.
        }
        throw err;
      }
    };
    const next = this.txChain.then(run);
    this.txChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }
}
