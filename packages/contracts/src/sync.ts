import { z } from 'zod';
import {
  CastingMethodSchema,
  CategoryIdSchema,
  DivinationModeSchema,
  IsoDateTimeSchema,
  isSafeEndpointUrl
} from './common.js';
import {
  AiInterpretationRoleSchema,
  AiUsageTokensSchema,
  TimingMatchSchema,
  VerificationOutcomeSchema
} from './readings.js';
import {
  AI_CONTEXT_WINDOW_MAX,
  AI_CONTEXT_WINDOW_MIN,
  AiProviderSchema,
  ReasoningEffortSchema
} from './ai.js';
import {
  StrategyConfigSchema,
  StrategyDeploymentRecordSchema
} from './strategies.js';

/**
 * Current Local-First Sync Protocol version (v3 uses monotonic integer syncSeq cursors).
 */
export const SYNC_PROTOCOL_VERSION = 3 as const;

// Single-layer quantifier (no nested repetition) so multi-megabyte strings cannot exhaust the RegExp stack.
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;
const CONTENT_HASH_HEX_RE = /^[a-f0-9]{16,128}$/i;
const S3_BUCKET_RE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

/**
 * Per-entity caps for Sync v3 change sets (`SyncPushPullRequest/ResponseSchema`).
 */
export const SYNC_CHANGE_SET_LIMITS = {
  readings: 10000,
  verifications: 10000,
  interpretations: 50000,
  strategies: 5000,
  aiConfigs: 1000
} as const;

/**
 * Maximum combined entity key count allowed in one bounded Sync change set.
 */
export const SYNC_CHANGE_SET_TOTAL_LIMIT =
  SYNC_CHANGE_SET_LIMITS.readings
  + SYNC_CHANGE_SET_LIMITS.verifications
  + SYNC_CHANGE_SET_LIMITS.interpretations
  + SYNC_CHANGE_SET_LIMITS.strategies
  + SYNC_CHANGE_SET_LIMITS.aiConfigs;

/**
 * Preflight key/conflict caps covering the full combined entity total plus margin for tombstones/cleared receipts.
 */
export const SYNC_PREFLIGHT_KEY_LIMIT = 100000;

/**
 * Wider per-entity caps for full-account `.yijing` v2 portable archives (network sync keeps tighter bounds).
 */
export const YIJING_ARCHIVE_ENTITY_LIMITS = {
  readings: 50000,
  verifications: 50000,
  interpretations: 200000,
  strategies: 20000,
  aiConfigs: 5000
} as const;

/**
 * Validate standard Base64 syntax and return its exact decoded byte length, or null if invalid.
 *
 * @param value Candidate Base64 string.
 * @returns Decoded byte count, or null when malformed.
 */
export function decodeBase64ByteLength(value: string): number | null {
  if (!value || value.length % 4 !== 0 || !BASE64_RE.test(value)) return null;
  let padding = 0;
  if (value.endsWith('==')) padding = 2;
  else if (value.endsWith('=')) padding = 1;
  return (value.length / 4) * 3 - padding;
}

// Length bounds are applied before `.refine` so oversized strings short-circuit without running Base64 checks.
const Base64SaltSchema = z.string().min(24).max(88).refine(
  (v) => {
    const len = decodeBase64ByteLength(v);
    return len !== null && len >= 16 && len <= 64;
  },
  { message: 'salt 必须为 16~64 字节的合法 Base64 编码' }
);

const Base64AesGcmIvSchema = z.string().length(16).refine(
  (v) => decodeBase64ByteLength(v) === 12,
  { message: 'AES-GCM iv 必须为精确 12 字节（96 位）的合法 Base64 编码' }
);

const Base64CiphertextSchema = z.string().min(24).max(64 * 1024 * 1024).refine(
  (v) => {
    const len = decodeBase64ByteLength(v);
    return len !== null && len >= 17;
  },
  { message: 'AES-GCM 密文长度至少为 17 字节（含 16 字节认证标签）的合法 Base64 编码' }
);

/* ============================================================================
 * 1. Sync Protocol v3 (Monotonic syncSeq Cursor)
 * ============================================================================ */

/**
 * Entity collections participating in Sync Protocol v3.
 */
