/**
 * Pure row formatters, analytics aggregator, Beijing day boundary, LIKE escaping, and policy defaults.
 */
import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { maskApiKey, sanitizeSecretText } from '@yijing/ai';
import { DEFAULT_MAX_CONCURRENT_PER_USER, isLegacyLocalRuleProvider } from '@yijing/contracts';
import type {
  AccessCodeRecord,
  AiConfigRecord,
  AiInterpretationRecord,
  AiPolicy,
  AnnouncementRecord,
  AuditLogRecord,
  AuthPolicy,
  DivinationMode,
  InvitationRecord,
  OptimizationRunRecord,
  StrategyProfileRecord,
  UserRecord,
  VerificationAnalytics,
  VerificationRecord
} from '@yijing/contracts';
import { decryptSecret, hasVaultKey, isEncryptedSecret } from '../../security/vault.js';
import { DEFAULT_OWNER } from '../client.js';

export const INVITE_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const POSITIVE_ONLY_TAGS = new Set([
  '用神准确',
  '应期准确',
  '细节精准',
  '体用准确',
  '外应吻合',
  '类象精准',
  '象辞切事',
  '时位精准'
]);

const MAX_METRICS_STRING_LENGTH = 500;
const VALID_ROLES = new Set(['user', 'admin']);
const VALID_STATUSES = new Set(['active', 'pending', 'rejected', 'disabled']);
const VALID_REG_MODES = new Set(['open', 'approval', 'invite_only', 'invite_or_approval', 'closed']);
const VALID_REASONING = new Set(['auto', 'off', 'low', 'medium', 'high', 'max']);
const VALID_SCOPES = new Set(['all_users', 'selected_users', 'admins_only']);
const VALID_ANN_LEVELS = new Set(['info', 'success', 'warning', 'danger']);
const VALID_ANN_AUDIENCES = new Set(['all', 'authenticated', 'users']);

/**
 * Compute UTC ISO string for Beijing (UTC+8) 00:00:00 of the given timestamp.
 *
 * @param nowMs Epoch milliseconds (defaults to Date.now()).
 * @returns ISO timestamp representing Beijing midnight.
 */
export function getBeijingDayStartIso(nowMs = Date.now()): string {
  const offsetMs = 8 * 3600 * 1000;
  const dayStartMs = Math.floor((nowMs + offsetMs) / 86400000) * 86400000 - offsetMs;
  return new Date(dayStartMs).toISOString();
}

/**
 * Compare two ISO timestamps chronologically (`> 0` means `a` is newer than `b`).
 *
 * @param a First ISO timestamp.
 * @param b Second ISO timestamp.
 * @returns Comparison delta.
 */
export function compareIsoTime(a?: string | null, b?: string | null): number {
  const ta = a ? Date.parse(a) : 0;
  const tb = b ? Date.parse(b) : 0;
  if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
  const sa = String(a || '');
  const sb = String(b || '');
  return sa === sb ? 0 : (sa > sb ? 1 : -1);
}

/**
 * Escape `%`, `_`, and `\` for safe SQLite `LIKE ... ESCAPE '\'` searches.
 *
 * @param text Raw keyword text.
 * @returns Escaped LIKE fragment.
 */
export function escapeSqlLike(text: string): string {
  return String(text || '').replace(/[\\%_]/g, '\\$&');
}

/**
 * Generate a high-entropy readable uppercase code (avoiding confusing 0/O/1/I characters).
 *
 * @param prefix Code prefix (e.g. `YJ` or `AK`).
 * @returns Formatted code like `YJ-A3B7K9M2`.
 */
export function generateReadableCode(prefix = 'YJ'): string {
  const clean = String(prefix || 'YJ').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12) || 'YJ';
  const bytes = randomBytes(8);
  let suffix = '';
  for (let i = 0; i < 8; i++) {
    suffix += INVITE_CODE_ALPHABET[bytes[i]! % INVITE_CODE_ALPHABET.length];
  }
  return `${clean}-${suffix}`;
}

/**
 * Read default site authentication, registration, and access-gate policy (respecting env overrides).
 *
 * @returns Default `AuthPolicy`.
 */
