import {
  AI_CONTEXT_WINDOW_MAX,
  AI_CONTEXT_WINDOW_MIN,
  AiInterpretationRoleSchema,
  AiProviderSchema,
  CastingMethodSchema,
  CategoryIdSchema,
  DEFAULT_STRATEGY_CONFIG,
  detectArchiveEnvelopeKind,
  DivinationModeSchema,
  LegacyBackupEncryptedV1Schema,
  LegacyBackupPlainV1Schema,
  ReasoningEffortSchema,
  StrategyConfigSchema,
  TimingMatchSchema,
  VerificationOutcomeSchema,
  YijingArchiveEncryptedV2Schema,
  YijingArchivePayloadSchema,
  YijingArchivePlainV2Schema,
  type ArchiveEnvelopeKind,
  type ArchiveScope,
  type LegacyBackupEncryptedV1,
  type LegacyBackupPlainV1,
  type SyncAiConfigPayload,
  type SyncChangeSet,
  type SyncConflictResolutionItem,
  type SyncInterpretationPayload,
  type SyncReadingPayload,
  type SyncStrategyPayload,
  type SyncVerificationPayload,
  type YijingArchiveEncryptedV2,
  type YijingArchivePayload,
  type YijingArchivePlainV2
} from '@yijing/contracts';
import {
  base64ToBytes,
  createPbkdf2Params,
  decryptBlobEnvelope,
  DEFAULT_PBKDF2_ITERATIONS,
  deriveAesGcmKey,
  encryptBlobEnvelope,
  sha256Hex
} from './crypto/e2ee.js';
import {
  canonicalJson,
  mergeSyncChanges,
  type MergeSyncResult
} from './merge.js';
import { sanitizeAiConfigsForExport, type LocalRepository } from './repository/types.js';

const textDecoder = new TextDecoder();

export interface ExportArchiveOptions {
  scope?: ArchiveScope;
  includeAiKeys?: boolean;
  includeDeleted?: boolean;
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
  const appVersion = options.appVersion ?? '2.0.0';
  const exportedAt = options.exportedAt ?? new Date().toISOString();