export const SyncEntityTypeSchema = z.enum([
  'readings',
  'verifications',
  'interpretations',
  'strategies',
  'aiConfigs'
]);
export type SyncEntityType = z.infer<typeof SyncEntityTypeSchema>;

/**
 * Lightweight per-record summary exchanged during sync preflight to detect conflicts without full payloads.
 */
export const SyncEntityKeySummarySchema = z.object({
  entity: SyncEntityTypeSchema,
  key: z.string().min(1).max(128),
  syncSeq: z.number().int().nonnegative(),
  updatedAt: IsoDateTimeSchema,
  contentHash: z.string().regex(CONTENT_HASH_HEX_RE),
  deleted: z.boolean().default(false)
});
export type SyncEntityKeySummary = z.infer<typeof SyncEntityKeySummarySchema>;

/**
 * Preflight request sent before push/pull to compute delta counts and conflict pairs.
 */
export const SyncPreflightRequestSchema = z.object({
  protocolVersion: z.literal(SYNC_PROTOCOL_VERSION).default(SYNC_PROTOCOL_VERSION),
  deviceId: z.string().trim().min(1).max(128),
  cursor: z.number().int().nonnegative(),
  localKeys: z.array(SyncEntityKeySummarySchema).max(SYNC_PREFLIGHT_KEY_LIMIT)
});
export type SyncPreflightRequest = z.infer<typeof SyncPreflightRequestSchema>;

/**
 * Single conflicting entity pair surfaced by sync preflight.
 */
export const SyncPreflightConflictSchema = z.object({
  entity: SyncEntityTypeSchema,
  key: z.string().min(1).max(128),
  local: SyncEntityKeySummarySchema,
  cloud: SyncEntityKeySummarySchema
});
export type SyncPreflightConflict = z.infer<typeof SyncPreflightConflictSchema>;

/**
 * Preflight response reporting server cursor head, delta counts, and conflicts.
 */
export const SyncPreflightResponseSchema = z.object({
  ok: z.literal(true),
  protocolVersion: z.literal(SYNC_PROTOCOL_VERSION),
  serverCursor: z.number().int().nonnegative(),
  serverTime: IsoDateTimeSchema,
  toPushCount: z.number().int().nonnegative(),
  toPullCount: z.number().int().nonnegative(),
  conflicts: z.array(SyncPreflightConflictSchema).max(SYNC_PREFLIGHT_KEY_LIMIT),
  cloudKeys: z.array(SyncEntityKeySummarySchema).max(SYNC_PREFLIGHT_KEY_LIMIT)
});
export type SyncPreflightResponse = z.infer<typeof SyncPreflightResponseSchema>;

/**
 * User conflict resolution choice: keep local, keep cloud, or keep both copies.
 */
export const SyncConflictDecisionSchema = z.enum(['local', 'cloud', 'both']);
export type SyncConflictDecision = z.infer<typeof SyncConflictDecisionSchema>;

/**
 * Explicit per-entity conflict decision supplied in a Sync v3 push/pull request.
 */
export const SyncConflictResolutionItemSchema = z.object({
  entity: SyncEntityTypeSchema,
  key: z.string().min(1).max(128),
  decision: SyncConflictDecisionSchema
});
export type SyncConflictResolutionItem = z.infer<typeof SyncConflictResolutionItemSchema>;

/**
 * Deletion or clear-receipt tombstone propagated across synced devices.
 */
export const SyncTombstoneSchema = z.object({
  entity: SyncEntityTypeSchema,
  key: z.string().min(1).max(128),
  deletedAt: IsoDateTimeSchema,
  syncSeq: z.number().int().nonnegative().optional(),
  cleared: z.boolean().optional()
});
export type SyncTombstone = z.infer<typeof SyncTombstoneSchema>;

/**
 * Syncable reading item carrying full chart payload and optional tombstone metadata.
 */
