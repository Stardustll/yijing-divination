import { createHash } from 'node:crypto';
import { DEFAULT_STRATEGY_CONFIG } from '../ai/strategy-schema.mjs';
import {
  aggregateVerificationRows,
  DEFAULT_OWNER,
  enrichVerifiedCasesWithSnapshots,
  escapeSqlLike,
  formatOptimizationRow,
  formatStrategyRow,
  GLOBAL_STRATEGY_OWNER,
  normalizeIdList,
  VALID_ANALYZER_MODES,
  VALID_OPTIMIZATION_STATUSES,
  VALID_SCOPE_TYPES,
  VALID_TARGET_SCOPES
} from './schema.mjs';

/**
 * 构建策略版本、全局默认模板、部署回执、定向群体统计与优化提案搜索/撤回仓储。
 *
 * @param {object} deps 仓储依赖
 * @param {import('node:sqlite').DatabaseSync} deps.sqlite SQLite 连接实例
 * @param {(fn: () => any) => any} deps.runInTransaction 事务执行器
 * @param {() => string} deps.nextTimestamp 单调递增 ISO 时间戳生成器
 * @returns {object} 策略与提案数据访问方法集合
 */
export function createStrategyRepo({ sqlite, runInTransaction, nextTimestamp }) {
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

  const getStrategyDeployment = (owner) => {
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
        .run('deployment_receipts_v1', 'true', 'system', nextTimestamp());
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

  const countStatusBuckets = (baseWhere, baseParams) => {
    const counts = { all: 0, proposed: 0, applied: 0, rolled_back: 0, rejected: 0 };
    const rows = sqlite.prepare(`
      SELECT status, COUNT(*) AS cnt
      FROM optimization_runs o
      WHERE ${baseWhere}
      GROUP BY status
    `).all(...baseParams);
    for (const r of rows) {
      const n = Number(r.cnt || 0);
      counts.all += n;
      if (r.status in counts) counts[r.status] = n;
    }
    return counts;
  };

  const queryOptimizationRuns = ({
    search = '',
    status = '',
    analyzerMode = '',
    limit = 50,
    offset = 0
  } = {}, ownerId = DEFAULT_OWNER) => {
    const owner = ownerId || DEFAULT_OWNER;
    const where = ['o.owner_id = ?', "o.scope_type = 'self'"];
    const params = [owner];
    const statusCounts = countStatusBuckets("o.owner_id = ? AND o.scope_type = 'self'", [owner]);

    const cleanStatus = String(status || '').trim();
    if (cleanStatus && VALID_OPTIMIZATION_STATUSES.has(cleanStatus)) {
      where.push('o.status = ?');
      params.push(cleanStatus);
    }
    const cleanMode = String(analyzerMode || '').trim();
    if (cleanMode && VALID_ANALYZER_MODES.has(cleanMode)) {
      where.push('o.analyzer_mode = ?');
      params.push(cleanMode);
    }
    const rawSearch = String(search || '').trim();
    if (rawSearch) {
      const idMatch = rawSearch.match(/^#?(\d+)$/);
      const kw = `%${escapeSqlLike(rawSearch)}%`;
      const clauses = [
        "CAST(o.id AS TEXT) LIKE ? ESCAPE '\\'",
        "o.diagnosis_markdown LIKE ? ESCAPE '\\'",
        "o.rationale LIKE ? ESCAPE '\\'",
        "o.diff_json LIKE ? ESCAPE '\\'",
        "o.evidence_chart_ids_json LIKE ? ESCAPE '\\'",
        "o.metrics_json LIKE ? ESCAPE '\\'"
      ];
      params.push(kw, kw, kw, kw, kw, kw);
      if (idMatch) {
        clauses.push('o.id = ?');
        params.push(Number(idMatch[1]));
      }
      where.push(`(${clauses.join(' OR ')})`);
    }

    const whereSql = `WHERE ${where.join(' AND ')}`;
    const total = Number(sqlite.prepare(`SELECT COUNT(*) AS cnt FROM optimization_runs o ${whereSql}`).get(...params).cnt);
    const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50));
    const safeOffset = Math.max(0, Number(offset) || 0);
    const rows = sqlite.prepare(`
      SELECT o.*
      FROM optimization_runs o
      ${whereSql}
      ORDER BY o.id DESC
      LIMIT ? OFFSET ?
    `).all(...params, safeLimit, safeOffset);

    return { items: rows.map(formatOptimizationRow), total, statusCounts };
  };

  const listOptimizationRuns = (limit = 30, ownerId = DEFAULT_OWNER) => {
    if (limit && typeof limit === 'object') {
      return queryOptimizationRuns(limit, ownerId).items;
    }
    return queryOptimizationRuns({ limit: Math.max(1, Number(limit) || 30) }, ownerId).items;
  };

  const queryAdminOptimizationRuns = ({
    search = '',
    status = '',
    targetScope = '',
    analyzerMode = '',
    limit = 50,
    offset = 0
  } = {}) => {
    const where = ["o.scope_type = 'admin_cohort'"];
    const params = [];
    const statusCounts = countStatusBuckets("o.scope_type = 'admin_cohort'", []);

    const cleanStatus = String(status || '').trim();
    if (cleanStatus && VALID_OPTIMIZATION_STATUSES.has(cleanStatus)) {
      where.push('o.status = ?');
      params.push(cleanStatus);
    }
    const cleanScope = String(targetScope || '').trim();
    if (cleanScope && VALID_TARGET_SCOPES.has(cleanScope)) {
      where.push('o.target_scope = ?');
      params.push(cleanScope);
    }
    const cleanMode = String(analyzerMode || '').trim();
    if (cleanMode && VALID_ANALYZER_MODES.has(cleanMode)) {
      where.push('o.analyzer_mode = ?');
      params.push(cleanMode);
    }
    const rawSearch = String(search || '').trim();
    if (rawSearch) {
      const idMatch = rawSearch.match(/^#?(\d+)$/);
      const kw = `%${escapeSqlLike(rawSearch)}%`;
      const clauses = [
        "CAST(o.id AS TEXT) LIKE ? ESCAPE '\\'",
        "o.diagnosis_markdown LIKE ? ESCAPE '\\'",
        "o.rationale LIKE ? ESCAPE '\\'",
        "o.diff_json LIKE ? ESCAPE '\\'",
        "o.evidence_chart_ids_json LIKE ? ESCAPE '\\'",
        "COALESCE(o.selected_chart_ids_json, '') LIKE ? ESCAPE '\\'",
        "COALESCE(o.selected_user_ids_json, '') LIKE ? ESCAPE '\\'",
        "o.metrics_json LIKE ? ESCAPE '\\'",
        "COALESCE(u.username, '') LIKE ? ESCAPE '\\'",
        "COALESCE(u.display_name, '') LIKE ? ESCAPE '\\'"
      ];
      params.push(kw, kw, kw, kw, kw, kw, kw, kw, kw, kw);
      if (idMatch) {
        clauses.push('o.id = ?');
        params.push(Number(idMatch[1]));
      }
      // 允许按目标用户的用户名、昵称或邮箱反查指向该用户的定向决策提案
      const matchedUserIds = sqlite.prepare(`
        SELECT id FROM users
        WHERE username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\' OR COALESCE(email, '') LIKE ? ESCAPE '\\'
        LIMIT 50
      `).all(kw, kw, kw).map((u) => u.id);
      for (const uid of matchedUserIds) {
        const uidKw = `%${escapeSqlLike(uid)}%`;
        clauses.push("COALESCE(o.selected_user_ids_json, '') LIKE ? ESCAPE '\\'");
        clauses.push("o.metrics_json LIKE ? ESCAPE '\\'");
        params.push(uidKw, uidKw);
      }
      where.push(`(${clauses.join(' OR ')})`);
    }

    const whereSql = `WHERE ${where.join(' AND ')}`;
    const total = Number(sqlite.prepare(`
      SELECT COUNT(*) AS cnt
      FROM optimization_runs o
      LEFT JOIN users u ON u.id = o.owner_id
      ${whereSql}
    `).get(...params).cnt);
    const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50));
    const safeOffset = Math.max(0, Number(offset) || 0);
    const rows = sqlite.prepare(`
      SELECT o.*, u.username AS operator_username, u.display_name AS operator_display_name
      FROM optimization_runs o
      LEFT JOIN users u ON u.id = o.owner_id
      ${whereSql}
      ORDER BY o.id DESC
      LIMIT ? OFFSET ?
    `).all(...params, safeLimit, safeOffset);

    return { items: rows.map(formatOptimizationRow), total, statusCounts };
  };

  const listAdminOptimizationRuns = (limit = 50) => {
    if (limit && typeof limit === 'object') {
      return queryAdminOptimizationRuns(limit).items;
    }
    return queryAdminOptimizationRuns({ limit: Math.max(1, Math.min(200, Number(limit) || 50)) }).items;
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

  const rollbackOptimizationRun = (id, ownerId = DEFAULT_OWNER) => runInTransaction(() => {
    const owner = ownerId || DEFAULT_OWNER;
    const run = getOptimizationRun(id, owner);
    if (!run || run.scopeType !== 'self') {
      throw new Error(`未找到个人优化提案 ID: ${id}`);
    }
    if (run.status === 'rolled_back') {
      return { run, changed: false, activeStrategy: getActiveStrategy(owner) };
    }
    if (run.status !== 'applied') {
      throw new Error('仅已采纳生效的提案可以撤回');
    }

    const active = getActiveStrategy(owner);
    const applied = run.appliedStrategyId ? getStrategyById(run.appliedStrategyId, owner) : null;
    const previous = applied?.parentVersionId ? getStrategyById(applied.parentVersionId, owner) : null;
    if (!applied || !previous || !applied.isActive) {
      const detail = !applied
        ? '原采纳生成的策略版本已不存在'
        : (!previous
          ? `策略 v${applied.version} 缺少可恢复的上一版本`
          : `当前已切换为策略 v${active.version}（${active.name}），不再是提案 #${run.id} 生效的 v${applied.version}`);
      const err = new Error(`${detail}；本次未撤回，请前往「策略版本」确认或手动切换`);
      err.statusCode = 409;
      err.conflicts = [{
        ownerId: owner,
        ownerLabel: '当前账号',
        expectedVersion: applied?.version ?? null,
        currentVersion: active?.version ?? null,
        reason: detail
      }];
      throw err;
    }

    const restored = activateStrategyVersion(previous.id, owner);
    const updatedRun = updateOptimizationRun(run.id, { status: 'rolled_back', resolvedAt: nextTimestamp() }, owner);
    return { run: updatedRun, changed: true, activeStrategy: restored };
  });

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
    enrichVerifiedCasesWithSnapshots(sqlite, agg.recentVerifiedCases);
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
        targets = sqlite.prepare('SELECT id FROM users ORDER BY created_at ASC').all().map((row) => row.id);
      } else if (targetScope === 'selected_users') {
        const ids = normalizeIdList(userIds);
        if (!ids.length) throw new Error('选择推送至指定用户时，请至少选定 1 位用户');
        targets = sqlite.prepare(`SELECT id FROM users WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids).map((row) => row.id);
        if (!targets.length) throw new Error('未找到有效的目标用户');
      }
      const owners = targetScope === 'selected_users' ? targets : [GLOBAL_STRATEGY_OWNER, DEFAULT_OWNER, ...targets];
      const rollbackTargets = owners.map((ownerId) => {
        const previous = getActiveStrategy(ownerId);
        return {
          ownerId,
          previousId: previous.id,
          previousHash: createHash('sha256').update(JSON.stringify(previous.config)).digest('hex')
        };
      });
      const result = { targetScope, affectedUserCount: targets.length, affectedUserIds: targets, appliedStrategies: [], rollbackTargets };
      for (const entry of rollbackTargets) {
        const strategy = createStrategyVersion({
          ownerId: entry.ownerId,
          name: name || '管理员定向策略更新',
          config,
          changeSummary,
          rationale,
          evidenceChartIds,
          createdBy,
          activate: true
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

  const resolveOwnerLabel = (ownerId) => {
    if (ownerId === GLOBAL_STRATEGY_OWNER) return '全局默认模板';
    if (ownerId === DEFAULT_OWNER) return '本地离线空间';
    const userRow = sqlite.prepare('SELECT username, display_name FROM users WHERE id = ?').get(ownerId);
    if (!userRow) return `账号 ${ownerId}`;
    return userRow.display_name && userRow.display_name !== userRow.username
      ? `@${userRow.username}（${userRow.display_name}）`
      : `@${userRow.username}`;
  };

  const rollbackAdminOptimization = (id) => runInTransaction(() => {
    const run = getOptimizationRun(id);
    if (!run || run.scopeType !== 'admin_cohort') throw new Error('未找到管理员定向决策提案');
    if (run.status === 'rolled_back') return { run, changed: false };
    if (run.status !== 'applied') throw new Error('仅已下发生效的提案可以回退');

    const receipt = run.metrics.appliedResult;
    const conflict = (message, conflicts = []) => Object.assign(new Error(message), { statusCode: 409, conflicts });
    if (!receipt) throw conflict('缺少原始下发记录，无法安全回退');
    let targets = receipt.rollbackTargets;
    if (!targets) {
      const ids = receipt.affectedUserIds;
      if (!Array.isArray(ids) || ids.length !== receipt.affectedUserCount) throw conflict('历史回执不完整，无法安全回退');
      const owners = run.targetScope === 'selected_users' ? ids : [GLOBAL_STRATEGY_OWNER, DEFAULT_OWNER, ...ids];
      targets = owners.map((ownerId) => {
        let appliedId = ownerId === GLOBAL_STRATEGY_OWNER ? receipt.globalStrategy?.id
          : ownerId === DEFAULT_OWNER ? receipt.localStrategy?.id
          : receipt.appliedStrategies?.find((item) => item.userId === ownerId)?.strategyId;
        if (!appliedId && run.targetScope === 'all_users') {
          const global = receipt.globalStrategy;
          if (!global?.name.startsWith(`定向决策 #${run.id} · `)) throw conflict('无法识别历史全站下发记录');
          const matches = sqlite.prepare('SELECT id FROM strategy_profiles WHERE owner_id = ? AND name = ? AND created_by = ? AND id > ?')
            .all(ownerId, global.name, global.createdBy, global.id);
          if (matches.length === 1) appliedId = matches[0].id;
        }
        const version = appliedId && getStrategyById(appliedId, ownerId);
        if (!version?.parentVersionId) {
          const ownerLabel = resolveOwnerLabel(ownerId);
          throw conflict(`无法唯一确定「${ownerLabel}」的历史下发版本或父版本，未修改任何策略`, [{
            ownerId,
            ownerLabel,
            expectedVersion: version?.version ?? null,
            currentVersion: null,
            reason: '缺少历史下发版本或父版本记录'
          }]);
        }
        return { ownerId, appliedId, previousId: version.parentVersionId };
      });
    }
    if (!targets.length) throw conflict('缺少下发目标，无法安全回退');

    // 先全量核验所有目标，发现任何漂移即汇总全部冲突明细并保持零修改原子性
    const conflicts = [];
    for (const { ownerId, appliedId, previousId, previousHash } of targets) {
      const applied = getStrategyById(appliedId, ownerId);
      const previous = getStrategyById(previousId, ownerId);
      const currentActiveRow = sqlite.prepare('SELECT version, name FROM strategy_profiles WHERE owner_id = ? AND is_active = 1 ORDER BY version DESC LIMIT 1').get(ownerId);
      const currentVersion = currentActiveRow ? Number(currentActiveRow.version) : null;
      let reason = '';
      if (!applied) {
        reason = '原下发策略版本已缺失';
      } else if (!previous) {
        reason = '下发前的历史父版本已缺失';
      } else if (applied.parentVersionId !== previousId) {
        reason = '版本父子链路不一致';
      } else if (!applied.isActive) {
        reason = `当前已切换至 v${currentVersion ?? '?'}（${currentActiveRow?.name || '其他版本'}），而非本次下发的 v${applied.version}`;
      } else if (previousHash && previousHash !== createHash('sha256').update(JSON.stringify(previous.config)).digest('hex')) {
        reason = `历史父版本 v${previous.version} 内容已漂移，与下发前快照不符`;
      }
      if (reason) {
        conflicts.push({
          ownerId,
          ownerLabel: resolveOwnerLabel(ownerId),
          expectedVersion: applied?.version ?? null,
          currentVersion,
          reason
        });
      }
    }

    if (conflicts.length > 0) {
      const preview = conflicts.slice(0, 4).map((c) => `${c.ownerLabel}（${c.reason}）`).join('；');
      const more = conflicts.length > 4 ? ` 等共 ${conflicts.length} 项` : '';
      throw conflict(`以下目标策略已切换或历史快照不可用，本次未回退任何目标：${preview}${more}`, conflicts);
    }

    for (const { ownerId, previousId } of targets) {
      activateStrategyVersion(previousId, ownerId);
      recordDeployment(ownerId, previousId);
    }
    return { run: updateOptimizationRun(id, { status: 'rolled_back', resolvedAt: nextTimestamp() }), changed: true };
  });

  return {
    ensureGlobalDefaultStrategy,
    getGlobalDefaultStrategy,
    recordDeployment,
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
  };
}