  const rawChanges = isLocalRepository(source)
    ? (await source.exportSnapshot({ includeDeleted, includeAiKeys })).changes
    : source;
  const scopedSource = includeDeleted
    ? rawChanges
    : {
        ...rawChanges,
        readings: rawChanges.readings.filter((reading) => !reading.deletedAt),
        verifications: rawChanges.verifications.filter((verification) => !verification.deletedAt),
        aiConfigs: rawChanges.aiConfigs.filter((config) => !config.deletedAt)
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

function coerceIso(value: unknown, fallback: string): string {
  if (typeof value === 'string' && value.trim() && Number.isFinite(Date.parse(value))) {
    const trimmed = value.trim();
    return /(?:Z|[+-]\d{2}:\d{2})$/i.test(trimmed) ? trimmed : new Date(trimmed).toISOString();
  }
  return fallback;
}

function normalizeLegacyV1Backup(legacy: LegacyBackupPlainV1): {
  data: YijingArchivePayload;
  includeAiKeys: boolean;
} {
  const exportedAt = legacy.exportedAt;
  const strategyVersionById = new Map<number, number>();
  const strategies: SyncStrategyPayload[] = [];

  for (const raw of legacy.strategies) {
    const version = Number(raw.version);
    if (!Number.isInteger(version) || version < 1) continue;
    const rawId = Number(raw.id);
    if (Number.isInteger(rawId) && rawId > 0) strategyVersionById.set(rawId, version);

    const rawCfg = typeof raw.config === 'object' && raw.config !== null
      ? (raw.config as Record<string, unknown>)
      : (typeof raw.config_json === 'string' ? (JSON.parse(raw.config_json) as Record<string, unknown>) : {});
    const mergedCfg = StrategyConfigSchema.safeParse({
      castingStrategy: { ...DEFAULT_STRATEGY_CONFIG.castingStrategy, ...(rawCfg.castingStrategy as object | undefined) },
      liuyaoWeights: { ...DEFAULT_STRATEGY_CONFIG.liuyaoWeights, ...(rawCfg.liuyaoWeights as object | undefined) },
      meihuaWeights: { ...DEFAULT_STRATEGY_CONFIG.meihuaWeights, ...(rawCfg.meihuaWeights as object | undefined) },
      zhouyiStrategy: { ...DEFAULT_STRATEGY_CONFIG.zhouyiStrategy, ...(rawCfg.zhouyiStrategy as object | undefined) },
      aiReadingStyle: { ...DEFAULT_STRATEGY_CONFIG.aiReadingStyle, ...(rawCfg.aiReadingStyle as object | undefined) }
    });

    const createdAt = coerceIso(raw.createdAt ?? raw.created_at, exportedAt);
    strategies.push({
      version,
      name: String(raw.name || `策略 v${version}`).slice(0, 120),
      isActive: Boolean(raw.isActive ?? raw.is_active),
      config: mergedCfg.success ? mergedCfg.data : structuredClone(DEFAULT_STRATEGY_CONFIG),
      changeSummary: String(raw.changeSummary ?? raw.change_summary ?? '').slice(0, 500),
      rationale: String(raw.rationale ?? '').slice(0, 4000),
      evidenceChartIds: Array.isArray(raw.evidenceChartIds)
        ? raw.evidenceChartIds.map((id) => String(id).trim()).filter(Boolean)
        : [],
      createdBy: String(raw.createdBy ?? raw.created_by ?? 'legacy-v1').slice(0, 128),
      createdAt,
      updatedAt: coerceIso(raw.updatedAt ?? raw.updated_at, createdAt)
    });
  }

  const readings: SyncReadingPayload[] = [];
  for (const raw of legacy.readings) {
    const chartObj = (raw.chart && typeof raw.chart === 'object'
      ? raw.chart
      : (typeof raw.chart_json === 'string' ? JSON.parse(raw.chart_json) : {})) as Record<string, unknown>;
    const chartId = String(raw.chartId ?? raw.chart_id ?? chartObj.chartId ?? '').trim();
    if (!chartId) continue;

    const modeParsed = DivinationModeSchema.safeParse(raw.mode ?? chartObj.mode);
    const mode = modeParsed.success ? modeParsed.data : 'liuyao';
    const methodParsed = CastingMethodSchema.safeParse(raw.method);
    const method = methodParsed.success ? methodParsed.data : (mode === 'meihua' ? 'time' : 'coins');
    const catParsed = CategoryIdSchema.safeParse(raw.categoryId ?? raw.category_id);
    const categoryId = catParsed.success ? catParsed.data : 'general';
    const createdAt = coerceIso(raw.createdAt ?? raw.created_at, exportedAt);
    const rawStratVer = raw.strategyVersion ?? strategyVersionById.get(Number(raw.strategyVersionId ?? raw.strategy_version_id));
    const strategyVersion = Number.isInteger(Number(rawStratVer)) && Number(rawStratVer) > 0
      ? Number(rawStratVer)
      : null;

    readings.push({
      chartId,
      createdAt,
      updatedAt: coerceIso(raw.updatedAt ?? raw.updated_at, createdAt),
      deletedAt: raw.deletedAt ?? raw.deleted_at ? coerceIso(raw.deletedAt ?? raw.deleted_at, exportedAt) : null,
      mode,
      method,
      question: String(raw.question ?? '').slice(0, 1000),
      categoryId,
      categoryName: String(raw.categoryName ?? raw.category_name ?? '综合占问').slice(0, 64) || '综合占问',
      benName: String(raw.benName ?? raw.ben_name ?? '').slice(0, 64),
      bianName: String(raw.bianName ?? raw.bian_name ?? '').slice(0, 64),
      ruleSummary: String(raw.ruleSummary ?? raw.rule_summary ?? '').slice(0, 4000),
      strategyVersion,
      chart: chartObj
    });
  }

  const verifications: SyncVerificationPayload[] = [];
  for (const raw of legacy.verifications) {
    const chartId = String(raw.chartId ?? raw.chart_id ?? '').trim();
    if (!chartId) continue;
    const outcomeParsed = VerificationOutcomeSchema.safeParse(raw.outcome);
    const timingParsed = TimingMatchSchema.safeParse(raw.timingMatch ?? raw.timing_match);
    const rawScore = raw.accuracyScore ?? raw.accuracy_score;
    const score = rawScore === null || rawScore === undefined || rawScore === ''
      ? null
      : Math.min(5, Math.max(1, Math.round(Number(rawScore))));
    const createdAt = coerceIso(raw.createdAt ?? raw.created_at, exportedAt);
    const rawTags = Array.isArray(raw.feedbackTags)
      ? raw.feedbackTags
      : (typeof raw.feedback_tags_json === 'string' ? (JSON.parse(raw.feedback_tags_json) as unknown[]) : []);

    verifications.push({
      chartId,
      outcome: outcomeParsed.success ? outcomeParsed.data : 'pending',
      accuracyScore: Number.isFinite(score) ? score : null,
      timingMatch: timingParsed.success ? timingParsed.data : 'na',
      actualEvent: String(raw.actualEvent ?? raw.actual_event ?? '').slice(0, 4000),
      feedbackTags: rawTags.map((t) => String(t).trim()).filter(Boolean).slice(0, 20),
      userNotes: String(raw.userNotes ?? raw.user_notes ?? '').slice(0, 4000),
      createdAt,
      updatedAt: coerceIso(raw.updatedAt ?? raw.updated_at, createdAt),
      deletedAt: raw.deletedAt ?? raw.deleted_at ? coerceIso(raw.deletedAt ?? raw.deleted_at, exportedAt) : null
    });
  }

  const interpretations: SyncInterpretationPayload[] = [];
  for (let legacyIndex = 0; legacyIndex < legacy.interpretations.length; legacyIndex += 1) {
    const raw = legacy.interpretations[legacyIndex]!;
    const chartId = String(raw.chartId ?? raw.chart_id ?? '').trim();
    const roleParsed = AiInterpretationRoleSchema.safeParse(raw.role);
    if (!chartId || !roleParsed.success) continue;
    const createdAt = coerceIso(raw.createdAt ?? raw.created_at, exportedAt);
    const fallbackUid = `${chartId}:${roleParsed.data}:${createdAt}:${legacyIndex}`;
    const clientUid = String(raw.clientUid ?? raw.client_uid ?? fallbackUid).slice(0, 128);
    const rawStratVer = raw.strategyVersion ?? strategyVersionById.get(Number(raw.strategyVersionId ?? raw.strategy_version_id));
    const strategyVersion = Number.isInteger(Number(rawStratVer)) && Number(rawStratVer) > 0
      ? Number(rawStratVer)
      : null;

    interpretations.push({
      clientUid,
      chartId,
      role: roleParsed.data,
      content: String(raw.content ?? ''),
      providerName: String(raw.providerName ?? raw.provider_name ?? '').slice(0, 120),
      model: String(raw.model ?? '').slice(0, 160),
      strategyVersion,
      promptSnapshot: typeof raw.promptSnapshot === 'string' ? raw.promptSnapshot : null,
      usage: raw.usage && typeof raw.usage === 'object'
        ? (raw.usage as SyncInterpretationPayload['usage'])
        : null,
      createdAt
    });
  }

  let includeAiKeys = false;
  const aiConfigs: SyncAiConfigPayload[] = [];
  for (const raw of legacy.aiConfigs) {
    if (raw.isGlobal === true || raw.isManaged === true) continue;
    const name = String(raw.name ?? '').trim().slice(0, 120);
    if (!name) continue;
    const providerParsed = AiProviderSchema.safeParse(raw.provider);
    const effortParsed = ReasoningEffortSchema.safeParse(raw.reasoningEffort ?? raw.reasoning_effort);
    const rawKey = typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '';
    const isPlainKey = Boolean(rawKey && !rawKey.includes('****') && !/^\*+$/.test(rawKey) && !rawKey.startsWith('enc:v1:'));
    if (isPlainKey) includeAiKeys = true;

    const rawCtx = Number(raw.contextWindow ?? raw.context_window ?? 1048576);
    const contextWindow = Number.isFinite(rawCtx)
      ? Math.min(AI_CONTEXT_WINDOW_MAX, Math.max(AI_CONTEXT_WINDOW_MIN, Math.round(rawCtx)))
      : 1048576;
    const createdAt = coerceIso(raw.createdAt ?? raw.created_at, exportedAt);

    const cfg: SyncAiConfigPayload = {
      name,
      provider: providerParsed.success ? providerParsed.data : 'custom',
      baseUrl: String(raw.baseUrl ?? raw.base_url ?? '').slice(0, 512),
      ...(isPlainKey ? { apiKey: rawKey.slice(0, 512) } : {}),
      hasApiKey: Boolean(isPlainKey || raw.hasApiKey),
      model: String(raw.model ?? '').slice(0, 160),
      contextWindow,
      reasoningEffort: effortParsed.success ? effortParsed.data : 'auto',
      isActive: Boolean(raw.isActive ?? raw.is_active),
      createdAt,
      updatedAt: coerceIso(raw.updatedAt ?? raw.updated_at, createdAt),
      deletedAt: raw.deletedAt ?? raw.deleted_at ? coerceIso(raw.deletedAt ?? raw.deleted_at, exportedAt) : null
    };
    aiConfigs.push(cfg);
  }

  return {
    data: YijingArchivePayloadSchema.parse({
      readings,
      verifications,
      interpretations,
      strategies,
      aiConfigs
    }),
    includeAiKeys
  };
}

async function decryptLegacyV1Envelope(
  envelope: LegacyBackupEncryptedV1,
  passphrase: string
): Promise<LegacyBackupPlainV1> {
  const key = await deriveAesGcmKey(passphrase, envelope.kdf);
  const iv = base64ToBytes(envelope.cipher.iv);
  const ciphertext = base64ToBytes(envelope.data);
  let plainBuf: ArrayBuffer;
  try {
    plainBuf = await globalThis.crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
  } catch {
    throw new Error('密码错误或 v1.4.3 加密备份文件已损坏');
  }
  return LegacyBackupPlainV1Schema.parse(JSON.parse(textDecoder.decode(plainBuf)));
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
 * Parse, verify, and decrypt a `.yijing` v2 archive (plain or encrypted) or a `v1.4.3` legacy backup
 * (`web/backup-crypto.js` encrypted envelope or `exportAccountBundle()` plaintext JSON).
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
  const kind = detectArchiveEnvelopeKind(parsed);

  if (kind === 'v2-plain') {
    const archive = YijingArchivePlainV2Schema.parse(parsed);
    if (archive.checksum && options.verifyChecksum !== false) {
      const actual = await sha256Hex(canonicalJson(archive.data));
      if (actual !== archive.checksum.toLowerCase()) {
        throw new Error('归档文件 SHA-256 完整性校验失败，内容可能已被篡改');
      }
    }
    return {
      kind,
      scope: archive.scope,
      exportedAt: archive.exportedAt,
      appVersion: archive.appVersion,
      includeAiKeys: archive.includeAiKeys,
      data: archive.data
    };
  }

  if (kind === 'v2-encrypted') {
    const archive = YijingArchiveEncryptedV2Schema.parse(parsed);
    if (!options.passphrase) {
      throw new Error('该 .yijing 归档已加密，请提供解密口令');
    }
    const decrypted = await decryptBlobEnvelope(archive.envelope, {
      passphrase: options.passphrase,
      expectedAad: archive.envelope.cipher.aad !== undefined ? `yijing-archive-v2:${archive.scope}` : undefined
    });
    return {
      kind,
      scope: archive.scope,
      exportedAt: archive.exportedAt,
      appVersion: archive.appVersion,
      includeAiKeys: archive.includeAiKeys,
      data: YijingArchivePayloadSchema.parse(decrypted)
    };
  }

  if (kind === 'legacy-v1-encrypted') {
    const legacyEnc = LegacyBackupEncryptedV1Schema.parse(parsed);
    if (!options.passphrase) {
      throw new Error('该 v1.4.3 备份文件已加密，请提供备份密码');
    }
    const inner = await decryptLegacyV1Envelope(legacyEnc, options.passphrase);
    const normalized = normalizeLegacyV1Backup(inner);
    return {
      kind,
      scope: 'full',
      exportedAt: inner.exportedAt,
      appVersion: inner.version,
      includeAiKeys: normalized.includeAiKeys,
      data: normalized.data
    };
  }

  if (kind === 'legacy-v1-plain') {
    const legacyPlain = LegacyBackupPlainV1Schema.parse(parsed);
    const normalized = normalizeLegacyV1Backup(legacyPlain);
    return {
      kind,
      scope: 'full',
      exportedAt: legacyPlain.exportedAt,
      appVersion: legacyPlain.version,
      includeAiKeys: normalized.includeAiKeys,
      data: normalized.data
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
 * Decode a `.yijing` v2 archive or `v1.4.3` legacy backup and merge it into a `LocalRepository`.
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
