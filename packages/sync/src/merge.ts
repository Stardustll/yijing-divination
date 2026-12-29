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
  if (Number.isFinite(leftMs) && Number.isFinite(rightMs)) {
    return leftMs === rightMs ? 0 : (leftMs > rightMs ? 1 : -1);
  }
  return left > right ? 1 : -1;
}

const textEncoder = new TextEncoder();

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
] as const;

/**
 * Synchronous SHA-256 hex digest over a UTF-8 string, matching Web Crypto `sha256Hex` byte-for-byte.
 * Exists so cross-platform tie-break LWW resolution stays a pure synchronous function.
 *
 * @param input UTF-8 text.
 * @returns 64-character lowercase SHA-256 hex digest.
 */
function sha256SyncHex(input: string): string {
  const bytes = textEncoder.encode(input);
  const bitLen = bytes.length * 8;
  const totalLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const data = new Uint8Array(totalLen);
  data.set(bytes);
  data[bytes.length] = 0x80;
  const view = new DataView(data.buffer);
  view.setUint32(totalLen - 8, Math.floor(bitLen / 0x100000000));
  view.setUint32(totalLen - 4, bitLen >>> 0);
  const w = new Uint32Array(64);
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const rotr = (value: number, shift: number): number => (value >>> shift) | (value << (32 - shift));
  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((value) => value.toString(16).padStart(8, '0'))
    .join('');
}

/**
 * Build the canonical hash input shared by client and server: volatile sync metadata is ignored,
 * AI config plaintext keys and device-private activation state never enter content hashes.
 *
 * @param entity Entity collection name.
 * @param record Entity record payload.
 * @returns Canonical JSON string used for content hashing.
 */
function canonicalHashInput(entity: SyncEntityType, record: Record<string, unknown>): string {
  const stripped: Record<string, unknown> = { ...record };
  delete stripped.updatedAt;
  delete stripped.syncSeq;
  delete stripped.deletedAt;
  if (entity === 'aiConfigs') {
    delete stripped.apiKey;
  }
  if (entity === 'aiConfigs' || entity === 'strategies') {
    delete stripped.isActive;
  }
  if (entity === 'readings') {
    stripped.starred = Boolean(stripped.starred);
    stripped.tags = Array.isArray(stripped.tags) ? stripped.tags : [];
    stripped.remindAt = stripped.remindAt ?? null;
  }
  return canonicalJson(stripped);
}

/**
 * Compute the shared deterministic content hash synchronously (used by the LWW pure resolver and server repo).
 *
 * @param entity Entity collection name.
 * @param record Entity record payload.
 * @returns 64-character lowercase SHA-256 hex digest.
 */
export function computeRecordContentHashSync(
  entity: SyncEntityType,
  record: Record<string, unknown>
): string {
  return sha256SyncHex(canonicalHashInput(entity, record));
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
  return sha256Hex(canonicalHashInput(entity, record));
}

/**
 * Deterministic LWW resolution shared by client merge and server push-pull:
 * updatedAt comparison, tombstone priority on equal timestamps, then contentHash lexicographic tie-break.
 * `decision` follows local-repository semantics: 'local' keeps `local`, 'cloud' adopts `incoming`.
 *
 * @param entity Entity collection name.
 * @param local Local repository record (null if absent).
 * @param incoming Incoming record from the remote side.
 * @param decision Optional explicit conflict decision.
 * @returns Resolution outcome and timestamp comparison sign.
 */
export function resolveLwwDecision(
  entity: SyncEntityType,
  local: Record<string, unknown> | null | undefined,
  incoming: Record<string, unknown>,
  decision?: SyncConflictDecision | null
): { resolution: 'local' | 'incoming' | 'both' | 'unchanged'; cmp: number } {
  if (decision === 'both') return { resolution: 'both', cmp: 0 };
  if (decision === 'cloud') return { resolution: 'incoming', cmp: 0 };
  if (decision === 'local') return { resolution: local ? 'local' : 'incoming', cmp: 0 };
  if (!local) return { resolution: 'incoming', cmp: 0 };
  const cmp = compareIsoTimestamps(String(incoming.updatedAt ?? ''), String(local.updatedAt ?? ''));
  if (cmp > 0) return { resolution: 'incoming', cmp };
  if (cmp < 0) return { resolution: 'local', cmp };
  const incomingDeleted = Boolean(incoming.deletedAt);
  const localDeleted = Boolean(local.deletedAt);
  if (incomingDeleted !== localDeleted) {
    return { resolution: incomingDeleted ? 'incoming' : 'local', cmp };
  }
  const localHash = computeRecordContentHashSync(entity, local);
  const incomingHash = computeRecordContentHashSync(entity, incoming);
  if (localHash === incomingHash) {
    if (entity === 'aiConfigs') {
      const localKey = typeof local.apiKey === 'string' ? local.apiKey : '';
      const incomingKey = typeof incoming.apiKey === 'string' ? incoming.apiKey : '';
      if (incomingKey && incomingKey !== localKey) {
        return { resolution: 'incoming', cmp };
      }
    }
    return { resolution: 'unchanged', cmp };
  }
  return { resolution: incomingHash > localHash ? 'incoming' : 'local', cmp };
}

