import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { DEFAULT_STRATEGY_CONFIG } from '../ai/strategy-schema.mjs';
import { PROVIDER_PRESETS } from '../ai/provider.mjs';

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
    createdAt: row.created_at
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
    updatedAt: row.updated_at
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
  return {
    id: Number(row.id),
    triggerType: row.trigger_type,
    analyzerMode: row.analyzer_mode,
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
}

/**
 * 将数据库 ai_configs 表行映射为对外标准 AI 服务配置对象（默认对 API Key 脱敏）。
 *
 * @param {object|undefined} row SQLite 查询行
 * @param {boolean} [includeSecret=false] 是否返回明文 API Key（仅内部服务端调用使用）
 * @returns {object|null} AI 服务配置对象
 */
function formatAiConfigRow(row, includeSecret = false) {
  if (!row) return null;
  const rawKey = row.api_key || '';
  const maxOutputTokens = row.max_output_tokens !== null && row.max_output_tokens !== undefined
    ? Number(row.max_output_tokens)
    : Number(row.max_tokens ?? 8192);
  return {
    id: Number(row.id),
    name: row.name,
    provider: row.provider,
    baseUrl: row.base_url,
    apiKey: includeSecret ? rawKey : maskApiKey(rawKey),
    hasApiKey: Boolean(rawKey),
    model: row.model,
    contextWindow: Number(row.context_window || 1048576),
    maxOutputTokens,
    maxTokens: maxOutputTokens,
    reasoningEffort: VALID_REASONING_EFFORTS.has(row.reasoning_effort) ? row.reasoning_effort : 'auto',
    temperature: row.temperature === null || row.temperature === undefined ? null : Number(row.temperature),
    isActive: Boolean(row.is_active),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

/**
 * 创建并初始化基于 Node 24 原生 node:sqlite 的易学占卜持久化数据库实例。
 * 自动启用 WAL 日志与外键级联约束，建齐 6 张业务表并初始化 v1 正统基线策略。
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

  sqlite.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS readings (
      chart_id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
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
      outcome TEXT NOT NULL DEFAULT 'pending',
      accuracy_score INTEGER,
      timing_match TEXT NOT NULL DEFAULT 'na',
      actual_event TEXT NOT NULL DEFAULT '',
      feedback_tags_json TEXT NOT NULL DEFAULT '[]',
      user_notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS strategy_profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      version INTEGER UNIQUE NOT NULL,
      name TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 0,
      parent_version_id INTEGER,
      config_json TEXT NOT NULL,
      change_summary TEXT NOT NULL DEFAULT '',
      rationale TEXT NOT NULL DEFAULT '',
      evidence_chart_ids_json TEXT NOT NULL DEFAULT '[]',
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS optimization_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      trigger_type TEXT NOT NULL DEFAULT 'manual',
      analyzer_mode TEXT NOT NULL DEFAULT 'statistical',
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
      name TEXT UNIQUE NOT NULL,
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
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_readings_created ON readings(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_readings_mode_cat ON readings(mode, category_id);
    CREATE INDEX IF NOT EXISTS idx_ai_interp_chart ON ai_interpretations(chart_id, id);
  `);

  // 旧版 SQLite 数据库无损平滑迁移：自动补齐现代化 AI 配置列并同步历史 max_tokens
  const aiConfigInfo = sqlite.prepare('PRAGMA table_info(ai_configs)').all();
  const aiConfigCols = new Set(aiConfigInfo.map((c) => c.name));
  const legacyTempNotNull = Boolean(aiConfigInfo.find((c) => c.name === 'temperature')?.notnull);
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

  // 首次建表自动写入 v1 正统基线策略并激活
  const strategyCount = Number(sqlite.prepare('SELECT COUNT(*) AS cnt FROM strategy_profiles').get().cnt);
  if (strategyCount === 0) {
    sqlite.prepare(`
      INSERT INTO strategy_profiles (
        version, name, is_active, parent_version_id, config_json,
        change_summary, rationale, evidence_chart_ids_json, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      1,
      '正统基线策略 v1',
      1,
      null,
      JSON.stringify(DEFAULT_STRATEGY_CONFIG),
      '初始正统古法基线（《增删卜易》《卜筮正宗》《梅花易数》《易学启蒙》默认权重）',
      '系统默认初始化基线，所有流派权重与解卦风格保持均衡正统口径。',
      '[]',
      'system',
      new Date().toISOString()
    );
  }

  const runInTransaction = (fn) => {
    sqlite.exec('BEGIN');
    try {
      const result = fn();
      sqlite.exec('COMMIT');
      return result;
    } catch (err) {
      sqlite.exec('ROLLBACK');
      throw err;
    }
  };

  const getActiveStrategy = () => {
    const row = sqlite.prepare('SELECT * FROM strategy_profiles WHERE is_active = 1 ORDER BY version DESC LIMIT 1').get()
      || sqlite.prepare('SELECT * FROM strategy_profiles ORDER BY version ASC LIMIT 1').get();
    return formatStrategyRow(row);
  };

  const getStrategyById = (id) => {
    const row = sqlite.prepare('SELECT * FROM strategy_profiles WHERE id = ?').get(Number(id));
    return formatStrategyRow(row);
  };

  const listStrategies = () => {
    const rows = sqlite.prepare('SELECT * FROM strategy_profiles ORDER BY version DESC').all();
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
    activate = true
  }) => runInTransaction(() => {
    const active = getActiveStrategy();
    const maxRow = sqlite.prepare('SELECT COALESCE(MAX(version), 0) AS max_ver FROM strategy_profiles').get();
    const nextVersion = Number(maxRow.max_ver) + 1;
    if (activate) {
      sqlite.prepare('UPDATE strategy_profiles SET is_active = 0').run();
    }
    const now = new Date().toISOString();
    const res = sqlite.prepare(`
      INSERT INTO strategy_profiles (
        version, name, is_active, parent_version_id, config_json,
        change_summary, rationale, evidence_chart_ids_json, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      nextVersion,
      name || `策略演进 v${nextVersion}`,
      activate ? 1 : 0,
      parentVersionId ?? active?.id ?? null,
      JSON.stringify(config),
      changeSummary,
      rationale,
      JSON.stringify(evidenceChartIds || []),
      createdBy,
      now
    );
    return getStrategyById(res.lastInsertRowid);
  });

  const activateStrategyVersion = (id) => runInTransaction(() => {
    const target = getStrategyById(id);
    if (!target) {
      throw new Error(`未找到策略版本 ID: ${id}`);
    }
    sqlite.prepare('UPDATE strategy_profiles SET is_active = 0').run();
    sqlite.prepare('UPDATE strategy_profiles SET is_active = 1 WHERE id = ?').run(target.id);
    return getStrategyById(target.id);
  });

  const saveReading = (chart, strategyVersionId) => {
    const chartId = chart.chartId;
    if (!chartId) {
      throw new Error('排盘数据缺少 chartId，无法存入数据库');
    }
    const createdAt = chart.createdAt || new Date().toISOString();
    const mode = chart.mode || 'liuyao';
    const method = chart.method || chart.casting?.method || '';
    const question = String(chart.question || '').trim();
    const categoryId = chart.category?.id || 'general';
    const categoryName = chart.category?.name || '综合占问';
    const benName = chart.hexagrams?.ben?.fullName || chart.hexagrams?.ben?.name || '';
    const bianName = chart.hexagrams?.bian?.fullName || chart.hexagrams?.bian?.name || '';
    const ruleSummary = chart[mode]?.diagnosis?.summary || chart.ruleSummary || '';
    const sid = strategyVersionId ?? chart.strategy?.id ?? getActiveStrategy()?.id ?? null;

    sqlite.prepare(`
      INSERT INTO readings (
        chart_id, created_at, mode, method, question,
        category_id, category_name, ben_name, bian_name,
        chart_json, rule_summary, strategy_version_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(chart_id) DO UPDATE SET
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
      createdAt,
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

  const listInterpretations = (chartId) => {
    const rows = sqlite.prepare('SELECT * FROM ai_interpretations WHERE chart_id = ? ORDER BY id ASC').all(chartId);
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
    usage = null
  }) => {
    const now = new Date().toISOString();
    const res = sqlite.prepare(`
      INSERT INTO ai_interpretations (
        chart_id, role, content, provider_name, model,
        strategy_version_id, prompt_snapshot, usage_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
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
  } = {}) => {
    const exists = sqlite.prepare('SELECT chart_id FROM readings WHERE chart_id = ?').get(chartId);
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
    const now = new Date().toISOString();

    sqlite.prepare(`
      INSERT INTO verifications (
        chart_id, outcome, accuracy_score, timing_match,
        actual_event, feedback_tags_json, user_notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(chart_id) DO UPDATE SET
        outcome = excluded.outcome,
        accuracy_score = excluded.accuracy_score,
        timing_match = excluded.timing_match,
        actual_event = excluded.actual_event,
        feedback_tags_json = excluded.feedback_tags_json,
        user_notes = excluded.user_notes,
        updated_at = excluded.updated_at
    `).run(
      chartId,
      normalizedOutcome,
      Number.isFinite(score) ? score : null,
      normalizedTiming,
      String(actualEvent || '').trim(),
      JSON.stringify(tags),
      String(userNotes || '').trim(),
      now,
      now
    );

    const row = sqlite.prepare('SELECT * FROM verifications WHERE chart_id = ?').get(chartId);
    return formatVerificationRow(row);
  };

  const listReadings = ({ mode, category, outcome, search, limit = 50, offset = 0 } = {}) => {
    const where = [];
    const params = [];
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

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = Number(sqlite.prepare(`
      SELECT COUNT(*) AS cnt
      FROM readings r
      LEFT JOIN verifications v ON v.chart_id = r.chart_id
      ${whereSql}
    `).get(...params).cnt);

    const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50));
    const safeOffset = Math.max(0, Number(offset) || 0);
    const rows = sqlite.prepare(`
      SELECT
        r.chart_id, r.created_at, r.mode, r.method, r.question,
        r.category_id, r.category_name, r.ben_name, r.bian_name,
        r.rule_summary, r.strategy_version_id,
        sp.version AS strategy_version, sp.name AS strategy_name,
        v.outcome AS v_outcome, v.accuracy_score AS v_score, v.timing_match AS v_timing,
        v.actual_event AS v_actual_event, v.feedback_tags_json AS v_tags,
        v.user_notes AS v_notes, v.created_at AS v_created_at, v.updated_at AS v_updated_at,
        (SELECT COUNT(*) FROM ai_interpretations ai WHERE ai.chart_id = r.chart_id AND ai.role = 'assistant') AS ai_count
      FROM readings r
      LEFT JOIN verifications v ON v.chart_id = r.chart_id
      LEFT JOIN strategy_profiles sp ON sp.id = r.strategy_version_id
      ${whereSql}
      ORDER BY r.created_at DESC
      LIMIT ? OFFSET ?
    `).all(...params, safeLimit, safeOffset);

    const items = rows.map((row) => ({
      chartId: row.chart_id,
      createdAt: row.created_at,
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

  const getReading = (chartId) => {
    const row = sqlite.prepare('SELECT * FROM readings WHERE chart_id = ?').get(chartId);
    if (!row) return null;
    const verificationRow = sqlite.prepare('SELECT * FROM verifications WHERE chart_id = ?').get(chartId);
    const strategyVersion = row.strategy_version_id ? getStrategyById(row.strategy_version_id) : null;
    return {
      reading: {
        chartId: row.chart_id,
        createdAt: row.created_at,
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
      interpretations: listInterpretations(chartId),
      strategyVersion,
      strategy: strategyVersion
    };
  };

  const deleteReading = (chartId) => {
    const res = sqlite.prepare('DELETE FROM readings WHERE chart_id = ?').run(chartId);
    return { deleted: Number(res.changes) > 0, chartId };
  };

  const importReadings = (items) => {
    if (!Array.isArray(items)) {
      throw new Error('批量导入参数须为记录数组');
    }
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
        saveReading(chart, item.strategyVersionId ?? chart.strategy?.id);
        chartIds.push(chart.chartId);

        if (item.verification && typeof item.verification === 'object') {
          upsertVerification(chart.chartId, item.verification);
        } else if (item.verifyStatus || item.verifyNote) {
          const mappedOutcome = LEGACY_STATUS_MAP[item.verifyStatus] || 'pending';
          if (mappedOutcome !== 'pending' || String(item.verifyNote || '').trim()) {
            upsertVerification(chart.chartId, {
              outcome: mappedOutcome,
              userNotes: String(item.verifyNote || '').trim()
            });
          }
        }
      }
    });

    return { imported: chartIds.length, skipped, total: items.length, chartIds };
  };

  const getVerificationAnalytics = () => {
    const rows = sqlite.prepare(`
      SELECT
        r.chart_id, r.created_at, r.mode, r.method, r.question,
        r.category_id, r.category_name, r.ben_name, r.bian_name,
        r.rule_summary, r.strategy_version_id,
        sp.version AS strategy_version, sp.name AS strategy_name,
        v.outcome, v.accuracy_score, v.timing_match, v.actual_event,
        v.feedback_tags_json, v.user_notes, v.updated_at
      FROM readings r
      LEFT JOIN verifications v ON v.chart_id = r.chart_id
      LEFT JOIN strategy_profiles sp ON sp.id = r.strategy_version_id
      ORDER BY COALESCE(v.updated_at, r.created_at) DESC
    `).all();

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

    for (const row of rows) {
      overall.total++;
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
        if (hasSubstantiveFeedback && recentVerifiedCases.length < 30) {
          recentVerifiedCases.push({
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
          });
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
    const activeStrategy = getActiveStrategy();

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
      activeStrategy: activeStrategy ? { id: activeStrategy.id, version: activeStrategy.version, name: activeStrategy.name } : null,
      suggestOptimize: recentVerifiedCases.length >= 2 && hasImprovementSignal
    };
  };

  const createOptimizationRun = ({
    triggerType = 'manual',
    analyzerMode = 'statistical',
    sampleCount = 0,
    metrics = {},
    diagnosisMarkdown = '',
    proposedConfig = {},
    diff = [],
    rationale = '',
    evidenceChartIds = [],
    appliedStrategyId = null,
    status = 'proposed',
    resolvedAt = null
  }) => {
    const now = new Date().toISOString();
    const res = sqlite.prepare(`
      INSERT INTO optimization_runs (
        trigger_type, analyzer_mode, sample_count, metrics_json,
        diagnosis_markdown, proposed_config_json, diff_json, rationale,
        evidence_chart_ids_json, applied_strategy_id, status, created_at, resolved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      triggerType,
      analyzerMode,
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

  const listOptimizationRuns = (limit = 30) => {
    const rows = sqlite.prepare('SELECT * FROM optimization_runs ORDER BY id DESC LIMIT ?').all(Math.max(1, Number(limit) || 30));
    return rows.map(formatOptimizationRow);
  };

  const getOptimizationRun = (id) => {
    const row = sqlite.prepare('SELECT * FROM optimization_runs WHERE id = ?').get(Number(id));
    return formatOptimizationRow(row);
  };

  const updateOptimizationRun = (id, patch = {}) => {
    const current = getOptimizationRun(id);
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
    return getOptimizationRun(current.id);
  };

  const listAiConfigs = () => {
    const rows = sqlite.prepare('SELECT * FROM ai_configs ORDER BY is_active DESC, id ASC').all();
    return rows.map((r) => formatAiConfigRow(r, false));
  };

  const getActiveAiConfig = ({ includeSecret = false } = {}) => {
    const row = sqlite.prepare('SELECT * FROM ai_configs WHERE is_active = 1 ORDER BY id DESC LIMIT 1').get();
    return formatAiConfigRow(row, includeSecret);
  };

  const getAiConfigById = (id, { includeSecret = false } = {}) => {
    const row = sqlite.prepare('SELECT * FROM ai_configs WHERE id = ?').get(Number(id));
    return formatAiConfigRow(row, includeSecret);
  };

  const upsertAiConfig = (data) => runInTransaction(() => {
    const name = String(data.name || '').trim();
    const provider = String(data.provider || '').trim();
    if (!name || !provider) {
      throw new Error('AI 配置必须提供名称（name）与服务商类型（provider）');
    }

    const existing = data.id
      ? sqlite.prepare('SELECT * FROM ai_configs WHERE id = ?').get(Number(data.id))
      : sqlite.prepare('SELECT * FROM ai_configs WHERE name = ?').get(name);

    const incomingKey = data.apiKey === undefined || data.apiKey === null ? '' : String(data.apiKey).trim();
    const isMaskedOrEmpty = !incomingKey || incomingKey.includes('****') || /^\*+$/.test(incomingKey);
    const finalApiKey = existing && isMaskedOrEmpty ? existing.api_key : (isMaskedOrEmpty ? '' : incomingKey);

    const totalCount = Number(sqlite.prepare('SELECT COUNT(*) AS cnt FROM ai_configs').get().cnt);
    const shouldActivate = data.isActive === true
      || (data.isActive === undefined && !existing && totalCount === 0);

    if (shouldActivate) {
      sqlite.prepare('UPDATE ai_configs SET is_active = 0').run();
    }

    const now = new Date().toISOString();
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
      const nextActive = data.isActive === undefined ? existing.is_active : (data.isActive ? 1 : 0);
      sqlite.prepare(`
        UPDATE ai_configs
        SET name = ?, provider = ?, base_url = ?, api_key = ?, model = ?,
            temperature = ?, max_tokens = ?, context_window = ?, max_output_tokens = ?,
            reasoning_effort = ?, is_active = ?, updated_at = ?
        WHERE id = ?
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
        existing.id
      );
      return getAiConfigById(existing.id, { includeSecret: false });
    }

    const res = sqlite.prepare(`
      INSERT INTO ai_configs (
        name, provider, base_url, api_key, model,
        temperature, max_tokens, context_window, max_output_tokens,
        reasoning_effort, is_active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
      shouldActivate ? 1 : 0,
      now,
      now
    );

    return getAiConfigById(res.lastInsertRowid, { includeSecret: false });
  });

  const activateAiConfig = (id) => runInTransaction(() => {
    const target = sqlite.prepare('SELECT id FROM ai_configs WHERE id = ?').get(Number(id));
    if (!target) {
      throw new Error(`未找到 AI 配置 ID: ${id}`);
    }
    sqlite.prepare('UPDATE ai_configs SET is_active = 0').run();
    sqlite.prepare('UPDATE ai_configs SET is_active = 1, updated_at = ? WHERE id = ?').run(new Date().toISOString(), Number(id));
    return getAiConfigById(id, { includeSecret: false });
  });

  const deleteAiConfig = (id) => {
    const res = sqlite.prepare('DELETE FROM ai_configs WHERE id = ?').run(Number(id));
    return { deleted: Number(res.changes) > 0, id: Number(id) };
  };

  const close = () => {
    if (!closed) {
      closed = true;
      sqlite.close();
    }
  };

  return {
    dbPath: targetPath,
    close,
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
    getOptimizationRun,
    updateOptimizationRun,
    listAiConfigs,
    getActiveAiConfig,
    getAiConfigById,
    upsertAiConfig,
    activateAiConfig,
    deleteAiConfig,
    maskApiKey
  };
}
