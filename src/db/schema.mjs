import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decryptSecret, hasVaultKey, isEncryptedSecret } from '../server/crypto-vault.mjs';

export const DEFAULT_OWNER = 'local';

/** 当前数据库 schema 版本；修改表结构时递增并补对应迁移。 */
export const SCHEMA_VERSION = 5;
export const GLOBAL_STRATEGY_OWNER = '__global_default__';
export const GLOBAL_AI_OWNER = '__global_ai__';
export const VALID_ROLES = new Set(['user', 'admin']);
export const VALID_USER_STATUSES = new Set(['active', 'pending', 'rejected', 'disabled']);
export const VALID_REGISTRATION_MODES = new Set(['open', 'approval', 'invite_only', 'invite_or_approval', 'closed']);
export const VALID_INVITE_STATUSES = new Set(['active', 'revoked']);
export const VALID_ACCESS_CODE_STATUSES = new Set(['active', 'revoked']);
export const VALID_BATCH_USER_ACTIONS = new Set(['approve', 'reject', 'enable', 'disable', 'set_role', 'revoke_sessions']);
export const VALID_SCOPE_TYPES = new Set(['self', 'admin_cohort']);
export const VALID_TARGET_SCOPES = new Set(['global_default', 'selected_users', 'all_users']);
export const VALID_OPTIMIZATION_STATUSES = new Set(['proposed', 'applied', 'rolled_back', 'rejected']);
export const VALID_ANALYZER_MODES = new Set(['ai', 'statistical', 'manual']);
export const VALID_AI_DISTRIBUTION_SCOPES = new Set(['all_users', 'selected_users', 'admins_only']);
export const VALID_ANNOUNCEMENT_LEVELS = new Set(['info', 'success', 'warning', 'danger']);
export const VALID_ANNOUNCEMENT_AUDIENCES = new Set(['all', 'authenticated', 'users']);
export const INVITE_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export const USER_WITH_REFS_SELECT = `
  SELECT u.*,
    COALESCE(inv.display_name, inv.username) AS inviter_name,
    COALESCE(rev.display_name, rev.username) AS reviewer_name
  FROM users u
  LEFT JOIN users inv ON inv.id = u.invited_by
  LEFT JOIN users rev ON rev.id = u.reviewed_by
`;

export const LEGACY_STATUS_MAP = {
  '待验': 'pending',
  '已验·吻合': 'accurate',
  '已验·部分吻合': 'partial',
  '已验·未验': 'inaccurate',
  pending: 'pending',
  accurate: 'accurate',
  partial: 'partial',
  inaccurate: 'inaccurate'
};

export const VALID_OUTCOMES = new Set(['pending', 'accurate', 'partial', 'inaccurate']);
export const VALID_TIMING = new Set(['early', 'exact', 'late', 'missed', 'na']);
export const POSITIVE_ONLY_TAGS = new Set([
  '用神准确',
  '应期准确',
  '细节精准',
  '体用准确',
  '外应吻合',
  '类象精准',
  '象辞切事',
  '时位精准'
]);
export const VALID_REASONING_EFFORTS = new Set(['auto', 'off', 'low', 'medium', 'high', 'max']);

/**
 * 解析默认 SQLite 数据库文件路径（支持环境变量 YIJING_DB_PATH 覆盖及 :memory: 内存库）。
 *
 * @returns {string} 数据库文件路径或 ':memory:'
 */
export function getDefaultDbPath() {
  const envPath = process.env.YIJING_DB_PATH?.trim();
  if (envPath) return envPath;
  return resolve(fileURLToPath(new URL('../../data/yijing.db', import.meta.url)));
}

/**
 * 将明文 API Key 脱敏为掩码字符串（如 sk-****abcd），防止前端或日志泄露凭据。
 *
 * @param {string} key 原始 API Key
 * @returns {string} 脱敏后的掩码文本
 */
export function maskApiKey(key) {
  const raw = String(key || '').trim();
  if (!raw) return '';
  if (raw.length <= 8) return '*'.repeat(Math.max(4, raw.length));
  return `${raw.slice(0, 3)}****${raw.slice(-4)}`;
}

/**
 * 对错误消息与日志文本中的密钥片段（key=...、Bearer ...、sk-...、x-api-key 等）执行脱敏清洗。
 *
 * @param {string} text 原始文本
 * @returns {string} 脱敏后的文本
 */
