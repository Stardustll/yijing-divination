import {
  APP_VERSION,
  YijingArchiveEncryptedV2Schema,
  YijingArchivePayloadSchema,
  YijingArchivePlainV2Schema,
  type ArchiveEnvelopeKind,
  type ArchiveScope,
  type SyncChangeSet,
  type SyncConflictResolutionItem,
  type YijingArchiveEncryptedV2,
  type YijingArchivePayload,
  type YijingArchivePlainV2
} from '@yijing/contracts';
import {
  createPbkdf2Params,
  decryptBlobEnvelope,
  DEFAULT_PBKDF2_ITERATIONS,
  encryptBlobEnvelope,
  sha256Hex
} from './crypto/e2ee.js';
import {
  canonicalJson,
  mergeSyncChanges,
  type MergeSyncResult
} from './merge.js';
import { sanitizeAiConfigsForExport, type LocalRepository } from './repository/types.js';

export interface ExportArchiveOptions {
  scope?: ArchiveScope;
  includeAiKeys?: boolean;
  includeDeleted?: boolean;
  chartIds?: string[];
  passphrase?: string;
  kdfIterations?: number;
  appVersion?: string;
  exportedAt?: string;
}

function filterPayloadByScope(
  payload: SyncChangeSet,
  scope: ArchiveScope,
  includeAiKeys: boolean
): YijingArchivePayload {
  const aiConfigs = sanitizeAiConfigsForExport(payload.aiConfigs, includeAiKeys);
  if (scope === 'readings') {
    return {
      readings: structuredClone(payload.readings),
      verifications: structuredClone(payload.verifications),
      interpretations: structuredClone(payload.interpretations),
      strategies: [],
      aiConfigs: []
    };
  }
  if (scope === 'strategies') {
    return {
      readings: [],
      verifications: [],
      interpretations: [],
      strategies: structuredClone(payload.strategies),
      aiConfigs: []
    };
  }
  if (scope === 'account') {
    return {
      readings: [],
      verifications: [],
      interpretations: [],
      strategies: structuredClone(payload.strategies),
      aiConfigs
    };
  }
  return {
    readings: structuredClone(payload.readings),
    verifications: structuredClone(payload.verifications),
    interpretations: structuredClone(payload.interpretations),
    strategies: structuredClone(payload.strategies),
    aiConfigs
  };
}

function isLocalRepository(source: LocalRepository | SyncChangeSet): source is LocalRepository {
  return 'exportSnapshot' in source && typeof source.exportSnapshot === 'function';
}

/**
 * Export a `.yijing` v2 portable archive (plaintext JSON with SHA-256 checksum or AES-256-GCM encrypted envelope).
 *
 * @param source LocalRepository or SyncChangeSet to export.
 * @param options Scope filter, API key inclusion flag, optional passphrase for encryption, and metadata.
 * @returns Schema-validated `.yijing` v2 plain or encrypted archive object.
 */
export async function exportYijingArchive(
  source: LocalRepository | SyncChangeSet,
  options: ExportArchiveOptions = {}
): Promise<YijingArchivePlainV2 | YijingArchiveEncryptedV2> {
  const scope = options.scope ?? 'full';
  const includeAiKeys = options.includeAiKeys ?? false;
  const includeDeleted = options.includeDeleted ?? false;
  const appVersion = options.appVersion ?? APP_VERSION;
  const exportedAt = options.exportedAt ?? new Date().toISOString();

  const rawChanges = isLocalRepository(source)
    ? (await source.exportSnapshot({ includeDeleted, includeAiKeys })).changes
    : source;
  const chartIdFilter = options.chartIds && options.chartIds.length > 0 ? new Set(options.chartIds) : null;
  const scopedSource = {
    ...rawChanges,
    readings: rawChanges.readings.filter((reading) => (
      (includeDeleted || !reading.deletedAt) && (!chartIdFilter || chartIdFilter.has(reading.chartId))
    )),
    verifications: rawChanges.verifications.filter((verification) => (
      (includeDeleted || !verification.deletedAt) && (!chartIdFilter || chartIdFilter.has(verification.chartId))
    )),
    interpretations: chartIdFilter
      ? rawChanges.interpretations.filter((interp) => chartIdFilter.has(interp.chartId))
      : rawChanges.interpretations,
    aiConfigs: includeDeleted ? rawChanges.aiConfigs : rawChanges.aiConfigs.filter((config) => !config.deletedAt)
  };

  const filtered = YijingArchivePayloadSchema.parse(
    filterPayloadByScope(scopedSource, scope, includeAiKeys)
  );

  if (options.passphrase) {
    const kdf = createPbkdf2Params(options.kdfIterations ?? DEFAULT_PBKDF2_ITERATIONS);
    const envelope = await encryptBlobEnvelope(filtered, {
      passphrase: options.passphrase,
      kdf,
      aad: `yijing-archive-v2:${scope}`,
      includeKdf: true
    });
    return YijingArchiveEncryptedV2Schema.parse({
      format: 'yijing-archive-encrypted',
      schemaVersion: 2,
      encrypted: true,
      scope,
      includeAiKeys,
      exportedAt,
      appVersion,
      envelope
    });
  }

  const checksum = await sha256Hex(canonicalJson(filtered));
  return YijingArchivePlainV2Schema.parse({
    format: 'yijing-archive',
    schemaVersion: 2,
    encrypted: false,
    scope,
    includeAiKeys,
    exportedAt,
    appVersion,
    checksum,
    data: filtered
  });
}