export function getDefaultAuthPolicy(): AuthPolicy {
  const envMode = String(process.env.YIJING_REGISTRATION_MODE || '').trim().toLowerCase();
  return {
    registrationMode: VALID_REG_MODES.has(envMode) ? (envMode as AuthPolicy['registrationMode']) : 'open',
    allowUserInvite: true,
    userInviteQuota: 5,
    userInviteAutoApprove: true,
    requireEmailOnRegister: false,
    requireReasonOnApproval: false,
    requireLoginToAccess: String(process.env.YIJING_REQUIRE_LOGIN_TO_ACCESS || '').trim() === '1',
    allowAccessCode: String(process.env.YIJING_ALLOW_ACCESS_CODE || '').trim() === '1',
    accessCodeSessionHours: 24
  };
}

/**
 * Read default managed AI distribution and quota policy.
 *
 * @returns Default `AiPolicy`.
 */
export function getDefaultAiPolicy(): AiPolicy {
  return {
    enabled: true,
    allowUserCustomAi: true,
    dailyLimitPerUser: 0,
    maxConcurrentPerUser: DEFAULT_MAX_CONCURRENT_PER_USER
  };
}

/**
 * Format a SQLite `users` row into a public `UserRecord` (never exposing `password_hash`).
 *
 * @param row Raw SQLite row.
 * @returns Formatted `UserRecord` or null.
 */
export function formatUserRow(row: Record<string, unknown> | undefined): UserRecord | null {
  if (!row) return null;
  const role = String(row.role || 'user');
  const status = String(row.status || 'active');
  return {
    id: String(row.id),
    username: String(row.username),
    email: row.email ? String(row.email) : null,
    displayName: String(row.display_name || row.username),
    role: (VALID_ROLES.has(role) ? role : 'user') as UserRecord['role'],
    status: (VALID_STATUSES.has(status) ? status : 'active') as UserRecord['status'],
    bio: String(row.bio || ''),
    avatarUrl: row.avatar_url ? String(row.avatar_url) : null,
    invitedBy: row.invited_by ? String(row.invited_by) : null,
    inviterName: row.inviter_name ? String(row.inviter_name) : null,
    inviteCode: row.invite_code ? String(row.invite_code) : null,
    registerNote: String(row.register_note || ''),
    reviewedBy: row.reviewed_by ? String(row.reviewed_by) : null,
    reviewerName: row.reviewer_name ? String(row.reviewer_name) : null,
    reviewedAt: row.reviewed_at ? String(row.reviewed_at) : null,
    reviewNote: String(row.review_note || ''),
    lastLoginAt: row.last_login_at ? String(row.last_login_at) : null,
    loginCount: Number(row.login_count || 0),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at || row.created_at)
  };
}

/**
 * Format a SQLite `invitations` row with usages and computed effective status.
 *
 * @param row Raw SQLite row.
 * @param usages Redemption records.
 * @param nowMs Current epoch ms.
 * @returns Formatted `InvitationRecord` or null.
 */
export function formatInvitationRow(
  row: Record<string, unknown> | undefined,
  usages: InvitationRecord['usages'] = [],
  nowMs = Date.now()
): InvitationRecord | null {
  if (!row) return null;
  const maxUses = Number(row.max_uses ?? 1);
  const usedCount = Number(row.used_count ?? 0);
  const isExpired = Boolean(row.expires_at && Date.parse(String(row.expires_at)) <= nowMs);
  const isExhausted = maxUses > 0 && usedCount >= maxUses;
  const status = row.status === 'revoked' ? 'revoked' : 'active';
  const effectiveStatus = status === 'revoked' ? 'revoked' : (isExpired ? 'expired' : (isExhausted ? 'exhausted' : 'active'));
  const createdByRole = row.created_by_role === 'user' ? 'user' : 'admin';
  const role = createdByRole === 'admin' && row.role === 'admin' ? 'admin' : 'user';
  return {
    id: String(row.id),
    code: String(row.code),
    createdBy: String(row.created_by),
    createdByName: String(row.created_by_name || row.created_by),
    createdByRole,
    role,
    autoApprove: Boolean(row.auto_approve),
    maxUses,
    usedCount,
    remainingUses: maxUses === 0 ? null : Math.max(0, maxUses - usedCount),
    boundEmail: row.bound_email ? String(row.bound_email) : null,
    note: String(row.note || ''),
    status,
    effectiveStatus,
    expiresAt: row.expires_at ? String(row.expires_at) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at || row.created_at),
    usages
  };
}

/**
 * Format a SQLite `access_codes` row with redemption history and active session count.
 *
 * @param row Raw SQLite row.
 * @param usages Redemption usages.
 * @param activeSessionsCount Active non-expired guest sessions count.
 * @param nowMs Current epoch ms.
 * @returns Formatted `AccessCodeRecord` or null.
 */