export const SyncReadingPayloadSchema = z.object({
  chartId: z.string().min(1).max(64),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  deletedAt: IsoDateTimeSchema.nullable().default(null),
  cleared: z.boolean().optional(),
  syncSeq: z.number().int().nonnegative().optional(),
  mode: DivinationModeSchema,
  method: CastingMethodSchema,
  question: z.string().max(1000),
  categoryId: CategoryIdSchema,
  categoryName: z.string().min(1).max(64),
  benName: z.string().max(64),
  bianName: z.string().max(64),
  ruleSummary: z.string().max(4000),
  strategyVersion: z.number().int().positive().nullable().optional(),
  chart: z.record(z.unknown())
});
export type SyncReadingPayload = z.infer<typeof SyncReadingPayloadSchema>;

/**
 * Syncable verification record.
 */
export const SyncVerificationPayloadSchema = z.object({
  chartId: z.string().min(1).max(64),
  outcome: VerificationOutcomeSchema,
  accuracyScore: z.number().int().min(1).max(5).nullable(),
  timingMatch: TimingMatchSchema,
  actualEvent: z.string().max(4000),
  feedbackTags: z.array(z.string().min(1).max(40)).max(20),
  userNotes: z.string().max(4000),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  deletedAt: IsoDateTimeSchema.nullable().default(null),
  syncSeq: z.number().int().nonnegative().optional()
});
export type SyncVerificationPayload = z.infer<typeof SyncVerificationPayloadSchema>;

/**
 * Syncable AI interpretation turn deduplicated by clientUid.
 */
export const SyncInterpretationPayloadSchema = z.object({
  clientUid: z.string().min(1).max(128),
  chartId: z.string().min(1).max(64),
  role: AiInterpretationRoleSchema,
  content: z.string().max(1000000),
  providerName: z.string().max(120),
  model: z.string().max(160),
  strategyVersion: z.number().int().positive().nullable().optional(),
  promptSnapshot: z.string().max(1000000).nullable().default(null),
  usage: AiUsageTokensSchema.nullable().default(null),
  createdAt: IsoDateTimeSchema,
  syncSeq: z.number().int().nonnegative().optional()
});
export type SyncInterpretationPayload = z.infer<typeof SyncInterpretationPayloadSchema>;

/**
 * Syncable strategy version payload.
 */
export const SyncStrategyPayloadSchema = z.object({
  version: z.number().int().positive(),
  name: z.string().min(1).max(120),
  isActive: z.boolean(),
  config: StrategyConfigSchema,
  changeSummary: z.string().max(500),
  rationale: z.string().max(4000),
  evidenceChartIds: z.array(z.string().min(1).max(64)).max(5000),
  createdBy: z.string().min(1).max(128),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  syncSeq: z.number().int().nonnegative().optional()
});
export type SyncStrategyPayload = z.infer<typeof SyncStrategyPayloadSchema>;

/**
 * Syncable personal AI configuration (admin-managed/global configs are never synced).
 */