export function sanitizeSecretText(text) {
  return String(text || '')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, 'Bearer ***')
    .replace(/([?&](?:api_?key|key|token)=)[^&\s"'<>]+/gi, '$1***')
    .replace(/(x-api-key\s*[:=]\s*)[^\s"',;]+/gi, '$1***')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, 'sk-***')
    .replace(/\bAIza[A-Za-z0-9_-]{12,}\b/g, 'AIza***');
}

/**
 * 计算指定时间戳对应北京时间（UTC+8）当日 00:00:00 的 UTC ISO 字符串，用于每日托管配额边界查询。
 *
 * @param {number} [nowMs=Date.now()] 当前毫秒时间戳
 * @returns {string} 北京时间当日零点对应的 ISO 时间字符串
 */
export function getBeijingDayStartIso(nowMs = Date.now()) {
  const offsetMs = 8 * 3600 * 1000;
  const dayStartMs = Math.floor((nowMs + offsetMs) / 86400000) * 86400000 - offsetMs;
  return new Date(dayStartMs).toISOString();
}

/**
 * 读取全站默认统一 AI 托管分发策略。
 *
 * @returns {{ enabled: boolean, allowUserCustomAi: boolean, dailyLimitPerUser: number }} 默认 AI 托管策略
 */
export function getDefaultAiPolicy() {
  return {
    enabled: true,
    allowUserCustomAi: true,
    dailyLimitPerUser: 0
  };
}

/**
 * 校验并归一化全站统一 AI 托管分发策略。
 *
 * @param {object} raw 待合并的策略补丁或持久化数据
 * @param {object} [base] 基线策略对象
 * @returns {{ enabled: boolean, allowUserCustomAi: boolean, dailyLimitPerUser: number }} 归一化后的策略对象
 */
export function normalizeAiPolicy(raw = {}, base = getDefaultAiPolicy()) {
  let dailyLimitPerUser = Number(base.dailyLimitPerUser || 0);
  if (raw.dailyLimitPerUser !== undefined && raw.dailyLimitPerUser !== null && raw.dailyLimitPerUser !== '') {
    const num = Number(raw.dailyLimitPerUser);
    if (!Number.isInteger(num) || num < 0 || num > 10000) {
      throw new Error('单用户每日托管次数上限须为 0~10000 之间的整数');
    }
    dailyLimitPerUser = num;
  }
  return {
    enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : Boolean(base.enabled),
    allowUserCustomAi: raw.allowUserCustomAi !== undefined ? Boolean(raw.allowUserCustomAi) : Boolean(base.allowUserCustomAi),
    dailyLimitPerUser
  };
}

/**
 * 将数据库 announcements 表行映射为对外标准系统公告对象，并实时计算有效状态。
 *
 * @param {object|undefined} row SQLite 查询行
 * @param {number} [nowMs=Date.now()] 当前毫秒时间戳
 * @returns {object|null} 格式化公告对象
 */
export function formatAnnouncementRow(row, nowMs = Date.now()) {
  if (!row) return null;
  const enabled = Boolean(row.enabled);
  const startsMs = row.starts_at ? Date.parse(row.starts_at) : null;
  const expiresMs = row.expires_at ? Date.parse(row.expires_at) : null;
  const effectiveStatus = !enabled
    ? 'disabled'
    : (expiresMs && expiresMs <= nowMs
      ? 'expired'
      : (startsMs && startsMs > nowMs ? 'scheduled' : 'active'));
  return {
    id: row.id,
    title: row.title || '',
    content: row.content || '',
    level: VALID_ANNOUNCEMENT_LEVELS.has(row.level) ? row.level : 'info',
    audience: VALID_ANNOUNCEMENT_AUDIENCES.has(row.audience) ? row.audience : 'all',
    dismissible: Boolean(row.dismissible),
    pinned: Boolean(row.pinned),
    enabled,
    effectiveStatus,
    startsAt: row.starts_at ?? null,
    expiresAt: row.expires_at ?? null,
    createdBy: row.created_by ?? null,
    createdByName: row.created_by_name || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

/**
 * 比较两个 ISO 时间字符串的新旧顺序（返回值 > 0 表示 a 晚于 b）。
 *
 * @param {string|null|undefined} a 时间 A
 * @param {string|null|undefined} b 时间 B
 * @returns {number} 差值（正数表示 a 更新，负数表示 b 更新，0 表示相同）
 */
export function compareIsoTime(a, b) {
  const ta = a ? Date.parse(a) : 0;
  const tb = b ? Date.parse(b) : 0;
  if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) {
    return ta - tb;
  }
  const sa = String(a || '');
  const sb = String(b || '');
  return sa === sb ? 0 : (sa > sb ? 1 : -1);
}

/**
 * 转义 SQLite LIKE 模式中的通配符（\、%、_），防止包含下划线或百分号的关键词误匹配无关记录。
 *
 * @param {string} text 原始检索关键词
 * @returns {string} 可安全拼接于 `%...%` 且搭配 `ESCAPE '\'` 使用的转义文本
 */
export function escapeSqlLike(text) {
  return String(text || '').replace(/[\\%_]/g, '\\$&');
}

/**
 * 规范化传入的 ID 列表（支持数组或逗号分隔字符串，自动去空白与去重）。
 *
 * @param {string[]|string|undefined} val 原始 ID 列表
 * @returns {string[]} 清洗后的唯一 ID 数组
 */
export function normalizeIdList(val) {
  const raw = Array.isArray(val) ? val : (typeof val === 'string' ? val.split(',') : []);
  return [...new Set(raw.map((item) => String(item || '').trim()).filter(Boolean))];
}

/**
 * 读取全站默认注册、邀请与网站访问控制策略配置（支持环境变量覆盖初始模式）。
 *
 * @returns {{ registrationMode: string, allowUserInvite: boolean, userInviteQuota: number, userInviteAutoApprove: boolean, requireEmailOnRegister: boolean, requireReasonOnApproval: boolean, requireLoginToAccess: boolean, allowAccessCode: boolean, accessCodeSessionHours: number }} 默认策略对象
 */
export function getDefaultAuthPolicy() {
  const envMode = String(process.env.YIJING_REGISTRATION_MODE || '').trim().toLowerCase();
  const envRequireLogin = String(process.env.YIJING_REQUIRE_LOGIN_TO_ACCESS || '').trim() === '1';
  const envAllowAccessCode = String(process.env.YIJING_ALLOW_ACCESS_CODE || '').trim() === '1';
  return {
    registrationMode: VALID_REGISTRATION_MODES.has(envMode) ? envMode : 'open',
    allowUserInvite: true,
    userInviteQuota: 5,
    userInviteAutoApprove: true,
    requireEmailOnRegister: false,
    requireReasonOnApproval: false,
    requireLoginToAccess: envRequireLogin,
    allowAccessCode: envAllowAccessCode,
    accessCodeSessionHours: 24
  };
}

/**
 * 校验并归一化全站注册、邀请与网站访问控制策略对象。
 *
 * @param {object} raw 待合并的策略补丁或持久化数据
 * @param {object} [base] 基线策略对象
 * @returns {{ registrationMode: string, allowUserInvite: boolean, userInviteQuota: number, userInviteAutoApprove: boolean, requireEmailOnRegister: boolean, requireReasonOnApproval: boolean, requireLoginToAccess: boolean, allowAccessCode: boolean, accessCodeSessionHours: number }} 归一化后的策略对象
 */
export function normalizeAuthPolicy(raw = {}, base = getDefaultAuthPolicy()) {
  const modeCandidate = raw.registrationMode !== undefined ? String(raw.registrationMode).trim().toLowerCase() : base.registrationMode;
  if (!VALID_REGISTRATION_MODES.has(modeCandidate)) {
    throw new Error(`无效的注册模式 registrationMode: ${raw.registrationMode}`);
  }
  let quota = base.userInviteQuota;
  if (raw.userInviteQuota !== undefined && raw.userInviteQuota !== null && raw.userInviteQuota !== '') {
    const num = Number(raw.userInviteQuota);
    if (!Number.isInteger(num) || num < 0 || num > 1000) {
      throw new Error('普通用户邀请配额须为 0~1000 之间的整数');
    }
    quota = num;
  }
  let accessSessionHours = Number(base.accessCodeSessionHours || 24);
  if (raw.accessCodeSessionHours !== undefined && raw.accessCodeSessionHours !== null && raw.accessCodeSessionHours !== '') {
    const hrs = Number(raw.accessCodeSessionHours);
    if (!Number.isInteger(hrs) || hrs < 1 || hrs > 720) {
      throw new Error('访问码单次通行有效期须为 1~720 之间的整数小时');
    }
    accessSessionHours = hrs;
  }
  return {
    registrationMode: modeCandidate,
    allowUserInvite: raw.allowUserInvite !== undefined ? Boolean(raw.allowUserInvite) : Boolean(base.allowUserInvite),
    userInviteQuota: quota,
    userInviteAutoApprove: raw.userInviteAutoApprove !== undefined ? Boolean(raw.userInviteAutoApprove) : Boolean(base.userInviteAutoApprove),
    requireEmailOnRegister: raw.requireEmailOnRegister !== undefined ? Boolean(raw.requireEmailOnRegister) : Boolean(base.requireEmailOnRegister),
    requireReasonOnApproval: raw.requireReasonOnApproval !== undefined ? Boolean(raw.requireReasonOnApproval) : Boolean(base.requireReasonOnApproval),
    requireLoginToAccess: raw.requireLoginToAccess !== undefined ? Boolean(raw.requireLoginToAccess) : Boolean(base.requireLoginToAccess),
    allowAccessCode: raw.allowAccessCode !== undefined ? Boolean(raw.allowAccessCode) : Boolean(base.allowAccessCode),
    accessCodeSessionHours: accessSessionHours
  };
}

/**
 * 生成易读且高熵的大写邀请码（自动避开易混淆字符 0/O/1/I）。
 *
 * @param {string} [prefix='YJ'] 邀请码前缀
 * @returns {string} 形如 YJ-A3B7K9M2 的邀请码
 */
export function generateInviteCode(prefix = 'YJ') {
  const cleanPrefix = String(prefix || 'YJ').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12) || 'YJ';
  const bytes = randomBytes(8);
  let suffix = '';
  for (let i = 0; i < 8; i++) {
    suffix += INVITE_CODE_ALPHABET[bytes[i] % INVITE_CODE_ALPHABET.length];
  }
  return `${cleanPrefix}-${suffix}`;
}

/**
 * 将数据库 users 表行映射为对外标准账号对象（默认隐藏密码哈希）。
 *
 * @param {object|undefined} row SQLite 查询行
 * @param {boolean} [includePasswordHash=false] 是否附带密码哈希（仅登录与改密校验使用）
 * @returns {object|null} 用户账号对象
 */
export function formatUserRow(row, includePasswordHash = false) {
  if (!row) return null;
  const user = {
    id: row.id,
    username: row.username,
    email: row.email ?? null,
    displayName: row.display_name,
    role: VALID_ROLES.has(row.role) ? row.role : 'user',
    status: VALID_USER_STATUSES.has(row.status) ? row.status : 'active',
    bio: row.bio || '',
    avatarUrl: row.avatar_url || null,
    invitedBy: row.invited_by ?? null,
    inviterName: row.inviter_name || null,
    inviteCode: row.invite_code ?? null,
    registerNote: row.register_note || '',
    reviewedBy: row.reviewed_by ?? null,
    reviewerName: row.reviewer_name || null,
    reviewedAt: row.reviewed_at ?? null,
    reviewNote: row.review_note || '',
    lastLoginAt: row.last_login_at ?? null,
    loginCount: Number(row.login_count || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
  if (includePasswordHash) {
    user.passwordHash = row.password_hash;
  }
  return user;
}

/**
 * 将数据库 invitations 表行及核销明细映射为对外标准邀请码对象，并实时计算有效状态与剩余次数。
 *
 * @param {object|undefined} row SQLite 查询行
 * @param {Array<object>} [usages=[]] 该邀请码关联的核销记录列表
 * @param {number} [nowMs=Date.now()] 当前毫秒时间戳
 * @returns {object|null} 格式化邀请码对象
 */
export function formatInvitationRow(row, usages = [], nowMs = Date.now()) {
  if (!row) return null;
  const maxUses = Number(row.max_uses ?? 1);
  const usedCount = Number(row.used_count ?? 0);
  const isExpired = Boolean(row.expires_at && Date.parse(row.expires_at) <= nowMs);
  const isExhausted = maxUses > 0 && usedCount >= maxUses;
  const effectiveStatus = row.status === 'revoked'
    ? 'revoked'
    : (isExpired ? 'expired' : (isExhausted ? 'exhausted' : 'active'));
  const createdByRole = VALID_ROLES.has(row.created_by_role) ? row.created_by_role : 'admin';
  const assignedRole = createdByRole === 'admin' && VALID_ROLES.has(row.role) ? row.role : 'user';
  return {
    id: row.id,
    code: row.code,
    createdBy: row.created_by,
    createdByName: row.created_by_name || (row.created_by === 'cli' ? 'CLI 管理员' : row.created_by),
    createdByRole,
    role: assignedRole,
    autoApprove: Boolean(row.auto_approve),
    maxUses,
    usedCount,
    remainingUses: maxUses === 0 ? null : Math.max(0, maxUses - usedCount),
    boundEmail: row.bound_email ?? null,
    note: row.note || '',
    status: VALID_INVITE_STATUSES.has(row.status) ? row.status : 'active',
    effectiveStatus,
    expiresAt: row.expires_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    usages
  };
}

/**
 * 将数据库 access_codes 表行及最近访问明细映射为对外标准访问码对象，并实时计算有效状态与剩余次数。
 *
 * @param {object|undefined} row SQLite 查询行
 * @param {Array<object>} [usages=[]] 该访问码关联的核销明细列表
 * @param {number} [activeSessionsCount=0] 当前未过期的访问通行会话数
 * @param {number} [nowMs=Date.now()] 当前毫秒时间戳
 * @returns {object|null} 格式化访问码对象
 */
export function formatAccessCodeRow(row, usages = [], activeSessionsCount = 0, nowMs = Date.now()) {
  if (!row) return null;
  const maxUses = Number(row.max_uses ?? 1);
  const usedCount = Number(row.used_count ?? 0);
  const isExpired = Boolean(row.expires_at && Date.parse(row.expires_at) <= nowMs);
  const isExhausted = maxUses > 0 && usedCount >= maxUses;
  const effectiveStatus = row.status === 'revoked'
    ? 'revoked'
    : (isExpired ? 'expired' : (isExhausted ? 'exhausted' : 'active'));
  return {
    id: row.id,
    code: row.code,
    createdBy: row.created_by,
    createdByName: row.created_by_name || (row.created_by === 'cli' ? 'CLI 管理员' : row.created_by),
    maxUses,
    usedCount,
    remainingUses: maxUses === 0 ? null : Math.max(0, maxUses - usedCount),
    sessionHours: Number(row.session_hours ?? 24),
    note: row.note || '',
    status: VALID_ACCESS_CODE_STATUSES.has(row.status) ? row.status : 'active',
    effectiveStatus,
    expiresAt: row.expires_at ?? null,
    lastUsedAt: row.last_used_at ?? null,
    activeSessionsCount: Number(activeSessionsCount || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    usages
  };
}

/**
 * 将数据库 strategy_profiles 表行映射为对外标准策略对象。
 *
 * @param {object|undefined} row SQLite 查询行
 * @returns {object|null} 策略配置版本对象
 */
export function formatStrategyRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    version: Number(row.version),
    name: row.name,
    isActive: Boolean(row.is_active),
    parentVersionId: row.parent_version_id === null ? null : Number(row.parent_version_id),
    config: JSON.parse(row.config_json),
    changeSummary: row.change_summary,
    rationale: row.rationale,
    evidenceChartIds: JSON.parse(row.evidence_chart_ids_json || '[]'),
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at || row.created_at
  };
}

/**
 * 将数据库 verifications 表行映射为对外标准验卦对象。
 *
 * @param {object|undefined} row SQLite 查询行
 * @returns {object|null} 验卦反馈对象
 */
export function formatVerificationRow(row) {
  if (!row) return null;
  return {
    chartId: row.chart_id,
    outcome: row.outcome,
    accuracyScore: row.accuracy_score === null || row.accuracy_score === undefined ? null : Number(row.accuracy_score),
    timingMatch: row.timing_match,
    actualEvent: row.actual_event,
    feedbackTags: JSON.parse(row.feedback_tags_json || '[]'),
    userNotes: row.user_notes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at ?? null
  };
}

/**
 * 将数据库 ai_interpretations 表行映射为对外标准解卦对话对象。
 *
 * @param {object|undefined} row SQLite 查询行
 * @returns {object|null} AI 解卦记录对象
 */
export function formatInterpretationRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    clientUid: row.client_uid ?? null,
    chartId: row.chart_id,
    role: row.role,
    content: row.content,
    providerName: row.provider_name,
    model: row.model,
    strategyVersionId: row.strategy_version_id === null ? null : Number(row.strategy_version_id),
    promptSnapshot: row.prompt_snapshot ?? null,
    usage: row.usage_json ? JSON.parse(row.usage_json) : null,
    createdAt: row.created_at
  };
}

/**
 * 将数据库 optimization_runs 表行映射为对外标准优化记录对象。
 *
 * @param {object|undefined} row SQLite 查询行
 * @returns {object|null} 优化运行记录对象
 */
export function formatOptimizationRow(row) {
  if (!row) return null;
  const formatted = {
    id: Number(row.id),
    ownerId: row.owner_id ?? DEFAULT_OWNER,
    triggerType: row.trigger_type,
    analyzerMode: row.analyzer_mode,
    scopeType: VALID_SCOPE_TYPES.has(row.scope_type) ? row.scope_type : 'self',
    targetScope: row.target_scope ?? null,
    selectedUserIds: row.selected_user_ids_json ? JSON.parse(row.selected_user_ids_json) : [],
    selectedChartIds: row.selected_chart_ids_json ? JSON.parse(row.selected_chart_ids_json) : [],
    sampleCount: Number(row.sample_count),
    metrics: JSON.parse(row.metrics_json || '{}'),
    diagnosisMarkdown: row.diagnosis_markdown,
    proposedConfig: JSON.parse(row.proposed_config_json || '{}'),
    diff: JSON.parse(row.diff_json || '[]'),
    rationale: row.rationale,
    evidenceChartIds: JSON.parse(row.evidence_chart_ids_json || '[]'),
    appliedStrategyId: row.applied_strategy_id === null ? null : Number(row.applied_strategy_id),
    status: row.status,
    createdAt: row.created_at,
    resolvedAt: row.resolved_at ?? null
  };
  if (row.operator_username !== undefined) {
    formatted.operatorUsername = row.operator_username || null;
    formatted.operatorDisplayName = row.operator_display_name || row.operator_username || null;
  }
  return formatted;
}

/**
 * 将卦录与验卦联表结果聚合为完整的准确率、应期、标签、分流派与分占类统计指标。
 *
 * @param {Array<object>} rows SQLite 联表查询行
 * @param {object} [options] 聚合选项
 * @param {boolean} [options.includeOwner=false] 是否在案例明细中附带所属用户信息
 * @param {number} [options.caseLimit=30] 返回的有效反馈案例上限
 * @returns {object} 聚合统计指标与案例明细
 */
export function aggregateVerificationRows(rows, { includeOwner = false, caseLimit = 30 } = {}) {
  const makeBucket = () => ({ total: 0, verified: 0, accurate: 0, partial: 0, inaccurate: 0, scoreSum: 0, scoreCount: 0 });
  const finalizeBucket = (b) => ({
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
  const modeMap = new Map([['liuyao', makeBucket()], ['meihua', makeBucket()], ['zhouyi', makeBucket()]]);
  const categoryMap = new Map();
  const strategyMap = new Map();
  const tagCountMap = {};
  const recentVerifiedCases = [];
  const distinctUsers = new Set();

  for (const row of rows) {
    overall.total++;
    if (row.owner_id) distinctUsers.add(row.owner_id);
    const outcome = row.outcome || 'pending';
    const isVerified = outcome === 'accurate' || outcome === 'partial' || outcome === 'inaccurate';
    const score = row.accuracy_score === null || row.accuracy_score === undefined ? null : Number(row.accuracy_score);
    const timing = row.timing_match || 'na';
    const tags = row.feedback_tags_json ? JSON.parse(row.feedback_tags_json) : [];

    outcomeDistribution[outcome] = (outcomeDistribution[outcome] || 0) + 1;

    const recordBucket = (b) => {
      b.total++;
      if (isVerified) {
        b.verified++;
        b[outcome]++;
      }
      if (score !== null) {
        b.scoreSum += score;
        b.scoreCount++;
      }
    };

    if (isVerified) {
      overall.verified++;
      overall[outcome]++;
    }
    if (score !== null) {
      overall.scoreSum += score;
      overall.scoreCount++;
    }

    if (!modeMap.has(row.mode)) modeMap.set(row.mode, makeBucket());
    recordBucket(modeMap.get(row.mode));

    if (!categoryMap.has(row.category_id)) {
      categoryMap.set(row.category_id, {
        categoryId: row.category_id,
        categoryName: row.category_name,
        bucket: makeBucket(),
        modeBuckets: new Map()
      });
    }
    const catEntry = categoryMap.get(row.category_id);
    recordBucket(catEntry.bucket);
    if (!catEntry.modeBuckets.has(row.mode)) catEntry.modeBuckets.set(row.mode, makeBucket());
    recordBucket(catEntry.modeBuckets.get(row.mode));

    const sid = row.strategy_version_id === null ? 0 : Number(row.strategy_version_id);
    if (!strategyMap.has(sid)) {
      strategyMap.set(sid, {
        strategyVersionId: sid || null,
        version: row.strategy_version === null ? null : Number(row.strategy_version),
        name: row.strategy_name || '未标记策略版本',
        bucket: makeBucket()
      });
    }
    recordBucket(strategyMap.get(sid).bucket);

    if (row.outcome) {
      timingDistribution[timing] = (timingDistribution[timing] || 0) + 1;
      for (const tag of tags) {
        tagCountMap[tag] = (tagCountMap[tag] || 0) + 1;
      }
      const hasSubstantiveFeedback = isVerified || tags.length > 0 || Boolean(row.user_notes) || Boolean(row.actual_event);
      if (hasSubstantiveFeedback && recentVerifiedCases.length < caseLimit) {
        const item = {
          chartId: row.chart_id,
          createdAt: row.created_at,
          updatedAt: row.updated_at || row.created_at,
          mode: row.mode,
          method: row.method,
          question: row.question,
          categoryId: row.category_id,
          categoryName: row.category_name,
          benName: row.ben_name,
          bianName: row.bian_name,
          ruleSummary: row.rule_summary,
          strategyVersionId: row.strategy_version_id === null ? null : Number(row.strategy_version_id),
          outcome,
          accuracyScore: score,
          timingMatch: timing,
          actualEvent: row.actual_event || '',
          feedbackTags: tags,
          userNotes: row.user_notes || ''
        };
        if (includeOwner) {
          item.ownerId = row.owner_id || DEFAULT_OWNER;
          item.ownerUsername = row.owner_username || (item.ownerId === DEFAULT_OWNER ? DEFAULT_OWNER : item.ownerId);
          item.ownerDisplayName = row.owner_display_name || (item.ownerId === DEFAULT_OWNER ? '本地离线空间' : item.ownerUsername);
        }
        recentVerifiedCases.push(item);
      }
    }
  }

  const feedbackTagCounts = Object.entries(tagCountMap)
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count);

  const byMode = [...modeMap.entries()].map(([mode, b]) => ({ mode, ...finalizeBucket(b) }));
  const byCategory = [...categoryMap.values()].map((c) => {
    const perMode = {};
    for (const [m, mb] of c.modeBuckets.entries()) {
      perMode[m] = finalizeBucket(mb);
    }
    return {
      categoryId: c.categoryId,
      categoryName: c.categoryName,
      ...finalizeBucket(c.bucket),
      byMode: perMode
    };
  }).sort((a, b) => b.total - a.total);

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
    byMode,
    byCategory,
    timingDistribution,
    feedbackTagCounts,
    tagCountMap,
    byStrategyVersion,
    recentVerifiedCases,
    distinctUserIds: [...distinctUsers],
    suggestOptimize: recentVerifiedCases.length >= 2 && hasImprovementSignal
  };
}

/**
 * 为已进入验卦统计的案例批量补齐精简排盘诊断摘要与最近一次 AI 原断语摘录（用于优化器深度复盘与案例匹配）。
 *
 * @param {import('node:sqlite').DatabaseSync} sqlite SQLite 连接实例
 * @param {Array<object>} cases recentVerifiedCases 数组（原地补齐）
 * @returns {Array<object>} 补齐后的案例数组
 */
export function enrichVerifiedCasesWithSnapshots(sqlite, cases) {
  if (!Array.isArray(cases) || cases.length === 0) return cases;
  const chartIds = [...new Set(cases.map((c) => c.chartId).filter(Boolean))];
  if (chartIds.length === 0) return cases;

  const placeholders = chartIds.map(() => '?').join(',');
  const chartRows = sqlite.prepare(`
    SELECT owner_id, chart_id, chart_json
    FROM readings
    WHERE chart_id IN (${placeholders}) AND deleted_at IS NULL
  `).all(...chartIds);

  const diagMap = new Map();
  for (const r of chartRows) {
    let summary = '';
    if (r.chart_json) {
      try {
        const parsed = JSON.parse(r.chart_json);
        const diag = parsed?.[parsed.mode]?.diagnosis;
        if (diag) {
          const evSnippets = (diag.evidenceChain || []).slice(0, 2).map((e) => e.title).filter(Boolean).join('；');
          const raw = `${diag.trend ? `[${diag.trend}] ` : ''}${diag.summary || ''}${evSnippets ? `（要点：${evSnippets}）` : ''}`;
          summary = raw.slice(0, 220);
        }
      } catch {
        summary = '';
      }
    }
    if (summary) {
      diagMap.set(`${r.owner_id}:${r.chart_id}`, summary);
      if (!diagMap.has(r.chart_id)) diagMap.set(r.chart_id, summary);
    }
  }

  const aiRows = sqlite.prepare(`
    SELECT owner_id, chart_id, content
    FROM ai_interpretations
    WHERE chart_id IN (${placeholders}) AND role = 'assistant'
    ORDER BY created_at DESC, id DESC
  `).all(...chartIds);

  const aiMap = new Map();
  for (const r of aiRows) {
    const clean = String(r.content || '').replace(/\s+/g, ' ').trim().slice(0, 240);
    if (!clean) continue;
    const okKey = `${r.owner_id}:${r.chart_id}`;
    if (!aiMap.has(okKey)) aiMap.set(okKey, clean);
    if (!aiMap.has(r.chart_id)) aiMap.set(r.chart_id, clean);
  }

  for (const item of cases) {
    const okKey = `${item.ownerId || DEFAULT_OWNER}:${item.chartId}`;
    item.diagnosisSummary = diagMap.get(okKey) || diagMap.get(item.chartId) || '';
    item.lastAiReadingExcerpt = aiMap.get(okKey) || aiMap.get(item.chartId) || '';
  }
  return cases;
}

/**
 * 将数据库 ai_configs 表行映射为对外标准 AI 服务配置对象（默认对 API Key 脱敏，读明文时自动调用静态加密解密）。
 *
 * @param {object|undefined} row SQLite 查询行
 * @param {boolean} [includeSecret=false] 是否返回明文 API Key（仅内部服务端调用使用）
 * @param {string|undefined} [masterKey] 可选显式主密钥（用于多数据库隔离解密）
 * @returns {object|null} AI 服务配置对象
 */
export function formatAiConfigRow(row, includeSecret = false, masterKey = undefined) {
  if (!row) return null;
  const storedKey = row.api_key || '';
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
  return {
    id: Number(row.id),
    name: row.name,
    provider: row.provider,
    baseUrl: row.base_url,
    apiKey: apiKeyValue,
    hasApiKey: Boolean(storedKey),
    encryptedAtRest: encrypted,
    model: row.model,
    contextWindow: Number(row.context_window || 1048576),
    reasoningEffort: VALID_REASONING_EFFORTS.has(row.reasoning_effort) ? row.reasoning_effort : 'auto',
    temperature: row.temperature === null || row.temperature === undefined ? null : Number(row.temperature),
    isActive: Boolean(row.is_active),
    enabled: row.enabled === undefined ? true : Boolean(row.enabled),
    distributionScope: VALID_AI_DISTRIBUTION_SCOPES.has(row.distribution_scope) ? row.distribution_scope : 'all_users',
    targetUserIds: row.target_user_ids_json ? JSON.parse(row.target_user_ids_json) : [],
    description: row.description || '',
    lastTestedAt: row.last_tested_at ?? null,
    lastTestOk: row.last_test_ok === null || row.last_test_ok === undefined ? null : Boolean(row.last_test_ok),
    lastTestLatencyMs: row.last_test_latency_ms === null || row.last_test_latency_ms === undefined ? null : Number(row.last_test_latency_ms),
    lastTestError: row.last_test_error || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at ?? null
  };
}

/**
 * 将数据库 audit_logs 表行映射为对外标准安全审计日志对象。
 *
 * @param {object|undefined} row SQLite 查询行
 * @returns {object|null} 安全审计日志对象
 */
export function formatAuditLogRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    actorId: row.actor_id ?? null,
    actorUsername: row.actor_username ?? null,
    action: row.action,
    targetType: row.target_type ?? null,
    targetId: row.target_id ?? null,
    ip: row.ip ?? null,
    requestId: row.request_id ?? null,
    status: row.status || 'ok',
    detail: row.detail_json ? JSON.parse(row.detail_json) : null,
    createdAt: row.created_at
  };
}

