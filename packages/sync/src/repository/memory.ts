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

export interface MemoryRepositoryOptions {
  ownerId?: string;
  deviceId?: string;
}

/**
 * In-memory reference implementation of `LocalRepository` with transactional rollback support.
 */
export class MemoryLocalRepository implements LocalRepository {
  readonly ownerId: string;
  private readings = new Map<string, SyncReadingPayload>();
  private verifications = new Map<string, SyncVerificationPayload>();
  private interpretations = new Map<string, SyncInterpretationPayload>();
  private strategies = new Map<number, SyncStrategyPayload>();
  private aiConfigs = new Map<string, SyncAiConfigPayload>();
  private tombstones = new Map<string, SyncTombstone>();
  private dirty = new Map<string, DirtyChangeEntry>();
  private syncState: LocalSyncState;
  private txChain: Promise<unknown> = Promise.resolve();
  private inTransaction = false;

  constructor(options: MemoryRepositoryOptions = {}) {
    this.ownerId = options.ownerId ?? 'local';
    this.syncState = createDefaultSyncState(options.deviceId);
  }

  async init(): Promise<void> {}

  async clearAll(): Promise<void> {
    this.readings.clear();
    this.verifications.clear();
    this.interpretations.clear();
    this.strategies.clear();
    this.aiConfigs.clear();
    this.tombstones.clear();
    this.dirty.clear();
    this.syncState = createDefaultSyncState(this.syncState.deviceId);
  }

  async listReadings(options: ListReadingsOptions = {}): Promise<SyncReadingPayload[]> {
    const kw = options.search?.trim().toLowerCase() ?? '';
    const tagFilter = options.tag?.trim() ?? '';
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    let rows = [...this.readings.values()]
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
        const ver = this.verifications.get(r.chartId);
        return !ver || Boolean(ver.deletedAt) || ver.outcome === 'pending';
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
    return rows.map((r) => structuredClone(r));
  }

  async getReading(chartId: string): Promise<SyncReadingPayload | null> {
    const found = this.readings.get(chartId);
    return found ? structuredClone(found) : null;
  }

  async upsertReading(reading: SyncReadingPayload, options: WriteEntityOptions = {}): Promise<SyncReadingPayload> {
    const record = structuredClone(reading);
    this.readings.set(record.chartId, record);
    if (record.deletedAt) {
      this.tombstones.set(`readings:${record.chartId}`, {
        entity: 'readings',
        key: record.chartId,
        deletedAt: record.deletedAt,
        ...(record.syncSeq !== undefined ? { syncSeq: record.syncSeq } : {}),
        ...(record.cleared ? { cleared: true } : {})
      });
    } else {
      this.tombstones.delete(`readings:${record.chartId}`);
    }
    if (options.markDirty !== false) {
      this.dirty.set(`readings:${record.chartId}`, {
        entity: 'readings',
        key: record.chartId,
        updatedAt: record.updatedAt,
        deleted: Boolean(record.deletedAt)
      });
    }
    return structuredClone(record);
  }

  async deleteReading(
    chartId: string,
    deletedAt = new Date().toISOString(),
    options: DeleteReadingOptions = {}
  ): Promise<boolean> {
    const existing = this.readings.get(chartId);
    const markDirty = options.markDirty !== false;

    if (options.cleared) {
      this.readings.delete(chartId);
      this.verifications.delete(chartId);
      this.dirty.delete(`readings:${chartId}`);
      this.dirty.delete(`verifications:${chartId}`);
      for (const [uid, interp] of this.interpretations) {
        if (interp.chartId === chartId) {
          this.interpretations.delete(uid);
          this.dirty.delete(`interpretations:${uid}`);
        }
      }
      this.tombstones.set(`readings:${chartId}`, {
        entity: 'readings',
        key: chartId,
        deletedAt,
        cleared: true
      });
      if (markDirty) {
        this.dirty.set(`readings:${chartId}`, {
          entity: 'readings',
          key: chartId,
          updatedAt: deletedAt,
          deleted: true
        });
      }
      return Boolean(existing);
    }

    if (!existing) return false;
    this.readings.set(chartId, { ...existing, deletedAt, updatedAt: deletedAt });
    this.tombstones.set(`readings:${chartId}`, {
      entity: 'readings',
      key: chartId,
      deletedAt
    });
    const verification = this.verifications.get(chartId);
    if (verification && !verification.deletedAt) {
      this.verifications.set(chartId, { ...verification, deletedAt, updatedAt: deletedAt });
      this.tombstones.set(`verifications:${chartId}`, {
        entity: 'verifications',
        key: chartId,
        deletedAt
      });
      if (markDirty) {
        this.dirty.set(`verifications:${chartId}`, {
          entity: 'verifications',
          key: chartId,
          updatedAt: deletedAt,
          deleted: true
        });
      }
    }
    if (markDirty) {
      this.dirty.set(`readings:${chartId}`, {
        entity: 'readings',
        key: chartId,
        updatedAt: deletedAt,
        deleted: true
      });
    }
    return true;
  }