export const SyncAiConfigPayloadSchema = z.object({
  name: z.string().min(1).max(120),
  provider: AiProviderSchema,
  baseUrl: z.string().max(512).refine(
    (url) => url === '' || isSafeEndpointUrl(url),
    { message: 'AI 服务 Base URL 必须为合法且不含凭据或元数据地址的 HTTP/HTTPS URL' }
  ),
  apiKey: z.string().max(512).optional(),
  hasApiKey: z.boolean(),
  model: z.string().max(160),
  contextWindow: z.number().int().min(AI_CONTEXT_WINDOW_MIN).max(AI_CONTEXT_WINDOW_MAX),
  reasoningEffort: ReasoningEffortSchema,
  isActive: z.boolean(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  deletedAt: IsoDateTimeSchema.nullable().default(null),
  syncSeq: z.number().int().nonnegative().optional()
}).strict();
export type SyncAiConfigPayload = z.infer<typeof SyncAiConfigPayloadSchema>;

/**
 * Grouped entity delta collection used by Sync v3, E2EE cloud deltas, and `.yijing` v2 archives.
 */
export const SyncChangeSetSchema = z.object({
  readings: z.array(SyncReadingPayloadSchema).max(SYNC_CHANGE_SET_LIMITS.readings).default([]),
  verifications: z.array(SyncVerificationPayloadSchema).max(SYNC_CHANGE_SET_LIMITS.verifications).default([]),
  interpretations: z.array(SyncInterpretationPayloadSchema).max(SYNC_CHANGE_SET_LIMITS.interpretations).default([]),
  strategies: z.array(SyncStrategyPayloadSchema).max(SYNC_CHANGE_SET_LIMITS.strategies).default([]),
  aiConfigs: z.array(SyncAiConfigPayloadSchema).max(SYNC_CHANGE_SET_LIMITS.aiConfigs).default([])
});
export type SyncChangeSet = z.infer<typeof SyncChangeSetSchema>;

/**
 * Sync Protocol v3 bidirectional push/pull request anchored on monotonic `syncSeq` cursor.
 */
export const SyncPushPullRequestSchema = z.object({
  protocolVersion: z.literal(SYNC_PROTOCOL_VERSION).default(SYNC_PROTOCOL_VERSION),
  cursor: z.number().int().nonnegative(),
  deviceId: z.string().trim().min(1).max(128),
  changes: SyncChangeSetSchema,
  tombstones: z.array(SyncTombstoneSchema).max(20000).default([]),
  conflictDecisions: z.array(SyncConflictResolutionItemSchema).max(10000).default([]),
  includeAiKeys: z.boolean().default(false)
});
export type SyncPushPullRequest = z.infer<typeof SyncPushPullRequestSchema>;

/**
 * Reference to a single entity key inside a Sync v3 report.
 */
export const SyncEntityKeyRefSchema = z.object({
  entity: SyncEntityTypeSchema,
  key: z.string().min(1).max(128)
});
export type SyncEntityKeyRef = z.infer<typeof SyncEntityKeyRefSchema>;

/**
 * Mapping between an original conflict key and the authoritative copy key assigned by the server.
 */
export const SyncDuplicatedKeySchema = z.object({
  entity: SyncEntityTypeSchema,
  originalKey: z.string().min(1).max(128),
  copyKey: z.string().min(1).max(128)
});
export type SyncDuplicatedKey = z.infer<typeof SyncDuplicatedKeySchema>;

/**
 * Per-entity merge counters in a Sync v3 receipt report.
 */
export const SyncEntityReportSchema = z.object({
  accepted: z.number().int().nonnegative(),
  unchanged: z.number().int().nonnegative(),
  serverWins: z.number().int().nonnegative(),
  duplicated: z.number().int().nonnegative().default(0),
  pulled: z.number().int().nonnegative()
});
export type SyncEntityReport = z.infer<typeof SyncEntityReportSchema>;

/**
 * Aggregate merge receipt report returned by Sync v3.
 */
export const SyncReportSchema = z.object({
  pushed: z.number().int().nonnegative(),
  pulled: z.number().int().nonnegative(),
  merged: z.number().int().nonnegative(),
  conflictCount: z.number().int().nonnegative(),
  unchangedCount: z.number().int().nonnegative(),
  idempotent: z.boolean(),
  byEntity: z.object({
    readings: SyncEntityReportSchema,
    verifications: SyncEntityReportSchema,
    interpretations: SyncEntityReportSchema,
    strategies: SyncEntityReportSchema,
    aiConfigs: SyncEntityReportSchema
  }),
  acceptedKeys: z.array(SyncEntityKeyRefSchema).optional(),
  unchangedKeys: z.array(SyncEntityKeyRefSchema).optional(),
  serverWonKeys: z.array(SyncEntityKeyRefSchema).optional()
});
export type SyncReport = z.infer<typeof SyncReportSchema>;

/**
 * Sync Protocol v3 bidirectional push/pull response.
 */
export const SyncPushPullResponseSchema = z.object({
  ok: z.literal(true),
  protocolVersion: z.literal(SYNC_PROTOCOL_VERSION),
  nextCursor: z.number().int().nonnegative(),
  serverTime: IsoDateTimeSchema,
  changes: SyncChangeSetSchema,
  tombstones: z.array(SyncTombstoneSchema).max(20000).default([]),
  report: SyncReportSchema,
  duplicatedKeys: z.array(SyncDuplicatedKeySchema).optional(),
  strategyDeployment: StrategyDeploymentRecordSchema.nullable()
});
export type SyncPushPullResponse = z.infer<typeof SyncPushPullResponseSchema>;

/* ============================================================================
 * 2. WebDAV / S3 E2EE Personal Cloud Sync
 * ============================================================================ */

const SafeSyncEndpointUrlSchema = z.string().trim().max(512).refine(
  (url) => isSafeEndpointUrl(url, true),
  { message: '云同步端点在公网环境必须使用 HTTPS，且不能包含内嵌凭据或元数据地址' }
);

/**
 * WebDAV personal cloud sync target configuration.
 */
export const WebDavTargetConfigSchema = z.object({
  provider: z.literal('webdav'),
  endpointUrl: SafeSyncEndpointUrlSchema,
  basePath: z.string().trim().max(256).default('/yijing-sync'),
  username: z.string().trim().min(1).max(128),
  password: z.string().min(1).max(256).optional(),
  hasCredential: z.boolean().optional()
}).strict();
export type WebDavTargetConfig = z.infer<typeof WebDavTargetConfigSchema>;

/**
 * S3-compatible object storage personal cloud sync target configuration.
 */
export const S3TargetConfigSchema = z.object({
  provider: z.literal('s3'),
  endpointUrl: SafeSyncEndpointUrlSchema,
  region: z.string().trim().min(1).max(64).default('auto'),
  bucket: z.string().trim().regex(S3_BUCKET_RE, 'S3 bucket 名称须为 3~63 位小写字母、数字、点或短横线'),
  prefix: z.string().trim().max(256).default('yijing-sync/'),
  accessKeyId: z.string().trim().min(1).max(128),
  secretAccessKey: z.string().min(1).max(256).optional(),
  hasCredential: z.boolean().optional(),
  forcePathStyle: z.boolean().default(true)
}).strict();
export type S3TargetConfig = z.infer<typeof S3TargetConfigSchema>;

/**
 * Discriminated union of supported E2EE personal cloud storage targets (`webdav` | `s3`).
 */
export const CloudSyncTargetConfigSchema = z.discriminatedUnion('provider', [
  WebDavTargetConfigSchema,
  S3TargetConfigSchema
]);
export type CloudSyncTargetConfig = z.infer<typeof CloudSyncTargetConfigSchema>;

/**
 * PBKDF2-HMAC-SHA256 KDF parameters matching WebCrypto backup-crypto.js bounds (100k..2M iterations).
 */
export const Pbkdf2KdfParamsSchema = z.object({
  name: z.literal('PBKDF2'),
  hash: z.literal('SHA-256'),
  iterations: z.number().int().min(100000).max(2000000),
  salt: Base64SaltSchema
}).strict();
export type Pbkdf2KdfParams = z.infer<typeof Pbkdf2KdfParamsSchema>;

/**
 * Argon2id KDF parameters for high-security native E2EE vaults.
 */
export const Argon2idKdfParamsSchema = z.object({
  name: z.literal('Argon2id'),
  memoryKiB: z.number().int().min(16384).max(1048576),
  iterations: z.number().int().min(1).max(20),
  parallelism: z.number().int().min(1).max(16),
  salt: Base64SaltSchema
}).strict();
export type Argon2idKdfParams = z.infer<typeof Argon2idKdfParamsSchema>;

/**
 * Supported password-based key derivation parameter sets for E2EE blobs and archives.
 */
export const KdfParamsSchema = z.discriminatedUnion('name', [
  Pbkdf2KdfParamsSchema,
  Argon2idKdfParamsSchema
]);
export type KdfParams = z.infer<typeof KdfParamsSchema>;

/**
 * AES-GCM encrypted blob envelope stored on WebDAV/S3 or inside encrypted `.yijing` v2 archives.
 */
export const EncryptedBlobEnvelopeSchema = z.object({
  version: z.literal(1),
  kdf: KdfParamsSchema.optional(),
  keyId: z.string().min(1).max(64).optional(),
  cipher: z.object({
    name: z.enum(['AES-GCM', 'AES-256-GCM']),
    iv: Base64AesGcmIvSchema,
    aad: z.string().max(512).optional()
  }).strict(),
  ciphertext: Base64CiphertextSchema,
  sha256: z.string().regex(SHA256_HEX_RE).optional()
}).strict();
export type EncryptedBlobEnvelope = z.infer<typeof EncryptedBlobEnvelopeSchema>;

/**
 * Per-device cursor watermark tracked inside the E2EE cloud sync manifest.
 */
export const CloudSyncDeviceStateSchema = z.object({
  lastSeq: z.number().int().nonnegative(),
  updatedAt: IsoDateTimeSchema,
  deviceLabel: z.string().max(120).optional()
}).strict();
export type CloudSyncDeviceState = z.infer<typeof CloudSyncDeviceStateSchema>;

/**
 * Pointer to the latest compacted encrypted full snapshot blob in personal cloud storage.
 */
export const CloudSnapshotRefSchema = z.object({
  id: z.string().min(1).max(128),
  path: z.string().min(1).max(512),
  baseSeq: z.number().int().nonnegative(),
  sha256: z.string().regex(SHA256_HEX_RE),
  createdAt: IsoDateTimeSchema,
  sizeBytes: z.number().int().nonnegative().optional()
}).strict();
export type CloudSnapshotRef = z.infer<typeof CloudSnapshotRefSchema>;

/**
 * Root `manifest.json` stored on WebDAV/S3 coordinating E2EE KDF, snapshots, and device watermarks.
 */
export const CloudSyncManifestSchema = z.object({
  schemaVersion: z.literal(1),
  protocolVersion: z.literal(SYNC_PROTOCOL_VERSION).default(SYNC_PROTOCOL_VERSION),
  kdf: KdfParamsSchema,
  latestSnapshot: CloudSnapshotRefSchema.nullable(),
  devices: z.record(z.string().min(1).max(128), CloudSyncDeviceStateSchema),
  keyCheck: EncryptedBlobEnvelopeSchema.optional(),
  updatedAt: IsoDateTimeSchema
}).strict();
export type CloudSyncManifest = z.infer<typeof CloudSyncManifestSchema>;

/**
 * Decrypted payload inside an encrypted incremental delta blob uploaded to WebDAV/S3.
 */
export const CloudDeltaPayloadSchema = z.object({
  schemaVersion: z.literal(1),
  deviceId: z.string().min(1).max(128),
  fromSeq: z.number().int().nonnegative(),
  toSeq: z.number().int().nonnegative(),
  createdAt: IsoDateTimeSchema,
  changes: SyncChangeSetSchema,
  tombstones: z.array(SyncTombstoneSchema).max(20000).default([])
}).refine((val) => val.toSeq >= val.fromSeq, {
  path: ['toSeq'],
  message: '增量包结束序号 toSeq 不能小于起始序号 fromSeq'
});
export type CloudDeltaPayload = z.infer<typeof CloudDeltaPayloadSchema>;

/* ============================================================================
 * 3. Portable Archive `.yijing` v2 & Legacy v1 Backup Compatibility
 * ============================================================================ */

/**
 * Domain scope exported into a portable `.yijing` archive.
 */
export const ArchiveScopeSchema = z.enum(['full', 'readings', 'strategies', 'account']);
export type ArchiveScope = z.infer<typeof ArchiveScopeSchema>;

/**
 * Plaintext dataset stored inside a `.yijing` v2 archive. Uses wider limits than network
 * Sync change sets so large accounts can export/import full history while staying bounded.
 */
export const YijingArchivePayloadSchema = z.object({
  readings: z.array(SyncReadingPayloadSchema).max(YIJING_ARCHIVE_ENTITY_LIMITS.readings).default([]),
  verifications: z.array(SyncVerificationPayloadSchema).max(YIJING_ARCHIVE_ENTITY_LIMITS.verifications).default([]),
  interpretations: z.array(SyncInterpretationPayloadSchema).max(YIJING_ARCHIVE_ENTITY_LIMITS.interpretations).default([]),
  strategies: z.array(SyncStrategyPayloadSchema).max(YIJING_ARCHIVE_ENTITY_LIMITS.strategies).default([]),
  aiConfigs: z.array(SyncAiConfigPayloadSchema).max(YIJING_ARCHIVE_ENTITY_LIMITS.aiConfigs).default([])
});
export type YijingArchivePayload = z.infer<typeof YijingArchivePayloadSchema>;

/**
 * Plaintext `.yijing` v2 portable archive.
 */
export const YijingArchivePlainV2Schema = z.object({
  format: z.literal('yijing-archive'),
  schemaVersion: z.literal(2),
  encrypted: z.literal(false),
  scope: ArchiveScopeSchema,
  includeAiKeys: z.boolean().default(false),
  exportedAt: IsoDateTimeSchema,
  appVersion: z.string().min(1).max(32),
  checksum: z.string().regex(SHA256_HEX_RE).optional(),
  data: YijingArchivePayloadSchema
}).strict();
export type YijingArchivePlainV2 = z.infer<typeof YijingArchivePlainV2Schema>;

/**
 * Password-encrypted `.yijing` v2 portable archive (requires self-contained KDF params).
 */
export const YijingArchiveEncryptedV2Schema = z.object({
  format: z.literal('yijing-archive-encrypted'),
  schemaVersion: z.literal(2),
  encrypted: z.literal(true),
  scope: ArchiveScopeSchema,
  includeAiKeys: z.boolean().default(false),
  exportedAt: IsoDateTimeSchema,
  appVersion: z.string().min(1).max(32),
  envelope: EncryptedBlobEnvelopeSchema.extend({
    kdf: KdfParamsSchema
  }).strict()
}).strict();
export type YijingArchiveEncryptedV2 = z.infer<typeof YijingArchiveEncryptedV2Schema>;

/**
 * Legacy v1.4.3 WebCrypto encrypted backup envelope produced by web/backup-crypto.js.
 */
export const LegacyBackupEncryptedV1Schema = z.object({
  format: z.literal('yijing-backup-encrypted'),
  version: z.literal(1),
  kdf: Pbkdf2KdfParamsSchema,
  cipher: z.object({
    name: z.literal('AES-GCM'),
    iv: Base64AesGcmIvSchema
  }).strict(),
  data: Base64CiphertextSchema
}).strict();
export type LegacyBackupEncryptedV1 = z.infer<typeof LegacyBackupEncryptedV1Schema>;

/**
 * Legacy v1.4.3 plaintext account export bundle produced by exportAccountBundle().
 * Explicitly requires `format` to be undefined so malformed v2 archives never fall through.
 */
export const LegacyBackupPlainV1Schema = z.object({
  format: z.undefined(),
  version: z.literal('1.0.0'),
  exportedAt: IsoDateTimeSchema,
  ownerId: z.string().min(1).max(128).optional(),
  user: z.record(z.unknown()).nullable().optional(),
  readings: z.array(z.record(z.unknown())).default([]),
  verifications: z.array(z.record(z.unknown())).default([]),
  interpretations: z.array(z.record(z.unknown())).default([]),
  strategies: z.array(z.record(z.unknown())).default([]),
  aiConfigs: z.array(z.record(z.unknown())).default([])
});
export type LegacyBackupPlainV1 = z.infer<typeof LegacyBackupPlainV1Schema>;

/**
 * Discriminated union for all `.yijing` v2 archives plus legacy v1.4.3 encrypted/plain backups.
 */
export const YijingArchiveEnvelopeSchema = z.union([
  z.discriminatedUnion('format', [
    YijingArchivePlainV2Schema,
    YijingArchiveEncryptedV2Schema,
    LegacyBackupEncryptedV1Schema
  ]),
  LegacyBackupPlainV1Schema
]);
export type YijingArchiveEnvelope = z.infer<typeof YijingArchiveEnvelopeSchema>;

export type ArchiveEnvelopeKind =
  | 'v2-plain'
  | 'v2-encrypted'
  | 'legacy-v1-encrypted'
  | 'legacy-v1-plain'
  | 'unknown';

/**
 * Classify a parsed JSON archive object into v2 plain/encrypted or legacy v1 backup variants.
 *
 * @param input Unknown parsed JSON value from a `.yijing` or `.json` backup file.
 * @returns Detected archive envelope kind, or `'unknown'` if unrecognized or invalid.
 */
export function detectArchiveEnvelopeKind(input: unknown): ArchiveEnvelopeKind {
  const parsed = YijingArchiveEnvelopeSchema.safeParse(input);
  if (!parsed.success) return 'unknown';
  const env = parsed.data;
  if (env.format === 'yijing-archive') return 'v2-plain';
  if (env.format === 'yijing-archive-encrypted') return 'v2-encrypted';
  if (env.format === 'yijing-backup-encrypted') return 'legacy-v1-encrypted';
  return 'legacy-v1-plain';
}
