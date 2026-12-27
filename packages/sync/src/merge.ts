import type {
  StrategyDeploymentRecord,
  SyncAiConfigPayload,
  SyncChangeSet,
  SyncConflictDecision,
  SyncConflictResolutionItem,
  SyncEntityKeySummary,
  SyncEntityReport,
  SyncEntityType,
  SyncPreflightConflict,
  SyncPreflightResponse,
  SyncReadingPayload,
  SyncReport,
  SyncStrategyPayload,
  SyncTombstone,
  SyncVerificationPayload
} from '@yijing/contracts';
import { sha256Hex } from './crypto/e2ee.js';
import type { LocalRepository, LocalSnapshot } from './repository/types.js';

/**
 * Recursively sort object keys and serialize to canonical JSON for deterministic hashing and checksums.
 *
 * @param value Any JSON-compatible value.
 * @returns Canonical JSON string.
 */
export function canonicalJson(value: unknown): string {
  const sortValue = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(sortValue);
    if (input && typeof input === 'object') {
      const sorted: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      for (const key of Object.keys(input as Record<string, unknown>).sort()) {
        const val = (input as Record<string, unknown>)[key];
        if (val !== undefined) {
          Object.defineProperty(sorted, key, {
            value: sortValue(val),
            enumerable: true,
            configurable: true,
            writable: true
          });
        }
      }
      return sorted;
    }
    return input;
  };
  return JSON.stringify(sortValue(value));
}

/**
 * Compare two ISO-8601 timestamps chronologically, falling back to lexicographical comparison.
 *
 * @param a First ISO timestamp string.
 * @param b Second ISO timestamp string.
 * @returns Positive if a > b, negative if a < b, 0 if equal.
 */
export function compareIsoTimestamps(a: string | null | undefined, b: string | null | undefined): number {
  const left = a ?? '';
  const right = b ?? '';
  if (left === right) return 0;
  const leftMs = Date.parse(left);
  const rightMs = Date.parse(right);
  if (Number.isFinite(leftMs) && Number.isFinite(rightMs) && leftMs !== rightMs) {
    return leftMs > rightMs ? 1 : -1;
  }
  return left > right ? 1 : -1;
}

/**
 * Compute deterministic SHA-256 content hash for a sync record, ignoring volatile sync metadata.
 *
 * @param entity Entity collection name.
 * @param record Entity record payload.
 * @returns 64-character lowercase SHA-256 hex digest.
 */
export async function computeRecordContentHash(
  entity: SyncEntityType,
  record: Record<string, unknown>
): Promise<string> {
  const stripped: Record<string, unknown> = { ...record };
  delete stripped.updatedAt;
  delete stripped.syncSeq;
  delete stripped.deletedAt;
  if (entity === 'aiConfigs' && !stripped.apiKey) {
    delete stripped.apiKey;
  }
  return sha256Hex(canonicalJson(stripped));
}

/**
 * Build lightweight `SyncEntityKeySummary[]` entries for preflight conflict detection.
 *
 * @param input Local snapshot or SyncChangeSet.
 * @returns Array of entity key summaries with canonical SHA-256 content hashes.
 */
export async function buildEntityKeySummaries(
  input: LocalSnapshot | SyncChangeSet
): Promise<SyncEntityKeySummary[]> {
  const changes: SyncChangeSet = 'changes' in input ? input.changes : input;
  const tombstones: SyncTombstone[] = 'tombstones' in input ? input.tombstones : [];
  const summaries = new Map<string, SyncEntityKeySummary>();

  for (const r of changes.readings) {
    summaries.set(`readings:${r.chartId}`, {
      entity: 'readings',
      key: r.chartId,
      syncSeq: r.syncSeq ?? 0,
      updatedAt: r.updatedAt,
      contentHash: await computeRecordContentHash('readings', r as unknown as Record<string, unknown>),
      deleted: Boolean(r.deletedAt)
    });
  }
  for (const v of changes.verifications) {
    summaries.set(`verifications:${v.chartId}`, {
      entity: 'verifications',
      key: v.chartId,
      syncSeq: v.syncSeq ?? 0,
      updatedAt: v.updatedAt,
      contentHash: await computeRecordContentHash('verifications', v as unknown as Record<string, unknown>),
      deleted: Boolean(v.deletedAt)
    });
  }
  for (const it of changes.interpretations) {
    summaries.set(`interpretations:${it.clientUid}`, {
      entity: 'interpretations',
      key: it.clientUid,
      syncSeq: it.syncSeq ?? 0,
      updatedAt: it.createdAt,
      contentHash: await computeRecordContentHash('interpretations', it as unknown as Record<string, unknown>),
      deleted: false
    });
  }
  for (const s of changes.strategies) {
    summaries.set(`strategies:${s.version}`, {
      entity: 'strategies',
      key: String(s.version),
      syncSeq: s.syncSeq ?? 0,
      updatedAt: s.updatedAt,
      contentHash: await computeRecordContentHash('strategies', s as unknown as Record<string, unknown>),
      deleted: false
    });
  }
  for (const c of changes.aiConfigs) {
    summaries.set(`aiConfigs:${c.name}`, {
      entity: 'aiConfigs',
      key: c.name,
      syncSeq: c.syncSeq ?? 0,
      updatedAt: c.updatedAt,
      contentHash: await computeRecordContentHash('aiConfigs', c as unknown as Record<string, unknown>),
      deleted: Boolean(c.deletedAt)
    });
  }
  for (const t of tombstones) {
    const id = `${t.entity}:${t.key}`;
    if (!summaries.has(id)) {
      summaries.set(id, {
        entity: t.entity,
        key: t.key,
        syncSeq: t.syncSeq ?? 0,
        updatedAt: t.deletedAt,
        contentHash: await sha256Hex(`tombstone:${t.entity}:${t.key}:${Boolean(t.cleared)}`),
        deleted: true
      });
    }
  }

  return [...summaries.values()];
}