  async listVerifications(options: { includeDeleted?: boolean } = {}): Promise<SyncVerificationPayload[]> {
    return [...this.verifications.values()]
      .filter((v) => options.includeDeleted || !v.deletedAt)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((v) => structuredClone(v));
  }

  async getVerification(chartId: string): Promise<SyncVerificationPayload | null> {
    const found = this.verifications.get(chartId);
    return found ? structuredClone(found) : null;
  }

  async upsertVerification(
    verification: SyncVerificationPayload,
    options: WriteEntityOptions = {}
  ): Promise<SyncVerificationPayload> {
    const record = structuredClone(verification);
    this.verifications.set(record.chartId, record);
    if (record.deletedAt) {
      this.tombstones.set(`verifications:${record.chartId}`, {
        entity: 'verifications',
        key: record.chartId,
        deletedAt: record.deletedAt,
        ...(record.syncSeq !== undefined ? { syncSeq: record.syncSeq } : {})
      });
    } else {
      this.tombstones.delete(`verifications:${record.chartId}`);
    }
    if (options.markDirty !== false) {
      this.dirty.set(`verifications:${record.chartId}`, {
        entity: 'verifications',
        key: record.chartId,
        updatedAt: record.updatedAt,
        deleted: Boolean(record.deletedAt)
      });
    }
    return structuredClone(record);
  }

  async deleteVerification(
    chartId: string,
    deletedAt = new Date().toISOString(),
    options: WriteEntityOptions = {}
  ): Promise<boolean> {
    const existing = this.verifications.get(chartId);
    if (!existing) return false;
    this.verifications.set(chartId, { ...existing, deletedAt, updatedAt: deletedAt });
    this.tombstones.set(`verifications:${chartId}`, {
      entity: 'verifications',
      key: chartId,
      deletedAt
    });
    if (options.markDirty !== false) {
      this.dirty.set(`verifications:${chartId}`, {
        entity: 'verifications',
        key: chartId,
        updatedAt: deletedAt,
        deleted: true
      });
    }
    return true;
  }

  async listInterpretations(chartId?: string): Promise<SyncInterpretationPayload[]> {
    return [...this.interpretations.values()]
      .filter((it) => !chartId || it.chartId === chartId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.clientUid.localeCompare(b.clientUid))
      .map((it) => structuredClone(it));
  }

  async getInterpretation(clientUid: string): Promise<SyncInterpretationPayload | null> {
    const found = this.interpretations.get(clientUid);
    return found ? structuredClone(found) : null;
  }

  async upsertInterpretation(
    interpretation: SyncInterpretationPayload,
    options: WriteEntityOptions = {}
  ): Promise<SyncInterpretationPayload> {
    const record = structuredClone(interpretation);
    this.interpretations.set(record.clientUid, record);
    if (options.markDirty !== false) {
      this.dirty.set(`interpretations:${record.clientUid}`, {
        entity: 'interpretations',
        key: record.clientUid,
        updatedAt: record.createdAt,
        deleted: false
      });
    }
    return structuredClone(record);
  }

  async deleteInterpretationsByChart(chartId: string): Promise<number> {
    let removed = 0;
    for (const [uid, item] of this.interpretations) {
      if (item.chartId === chartId) {
        this.interpretations.delete(uid);
        this.dirty.delete(`interpretations:${uid}`);
        removed += 1;
      }
    }
    return removed;
  }

  async listStrategies(): Promise<SyncStrategyPayload[]> {
    return [...this.strategies.values()]
      .sort((a, b) => a.version - b.version)
      .map((s) => structuredClone(s));
  }

  async getStrategy(version: number): Promise<SyncStrategyPayload | null> {
    const found = this.strategies.get(version);
    return found ? structuredClone(found) : null;
  }

