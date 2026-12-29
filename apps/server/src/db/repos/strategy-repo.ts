/**
 * Strategy versions, global default template, optimization proposals, cohort analytics,
 * targeted deployments, and atomic rollback repository.
 */
import { DEFAULT_STRATEGY_CONFIG, validateAndClampStrategyPatch } from '@yijing/core';
import type {
  OptimizationRunRecord,
  OptimizationTargetScope,
  StrategyConfig,
  StrategyDeploymentRecord,
  StrategyDiffItem,
  StrategyProfileRecord
} from '@yijing/contracts';
import { HttpStatusError } from '../../security/ssrf.js';
import { DEFAULT_OWNER, GLOBAL_STRATEGY_OWNER, type DatabaseClient } from '../client.js';
import {
  aggregateVerificationRows,
  enrichVerifiedCasesWithSnapshots,
  escapeSqlLike,
  formatOptimizationRow,
  formatStrategyRow,
  sanitizeMetricsPayload
} from './formatters.js';

export interface StrategyRepo {
  ensureGlobalDefaultStrategy(): void;
  getGlobalDefaultStrategy(): StrategyProfileRecord;
  ensureOwnerBaselineStrategy(ownerId?: string): void;
  getActiveStrategy(ownerId?: string): StrategyProfileRecord;
  getStrategyById(id: number, ownerId?: string | null): StrategyProfileRecord | null;
  listStrategies(ownerId?: string): StrategyProfileRecord[];
  createStrategyVersion(input: {
    ownerId?: string;
    name?: string;
    config: StrategyConfig;
    changeSummary?: string;
    rationale?: string;
    evidenceChartIds?: string[];
    createdBy?: string;
    parentVersionId?: number | null;
    activate?: boolean;
  }): StrategyProfileRecord;
  activateStrategyVersion(id: number, ownerId?: string): StrategyProfileRecord;
  getStrategyDeployment(ownerId: string): StrategyDeploymentRecord | null;
  createOptimizationRun(input: {
    ownerId?: string;
    triggerType?: string;
    analyzerMode?: 'ai' | 'statistical' | 'manual';
    scopeType?: 'self' | 'admin_cohort';
    targetScope?: OptimizationTargetScope | null;
    selectedUserIds?: string[];
    selectedChartIds?: string[];
    sampleCount?: number;
    metrics?: Record<string, unknown>;
    diagnosisMarkdown?: string;
    proposedConfig?: StrategyConfig;
    diff?: StrategyDiffItem[];
    rationale?: string;
    evidenceChartIds?: string[];
    appliedStrategyId?: number | null;
    status?: OptimizationRunRecord['status'];
    resolvedAt?: string | null;
  }): OptimizationRunRecord;
  getOptimizationRun(id: number): OptimizationRunRecord | null;
  updateOptimizationRun(
    id: number,
    patch: { status?: OptimizationRunRecord['status']; appliedStrategyId?: number | null; resolvedAt?: string | null; metrics?: Record<string, unknown> }
  ): OptimizationRunRecord;
  queryOptimizationRuns(ownerId: string, filters?: { search?: string; status?: string; analyzerMode?: string; limit?: number; offset?: number }): {
    items: OptimizationRunRecord[];
    total: number;
    statusCounts: Record<string, number>;
  };
  queryAdminOptimizationRuns(filters?: {
    search?: string;
    status?: string;
    targetScope?: string;
    analyzerMode?: string;
    limit?: number;
    offset?: number;
  }): {
    items: OptimizationRunRecord[];
    total: number;
    statusCounts: Record<string, number>;
  };
  applyPersonalProposal(ownerId: string, runId: number): { run: OptimizationRunRecord; appliedStrategy: StrategyProfileRecord };
  rejectPersonalProposal(ownerId: string, runId: number): { run: OptimizationRunRecord };
  rollbackPersonalProposal(ownerId: string, runId: number): { run: OptimizationRunRecord; changed: boolean; activeStrategy: StrategyProfileRecord };
  getCohortAnalytics(filters?: { userIds?: string[]; chartIds?: string[]; mode?: string; category?: string; onlyVerified?: boolean }): ReturnType<typeof aggregateVerificationRows>;
  applyAdminProposal(
    runId: number,
    options?: { targetScope?: OptimizationTargetScope; userIds?: string[] }
  ): {
    run: OptimizationRunRecord;
    appliedResult: {
      targetScope: OptimizationTargetScope;
      affectedUserCount: number;
      affectedUserIds: string[];
      globalStrategy: StrategyProfileRecord | null;
      deployments: StrategyDeploymentRecord[];
    };
  };
  rejectAdminProposal(runId: number): { run: OptimizationRunRecord };
  rollbackAdminProposal(runId: number): {
    run: OptimizationRunRecord;
    changed: boolean;
    globalStrategy: StrategyProfileRecord;
    restoredVersion: number;
    restoredVersions: Array<{ ownerId: string; version: number }>;
  };
}