export interface PreflightConflictOptions {
  baseCursor?: number;
  dirtyKeys?: ReadonlySet<string>;
}

/**
 * Detect conflicting entity edits between a local snapshot/summary and a remote summary.
 *
 * @param localSnapshot Local repository snapshot, change set, or precomputed key summaries.
 * @param remoteSummary Remote key summaries or SyncPreflightResponse containing `cloudKeys`.
 * @param options Optional cursor and dirty-key filter for incremental sync conflict scoping.
 * @returns List of conflicting entity pairs.
 */
export async function computePreflightConflicts(
  localSnapshot: LocalSnapshot | SyncChangeSet | readonly SyncEntityKeySummary[],
  remoteSummary: readonly SyncEntityKeySummary[] | Pick<SyncPreflightResponse, 'cloudKeys'>,
  options: PreflightConflictOptions = {}
): Promise<SyncPreflightConflict[]> {
  const localKeys = Array.isArray(localSnapshot)
    ? localSnapshot
    : await buildEntityKeySummaries(localSnapshot as LocalSnapshot | SyncChangeSet);
  const cloudKeys = Array.isArray(remoteSummary)
    ? remoteSummary
    : (remoteSummary as Pick<SyncPreflightResponse, 'cloudKeys'>).cloudKeys;

  const cloudMap = new Map<string, SyncEntityKeySummary>();
  for (const item of cloudKeys) {
    cloudMap.set(`${item.entity}:${item.key}`, item);
  }

  const baseCursor = options.baseCursor ?? 0;
  const conflicts: SyncPreflightConflict[] = [];

  for (const local of localKeys) {
    const id = `${local.entity}:${local.key}`;
    const cloud = cloudMap.get(id);
    if (!cloud) continue;
    if (local.contentHash === cloud.contentHash && local.deleted === cloud.deleted) continue;

    if (options.dirtyKeys) {
      const localModified = baseCursor === 0 || options.dirtyKeys.has(id);
      const cloudModified = baseCursor === 0 || cloud.syncSeq > baseCursor;
      if (!localModified || !cloudModified) continue;
    }

    conflicts.push({
      entity: local.entity,
      key: local.key,
      local,
      cloud
    });
  }

  return conflicts;
}

export interface IncomingSyncBundle {
  changes?: Partial<SyncChangeSet>;
  tombstones?: readonly SyncTombstone[];
  strategyDeployment?: StrategyDeploymentRecord | null;
}

export interface MergeSyncOptions {
  conflictDecisions?: readonly SyncConflictResolutionItem[];
  persistApiKeys?: boolean;
  acceptClearReceipts?: boolean;
  markAppliedDirty?: boolean;
  markConflictCopyDirty?: boolean;
  now?: string;
}

export interface DuplicatedConflictKey {
  entity: SyncEntityType;
  originalKey: string;
  copyKey: string;
}

export interface MergeSyncResult {
  report: SyncReport;
  duplicatedKeys: DuplicatedConflictKey[];
  appliedDeployment: boolean;
}

function makeEntityReport(): SyncEntityReport {
  return { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 };
}

function makeDistinctCopyKey(baseKey: string, existingKeys: ReadonlySet<string>, maxLen: number): string {
  for (let i = 1; i <= 9999; i += 1) {
    const suffix = `-copy-${i}`;
    const candidate = `${baseKey.slice(0, maxLen - suffix.length)}${suffix}`;
    if (!existingKeys.has(candidate)) return candidate;
  }
  return `${baseKey.slice(0, maxLen - 9)}-${Date.now().toString(36).slice(-8)}`;
}

function isMaskedOrCipherApiKey(key: string): boolean {
  return !key || key.includes('****') || /^\*+$/.test(key) || key.startsWith('enc:v1:');
}

/**
 * Deterministically merge incoming changes and tombstones into a `LocalRepository`.
 * Applies LWW by `updatedAt`, soft-delete `deletedAt` tombstone propagation, `clientUid`
 * idempotent deduplication for interpretations, and explicit `local` | `cloud` | `both` decisions.
 *
 * @param localRepo Target local repository.
 * @param incoming Incoming entity changes, tombstones, and optional strategy deployment.
 * @param options Merge behavior flags and conflict resolution decisions.
 * @returns Structured SyncReport, duplicated keys created by `both` decisions, and deployment status.
 */
