import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { DEFAULT_STRATEGY_CONFIG } from '../ai/strategy-schema.mjs';
import { PROVIDER_PRESETS } from '../ai/provider.mjs';
import { hashPassword, hashToken } from '../auth/auth.mjs';
import { decryptSecret, encryptSecret, isEncryptedSecret } from '../server/crypto-vault.mjs';

const DEFAULT_OWNER = 'local';
const GLOBAL_STRATEGY_OWNER = '__global_default__';
const VALID_ROLES = new Set(['user', 'admin']);
const VALID_USER_STATUSES = new Set(['active', 'pending', 'rejected', 'disabled']);
const VALID_REGISTRATION_MODES = new Set(['open', 'approval', 'invite_only', 'invite_or_approval', 'closed']);
const VALID_INVITE_STATUSES = new Set(['active', 'revoked']);
const VALID_BATCH_USER_ACTIONS = new Set(['approve', 'reject', 'enable', 'disable', 'set_role']);
const VALID_SCOPE_TYPES = new Set(['self', 'admin_cohort']);
const VALID_TARGET_SCOPES = new Set(['global_default', 'selected_users', 'all_users']);
const INVITE_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const USER_WITH_REFS_SELECT = `
  SELECT u.*,
    COALESCE(inv.display_name, inv.username) AS inviter_name,
    COALESCE(rev.display_name, rev.username) AS reviewer_name
  FROM users u
  LEFT JOIN users inv ON inv.id = u.invited_by
  LEFT JOIN users rev ON rev.id = u.reviewed_by
`;

const LEGACY_STATUS_MAP = {
  '待验': 'pending',
  '已验·吻合': 'accurate',
  '已验·部分吻合': 'partial',
  '已验·未验': 'inaccurate',
  pending: 'pending',
  accurate: 'accurate',
  partial: 'partial',
  inaccurate: 'inaccurate'
};

const VALID_OUTCOMES = new Set(['pending', 'accurate', 'partial', 'inaccurate']);
const VALID_TIMING = new Set(['early', 'exact', 'late', 'missed', 'na']);
const POSITIVE_ONLY_TAGS = new Set(['用神准确', '应期准确', '细节精准']);
const VALID_REASONING_EFFORTS = new Set(['auto', 'low', 'medium', 'high', 'off']);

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
 * 比较两个 ISO 时间字符串的新旧顺序（返回值 > 0 表示 a 晚于 b）。
 *
 * @param {string|null|undefined} a 时间 A
 * @param {string|null|undefined} b 时间 B
 * @returns {number} 差值（正数表示 a 更新，负数表示 b 更新，0 表示相同）
 */
