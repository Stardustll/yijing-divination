import {
  CloudDeltaPayloadSchema,
  CloudSyncManifestSchema,
  EncryptedBlobEnvelopeSchema,
  SYNC_PROTOCOL_VERSION,
  SyncChangeSetSchema,
  SyncTombstoneSchema,
  type CloudDeltaPayload,
  type CloudSnapshotRef,
  type CloudSyncManifest,
  type EncryptedBlobEnvelope,
  type KdfParams,
  type SyncReport
} from '@yijing/contracts';
import { z } from 'zod';
import {
  createPbkdf2Params,
  decryptBlobEnvelope,
  DEFAULT_PBKDF2_ITERATIONS,
  deriveAesGcmKey,
  encryptBlobEnvelope,
  sha256Hex,
  utf8ToBytes
} from '../crypto/e2ee.js';
import { mergeSyncChanges } from '../merge.js';
import type { LocalRepository, LocalSnapshot } from '../repository/types.js';
import { CloudPreconditionError, type CloudBlobStore, type CloudGetResult } from './cloud-types.js';

export const DEFAULT_COMPACTION_THRESHOLD = 30;
const MANIFEST_PATH = 'manifest.json';
const DELTA_PATH_RE = /^deltas\/(.+)-(\d+)\.enc$/;
const SNAPSHOT_WATERMARK_KEY = '__snapshot__';
const E2EE_KEY_CHECK_AAD = 'yijing-cloud-key-verifier-v1';
const KEY_CHECK_PAYLOAD = { purpose: 'yijing-e2ee-key-verifier', v: 1 } as const;
const MAX_CACHED_DERIVED_KEYS = 4;
const derivedKeyCache = new Map<string, Promise<CryptoKey>>();

/**
 * Clear all cached derived AES-256-GCM cloud sync keys (e.g., on logout or account switch).
 */
export function clearDerivedKeyCache(): void {
  derivedKeyCache.clear();
}

/**
 * Derive the AES-256-GCM space key once per passphrase + KDF parameter set and reuse it.
 * PBKDF2 with the default 310k iterations costs hundreds of ms to seconds, and hosts create a
 * fresh `CloudSyncEngine` for every manual sync, so the cache is process-wide and bounded
 * (oldest entry evicted past 4 spaces). The cache key holds only a SHA-256 digest of the
 * passphrase, never the plaintext, and a different salt/iterations/passphrase always misses.
 *
 * @param passphrase User sync passphrase.
 * @param kdf Cloud manifest KDF parameters.
 * @returns Cached or newly derived non-extractable AES-256-GCM key.
 */
async function deriveSpaceKeyCached(passphrase: string, kdf: KdfParams): Promise<CryptoKey> {
  const kdfKey = kdf.name === 'PBKDF2'
    ? `PBKDF2|${kdf.hash}|${kdf.iterations}|${kdf.salt}`
    : `${kdf.name}|${kdf.salt}`;
  const cacheKey = `${kdfKey}|${await sha256Hex(passphrase)}`;
  const cached = derivedKeyCache.get(cacheKey);
  if (cached) return cached;
  const pending = deriveAesGcmKey(passphrase, kdf);
  derivedKeyCache.set(cacheKey, pending);
  if (derivedKeyCache.size > MAX_CACHED_DERIVED_KEYS) {
    const oldest = derivedKeyCache.keys().next().value;
    if (oldest !== undefined) derivedKeyCache.delete(oldest);
  }
  pending.catch(() => {
    if (derivedKeyCache.get(cacheKey) === pending) derivedKeyCache.delete(cacheKey);
  });
  return pending;
}

/**
 * Build a manifest key verifier encrypted under the derived space key.
 *
 * @param key Derived AES-256-GCM space key.
 * @returns Encrypted key-check envelope bound to the fixed AAD.
 */
async function createE2eeKeyCheck(key: CryptoKey): Promise<EncryptedBlobEnvelope> {
  return encryptBlobEnvelope(KEY_CHECK_PAYLOAD, {
    key,
    aad: E2EE_KEY_CHECK_AAD,
    includeKdf: false
  });
}

/**
 * Verify the manifest key verifier matches the passphrase-derived key before any pull or push.
 *
 * @param key Derived AES-256-GCM space key.
 * @param keyCheck Manifest key-check envelope.
 */