export function formatAccessCodeRow(
  row: Record<string, unknown> | undefined,
  usages: AccessCodeRecord['usages'] = [],
  activeSessionsCount = 0,
  nowMs = Date.now()
): AccessCodeRecord | null {
  if (!row) return null;
  const maxUses = Number(row.max_uses ?? 1);
  const usedCount = Number(row.used_count ?? 0);
  const isExpired = Boolean(row.expires_at && Date.parse(String(row.expires_at)) <= nowMs);
  const isExhausted = maxUses > 0 && usedCount >= maxUses;
  const status = row.status === 'revoked' ? 'revoked' : 'active';
  const effectiveStatus = status === 'revoked' ? 'revoked' : (isExpired ? 'expired' : (isExhausted ? 'exhausted' : 'active'));
  return {
    id: String(row.id),
    code: String(row.code),
    createdBy: String(row.created_by),
    createdByName: String(row.created_by_name || row.created_by),
    maxUses,
    usedCount,
    remainingUses: maxUses === 0 ? null : Math.max(0, maxUses - usedCount),
    sessionHours: Number(row.session_hours ?? 24),
    note: String(row.note || ''),
    status,
    effectiveStatus,
    expiresAt: row.expires_at ? String(row.expires_at) : null,
    lastUsedAt: row.last_used_at ? String(row.last_used_at) : null,
    activeSessionsCount: Number(activeSessionsCount || 0),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at || row.created_at),
    usages
  };
}

/**
 * Format a SQLite `strategy_profiles` row into a `StrategyProfileRecord`.
 *
 * @param row Raw SQLite row.
 * @returns Formatted `StrategyProfileRecord` or null.
 */
export function formatStrategyRow(row: Record<string, unknown> | undefined): StrategyProfileRecord | null {
  if (!row) return null;
  return {
    id: Number(row.id),
    ownerId: row.owner_id ? String(row.owner_id) : undefined,
    version: Number(row.version),
    name: String(row.name),
    isActive: Boolean(row.is_active),
    parentVersionId: row.parent_version_id === null || row.parent_version_id === undefined ? null : Number(row.parent_version_id),
    config: JSON.parse(String(row.config_json)),
    changeSummary: String(row.change_summary || ''),
    rationale: String(row.rationale || ''),
    evidenceChartIds: JSON.parse(String(row.evidence_chart_ids_json || '[]')),
    createdBy: String(row.created_by || 'system'),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at || row.created_at),
    syncSeq: Number(row.sync_seq || 0)
  };
}

/**
 * Format a SQLite `verifications` row into a `VerificationRecord`.
 *
 * @param row Raw SQLite row.
 * @returns Formatted `VerificationRecord` or null.
 */
export function formatVerificationRow(row: Record<string, unknown> | undefined): VerificationRecord | null {
  if (!row) return null;
  return {
    chartId: String(row.chart_id),
    ownerId: row.owner_id ? String(row.owner_id) : undefined,
    outcome: String(row.outcome || 'pending') as VerificationRecord['outcome'],
    accuracyScore: row.accuracy_score === null || row.accuracy_score === undefined ? null : Number(row.accuracy_score),
    timingMatch: String(row.timing_match || 'na') as VerificationRecord['timingMatch'],
    actualEvent: String(row.actual_event || ''),
    feedbackTags: JSON.parse(String(row.feedback_tags_json || '[]')),
    userNotes: String(row.user_notes || ''),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at || row.created_at),
    deletedAt: row.deleted_at ? String(row.deleted_at) : null,
    syncSeq: Number(row.sync_seq || 0)
  };
}

/**
 * Format a SQLite `ai_interpretations` row into an `AiInterpretationRecord`.
 *
 * @param row Raw SQLite row.
 * @returns Formatted `AiInterpretationRecord` or null.
 */
export function formatInterpretationRow(row: Record<string, unknown> | undefined): AiInterpretationRecord | null {
  if (!row) return null;
  return {
    id: Number(row.id),
    ownerId: row.owner_id ? String(row.owner_id) : undefined,
    clientUid: row.client_uid ? String(row.client_uid) : null,
    chartId: String(row.chart_id),
    role: String(row.role) as AiInterpretationRecord['role'],
    content: String(row.content),
    providerName: String(row.provider_name || ''),
    model: String(row.model || ''),
    strategyVersionId: row.strategy_version_id === null || row.strategy_version_id === undefined ? null : Number(row.strategy_version_id),
    ...(row.strategy_version !== null && row.strategy_version !== undefined
      ? { strategyVersion: Number(row.strategy_version) }
      : {}),
    promptSnapshot: row.prompt_snapshot ? String(row.prompt_snapshot) : null,
    usage: row.usage_json ? JSON.parse(String(row.usage_json)) : null,
    createdAt: String(row.created_at),
    syncSeq: Number(row.sync_seq || 0)
  };
}

