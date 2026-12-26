/**
 * Sync Protocol v3 repository:
 * - Monotonic integer `syncSeq` cursors (zero clock-skew loss)
 * - Preflight entity key + updatedAt + contentHash diff & conflict detection
 * - Bidirectional push-pull with LWW, soft-delete tombstones, `clientUid` idempotency,
 *   explicit conflict decisions (`local` | `cloud` | `both`), encrypted API key sync,
 *   and server-pushed `strategyDeployment` receipts.
 */
import { createHash, randomBytes } from 'node:crypto';
import { PROVIDER_PRESETS } from '@yijing/ai';
import { canonicalJson } from '@yijing/sync';
import {
  SYNC_PROTOCOL_VERSION,
  type SyncAiConfigPayload,
  type SyncChangeSet,
  type SyncConflictDecision,
  type SyncEntityKeySummary,
  type SyncEntityType,
  type SyncInterpretationPayload,
  type SyncPreflightConflict,
  type SyncPreflightResponse,
  type SyncPushPullRequest,
  type SyncPushPullResponse,
  type SyncReadingPayload,
  type SyncStrategyPayload,
  type SyncTombstone,
  type SyncVerificationPayload
} from '@yijing/contracts';
import type { DatabaseClient } from '../client.js';
import { compareIsoTime, formatAiConfigRow, formatStrategyRow, formatVerificationRow } from './formatters.js';
import type { StrategyRepo } from './strategy-repo.js';

export interface SyncRepo {
  getPreflight(ownerId: string, options?: { cursor?: number; localKeys?: SyncEntityKeySummary[] }): SyncPreflightResponse;
  pushPull(ownerId: string, req: SyncPushPullRequest): SyncPushPullResponse;
}