  async upsertStrategy(strategy: SyncStrategyPayload, options: WriteEntityOptions = {}): Promise<SyncStrategyPayload> {
    const record = structuredClone(strategy);
    this.strategies.set(record.version, record);
    if (options.markDirty !== false) {
      this.dirty.set(`strategies:${record.version}`, {
        entity: 'strategies',
        key: String(record.version),
        updatedAt: record.updatedAt,
        deleted: false
      });
    }
    return structuredClone(record);
  }

  async listAiConfigs(options: { includeDeleted?: boolean } = {}): Promise<SyncAiConfigPayload[]> {
    return [...this.aiConfigs.values()]
      .filter((c) => options.includeDeleted || !c.deletedAt)
      .sort((a, b) => Number(b.isActive) - Number(a.isActive) || a.name.localeCompare(b.name))
      .map((c) => structuredClone(c));
  }

  async getAiConfig(name: string): Promise<SyncAiConfigPayload | null> {
    const found = this.aiConfigs.get(name);
    return found ? structuredClone(found) : null;
  }

  async upsertAiConfig(config: SyncAiConfigPayload, options: WriteEntityOptions = {}): Promise<SyncAiConfigPayload> {
    const record = structuredClone(config);
    this.aiConfigs.set(record.name, record);
    if (record.deletedAt) {
      this.tombstones.set(`aiConfigs:${record.name}`, {
        entity: 'aiConfigs',
        key: record.name,
        deletedAt: record.deletedAt,
        ...(record.syncSeq !== undefined ? { syncSeq: record.syncSeq } : {})
      });
    } else {
      this.tombstones.delete(`aiConfigs:${record.name}`);
    }
    if (options.markDirty !== false) {
      this.dirty.set(`aiConfigs:${record.name}`, {
        entity: 'aiConfigs',
        key: record.name,
        updatedAt: record.updatedAt,
        deleted: Boolean(record.deletedAt)
      });
    }
    return structuredClone(record);
  }

  async deleteAiConfig(
    name: string,
    deletedAt = new Date().toISOString(),
    options: WriteEntityOptions = {}
  ): Promise<boolean> {
    const existing = this.aiConfigs.get(name);
    if (!existing) return false;
    this.aiConfigs.set(name, { ...existing, isActive: false, deletedAt, updatedAt: deletedAt });
    this.tombstones.set(`aiConfigs:${name}`, {
      entity: 'aiConfigs',
      key: name,
      deletedAt
    });
    if (options.markDirty !== false) {
      this.dirty.set(`aiConfigs:${name}`, {
        entity: 'aiConfigs',
        key: name,
        updatedAt: deletedAt,
        deleted: true
      });
    }
    return true;
  }

  async listTombstones(): Promise<SyncTombstone[]> {
    return [...this.tombstones.values()]
      .sort((a, b) => a.deletedAt.localeCompare(b.deletedAt))
      .map((t) => structuredClone(t));
  }

  async getTombstone(entity: SyncEntityType, key: string): Promise<SyncTombstone | null> {
    const found = this.tombstones.get(`${entity}:${key}`);
    return found ? structuredClone(found) : null;
  }

  async upsertTombstone(tombstone: SyncTombstone, options: WriteEntityOptions = {}): Promise<SyncTombstone> {
    const existing = this.tombstones.get(`${tombstone.entity}:${tombstone.key}`);
    const cleared = Boolean(existing?.cleared || tombstone.cleared);
    const record: SyncTombstone = structuredClone({
      ...tombstone,
      ...(cleared ? { cleared: true } : {})
    });
    if (!cleared) delete record.cleared;
    this.tombstones.set(`${record.entity}:${record.key}`, record);
    if (options.markDirty !== false) {
      this.dirty.set(`${record.entity}:${record.key}`, {
        entity: record.entity,
        key: record.key,
        updatedAt: record.deletedAt,
        deleted: true
      });
    }
    return structuredClone(record);
  }

  async getSyncState(): Promise<LocalSyncState> {
    return structuredClone(this.syncState);
  }

  async updateSyncState(patch: Partial<LocalSyncState>): Promise<LocalSyncState> {
    this.syncState = structuredClone({
      ...this.syncState,
      ...patch,
      cloudWatermarks: patch.cloudWatermarks
        ? { ...patch.cloudWatermarks }
        : { ...this.syncState.cloudWatermarks }
    });
    return structuredClone(this.syncState);
  }