/**
 * Recursively sanitize metric values by removing secret patterns and bounding string lengths.
 *
 * @param value Raw metric value.
 * @param depth Current nesting depth (bounded to prevent pathological payloads).
 * @returns Sanitized value safe for persistence and API responses.
 */
function sanitizeMetricsValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return sanitizeSecretText(value).slice(0, MAX_METRICS_STRING_LENGTH);
  if (depth >= 8) return null;
  if (Array.isArray(value)) return value.map((item) => sanitizeMetricsValue(item, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = sanitizeMetricsValue(item, depth + 1);
    }
    return out;
  }
  return value;
}

/**
 * Sanitize an optimization run metrics payload for persistence and API responses.
 *
 * @param metrics Raw metrics object.
 * @returns Sanitized metrics object.
 */
export function sanitizeMetricsPayload(metrics: Record<string, unknown> | null | undefined): Record<string, unknown> {
  return sanitizeMetricsValue(metrics || {}, 0) as Record<string, unknown>;
}

/**
 * Format a SQLite `optimization_runs` row into an `OptimizationRunRecord`.
 *
 * @param row Raw SQLite row.
 * @returns Formatted `OptimizationRunRecord` or null.
 */
export function formatOptimizationRow(row: Record<string, unknown> | undefined): OptimizationRunRecord | null {
  if (!row) return null;
  return {
    id: Number(row.id),
    ownerId: String(row.owner_id || DEFAULT_OWNER),
    triggerType: String(row.trigger_type || 'manual'),
    analyzerMode: (row.analyzer_mode === 'ai' || row.analyzer_mode === 'manual' ? row.analyzer_mode : 'statistical'),
    scopeType: row.scope_type === 'admin_cohort' ? 'admin_cohort' : 'self',
    targetScope: row.target_scope ? (String(row.target_scope) as OptimizationRunRecord['targetScope']) : null,
    selectedUserIds: row.selected_user_ids_json ? JSON.parse(String(row.selected_user_ids_json)) : [],
    selectedChartIds: row.selected_chart_ids_json ? JSON.parse(String(row.selected_chart_ids_json)) : [],
    sampleCount: Number(row.sample_count || 0),
    metrics: sanitizeMetricsPayload(JSON.parse(String(row.metrics_json || '{}')) as Record<string, unknown>),
    diagnosisMarkdown: String(row.diagnosis_markdown || ''),
    proposedConfig: JSON.parse(String(row.proposed_config_json || '{}')),
    diff: JSON.parse(String(row.diff_json || '[]')),
    rationale: String(row.rationale || ''),
    evidenceChartIds: JSON.parse(String(row.evidence_chart_ids_json || '[]')),
    appliedStrategyId: row.applied_strategy_id === null || row.applied_strategy_id === undefined ? null : Number(row.applied_strategy_id),
    status: String(row.status || 'proposed') as OptimizationRunRecord['status'],
    createdAt: String(row.created_at),
    resolvedAt: row.resolved_at ? String(row.resolved_at) : null,
    ...(row.operator_username !== undefined
      ? {
          operatorUsername: row.operator_username ? String(row.operator_username) : null,
          operatorDisplayName: row.operator_display_name
            ? String(row.operator_display_name)
            : (row.operator_username ? String(row.operator_username) : null)
        }
      : {})
  };
}

/**
 * 判断历史 `ai_configs` 行是否为已下线的本地模板解卦渠道（仅用于读取旧库时静默过滤）。
 *
 * @param row Raw SQLite `ai_configs` row.
 * @returns True when the row carries the retired legacy provider marker.
 */
export function isLegacyLocalRuleRow(row: Record<string, unknown> | null | undefined): boolean {
  return isLegacyLocalRuleProvider(row?.provider);
}

/**
 * Format a SQLite `ai_configs` row into an `AiConfigRecord` (always masked unless `includeSecret` is explicitly true).
 *
 * @param row Raw SQLite row.
 * @param includeSecret Whether to return decrypted plaintext API key (internal server use ONLY).
 * @param masterKey Vault master key.
 * @returns Formatted `AiConfigRecord` or null.
 */
