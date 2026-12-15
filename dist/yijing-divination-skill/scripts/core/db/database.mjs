import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PROVIDER_PRESETS } from '../ai/provider.mjs';
import { decryptSecret, encryptSecret, hasVaultKey, isEncryptedSecret } from '../server/crypto-vault.mjs';
import { initializeKeyring, resetKeyringStatus } from '../server/keyring.mjs';
import {
  aggregateVerificationRows,
  DEFAULT_OWNER,
  GLOBAL_AI_OWNER,
  enrichVerifiedCasesWithSnapshots,
  escapeSqlLike,
  formatAiConfigRow,
  formatAnnouncementRow,
  formatInterpretationRow,
  formatOptimizationRow,
  formatStrategyRow,
  formatVerificationRow,
  getBeijingDayStartIso,
  getDefaultAiPolicy,
  getDefaultDbPath,
  initDatabaseSchema,
  LEGACY_STATUS_MAP,
  maskApiKey,
  normalizeAiPolicy,
  normalizeIdList,
  sanitizeSecretText,
  VALID_AI_DISTRIBUTION_SCOPES,
  VALID_ANNOUNCEMENT_AUDIENCES,
  VALID_ANNOUNCEMENT_LEVELS,
  VALID_OUTCOMES,
  VALID_REASONING_EFFORTS,
  VALID_TIMING
} from './schema.mjs';
import { createAccountRepo } from './account-repo.mjs';
import { createStrategyRepo } from './strategy-repo.mjs';
import { createSyncRepo } from './sync-repo.mjs';

export { getDefaultDbPath, maskApiKey };

/**
 * 创建并初始化基于 Node 24 原生 node:sqlite 的多租户易学占卜与云同步数据库实例。
 * 自动启用 WAL 日志与外键级联约束，建齐账号/会话/同步与 6 张业务表，平滑无损迁移旧库并初始化 v1 正统基线策略。
 * 云端模式可启用自动密钥环：首次启动生成主密钥，用宿主密钥包装后存入数据库，避免主密钥只存在于 .env。
 *
 * @param {string} [dbPath] 数据库路径（默认 getDefaultDbPath()，支持 ':memory:'）
 * @param {object} [options] 初始化选项
 * @param {boolean} [options.keyring=true] 是否启用密钥环（默认启用；显式 false 关闭）
 * @returns {object} 数据库操作句柄
 */