async function assertE2eeKeyCheck(key: CryptoKey, keyCheck: EncryptedBlobEnvelope): Promise<void> {
  let payload: unknown;
  try {
    payload = await decryptBlobEnvelope(keyCheck, { key, expectedAad: E2EE_KEY_CHECK_AAD });
  } catch {
    throw new Error('E2EE 解密失败：口令与云端已有同步空间不匹配，已停止同步以防止写入错误密文');
  }
  const record = payload as { purpose?: unknown; v?: unknown } | null;
  if (!record || record.purpose !== KEY_CHECK_PAYLOAD.purpose || record.v !== KEY_CHECK_PAYLOAD.v) {
    throw new Error('云端 keyCheck 校验器内容异常，已拒绝同步');
  }
}

const CloudSnapshotPayloadSchema = z.object({
  schemaVersion: z.literal(1),
  epoch: z.number().int().positive(),
  createdAt: z.string().datetime({ offset: true }),
  changes: SyncChangeSetSchema,
  tombstones: z.array(SyncTombstoneSchema).default([]),
  coveredDevices: z.record(z.string(), z.number().int().nonnegative())
});
type CloudSnapshotPayload = z.infer<typeof CloudSnapshotPayloadSchema>;

interface ParsedDeltaRef {
  path: string;
  deviceId: string;
  seq: number;
}

type CloudPullStaleKind = 'missing-snapshot' | 'missing-delta' | 'delta-gap';

class CloudPullStaleError extends Error {
  readonly kind: CloudPullStaleKind;
  readonly detail: string;

  constructor(kind: CloudPullStaleKind, detail: string) {
    super(detail);
    this.name = 'CloudPullStaleError';
    this.kind = kind;
    this.detail = detail;
  }
}

function buildCloudPullRetryExhaustedError(cause: CloudPullStaleError): Error {
  if (cause.kind === 'delta-gap') {
    return new Error(
      `${cause.detail} 已重新读取 manifest.json 并重试一次仍不连续；请确认云端快照与增量对象未被外部删除，或清理本机云同步水位后重新同步。`
    );
  }
  return new Error(
    `${cause.detail} 已重新读取 manifest.json 并重试一次仍无法读取；请确认云端快照与增量对象完整（可能刚被并发压缩清理）后重试同步。`
  );
}

/**
 * Validate that a device identifier can be embedded safely into a single cloud object path segment.
 *
 * @param deviceId Candidate device identifier.
 * @returns True when the identifier contains no path separators or control characters.
 */