export function formatAiConfigRow(
  row: Record<string, unknown> | undefined,
  includeSecret = false,
  masterKey?: string
): (AiConfigRecord & { apiKey: string }) | null {
  if (!row) return null;
  const storedKey = String(row.api_key || '');
  const encrypted = isEncryptedSecret(storedKey);
  let apiKeyValue = '';
  if (includeSecret) {
    apiKeyValue = decryptSecret(storedKey, masterKey);
  } else if (storedKey) {
    if (encrypted) {
      if (hasVaultKey(masterKey)) {
        try {
          apiKeyValue = maskApiKey(decryptSecret(storedKey, masterKey));
        } catch {
          apiKeyValue = 'enc****(vault)';
        }
      } else {
        apiKeyValue = 'enc****(vault)';
      }
    } else {
      apiKeyValue = maskApiKey(storedKey);
    }
  }
  const effort = String(row.reasoning_effort || 'auto');
  const distScope = String(row.distribution_scope || 'all_users');
  return {
    id: Number(row.id),
    name: String(row.name),
    provider: String(row.provider) as AiConfigRecord['provider'],
    baseUrl: String(row.base_url || ''),
    apiKey: apiKeyValue,
    hasApiKey: Boolean(storedKey),
    encryptedAtRest: encrypted,
    model: String(row.model || ''),
    contextWindow: Number(row.context_window || 1048576),
    reasoningEffort: (VALID_REASONING.has(effort) ? effort : 'auto') as AiConfigRecord['reasoningEffort'],
    isActive: Boolean(row.is_active),
    enabled: row.enabled === undefined ? true : Boolean(row.enabled),
    distributionScope: (VALID_SCOPES.has(distScope) ? distScope : 'all_users') as AiConfigRecord['distributionScope'],
    targetUserIds: row.target_user_ids_json ? JSON.parse(String(row.target_user_ids_json)) : [],
    description: String(row.description || ''),
    lastTestedAt: row.last_tested_at ? String(row.last_tested_at) : null,
    lastTestOk: row.last_test_ok === null || row.last_test_ok === undefined ? null : Boolean(row.last_test_ok),
    lastTestLatencyMs: row.last_test_latency_ms === null || row.last_test_latency_ms === undefined ? null : Number(row.last_test_latency_ms),
    lastTestError: String(row.last_test_error || ''),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at || row.created_at),
    deletedAt: row.deleted_at ? String(row.deleted_at) : null,
    syncSeq: Number(row.sync_seq || 0)
  };
}

/**
 * Format a SQLite `announcements` row with computed `effectiveStatus`.
 *
 * @param row Raw SQLite row.
 * @param nowMs Current epoch ms.
 * @returns Formatted `AnnouncementRecord` or null.
 */
export function formatAnnouncementRow(
  row: Record<string, unknown> | undefined,
  nowMs = Date.now()
): AnnouncementRecord | null {
  if (!row) return null;
  const enabled = Boolean(row.enabled);
  const startsMs = row.starts_at ? Date.parse(String(row.starts_at)) : null;
  const expiresMs = row.expires_at ? Date.parse(String(row.expires_at)) : null;
  const effectiveStatus = !enabled
    ? 'disabled'
    : (expiresMs && expiresMs <= nowMs
      ? 'expired'
      : (startsMs && startsMs > nowMs ? 'scheduled' : 'active'));
  const level = String(row.level || 'info');
  const audience = String(row.audience || 'all');
  return {
    id: String(row.id),
    title: String(row.title || ''),
    content: String(row.content || ''),
    level: (VALID_ANN_LEVELS.has(level) ? level : 'info') as AnnouncementRecord['level'],
    audience: (VALID_ANN_AUDIENCES.has(audience) ? audience : 'all') as AnnouncementRecord['audience'],
    dismissible: Boolean(row.dismissible),
    pinned: Boolean(row.pinned),
    enabled,
    effectiveStatus,
    startsAt: row.starts_at ? String(row.starts_at) : null,
    expiresAt: row.expires_at ? String(row.expires_at) : null,
    createdBy: row.created_by ? String(row.created_by) : null,
    createdByName: String(row.created_by_name || ''),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at || row.created_at)
  };
}

/**
 * Format a SQLite `audit_logs` row into an `AuditLogRecord`.
 *
 * @param row Raw SQLite row.
 * @returns Formatted `AuditLogRecord` or null.
 */