  async listDirtyChanges(): Promise<DirtyChangeEntry[]> {
    return [...this.dirty.values()].map((d) => structuredClone(d));
  }

  async markDirty(entry: DirtyChangeEntry): Promise<void> {
    this.dirty.set(`${entry.entity}:${entry.key}`, structuredClone(entry));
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
      this.dirty.clear();
      return;
    }
    for (const item of entries) {
      const id = `${item.entity}:${item.key}`;
      const current = this.dirty.get(id);
      if (!current) continue;
      if (item.expectedUpdatedAt !== undefined && current.updatedAt !== item.expectedUpdatedAt) continue;
      if (item.expectedDeleted !== undefined && current.deleted !== item.expectedDeleted) continue;
      this.dirty.delete(id);
    }
  }

  async exportSnapshot(options: ExportSnapshotOptions = {}): Promise<LocalSnapshot> {
    const includeDeleted = options.includeDeleted ?? true;
    const includeAiKeys = options.includeAiKeys ?? false;
    const readings = await this.listReadings({ includeDeleted });
    const verifications = await this.listVerifications({ includeDeleted });
    const interpretations = await this.listInterpretations();
    const strategies = await this.listStrategies();
    const aiConfigs = sanitizeAiConfigsForExport(await this.listAiConfigs({ includeDeleted }), includeAiKeys);
    const tombstones = includeDeleted ? await this.listTombstones() : [];
    return {
      changes: { readings, verifications, interpretations, strategies, aiConfigs },
      tombstones
    };
  }

  async exportDirtyChanges(options: { includeAiKeys?: boolean } = {}): Promise<LocalSnapshot> {
    const includeAiKeys = options.includeAiKeys ?? false;
    const readings: SyncReadingPayload[] = [];
    const verifications: SyncVerificationPayload[] = [];
    const interpretations: SyncInterpretationPayload[] = [];
    const strategies: SyncStrategyPayload[] = [];
    const aiConfigs: SyncAiConfigPayload[] = [];
    const tombstones: SyncTombstone[] = [];

    for (const entry of this.dirty.values()) {
      const tomb = this.tombstones.get(`${entry.entity}:${entry.key}`);
      if (tomb && entry.deleted) tombstones.push(structuredClone(tomb));

      if (entry.entity === 'readings') {
        const rec = this.readings.get(entry.key);
        if (rec) readings.push(structuredClone(rec));
      } else if (entry.entity === 'verifications') {
        const rec = this.verifications.get(entry.key);
        if (rec) verifications.push(structuredClone(rec));
      } else if (entry.entity === 'interpretations') {
        const rec = this.interpretations.get(entry.key);
        if (rec) interpretations.push(structuredClone(rec));
      } else if (entry.entity === 'strategies') {
        const rec = this.strategies.get(Number(entry.key));
        if (rec) strategies.push(structuredClone(rec));
      } else if (entry.entity === 'aiConfigs') {
        const rec = this.aiConfigs.get(entry.key);
        if (rec) aiConfigs.push(...sanitizeAiConfigsForExport([rec], includeAiKeys));
      }
    }

    return {
      changes: { readings, verifications, interpretations, strategies, aiConfigs },
      tombstones
    };
  }

  async transaction<T>(fn: (txRepo: LocalRepository) => Promise<T>): Promise<T> {
    if (this.inTransaction) {
      return fn(this);
    }
    const run = async (): Promise<T> => {
      const backup = {
        readings: structuredClone(this.readings),
        verifications: structuredClone(this.verifications),
        interpretations: structuredClone(this.interpretations),
        strategies: structuredClone(this.strategies),
        aiConfigs: structuredClone(this.aiConfigs),
        tombstones: structuredClone(this.tombstones),
        dirty: structuredClone(this.dirty),
        syncState: structuredClone(this.syncState)
      };
      this.inTransaction = true;
      try {
        return await fn(this);
      } catch (err) {
        this.readings = backup.readings;
        this.verifications = backup.verifications;
        this.interpretations = backup.interpretations;
        this.strategies = backup.strategies;
        this.aiConfigs = backup.aiConfigs;
        this.tombstones = backup.tombstones;
        this.dirty = backup.dirty;
        this.syncState = backup.syncState;
        throw err;
      } finally {
        this.inTransaction = false;
      }
    };
    const next = this.txChain.then(run, run);
    this.txChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }
}