function computeSyncRecordHash(entity: SyncEntityType, record: Record<string, unknown>): string {
  const stripped: Record<string, unknown> = { ...record };
  delete stripped.updatedAt;
  delete stripped.syncSeq;
  delete stripped.deletedAt;
  if (entity === 'aiConfigs' && !stripped.apiKey) {
    delete stripped.apiKey;
  }
  return createHash('sha256').update(canonicalJson(stripped), 'utf8').digest('hex');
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
 * Create the Sync Protocol v3 repository.
 *
 * @param client Shared SQLite + Drizzle client.
 * @param strategyRepo Strategy repository for baseline & deployment receipts.
 * @returns SyncRepo instance.
 */
export function createSyncRepo(client: DatabaseClient, strategyRepo: StrategyRepo): SyncRepo {
  const { sqlite, runInTransaction, nextTimestamp, nextSyncSeq, getSyncHead, encrypt, masterKey, legacyTempNotNull } = client;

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

  const listCloudKeySummaries = (ownerId: string): SyncEntityKeySummary[] => {
    const out: SyncEntityKeySummary[] = [];
    const seenReadingIds = new Set<string>();

    const readingRows = sqlite.prepare(`
      SELECT r.*, sp.version AS strategy_version
      FROM readings r
      LEFT JOIN strategy_profiles sp ON sp.id = r.strategy_version_id
      WHERE r.owner_id = ?
    `).all(ownerId) as Array<Record<string, unknown>>;
    for (const r of readingRows) {
      const payload = buildReadingPayload(r);
      seenReadingIds.add(payload.chartId);
      out.push({
        entity: 'readings',
        key: payload.chartId,
        syncSeq: payload.syncSeq ?? 0,
        updatedAt: payload.updatedAt,
        contentHash: computeSyncRecordHash('readings', payload as unknown as Record<string, unknown>),
        deleted: Boolean(payload.deletedAt)
      });
    }

    const clearedRows = sqlite.prepare('SELECT chart_id, cleared_at, sync_seq FROM cleared_readings WHERE owner_id = ?')
      .all(ownerId) as Array<{ chart_id: string; cleared_at: string; sync_seq: number }>;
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

    const verRows = sqlite.prepare('SELECT * FROM verifications WHERE owner_id = ?')
      .all(ownerId) as Array<Record<string, unknown>>;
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

    const interpRows = sqlite.prepare(`
      SELECT ai.*, sp.version AS strategy_version
      FROM ai_interpretations ai
      JOIN readings r ON r.chart_id = ai.chart_id AND r.owner_id = ai.owner_id
      LEFT JOIN strategy_profiles sp ON sp.id = ai.strategy_version_id
      WHERE ai.owner_id = ? AND r.deleted_at IS NULL
    `).all(ownerId) as Array<Record<string, unknown>>;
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

    const stratRows = sqlite.prepare('SELECT * FROM strategy_profiles WHERE owner_id = ?')
      .all(ownerId) as Array<Record<string, unknown>>;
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
    const aiRows = sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ?')
      .all(ownerId) as Array<Record<string, unknown>>;
    for (const row of aiRows) {
      const payload = buildAiConfigPayload(row, true);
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

    const cloudMap = new Map<string, SyncEntityKeySummary>();
    for (const c of cloudKeys) cloudMap.set(`${c.entity}:${c.key}`, c);
    const localMap = new Map<string, SyncEntityKeySummary>();
    for (const l of localKeys) localMap.set(`${l.entity}:${l.key}`, l);

    const conflicts: SyncPreflightConflict[] = [];
    let toPushCount = 0;
    let toPullCount = 0;

    for (const [composite, local] of localMap.entries()) {
      const cloud = cloudMap.get(composite);
      if (!cloud) {
        toPushCount += 1;
      } else if (cloud.contentHash !== local.contentHash || cloud.deleted !== local.deleted) {
        if (cloud.syncSeq > cursor) {
          conflicts.push({ entity: local.entity, key: local.key, local, cloud });
        } else {
          toPushCount += 1;
        }
      }
    }

    for (const [composite, cloud] of cloudMap.entries()) {
      if (cloud.syncSeq > cursor) {
        const local = localMap.get(composite);
        if (!local) toPullCount += 1;
      }
    }

    return {
      ok: true,
      protocolVersion: SYNC_PROTOCOL_VERSION,
      serverCursor,
      serverTime,
      toPushCount,
      toPullCount,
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

    const clearedRows = sqlite.prepare('SELECT chart_id, cleared_at, sync_seq FROM cleared_readings WHERE owner_id = ? AND sync_seq > ?')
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
    const aiConfigs: SyncAiConfigPayload[] = aiRows.map((row) => {
      const payload = buildAiConfigPayload(row, includeAiKeys);
      if (payload.deletedAt) {
        tombstones.push({ entity: 'aiConfigs', key: payload.name, deletedAt: payload.deletedAt, syncSeq: payload.syncSeq });
      }
      return payload;
    });

    return { changes: { readings, verifications, interpretations, strategies, aiConfigs }, tombstones };
  };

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

      const deployed = strategyRepo.getStrategyDeployment(ownerId);
      const versionToId = new Map<number, number>();
      const refreshVersionMap = () => {
        versionToId.clear();
        for (const r of sqlite.prepare('SELECT id, version FROM strategy_profiles WHERE owner_id = ?').all(ownerId) as Array<{ id: number; version: number }>) {
          versionToId.set(Number(r.version), Number(r.id));
        }
      };

      // 1. Strategies
      for (const s of req.changes.strategies || []) {
        const key = String(s.version);
        const decision = getDecision('strategies', key);
        const existing = sqlite.prepare('SELECT * FROM strategy_profiles WHERE owner_id = ? AND version = ?').get(ownerId, s.version) as Record<string, unknown> | undefined;
        const cfgJson = JSON.stringify(s.config);

        if (decision === 'cloud' && existing) {
          serverWins.strategies.add(key);
          continue;
        }
        if (!existing) {
          sqlite.prepare(`
            INSERT INTO strategy_profiles (
              owner_id, version, name, is_active, parent_version_id, config_json,
              change_summary, rationale, evidence_chart_ids_json, created_by, created_at, updated_at, sync_seq
            ) VALUES (?, ?, ?, 0, NULL, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(ownerId, s.version, s.name, cfgJson, s.changeSummary, s.rationale, JSON.stringify(s.evidenceChartIds), s.createdBy, s.createdAt, s.updatedAt, nextSyncSeq(ownerId));
          acceptedKeys.strategies.add(key);
        } else if (existing.config_json === cfgJson && existing.name === s.name) {
          unchangedKeys.strategies.add(key);
        } else if (decision === 'both') {
          const maxRow = sqlite.prepare('SELECT COALESCE(MAX(version), 0) AS mv FROM strategy_profiles WHERE owner_id = ?').get(ownerId) as { mv: number };
          const copyVer = Number(maxRow.mv) + 1;
          sqlite.prepare(`
            INSERT INTO strategy_profiles (
              owner_id, version, name, is_active, parent_version_id, config_json,
              change_summary, rationale, evidence_chart_ids_json, created_by, created_at, updated_at, sync_seq
            ) VALUES (?, ?, ?, 0, NULL, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(ownerId, copyVer, `${s.name}（冲突副本）`, cfgJson, s.changeSummary, s.rationale, JSON.stringify(s.evidenceChartIds), s.createdBy, now, now, nextSyncSeq(ownerId));
          duplicatedCount.strategies += 1;
          serverWins.strategies.add(key);
        } else {
          const cmp = compareIsoTime(s.updatedAt, String(existing.updated_at || existing.created_at));
          const canOverwrite = (decision === 'local' || cmp > 0) && deployed?.strategy.id !== Number(existing.id);
          if (canOverwrite) {
            sqlite.prepare(`
              UPDATE strategy_profiles SET name = ?, config_json = ?, change_summary = ?, rationale = ?, evidence_chart_ids_json = ?, updated_at = ?, sync_seq = ?
              WHERE id = ? AND owner_id = ?
            `).run(s.name, cfgJson, s.changeSummary, s.rationale, JSON.stringify(s.evidenceChartIds), decision === 'local' ? now : s.updatedAt, nextSyncSeq(ownerId), Number(existing.id), ownerId);
            acceptedKeys.strategies.add(key);
          } else {
            serverWins.strategies.add(key);
          }
        }
      }
      refreshVersionMap();
      const fallbackStratId = versionToId.get(1) ?? strategyRepo.getActiveStrategy(ownerId).id;

      // 2. Readings (LWW + tombstones + 'both' fork)
      for (const item of req.changes.readings || []) {
        const key = item.chartId;
        const decision = getDecision('readings', key);
        const existing = sqlite.prepare('SELECT * FROM readings WHERE chart_id = ? AND owner_id = ?').get(key, ownerId) as Record<string, unknown> | undefined;
        const mappedSid = (item.strategyVersion ? versionToId.get(item.strategyVersion) : undefined) ?? (existing?.strategy_version_id ? Number(existing.strategy_version_id) : fallbackStratId);

        if (decision === 'cloud' && existing) {
          serverWins.readings.add(key);
          continue;
        }
        if (!existing) {
          sqlite.prepare(`
            INSERT INTO readings (
              chart_id, owner_id, created_at, updated_at, deleted_at, sync_seq, mode, method,
              question, category_id, category_name, ben_name, bian_name, chart_json, rule_summary, strategy_version_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            key, ownerId, item.createdAt, item.updatedAt, item.deletedAt ?? null, nextSyncSeq(ownerId),
            item.mode, item.method, item.question, item.categoryId, item.categoryName,
            item.benName, item.bianName, JSON.stringify(item.chart), item.ruleSummary, mappedSid
          );
          acceptedKeys.readings.add(key);
        } else if (decision === 'both') {
          const copyId = `${key}_c${randomBytes(3).toString('hex')}`;
          const clonedChart = { ...item.chart, chartId: copyId };
          sqlite.prepare(`
            INSERT INTO readings (
              chart_id, owner_id, created_at, updated_at, deleted_at, sync_seq, mode, method,
              question, category_id, category_name, ben_name, bian_name, chart_json, rule_summary, strategy_version_id
            ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            copyId, ownerId, item.createdAt, now, nextSyncSeq(ownerId),
            item.mode, item.method, item.question, item.categoryId, item.categoryName,
            item.benName, item.bianName, JSON.stringify(clonedChart), item.ruleSummary, mappedSid
          );
          duplicatedCount.readings += 1;
          serverWins.readings.add(key);
        } else {
          const cmp = compareIsoTime(item.updatedAt, String(existing.updated_at || existing.created_at));
          const tombstoneTie = cmp === 0 && Boolean(item.deletedAt) && !existing.deleted_at;
          if (decision === 'local' || cmp > 0 || tombstoneTie) {
            const effUpdated = decision === 'local' ? now : item.updatedAt;
            sqlite.prepare(`
              UPDATE readings SET updated_at = ?, deleted_at = ?, sync_seq = ?, mode = ?, method = ?,
                question = ?, category_id = ?, category_name = ?, ben_name = ?, bian_name = ?,
                chart_json = ?, rule_summary = ?, strategy_version_id = ?
              WHERE chart_id = ? AND owner_id = ?
            `).run(
              effUpdated, item.deletedAt ?? null, nextSyncSeq(ownerId), item.mode, item.method,
              item.question, item.categoryId, item.categoryName, item.benName, item.bianName,
              JSON.stringify(item.chart), item.ruleSummary, mappedSid, key, ownerId
            );
            if (item.deletedAt) {
              sqlite.prepare('UPDATE verifications SET deleted_at = ?, updated_at = ?, sync_seq = ? WHERE chart_id = ? AND owner_id = ?')
                .run(item.deletedAt, effUpdated, nextSyncSeq(ownerId), key, ownerId);
              sqlite.prepare('DELETE FROM ai_interpretations WHERE chart_id = ? AND owner_id = ?').run(key, ownerId);
            }
            acceptedKeys.readings.add(key);
          } else if (cmp === 0 && Boolean(item.deletedAt) === Boolean(existing.deleted_at)) {
            unchangedKeys.readings.add(key);
          } else {
            serverWins.readings.add(key);
          }
        }
      }

      // Apply explicit tombstones array (readings, cleared receipts, verifications, aiConfigs)
      for (const tomb of req.tombstones || []) {
        if (tomb.entity === 'readings') {
          const existing = sqlite.prepare('SELECT updated_at, deleted_at FROM readings WHERE chart_id = ? AND owner_id = ?').get(tomb.key, ownerId) as
            | { updated_at: string; deleted_at: string | null }
            | undefined;
          if (tomb.cleared) {
            if (!existing || compareIsoTime(tomb.deletedAt, existing.updated_at) >= 0) {
              sqlite.prepare('DELETE FROM readings WHERE chart_id = ? AND owner_id = ?').run(tomb.key, ownerId);
              sqlite.prepare(`
                INSERT OR REPLACE INTO cleared_readings (owner_id, chart_id, cleared_at, sync_seq)
                VALUES (?, ?, ?, ?)
              `).run(ownerId, tomb.key, tomb.deletedAt, nextSyncSeq(ownerId));
              acceptedKeys.readings.add(tomb.key);
            } else {
              serverWins.readings.add(tomb.key);
            }
            continue;
          }
          if (existing && !existing.deleted_at && compareIsoTime(tomb.deletedAt, existing.updated_at) >= 0) {
            sqlite.prepare('UPDATE readings SET deleted_at = ?, updated_at = ?, sync_seq = ? WHERE chart_id = ? AND owner_id = ?')
              .run(tomb.deletedAt, tomb.deletedAt, nextSyncSeq(ownerId), tomb.key, ownerId);
            sqlite.prepare('UPDATE verifications SET deleted_at = ?, updated_at = ?, sync_seq = ? WHERE chart_id = ? AND owner_id = ?')
              .run(tomb.deletedAt, tomb.deletedAt, nextSyncSeq(ownerId), tomb.key, ownerId);
            sqlite.prepare('DELETE FROM ai_interpretations WHERE chart_id = ? AND owner_id = ?').run(tomb.key, ownerId);
            acceptedKeys.readings.add(tomb.key);
          }
        } else if (tomb.entity === 'verifications') {
          const existing = sqlite.prepare('SELECT updated_at, deleted_at FROM verifications WHERE chart_id = ? AND owner_id = ?').get(tomb.key, ownerId) as
            | { updated_at: string; deleted_at: string | null }
            | undefined;
          if (existing && !existing.deleted_at && compareIsoTime(tomb.deletedAt, existing.updated_at) >= 0) {
            sqlite.prepare('UPDATE verifications SET deleted_at = ?, updated_at = ?, sync_seq = ? WHERE chart_id = ? AND owner_id = ?')
              .run(tomb.deletedAt, tomb.deletedAt, nextSyncSeq(ownerId), tomb.key, ownerId);
            acceptedKeys.verifications.add(tomb.key);
          }
        } else if (tomb.entity === 'aiConfigs') {
          const existing = sqlite.prepare('SELECT id, updated_at, deleted_at FROM ai_configs WHERE name = ? AND owner_id = ?').get(tomb.key, ownerId) as
            | { id: number; updated_at: string; deleted_at: string | null }
            | undefined;
          if (existing && !existing.deleted_at && compareIsoTime(tomb.deletedAt, existing.updated_at) >= 0) {
            sqlite.prepare('UPDATE ai_configs SET deleted_at = ?, is_active = 0, updated_at = ?, sync_seq = ? WHERE id = ?')
              .run(tomb.deletedAt, tomb.deletedAt, nextSyncSeq(ownerId), existing.id);
            acceptedKeys.aiConfigs.add(tomb.key);
          }
        }
      }

      // 3. Verifications
      for (const v of req.changes.verifications || []) {
        const key = v.chartId;
        const parent = sqlite.prepare('SELECT 1 FROM readings WHERE chart_id = ? AND owner_id = ?').get(key, ownerId);
        if (!parent) continue;
        const decision = getDecision('verifications', key);
        const existing = sqlite.prepare('SELECT * FROM verifications WHERE chart_id = ? AND owner_id = ?').get(key, ownerId) as Record<string, unknown> | undefined;
        if (decision === 'cloud' && existing) {
          serverWins.verifications.add(key);
          continue;
        }
        const tagsJson = JSON.stringify(v.feedbackTags);
        if (!existing) {
          sqlite.prepare(`
            INSERT INTO verifications (
              chart_id, owner_id, outcome, accuracy_score, timing_match, actual_event,
              feedback_tags_json, user_notes, created_at, updated_at, deleted_at, sync_seq
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(key, ownerId, v.outcome, v.accuracyScore, v.timingMatch, v.actualEvent, tagsJson, v.userNotes, v.createdAt, v.updatedAt, v.deletedAt ?? null, nextSyncSeq(ownerId));
          acceptedKeys.verifications.add(key);
        } else {
          const cmp = compareIsoTime(v.updatedAt, String(existing.updated_at || existing.created_at));
          if (decision === 'local' || cmp > 0) {
            sqlite.prepare(`
              UPDATE verifications SET outcome = ?, accuracy_score = ?, timing_match = ?, actual_event = ?,
                feedback_tags_json = ?, user_notes = ?, updated_at = ?, deleted_at = ?, sync_seq = ?
              WHERE chart_id = ? AND owner_id = ?
            `).run(v.outcome, v.accuracyScore, v.timingMatch, v.actualEvent, tagsJson, v.userNotes, decision === 'local' ? now : v.updatedAt, v.deletedAt ?? null, nextSyncSeq(ownerId), key, ownerId);
            acceptedKeys.verifications.add(key);
          } else if (cmp === 0) {
            unchangedKeys.verifications.add(key);
          } else {
            serverWins.verifications.add(key);
          }
        }
      }

      // 4. AI Interpretations (clientUid idempotency)
      for (const item of req.changes.interpretations || []) {
        const parent = sqlite.prepare('SELECT deleted_at FROM readings WHERE chart_id = ? AND owner_id = ?').get(item.chartId, ownerId) as { deleted_at: string | null } | undefined;
        if (!parent || parent.deleted_at) continue;
        const dup = sqlite.prepare(`
          SELECT id FROM ai_interpretations
          WHERE owner_id = ? AND (client_uid = ? OR (chart_id = ? AND role = ? AND created_at = ?))
          LIMIT 1
        `).get(ownerId, item.clientUid, item.chartId, item.role, item.createdAt);
        if (dup) {
          unchangedKeys.interpretations.add(item.clientUid);
          continue;
        }
        const mappedSid = item.strategyVersion ? (versionToId.get(item.strategyVersion) ?? null) : null;
        sqlite.prepare(`
          INSERT INTO ai_interpretations (
            owner_id, client_uid, chart_id, role, content, provider_name, model,
            strategy_version_id, prompt_snapshot, usage_json, created_at, sync_seq
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(ownerId, item.clientUid, item.chartId, item.role, item.content, item.providerName, item.model, mappedSid, item.promptSnapshot ?? null, item.usage ? JSON.stringify(item.usage) : null, item.createdAt, nextSyncSeq(ownerId));
        acceptedKeys.interpretations.add(item.clientUid);
      }

      // 5. Personal AI Configs (encrypted API key sync; managed configs never enter)
      let activeConfigCount = Number((sqlite.prepare('SELECT COUNT(*) AS cnt FROM ai_configs WHERE owner_id = ? AND deleted_at IS NULL AND is_active = 1').get(ownerId) as { cnt: number }).cnt);
      for (const cfg of req.changes.aiConfigs || []) {
        const key = cfg.name;
        const decision = getDecision('aiConfigs', key);
        const existing = sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ? AND name = ?').get(ownerId, key) as Record<string, unknown> | undefined;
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
          sqlite.prepare(`
            INSERT INTO ai_configs (
              owner_id, name, provider, base_url, api_key, model, temperature, max_tokens,
              context_window, max_output_tokens, reasoning_effort, is_active, created_at, updated_at, deleted_at, sync_seq
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, ?, ?, ?, ?, ?)
          `).run(
            ownerId, key, cfg.provider, cfg.baseUrl, finalApiKey, cfg.model || preset.defaultModel,
            legacyTempNotNull ? 0.4 : null, cfg.contextWindow, cfg.reasoningEffort, activate,
            cfg.createdAt, cfg.updatedAt, cfg.deletedAt ?? null, nextSyncSeq(ownerId)
          );
          acceptedKeys.aiConfigs.add(key);
        } else if (decision === 'both') {
          const copyName = `${key.slice(0, 100)} (copy-${randomBytes(3).toString('hex')})`;
          sqlite.prepare(`
            INSERT INTO ai_configs (
              owner_id, name, provider, base_url, api_key, model, temperature, max_tokens,
              context_window, max_output_tokens, reasoning_effort, is_active, created_at, updated_at, deleted_at, sync_seq
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, 0, ?, ?, NULL, ?)
          `).run(
            ownerId, copyName, cfg.provider, cfg.baseUrl, finalApiKey, cfg.model || preset.defaultModel,
            legacyTempNotNull ? 0.4 : null, cfg.contextWindow, cfg.reasoningEffort,
            cfg.createdAt, now, nextSyncSeq(ownerId)
          );
          duplicatedCount.aiConfigs += 1;
          serverWins.aiConfigs.add(key);
        } else {
          const cmp = compareIsoTime(cfg.updatedAt, String(existing.updated_at || existing.created_at));
          const tombstoneTie = cmp === 0 && Boolean(cfg.deletedAt) && !existing.deleted_at;
          if (decision === 'local' || cmp > 0 || tombstoneTie) {
            sqlite.prepare(`
              UPDATE ai_configs SET provider = ?, base_url = ?, api_key = ?, model = ?, context_window = ?,
                reasoning_effort = ?, is_active = ?, updated_at = ?, deleted_at = ?, sync_seq = ?
              WHERE id = ? AND owner_id = ?
            `).run(
              cfg.provider, cfg.baseUrl, finalApiKey, cfg.model, cfg.contextWindow, cfg.reasoningEffort,
              cfg.deletedAt ? 0 : Number(existing.is_active), decision === 'local' ? now : cfg.updatedAt,
              cfg.deletedAt ?? null, nextSyncSeq(ownerId), Number(existing.id), ownerId
            );
            acceptedKeys.aiConfigs.add(key);
          } else if (cmp === 0 && Boolean(cfg.deletedAt) === Boolean(existing.deleted_at)) {
            unchangedKeys.aiConfigs.add(key);
          } else {
            serverWins.aiConfigs.add(key);
          }
        }
      }

      // Compute pull delta after req.cursor (excluding records we just accepted unchanged from this client, while including serverWins & newly created 'both' copies!)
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
        report: {
          pushed,
          pulled,
          merged: pushed + pulled,
          conflictCount,
          unchangedCount,
          idempotent: pushed === 0 && pulled === 0,
          byEntity
        },
        strategyDeployment: strategyRepo.getStrategyDeployment(ownerId)
      };
    });

  return { getPreflight, pushPull };
}