export function formatAuditLogRow(row: Record<string, unknown> | undefined): AuditLogRecord | null {
  if (!row) return null;
  return {
    id: Number(row.id),
    actorId: row.actor_id ? String(row.actor_id) : null,
    actorUsername: row.actor_username ? String(row.actor_username) : null,
    action: String(row.action),
    targetType: row.target_type ? String(row.target_type) : null,
    targetId: row.target_id ? String(row.target_id) : null,
    ip: row.ip ? String(row.ip) : null,
    requestId: row.request_id ? String(row.request_id) : null,
    status: row.status === 'failed' ? 'failed' : 'ok',
    detail: row.detail_json ? JSON.parse(String(row.detail_json)) : null,
    createdAt: String(row.created_at)
  };
}

export interface AggregatedVerifiedCase {
  chartId: string;
  ownerId?: string;
  ownerUsername?: string;
  ownerDisplayName?: string;
  createdAt: string;
  updatedAt: string;
  mode: DivinationMode;
  method: string;
  question: string;
  categoryId: string;
  categoryName: string;
  benName: string;
  bianName: string;
  ruleSummary: string;
  strategyVersionId: number | null;
  outcome: string;
  accuracyScore: number | null;
  timingMatch: string;
  actualEvent: string;
  feedbackTags: string[];
  userNotes: string;
  diagnosisSummary?: string;
  lastAiReadingExcerpt?: string;
}

/**
 * Aggregate reading + verification rows into `VerificationAnalytics` plus enriched recent verified cases.
 *
 * @param rows Joined SQLite rows from readings + verifications + strategy_profiles.
 * @param options Owner inclusion and recent-case limit.
 * @returns VerificationAnalytics augmented with `recentVerifiedCases` and `distinctUserIds`.
 */
