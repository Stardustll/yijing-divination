import { isLegacyLocalRuleProvider } from '@yijing/contracts';
import type {
  CloudSyncTargetConfig,
  DivinationMode,
  SyncAiConfigPayload,
  SyncChangeSet,
  SyncEntityType,
  SyncInterpretationPayload,
  SyncReadingPayload,
  SyncStrategyPayload,
  SyncTombstone,
  SyncVerificationPayload
} from '@yijing/contracts';

/**
 * Self-hosted server sync target persisted inside LocalSyncState.
 */
export interface ServerSyncTargetConfig {
  provider: 'server';
  serverUrl: string;
  userId?: string;
  includeAiKeys?: boolean;
}

/**
 * Active sync target configured on a local device (self-hosted server or WebDAV/S3 personal cloud).
 */
export type LocalSyncTargetConfig = ServerSyncTargetConfig | CloudSyncTargetConfig;

/**
 * Persistent local sync state tracked per ownerId.
 */
export interface LocalSyncState {
  cursor: number;
  deviceId: string;
  lastSyncedAt: string | null;
  targetConfig: LocalSyncTargetConfig | null;
  cloudWatermarks: Record<string, number>;
  cloudTargetKey: string | null;
  cursorServerUrl: string | null;
  appliedDeploymentRevision: number;
}

/**
 * Optimistic dirty-queue removal condition: when expected values are provided, the dirty entry is only
 * cleared if its current updatedAt/deleted state still matches what the caller observed.
 */
export interface DirtyClearExpectation {
  entity: SyncEntityType;
  key: string;
  expectedUpdatedAt?: string;
  expectedDeleted?: boolean;
}

/**
 * Outgoing dirty entity key recorded by LocalRepository mutations until flushed by sync.
 */
export interface DirtyChangeEntry {
  entity: SyncEntityType;
  key: string;
  updatedAt: string;
  deleted: boolean;
}

/**
 * Combined changes and tombstones exported from or applied to a LocalRepository.
 */
export interface LocalSnapshot {
  changes: SyncChangeSet;
  tombstones: SyncTombstone[];
}

/**
 * Optional query filters for listing local readings.
 */
export interface ListReadingsOptions {
  includeDeleted?: boolean;
  mode?: DivinationMode;
  categoryId?: string;
  search?: string;
  starred?: boolean;
  tag?: string;
  from?: string;
  to?: string;
  dueRemindOnly?: boolean;
  limit?: number;
  offset?: number;
}

/**
 * Optional write behavior when mutating LocalRepository entities.
 */
export interface WriteEntityOptions {
  markDirty?: boolean;
}

/**
 * Optional delete behavior for readings.
 */
export interface DeleteReadingOptions extends WriteEntityOptions {
  cleared?: boolean;
}

/**
 * Options for exporting a snapshot or dirty change bundle from a LocalRepository.
 */
export interface ExportSnapshotOptions {
  includeDeleted?: boolean;
  includeAiKeys?: boolean;
}

/**
 * Cross-platform local storage contract shared by Memory, SQLite (Tauri/Capacitor/Node), and IndexedDB drivers.
 */
export interface LocalRepository {
  readonly ownerId: string;

  init(): Promise<void>;
  clearAll(): Promise<void>;

  listReadings(options?: ListReadingsOptions): Promise<SyncReadingPayload[]>;
  getReading(chartId: string): Promise<SyncReadingPayload | null>;
  upsertReading(reading: SyncReadingPayload, options?: WriteEntityOptions): Promise<SyncReadingPayload>;
  deleteReading(chartId: string, deletedAt?: string, options?: DeleteReadingOptions): Promise<boolean>;

  listVerifications(options?: { includeDeleted?: boolean }): Promise<SyncVerificationPayload[]>;
  getVerification(chartId: string): Promise<SyncVerificationPayload | null>;
  upsertVerification(verification: SyncVerificationPayload, options?: WriteEntityOptions): Promise<SyncVerificationPayload>;
  deleteVerification(chartId: string, deletedAt?: string, options?: WriteEntityOptions): Promise<boolean>;

