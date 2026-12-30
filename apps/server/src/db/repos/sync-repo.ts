/**
 * Sync Protocol v3 repository:
 * - Monotonic integer `syncSeq` cursors (zero clock-skew loss)
 * - Preflight entity key + updatedAt + contentHash diff & conflict detection
 * - Bidirectional push-pull with LWW, soft-delete tombstones, `clientUid` idempotency,
 *   explicit conflict decisions (`local` | `cloud` | `both`), encrypted API key sync,
 *   and server-pushed `strategyDeployment` receipts.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { PROVIDER_PRESETS } from '@yijing/ai';
import {
  compareIsoTimestamps,
  computePreflightDiff,
  computeRecordContentHashSync,
  resolveLwwDecision
} from '@yijing/sync';
import {
  SYNC_PREFLIGHT_KEY_LIMIT,
  SYNC_PROTOCOL_VERSION,
  SyncReadingPayloadSchema,
  type SyncAiConfigPayload,
  type SyncChangeSet,
  type SyncConflictDecision,
  type SyncDuplicatedKey,
  type SyncEntityKeyRef,
  type SyncEntityKeySummary,
  type SyncEntityType,
  type SyncInterpretationPayload,
  type SyncPreflightResponse,
  type SyncPushPullRequest,
  type SyncPushPullResponse,
  type SyncReadingPayload,
  type SyncStrategyPayload,
  type SyncTombstone,
  type SyncVerificationPayload
} from '@yijing/contracts';
import type { DatabaseClient } from '../client.js';
import { formatAiConfigRow, formatStrategyRow, formatVerificationRow, isLegacyLocalRuleRow } from './formatters.js';
import type { StrategyRepo } from './strategy-repo.js';

export interface SyncRepo {
  getPreflight(ownerId: string, options?: { cursor?: number; localKeys?: SyncEntityKeySummary[] }): SyncPreflightResponse;
  pushPull(ownerId: string, req: SyncPushPullRequest): SyncPushPullResponse;
}

/**
 * 计算服务端记录的统一内容哈希，与客户端 `computeRecordContentHashSync` 共用字段口径，
 * 用于 preflight 差异比对与 LWW 冲突仲裁。
 *
 * @param entity 同步实体类型
 * @param record 服务端行记录
 * @returns 十六进制 SHA-256 内容哈希
 */
function computeSyncRecordHash(entity: SyncEntityType, record: Record<string, unknown>): string {
  return computeRecordContentHashSync(entity, record);
}

/**
 * Translate a client-reported conflict decision into the shared LWW resolver vocabulary,
 * where `local` refers to the caller's local record and `cloud` refers to the incoming record.
 *
 * @param decision Client decision for the entity key.
 * @returns Decision as understood by resolveLwwDecision on either side.
 */
function translateLwwDecision(decision: SyncConflictDecision | undefined): SyncConflictDecision | undefined {
  if (decision === 'local') return 'cloud';
  if (decision === 'cloud') return 'local';
  return decision;
}

/**
 * Resolve the authoritative updatedAt when the client explicitly chooses `local`:
 * preserve the client clock when it is already ahead, otherwise advance the existing authoritative
 * timestamp by exactly 1ms (never using server wall clock) so other devices converge via LWW.
 *
 * @param incomingUpdatedAt Client-supplied updatedAt.
 * @param existingUpdatedAt Current server stored updatedAt.
 * @returns Effective updatedAt to persist.
 */
function resolveLocalDecisionTimestamp(incomingUpdatedAt: string, existingUpdatedAt: string): string {
  if (compareIsoTimestamps(incomingUpdatedAt, existingUpdatedAt) > 0) return incomingUpdatedAt;
  const ms = Date.parse(existingUpdatedAt);
  if (!Number.isFinite(ms)) return incomingUpdatedAt;
  return new Date(ms + 1).toISOString();
}

function buildReadingPayload(r: Record<string, unknown>): SyncReadingPayload {
  return {
    chartId: String(r.chart_id),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at || r.created_at),
    deletedAt: r.deleted_at ? String(r.deleted_at) : null,
    syncSeq: Number(r.sync_seq || 0),
    mode: String(r.mode) as SyncReadingPayload['mode'],
    method: String(r.method) as SyncReadingPayload['method'],
    question: String(r.question || ''),
    categoryId: String(r.category_id) as SyncReadingPayload['categoryId'],
    categoryName: String(r.category_name),
    benName: String(r.ben_name || ''),
    bianName: String(r.bian_name || ''),
    ruleSummary: String(r.rule_summary || ''),
    ...(r.strategy_version !== null && r.strategy_version !== undefined
      ? { strategyVersion: Number(r.strategy_version) }
      : {}),
    starred: Boolean(r.starred),
    tags: r.tags_json ? (JSON.parse(String(r.tags_json)) as string[]) : [],
    remindAt: r.remind_at ? String(r.remind_at) : null,
    chart: JSON.parse(String(r.chart_json))
  };
}

function buildInterpretationPayload(row: Record<string, unknown>): SyncInterpretationPayload {
  return {
    clientUid: String(row.client_uid || `${row.chart_id}:${row.role}:${row.created_at}`),
    chartId: String(row.chart_id),
    role: String(row.role) as SyncInterpretationPayload['role'],
    content: String(row.content),
    providerName: String(row.provider_name || ''),
    model: String(row.model || ''),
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
 * Execute a keyed `IN (...)` query in chunks so large sync batches avoid N+1 queries
 * while staying well below SQLite's variable limit.
 *
 * @param sqlite Open SQLite connection.
 * @param buildSql Builds SQL given the `?` placeholder list for the IN clause.
 * @param prefixParams Params placed before the IN clause.
 * @param keys Key values to match.
 * @returns Concatenated rows across chunks.
 */
function selectRowsByKeys<T extends Record<string, unknown>>(
  sqlite: DatabaseSync,
  buildSql: (placeholders: string) => string,
  prefixParams: Array<string | number>,
  keys: string[],
  chunkSize = 400
): T[] {
  const uniqueKeys = [...new Set(keys.filter(Boolean))];
  const out: T[] = [];
  for (let i = 0; i < uniqueKeys.length; i += chunkSize) {
    const chunk = uniqueKeys.slice(i, i + chunkSize);
    const placeholders = chunk.map(() => '?').join(',');
    out.push(...(sqlite.prepare(buildSql(placeholders)).all(...prefixParams, ...chunk) as T[]));
  }
  return out;
}

function truncatePreviewValue(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 240);
}

/**
 * Build a safe, non-secret human-readable preview map for a single conflicting cloud entity.
 * Strictly excludes `api_key`/`apiKey` and caps values to 240 chars.
 *
 * @param sqlite Open SQLite connection.
 * @param ownerId Conflict owner id.
 * @param entity Sync entity type.
 * @param key Entity key.
 * @returns Preview map or `undefined` if row does not exist.
 */
function buildCloudConflictPreview(
  sqlite: DatabaseSync,
  ownerId: string,
  entity: SyncEntityType,
  key: string
): Record<string, string> | undefined {
  if (entity === 'readings') {
    const row = sqlite.prepare(`
      SELECT question, ben_name, bian_name, starred, tags_json, remind_at, deleted_at
      FROM readings WHERE owner_id = ? AND chart_id = ?
    `).get(ownerId, key) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    if (row.deleted_at) return { 状态: '已删除' };
    const tags = row.tags_json ? (JSON.parse(String(row.tags_json)) as string[]) : [];
    const ben = String(row.ben_name || '');
    const bian = String(row.bian_name || '');
    return {
      占问: truncatePreviewValue(row.question || '（无占问）'),
      卦象: truncatePreviewValue(bian && bian !== ben ? `${ben} → ${bian}` : ben),
      收藏: row.starred ? '是' : '否',
      标签: truncatePreviewValue(tags.join('、') || '无'),
      应期提醒: truncatePreviewValue(row.remind_at || '无')
    };
  }
  if (entity === 'verifications') {
    const row = sqlite.prepare(`
      SELECT outcome, accuracy_score, timing_match, actual_event, user_notes, deleted_at
      FROM verifications WHERE owner_id = ? AND chart_id = ?
    `).get(ownerId, key) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    if (row.deleted_at) return { 状态: '已删除' };
    return {
      验卦结果: truncatePreviewValue(row.outcome || 'pending'),
      评分: row.accuracy_score === null || row.accuracy_score === undefined ? '未评' : truncatePreviewValue(row.accuracy_score),
      应期符合: truncatePreviewValue(row.timing_match || 'na'),
      实际情况: truncatePreviewValue(row.actual_event || '无'),
      复盘备注: truncatePreviewValue(row.user_notes || '无')
    };
  }
  if (entity === 'strategies') {
    const row = sqlite.prepare(`
      SELECT name, version, is_active FROM strategy_profiles WHERE owner_id = ? AND version = ?
    `).get(ownerId, Number(key)) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      策略名: truncatePreviewValue(row.name),
      版本: `v${Number(row.version)}`,
      启用状态: row.is_active ? '启用中' : '未启用'
    };
  }
  if (entity === 'aiConfigs') {
    const row = sqlite.prepare(`
      SELECT name, provider, model, is_active, deleted_at FROM ai_configs WHERE owner_id = ? AND name = ?
    `).get(ownerId, key) as Record<string, unknown> | undefined;
    if (!row || isLegacyLocalRuleRow(row)) return undefined;
    if (row.deleted_at) return { 状态: '已删除' };
    return {
      通道名: truncatePreviewValue(row.name),
      服务商: truncatePreviewValue(row.provider),
      模型: truncatePreviewValue(row.model),
      启用状态: row.is_active ? '启用中' : '未启用'
    };
  }
  if (entity === 'interpretations') {
    const row = sqlite.prepare(`
      SELECT role, model, content FROM ai_interpretations WHERE owner_id = ? AND client_uid = ?
    `).get(ownerId, key) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      角色: truncatePreviewValue(row.role),
      模型: truncatePreviewValue(row.model || '未标注'),
      内容摘要: truncatePreviewValue(row.content)
    };
  }
  return undefined;
}