export function aggregateVerificationRows(
  rows: Array<Record<string, unknown>>,
  options: { includeOwner?: boolean; caseLimit?: number } = {}
): VerificationAnalytics & {
  recentVerifiedCases: AggregatedVerifiedCase[];
  distinctUserIds: string[];
} {
  const { includeOwner = false, caseLimit = 30 } = options;
  interface Bucket {
    total: number;
    verified: number;
    accurate: number;
    partial: number;
    inaccurate: number;
    scoreSum: number;
    scoreCount: number;
  }
  const makeBucket = (): Bucket => ({ total: 0, verified: 0, accurate: 0, partial: 0, inaccurate: 0, scoreSum: 0, scoreCount: 0 });
  const finalizeBucket = (b: Bucket) => ({
    total: b.total,
    verified: b.verified,
    accurate: b.accurate,
    partial: b.partial,
    inaccurate: b.inaccurate,
    accuracyRate: b.verified > 0 ? Math.round(((b.accurate + b.partial * 0.5) / b.verified) * 10000) / 10000 : 0,
    averageScore: b.scoreCount > 0 ? Math.round((b.scoreSum / b.scoreCount) * 100) / 100 : null
  });

  const overall = makeBucket();
  const outcomeDistribution = { accurate: 0, partial: 0, inaccurate: 0, pending: 0 };
  const timingDistribution = { early: 0, exact: 0, late: 0, missed: 0, na: 0 };
  const modeMap = new Map<DivinationMode, Bucket>([
    ['liuyao', makeBucket()],
    ['meihua', makeBucket()],
    ['zhouyi', makeBucket()]
  ]);
  const categoryMap = new Map<string, { categoryId: string; categoryName: string; bucket: Bucket; modeBuckets: Map<DivinationMode, Bucket> }>();
  const strategyMap = new Map<number, { strategyVersionId: number | null; version: number | null; name: string; bucket: Bucket }>();
  const tagCountMap: Record<string, number> = {};
  const recentVerifiedCases: AggregatedVerifiedCase[] = [];
  const distinctUsers = new Set<string>();

  for (const row of rows) {
    overall.total += 1;
    if (row.owner_id) distinctUsers.add(String(row.owner_id));
    const outcome = String(row.outcome || 'pending') as keyof typeof outcomeDistribution;
    const isVerified = outcome === 'accurate' || outcome === 'partial' || outcome === 'inaccurate';
    const score = row.accuracy_score === null || row.accuracy_score === undefined ? null : Number(row.accuracy_score);
    const timing = String(row.timing_match || 'na') as keyof typeof timingDistribution;
    const tags: string[] = row.feedback_tags_json ? JSON.parse(String(row.feedback_tags_json)) : [];
    const mode = String(row.mode || 'liuyao') as DivinationMode;

    outcomeDistribution[outcome] = (outcomeDistribution[outcome] || 0) + 1;

    const recordBucket = (b: Bucket) => {
      b.total += 1;
      if (isVerified) {
        b.verified += 1;
        b[outcome] += 1;
      }
      if (score !== null) {
        b.scoreSum += score;
        b.scoreCount += 1;
      }
    };

    if (isVerified) {
      overall.verified += 1;
      overall[outcome] += 1;
    }
    if (score !== null) {
      overall.scoreSum += score;
      overall.scoreCount += 1;
    }

    if (!modeMap.has(mode)) modeMap.set(mode, makeBucket());
    recordBucket(modeMap.get(mode)!);

    const catId = String(row.category_id || 'general');
    const catName = String(row.category_name || '综合占问');
    if (!categoryMap.has(catId)) {
      categoryMap.set(catId, { categoryId: catId, categoryName: catName, bucket: makeBucket(), modeBuckets: new Map() });
    }
    const catEntry = categoryMap.get(catId)!;
    recordBucket(catEntry.bucket);
    if (!catEntry.modeBuckets.has(mode)) catEntry.modeBuckets.set(mode, makeBucket());
    recordBucket(catEntry.modeBuckets.get(mode)!);

    const sid = row.strategy_version_id === null || row.strategy_version_id === undefined ? 0 : Number(row.strategy_version_id);
    if (!strategyMap.has(sid)) {
      strategyMap.set(sid, {
        strategyVersionId: sid || null,
        version: row.strategy_version === null || row.strategy_version === undefined ? null : Number(row.strategy_version),
        name: String(row.strategy_name || '未标记策略版本'),
        bucket: makeBucket()
      });
    }
    recordBucket(strategyMap.get(sid)!.bucket);

    if (row.outcome) {
      timingDistribution[timing] = (timingDistribution[timing] || 0) + 1;
      for (const tag of tags) tagCountMap[tag] = (tagCountMap[tag] || 0) + 1;
      const hasSubstantive = isVerified || tags.length > 0 || Boolean(row.user_notes) || Boolean(row.actual_event);
      if (hasSubstantive && recentVerifiedCases.length < caseLimit) {
        const item: AggregatedVerifiedCase = {
          chartId: String(row.chart_id),
          createdAt: String(row.created_at),
          updatedAt: String(row.updated_at || row.created_at),
          mode,
          method: String(row.method || ''),
          question: String(row.question || ''),
          categoryId: catId,
          categoryName: catName,
          benName: String(row.ben_name || ''),
          bianName: String(row.bian_name || ''),
          ruleSummary: String(row.rule_summary || ''),
          strategyVersionId: sid || null,
          outcome,
          accuracyScore: score,
          timingMatch: timing,
          actualEvent: String(row.actual_event || ''),
          feedbackTags: tags,
          userNotes: String(row.user_notes || '')
        };
        if (includeOwner) {
          item.ownerId = String(row.owner_id || DEFAULT_OWNER);
          item.ownerUsername = String(row.owner_username || item.ownerId);
          item.ownerDisplayName = String(row.owner_display_name || item.ownerUsername);
        }
        recentVerifiedCases.push(item);
      }
    }
  }

  const feedbackTagCounts = Object.entries(tagCountMap)
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count);

  const byMode = [...modeMap.entries()].map(([mode, b]) => ({ mode, ...finalizeBucket(b) }));
  const byCategory = [...categoryMap.values()]
    .map((c) => {
      const perMode: Partial<Record<DivinationMode, ReturnType<typeof finalizeBucket>>> = {};
      for (const [m, mb] of c.modeBuckets.entries()) perMode[m] = finalizeBucket(mb);
      return {
        categoryId: c.categoryId as VerificationAnalytics['byCategory'][number]['categoryId'],
        categoryName: c.categoryName,
        ...finalizeBucket(c.bucket),
        byMode: perMode as Record<DivinationMode, ReturnType<typeof finalizeBucket>>
      };
    })
    .sort((a, b) => b.total - a.total);

  const byStrategyVersion = [...strategyMap.values()]
    .map((s) => ({
      strategyVersionId: s.strategyVersionId,
      version: s.version,
      name: s.name,
      ...finalizeBucket(s.bucket)
    }))
    .sort((a, b) => (a.version ?? 0) - (b.version ?? 0));

  const overallStats = finalizeBucket(overall);
  const hasImprovementSignal = outcomeDistribution.inaccurate + outcomeDistribution.partial > 0
    || timingDistribution.early + timingDistribution.late > 0
    || feedbackTagCounts.some((t) => !POSITIVE_ONLY_TAGS.has(t.tag));

  return {
    totalReadings: overall.total,
    verifiedCount: overall.verified,
    pendingCount: overall.total - overall.verified,
    accuracyRate: overallStats.accuracyRate,
    strictAccuracyRate: overall.verified > 0 ? Math.round((overall.accurate / overall.verified) * 10000) / 10000 : 0,
    averageScore: overallStats.averageScore,
    outcomeDistribution,
    timingDistribution,
    byMode,
    byCategory,
    byStrategyVersion,
    feedbackTagCounts,
    suggestOptimize: recentVerifiedCases.length >= 2 && hasImprovementSignal,
    recentVerifiedCases,
    distinctUserIds: [...distinctUsers]
  };
}

