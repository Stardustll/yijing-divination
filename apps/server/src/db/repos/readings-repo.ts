/**
 * Readings ledger, verifications, soft-delete tombstones, AI interpretation thread, and analytics repository.
 */
import { randomBytes } from 'node:crypto';
import type { ChartResult } from '@yijing/core';
import type {
  AiInterpretationRecord,
  AiUsageTokens,
  ListReadingsQuery,
  ListReadingsResponse,
  ReadingDetail,
  ReadingRecord,
  UpdateReadingMetaRequest,
  UpsertVerificationRequest,
  VerificationRecord
} from '@yijing/contracts';
import { HttpStatusError } from '../../security/ssrf.js';
import { DEFAULT_OWNER, type DatabaseClient } from '../client.js';
import {
  aggregateVerificationRows,
  enrichVerifiedCasesWithSnapshots,
  escapeSqlLike,
  formatInterpretationRow,
  formatVerificationRow,
  type AggregatedVerifiedCase
} from './formatters.js';
import type { StrategyRepo } from './strategy-repo.js';

export interface ReadingsRepo {
  saveReading(ownerId: string, chart: ChartResult, strategyVersionId?: number | null): ReadingRecord;
  listReadings(ownerId: string, query?: Partial<ListReadingsQuery>): ListReadingsResponse;
  getReading(ownerId: string, chartId: string): ReadingDetail | null;
  updateReadingMeta(ownerId: string, chartId: string, patch: UpdateReadingMetaRequest): ReadingRecord | null;
  deleteReading(ownerId: string, chartId: string, options?: { soft?: boolean }): { deleted: boolean; chartId: string };
  upsertVerification(ownerId: string, chartId: string, input: UpsertVerificationRequest): VerificationRecord;
  listInterpretations(ownerId: string, chartId: string): AiInterpretationRecord[];
  saveInterpretation(
    ownerId: string,
    input: {
      chartId: string;
      role: 'user' | 'assistant' | 'system';
      content: string;
      providerName?: string;
      model?: string;
      strategyVersionId?: number | null;
      promptSnapshot?: string | null;
      usage?: AiUsageTokens | null;
      clientUid?: string | null;
    }
  ): AiInterpretationRecord;
  getVerificationAnalytics(ownerId: string): ReturnType<typeof aggregateVerificationRows>;
  listRecentVerifiedCases(ownerId: string, limit?: number): AggregatedVerifiedCase[];
}

const SORT_SQL: Record<string, string> = {
  created_desc: 'r.created_at DESC',
  created_asc: 'r.created_at ASC',
  updated_desc: 'COALESCE(r.updated_at, r.created_at) DESC',
  verified_desc: "COALESCE(v.updated_at, '') DESC, r.created_at DESC"
};

/**
 * Create the readings, verifications, and AI interpretations repository.
 *
 * @param client Shared SQLite + Drizzle client.
 * @param strategyRepo Strategy repository for resolving strategy references.
 * @returns ReadingsRepo instance.
 */