/**
 * 对旧版 SQLite 数据库执行幂等无损多租户与同步字段平滑迁移。
 *
 * @param {import('node:sqlite').DatabaseSync} sqlite 原生 SQLite 连接实例
 * @param {(fn: () => any) => any} runInTransaction 事务执行器
 */
function migrateLegacySchema(sqlite, runInTransaction) {
  const getCols = (table) => new Set(sqlite.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));

  const readingCols = getCols('readings');
  if (!readingCols.has('owner_id')) {
    sqlite.exec("ALTER TABLE readings ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'local'");
  }
  if (!readingCols.has('updated_at')) {
    sqlite.exec('ALTER TABLE readings ADD COLUMN updated_at TEXT');
    sqlite.exec('UPDATE readings SET updated_at = created_at WHERE updated_at IS NULL');
  }
  if (!readingCols.has('deleted_at')) {
    sqlite.exec('ALTER TABLE readings ADD COLUMN deleted_at TEXT');
  }

  const verCols = getCols('verifications');
  if (!verCols.has('owner_id')) {
    sqlite.exec("ALTER TABLE verifications ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'local'");
  }
  if (!verCols.has('deleted_at')) {
    sqlite.exec('ALTER TABLE verifications ADD COLUMN deleted_at TEXT');
  }

  const interpCols = getCols('ai_interpretations');
  if (!interpCols.has('owner_id')) {
    sqlite.exec("ALTER TABLE ai_interpretations ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'local'");
  }
  if (!interpCols.has('client_uid')) {
    sqlite.exec('ALTER TABLE ai_interpretations ADD COLUMN client_uid TEXT');
  }

  const optCols = getCols('optimization_runs');
  if (!optCols.has('owner_id')) {
    sqlite.exec("ALTER TABLE optimization_runs ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'local'");
  }
  if (!optCols.has('scope_type')) {
    sqlite.exec("ALTER TABLE optimization_runs ADD COLUMN scope_type TEXT NOT NULL DEFAULT 'self'");
  }
  if (!optCols.has('target_scope')) {
    sqlite.exec('ALTER TABLE optimization_runs ADD COLUMN target_scope TEXT');
  }
  if (!optCols.has('selected_user_ids_json')) {
    sqlite.exec('ALTER TABLE optimization_runs ADD COLUMN selected_user_ids_json TEXT');
  }
  if (!optCols.has('selected_chart_ids_json')) {
    sqlite.exec('ALTER TABLE optimization_runs ADD COLUMN selected_chart_ids_json TEXT');
  }

  const userCols = getCols('users');
  if (!userCols.has('role')) sqlite.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user'");
  if (!userCols.has('status')) sqlite.exec("ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active'");
  if (!userCols.has('bio')) sqlite.exec("ALTER TABLE users ADD COLUMN bio TEXT NOT NULL DEFAULT ''");
  if (!userCols.has('invited_by')) sqlite.exec('ALTER TABLE users ADD COLUMN invited_by TEXT');
  if (!userCols.has('invite_code')) sqlite.exec('ALTER TABLE users ADD COLUMN invite_code TEXT');
  if (!userCols.has('register_note')) sqlite.exec("ALTER TABLE users ADD COLUMN register_note TEXT NOT NULL DEFAULT ''");
  if (!userCols.has('reviewed_by')) sqlite.exec('ALTER TABLE users ADD COLUMN reviewed_by TEXT');
  if (!userCols.has('reviewed_at')) sqlite.exec('ALTER TABLE users ADD COLUMN reviewed_at TEXT');
  if (!userCols.has('review_note')) sqlite.exec("ALTER TABLE users ADD COLUMN review_note TEXT NOT NULL DEFAULT ''");
  if (!userCols.has('last_login_at')) sqlite.exec('ALTER TABLE users ADD COLUMN last_login_at TEXT');
  if (!userCols.has('login_count')) sqlite.exec('ALTER TABLE users ADD COLUMN login_count INTEGER NOT NULL DEFAULT 0');

  const stratCols = getCols('strategy_profiles');
  if (!stratCols.has('owner_id')) {
    runInTransaction(() => {
      sqlite.exec(`
        CREATE TABLE strategy_profiles_migrated (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          owner_id TEXT NOT NULL DEFAULT 'local',
          version INTEGER NOT NULL,
          name TEXT NOT NULL,
          is_active INTEGER NOT NULL DEFAULT 0,
          parent_version_id INTEGER,
          config_json TEXT NOT NULL,
          change_summary TEXT NOT NULL DEFAULT '',
          rationale TEXT NOT NULL DEFAULT '',
          evidence_chart_ids_json TEXT NOT NULL DEFAULT '[]',
          created_by TEXT NOT NULL DEFAULT 'system',
          created_at TEXT NOT NULL,
          updated_at TEXT,
          UNIQUE(owner_id, version)
        );
        INSERT INTO strategy_profiles_migrated (
          id, owner_id, version, name, is_active, parent_version_id, config_json,
          change_summary, rationale, evidence_chart_ids_json, created_by, created_at, updated_at
        )
        SELECT
          id, 'local', version, name, is_active, parent_version_id, config_json,
          change_summary, rationale, evidence_chart_ids_json, created_by, created_at, created_at
        FROM strategy_profiles;
        DROP TABLE strategy_profiles;
        ALTER TABLE strategy_profiles_migrated RENAME TO strategy_profiles;
      `);
    });
  } else if (!stratCols.has('updated_at')) {
    sqlite.exec('ALTER TABLE strategy_profiles ADD COLUMN updated_at TEXT');
    sqlite.exec('UPDATE strategy_profiles SET updated_at = created_at WHERE updated_at IS NULL');
  }

  const aiConfigCols = getCols('ai_configs');
  if (!aiConfigCols.has('owner_id')) {
    const ctxExpr = aiConfigCols.has('context_window') ? 'context_window' : '1048576';
    const maxOutExpr = aiConfigCols.has('max_output_tokens')
      ? 'max_output_tokens'
      : (aiConfigCols.has('max_tokens') ? 'COALESCE(max_tokens, 8192)' : '8192');
    const effortExpr = aiConfigCols.has('reasoning_effort') ? 'reasoning_effort' : "'auto'";
    runInTransaction(() => {
      sqlite.exec(`
        CREATE TABLE ai_configs_migrated (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          owner_id TEXT NOT NULL DEFAULT 'local',
          name TEXT NOT NULL,
          provider TEXT NOT NULL,
          base_url TEXT NOT NULL DEFAULT '',
          api_key TEXT NOT NULL DEFAULT '',
          model TEXT NOT NULL DEFAULT '',
          temperature REAL DEFAULT NULL,
          max_tokens INTEGER NOT NULL DEFAULT 8192,
          context_window INTEGER NOT NULL DEFAULT 1048576,
          max_output_tokens INTEGER NOT NULL DEFAULT 8192,
          reasoning_effort TEXT NOT NULL DEFAULT 'auto',
          is_active INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          deleted_at TEXT,
          UNIQUE(owner_id, name)
        );
        INSERT INTO ai_configs_migrated (
          id, owner_id, name, provider, base_url, api_key, model,
          temperature, max_tokens, context_window, max_output_tokens,
          reasoning_effort, is_active, created_at, updated_at, deleted_at
        )
        SELECT
          id, 'local', name, provider, base_url, api_key, model,
          temperature, max_tokens, ${ctxExpr}, ${maxOutExpr},
          ${effortExpr}, is_active, created_at, updated_at, NULL
        FROM ai_configs;
        DROP TABLE ai_configs;
        ALTER TABLE ai_configs_migrated RENAME TO ai_configs;
      `);
    });
  } else {
    if (!aiConfigCols.has('context_window')) {
      sqlite.exec('ALTER TABLE ai_configs ADD COLUMN context_window INTEGER NOT NULL DEFAULT 1048576');
    }
    if (!aiConfigCols.has('max_output_tokens')) {
      sqlite.exec('ALTER TABLE ai_configs ADD COLUMN max_output_tokens INTEGER NOT NULL DEFAULT 8192');
      if (aiConfigCols.has('max_tokens')) {
        sqlite.exec('UPDATE ai_configs SET max_output_tokens = max_tokens WHERE max_tokens IS NOT NULL');
      }
    }
    if (!aiConfigCols.has('reasoning_effort')) {
      sqlite.exec("ALTER TABLE ai_configs ADD COLUMN reasoning_effort TEXT NOT NULL DEFAULT 'auto'");
    }
    if (!aiConfigCols.has('deleted_at')) {
      sqlite.exec('ALTER TABLE ai_configs ADD COLUMN deleted_at TEXT');
    }
  }

  const syncStateCols = getCols('sync_state');
  if (syncStateCols.size > 0 && !syncStateCols.has('key_backfill_done')) {
    sqlite.exec('ALTER TABLE sync_state ADD COLUMN key_backfill_done INTEGER NOT NULL DEFAULT 0');
  }
  if (syncStateCols.size > 0 && !syncStateCols.has('ai_configs_synced_at')) {
    sqlite.exec('ALTER TABLE sync_state ADD COLUMN ai_configs_synced_at TEXT');
  }

  const sessionCols = getCols('sessions');
  if (!sessionCols.has('id')) sqlite.exec('ALTER TABLE sessions ADD COLUMN id TEXT');
  if (!sessionCols.has('last_seen_at')) sqlite.exec('ALTER TABLE sessions ADD COLUMN last_seen_at TEXT');
  if (!sessionCols.has('ip')) sqlite.exec('ALTER TABLE sessions ADD COLUMN ip TEXT');
  if (!sessionCols.has('user_agent')) sqlite.exec('ALTER TABLE sessions ADD COLUMN user_agent TEXT');

  const missingSessionIds = sqlite.prepare('SELECT token_hash, created_at FROM sessions WHERE id IS NULL').all();
  if (missingSessionIds.length > 0) {
    runInTransaction(() => {
      const updateStmt = sqlite.prepare('UPDATE sessions SET id = ?, last_seen_at = COALESCE(last_seen_at, ?) WHERE token_hash = ?');
      for (const row of missingSessionIds) {
        updateStmt.run(`sess_${randomBytes(10).toString('hex')}`, row.created_at, row.token_hash);
      }
    });
  }
  sqlite.exec('UPDATE sessions SET last_seen_at = created_at WHERE last_seen_at IS NULL');
}