/**
 * Enrich verified case summaries with compact chart diagnosis and latest AI excerpt for optimizer grounding.
 * All lookups are strictly scoped by `(owner_id, chart_id)` to prevent cross-tenant leaks.
 *
 * @param sqlite Open SQLite connection.
 * @param cases Mutable case summaries array.
 * @param scopeOwnerId Owner scope used when case items omit their own `ownerId` (personal analytics).
 * @returns Enriched cases array.
 */
export function enrichVerifiedCasesWithSnapshots(
  sqlite: DatabaseSync,
  cases: AggregatedVerifiedCase[],
  scopeOwnerId?: string
): AggregatedVerifiedCase[] {
  if (cases.length === 0) return cases;
  const chartIds = [...new Set(cases.map((c) => c.chartId).filter(Boolean))];
  const ownerIds = [...new Set(cases.map((c) => c.ownerId || scopeOwnerId).filter((value): value is string => Boolean(value)))];
  if (chartIds.length === 0 || ownerIds.length === 0) return cases;
  const chartPlaceholders = chartIds.map(() => '?').join(',');
  const ownerPlaceholders = ownerIds.map(() => '?').join(',');

  const chartRows = sqlite
    .prepare(
      `SELECT owner_id, chart_id, chart_json FROM readings WHERE deleted_at IS NULL AND owner_id IN (${ownerPlaceholders}) AND chart_id IN (${chartPlaceholders})`
    )
    .all(...ownerIds, ...chartIds) as Array<{ owner_id: string; chart_id: string; chart_json: string }>;

  const diagMap = new Map<string, string>();
  for (const r of chartRows) {
    try {
      const parsed = JSON.parse(r.chart_json) as Record<string, Record<string, unknown>>;
      const mode = String(parsed.mode || '');
      const diag = parsed[mode]?.diagnosis as { trend?: string; summary?: string; evidenceChain?: Array<{ title?: string }> } | undefined;
      if (diag) {
        const ev = (diag.evidenceChain || []).slice(0, 2).map((e) => e.title).filter(Boolean).join('；');
        const summary = `${diag.trend ? `[${diag.trend}] ` : ''}${diag.summary || ''}${ev ? `（要点：${ev}）` : ''}`.slice(0, 220);
        if (summary) diagMap.set(`${r.owner_id}:${r.chart_id}`, summary);
      }
    } catch {
      // Ignore malformed legacy chart_json.
    }
  }

  const aiRows = sqlite
    .prepare(`
      SELECT owner_id, chart_id, content FROM (
        SELECT owner_id, chart_id, content,
               ROW_NUMBER() OVER (PARTITION BY owner_id, chart_id ORDER BY created_at DESC, id DESC) AS rn
        FROM ai_interpretations
        WHERE role = 'assistant' AND owner_id IN (${ownerPlaceholders}) AND chart_id IN (${chartPlaceholders})
      ) WHERE rn = 1
    `)
    .all(...ownerIds, ...chartIds) as Array<{ owner_id: string; chart_id: string; content: string }>;

  const aiMap = new Map<string, string>();
  for (const r of aiRows) {
    const clean = String(r.content || '').replace(/\s+/g, ' ').trim().slice(0, 240);
    if (!clean) continue;
    aiMap.set(`${r.owner_id}:${r.chart_id}`, clean);
  }

  for (const item of cases) {
    const owner = item.ownerId || scopeOwnerId;
    const key = owner ? `${owner}:${item.chartId}` : '';
    item.diagnosisSummary = key ? (diagMap.get(key) || '') : '';
    item.lastAiReadingExcerpt = key ? (aiMap.get(key) || '') : '';
  }
  return cases;
}