export function createReadingsRepo(client: DatabaseClient, strategyRepo: StrategyRepo): ReadingsRepo {
  const { sqlite, runInTransaction, nextTimestamp, nextSyncSeq } = client;

  const saveReading: ReadingsRepo['saveReading'] = (ownerId, chart, strategyVersionId) =>
    runInTransaction(() => {
      const owner = ownerId || DEFAULT_OWNER;
      if (!chart.chartId) throw new HttpStatusError(400, '排盘数据缺少 chartId');
      const now = nextTimestamp();
      const createdAt = chart.createdAt || now;
      const mode = chart.mode || 'liuyao';
      const method = chart.method || chart.casting?.method || 'coins';
      const question = String(chart.question || '').trim();
      const categoryId = (chart.category?.id || 'general') as ReadingRecord['categoryId'];
      const categoryName = chart.category?.name || '综合占问';
      const benName = chart.hexagrams?.ben?.fullName || chart.hexagrams?.ben?.name || '';
      const bianName = chart.hexagrams?.bian?.fullName || chart.hexagrams?.bian?.name || '';
      const modeData = chart[mode];
      const ruleSummary = modeData?.diagnosis?.summary || '';
      const sid = strategyVersionId ?? chart.strategy?.id ?? strategyRepo.getActiveStrategy(owner).id;
      const syncSeq = nextSyncSeq(owner);

      sqlite.prepare(`
        INSERT INTO readings (
          chart_id, owner_id, created_at, updated_at, deleted_at, sync_seq, mode, method, question,
          category_id, category_name, ben_name, bian_name, chart_json, rule_summary, strategy_version_id
        ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(owner_id, chart_id) DO UPDATE SET
          updated_at = excluded.updated_at,
          deleted_at = NULL,
          sync_seq = excluded.sync_seq,
          mode = excluded.mode,
          method = excluded.method,
          question = excluded.question,
          category_id = excluded.category_id,
          category_name = excluded.category_name,
          ben_name = excluded.ben_name,
          bian_name = excluded.bian_name,
          chart_json = excluded.chart_json,
          rule_summary = excluded.rule_summary,
          strategy_version_id = COALESCE(excluded.strategy_version_id, readings.strategy_version_id),
          content_hash = NULL
      `).run(
        chart.chartId,
        owner,
        createdAt,
        now,
        syncSeq,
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
      sqlite.prepare('DELETE FROM cleared_readings WHERE owner_id = ? AND chart_id = ?').run(owner, chart.chartId);

      return {
        chartId: chart.chartId,
        ownerId: owner,
        createdAt,
        updatedAt: now,
        deletedAt: null,
        syncSeq,
        mode,
        method,
        question,
        categoryId,
        categoryName,
        benName,
        bianName,
        ruleSummary,
        strategyVersionId: sid,
        starred: false,
        tags: [],
        remindAt: null,
        interpretationCount: 0,
        hasAiInterpretation: false,
        followUpCount: 0,
        verification: null
      };
    });

  const listInterpretations: ReadingsRepo['listInterpretations'] = (ownerId, chartId) => {
    const owner = ownerId || DEFAULT_OWNER;
    const rows = sqlite.prepare(`
      SELECT ai.*, sp.version AS strategy_version
      FROM ai_interpretations ai
      JOIN readings r ON r.chart_id = ai.chart_id AND r.owner_id = ai.owner_id
      LEFT JOIN strategy_profiles sp ON sp.id = ai.strategy_version_id
      WHERE ai.chart_id = ? AND ai.owner_id = ? AND r.deleted_at IS NULL
      ORDER BY ai.id ASC
    `).all(chartId, owner) as Array<Record<string, unknown>>;
    return rows.map((r) => formatInterpretationRow(r)!);
  };

  const saveInterpretation: ReadingsRepo['saveInterpretation'] = (ownerId, input) => {
    const owner = ownerId || DEFAULT_OWNER;
    const now = nextTimestamp();
    const uid = input.clientUid || `interp_${randomBytes(10).toString('hex')}`;
    const syncSeq = nextSyncSeq(owner);
    const res = sqlite.prepare(`
      INSERT INTO ai_interpretations (
        owner_id, client_uid, chart_id, role, content, provider_name, model,
        strategy_version_id, prompt_snapshot, usage_json, created_at, sync_seq
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      owner,
      uid,
      input.chartId,
      input.role,
      input.content,
      input.providerName || '',
      input.model || '',
      input.strategyVersionId ?? null,
      input.promptSnapshot ?? null,
      input.usage ? JSON.stringify(input.usage) : null,
      now,
      syncSeq
    );
    const row = sqlite.prepare(`
      SELECT ai.*, sp.version AS strategy_version
      FROM ai_interpretations ai
      LEFT JOIN strategy_profiles sp ON sp.id = ai.strategy_version_id
      WHERE ai.id = ?
    `).get(Number(res.lastInsertRowid)) as Record<string, unknown>;
    return formatInterpretationRow(row)!;
  };

  const upsertVerification: ReadingsRepo['upsertVerification'] = (ownerId, chartId, input) => {
    const owner = ownerId || DEFAULT_OWNER;
    const exists = sqlite.prepare('SELECT chart_id FROM readings WHERE chart_id = ? AND owner_id = ? AND deleted_at IS NULL').get(chartId, owner);
    if (!exists) throw new HttpStatusError(404, `未找到对应卦盘记录: ${chartId}`);
    const now = nextTimestamp();
    const syncSeq = nextSyncSeq(owner);
    const tags = [...new Set((input.feedbackTags || []).map((t) => t.trim()).filter(Boolean))];
    const score = input.accuracyScore === null || input.accuracyScore === undefined
      ? null
      : Math.min(5, Math.max(1, Math.round(input.accuracyScore)));

    sqlite.prepare(`
      INSERT INTO verifications (
        chart_id, owner_id, outcome, accuracy_score, timing_match,
        actual_event, feedback_tags_json, user_notes, created_at, updated_at, deleted_at, sync_seq
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
      ON CONFLICT(owner_id, chart_id) DO UPDATE SET
        outcome = excluded.outcome,
        accuracy_score = excluded.accuracy_score,
        timing_match = excluded.timing_match,
        actual_event = excluded.actual_event,
        feedback_tags_json = excluded.feedback_tags_json,
        user_notes = excluded.user_notes,
        updated_at = excluded.updated_at,
        deleted_at = NULL,
        sync_seq = excluded.sync_seq
    `).run(
      chartId,
      owner,
      input.outcome || 'pending',
      score,
      input.timingMatch || 'na',
      String(input.actualEvent || '').trim(),
      JSON.stringify(tags),
      String(input.userNotes || '').trim(),
      now,
      now,
      syncSeq
    );
    const row = sqlite.prepare('SELECT * FROM verifications WHERE chart_id = ? AND owner_id = ?').get(chartId, owner) as Record<string, unknown>;
    return formatVerificationRow(row)!;
  };

  const listReadings: ReadingsRepo['listReadings'] = (ownerId, query = {}) => {
    const owner = ownerId || DEFAULT_OWNER;
    const where = ['r.owner_id = ?', 'r.deleted_at IS NULL'];
    const params: Array<string | number> = [owner];

    if (query.mode) {
      where.push('r.mode = ?');
      params.push(query.mode);
    }
    if (query.category) {
      where.push('r.category_id = ?');
      params.push(query.category);
    }
    if (query.outcome) {
      if (query.outcome === 'pending') where.push("(v.outcome IS NULL OR v.outcome = 'pending')");
      else {
        where.push('v.outcome = ?');
        params.push(query.outcome);
      }
    }
    if (query.starred !== undefined) {
      where.push('r.starred = ?');
      params.push(query.starred ? 1 : 0);
    }
    if (query.tag?.trim()) {
      where.push('EXISTS (SELECT 1 FROM json_each(r.tags_json) WHERE value = ?)');
      params.push(query.tag.trim());
    }
    if (query.from) {
      where.push('substr(r.created_at, 1, 10) >= ?');
      params.push(query.from);
    }
    if (query.to) {
      where.push('substr(r.created_at, 1, 10) <= ?');
      params.push(query.to);
    }
    if (query.dueRemindOnly) {
      const now = new Date();
      const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      where.push("r.remind_at IS NOT NULL AND r.remind_at <= ? AND (v.outcome IS NULL OR v.outcome = 'pending')");
      params.push(today);
    }
    if (query.followUp === 'with_ai') {
      where.push("EXISTS (SELECT 1 FROM ai_interpretations ai WHERE ai.chart_id = r.chart_id AND ai.owner_id = r.owner_id AND ai.role = 'assistant')");
    } else if (query.followUp === 'without_ai') {
      where.push("NOT EXISTS (SELECT 1 FROM ai_interpretations ai WHERE ai.chart_id = r.chart_id AND ai.owner_id = r.owner_id AND ai.role = 'assistant')");
    } else if (query.followUp === 'with_followup') {
      where.push("EXISTS (SELECT 1 FROM ai_interpretations ai WHERE ai.chart_id = r.chart_id AND ai.owner_id = r.owner_id AND ai.role = 'user')");
    } else if (query.followUp === 'needs_verification') {
      where.push("(v.outcome IS NULL OR v.outcome = 'pending')");
    }

    if (query.search?.trim()) {
      const kw = `%${escapeSqlLike(query.search.trim())}%`;
      where.push(`(
        r.chart_id LIKE ? ESCAPE '\\' OR r.question LIKE ? ESCAPE '\\' OR r.ben_name LIKE ? ESCAPE '\\'
        OR r.bian_name LIKE ? ESCAPE '\\' OR r.category_name LIKE ? ESCAPE '\\' OR r.rule_summary LIKE ? ESCAPE '\\'
        OR COALESCE(v.actual_event, '') LIKE ? ESCAPE '\\' OR COALESCE(v.user_notes, '') LIKE ? ESCAPE '\\'
      )`);
      params.push(kw, kw, kw, kw, kw, kw, kw, kw);
    }

    const whereSql = `WHERE ${where.join(' AND ')}`;
    const total = Number((sqlite.prepare(`
      SELECT COUNT(*) AS cnt
      FROM readings r
      LEFT JOIN verifications v ON v.chart_id = r.chart_id AND v.owner_id = r.owner_id AND v.deleted_at IS NULL
      ${whereSql}
    `).get(...params) as { cnt: number }).cnt);

    const limit = Math.min(200, Math.max(1, Number(query.limit) || 50));
    const offset = Math.max(0, Number(query.offset) || 0);
    const orderSql = SORT_SQL[query.sort || 'created_desc'] || SORT_SQL.created_desc;

    const rows = sqlite.prepare(`
      SELECT
        r.chart_id, r.owner_id, r.created_at, r.updated_at, r.sync_seq, r.mode, r.method, r.question,
        r.category_id, r.category_name, r.ben_name, r.bian_name, r.rule_summary, r.strategy_version_id,
        r.starred, r.tags_json, r.remind_at,
        sp.version AS strategy_version, sp.name AS strategy_name,
        v.outcome AS v_outcome, v.accuracy_score AS v_score, v.timing_match AS v_timing,
        v.actual_event AS v_actual_event, v.feedback_tags_json AS v_tags,
        v.user_notes AS v_notes, v.created_at AS v_created_at, v.updated_at AS v_updated_at,
        (SELECT COUNT(*) FROM ai_interpretations ai WHERE ai.chart_id = r.chart_id AND ai.owner_id = r.owner_id AND ai.role = 'assistant') AS ai_count,
        (SELECT COUNT(*) FROM ai_interpretations ai WHERE ai.chart_id = r.chart_id AND ai.owner_id = r.owner_id AND ai.role = 'user') AS followup_count
      FROM readings r
      LEFT JOIN verifications v ON v.chart_id = r.chart_id AND v.owner_id = r.owner_id AND v.deleted_at IS NULL
      LEFT JOIN strategy_profiles sp ON sp.id = r.strategy_version_id
      ${whereSql}
      ORDER BY ${orderSql}
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset) as Array<Record<string, unknown>>;

    const items: ReadingRecord[] = rows.map((row) => ({
      chartId: String(row.chart_id),
      ownerId: String(row.owner_id),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at || row.created_at),
      deletedAt: null,
      syncSeq: Number(row.sync_seq || 0),
      mode: String(row.mode) as ReadingRecord['mode'],
      method: String(row.method) as ReadingRecord['method'],
      question: String(row.question || ''),
      categoryId: String(row.category_id) as ReadingRecord['categoryId'],
      categoryName: String(row.category_name),
      benName: String(row.ben_name || ''),
      bianName: String(row.bian_name || ''),
      ruleSummary: String(row.rule_summary || ''),
      strategyVersionId: row.strategy_version_id === null ? null : Number(row.strategy_version_id),
      strategyVersion: row.strategy_version === null ? null : Number(row.strategy_version),
      strategyName: row.strategy_name ? String(row.strategy_name) : null,
      starred: Boolean(row.starred),
      tags: row.tags_json ? (JSON.parse(String(row.tags_json)) as string[]) : [],
      remindAt: row.remind_at ? String(row.remind_at) : null,
      interpretationCount: Number(row.ai_count || 0),
      hasAiInterpretation: Number(row.ai_count || 0) > 0,
      followUpCount: Number(row.followup_count || 0),
      verification: row.v_outcome
        ? {
            chartId: String(row.chart_id),
            outcome: String(row.v_outcome) as VerificationRecord['outcome'],
            accuracyScore: row.v_score === null ? null : Number(row.v_score),
            timingMatch: String(row.v_timing || 'na') as VerificationRecord['timingMatch'],
            actualEvent: String(row.v_actual_event || ''),
            feedbackTags: JSON.parse(String(row.v_tags || '[]')),
            userNotes: String(row.v_notes || ''),
            createdAt: String(row.v_created_at),
            updatedAt: String(row.v_updated_at)
          }
        : null
    }));

    return { items, total, limit, offset };
  };

  const getReading: ReadingsRepo['getReading'] = (ownerId, chartId) => {
    const owner = ownerId || DEFAULT_OWNER;
    const row = sqlite.prepare('SELECT * FROM readings WHERE chart_id = ? AND owner_id = ? AND deleted_at IS NULL').get(chartId, owner) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    const verRow = sqlite.prepare('SELECT * FROM verifications WHERE chart_id = ? AND owner_id = ? AND deleted_at IS NULL').get(chartId, owner) as
      | Record<string, unknown>
      | undefined;
    const strat = row.strategy_version_id ? strategyRepo.getStrategyById(Number(row.strategy_version_id), owner) : null;
    const interpretations = listInterpretations(owner, chartId);
    const reading: ReadingRecord = {
      chartId: String(row.chart_id),
      ownerId: owner,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at || row.created_at),
      deletedAt: null,
      syncSeq: Number(row.sync_seq || 0),
      mode: String(row.mode) as ReadingRecord['mode'],
      method: String(row.method) as ReadingRecord['method'],
      question: String(row.question || ''),
      categoryId: String(row.category_id) as ReadingRecord['categoryId'],
      categoryName: String(row.category_name),
      benName: String(row.ben_name || ''),
      bianName: String(row.bian_name || ''),
      ruleSummary: String(row.rule_summary || ''),
      strategyVersionId: row.strategy_version_id === null ? null : Number(row.strategy_version_id),
      strategyVersion: strat?.version ?? null,
      strategyName: strat?.name ?? null,
      starred: Boolean(row.starred),
      tags: row.tags_json ? (JSON.parse(String(row.tags_json)) as string[]) : [],
      remindAt: row.remind_at ? String(row.remind_at) : null,
      interpretationCount: interpretations.filter((i) => i.role === 'assistant').length,
      hasAiInterpretation: interpretations.some((i) => i.role === 'assistant'),
      followUpCount: interpretations.filter((i) => i.role === 'user').length
    };
    return {
      reading,
      chart: JSON.parse(String(row.chart_json)),
      verification: formatVerificationRow(verRow),
      interpretations,
      strategyVersion: strat ? (strat as unknown as Record<string, unknown>) : null
    };
  };

  const updateReadingMeta: ReadingsRepo['updateReadingMeta'] = (ownerId, chartId, patch) =>
    runInTransaction(() => {
      const owner = ownerId || DEFAULT_OWNER;
      const existing = sqlite.prepare(
        'SELECT starred, tags_json, remind_at FROM readings WHERE chart_id = ? AND owner_id = ? AND deleted_at IS NULL'
      ).get(chartId, owner) as { starred: number; tags_json: string; remind_at: string | null } | undefined;
      if (!existing) return null;
      const nextStarred = patch.starred !== undefined ? (patch.starred ? 1 : 0) : Number(existing.starred || 0);
      const nextTagsJson = patch.tags !== undefined
        ? JSON.stringify([...new Set(patch.tags.map((t) => t.trim()).filter(Boolean))])
        : String(existing.tags_json || '[]');
      const nextRemindAt = patch.remindAt !== undefined ? patch.remindAt : existing.remind_at;
      const now = nextTimestamp();
      const syncSeq = nextSyncSeq(owner);
      sqlite.prepare(`
        UPDATE readings
        SET starred = ?, tags_json = ?, remind_at = ?, updated_at = ?, sync_seq = ?, content_hash = NULL
        WHERE chart_id = ? AND owner_id = ? AND deleted_at IS NULL
      `).run(nextStarred, nextTagsJson, nextRemindAt ?? null, now, syncSeq, chartId, owner);
      return getReading(owner, chartId)?.reading ?? null;
    });

  const deleteReading: ReadingsRepo['deleteReading'] = (ownerId, chartId, options = { soft: true }) => {
    const owner = ownerId || DEFAULT_OWNER;
    if (options.soft === false) {
      const res = sqlite.prepare('DELETE FROM readings WHERE chart_id = ? AND owner_id = ?').run(chartId, owner);
      return { deleted: Number(res.changes) > 0, chartId };
    }
    return runInTransaction(() => {
      const now = nextTimestamp();
      const res = sqlite.prepare(`
        UPDATE readings SET deleted_at = ?, updated_at = ?, sync_seq = ?
        WHERE chart_id = ? AND owner_id = ? AND deleted_at IS NULL
      `).run(now, now, nextSyncSeq(owner), chartId, owner);
      if (Number(res.changes) > 0) {
        sqlite.prepare(`
          UPDATE verifications SET deleted_at = ?, updated_at = ?, sync_seq = ?
          WHERE chart_id = ? AND owner_id = ?
        `).run(now, now, nextSyncSeq(owner), chartId, owner);
        sqlite.prepare('DELETE FROM ai_interpretations WHERE chart_id = ? AND owner_id = ?').run(chartId, owner);
      }
      return { deleted: Number(res.changes) > 0, chartId };
    });
  };

  const getVerificationAnalytics: ReadingsRepo['getVerificationAnalytics'] = (ownerId) => {
    const owner = ownerId || DEFAULT_OWNER;
    const rows = sqlite.prepare(`
      SELECT
        r.chart_id, r.owner_id, r.created_at, r.updated_at, r.mode, r.method, r.question,
        r.category_id, r.category_name, r.ben_name, r.bian_name, r.rule_summary, r.strategy_version_id,
        sp.version AS strategy_version, sp.name AS strategy_name,
        v.outcome, v.accuracy_score, v.timing_match, v.actual_event, v.feedback_tags_json, v.user_notes
      FROM readings r
      LEFT JOIN verifications v ON v.chart_id = r.chart_id AND v.owner_id = r.owner_id AND v.deleted_at IS NULL
      LEFT JOIN strategy_profiles sp ON sp.id = r.strategy_version_id
      WHERE r.owner_id = ? AND r.deleted_at IS NULL
      ORDER BY r.created_at DESC
    `).all(owner) as Array<Record<string, unknown>>;
    const analytics = aggregateVerificationRows(rows, { includeOwner: false, caseLimit: 30 });
    enrichVerifiedCasesWithSnapshots(sqlite, analytics.recentVerifiedCases, owner);
    return analytics;
  };

  const listRecentVerifiedCases: ReadingsRepo['listRecentVerifiedCases'] = (ownerId, limit = 30) => {
    const owner = ownerId || DEFAULT_OWNER;
    const safeLimit = Math.min(200, Math.max(1, Number(limit) || 30));
    const rows = sqlite.prepare(`
      SELECT
        r.chart_id, r.owner_id, r.created_at, r.updated_at, r.mode, r.method, r.question,
        r.category_id, r.category_name, r.ben_name, r.bian_name, r.rule_summary, r.strategy_version_id,
        sp.version AS strategy_version, sp.name AS strategy_name,
        v.outcome, v.accuracy_score, v.timing_match, v.actual_event, v.feedback_tags_json, v.user_notes
      FROM readings r
      LEFT JOIN verifications v ON v.chart_id = r.chart_id AND v.owner_id = r.owner_id AND v.deleted_at IS NULL
      LEFT JOIN strategy_profiles sp ON sp.id = r.strategy_version_id
      WHERE r.owner_id = ? AND r.deleted_at IS NULL
        AND COALESCE(v.outcome, '') <> ''
        AND (
          v.outcome IN ('accurate','partial','inaccurate')
          OR COALESCE(v.user_notes, '') <> ''
          OR COALESCE(v.actual_event, '') <> ''
          OR (v.feedback_tags_json IS NOT NULL AND TRIM(v.feedback_tags_json) NOT IN ('', '[]'))
        )
      ORDER BY r.created_at DESC
      LIMIT ?
    `).all(owner, safeLimit) as Array<Record<string, unknown>>;
    const analytics = aggregateVerificationRows(rows, { includeOwner: false, caseLimit: safeLimit });
    enrichVerifiedCasesWithSnapshots(sqlite, analytics.recentVerifiedCases, owner);
    return analytics.recentVerifiedCases;
  };

  return {
    saveReading,
    listReadings,
    getReading,
    updateReadingMeta,
    deleteReading,
    upsertVerification,
    listInterpretations,
    saveInterpretation,
    getVerificationAnalytics,
    listRecentVerifiedCases
  };
}