/**
 * Create the Sync Protocol v3 repository.
 *
 * @param client Shared SQLite + Drizzle client.
 * @param strategyRepo Strategy repository for baseline & deployment receipts.
 * @returns SyncRepo instance.
 */
export function createSyncRepo(client: DatabaseClient, strategyRepo: StrategyRepo): SyncRepo {
  const { sqlite, runInTransaction, nextTimestamp, getSyncHead, encrypt, masterKey } = client;

  const buildAiConfigPayload = (row: Record<string, unknown>, includeAiKeys: boolean): SyncAiConfigPayload => {
    const deletedAt = row.deleted_at ? String(row.deleted_at) : null;
    const syncSeq = Number(row.sync_seq || 0);
    const payload: SyncAiConfigPayload = {
      name: String(row.name),
      provider: String(row.provider) as SyncAiConfigPayload['provider'],
      baseUrl: String(row.base_url || ''),
      hasApiKey: Boolean(row.api_key),
      model: String(row.model || ''),
      contextWindow: Number(row.context_window || 1048576),
      reasoningEffort: String(row.reasoning_effort || 'auto') as SyncAiConfigPayload['reasoningEffort'],
      isActive: Boolean(row.is_active),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at || row.created_at),
      deletedAt,
      syncSeq
    };
    if (includeAiKeys && !deletedAt && row.api_key) {
      try {
        const plain = formatAiConfigRow(row, true, masterKey)?.apiKey || '';
        if (plain) payload.apiKey = plain;
      } catch {
        // Omit undecryptable key rather than overwriting with blank.
      }
    }
    return payload;
  };

  const listCloudKeySummaries = (ownerId: string, maxKeys = SYNC_PREFLIGHT_KEY_LIMIT): SyncEntityKeySummary[] => {
    const out: SyncEntityKeySummary[] = [];
    const seenReadingIds = new Set<string>();

    // Capped queries order by each entity's stable unique key/index so truncation beyond
    // SYNC_PREFLIGHT_KEY_LIMIT is deterministic across runs, query plans, and insertion order.
    const remainingReadings = Math.max(0, maxKeys - out.length);
    const readingRows = remainingReadings > 0
      ? sqlite.prepare(`
          SELECT r.chart_id, r.owner_id, r.created_at, r.updated_at, r.deleted_at, r.sync_seq,
            r.mode, r.method, r.question, r.category_id, r.category_name, r.ben_name, r.bian_name,
            r.rule_summary, r.strategy_version_id, r.starred, r.tags_json, r.remind_at,
            sp.version AS strategy_version, r.content_hash
          FROM readings r
          LEFT JOIN strategy_profiles sp ON sp.id = r.strategy_version_id
          WHERE r.owner_id = ?
          ORDER BY r.chart_id ASC
          LIMIT ?
        `).all(ownerId, remainingReadings) as Array<Record<string, unknown>>
      : [];
    const staleRows = readingRows.filter((r) => !r.content_hash);
    const chartJsonById = new Map<string, string>();
    if (staleRows.length > 0) {
      const chartRows = selectRowsByKeys<{ chart_id: string; chart_json: string }>(
        sqlite,
        (placeholders) => `SELECT chart_id, chart_json FROM readings WHERE owner_id = ? AND chart_id IN (${placeholders})`,
        [ownerId],
        staleRows.map((r) => String(r.chart_id))
      );
      for (const row of chartRows) chartJsonById.set(String(row.chart_id), String(row.chart_json));
    }
    const pendingHashUpdates: Array<{ chartId: string; hash: string }> = [];
    for (const r of readingRows) {
      const chartId = String(r.chart_id);
      seenReadingIds.add(chartId);
      let contentHash = r.content_hash ? String(r.content_hash) : '';
      if (!contentHash) {
        const payload = buildReadingPayload({ ...r, chart_json: chartJsonById.get(chartId)! });
        contentHash = computeSyncRecordHash('readings', payload as unknown as Record<string, unknown>);
        pendingHashUpdates.push({ chartId, hash: contentHash });
      }
      out.push({
        entity: 'readings',
        key: chartId,
        syncSeq: Number(r.sync_seq || 0),
        updatedAt: String(r.updated_at || r.created_at),
        contentHash,
        deleted: Boolean(r.deleted_at)
      });
    }
    if (pendingHashUpdates.length > 0) {
      const updateHash = sqlite.prepare('UPDATE readings SET content_hash = ? WHERE owner_id = ? AND chart_id = ?');
      runInTransaction(() => {
        for (const item of pendingHashUpdates) updateHash.run(item.hash, ownerId, item.chartId);
      });
    }

    const remainingCleared = Math.max(0, maxKeys - out.length);
    const clearedRows = remainingCleared > 0
      ? sqlite.prepare('SELECT chart_id, cleared_at, sync_seq FROM cleared_readings WHERE owner_id = ? ORDER BY chart_id ASC LIMIT ?')
          .all(ownerId, remainingCleared) as Array<{ chart_id: string; cleared_at: string; sync_seq: number }>
      : [];
    for (const cr of clearedRows) {
      if (seenReadingIds.has(cr.chart_id)) continue;
      out.push({
        entity: 'readings',
        key: cr.chart_id,
        syncSeq: Number(cr.sync_seq || 0),
        updatedAt: cr.cleared_at,
        contentHash: createHash('sha256').update(`tombstone:readings:${cr.chart_id}:true`, 'utf8').digest('hex'),
        deleted: true
      });
    }

    const remainingVer = Math.max(0, maxKeys - out.length);
    const verRows = remainingVer > 0
      ? sqlite.prepare('SELECT * FROM verifications WHERE owner_id = ? ORDER BY chart_id ASC LIMIT ?').all(ownerId, remainingVer) as Array<Record<string, unknown>>
      : [];
    for (const row of verRows) {
      const f = formatVerificationRow(row)!;
      const payload: SyncVerificationPayload = {
        chartId: f.chartId,
        outcome: f.outcome,
        accuracyScore: f.accuracyScore,
        timingMatch: f.timingMatch,
        actualEvent: f.actualEvent,
        feedbackTags: f.feedbackTags,
        userNotes: f.userNotes,
        createdAt: f.createdAt,
        updatedAt: f.updatedAt,
        deletedAt: f.deletedAt ?? null,
        syncSeq: f.syncSeq
      };
      out.push({
        entity: 'verifications',
        key: payload.chartId,
        syncSeq: payload.syncSeq ?? 0,
        updatedAt: payload.updatedAt,
        contentHash: computeSyncRecordHash('verifications', payload as unknown as Record<string, unknown>),
        deleted: Boolean(payload.deletedAt)
      });
    }

    const remainingInterp = Math.max(0, maxKeys - out.length);
    const interpRows = remainingInterp > 0
      ? sqlite.prepare(`
          SELECT ai.*, sp.version AS strategy_version
          FROM ai_interpretations ai
          JOIN readings r ON r.chart_id = ai.chart_id AND r.owner_id = ai.owner_id
          LEFT JOIN strategy_profiles sp ON sp.id = ai.strategy_version_id
          WHERE ai.owner_id = ? AND r.deleted_at IS NULL
          ORDER BY ai.chart_id ASC, ai.id ASC
          LIMIT ?
        `).all(ownerId, remainingInterp) as Array<Record<string, unknown>>
      : [];
    for (const row of interpRows) {
      const payload = buildInterpretationPayload(row);
      out.push({
        entity: 'interpretations',
        key: payload.clientUid,
        syncSeq: payload.syncSeq ?? 0,
        updatedAt: payload.createdAt,
        contentHash: computeSyncRecordHash('interpretations', payload as unknown as Record<string, unknown>),
        deleted: false
      });
    }

    const remainingStrat = Math.max(0, maxKeys - out.length);
    const stratRows = remainingStrat > 0
      ? sqlite.prepare('SELECT * FROM strategy_profiles WHERE owner_id = ? ORDER BY version ASC LIMIT ?').all(ownerId, remainingStrat) as Array<Record<string, unknown>>
      : [];
    for (const row of stratRows) {
      const f = formatStrategyRow(row)!;
      const payload: SyncStrategyPayload = {
        version: f.version,
        name: f.name,
        isActive: f.isActive,
        config: f.config,
        changeSummary: f.changeSummary,
        rationale: f.rationale,
        evidenceChartIds: f.evidenceChartIds,
        createdBy: f.createdBy,
        createdAt: f.createdAt,
        updatedAt: f.updatedAt,
        syncSeq: f.syncSeq
      };
      out.push({
        entity: 'strategies',
        key: String(payload.version),
        syncSeq: payload.syncSeq ?? 0,
        updatedAt: payload.updatedAt,
        contentHash: computeSyncRecordHash('strategies', payload as unknown as Record<string, unknown>),
        deleted: false
      });
    }

    // Personal AI configs ONLY (never global/managed configs)
    const remainingAi = Math.max(0, maxKeys - out.length);
    const aiRows = remainingAi > 0
      ? sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ? ORDER BY name ASC LIMIT ?').all(ownerId, remainingAi) as Array<Record<string, unknown>>
      : [];
    for (const row of aiRows.filter((r) => !isLegacyLocalRuleRow(r))) {
      const payload = buildAiConfigPayload(row, false);
      out.push({
        entity: 'aiConfigs',
        key: payload.name,
        syncSeq: payload.syncSeq ?? 0,
        updatedAt: payload.updatedAt,
        contentHash: computeSyncRecordHash('aiConfigs', payload as unknown as Record<string, unknown>),
        deleted: Boolean(payload.deletedAt)
      });
    }

    return out;
  };

  const getPreflight: SyncRepo['getPreflight'] = (ownerId, options = {}) => {
    const cursor = Math.max(0, Number(options.cursor || 0));
    const localKeys = options.localKeys || [];
    const cloudKeys = listCloudKeySummaries(ownerId);
    const serverCursor = getSyncHead(ownerId);
    const serverTime = nextTimestamp();
    const diff = computePreflightDiff(localKeys, cloudKeys, { baseCursor: cursor });
    const conflicts = diff.conflicts.length > 0
      ? diff.conflicts.map((conflict, idx) => {
          if (idx >= 50) return conflict;
          const cloudPreview = buildCloudConflictPreview(sqlite, ownerId, conflict.entity, conflict.key);
          return cloudPreview ? { ...conflict, cloudPreview } : conflict;
        })
      : diff.conflicts;

    return {
      ok: true,
      protocolVersion: SYNC_PROTOCOL_VERSION,
      serverCursor,
      serverTime,
      toPushCount: diff.toPushCount,
      toPullCount: diff.toPullCount,
      conflicts,
      cloudKeys
    };
  };

  const exportDeltaAfterCursor = (
    ownerId: string,
    cursor: number,
    includeAiKeys: boolean,
    extraPullKeys?: Record<SyncEntityType, Set<string>>
  ): { changes: SyncChangeSet; tombstones: SyncTombstone[] } => {
    const tombstones: SyncTombstone[] = [];

    const readingRows = sqlite.prepare(`
      SELECT r.*, sp.version AS strategy_version
      FROM readings r
      LEFT JOIN strategy_profiles sp ON sp.id = r.strategy_version_id
      WHERE r.owner_id = ? AND (r.sync_seq > ? ${extraPullKeys?.readings.size ? `OR r.chart_id IN (${[...extraPullKeys.readings].map(() => '?').join(',')})` : ''})
      ORDER BY r.sync_seq ASC
    `).all(ownerId, cursor, ...(extraPullKeys?.readings ? [...extraPullKeys.readings] : [])) as Array<Record<string, unknown>>;

    const readings: SyncReadingPayload[] = readingRows.map((r) => buildReadingPayload(r));
    for (const r of readings) {
      if (r.deletedAt) tombstones.push({ entity: 'readings', key: r.chartId, deletedAt: r.deletedAt, syncSeq: r.syncSeq });
    }

    const clearedRows = sqlite.prepare(`
      SELECT cr.chart_id, cr.cleared_at, cr.sync_seq
      FROM cleared_readings cr
      WHERE cr.owner_id = ? AND cr.sync_seq > ?
        AND NOT EXISTS (
          SELECT 1 FROM readings r
          WHERE r.owner_id = cr.owner_id AND r.chart_id = cr.chart_id
            AND r.deleted_at IS NULL AND COALESCE(r.updated_at, r.created_at) >= cr.cleared_at
        )
    `)
      .all(ownerId, cursor) as Array<{ chart_id: string; cleared_at: string; sync_seq: number }>;
    for (const cr of clearedRows) {
      tombstones.push({ entity: 'readings', key: cr.chart_id, deletedAt: cr.cleared_at, syncSeq: Number(cr.sync_seq || 0), cleared: true });
    }

    const verRows = sqlite.prepare(`
      SELECT * FROM verifications
      WHERE owner_id = ? AND (sync_seq > ? ${extraPullKeys?.verifications.size ? `OR chart_id IN (${[...extraPullKeys.verifications].map(() => '?').join(',')})` : ''})
      ORDER BY sync_seq ASC
    `).all(ownerId, cursor, ...(extraPullKeys?.verifications ? [...extraPullKeys.verifications] : [])) as Array<Record<string, unknown>>;
    const verifications: SyncVerificationPayload[] = verRows.map((row) => {
      const f = formatVerificationRow(row)!;
      if (f.deletedAt) tombstones.push({ entity: 'verifications', key: f.chartId, deletedAt: f.deletedAt, syncSeq: f.syncSeq });
      return {
        chartId: f.chartId,
        outcome: f.outcome,
        accuracyScore: f.accuracyScore,
        timingMatch: f.timingMatch,
        actualEvent: f.actualEvent,
        feedbackTags: f.feedbackTags,
        userNotes: f.userNotes,
        createdAt: f.createdAt,
        updatedAt: f.updatedAt,
        deletedAt: f.deletedAt ?? null,
        syncSeq: f.syncSeq
      };
    });

    const interpRows = sqlite.prepare(`
      SELECT ai.*, sp.version AS strategy_version
      FROM ai_interpretations ai
      JOIN readings r ON r.chart_id = ai.chart_id AND r.owner_id = ai.owner_id
      LEFT JOIN strategy_profiles sp ON sp.id = ai.strategy_version_id
      WHERE ai.owner_id = ? AND r.deleted_at IS NULL AND ai.sync_seq > ?
      ORDER BY ai.sync_seq ASC
    `).all(ownerId, cursor) as Array<Record<string, unknown>>;
    const interpretations: SyncInterpretationPayload[] = interpRows.map((row) => buildInterpretationPayload(row));

    const stratRows = sqlite.prepare(`
      SELECT * FROM strategy_profiles
      WHERE owner_id = ? AND (sync_seq > ? ${extraPullKeys?.strategies.size ? `OR version IN (${[...extraPullKeys.strategies].map(() => '?').join(',')})` : ''})
      ORDER BY sync_seq ASC
    `).all(ownerId, cursor, ...(extraPullKeys?.strategies ? [...extraPullKeys.strategies].map(Number) : [])) as Array<Record<string, unknown>>;
    const strategies: SyncStrategyPayload[] = stratRows.map((row) => {
      const f = formatStrategyRow(row)!;
      return {
        version: f.version,
        name: f.name,
        isActive: f.isActive,
        config: f.config,
        changeSummary: f.changeSummary,
        rationale: f.rationale,
        evidenceChartIds: f.evidenceChartIds,
        createdBy: f.createdBy,
        createdAt: f.createdAt,
        updatedAt: f.updatedAt,
        syncSeq: f.syncSeq
      };
    });

    const aiRows = sqlite.prepare(`
      SELECT * FROM ai_configs
      WHERE owner_id = ? AND (sync_seq > ? ${extraPullKeys?.aiConfigs.size ? `OR name IN (${[...extraPullKeys.aiConfigs].map(() => '?').join(',')})` : ''})
      ORDER BY sync_seq ASC
    `).all(ownerId, cursor, ...(extraPullKeys?.aiConfigs ? [...extraPullKeys.aiConfigs] : [])) as Array<Record<string, unknown>>;
    const aiConfigs: SyncAiConfigPayload[] = aiRows.filter((row) => !isLegacyLocalRuleRow(row)).map((row) => {
      const payload = buildAiConfigPayload(row, includeAiKeys);
      if (payload.deletedAt) {
        tombstones.push({ entity: 'aiConfigs', key: payload.name, deletedAt: payload.deletedAt, syncSeq: payload.syncSeq });
      }
      return payload;
    });

    return { changes: { readings, verifications, interpretations, strategies, aiConfigs }, tombstones };
  };

  const SYNC_ENTITIES: readonly SyncEntityType[] = ['readings', 'verifications', 'interpretations', 'strategies', 'aiConfigs'];

  const pushPull: SyncRepo['pushPull'] = (ownerId, req) =>
    runInTransaction(() => {
      strategyRepo.ensureOwnerBaselineStrategy(ownerId);
      const now = nextTimestamp();

      const decisionMap = new Map<string, SyncConflictDecision>();
      for (const item of req.conflictDecisions || []) {
        decisionMap.set(`${item.entity}:${item.key}`, item.decision);
      }
      const getDecision = (entity: SyncEntityType, key: string): SyncConflictDecision | undefined =>
        decisionMap.get(`${entity}:${key}`);

      const acceptedKeys: Record<SyncEntityType, Set<string>> = {
        readings: new Set(),
        verifications: new Set(),
        interpretations: new Set(),
        strategies: new Set(),
        aiConfigs: new Set()
      };
      const unchangedKeys: Record<SyncEntityType, Set<string>> = {
        readings: new Set(),
        verifications: new Set(),
        interpretations: new Set(),
        strategies: new Set(),
        aiConfigs: new Set()
      };
      const serverWins: Record<SyncEntityType, Set<string>> = {
        readings: new Set(),
        verifications: new Set(),
        interpretations: new Set(),
        strategies: new Set(),
        aiConfigs: new Set()
      };
      for (const item of req.conflictDecisions || []) {
        if (item.decision === 'cloud') {
          serverWins[item.entity].add(item.key);
        }
      }
      const duplicatedCount: Record<SyncEntityType, number> = {
        readings: 0,
        verifications: 0,
        interpretations: 0,
        strategies: 0,
        aiConfigs: 0
      };
      const duplicatedKeys: SyncDuplicatedKey[] = [];

      const deployed = strategyRepo.getStrategyDeployment(ownerId);
      const strategyRows = sqlite.prepare('SELECT * FROM strategy_profiles WHERE owner_id = ?').all(ownerId) as Array<Record<string, unknown>>;
      const strategyByVersion = new Map<number, Record<string, unknown>>();
      const versionToId = new Map<number, number>();
      let maxStrategyVersion = 0;
      for (const row of strategyRows) {
        const ver = Number(row.version);
        strategyByVersion.set(ver, row);
        versionToId.set(ver, Number(row.id));
        if (ver > maxStrategyVersion) maxStrategyVersion = ver;
      }
      const readingItems = req.changes.readings || [];
      const verificationItems = req.changes.verifications || [];
      const interpretationItems = req.changes.interpretations || [];
      const tombstoneItems = req.tombstones || [];
      const aiConfigItems = req.changes.aiConfigs || [];
      const maxSeqOps = ((req.changes.strategies?.length || 0) * 2)
        + (readingItems.length * 3)
        + (tombstoneItems.length * 2)
        + (verificationItems.length * 2)
        + interpretationItems.length
        + (aiConfigItems.length * 2) + 8;
      let seqNext = 0;
      let seqEnd = 0;
      const nextSyncSeqInBatch = (): number => {
        if (seqNext >= seqEnd) {
          const allocated = sqlite.prepare(`
            INSERT INTO sync_sequences (owner_id, last_seq) VALUES (?, ?)
            ON CONFLICT(owner_id) DO UPDATE SET last_seq = sync_sequences.last_seq + excluded.last_seq
            RETURNING last_seq
          `).get(ownerId, maxSeqOps) as { last_seq: number };
          seqEnd = Number(allocated.last_seq);
          seqNext = seqEnd - maxSeqOps + 1;
        }
        return seqNext++;
      };

      // 1. Strategies
      const insertStrategyStmt = sqlite.prepare(`
        INSERT INTO strategy_profiles (
          owner_id, version, name, is_active, parent_version_id, config_json,
          change_summary, rationale, evidence_chart_ids_json, created_by, created_at, updated_at, sync_seq
        ) VALUES (?, ?, ?, 0, NULL, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const updateStrategyStmt = sqlite.prepare(`
        UPDATE strategy_profiles SET name = ?, config_json = ?, change_summary = ?, rationale = ?, evidence_chart_ids_json = ?, updated_at = ?, sync_seq = ?
        WHERE id = ? AND owner_id = ?
      `);
      for (const s of req.changes.strategies || []) {
        const key = String(s.version);
        const decision = getDecision('strategies', key);
        const existing = strategyByVersion.get(s.version);
        const cfgJson = JSON.stringify(s.config);

        if (decision === 'cloud' && existing) {
          serverWins.strategies.add(key);
          continue;
        }
        if (!existing) {
          const seq = nextSyncSeqInBatch();
          const res = insertStrategyStmt.run(ownerId, s.version, s.name, cfgJson, s.changeSummary, s.rationale, JSON.stringify(s.evidenceChartIds), s.createdBy, s.createdAt, s.updatedAt, seq);
          const newId = Number(res.lastInsertRowid);
          versionToId.set(s.version, newId);
          strategyByVersion.set(s.version, {
            id: newId, owner_id: ownerId, version: s.version, name: s.name, is_active: 0, parent_version_id: null,
            config_json: cfgJson, change_summary: s.changeSummary, rationale: s.rationale,
            evidence_chart_ids_json: JSON.stringify(s.evidenceChartIds), created_by: s.createdBy,
            created_at: s.createdAt, updated_at: s.updatedAt, sync_seq: seq
          });
          if (s.version > maxStrategyVersion) maxStrategyVersion = s.version;
          acceptedKeys.strategies.add(key);
          continue;
        }
        if (existing.config_json === cfgJson && existing.name === s.name) {
          unchangedKeys.strategies.add(key);
          continue;
        }
        if (decision === 'both') {
          maxStrategyVersion += 1;
          const copyVer = maxStrategyVersion;
          const copyName = `${s.name.slice(0, 114)}（冲突副本）`;
          const seq = nextSyncSeqInBatch();
          const res = insertStrategyStmt.run(ownerId, copyVer, copyName, cfgJson, s.changeSummary, s.rationale, JSON.stringify(s.evidenceChartIds), s.createdBy, now, now, seq);
          const copyId = Number(res.lastInsertRowid);
          versionToId.set(copyVer, copyId);
          strategyByVersion.set(copyVer, {
            id: copyId, owner_id: ownerId, version: copyVer, name: copyName, is_active: 0, parent_version_id: null,
            config_json: cfgJson, change_summary: s.changeSummary, rationale: s.rationale,
            evidence_chart_ids_json: JSON.stringify(s.evidenceChartIds), created_by: s.createdBy,
            created_at: now, updated_at: now, sync_seq: seq
          });
          duplicatedCount.strategies += 1;
          duplicatedKeys.push({ entity: 'strategies', originalKey: key, copyKey: String(copyVer) });
          serverWins.strategies.add(key);
          continue;
        }
        const existingPayload: SyncStrategyPayload = {
          ...(() => {
            const f = formatStrategyRow(existing)!;
            return {
              version: f.version,
              name: f.name,
              isActive: f.isActive,
              config: f.config,
              changeSummary: f.changeSummary,
              rationale: f.rationale,
              evidenceChartIds: f.evidenceChartIds,
              createdBy: f.createdBy,
              createdAt: f.createdAt,
              updatedAt: f.updatedAt,
              syncSeq: f.syncSeq
            };
          })()
        };
        const lww = resolveLwwDecision(
          'strategies',
          existingPayload as unknown as Record<string, unknown>,
          s as unknown as Record<string, unknown>,
          translateLwwDecision(decision)
        );
        if (lww.resolution === 'incoming' && deployed?.strategy.id !== Number(existing.id)) {
          const effUpdated = decision === 'local'
            ? resolveLocalDecisionTimestamp(s.updatedAt, String(existing.updated_at || existing.created_at))
            : s.updatedAt;
          const seq = nextSyncSeqInBatch();
          updateStrategyStmt.run(s.name, cfgJson, s.changeSummary, s.rationale, JSON.stringify(s.evidenceChartIds), effUpdated, seq, Number(existing.id), ownerId);
          strategyByVersion.set(s.version, {
            ...existing,
            name: s.name,
            config_json: cfgJson,
            change_summary: s.changeSummary,
            rationale: s.rationale,
            evidence_chart_ids_json: JSON.stringify(s.evidenceChartIds),
            updated_at: effUpdated,
            sync_seq: seq
          });
          acceptedKeys.strategies.add(key);
        } else if (lww.resolution === 'unchanged') {
          unchangedKeys.strategies.add(key);
        } else {
          serverWins.strategies.add(key);
        }
      }
      const fallbackStratId = versionToId.get(1) ?? strategyRepo.getActiveStrategy(ownerId).id;

      // Preload read-side lookup maps for the whole push-pull batch (replaces per-item SELECT N+1).
      const readingRowList = selectRowsByKeys<Record<string, unknown>>(
        sqlite,
        (placeholders) => `SELECT r.*, sp.version AS strategy_version FROM readings r LEFT JOIN strategy_profiles sp ON sp.id = r.strategy_version_id WHERE r.owner_id = ? AND r.chart_id IN (${placeholders})`,
        [ownerId],
        readingItems.map((item) => item.chartId)
      );
      const existingReadingByKey = new Map<string, Record<string, unknown>>();
      const readingMetaByKey = new Map<string, { deleted_at: string | null; updated_at: string | null }>();
      for (const row of readingRowList) {
        const chartId = String(row.chart_id);
        existingReadingByKey.set(chartId, row);
        readingMetaByKey.set(chartId, {
          deleted_at: row.deleted_at ? String(row.deleted_at) : null,
          updated_at: row.updated_at ? String(row.updated_at) : null
        });
      }
      const metaKeys = [...new Set([
        ...readingItems.map((item) => item.chartId),
        ...tombstoneItems.filter((tomb) => tomb.entity === 'readings' || tomb.entity === 'verifications').map((tomb) => tomb.key),
        ...verificationItems.map((item) => item.chartId),
        ...interpretationItems.map((item) => item.chartId)
      ])].filter((key) => !readingMetaByKey.has(key));
      if (metaKeys.length > 0) {
        const metaRows = selectRowsByKeys<{ chart_id: string; deleted_at: string | null; updated_at: string | null }>(
          sqlite,
          (placeholders) => `SELECT chart_id, deleted_at, updated_at FROM readings WHERE owner_id = ? AND chart_id IN (${placeholders})`,
          [ownerId],
          metaKeys
        );
        for (const row of metaRows) {
          readingMetaByKey.set(String(row.chart_id), {
            deleted_at: row.deleted_at ? String(row.deleted_at) : null,
            updated_at: row.updated_at ? String(row.updated_at) : null
          });
        }
      }
      const clearedKeys = tombstoneItems.filter((tomb) => tomb.entity === 'readings' && tomb.cleared).map((tomb) => tomb.key);
      const clearedAtByKey = new Map<string, string>();
      if (clearedKeys.length > 0) {
        const clearedRows = selectRowsByKeys<{ chart_id: string; cleared_at: string }>(
          sqlite,
          (placeholders) => `SELECT chart_id, cleared_at FROM cleared_readings WHERE owner_id = ? AND chart_id IN (${placeholders})`,
          [ownerId],
          clearedKeys
        );
        for (const row of clearedRows) clearedAtByKey.set(String(row.chart_id), String(row.cleared_at));
      }
      const existingVerByKey = new Map<string, Record<string, unknown>>();
      const verifPreloadKeys = [
        ...verificationItems.map((item) => item.chartId),
        ...tombstoneItems.filter((tomb) => tomb.entity === 'verifications').map((tomb) => tomb.key)
      ];
      for (const row of selectRowsByKeys<Record<string, unknown>>(
        sqlite,
        (placeholders) => `SELECT * FROM verifications WHERE owner_id = ? AND chart_id IN (${placeholders})`,
        [ownerId],
        verifPreloadKeys
      )) {
        existingVerByKey.set(String(row.chart_id), row);
      }
      const existingInterpUids = new Set<string>();
      for (const row of selectRowsByKeys<{ client_uid: string }>(
        sqlite,
        (placeholders) => `SELECT client_uid FROM ai_interpretations WHERE owner_id = ? AND client_uid IN (${placeholders})`,
        [ownerId],
        interpretationItems.map((item) => item.clientUid)
      )) {
        existingInterpUids.add(String(row.client_uid));
      }
      const aiConfigByName = new Map<string, Record<string, unknown>>();
      let activeConfigCount = 0;
      for (const row of sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ?').all(ownerId) as Array<Record<string, unknown>>) {
        aiConfigByName.set(String(row.name), row);
        if (!isLegacyLocalRuleRow(row) && !row.deleted_at && Number(row.is_active) === 1) activeConfigCount += 1;
      }

      const insertReadingStmt = sqlite.prepare(`
        INSERT INTO readings (
          chart_id, owner_id, created_at, updated_at, deleted_at, sync_seq, mode, method,
          question, category_id, category_name, ben_name, bian_name, chart_json, rule_summary, strategy_version_id,
          starred, tags_json, remind_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const updateReadingStmt = sqlite.prepare(`
        UPDATE readings SET updated_at = ?, deleted_at = ?, sync_seq = ?, mode = ?, method = ?,
          question = ?, category_id = ?, category_name = ?, ben_name = ?, bian_name = ?,
          chart_json = ?, rule_summary = ?, strategy_version_id = ?,
          starred = ?, tags_json = ?, remind_at = ?, content_hash = NULL
        WHERE chart_id = ? AND owner_id = ?
      `);
      const updateReadingDeletedStmt = sqlite.prepare('UPDATE readings SET deleted_at = ?, updated_at = ?, sync_seq = ? WHERE chart_id = ? AND owner_id = ?');
      const deleteReadingStmt = sqlite.prepare('DELETE FROM readings WHERE chart_id = ? AND owner_id = ?');
      const deleteClearedReadingStmt = sqlite.prepare('DELETE FROM cleared_readings WHERE owner_id = ? AND chart_id = ?');
      const upsertClearedReadingStmt = sqlite.prepare(`
        INSERT INTO cleared_readings (owner_id, chart_id, cleared_at, sync_seq)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(owner_id, chart_id) DO UPDATE SET
          cleared_at = excluded.cleared_at,
          sync_seq = excluded.sync_seq
      `);
      const updateVerifDeletedStmt = sqlite.prepare('UPDATE verifications SET deleted_at = ?, updated_at = ?, sync_seq = ? WHERE chart_id = ? AND owner_id = ?');
      const insertVerifStmt = sqlite.prepare(`
        INSERT INTO verifications (
          chart_id, owner_id, outcome, accuracy_score, timing_match, actual_event,
          feedback_tags_json, user_notes, created_at, updated_at, deleted_at, sync_seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const updateVerifStmt = sqlite.prepare(`
        UPDATE verifications SET outcome = ?, accuracy_score = ?, timing_match = ?, actual_event = ?,
          feedback_tags_json = ?, user_notes = ?, updated_at = ?, deleted_at = ?, sync_seq = ?
        WHERE chart_id = ? AND owner_id = ?
      `);
      const insertInterpStmt = sqlite.prepare(`
        INSERT INTO ai_interpretations (
          owner_id, client_uid, chart_id, role, content, provider_name, model,
          strategy_version_id, prompt_snapshot, usage_json, created_at, sync_seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insertAiConfigStmt = sqlite.prepare(`
        INSERT INTO ai_configs (
          owner_id, name, provider, base_url, api_key, model, temperature, max_tokens,
          context_window, max_output_tokens, reasoning_effort, is_active, created_at, updated_at, deleted_at, sync_seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, ?, ?, ?, ?, ?)
      `);
      const updateAiConfigStmt = sqlite.prepare(`
        UPDATE ai_configs SET provider = ?, base_url = ?, api_key = ?, model = ?, context_window = ?,
          reasoning_effort = ?, is_active = ?, updated_at = ?, deleted_at = ?, sync_seq = ?
        WHERE id = ? AND owner_id = ?
      `);
      const updateAiConfigDeletedStmt = sqlite.prepare('UPDATE ai_configs SET deleted_at = ?, is_active = 0, updated_at = ?, sync_seq = ? WHERE id = ?');
      const refreshReadingStmt = sqlite.prepare(`
        SELECT r.*, sp.version AS strategy_version FROM readings r
        LEFT JOIN strategy_profiles sp ON sp.id = r.strategy_version_id
        WHERE r.chart_id = ? AND r.owner_id = ?
      `);
      const refreshReadingClashStmt = sqlite.prepare('SELECT 1 FROM readings WHERE owner_id = ? AND chart_id = ?');

      // 2. Readings (LWW + tombstones + bounded 'both' fork)
      const seenReadingKeys = new Set<string>();
      for (const item of readingItems) {
        const key = item.chartId;
        const decision = getDecision('readings', key);
        let existing = existingReadingByKey.get(key);
        if (seenReadingKeys.has(key)) {
          const refreshed = refreshReadingStmt.get(key, ownerId) as Record<string, unknown> | undefined;
          if (refreshed) existingReadingByKey.set(key, refreshed);
          else existingReadingByKey.delete(key);
          existing = existingReadingByKey.get(key);
        }
        seenReadingKeys.add(key);
        const mappedSid = (item.strategyVersion ? versionToId.get(item.strategyVersion) : undefined) ?? (existing?.strategy_version_id ? Number(existing.strategy_version_id) : fallbackStratId);

        if (decision === 'cloud' && existing) {
          serverWins.readings.add(key);
          continue;
        }
        if (!existing) {
          const chartJson = JSON.stringify(item.chart);
          const seq = nextSyncSeqInBatch();
          const starredVal = item.starred ? 1 : 0;
          const tagsJson = JSON.stringify(item.tags ?? []);
          const remindAtVal = item.remindAt ?? null;
          insertReadingStmt.run(
            key, ownerId, item.createdAt, item.updatedAt, item.deletedAt ?? null, seq,
            item.mode, item.method, item.question, item.categoryId, item.categoryName,
            item.benName, item.bianName, chartJson, item.ruleSummary, mappedSid,
            starredVal, tagsJson, remindAtVal
          );
          if (!item.deletedAt) deleteClearedReadingStmt.run(ownerId, key);
          readingMetaByKey.set(key, { deleted_at: item.deletedAt ?? null, updated_at: item.updatedAt });
          existingReadingByKey.set(key, {
            chart_id: key, owner_id: ownerId, created_at: item.createdAt, updated_at: item.updatedAt,
            deleted_at: item.deletedAt ?? null, sync_seq: seq, mode: item.mode, method: item.method,
            question: item.question, category_id: item.categoryId, category_name: item.categoryName,
            ben_name: item.benName, bian_name: item.bianName, chart_json: chartJson, rule_summary: item.ruleSummary,
            strategy_version_id: mappedSid, starred: starredVal, tags_json: tagsJson, remind_at: remindAtVal
          });
          acceptedKeys.readings.add(key);
          continue;
        }
        if (decision === 'both') {
          let copyId = '';
          for (let attempt = 0; attempt < 5; attempt += 1) {
            copyId = `${key.slice(0, 48)}-c-${randomBytes(5).toString('hex')}`;
            const clash = existingReadingByKey.has(copyId) || refreshReadingClashStmt.get(ownerId, copyId);
            if (!clash) break;
          }
          const copyPayload = SyncReadingPayloadSchema.parse({
            ...item,
            chartId: copyId,
            updatedAt: now,
            deletedAt: null,
            chart: { ...item.chart, chartId: copyId }
          });
          const seq = nextSyncSeqInBatch();
          insertReadingStmt.run(
            copyId, ownerId, copyPayload.createdAt, copyPayload.updatedAt, null, seq,
            copyPayload.mode, copyPayload.method, copyPayload.question, copyPayload.categoryId, copyPayload.categoryName,
            copyPayload.benName, copyPayload.bianName, JSON.stringify(copyPayload.chart), copyPayload.ruleSummary, mappedSid,
            copyPayload.starred ? 1 : 0, JSON.stringify(copyPayload.tags ?? []), copyPayload.remindAt ?? null
          );
          duplicatedCount.readings += 1;
          duplicatedKeys.push({ entity: 'readings', originalKey: key, copyKey: copyId });
          serverWins.readings.add(key);
          continue;
        }
        const existingPayload = buildReadingPayload(existing);
        const lww = resolveLwwDecision(
          'readings',
          existingPayload as unknown as Record<string, unknown>,
          item as unknown as Record<string, unknown>,
          translateLwwDecision(decision)
        );
        if (lww.resolution === 'incoming') {
          const effUpdated = decision === 'local'
            ? resolveLocalDecisionTimestamp(item.updatedAt, String(existing.updated_at || existing.created_at))
            : item.updatedAt;
          const chartJson = JSON.stringify(item.chart);
          const seq = nextSyncSeqInBatch();
          const starredVal = item.starred !== undefined ? (item.starred ? 1 : 0) : Number(existing.starred || 0);
          const tagsJson = item.tags !== undefined ? JSON.stringify(item.tags) : String(existing.tags_json || '[]');
          const remindAtVal = item.remindAt !== undefined ? item.remindAt : ((existing.remind_at as string | null) ?? null);
          updateReadingStmt.run(
            effUpdated, item.deletedAt ?? null, seq, item.mode, item.method,
            item.question, item.categoryId, item.categoryName, item.benName, item.bianName,
            chartJson, item.ruleSummary, mappedSid, starredVal, tagsJson, remindAtVal, key, ownerId
          );
          if (item.deletedAt) {
            updateVerifDeletedStmt.run(item.deletedAt, item.updatedAt, nextSyncSeqInBatch(), key, ownerId);
            const verRow = existingVerByKey.get(key);
            if (verRow) { verRow.deleted_at = item.deletedAt; verRow.updated_at = item.updatedAt; }
            const metaRow = readingMetaByKey.get(key);
            if (metaRow) metaRow.deleted_at = item.deletedAt;
          } else {
            deleteClearedReadingStmt.run(ownerId, key);
            const metaRow = readingMetaByKey.get(key);
            if (metaRow) metaRow.deleted_at = null;
          }
          const metaRow = readingMetaByKey.get(key);
          if (metaRow) metaRow.updated_at = effUpdated;
          existingReadingByKey.set(key, {
            ...existing,
            updated_at: effUpdated,
            deleted_at: item.deletedAt ?? null,
            mode: item.mode,
            method: item.method,
            question: item.question,
            category_id: item.categoryId,
            category_name: item.categoryName,
            ben_name: item.benName,
            bian_name: item.bianName,
            chart_json: chartJson,
            rule_summary: item.ruleSummary,
            strategy_version_id: mappedSid,
            starred: starredVal,
            tags_json: tagsJson,
            remind_at: remindAtVal,
            sync_seq: seq
          });
          acceptedKeys.readings.add(key);
        } else if (lww.resolution === 'unchanged') {
          unchangedKeys.readings.add(key);
        } else {
          serverWins.readings.add(key);
        }
      }

      // Apply explicit tombstones array (readings, cleared receipts, verifications, aiConfigs)
      for (const tomb of tombstoneItems) {
        if (tomb.entity === 'readings') {
          const existing = readingMetaByKey.get(tomb.key);
          if (tomb.cleared) {
            const existingClearAt = clearedAtByKey.get(tomb.key);
            const readingAllows = !existing || compareIsoTimestamps(tomb.deletedAt, existing.deleted_at ?? existing.updated_at ?? '') >= 0;
            const clearAllows = !existingClearAt || compareIsoTimestamps(tomb.deletedAt, existingClearAt) >= 0;
            if (readingAllows && clearAllows) {
              deleteReadingStmt.run(tomb.key, ownerId);
              upsertClearedReadingStmt.run(ownerId, tomb.key, tomb.deletedAt, nextSyncSeqInBatch());
              readingMetaByKey.delete(tomb.key);
              existingReadingByKey.delete(tomb.key);
              clearedAtByKey.set(tomb.key, tomb.deletedAt);
              acceptedKeys.readings.add(tomb.key);
            } else if (existingClearAt && compareIsoTimestamps(tomb.deletedAt, existingClearAt) === 0) {
              unchangedKeys.readings.add(tomb.key);
            } else {
              serverWins.readings.add(tomb.key);
            }
            continue;
          }
          if (existing) {
            const baseline = existing.deleted_at ?? existing.updated_at ?? '';
            const cmp = compareIsoTimestamps(tomb.deletedAt, baseline);
            if (cmp >= 0) {
              updateReadingDeletedStmt.run(tomb.deletedAt, tomb.deletedAt, nextSyncSeqInBatch(), tomb.key, ownerId);
              updateVerifDeletedStmt.run(tomb.deletedAt, tomb.deletedAt, nextSyncSeqInBatch(), tomb.key, ownerId);
              existing.deleted_at = tomb.deletedAt;
              existing.updated_at = tomb.deletedAt;
              const verRow = existingVerByKey.get(tomb.key);
              if (verRow) { verRow.deleted_at = tomb.deletedAt; verRow.updated_at = tomb.deletedAt; }
              acceptedKeys.readings.add(tomb.key);
            } else if (existing.deleted_at) {
              serverWins.readings.add(tomb.key);
            }
          } else {
            acceptedKeys.readings.add(tomb.key);
          }
        } else if (tomb.entity === 'verifications') {
          const existing = existingVerByKey.get(tomb.key);
          if (existing) {
            const baseline = existing.deleted_at ? String(existing.deleted_at) : String(existing.updated_at ?? '');
            const cmp = compareIsoTimestamps(tomb.deletedAt, baseline);
            if (cmp >= 0) {
              updateVerifDeletedStmt.run(tomb.deletedAt, tomb.deletedAt, nextSyncSeqInBatch(), tomb.key, ownerId);
              existing.deleted_at = tomb.deletedAt;
              existing.updated_at = tomb.deletedAt;
              acceptedKeys.verifications.add(tomb.key);
            } else {
              serverWins.verifications.add(tomb.key);
            }
          } else {
            acceptedKeys.verifications.add(tomb.key);
          }
        } else if (tomb.entity === 'aiConfigs') {
          const existing = aiConfigByName.get(tomb.key);
          if (existing) {
            const baseline = existing.deleted_at ? String(existing.deleted_at) : String(existing.updated_at ?? '');
            const cmp = compareIsoTimestamps(tomb.deletedAt, baseline);
            if (cmp >= 0) {
              updateAiConfigDeletedStmt.run(tomb.deletedAt, tomb.deletedAt, nextSyncSeqInBatch(), Number(existing.id));
              existing.deleted_at = tomb.deletedAt;
              existing.is_active = 0;
              existing.updated_at = tomb.deletedAt;
              acceptedKeys.aiConfigs.add(tomb.key);
            } else {
              serverWins.aiConfigs.add(tomb.key);
            }
          } else {
            acceptedKeys.aiConfigs.add(tomb.key);
          }
        }
      }

      // 3. Verifications
      for (const v of verificationItems) {
        const key = v.chartId;
        if (!readingMetaByKey.has(key)) continue;
        const decision = getDecision('verifications', key);
        const existing = existingVerByKey.get(key);
        if (decision === 'cloud' && existing) {
          serverWins.verifications.add(key);
          continue;
        }
        const tagsJson = JSON.stringify(v.feedbackTags);
        if (!existing) {
          const seq = nextSyncSeqInBatch();
          insertVerifStmt.run(key, ownerId, v.outcome, v.accuracyScore, v.timingMatch, v.actualEvent, tagsJson, v.userNotes, v.createdAt, v.updatedAt, v.deletedAt ?? null, seq);
          existingVerByKey.set(key, {
            chart_id: key, owner_id: ownerId, outcome: v.outcome, accuracy_score: v.accuracyScore,
            timing_match: v.timingMatch, actual_event: v.actualEvent, feedback_tags_json: tagsJson,
            user_notes: v.userNotes, created_at: v.createdAt, updated_at: v.updatedAt,
            deleted_at: v.deletedAt ?? null, sync_seq: seq
          });
          acceptedKeys.verifications.add(key);
          continue;
        }
        const f = formatVerificationRow(existing)!;
        const existingPayload: SyncVerificationPayload = {
          chartId: f.chartId,
          outcome: f.outcome,
          accuracyScore: f.accuracyScore,
          timingMatch: f.timingMatch,
          actualEvent: f.actualEvent,
          feedbackTags: f.feedbackTags,
          userNotes: f.userNotes,
          createdAt: f.createdAt,
          updatedAt: f.updatedAt,
          deletedAt: f.deletedAt ?? null,
          syncSeq: f.syncSeq
        };
        const lww = resolveLwwDecision(
          'verifications',
          existingPayload as unknown as Record<string, unknown>,
          v as unknown as Record<string, unknown>,
          translateLwwDecision(decision)
        );
        if (lww.resolution === 'incoming') {
          const effUpdated = decision === 'local'
            ? resolveLocalDecisionTimestamp(v.updatedAt, String(existing.updated_at || existing.created_at))
            : v.updatedAt;
          const seq = nextSyncSeqInBatch();
          updateVerifStmt.run(v.outcome, v.accuracyScore, v.timingMatch, v.actualEvent, tagsJson, v.userNotes, effUpdated, v.deletedAt ?? null, seq, key, ownerId);
          existingVerByKey.set(key, {
            ...existing,
            outcome: v.outcome,
            accuracy_score: v.accuracyScore,
            timing_match: v.timingMatch,
            actual_event: v.actualEvent,
            feedback_tags_json: tagsJson,
            user_notes: v.userNotes,
            updated_at: effUpdated,
            deleted_at: v.deletedAt ?? null,
            sync_seq: seq
          });
          acceptedKeys.verifications.add(key);
        } else if (lww.resolution === 'unchanged') {
          unchangedKeys.verifications.add(key);
        } else {
          serverWins.verifications.add(key);
        }
      }

      // 4. AI Interpretations (clientUid idempotency only)
      for (const item of interpretationItems) {
        const parent = readingMetaByKey.get(item.chartId);
        if (!parent || parent.deleted_at) continue;
        if (existingInterpUids.has(item.clientUid)) {
          unchangedKeys.interpretations.add(item.clientUid);
          continue;
        }
        const mappedSid = item.strategyVersion ? (versionToId.get(item.strategyVersion) ?? null) : null;
        insertInterpStmt.run(
          ownerId, item.clientUid, item.chartId, item.role, item.content,
          item.providerName, item.model, mappedSid, item.promptSnapshot ?? null,
          item.usage ? JSON.stringify(item.usage) : null, item.createdAt, nextSyncSeqInBatch()
        );
        existingInterpUids.add(item.clientUid);
        acceptedKeys.interpretations.add(item.clientUid);
      }

      // 5. Personal AI Configs (encrypted API key sync; managed configs never enter)
      for (const cfg of aiConfigItems) {
        const key = cfg.name;
        const decision = getDecision('aiConfigs', key);
        if (isLegacyLocalRuleRow({ provider: cfg.provider })) {
          serverWins.aiConfigs.add(key);
          continue;
        }
        const existing = aiConfigByName.get(key);
        if (decision === 'cloud' && existing) {
          serverWins.aiConfigs.add(key);
          continue;
        }
        const incomingKey = typeof cfg.apiKey === 'string' ? cfg.apiKey.trim() : '';
        const isMaskedOrCipher = incomingKey.includes('****') || /^\*+$/.test(incomingKey) || incomingKey.startsWith('enc:v1:');
        const hasPlainKey = Boolean(incomingKey && !isMaskedOrCipher);
        const finalApiKey = hasPlainKey ? encrypt(incomingKey) : (existing ? String(existing.api_key || '') : '');
        const preset = PROVIDER_PRESETS[cfg.provider] || PROVIDER_PRESETS.custom;

        if (!existing) {
          const activate = !cfg.deletedAt && activeConfigCount === 0 && cfg.isActive ? 1 : 0;
          if (activate) activeConfigCount = 1;
          const model = cfg.model || preset.defaultModel;
          const seq = nextSyncSeqInBatch();
          const res = insertAiConfigStmt.run(
            ownerId, key, cfg.provider, cfg.baseUrl, finalApiKey, model,
            null, cfg.contextWindow, cfg.reasoningEffort, activate,
            cfg.createdAt, cfg.updatedAt, cfg.deletedAt ?? null, seq
          );
          aiConfigByName.set(key, {
            id: Number(res.lastInsertRowid), owner_id: ownerId, name: key, provider: cfg.provider,
            base_url: cfg.baseUrl, api_key: finalApiKey, model, context_window: cfg.contextWindow,
            reasoning_effort: cfg.reasoningEffort, is_active: activate,
            created_at: cfg.createdAt, updated_at: cfg.updatedAt, deleted_at: cfg.deletedAt ?? null, sync_seq: seq
          });
          acceptedKeys.aiConfigs.add(key);
          continue;
        }
        if (decision === 'both') {
          const copyName = `${key.slice(0, 100)} (copy-${randomBytes(3).toString('hex')})`;
          const model = cfg.model || preset.defaultModel;
          const seq = nextSyncSeqInBatch();
          insertAiConfigStmt.run(
            ownerId, copyName, cfg.provider, cfg.baseUrl, finalApiKey, model,
            null, cfg.contextWindow, cfg.reasoningEffort, 0,
            cfg.createdAt, now, null, seq
          );
          duplicatedCount.aiConfigs += 1;
          duplicatedKeys.push({ entity: 'aiConfigs', originalKey: key, copyKey: copyName });
          serverWins.aiConfigs.add(key);
          continue;
        }
        const existingPayload = buildAiConfigPayload(existing, false);
        const normalizedIncoming: SyncAiConfigPayload = {
          ...cfg,
          hasApiKey: Boolean(finalApiKey),
          ...(finalApiKey && !cfg.deletedAt ? { apiKey: finalApiKey } : {})
        };
        if (!finalApiKey || cfg.deletedAt) delete normalizedIncoming.apiKey;
        const lww = resolveLwwDecision(
          'aiConfigs',
          existingPayload as unknown as Record<string, unknown>,
          normalizedIncoming as unknown as Record<string, unknown>,
          translateLwwDecision(decision)
        );
        if (lww.resolution === 'incoming') {
          const effUpdated = decision === 'local'
            ? resolveLocalDecisionTimestamp(cfg.updatedAt, String(existing.updated_at || existing.created_at))
            : cfg.updatedAt;
          const nextActive = cfg.deletedAt ? 0 : Number(existing.is_active);
          const seq = nextSyncSeqInBatch();
          updateAiConfigStmt.run(
            cfg.provider, cfg.baseUrl, finalApiKey, cfg.model, cfg.contextWindow, cfg.reasoningEffort,
            nextActive, effUpdated, cfg.deletedAt ?? null, seq, Number(existing.id), ownerId
          );
          Object.assign(existing, {
            provider: cfg.provider,
            base_url: cfg.baseUrl,
            api_key: finalApiKey,
            model: cfg.model,
            context_window: cfg.contextWindow,
            reasoning_effort: cfg.reasoningEffort,
            is_active: nextActive,
            updated_at: effUpdated,
            deleted_at: cfg.deletedAt ?? null,
            sync_seq: seq
          });
          acceptedKeys.aiConfigs.add(key);
        } else if (lww.resolution === 'unchanged') {
          unchangedKeys.aiConfigs.add(key);
        } else {
          serverWins.aiConfigs.add(key);
        }
      }

      const exported = exportDeltaAfterCursor(ownerId, req.cursor, req.includeAiKeys, serverWins);
      const changes: SyncChangeSet = {
        readings: exported.changes.readings.filter((r) => !acceptedKeys.readings.has(r.chartId) && !unchangedKeys.readings.has(r.chartId)),
        verifications: exported.changes.verifications.filter((v) => !acceptedKeys.verifications.has(v.chartId) && !unchangedKeys.verifications.has(v.chartId)),
        interpretations: exported.changes.interpretations.filter((i) => !acceptedKeys.interpretations.has(i.clientUid) && !unchangedKeys.interpretations.has(i.clientUid)),
        strategies: exported.changes.strategies.filter((s) => !acceptedKeys.strategies.has(String(s.version)) && !unchangedKeys.strategies.has(String(s.version))),
        aiConfigs: exported.changes.aiConfigs.filter((c) => !acceptedKeys.aiConfigs.has(c.name) && !unchangedKeys.aiConfigs.has(c.name))
      };

      const tombstones = exported.tombstones.filter((t) => !acceptedKeys[t.entity].has(t.key));
      const nextCursor = getSyncHead(ownerId);

      const byEntity = {
        readings: { accepted: acceptedKeys.readings.size, unchanged: unchangedKeys.readings.size, serverWins: serverWins.readings.size, duplicated: duplicatedCount.readings, pulled: changes.readings.length },
        verifications: { accepted: acceptedKeys.verifications.size, unchanged: unchangedKeys.verifications.size, serverWins: serverWins.verifications.size, duplicated: duplicatedCount.verifications, pulled: changes.verifications.length },
        interpretations: { accepted: acceptedKeys.interpretations.size, unchanged: unchangedKeys.interpretations.size, serverWins: 0, duplicated: 0, pulled: changes.interpretations.length },
        strategies: { accepted: acceptedKeys.strategies.size, unchanged: unchangedKeys.strategies.size, serverWins: serverWins.strategies.size, duplicated: duplicatedCount.strategies, pulled: changes.strategies.length },
        aiConfigs: { accepted: acceptedKeys.aiConfigs.size, unchanged: unchangedKeys.aiConfigs.size, serverWins: serverWins.aiConfigs.size, duplicated: duplicatedCount.aiConfigs, pulled: changes.aiConfigs.length }
      };

      const acceptedRefs: SyncEntityKeyRef[] = [];
      const unchangedRefs: SyncEntityKeyRef[] = [];
      const serverWonRefs: SyncEntityKeyRef[] = [];
      for (const entity of SYNC_ENTITIES) {
        for (const key of acceptedKeys[entity]) acceptedRefs.push({ entity, key });
        for (const key of unchangedKeys[entity]) unchangedRefs.push({ entity, key });
        for (const key of serverWins[entity]) serverWonRefs.push({ entity, key });
      }

      const pushed = byEntity.readings.accepted + byEntity.verifications.accepted + byEntity.interpretations.accepted + byEntity.strategies.accepted + byEntity.aiConfigs.accepted;
      const pulled = byEntity.readings.pulled + byEntity.verifications.pulled + byEntity.interpretations.pulled + byEntity.strategies.pulled + byEntity.aiConfigs.pulled;
      const conflictCount = byEntity.readings.serverWins + byEntity.verifications.serverWins + byEntity.strategies.serverWins + byEntity.aiConfigs.serverWins;
      const unchangedCount = byEntity.readings.unchanged + byEntity.verifications.unchanged + byEntity.interpretations.unchanged + byEntity.strategies.unchanged + byEntity.aiConfigs.unchanged;

      return {
        ok: true,
        protocolVersion: SYNC_PROTOCOL_VERSION,
        nextCursor,
        serverTime: now,
        changes,
        tombstones,
        duplicatedKeys,
        report: {
          pushed,
          pulled,
          merged: pushed + pulled,
          conflictCount,
          unchangedCount,
          idempotent: pushed === 0 && pulled === 0,
          byEntity,
          acceptedKeys: acceptedRefs,
          unchangedKeys: unchangedRefs,
          serverWonKeys: serverWonRefs
        },
        strategyDeployment: deployed
      };
    });

  return { getPreflight, pushPull };
}
