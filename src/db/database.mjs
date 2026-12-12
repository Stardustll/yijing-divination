import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PROVIDER_PRESETS } from '../ai/provider.mjs';
import { hashPassword, hashToken, validatePasswordStrength } from '../auth/auth.mjs';
import { encryptSecret, hasVaultKey, isEncryptedSecret } from '../server/crypto-vault.mjs';
import { initializeKeyring, resetKeyringStatus } from '../server/keyring.mjs';
import {
  aggregateVerificationRows,
  DEFAULT_OWNER,
  GLOBAL_AI_OWNER,
  escapeSqlLike,
  formatAiConfigRow,
  formatAuditLogRow,
  formatInterpretationRow,
  formatInvitationRow,
  formatOptimizationRow,
  formatStrategyRow,
  formatUserRow,
  formatVerificationRow,
  generateInviteCode,
  getDefaultAuthPolicy,
  getDefaultDbPath,
  initDatabaseSchema,
  LEGACY_STATUS_MAP,
  maskApiKey,
  normalizeAuthPolicy,
  normalizeIdList,
  USER_WITH_REFS_SELECT,
  VALID_BATCH_USER_ACTIONS,
  VALID_INVITE_STATUSES,
  VALID_OUTCOMES,
  VALID_REASONING_EFFORTS,
  VALID_ROLES,
  VALID_TIMING,
  VALID_USER_STATUSES
} from './schema.mjs';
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
    try {
      mkdirSync(dirname(resolve(targetPath)), { recursive: true });
    } catch (err) {
      throw new Error(`数据库目录不可写：${dirname(resolve(targetPath))}（${err.code || err.message}）。Docker 部署请确认 /data 卷已挂载且对 uid 1001 可写。`);
    }
  }

  let sqlite;
  try {
    sqlite = new DatabaseSync(targetPath);
  } catch (err) {
    throw new Error(`无法打开数据库 ${targetPath}（${err.message}）。Docker 部署请确认 /data 卷已挂载并以 uid 1001 可写；bind mount 需先 chown -R 1001:1001。`);
  }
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

  let legacyTempNotNull;
  try {
    ({ legacyTempNotNull } = initDatabaseSchema(sqlite, runInTransaction));
    const keyringEnabled = options.keyring !== false;
    if (keyringEnabled) {
      initializeKeyring({ sqlite, runInTransaction, nextTimestamp, dbPath: targetPath });
    } else {
      resetKeyringStatus();
    }
    // 把历史明文 Key 收敛为密文；未配置主密钥时保持原样
    const legacyAiKeys = hasVaultKey()
      ? sqlite.prepare("SELECT id, api_key FROM ai_configs WHERE api_key <> '' AND api_key NOT LIKE 'enc:v1:%'").all()
      : [];
    if (legacyAiKeys.length > 0) {
      const updateAiKey = sqlite.prepare('UPDATE ai_configs SET api_key = ? WHERE id = ?');
      runInTransaction(() => {
        for (const row of legacyAiKeys) updateAiKey.run(encryptSecret(row.api_key), row.id);
      });
    }
  } catch (err) {
    sqlite.close();
    throw err;
  }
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

  const ensureDefaultAdmin = () => runInTransaction(() => {
    const existingAdmin = sqlite.prepare("SELECT * FROM users WHERE role = 'admin' ORDER BY created_at ASC LIMIT 1").get();
    if (existingAdmin) {
      return { created: false, admin: formatUserRow(existingAdmin, false) };
    }
    const password = String(process.env.YIJING_ADMIN_PASSWORD || '').trim();
    if (!password) return { created: false, admin: null };
    const username = String(process.env.YIJING_ADMIN_USERNAME || 'admin').trim() || 'admin';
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
    const activeStrategy = getActiveStrategy(owner);
    return {
      ...agg,
      activeStrategy: activeStrategy ? { id: activeStrategy.id, version: activeStrategy.version, name: activeStrategy.name } : null
    };
  };

  const listAiConfigs = (ownerId = DEFAULT_OWNER, { includeSecret = false } = {}) => {
    const owner = ownerId || DEFAULT_OWNER;
    const rows = sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ? AND deleted_at IS NULL ORDER BY is_active DESC, id ASC').all(owner);
    return rows.map((r) => formatAiConfigRow(r, Boolean(includeSecret)));
  };

  const listAiConfigsForUser = (ownerId = DEFAULT_OWNER) => [
    ...listAiConfigs(ownerId),
    // 全局配置对普通用户只读展示，不返回任何密钥片段
    ...listGlobalAiConfigs().map((config) => ({ ...config, apiKey: '' }))
  ];

  const getActiveAiConfig = ({ includeSecret = false, ownerId = DEFAULT_OWNER } = {}) => {
    const owner = ownerId || DEFAULT_OWNER;
    const row = sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ? AND deleted_at IS NULL AND is_active = 1 ORDER BY id DESC LIMIT 1').get(owner);
    if (row) return formatAiConfigRow(row, includeSecret);
    if (owner !== GLOBAL_AI_OWNER) {
      const globalRow = sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ? AND deleted_at IS NULL AND is_active = 1 ORDER BY id DESC LIMIT 1').get(GLOBAL_AI_OWNER);
      return formatAiConfigRow(globalRow, includeSecret);
    }
    return null;
  };

  const listGlobalAiConfigs = () => listAiConfigs(GLOBAL_AI_OWNER).map((config) => ({
    ...config,
    isGlobal: true,
    readOnly: true
  }));

  const getGlobalAiConfigById = (id, { includeSecret = false } = {}) => getAiConfigById(id, { includeSecret, ownerId: GLOBAL_AI_OWNER });

  const upsertGlobalAiConfig = (data) => upsertAiConfig(data, GLOBAL_AI_OWNER);
  const activateGlobalAiConfig = (id) => activateAiConfig(id, GLOBAL_AI_OWNER);
  const deleteGlobalAiConfig = (id, opts) => deleteAiConfig(id, GLOBAL_AI_OWNER, opts);

  const getAiConfigById = (id, { includeSecret = false, ownerId = null } = {}) => {
    let row = ownerId
      ? sqlite.prepare('SELECT * FROM ai_configs WHERE id = ? AND owner_id = ? AND deleted_at IS NULL').get(Number(id), ownerId)
      : sqlite.prepare('SELECT * FROM ai_configs WHERE id = ? AND deleted_at IS NULL').get(Number(id));
    if (!row && ownerId && ownerId !== GLOBAL_AI_OWNER) {
      row = sqlite.prepare('SELECT * FROM ai_configs WHERE id = ? AND owner_id = ? AND deleted_at IS NULL').get(Number(id), GLOBAL_AI_OWNER);
    }
    return formatAiConfigRow(row, includeSecret);
  };

  const upsertAiConfig = (data, ownerId = DEFAULT_OWNER) => runInTransaction(() => {
    const owner = ownerId || DEFAULT_OWNER;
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
      const existing = sqlite.prepare('SELECT owner_id, updated_at FROM readings WHERE chart_id = ?').get(chart.chartId);
      if (existing && existing.owner_id !== owner) continue;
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
        isEncryptedSecret(cfg.api_key || '') ? cfg.api_key : encryptSecret(cfg.api_key || ''),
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
    encryptSecret
  });

  // ==================== 管理员后台：全局概览、用户与数据管理、群体统计与策略下发 ====================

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
      const kw = `%${escapeSqlLike(String(search).trim())}%`;
      where.push("(u.username LIKE ? ESCAPE '\\' OR u.display_name LIKE ? ESCAPE '\\' OR COALESCE(u.email, '') LIKE ? ESCAPE '\\' OR u.id LIKE ? ESCAPE '\\' OR COALESCE(u.invite_code, '') LIKE ? ESCAPE '\\')");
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
      const kw = `%${escapeSqlLike(String(search).trim())}%`;
      where.push("(u.username LIKE ? ESCAPE '\\' OR u.display_name LIKE ? ESCAPE '\\' OR COALESCE(u.email, '') LIKE ? ESCAPE '\\' OR u.register_note LIKE ? ESCAPE '\\' OR COALESCE(u.invite_code, '') LIKE ? ESCAPE '\\' OR u.review_note LIKE ? ESCAPE '\\')");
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
    const passwordError = validatePasswordStrength(rawPassword);
    if (passwordError) {
      throw new Error(passwordError);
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
      const passwordError = validatePasswordStrength(pwd);
      if (passwordError) {
        throw new Error(`重置${passwordError}`);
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
      const kw = `%${escapeSqlLike(String(search).trim())}%`;
      where.push(`(
        action LIKE ? ESCAPE '\\' OR COALESCE(actor_username, '') LIKE ? ESCAPE '\\' OR COALESCE(actor_id, '') LIKE ? ESCAPE '\\'
        OR COALESCE(target_type, '') LIKE ? ESCAPE '\\' OR COALESCE(target_id, '') LIKE ? ESCAPE '\\'
        OR COALESCE(ip, '') LIKE ? ESCAPE '\\' OR COALESCE(request_id, '') LIKE ? ESCAPE '\\' OR COALESCE(detail_json, '') LIKE ? ESCAPE '\\'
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

    const aiConfigs = sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ? AND deleted_at IS NULL ORDER BY id ASC')
      .all(GLOBAL_AI_OWNER)
      .map((row) => ({ ...formatAiConfigRow(row, false), isGlobal: true }));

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
    deleteAiConfig,
    deleteGlobalAiConfig,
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
    touchSyncRecords,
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
      queryOptimizationRuns: (opts = {}) => queryOptimizationRuns(opts, owner),
      listOptimizationRuns: (limit) => listOptimizationRuns(limit, owner),
      rollbackOptimizationRun: (id) => rollbackOptimizationRun(id, owner),
      getOptimizationRun: (id) => getOptimizationRun(id, owner),
      updateOptimizationRun: (id, patch) => updateOptimizationRun(id, patch, owner),
      listAiConfigs: () => listAiConfigsForUser(owner),
      listPrivateAiConfigs: () => listAiConfigs(owner),
      getActiveAiConfig: (opts = {}) => getActiveAiConfig({ ...opts, ownerId: owner }),
      getAiConfigById: (id, opts = {}) => getAiConfigById(id, { ...opts, ownerId: owner }),
      upsertAiConfig: (data) => upsertAiConfig(data, owner),
      activateAiConfig: (id) => activateAiConfig(id, owner),
      deleteAiConfig: (id, opts) => deleteAiConfig(id, owner, opts),
      exportSyncSnapshot: (since, options) => exportSyncSnapshot(owner, since, options),
      applySyncRecords: (incoming, opts) => applySyncRecords(owner, incoming, opts),
      exportAccountBundle: () => exportAccountBundle(owner)
    };
  };

  return baseDb;
}