function isValidCloudDeviceId(deviceId: string): boolean {
  if (!deviceId || deviceId.length > 128 || deviceId === '.' || deviceId === '..') return false;
  if (deviceId.includes('/') || deviceId.includes('\\')) return false;
  for (let i = 0; i < deviceId.length; i += 1) {
    const code = deviceId.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

function parseDeltaPath(path: string): ParsedDeltaRef | null {
  const match = DELTA_PATH_RE.exec(path);
  if (!match) return null;
  const seq = Number(match[2]);
  if (!Number.isSafeInteger(seq) || seq < 1) return null;
  const deviceId = match[1]!;
  if (!isValidCloudDeviceId(deviceId)) return null;
  return { path, deviceId, seq };
}

function formatSnapshotEpoch(baseSeq: number): string {
  const bytes = new Uint8Array(3);
  globalThis.crypto.getRandomValues(bytes);
  let rand = '';
  for (let i = 0; i < bytes.length; i += 1) {
    rand += bytes[i]!.toString(16).padStart(2, '0');
  }
  return `${baseSeq}-${Date.now()}-${rand}`;
}

function formatDeltaPath(deviceId: string, seq: number): string {
  if (!isValidCloudDeviceId(deviceId)) {
    throw new Error(`非法云同步设备标识，无法生成增量文件路径: ${deviceId}`);
  }
  return `deltas/${deviceId}-${String(seq).padStart(6, '0')}.enc`;
}

function hasSnapshotData(snapshot: LocalSnapshot): boolean {
  return snapshot.changes.readings.length > 0
    || snapshot.changes.verifications.length > 0
    || snapshot.changes.interpretations.length > 0
    || snapshot.changes.strategies.length > 0
    || snapshot.changes.aiConfigs.length > 0
    || snapshot.tombstones.length > 0;
}

export interface CloudSyncEngineOptions {
  repository: LocalRepository;
  store: CloudBlobStore;
  passphrase: string;
  deviceId?: string;
  deviceLabel?: string;
  includeAiKeys?: boolean;
  kdfIterations?: number;
  compactionThreshold?: number;
  maxCasRetries?: number;
  now?: () => string;
}

export interface CloudSyncResult {
  ok: true;
  deviceId: string;
  pulledSnapshot: boolean;
  pulledDeltas: number;
  pushedDeltaPath: string | null;
  compacted: boolean;
  compactedDeletedDeltas: number;
  snapshotRef: CloudSnapshotRef | null;
  manifest: CloudSyncManifest;
  mergeReport: SyncReport;
}

/**
 * Conflict-free multi-device E2EE personal cloud sync engine operating over `WebDavSyncTransport` or `S3SyncTransport`.
 * Layout: `manifest.json`, `snapshots/snap-<epoch>.enc`, `deltas/<deviceId>-<seq>.enc`.
 */
export class CloudSyncEngine {
  private readonly repo: LocalRepository;
  private readonly store: CloudBlobStore;
  private readonly passphrase: string;
  private readonly explicitDeviceId?: string;
  private readonly deviceLabel?: string;
  private readonly includeAiKeys: boolean;
  private readonly kdfIterations: number;
  private readonly compactionThreshold: number;
  private readonly maxCasRetries: number;
  private readonly now: () => string;

  constructor(options: CloudSyncEngineOptions) {
    if (!options.passphrase) {
      throw new Error('个人云 E2EE 同步必须提供加密口令');
    }
    this.repo = options.repository;
    this.store = options.store;
    this.passphrase = options.passphrase;
    this.explicitDeviceId = options.deviceId;
    this.deviceLabel = options.deviceLabel;
    this.includeAiKeys = options.includeAiKeys ?? true;
    this.kdfIterations = options.kdfIterations ?? DEFAULT_PBKDF2_ITERATIONS;
    this.compactionThreshold = Math.max(1, Math.floor(options.compactionThreshold ?? DEFAULT_COMPACTION_THRESHOLD));
    this.maxCasRetries = Math.max(1, Math.floor(options.maxCasRetries ?? 4));
    this.now = options.now ?? (() => new Date().toISOString());
  }

  private async pullSnapshotAndDeltas(
    manifest: CloudSyncManifest,
    key: CryptoKey,
    watermarks: Record<string, number>,
    aggregateReport: SyncReport
  ): Promise<{ pulledSnapshot: boolean; pulledDeltas: number; listedDeltas: ParsedDeltaRef[] }> {
    const effectiveWatermarks: Record<string, number> = { ...watermarks };
    let snapshotPayload: CloudSnapshotPayload | null = null;
    let snapshotBaseSeq = 0;

    if (manifest.latestSnapshot && (effectiveWatermarks[SNAPSHOT_WATERMARK_KEY] ?? 0) < manifest.latestSnapshot.baseSeq) {
      const snapRef = manifest.latestSnapshot;
      const snapObj = await this.store.getObject(snapRef.path);
      if (!snapObj) {
        throw new CloudPullStaleError('missing-snapshot', `云端快照 ${snapRef.path} 不存在，无法完成全量同步`);
      }
      const actualSha = await sha256Hex(snapObj.body);
      if (actualSha !== snapRef.sha256.toLowerCase()) {
        throw new Error(`云端快照 ${snapRef.path} SHA-256 校验失败`);
      }
      const envelope = EncryptedBlobEnvelopeSchema.parse(JSON.parse(snapObj.body));
      const snapPayload = CloudSnapshotPayloadSchema.parse(
        await decryptBlobEnvelope(envelope, { key, expectedAad: snapRef.path })
      );
      if (snapPayload.epoch !== snapRef.baseSeq) {
        throw new Error(`云端快照 ${snapRef.path} 轮次元数据不一致`);
      }
      snapshotPayload = snapPayload;
      snapshotBaseSeq = snapRef.baseSeq;
      effectiveWatermarks[SNAPSHOT_WATERMARK_KEY] = snapRef.baseSeq;
      for (const [dev, seq] of Object.entries(snapPayload.coveredDevices)) {
        effectiveWatermarks[dev] = Math.max(effectiveWatermarks[dev] ?? 0, seq);
      }
    }

    const objects = await this.store.listObjects('deltas/');
    const parsedDeltas = objects
      .map((obj) => parseDeltaPath(obj.path))
      .filter((item): item is ParsedDeltaRef => item !== null)
      .sort((a, b) => a.seq - b.seq || a.deviceId.localeCompare(b.deviceId));

    // Fetch, decrypt and validate every object before mutating the local repository,
    // so a stale listing caused by concurrent compaction can be retried cleanly.
    const pendingDeltas: Array<{ ref: ParsedDeltaRef; payload: CloudDeltaPayload }> = [];
    for (const deltaRef of parsedDeltas) {
      const currentWatermark = effectiveWatermarks[deltaRef.deviceId] ?? 0;
      if (deltaRef.seq <= currentWatermark) continue;
      const obj = await this.store.getObject(deltaRef.path);
      if (!obj) {
        throw new CloudPullStaleError('missing-delta', `云端增量包 ${deltaRef.path} 不存在，无法完成增量同步`);
      }
      const envelope = EncryptedBlobEnvelopeSchema.parse(JSON.parse(obj.body));
      const payload = CloudDeltaPayloadSchema.parse(
        await decryptBlobEnvelope(envelope, { key, expectedAad: deltaRef.path })
      );
      if (payload.deviceId !== deltaRef.deviceId || payload.toSeq !== deltaRef.seq) {
        throw new Error(`云端增量包 ${deltaRef.path} 设备或序号元数据不一致`);
      }
      if (payload.fromSeq > currentWatermark) {
        throw new CloudPullStaleError(
          'delta-gap',
          `云端增量包 ${deltaRef.path} 序号不连续（本地水位 ${currentWatermark}，包起始 ${payload.fromSeq}）`
        );
      }
      pendingDeltas.push({ ref: deltaRef, payload });
      effectiveWatermarks[deltaRef.deviceId] = deltaRef.seq;
    }

    let pulledSnapshot = false;
    let pulledDeltas = 0;
    if (snapshotPayload) {
      const res = await mergeSyncChanges(
        this.repo,
        { changes: snapshotPayload.changes, tombstones: snapshotPayload.tombstones },
        { persistApiKeys: this.includeAiKeys, markAppliedDirty: false, now: this.now() }
      );
      this.accumulateReport(aggregateReport, res.report);
      pulledSnapshot = true;
    }
    for (const { payload } of pendingDeltas) {
      const res = await mergeSyncChanges(
        this.repo,
        { changes: payload.changes, tombstones: payload.tombstones },
        { persistApiKeys: this.includeAiKeys, markAppliedDirty: false, now: this.now() }
      );
      this.accumulateReport(aggregateReport, res.report);
      pulledDeltas += 1;
    }

    for (const [dev, seq] of Object.entries(effectiveWatermarks)) {
      watermarks[dev] = seq;
    }
    if (snapshotPayload) {
      watermarks[SNAPSHOT_WATERMARK_KEY] = snapshotBaseSeq;
    }
    return { pulledSnapshot, pulledDeltas, listedDeltas: parsedDeltas };
  }

  private async pullWithStaleRetry(
    manifest: CloudSyncManifest,
    manifestObj: CloudGetResult | null,
    key: CryptoKey,
    watermarks: Record<string, number>,
    aggregateReport: SyncReport
  ): Promise<{
    manifest: CloudSyncManifest;
    manifestObj: CloudGetResult | null;
    pulledSnapshot: boolean;
    pulledDeltas: number;
    listedDeltas: ParsedDeltaRef[];
  }> {
    let currentManifest = manifest;
    let currentObj = manifestObj;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const pull = await this.pullSnapshotAndDeltas(currentManifest, key, watermarks, aggregateReport);
        return { ...pull, manifest: currentManifest, manifestObj: currentObj };
      } catch (err) {
        if (!(err instanceof CloudPullStaleError)) throw err;
        if (attempt >= 1) {
          throw buildCloudPullRetryExhaustedError(err);
        }
        const latestObj = await this.store.getObject(MANIFEST_PATH);
        if (!latestObj) {
          throw new Error(
            `云端 manifest.json 在拉取重试时不存在（${err.detail}）；请稍后重试或检查云端同步目录完整性。`
          );
        }
        currentObj = latestObj;
        currentManifest = CloudSyncManifestSchema.parse(JSON.parse(latestObj.body));
      }
    }
    throw new Error('云端拉取重试状态异常');
  }

  /**
   * 抽验旧同步空间中的一份既加密对象（快照或最新增量），确认当前口令能够解密既有密文。
   *
   * @param manifest 云端清单
   * @param listedDeltas 云端列出的增量引用
   * @param key 由当前口令派生的 AES-GCM 密钥
   */
  private async verifyLegacyCiphertextKey(
    manifest: CloudSyncManifest,
    listedDeltas: ParsedDeltaRef[],
    key: CryptoKey
  ): Promise<void> {
    const candidatePath = manifest.latestSnapshot?.path ?? listedDeltas[listedDeltas.length - 1]?.path;
    if (!candidatePath) return;
    const obj = await this.store.getObject(candidatePath);
    if (!obj) {
      throw new Error(`云端对象 ${candidatePath} 不存在，无法校验旧同步空间口令`);
    }
    const envelope = EncryptedBlobEnvelopeSchema.parse(JSON.parse(obj.body));
    try {
      await decryptBlobEnvelope(envelope, { key, expectedAad: candidatePath });
    } catch {
      throw new Error('E2EE 解密失败：口令与云端已有同步空间不匹配，已停止同步以防止写入错误密文');
    }
  }

  private accumulateReport(target: SyncReport, delta: SyncReport): void {
    target.pulled += delta.pulled;
    target.merged += delta.merged;
    target.conflictCount += delta.conflictCount;
    target.unchangedCount += delta.unchangedCount;
    target.idempotent = target.pushed === 0 && target.pulled === 0;
    for (const key of ['readings', 'verifications', 'interpretations', 'strategies', 'aiConfigs'] as const) {
      target.byEntity[key].accepted += delta.byEntity[key].accepted;
      target.byEntity[key].unchanged += delta.byEntity[key].unchanged;
      target.byEntity[key].serverWins += delta.byEntity[key].serverWins;
      target.byEntity[key].duplicated += delta.byEntity[key].duplicated;
      target.byEntity[key].pulled += delta.byEntity[key].pulled;
    }
  }

  /**
   * Execute one full conflict-free E2EE sync cycle:
   * pull unseen snapshot & peer deltas, merge deterministically, append own encrypted delta,
   * update `manifest.json` with ETag CAS, and compact into a new snapshot once threshold is reached.
   *
   * @returns Detailed cloud sync receipt.
   */
  async sync(): Promise<CloudSyncResult> {
    await this.store.ensureLayout();
    const syncState = await this.repo.getSyncState();
    const deviceId = this.explicitDeviceId ?? syncState.deviceId;
    if (!isValidCloudDeviceId(deviceId)) {
      throw new Error(`非法云同步设备标识: ${deviceId}`);
    }
    const targetKey = this.store.targetKey ?? 'cloud-default';
    const watermarks: Record<string, number> = syncState.cloudTargetKey && syncState.cloudTargetKey !== targetKey
      ? {}
      : { ...syncState.cloudWatermarks };

    const aggregateReport: SyncReport = {
      pushed: 0,
      pulled: 0,
      merged: 0,
      conflictCount: 0,
      unchangedCount: 0,
      idempotent: true,
      byEntity: {
        readings: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
        verifications: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
        interpretations: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
        strategies: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
        aiConfigs: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 }
      }
    };

    // 1. Atomically load or bootstrap manifest.json with a keyCheck verifier before any pull/push
    let manifestObj = await this.store.getObject(MANIFEST_PATH);
    let manifest: CloudSyncManifest;
    let cryptoKey: CryptoKey;
    if (!manifestObj) {
      const kdf = createPbkdf2Params(this.kdfIterations);
      const candidateKey = await deriveSpaceKeyCached(this.passphrase, kdf);
      const keyCheck = await createE2eeKeyCheck(candidateKey);
      const initialManifest = CloudSyncManifestSchema.parse({
        schemaVersion: 1,
        protocolVersion: SYNC_PROTOCOL_VERSION,
        kdf,
        latestSnapshot: null,
        devices: {},
        keyCheck,
        updatedAt: this.now()
      });
      const initialBody = JSON.stringify(initialManifest);
      try {
        const putRes = await this.store.putObject(MANIFEST_PATH, initialBody, {
          contentType: 'application/json',
          ifNoneMatch: '*'
        });
        manifestObj = putRes.etag
          ? { body: initialBody, etag: putRes.etag }
          : await this.store.getObject(MANIFEST_PATH);
        manifest = manifestObj
          ? CloudSyncManifestSchema.parse(JSON.parse(manifestObj.body))
          : initialManifest;
        cryptoKey = candidateKey;
      } catch (err) {
        if (!(err instanceof CloudPreconditionError)) throw err;
        manifestObj = await this.store.getObject(MANIFEST_PATH);
        if (!manifestObj) {
          throw new Error('冷启动并发创建 manifest.json 失败：未能读取胜出设备写入的清单');
        }
        manifest = CloudSyncManifestSchema.parse(JSON.parse(manifestObj.body));
        cryptoKey = await deriveSpaceKeyCached(this.passphrase, manifest.kdf);
      }
    } else {
      manifest = CloudSyncManifestSchema.parse(JSON.parse(manifestObj.body));
      cryptoKey = await deriveSpaceKeyCached(this.passphrase, manifest.kdf);
    }
    if (manifest.keyCheck) {
      await assertE2eeKeyCheck(cryptoKey, manifest.keyCheck);
    }

    // 2. Pull unseen snapshot and peer deltas (even concurrent ones not yet reflected in manifest)
    const initialPull = await this.pullWithStaleRetry(manifest, manifestObj, cryptoKey, watermarks, aggregateReport);
    manifest = initialPull.manifest;
    manifestObj = initialPull.manifestObj;
    let pulledSnapshot = initialPull.pulledSnapshot;
    let pulledDeltas = initialPull.pulledDeltas;
    let listedDeltas = initialPull.listedDeltas;

    // Legacy manifests without keyCheck: verify existing ciphertext via pull above, then CAS-write keyCheck
    // before uploading any new delta so a mismatched passphrase can never poison the space.
    // A truly empty legacy space (no snapshot, no deltas) has no ciphertext to verify, so it is upgraded in place.
    if (!manifest.keyCheck) {
      const hasExistingCiphertext = manifest.latestSnapshot !== null || listedDeltas.length > 0;
      if (hasExistingCiphertext && !initialPull.pulledSnapshot && initialPull.pulledDeltas === 0) {
        await this.verifyLegacyCiphertextKey(manifest, listedDeltas, cryptoKey);
      }
      const keyCheck = await createE2eeKeyCheck(cryptoKey);
      let bound = false;
      for (let attempt = 0; attempt < this.maxCasRetries; attempt += 1) {
        const candidate = CloudSyncManifestSchema.parse({
          ...manifest,
          keyCheck,
          updatedAt: this.now()
        });
        try {
          const putRes = await this.store.putObject(
            MANIFEST_PATH,
            JSON.stringify(candidate),
            manifestObj?.etag
              ? { contentType: 'application/json', ifMatch: manifestObj.etag }
              : { contentType: 'application/json', ifNoneMatch: '*' }
          );
          manifest = candidate;
          manifestObj = putRes.etag
            ? { body: JSON.stringify(candidate), etag: putRes.etag }
            : await this.store.getObject(MANIFEST_PATH);
          bound = true;
          break;
        } catch (err) {
          if (!(err instanceof CloudPreconditionError)) throw err;
          manifestObj = await this.store.getObject(MANIFEST_PATH);
          if (!manifestObj) {
            throw new Error('补写云端 keyCheck 时 manifest.json 意外消失');
          }
          manifest = CloudSyncManifestSchema.parse(JSON.parse(manifestObj.body));
          if (manifest.keyCheck) {
            await assertE2eeKeyCheck(cryptoKey, manifest.keyCheck);
            bound = true;
            break;
          }
        }
      }
      if (!bound) {
        throw new CloudPreconditionError('补写云端 E2EE keyCheck 乐观锁重试次数耗尽');
      }
    }

    // 3. Push own encrypted delta if local device has unsynced dirty changes
    const dirtyBeforePush = await this.repo.listDirtyChanges();
    const dirtyBeforeById = new Map(
      dirtyBeforePush.map((entry) => [`${entry.entity}:${entry.key}`, entry])
    );
    const outgoing = await this.repo.exportDirtyChanges({ includeAiKeys: this.includeAiKeys });

    let pushedDeltaPath: string | null = null;
    if (hasSnapshotData(outgoing)) {
      const prevSeq = Math.max(watermarks[deviceId] ?? 0, manifest.devices[deviceId]?.lastSeq ?? 0);
      const nextSeq = prevSeq + 1;
      const deltaPath = formatDeltaPath(deviceId, nextSeq);
      const deltaPayload: CloudDeltaPayload = CloudDeltaPayloadSchema.parse({
        schemaVersion: 1,
        deviceId,
        fromSeq: prevSeq,
        toSeq: nextSeq,
        createdAt: this.now(),
        changes: outgoing.changes,
        tombstones: outgoing.tombstones
      });
      const envelope = await encryptBlobEnvelope(deltaPayload, {
        key: cryptoKey,
        aad: deltaPath,
        includeKdf: false
      });
      await this.store.putObject(deltaPath, JSON.stringify(envelope), {
        contentType: 'application/json',
        ifNoneMatch: '*'
      });
      pushedDeltaPath = deltaPath;
      watermarks[deviceId] = nextSeq;
      listedDeltas = [...listedDeltas, { path: deltaPath, deviceId, seq: nextSeq }];
      const dirtyAfterPush = await this.repo.listDirtyChanges();
      const clearable = dirtyAfterPush.filter((entry) => {
        const expected = dirtyBeforeById.get(`${entry.entity}:${entry.key}`);
        return expected !== undefined
          && expected.updatedAt === entry.updatedAt
          && expected.deleted === entry.deleted;
      });
      if (clearable.length > 0) {
        await this.repo.clearDirtyChanges(clearable.map((entry) => ({
          entity: entry.entity,
          key: entry.key,
          expectedUpdatedAt: entry.updatedAt,
          expectedDeleted: entry.deleted
        })));
      }

      const pushedCount = outgoing.changes.readings.length
        + outgoing.changes.verifications.length
        + outgoing.changes.interpretations.length
        + outgoing.changes.strategies.length
        + outgoing.changes.aiConfigs.length
        + outgoing.tombstones.length;
      aggregateReport.pushed += pushedCount;
      aggregateReport.merged += pushedCount;
      aggregateReport.idempotent = false;
    }

    // 4. Update manifest.json (and compact to snapshot when delta count >= threshold) via ETag CAS
    let compacted = false;
    let compactedDeletedDeltas = 0;
    let finalManifest = manifest;

    const needsManifestWrite = !manifestObj
      || pushedDeltaPath !== null
      || listedDeltas.length >= this.compactionThreshold;

    if (needsManifestWrite) {
      let casSucceeded = false;
      for (let attempt = 0; attempt < this.maxCasRetries; attempt += 1) {
        if (attempt > 0) {
          manifestObj = await this.store.getObject(MANIFEST_PATH);
          if (manifestObj) {
            manifest = CloudSyncManifestSchema.parse(JSON.parse(manifestObj.body));
          }
          const retryPull = await this.pullWithStaleRetry(manifest, manifestObj, cryptoKey, watermarks, aggregateReport);
          manifest = retryPull.manifest;
          manifestObj = retryPull.manifestObj;
          pulledSnapshot = pulledSnapshot || retryPull.pulledSnapshot;
          pulledDeltas += retryPull.pulledDeltas;
          listedDeltas = retryPull.listedDeltas;
        }

        const nowIso = this.now();
        const mergedDevices: CloudSyncManifest['devices'] = { ...manifest.devices };
        for (const [dev, seq] of Object.entries(watermarks)) {
          if (dev === SNAPSHOT_WATERMARK_KEY) continue;
          const prev = mergedDevices[dev];
          mergedDevices[dev] = {
            lastSeq: Math.max(prev?.lastSeq ?? 0, seq),
            updatedAt: dev === deviceId ? nowIso : (prev?.updatedAt ?? nowIso),
            ...(dev === deviceId && this.deviceLabel
              ? { deviceLabel: this.deviceLabel }
              : (prev?.deviceLabel ? { deviceLabel: prev.deviceLabel } : {}))
          };
        }

        let nextSnapshotRef = manifest.latestSnapshot;
        let uploadedSnapPath: string | null = null;
        let coveredForCleanup: Record<string, number> | null = null;
        let snapshotEpoch = 0;

        if (listedDeltas.length >= this.compactionThreshold) {
          const fullState = await this.repo.exportSnapshot({
            includeDeleted: true,
            includeAiKeys: this.includeAiKeys
          });
          snapshotEpoch = (manifest.latestSnapshot?.baseSeq ?? 0) + 1;
          const epochId = formatSnapshotEpoch(snapshotEpoch);
          const snapPath = `snapshots/snap-${epochId}.enc`;
          const coveredDevices: Record<string, number> = {};
          for (const [dev, seq] of Object.entries(watermarks)) {
            if (dev !== SNAPSHOT_WATERMARK_KEY) coveredDevices[dev] = seq;
          }
          const snapPayload: CloudSnapshotPayload = {
            schemaVersion: 1,
            epoch: snapshotEpoch,
            createdAt: nowIso,
            changes: fullState.changes,
            tombstones: fullState.tombstones,
            coveredDevices
          };
          const snapEnvelope = await encryptBlobEnvelope(snapPayload, {
            key: cryptoKey,
            aad: snapPath,
            includeKdf: false
          });
          const snapJson = JSON.stringify(snapEnvelope);
          const snapSha256 = await sha256Hex(snapJson);
          await this.store.putObject(snapPath, snapJson, {
            contentType: 'application/json',
            ifNoneMatch: '*'
          });
          uploadedSnapPath = snapPath;
          coveredForCleanup = coveredDevices;
          nextSnapshotRef = {
            id: `snap-${epochId}`,
            path: snapPath,
            baseSeq: snapshotEpoch,
            sha256: snapSha256,
            createdAt: nowIso,
            sizeBytes: utf8ToBytes(snapJson).byteLength
          };
        }

        const candidateManifest = CloudSyncManifestSchema.parse({
          schemaVersion: 1,
          protocolVersion: SYNC_PROTOCOL_VERSION,
          kdf: manifest.kdf,
          latestSnapshot: nextSnapshotRef,
          devices: mergedDevices,
          ...(manifest.keyCheck ? { keyCheck: manifest.keyCheck } : {}),
          updatedAt: nowIso
        });

        try {
          await this.store.putObject(
            MANIFEST_PATH,
            JSON.stringify(candidateManifest),
            manifestObj?.etag
              ? { contentType: 'application/json', ifMatch: manifestObj.etag }
              : { contentType: 'application/json', ifNoneMatch: '*' }
          );
          finalManifest = candidateManifest;
          casSucceeded = true;

          if (uploadedSnapPath && coveredForCleanup) {
            compacted = true;
            watermarks[SNAPSHOT_WATERMARK_KEY] = snapshotEpoch;
            for (const deltaRef of listedDeltas) {
              if (deltaRef.seq <= (coveredForCleanup[deltaRef.deviceId] ?? 0)) {
                await this.store.deleteObject(deltaRef.path);
                compactedDeletedDeltas += 1;
              }
            }
          }
          break;
        } catch (err) {
          if (err instanceof CloudPreconditionError && attempt + 1 < this.maxCasRetries) {
            if (uploadedSnapPath) {
              await this.store.deleteObject(uploadedSnapPath).catch(() => undefined);
            }
            continue;
          }
          throw err;
        }
      }

      if (!casSucceeded) {
        throw new CloudPreconditionError('manifest.json 乐观锁重试次数耗尽');
      }
    }

    await this.repo.updateSyncState({
      deviceId,
      lastSyncedAt: finalManifest.updatedAt,
      cloudWatermarks: watermarks,
      cloudTargetKey: targetKey
    });

    return {
      ok: true,
      deviceId,
      pulledSnapshot,
      pulledDeltas,
      pushedDeltaPath,
      compacted,
      compactedDeletedDeltas,
      snapshotRef: finalManifest.latestSnapshot,
      manifest: finalManifest,
      mergeReport: aggregateReport
    };
  }
}
