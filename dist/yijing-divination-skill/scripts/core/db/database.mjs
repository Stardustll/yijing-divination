import { randomBytes } from 'node:crypto';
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
const VALID_USER_STATUSES = new Set(['active', 'disabled']);
const VALID_SCOPE_TYPES = new Set(['self', 'admin_cohort']);
const VALID_TARGET_SCOPES = new Set(['global_default', 'selected_users', 'all_users']);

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
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
  if (includePasswordHash) {
    user.passwordHash = row.password_hash;
  }
  return user;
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
  const maxOutputTokens = row.max_output_tokens !== null && row.max_output_tokens !== undefined
    ? Number(row.max_output_tokens)
    : Number(row.max_tokens ?? 8192);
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
    maxOutputTokens,
    maxTokens: maxOutputTokens,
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

  // 4.5 users 补齐 role 与 status
  const userCols = getCols('users');
  if (!userCols.has('role')) {
    sqlite.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user'");
  }
  if (!userCols.has('status')) {
    sqlite.exec("ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active'");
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
      txDepth -= 1;
      if (isOuter) sqlite.exec('COMMIT');
      return result;
    } catch (err) {
      txDepth -= 1;
      if (isOuter) sqlite.exec('ROLLBACK');
      throw err;
    }
  };

  sqlite.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      email TEXT UNIQUE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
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
      sqlite.prepare(`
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
      sqlite.prepare("UPDATE users SET role = 'admin', status = 'active', updated_at = ? WHERE id = ?").run(now, sameName.id);
      return { created: false, promoted: true, admin: formatUserRow(sqlite.prepare('SELECT * FROM users WHERE id = ?').get(sameName.id), false) };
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

  ensureOwnerBaselineStrategy(DEFAULT_OWNER);
  ensureGlobalDefaultStrategy();
  ensureDefaultAdmin();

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

    const hasMaxOut = data.maxOutputTokens !== undefined && data.maxOutputTokens !== null && data.maxOutputTokens !== '';
    const hasLegacyMax = data.maxTokens !== undefined && data.maxTokens !== null && data.maxTokens !== '';
    const rawMaxOut = hasMaxOut ? Number(data.maxOutputTokens) : (hasLegacyMax ? Number(data.maxTokens) : NaN);
    const maxOutputTokens = Number.isFinite(rawMaxOut)
      ? (Math.round(rawMaxOut) <= 0 ? 0 : Math.min(262144, Math.max(128, Math.round(rawMaxOut))))
      : (existing
        ? Number(existing.max_output_tokens ?? existing.max_tokens ?? 8192)
        : (preset.defaultMaxOutputTokens ?? 8192));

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
            temperature = ?, max_tokens = ?, context_window = ?, max_output_tokens = ?,
            reasoning_effort = ?, is_active = ?, updated_at = ?, deleted_at = NULL
        WHERE id = ? AND owner_id = ?
      `).run(
        name,
        provider,
        baseUrl,
        finalApiKey,
        model,
        temperature,
        maxOutputTokens,
        contextWindow,
        maxOutputTokens,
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
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
    `).run(
      owner,
      name,
      provider,
      baseUrl,
      finalApiKey,
      model,
      temperature,
      maxOutputTokens,
      contextWindow,
      maxOutputTokens,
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

  // ==================== 账号与会话管理 ====================

  const createUser = ({ username, email = null, displayName = '', passwordHash, role = 'user', status = 'active' }) => runInTransaction(() => {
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
      INSERT INTO users (id, username, email, display_name, password_hash, role, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, cleanUsername, cleanEmail, cleanDisplayName, passwordHash, cleanRole, cleanStatus, now, now);

    ensureOwnerBaselineStrategy(id);
    return formatUserRow(sqlite.prepare('SELECT * FROM users WHERE id = ?').get(id), false);
  });

  const findUserByAccount = (account) => {
    const key = String(account || '').trim();
    if (!key) return null;
    const row = sqlite.prepare('SELECT * FROM users WHERE LOWER(username) = LOWER(?) OR LOWER(email) = LOWER(?) LIMIT 1').get(key, key);
    return formatUserRow(row, true);
  };

  const getUserById = (userId, { includePasswordHash = false } = {}) => {
    const row = sqlite.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    return formatUserRow(row, includePasswordHash);
  };

  const updateUserProfile = (userId, { displayName, email, passwordHash } = {}) => runInTransaction(() => {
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
    if (passwordHash !== undefined) {
      sets.push('password_hash = ?');
      params.push(passwordHash);
    }
    if (sets.length > 0) {
      sets.push('updated_at = ?');
      params.push(nextTimestamp(), userId);
      sqlite.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...params);
    }
    return formatUserRow(sqlite.prepare('SELECT * FROM users WHERE id = ?').get(userId), false);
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
      SELECT u.*, s.expires_at, s.last_seen_at
      FROM sessions s
      JOIN users u ON u.id = s.user_id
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

  const purgeExpiredSessions = () => {
    const res = sqlite.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(new Date().toISOString());
    return Number(res.changes);
  };

  const claimLocalDataToUser = (userId) => runInTransaction(() => {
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
      connected: Boolean(row.remote_url && row.auth_token && user),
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

  const setSyncState = (patch = {}) => {
    const cur = getSyncState({ includeToken: true });
    const remoteUrl = patch.remoteUrl !== undefined ? String(patch.remoteUrl || '').trim() : cur.remoteUrl;
    const user = patch.user !== undefined ? patch.user : cur.user;
    const authToken = patch.authToken !== undefined ? String(patch.authToken || '').trim() : cur.authToken;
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
  };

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
        maxOutputTokens: Number(row.max_output_tokens ?? row.max_tokens ?? 8192),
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

  const applySyncRecords = (ownerId = DEFAULT_OWNER, incoming = {}, { syncAiKeys = false } = {}) => runInTransaction(() => {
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
        if (cmp > 0) {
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

    // 2. 合并卦录（基于 updated_at 的 Last-Write-Wins，含软删除墓碑传播）
    for (const item of Array.isArray(incoming.readings) ? incoming.readings : []) {
      const chartId = String(item?.chartId || item?.chart?.chartId || '').trim();
      if (!chartId) continue;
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
      const maxOutputTokens = Number.isFinite(Number(cfg.maxOutputTokens))
        ? Math.max(0, Math.round(Number(cfg.maxOutputTokens)))
        : (existing ? Number(existing.max_output_tokens ?? existing.max_tokens ?? 8192) : (preset.defaultMaxOutputTokens ?? 8192));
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
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          owner,
          name,
          provider,
          String(cfg.baseUrl || ''),
          finalApiKey,
          String(cfg.model || ''),
          legacyTempNotNull ? 0.4 : null,
          maxOutputTokens,
          contextWindow,
          maxOutputTokens,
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
                max_tokens = ?, context_window = ?, max_output_tokens = ?,
                reasoning_effort = ?, is_active = ?, updated_at = ?, deleted_at = ?
            WHERE id = ? AND owner_id = ?
          `).run(
            provider,
            String(cfg.baseUrl ?? existing.base_url),
            finalApiKey,
            String(cfg.model ?? existing.model),
            maxOutputTokens,
            contextWindow,
            maxOutputTokens,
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

    const optRow = sqlite.prepare("SELECT COUNT(*) AS cnt FROM optimization_runs WHERE scope_type = 'admin_cohort'").get();
    const verifiedReadings = Number(readingRow?.verified_readings || 0);
    const accurateCount = Number(readingRow?.accurate_count || 0);
    const partialCount = Number(readingRow?.partial_count || 0);

    return {
      totalUsers: Number(userRow?.total_users || 0),
      activeUsers: Number(userRow?.active_users || 0),
      disabledUsers: Number(userRow?.disabled_users || 0),
      adminCount: Number(userRow?.admin_count || 0),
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
      where.push("(u.username LIKE ? OR u.display_name LIKE ? OR COALESCE(u.email, '') LIKE ? OR u.id LIKE ?)");
      params.push(kw, kw, kw, kw);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = sqlite.prepare(`
      SELECT
        u.*,
        COUNT(r.chart_id) AS readings_count,
        SUM(CASE WHEN v.outcome IN ('accurate', 'partial', 'inaccurate') THEN 1 ELSE 0 END) AS verified_count,
        SUM(CASE WHEN v.outcome = 'accurate' THEN 1 ELSE 0 END) AS accurate_count,
        SUM(CASE WHEN v.outcome = 'partial' THEN 1 ELSE 0 END) AS partial_count,
        AVG(CASE WHEN v.accuracy_score IS NOT NULL THEN v.accuracy_score END) AS avg_score,
        MAX(r.created_at) AS last_reading_at,
        (SELECT sp.version FROM strategy_profiles sp WHERE sp.owner_id = u.id AND sp.is_active = 1 ORDER BY sp.version DESC LIMIT 1) AS active_strategy_version,
        (SELECT sp.name FROM strategy_profiles sp WHERE sp.owner_id = u.id AND sp.is_active = 1 ORDER BY sp.version DESC LIMIT 1) AS active_strategy_name
      FROM users u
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
        id: row.id,
        username: row.username,
        email: row.email ?? null,
        displayName: row.display_name,
        role: VALID_ROLES.has(row.role) ? row.role : 'user',
        status: VALID_USER_STATUSES.has(row.status) ? row.status : 'active',
        createdAt: row.created_at,
        updatedAt: row.updated_at,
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
      throw new Error('无效的账号状态（仅支持 active 或 disabled）');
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

  const adminUpdateUser = (userId, { displayName, email, role, status, resetPassword } = {}, { operatorId } = {}) => runInTransaction(() => {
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
      throw new Error('无效的账号状态（仅支持 active 或 disabled）');
    }
    if (operatorId && operatorId === userId && nextStatus === 'disabled') {
      throw new Error('禁止管理员禁用当前登录的自身账号');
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
    if (role !== undefined) {
      sets.push('role = ?');
      params.push(nextRole);
    }
    if (status !== undefined) {
      sets.push('status = ?');
      params.push(nextStatus);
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
    if (nextStatus === 'disabled' || shouldResetPassword) {
      sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    }
    return formatUserRow(sqlite.prepare('SELECT * FROM users WHERE id = ?').get(userId), false);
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

    sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    sqlite.prepare('DELETE FROM ai_interpretations WHERE owner_id = ?').run(userId);
    sqlite.prepare('DELETE FROM verifications WHERE owner_id = ?').run(userId);
    sqlite.prepare('DELETE FROM readings WHERE owner_id = ?').run(userId);
    sqlite.prepare('DELETE FROM strategy_profiles WHERE owner_id = ?').run(userId);
    sqlite.prepare('DELETE FROM optimization_runs WHERE owner_id = ?').run(userId);
    sqlite.prepare('DELETE FROM ai_configs WHERE owner_id = ?').run(userId);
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
      if (targetScope === 'global_default') {
        const globalStrategy = createStrategyVersion({
          name: name || `全局默认策略 · 定向更新`,
          config,
          changeSummary,
          rationale,
          evidenceChartIds,
          createdBy,
          activate: true,
          ownerId: GLOBAL_STRATEGY_OWNER
        });
        const localStrategy = createStrategyVersion({
          name: name || `全局默认策略 v${globalStrategy.version}`,
          config,
          changeSummary,
          rationale,
          evidenceChartIds,
          createdBy,
          activate: true,
          ownerId: DEFAULT_OWNER
        });
        return {
          targetScope,
          affectedUserCount: 0,
          affectedUserIds: [],
          globalStrategy,
          localStrategy
        };
      }

      if (targetScope === 'selected_users') {
        const requestedIds = normalizeIdList(userIds);
        if (requestedIds.length === 0) {
          throw new Error('选择推送至指定用户时，请至少选定 1 位用户');
        }
        const validUsers = sqlite.prepare(
          `SELECT id FROM users WHERE id IN (${requestedIds.map(() => '?').join(',')})`
        ).all(...requestedIds).map((r) => r.id);
        if (validUsers.length === 0) {
          throw new Error('未找到有效的目标用户');
        }
        const appliedStrategies = [];
        for (const uid of validUsers) {
          const created = createStrategyVersion({
            name: name || `管理员定向策略更新`,
            config,
            changeSummary,
            rationale,
            evidenceChartIds,
            createdBy,
            activate: true,
            ownerId: uid
          });
          appliedStrategies.push({
            userId: uid,
            strategyId: created.id,
            version: created.version,
            name: created.name
          });
        }
        return {
          targetScope,
          affectedUserCount: validUsers.length,
          affectedUserIds: validUsers,
          appliedStrategies
        };
      }

      // all_users：同步升级全局默认模板、本地默认空间与全站全部注册用户
      const globalStrategy = createStrategyVersion({
        name: name || `全站同步策略更新`,
        config,
        changeSummary,
        rationale,
        evidenceChartIds,
        createdBy,
        activate: true,
        ownerId: GLOBAL_STRATEGY_OWNER
      });
      createStrategyVersion({
        name: name || `全站同步策略 v${globalStrategy.version}`,
        config,
        changeSummary,
        rationale,
        evidenceChartIds,
        createdBy,
        activate: true,
        ownerId: DEFAULT_OWNER
      });
      const allUsers = sqlite.prepare('SELECT id FROM users ORDER BY created_at ASC').all().map((r) => r.id);
      for (const uid of allUsers) {
        createStrategyVersion({
          name: name || `全站同步策略 v${globalStrategy.version}`,
          config,
          changeSummary,
          rationale,
          evidenceChartIds,
          createdBy,
          activate: true,
          ownerId: uid
        });
      }
      return {
        targetScope,
        affectedUserCount: allUsers.length,
        affectedUserIds: allUsers,
        globalStrategy
      };
    });
  };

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
      users: listUsersAdmin(),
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
    getOptimizationRun,
    updateOptimizationRun,
    listAiConfigs,
    getActiveAiConfig,
    getAiConfigById,
    upsertAiConfig,
    activateAiConfig,
    deleteAiConfig,
    createUser,
    findUserByAccount,
    getUserById,
    updateUserProfile,
    createSession,
    getSessionUser,
    deleteSession,
    listUserSessions,
    revokeUserSession,
    purgeExpiredSessions,
    claimLocalDataToUser,
    getAdminOverview,
    listUsersAdmin,
    adminCreateUser,
    adminUpdateUser,
    adminDeleteUser,
    listReadingsAdmin,
    getReadingAdmin,
    adminUpsertVerification,
    adminDeleteReading,
    getCohortAnalytics,
    applyStrategyToTargetScope,
    getSyncState,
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