/**
 * Pure tombstone arbitration shared across drivers: tombstones only move forward in time and
 * `cleared` is sticky (OR semantics) so a normal delete can never downgrade a clear receipt.
 *
 * @param local Existing local entity record (null if absent).
 * @param existingTomb Existing persisted tombstone (null if absent).
 * @param tomb Incoming tombstone.
 * @param decision Optional explicit conflict decision.
 * @returns Whether to apply the tombstone plus the merged effective tombstone.
 */
export function resolveTombstoneMerge(
  local: { updatedAt: string; deletedAt?: string | null } | null | undefined,
  existingTomb: SyncTombstone | null | undefined,
  tomb: SyncTombstone,
  decision?: SyncConflictDecision
): { apply: boolean; outcome: 'accepted' | 'unchanged' | 'serverWins'; tombstone: SyncTombstone } {
  const stickyCleared = Boolean(tomb.cleared || existingTomb?.cleared);
  const candidates = [tomb.deletedAt, existingTomb?.deletedAt ?? '', local?.deletedAt ?? ''];
  const effectiveDeletedAt = candidates.reduce((max, value) => (
    compareIsoTimestamps(value, max) > 0 ? value : max
  ), '');
  const effectiveTombstone: SyncTombstone = {
    ...tomb,
    deletedAt: effectiveDeletedAt,
    ...(stickyCleared ? { cleared: true } : {})
  };
  if (stickyCleared) effectiveTombstone.cleared = true;
  else delete effectiveTombstone.cleared;

  if (decision === 'local') return { apply: false, outcome: 'serverWins', tombstone: effectiveTombstone };
  if (decision === 'cloud') return { apply: true, outcome: 'accepted', tombstone: effectiveTombstone };

  const localBaseline = local ? (local.deletedAt ?? local.updatedAt) : null;
  const baseline = [localBaseline ?? '', existingTomb?.deletedAt ?? ''].reduce((max, value) => (
    compareIsoTimestamps(value, max) > 0 ? value : max
  ), '');
  if (!baseline) return { apply: true, outcome: 'accepted', tombstone: effectiveTombstone };
  const cmp = compareIsoTimestamps(tomb.deletedAt, baseline);
  if (cmp < 0) return { apply: false, outcome: 'serverWins', tombstone: effectiveTombstone };
  if (cmp > 0) return { apply: true, outcome: 'accepted', tombstone: effectiveTombstone };
  if (stickyCleared && !existingTomb?.cleared) {
    return { apply: true, outcome: 'accepted', tombstone: effectiveTombstone };
  }
  if (local && !local.deletedAt) return { apply: true, outcome: 'accepted', tombstone: effectiveTombstone };
  return { apply: false, outcome: 'unchanged', tombstone: effectiveTombstone };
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

  // All record hashes run concurrently; a preflight over a large snapshot otherwise serializes
  // one WebCrypto digest per record.
  const [readingHashes, verificationHashes, interpretationHashes, strategyHashes, aiConfigHashes] = await Promise.all([
    Promise.all(changes.readings.map((r) => computeRecordContentHash('readings', r as unknown as Record<string, unknown>))),
    Promise.all(changes.verifications.map((v) => computeRecordContentHash('verifications', v as unknown as Record<string, unknown>))),
    Promise.all(changes.interpretations.map((it) => computeRecordContentHash('interpretations', it as unknown as Record<string, unknown>))),
    Promise.all(changes.strategies.map((s) => computeRecordContentHash('strategies', s as unknown as Record<string, unknown>))),
    Promise.all(changes.aiConfigs.map((c) => computeRecordContentHash('aiConfigs', c as unknown as Record<string, unknown>)))
  ]);

  changes.readings.forEach((r, index) => {
    summaries.set(`readings:${r.chartId}`, {
      entity: 'readings',
      key: r.chartId,
      syncSeq: r.syncSeq ?? 0,
      updatedAt: r.updatedAt,
      contentHash: readingHashes[index]!,
      deleted: Boolean(r.deletedAt)
    });
  });
  changes.verifications.forEach((v, index) => {
    summaries.set(`verifications:${v.chartId}`, {
      entity: 'verifications',
      key: v.chartId,
      syncSeq: v.syncSeq ?? 0,
      updatedAt: v.updatedAt,
      contentHash: verificationHashes[index]!,
      deleted: Boolean(v.deletedAt)
    });
  });
  changes.interpretations.forEach((it, index) => {
    summaries.set(`interpretations:${it.clientUid}`, {
      entity: 'interpretations',
      key: it.clientUid,
      syncSeq: it.syncSeq ?? 0,
      updatedAt: it.createdAt,
      contentHash: interpretationHashes[index]!,
      deleted: false
    });
  });
  changes.strategies.forEach((s, index) => {
    summaries.set(`strategies:${s.version}`, {
      entity: 'strategies',
      key: String(s.version),
      syncSeq: s.syncSeq ?? 0,
      updatedAt: s.updatedAt,
      contentHash: strategyHashes[index]!,
      deleted: false
    });
  });
  changes.aiConfigs.forEach((c, index) => {
    summaries.set(`aiConfigs:${c.name}`, {
      entity: 'aiConfigs',
      key: c.name,
      syncSeq: c.syncSeq ?? 0,
      updatedAt: c.updatedAt,
      contentHash: aiConfigHashes[index]!,
      deleted: Boolean(c.deletedAt)
    });
  });

  const pendingTombstones: SyncTombstone[] = [];
  const seenTombstoneIds = new Set<string>();
  for (const t of tombstones) {
    const id = `${t.entity}:${t.key}`;
    if (summaries.has(id) || seenTombstoneIds.has(id)) continue;
    seenTombstoneIds.add(id);
    pendingTombstones.push(t);
  }
  const tombstoneHashes = await Promise.all(
    pendingTombstones.map((t) => sha256Hex(`tombstone:${t.entity}:${t.key}:${Boolean(t.cleared)}`))
  );
  pendingTombstones.forEach((t, index) => {
    summaries.set(`${t.entity}:${t.key}`, {
      entity: t.entity,
      key: t.key,
      syncSeq: t.syncSeq ?? 0,
      updatedAt: t.deletedAt,
      contentHash: tombstoneHashes[index]!,
      deleted: true
    });
  });

  return [...summaries.values()];
}