export function createDatabase(dbPath = getDefaultDbPath(), options = {}) {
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
    const savepointName = isOuter ? '' : `sp_${txDepth}`;
    if (isOuter) sqlite.exec('BEGIN IMMEDIATE');
    else sqlite.exec(`SAVEPOINT ${savepointName}`);
    txDepth += 1;
    try {
      const result = fn();
      if (isOuter) sqlite.exec('COMMIT');
      else sqlite.exec(`RELEASE SAVEPOINT ${savepointName}`);
      return result;
    } catch (err) {
      try {
        if (isOuter) {
          sqlite.exec('ROLLBACK');
        } else {
          sqlite.exec(`ROLLBACK TO SAVEPOINT ${savepointName}`);
          sqlite.exec(`RELEASE SAVEPOINT ${savepointName}`);
        }
      } catch {
        // 保留原始异常，避免掩盖内层失败原因
      }
      throw err;
    } finally {
      txDepth -= 1;
    }
  };

  let legacyTempNotNull;
  let dbMasterKey;
  try {
    ({ legacyTempNotNull } = initDatabaseSchema(sqlite, runInTransaction));
    const keyringEnabled = options.keyring !== false;
    if (keyringEnabled) {
      const keyringInfo = initializeKeyring({ sqlite, runInTransaction, nextTimestamp, dbPath: targetPath });
      dbMasterKey = keyringInfo?.masterKey || undefined;
    } else {
      resetKeyringStatus();
    }
    const encryptValue = (plaintext) => encryptSecret(plaintext, dbMasterKey);
    // 把历史明文 Key 与 sync_state.auth_token 收敛为密文；未配置主密钥时保持原样
    const hasKey = hasVaultKey(dbMasterKey);
    const legacyAiKeys = hasKey
      ? sqlite.prepare("SELECT id, api_key FROM ai_configs WHERE api_key <> '' AND api_key NOT LIKE 'enc:v1:%'").all()
      : [];
    const legacySyncState = hasKey
      ? sqlite.prepare("SELECT id, auth_token FROM sync_state WHERE auth_token IS NOT NULL AND auth_token <> '' AND auth_token NOT LIKE 'enc:v1:%'").get()
      : null;
    if (legacyAiKeys.length > 0 || legacySyncState) {
      const updateAiKey = sqlite.prepare('UPDATE ai_configs SET api_key = ? WHERE id = ?');
      runInTransaction(() => {
        for (const row of legacyAiKeys) updateAiKey.run(encryptValue(row.api_key), row.id);
        if (legacySyncState) {
          sqlite.prepare('UPDATE sync_state SET auth_token = ? WHERE id = ?').run(encryptValue(legacySyncState.auth_token), legacySyncState.id);
        }
      });
    }
  } catch (err) {
    sqlite.close();
    throw err;
  }
  const encryptValue = (plaintext) => encryptSecret(plaintext, dbMasterKey);
  const decryptValue = (stored) => decryptSecret(stored, dbMasterKey);
  const {
    ensureGlobalDefaultStrategy,
    getGlobalDefaultStrategy,
    getStrategyDeployment,
    ensureOwnerBaselineStrategy,
    getActiveStrategy,
    getStrategyById,
    listStrategies,
    createStrategyVersion,
    activateStrategyVersion,
    receiveStrategyDeployment,
    createOptimizationRun,
    queryOptimizationRuns,
    listOptimizationRuns,
    queryAdminOptimizationRuns,
    listAdminOptimizationRuns,
    getOptimizationRun,
    updateOptimizationRun,
    rollbackOptimizationRun,
    getCohortAnalytics,
    applyStrategyToTargetScope,
    rollbackAdminOptimization
  } = createStrategyRepo({ sqlite, runInTransaction, nextTimestamp });

  const saveReading = (chart, strategyVersionId, ownerId = DEFAULT_OWNER) => {
    const owner = ownerId || DEFAULT_OWNER;
    const chartId = chart.chartId;
    if (!chartId) {
      throw new Error('排盘数据缺少 chartId，无法存入数据库');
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
      ON CONFLICT(owner_id, chart_id) DO UPDATE SET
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
      ON CONFLICT(owner_id, chart_id) DO UPDATE SET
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
      const kw = `%${escapeSqlLike(String(search).trim())}%`;
      where.push(`(
        r.chart_id LIKE ? ESCAPE '\\' OR r.question LIKE ? ESCAPE '\\' OR r.ben_name LIKE ? ESCAPE '\\'
        OR r.bian_name LIKE ? ESCAPE '\\' OR r.category_name LIKE ? ESCAPE '\\' OR r.rule_summary LIKE ? ESCAPE '\\'
        OR COALESCE(v.actual_event, '') LIKE ? ESCAPE '\\' OR COALESCE(v.user_notes, '') LIKE ? ESCAPE '\\'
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
    enrichVerifiedCasesWithSnapshots(sqlite, agg.recentVerifiedCases);
    const activeStrategy = getActiveStrategy(owner);
    return {
      ...agg,
      activeStrategy: activeStrategy ? { id: activeStrategy.id, version: activeStrategy.version, name: activeStrategy.name } : null
    };
  };

  const ensureDefaultAiPolicy = () => {
    const existing = sqlite.prepare("SELECT key FROM system_settings WHERE key = 'ai_policy'").get();
    if (!existing) {
      sqlite.prepare(`
        INSERT INTO system_settings (key, value_json, updated_by, updated_at)
        VALUES ('ai_policy', ?, 'system', ?)
      `).run(JSON.stringify(getDefaultAiPolicy()), nextTimestamp());
    }
  };

  const getAiPolicy = () => {
    const defaults = getDefaultAiPolicy();
    const row = sqlite.prepare("SELECT value_json FROM system_settings WHERE key = 'ai_policy'").get();
    if (!row) return defaults;
    return normalizeAiPolicy(JSON.parse(row.value_json), defaults);
  };

  const updateAiPolicy = (patch = {}, updatedBy = null) => runInTransaction(() => {
    const nextPolicy = normalizeAiPolicy(patch, getAiPolicy());
    const now = nextTimestamp();
    sqlite.prepare(`
      INSERT INTO system_settings (key, value_json, updated_by, updated_at)
      VALUES ('ai_policy', ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        value_json = excluded.value_json,
        updated_by = excluded.updated_by,
        updated_at = excluded.updated_at
    `).run(JSON.stringify(nextPolicy), updatedBy || null, now);
    return nextPolicy;
  });

  const resolveUserRole = (ownerId, explicitRole) => {
    if (explicitRole === 'admin' || explicitRole === 'user') return explicitRole;
    if (!ownerId || ownerId === DEFAULT_OWNER || ownerId === GLOBAL_AI_OWNER) return 'user';
    const row = sqlite.prepare('SELECT role FROM users WHERE id = ?').get(ownerId);
    return row?.role === 'admin' ? 'admin' : 'user';
  };

  const isManagedAiAccessibleToUser = (row, ownerId, userRole, aiPolicy = getAiPolicy()) => {
    if (!row || row.deleted_at || Number(row.enabled ?? 1) !== 1 || !aiPolicy?.enabled) return false;
    const scope = VALID_AI_DISTRIBUTION_SCOPES.has(row.distribution_scope) ? row.distribution_scope : 'all_users';
    if (scope === 'all_users') return true;
    if (scope === 'admins_only') return userRole === 'admin';
    if (scope === 'selected_users') {
      const targets = row.target_user_ids_json ? JSON.parse(row.target_user_ids_json) : [];
      return Array.isArray(targets) && targets.includes(ownerId);
    }
    return false;
  };

  const pickEffectiveManagedRow = (accessibleRows, ownerId, preferredIdOverride) => {
    if (!accessibleRows.length) return null;
    const preferredId = preferredIdOverride !== undefined
      ? preferredIdOverride
      : sqlite.prepare('SELECT preferred_managed_config_id FROM user_ai_preferences WHERE owner_id = ?').get(ownerId)?.preferred_managed_config_id;
    if (preferredId) {
      const matched = accessibleRows.find((r) => Number(r.id) === Number(preferredId));
      if (matched) return matched;
    }
    const targeted = accessibleRows.find((r) => r.distribution_scope === 'selected_users');
    if (targeted) return targeted;
    const defaultRow = accessibleRows.find((r) => Number(r.is_active) === 1);
    if (defaultRow) return defaultRow;
    return accessibleRows[0];
  };

  const formatManagedAiForUser = (row, isActive) => {
    const scope = VALID_AI_DISTRIBUTION_SCOPES.has(row.distribution_scope) ? row.distribution_scope : 'all_users';
    const managedScopeLabel = scope === 'selected_users' ? '定向下发' : (scope === 'admins_only' ? '仅管理员' : '全员托管');
    return {
      id: Number(row.id),
      name: row.name,
      provider: row.provider,
      baseUrl: '',
      apiKey: '',
      hasApiKey: Boolean(row.api_key),
      model: row.model,
      contextWindow: Number(row.context_window || 1048576),
      reasoningEffort: VALID_REASONING_EFFORTS.has(row.reasoning_effort) ? row.reasoning_effort : 'auto',
      description: row.description || '',
      isActive: Boolean(isActive),
      isDefaultManaged: Boolean(row.is_active),
      isGlobal: true,
      isManaged: true,
      readOnly: true,
      managedScopeLabel,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  };

  const listAiConfigs = (ownerId = DEFAULT_OWNER, { includeSecret = false } = {}) => {
    const owner = ownerId || DEFAULT_OWNER;
    const rows = sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ? AND deleted_at IS NULL ORDER BY is_active DESC, id ASC').all(owner);
    return rows.map((r) => formatAiConfigRow(r, Boolean(includeSecret), dbMasterKey));
  };

  const listGlobalAiConfigs = () => {
    const rows = sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ? AND deleted_at IS NULL ORDER BY is_active DESC, id ASC').all(GLOBAL_AI_OWNER);
    const formatted = rows.map((r) => formatAiConfigRow(r, false, dbMasterKey));
    const allTargetIds = [...new Set(formatted.flatMap((c) => c.targetUserIds || []))];
    const userMap = new Map();
    if (allTargetIds.length > 0) {
      const userRows = sqlite.prepare(
        `SELECT id, username, display_name FROM users WHERE id IN (${allTargetIds.map(() => '?').join(',')})`
      ).all(...allTargetIds);
      for (const u of userRows) {
        userMap.set(u.id, { id: u.id, username: u.username, displayName: u.display_name || u.username });
      }
    }
    const dayStart = getBeijingDayStartIso();
    const sevenDaysAgo = new Date(Date.now() - 7 * 86400000).toISOString();
    const usageMap = new Map();
    const usageRows = sqlite.prepare(`
      SELECT
        config_id,
        SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS usage_today,
        COUNT(*) AS usage_7d
      FROM ai_usage_logs
      WHERE is_managed = 1 AND config_id IS NOT NULL AND created_at >= ?
      GROUP BY config_id
    `).all(dayStart, sevenDaysAgo);
    for (const u of usageRows) {
      usageMap.set(Number(u.config_id), { usageToday: Number(u.usage_today || 0), usage7d: Number(u.usage_7d || 0) });
    }
    return formatted.map((config) => {
      const usage = usageMap.get(config.id) || { usageToday: 0, usage7d: 0 };
      const targetUsers = (config.targetUserIds || []).map((uid) => userMap.get(uid)).filter(Boolean);
      return {
        ...config,
        targetUsers,
        usageToday: usage.usageToday,
        usage7d: usage.usage7d,
        isGlobal: true,
        isManaged: true,
        readOnly: true
      };
    });
  };

  const listAiConfigsForUser = (ownerId = DEFAULT_OWNER, { userRole } = {}) => {
    const owner = ownerId || DEFAULT_OWNER;
    const role = resolveUserRole(owner, userRole);
    const aiPolicy = getAiPolicy();
    const forceManaged = role !== 'admin' && Boolean(aiPolicy.enabled) && !aiPolicy.allowUserCustomAi;
    const personalRows = sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ? AND deleted_at IS NULL ORDER BY is_active DESC, id ASC').all(owner);
    const activePersonal = forceManaged ? null : (personalRows.find((r) => Number(r.is_active) === 1) || null);
    const globalRows = sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ? AND deleted_at IS NULL ORDER BY is_active DESC, id ASC').all(GLOBAL_AI_OWNER);
    const accessibleManaged = globalRows.filter((r) => isManagedAiAccessibleToUser(r, owner, role, aiPolicy));
    const effectiveManaged = activePersonal ? null : pickEffectiveManagedRow(accessibleManaged, owner);

    const personalItems = personalRows.map((r) => ({
      ...formatAiConfigRow(r, false, dbMasterKey),
      isActive: Boolean(activePersonal && Number(r.id) === Number(activePersonal.id)),
      isGlobal: false,
      isManaged: false,
      readOnly: false
    }));
    const managedItems = accessibleManaged.map((r) =>
      formatManagedAiForUser(r, Boolean(effectiveManaged && Number(r.id) === Number(effectiveManaged.id)))
    );
    return [...personalItems, ...managedItems];
  };

  const getActiveAiConfig = ({ includeSecret = false, ownerId = DEFAULT_OWNER, userRole } = {}) => {
    const owner = ownerId || DEFAULT_OWNER;
    if (owner === GLOBAL_AI_OWNER) {
      const row = sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ? AND deleted_at IS NULL AND enabled = 1 AND is_active = 1 ORDER BY id DESC LIMIT 1').get(GLOBAL_AI_OWNER);
      return row ? { ...formatAiConfigRow(row, includeSecret, dbMasterKey), source: 'managed', isGlobal: true, isManaged: true, readOnly: true } : null;
    }
    const role = resolveUserRole(owner, userRole);
    const aiPolicy = getAiPolicy();
    const forceManaged = role !== 'admin' && Boolean(aiPolicy.enabled) && !aiPolicy.allowUserCustomAi;
    if (!forceManaged) {
      const row = sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ? AND deleted_at IS NULL AND is_active = 1 ORDER BY id DESC LIMIT 1').get(owner);
      if (row) {
        return { ...formatAiConfigRow(row, includeSecret, dbMasterKey), source: 'personal', isGlobal: false, isManaged: false, readOnly: false };
      }
    }
    const globalRows = sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ? AND deleted_at IS NULL ORDER BY is_active DESC, id ASC').all(GLOBAL_AI_OWNER);
    const accessibleManaged = globalRows.filter((r) => isManagedAiAccessibleToUser(r, owner, role, aiPolicy));
    const managedRow = pickEffectiveManagedRow(accessibleManaged, owner);
    if (!managedRow) return null;
    if (includeSecret) {
      return {
        ...formatAiConfigRow(managedRow, true, dbMasterKey),
        source: 'managed',
        isGlobal: true,
        isManaged: true,
        readOnly: true,
        isDefaultManaged: Boolean(managedRow.is_active)
      };
    }
    return { ...formatManagedAiForUser(managedRow, true), source: 'managed' };
  };

  const getGlobalAiConfigById = (id, { includeSecret = false } = {}) => getAiConfigById(id, { includeSecret, ownerId: GLOBAL_AI_OWNER });

  const getAiConfigById = (id, { includeSecret = false, ownerId = null, userRole } = {}) => {
    if (ownerId === GLOBAL_AI_OWNER) {
      const row = sqlite.prepare('SELECT * FROM ai_configs WHERE id = ? AND owner_id = ? AND deleted_at IS NULL').get(Number(id), GLOBAL_AI_OWNER);
      return row ? { ...formatAiConfigRow(row, includeSecret, dbMasterKey), source: 'managed', isGlobal: true, isManaged: true, readOnly: true } : null;
    }
    if (ownerId) {
      const personalRow = sqlite.prepare('SELECT * FROM ai_configs WHERE id = ? AND owner_id = ? AND deleted_at IS NULL').get(Number(id), ownerId);
      if (personalRow) {
        return { ...formatAiConfigRow(personalRow, includeSecret, dbMasterKey), source: 'personal', isGlobal: false, isManaged: false, readOnly: false };
      }
      const globalRow = sqlite.prepare('SELECT * FROM ai_configs WHERE id = ? AND owner_id = ? AND deleted_at IS NULL').get(Number(id), GLOBAL_AI_OWNER);
      if (!globalRow) return null;
      const role = resolveUserRole(ownerId, userRole);
      if (!isManagedAiAccessibleToUser(globalRow, ownerId, role, getAiPolicy())) return null;
      if (includeSecret) {
        return {
          ...formatAiConfigRow(globalRow, true, dbMasterKey),
          source: 'managed',
          isGlobal: true,
          isManaged: true,
          readOnly: true,
          isDefaultManaged: Boolean(globalRow.is_active)
        };
      }
      return { ...formatManagedAiForUser(globalRow, false), source: 'managed' };
    }
    const row = sqlite.prepare('SELECT * FROM ai_configs WHERE id = ? AND deleted_at IS NULL').get(Number(id));
    if (!row) return null;
    const isGlobal = row.owner_id === GLOBAL_AI_OWNER;
    return { ...formatAiConfigRow(row, includeSecret, dbMasterKey), source: isGlobal ? 'managed' : 'personal', isGlobal, isManaged: isGlobal, readOnly: isGlobal };
  };

  const upsertAiConfig = (data, ownerId = DEFAULT_OWNER) => runInTransaction(() => {
    const owner = ownerId || DEFAULT_OWNER;
    const isGlobalOwner = owner === GLOBAL_AI_OWNER;

    let existing = null;
    if (data.id) {
      existing = sqlite.prepare('SELECT * FROM ai_configs WHERE id = ? AND owner_id = ? AND deleted_at IS NULL').get(Number(data.id), owner);
      if (!existing) {
        throw new Error(`未找到 AI 配置 ID: ${data.id}`);
      }
    }

    const name = data.name !== undefined ? String(data.name || '').trim() : (existing?.name || '');
    const provider = data.provider !== undefined ? String(data.provider || '').trim() : (existing?.provider || '');
    if (!name || !provider) {
      throw new Error('AI 配置必须提供名称（name）与服务商类型（provider）');
    }
    if (!existing) {
      existing = sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ? AND name = ?').get(owner, name);
    }

    const scopeRaw = data.distributionScope !== undefined
      ? String(data.distributionScope || '').trim()
      : (existing?.distribution_scope || 'all_users');
    if (isGlobalOwner && !VALID_AI_DISTRIBUTION_SCOPES.has(scopeRaw)) {
      throw new Error(`无效的 AI 下发范围 distributionScope: ${data.distributionScope}`);
    }
    const distributionScope = VALID_AI_DISTRIBUTION_SCOPES.has(scopeRaw) ? scopeRaw : 'all_users';
    const rawTargetIds = data.targetUserIds !== undefined
      ? normalizeIdList(data.targetUserIds)
      : (existing?.target_user_ids_json ? JSON.parse(existing.target_user_ids_json) : []);
    if (isGlobalOwner && distributionScope === 'selected_users' && rawTargetIds.length < 1) {
      throw new Error('定向下发模式必须至少选择 1 位目标用户');
    }
    const targetUserIdsJson = JSON.stringify(distributionScope === 'selected_users' ? rawTargetIds : []);
    const description = data.description !== undefined
      ? String(data.description || '').trim().slice(0, 240)
      : (existing?.description || '');

    const incomingKey = data.apiKey === undefined || data.apiKey === null ? '' : String(data.apiKey).trim();
    const isMaskedOrEmpty = !incomingKey || incomingKey.includes('****') || /^\*+$/.test(incomingKey);
    const finalApiKey = existing && isMaskedOrEmpty
      ? existing.api_key
      : (isMaskedOrEmpty ? '' : encryptValue(incomingKey));

    const totalCount = Number(sqlite.prepare('SELECT COUNT(*) AS cnt FROM ai_configs WHERE owner_id = ? AND deleted_at IS NULL').get(owner).cnt);
    const nextEnabled = data.isActive === true
      ? 1
      : (data.enabled !== undefined
        ? (data.enabled ? 1 : 0)
        : (existing ? (existing.deleted_at ? 1 : Number(existing.enabled ?? 1)) : 1));
    const shouldActivate = nextEnabled === 1 && (
      data.isActive === true
      || (data.isActive === undefined && (!existing || existing.deleted_at) && totalCount === 0)
    );

    if (shouldActivate) {
      sqlite.prepare('UPDATE ai_configs SET is_active = 0 WHERE owner_id = ?').run(owner);
      if (!isGlobalOwner) {
        sqlite.prepare('DELETE FROM user_ai_preferences WHERE owner_id = ?').run(owner);
      }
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

    let savedId;
    if (existing) {
      const nextActive = nextEnabled === 0
        ? 0
        : (data.isActive === undefined
          ? (shouldActivate ? 1 : (existing.deleted_at ? 0 : existing.is_active))
          : (data.isActive ? 1 : 0));
      sqlite.prepare(`
        UPDATE ai_configs
        SET name = ?, provider = ?, base_url = ?, api_key = ?, model = ?,
            temperature = ?, context_window = ?, reasoning_effort = ?,
            is_active = ?, enabled = ?, distribution_scope = ?, target_user_ids_json = ?,
            description = ?, updated_at = ?, deleted_at = NULL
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
        nextEnabled,
        distributionScope,
        targetUserIdsJson,
        description,
        now,
        existing.id,
        owner
      );
      savedId = Number(existing.id);
    } else {
      const res = sqlite.prepare(`
        INSERT INTO ai_configs (
          owner_id, name, provider, base_url, api_key, model,
          temperature, max_tokens, context_window, max_output_tokens,
          reasoning_effort, is_active, enabled, distribution_scope,
          target_user_ids_json, description, created_at, updated_at, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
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
        nextEnabled,
        distributionScope,
        targetUserIdsJson,
        description,
        now,
        now
      );
      savedId = Number(res.lastInsertRowid);
    }

    return isGlobalOwner
      ? listGlobalAiConfigs().find((c) => c.id === savedId)
      : getAiConfigById(savedId, { includeSecret: false, ownerId: owner });
  });

  const activateAiConfig = (id, ownerId = DEFAULT_OWNER, { userRole } = {}) => runInTransaction(() => {
    const owner = ownerId || DEFAULT_OWNER;
    const numericId = Number(id);
    if (owner === GLOBAL_AI_OWNER) {
      const target = sqlite.prepare('SELECT id FROM ai_configs WHERE id = ? AND owner_id = ? AND deleted_at IS NULL').get(numericId, GLOBAL_AI_OWNER);
      if (!target) {
        throw new Error(`未找到 AI 配置 ID: ${id}`);
      }
      const now = nextTimestamp();
      sqlite.prepare('UPDATE ai_configs SET is_active = 0 WHERE owner_id = ?').run(GLOBAL_AI_OWNER);
      sqlite.prepare('UPDATE ai_configs SET is_active = 1, enabled = 1, updated_at = ? WHERE id = ? AND owner_id = ?').run(now, numericId, GLOBAL_AI_OWNER);
      return listGlobalAiConfigs().find((c) => c.id === numericId);
    }

    const role = resolveUserRole(owner, userRole);
    const aiPolicy = getAiPolicy();
    const personalTarget = sqlite.prepare('SELECT id FROM ai_configs WHERE id = ? AND owner_id = ? AND deleted_at IS NULL').get(numericId, owner);
    if (personalTarget) {
      if (role !== 'admin' && Boolean(aiPolicy.enabled) && !aiPolicy.allowUserCustomAi) {
        const err = new Error('管理员当前已启用统一托管模式，暂不允许激活个人 AI 配置');
        err.statusCode = 403;
        err.code = 'CUSTOM_AI_DISABLED';
        throw err;
      }
      const now = nextTimestamp();
      sqlite.prepare('UPDATE ai_configs SET is_active = 0 WHERE owner_id = ?').run(owner);
      sqlite.prepare('UPDATE ai_configs SET is_active = 1, updated_at = ? WHERE id = ? AND owner_id = ?').run(now, numericId, owner);
      sqlite.prepare('DELETE FROM user_ai_preferences WHERE owner_id = ?').run(owner);
      return getAiConfigById(numericId, { includeSecret: false, ownerId: owner, userRole: role });
    }

    const globalTarget = sqlite.prepare('SELECT * FROM ai_configs WHERE id = ? AND owner_id = ? AND deleted_at IS NULL').get(numericId, GLOBAL_AI_OWNER);
    if (!globalTarget) {
      throw new Error(`未找到 AI 配置 ID: ${id}`);
    }
    if (!isManagedAiAccessibleToUser(globalTarget, owner, role, aiPolicy)) {
      const err = new Error('无权使用该托管 AI 配置或该服务已停用');
      err.statusCode = 403;
      throw err;
    }
    const now = nextTimestamp();
    sqlite.prepare('UPDATE ai_configs SET is_active = 0 WHERE owner_id = ?').run(owner);
    sqlite.prepare(`
      INSERT INTO user_ai_preferences (owner_id, preferred_managed_config_id, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(owner_id) DO UPDATE SET
        preferred_managed_config_id = excluded.preferred_managed_config_id,
        updated_at = excluded.updated_at
    `).run(owner, numericId, now);
    return formatManagedAiForUser(globalTarget, true);
  });

  const deactivatePersonalAiConfigs = (ownerId = DEFAULT_OWNER) => {
    const owner = ownerId || DEFAULT_OWNER;
    sqlite.prepare('UPDATE ai_configs SET is_active = 0 WHERE owner_id = ?').run(owner);
  };

  const deleteAiConfig = (id, ownerId = DEFAULT_OWNER, { soft = true } = {}) => runInTransaction(() => {
    const owner = ownerId || DEFAULT_OWNER;
    const numericId = Number(id);
    if (owner === GLOBAL_AI_OWNER) {
      sqlite.prepare('DELETE FROM user_ai_preferences WHERE preferred_managed_config_id = ?').run(numericId);
    }
    if (!soft) {
      const res = sqlite.prepare('DELETE FROM ai_configs WHERE id = ? AND owner_id = ?').run(numericId, owner);
      return { deleted: Number(res.changes) > 0, id: numericId };
    }
    const now = nextTimestamp();
    const res = sqlite.prepare(`
      UPDATE ai_configs SET deleted_at = ?, is_active = 0, enabled = 0, updated_at = ?
      WHERE id = ? AND owner_id = ? AND deleted_at IS NULL
    `).run(now, now, numericId, owner);
    return { deleted: Number(res.changes) > 0, id: numericId };
  });

  const upsertGlobalAiConfig = (data) => upsertAiConfig(data, GLOBAL_AI_OWNER);
  const activateGlobalAiConfig = (id) => activateAiConfig(id, GLOBAL_AI_OWNER);
  const deleteGlobalAiConfig = (id, opts) => deleteAiConfig(id, GLOBAL_AI_OWNER, opts);

  const recordAiConfigTestResult = (id, result) => {
    const numericId = Number(id);
    const existing = sqlite.prepare('SELECT id FROM ai_configs WHERE id = ? AND owner_id = ? AND deleted_at IS NULL').get(numericId, GLOBAL_AI_OWNER);
    if (!existing) {
      throw new Error(`未找到 AI 配置 ID: ${id}`);
    }
    const now = nextTimestamp();
    const ok = Boolean(result?.ok);
    const latencyMs = Math.max(0, Math.round(Number(result?.latencyMs || 0)));
    const cleanErr = ok ? '' : sanitizeSecretText(result?.error || '连接探测失败').slice(0, 500);
    sqlite.prepare(`
      UPDATE ai_configs
      SET last_tested_at = ?, last_test_ok = ?, last_test_latency_ms = ?, last_test_error = ?, updated_at = ?
      WHERE id = ? AND owner_id = ? AND deleted_at IS NULL
    `).run(now, ok ? 1 : 0, latencyMs, cleanErr, now, numericId, GLOBAL_AI_OWNER);
    return listGlobalAiConfigs().find((c) => c.id === numericId);
  };

  const recordAiUsageLog = ({
    userId = DEFAULT_OWNER,
    configId = null,
    configName = '',
    isManaged = false,
    action = 'interpret',
    provider = '',
    model = '',
    status = 'ok',
    latencyMs = 0,
    promptTokens = null,
    completionTokens = null,
    totalTokens = null,
    errorMessage = ''
  }) => {
    const cleanErr = sanitizeSecretText(errorMessage || '').slice(0, 500);
    sqlite.prepare(`
      INSERT INTO ai_usage_logs (
        user_id, config_id, config_name, is_managed, action, provider, model,
        status, latency_ms, prompt_tokens, completion_tokens, total_tokens, error_message, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      String(userId || DEFAULT_OWNER),
      configId === null || configId === undefined ? null : Number(configId),
      String(configName || '').slice(0, 120),
      isManaged ? 1 : 0,
      String(action || 'interpret').slice(0, 32),
      String(provider || '').slice(0, 64),
      String(model || '').slice(0, 120),
      String(status || 'ok').slice(0, 32),
      Math.max(0, Math.round(Number(latencyMs || 0))),
      Number.isFinite(Number(promptTokens)) ? Math.round(Number(promptTokens)) : null,
      Number.isFinite(Number(completionTokens)) ? Math.round(Number(completionTokens)) : null,
      Number.isFinite(Number(totalTokens)) ? Math.round(Number(totalTokens)) : null,
      cleanErr,
      nextTimestamp()
    );
  };

  const getManagedAiQuotaStatus = (ownerId = DEFAULT_OWNER, { userRole } = {}) => {
    const owner = ownerId || DEFAULT_OWNER;
    const role = resolveUserRole(owner, userRole);
    const policy = getAiPolicy();
    const dayStart = getBeijingDayStartIso();
    const usedToday = Number(sqlite.prepare(`
      SELECT COUNT(*) AS cnt FROM ai_usage_logs
      WHERE user_id = ? AND is_managed = 1 AND status = 'ok' AND created_at >= ?
    `).get(owner, dayStart).cnt);
    if (role === 'admin' || policy.dailyLimitPerUser <= 0) {
      return { dailyLimit: 0, usedToday, remaining: null };
    }
    return {
      dailyLimit: policy.dailyLimitPerUser,
      usedToday,
      remaining: Math.max(0, policy.dailyLimitPerUser - usedToday)
    };
  };

  const loadUserAiAccessContext = () => {
    const aiPolicy = getAiPolicy();
    const managedRows = sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ? AND deleted_at IS NULL ORDER BY is_active DESC, id ASC').all(GLOBAL_AI_OWNER);
    const personalActiveOwners = new Set(
      sqlite.prepare('SELECT DISTINCT owner_id FROM ai_configs WHERE owner_id != ? AND deleted_at IS NULL AND is_active = 1').all(GLOBAL_AI_OWNER).map((r) => r.owner_id)
    );
    const prefMap = new Map(
      sqlite.prepare('SELECT owner_id, preferred_managed_config_id FROM user_ai_preferences').all().map((r) => [r.owner_id, r.preferred_managed_config_id])
    );
    return { aiPolicy, managedRows, personalActiveOwners, prefMap };
  };

  const computeUserAiAccess = (userId, userRole, ctx = loadUserAiAccessContext()) => {
    const forceManaged = userRole !== 'admin' && !ctx.aiPolicy.allowUserCustomAi;
    if (!forceManaged && ctx.personalActiveOwners.has(userId)) {
      return { aiAccessMode: 'personal', aiEffectiveLabel: '用户自配 AI' };
    }
    const accessible = ctx.managedRows.filter((r) => isManagedAiAccessibleToUser(r, userId, userRole, ctx.aiPolicy));
    const picked = pickEffectiveManagedRow(accessible, userId, ctx.prefMap.get(userId) ?? null);
    if (picked) {
      const aiAccessMode = picked.distribution_scope === 'selected_users' ? 'managed_targeted' : 'managed_global';
      return { aiAccessMode, aiEffectiveLabel: `托管 · ${picked.name}` };
    }
    return { aiAccessMode: 'none', aiEffectiveLabel: '未配置' };
  };

  const getManagedAiStats = () => {
    const ctx = loadUserAiAccessContext();
    const enabledRows = ctx.managedRows.filter((r) => Number(r.enabled ?? 1) === 1);
    const healthyManagedConfigs = enabledRows.filter((r) => Number(r.last_test_ok) === 1).length;
    const activeUsers = sqlite.prepare("SELECT id, role FROM users WHERE status = 'active'").all();
    let coveredByManagedUsers = 0;
    let usingPersonalAiUsers = 0;
    let uncoveredUsers = 0;
    for (const u of activeUsers) {
      const access = computeUserAiAccess(u.id, u.role, ctx);
      if (access.aiAccessMode === 'personal') usingPersonalAiUsers++;
      else if (access.aiAccessMode === 'none') uncoveredUsers++;
      else coveredByManagedUsers++;
    }
    const dayStart = getBeijingDayStartIso();
    const sevenDaysAgo = new Date(Date.now() - 7 * 86400000).toISOString();
    const todayRow = sqlite.prepare(`
      SELECT COUNT(*) AS calls_today, COUNT(DISTINCT user_id) AS active_users_today
      FROM ai_usage_logs
      WHERE is_managed = 1 AND created_at >= ?
    `).get(dayStart);
    const weekRow = sqlite.prepare(`
      SELECT
        COUNT(*) AS calls_7d,
        SUM(CASE WHEN status != 'ok' THEN 1 ELSE 0 END) AS errors_7d,
        AVG(CASE WHEN status = 'ok' AND latency_ms > 0 THEN latency_ms END) AS avg_latency_7d
      FROM ai_usage_logs
      WHERE is_managed = 1 AND created_at >= ?
    `).get(sevenDaysAgo);
    const calls7d = Number(weekRow?.calls_7d || 0);
    const errors7d = Number(weekRow?.errors_7d || 0);
    return {
      totalManagedConfigs: ctx.managedRows.length,
      enabledManagedConfigs: enabledRows.length,
      healthyManagedConfigs,
      activeUsersTotal: activeUsers.length,
      coveredByManagedUsers,
      usingPersonalAiUsers,
      uncoveredUsers,
      callsToday: Number(todayRow?.calls_today || 0),
      calls7d,
      activeUsersToday: Number(todayRow?.active_users_today || 0),
      errorRate7d: calls7d > 0 ? Math.round((errors7d / calls7d) * 10000) / 10000 : 0,
      avgLatencyMs7d: weekRow?.avg_latency_7d !== null && weekRow?.avg_latency_7d !== undefined
        ? Math.round(Number(weekRow.avg_latency_7d))
        : 0
    };
  };

  const getManagedAiOverviewSummary = () => {
    const stats = getManagedAiStats();
    const policy = getAiPolicy();
    const defaultRow = policy.enabled
      ? (sqlite.prepare('SELECT name, model FROM ai_configs WHERE owner_id = ? AND deleted_at IS NULL AND enabled = 1 ORDER BY is_active DESC, id ASC LIMIT 1').get(GLOBAL_AI_OWNER) || null)
      : null;
    return {
      totalConfigs: stats.totalManagedConfigs,
      enabledConfigs: stats.enabledManagedConfigs,
      defaultConfigName: defaultRow?.name || '',
      defaultModel: defaultRow?.model || '',
      coveredUsers: stats.coveredByManagedUsers,
      activeUsersTotal: stats.activeUsersTotal,
      callsToday: stats.callsToday,
      calls7d: stats.calls7d
    };
  };

  // ==================== 系统公告管理与受众可见横幅查询 ====================

  const normalizeAnnouncementTimestamp = (val, label) => {
    if (val === undefined || val === null || String(val).trim() === '') return null;
    const ms = Date.parse(String(val).trim());
    if (!Number.isFinite(ms)) {
      throw new Error(`${label}格式不正确，请使用合法时间`);
    }
    return new Date(ms).toISOString();
  };

  const listAnnouncementsAdmin = ({ status = 'all', search = '' } = {}) => {
    const nowMs = Date.now();
    const rows = sqlite.prepare('SELECT * FROM announcements ORDER BY pinned DESC, updated_at DESC').all();
    const allItems = rows.map((r) => formatAnnouncementRow(r, nowMs));
    const activeCount = allItems.filter((item) => item.effectiveStatus === 'active').length;
    const statusFilter = String(status || 'all').trim().toLowerCase();
    const kw = String(search || '').trim().toLowerCase();
    const items = allItems.filter((item) => {
      if (statusFilter && statusFilter !== 'all' && item.effectiveStatus !== statusFilter) return false;
      if (kw && !`${item.title} ${item.content} ${item.createdByName}`.toLowerCase().includes(kw)) return false;
      return true;
    });
    return { total: items.length, activeCount, items };
  };

  const createAnnouncementAdmin = (data = {}, { actorId = null, actorName = '' } = {}) => runInTransaction(() => {
    const content = String(data.content || '').trim();
    if (!content || content.length > 600) {
      throw new Error('公告内容须为 1~600 个字符');
    }
    const title = String(data.title || '').trim().slice(0, 120);
    const level = data.level !== undefined ? String(data.level).trim().toLowerCase() : 'info';
    if (!VALID_ANNOUNCEMENT_LEVELS.has(level)) {
      throw new Error(`无效的公告级别 level: ${data.level}`);
    }
    const audience = data.audience !== undefined ? String(data.audience).trim().toLowerCase() : 'all';
    if (!VALID_ANNOUNCEMENT_AUDIENCES.has(audience)) {
      throw new Error(`无效的公告受众 audience: ${data.audience}`);
    }
    const startsAt = normalizeAnnouncementTimestamp(data.startsAt, '公告生效时间');
    const expiresAt = normalizeAnnouncementTimestamp(data.expiresAt, '公告过期时间');
    if (startsAt && expiresAt && Date.parse(expiresAt) <= Date.parse(startsAt)) {
      throw new Error('公告过期时间必须晚于生效时间');
    }
    const id = `ann_${randomBytes(10).toString('hex')}`;
    const now = nextTimestamp();
    sqlite.prepare(`
      INSERT INTO announcements (
        id, title, content, level, audience, dismissible, pinned, enabled,
        starts_at, expires_at, created_by, created_by_name, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      title,
      content,
      level,
      audience,
      data.dismissible !== false ? 1 : 0,
      data.pinned ? 1 : 0,
      data.enabled !== false ? 1 : 0,
      startsAt,
      expiresAt,
      actorId || null,
      String(actorName || '').slice(0, 64),
      now,
      now
    );
    return formatAnnouncementRow(sqlite.prepare('SELECT * FROM announcements WHERE id = ?').get(id));
  });

  const updateAnnouncementAdmin = (id, patch = {}) => runInTransaction(() => {
    const current = sqlite.prepare('SELECT * FROM announcements WHERE id = ?').get(id);
    if (!current) {
      throw new Error(`未找到公告 ID: ${id}`);
    }
    const content = patch.content !== undefined ? String(patch.content || '').trim() : current.content;
    if (!content || content.length > 600) {
      throw new Error('公告内容须为 1~600 个字符');
    }
    const title = patch.title !== undefined ? String(patch.title || '').trim().slice(0, 120) : current.title;
    const level = patch.level !== undefined ? String(patch.level).trim().toLowerCase() : current.level;
    if (!VALID_ANNOUNCEMENT_LEVELS.has(level)) {
      throw new Error(`无效的公告级别 level: ${patch.level}`);
    }
    const audience = patch.audience !== undefined ? String(patch.audience).trim().toLowerCase() : current.audience;
    if (!VALID_ANNOUNCEMENT_AUDIENCES.has(audience)) {
      throw new Error(`无效的公告受众 audience: ${patch.audience}`);
    }
    const startsAt = patch.startsAt !== undefined
      ? normalizeAnnouncementTimestamp(patch.startsAt, '公告生效时间')
      : current.starts_at;
    const expiresAt = patch.expiresAt !== undefined
      ? normalizeAnnouncementTimestamp(patch.expiresAt, '公告过期时间')
      : current.expires_at;
    if (startsAt && expiresAt && Date.parse(expiresAt) <= Date.parse(startsAt)) {
      throw new Error('公告过期时间必须晚于生效时间');
    }
    const dismissible = patch.dismissible !== undefined ? (patch.dismissible ? 1 : 0) : Number(current.dismissible);
    const pinned = patch.pinned !== undefined ? (patch.pinned ? 1 : 0) : Number(current.pinned);
    const enabled = patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : Number(current.enabled);
    const now = nextTimestamp();
    sqlite.prepare(`
      UPDATE announcements
      SET title = ?, content = ?, level = ?, audience = ?, dismissible = ?, pinned = ?,
          enabled = ?, starts_at = ?, expires_at = ?, updated_at = ?
      WHERE id = ?
    `).run(title, content, level, audience, dismissible, pinned, enabled, startsAt, expiresAt, now, id);
    return formatAnnouncementRow(sqlite.prepare('SELECT * FROM announcements WHERE id = ?').get(id));
  });

  const deleteAnnouncementAdmin = (id) => {
    const current = sqlite.prepare('SELECT id, title FROM announcements WHERE id = ?').get(id);
    if (!current) {
      throw new Error(`未找到公告 ID: ${id}`);
    }
    sqlite.prepare('DELETE FROM announcements WHERE id = ?').run(id);
    return { deleted: true, id, title: current.title || '' };
  };

  const countActiveAnnouncements = () => {
    const nowIso = new Date().toISOString();
    return Number(sqlite.prepare(`
      SELECT COUNT(*) AS cnt FROM announcements
      WHERE enabled = 1
        AND (starts_at IS NULL OR starts_at <= ?)
        AND (expires_at IS NULL OR expires_at > ?)
    `).get(nowIso, nowIso).cnt);
  };

  const listActiveAnnouncements = ({ user = null, limit = 5 } = {}) => {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const audiences = !user
      ? ['all']
      : (user.role === 'admin' ? ['all', 'authenticated'] : ['all', 'authenticated', 'users']);
    const safeLimit = Math.min(20, Math.max(1, Number(limit) || 5));
    const rows = sqlite.prepare(`
      SELECT * FROM announcements
      WHERE enabled = 1
        AND audience IN (${audiences.map(() => '?').join(',')})
        AND (starts_at IS NULL OR starts_at <= ?)
        AND (expires_at IS NULL OR expires_at > ?)
      ORDER BY pinned DESC, updated_at DESC
      LIMIT ?
    `).all(...audiences, nowIso, nowIso, safeLimit);
    return rows.map((r) => formatAnnouncementRow(r, nowMs));
  };

  // ==================== 全站注册策略、邀请码、账号会话、管理员用户治理与安全审计 ====================

  const {
    ensureDefaultAdmin,
    ensureDefaultAuthPolicy,
    getAuthPolicy,
    updateAuthPolicy,
    inspectInvitation,
    getInvitationById,
    createInvitations,
    listInvitationsAdmin,
    updateInvitationAdmin,
    deleteInvitationAdmin,
    getAccessCodeById,
    createAccessCodes,
    listAccessCodesAdmin,
    redeemAccessCode,
    getAccessCodeSession,
    revokeAccessCodeSession,
    updateAccessCodeAdmin,
    deleteAccessCodeAdmin,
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
    clearUserData,
    selfDeleteUser,
    getAdminOverview,
    queryUsersAdmin,
    listUsersAdmin,
    listReviewsAdmin,
    adminApproveUser,
    adminRejectUser,
    adminBatchUserAction,
    getUserAdminDetail,
    adminCreateUser,
    adminUpdateUser,
    adminDeleteUser,
    recordAuditLog,
    listAuditLogs,
    listAccountSecurityLogs
  } = createAccountRepo({
    sqlite,
    runInTransaction,
    nextTimestamp,
    ensureOwnerBaselineStrategy,
    getGlobalDefaultStrategy,
    getActiveStrategy,
    listStrategies,
    listReadings,
    getVerificationAnalytics,
    getAiPolicy,
    getManagedAiOverviewSummary,
    loadUserAiAccessContext,
    computeUserAiAccess,
    countActiveAnnouncements
  });

  ensureOwnerBaselineStrategy(DEFAULT_OWNER);
  ensureGlobalDefaultStrategy();
  try {
    ensureDefaultAdmin();
    ensureDefaultAuthPolicy();
    ensureDefaultAiPolicy();
  } catch (err) {
    sqlite.close();
    throw err;
  }

  const importAccountBundle = (userId, bundle = {}) => runInTransaction(() => {
    const owner = userId || DEFAULT_OWNER;
    ensureOwnerBaselineStrategy(owner);
    const src = (bundle?.readings || bundle?.verifications || bundle?.interpretations || bundle?.strategies || bundle?.aiConfigs)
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
      const existing = sqlite.prepare('SELECT updated_at FROM readings WHERE chart_id = ? AND owner_id = ?').get(chart.chartId, owner);
      const incomingUpdatedAt = item.updatedAt || item.updated_at || item.createdAt || item.created_at || '';
      if (existing && String(existing.updated_at || '') > String(incomingUpdatedAt)) continue;
      const mappedSid = (item.strategyVersionId !== undefined && stratIdMap.get(Number(item.strategyVersionId)))
        || (item.strategyVersion !== undefined && stratVerMap.get(Number(item.strategyVersion)))
        || Number(baseline.id);
      saveReading(chart, mappedSid, owner);
      // 保留备份里的更新时间，避免旧备份被标成“刚更新”后在同步中压掉别的设备
      if (incomingUpdatedAt) {
        sqlite.prepare('UPDATE readings SET updated_at = ? WHERE chart_id = ? AND owner_id = ?')
          .run(String(incomingUpdatedAt), chart.chartId, owner);
      }
      importedReadings++;
      if (item.verification && typeof item.verification === 'object') {
        upsertVerification(chart.chartId, item.verification, owner);
        const verifyUpdatedAt = item.verification.updatedAt || item.verification.updated_at || incomingUpdatedAt;
        if (verifyUpdatedAt) {
          sqlite.prepare('UPDATE verifications SET updated_at = ? WHERE chart_id = ? AND owner_id = ?')
            .run(String(verifyUpdatedAt), chart.chartId, owner);
        }
        verifiedChartIds.add(chart.chartId);
        importedVerifications++;
      }
    }

    for (const v of Array.isArray(src.verifications) ? src.verifications : []) {
      const chartId = String(v?.chartId || '').trim();
      if (!chartId) continue;
      const exists = sqlite.prepare('SELECT chart_id FROM readings WHERE chart_id = ? AND owner_id = ? AND deleted_at IS NULL').get(chartId, owner);
      if (!exists) continue;
      const incomingVerUpdatedAt = v.updatedAt || v.updated_at || '';
      const existingVer = sqlite.prepare('SELECT updated_at FROM verifications WHERE chart_id = ? AND owner_id = ?').get(chartId, owner);
      if (existingVer && String(existingVer.updated_at || '') > String(incomingVerUpdatedAt)) continue;
      upsertVerification(chartId, v, owner);
      if (incomingVerUpdatedAt) {
        sqlite.prepare('UPDATE verifications SET updated_at = ? WHERE chart_id = ? AND owner_id = ?')
          .run(String(incomingVerUpdatedAt), chartId, owner);
      }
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

    let importedAiConfigs = 0;
    // 含软删除行，避免旧备份把已删除的同名配置复活
    const existingAiConfigs = new Map(
      sqlite.prepare('SELECT name, updated_at, deleted_at FROM ai_configs WHERE owner_id = ?').all(owner)
        .map((row) => [row.name, row])
    );
    let hasActiveAiConfig = Boolean(sqlite.prepare(
      'SELECT 1 AS ok FROM ai_configs WHERE owner_id = ? AND deleted_at IS NULL AND is_active = 1'
    ).get(owner));
    for (const cfg of Array.isArray(src.aiConfigs) ? src.aiConfigs : []) {
      if (cfg?.isGlobal === true || cfg?.isManaged === true || cfg?.remoteManaged === true) continue;
      const name = String(cfg?.name || '').trim();
      const provider = String(cfg?.provider || '').trim();
      if (!name || !provider) continue;
      const incomingUpdatedAt = cfg.updatedAt || cfg.updated_at || '';
      const local = existingAiConfigs.get(name);
      if (local?.deleted_at) continue;
      if (local && incomingUpdatedAt && String(local.updated_at || '') > String(incomingUpdatedAt)) continue;
      // 本机已有激活配置时不动激活选择；空库恢复则沿用备份里标记的激活项，而不是按数组顺序
      const shouldActivate = !hasActiveAiConfig && cfg.isActive === true;
      // 备份里的 apiKey 是掩码或空值，upsertAiConfig 会保留本机已有密钥
      const payload = {
        name,
        provider,
        baseUrl: cfg.baseUrl ?? cfg.base_url ?? '',
        apiKey: cfg.apiKey ?? '',
        model: cfg.model ?? '',
        contextWindow: cfg.contextWindow ?? cfg.context_window,
        reasoningEffort: cfg.reasoningEffort ?? cfg.reasoning_effort
      };
      if (shouldActivate) payload.isActive = true;
      else if (!local) payload.isActive = false;
      upsertAiConfig(payload, owner);
      if (shouldActivate) hasActiveAiConfig = true;
      if (incomingUpdatedAt) {
        sqlite.prepare('UPDATE ai_configs SET updated_at = ? WHERE owner_id = ? AND name = ?')
          .run(String(incomingUpdatedAt), owner, name);
      }
      importedAiConfigs += 1;
    }

    // 本机库恢复后清掉增量游标，下次同步按全量快照推送，避免旧 createdAt 的解卦被游标过滤
    if (owner === DEFAULT_OWNER) {
      sqlite.prepare("UPDATE sync_state SET last_synced_at = '', ai_configs_synced_at = '' WHERE id = 1").run();
    }

    return {
      readings: importedReadings,
      verifications: importedVerifications,
      interpretations: importedInterpretations,
      strategies: importedStrategies,
      aiConfigs: importedAiConfigs
    };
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
      const alreadyOwned = sqlite.prepare('SELECT 1 FROM readings WHERE chart_id = ? AND owner_id = ?').get(lr.chart_id, userId);
      if (alreadyOwned) continue;

      const localVerCount = Number(
        sqlite.prepare('SELECT COUNT(*) AS cnt FROM verifications WHERE chart_id = ? AND owner_id = ? AND deleted_at IS NULL').get(lr.chart_id, DEFAULT_OWNER).cnt
      );
      const localInterpCount = Number(
        sqlite.prepare('SELECT COUNT(*) AS cnt FROM ai_interpretations WHERE chart_id = ? AND owner_id = ?').get(lr.chart_id, DEFAULT_OWNER).cnt
      );

      const mappedSid = stratIdMap.get(Number(lr.strategy_version_id)) ?? Number(userBaseline.id);
      const rRes = sqlite.prepare(`
        UPDATE readings SET owner_id = ?, strategy_version_id = ?, updated_at = ?
        WHERE chart_id = ? AND owner_id = ?
      `).run(userId, mappedSid, now, lr.chart_id, DEFAULT_OWNER);
      claimedReadings += Number(rRes.changes);

      if (localVerCount > 0) {
        sqlite.prepare(`
          UPDATE verifications SET updated_at = ?
          WHERE chart_id = ? AND owner_id = ? AND deleted_at IS NULL
        `).run(now, lr.chart_id, userId);
        claimedVerifications += localVerCount;
      }

      if (localInterpCount > 0) {
        sqlite.prepare(`
          UPDATE ai_interpretations SET strategy_version_id = ?
          WHERE chart_id = ? AND owner_id = ?
        `).run(mappedSid, lr.chart_id, userId);
        claimedInterpretations += localInterpCount;
      }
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
        isEncryptedSecret(cfg.api_key || '') ? cfg.api_key : encryptValue(cfg.api_key || ''),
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

  const {
    getSyncState,
    checkDesktopSyncDestination,
    setSyncState,
    clearSyncState,
    exportSyncSnapshot,
    applySyncRecords,
    touchSyncRecords
  } = createSyncRepo({
    sqlite,
    runInTransaction,
    nextTimestamp,
    legacyTempNotNull,
    ensureOwnerBaselineStrategy,
    getActiveStrategy,
    getStrategyDeployment,
    encryptSecret: encryptValue,
    decryptSecret: decryptValue,
    masterKey: dbMasterKey
  });

  // ==================== 管理员后台：跨用户卦录稽核、验卦修正与批量导出 ====================

  const listReadingsAdmin = ({
    userIds,
    chartIds,
    mode,
    category,
    outcome,
    onlyVerified = false,
    includeGuests = false,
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
    } else if (!includeGuests) {
      where.push("r.owner_id NOT LIKE 'guest_acs_%'");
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
      const kw = `%${escapeSqlLike(String(search).trim())}%`;
      where.push(`(
        r.chart_id LIKE ? ESCAPE '\\' OR r.question LIKE ? ESCAPE '\\' OR r.ben_name LIKE ? ESCAPE '\\'
        OR r.bian_name LIKE ? ESCAPE '\\' OR r.category_name LIKE ? ESCAPE '\\' OR r.rule_summary LIKE ? ESCAPE '\\'
        OR COALESCE(u.username, '') LIKE ? ESCAPE '\\' OR COALESCE(u.display_name, '') LIKE ? ESCAPE '\\'
        OR COALESCE(v.actual_event, '') LIKE ? ESCAPE '\\' OR COALESCE(v.user_notes, '') LIKE ? ESCAPE '\\'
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

  // ==================== 账号数据导出、全站备份与运维健康 ====================

  const exportAccountBundle = (ownerId = DEFAULT_OWNER, { includeKeys = false } = {}) => {
    const owner = ownerId || DEFAULT_OWNER;
    const readingRows = sqlite.prepare(`
      SELECT * FROM readings
      WHERE owner_id = ? AND deleted_at IS NULL
      ORDER BY created_at DESC
    `).all(owner);
    const strategies = listStrategies(owner);
    // 带上策略版本号，换设备恢复时可按版本重新映射 strategy_version_id
    const versionById = new Map(strategies.map((s) => [Number(s.id), Number(s.version)]));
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
      strategyVersion: row.strategy_version_id === null ? null : (versionById.get(Number(row.strategy_version_id)) ?? null),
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
    `).all(owner).map((row) => {
      const item = formatInterpretationRow(row);
      return {
        ...item,
        strategyVersion: item.strategyVersionId === null ? null : (versionById.get(Number(item.strategyVersionId)) ?? null)
      };
    });

    const aiConfigs = listAiConfigs(owner, { includeSecret: includeKeys });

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
      WHERE deleted_at IS NULL AND owner_id NOT LIKE 'guest_acs_%'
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
      WHERE v.deleted_at IS NULL AND r.deleted_at IS NULL AND r.owner_id NOT LIKE 'guest_acs_%'
      ORDER BY v.updated_at DESC
    `).all().map((row) => ({ ownerId: row.owner_id, ...formatVerificationRow(row) }));

    const interpretations = sqlite.prepare(`
      SELECT ai.* FROM ai_interpretations ai
      JOIN readings r ON r.chart_id = ai.chart_id AND r.owner_id = ai.owner_id
      WHERE r.deleted_at IS NULL AND r.owner_id NOT LIKE 'guest_acs_%'
      ORDER BY ai.id ASC
    `).all().map((row) => ({ ownerId: row.owner_id, ...formatInterpretationRow(row) }));

    const strategies = sqlite.prepare("SELECT * FROM strategy_profiles WHERE owner_id NOT LIKE 'guest_acs_%' ORDER BY owner_id ASC, version ASC")
      .all()
      .map((row) => ({ ownerId: row.owner_id, ...formatStrategyRow(row) }));

    const optimizationRuns = sqlite.prepare("SELECT * FROM optimization_runs WHERE owner_id NOT LIKE 'guest_acs_%' ORDER BY id DESC")
      .all()
      .map(formatOptimizationRow);

    const aiConfigs = sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ? AND deleted_at IS NULL ORDER BY id ASC')
      .all(GLOBAL_AI_OWNER)
      .map((row) => ({ ...formatAiConfigRow(row, false, dbMasterKey), isGlobal: true }));

    return {
      exportedAt: new Date().toISOString(),
      version: '1.0.0',
      type: 'admin-full-backup',
      overview: getAdminOverview(),
      settings: getAuthPolicy(),
      aiPolicy: getAiPolicy(),
      announcements: listAnnouncementsAdmin().items,
      users: listUsersAdmin(),
      invitations: listInvitationsAdmin().items,
      accessCodes: listAccessCodesAdmin({ limit: 500 }).items,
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
    queryOptimizationRuns,
    listOptimizationRuns,
    queryAdminOptimizationRuns,
    listAdminOptimizationRuns,
    rollbackOptimizationRun,
    rollbackAdminOptimization,
    runInTransaction,
    getOptimizationRun,
    updateOptimizationRun,
    listAiConfigs,
    listAiConfigsForUser,
    listGlobalAiConfigs,
    getActiveAiConfig,
    getAiConfigById,
    getGlobalAiConfigById,
    upsertAiConfig,
    upsertGlobalAiConfig,
    activateAiConfig,
    activateGlobalAiConfig,
    deactivatePersonalAiConfigs,
    deleteAiConfig,
    deleteGlobalAiConfig,
    recordAiConfigTestResult,
    recordAiUsageLog,
    getAiPolicy,
    updateAiPolicy,
    getManagedAiQuotaStatus,
    getManagedAiStats,
    getManagedAiOverviewSummary,
    isManagedAiAccessibleToUser,
    listAnnouncementsAdmin,
    createAnnouncementAdmin,
    updateAnnouncementAdmin,
    deleteAnnouncementAdmin,
    listActiveAnnouncements,
    countActiveAnnouncements,
    getAuthPolicy,
    updateAuthPolicy,
    inspectInvitation,
    getInvitationById,
    createInvitations,
    listInvitationsAdmin,
    updateInvitationAdmin,
    deleteInvitationAdmin,
    getAccessCodeById,
    createAccessCodes,
    listAccessCodesAdmin,
    redeemAccessCode,
    getAccessCodeSession,
    revokeAccessCodeSession,
    updateAccessCodeAdmin,
    deleteAccessCodeAdmin,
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
    queryUsersAdmin,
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
    touchSyncRecords,
    recordAuditLog,
    listAuditLogs,
    listAccountSecurityLogs,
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
  baseDb.forOwner = (ownerId = DEFAULT_OWNER, userRole) => {
    const owner = ownerId || DEFAULT_OWNER;
    const resolvedRole = resolveUserRole(owner, userRole);
    return {
      ...baseDb,
      ownerId: owner,
      userRole: resolvedRole,
      isForceManaged: () => resolvedRole !== 'admin' && Boolean(getAiPolicy().enabled) && !getAiPolicy().allowUserCustomAi,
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
      queryOptimizationRuns: (opts = {}) => queryOptimizationRuns(opts, owner),
      listOptimizationRuns: (limit) => listOptimizationRuns(limit, owner),
      rollbackOptimizationRun: (id) => rollbackOptimizationRun(id, owner),
      getOptimizationRun: (id) => getOptimizationRun(id, owner),
      updateOptimizationRun: (id, patch) => updateOptimizationRun(id, patch, owner),
      listAiConfigs: () => listAiConfigsForUser(owner, { userRole: resolvedRole }),
      listPrivateAiConfigs: () => listAiConfigs(owner),
      getActiveAiConfig: (opts = {}) => getActiveAiConfig({ ...opts, ownerId: owner, userRole: resolvedRole }),
      getAiConfigById: (id, opts = {}) => getAiConfigById(id, { ...opts, ownerId: owner, userRole: resolvedRole }),
      upsertAiConfig: (data) => upsertAiConfig(data, owner),
      activateAiConfig: (id) => activateAiConfig(id, owner, { userRole: resolvedRole }),
      deactivatePersonalAiConfigs: () => deactivatePersonalAiConfigs(owner),
      deleteAiConfig: (id, opts) => deleteAiConfig(id, owner, opts),
      getManagedAiQuotaStatus: () => getManagedAiQuotaStatus(owner, { userRole: resolvedRole }),
      exportSyncSnapshot: (since, options) => exportSyncSnapshot(owner, since, options),
      applySyncRecords: (incoming, opts) => applySyncRecords(owner, incoming, opts),
      exportAccountBundle: () => exportAccountBundle(owner)
    };
  };

  return baseDb;
}