/**
 * Create the strategy versions, cohort analytics, and optimization proposals repository.
 *
 * @param client Shared SQLite + Drizzle database client.
 * @returns StrategyRepo instance.
 */
export function createStrategyRepo(client: DatabaseClient): StrategyRepo {
  const { sqlite, runInTransaction, nextTimestamp, nextSyncSeq } = client;

  const ensureGlobalDefaultStrategy = (): void => {
    const row = sqlite.prepare('SELECT COUNT(*) AS cnt FROM strategy_profiles WHERE owner_id = ?').get(GLOBAL_STRATEGY_OWNER) as { cnt: number };
    if (Number(row.cnt) === 0) {
      const now = nextTimestamp();
      sqlite.prepare(`
        INSERT INTO strategy_profiles (
          owner_id, version, name, is_active, parent_version_id, config_json,
          change_summary, rationale, evidence_chart_ids_json, created_by, created_at, updated_at, sync_seq
        ) VALUES (?, 1, ?, 1, NULL, ?, ?, ?, '[]', 'system', ?, ?, ?)
      `).run(
        GLOBAL_STRATEGY_OWNER,
        '全局默认策略 v1',
        JSON.stringify(DEFAULT_STRATEGY_CONFIG),
        '初始正统古法全局基线（《增删卜易》《卜筮正宗》《梅花易数》《易学启蒙》默认权重）',
        '系统默认初始化全局策略模板，供新注册用户与全站默认排盘继承。',
        now,
        now,
        nextSyncSeq(GLOBAL_STRATEGY_OWNER)
      );
    }
  };

  const getGlobalDefaultStrategy = (): StrategyProfileRecord => {
    ensureGlobalDefaultStrategy();
    const row = (sqlite.prepare('SELECT * FROM strategy_profiles WHERE owner_id = ? AND is_active = 1 ORDER BY version DESC LIMIT 1').get(GLOBAL_STRATEGY_OWNER)
      || sqlite.prepare('SELECT * FROM strategy_profiles WHERE owner_id = ? ORDER BY version ASC LIMIT 1').get(GLOBAL_STRATEGY_OWNER)) as Record<string, unknown>;
    return formatStrategyRow(row)!;
  };

  const recordDeployment = (ownerId: string, strategyId: number): void => {
    sqlite.prepare('INSERT OR REPLACE INTO strategy_deployments(owner_id, strategy_id) VALUES (?, ?)').run(ownerId, strategyId);
  };

  const getStrategyDeployment = (ownerId: string): StrategyDeploymentRecord | null => {
    const row = sqlite.prepare(`
      SELECT sp.*, d.revision
      FROM strategy_deployments d
      JOIN strategy_profiles sp ON sp.id = d.strategy_id AND sp.owner_id = d.owner_id
      WHERE d.owner_id = ? AND sp.is_active = 1
    `).get(ownerId) as Record<string, unknown> | undefined;
    if (!row) return null;
    const strategy = formatStrategyRow(row);
    return strategy ? { revision: Number(row.revision), ownerId, strategy } : null;
  };

  const ensureOwnerBaselineStrategy = (ownerId = DEFAULT_OWNER): void => {
    const owner = ownerId || DEFAULT_OWNER;
    if (owner === GLOBAL_STRATEGY_OWNER) {
      ensureGlobalDefaultStrategy();
      return;
    }
    const row = sqlite.prepare('SELECT COUNT(*) AS cnt FROM strategy_profiles WHERE owner_id = ?').get(owner) as { cnt: number };
    if (Number(row.cnt) === 0) {
      const globalTpl = getGlobalDefaultStrategy();
      const inheritUpdated = globalTpl.version > 1;
      const now = nextTimestamp();
      const inserted = sqlite.prepare(`
        INSERT INTO strategy_profiles (
          owner_id, version, name, is_active, parent_version_id, config_json,
          change_summary, rationale, evidence_chart_ids_json, created_by, created_at, updated_at, sync_seq
        ) VALUES (?, 1, ?, 1, NULL, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        owner,
        inheritUpdated ? `正统基线策略 v1（继承全局 v${globalTpl.version}）` : '正统基线策略 v1',
        JSON.stringify(globalTpl.config),
        inheritUpdated
          ? `初始继承最新全局默认策略 v${globalTpl.version}：${globalTpl.changeSummary || globalTpl.name}`
          : '初始正统古法基线（《增删卜易》《卜筮正宗》《梅花易数》《易学启蒙》默认权重）',
        inheritUpdated
          ? (globalTpl.rationale || '新注册账号自动继承管理员发布的最新全局默认策略。')
          : '系统默认初始化基线，所有流派权重与解卦风格保持均衡正统口径。',
        inheritUpdated ? JSON.stringify(globalTpl.evidenceChartIds || []) : '[]',
        inheritUpdated ? 'global-template' : 'system',
        now,
        now,
        nextSyncSeq(owner)
      );
      if (inheritUpdated) recordDeployment(owner, Number(inserted.lastInsertRowid));
    }
  };

  const getStrategyById = (id: number, ownerId: string | null = null): StrategyProfileRecord | null => {
    const row = (ownerId
      ? sqlite.prepare('SELECT * FROM strategy_profiles WHERE id = ? AND owner_id = ?').get(Number(id), ownerId)
      : sqlite.prepare('SELECT * FROM strategy_profiles WHERE id = ?').get(Number(id))) as Record<string, unknown> | undefined;
    return formatStrategyRow(row);
  };

  const getActiveStrategy = (ownerId = DEFAULT_OWNER): StrategyProfileRecord => {
    const owner = ownerId || DEFAULT_OWNER;
    ensureOwnerBaselineStrategy(owner);
    const row = (sqlite.prepare('SELECT * FROM strategy_profiles WHERE owner_id = ? AND is_active = 1 ORDER BY version DESC LIMIT 1').get(owner)
      || sqlite.prepare('SELECT * FROM strategy_profiles WHERE owner_id = ? ORDER BY version ASC LIMIT 1').get(owner)) as Record<string, unknown>;
    return formatStrategyRow(row)!;
  };

  const listStrategies = (ownerId = DEFAULT_OWNER): StrategyProfileRecord[] => {
    const owner = ownerId || DEFAULT_OWNER;
    ensureOwnerBaselineStrategy(owner);
    const rows = sqlite.prepare('SELECT * FROM strategy_profiles WHERE owner_id = ? ORDER BY version DESC').all(owner) as Array<Record<string, unknown>>;
    return rows.map((r) => formatStrategyRow(r)!);
  };

  const createStrategyVersion: StrategyRepo['createStrategyVersion'] = (input) =>
    runInTransaction(() => {
      const owner = input.ownerId || DEFAULT_OWNER;
      const active = getActiveStrategy(owner);
      const maxRow = sqlite.prepare('SELECT COALESCE(MAX(version), 0) AS max_ver FROM strategy_profiles WHERE owner_id = ?').get(owner) as { max_ver: number };
      const nextVersion = Number(maxRow.max_ver) + 1;
      const now = nextTimestamp();
      const activate = input.activate !== false;
      if (activate) {
        sqlite.prepare('UPDATE strategy_profiles SET is_active = 0 WHERE owner_id = ?').run(owner);
      }
      const res = sqlite.prepare(`
        INSERT INTO strategy_profiles (
          owner_id, version, name, is_active, parent_version_id, config_json,
          change_summary, rationale, evidence_chart_ids_json, created_by, created_at, updated_at, sync_seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        owner,
        nextVersion,
        input.name || `策略演进 v${nextVersion}`,
        activate ? 1 : 0,
        input.parentVersionId ?? active.id,
        JSON.stringify(input.config),
        input.changeSummary || '',
        input.rationale || '',
        JSON.stringify(input.evidenceChartIds || []),
        input.createdBy || 'user',
        now,
        now,
        nextSyncSeq(owner)
      );
      return getStrategyById(Number(res.lastInsertRowid), owner)!;
    });

  const activateStrategyVersion = (id: number, ownerId = DEFAULT_OWNER): StrategyProfileRecord =>
    runInTransaction(() => {
      const owner = ownerId || DEFAULT_OWNER;
      const target = getStrategyById(id, owner);
      if (!target) throw new HttpStatusError(404, `未找到策略版本 ID: ${id}`);
      const now = nextTimestamp();
      sqlite.prepare('UPDATE strategy_profiles SET is_active = 0 WHERE owner_id = ?').run(owner);
      sqlite.prepare('UPDATE strategy_profiles SET is_active = 1, updated_at = ?, sync_seq = ? WHERE id = ? AND owner_id = ?')
        .run(now, nextSyncSeq(owner), target.id, owner);
      return getStrategyById(target.id, owner)!;
    });

  const createOptimizationRun: StrategyRepo['createOptimizationRun'] = (input) => {
    const owner = input.ownerId || DEFAULT_OWNER;
    const now = nextTimestamp();
    const res = sqlite.prepare(`
      INSERT INTO optimization_runs (
        owner_id, trigger_type, analyzer_mode, scope_type, target_scope,
        selected_user_ids_json, selected_chart_ids_json, sample_count,
        metrics_json, diagnosis_markdown, proposed_config_json, diff_json,
        rationale, evidence_chart_ids_json, applied_strategy_id, status, created_at, resolved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      owner,
      input.triggerType || 'manual',
      input.analyzerMode || 'statistical',
      input.scopeType || 'self',
      input.targetScope ?? null,
      input.selectedUserIds?.length ? JSON.stringify(input.selectedUserIds) : null,
      input.selectedChartIds?.length ? JSON.stringify(input.selectedChartIds) : null,
      input.sampleCount ?? 0,
      JSON.stringify(sanitizeMetricsPayload(input.metrics || {})),
      input.diagnosisMarkdown || '',
      JSON.stringify(input.proposedConfig || DEFAULT_STRATEGY_CONFIG),
      JSON.stringify(input.diff || []),
      input.rationale || '',
      JSON.stringify(input.evidenceChartIds || []),
      input.appliedStrategyId ?? null,
      input.status || 'proposed',
      now,
      input.resolvedAt ?? null
    );
    const row = sqlite.prepare('SELECT * FROM optimization_runs WHERE id = ?').get(Number(res.lastInsertRowid)) as Record<string, unknown>;
    return formatOptimizationRow(row)!;
  };

  const getOptimizationRun = (id: number): OptimizationRunRecord | null => {
    const row = sqlite.prepare(`
      SELECT o.*, u.username AS operator_username, u.display_name AS operator_display_name
      FROM optimization_runs o
      LEFT JOIN users u ON u.id = o.owner_id
      WHERE o.id = ?
    `).get(Number(id)) as Record<string, unknown> | undefined;
    return formatOptimizationRow(row);
  };

  const updateOptimizationRun: StrategyRepo['updateOptimizationRun'] = (id, patch) => {
    const cur = getOptimizationRun(id);
    if (!cur) throw new HttpStatusError(404, `未找到优化提案 ID: ${id}`);
    sqlite.prepare(`
      UPDATE optimization_runs
      SET status = ?, applied_strategy_id = ?, resolved_at = ?, metrics_json = ?
      WHERE id = ?
    `).run(
      patch.status ?? cur.status,
      patch.appliedStrategyId !== undefined ? patch.appliedStrategyId : cur.appliedStrategyId,
      patch.resolvedAt !== undefined ? patch.resolvedAt : cur.resolvedAt,
      JSON.stringify(sanitizeMetricsPayload(patch.metrics ?? cur.metrics)),
      id
    );
    return getOptimizationRun(id)!;
  };

  const queryRunsInternal = (
    baseWhere: string,
    baseParams: Array<string | number>,
    filters: { search?: string; status?: string; targetScope?: string; analyzerMode?: string; limit?: number; offset?: number } = {}
  ) => {
    const statusCounts: Record<string, number> = { all: 0, proposed: 0, applied: 0, rolled_back: 0, rejected: 0 };
    const countRows = sqlite.prepare(`SELECT status, COUNT(*) AS cnt FROM optimization_runs o WHERE ${baseWhere} GROUP BY status`).all(...baseParams) as Array<{ status: string; cnt: number }>;
    for (const r of countRows) {
      const n = Number(r.cnt || 0);
      statusCounts.all += n;
      if (r.status in statusCounts) statusCounts[r.status] = n;
    }

    const where = [baseWhere];
    const params: Array<string | number> = [...baseParams];
    if (filters.status) {
      where.push('o.status = ?');
      params.push(filters.status);
    }
    if (filters.targetScope) {
      where.push('o.target_scope = ?');
      params.push(filters.targetScope);
    }
    if (filters.analyzerMode) {
      where.push('o.analyzer_mode = ?');
      params.push(filters.analyzerMode);
    }
    if (filters.search?.trim()) {
      const kw = `%${escapeSqlLike(filters.search.trim())}%`;
      where.push("(o.diagnosis_markdown LIKE ? ESCAPE '\\' OR o.rationale LIKE ? ESCAPE '\\' OR o.metrics_json LIKE ? ESCAPE '\\')");
      params.push(kw, kw, kw);
    }
    const whereSql = where.join(' AND ');
    const total = Number((sqlite.prepare(`SELECT COUNT(*) AS cnt FROM optimization_runs o WHERE ${whereSql}`).get(...params) as { cnt: number }).cnt);
    const limit = Math.min(200, Math.max(1, Number(filters.limit) || 50));
    const offset = Math.max(0, Number(filters.offset) || 0);
    const rows = sqlite.prepare(`
      SELECT o.*, u.username AS operator_username, u.display_name AS operator_display_name
      FROM optimization_runs o
      LEFT JOIN users u ON u.id = o.owner_id
      WHERE ${whereSql}
      ORDER BY o.id DESC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset) as Array<Record<string, unknown>>;

    return { items: rows.map((r) => formatOptimizationRow(r)!), total, statusCounts };
  };

  const applyPersonalProposal: StrategyRepo['applyPersonalProposal'] = (ownerId, runId) =>
    runInTransaction(() => {
      const run = getOptimizationRun(runId);
      if (!run || run.scopeType !== 'self' || run.ownerId !== ownerId) {
        throw new HttpStatusError(404, `未找到优化提案 ID: ${runId}`);
      }
      if (run.status === 'rolled_back') throw new HttpStatusError(400, '该优化提案已撤回，请重新生成提案');
      if (run.status === 'rejected') throw new HttpStatusError(400, '该优化提案已被驳回，无法采纳生效');
      if (run.status === 'applied' && run.appliedStrategyId) {
        const existing = getStrategyById(run.appliedStrategyId, ownerId);
        if (existing) return { run, appliedStrategy: existing };
      }

      const currentActive = getActiveStrategy(ownerId);
      const validated = validateAndClampStrategyPatch(DEFAULT_STRATEGY_CONFIG, run.proposedConfig);
      const nextNum = Math.max(...listStrategies(ownerId).map((s) => s.version), 0) + 1;
      const summary = String(run.metrics?.changeSummary || '').trim();
      const createdBy = run.analyzerMode === 'manual' ? 'user-manual' : (run.analyzerMode === 'ai' ? 'ai-optimizer' : 'stat-optimizer');

      const appliedStrategy = createStrategyVersion({
        ownerId,
        name: String(run.metrics?.customName || '').trim() || `策略 v${nextNum} · ${summary.slice(0, 28) || '验卦优化'}`,
        config: validated.config,
        changeSummary: summary || `采纳优化提案 #${run.id}`,
        rationale: run.rationale,
        evidenceChartIds: run.evidenceChartIds,
        createdBy,
        parentVersionId: currentActive.id,
        activate: true
      });

      const updatedRun = updateOptimizationRun(run.id, {
        status: 'applied',
        appliedStrategyId: appliedStrategy.id,
        resolvedAt: nextTimestamp()
      });
      return { run: updatedRun, appliedStrategy };
    });

  const rejectPersonalProposal: StrategyRepo['rejectPersonalProposal'] = (ownerId, runId) => {
    const run = getOptimizationRun(runId);
    if (!run || run.scopeType !== 'self' || run.ownerId !== ownerId) {
      throw new HttpStatusError(404, `未找到优化提案 ID: ${runId}`);
    }
    if (run.status !== 'proposed') throw new HttpStatusError(400, `当前提案状态为 ${run.status}，无法驳回`);
    return { run: updateOptimizationRun(runId, { status: 'rejected', resolvedAt: nextTimestamp() }) };
  };

  const rollbackPersonalProposal: StrategyRepo['rollbackPersonalProposal'] = (ownerId, runId) =>
    runInTransaction(() => {
      const run = getOptimizationRun(runId);
      if (!run || run.scopeType !== 'self' || run.ownerId !== ownerId) {
        throw new HttpStatusError(404, `未找到优化提案 ID: ${runId}`);
      }
      if (run.status === 'rolled_back') {
        return { run, changed: false, activeStrategy: getActiveStrategy(ownerId) };
      }
      if (run.status !== 'applied' || !run.appliedStrategyId) {
        throw new HttpStatusError(400, '仅已采纳生效的提案支持撤回');
      }
      const applied = getStrategyById(run.appliedStrategyId, ownerId);
      const fallbackId = applied?.parentVersionId ?? listStrategies(ownerId).find((s) => s.id !== run.appliedStrategyId)?.id;
      const activeStrategy = fallbackId ? activateStrategyVersion(fallbackId, ownerId) : getActiveStrategy(ownerId);
      const updated = updateOptimizationRun(runId, { status: 'rolled_back', resolvedAt: nextTimestamp() });
      return { run: updated, changed: true, activeStrategy };
    });

  const getCohortAnalytics: StrategyRepo['getCohortAnalytics'] = (filters = {}) => {
    const where = ['r.deleted_at IS NULL', "r.owner_id NOT LIKE 'guest_%'"];
    const params: Array<string | number> = [];
    if (filters.userIds?.length) {
      where.push(`r.owner_id IN (${filters.userIds.map(() => '?').join(',')})`);
      params.push(...filters.userIds);
    }
    if (filters.chartIds?.length) {
      where.push(`r.chart_id IN (${filters.chartIds.map(() => '?').join(',')})`);
      params.push(...filters.chartIds);
    }
    if (filters.mode) {
      where.push('r.mode = ?');
      params.push(filters.mode);
    }
    if (filters.category) {
      where.push('r.category_id = ?');
      params.push(filters.category);
    }
    if (filters.onlyVerified) {
      where.push("v.outcome IN ('accurate', 'partial', 'inaccurate')");
    }

    const rows = sqlite.prepare(`
      SELECT
        r.chart_id, r.owner_id, r.created_at, r.updated_at, r.mode, r.method, r.question,
        r.category_id, r.category_name, r.ben_name, r.bian_name, r.rule_summary, r.strategy_version_id,
        sp.version AS strategy_version, sp.name AS strategy_name,
        v.outcome, v.accuracy_score, v.timing_match, v.actual_event, v.feedback_tags_json, v.user_notes,
        u.username AS owner_username, u.display_name AS owner_display_name
      FROM readings r
      LEFT JOIN verifications v ON v.chart_id = r.chart_id AND v.owner_id = r.owner_id AND v.deleted_at IS NULL
      LEFT JOIN strategy_profiles sp ON sp.id = r.strategy_version_id
      LEFT JOIN users u ON u.id = r.owner_id
      WHERE ${where.join(' AND ')}
      ORDER BY r.created_at DESC
    `).all(...params) as Array<Record<string, unknown>>;

    const analytics = aggregateVerificationRows(rows, { includeOwner: true, caseLimit: 40 });
    enrichVerifiedCasesWithSnapshots(sqlite, analytics.recentVerifiedCases);
    return analytics;
  };

  const applyAdminProposal: StrategyRepo['applyAdminProposal'] = (runId, options = {}) =>
    runInTransaction(() => {
      const run = getOptimizationRun(runId);
      if (!run || run.scopeType !== 'admin_cohort') {
        throw new HttpStatusError(404, `未找到管理员定向优化提案 ID: ${runId}`);
      }
      if (run.status === 'rolled_back') throw new HttpStatusError(400, '该提案已撤回');
      if (run.status === 'rejected') throw new HttpStatusError(400, '该提案已驳回');

      const targetScope: OptimizationTargetScope = options.targetScope || run.targetScope || 'global_default';
      const selectedIds = options.userIds?.length ? options.userIds : run.selectedUserIds;
      const validated = validateAndClampStrategyPatch(DEFAULT_STRATEGY_CONFIG, run.proposedConfig);
      const summary = String(run.metrics?.changeSummary || `管理员定向策略下发 #${run.id}`);
      const rollbackTargets: Array<{ ownerId: string; previousId: number; appliedId: number }> = [];
      const deployments: StrategyDeploymentRecord[] = [];
      let globalStrategy: StrategyProfileRecord | null = null;
      const affectedUserIds: string[] = [];

      if (targetScope === 'global_default' || targetScope === 'all_users') {
        const prevGlobal = getGlobalDefaultStrategy();
        globalStrategy = createStrategyVersion({
          ownerId: GLOBAL_STRATEGY_OWNER,
          name: `定向决策 #${run.id} · ${summary.slice(0, 28)}`,
          config: validated.config,
          changeSummary: summary,
          rationale: run.rationale,
          evidenceChartIds: run.evidenceChartIds,
          createdBy: 'admin-optimizer',
          parentVersionId: prevGlobal.id,
          activate: true
        });
        rollbackTargets.push({ ownerId: GLOBAL_STRATEGY_OWNER, previousId: prevGlobal.id, appliedId: globalStrategy.id });
      }

      let targetUsers: string[] = [];
      if (targetScope === 'selected_users') {
        if (selectedIds.length === 0) throw new HttpStatusError(400, '定向用户范围必须至少选择 1 位用户');
        targetUsers = selectedIds;
      } else if (targetScope === 'all_users') {
        const uRows = sqlite.prepare("SELECT id FROM users WHERE status = 'active'").all() as Array<{ id: string }>;
        targetUsers = uRows.map((u) => u.id);
      }

      for (const uid of targetUsers) {
        const prevActive = getActiveStrategy(uid);
        const created = createStrategyVersion({
          ownerId: uid,
          name: `定向决策 #${run.id} · ${summary.slice(0, 28)}`,
          config: validated.config,
          changeSummary: summary,
          rationale: run.rationale,
          evidenceChartIds: run.evidenceChartIds,
          createdBy: 'admin-optimizer',
          parentVersionId: prevActive.id,
          activate: true
        });
        recordDeployment(uid, created.id);
        const dep = getStrategyDeployment(uid);
        if (dep) deployments.push(dep);
        rollbackTargets.push({ ownerId: uid, previousId: prevActive.id, appliedId: created.id });
        affectedUserIds.push(uid);
      }

      const appliedResult = {
        targetScope,
        affectedUserCount: affectedUserIds.length,
        affectedUserIds,
        globalStrategy,
        deployments
      };
      const updatedRun = updateOptimizationRun(run.id, {
        status: 'applied',
        appliedStrategyId: globalStrategy?.id ?? rollbackTargets[0]?.appliedId ?? null,
        resolvedAt: nextTimestamp(),
        metrics: {
          ...run.metrics,
          appliedResult: {
            targetScope,
            affectedUserCount: affectedUserIds.length,
            affectedUserIds,
            rollbackTargets
          }
        }
      });

      return { run: updatedRun, appliedResult };
    });

  const rejectAdminProposal: StrategyRepo['rejectAdminProposal'] = (runId) => {
    const run = getOptimizationRun(runId);
    if (!run || run.scopeType !== 'admin_cohort') throw new HttpStatusError(404, `未找到管理员优化提案 ID: ${runId}`);
    if (run.status !== 'proposed') throw new HttpStatusError(400, `当前提案状态为 ${run.status}，无法驳回`);
    return { run: updateOptimizationRun(runId, { status: 'rejected', resolvedAt: nextTimestamp() }) };
  };

  const rollbackAdminProposal: StrategyRepo['rollbackAdminProposal'] = (runId) =>
    runInTransaction(() => {
      const run = getOptimizationRun(runId);
      if (!run || run.scopeType !== 'admin_cohort') throw new HttpStatusError(404, `未找到管理员优化提案 ID: ${runId}`);
      if (run.status !== 'rolled_back' && run.status !== 'applied') {
        throw new HttpStatusError(400, '仅已下发生效的提案支持撤回');
      }

      const changed = run.status !== 'rolled_back';
      const receipt = (run.metrics?.appliedResult ?? {}) as {
        rollbackTargets?: Array<{ ownerId: string; previousId: number; appliedId: number }>;
      };
      const restoredVersions: Array<{ ownerId: string; version: number }> = [];
      for (const target of receipt.rollbackTargets || []) {
        if (changed) {
          const curActive = getActiveStrategy(target.ownerId);
          if (curActive.id === target.appliedId && getStrategyById(target.previousId, target.ownerId)) {
            const activated = activateStrategyVersion(target.previousId, target.ownerId);
            if (target.ownerId !== GLOBAL_STRATEGY_OWNER) {
              recordDeployment(target.ownerId, target.previousId);
            }
            restoredVersions.push({ ownerId: target.ownerId, version: activated.version });
            continue;
          }
        }
        restoredVersions.push({ ownerId: target.ownerId, version: getActiveStrategy(target.ownerId).version });
      }
      const updated = changed
        ? updateOptimizationRun(runId, { status: 'rolled_back', resolvedAt: nextTimestamp() })
        : run;
      const distinctVersions = [...new Set(restoredVersions.map((item) => item.version))];
      const globalTarget = restoredVersions.find((item) => item.ownerId === GLOBAL_STRATEGY_OWNER);
      const restoredVersion = distinctVersions.length === 1
        ? distinctVersions[0]!
        : (globalTarget?.version ?? restoredVersions[0]?.version ?? getGlobalDefaultStrategy().version);
      return {
        run: updated,
        changed,
        globalStrategy: getGlobalDefaultStrategy(),
        restoredVersion,
        restoredVersions
      };
    });

  ensureGlobalDefaultStrategy();

  return {
    ensureGlobalDefaultStrategy,
    getGlobalDefaultStrategy,
    ensureOwnerBaselineStrategy,
    getActiveStrategy,
    getStrategyById,
    listStrategies,
    createStrategyVersion,
    activateStrategyVersion,
    getStrategyDeployment,
    createOptimizationRun,
    getOptimizationRun,
    updateOptimizationRun,
    queryOptimizationRuns: (ownerId, filters) => queryRunsInternal("o.owner_id = ? AND o.scope_type = 'self'", [ownerId], filters),
    queryAdminOptimizationRuns: (filters) => queryRunsInternal("o.scope_type = 'admin_cohort'", [], filters),
    applyPersonalProposal,
    rejectPersonalProposal,
    rollbackPersonalProposal,
    getCohortAnalytics,
    applyAdminProposal,
    rejectAdminProposal,
    rollbackAdminProposal
  };
}