export async function mergeSyncChanges(
  localRepo: LocalRepository,
  incoming: IncomingSyncBundle,
  options: MergeSyncOptions = {}
): Promise<MergeSyncResult> {
  const persistApiKeys = options.persistApiKeys ?? true;
  const acceptClearReceipts = options.acceptClearReceipts ?? true;
  const markAppliedDirty = options.markAppliedDirty ?? false;
  const markConflictCopyDirty = options.markConflictCopyDirty ?? true;
  const now = options.now ?? new Date().toISOString();

  const decisionMap = new Map<string, SyncConflictDecision>();
  for (const item of options.conflictDecisions ?? []) {
    decisionMap.set(`${item.entity}:${item.key}`, item.decision);
  }

  const byEntity: SyncReport['byEntity'] = {
    readings: makeEntityReport(),
    verifications: makeEntityReport(),
    interpretations: makeEntityReport(),
    strategies: makeEntityReport(),
    aiConfigs: makeEntityReport()
  };
  const duplicatedKeys: DuplicatedConflictKey[] = [];
  const readingCopyMap = new Map<string, string>();
  const clearedReadingIds = new Set<string>();
  const acceptedRemoteKeys: Array<{ entity: SyncEntityType; key: string }> = [];
  let appliedDeployment = false;

  await localRepo.transaction(async () => {
    const changes = incoming.changes ?? {};
    const tombstones = incoming.tombstones ?? [];

    // 1. Merge strategies first so reading/interpretation version references stay consistent
    const existingStrategies = await localRepo.listStrategies();
    let maxStrategyVersion = existingStrategies.reduce((m, s) => Math.max(m, s.version), 0);

    for (const st of changes.strategies ?? []) {
      const local = await localRepo.getStrategy(st.version);
      const decision = decisionMap.get(`strategies:${st.version}`);
      if (!local) {
        const record: SyncStrategyPayload = {
          ...structuredClone(st),
          isActive: existingStrategies.length === 0 ? st.isActive : false
        };
        await localRepo.upsertStrategy(record, { markDirty: markAppliedDirty });
        maxStrategyVersion = Math.max(maxStrategyVersion, st.version);
        byEntity.strategies.accepted += 1;
        byEntity.strategies.pulled += 1;
        continue;
      }

      const [inHash, locHash] = await Promise.all([
        computeRecordContentHash('strategies', st as unknown as Record<string, unknown>),
        computeRecordContentHash('strategies', local as unknown as Record<string, unknown>)
      ]);
      if (inHash === locHash) {
        byEntity.strategies.unchanged += 1;
        continue;
      }

      if (decision === 'local') {
        byEntity.strategies.serverWins += 1;
        continue;
      }

      if (decision === 'both') {
        maxStrategyVersion += 1;
        const copyVersion = maxStrategyVersion;
        const localCopy: SyncStrategyPayload = {
          ...structuredClone(local),
          version: copyVersion,
          name: `${local.name.slice(0, 108)} (本地副本)`,
          updatedAt: now
        };
        await localRepo.upsertStrategy(localCopy, { markDirty: markConflictCopyDirty });
        await localRepo.upsertStrategy(
          { ...structuredClone(st), isActive: false },
          { markDirty: markAppliedDirty }
        );
        if (!markAppliedDirty) acceptedRemoteKeys.push({ entity: 'strategies', key: String(st.version) });
        duplicatedKeys.push({
          entity: 'strategies',
          originalKey: String(st.version),
          copyKey: String(copyVersion)
        });
        byEntity.strategies.duplicated += 1;
        byEntity.strategies.accepted += 1;
        byEntity.strategies.pulled += 1;
        continue;
      }

      const cmp = compareIsoTimestamps(st.updatedAt, local.updatedAt);
      if (decision === 'cloud' || cmp > 0 || (cmp === 0 && inHash > locHash)) {
        await localRepo.upsertStrategy(
          { ...structuredClone(st), isActive: local.isActive },
          { markDirty: markAppliedDirty }
        );
        if (!markAppliedDirty) acceptedRemoteKeys.push({ entity: 'strategies', key: String(st.version) });
        byEntity.strategies.accepted += 1;
        byEntity.strategies.pulled += 1;
      } else {
        byEntity.strategies.serverWins += 1;
      }
    }

    // Apply server-pushed strategy deployment if revision advanced
    const deployment = incoming.strategyDeployment;
    if (deployment) {
      const syncState = await localRepo.getSyncState();
      if (deployment.revision > syncState.appliedDeploymentRevision) {
        const allStrategies = await localRepo.listStrategies();
        for (const s of allStrategies) {
          if (s.isActive && s.version !== deployment.strategy.version) {
            await localRepo.upsertStrategy({ ...s, isActive: false }, { markDirty: false });
          }
        }
        const deployedPayload: SyncStrategyPayload = {
          version: deployment.strategy.version,
          name: deployment.strategy.name,
          isActive: true,
          config: structuredClone(deployment.strategy.config),
          changeSummary: deployment.strategy.changeSummary,
          rationale: deployment.strategy.rationale,
          evidenceChartIds: [...deployment.strategy.evidenceChartIds],
          createdBy: deployment.strategy.createdBy,
          createdAt: deployment.strategy.createdAt,
          updatedAt: deployment.strategy.updatedAt,
          ...(deployment.strategy.syncSeq !== undefined ? { syncSeq: deployment.strategy.syncSeq } : {})
        };
        await localRepo.upsertStrategy(deployedPayload, { markDirty: false });
        await localRepo.updateSyncState({ appliedDeploymentRevision: deployment.revision });
        appliedDeployment = true;
        byEntity.strategies.accepted += 1;
        byEntity.strategies.pulled += 1;
      }
    }

    // 2. Merge explicit incoming tombstones first
    const allLocalReadings = await localRepo.listReadings({ includeDeleted: true });
    const readingKeys = new Set(allLocalReadings.map((r) => r.chartId));
    const allLocalAiConfigs = await localRepo.listAiConfigs({ includeDeleted: true });
    const aiConfigNames = new Set(allLocalAiConfigs.map((c) => c.name));

    for (const tomb of tombstones) {
      const decision = decisionMap.get(`${tomb.entity}:${tomb.key}`);
      if (decision === 'local') {
        byEntity[tomb.entity].serverWins += 1;
        continue;
      }

      if (tomb.entity === 'readings') {
        const local = await localRepo.getReading(tomb.key);
        const existingTomb = await localRepo.getTombstone('readings', tomb.key);
        if (tomb.cleared && acceptClearReceipts) {
          clearedReadingIds.add(tomb.key);
          await localRepo.deleteReading(tomb.key, tomb.deletedAt, { cleared: true, markDirty: markAppliedDirty });
          if (!markAppliedDirty) acceptedRemoteKeys.push({ entity: 'readings', key: tomb.key });
          byEntity.readings.accepted += 1;
          byEntity.readings.pulled += 1;
          continue;
        }
        if (decision === 'both' && local && !local.deletedAt) {
          let copyKey = readingCopyMap.get(local.chartId);
          if (!copyKey) {
            copyKey = makeDistinctCopyKey(local.chartId, readingKeys, 64);
            readingKeys.add(copyKey);
            readingCopyMap.set(local.chartId, copyKey);
          }
          const localCopy: SyncReadingPayload = {
            ...structuredClone(local),
            chartId: copyKey,
            updatedAt: now,
            chart: { ...structuredClone(local.chart), chartId: copyKey }
          };
          await localRepo.upsertReading(localCopy, { markDirty: markConflictCopyDirty });
          const localVer = await localRepo.getVerification(tomb.key);
          if (localVer && !localVer.deletedAt) {
            await localRepo.upsertVerification(
              { ...structuredClone(localVer), chartId: copyKey, updatedAt: now },
              { markDirty: markConflictCopyDirty }
            );
          }
          const localInterps = await localRepo.listInterpretations(tomb.key);
          for (const interp of localInterps) {
            const suffix = `-copy-${copyKey.slice(-6)}`;
            const copyUid = `${interp.clientUid.slice(0, 128 - suffix.length)}${suffix}`;
            await localRepo.upsertInterpretation(
              { ...structuredClone(interp), chartId: copyKey, clientUid: copyUid },
              { markDirty: markConflictCopyDirty }
            );
            if (!markAppliedDirty) {
              acceptedRemoteKeys.push({ entity: 'interpretations', key: interp.clientUid });
            }
          }
          await localRepo.deleteReading(tomb.key, tomb.deletedAt, { markDirty: markAppliedDirty });
          if (!markAppliedDirty) {
            acceptedRemoteKeys.push({ entity: 'readings', key: tomb.key });
            acceptedRemoteKeys.push({ entity: 'verifications', key: tomb.key });
          }
          duplicatedKeys.push({ entity: 'readings', originalKey: tomb.key, copyKey });
          byEntity.readings.duplicated += 1;
          byEntity.readings.accepted += 1;
          byEntity.readings.pulled += 1;
          continue;
        }
        const localTs = local?.updatedAt ?? existingTomb?.deletedAt ?? '';
        const cmp = compareIsoTimestamps(tomb.deletedAt, localTs);
        if (decision === 'cloud' || !local || cmp > 0 || (cmp === 0 && !local.deletedAt)) {
          if (local) {
            await localRepo.deleteReading(tomb.key, tomb.deletedAt, { markDirty: markAppliedDirty });
          } else {
            await localRepo.upsertTombstone(tomb, { markDirty: markAppliedDirty });
          }
          if (!markAppliedDirty) acceptedRemoteKeys.push({ entity: 'readings', key: tomb.key });
          byEntity.readings.accepted += 1;
          byEntity.readings.pulled += 1;
        } else if (cmp === 0 && Boolean(local.deletedAt)) {
          byEntity.readings.unchanged += 1;
        } else {
          byEntity.readings.serverWins += 1;
        }
      } else if (tomb.entity === 'verifications') {
        const local = await localRepo.getVerification(tomb.key);
        const existingTomb = await localRepo.getTombstone('verifications', tomb.key);
        if (decision === 'both' && local && !local.deletedAt) {
          let copyKey = readingCopyMap.get(tomb.key);
          if (!copyKey) {
            copyKey = makeDistinctCopyKey(tomb.key, readingKeys, 64);
            readingKeys.add(copyKey);
            readingCopyMap.set(tomb.key, copyKey);
            const parentReading = await localRepo.getReading(tomb.key);
            if (parentReading) {
              await localRepo.upsertReading(
                {
                  ...structuredClone(parentReading),
                  chartId: copyKey,
                  updatedAt: now,
                  chart: { ...structuredClone(parentReading.chart), chartId: copyKey }
                },
                { markDirty: markConflictCopyDirty }
              );
            }
          }
          await localRepo.upsertVerification(
            { ...structuredClone(local), chartId: copyKey, updatedAt: now },
            { markDirty: markConflictCopyDirty }
          );
          await localRepo.deleteVerification(tomb.key, tomb.deletedAt, { markDirty: markAppliedDirty });
          if (!markAppliedDirty) acceptedRemoteKeys.push({ entity: 'verifications', key: tomb.key });
          duplicatedKeys.push({ entity: 'verifications', originalKey: tomb.key, copyKey });
          byEntity.verifications.duplicated += 1;
          byEntity.verifications.accepted += 1;
          byEntity.verifications.pulled += 1;
          continue;
        }
        const localTs = local?.updatedAt ?? existingTomb?.deletedAt ?? '';
        const cmp = compareIsoTimestamps(tomb.deletedAt, localTs);
        if (decision === 'cloud' || !local || cmp > 0 || (cmp === 0 && !local.deletedAt)) {
          if (local) {
            await localRepo.deleteVerification(tomb.key, tomb.deletedAt, { markDirty: markAppliedDirty });
          } else {
            await localRepo.upsertTombstone(tomb, { markDirty: markAppliedDirty });
          }
          if (!markAppliedDirty) acceptedRemoteKeys.push({ entity: 'verifications', key: tomb.key });
          byEntity.verifications.accepted += 1;
          byEntity.verifications.pulled += 1;
        } else if (cmp === 0 && Boolean(local.deletedAt)) {
          byEntity.verifications.unchanged += 1;
        } else {
          byEntity.verifications.serverWins += 1;
        }
      } else if (tomb.entity === 'aiConfigs') {
        const local = await localRepo.getAiConfig(tomb.key);
        const existingTomb = await localRepo.getTombstone('aiConfigs', tomb.key);
        if (decision === 'both' && local && !local.deletedAt) {
          const copyName = makeDistinctCopyKey(tomb.key, aiConfigNames, 120);
          aiConfigNames.add(copyName);
          await localRepo.upsertAiConfig(
            { ...structuredClone(local), name: copyName, isActive: false, updatedAt: now },
            { markDirty: markConflictCopyDirty }
          );
          await localRepo.deleteAiConfig(tomb.key, tomb.deletedAt, { markDirty: markAppliedDirty });
          if (!markAppliedDirty) acceptedRemoteKeys.push({ entity: 'aiConfigs', key: tomb.key });
          duplicatedKeys.push({ entity: 'aiConfigs', originalKey: tomb.key, copyKey: copyName });
          byEntity.aiConfigs.duplicated += 1;
          byEntity.aiConfigs.accepted += 1;
          byEntity.aiConfigs.pulled += 1;
          continue;
        }
        const localTs = local?.updatedAt ?? existingTomb?.deletedAt ?? '';
        const cmp = compareIsoTimestamps(tomb.deletedAt, localTs);
        if (decision === 'cloud' || !local || cmp > 0 || (cmp === 0 && !local.deletedAt)) {
          if (local) {
            await localRepo.deleteAiConfig(tomb.key, tomb.deletedAt, { markDirty: markAppliedDirty });
          } else {
            await localRepo.upsertTombstone(tomb, { markDirty: markAppliedDirty });
          }
          if (!markAppliedDirty) acceptedRemoteKeys.push({ entity: 'aiConfigs', key: tomb.key });
          byEntity.aiConfigs.accepted += 1;
          byEntity.aiConfigs.pulled += 1;
        } else if (cmp === 0 && Boolean(local.deletedAt)) {
          byEntity.aiConfigs.unchanged += 1;
        } else {
          byEntity.aiConfigs.serverWins += 1;
        }
      }
    }

    // 3. Merge readings (LWW + soft-delete tombstone propagation + conflict decisions)
    for (const incomingReading of changes.readings ?? []) {
      const chartId = incomingReading.chartId;
      if (incomingReading.cleared && incomingReading.deletedAt && acceptClearReceipts) {
        clearedReadingIds.add(chartId);
        await localRepo.deleteReading(chartId, incomingReading.deletedAt, {
          cleared: true,
          markDirty: markAppliedDirty
        });
        if (!markAppliedDirty) acceptedRemoteKeys.push({ entity: 'readings', key: chartId });
        byEntity.readings.accepted += 1;
        byEntity.readings.pulled += 1;
        continue;
      }

      const decision = decisionMap.get(`readings:${chartId}`);
      const localTomb = await localRepo.getTombstone('readings', chartId);
      if (localTomb?.cleared && decision !== 'cloud') {
        const cmpTomb = compareIsoTimestamps(incomingReading.updatedAt, localTomb.deletedAt);
        if (cmpTomb <= 0) {
          if (incomingReading.deletedAt === localTomb.deletedAt) byEntity.readings.unchanged += 1;
          else byEntity.readings.serverWins += 1;
          continue;
        }
      }

      const local = await localRepo.getReading(chartId);
      if (!local) {
        if (localTomb && !incomingReading.deletedAt && decision !== 'cloud'
          && compareIsoTimestamps(localTomb.deletedAt, incomingReading.updatedAt) >= 0) {
          byEntity.readings.serverWins += 1;
          continue;
        }
        await localRepo.upsertReading(incomingReading, { markDirty: markAppliedDirty });
        readingKeys.add(chartId);
        byEntity.readings.accepted += 1;
        byEntity.readings.pulled += 1;
        continue;
      }

      const [inHash, locHash] = await Promise.all([
        computeRecordContentHash('readings', incomingReading as unknown as Record<string, unknown>),
        computeRecordContentHash('readings', local as unknown as Record<string, unknown>)
      ]);
      const sameDeleteState = Boolean(incomingReading.deletedAt) === Boolean(local.deletedAt);
      if (inHash === locHash && sameDeleteState) {
        byEntity.readings.unchanged += 1;
        continue;
      }

      if (decision === 'local') {
        byEntity.readings.serverWins += 1;
        continue;
      }

      if (decision === 'both') {
        let copyKey = readingCopyMap.get(chartId);
        if (!copyKey) {
          copyKey = makeDistinctCopyKey(chartId, readingKeys, 64);
          readingKeys.add(copyKey);
          readingCopyMap.set(chartId, copyKey);
          const localCopy: SyncReadingPayload = {
            ...structuredClone(local),
            chartId: copyKey,
            updatedAt: now,
            chart: { ...structuredClone(local.chart), chartId: copyKey }
          };
          await localRepo.upsertReading(localCopy, { markDirty: markConflictCopyDirty });
        }

        const localVer = await localRepo.getVerification(chartId);
        if (localVer && !localVer.deletedAt) {
          await localRepo.upsertVerification(
            { ...structuredClone(localVer), chartId: copyKey, updatedAt: now },
            { markDirty: markConflictCopyDirty }
          );
        }
        const localInterps = await localRepo.listInterpretations(chartId);
        for (const interp of localInterps) {
          const suffix = `-copy-${copyKey.slice(-6)}`;
          const copyUid = `${interp.clientUid.slice(0, 128 - suffix.length)}${suffix}`;
          await localRepo.upsertInterpretation(
            { ...structuredClone(interp), chartId: copyKey, clientUid: copyUid },
            { markDirty: markConflictCopyDirty }
          );
          if (!markAppliedDirty) {
            acceptedRemoteKeys.push({ entity: 'interpretations', key: interp.clientUid });
          }
        }

        await localRepo.upsertReading(incomingReading, { markDirty: markAppliedDirty });
        if (!markAppliedDirty) acceptedRemoteKeys.push({ entity: 'readings', key: chartId });
        duplicatedKeys.push({ entity: 'readings', originalKey: chartId, copyKey });
        byEntity.readings.duplicated += 1;
        byEntity.readings.accepted += 1;
        byEntity.readings.pulled += 1;
        continue;
      }

      const cmp = compareIsoTimestamps(incomingReading.updatedAt, local.updatedAt);
      const tombstoneTieBreak = cmp === 0 && Boolean(incomingReading.deletedAt) && !local.deletedAt;
      const hashTieBreak = cmp === 0 && sameDeleteState && inHash > locHash;

      if (decision === 'cloud' || cmp > 0 || tombstoneTieBreak || hashTieBreak) {
        await localRepo.upsertReading(incomingReading, { markDirty: markAppliedDirty });
        if (!markAppliedDirty) acceptedRemoteKeys.push({ entity: 'readings', key: chartId });
        if (incomingReading.deletedAt) {
          const ver = await localRepo.getVerification(chartId);
          if (ver && !ver.deletedAt && compareIsoTimestamps(incomingReading.deletedAt, ver.updatedAt) >= 0) {
            await localRepo.deleteVerification(chartId, incomingReading.deletedAt, { markDirty: markAppliedDirty });
          }
        }
        byEntity.readings.accepted += 1;
        byEntity.readings.pulled += 1;
      } else {
        byEntity.readings.serverWins += 1;
      }
    }

    // 4. Merge verifications (LWW + tombstones + conflict decisions)
    for (const incomingVer of changes.verifications ?? []) {
      const chartId = incomingVer.chartId;
      if (clearedReadingIds.has(chartId)) continue;

      const decision = decisionMap.get(`verifications:${chartId}`);
      const localTomb = await localRepo.getTombstone('verifications', chartId);
      const local = await localRepo.getVerification(chartId);

      if (!local) {
        if (localTomb && !incomingVer.deletedAt && decision !== 'cloud'
          && compareIsoTimestamps(localTomb.deletedAt, incomingVer.updatedAt) >= 0) {
          byEntity.verifications.serverWins += 1;
          continue;
        }
        await localRepo.upsertVerification(incomingVer, { markDirty: markAppliedDirty });
        byEntity.verifications.accepted += 1;
        byEntity.verifications.pulled += 1;
        continue;
      }

      const [inHash, locHash] = await Promise.all([
        computeRecordContentHash('verifications', incomingVer as unknown as Record<string, unknown>),
        computeRecordContentHash('verifications', local as unknown as Record<string, unknown>)
      ]);
      const sameDeleteState = Boolean(incomingVer.deletedAt) === Boolean(local.deletedAt);
      if (inHash === locHash && sameDeleteState) {
        byEntity.verifications.unchanged += 1;
        continue;
      }

      if (decision === 'local') {
        byEntity.verifications.serverWins += 1;
        continue;
      }

      if (decision === 'both') {
        let copyKey = readingCopyMap.get(chartId);
        if (!copyKey) {
          copyKey = makeDistinctCopyKey(chartId, readingKeys, 64);
          readingKeys.add(copyKey);
          const parentReading = await localRepo.getReading(chartId);
          if (parentReading) {
            await localRepo.upsertReading(
              {
                ...structuredClone(parentReading),
                chartId: copyKey,
                updatedAt: now,
                chart: { ...structuredClone(parentReading.chart), chartId: copyKey }
              },
              { markDirty: markConflictCopyDirty }
            );
          }
        }
        const localCopy: SyncVerificationPayload = {
          ...structuredClone(local),
          chartId: copyKey,
          updatedAt: now
        };
        await localRepo.upsertVerification(localCopy, { markDirty: markConflictCopyDirty });
        await localRepo.upsertVerification(incomingVer, { markDirty: markAppliedDirty });
        duplicatedKeys.push({ entity: 'verifications', originalKey: chartId, copyKey });
        byEntity.verifications.duplicated += 1;
        byEntity.verifications.accepted += 1;
        byEntity.verifications.pulled += 1;
        continue;
      }

      const cmp = compareIsoTimestamps(incomingVer.updatedAt, local.updatedAt);
      const tombstoneTieBreak = cmp === 0 && Boolean(incomingVer.deletedAt) && !local.deletedAt;
      const hashTieBreak = cmp === 0 && sameDeleteState && inHash > locHash;

      if (decision === 'cloud' || cmp > 0 || tombstoneTieBreak || hashTieBreak) {
        await localRepo.upsertVerification(incomingVer, { markDirty: markAppliedDirty });
        if (!markAppliedDirty) acceptedRemoteKeys.push({ entity: 'verifications', key: chartId });
        byEntity.verifications.accepted += 1;
        byEntity.verifications.pulled += 1;
      } else {
        byEntity.verifications.serverWins += 1;
      }
    }

    // 5. Merge AI interpretations (strict clientUid + natural-key idempotent deduplication)
    const existingInterps = await localRepo.listInterpretations();
    const seenUids = new Set<string>();
    const seenNaturalKeys = new Set<string>();
    for (const item of existingInterps) {
      seenUids.add(item.clientUid);
      seenNaturalKeys.add(`${item.chartId}|${item.role}|${item.createdAt}`);
    }

    for (const incomingInterp of changes.interpretations ?? []) {
      if (clearedReadingIds.has(incomingInterp.chartId)) continue;
      const naturalKey = `${incomingInterp.chartId}|${incomingInterp.role}|${incomingInterp.createdAt}`;
      if (seenUids.has(incomingInterp.clientUid) || seenNaturalKeys.has(naturalKey)) {
        byEntity.interpretations.unchanged += 1;
        continue;
      }
      seenUids.add(incomingInterp.clientUid);
      seenNaturalKeys.add(naturalKey);
      await localRepo.upsertInterpretation(incomingInterp, { markDirty: markAppliedDirty });
      byEntity.interpretations.accepted += 1;
      byEntity.interpretations.pulled += 1;
    }

    // 6. Merge personal AI configs (LWW + secret protection + conflict decisions)
    let hasActiveAiConfig = allLocalAiConfigs.some((c) => c.isActive && !c.deletedAt);

    for (const incomingCfg of changes.aiConfigs ?? []) {
      const name = incomingCfg.name;
      const decision = decisionMap.get(`aiConfigs:${name}`);
      const localTomb = await localRepo.getTombstone('aiConfigs', name);
      const local = await localRepo.getAiConfig(name);

      const rawInKey = typeof incomingCfg.apiKey === 'string' ? incomingCfg.apiKey.trim() : '';
      const validIncomingKey = persistApiKeys && !isMaskedOrCipherApiKey(rawInKey) ? rawInKey : '';

      if (!local) {
        if (localTomb && !incomingCfg.deletedAt && decision !== 'cloud'
          && compareIsoTimestamps(localTomb.deletedAt, incomingCfg.updatedAt) >= 0) {
          byEntity.aiConfigs.serverWins += 1;
          continue;
        }
        const shouldActivate = !incomingCfg.deletedAt && !hasActiveAiConfig && incomingCfg.isActive;
        if (shouldActivate) hasActiveAiConfig = true;
        const record: SyncAiConfigPayload = {
          ...structuredClone(incomingCfg),
          isActive: shouldActivate,
          hasApiKey: Boolean(validIncomingKey || incomingCfg.hasApiKey),
          ...(validIncomingKey ? { apiKey: validIncomingKey } : {})
        };
        if (!validIncomingKey) delete record.apiKey;
        await localRepo.upsertAiConfig(record, { markDirty: markAppliedDirty });
        aiConfigNames.add(name);
        byEntity.aiConfigs.accepted += 1;
        byEntity.aiConfigs.pulled += 1;
        continue;
      }

      const resolvedKey = validIncomingKey || (local.apiKey ?? '');
      const mergedIncoming: SyncAiConfigPayload = {
        ...structuredClone(incomingCfg),
        isActive: incomingCfg.deletedAt ? false : local.isActive,
        hasApiKey: Boolean(resolvedKey || incomingCfg.hasApiKey),
        ...(resolvedKey && !incomingCfg.deletedAt ? { apiKey: resolvedKey } : {})
      };
      if (!resolvedKey || incomingCfg.deletedAt) delete mergedIncoming.apiKey;

      const [inHash, locHash] = await Promise.all([
        computeRecordContentHash('aiConfigs', mergedIncoming as unknown as Record<string, unknown>),
        computeRecordContentHash('aiConfigs', local as unknown as Record<string, unknown>)
      ]);
      const sameDeleteState = Boolean(incomingCfg.deletedAt) === Boolean(local.deletedAt);
      if (inHash === locHash && sameDeleteState) {
        byEntity.aiConfigs.unchanged += 1;
        continue;
      }

      if (decision === 'local') {
        byEntity.aiConfigs.serverWins += 1;
        continue;
      }

      if (decision === 'both') {
        const copyName = makeDistinctCopyKey(name, aiConfigNames, 120);
        aiConfigNames.add(copyName);
        await localRepo.upsertAiConfig(
          { ...structuredClone(local), name: copyName, isActive: false, updatedAt: now },
          { markDirty: markConflictCopyDirty }
        );
        await localRepo.upsertAiConfig(mergedIncoming, { markDirty: markAppliedDirty });
        duplicatedKeys.push({ entity: 'aiConfigs', originalKey: name, copyKey: copyName });
        byEntity.aiConfigs.duplicated += 1;
        byEntity.aiConfigs.accepted += 1;
        byEntity.aiConfigs.pulled += 1;
        continue;
      }

      const cmp = compareIsoTimestamps(incomingCfg.updatedAt, local.updatedAt);
      const tombstoneTieBreak = cmp === 0 && Boolean(incomingCfg.deletedAt) && !local.deletedAt;
      const hashTieBreak = cmp === 0 && sameDeleteState && inHash > locHash;

      if (decision === 'cloud' || cmp > 0 || tombstoneTieBreak || hashTieBreak) {
        await localRepo.upsertAiConfig(mergedIncoming, { markDirty: markAppliedDirty });
        if (!markAppliedDirty) acceptedRemoteKeys.push({ entity: 'aiConfigs', key: name });
        byEntity.aiConfigs.accepted += 1;
        byEntity.aiConfigs.pulled += 1;
      } else {
        byEntity.aiConfigs.serverWins += 1;
      }
    }

    if (!markAppliedDirty && acceptedRemoteKeys.length > 0) {
      await localRepo.clearDirtyChanges(acceptedRemoteKeys);
    }
  });

  const entities = Object.values(byEntity);
  const pulled = entities.reduce((sum, e) => sum + e.pulled, 0);
  const conflictCount = entities.reduce((sum, e) => sum + e.serverWins + e.duplicated, 0);
  const unchangedCount = entities.reduce((sum, e) => sum + e.unchanged, 0);

  return {
    report: {
      pushed: 0,
      pulled,
      merged: pulled,
      conflictCount,
      unchangedCount,
      idempotent: pulled === 0,
      byEntity
    },
    duplicatedKeys,
    appliedDeployment
  };
}
