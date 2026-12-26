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
import { CloudPreconditionError, type CloudBlobStore } from './cloud-types.js';

export const DEFAULT_COMPACTION_THRESHOLD = 30;
const MANIFEST_PATH = 'manifest.json';
const DELTA_PATH_RE = /^deltas\/(.+)-(\d+)\.enc$/;
const SNAPSHOT_WATERMARK_KEY = '__snapshot__';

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

function parseDeltaPath(path: string): ParsedDeltaRef | null {
  const match = DELTA_PATH_RE.exec(path);
  if (!match) return null;
  const seq = Number(match[2]);
  if (!Number.isSafeInteger(seq) || seq < 1) return null;
  return { path, deviceId: match[1]!, seq };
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
    let pulledSnapshot = false;
    let pulledDeltas = 0;

    if (manifest.latestSnapshot && (watermarks[SNAPSHOT_WATERMARK_KEY] ?? 0) < manifest.latestSnapshot.baseSeq) {
      const snapObj = await this.store.getObject(manifest.latestSnapshot.path);
      if (snapObj) {
        const actualSha = await sha256Hex(snapObj.body);
        if (actualSha !== manifest.latestSnapshot.sha256.toLowerCase()) {
          throw new Error(`云端快照 ${manifest.latestSnapshot.path} SHA-256 校验失败`);
        }
        const envelope = EncryptedBlobEnvelopeSchema.parse(JSON.parse(snapObj.body));
        const snapPayload = CloudSnapshotPayloadSchema.parse(
          await decryptBlobEnvelope(envelope, { key, expectedAad: manifest.latestSnapshot.path })
        );
        const res = await mergeSyncChanges(
          this.repo,
          { changes: snapPayload.changes, tombstones: snapPayload.tombstones },
          { persistApiKeys: this.includeAiKeys, markAppliedDirty: false, now: this.now() }
        );
        this.accumulateReport(aggregateReport, res.report);
        watermarks[SNAPSHOT_WATERMARK_KEY] = manifest.latestSnapshot.baseSeq;
        for (const [dev, seq] of Object.entries(snapPayload.coveredDevices)) {
          watermarks[dev] = Math.max(watermarks[dev] ?? 0, seq);
        }
        pulledSnapshot = true;
      }
    }

    const objects = await this.store.listObjects('deltas/');
    const parsedDeltas = objects
      .map((obj) => parseDeltaPath(obj.path))
      .filter((item): item is ParsedDeltaRef => item !== null)
      .sort((a, b) => a.seq - b.seq || a.deviceId.localeCompare(b.deviceId));

    for (const deltaRef of parsedDeltas) {
      if (deltaRef.seq <= (watermarks[deltaRef.deviceId] ?? 0)) continue;
      const obj = await this.store.getObject(deltaRef.path);
      if (!obj) continue;
      const envelope = EncryptedBlobEnvelopeSchema.parse(JSON.parse(obj.body));
      const payload = CloudDeltaPayloadSchema.parse(
        await decryptBlobEnvelope(envelope, { key, expectedAad: deltaRef.path })
      );
      const res = await mergeSyncChanges(
        this.repo,
        { changes: payload.changes, tombstones: payload.tombstones },
        { persistApiKeys: this.includeAiKeys, markAppliedDirty: false, now: this.now() }
      );
      this.accumulateReport(aggregateReport, res.report);
      watermarks[deltaRef.deviceId] = Math.max(watermarks[deltaRef.deviceId] ?? 0, deltaRef.seq);
      pulledDeltas += 1;
    }

    return { pulledSnapshot, pulledDeltas, listedDeltas: parsedDeltas };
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
    const watermarks: Record<string, number> = { ...syncState.cloudWatermarks };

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

    // 1. Atomically load or bootstrap manifest.json BEFORE deriving shared AES-256-GCM key
    let manifestObj = await this.store.getObject(MANIFEST_PATH);
    let manifest: CloudSyncManifest;
    if (!manifestObj) {
      const initialManifest = CloudSyncManifestSchema.parse({
        schemaVersion: 1,
        protocolVersion: SYNC_PROTOCOL_VERSION,
        kdf: createPbkdf2Params(this.kdfIterations),
        latestSnapshot: null,
        devices: {},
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
      } catch (err) {
        if (!(err instanceof CloudPreconditionError)) throw err;
        manifestObj = await this.store.getObject(MANIFEST_PATH);
        if (!manifestObj) {
          throw new Error('冷启动并发创建 manifest.json 失败：未能读取胜出设备写入的清单');
        }
        manifest = CloudSyncManifestSchema.parse(JSON.parse(manifestObj.body));
      }
    } else {
      manifest = CloudSyncManifestSchema.parse(JSON.parse(manifestObj.body));
    }
    const cryptoKey = await deriveAesGcmKey(this.passphrase, manifest.kdf);

    // 2. Pull unseen snapshot and peer deltas (even concurrent ones not yet reflected in manifest)
    const initialPull = await this.pullSnapshotAndDeltas(manifest, cryptoKey, watermarks, aggregateReport);
    let pulledSnapshot = initialPull.pulledSnapshot;
    let pulledDeltas = initialPull.pulledDeltas;
    let listedDeltas = initialPull.listedDeltas;

    // 3. Push own encrypted delta if local device has unsynced dirty changes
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
      await this.repo.clearDirtyChanges();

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
          const retryPull = await this.pullSnapshotAndDeltas(manifest, cryptoKey, watermarks, aggregateReport);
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

    const ownSeq = watermarks[deviceId] ?? syncState.cursor;
    await this.repo.updateSyncState({
      deviceId,
      cursor: Math.max(syncState.cursor, ownSeq),
      lastSyncedAt: finalManifest.updatedAt,
      cloudWatermarks: watermarks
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