  listInterpretations(chartId?: string): Promise<SyncInterpretationPayload[]>;
  getInterpretation(clientUid: string): Promise<SyncInterpretationPayload | null>;
  upsertInterpretation(interpretation: SyncInterpretationPayload, options?: WriteEntityOptions): Promise<SyncInterpretationPayload>;
  deleteInterpretationsByChart(chartId: string): Promise<number>;

  listStrategies(): Promise<SyncStrategyPayload[]>;
  getStrategy(version: number): Promise<SyncStrategyPayload | null>;
  upsertStrategy(strategy: SyncStrategyPayload, options?: WriteEntityOptions): Promise<SyncStrategyPayload>;

  listAiConfigs(options?: { includeDeleted?: boolean }): Promise<SyncAiConfigPayload[]>;
  getAiConfig(name: string): Promise<SyncAiConfigPayload | null>;
  upsertAiConfig(config: SyncAiConfigPayload, options?: WriteEntityOptions): Promise<SyncAiConfigPayload>;
  deleteAiConfig(name: string, deletedAt?: string, options?: WriteEntityOptions): Promise<boolean>;

  listTombstones(): Promise<SyncTombstone[]>;
  getTombstone(entity: SyncEntityType, key: string): Promise<SyncTombstone | null>;
  upsertTombstone(tombstone: SyncTombstone, options?: WriteEntityOptions): Promise<SyncTombstone>;

  getSyncState(): Promise<LocalSyncState>;
  updateSyncState(patch: Partial<LocalSyncState>): Promise<LocalSyncState>;

  listDirtyChanges(): Promise<DirtyChangeEntry[]>;
  markDirty(entry: DirtyChangeEntry): Promise<void>;
  clearDirtyChanges(entries?: ReadonlyArray<DirtyClearExpectation>): Promise<void>;

  exportSnapshot(options?: ExportSnapshotOptions): Promise<LocalSnapshot>;
  exportDirtyChanges(options?: { includeAiKeys?: boolean }): Promise<LocalSnapshot>;

  transaction<T>(fn: (txRepo: LocalRepository) => Promise<T>): Promise<T>;
}

/**
 * Generate a URL-safe device identifier using Web Crypto randomness.
 *
 * @param prefix Optional prefix for readability.
 * @returns Stable random device identifier.
 */
export function generateDeviceId(prefix = 'dev'): string {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i]!.toString(16).padStart(2, '0');
  }
  return `${prefix}-${hex}`;
}

/**
 * Create a default LocalSyncState initialized at cursor 0.
 *
 * @param deviceId Optional explicit device identifier.
 * @returns Fresh LocalSyncState object.
 */
export function createDefaultSyncState(deviceId?: string): LocalSyncState {
  return {
    cursor: 0,
    deviceId: deviceId || generateDeviceId(),
    lastSyncedAt: null,
    targetConfig: null,
    cloudWatermarks: {},
    cloudTargetKey: null,
    cursorServerUrl: null,
    appliedDeploymentRevision: 0
  };
}

/**
 * Strip apiKey from AI config payloads when includeAiKeys is false while retaining hasApiKey.
 * Also silently drops legacy `local-rule` rows (已下线的本地模板解卦渠道): only used to filter
 * historical records on export, never re-emit them to sync archives or server pushes.
 *
 * @param configs AI config payload list.
 * @param includeAiKeys Whether raw API keys should be preserved.
 * @returns Sanitized AI config payload copies.
 */
export function sanitizeAiConfigsForExport(
  configs: readonly SyncAiConfigPayload[],
  includeAiKeys: boolean
): SyncAiConfigPayload[] {
  return configs
    .filter((cfg) => !isLegacyLocalRuleProvider(cfg.provider))
    .map((cfg) => {
      const copy = structuredClone(cfg);
      if (!includeAiKeys || copy.deletedAt) {
        delete copy.apiKey;
      }
      return copy;
    });
}