function compareIsoTime(a, b) {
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
 * 读取全站默认注册与邀请策略配置（支持环境变量 YIJING_REGISTRATION_MODE 覆盖初始注册模式）。
 *
 * @returns {{ registrationMode: string, allowUserInvite: boolean, userInviteQuota: number, userInviteAutoApprove: boolean, requireEmailOnRegister: boolean, requireReasonOnApproval: boolean }} 默认策略对象
 */
function getDefaultAuthPolicy() {
  const envMode = String(process.env.YIJING_REGISTRATION_MODE || '').trim().toLowerCase();
  return {
    registrationMode: VALID_REGISTRATION_MODES.has(envMode) ? envMode : 'open',
    allowUserInvite: true,
    userInviteQuota: 5,
    userInviteAutoApprove: true,
    requireEmailOnRegister: false,
    requireReasonOnApproval: false
  };
}

/**
 * 校验并归一化全站注册与邀请策略对象。
 *
 * @param {object} raw 待合并的策略补丁或持久化数据
 * @param {object} [base] 基线策略对象
 * @returns {{ registrationMode: string, allowUserInvite: boolean, userInviteQuota: number, userInviteAutoApprove: boolean, requireEmailOnRegister: boolean, requireReasonOnApproval: boolean }} 归一化后的策略对象
 */
function normalizeAuthPolicy(raw = {}, base = getDefaultAuthPolicy()) {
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
  return {
    registrationMode: modeCandidate,
    allowUserInvite: raw.allowUserInvite !== undefined ? Boolean(raw.allowUserInvite) : Boolean(base.allowUserInvite),
    userInviteQuota: quota,
    userInviteAutoApprove: raw.userInviteAutoApprove !== undefined ? Boolean(raw.userInviteAutoApprove) : Boolean(base.userInviteAutoApprove),
    requireEmailOnRegister: raw.requireEmailOnRegister !== undefined ? Boolean(raw.requireEmailOnRegister) : Boolean(base.requireEmailOnRegister),
    requireReasonOnApproval: raw.requireReasonOnApproval !== undefined ? Boolean(raw.requireReasonOnApproval) : Boolean(base.requireReasonOnApproval)
  };
}

/**
 * 生成易读且高熵的大写邀请码（自动避开易混淆字符 0/O/1/I）。
 *
 * @param {string} [prefix='YJ'] 邀请码前缀
 * @returns {string} 形如 YJ-A3B7K9M2 的邀请码
 */
function generateInviteCode(prefix = 'YJ') {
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
function formatUserRow(row, includePasswordHash = false) {
  if (!row) return null;
  const user = {
    id: row.id,
    username: row.username,
    email: row.email ?? null,
    displayName: row.display_name,
    role: VALID_ROLES.has(row.role) ? row.role : 'user',
    status: VALID_USER_STATUSES.has(row.status) ? row.status : 'active',
    bio: row.bio || '',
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
function formatInvitationRow(row, usages = [], nowMs = Date.now()) {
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
 * 将数据库 strategy_profiles 表行映射为对外标准策略对象。
 *
 * @param {object|undefined} row SQLite 查询行
 * @returns {object|null} 策略配置版本对象
 */
function formatStrategyRow(row) {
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
function formatVerificationRow(row) {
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
function formatInterpretationRow(row) {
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
function formatOptimizationRow(row) {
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
function aggregateVerificationRows(rows, { includeOwner = false, caseLimit = 30 } = {}) {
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
 * 将数据库 ai_configs 表行映射为对外标准 AI 服务配置对象（默认对 API Key 脱敏，读明文时自动调用静态加密解密）。
 *
 * @param {object|undefined} row SQLite 查询行
 * @param {boolean} [includeSecret=false] 是否返回明文 API Key（仅内部服务端调用使用）
 * @returns {object|null} AI 服务配置对象
 */
function formatAiConfigRow(row, includeSecret = false) {
  if (!row) return null;
  const storedKey = row.api_key || '';
  const encrypted = isEncryptedSecret(storedKey);
  let apiKeyValue = '';
  if (includeSecret) {
    apiKeyValue = decryptSecret(storedKey);
  } else if (storedKey) {
    if (encrypted) {
      if (String(process.env.YIJING_MASTER_KEY || '').trim()) {
        try {
          apiKeyValue = maskApiKey(decryptSecret(storedKey));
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
function formatAuditLogRow(row) {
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

  // 1. readings 补齐 owner_id / updated_at / deleted_at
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

  // 2. verifications 补齐 owner_id / deleted_at
  const verCols = getCols('verifications');
  if (!verCols.has('owner_id')) {
    sqlite.exec("ALTER TABLE verifications ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'local'");
  }
  if (!verCols.has('deleted_at')) {
    sqlite.exec('ALTER TABLE verifications ADD COLUMN deleted_at TEXT');
  }

  // 3. ai_interpretations 补齐 owner_id / client_uid
  const interpCols = getCols('ai_interpretations');
  if (!interpCols.has('owner_id')) {
    sqlite.exec("ALTER TABLE ai_interpretations ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'local'");
  }
  if (!interpCols.has('client_uid')) {
    sqlite.exec('ALTER TABLE ai_interpretations ADD COLUMN client_uid TEXT');
  }

  // 4. optimization_runs 补齐 owner_id 与管理员定向群体优化字段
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

  // 4.5 users 补齐 role、status 与企业级用户治理字段
  const userCols = getCols('users');
  if (!userCols.has('role')) {
    sqlite.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user'");
  }
  if (!userCols.has('status')) {
    sqlite.exec("ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active'");
  }
  if (!userCols.has('bio')) {
    sqlite.exec("ALTER TABLE users ADD COLUMN bio TEXT NOT NULL DEFAULT ''");
  }
  if (!userCols.has('invited_by')) {
    sqlite.exec('ALTER TABLE users ADD COLUMN invited_by TEXT');
  }
  if (!userCols.has('invite_code')) {
    sqlite.exec('ALTER TABLE users ADD COLUMN invite_code TEXT');
  }
  if (!userCols.has('register_note')) {
    sqlite.exec("ALTER TABLE users ADD COLUMN register_note TEXT NOT NULL DEFAULT ''");
  }
  if (!userCols.has('reviewed_by')) {
    sqlite.exec('ALTER TABLE users ADD COLUMN reviewed_by TEXT');
  }
  if (!userCols.has('reviewed_at')) {
    sqlite.exec('ALTER TABLE users ADD COLUMN reviewed_at TEXT');
  }
  if (!userCols.has('review_note')) {
    sqlite.exec("ALTER TABLE users ADD COLUMN review_note TEXT NOT NULL DEFAULT ''");
  }
  if (!userCols.has('last_login_at')) {
    sqlite.exec('ALTER TABLE users ADD COLUMN last_login_at TEXT');
  }
  if (!userCols.has('login_count')) {
    sqlite.exec('ALTER TABLE users ADD COLUMN login_count INTEGER NOT NULL DEFAULT 0');
  }

  // 5. strategy_profiles 升级唯一约束为 UNIQUE(owner_id, version) 并补齐 updated_at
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

  // 6. ai_configs 升级唯一约束为 UNIQUE(owner_id, name)，同时无损迁入历史 max_tokens 与现代列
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

  // 7. sessions 补齐公开会话 id、ip、user_agent 与 last_seen_at（绝不对外暴露 token_hash）
  const sessionCols = getCols('sessions');
  if (!sessionCols.has('id')) {
    sqlite.exec('ALTER TABLE sessions ADD COLUMN id TEXT');
  }
  if (!sessionCols.has('last_seen_at')) {
    sqlite.exec('ALTER TABLE sessions ADD COLUMN last_seen_at TEXT');
  }
  if (!sessionCols.has('ip')) {
    sqlite.exec('ALTER TABLE sessions ADD COLUMN ip TEXT');
  }
  if (!sessionCols.has('user_agent')) {
    sqlite.exec('ALTER TABLE sessions ADD COLUMN user_agent TEXT');
  }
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
 * 创建并初始化基于 Node 24 原生 node:sqlite 的多租户易学占卜与云同步数据库实例。
 * 自动启用 WAL 日志与外键级联约束，建齐账号/会话/同步与 6 张业务表，平滑无损迁移旧库并初始化 v1 正统基线策略。
 *
 * @param {string} [dbPath] 数据库路径（默认 getDefaultDbPath()，支持 ':memory:'）
 * @returns {object} 数据库操作句柄
 */
export function createDatabase(dbPath = getDefaultDbPath()) {
  const targetPath = dbPath || getDefaultDbPath();
  if (targetPath !== ':memory:') {
    mkdirSync(dirname(resolve(targetPath)), { recursive: true });
  }

  const sqlite = new DatabaseSync(targetPath);
  let closed = false;
  let lastTimestampMs = 0;

  const nextTimestamp = () => {
    const now = Date.now();
    lastTimestampMs = now > lastTimestampMs ? now : lastTimestampMs + 1;
    return new Date(lastTimestampMs).toISOString();
  };

  let txDepth = 0;
  const runInTransaction = (fn) => {
    const isOuter = txDepth === 0;
    if (isOuter) sqlite.exec('BEGIN');
    txDepth += 1;
    try {
      const result = fn();
      if (isOuter) sqlite.exec('COMMIT');
      return result;
    } catch (err) {
      if (isOuter) sqlite.exec('ROLLBACK');
      throw err;
    } finally {
      txDepth -= 1;
    }
  };

  sqlite.exec(`
    PRAGMA journal_mode = WAL;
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
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS cleared_readings (
      owner_id TEXT NOT NULL, chart_id TEXT NOT NULL, cleared_at TEXT NOT NULL,
      PRIMARY KEY(owner_id, chart_id)
    );

    CREATE TABLE IF NOT EXISTS readings (
      chart_id TEXT PRIMARY KEY,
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
      strategy_version_id INTEGER
    );

    CREATE TABLE IF NOT EXISTS ai_interpretations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id TEXT NOT NULL DEFAULT 'local',
      client_uid TEXT,
      chart_id TEXT NOT NULL REFERENCES readings(chart_id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      provider_name TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      strategy_version_id INTEGER,
      prompt_snapshot TEXT,
      usage_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS verifications (
      chart_id TEXT PRIMARY KEY REFERENCES readings(chart_id) ON DELETE CASCADE,
      owner_id TEXT NOT NULL DEFAULT 'local',
      outcome TEXT NOT NULL DEFAULT 'pending',
      accuracy_score INTEGER,
      timing_match TEXT NOT NULL DEFAULT 'na',
      actual_event TEXT NOT NULL DEFAULT '',
      feedback_tags_json TEXT NOT NULL DEFAULT '[]',
      user_notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT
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
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT,
      UNIQUE(owner_id, name)
    );
  `);

  migrateLegacySchema(sqlite, runInTransaction);

  sqlite.exec(`
    CREATE INDEX IF NOT EXISTS idx_readings_created ON readings(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_readings_owner_created ON readings(owner_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_readings_owner_updated ON readings(owner_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_readings_mode_cat ON readings(mode, category_id);
    CREATE INDEX IF NOT EXISTS idx_ai_interp_chart ON ai_interpretations(chart_id, id);
    CREATE INDEX IF NOT EXISTS idx_ai_interp_owner_uid ON ai_interpretations(owner_id, client_uid);
    CREATE INDEX IF NOT EXISTS idx_strategy_owner_ver ON strategy_profiles(owner_id, version);
    CREATE INDEX IF NOT EXISTS idx_ai_configs_owner ON ai_configs(owner_id, is_active DESC);
    CREATE INDEX IF NOT EXISTS idx_opt_runs_owner ON optimization_runs(owner_id, id DESC);
    CREATE INDEX IF NOT EXISTS idx_opt_runs_scope ON optimization_runs(scope_type, id DESC);
    CREATE INDEX IF NOT EXISTS idx_users_role_status ON users(role, status);
    CREATE INDEX IF NOT EXISTS idx_users_status_created ON users(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_users_invited_by ON users(invited_by);
    CREATE INDEX IF NOT EXISTS idx_invitations_created_by ON invitations(created_by, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_invitations_status ON invitations(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_invitation_usages_inv ON invitation_usages(invitation_id, id DESC);
    CREATE INDEX IF NOT EXISTS idx_invitation_usages_user ON invitation_usages(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_id ON sessions(id);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs(action);
  `);

  const legacyTempNotNull = Boolean(
    sqlite.prepare('PRAGMA table_info(ai_configs)').all().find((c) => c.name === 'temperature')?.notnull
  );

  const ensureGlobalDefaultStrategy = () => {
    const count = Number(sqlite.prepare('SELECT COUNT(*) AS cnt FROM strategy_profiles WHERE owner_id = ?').get(GLOBAL_STRATEGY_OWNER).cnt);
    if (count === 0) {
      const now = nextTimestamp();
      sqlite.prepare(`
        INSERT INTO strategy_profiles (
          owner_id, version, name, is_active, parent_version_id, config_json,
          change_summary, rationale, evidence_chart_ids_json, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        GLOBAL_STRATEGY_OWNER,
        1,
        '全局默认策略 v1',
        1,
        null,
        JSON.stringify(DEFAULT_STRATEGY_CONFIG),
        '初始正统古法全局基线（《增删卜易》《卜筮正宗》《梅花易数》《易学启蒙》默认权重）',
        '系统默认初始化全局策略模板，供新注册用户与全站默认排盘继承。',
        '[]',
        'system',
        now,
        now
      );
    }
  };

  const getGlobalDefaultStrategy = () => {
    ensureGlobalDefaultStrategy();
    const row = sqlite.prepare('SELECT * FROM strategy_profiles WHERE owner_id = ? AND is_active = 1 ORDER BY version DESC LIMIT 1').get(GLOBAL_STRATEGY_OWNER)
      || sqlite.prepare('SELECT * FROM strategy_profiles WHERE owner_id = ? ORDER BY version ASC LIMIT 1').get(GLOBAL_STRATEGY_OWNER);
    return formatStrategyRow(row);
  };

  const recordDeployment = (owner, strategyId) => sqlite.prepare(
    'INSERT OR REPLACE INTO strategy_deployments(owner_id, strategy_id) VALUES (?, ?)'
  ).run(owner, strategyId);

  const getStrategyDeployment = owner => {
    const row = sqlite.prepare(`SELECT sp.*, d.revision FROM strategy_deployments d JOIN strategy_profiles sp
      ON sp.id = d.strategy_id AND sp.owner_id = d.owner_id WHERE d.owner_id = ? AND sp.is_active = 1`).get(owner);
    return row ? { revision: Number(row.revision), strategy: formatStrategyRow(row) } : null;
  };

  // 升级旧库时，只回填仍在生效且能由已有下发回执唯一印证的版本。
  if (!sqlite.prepare("SELECT 1 FROM system_settings WHERE key='deployment_receipts_v1'").get()) {
    runInTransaction(() => {
      const runs = sqlite.prepare("SELECT id, metrics_json FROM optimization_runs WHERE scope_type='admin_cohort' AND status='applied' ORDER BY id");
      const check = sqlite.prepare('SELECT id FROM strategy_profiles WHERE owner_id = ? AND id = ? AND is_active = 1');
      for (const run of runs.all()) {
        const receipt = JSON.parse(run.metrics_json || '{}').appliedResult;
        if (!receipt) continue;
        for (const target of receipt.rollbackTargets || []) {
          if (check.get(target.ownerId, target.appliedId)) recordDeployment(target.ownerId, target.appliedId);
        }
        if (receipt.rollbackTargets) continue;
        for (const target of receipt.appliedStrategies || []) {
          if (check.get(target.userId, target.strategyId)) recordDeployment(target.userId, target.strategyId);
        }
        if (receipt.targetScope === 'all_users' && receipt.globalStrategy?.name?.startsWith(`定向决策 #${run.id} · `)) {
          const match = sqlite.prepare('SELECT id FROM strategy_profiles WHERE owner_id=? AND is_active=1 AND name=? AND created_by=? AND id>?');
          for (const uid of receipt.affectedUserIds || []) {
            const row = match.get(uid, receipt.globalStrategy.name, receipt.globalStrategy.createdBy, receipt.globalStrategy.id);
            if (row) recordDeployment(uid, row.id);
          }
        }
      }
      for (const row of sqlite.prepare("SELECT id, owner_id FROM strategy_profiles WHERE version=1 AND is_active=1 AND created_by='global-template'").all()) {
        recordDeployment(row.owner_id, row.id);
      }
      sqlite.prepare('INSERT INTO system_settings(key,value_json,updated_by,updated_at) VALUES (?,?,?,?)')
        .run('deployment_receipts_v1','true','system',nextTimestamp());
    });
  }

  const ensureOwnerBaselineStrategy = (ownerId = DEFAULT_OWNER) => {
    const owner = ownerId || DEFAULT_OWNER;
    if (owner === GLOBAL_STRATEGY_OWNER) {
      ensureGlobalDefaultStrategy();
      return;
    }
    const count = Number(sqlite.prepare('SELECT COUNT(*) AS cnt FROM strategy_profiles WHERE owner_id = ?').get(owner).cnt);
    if (count === 0) {
      const globalRow = sqlite.prepare('SELECT * FROM strategy_profiles WHERE owner_id = ? AND is_active = 1 ORDER BY version DESC LIMIT 1').get(GLOBAL_STRATEGY_OWNER);
      const globalTpl = formatStrategyRow(globalRow);
      const inheritUpdatedGlobal = Boolean(globalTpl && globalTpl.version > 1);
      const baseConfig = globalTpl?.config || DEFAULT_STRATEGY_CONFIG;
      const now = nextTimestamp();
      const inserted = sqlite.prepare(`
        INSERT INTO strategy_profiles (
          owner_id, version, name, is_active, parent_version_id, config_json,
          change_summary, rationale, evidence_chart_ids_json, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        owner,
        1,
        inheritUpdatedGlobal ? `正统基线策略 v1（继承全局 v${globalTpl.version}）` : '正统基线策略 v1',
        1,
        null,
        JSON.stringify(baseConfig),
        inheritUpdatedGlobal
          ? `初始继承最新全局默认策略 v${globalTpl.version}：${globalTpl.changeSummary || globalTpl.name}`
          : '初始正统古法基线（《增删卜易》《卜筮正宗》《梅花易数》《易学启蒙》默认权重）',
        inheritUpdatedGlobal
          ? (globalTpl.rationale || '新注册账号自动继承管理员发布的最新全局默认策略。')
          : '系统默认初始化基线，所有流派权重与解卦风格保持均衡正统口径。',
        inheritUpdatedGlobal ? JSON.stringify(globalTpl.evidenceChartIds || []) : '[]',
        inheritUpdatedGlobal ? 'global-template' : 'system',
        now,
        now
      );
      if (inheritUpdatedGlobal) recordDeployment(owner, inserted.lastInsertRowid);
    }
  };

  const ensureDefaultAdmin = () => runInTransaction(() => {
    const existingAdmin = sqlite.prepare("SELECT * FROM users WHERE role = 'admin' ORDER BY created_at ASC LIMIT 1").get();
    if (existingAdmin) {
      return { created: false, admin: formatUserRow(existingAdmin, false) };
    }
    const username = String(process.env.YIJING_ADMIN_USERNAME || 'admin').trim() || 'admin';
    const password = String(process.env.YIJING_ADMIN_PASSWORD || 'admin123456');
    const displayName = String(process.env.YIJING_ADMIN_NAME || '系统管理员').trim() || '系统管理员';
    const now = nextTimestamp();
    const sameName = sqlite.prepare('SELECT * FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1').get(username);
    if (sameName) {
      throw new Error('初始管理员用户名已由普通账号使用；请设置独立的 YIJING_ADMIN_USERNAME');
    }
    const id = `usr_${randomBytes(12).toString('hex')}`;
    const passwordHash = hashPassword(password);
    sqlite.prepare(`
      INSERT INTO users (id, username, email, display_name, password_hash, role, status, created_at, updated_at)
      VALUES (?, ?, NULL, ?, ?, 'admin', 'active', ?, ?)
    `).run(id, username, displayName, passwordHash, now, now);
    ensureOwnerBaselineStrategy(id);
    return { created: true, admin: formatUserRow(sqlite.prepare('SELECT * FROM users WHERE id = ?').get(id), false) };
  });

  const ensureDefaultAuthPolicy = () => {
    const existing = sqlite.prepare("SELECT key FROM system_settings WHERE key = 'auth_policy'").get();
    if (!existing) {
      const now = nextTimestamp();
      sqlite.prepare(`
        INSERT INTO system_settings (key, value_json, updated_by, updated_at)
        VALUES ('auth_policy', ?, 'system', ?)
      `).run(JSON.stringify(getDefaultAuthPolicy()), now);
    }
  };

  ensureOwnerBaselineStrategy(DEFAULT_OWNER);
  ensureGlobalDefaultStrategy();
  try {
    ensureDefaultAdmin();
    ensureDefaultAuthPolicy();
  } catch (err) {
    sqlite.close();
    throw err;
  }

  const getActiveStrategy = (ownerId = DEFAULT_OWNER) => {
    const owner = ownerId || DEFAULT_OWNER;
    ensureOwnerBaselineStrategy(owner);
    const row = sqlite.prepare('SELECT * FROM strategy_profiles WHERE owner_id = ? AND is_active = 1 ORDER BY version DESC LIMIT 1').get(owner)
      || sqlite.prepare('SELECT * FROM strategy_profiles WHERE owner_id = ? ORDER BY version ASC LIMIT 1').get(owner);
    return formatStrategyRow(row);
  };

  const getStrategyById = (id, ownerId = null) => {
    const row = ownerId
      ? sqlite.prepare('SELECT * FROM strategy_profiles WHERE id = ? AND owner_id = ?').get(Number(id), ownerId)
      : sqlite.prepare('SELECT * FROM strategy_profiles WHERE id = ?').get(Number(id));
    return formatStrategyRow(row);
  };

  const listStrategies = (ownerId = DEFAULT_OWNER) => {
    const owner = ownerId || DEFAULT_OWNER;
    ensureOwnerBaselineStrategy(owner);
    const rows = sqlite.prepare('SELECT * FROM strategy_profiles WHERE owner_id = ? ORDER BY version DESC').all(owner);
    return rows.map(formatStrategyRow);
  };

  const createStrategyVersion = ({
    name,
    config,
    changeSummary = '',
    rationale = '',
    evidenceChartIds = [],
    createdBy = 'user',
    parentVersionId = null,
    activate = true,
    ownerId = DEFAULT_OWNER
  }) => runInTransaction(() => {
    const owner = ownerId || DEFAULT_OWNER;
    const active = getActiveStrategy(owner);
    const maxRow = sqlite.prepare('SELECT COALESCE(MAX(version), 0) AS max_ver FROM strategy_profiles WHERE owner_id = ?').get(owner);
    const nextVersion = Number(maxRow.max_ver) + 1;
    const now = nextTimestamp();
    if (activate) {
      sqlite.prepare('UPDATE strategy_profiles SET is_active = 0 WHERE owner_id = ?').run(owner);
    }
    const res = sqlite.prepare(`
      INSERT INTO strategy_profiles (
        owner_id, version, name, is_active, parent_version_id, config_json,
        change_summary, rationale, evidence_chart_ids_json, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      owner,
      nextVersion,
      name || `策略演进 v${nextVersion}`,
      activate ? 1 : 0,
      parentVersionId ?? active?.id ?? null,
      JSON.stringify(config),
      changeSummary,
      rationale,
      JSON.stringify(evidenceChartIds || []),
      createdBy,
      now,
      now
    );
    return getStrategyById(res.lastInsertRowid, owner);
  });

  const activateStrategyVersion = (id, ownerId = DEFAULT_OWNER) => runInTransaction(() => {
    const owner = ownerId || DEFAULT_OWNER;
    const target = getStrategyById(id, owner);
    if (!target) {
      throw new Error(`未找到策略版本 ID: ${id}`);
    }
    const now = nextTimestamp();
    sqlite.prepare('UPDATE strategy_profiles SET is_active = 0 WHERE owner_id = ?').run(owner);
    sqlite.prepare('UPDATE strategy_profiles SET is_active = 1, updated_at = ? WHERE id = ? AND owner_id = ?').run(now, target.id, owner);
    return getStrategyById(target.id, owner);
  });

  const receiveStrategyDeployment = (owner, deployment) => runInTransaction(() => {
    if (!deployment) return false;
    const { revision, strategy } = deployment;
    if (!Number.isSafeInteger(revision) || revision < 1 || !Number.isSafeInteger(strategy?.version) || !strategy.config) {
      throw new Error('云端策略下发回执无效');
    }
    const prior = sqlite.prepare('SELECT revision FROM received_strategy_deployments WHERE owner_id = ?').get(owner);
    if (prior && prior.revision >= revision) return false;
    const row = sqlite.prepare('SELECT id FROM strategy_profiles WHERE owner_id = ? AND version = ?').get(owner, strategy.version);
    if (!row) throw new Error('下发的策略版本尚未同步');
    sqlite.prepare('UPDATE strategy_profiles SET name = ?, config_json = ?, rationale = ?, change_summary = ? WHERE id = ?')
      .run(strategy.name, JSON.stringify(strategy.config), strategy.rationale || '', strategy.changeSummary || '', row.id);
    activateStrategyVersion(row.id, owner);
    sqlite.prepare('INSERT OR REPLACE INTO received_strategy_deployments(owner_id, revision) VALUES (?, ?)').run(owner, revision);
    return true;
  });

  const saveReading = (chart, strategyVersionId, ownerId = DEFAULT_OWNER) => {
    const owner = ownerId || DEFAULT_OWNER;
    const chartId = chart.chartId;
    if (!chartId) {
      throw new Error('排盘数据缺少 chartId，无法存入数据库');
    }
    const existing = sqlite.prepare('SELECT owner_id FROM readings WHERE chart_id = ?').get(chartId);
    if (existing && existing.owner_id !== owner) {
      throw new Error('无权修改其他用户的卦盘记录');
    }

    const now = nextTimestamp();
    const createdAt = chart.createdAt || now;
    const mode = chart.mode || 'liuyao';
    const method = chart.method || chart.casting?.method || '';
    const question = String(chart.question || '').trim();
    const categoryId = chart.category?.id || 'general';
    const categoryName = chart.category?.name || '综合占问';
    const benName = chart.hexagrams?.ben?.fullName || chart.hexagrams?.ben?.name || '';
    const bianName = chart.hexagrams?.bian?.fullName || chart.hexagrams?.bian?.name || '';
    const ruleSummary = chart[mode]?.diagnosis?.summary || chart.ruleSummary || '';
    const sid = strategyVersionId ?? chart.strategy?.id ?? getActiveStrategy(owner)?.id ?? null;

    sqlite.prepare(`
      INSERT INTO readings (
        chart_id, owner_id, created_at, updated_at, deleted_at, mode, method, question,
        category_id, category_name, ben_name, bian_name,
        chart_json, rule_summary, strategy_version_id
      ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(chart_id) DO UPDATE SET
        updated_at = excluded.updated_at,
        deleted_at = NULL,
        mode = excluded.mode,
        method = excluded.method,
        question = excluded.question,
        category_id = excluded.category_id,
        category_name = excluded.category_name,
        ben_name = excluded.ben_name,
        bian_name = excluded.bian_name,
        chart_json = excluded.chart_json,
        rule_summary = excluded.rule_summary,
        strategy_version_id = COALESCE(excluded.strategy_version_id, readings.strategy_version_id)
    `).run(
      chartId,
      owner,
      createdAt,
      now,
      mode,
      method,
      question,
      categoryId,
      categoryName,
      benName,
      bianName,
      JSON.stringify(chart),
      ruleSummary,
      sid
    );

    // 显式保存/备份导入可以恢复同一 ID；后台同步不能。
    sqlite.prepare('DELETE FROM cleared_readings WHERE owner_id = ? AND chart_id = ?').run(owner, chartId);
    return {
      chartId,
      createdAt,
      updatedAt: now,
      mode,
      method,
      question,
      categoryId,
      categoryName,
      benName,
      bianName,
      ruleSummary,
      strategyVersionId: sid
    };
  };

  const listInterpretations = (chartId, ownerId = DEFAULT_OWNER) => {
    const owner = ownerId || DEFAULT_OWNER;
    const rows = sqlite.prepare(`
      SELECT ai.*
      FROM ai_interpretations ai
      JOIN readings r ON r.chart_id = ai.chart_id AND r.owner_id = ai.owner_id
      WHERE ai.chart_id = ? AND ai.owner_id = ? AND r.deleted_at IS NULL
      ORDER BY ai.id ASC
    `).all(chartId, owner);
    return rows.map(formatInterpretationRow);
  };

  const saveInterpretation = ({
    chartId,
    role,
    content,
    providerName = '',
    model = '',
    strategyVersionId = null,
    promptSnapshot = null,
    usage = null,
    clientUid = null,
    ownerId = DEFAULT_OWNER
  }) => {
    const owner = ownerId || DEFAULT_OWNER;
    const now = nextTimestamp();
    const uid = clientUid || `interp_${randomBytes(10).toString('hex')}`;
    const res = sqlite.prepare(`
      INSERT INTO ai_interpretations (
        owner_id, client_uid, chart_id, role, content, provider_name, model,
        strategy_version_id, prompt_snapshot, usage_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      owner,
      uid,
      chartId,
      role,
      content,
      providerName,
      model,
      strategyVersionId,
      promptSnapshot,
      usage ? JSON.stringify(usage) : null,
      now
    );
    const row = sqlite.prepare('SELECT * FROM ai_interpretations WHERE id = ?').get(res.lastInsertRowid);
    return formatInterpretationRow(row);
  };

  const upsertVerification = (chartId, {
    outcome = 'pending',
    accuracyScore = null,
    timingMatch = 'na',
    actualEvent = '',
    feedbackTags = [],
    userNotes = ''
  } = {}, ownerId = DEFAULT_OWNER) => {
    const owner = ownerId || DEFAULT_OWNER;
    const exists = sqlite.prepare('SELECT chart_id FROM readings WHERE chart_id = ? AND owner_id = ? AND deleted_at IS NULL').get(chartId, owner);
    if (!exists) {
      throw new Error(`未找到对应卦盘记录: ${chartId}`);
    }
    const normalizedOutcome = VALID_OUTCOMES.has(outcome) ? outcome : (LEGACY_STATUS_MAP[outcome] || 'pending');
    const normalizedTiming = VALID_TIMING.has(timingMatch) ? timingMatch : 'na';
    const score = accuracyScore === null || accuracyScore === undefined || accuracyScore === ''
      ? null
      : Math.min(5, Math.max(1, Math.round(Number(accuracyScore))));
    const tags = Array.isArray(feedbackTags)
      ? [...new Set(feedbackTags.map((t) => String(t || '').trim()).filter(Boolean))]
      : [];
    const now = nextTimestamp();

    sqlite.prepare(`
      INSERT INTO verifications (
        chart_id, owner_id, outcome, accuracy_score, timing_match,
        actual_event, feedback_tags_json, user_notes, created_at, updated_at, deleted_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
      ON CONFLICT(chart_id) DO UPDATE SET
        owner_id = excluded.owner_id,
        outcome = excluded.outcome,
        accuracy_score = excluded.accuracy_score,
        timing_match = excluded.timing_match,
        actual_event = excluded.actual_event,
        feedback_tags_json = excluded.feedback_tags_json,
        user_notes = excluded.user_notes,
        updated_at = excluded.updated_at,
        deleted_at = NULL
    `).run(
      chartId,
      owner,
      normalizedOutcome,
      Number.isFinite(score) ? score : null,
      normalizedTiming,
      String(actualEvent || '').trim(),
      JSON.stringify(tags),
      String(userNotes || '').trim(),
      now,
      now
    );

    const row = sqlite.prepare('SELECT * FROM verifications WHERE chart_id = ? AND owner_id = ?').get(chartId, owner);
    return formatVerificationRow(row);
  };

  const listReadings = ({ mode, category, outcome, search, limit = 50, offset = 0, ownerId = DEFAULT_OWNER } = {}) => {
    const owner = ownerId || DEFAULT_OWNER;
    const where = ['r.owner_id = ?', 'r.deleted_at IS NULL'];
    const params = [owner];
    if (mode) {
      where.push('r.mode = ?');
      params.push(mode);
    }
    if (category) {
      where.push('r.category_id = ?');
      params.push(category);
    }
    if (outcome) {
      if (outcome === 'pending') {
        where.push("(v.outcome IS NULL OR v.outcome = 'pending')");
      } else {
        where.push('v.outcome = ?');
        params.push(outcome);
      }
    }
    if (search && String(search).trim()) {
      const kw = `%${String(search).trim()}%`;
      where.push(`(
        r.chart_id LIKE ? OR r.question LIKE ? OR r.ben_name LIKE ?
        OR r.bian_name LIKE ? OR r.category_name LIKE ? OR r.rule_summary LIKE ?
        OR COALESCE(v.actual_event, '') LIKE ? OR COALESCE(v.user_notes, '') LIKE ?
      )`);
      params.push(kw, kw, kw, kw, kw, kw, kw, kw);
    }

    const whereSql = `WHERE ${where.join(' AND ')}`;
    const total = Number(sqlite.prepare(`
      SELECT COUNT(*) AS cnt
      FROM readings r
      LEFT JOIN verifications v ON v.chart_id = r.chart_id AND v.owner_id = r.owner_id AND v.deleted_at IS NULL
      ${whereSql}
    `).get(...params).cnt);

    const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50));
    const safeOffset = Math.max(0, Number(offset) || 0);
    const rows = sqlite.prepare(`
      SELECT
        r.chart_id, r.created_at, r.updated_at, r.mode, r.method, r.question,
        r.category_id, r.category_name, r.ben_name, r.bian_name,
        r.rule_summary, r.strategy_version_id,
        sp.version AS strategy_version, sp.name AS strategy_name,
        v.outcome AS v_outcome, v.accuracy_score AS v_score, v.timing_match AS v_timing,
        v.actual_event AS v_actual_event, v.feedback_tags_json AS v_tags,
        v.user_notes AS v_notes, v.created_at AS v_created_at, v.updated_at AS v_updated_at,
        (SELECT COUNT(*) FROM ai_interpretations ai WHERE ai.chart_id = r.chart_id AND ai.owner_id = r.owner_id AND ai.role = 'assistant') AS ai_count
      FROM readings r
      LEFT JOIN verifications v ON v.chart_id = r.chart_id AND v.owner_id = r.owner_id AND v.deleted_at IS NULL
      LEFT JOIN strategy_profiles sp ON sp.id = r.strategy_version_id
      ${whereSql}
      ORDER BY r.created_at DESC
      LIMIT ? OFFSET ?
    `).all(...params, safeLimit, safeOffset);

    const items = rows.map((row) => ({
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
      strategyVersion: row.strategy_version === null ? null : Number(row.strategy_version),
      strategyName: row.strategy_name || null,
      interpretationCount: Number(row.ai_count || 0),
      hasAiInterpretation: Number(row.ai_count || 0) > 0,
      verification: row.v_outcome
        ? {
          chartId: row.chart_id,
          outcome: row.v_outcome,
          accuracyScore: row.v_score === null ? null : Number(row.v_score),
          timingMatch: row.v_timing,
          actualEvent: row.v_actual_event,
          feedbackTags: JSON.parse(row.v_tags || '[]'),
          userNotes: row.v_notes,
          createdAt: row.v_created_at,
          updatedAt: row.v_updated_at
        }
        : null
    }));

    return { items, total };
  };

  const getReading = (chartId, ownerId = DEFAULT_OWNER) => {
    const owner = ownerId || DEFAULT_OWNER;
    const row = sqlite.prepare('SELECT * FROM readings WHERE chart_id = ? AND owner_id = ? AND deleted_at IS NULL').get(chartId, owner);
    if (!row) return null;
    const verificationRow = sqlite.prepare('SELECT * FROM verifications WHERE chart_id = ? AND owner_id = ? AND deleted_at IS NULL').get(chartId, owner);
    const strategyVersion = row.strategy_version_id ? getStrategyById(row.strategy_version_id, owner) : null;
    return {
      reading: {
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
        strategyVersionId: row.strategy_version_id === null ? null : Number(row.strategy_version_id)
      },
      chart: JSON.parse(row.chart_json),
      verification: formatVerificationRow(verificationRow),
      interpretations: listInterpretations(chartId, owner),
      strategyVersion,
      strategy: strategyVersion
    };
  };

  const deleteReading = (chartId, ownerId = DEFAULT_OWNER, { soft = true } = {}) => {
    const owner = ownerId || DEFAULT_OWNER;
    if (!soft) {
      const res = sqlite.prepare('DELETE FROM readings WHERE chart_id = ? AND owner_id = ?').run(chartId, owner);
      return { deleted: Number(res.changes) > 0, chartId };
    }
    return runInTransaction(() => {
      const now = nextTimestamp();
      const res = sqlite.prepare(`
        UPDATE readings SET deleted_at = ?, updated_at = ?
        WHERE chart_id = ? AND owner_id = ? AND deleted_at IS NULL
      `).run(now, now, chartId, owner);
      if (Number(res.changes) > 0) {
        sqlite.prepare(`
          UPDATE verifications SET deleted_at = ?, updated_at = ?
          WHERE chart_id = ? AND owner_id = ?
        `).run(now, now, chartId, owner);
        sqlite.prepare('DELETE FROM ai_interpretations WHERE chart_id = ? AND owner_id = ?').run(chartId, owner);
      }
      return { deleted: Number(res.changes) > 0, chartId };
    });
  };

  const importReadings = (items, ownerId = DEFAULT_OWNER) => {
    if (!Array.isArray(items)) {
      throw new Error('批量导入参数须为记录数组');
    }
    const owner = ownerId || DEFAULT_OWNER;
    const chartIds = [];
    let skipped = 0;

    runInTransaction(() => {
      for (const item of items) {
        const chart = item?.chart && item.chart.chartId ? item.chart : (item?.chartId && item.hexagrams ? item : null);
        if (!chart) {
          skipped++;
          continue;
        }
        if (!chart.createdAt && item.savedAt) {
          chart.createdAt = item.savedAt;
        }
        saveReading(chart, item.strategyVersionId ?? chart.strategy?.id, owner);
        chartIds.push(chart.chartId);

        if (item.verification && typeof item.verification === 'object') {
          upsertVerification(chart.chartId, item.verification, owner);
        } else if (item.verifyStatus || item.verifyNote) {
          const mappedOutcome = LEGACY_STATUS_MAP[item.verifyStatus] || 'pending';
          if (mappedOutcome !== 'pending' || String(item.verifyNote || '').trim()) {
            upsertVerification(chart.chartId, {
              outcome: mappedOutcome,
              userNotes: String(item.verifyNote || '').trim()
            }, owner);
          }
        }
      }
    });

    return { imported: chartIds.length, skipped, total: items.length, chartIds };
  };

  const getVerificationAnalytics = (ownerId = DEFAULT_OWNER) => {
    const owner = ownerId || DEFAULT_OWNER;
    const rows = sqlite.prepare(`
      SELECT
        r.chart_id, r.owner_id, r.created_at, r.mode, r.method, r.question,
        r.category_id, r.category_name, r.ben_name, r.bian_name,
        r.rule_summary, r.strategy_version_id,
        sp.version AS strategy_version, sp.name AS strategy_name,
        v.outcome, v.accuracy_score, v.timing_match, v.actual_event,
        v.feedback_tags_json, v.user_notes, v.updated_at
      FROM readings r
      LEFT JOIN verifications v ON v.chart_id = r.chart_id AND v.owner_id = r.owner_id AND v.deleted_at IS NULL
      LEFT JOIN strategy_profiles sp ON sp.id = r.strategy_version_id
      WHERE r.owner_id = ? AND r.deleted_at IS NULL
      ORDER BY COALESCE(v.updated_at, r.created_at) DESC
    `).all(owner);

    const agg = aggregateVerificationRows(rows, { includeOwner: false, caseLimit: 30 });
    const activeStrategy = getActiveStrategy(owner);
    return {
      ...agg,
      activeStrategy: activeStrategy ? { id: activeStrategy.id, version: activeStrategy.version, name: activeStrategy.name } : null
    };
  };

  const createOptimizationRun = ({
    triggerType = 'manual',
    analyzerMode = 'statistical',
    scopeType = 'self',
    targetScope = null,
    selectedUserIds = [],
    selectedChartIds = [],
    sampleCount = 0,
    metrics = {},
    diagnosisMarkdown = '',
    proposedConfig = {},
    diff = [],
    rationale = '',
    evidenceChartIds = [],
    appliedStrategyId = null,
    status = 'proposed',
    resolvedAt = null,
    ownerId = DEFAULT_OWNER
  }) => {
    const owner = ownerId || DEFAULT_OWNER;
    const normalizedScopeType = VALID_SCOPE_TYPES.has(scopeType) ? scopeType : 'self';
    const normalizedTargetScope = targetScope && VALID_TARGET_SCOPES.has(targetScope) ? targetScope : null;
    const now = nextTimestamp();
    const res = sqlite.prepare(`
      INSERT INTO optimization_runs (
        owner_id, trigger_type, analyzer_mode, scope_type, target_scope,
        selected_user_ids_json, selected_chart_ids_json,
        sample_count, metrics_json, diagnosis_markdown, proposed_config_json,
        diff_json, rationale, evidence_chart_ids_json, applied_strategy_id,
        status, created_at, resolved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      owner,
      triggerType,
      analyzerMode,
      normalizedScopeType,
      normalizedTargetScope,
      selectedUserIds && selectedUserIds.length ? JSON.stringify(selectedUserIds) : null,
      selectedChartIds && selectedChartIds.length ? JSON.stringify(selectedChartIds) : null,
      sampleCount,
      JSON.stringify(metrics),
      diagnosisMarkdown,
      JSON.stringify(proposedConfig),
      JSON.stringify(diff),
      rationale,
      JSON.stringify(evidenceChartIds),
      appliedStrategyId,
      status,
      now,
      resolvedAt
    );
    return formatOptimizationRow(sqlite.prepare('SELECT * FROM optimization_runs WHERE id = ?').get(res.lastInsertRowid));
  };

  const listOptimizationRuns = (limit = 30, ownerId = DEFAULT_OWNER) => {
    const owner = ownerId || DEFAULT_OWNER;
    const rows = sqlite.prepare("SELECT * FROM optimization_runs WHERE owner_id = ? AND scope_type = 'self' ORDER BY id DESC LIMIT ?")
      .all(owner, Math.max(1, Number(limit) || 30));
    return rows.map(formatOptimizationRow);
  };

  const listAdminOptimizationRuns = (limit = 50) => {
    const rows = sqlite.prepare(`
      SELECT o.*, u.username AS operator_username, u.display_name AS operator_display_name
      FROM optimization_runs o
      LEFT JOIN users u ON u.id = o.owner_id
      WHERE o.scope_type = 'admin_cohort'
      ORDER BY o.id DESC
      LIMIT ?
    `).all(Math.max(1, Math.min(200, Number(limit) || 50)));
    return rows.map(formatOptimizationRow);
  };

  const getOptimizationRun = (id, ownerId = null) => {
    const row = ownerId
      ? sqlite.prepare('SELECT * FROM optimization_runs WHERE id = ? AND owner_id = ?').get(Number(id), ownerId)
      : sqlite.prepare('SELECT * FROM optimization_runs WHERE id = ?').get(Number(id));
    return formatOptimizationRow(row);
  };

  const updateOptimizationRun = (id, patch = {}, ownerId = null) => {
    const current = getOptimizationRun(id, ownerId);
    if (!current) {
      throw new Error(`未找到优化提案 ID: ${id}`);
    }
    const sets = [];
    const params = [];
    const bindField = (col, val, isJson = false) => {
      sets.push(`${col} = ?`);
      params.push(isJson ? JSON.stringify(val) : val);
    };
    if (patch.status !== undefined) bindField('status', patch.status);
    if (patch.appliedStrategyId !== undefined) bindField('applied_strategy_id', patch.appliedStrategyId);
    if (patch.resolvedAt !== undefined) bindField('resolved_at', patch.resolvedAt);
    if (patch.targetScope !== undefined) bindField('target_scope', patch.targetScope);
    if (patch.selectedUserIds !== undefined) bindField('selected_user_ids_json', patch.selectedUserIds, true);
    if (patch.selectedChartIds !== undefined) bindField('selected_chart_ids_json', patch.selectedChartIds, true);
    if (patch.diagnosisMarkdown !== undefined) bindField('diagnosis_markdown', patch.diagnosisMarkdown);
    if (patch.proposedConfig !== undefined) bindField('proposed_config_json', patch.proposedConfig, true);
    if (patch.diff !== undefined) bindField('diff_json', patch.diff, true);
    if (patch.rationale !== undefined) bindField('rationale', patch.rationale);
    if (patch.evidenceChartIds !== undefined) bindField('evidence_chart_ids_json', patch.evidenceChartIds, true);
    if (patch.metrics !== undefined) bindField('metrics_json', patch.metrics, true);

    if (sets.length > 0) {
      params.push(current.id);
      sqlite.prepare(`UPDATE optimization_runs SET ${sets.join(', ')} WHERE id = ?`).run(...params);
    }
    return getOptimizationRun(current.id, ownerId);
  };

  const listAiConfigs = (ownerId = DEFAULT_OWNER) => {
    const owner = ownerId || DEFAULT_OWNER;
    const rows = sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ? AND deleted_at IS NULL ORDER BY is_active DESC, id ASC').all(owner);
    return rows.map((r) => formatAiConfigRow(r, false));
  };

  const getActiveAiConfig = ({ includeSecret = false, ownerId = DEFAULT_OWNER } = {}) => {
    const owner = ownerId || DEFAULT_OWNER;
    const row = sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ? AND deleted_at IS NULL AND is_active = 1 ORDER BY id DESC LIMIT 1').get(owner);
    return formatAiConfigRow(row, includeSecret);
  };

  const getAiConfigById = (id, { includeSecret = false, ownerId = null } = {}) => {
    const row = ownerId
      ? sqlite.prepare('SELECT * FROM ai_configs WHERE id = ? AND owner_id = ? AND deleted_at IS NULL').get(Number(id), ownerId)
      : sqlite.prepare('SELECT * FROM ai_configs WHERE id = ? AND deleted_at IS NULL').get(Number(id));
    return formatAiConfigRow(row, includeSecret);
  };

  const upsertAiConfig = (data, ownerId = DEFAULT_OWNER) => runInTransaction(() => {
    const owner = data.ownerId || ownerId || DEFAULT_OWNER;
    const name = String(data.name || '').trim();
    const provider = String(data.provider || '').trim();
    if (!name || !provider) {
      throw new Error('AI 配置必须提供名称（name）与服务商类型（provider）');
    }

    let existing = null;
    if (data.id) {
      existing = sqlite.prepare('SELECT * FROM ai_configs WHERE id = ? AND owner_id = ?').get(Number(data.id), owner);
      if (!existing) {
        throw new Error(`未找到 AI 配置 ID: ${data.id}`);
      }
    } else {
      existing = sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ? AND name = ?').get(owner, name);
    }

    const incomingKey = data.apiKey === undefined || data.apiKey === null ? '' : String(data.apiKey).trim();
    const isMaskedOrEmpty = !incomingKey || incomingKey.includes('****') || /^\*+$/.test(incomingKey);
    const finalApiKey = existing && isMaskedOrEmpty
      ? existing.api_key
      : (isMaskedOrEmpty ? '' : encryptSecret(incomingKey));

    const totalCount = Number(sqlite.prepare('SELECT COUNT(*) AS cnt FROM ai_configs WHERE owner_id = ? AND deleted_at IS NULL').get(owner).cnt);
    const shouldActivate = data.isActive === true
      || (data.isActive === undefined && (!existing || existing.deleted_at) && totalCount === 0);

    if (shouldActivate) {
      sqlite.prepare('UPDATE ai_configs SET is_active = 0 WHERE owner_id = ?').run(owner);
    }

    const now = nextTimestamp();
    const preset = PROVIDER_PRESETS[provider] || PROVIDER_PRESETS.custom;
    const baseUrl = String(data.baseUrl ?? existing?.base_url ?? '').trim();
    const model = String(data.model ?? existing?.model ?? '').trim();

    const rawCtx = data.contextWindow;
    const contextWindow = rawCtx !== undefined && rawCtx !== null && rawCtx !== '' && Number.isFinite(Number(rawCtx))
      ? Math.min(10485760, Math.max(4096, Math.round(Number(rawCtx))))
      : (existing && existing.context_window ? Number(existing.context_window) : (preset.defaultContextWindow ?? 1048576));

    const rawEffort = String(data.reasoningEffort || '').trim().toLowerCase();
    const reasoningEffort = VALID_REASONING_EFFORTS.has(rawEffort)
      ? rawEffort
      : (existing && VALID_REASONING_EFFORTS.has(existing.reasoning_effort)
        ? existing.reasoning_effort
        : (preset.defaultReasoningEffort || 'auto'));

    const hasExplicitTemp = data.temperature !== undefined && data.temperature !== null && data.temperature !== '' && Number.isFinite(Number(data.temperature));
    const temperature = hasExplicitTemp
      ? Math.min(2, Math.max(0, Number(data.temperature)))
      : (legacyTempNotNull ? (existing?.temperature ?? 0.4) : null);

    if (existing) {
      const nextActive = data.isActive === undefined
        ? (shouldActivate ? 1 : (existing.deleted_at ? 0 : existing.is_active))
        : (data.isActive ? 1 : 0);
      sqlite.prepare(`
        UPDATE ai_configs
        SET name = ?, provider = ?, base_url = ?, api_key = ?, model = ?,
            temperature = ?, context_window = ?,
            reasoning_effort = ?, is_active = ?, updated_at = ?, deleted_at = NULL
        WHERE id = ? AND owner_id = ?
      `).run(
        name,
        provider,
        baseUrl,
        finalApiKey,
        model,
        temperature,
        contextWindow,
        reasoningEffort,
        nextActive,
        now,
        existing.id,
        owner
      );
      return getAiConfigById(existing.id, { includeSecret: false, ownerId: owner });
    }

    const res = sqlite.prepare(`
      INSERT INTO ai_configs (
        owner_id, name, provider, base_url, api_key, model,
        temperature, max_tokens, context_window, max_output_tokens,
        reasoning_effort, is_active, created_at, updated_at, deleted_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, ?, ?, ?, NULL)
    `).run(
      owner,
      name,
      provider,
      baseUrl,
      finalApiKey,
      model,
      temperature,
      contextWindow,
      reasoningEffort,
      shouldActivate ? 1 : 0,
      now,
      now
    );

    return getAiConfigById(res.lastInsertRowid, { includeSecret: false, ownerId: owner });
  });

  const activateAiConfig = (id, ownerId = DEFAULT_OWNER) => runInTransaction(() => {
    const owner = ownerId || DEFAULT_OWNER;
    const target = sqlite.prepare('SELECT id FROM ai_configs WHERE id = ? AND owner_id = ? AND deleted_at IS NULL').get(Number(id), owner);
    if (!target) {
      throw new Error(`未找到 AI 配置 ID: ${id}`);
    }
    const now = nextTimestamp();
    sqlite.prepare('UPDATE ai_configs SET is_active = 0 WHERE owner_id = ?').run(owner);
    sqlite.prepare('UPDATE ai_configs SET is_active = 1, updated_at = ? WHERE id = ? AND owner_id = ?').run(now, Number(id), owner);
    return getAiConfigById(id, { includeSecret: false, ownerId: owner });
  });

  const deleteAiConfig = (id, ownerId = DEFAULT_OWNER, { soft = true } = {}) => {
    const owner = ownerId || DEFAULT_OWNER;
    if (!soft) {
      const res = sqlite.prepare('DELETE FROM ai_configs WHERE id = ? AND owner_id = ?').run(Number(id), owner);
      return { deleted: Number(res.changes) > 0, id: Number(id) };
    }
    const now = nextTimestamp();
    const res = sqlite.prepare(`
      UPDATE ai_configs SET deleted_at = ?, is_active = 0, updated_at = ?
      WHERE id = ? AND owner_id = ? AND deleted_at IS NULL
    `).run(now, now, Number(id), owner);
    return { deleted: Number(res.changes) > 0, id: Number(id) };
  };

  // ==================== 全站注册策略、邀请码与账号会话管理 ====================

  const getAuthPolicy = () => {
    const defaults = getDefaultAuthPolicy();
    const row = sqlite.prepare("SELECT value_json FROM system_settings WHERE key = 'auth_policy'").get();
    if (!row) return defaults;
    return normalizeAuthPolicy(JSON.parse(row.value_json), defaults);
  };

  const updateAuthPolicy = (patch = {}, updatedBy = null) => runInTransaction(() => {
    const nextPolicy = normalizeAuthPolicy(patch, getAuthPolicy());
    const now = nextTimestamp();
    sqlite.prepare(`
      INSERT INTO system_settings (key, value_json, updated_by, updated_at)
      VALUES ('auth_policy', ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        value_json = excluded.value_json,
        updated_by = excluded.updated_by,
        updated_at = excluded.updated_at
    `).run(JSON.stringify(nextPolicy), updatedBy || null, now);
    return nextPolicy;
  });

  const loadUsagesMap = (invitationIds) => {
    const map = new Map();
    if (!invitationIds || invitationIds.length === 0) return map;
    const rows = sqlite.prepare(`
      SELECT iu.*, COALESCE(u.display_name, iu.username) AS display_name
      FROM invitation_usages iu
      LEFT JOIN users u ON u.id = iu.user_id
      WHERE iu.invitation_id IN (${invitationIds.map(() => '?').join(',')})
      ORDER BY iu.id DESC
    `).all(...invitationIds);
    for (const r of rows) {
      if (!map.has(r.invitation_id)) map.set(r.invitation_id, []);
      map.get(r.invitation_id).push({
        id: Number(r.id),
        userId: r.user_id,
        username: r.username,
        displayName: r.display_name || r.username,
        usedAt: r.used_at
      });
    }
    return map;
  };

  const getInvitationById = (id) => {
    const row = sqlite.prepare(`
      SELECT i.*, COALESCE(u.display_name, u.username) AS created_by_name
      FROM invitations i
      LEFT JOIN users u ON u.id = i.created_by
      WHERE i.id = ?
    `).get(id);
    if (!row) return null;
    const usages = loadUsagesMap([row.id]).get(row.id) || [];
    return formatInvitationRow(row, usages);
  };

  const inspectInvitation = (code, email = null) => {
    const normalized = String(code || '').trim().toUpperCase();
    if (!normalized) return null;
    const row = sqlite.prepare(`
      SELECT i.*, COALESCE(u.display_name, u.username) AS created_by_name
      FROM invitations i
      LEFT JOIN users u ON u.id = i.created_by
      WHERE UPPER(i.code) = ?
      LIMIT 1
    `).get(normalized);
    if (!row) {
      return {
        id: null,
        code: normalized,
        valid: false,
        reason: '邀请码不存在',
        autoApprove: false,
        role: 'user',
        inviterName: null,
        boundEmail: null,
        remainingUses: 0,
        expiresAt: null
      };
    }
    const formatted = formatInvitationRow(row, []);
    let valid = formatted.effectiveStatus === 'active';
    let reason = '';
    if (formatted.effectiveStatus === 'revoked') reason = '该邀请码已被吊销';
    else if (formatted.effectiveStatus === 'expired') reason = '该邀请码已过期';
    else if (formatted.effectiveStatus === 'exhausted') reason = '该邀请码已达到使用次数上限';
    if (valid && email !== null && formatted.boundEmail) {
      const cleanEmail = String(email || '').trim().toLowerCase();
      if (!cleanEmail || cleanEmail !== formatted.boundEmail.toLowerCase()) {
        valid = false;
        reason = '该邀请码已限定绑定邮箱，请使用指定邮箱注册';
      }
    }
    return {
      id: formatted.id,
      code: formatted.code,
      valid,
      reason,
      autoApprove: formatted.autoApprove,
      role: formatted.role,
      createdBy: formatted.createdBy,
      createdByRole: formatted.createdByRole,
      inviterName: formatted.createdByName,
      boundEmail: formatted.boundEmail,
      remainingUses: formatted.remainingUses,
      expiresAt: formatted.expiresAt
    };
  };

  const createInvitations = ({
    createdBy,
    createdByRole = 'admin',
    count = 1,
    prefix = 'YJ',
    role = 'user',
    autoApprove = true,
    maxUses = 1,
    expiresInDays = null,
    boundEmail = null,
    note = ''
  }) => runInTransaction(() => {
    const total = Number(count);
    if (!Number.isInteger(total) || total < 1 || total > 20) {
      throw new Error('单次生成邀请码数量须在 1~20 之间');
    }
    const safeCreatorRole = VALID_ROLES.has(createdByRole) ? createdByRole : 'admin';
    const assignedRole = safeCreatorRole === 'admin' ? role : 'user';
    if (!VALID_ROLES.has(assignedRole)) {
      throw new Error('无效的邀请角色（仅支持 user 或 admin）');
    }
    const parsedMaxUses = maxUses === undefined || maxUses === null || maxUses === '' ? 1 : Number(maxUses);
    if (!Number.isInteger(parsedMaxUses) || parsedMaxUses < 0 || parsedMaxUses > 10000) {
      throw new Error('邀请码使用次数上限须为 0~10000 的整数（0 表示不限）');
    }
    const cleanEmail = boundEmail && String(boundEmail).trim() ? String(boundEmail).trim().toLowerCase() : null;
    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new Error('限定邮箱格式不正确');
    }
    let expiresAt = null;
    if (expiresInDays !== undefined && expiresInDays !== null && expiresInDays !== '' && Number(expiresInDays) !== 0) {
      const days = Number(expiresInDays);
      if (!Number.isFinite(days) || days < 0 || days > 3650) {
        throw new Error('有效期天数须为 0~3650 之间的数字（0 表示永久有效）');
      }
      expiresAt = new Date(Date.now() + days * 86400000).toISOString();
    }
    const cleanNote = String(note || '').trim().slice(0, 200);
    const createdIds = [];
    for (let i = 0; i < total; i++) {
      let code = generateInviteCode(prefix);
      while (sqlite.prepare('SELECT id FROM invitations WHERE UPPER(code) = ?').get(code)) {
        code = generateInviteCode(prefix);
      }
      const id = `inv_${randomBytes(10).toString('hex')}`;
      const now = nextTimestamp();
      sqlite.prepare(`
        INSERT INTO invitations (
          id, code, created_by, created_by_role, role, auto_approve, max_uses,
          used_count, bound_email, note, status, expires_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 'active', ?, ?, ?)
      `).run(
        id,
        code,
        String(createdBy || 'cli'),
        safeCreatorRole,
        assignedRole,
        autoApprove ? 1 : 0,
        parsedMaxUses,
        cleanEmail,
        cleanNote,
        expiresAt,
        now,
        now
      );
      createdIds.push(id);
    }
    return createdIds.map((id) => getInvitationById(id));
  });

  const listInvitationsAdmin = ({ status, search, createdBy } = {}) => {
    const nowMs = Date.now();
    const rows = sqlite.prepare(`
      SELECT i.*, COALESCE(u.display_name, u.username) AS created_by_name
      FROM invitations i
      LEFT JOIN users u ON u.id = i.created_by
      ORDER BY i.created_at DESC
    `).all();
    const usagesMap = loadUsagesMap(rows.map((r) => r.id));
    const allItems = rows.map((r) => formatInvitationRow(r, usagesMap.get(r.id) || [], nowMs));
    const activeCount = allItems.filter((item) => item.effectiveStatus === 'active').length;
    const kw = String(search || '').trim().toLowerCase();
    const creatorFilter = String(createdBy || '').trim();
    const statusFilter = String(status || '').trim().toLowerCase();
    const filtered = allItems.filter((item) => {
      if (statusFilter && statusFilter !== 'all' && item.effectiveStatus !== statusFilter) return false;
      if (creatorFilter && item.createdBy !== creatorFilter) return false;
      if (kw) {
        const hay = `${item.code} ${item.note} ${item.boundEmail || ''} ${item.createdByName || ''} ${item.createdBy}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });
    return { total: filtered.length, activeCount, items: filtered };
  };

  const updateInvitationAdmin = (id, patch = {}) => runInTransaction(() => {
    const current = sqlite.prepare('SELECT * FROM invitations WHERE id = ?').get(id);
    if (!current) {
      throw new Error(`未找到邀请码 ID: ${id}`);
    }
    const sets = [];
    const params = [];
    if (patch.status !== undefined) {
      if (!VALID_INVITE_STATUSES.has(patch.status)) {
        throw new Error('无效的邀请码状态（仅支持 active 或 revoked）');
      }
      sets.push('status = ?');
      params.push(patch.status);
    }
    if (patch.role !== undefined) {
      if (!VALID_ROLES.has(patch.role)) {
        throw new Error('无效的邀请角色（仅支持 user 或 admin）');
      }
      sets.push('role = ?');
      params.push(current.created_by_role === 'admin' ? patch.role : 'user');
    }
    if (patch.autoApprove !== undefined) {
      sets.push('auto_approve = ?');
      params.push(patch.autoApprove ? 1 : 0);
    }
    if (patch.maxUses !== undefined) {
      const parsedMax = Number(patch.maxUses);
      if (!Number.isInteger(parsedMax) || parsedMax < 0 || parsedMax > 10000) {
        throw new Error('邀请码使用次数上限须为 0~10000 的整数');
      }
      sets.push('max_uses = ?');
      params.push(parsedMax);
    }
    if (patch.expiresInDays !== undefined) {
      if (patch.expiresInDays === null || patch.expiresInDays === '' || Number(patch.expiresInDays) === 0) {
        sets.push('expires_at = NULL');
      } else {
        const days = Number(patch.expiresInDays);
        if (!Number.isFinite(days) || days < 0 || days > 3650) {
          throw new Error('有效期天数须为 0~3650 之间的数字');
        }
        sets.push('expires_at = ?');
        params.push(new Date(Date.now() + days * 86400000).toISOString());
      }
    }
    if (patch.note !== undefined) {
      sets.push('note = ?');
      params.push(String(patch.note || '').trim().slice(0, 200));
    }
    if (sets.length > 0) {
      sets.push('updated_at = ?');
      params.push(nextTimestamp(), id);
      sqlite.prepare(`UPDATE invitations SET ${sets.join(', ')} WHERE id = ?`).run(...params);
    }
    return getInvitationById(id);
  });

  const deleteInvitationAdmin = (id) => runInTransaction(() => {
    const current = sqlite.prepare('SELECT id, code FROM invitations WHERE id = ?').get(id);
    if (!current) {
      throw new Error(`未找到邀请码 ID: ${id}`);
    }
    sqlite.prepare('DELETE FROM invitation_usages WHERE invitation_id = ?').run(id);
    sqlite.prepare('DELETE FROM invitations WHERE id = ?').run(id);
    return { deleted: true, id, code: current.code };
  });

  const listInvitedUsersBy = (inviterId) => {
    const rows = sqlite.prepare(`
      SELECT id, username, display_name, status, invite_code, created_at
      FROM users
      WHERE invited_by = ?
      ORDER BY created_at DESC
    `).all(inviterId);
    return rows.map((r) => ({
      id: r.id,
      username: r.username,
      displayName: r.display_name,
      status: VALID_USER_STATUSES.has(r.status) ? r.status : 'active',
      inviteCode: r.invite_code ?? null,
      createdAt: r.created_at
    }));
  };

  const getAccountInvitesOverview = (userId, userRole = 'user') => {
    const policy = getAuthPolicy();
    const isAdmin = userRole === 'admin';
    const rows = sqlite.prepare(`
      SELECT i.*, COALESCE(u.display_name, u.username) AS created_by_name
      FROM invitations i
      LEFT JOIN users u ON u.id = i.created_by
      WHERE i.created_by = ?
      ORDER BY i.created_at DESC
    `).all(userId);
    const usagesMap = loadUsagesMap(rows.map((r) => r.id));
    const items = rows.map((r) => formatInvitationRow(r, usagesMap.get(r.id) || []));
    const createdCount = items.length;
    const allowed = isAdmin || policy.allowUserInvite;
    const quota = isAdmin ? Math.max(policy.userInviteQuota, 999) : policy.userInviteQuota;
    const remainingQuota = allowed ? Math.max(0, quota - createdCount) : 0;
    return {
      allowed,
      quota,
      createdCount,
      remainingQuota,
      autoApprove: policy.userInviteAutoApprove,
      items,
      invitedUsers: listInvitedUsersBy(userId)
    };
  };

  const createAccountInvite = (userId, userRole = 'user', { maxUses = 1, expiresInDays = null, note = '' } = {}) => runInTransaction(() => {
    const policy = getAuthPolicy();
    const isAdmin = userRole === 'admin';
    if (!isAdmin && !policy.allowUserInvite) {
      const err = new Error('管理员当前未开放普通用户邀请功能');
      err.statusCode = 403;
      throw err;
    }
    const createdCount = Number(sqlite.prepare('SELECT COUNT(*) AS cnt FROM invitations WHERE created_by = ?').get(userId).cnt);
    const quota = isAdmin ? Math.max(policy.userInviteQuota, 999) : policy.userInviteQuota;
    if (!isAdmin && createdCount >= quota) {
      throw new Error(`已达到个人邀请码配额上限（${quota} 个）`);
    }
    const parsedMax = maxUses === undefined || maxUses === null || maxUses === '' ? 1 : Number(maxUses);
    if (!Number.isInteger(parsedMax) || parsedMax < 1 || parsedMax > 10) {
      throw new Error('个人邀请码单码使用次数须在 1~10 次之间');
    }
    const [invite] = createInvitations({
      createdBy: userId,
      createdByRole: isAdmin ? 'admin' : 'user',
      count: 1,
      prefix: 'YJ',
      role: 'user',
      autoApprove: policy.userInviteAutoApprove,
      maxUses: parsedMax,
      expiresInDays,
      note
    });
    const remainingQuota = Math.max(0, quota - (createdCount + 1));
    return { invite, remainingQuota };
  });

  const revokeAccountInvite = (userId, inviteId) => runInTransaction(() => {
    const row = sqlite.prepare(`
      SELECT i.*, COALESCE(u.display_name, u.username) AS created_by_name
      FROM invitations i
      LEFT JOIN users u ON u.id = i.created_by
      WHERE i.id = ? AND i.created_by = ?
    `).get(inviteId, userId);
    if (!row) {
      throw new Error(`未找到该邀请码或无权操作: ${inviteId}`);
    }
    const usages = loadUsagesMap([row.id]).get(row.id) || [];
    if (Number(row.used_count || 0) > 0) {
      const now = nextTimestamp();
      sqlite.prepare("UPDATE invitations SET status = 'revoked', updated_at = ? WHERE id = ?").run(now, inviteId);
      return { invite: getInvitationById(inviteId), deletedUnused: false };
    }
    const snapshot = formatInvitationRow({ ...row, status: 'revoked' }, usages);
    sqlite.prepare('DELETE FROM invitations WHERE id = ?').run(inviteId);
    return { invite: snapshot, deletedUnused: true };
  });

  const createUser = ({
    username,
    email = null,
    displayName = '',
    passwordHash,
    role = 'user',
    status = 'active',
    bio = '',
    invitedBy = null,
    inviteCode = null,
    registerNote = '',
    reviewedBy = null,
    reviewedAt = null,
    reviewNote = ''
  }) => runInTransaction(() => {
    const cleanUsername = String(username || '').trim();
    const cleanEmail = email && String(email).trim() ? String(email).trim().toLowerCase() : null;
    const cleanDisplayName = String(displayName || '').trim() || cleanUsername;
    const cleanRole = VALID_ROLES.has(role) ? role : 'user';
    const cleanStatus = VALID_USER_STATUSES.has(status) ? status : 'active';
    if (!cleanUsername) {
      throw new Error('用户名不能为空');
    }
    const dupUser = sqlite.prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)').get(cleanUsername);
    if (dupUser) {
      throw new Error('该用户名已被注册');
    }
    if (cleanEmail) {
      const dupEmail = sqlite.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?)').get(cleanEmail);
      if (dupEmail) {
        throw new Error('该邮箱已被注册');
      }
    }

    const id = `usr_${randomBytes(12).toString('hex')}`;
    const now = nextTimestamp();
    sqlite.prepare(`
      INSERT INTO users (
        id, username, email, display_name, password_hash, role, status,
        bio, invited_by, invite_code, register_note, reviewed_by, reviewed_at,
        review_note, last_login_at, login_count, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?)
    `).run(
      id,
      cleanUsername,
      cleanEmail,
      cleanDisplayName,
      passwordHash,
      cleanRole,
      cleanStatus,
      String(bio || '').trim().slice(0, 500),
      invitedBy || null,
      inviteCode || null,
      String(registerNote || '').trim().slice(0, 500),
      reviewedBy || null,
      reviewedAt || null,
      String(reviewNote || '').trim().slice(0, 500),
      now,
      now
    );

    ensureOwnerBaselineStrategy(id);
    return getUserById(id);
  });

  const registerUserWithPolicy = ({
    username,
    email = null,
    displayName = '',
    passwordHash,
    inviteCode = '',
    registerNote = '',
    auditMeta = null
  }) => runInTransaction(() => {
    const policy = getAuthPolicy();
    if (policy.registrationMode === 'closed') {
      const err = new Error('系统当前暂停开放注册，请联系管理员');
      err.statusCode = 403;
      err.code = 'REGISTRATION_CLOSED';
      throw err;
    }

    const cleanEmail = email && String(email).trim() ? String(email).trim().toLowerCase() : null;
    if (policy.requireEmailOnRegister && !cleanEmail) {
      throw new Error('系统要求注册时必须填写邮箱');
    }

    const cleanCode = String(inviteCode || '').trim().toUpperCase();
    const cleanNote = String(registerNote || '').trim().slice(0, 500);

    if (policy.registrationMode === 'invite_only' && !cleanCode) {
      throw new Error('当前系统仅限凭邀请码注册，请填写有效邀请码');
    }

    let redeemedInvite = null;
    if (cleanCode) {
      const check = inspectInvitation(cleanCode, cleanEmail || '');
      if (!check || !check.valid) {
        throw new Error(check?.reason || '邀请码无效');
      }
      const now = nextTimestamp();
      const upd = sqlite.prepare(`
        UPDATE invitations
        SET used_count = used_count + 1, updated_at = ?
        WHERE id = ? AND status = 'active' AND (max_uses = 0 OR used_count < max_uses)
      `).run(now, check.id);
      if (Number(upd.changes) !== 1) {
        throw new Error('该邀请码已达到使用次数上限或已失效');
      }
      redeemedInvite = check;
    }

    const assignedRole = redeemedInvite && redeemedInvite.createdByRole === 'admin' && VALID_ROLES.has(redeemedInvite.role)
      ? redeemedInvite.role
      : 'user';
    const initialStatus = policy.registrationMode === 'open' || (redeemedInvite && redeemedInvite.autoApprove === true)
      ? 'active'
      : 'pending';

    if (initialStatus === 'pending' && policy.requireReasonOnApproval && !cleanNote) {
      throw new Error('当前注册需管理员审核，请填写申请说明');
    }

    const user = createUser({
      username,
      email: cleanEmail,
      displayName: displayName || username,
      passwordHash,
      role: assignedRole,
      status: initialStatus,
      invitedBy: redeemedInvite?.createdBy || null,
      inviteCode: redeemedInvite?.code || null,
      registerNote: cleanNote
    });

    if (redeemedInvite) {
      const usedAt = nextTimestamp();
      sqlite.prepare(`
        INSERT INTO invitation_usages (invitation_id, code, user_id, username, used_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(redeemedInvite.id, redeemedInvite.code, user.id, user.username, usedAt);
      recordAuditLog({
        actorId: user.id,
        actorUsername: user.username,
        action: 'invite.redeem',
        targetType: 'invitation',
        targetId: redeemedInvite.id,
        ip: auditMeta?.ip || null,
        requestId: auditMeta?.requestId || null,
        detail: {
          code: redeemedInvite.code,
          inviterId: redeemedInvite.createdBy,
          assignedRole,
          autoApproved: initialStatus === 'active'
        }
      });
    }

    return { user, invite: redeemedInvite, policy };
  });

  const recordUserLogin = (userId) => {
    const now = nextTimestamp();
    sqlite.prepare(`
      UPDATE users
      SET last_login_at = ?, login_count = COALESCE(login_count, 0) + 1
      WHERE id = ?
    `).run(now, userId);
  };

  const findUserByAccount = (account) => {
    const key = String(account || '').trim();
    if (!key) return null;
    const row = sqlite.prepare(`${USER_WITH_REFS_SELECT} WHERE LOWER(u.username) = LOWER(?) OR LOWER(u.email) = LOWER(?) LIMIT 1`).get(key, key);
    return formatUserRow(row, true);
  };

  const getUserById = (userId, { includePasswordHash = false } = {}) => {
    const row = sqlite.prepare(`${USER_WITH_REFS_SELECT} WHERE u.id = ?`).get(userId);
    return formatUserRow(row, includePasswordHash);
  };

  const getUserAccountStats = (userId, userRole = 'user') => {
    const readingRow = sqlite.prepare(`
      SELECT
        COUNT(r.chart_id) AS readings_count,
        SUM(CASE WHEN v.outcome IN ('accurate', 'partial', 'inaccurate') THEN 1 ELSE 0 END) AS verified_count,
        SUM(CASE WHEN v.outcome = 'accurate' THEN 1 ELSE 0 END) AS accurate_count,
        SUM(CASE WHEN v.outcome = 'partial' THEN 1 ELSE 0 END) AS partial_count
      FROM readings r
      LEFT JOIN verifications v ON v.chart_id = r.chart_id AND v.owner_id = r.owner_id AND v.deleted_at IS NULL
      WHERE r.owner_id = ? AND r.deleted_at IS NULL
    `).get(userId);
    const invRow = sqlite.prepare(`
      SELECT COUNT(*) AS created_count, COALESCE(SUM(used_count), 0) AS used_total
      FROM invitations
      WHERE created_by = ?
    `).get(userId);
    const activeStrat = getActiveStrategy(userId);
    const policy = getAuthPolicy();
    const isAdmin = userRole === 'admin';
    const inviteCreatedCount = Number(invRow?.created_count || 0);
    const quota = isAdmin ? Math.max(policy.userInviteQuota, 999) : policy.userInviteQuota;
    const inviteQuotaRemaining = (isAdmin || policy.allowUserInvite) ? Math.max(0, quota - inviteCreatedCount) : 0;
    const verifiedCount = Number(readingRow?.verified_count || 0);
    const accurateCount = Number(readingRow?.accurate_count || 0);
    const partialCount = Number(readingRow?.partial_count || 0);
    return {
      readingsCount: Number(readingRow?.readings_count || 0),
      verifiedCount,
      accuracyRate: verifiedCount > 0
        ? Math.round(((accurateCount + partialCount * 0.5) / verifiedCount) * 10000) / 10000
        : 0,
      activeStrategyVersion: activeStrat?.version ?? 1,
      inviteCreatedCount,
      inviteUsedTotal: Number(invRow?.used_total || 0),
      inviteQuotaRemaining
    };
  };

  const updateUserProfile = (userId, { displayName, email, bio, passwordHash } = {}) => runInTransaction(() => {
    const current = sqlite.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!current) {
      throw new Error(`未找到用户账号: ${userId}`);
    }
    const sets = [];
    const params = [];
    if (displayName !== undefined) {
      const trimmed = String(displayName || '').trim();
      if (!trimmed) throw new Error('昵称不能为空');
      sets.push('display_name = ?');
      params.push(trimmed);
    }
    if (email !== undefined) {
      const cleanEmail = email && String(email).trim() ? String(email).trim().toLowerCase() : null;
      if (cleanEmail) {
        const dup = sqlite.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?) AND id != ?').get(cleanEmail, userId);
        if (dup) throw new Error('该邮箱已被其他账号使用');
      }
      sets.push('email = ?');
      params.push(cleanEmail);
    }
    if (bio !== undefined) {
      sets.push('bio = ?');
      params.push(String(bio || '').trim().slice(0, 500));
    }
    if (passwordHash !== undefined) {
      sets.push('password_hash = ?');
      params.push(passwordHash);
    }
    if (sets.length > 0) {
      sets.push('updated_at = ?');
      params.push(nextTimestamp(), userId);
      sqlite.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...params);
    }
    return getUserById(userId);
  });

  const createSession = (userId, { tokenHash, deviceLabel = '', ttlDays = 30, ip = '', userAgent = '' }) => {
    const id = `sess_${randomBytes(10).toString('hex')}`;
    const nowMs = Date.now();
    const createdAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + Math.max(1, Number(ttlDays) || 30) * 86400000).toISOString();
    const safeDevice = String(deviceLabel || '').slice(0, 120);
    const safeIp = String(ip || '').slice(0, 64);
    const safeUa = String(userAgent || '').slice(0, 240);
    sqlite.prepare(`
      INSERT INTO sessions (token_hash, id, user_id, device_label, ip, user_agent, last_seen_at, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(tokenHash, id, userId, safeDevice, safeIp, safeUa, createdAt, expiresAt, createdAt);
    return { id, userId, deviceLabel: safeDevice, ip: safeIp, userAgent: safeUa, lastSeenAt: createdAt, expiresAt, createdAt };
  };

  const getSessionUser = (token) => {
    if (!token) return null;
    const tokenHash = hashToken(token);
    const row = sqlite.prepare(`
      SELECT u.*,
        COALESCE(inv.display_name, inv.username) AS inviter_name,
        COALESCE(rev.display_name, rev.username) AS reviewer_name,
        s.expires_at, s.last_seen_at
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      LEFT JOIN users inv ON inv.id = u.invited_by
      LEFT JOIN users rev ON rev.id = u.reviewed_by
      WHERE s.token_hash = ?
    `).get(tokenHash);
    if (!row) return null;
    const nowMs = Date.now();
    if (Date.parse(row.expires_at) <= nowMs) {
      sqlite.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
      return null;
    }
    if (row.status && row.status !== 'active') {
      sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.id);
      return null;
    }
    const lastSeenMs = row.last_seen_at ? Date.parse(row.last_seen_at) : 0;
    if (!lastSeenMs || nowMs - lastSeenMs > 30000) {
      sqlite.prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?').run(new Date(nowMs).toISOString(), tokenHash);
    }
    return formatUserRow(row, false);
  };

  const deleteSession = (token) => {
    if (!token) return { deleted: false };
    const res = sqlite.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
    return { deleted: Number(res.changes) > 0 };
  };

  const listUserSessions = (userId, currentTokenHash = null) => {
    const nowIso = new Date().toISOString();
    const rows = sqlite.prepare(`
      SELECT id, token_hash, device_label, ip, user_agent, created_at, last_seen_at, expires_at
      FROM sessions
      WHERE user_id = ? AND expires_at > ?
      ORDER BY COALESCE(last_seen_at, created_at) DESC, created_at DESC
    `).all(userId, nowIso);
    return rows.map((row) => ({
      id: row.id,
      deviceLabel: row.device_label || 'web',
      ip: row.ip || '',
      userAgent: row.user_agent || '',
      createdAt: row.created_at,
      lastSeenAt: row.last_seen_at || row.created_at,
      expiresAt: row.expires_at,
      isCurrent: Boolean(currentTokenHash && row.token_hash === currentTokenHash)
    }));
  };

  const revokeUserSession = (userId, sessionId) => {
    const sid = String(sessionId || '').trim();
    if (!sid) return { ok: true, revoked: false };
    const res = sqlite.prepare('DELETE FROM sessions WHERE user_id = ? AND id = ?').run(userId, sid);
    return { ok: true, revoked: Number(res.changes) > 0 };
  };

  const revokeOtherUserSessions = (userId, currentTokenHash) => {
    const res = sqlite.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(userId, currentTokenHash);
    return Number(res.changes);
  };

  const revokeAllUserSessions = (userId) => {
    const res = sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    return Number(res.changes);
  };

  const purgeExpiredSessions = () => {
    const res = sqlite.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(new Date().toISOString());
    return Number(res.changes);
  };

  const importAccountBundle = (userId, bundle = {}) => runInTransaction(() => {
    const owner = userId || DEFAULT_OWNER;
    ensureOwnerBaselineStrategy(owner);
    const src = (bundle?.readings || bundle?.verifications || bundle?.interpretations || bundle?.strategies)
      ? bundle
      : (bundle?.bundle || bundle?.data || {});
    const now = nextTimestamp();

    let importedStrategies = 0;
    const stratIdMap = new Map();
    const stratVerMap = new Map();
    const baseline = sqlite.prepare('SELECT id FROM strategy_profiles WHERE owner_id = ? ORDER BY version ASC LIMIT 1').get(owner);
    let maxVer = Number(sqlite.prepare('SELECT COALESCE(MAX(version), 1) AS mv FROM strategy_profiles WHERE owner_id = ?').get(owner).mv);
    const existingConfigs = new Map(
      sqlite.prepare('SELECT id, version, config_json FROM strategy_profiles WHERE owner_id = ?').all(owner).map((r) => [r.config_json, Number(r.id)])
    );

    for (const s of Array.isArray(src.strategies) ? src.strategies : []) {
      if (!s || !s.config || typeof s.config !== 'object') continue;
      const cfgJson = JSON.stringify(s.config);
      const matchedId = existingConfigs.get(cfgJson);
      if (matchedId) {
        if (s.id !== undefined) stratIdMap.set(Number(s.id), matchedId);
        if (s.version !== undefined) stratVerMap.set(Number(s.version), matchedId);
        continue;
      }
      maxVer += 1;
      const res = sqlite.prepare(`
        INSERT INTO strategy_profiles (
          owner_id, version, name, is_active, parent_version_id, config_json,
          change_summary, rationale, evidence_chart_ids_json, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        owner,
        maxVer,
        String(s.name || `导入策略 v${maxVer}`),
        Number(baseline.id),
        cfgJson,
        String(s.changeSummary || ''),
        String(s.rationale || ''),
        JSON.stringify(Array.isArray(s.evidenceChartIds) ? s.evidenceChartIds : []),
        String(s.createdBy || 'import'),
        s.createdAt || now,
        now
      );
      const newId = Number(res.lastInsertRowid);
      existingConfigs.set(cfgJson, newId);
      if (s.id !== undefined) stratIdMap.set(Number(s.id), newId);
      if (s.version !== undefined) stratVerMap.set(Number(s.version), newId);
      importedStrategies++;
    }

    let importedReadings = 0;
    let importedVerifications = 0;
    const verifiedChartIds = new Set();

    for (const item of Array.isArray(src.readings) ? src.readings : []) {
      const chart = item?.chart && item.chart.chartId ? item.chart : (item?.chartId && item?.hexagrams ? item : null);
      if (!chart) continue;
      const existing = sqlite.prepare('SELECT owner_id FROM readings WHERE chart_id = ?').get(chart.chartId);
      if (existing && existing.owner_id !== owner) continue;
      const mappedSid = (item.strategyVersionId !== undefined && stratIdMap.get(Number(item.strategyVersionId)))
        || (item.strategyVersion !== undefined && stratVerMap.get(Number(item.strategyVersion)))
        || Number(baseline.id);
      saveReading(chart, mappedSid, owner);
      importedReadings++;
      if (item.verification && typeof item.verification === 'object') {
        upsertVerification(chart.chartId, item.verification, owner);
        verifiedChartIds.add(chart.chartId);
        importedVerifications++;
      }
    }

    for (const v of Array.isArray(src.verifications) ? src.verifications : []) {
      const chartId = String(v?.chartId || '').trim();
      if (!chartId) continue;
      const exists = sqlite.prepare('SELECT chart_id FROM readings WHERE chart_id = ? AND owner_id = ? AND deleted_at IS NULL').get(chartId, owner);
      if (!exists) continue;
      upsertVerification(chartId, v, owner);
      if (!verifiedChartIds.has(chartId)) {
        verifiedChartIds.add(chartId);
        importedVerifications++;
      }
    }

    let importedInterpretations = 0;
    for (const item of Array.isArray(src.interpretations) ? src.interpretations : []) {
      const chartId = String(item?.chartId || '').trim();
      const role = String(item?.role || '').trim();
      if (!chartId || !role || item.content === undefined) continue;
      const parent = sqlite.prepare('SELECT chart_id FROM readings WHERE chart_id = ? AND owner_id = ? AND deleted_at IS NULL').get(chartId, owner);
      if (!parent) continue;
      const createdAt = item.createdAt || now;
      const clientUid = item.clientUid || `${chartId}:${role}:${createdAt}`;
      const dup = sqlite.prepare(`
        SELECT id FROM ai_interpretations
        WHERE owner_id = ? AND (client_uid = ? OR (chart_id = ? AND role = ? AND created_at = ?))
        LIMIT 1
      `).get(owner, clientUid, chartId, role, createdAt);
      if (dup) continue;
      const mappedSid = (item.strategyVersionId !== undefined && stratIdMap.get(Number(item.strategyVersionId)))
        || (item.strategyVersion !== undefined && stratVerMap.get(Number(item.strategyVersion)))
        || null;
      sqlite.prepare(`
        INSERT INTO ai_interpretations (
          owner_id, client_uid, chart_id, role, content, provider_name, model,
          strategy_version_id, prompt_snapshot, usage_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        owner,
        clientUid,
        chartId,
        role,
        String(item.content),
        String(item.providerName || ''),
        String(item.model || ''),
        mappedSid,
        item.promptSnapshot ?? null,
        item.usage ? JSON.stringify(item.usage) : null,
        createdAt
      );
      importedInterpretations++;
    }

    return {
      readings: importedReadings,
      verifications: importedVerifications,
      interpretations: importedInterpretations,
      strategies: importedStrategies
    };
  });

  const clearUserData = (userId, { includeStrategies = false } = {}) => runInTransaction(() => {
    // 清空后只保留标识与删除时间，不保留问题、解读或验卦内容。
    sqlite.prepare(`INSERT OR REPLACE INTO cleared_readings(owner_id, chart_id, cleared_at)
      SELECT owner_id, chart_id, ? FROM readings WHERE owner_id = ?`).run(nextTimestamp(), userId);
    const interpretations = Number(sqlite.prepare('DELETE FROM ai_interpretations WHERE owner_id = ?').run(userId).changes);
    const verifications = Number(sqlite.prepare('DELETE FROM verifications WHERE owner_id = ?').run(userId).changes);
    const readings = Number(sqlite.prepare('DELETE FROM readings WHERE owner_id = ?').run(userId).changes);
    sqlite.prepare("DELETE FROM optimization_runs WHERE owner_id = ? AND scope_type = 'self'").run(userId);
    let strategies = 0;
    if (includeStrategies) {
      strategies = Number(sqlite.prepare('DELETE FROM strategy_profiles WHERE owner_id = ?').run(userId).changes);
      ensureOwnerBaselineStrategy(userId);
    }
    return { readings, verifications, interpretations, strategies };
  });

  const selfDeleteUser = (userId) => runInTransaction(() => {
    const current = sqlite.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!current) {
      throw new Error(`未找到用户账号: ${userId}`);
    }
    if (current.role === 'admin') {
      const activeAdmins = Number(sqlite.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND status = 'active'").get().cnt);
      if (current.status === 'active' && activeAdmins <= 1) {
        throw new Error('系统至少需保留 1 名活跃管理员，禁止唯一活跃管理员自行注销');
      }
    }
    const now = nextTimestamp();
    sqlite.prepare("UPDATE invitations SET status = 'revoked', updated_at = ? WHERE created_by = ? AND status = 'active'").run(now, userId);
    sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    sqlite.prepare('DELETE FROM ai_interpretations WHERE owner_id = ?').run(userId);
    sqlite.prepare('DELETE FROM verifications WHERE owner_id = ?').run(userId);
    sqlite.prepare('DELETE FROM readings WHERE owner_id = ?').run(userId);
    sqlite.prepare('DELETE FROM strategy_profiles WHERE owner_id = ?').run(userId);
    sqlite.prepare('DELETE FROM optimization_runs WHERE owner_id = ?').run(userId);
    sqlite.prepare('DELETE FROM ai_configs WHERE owner_id = ?').run(userId);
    sqlite.prepare('DELETE FROM cleared_readings WHERE owner_id = ?').run(userId);
    sqlite.prepare('DELETE FROM users WHERE id = ?').run(userId);
    return { deleted: true, userId, username: current.username };
  });

  const claimLocalDataToUser = (userId) => runInTransaction(() => {
    const binding = sqlite.prepare('SELECT * FROM desktop_sync_owner WHERE id=1').get();
    if (binding.remote_url || binding.legacy_unverified) {
      throw new Error('本机数据库已绑定远程账号或旧数据归属不明，不能转入其他账号。原数据已保留。');
    }
    const user = sqlite.prepare('SELECT id FROM users WHERE id = ?').get(userId);
    if (!user) {
      throw new Error(`未找到用户账号: ${userId}`);
    }
    ensureOwnerBaselineStrategy(userId);
    const now = nextTimestamp();

    // 1. 合并自定义策略（保留 local 基线 v1，按需复制 v2+）
    const userBaseline = sqlite.prepare('SELECT id FROM strategy_profiles WHERE owner_id = ? AND version = 1 LIMIT 1').get(userId);
    const localStrategies = sqlite.prepare('SELECT * FROM strategy_profiles WHERE owner_id = ? ORDER BY version ASC').all(DEFAULT_OWNER);
    const stratIdMap = new Map();
    let claimedStrategies = 0;
    let maxUserVer = Number(sqlite.prepare('SELECT COALESCE(MAX(version), 1) AS mv FROM strategy_profiles WHERE owner_id = ?').get(userId).mv);
    const existingUserConfigs = new Set(
      sqlite.prepare('SELECT config_json FROM strategy_profiles WHERE owner_id = ?').all(userId).map((r) => r.config_json)
    );

    for (const ls of localStrategies) {
      if (Number(ls.version) === 1) {
        stratIdMap.set(Number(ls.id), Number(userBaseline.id));
        continue;
      }
      if (existingUserConfigs.has(ls.config_json)) {
        const matched = sqlite.prepare('SELECT id FROM strategy_profiles WHERE owner_id = ? AND config_json = ? LIMIT 1').get(userId, ls.config_json);
        if (matched) stratIdMap.set(Number(ls.id), Number(matched.id));
        continue;
      }
      maxUserVer += 1;
      const res = sqlite.prepare(`
        INSERT INTO strategy_profiles (
          owner_id, version, name, is_active, parent_version_id, config_json,
          change_summary, rationale, evidence_chart_ids_json, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        userId,
        maxUserVer,
        ls.name,
        stratIdMap.get(Number(ls.parent_version_id)) ?? Number(userBaseline.id),
        ls.config_json,
        ls.change_summary,
        ls.rationale,
        ls.evidence_chart_ids_json,
        ls.created_by,
        ls.created_at,
        now
      );
      stratIdMap.set(Number(ls.id), Number(res.lastInsertRowid));
      existingUserConfigs.add(ls.config_json);
      claimedStrategies++;
    }

    // 2. 迁移本地未删除卦录、验卦与 AI 对话记录至账号
    const localReadings = sqlite.prepare('SELECT chart_id, strategy_version_id FROM readings WHERE owner_id = ? AND deleted_at IS NULL').all(DEFAULT_OWNER);
    let claimedReadings = 0;
    let claimedVerifications = 0;
    let claimedInterpretations = 0;

    for (const lr of localReadings) {
      const mappedSid = stratIdMap.get(Number(lr.strategy_version_id)) ?? Number(userBaseline.id);
      const rRes = sqlite.prepare(`
        UPDATE readings SET owner_id = ?, strategy_version_id = ?, updated_at = ?
        WHERE chart_id = ? AND owner_id = ?
      `).run(userId, mappedSid, now, lr.chart_id, DEFAULT_OWNER);
      claimedReadings += Number(rRes.changes);

      const vRes = sqlite.prepare(`
        UPDATE verifications SET owner_id = ?, updated_at = ?
        WHERE chart_id = ? AND owner_id = ? AND deleted_at IS NULL
      `).run(userId, now, lr.chart_id, DEFAULT_OWNER);
      claimedVerifications += Number(vRes.changes);

      const iRes = sqlite.prepare(`
        UPDATE ai_interpretations SET owner_id = ?, strategy_version_id = ?
        WHERE chart_id = ? AND owner_id = ?
      `).run(userId, mappedSid, lr.chart_id, DEFAULT_OWNER);
      claimedInterpretations += Number(iRes.changes);
    }

    sqlite.prepare("UPDATE optimization_runs SET owner_id = ? WHERE owner_id = ? AND scope_type = 'self'").run(userId, DEFAULT_OWNER);

    // 3. 安全复制本地 AI 配置至账号（保留 local 副本，同名跳过）
    const localConfigs = sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ? AND deleted_at IS NULL').all(DEFAULT_OWNER);
    let userActiveCount = Number(sqlite.prepare('SELECT COUNT(*) AS cnt FROM ai_configs WHERE owner_id = ? AND deleted_at IS NULL AND is_active = 1').get(userId).cnt);
    let claimedAiConfigs = 0;

    for (const cfg of localConfigs) {
      const existsForUser = sqlite.prepare('SELECT id FROM ai_configs WHERE owner_id = ? AND name = ?').get(userId, cfg.name);
      if (existsForUser) continue;
      const activateThis = userActiveCount === 0 && Boolean(cfg.is_active) ? 1 : 0;
      if (activateThis) userActiveCount = 1;
      sqlite.prepare(`
        INSERT INTO ai_configs (
          owner_id, name, provider, base_url, api_key, model,
          temperature, max_tokens, context_window, max_output_tokens,
          reasoning_effort, is_active, created_at, updated_at, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
      `).run(
        userId,
        cfg.name,
        cfg.provider,
        cfg.base_url,
        cfg.api_key,
        cfg.model,
        cfg.temperature,
        cfg.max_tokens,
        cfg.context_window,
        cfg.max_output_tokens,
        cfg.reasoning_effort,
        activateThis,
        cfg.created_at,
        now
      );
      claimedAiConfigs++;
    }

    return {
      readings: claimedReadings,
      verifications: claimedVerifications,
      interpretations: claimedInterpretations,
      strategies: claimedStrategies,
      aiConfigs: claimedAiConfigs
    };
  });

  // ==================== 同步状态与增量快照/合并 ====================

  const getSyncState = ({ includeToken = false } = {}) => {
    const row = sqlite.prepare('SELECT * FROM sync_state WHERE id = 1').get();
    const binding = sqlite.prepare('SELECT * FROM desktop_sync_owner WHERE id=1').get();
    if (!row) {
      const empty = {
        connected: false,
        remoteUrl: '',
        user: null,
        lastSyncedAt: null,
        autoSync: true,
        syncAiKeys: false,
        updatedAt: null
      };
      if (includeToken) empty.authToken = '';
      return empty;
    }
    const user = row.user_json ? JSON.parse(row.user_json) : null;
    const state = {
      connected: Boolean(!binding.legacy_unverified && row.auth_token && binding.remote_url
        && binding.remote_url === row.remote_url && binding.user_id === user?.id),
      remoteUrl: row.remote_url || '',
      user,
      lastSyncedAt: row.last_synced_at || null,
      autoSync: Boolean(row.auto_sync),
      syncAiKeys: Boolean(row.sync_ai_keys),
      updatedAt: row.updated_at || null
    };
    if (includeToken) state.authToken = row.auth_token || '';
    return state;
  };

  const checkDesktopSyncDestination = (remoteUrl, userId) => {
    const binding = sqlite.prepare('SELECT * FROM desktop_sync_owner WHERE id=1').get();
    if (binding.legacy_unverified) {
      throw new Error('旧数据库无法确认是否含多个账号的数据，已停止同步。请保留原库，使用新的数据库连接远程账号。');
    }
    if (binding.remote_url && (binding.remote_url !== remoteUrl || (userId !== undefined && binding.user_id !== userId))) {
      throw new Error('此数据库已绑定其他服务器或账号。请使用独立数据库连接新账号；原有数据和连接均已保留。');
    }
    return Boolean(binding.remote_url);
  };

  const setSyncState = (patch = {}) => runInTransaction(() => {
    const cur = getSyncState({ includeToken: true });
    const remoteUrl = patch.remoteUrl !== undefined ? String(patch.remoteUrl || '').trim() : cur.remoteUrl;
    const user = patch.user !== undefined ? patch.user : cur.user;
    const authToken = patch.authToken !== undefined ? String(patch.authToken || '').trim() : cur.authToken;
    if (!remoteUrl || typeof user?.id !== 'string' || !user.id.trim() || !authToken) {
      throw new Error('远程同步缺少有效的账号标识或会话');
    }
    if (!checkDesktopSyncDestination(remoteUrl, user.id)) {
      if (patch.claimLocalData !== true && sqlite.prepare(`
        SELECT 1 WHERE EXISTS(SELECT 1 FROM readings WHERE owner_id='local')
          OR EXISTS(SELECT 1 FROM ai_configs WHERE owner_id='local')
          OR EXISTS(SELECT 1 FROM ai_interpretations WHERE owner_id='local')
          OR EXISTS(SELECT 1 FROM verifications WHERE owner_id='local')
          OR EXISTS(SELECT 1 FROM optimization_runs WHERE owner_id='local')
          OR EXISTS(SELECT 1 FROM strategy_profiles WHERE owner_id='local'
            AND (version != 1 OR created_by != 'system' OR updated_at IS NOT created_at))
      `).get()) {
        throw new Error('本机已有离线数据，首次同步请明确勾选合并本机数据，或使用新的数据库。');
      }
      sqlite.prepare('UPDATE desktop_sync_owner SET remote_url=?, user_id=? WHERE id=1').run(remoteUrl, user.id);
    }
    const lastSyncedAt = patch.lastSyncedAt !== undefined ? patch.lastSyncedAt : cur.lastSyncedAt;
    const autoSync = patch.autoSync !== undefined ? (patch.autoSync ? 1 : 0) : (cur.autoSync ? 1 : 0);
    const syncAiKeys = patch.syncAiKeys !== undefined ? (patch.syncAiKeys ? 1 : 0) : (cur.syncAiKeys ? 1 : 0);
    const now = nextTimestamp();

    sqlite.prepare(`
      INSERT INTO sync_state (id, remote_url, user_json, auth_token, last_synced_at, auto_sync, sync_ai_keys, updated_at)
      VALUES (1, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        remote_url = excluded.remote_url,
        user_json = excluded.user_json,
        auth_token = excluded.auth_token,
        last_synced_at = excluded.last_synced_at,
        auto_sync = excluded.auto_sync,
        sync_ai_keys = excluded.sync_ai_keys,
        updated_at = excluded.updated_at
    `).run(remoteUrl, user ? JSON.stringify(user) : null, authToken, lastSyncedAt, autoSync, syncAiKeys, now);

    return getSyncState({ includeToken: false });
  });

  const clearSyncState = () => {
    sqlite.prepare('DELETE FROM sync_state WHERE id = 1').run();
    return getSyncState({ includeToken: false });
  };

  const exportSyncSnapshot = (ownerId = DEFAULT_OWNER, since = null, { syncAiKeys = false } = {}) => {
    const owner = ownerId || DEFAULT_OWNER;
    const hasSince = Boolean(since && String(since).trim());
    const sinceVal = hasSince ? String(since).trim() : null;

    const readingRows = hasSince
      ? sqlite.prepare(`
        SELECT r.*, sp.version AS strategy_version
        FROM readings r
        LEFT JOIN strategy_profiles sp ON sp.id = r.strategy_version_id
        WHERE r.owner_id = ? AND COALESCE(r.updated_at, r.created_at) > ?
        ORDER BY COALESCE(r.updated_at, r.created_at) ASC
      `).all(owner, sinceVal)
      : sqlite.prepare(`
        SELECT r.*, sp.version AS strategy_version
        FROM readings r
        LEFT JOIN strategy_profiles sp ON sp.id = r.strategy_version_id
        WHERE r.owner_id = ?
        ORDER BY COALESCE(r.updated_at, r.created_at) ASC
      `).all(owner);

    const readings = readingRows.map((r) => ({
      chartId: r.chart_id,
      createdAt: r.created_at,
      updatedAt: r.updated_at || r.created_at,
      deletedAt: r.deleted_at ?? null,
      mode: r.mode,
      method: r.method,
      question: r.question,
      categoryId: r.category_id,
      categoryName: r.category_name,
      benName: r.ben_name,
      bianName: r.bian_name,
      chart: JSON.parse(r.chart_json),
      ruleSummary: r.rule_summary,
      strategyVersion: r.strategy_version === null || r.strategy_version === undefined ? null : Number(r.strategy_version)
    }));

    for (const row of sqlite.prepare('SELECT chart_id, cleared_at FROM cleared_readings WHERE owner_id = ? AND cleared_at > ?').iterate(owner, sinceVal || '')) {
      readings.push({ chartId: row.chart_id, updatedAt: row.cleared_at, deletedAt: row.cleared_at, cleared: true });
    }

    const verificationRows = hasSince
      ? sqlite.prepare('SELECT * FROM verifications WHERE owner_id = ? AND COALESCE(updated_at, created_at) > ? ORDER BY updated_at ASC').all(owner, sinceVal)
      : sqlite.prepare('SELECT * FROM verifications WHERE owner_id = ? ORDER BY updated_at ASC').all(owner);
    const verifications = verificationRows.map(formatVerificationRow);

    const interpRows = hasSince
      ? sqlite.prepare(`
        SELECT ai.*, sp.version AS strategy_version
        FROM ai_interpretations ai
        JOIN readings r ON r.chart_id = ai.chart_id AND r.owner_id = ai.owner_id
        LEFT JOIN strategy_profiles sp ON sp.id = ai.strategy_version_id
        WHERE ai.owner_id = ? AND r.deleted_at IS NULL AND ai.created_at > ?
        ORDER BY ai.id ASC
      `).all(owner, sinceVal)
      : sqlite.prepare(`
        SELECT ai.*, sp.version AS strategy_version
        FROM ai_interpretations ai
        JOIN readings r ON r.chart_id = ai.chart_id AND r.owner_id = ai.owner_id
        LEFT JOIN strategy_profiles sp ON sp.id = ai.strategy_version_id
        WHERE ai.owner_id = ? AND r.deleted_at IS NULL
        ORDER BY ai.id ASC
      `).all(owner);
    const interpretations = interpRows.map((row) => ({
      clientUid: row.client_uid || `${row.chart_id}:${row.role}:${row.created_at}`,
      chartId: row.chart_id,
      role: row.role,
      content: row.content,
      providerName: row.provider_name,
      model: row.model,
      strategyVersion: row.strategy_version === null || row.strategy_version === undefined ? null : Number(row.strategy_version),
      promptSnapshot: row.prompt_snapshot ?? null,
      usage: row.usage_json ? JSON.parse(row.usage_json) : null,
      createdAt: row.created_at
    }));

    const strategyRows = hasSince
      ? sqlite.prepare('SELECT * FROM strategy_profiles WHERE owner_id = ? AND COALESCE(updated_at, created_at) > ? ORDER BY version ASC').all(owner, sinceVal)
      : sqlite.prepare('SELECT * FROM strategy_profiles WHERE owner_id = ? ORDER BY version ASC').all(owner);
    const strategies = strategyRows.map(formatStrategyRow);

    const configRows = hasSince
      ? sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ? AND COALESCE(updated_at, created_at) > ? ORDER BY id ASC').all(owner, sinceVal)
      : sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ? ORDER BY id ASC').all(owner);
    const aiConfigs = configRows.map((row) => {
      const base = {
        name: row.name,
        provider: row.provider,
        baseUrl: row.base_url,
        model: row.model,
        contextWindow: Number(row.context_window || 1048576),
        reasoningEffort: VALID_REASONING_EFFORTS.has(row.reasoning_effort) ? row.reasoning_effort : 'auto',
        isActive: Boolean(row.is_active),
        hasApiKey: Boolean(row.api_key),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        deletedAt: row.deleted_at ?? null
      };
      if (syncAiKeys === true && row.api_key) {
        base.apiKey = decryptSecret(row.api_key);
      }
      return base;
    });

    return { readings, verifications, interpretations, strategies, aiConfigs };
  };

  const applySyncRecords = (ownerId = DEFAULT_OWNER, incoming = {}, { syncAiKeys = false, acceptClearReceipts = false } = {}) => runInTransaction(() => {
    const owner = ownerId || DEFAULT_OWNER;
    ensureOwnerBaselineStrategy(owner);
    const now = nextTimestamp();

    const acceptedKeys = {
      readings: new Set(),
      verifications: new Set(),
      interpretations: new Set(),
      strategies: new Set(),
      aiConfigs: new Set()
    };
    const unchangedKeys = {
      readings: new Set(),
      verifications: new Set(),
      interpretations: new Set(),
      strategies: new Set(),
      aiConfigs: new Set()
    };
    const serverWins = {
      readings: new Set(),
      verifications: new Set(),
      strategies: new Set(),
      aiConfigs: new Set()
    };
    let acceptedCount = 0;

    // 1. 合并策略版本历史（不破坏对方当前激活策略）
    const deployed = getStrategyDeployment(owner);
    const versionToId = new Map();
    const refreshVersionMap = () => {
      versionToId.clear();
      for (const r of sqlite.prepare('SELECT id, version FROM strategy_profiles WHERE owner_id = ?').all(owner)) {
        versionToId.set(Number(r.version), Number(r.id));
      }
    };
    refreshVersionMap();

    for (const s of Array.isArray(incoming.strategies) ? incoming.strategies : []) {
      const version = Number(s?.version);
      if (!Number.isInteger(version) || version < 1 || !s.config || typeof s.config !== 'object') continue;
      const incomingUpdated = s.updatedAt || s.createdAt || now;
      const cfgJson = JSON.stringify(s.config);
      const existing = sqlite.prepare('SELECT * FROM strategy_profiles WHERE owner_id = ? AND version = ?').get(owner, version);

      if (!existing) {
        sqlite.prepare(`
          INSERT INTO strategy_profiles (
            owner_id, version, name, is_active, parent_version_id, config_json,
            change_summary, rationale, evidence_chart_ids_json, created_by, created_at, updated_at
          ) VALUES (?, ?, ?, 0, NULL, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          owner,
          version,
          String(s.name || `策略 v${version}`),
          cfgJson,
          String(s.changeSummary || ''),
          String(s.rationale || ''),
          JSON.stringify(Array.isArray(s.evidenceChartIds) ? s.evidenceChartIds : []),
          String(s.createdBy || 'sync'),
          s.createdAt || incomingUpdated,
          incomingUpdated
        );
        acceptedKeys.strategies.add(version);
        acceptedCount++;
      } else if (existing.config_json === cfgJson && existing.name === String(s.name || existing.name)) {
        unchangedKeys.strategies.add(version);
      } else {
        const cmp = compareIsoTime(incomingUpdated, existing.updated_at || existing.created_at);
        if (cmp > 0 && deployed?.strategy.id !== existing.id) {
          sqlite.prepare(`
            UPDATE strategy_profiles
            SET name = ?, config_json = ?, change_summary = ?, rationale = ?,
                evidence_chart_ids_json = ?, updated_at = ?
            WHERE id = ? AND owner_id = ?
          `).run(
            String(s.name || existing.name),
            cfgJson,
            String(s.changeSummary ?? existing.change_summary),
            String(s.rationale ?? existing.rationale),
            JSON.stringify(Array.isArray(s.evidenceChartIds) ? s.evidenceChartIds : JSON.parse(existing.evidence_chart_ids_json || '[]')),
            incomingUpdated,
            existing.id,
            owner
          );
          acceptedKeys.strategies.add(version);
          acceptedCount++;
        } else {
          serverWins.strategies.add(version);
        }
      }
    }
    refreshVersionMap();
    const fallbackStrategyId = versionToId.get(1) ?? getActiveStrategy(owner)?.id ?? null;

    const wasCleared = sqlite.prepare('SELECT cleared_at FROM cleared_readings WHERE owner_id = ? AND chart_id = ?');
    // 2. 合并卦录（基于 updated_at 的 Last-Write-Wins，含软删除墓碑传播）
    for (const item of Array.isArray(incoming.readings) ? incoming.readings : []) {
      const chartId = String(item?.chartId || item?.chart?.chartId || '').trim();
      if (!chartId) continue;
      if (acceptClearReceipts && item.cleared === true && item.deletedAt) {
        sqlite.prepare('DELETE FROM readings WHERE owner_id = ? AND chart_id = ?').run(owner, chartId);
        continue;
      }
      const tombstone = wasCleared.get(owner, chartId);
      if (tombstone) {
        if (item.deletedAt === tombstone.cleared_at) unchangedKeys.readings.add(chartId);
        else serverWins.readings.add(chartId);
        continue;
      }
      const incomingUpdated = item.updatedAt || item.deletedAt || item.createdAt || now;
      const incomingDeleted = item.deletedAt || null;
      const existing = sqlite.prepare('SELECT * FROM readings WHERE chart_id = ?').get(chartId);
      if (existing && existing.owner_id !== owner) continue;

      const chartObj = item.chart && typeof item.chart === 'object' ? item.chart : null;
      const mode = item.mode || chartObj?.mode || existing?.mode || 'liuyao';
      const method = item.method || chartObj?.method || chartObj?.casting?.method || existing?.method || '';
      const question = String(item.question ?? chartObj?.question ?? existing?.question ?? '').trim();
      const categoryId = item.categoryId || chartObj?.category?.id || existing?.category_id || 'general';
      const categoryName = item.categoryName || chartObj?.category?.name || existing?.category_name || '综合占问';
      const benName = item.benName || chartObj?.hexagrams?.ben?.fullName || chartObj?.hexagrams?.ben?.name || existing?.ben_name || '';
      const bianName = item.bianName || chartObj?.hexagrams?.bian?.fullName || chartObj?.hexagrams?.bian?.name || existing?.bian_name || '';
      const ruleSummary = item.ruleSummary || chartObj?.[mode]?.diagnosis?.summary || existing?.rule_summary || '';
      const chartJson = chartObj ? JSON.stringify(chartObj) : (existing?.chart_json || JSON.stringify({ chartId, mode, question }));
      const mappedSid = (item.strategyVersion && versionToId.get(Number(item.strategyVersion)))
        || existing?.strategy_version_id
        || fallbackStrategyId;

      if (!existing) {
        sqlite.prepare(`
          INSERT INTO readings (
            chart_id, owner_id, created_at, updated_at, deleted_at, mode, method, question,
            category_id, category_name, ben_name, bian_name, chart_json, rule_summary, strategy_version_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          chartId,
          owner,
          item.createdAt || incomingUpdated,
          incomingUpdated,
          incomingDeleted,
          mode,
          method,
          question,
          categoryId,
          categoryName,
          benName,
          bianName,
          chartJson,
          ruleSummary,
          mappedSid
        );
        acceptedKeys.readings.add(chartId);
        acceptedCount++;
      } else {
        const cmp = compareIsoTime(incomingUpdated, existing.updated_at || existing.created_at);
        const tombstoneTieBreak = cmp === 0 && Boolean(incomingDeleted) && !existing.deleted_at;
        if (cmp > 0 || tombstoneTieBreak) {
          sqlite.prepare(`
            UPDATE readings
            SET updated_at = ?, deleted_at = ?, mode = ?, method = ?, question = ?,
                category_id = ?, category_name = ?, ben_name = ?, bian_name = ?,
                chart_json = ?, rule_summary = ?, strategy_version_id = ?
            WHERE chart_id = ? AND owner_id = ?
          `).run(
            incomingUpdated,
            incomingDeleted,
            mode,
            method,
            question,
            categoryId,
            categoryName,
            benName,
            bianName,
            chartJson,
            ruleSummary,
            mappedSid,
            chartId,
            owner
          );
          if (incomingDeleted) {
            sqlite.prepare('UPDATE verifications SET deleted_at = ?, updated_at = ? WHERE chart_id = ? AND owner_id = ?')
              .run(incomingDeleted, incomingUpdated, chartId, owner);
            sqlite.prepare('DELETE FROM ai_interpretations WHERE chart_id = ? AND owner_id = ?').run(chartId, owner);
          }
          acceptedKeys.readings.add(chartId);
          acceptedCount++;
        } else if (cmp === 0 && Boolean(incomingDeleted) === Boolean(existing.deleted_at)) {
          unchangedKeys.readings.add(chartId);
        } else {
          serverWins.readings.add(chartId);
        }
      }
    }

    // 3. 合并验卦记录（基于 updated_at 的 Last-Write-Wins）
    for (const v of Array.isArray(incoming.verifications) ? incoming.verifications : []) {
      const chartId = String(v?.chartId || '').trim();
      if (!chartId) continue;
      const parentReading = sqlite.prepare('SELECT chart_id FROM readings WHERE chart_id = ? AND owner_id = ?').get(chartId, owner);
      if (!parentReading) continue;

      const incomingUpdated = v.updatedAt || v.deletedAt || v.createdAt || now;
      const incomingDeleted = v.deletedAt || null;
      const existing = sqlite.prepare('SELECT * FROM verifications WHERE chart_id = ? AND owner_id = ?').get(chartId, owner);

      const normalizedOutcome = VALID_OUTCOMES.has(v.outcome) ? v.outcome : (LEGACY_STATUS_MAP[v.outcome] || 'pending');
      const normalizedTiming = VALID_TIMING.has(v.timingMatch) ? v.timingMatch : 'na';
      const score = v.accuracyScore === null || v.accuracyScore === undefined || v.accuracyScore === ''
        ? null
        : Math.min(5, Math.max(1, Math.round(Number(v.accuracyScore))));
      const tagsJson = JSON.stringify(Array.isArray(v.feedbackTags) ? [...new Set(v.feedbackTags.map((t) => String(t || '').trim()).filter(Boolean))] : []);

      if (!existing) {
        sqlite.prepare(`
          INSERT INTO verifications (
            chart_id, owner_id, outcome, accuracy_score, timing_match,
            actual_event, feedback_tags_json, user_notes, created_at, updated_at, deleted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          chartId,
          owner,
          normalizedOutcome,
          Number.isFinite(score) ? score : null,
          normalizedTiming,
          String(v.actualEvent || '').trim(),
          tagsJson,
          String(v.userNotes || '').trim(),
          v.createdAt || incomingUpdated,
          incomingUpdated,
          incomingDeleted
        );
        acceptedKeys.verifications.add(chartId);
        acceptedCount++;
      } else {
        const cmp = compareIsoTime(incomingUpdated, existing.updated_at || existing.created_at);
        if (cmp > 0) {
          sqlite.prepare(`
            UPDATE verifications
            SET outcome = ?, accuracy_score = ?, timing_match = ?, actual_event = ?,
                feedback_tags_json = ?, user_notes = ?, updated_at = ?, deleted_at = ?
            WHERE chart_id = ? AND owner_id = ?
          `).run(
            normalizedOutcome,
            Number.isFinite(score) ? score : null,
            normalizedTiming,
            String(v.actualEvent || '').trim(),
            tagsJson,
            String(v.userNotes || '').trim(),
            incomingUpdated,
            incomingDeleted,
            chartId,
            owner
          );
          acceptedKeys.verifications.add(chartId);
          acceptedCount++;
        } else if (cmp === 0) {
          unchangedKeys.verifications.add(chartId);
        } else {
          serverWins.verifications.add(chartId);
        }
      }
    }

    // 4. 合并 AI 对话记录（按 client_uid 或 (chart_id, role, created_at) 幂等去重）
    for (const item of Array.isArray(incoming.interpretations) ? incoming.interpretations : []) {
      const chartId = String(item?.chartId || '').trim();
      const role = String(item?.role || '').trim();
      if (!chartId || !role || item.content === undefined) continue;
      const parentReading = sqlite.prepare('SELECT chart_id, deleted_at FROM readings WHERE chart_id = ? AND owner_id = ?').get(chartId, owner);
      if (!parentReading || parentReading.deleted_at) continue;

      const createdAt = item.createdAt || now;
      const clientUid = item.clientUid || `${chartId}:${role}:${createdAt}`;
      const dup = sqlite.prepare(`
        SELECT id FROM ai_interpretations
        WHERE owner_id = ? AND (client_uid = ? OR (chart_id = ? AND role = ? AND created_at = ?))
        LIMIT 1
      `).get(owner, clientUid, chartId, role, createdAt);

      if (dup) {
        unchangedKeys.interpretations.add(clientUid);
        continue;
      }

      const mappedSid = (item.strategyVersion && versionToId.get(Number(item.strategyVersion))) || null;
      sqlite.prepare(`
        INSERT INTO ai_interpretations (
          owner_id, client_uid, chart_id, role, content, provider_name, model,
          strategy_version_id, prompt_snapshot, usage_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        owner,
        clientUid,
        chartId,
        role,
        String(item.content),
        String(item.providerName || ''),
        String(item.model || ''),
        mappedSid,
        item.promptSnapshot ?? null,
        item.usage ? JSON.stringify(item.usage) : null,
        createdAt
      );
      acceptedKeys.interpretations.add(clientUid);
      acceptedCount++;
    }

    // 5. 合并 AI 服务配置（严守密钥安全红线：syncAiKeys !== true 时绝不写入明文 apiKey 且保留本地原密钥）
    let activeConfigCount = Number(sqlite.prepare('SELECT COUNT(*) AS cnt FROM ai_configs WHERE owner_id = ? AND deleted_at IS NULL AND is_active = 1').get(owner).cnt);

    for (const cfg of Array.isArray(incoming.aiConfigs) ? incoming.aiConfigs : []) {
      const name = String(cfg?.name || '').trim();
      const provider = String(cfg?.provider || '').trim();
      if (!name || !provider) continue;
      const incomingUpdated = cfg.updatedAt || cfg.deletedAt || cfg.createdAt || now;
      const incomingDeleted = cfg.deletedAt || null;
      const existing = sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ? AND name = ?').get(owner, name);

      const rawKey = syncAiKeys === true && cfg.apiKey ? String(cfg.apiKey).trim() : '';
      const isValidIncomingKey = Boolean(rawKey && !rawKey.includes('****') && !/^\*+$/.test(rawKey));
      const finalApiKey = isValidIncomingKey ? encryptSecret(rawKey) : (existing ? existing.api_key : '');

      const preset = PROVIDER_PRESETS[provider] || PROVIDER_PRESETS.custom;
      const contextWindow = Number.isFinite(Number(cfg.contextWindow)) && Number(cfg.contextWindow) > 0
        ? Math.min(10485760, Math.max(4096, Math.round(Number(cfg.contextWindow))))
        : (existing?.context_window || preset.defaultContextWindow || 1048576);
      const reasoningEffort = VALID_REASONING_EFFORTS.has(cfg.reasoningEffort)
        ? cfg.reasoningEffort
        : (existing?.reasoning_effort || preset.defaultReasoningEffort || 'auto');

      if (!existing) {
        const shouldActivate = !incomingDeleted && activeConfigCount === 0 && Boolean(cfg.isActive) ? 1 : 0;
        if (shouldActivate) activeConfigCount = 1;
        sqlite.prepare(`
          INSERT INTO ai_configs (
            owner_id, name, provider, base_url, api_key, model,
            temperature, max_tokens, context_window, max_output_tokens,
            reasoning_effort, is_active, created_at, updated_at, deleted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, ?, ?, ?, ?)
        `).run(
          owner,
          name,
          provider,
          String(cfg.baseUrl || ''),
          finalApiKey,
          String(cfg.model || ''),
          legacyTempNotNull ? 0.4 : null,
          contextWindow,
          reasoningEffort,
          shouldActivate,
          cfg.createdAt || incomingUpdated,
          incomingUpdated,
          incomingDeleted
        );
        acceptedKeys.aiConfigs.add(name);
        acceptedCount++;
      } else {
        const cmp = compareIsoTime(incomingUpdated, existing.updated_at || existing.created_at);
        const tombstoneTieBreak = cmp === 0 && Boolean(incomingDeleted) && !existing.deleted_at;
        if (cmp > 0 || tombstoneTieBreak) {
          sqlite.prepare(`
            UPDATE ai_configs
            SET provider = ?, base_url = ?, api_key = ?, model = ?,
                context_window = ?,
                reasoning_effort = ?, is_active = ?, updated_at = ?, deleted_at = ?
            WHERE id = ? AND owner_id = ?
          `).run(
            provider,
            String(cfg.baseUrl ?? existing.base_url),
            finalApiKey,
            String(cfg.model ?? existing.model),
            contextWindow,
            reasoningEffort,
            incomingDeleted ? 0 : existing.is_active,
            incomingUpdated,
            incomingDeleted,
            existing.id,
            owner
          );
          acceptedKeys.aiConfigs.add(name);
          acceptedCount++;
        } else if (cmp === 0 && Boolean(incomingDeleted) === Boolean(existing.deleted_at)) {
          unchangedKeys.aiConfigs.add(name);
        } else {
          serverWins.aiConfigs.add(name);
        }
      }
    }

    return { acceptedCount, acceptedKeys, unchangedKeys, serverWins };
  });

  // ==================== 管理员后台：全局概览、用户与数据管理、群体统计与策略下发 ====================

  const normalizeIdList = (val) => {
    const raw = Array.isArray(val) ? val : (typeof val === 'string' ? val.split(',') : []);
    return [...new Set(raw.map((item) => String(item || '').trim()).filter(Boolean))];
  };

  const getAdminOverview = () => {
    const userRow = sqlite.prepare(`
      SELECT
        COUNT(*) AS total_users,
        SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active_users,
        SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending_users,
        SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) AS rejected_users,
        SUM(CASE WHEN status = 'disabled' THEN 1 ELSE 0 END) AS disabled_users,
        SUM(CASE WHEN role = 'admin' THEN 1 ELSE 0 END) AS admin_count
      FROM users
    `).get();

    const readingRow = sqlite.prepare(`
      SELECT
        COUNT(r.chart_id) AS total_readings,
        SUM(CASE WHEN v.outcome IN ('accurate', 'partial', 'inaccurate') THEN 1 ELSE 0 END) AS verified_readings,
        SUM(CASE WHEN v.outcome = 'accurate' THEN 1 ELSE 0 END) AS accurate_count,
        SUM(CASE WHEN v.outcome = 'partial' THEN 1 ELSE 0 END) AS partial_count,
        AVG(CASE WHEN v.accuracy_score IS NOT NULL THEN v.accuracy_score END) AS avg_score
      FROM readings r
      LEFT JOIN verifications v ON v.chart_id = r.chart_id AND v.owner_id = r.owner_id AND v.deleted_at IS NULL
      WHERE r.deleted_at IS NULL
    `).get();

    const nowIso = new Date().toISOString();
    const invRow = sqlite.prepare(`
      SELECT
        SUM(CASE WHEN status = 'active' AND (expires_at IS NULL OR expires_at > ?) AND (max_uses = 0 OR used_count < max_uses) THEN 1 ELSE 0 END) AS active_invites,
        COALESCE(SUM(used_count), 0) AS total_usages
      FROM invitations
    `).get(nowIso);

    const optRow = sqlite.prepare("SELECT COUNT(*) AS cnt FROM optimization_runs WHERE scope_type = 'admin_cohort'").get();
    const verifiedReadings = Number(readingRow?.verified_readings || 0);
    const accurateCount = Number(readingRow?.accurate_count || 0);
    const partialCount = Number(readingRow?.partial_count || 0);
    const activeUsersCount = Number(userRow?.active_users || 0);
    const disabledUsersCount = Number(userRow?.disabled_users || 0);
    const pendingUsersCount = Number(userRow?.pending_users || 0);
    const rejectedUsersCount = Number(userRow?.rejected_users || 0);

    return {
      totalUsers: Number(userRow?.total_users || 0),
      activeUsers: activeUsersCount,
      disabledUsers: disabledUsersCount,
      activeUsersCount,
      disabledUsersCount,
      pendingUsersCount,
      rejectedUsersCount,
      adminCount: Number(userRow?.admin_count || 0),
      activeInvitesCount: Number(invRow?.active_invites || 0),
      totalInviteUsages: Number(invRow?.total_usages || 0),
      settings: getAuthPolicy(),
      totalReadings: Number(readingRow?.total_readings || 0),
      verifiedReadings,
      globalAccuracyRate: verifiedReadings > 0
        ? Math.round(((accurateCount + partialCount * 0.5) / verifiedReadings) * 10000) / 10000
        : 0,
      averageScore: readingRow?.avg_score !== null && readingRow?.avg_score !== undefined
        ? Math.round(Number(readingRow.avg_score) * 100) / 100
        : null,
      activeGlobalStrategy: getGlobalDefaultStrategy(),
      recentOptimizationsCount: Number(optRow?.cnt || 0)
    };
  };

  const listUsersAdmin = ({ search, role, status } = {}) => {
    const where = [];
    const params = [];
    if (role && VALID_ROLES.has(role)) {
      where.push('u.role = ?');
      params.push(role);
    }
    if (status && VALID_USER_STATUSES.has(status)) {
      where.push('u.status = ?');
      params.push(status);
    }
    if (search && String(search).trim()) {
      const kw = `%${String(search).trim()}%`;
      where.push("(u.username LIKE ? OR u.display_name LIKE ? OR COALESCE(u.email, '') LIKE ? OR u.id LIKE ? OR COALESCE(u.invite_code, '') LIKE ?)");
      params.push(kw, kw, kw, kw, kw);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = sqlite.prepare(`
      SELECT
        u.*,
        COALESCE(inv.display_name, inv.username) AS inviter_name,
        COALESCE(rev.display_name, rev.username) AS reviewer_name,
        COUNT(r.chart_id) AS readings_count,
        SUM(CASE WHEN v.outcome IN ('accurate', 'partial', 'inaccurate') THEN 1 ELSE 0 END) AS verified_count,
        SUM(CASE WHEN v.outcome = 'accurate' THEN 1 ELSE 0 END) AS accurate_count,
        SUM(CASE WHEN v.outcome = 'partial' THEN 1 ELSE 0 END) AS partial_count,
        AVG(CASE WHEN v.accuracy_score IS NOT NULL THEN v.accuracy_score END) AS avg_score,
        MAX(r.created_at) AS last_reading_at,
        (SELECT sp.version FROM strategy_profiles sp WHERE sp.owner_id = u.id AND sp.is_active = 1 ORDER BY sp.version DESC LIMIT 1) AS active_strategy_version,
        (SELECT sp.name FROM strategy_profiles sp WHERE sp.owner_id = u.id AND sp.is_active = 1 ORDER BY sp.version DESC LIMIT 1) AS active_strategy_name
      FROM users u
      LEFT JOIN users inv ON inv.id = u.invited_by
      LEFT JOIN users rev ON rev.id = u.reviewed_by
      LEFT JOIN readings r ON r.owner_id = u.id AND r.deleted_at IS NULL
      LEFT JOIN verifications v ON v.chart_id = r.chart_id AND v.owner_id = r.owner_id AND v.deleted_at IS NULL
      ${whereSql}
      GROUP BY u.id
      ORDER BY CASE WHEN u.role = 'admin' THEN 0 ELSE 1 END, u.created_at DESC
    `).all(...params);

    return rows.map((row) => {
      const verifiedCount = Number(row.verified_count || 0);
      const accurateCount = Number(row.accurate_count || 0);
      const partialCount = Number(row.partial_count || 0);
      return {
        ...formatUserRow(row, false),
        readingsCount: Number(row.readings_count || 0),
        verifiedCount,
        accuracyRate: verifiedCount > 0
          ? Math.round(((accurateCount + partialCount * 0.5) / verifiedCount) * 10000) / 10000
          : 0,
        averageScore: row.avg_score !== null && row.avg_score !== undefined
          ? Math.round(Number(row.avg_score) * 100) / 100
          : null,
        activeStrategyVersion: row.active_strategy_version === null || row.active_strategy_version === undefined
          ? 1
          : Number(row.active_strategy_version),
        activeStrategyName: row.active_strategy_name || '正统基线策略 v1',
        lastReadingAt: row.last_reading_at || null
      };
    });
  };

  const listReviewsAdmin = ({ status = 'pending', search = '' } = {}) => {
    const pendingCount = Number(sqlite.prepare("SELECT COUNT(*) AS cnt FROM users WHERE status = 'pending'").get().cnt);
    const where = [];
    const params = [];
    const filterStatus = String(status || 'pending').trim().toLowerCase();
    if (filterStatus === 'pending') {
      where.push("u.status = 'pending'");
    } else if (filterStatus === 'rejected') {
      where.push("u.status = 'rejected'");
    } else if (filterStatus === 'approved') {
      where.push("u.status = 'active' AND u.reviewed_at IS NOT NULL");
    } else {
      where.push("(u.status IN ('pending', 'rejected') OR u.reviewed_at IS NOT NULL OR u.register_note != '')");
    }
    if (search && String(search).trim()) {
      const kw = `%${String(search).trim()}%`;
      where.push("(u.username LIKE ? OR u.display_name LIKE ? OR COALESCE(u.email, '') LIKE ? OR u.register_note LIKE ? OR COALESCE(u.invite_code, '') LIKE ? OR u.review_note LIKE ?)");
      params.push(kw, kw, kw, kw, kw, kw);
    }
    const rows = sqlite.prepare(`
      ${USER_WITH_REFS_SELECT}
      WHERE ${where.join(' AND ')}
      ORDER BY CASE WHEN u.status = 'pending' THEN 0 WHEN u.status = 'rejected' THEN 1 ELSE 2 END, u.created_at DESC
    `).all(...params);
    return { pendingCount, items: rows.map((r) => formatUserRow(r, false)) };
  };

  const adminApproveUser = (userId, { role, reviewNote = '' } = {}, { operatorId } = {}) => runInTransaction(() => {
    const current = sqlite.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!current) {
      throw new Error(`未找到用户账号: ${userId}`);
    }
    const nextRole = role !== undefined ? role : current.role;
    if (!VALID_ROLES.has(nextRole)) {
      throw new Error('无效的用户角色（仅支持 user 或 admin）');
    }
    const now = nextTimestamp();
    sqlite.prepare(`
      UPDATE users
      SET status = 'active', role = ?, reviewed_by = ?, reviewed_at = ?, review_note = ?, updated_at = ?
      WHERE id = ?
    `).run(nextRole, operatorId || null, now, String(reviewNote || '').trim().slice(0, 500), now, userId);
    return getUserById(userId);
  });

  const adminRejectUser = (userId, { reviewNote = '' } = {}, { operatorId } = {}) => runInTransaction(() => {
    const current = sqlite.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!current) {
      throw new Error(`未找到用户账号: ${userId}`);
    }
    if (operatorId && operatorId === userId) {
      throw new Error('禁止管理员驳回当前登录的自身账号');
    }
    if (current.role === 'admin' && current.status === 'active') {
      const activeAdmins = Number(sqlite.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND status = 'active'").get().cnt);
      if (activeAdmins <= 1) {
        throw new Error('系统至少需保留 1 名活跃管理员，禁止驳回最后一个管理员');
      }
    }
    const now = nextTimestamp();
    sqlite.prepare(`
      UPDATE users
      SET status = 'rejected', reviewed_by = ?, reviewed_at = ?, review_note = ?, updated_at = ?
      WHERE id = ?
    `).run(operatorId || null, now, String(reviewNote || '').trim().slice(0, 500), now, userId);
    sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    return getUserById(userId);
  });

  const adminBatchUserAction = ({ userIds, action, role, reviewNote = '' } = {}, { operatorId } = {}) => runInTransaction(() => {
    const cleanIds = normalizeIdList(userIds);
    if (cleanIds.length === 0) {
      throw new Error('请至少选择 1 位用户执行批量操作');
    }
    if (!VALID_BATCH_USER_ACTIONS.has(action)) {
      throw new Error(`无效的批量操作类型: ${action}`);
    }
    if (action === 'set_role' && !VALID_ROLES.has(role)) {
      throw new Error('无效的用户角色（仅支持 user 或 admin）');
    }
    if (action === 'approve' && role !== undefined && !VALID_ROLES.has(role)) {
      throw new Error('无效的用户角色（仅支持 user 或 admin）');
    }

    const items = [];
    const skippedIds = [];
    const errors = [];
    const cleanNote = String(reviewNote || '').trim().slice(0, 500);

    for (const uid of cleanIds) {
      const current = sqlite.prepare('SELECT * FROM users WHERE id = ?').get(uid);
      if (!current) {
        skippedIds.push(uid);
        errors.push({ userId: uid, error: '未找到该用户账号' });
        continue;
      }
      const isRiskyForAdmin = action === 'disable' || action === 'reject' || (action === 'set_role' && role !== 'admin');
      if (operatorId && uid === operatorId && isRiskyForAdmin) {
        skippedIds.push(uid);
        errors.push({ userId: uid, error: '禁止对当前登录管理员执行禁用、驳回或降权操作' });
        continue;
      }
      if (current.role === 'admin' && current.status === 'active' && isRiskyForAdmin) {
        const activeAdmins = Number(sqlite.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND status = 'active'").get().cnt);
        if (activeAdmins <= 1) {
          skippedIds.push(uid);
          errors.push({ userId: uid, error: '系统至少需保留 1 名活跃管理员' });
          continue;
        }
      }

      const now = nextTimestamp();
      if (action === 'approve') {
        const nextRole = role !== undefined ? role : current.role;
        sqlite.prepare(`
          UPDATE users
          SET status = 'active', role = ?, reviewed_by = ?, reviewed_at = ?, review_note = ?, updated_at = ?
          WHERE id = ?
        `).run(nextRole, operatorId || null, now, cleanNote, now, uid);
      } else if (action === 'reject') {
        sqlite.prepare(`
          UPDATE users
          SET status = 'rejected', reviewed_by = ?, reviewed_at = ?, review_note = ?, updated_at = ?
          WHERE id = ?
        `).run(operatorId || null, now, cleanNote, now, uid);
        sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(uid);
      } else if (action === 'enable') {
        sqlite.prepare("UPDATE users SET status = 'active', updated_at = ? WHERE id = ?").run(now, uid);
      } else if (action === 'disable') {
        sqlite.prepare("UPDATE users SET status = 'disabled', updated_at = ? WHERE id = ?").run(now, uid);
        sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(uid);
      } else if (action === 'set_role') {
        sqlite.prepare('UPDATE users SET role = ?, updated_at = ? WHERE id = ?').run(role, now, uid);
      }
      items.push(getUserById(uid));
    }

    return { affectedCount: items.length, skippedIds, errors, items };
  });

  const getUserAdminDetail = (userId) => {
    const user = getUserById(userId);
    if (!user) return null;
    const readingsRes = listReadings({ ownerId: userId, limit: 200, offset: 0 });
    const invRows = sqlite.prepare(`
      SELECT i.*, COALESCE(u.display_name, u.username) AS created_by_name
      FROM invitations i
      LEFT JOIN users u ON u.id = i.created_by
      WHERE i.created_by = ?
      ORDER BY i.created_at DESC
    `).all(userId);
    const usagesMap = loadUsagesMap(invRows.map((r) => r.id));
    return {
      user,
      readings: readingsRes.items,
      readingsTotal: readingsRes.total,
      analytics: getVerificationAnalytics(userId),
      activeStrategy: getActiveStrategy(userId),
      strategies: listStrategies(userId),
      sessions: listUserSessions(userId),
      inviter: user.invitedBy ? getUserById(user.invitedBy) : null,
      invitedUsers: listInvitedUsersBy(userId),
      invitations: invRows.map((r) => formatInvitationRow(r, usagesMap.get(r.id) || []))
    };
  };

  const adminCreateUser = ({ username, email = null, password, displayName = '', role = 'user', status = 'active' } = {}) => {
    const cleanUsername = String(username || '').trim();
    const rawPassword = String(password || '');
    const cleanEmail = email && String(email).trim() ? String(email).trim().toLowerCase() : null;
    if (cleanUsername.length < 2 || cleanUsername.length > 32 || /\s/.test(cleanUsername)) {
      throw new Error('用户名须为 2~32 位非空白字符');
    }
    if (rawPassword.length < 6) {
      throw new Error('密码长度不能少于 6 位');
    }
    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new Error('邮箱格式不正确');
    }
    if (!VALID_ROLES.has(role)) {
      throw new Error('无效的用户角色（仅支持 user 或 admin）');
    }
    if (!VALID_USER_STATUSES.has(status)) {
      throw new Error('无效的账号状态（支持 active / pending / rejected / disabled）');
    }
    const passwordHash = hashPassword(rawPassword);
    return createUser({
      username: cleanUsername,
      email: cleanEmail,
      displayName: displayName || cleanUsername,
      passwordHash,
      role,
      status
    });
  };

  const adminUpdateUser = (userId, { displayName, email, bio, role, status, reviewNote, resetPassword } = {}, { operatorId } = {}) => runInTransaction(() => {
    const current = sqlite.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!current) {
      throw new Error(`未找到用户账号: ${userId}`);
    }

    const nextRole = role !== undefined ? role : current.role;
    const nextStatus = status !== undefined ? status : current.status;
    if (!VALID_ROLES.has(nextRole)) {
      throw new Error('无效的用户角色（仅支持 user 或 admin）');
    }
    if (!VALID_USER_STATUSES.has(nextStatus)) {
      throw new Error('无效的账号状态（支持 active / pending / rejected / disabled）');
    }
    if (operatorId && operatorId === userId && nextStatus !== 'active') {
      throw new Error('禁止管理员禁用或停用当前登录的自身账号');
    }
    if (current.role === 'admin' && current.status === 'active' && (nextRole !== 'admin' || nextStatus !== 'active')) {
      const activeAdmins = Number(sqlite.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND status = 'active'").get().cnt);
      if (activeAdmins <= 1) {
        throw new Error('系统至少需保留 1 名活跃管理员，禁止降权或禁用最后一个管理员');
      }
    }

    const sets = [];
    const params = [];
    if (displayName !== undefined) {
      const trimmed = String(displayName || '').trim();
      if (!trimmed) throw new Error('昵称不能为空');
      sets.push('display_name = ?');
      params.push(trimmed);
    }
    if (email !== undefined) {
      const cleanEmail = email && String(email).trim() ? String(email).trim().toLowerCase() : null;
      if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        throw new Error('邮箱格式不正确');
      }
      if (cleanEmail) {
        const dup = sqlite.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?) AND id != ?').get(cleanEmail, userId);
        if (dup) throw new Error('该邮箱已被其他账号使用');
      }
      sets.push('email = ?');
      params.push(cleanEmail);
    }
    if (bio !== undefined) {
      sets.push('bio = ?');
      params.push(String(bio || '').trim().slice(0, 500));
    }
    if (role !== undefined) {
      sets.push('role = ?');
      params.push(nextRole);
    }
    if (status !== undefined) {
      sets.push('status = ?');
      params.push(nextStatus);
    }
    if (reviewNote !== undefined) {
      sets.push('review_note = ?');
      params.push(String(reviewNote || '').trim().slice(0, 500));
    }
    const shouldResetPassword = resetPassword !== undefined && String(resetPassword).length > 0;
    if (shouldResetPassword) {
      const pwd = String(resetPassword);
      if (pwd.length < 6) {
        throw new Error('重置密码长度不能少于 6 位');
      }
      sets.push('password_hash = ?');
      params.push(hashPassword(pwd));
    }

    if (sets.length > 0) {
      sets.push('updated_at = ?');
      params.push(nextTimestamp(), userId);
      sqlite.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...params);
    }
    if (nextStatus !== 'active' || shouldResetPassword) {
      sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    }
    return getUserById(userId);
  });

  const adminDeleteUser = (userId, { operatorId } = {}) => runInTransaction(() => {
    const current = sqlite.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!current) {
      throw new Error(`未找到用户账号: ${userId}`);
    }
    if (operatorId && operatorId === userId) {
      throw new Error('禁止管理员删除当前登录的自身账号');
    }
    if (current.role === 'admin') {
      const activeAdmins = Number(sqlite.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND status = 'active'").get().cnt);
      const totalAdmins = Number(sqlite.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin'").get().cnt);
      if ((current.status === 'active' && activeAdmins <= 1) || totalAdmins <= 1) {
        throw new Error('系统至少需保留 1 名活跃管理员，禁止删除最后一个管理员');
      }
    }

    const now = nextTimestamp();
    sqlite.prepare("UPDATE invitations SET status = 'revoked', updated_at = ? WHERE created_by = ? AND status = 'active'").run(now, userId);
    sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    sqlite.prepare('DELETE FROM ai_interpretations WHERE owner_id = ?').run(userId);
    sqlite.prepare('DELETE FROM verifications WHERE owner_id = ?').run(userId);
    sqlite.prepare('DELETE FROM readings WHERE owner_id = ?').run(userId);
    sqlite.prepare('DELETE FROM strategy_profiles WHERE owner_id = ?').run(userId);
    sqlite.prepare('DELETE FROM optimization_runs WHERE owner_id = ?').run(userId);
    sqlite.prepare('DELETE FROM ai_configs WHERE owner_id = ?').run(userId);
    sqlite.prepare('DELETE FROM cleared_readings WHERE owner_id = ?').run(userId);
    sqlite.prepare('DELETE FROM users WHERE id = ?').run(userId);

    return { deleted: true, userId, username: current.username };
  });

  const listReadingsAdmin = ({
    userIds,
    chartIds,
    mode,
    category,
    outcome,
    onlyVerified = false,
    search,
    limit = 50,
    offset = 0
  } = {}) => {
    const where = ['r.deleted_at IS NULL'];
    const params = [];
    const cleanUserIds = normalizeIdList(userIds);
    const cleanChartIds = normalizeIdList(chartIds);

    if (cleanUserIds.length > 0) {
      where.push(`r.owner_id IN (${cleanUserIds.map(() => '?').join(',')})`);
      params.push(...cleanUserIds);
    }
    if (cleanChartIds.length > 0) {
      where.push(`r.chart_id IN (${cleanChartIds.map(() => '?').join(',')})`);
      params.push(...cleanChartIds);
    }
    if (mode) {
      where.push('r.mode = ?');
      params.push(mode);
    }
    if (category) {
      where.push('r.category_id = ?');
      params.push(category);
    }
    if (onlyVerified === true || onlyVerified === 'true' || onlyVerified === '1') {
      where.push("v.outcome IN ('accurate', 'partial', 'inaccurate')");
    }
    if (outcome) {
      if (outcome === 'pending') {
        where.push("(v.outcome IS NULL OR v.outcome = 'pending')");
      } else {
        where.push('v.outcome = ?');
        params.push(outcome);
      }
    }
    if (search && String(search).trim()) {
      const kw = `%${String(search).trim()}%`;
      where.push(`(
        r.chart_id LIKE ? OR r.question LIKE ? OR r.ben_name LIKE ?
        OR r.bian_name LIKE ? OR r.category_name LIKE ? OR r.rule_summary LIKE ?
        OR COALESCE(u.username, '') LIKE ? OR COALESCE(u.display_name, '') LIKE ?
        OR COALESCE(v.actual_event, '') LIKE ? OR COALESCE(v.user_notes, '') LIKE ?
      )`);
      params.push(kw, kw, kw, kw, kw, kw, kw, kw, kw, kw);
    }

    const whereSql = `WHERE ${where.join(' AND ')}`;
    const total = Number(sqlite.prepare(`
      SELECT COUNT(*) AS cnt
      FROM readings r
      LEFT JOIN users u ON u.id = r.owner_id
      LEFT JOIN verifications v ON v.chart_id = r.chart_id AND v.owner_id = r.owner_id AND v.deleted_at IS NULL
      ${whereSql}
    `).get(...params).cnt);

    const safeLimit = Math.min(500, Math.max(1, Number(limit) || 50));
    const safeOffset = Math.max(0, Number(offset) || 0);
    const rows = sqlite.prepare(`
      SELECT
        r.chart_id, r.owner_id, r.created_at, r.updated_at, r.mode, r.method, r.question,
        r.category_id, r.category_name, r.ben_name, r.bian_name,
        r.rule_summary, r.strategy_version_id,
        u.username AS owner_username, u.display_name AS owner_display_name,
        sp.version AS strategy_version, sp.name AS strategy_name,
        v.outcome AS v_outcome, v.accuracy_score AS v_score, v.timing_match AS v_timing,
        v.actual_event AS v_actual_event, v.feedback_tags_json AS v_tags,
        v.user_notes AS v_notes, v.created_at AS v_created_at, v.updated_at AS v_updated_at,
        (SELECT COUNT(*) FROM ai_interpretations ai WHERE ai.chart_id = r.chart_id AND ai.owner_id = r.owner_id AND ai.role = 'assistant') AS ai_count
      FROM readings r
      LEFT JOIN users u ON u.id = r.owner_id
      LEFT JOIN verifications v ON v.chart_id = r.chart_id AND v.owner_id = r.owner_id AND v.deleted_at IS NULL
      LEFT JOIN strategy_profiles sp ON sp.id = r.strategy_version_id
      ${whereSql}
      ORDER BY r.created_at DESC
      LIMIT ? OFFSET ?
    `).all(...params, safeLimit, safeOffset);

    const items = rows.map((row) => ({
      chartId: row.chart_id,
      ownerId: row.owner_id,
      ownerUsername: row.owner_username || (row.owner_id === DEFAULT_OWNER ? DEFAULT_OWNER : row.owner_id),
      ownerDisplayName: row.owner_display_name || (row.owner_id === DEFAULT_OWNER ? '本地离线空间' : row.owner_id),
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
      strategyVersion: row.strategy_version === null ? null : Number(row.strategy_version),
      strategyName: row.strategy_name || null,
      interpretationsCount: Number(row.ai_count || 0),
      verification: row.v_outcome
        ? {
          chartId: row.chart_id,
          outcome: row.v_outcome,
          accuracyScore: row.v_score === null ? null : Number(row.v_score),
          timingMatch: row.v_timing,
          actualEvent: row.v_actual_event,
          feedbackTags: JSON.parse(row.v_tags || '[]'),
          userNotes: row.v_notes,
          createdAt: row.v_created_at,
          updatedAt: row.v_updated_at
        }
        : null
    }));

    return { items, total };
  };

  const getReadingAdmin = (chartId, ownerId = null) => {
    const row = ownerId
      ? sqlite.prepare('SELECT * FROM readings WHERE chart_id = ? AND owner_id = ? AND deleted_at IS NULL').get(chartId, ownerId)
      : sqlite.prepare('SELECT * FROM readings WHERE chart_id = ? AND deleted_at IS NULL').get(chartId);
    if (!row) return null;

    const owner = row.owner_id;
    const ownerRow = sqlite.prepare('SELECT id, username, display_name, role, status FROM users WHERE id = ?').get(owner);
    const verificationRow = sqlite.prepare('SELECT * FROM verifications WHERE chart_id = ? AND owner_id = ? AND deleted_at IS NULL').get(chartId, owner);
    const strategyVersion = row.strategy_version_id ? getStrategyById(row.strategy_version_id, owner) : null;
    return {
      owner: ownerRow
        ? {
          id: ownerRow.id,
          username: ownerRow.username,
          displayName: ownerRow.display_name,
          role: ownerRow.role,
          status: ownerRow.status
        }
        : {
          id: owner,
          username: owner === DEFAULT_OWNER ? DEFAULT_OWNER : owner,
          displayName: owner === DEFAULT_OWNER ? '本地离线空间' : owner,
          role: 'user',
          status: 'active'
        },
      reading: {
        chartId: row.chart_id,
        ownerId: owner,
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
        strategyVersionId: row.strategy_version_id === null ? null : Number(row.strategy_version_id)
      },
      chart: JSON.parse(row.chart_json),
      verification: formatVerificationRow(verificationRow),
      interpretations: listInterpretations(chartId, owner),
      strategyVersion,
      strategy: strategyVersion
    };
  };

  const adminUpsertVerification = (chartId, ownerId, payload = {}) => {
    const target = ownerId
      ? sqlite.prepare('SELECT owner_id FROM readings WHERE chart_id = ? AND owner_id = ? AND deleted_at IS NULL').get(chartId, ownerId)
      : sqlite.prepare('SELECT owner_id FROM readings WHERE chart_id = ? AND deleted_at IS NULL').get(chartId);
    if (!target) {
      throw new Error(`未找到对应卦盘记录: ${chartId}`);
    }
    return upsertVerification(chartId, payload, target.owner_id);
  };

  const adminDeleteReading = (chartId, ownerId = null) => {
    const target = ownerId
      ? sqlite.prepare('SELECT owner_id FROM readings WHERE chart_id = ? AND owner_id = ? AND deleted_at IS NULL').get(chartId, ownerId)
      : sqlite.prepare('SELECT owner_id FROM readings WHERE chart_id = ? AND deleted_at IS NULL').get(chartId);
    if (!target) {
      return { deleted: false, chartId };
    }
    return deleteReading(chartId, target.owner_id);
  };

  const adminBatchDeleteReadings = ({ items = [], chartIds = [] } = {}) => runInTransaction(() => {
    const targets = [];
    const seen = new Set();
    if (Array.isArray(items) && items.length > 0) {
      for (const item of items) {
        const cid = String(item?.chartId || '').trim();
        if (!cid || seen.has(cid)) continue;
        seen.add(cid);
        targets.push({ chartId: cid, ownerId: item?.ownerId ? String(item.ownerId).trim() : null });
      }
    } else {
      for (const cid of normalizeIdList(chartIds)) {
        if (seen.has(cid)) continue;
        seen.add(cid);
        targets.push({ chartId: cid, ownerId: null });
      }
    }
    if (targets.length === 0) {
      throw new Error('请至少提供 1 条待删除的卦录编号');
    }
    const deletedChartIds = [];
    for (const t of targets) {
      const res = adminDeleteReading(t.chartId, t.ownerId);
      if (res.deleted) deletedChartIds.push(t.chartId);
    }
    return { deletedCount: deletedChartIds.length, deletedChartIds };
  });

  const exportReadingsAdmin = ({ userIds = [], chartIds = [] } = {}) => {
    const cleanUserIds = normalizeIdList(userIds);
    const cleanChartIds = normalizeIdList(chartIds);
    const where = ['r.deleted_at IS NULL'];
    const params = [];
    if (cleanUserIds.length > 0) {
      where.push(`r.owner_id IN (${cleanUserIds.map(() => '?').join(',')})`);
      params.push(...cleanUserIds);
    }
    if (cleanChartIds.length > 0) {
      where.push(`r.chart_id IN (${cleanChartIds.map(() => '?').join(',')})`);
      params.push(...cleanChartIds);
    }
    const rows = sqlite.prepare(`
      SELECT
        r.*,
        u.username AS owner_username,
        u.display_name AS owner_display_name,
        v.outcome AS v_outcome, v.accuracy_score AS v_score, v.timing_match AS v_timing,
        v.actual_event AS v_actual_event, v.feedback_tags_json AS v_tags,
        v.user_notes AS v_notes, v.created_at AS v_created_at, v.updated_at AS v_updated_at
      FROM readings r
      LEFT JOIN users u ON u.id = r.owner_id
      LEFT JOIN verifications v ON v.chart_id = r.chart_id AND v.owner_id = r.owner_id AND v.deleted_at IS NULL
      WHERE ${where.join(' AND ')}
      ORDER BY r.created_at DESC
    `).all(...params);

    const items = rows.map((row) => ({
      chartId: row.chart_id,
      ownerId: row.owner_id,
      ownerUsername: row.owner_username || (row.owner_id === DEFAULT_OWNER ? DEFAULT_OWNER : row.owner_id),
      ownerDisplayName: row.owner_display_name || (row.owner_id === DEFAULT_OWNER ? '本地离线空间' : row.owner_id),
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
      chart: JSON.parse(row.chart_json),
      verification: row.v_outcome
        ? {
          chartId: row.chart_id,
          outcome: row.v_outcome,
          accuracyScore: row.v_score === null ? null : Number(row.v_score),
          timingMatch: row.v_timing,
          actualEvent: row.v_actual_event,
          feedbackTags: JSON.parse(row.v_tags || '[]'),
          userNotes: row.v_notes,
          createdAt: row.v_created_at,
          updatedAt: row.v_updated_at
        }
        : null,
      interpretations: listInterpretations(row.chart_id, row.owner_id)
    }));

    return {
      exportedAt: new Date().toISOString(),
      total: items.length,
      items
    };
  };

  const getCohortAnalytics = ({ userIds = [], chartIds = [] } = {}) => {
    const cleanUserIds = normalizeIdList(userIds);
    const cleanChartIds = normalizeIdList(chartIds);
    const where = ['r.deleted_at IS NULL'];
    const params = [];

    if (cleanUserIds.length > 0) {
      where.push(`r.owner_id IN (${cleanUserIds.map(() => '?').join(',')})`);
      params.push(...cleanUserIds);
    }
    if (cleanChartIds.length > 0) {
      where.push(`r.chart_id IN (${cleanChartIds.map(() => '?').join(',')})`);
      params.push(...cleanChartIds);
    }

    const rows = sqlite.prepare(`
      SELECT
        r.chart_id, r.owner_id, r.created_at, r.mode, r.method, r.question,
        r.category_id, r.category_name, r.ben_name, r.bian_name,
        r.rule_summary, r.strategy_version_id,
        u.username AS owner_username, u.display_name AS owner_display_name,
        sp.version AS strategy_version, sp.name AS strategy_name,
        v.outcome, v.accuracy_score, v.timing_match, v.actual_event,
        v.feedback_tags_json, v.user_notes, v.updated_at
      FROM readings r
      LEFT JOIN users u ON u.id = r.owner_id
      LEFT JOIN verifications v ON v.chart_id = r.chart_id AND v.owner_id = r.owner_id AND v.deleted_at IS NULL
      LEFT JOIN strategy_profiles sp ON sp.id = r.strategy_version_id
      WHERE ${where.join(' AND ')}
      ORDER BY COALESCE(v.updated_at, r.created_at) DESC
    `).all(...params);

    const agg = aggregateVerificationRows(rows, { includeOwner: true, caseLimit: 200 });
    return {
      ...agg,
      verifiedCases: agg.recentVerifiedCases,
      selectedUserIds: cleanUserIds,
      selectedChartIds: cleanChartIds
    };
  };

  const applyStrategyToTargetScope = ({
    config,
    name,
    changeSummary = '',
    rationale = '',
    evidenceChartIds = [],
    targetScope = 'global_default',
    userIds = [],
    createdBy = 'admin-optimizer'
  } = {}) => {
    if (!VALID_TARGET_SCOPES.has(targetScope)) {
      throw new Error(`无效的下发范围 targetScope: ${targetScope}`);
    }
    return runInTransaction(() => {
      let targets = [];
      if (targetScope === 'all_users') {
        targets = sqlite.prepare('SELECT id FROM users ORDER BY created_at ASC').all().map(row => row.id);
      } else if (targetScope === 'selected_users') {
        const ids = normalizeIdList(userIds);
        if (!ids.length) throw new Error('选择推送至指定用户时，请至少选定 1 位用户');
        targets = sqlite.prepare(`SELECT id FROM users WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids).map(row => row.id);
        if (!targets.length) throw new Error('未找到有效的目标用户');
      }
      const owners = targetScope === 'selected_users' ? targets : [GLOBAL_STRATEGY_OWNER, DEFAULT_OWNER, ...targets];
      // 先冻结每个目标自己的生效版本，避免新建用户基线误继承本次即将更新的全局模板。
      const rollbackTargets = owners.map(ownerId => {
        const previous = getActiveStrategy(ownerId);
        return { ownerId, previousId: previous.id, previousHash: createHash('sha256').update(JSON.stringify(previous.config)).digest('hex') };
      });
      const result = { targetScope, affectedUserCount: targets.length, affectedUserIds: targets, appliedStrategies: [], rollbackTargets };
      for (const entry of rollbackTargets) {
        const strategy = createStrategyVersion({
          ownerId: entry.ownerId, name: name || '管理员定向策略更新', config, changeSummary,
          rationale, evidenceChartIds, createdBy, activate: true
        });
        entry.appliedId = strategy.id;
        recordDeployment(entry.ownerId, strategy.id);
        if (entry.ownerId === GLOBAL_STRATEGY_OWNER) result.globalStrategy = strategy;
        else if (entry.ownerId === DEFAULT_OWNER) result.localStrategy = strategy;
        else result.appliedStrategies.push({ userId: entry.ownerId, strategyId: strategy.id, version: strategy.version, name: strategy.name });
      }
      return result;
    });
  };

  const rollbackAdminOptimization = (id) => runInTransaction(() => {
    const run = getOptimizationRun(id);
    if (!run || run.scopeType !== 'admin_cohort') throw new Error('未找到管理员定向决策提案');
    if (run.status === 'rolled_back') return { run, changed: false };
    if (run.status !== 'applied') throw new Error('仅已下发生效的提案可以回退');

    const receipt = run.metrics.appliedResult;
    const conflict = message => Object.assign(new Error(message), { statusCode: 409 });
    if (!receipt) throw conflict('缺少原始下发记录，无法安全回退');
    let targets = receipt.rollbackTargets;
    if (!targets) {
      // 兼容旧版：仅按当时的下发回执及其父版本恢复，不使用当前用户列表或版本号减一。
      const ids = receipt.affectedUserIds;
      if (!Array.isArray(ids) || ids.length !== receipt.affectedUserCount) throw conflict('历史回执不完整，无法安全回退');
      const owners = run.targetScope === 'selected_users' ? ids : [GLOBAL_STRATEGY_OWNER, DEFAULT_OWNER, ...ids];
      targets = owners.map(ownerId => {
        let appliedId = ownerId === GLOBAL_STRATEGY_OWNER ? receipt.globalStrategy?.id
          : ownerId === DEFAULT_OWNER ? receipt.localStrategy?.id
          : receipt.appliedStrategies?.find(item => item.userId === ownerId)?.strategyId;
        if (!appliedId && run.targetScope === 'all_users') {
          const global = receipt.globalStrategy;
          if (!global?.name.startsWith(`定向决策 #${run.id} · `)) throw conflict('无法识别历史全站下发记录');
          const matches = sqlite.prepare('SELECT id FROM strategy_profiles WHERE owner_id = ? AND name = ? AND created_by = ? AND id > ?')
            .all(ownerId, global.name, global.createdBy, global.id);
          if (matches.length === 1) appliedId = matches[0].id;
        }
        const version = appliedId && getStrategyById(appliedId, ownerId);
        if (!version?.parentVersionId) throw conflict('无法唯一确定历史下发版本或父版本，未修改任何策略');
        return { ownerId, appliedId, previousId: version.parentVersionId };
      });
    }
    if (!targets.length) throw conflict('缺少下发目标，无法安全回退');
    for (const { ownerId, appliedId, previousId, previousHash } of targets) {
      const applied = getStrategyById(appliedId, ownerId);
      const previous = getStrategyById(previousId, ownerId);
      if (!applied?.isActive || applied.parentVersionId !== previousId || !previous
          || (previousHash && previousHash !== createHash('sha256').update(JSON.stringify(previous.config)).digest('hex'))) {
        throw conflict('目标策略已切换或历史版本不可用，本次未回退任何目标');
      }
      activateStrategyVersion(previousId, ownerId);
      recordDeployment(ownerId, previousId);
    }
    return { run: updateOptimizationRun(id, { status: 'rolled_back', resolvedAt: nextTimestamp() }), changed: true };
  });

  // ==================== 安全审计日志、账号数据导出、全站备份与运维健康 ====================

  const recordAuditLog = ({
    actorId = null,
    actorUsername = null,
    action,
    targetType = null,
    targetId = null,
    ip = null,
    requestId = null,
    status = 'ok',
    detail = null
  }) => {
    const cleanAction = String(action || '').trim();
    if (!cleanAction) {
      throw new Error('审计日志缺少必填动作标识 action');
    }
    const createdAt = nextTimestamp();
    const detailJson = detail !== null && detail !== undefined ? JSON.stringify(detail) : null;
    const res = sqlite.prepare(`
      INSERT INTO audit_logs (
        actor_id, actor_username, action, target_type, target_id,
        ip, request_id, status, detail_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      actorId ? String(actorId) : null,
      actorUsername ? String(actorUsername) : null,
      cleanAction,
      targetType ? String(targetType) : null,
      targetId !== null && targetId !== undefined ? String(targetId) : null,
      ip ? String(ip).slice(0, 64) : null,
      requestId ? String(requestId).slice(0, 64) : null,
      String(status || 'ok'),
      detailJson,
      createdAt
    );
    return formatAuditLogRow(sqlite.prepare('SELECT * FROM audit_logs WHERE id = ?').get(res.lastInsertRowid));
  };

  const listAuditLogs = ({ action, actor, status, search, limit = 80, offset = 0 } = {}) => {
    const where = [];
    const params = [];
    if (action && String(action).trim()) {
      const act = String(action).trim();
      if (act.includes('.')) {
        where.push('action = ?');
        params.push(act);
      } else {
        where.push('(action = ? OR action LIKE ?)');
        params.push(act, `${act}.%`);
      }
    }
    if (actor && String(actor).trim()) {
      const kw = String(actor).trim();
      where.push('(actor_id = ? OR LOWER(COALESCE(actor_username, \'\')) LIKE LOWER(?))');
      params.push(kw, `%${kw}%`);
    }
    if (status && String(status).trim()) {
      where.push('status = ?');
      params.push(String(status).trim());
    }
    if (search && String(search).trim()) {
      const kw = `%${String(search).trim()}%`;
      where.push(`(
        action LIKE ? OR COALESCE(actor_username, '') LIKE ? OR COALESCE(actor_id, '') LIKE ?
        OR COALESCE(target_type, '') LIKE ? OR COALESCE(target_id, '') LIKE ?
        OR COALESCE(ip, '') LIKE ? OR COALESCE(request_id, '') LIKE ? OR COALESCE(detail_json, '') LIKE ?
      )`);
      params.push(kw, kw, kw, kw, kw, kw, kw, kw);
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = Number(sqlite.prepare(`SELECT COUNT(*) AS cnt FROM audit_logs ${whereSql}`).get(...params).cnt);
    const safeLimit = Math.min(500, Math.max(1, Number(limit) || 80));
    const safeOffset = Math.max(0, Number(offset) || 0);
    const rows = sqlite.prepare(`
      SELECT * FROM audit_logs
      ${whereSql}
      ORDER BY id DESC
      LIMIT ? OFFSET ?
    `).all(...params, safeLimit, safeOffset);

    return { items: rows.map(formatAuditLogRow), total };
  };

  const exportAccountBundle = (ownerId = DEFAULT_OWNER) => {
    const owner = ownerId || DEFAULT_OWNER;
    const readingRows = sqlite.prepare(`
      SELECT * FROM readings
      WHERE owner_id = ? AND deleted_at IS NULL
      ORDER BY created_at DESC
    `).all(owner);
    const readings = readingRows.map((row) => ({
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
      chart: JSON.parse(row.chart_json)
    }));

    const verifications = sqlite.prepare(`
      SELECT v.* FROM verifications v
      JOIN readings r ON r.chart_id = v.chart_id AND r.owner_id = v.owner_id
      WHERE v.owner_id = ? AND v.deleted_at IS NULL AND r.deleted_at IS NULL
      ORDER BY v.updated_at DESC
    `).all(owner).map(formatVerificationRow);

    const interpretations = sqlite.prepare(`
      SELECT ai.* FROM ai_interpretations ai
      JOIN readings r ON r.chart_id = ai.chart_id AND r.owner_id = ai.owner_id
      WHERE ai.owner_id = ? AND r.deleted_at IS NULL
      ORDER BY ai.id ASC
    `).all(owner).map(formatInterpretationRow);

    const strategies = listStrategies(owner);
    const aiConfigs = listAiConfigs(owner);

    return {
      exportedAt: new Date().toISOString(),
      version: '1.0.0',
      ownerId: owner,
      user: owner !== DEFAULT_OWNER ? getUserById(owner) : null,
      readings,
      verifications,
      interpretations,
      strategies,
      aiConfigs
    };
  };

  const exportAdminBackup = () => {
    const readingRows = sqlite.prepare(`
      SELECT * FROM readings
      WHERE deleted_at IS NULL
      ORDER BY created_at DESC
    `).all();
    const readings = readingRows.map((row) => ({
      chartId: row.chart_id,
      ownerId: row.owner_id,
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
      chart: JSON.parse(row.chart_json)
    }));

    const verifications = sqlite.prepare(`
      SELECT v.* FROM verifications v
      JOIN readings r ON r.chart_id = v.chart_id AND r.owner_id = v.owner_id
      WHERE v.deleted_at IS NULL AND r.deleted_at IS NULL
      ORDER BY v.updated_at DESC
    `).all().map((row) => ({ ownerId: row.owner_id, ...formatVerificationRow(row) }));

    const interpretations = sqlite.prepare(`
      SELECT ai.* FROM ai_interpretations ai
      JOIN readings r ON r.chart_id = ai.chart_id AND r.owner_id = ai.owner_id
      WHERE r.deleted_at IS NULL
      ORDER BY ai.id ASC
    `).all().map((row) => ({ ownerId: row.owner_id, ...formatInterpretationRow(row) }));

    const strategies = sqlite.prepare('SELECT * FROM strategy_profiles ORDER BY owner_id ASC, version ASC')
      .all()
      .map((row) => ({ ownerId: row.owner_id, ...formatStrategyRow(row) }));

    const optimizationRuns = sqlite.prepare('SELECT * FROM optimization_runs ORDER BY id DESC')
      .all()
      .map(formatOptimizationRow);

    const aiConfigs = sqlite.prepare('SELECT * FROM ai_configs WHERE deleted_at IS NULL ORDER BY owner_id ASC, id ASC')
      .all()
      .map((row) => ({ ownerId: row.owner_id, ...formatAiConfigRow(row, false) }));

    return {
      exportedAt: new Date().toISOString(),
      version: '1.0.0',
      type: 'admin-full-backup',
      overview: getAdminOverview(),
      settings: getAuthPolicy(),
      users: listUsersAdmin(),
      invitations: listInvitationsAdmin().items,
      readings,
      verifications,
      interpretations,
      strategies,
      optimizationRuns,
      aiConfigs,
      recentAuditLogs: listAuditLogs({ limit: 200, offset: 0 }).items
    };
  };

  const ping = () => {
    if (closed) return false;
    const row = sqlite.prepare('SELECT 1 AS ok').get();
    return Number(row?.ok) === 1;
  };

  const checkpointWal = () => {
    if (closed || targetPath === ':memory:') {
      return { ok: true, skipped: true };
    }
    const row = sqlite.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
    return { ok: true, result: row || null };
  };

  const close = () => {
    if (!closed) {
      closed = true;
      sqlite.close();
    }
  };

  const baseDb = {
    dbPath: targetPath,
    close,
    ping,
    checkpointWal,
    nextTimestamp,
    ensureDefaultAdmin,
    ensureOwnerBaselineStrategy,
    getGlobalDefaultStrategy,
    getStrategyDeployment,
    receiveStrategyDeployment,
    saveReading,
    listReadings,
    getReading,
    deleteReading,
    importReadings,
    saveInterpretation,
    listInterpretations,
    upsertVerification,
    getVerificationAnalytics,
    getActiveStrategy,
    listStrategies,
    getStrategyById,
    createStrategyVersion,
    activateStrategyVersion,
    createOptimizationRun,
    listOptimizationRuns,
    listAdminOptimizationRuns,
    rollbackAdminOptimization,
    runInTransaction,
    getOptimizationRun,
    updateOptimizationRun,
    listAiConfigs,
    getActiveAiConfig,
    getAiConfigById,
    upsertAiConfig,
    activateAiConfig,
    deleteAiConfig,
    getAuthPolicy,
    updateAuthPolicy,
    inspectInvitation,
    getInvitationById,
    createInvitations,
    listInvitationsAdmin,
    updateInvitationAdmin,
    deleteInvitationAdmin,
    getAccountInvitesOverview,
    createAccountInvite,
    revokeAccountInvite,
    createUser,
    registerUserWithPolicy,
    recordUserLogin,
    findUserByAccount,
    getUserById,
    getUserAccountStats,
    updateUserProfile,
    createSession,
    getSessionUser,
    deleteSession,
    listUserSessions,
    revokeUserSession,
    revokeOtherUserSessions,
    revokeAllUserSessions,
    purgeExpiredSessions,
    claimLocalDataToUser,
    importAccountBundle,
    clearUserData,
    selfDeleteUser,
    getAdminOverview,
    listUsersAdmin,
    listReviewsAdmin,
    adminApproveUser,
    adminRejectUser,
    adminBatchUserAction,
    getUserAdminDetail,
    adminCreateUser,
    adminUpdateUser,
    adminDeleteUser,
    listReadingsAdmin,
    getReadingAdmin,
    adminUpsertVerification,
    adminDeleteReading,
    adminBatchDeleteReadings,
    exportReadingsAdmin,
    getCohortAnalytics,
    applyStrategyToTargetScope,
    getSyncState,
    checkDesktopSyncDestination,
    setSyncState,
    clearSyncState,
    exportSyncSnapshot,
    applySyncRecords,
    recordAuditLog,
    listAuditLogs,
    exportAccountBundle,
    exportAdminBackup,
    maskApiKey
  };

  /**
   * 返回自动绑定指定 ownerId 的多租户隔离视图，使 interpreter / optimizer / provider 等既有模块无需修改即可实现完整租户隔离。
   *
   * @param {string} [ownerId='local'] 目标租户标识（已登录用户 ID 或 'local'）
   * @returns {object} 绑定租户作用域的数据库句柄
   */
  baseDb.forOwner = (ownerId = DEFAULT_OWNER) => {
    const owner = ownerId || DEFAULT_OWNER;
    return {
      ...baseDb,
      ownerId: owner,
      saveReading: (chart, strategyVersionId) => saveReading(chart, strategyVersionId, owner),
      listReadings: (opts = {}) => listReadings({ ...opts, ownerId: owner }),
      getReading: (chartId) => getReading(chartId, owner),
      deleteReading: (chartId, opts) => deleteReading(chartId, owner, opts),
      importReadings: (items) => importReadings(items, owner),
      saveInterpretation: (payload) => saveInterpretation({ ...payload, ownerId: owner }),
      listInterpretations: (chartId) => listInterpretations(chartId, owner),
      upsertVerification: (chartId, payload) => upsertVerification(chartId, payload, owner),
      getVerificationAnalytics: () => getVerificationAnalytics(owner),
      getActiveStrategy: () => getActiveStrategy(owner),
      listStrategies: () => listStrategies(owner),
      getStrategyById: (id) => getStrategyById(id, owner),
      createStrategyVersion: (payload) => createStrategyVersion({ ...payload, ownerId: owner }),
      activateStrategyVersion: (id) => activateStrategyVersion(id, owner),
      createOptimizationRun: (payload) => createOptimizationRun({ ...payload, ownerId: owner }),
      listOptimizationRuns: (limit) => listOptimizationRuns(limit, owner),
      getOptimizationRun: (id) => getOptimizationRun(id, owner),
      updateOptimizationRun: (id, patch) => updateOptimizationRun(id, patch, owner),
      listAiConfigs: () => listAiConfigs(owner),
      getActiveAiConfig: (opts = {}) => getActiveAiConfig({ ...opts, ownerId: owner }),
      getAiConfigById: (id, opts = {}) => getAiConfigById(id, { ...opts, ownerId: owner }),
      upsertAiConfig: (data) => upsertAiConfig(data, owner),
      activateAiConfig: (id) => activateAiConfig(id, owner),
      deleteAiConfig: (id, opts) => deleteAiConfig(id, owner, opts),
      exportSyncSnapshot: (since, opts) => exportSyncSnapshot(owner, since, opts),
      applySyncRecords: (incoming, opts) => applySyncRecords(owner, incoming, opts),
      exportAccountBundle: () => exportAccountBundle(owner)
    };
  };

  return baseDb;
}