export interface PreflightConflictOptions {
  baseCursor?: number;
  dirtyKeys?: ReadonlySet<string>;
}

export interface PreflightDiffResult {
  conflicts: SyncPreflightConflict[];
  toPushCount: number;
  toPullCount: number;
}

/**
 * Shared preflight diff algorithm used by client conflict helpers and server `getPreflight`.
 *
 * @param localKeys Local entity key summaries.
 * @param cloudKeys Remote entity key summaries.
 * @param options Cursor and optional dirty-key filter.
 * @returns Conflicts plus push/pull counts computed with identical rules on both ends.
 */
export function computePreflightDiff(
  localKeys: readonly SyncEntityKeySummary[],
  cloudKeys: readonly SyncEntityKeySummary[],
  options: PreflightConflictOptions = {}
): PreflightDiffResult {
  const baseCursor = options.baseCursor ?? 0;
  const cloudMap = new Map<string, SyncEntityKeySummary>();
  for (const item of cloudKeys) cloudMap.set(`${item.entity}:${item.key}`, item);
  const localMap = new Map<string, SyncEntityKeySummary>();
  for (const item of localKeys) localMap.set(`${item.entity}:${item.key}`, item);
  const conflicts: SyncPreflightConflict[] = [];
  let toPushCount = 0;
  let toPullCount = 0;

  for (const [id, local] of localMap.entries()) {
    const cloud = cloudMap.get(id);
    if (!cloud) {
      toPushCount += 1;
      continue;
    }
    if (local.contentHash === cloud.contentHash && local.deleted === cloud.deleted) continue;
    const localModified = !options.dirtyKeys || baseCursor === 0 || options.dirtyKeys.has(id);
    const cloudModified = baseCursor === 0 || cloud.syncSeq > baseCursor;
    if (cloudModified) {
      if (localModified) conflicts.push({ entity: local.entity, key: local.key, local, cloud });
    } else if (localModified) {
      toPushCount += 1;
    }
  }

  for (const [id, cloud] of cloudMap.entries()) {
    if (cloud.syncSeq > baseCursor && !localMap.has(id)) toPullCount += 1;
  }

  return { conflicts, toPushCount, toPullCount };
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
  return computePreflightDiff(localKeys, cloudKeys, options).conflicts;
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
 * Compare two JSON-safe record snapshots without canonical key sorting: both values come from the
 * same repository mapper so key order is stable, and unequal order only costs a recomputed hash.
 *
 * @param a First record snapshot.
 * @param b Second record snapshot.
 * @returns True when both snapshots serialize identically.
 */
function isSameRecordSnapshot(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Pre-read one local record per distinct incoming key, issuing the repository reads concurrently
 * instead of awaiting each key serially.
 *
 * @param keys Incoming entity keys (duplicates allowed).
 * @param load Single-key repository reader.
 * @returns Map of key to local record or null when absent.
 */
async function loadLocalRecordsByKey<K, V>(
  keys: readonly K[],
  load: (key: K) => Promise<V | null>
): Promise<Map<K, V | null>> {
  const unique = [...new Set(keys)];
  const records = await Promise.all(unique.map((key) => load(key)));
  const map = new Map<K, V | null>();
  unique.forEach((key, index) => map.set(key, records[index] ?? null));
  return map;
}

/**
 * Compute content hashes for the locally existing subset of pre-read records, concurrently.
 *
 * @param entity Entity collection name.
 * @param records Pre-read local records keyed by entity key.
 * @returns Map of entity key to precomputed content hash.
 */
async function computeLocalRecordHashes<K>(
  entity: SyncEntityType,
  records: ReadonlyMap<K, unknown>
): Promise<Map<K, string>> {
  const hashes = new Map<K, string>();
  await Promise.all([...records].map(async ([key, record]) => {
    if (!record) return;
    hashes.set(key, await computeRecordContentHash(entity, record as Record<string, unknown>));
  }));
  return hashes;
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
  const changes = incoming.changes ?? {};
  const tombstones = incoming.tombstones ?? [];
  const incomingStrategies = changes.strategies ?? [];
  const incomingReadings = changes.readings ?? [];
  const incomingVerifications = changes.verifications ?? [];
  const incomingAiConfigs = changes.aiConfigs ?? [];

  // Precompute WebCrypto content hashes before opening the write transaction. Native IndexedDB
  // transactions auto-commit if the callback awaits non-IDB work, so only IDB requests may run inside.
  // Local lookups and hashes all run concurrently: merge cost scales with the incoming batch size,
  // not with the serial await chain length.
  const [preLocalStrategies, preLocalReadings, preLocalVerifications, preLocalAiConfigs] = await Promise.all([
    loadLocalRecordsByKey(incomingStrategies.map((st) => st.version), (version) => localRepo.getStrategy(version)),
    loadLocalRecordsByKey(incomingReadings.map((reading) => reading.chartId), (chartId) => localRepo.getReading(chartId)),
    loadLocalRecordsByKey(
      incomingVerifications.map((verification) => verification.chartId),
      (chartId) => localRepo.getVerification(chartId)
    ),
    loadLocalRecordsByKey(incomingAiConfigs.map((cfg) => cfg.name), (name) => localRepo.getAiConfig(name))
  ]);
  const [
    strategyIncomingHashes,
    readingIncomingHashes,
    verificationIncomingHashes,
    strategyLocalHashes,
    readingLocalHashes,
    verificationLocalHashes,
    aiConfigLocalHashes
  ] = await Promise.all([
    Promise.all(incomingStrategies.map((st) => computeRecordContentHash('strategies', st as unknown as Record<string, unknown>))),
    Promise.all(incomingReadings.map((reading) => computeRecordContentHash('readings', reading as unknown as Record<string, unknown>))),
    Promise.all(incomingVerifications.map((verification) => computeRecordContentHash('verifications', verification as unknown as Record<string, unknown>))),
    computeLocalRecordHashes('strategies', preLocalStrategies),
    computeLocalRecordHashes('readings', preLocalReadings),
    computeLocalRecordHashes('verifications', preLocalVerifications),
    computeLocalRecordHashes('aiConfigs', preLocalAiConfigs)
  ]);
  const aiConfigIncomingHashes = await Promise.all(
    incomingAiConfigs.map(async (incomingCfg): Promise<string | undefined> => {
      const local = preLocalAiConfigs.get(incomingCfg.name);
      if (!local) return undefined;
      const rawInKey = typeof incomingCfg.apiKey === 'string' ? incomingCfg.apiKey.trim() : '';
      const validIncomingKey = persistApiKeys && !isMaskedOrCipherApiKey(rawInKey) ? rawInKey : '';
      const resolvedKey = validIncomingKey || (local.apiKey ?? '');
      const mergedIncoming: SyncAiConfigPayload = {
        ...structuredClone(incomingCfg),
        isActive: incomingCfg.deletedAt ? false : local.isActive,
        hasApiKey: Boolean(resolvedKey || incomingCfg.hasApiKey),
        ...(resolvedKey && !incomingCfg.deletedAt ? { apiKey: resolvedKey } : {})
      };
      if (!resolvedKey || incomingCfg.deletedAt) delete mergedIncoming.apiKey;
      return computeRecordContentHash('aiConfigs', mergedIncoming as unknown as Record<string, unknown>);
    })
  );

  const duplicatedKeys: DuplicatedConflictKey[] = [];
  const readingCopyMap = new Map<string, string>();
  const appliedClearTimestamps = new Map<string, string>();
  const acceptedRemoteKeys: Array<{
    entity: SyncEntityType;
    key: string;
    expectedUpdatedAt: string;
    expectedDeleted: boolean;
  }> = [];
  const dirtyBefore = new Map(
    (await localRepo.listDirtyChanges()).map((entry) => [
      `${entry.entity}:${entry.key}`,
      entry
    ])
  );
  const markConverged = (entity: SyncEntityType, key: string): void => {
    const before = dirtyBefore.get(`${entity}:${key}`);
    if (!before) return;
    acceptedRemoteKeys.push({
      entity,
      key,
      expectedUpdatedAt: before.updatedAt,
      expectedDeleted: before.deleted
    });
  };
  let appliedDeployment = false;

  await localRepo.transaction(async (localRepo) => {
    // 1. Merge strategies first so reading/interpretation version references stay consistent
    const existingStrategies = incomingStrategies.length > 0 ? await localRepo.listStrategies() : [];
    let maxStrategyVersion = existingStrategies.reduce((m, s) => Math.max(m, s.version), 0);

    for (let strategyIndex = 0; strategyIndex < incomingStrategies.length; strategyIndex += 1) {
      const st = incomingStrategies[strategyIndex]!;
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

      const inHash = strategyIncomingHashes[strategyIndex]!;
      const preLocal = preLocalStrategies.get(st.version) ?? null;
      const locHash = preLocal && isSameRecordSnapshot(local, preLocal)
        ? strategyLocalHashes.get(st.version)
        : undefined;
      if (locHash !== undefined && inHash === locHash) {
        byEntity.strategies.unchanged += 1;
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
        if (!markAppliedDirty) markConverged('strategies', String(st.version));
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

      const lww = resolveLwwDecision(
        'strategies',
        local as unknown as Record<string, unknown>,
        st as unknown as Record<string, unknown>,
        decision
      );
      if (lww.resolution === 'incoming') {
        await localRepo.upsertStrategy(
          { ...structuredClone(st), isActive: local.isActive },
          { markDirty: markAppliedDirty }
        );
        if (!markAppliedDirty) markConverged('strategies', String(st.version));
        byEntity.strategies.accepted += 1;
        byEntity.strategies.pulled += 1;
      } else if (lww.resolution === 'unchanged') {
        byEntity.strategies.unchanged += 1;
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

    // 2. Merge explicit incoming tombstones first. The local reading-key set only exists for
    // conflict copies (`both`), so it is materialized lazily instead of reading every chart up front.
    let existingReadingKeys: Set<string> | null = null;
    const addedReadingKeys = new Set<string>();
    const ensureReadingKeys = async (): Promise<Set<string>> => {
      if (!existingReadingKeys) {
        const allLocalReadings = await localRepo.listReadings({ includeDeleted: true });
        existingReadingKeys = new Set(allLocalReadings.map((r) => r.chartId));
        for (const key of addedReadingKeys) existingReadingKeys.add(key);
        addedReadingKeys.clear();
      }
      return existingReadingKeys;
    };
    const rememberReadingKey = (key: string): void => {
      if (existingReadingKeys) existingReadingKeys.add(key);
      else addedReadingKeys.add(key);
    };
    const allocateReadingCopyKey = async (baseKey: string): Promise<string> => {
      const keys = await ensureReadingKeys();
      const copyKey = makeDistinctCopyKey(baseKey, keys, 64);
      keys.add(copyKey);
      return copyKey;
    };
    const needsAiConfigState = incomingAiConfigs.length > 0 || tombstones.some((t) => t.entity === 'aiConfigs');
    const localAiConfigs = needsAiConfigState ? await localRepo.listAiConfigs({ includeDeleted: true }) : [];
    const aiConfigNames = new Set(localAiConfigs.map((c) => c.name));

    for (const tomb of tombstones) {
      const decision = decisionMap.get(`${tomb.entity}:${tomb.key}`);
      if (decision === 'local') {
        byEntity[tomb.entity].serverWins += 1;
        continue;
      }

      if (tomb.entity === 'readings') {
        const [local, existingTomb] = await Promise.all([
          localRepo.getReading(tomb.key),
          localRepo.getTombstone('readings', tomb.key)
        ]);
        if (tomb.cleared && acceptClearReceipts) {
          const alreadyAppliedTs = appliedClearTimestamps.get(tomb.key);
          if (alreadyAppliedTs && compareIsoTimestamps(tomb.deletedAt, alreadyAppliedTs) <= 0) {
            byEntity.readings.unchanged += 1;
            continue;
          }
          const clearOutcome = resolveTombstoneMerge(local, existingTomb, tomb, decision);
          if (!clearOutcome.apply) {
            if (clearOutcome.outcome === 'unchanged') byEntity.readings.unchanged += 1;
            else byEntity.readings.serverWins += 1;
            continue;
          }
          appliedClearTimestamps.set(tomb.key, clearOutcome.tombstone.deletedAt);
          await localRepo.deleteReading(tomb.key, clearOutcome.tombstone.deletedAt, {
            cleared: true,
            markDirty: markAppliedDirty
          });
          if (!markAppliedDirty) markConverged('readings', tomb.key);
          byEntity.readings.accepted += 1;
          byEntity.readings.pulled += 1;
          continue;
        }
        if (decision === 'both' && local && !local.deletedAt) {
          let copyKey = readingCopyMap.get(local.chartId);
          if (!copyKey) {
            copyKey = await allocateReadingCopyKey(local.chartId);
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
              markConverged('interpretations', interp.clientUid);
            }
          }
          await localRepo.deleteReading(tomb.key, tomb.deletedAt, { markDirty: markAppliedDirty });
          if (!markAppliedDirty) {
            markConverged('readings', tomb.key);
            markConverged('verifications', tomb.key);
          }
          duplicatedKeys.push({ entity: 'readings', originalKey: tomb.key, copyKey });
          byEntity.readings.duplicated += 1;
          byEntity.readings.accepted += 1;
          byEntity.readings.pulled += 1;
          continue;
        }
        const outcome = resolveTombstoneMerge(local, existingTomb, tomb, decision);
        if (outcome.apply) {
          const effective = outcome.tombstone;
          if (local) {
            await localRepo.deleteReading(tomb.key, effective.deletedAt, {
              ...(effective.cleared ? { cleared: true } : {}),
              markDirty: markAppliedDirty
            });
          } else {
            await localRepo.upsertTombstone(effective, { markDirty: markAppliedDirty });
          }
          if (!markAppliedDirty) markConverged('readings', tomb.key);
          byEntity.readings.accepted += 1;
          byEntity.readings.pulled += 1;
        } else if (outcome.outcome === 'unchanged') {
          byEntity.readings.unchanged += 1;
        } else {
          byEntity.readings.serverWins += 1;
        }
      } else if (tomb.entity === 'verifications') {
        const [local, existingTomb] = await Promise.all([
          localRepo.getVerification(tomb.key),
          localRepo.getTombstone('verifications', tomb.key)
        ]);
        if (decision === 'both' && local && !local.deletedAt) {
          let copyKey = readingCopyMap.get(tomb.key);
          if (!copyKey) {
            copyKey = await allocateReadingCopyKey(tomb.key);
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
          if (!markAppliedDirty) markConverged('verifications', tomb.key);
          duplicatedKeys.push({ entity: 'verifications', originalKey: tomb.key, copyKey });
          byEntity.verifications.duplicated += 1;
          byEntity.verifications.accepted += 1;
          byEntity.verifications.pulled += 1;
          continue;
        }
        const outcome = resolveTombstoneMerge(local, existingTomb, tomb, decision);
        if (outcome.apply) {
          const effective = outcome.tombstone;
          if (local) {
            await localRepo.deleteVerification(tomb.key, effective.deletedAt, { markDirty: markAppliedDirty });
          } else {
            await localRepo.upsertTombstone(effective, { markDirty: markAppliedDirty });
          }
          if (!markAppliedDirty) markConverged('verifications', tomb.key);
          byEntity.verifications.accepted += 1;
          byEntity.verifications.pulled += 1;
        } else if (outcome.outcome === 'unchanged') {
          byEntity.verifications.unchanged += 1;
        } else {
          byEntity.verifications.serverWins += 1;
        }
      } else if (tomb.entity === 'aiConfigs') {
        const [local, existingTomb] = await Promise.all([
          localRepo.getAiConfig(tomb.key),
          localRepo.getTombstone('aiConfigs', tomb.key)
        ]);
        if (decision === 'both' && local && !local.deletedAt) {
          const copyName = makeDistinctCopyKey(tomb.key, aiConfigNames, 120);
          aiConfigNames.add(copyName);
          await localRepo.upsertAiConfig(
            { ...structuredClone(local), name: copyName, isActive: false, updatedAt: now },
            { markDirty: markConflictCopyDirty }
          );
          await localRepo.deleteAiConfig(tomb.key, tomb.deletedAt, { markDirty: markAppliedDirty });
          if (!markAppliedDirty) markConverged('aiConfigs', tomb.key);
          duplicatedKeys.push({ entity: 'aiConfigs', originalKey: tomb.key, copyKey: copyName });
          byEntity.aiConfigs.duplicated += 1;
          byEntity.aiConfigs.accepted += 1;
          byEntity.aiConfigs.pulled += 1;
          continue;
        }
        const outcome = resolveTombstoneMerge(local, existingTomb, tomb, decision);
        if (outcome.apply) {
          const effective = outcome.tombstone;
          if (local) {
            await localRepo.deleteAiConfig(tomb.key, effective.deletedAt, { markDirty: markAppliedDirty });
          } else {
            await localRepo.upsertTombstone(effective, { markDirty: markAppliedDirty });
          }
          if (!markAppliedDirty) markConverged('aiConfigs', tomb.key);
          byEntity.aiConfigs.accepted += 1;
          byEntity.aiConfigs.pulled += 1;
        } else if (outcome.outcome === 'unchanged') {
          byEntity.aiConfigs.unchanged += 1;
        } else {
          byEntity.aiConfigs.serverWins += 1;
        }
      }
    }

    // 3. Merge readings (LWW + soft-delete tombstone propagation + conflict decisions)
    for (let readingIndex = 0; readingIndex < incomingReadings.length; readingIndex += 1) {
      const incomingReading = incomingReadings[readingIndex]!;
      const chartId = incomingReading.chartId;
      if (incomingReading.cleared && incomingReading.deletedAt && acceptClearReceipts) {
        const clearAt = incomingReading.deletedAt;
        const appliedTs = appliedClearTimestamps.get(chartId);
        if (appliedTs && compareIsoTimestamps(clearAt, appliedTs) <= 0) {
          byEntity.readings.unchanged += 1;
          continue;
        }
        const [localCleared, existingTomb] = await Promise.all([
          localRepo.getReading(chartId),
          localRepo.getTombstone('readings', chartId)
        ]);
        const clearDecision = decisionMap.get(`readings:${chartId}`);
        const clearOutcome = resolveTombstoneMerge(
          localCleared,
          existingTomb,
          { entity: 'readings', key: chartId, deletedAt: clearAt, cleared: true },
          clearDecision
        );
        if (!clearOutcome.apply) {
          if (clearOutcome.outcome === 'unchanged') byEntity.readings.unchanged += 1;
          else byEntity.readings.serverWins += 1;
          continue;
        }
        appliedClearTimestamps.set(chartId, clearOutcome.tombstone.deletedAt);
        await localRepo.deleteReading(chartId, clearOutcome.tombstone.deletedAt, {
          cleared: true,
          markDirty: markAppliedDirty
        });
        if (!markAppliedDirty) markConverged('readings', chartId);
        byEntity.readings.accepted += 1;
        byEntity.readings.pulled += 1;
        continue;
      }

      const decision = decisionMap.get(`readings:${chartId}`);
      const [localTomb, local] = await Promise.all([
        localRepo.getTombstone('readings', chartId),
        localRepo.getReading(chartId)
      ]);
      if (localTomb?.cleared && decision !== 'cloud') {
        const cmpTomb = compareIsoTimestamps(incomingReading.updatedAt, localTomb.deletedAt);
        if (cmpTomb <= 0) {
          if (incomingReading.deletedAt === localTomb.deletedAt) byEntity.readings.unchanged += 1;
          else byEntity.readings.serverWins += 1;
          continue;
        }
      }

      if (!local) {
        if (localTomb && !incomingReading.deletedAt && decision !== 'cloud'
          && compareIsoTimestamps(localTomb.deletedAt, incomingReading.updatedAt) >= 0) {
          byEntity.readings.serverWins += 1;
          continue;
        }
        await localRepo.upsertReading(incomingReading, { markDirty: markAppliedDirty });
        rememberReadingKey(chartId);
        byEntity.readings.accepted += 1;
        byEntity.readings.pulled += 1;
        continue;
      }

      const inHash = readingIncomingHashes[readingIndex]!;
      const preLocalReading = preLocalReadings.get(chartId) ?? null;
      const locHash = preLocalReading && isSameRecordSnapshot(local, preLocalReading)
        ? readingLocalHashes.get(chartId)
        : undefined;
      const sameDeleteState = Boolean(incomingReading.deletedAt) === Boolean(local.deletedAt);
      if (locHash !== undefined && inHash === locHash && sameDeleteState) {
        byEntity.readings.unchanged += 1;
        continue;
      }

      if (decision === 'both') {
        let copyKey = readingCopyMap.get(chartId);
        if (!copyKey) {
          copyKey = await allocateReadingCopyKey(chartId);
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
            markConverged('interpretations', interp.clientUid);
          }
        }

        await localRepo.upsertReading(incomingReading, { markDirty: markAppliedDirty });
        if (!markAppliedDirty) markConverged('readings', chartId);
        duplicatedKeys.push({ entity: 'readings', originalKey: chartId, copyKey });
        byEntity.readings.duplicated += 1;
        byEntity.readings.accepted += 1;
        byEntity.readings.pulled += 1;
        continue;
      }

      const lww = resolveLwwDecision(
        'readings',
        local as unknown as Record<string, unknown>,
        incomingReading as unknown as Record<string, unknown>,
        decision
      );

      if (lww.resolution === 'incoming') {
        await localRepo.upsertReading(incomingReading, { markDirty: markAppliedDirty });
        if (!markAppliedDirty) markConverged('readings', chartId);
        if (incomingReading.deletedAt) {
          const ver = await localRepo.getVerification(chartId);
          if (ver && !ver.deletedAt && compareIsoTimestamps(incomingReading.deletedAt, ver.updatedAt) >= 0) {
            await localRepo.deleteVerification(chartId, incomingReading.deletedAt, { markDirty: markAppliedDirty });
          }
        }
        byEntity.readings.accepted += 1;
        byEntity.readings.pulled += 1;
      } else if (lww.resolution === 'unchanged') {
        byEntity.readings.unchanged += 1;
      } else {
        byEntity.readings.serverWins += 1;
      }
    }

    // 4. Merge verifications
    for (let verificationIndex = 0; verificationIndex < incomingVerifications.length; verificationIndex += 1) {
      const incomingVer = incomingVerifications[verificationIndex]!;
      const chartId = incomingVer.chartId;
      const appliedClearTs = appliedClearTimestamps.get(chartId);
      if (appliedClearTs) {
        const liveReading = await localRepo.getReading(chartId);
        const survivingLive = Boolean(
          liveReading
          && !liveReading.deletedAt
          && compareIsoTimestamps(liveReading.updatedAt, appliedClearTs) > 0
        );
        if (!survivingLive || compareIsoTimestamps(incomingVer.updatedAt, appliedClearTs) <= 0) {
          continue;
        }
      }

      const decision = decisionMap.get(`verifications:${chartId}`);
      const [localTomb, local] = await Promise.all([
        localRepo.getTombstone('verifications', chartId),
        localRepo.getVerification(chartId)
      ]);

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

      const inHash = verificationIncomingHashes[verificationIndex]!;
      const preLocalVerification = preLocalVerifications.get(chartId) ?? null;
      const locHash = preLocalVerification && isSameRecordSnapshot(local, preLocalVerification)
        ? verificationLocalHashes.get(chartId)
        : undefined;
      const sameDeleteState = Boolean(incomingVer.deletedAt) === Boolean(local.deletedAt);
      if (locHash !== undefined && inHash === locHash && sameDeleteState) {
        byEntity.verifications.unchanged += 1;
        continue;
      }

      if (decision === 'both') {
        let copyKey = readingCopyMap.get(chartId);
        if (!copyKey) {
          copyKey = await allocateReadingCopyKey(chartId);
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
        if (!markAppliedDirty) markConverged('verifications', chartId);
        duplicatedKeys.push({ entity: 'verifications', originalKey: chartId, copyKey });
        byEntity.verifications.duplicated += 1;
        byEntity.verifications.accepted += 1;
        byEntity.verifications.pulled += 1;
        continue;
      }

      const lww = resolveLwwDecision(
        'verifications',
        local as unknown as Record<string, unknown>,
        incomingVer as unknown as Record<string, unknown>,
        decision
      );

      if (lww.resolution === 'incoming') {
        await localRepo.upsertVerification(incomingVer, { markDirty: markAppliedDirty });
        if (!markAppliedDirty) markConverged('verifications', chartId);
        byEntity.verifications.accepted += 1;
        byEntity.verifications.pulled += 1;
      } else if (lww.resolution === 'unchanged') {
        byEntity.verifications.unchanged += 1;
      } else {
        byEntity.verifications.serverWins += 1;
      }
    }

    // 5. Merge AI interpretations (strict clientUid idempotent deduplication).
    // Only the incoming batch's clientUids are looked up (primary-key point reads) instead of
    // cloning every stored conversation just to build a seen-uid set.
    const incomingInterps = changes.interpretations ?? [];
    const seenUids = new Set<string>();
    if (incomingInterps.length > 0) {
      const existingInterps = await Promise.all(
        [...new Set(incomingInterps.map((item) => item.clientUid))].map((clientUid) =>
          localRepo.getInterpretation(clientUid)
        )
      );
      for (const item of existingInterps) {
        if (item) seenUids.add(item.clientUid);
      }
    }

    for (const incomingInterp of incomingInterps) {
      const appliedClearTs = appliedClearTimestamps.get(incomingInterp.chartId);
      if (appliedClearTs) {
        const liveReading = await localRepo.getReading(incomingInterp.chartId);
        const survivingLive = Boolean(
          liveReading
          && !liveReading.deletedAt
          && compareIsoTimestamps(liveReading.updatedAt, appliedClearTs) > 0
        );
        if (!survivingLive || compareIsoTimestamps(incomingInterp.createdAt, appliedClearTs) <= 0) {
          continue;
        }
      }
      if (seenUids.has(incomingInterp.clientUid)) {
        byEntity.interpretations.unchanged += 1;
        continue;
      }
      seenUids.add(incomingInterp.clientUid);
      await localRepo.upsertInterpretation(incomingInterp, { markDirty: markAppliedDirty });
      if (!markAppliedDirty) markConverged('interpretations', incomingInterp.clientUid);
      byEntity.interpretations.accepted += 1;
      byEntity.interpretations.pulled += 1;
    }

    // 6. Merge personal AI configs (LWW + secret protection + conflict decisions)
    let hasActiveAiConfig = localAiConfigs.some((c) => c.isActive && !c.deletedAt);

    for (let aiConfigIndex = 0; aiConfigIndex < incomingAiConfigs.length; aiConfigIndex += 1) {
      const incomingCfg = incomingAiConfigs[aiConfigIndex]!;
      const name = incomingCfg.name;
      const decision = decisionMap.get(`aiConfigs:${name}`);
      const [localTomb, local] = await Promise.all([
        localRepo.getTombstone('aiConfigs', name),
        localRepo.getAiConfig(name)
      ]);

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

      const preLocalCfg = preLocalAiConfigs.get(name) ?? null;
      const localMatchesPre = Boolean(local && preLocalCfg && isSameRecordSnapshot(local, preLocalCfg));
      let inHash = localMatchesPre ? aiConfigIncomingHashes[aiConfigIndex] : undefined;
      const locHash = localMatchesPre ? aiConfigLocalHashes.get(name) : undefined;
      if (!localMatchesPre) inHash = undefined;
      const sameDeleteState = Boolean(incomingCfg.deletedAt) === Boolean(local.deletedAt);
      const sameApiKey = !validIncomingKey || validIncomingKey === (local.apiKey ?? '');
      if (inHash !== undefined && locHash !== undefined && inHash === locHash && sameDeleteState && sameApiKey) {
        byEntity.aiConfigs.unchanged += 1;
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
        if (!markAppliedDirty) markConverged('aiConfigs', name);
        duplicatedKeys.push({ entity: 'aiConfigs', originalKey: name, copyKey: copyName });
        byEntity.aiConfigs.duplicated += 1;
        byEntity.aiConfigs.accepted += 1;
        byEntity.aiConfigs.pulled += 1;
        continue;
      }

      const lww = resolveLwwDecision(
        'aiConfigs',
        local as unknown as Record<string, unknown>,
        mergedIncoming as unknown as Record<string, unknown>,
        decision
      );

      if (lww.resolution === 'incoming') {
        await localRepo.upsertAiConfig(mergedIncoming, { markDirty: markAppliedDirty });
        if (!markAppliedDirty) markConverged('aiConfigs', name);
        byEntity.aiConfigs.accepted += 1;
        byEntity.aiConfigs.pulled += 1;
      } else if (lww.resolution === 'unchanged') {
        byEntity.aiConfigs.unchanged += 1;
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