/**
 * 将 readings、verifications 与 ai_interpretations 迁移为 (owner_id, chart_id) 联合主键与联合外键。
 *
 * @param {import('node:sqlite').DatabaseSync} sqlite 原生 SQLite 连接实例
 * @param {(fn: () => any) => any} runInTransaction 事务执行器
 */
function migrateReadingsCompositeKey(sqlite, runInTransaction) {
  const readingPks = sqlite.prepare('PRAGMA table_info(readings)').all().filter((c) => c.pk > 0);
  const verPks = sqlite.prepare('PRAGMA table_info(verifications)').all().filter((c) => c.pk > 0);
  if (readingPks.length >= 2 && verPks.length >= 2) return;

  sqlite.exec('PRAGMA foreign_keys = OFF');
  try {
    runInTransaction(() => {
      sqlite.exec(`
        ALTER TABLE ai_interpretations RENAME TO ai_interpretations_old;
        ALTER TABLE verifications RENAME TO verifications_old;
        ALTER TABLE readings RENAME TO readings_old;

        CREATE TABLE readings (
          chart_id TEXT NOT NULL,
          owner_id TEXT NOT NULL DEFAULT 'local',
          created_at TEXT NOT NULL,
          updated_at TEXT,
          deleted_at TEXT,
          mode TEXT NOT NULL,
          method TEXT NOT NULL,
          question TEXT NOT NULL DEFAULT '',
          category_id TEXT NOT NULL DEFAULT 'general',
          category_name TEXT NOT NULL DEFAULT '综合占问',
          ben_name TEXT NOT NULL DEFAULT '',
          bian_name TEXT NOT NULL DEFAULT '',
          chart_json TEXT NOT NULL,
          rule_summary TEXT NOT NULL DEFAULT '',
          strategy_version_id INTEGER,
          PRIMARY KEY (owner_id, chart_id)
        );
        INSERT INTO readings (
          chart_id, owner_id, created_at, updated_at, deleted_at, mode, method,
          question, category_id, category_name, ben_name, bian_name, chart_json, rule_summary, strategy_version_id
        )
        SELECT
          chart_id, COALESCE(NULLIF(owner_id, ''), 'local'), created_at, updated_at, deleted_at, mode, method,
          question, category_id, category_name, ben_name, bian_name, chart_json, rule_summary, strategy_version_id
        FROM readings_old;

        CREATE TABLE verifications (
          chart_id TEXT NOT NULL,
          owner_id TEXT NOT NULL DEFAULT 'local',
          outcome TEXT NOT NULL DEFAULT 'pending',
          accuracy_score INTEGER,
          timing_match TEXT NOT NULL DEFAULT 'na',
          actual_event TEXT NOT NULL DEFAULT '',
          feedback_tags_json TEXT NOT NULL DEFAULT '[]',
          user_notes TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          deleted_at TEXT,
          PRIMARY KEY (owner_id, chart_id),
          FOREIGN KEY (owner_id, chart_id) REFERENCES readings(owner_id, chart_id) ON UPDATE CASCADE ON DELETE CASCADE
        );
        INSERT INTO verifications (
          chart_id, owner_id, outcome, accuracy_score, timing_match, actual_event,
          feedback_tags_json, user_notes, created_at, updated_at, deleted_at
        )
        SELECT
          v.chart_id, COALESCE(NULLIF(v.owner_id, ''), r.owner_id, 'local'), v.outcome, v.accuracy_score, v.timing_match, v.actual_event,
          v.feedback_tags_json, v.user_notes, v.created_at, v.updated_at, v.deleted_at
        FROM verifications_old v
        INNER JOIN readings r ON r.chart_id = v.chart_id
          AND COALESCE(NULLIF(v.owner_id, ''), r.owner_id, 'local') = r.owner_id;

        CREATE TABLE ai_interpretations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          owner_id TEXT NOT NULL DEFAULT 'local',
          client_uid TEXT,
          chart_id TEXT NOT NULL,
          role TEXT NOT NULL,
          content TEXT NOT NULL,
          provider_name TEXT NOT NULL DEFAULT '',
          model TEXT NOT NULL DEFAULT '',
          strategy_version_id INTEGER,
          prompt_snapshot TEXT,
          usage_json TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (owner_id, chart_id) REFERENCES readings(owner_id, chart_id) ON UPDATE CASCADE ON DELETE CASCADE
        );
        INSERT INTO ai_interpretations (
          id, owner_id, client_uid, chart_id, role, content, provider_name,
          model, strategy_version_id, prompt_snapshot, usage_json, created_at
        )
        SELECT
          a.id, COALESCE(NULLIF(a.owner_id, ''), r.owner_id, 'local'), a.client_uid, a.chart_id, a.role, a.content, a.provider_name,
          a.model, a.strategy_version_id, a.prompt_snapshot, a.usage_json, a.created_at
        FROM ai_interpretations_old a
        INNER JOIN readings r ON r.chart_id = a.chart_id
          AND COALESCE(NULLIF(a.owner_id, ''), r.owner_id, 'local') = r.owner_id;

        DROP TABLE ai_interpretations_old;
        DROP TABLE verifications_old;
        DROP TABLE readings_old;
      `);
    });
  } finally {
    sqlite.exec('PRAGMA foreign_keys = ON');
  }
}