export interface DecodeArchiveOptions {
  passphrase?: string;
  verifyChecksum?: boolean;
}

export interface DecodedArchiveResult {
  kind: Exclude<ArchiveEnvelopeKind, 'unknown'>;
  scope: ArchiveScope;
  exportedAt: string;
  appVersion: string;
  includeAiKeys: boolean;
  data: YijingArchivePayload;
}

/**
 * Parse, verify, and decrypt a `.yijing` v2 archive (plain or encrypted).
 *
 * @param input Raw JSON text or parsed JSON object.
 * @param options Passphrase for encrypted archives and optional checksum verification toggle.
 * @returns Normalized v2 archive payload and metadata.
 */
export async function decodeYijingArchive(
  input: string | unknown,
  options: DecodeArchiveOptions = {}
): Promise<DecodedArchiveResult> {
  const parsed = typeof input === 'string' ? (JSON.parse(input) as unknown) : input;
  const format = parsed && typeof parsed === 'object' ? (parsed as { format?: unknown }).format : undefined;

  if (format === 'yijing-archive') {
    const archive = YijingArchivePlainV2Schema.parse(parsed);
    if (archive.checksum && options.verifyChecksum !== false) {
      const actual = await sha256Hex(canonicalJson(archive.data));
      if (actual !== archive.checksum.toLowerCase()) {
        throw new Error('归档文件 SHA-256 完整性校验失败，内容可能已被篡改');
      }
    }
    return {
      kind: 'v2-plain',
      scope: archive.scope,
      exportedAt: archive.exportedAt,
      appVersion: archive.appVersion,
      includeAiKeys: archive.includeAiKeys,
      data: archive.data
    };
  }

  if (format === 'yijing-archive-encrypted') {
    const archive = YijingArchiveEncryptedV2Schema.parse(parsed);
    if (!options.passphrase) {
      throw new Error('该 .yijing 归档已加密，请提供解密口令');
    }
    const decrypted = await decryptBlobEnvelope(archive.envelope, {
      passphrase: options.passphrase,
      expectedAad: `yijing-archive-v2:${archive.scope}`
    });
    return {
      kind: 'v2-encrypted',
      scope: archive.scope,
      exportedAt: archive.exportedAt,
      appVersion: archive.appVersion,
      includeAiKeys: archive.includeAiKeys,
      data: YijingArchivePayloadSchema.parse(decrypted)
    };
  }

  throw new Error('无法识别的归档或备份文件格式');
}

export interface ImportArchiveOptions extends DecodeArchiveOptions {
  conflictDecisions?: readonly SyncConflictResolutionItem[];
  persistApiKeys?: boolean;
  markDirty?: boolean;
}

export interface ImportArchiveResult {
  archive: DecodedArchiveResult;
  mergeResult: MergeSyncResult;
}

/**
 * Decode a `.yijing` v2 archive and merge it into a `LocalRepository`.
 *
 * @param repository Target LocalRepository.
 * @param input Raw JSON string or parsed JSON object.
 * @param options Passphrase, conflict decisions, and key persistence flags.
 * @returns Decoded archive metadata and deterministic merge report.
 */
export async function importYijingArchive(
  repository: LocalRepository,
  input: string | unknown,
  options: ImportArchiveOptions = {}
): Promise<ImportArchiveResult> {
  const archive = await decodeYijingArchive(input, options);
  const mergeResult = await mergeSyncChanges(
    repository,
    { changes: archive.data },
    {
      conflictDecisions: options.conflictDecisions,
      persistApiKeys: options.persistApiKeys ?? archive.includeAiKeys,
      markAppliedDirty: options.markDirty ?? true,
      markConflictCopyDirty: true
    }
  );
  return { archive, mergeResult };
}