/**
 * 初始化 SQLite 全部核心表结构、幂等旧库迁移及复合索引。
 *
 * @param {import('node:sqlite').DatabaseSync} sqlite 原生 SQLite 连接实例
 * @param {(fn: () => any) => any} runInTransaction 事务执行器
 * @returns {{ legacyTempNotNull: boolean }} 迁移探测元信息
 */
export function initDatabaseSchema(sqlite, runInTransaction) {
  const currentVersion = Number(sqlite.prepare('PRAGMA user_version').get().user_version) || 0;
  if (currentVersion > SCHEMA_VERSION) {
    throw new Error(`数据库 schema 版本 ${currentVersion} 高于当前程序支持的 ${SCHEMA_VERSION}，请升级程序后再打开`);
  }

  sqlite.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;

    -- Older versions discarded the previous identity on disconnect.
    BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS desktop_sync_owner (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      legacy_unverified INTEGER NOT NULL,
      remote_url TEXT,
      user_id TEXT
    );
    INSERT OR IGNORE INTO desktop_sync_owner (id, legacy_unverified)
      SELECT 1, EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name IN ('readings', 'sync_state'));
    COMMIT;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      email TEXT UNIQUE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      status TEXT NOT NULL DEFAULT 'active',
      bio TEXT NOT NULL DEFAULT '',
      avatar_url TEXT,
      invited_by TEXT,
      invite_code TEXT,
      register_note TEXT NOT NULL DEFAULT '',
      reviewed_by TEXT,
      reviewed_at TEXT,
      review_note TEXT NOT NULL DEFAULT '',
      last_login_at TEXT,
      login_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS system_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_by TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS invitations (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      created_by TEXT NOT NULL,
      created_by_role TEXT NOT NULL DEFAULT 'admin',
      role TEXT NOT NULL DEFAULT 'user',
      auto_approve INTEGER NOT NULL DEFAULT 1,
      max_uses INTEGER NOT NULL DEFAULT 1,
      used_count INTEGER NOT NULL DEFAULT 0,
      bound_email TEXT,
      note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      expires_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS invitation_usages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invitation_id TEXT NOT NULL,
      code TEXT NOT NULL,
      user_id TEXT NOT NULL,
      username TEXT NOT NULL,
      used_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      id TEXT,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      device_label TEXT,
      ip TEXT,
      user_agent TEXT,
      last_seen_at TEXT,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_id TEXT,
      actor_username TEXT,
      action TEXT NOT NULL,
      target_type TEXT,
      target_id TEXT,
      ip TEXT,
      request_id TEXT,
      status TEXT NOT NULL DEFAULT 'ok',
      detail_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sync_state (
      id INTEGER PRIMARY KEY CHECK(id=1),
      remote_url TEXT,
      user_json TEXT,
      auth_token TEXT,
      last_synced_at TEXT,
      auto_sync INTEGER NOT NULL DEFAULT 1,
      sync_ai_keys INTEGER NOT NULL DEFAULT 0,
      key_backfill_done INTEGER NOT NULL DEFAULT 0,
      ai_configs_synced_at TEXT,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS cleared_readings (
      owner_id TEXT NOT NULL, chart_id TEXT NOT NULL, cleared_at TEXT NOT NULL,
      PRIMARY KEY(owner_id, chart_id)
    );

    CREATE TABLE IF NOT EXISTS readings (
      chart_id TEXT NOT NULL,
      owner_id TEXT NOT NULL DEFAULT 'local',
      created_at TEXT NOT NULL,
      updated_at TEXT,
      deleted_at TEXT,
      mode TEXT NOT NULL,
      method TEXT NOT NULL,
      question TEXT NOT NULL DEFAULT '',
      category_id TEXT NOT NULL DEFAULT 'general',
      category_name TEXT NOT NULL DEFAULT '综合占问',
      ben_name TEXT NOT NULL DEFAULT '',
      bian_name TEXT NOT NULL DEFAULT '',
      chart_json TEXT NOT NULL,
      rule_summary TEXT NOT NULL DEFAULT '',
      strategy_version_id INTEGER,
      PRIMARY KEY (owner_id, chart_id)
    );

    CREATE TABLE IF NOT EXISTS ai_interpretations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id TEXT NOT NULL DEFAULT 'local',
      client_uid TEXT,
      chart_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      provider_name TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      strategy_version_id INTEGER,
      prompt_snapshot TEXT,
      usage_json TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (owner_id, chart_id) REFERENCES readings(owner_id, chart_id) ON UPDATE CASCADE ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS verifications (
      chart_id TEXT NOT NULL,
      owner_id TEXT NOT NULL DEFAULT 'local',
      outcome TEXT NOT NULL DEFAULT 'pending',
      accuracy_score INTEGER,
      timing_match TEXT NOT NULL DEFAULT 'na',
      actual_event TEXT NOT NULL DEFAULT '',
      feedback_tags_json TEXT NOT NULL DEFAULT '[]',
      user_notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT,
      PRIMARY KEY (owner_id, chart_id),
      FOREIGN KEY (owner_id, chart_id) REFERENCES readings(owner_id, chart_id) ON UPDATE CASCADE ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS strategy_profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id TEXT NOT NULL DEFAULT 'local',
      version INTEGER NOT NULL,
      name TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 0,
      parent_version_id INTEGER,
      config_json TEXT NOT NULL,
      change_summary TEXT NOT NULL DEFAULT '',
      rationale TEXT NOT NULL DEFAULT '',
      evidence_chart_ids_json TEXT NOT NULL DEFAULT '[]',
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL,
      updated_at TEXT,
      UNIQUE(owner_id, version)
    );

    CREATE TABLE IF NOT EXISTS strategy_deployments (
      revision INTEGER PRIMARY KEY AUTOINCREMENT, owner_id TEXT NOT NULL UNIQUE,
      strategy_id INTEGER NOT NULL REFERENCES strategy_profiles(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS received_strategy_deployments (
      owner_id TEXT PRIMARY KEY, revision INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS optimization_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id TEXT NOT NULL DEFAULT 'local',
      trigger_type TEXT NOT NULL DEFAULT 'manual',
      analyzer_mode TEXT NOT NULL DEFAULT 'statistical',
      scope_type TEXT NOT NULL DEFAULT 'self',
      target_scope TEXT,
      selected_user_ids_json TEXT,
      selected_chart_ids_json TEXT,
      sample_count INTEGER NOT NULL DEFAULT 0,
      metrics_json TEXT NOT NULL DEFAULT '{}',
      diagnosis_markdown TEXT NOT NULL DEFAULT '',
      proposed_config_json TEXT NOT NULL DEFAULT '{}',
      diff_json TEXT NOT NULL DEFAULT '[]',
      rationale TEXT NOT NULL DEFAULT '',
      evidence_chart_ids_json TEXT NOT NULL DEFAULT '[]',
      applied_strategy_id INTEGER,
      status TEXT NOT NULL DEFAULT 'proposed',
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS ai_configs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id TEXT NOT NULL DEFAULT 'local',
      name TEXT NOT NULL,
      provider TEXT NOT NULL,
      base_url TEXT NOT NULL DEFAULT '',
      api_key TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      temperature REAL DEFAULT NULL,
      max_tokens INTEGER NOT NULL DEFAULT 8192,
      context_window INTEGER NOT NULL DEFAULT 1048576,
      max_output_tokens INTEGER NOT NULL DEFAULT 8192,
      reasoning_effort TEXT NOT NULL DEFAULT 'auto',
      is_active INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      distribution_scope TEXT NOT NULL DEFAULT 'all_users',
      target_user_ids_json TEXT NOT NULL DEFAULT '[]',
      description TEXT NOT NULL DEFAULT '',
      last_tested_at TEXT,
      last_test_ok INTEGER,
      last_test_latency_ms INTEGER,
      last_test_error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT,
      UNIQUE(owner_id, name)
    );

    CREATE TABLE IF NOT EXISTS user_ai_preferences (
      owner_id TEXT PRIMARY KEY,
      preferred_managed_config_id INTEGER,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ai_usage_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      config_id INTEGER,
      config_name TEXT NOT NULL DEFAULT '',
      is_managed INTEGER NOT NULL DEFAULT 0,
      action TEXT NOT NULL DEFAULT 'interpret',
      provider TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'ok',
      latency_ms INTEGER NOT NULL DEFAULT 0,
      prompt_tokens INTEGER,
      completion_tokens INTEGER,
      total_tokens INTEGER,
      error_message TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS announcements (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL,
      level TEXT NOT NULL DEFAULT 'info',
      audience TEXT NOT NULL DEFAULT 'all',
      dismissible INTEGER NOT NULL DEFAULT 1,
      pinned INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      starts_at TEXT,
      expires_at TEXT,
      created_by TEXT,
      created_by_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS access_codes (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      created_by TEXT NOT NULL,
      max_uses INTEGER NOT NULL DEFAULT 1,
      used_count INTEGER NOT NULL DEFAULT 0,
      session_hours INTEGER NOT NULL DEFAULT 24,
      note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      expires_at TEXT,
      last_used_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS access_code_sessions (
      token_hash TEXT PRIMARY KEY,
      id TEXT NOT NULL,
      access_code_id TEXT NOT NULL REFERENCES access_codes(id) ON DELETE CASCADE,
      code TEXT NOT NULL,
      ip TEXT,
      user_agent TEXT,
      last_seen_at TEXT,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS access_code_usages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      access_code_id TEXT NOT NULL REFERENCES access_codes(id) ON DELETE CASCADE,
      code TEXT NOT NULL,
      ip TEXT,
      user_agent TEXT,
      used_at TEXT NOT NULL
    );
  `);

  if (currentVersion < 1) {
    migrateLegacySchema(sqlite, runInTransaction);
  }
  if (currentVersion < 2) {
    const aiCols = new Set(sqlite.prepare('PRAGMA table_info(ai_configs)').all().map((c) => c.name));
    if (!aiCols.has('enabled')) sqlite.exec('ALTER TABLE ai_configs ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1');
    if (!aiCols.has('distribution_scope')) sqlite.exec("ALTER TABLE ai_configs ADD COLUMN distribution_scope TEXT NOT NULL DEFAULT 'all_users'");
    if (!aiCols.has('target_user_ids_json')) sqlite.exec("ALTER TABLE ai_configs ADD COLUMN target_user_ids_json TEXT NOT NULL DEFAULT '[]'");
    if (!aiCols.has('description')) sqlite.exec("ALTER TABLE ai_configs ADD COLUMN description TEXT NOT NULL DEFAULT ''");
    if (!aiCols.has('last_tested_at')) sqlite.exec('ALTER TABLE ai_configs ADD COLUMN last_tested_at TEXT');
    if (!aiCols.has('last_test_ok')) sqlite.exec('ALTER TABLE ai_configs ADD COLUMN last_test_ok INTEGER');
    if (!aiCols.has('last_test_latency_ms')) sqlite.exec('ALTER TABLE ai_configs ADD COLUMN last_test_latency_ms INTEGER');
    if (!aiCols.has('last_test_error')) sqlite.exec("ALTER TABLE ai_configs ADD COLUMN last_test_error TEXT NOT NULL DEFAULT ''");
  }
  if (currentVersion < 3) {
    migrateReadingsCompositeKey(sqlite, runInTransaction);
  }
  if (currentVersion < 5) {
    const userCols = new Set(sqlite.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
    if (!userCols.has('avatar_url')) sqlite.exec('ALTER TABLE users ADD COLUMN avatar_url TEXT');
  }
  if (currentVersion < SCHEMA_VERSION) {
    sqlite.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  }

  sqlite.exec(`
    CREATE INDEX IF NOT EXISTS idx_readings_created ON readings(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_readings_owner_created ON readings(owner_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_readings_owner_active_created ON readings(owner_id, deleted_at, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_readings_owner_updated ON readings(owner_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_readings_mode_cat ON readings(mode, category_id);
    CREATE INDEX IF NOT EXISTS idx_ai_interp_chart ON ai_interpretations(chart_id, id);
    CREATE INDEX IF NOT EXISTS idx_ai_interp_owner_uid ON ai_interpretations(owner_id, client_uid);
    CREATE INDEX IF NOT EXISTS idx_strategy_owner_ver ON strategy_profiles(owner_id, version);
    CREATE INDEX IF NOT EXISTS idx_ai_configs_owner ON ai_configs(owner_id, is_active DESC);
    CREATE INDEX IF NOT EXISTS idx_ai_usage_user_managed ON ai_usage_logs(user_id, is_managed, status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ai_usage_created ON ai_usage_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ai_usage_config ON ai_usage_logs(config_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_announcements_active ON announcements(enabled, pinned DESC, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_opt_runs_owner ON optimization_runs(owner_id, id DESC);
    CREATE INDEX IF NOT EXISTS idx_opt_runs_scope ON optimization_runs(scope_type, id DESC);
    CREATE INDEX IF NOT EXISTS idx_opt_runs_owner_scope_status ON optimization_runs(owner_id, scope_type, status, id DESC);
    CREATE INDEX IF NOT EXISTS idx_opt_runs_scope_status ON optimization_runs(scope_type, status, id DESC);
    CREATE INDEX IF NOT EXISTS idx_users_role_status ON users(role, status);
    CREATE INDEX IF NOT EXISTS idx_users_status_created ON users(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_users_invited_by ON users(invited_by);
    CREATE INDEX IF NOT EXISTS idx_users_lower_username ON users(LOWER(username));
    CREATE INDEX IF NOT EXISTS idx_users_lower_email ON users(LOWER(email));
    CREATE INDEX IF NOT EXISTS idx_invitations_created_by ON invitations(created_by, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_invitations_status ON invitations(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_invitation_usages_inv ON invitation_usages(invitation_id, id DESC);
    CREATE INDEX IF NOT EXISTS idx_invitation_usages_user ON invitation_usages(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_user_expires ON sessions(user_id, expires_at);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_id ON sessions(id);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs(action);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_id ON audit_logs(actor_id, id DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_target ON audit_logs(target_type, target_id, id DESC);
    CREATE INDEX IF NOT EXISTS idx_access_codes_status_created ON access_codes(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_access_code_sessions_code ON access_code_sessions(access_code_id, expires_at);
    CREATE INDEX IF NOT EXISTS idx_access_code_usages_code ON access_code_usages(access_code_id, id DESC);
  `);

  const legacyTempNotNull = Boolean(
    sqlite.prepare('PRAGMA table_info(ai_configs)').all().find((c) => c.name === 'temperature')?.notnull
  );
  return { legacyTempNotNull };
}
