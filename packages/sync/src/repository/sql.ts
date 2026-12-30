import type {
  SyncAiConfigPayload,
  SyncEntityType,
  SyncInterpretationPayload,
  SyncReadingPayload,
  SyncStrategyPayload,
  SyncTombstone,
  SyncVerificationPayload
} from '@yijing/contracts';
import { isLegacyLocalRuleProvider } from '@yijing/contracts';
import {
  createDefaultSyncState,
  sanitizeAiConfigsForExport,
  type DeleteReadingOptions,
  type DirtyChangeEntry,
  type ExportSnapshotOptions,
  type ListReadingsOptions,
  type LocalRepository,
  type LocalSnapshot,
  type LocalSyncState,
  type LocalSyncTargetConfig,
  type WriteEntityOptions
} from './types.js';

export type SqlParam = string | number | null | Uint8Array;

export interface SqlExecuteResult {
  changes?: number;
  lastInsertRowid?: number | bigint;
}

/**
 * Thin cross-platform SQLite executor contract compatible with Tauri `tauri-plugin-sql`,
 * Capacitor `@capacitor-community/sqlite`, and Node 22 `node:sqlite`.
 */
export interface SqlExecutor {
  query<T = Record<string, unknown>>(sql: string, params?: readonly SqlParam[]): Promise<T[]> | T[];
  execute(sql: string, params?: readonly SqlParam[]): Promise<SqlExecuteResult | void> | SqlExecuteResult | void;
  transaction?<T>(fn: (tx?: SqlExecutor) => Promise<T>): Promise<T>;
}

export interface SqlRepositoryOptions {
  ownerId?: string;
  deviceId?: string;
}

/**
 * Idempotent SQLite DDL statements for `@yijing/sync` local repository tables.
 */
export const SQL_SCHEMA_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS sync_readings (
    owner_id TEXT NOT NULL,
    chart_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT,
    cleared INTEGER NOT NULL DEFAULT 0,
    sync_seq INTEGER,
    mode TEXT NOT NULL,
    method TEXT NOT NULL,
    question TEXT NOT NULL,
    category_id TEXT NOT NULL,
    category_name TEXT NOT NULL,
    ben_name TEXT NOT NULL,
    bian_name TEXT NOT NULL,
    rule_summary TEXT NOT NULL,
    strategy_version INTEGER,
    starred INTEGER NOT NULL DEFAULT 0,
    tags_json TEXT NOT NULL DEFAULT '[]',
    remind_at TEXT,
    chart_json TEXT NOT NULL,
    PRIMARY KEY (owner_id, chart_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sync_readings_updated ON sync_readings (owner_id, updated_at)`,
  `CREATE INDEX IF NOT EXISTS idx_sync_readings_created ON sync_readings (owner_id, created_at DESC, chart_id ASC)`,
  `CREATE TABLE IF NOT EXISTS sync_verifications (
    owner_id TEXT NOT NULL,
    chart_id TEXT NOT NULL,
    outcome TEXT NOT NULL,
    accuracy_score INTEGER,
    timing_match TEXT NOT NULL,
    actual_event TEXT NOT NULL,
    feedback_tags_json TEXT NOT NULL,
    user_notes TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT,
    sync_seq INTEGER,
    PRIMARY KEY (owner_id, chart_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sync_verifications_updated ON sync_verifications (owner_id, updated_at DESC)`,
  `CREATE TABLE IF NOT EXISTS sync_interpretations (
    owner_id TEXT NOT NULL,
    client_uid TEXT NOT NULL,
    chart_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    provider_name TEXT NOT NULL,
    model TEXT NOT NULL,
    strategy_version INTEGER,
    prompt_snapshot TEXT,
    usage_json TEXT,
    created_at TEXT NOT NULL,
    sync_seq INTEGER,
    PRIMARY KEY (owner_id, client_uid)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sync_interps_chart ON sync_interpretations (owner_id, chart_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS sync_strategies (
    owner_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    name TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 0,
    config_json TEXT NOT NULL,
    change_summary TEXT NOT NULL,
    rationale TEXT NOT NULL,
    evidence_chart_ids_json TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    sync_seq INTEGER,
    PRIMARY KEY (owner_id, version)
  )`,
  `CREATE TABLE IF NOT EXISTS sync_ai_configs (
    owner_id TEXT NOT NULL,
    name TEXT NOT NULL,
    provider TEXT NOT NULL,
    base_url TEXT NOT NULL,
    api_key TEXT,
    has_api_key INTEGER NOT NULL DEFAULT 0,
    model TEXT NOT NULL,
    context_window INTEGER NOT NULL,
    reasoning_effort TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT,
    sync_seq INTEGER,
    PRIMARY KEY (owner_id, name)
  )`,
  `CREATE TABLE IF NOT EXISTS sync_tombstones (
    owner_id TEXT NOT NULL,
    entity TEXT NOT NULL,
    entity_key TEXT NOT NULL,
    deleted_at TEXT NOT NULL,
    sync_seq INTEGER,
    cleared INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (owner_id, entity, entity_key)
  )`,
  `CREATE TABLE IF NOT EXISTS sync_state (
    owner_id TEXT NOT NULL PRIMARY KEY,
    cursor INTEGER NOT NULL DEFAULT 0,
    device_id TEXT NOT NULL,
    last_synced_at TEXT,
    target_config_json TEXT,
    cloud_watermarks_json TEXT NOT NULL DEFAULT '{}',
    cloud_target_key TEXT,
    cursor_server_url TEXT,
    applied_deployment_revision INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sync_dirty_changes (
    owner_id TEXT NOT NULL,
    entity TEXT NOT NULL,
    entity_key TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (owner_id, entity, entity_key)
  )`
];

interface ReadingRow {
  chart_id: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  cleared: number;
  sync_seq: number | null;
  mode: SyncReadingPayload['mode'];
  method: SyncReadingPayload['method'];
  question: string;
  category_id: SyncReadingPayload['categoryId'];
  category_name: string;
  ben_name: string;
  bian_name: string;
  rule_summary: string;
  strategy_version: number | null;
  starred: number;
  tags_json: string;
  remind_at: string | null;
  chart_json: string;
}

/**
 * Column subset read when a `search` filter is active, so non-page rows never JSON.parse `chart_json`.
 */
type ReadingSearchRow = Pick<
  ReadingRow,
  'chart_id' | 'question' | 'ben_name' | 'bian_name' | 'category_name' | 'rule_summary'
>;

/**
 * Maximum number of bound variables per `IN (...)` batch, staying below legacy SQLite's 999 limit.
 */
const READING_PAGE_FETCH_CHUNK = 500;

interface VerificationRow {
  chart_id: string;
  outcome: SyncVerificationPayload['outcome'];
  accuracy_score: number | null;
  timing_match: SyncVerificationPayload['timingMatch'];
  actual_event: string;
  feedback_tags_json: string;
  user_notes: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  sync_seq: number | null;
}

interface InterpretationRow {
  client_uid: string;
  chart_id: string;
  role: SyncInterpretationPayload['role'];
  content: string;
  provider_name: string;
  model: string;
  strategy_version: number | null;
  prompt_snapshot: string | null;
  usage_json: string | null;
  created_at: string;
  sync_seq: number | null;
}

interface StrategyRow {
  version: number;
  name: string;
  is_active: number;
  config_json: string;
  change_summary: string;
  rationale: string;
  evidence_chart_ids_json: string;
  created_by: string;
  created_at: string;
  updated_at: string;
  sync_seq: number | null;
}

interface AiConfigRow {
  name: string;
  provider: SyncAiConfigPayload['provider'];
  base_url: string;
  api_key: string | null;
  has_api_key: number;
  model: string;
  context_window: number;
  reasoning_effort: SyncAiConfigPayload['reasoningEffort'];
  is_active: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  sync_seq: number | null;
}

interface TombstoneRow {
  entity: SyncEntityType;
  entity_key: string;
  deleted_at: string;
  sync_seq: number | null;
  cleared: number;
}

interface SyncStateRow {
  cursor: number;
  device_id: string;
  last_synced_at: string | null;
  target_config_json: string | null;
  cloud_watermarks_json: string;
  cloud_target_key: string | null;
  cursor_server_url: string | null;
  applied_deployment_revision: number;
}

interface DirtyRow {
  entity: SyncEntityType;
  entity_key: string;
  updated_at: string;
  deleted: number;
}

/**
 * SQLite-backed `LocalRepository` using an injected cross-platform `SqlExecutor`.
 */
export class SqlLocalRepository implements LocalRepository {
  readonly ownerId: string;
  private executor: SqlExecutor;
  private readonly initialDeviceId?: string;
  private inTransaction = false;
  private txChain: Promise<unknown> = Promise.resolve();

  constructor(executor: SqlExecutor, options: SqlRepositoryOptions = {}) {
    this.executor = executor;
    this.ownerId = options.ownerId ?? 'local';
    this.initialDeviceId = options.deviceId;
  }

  /**
   * Create all required tables and indexes idempotently and ensure a sync_state row exists.
   */
  async initSchema(): Promise<void> {
    for (const ddl of SQL_SCHEMA_DDL) {
      await this.executor.execute(ddl);
    }
    const columns = await this.executor.query<{ name: string }>('PRAGMA table_info(sync_state)');
    const columnNames = new Set(columns.map((col) => col.name));
    if (!columnNames.has('cloud_target_key')) {
      await this.executor.execute('ALTER TABLE sync_state ADD COLUMN cloud_target_key TEXT');
    }
    if (!columnNames.has('cursor_server_url')) {
      await this.executor.execute('ALTER TABLE sync_state ADD COLUMN cursor_server_url TEXT');
    }
    const readingColumns = await this.executor.query<{ name: string }>('PRAGMA table_info(sync_readings)');
    const readingColumnNames = new Set(readingColumns.map((col) => col.name));
    if (!readingColumnNames.has('starred')) {
      await this.executor.execute('ALTER TABLE sync_readings ADD COLUMN starred INTEGER NOT NULL DEFAULT 0');
    }
    if (!readingColumnNames.has('tags_json')) {
      await this.executor.execute("ALTER TABLE sync_readings ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]'");
    }
    if (!readingColumnNames.has('remind_at')) {
      await this.executor.execute('ALTER TABLE sync_readings ADD COLUMN remind_at TEXT');
    }
    const existing = await this.executor.query<SyncStateRow>(
      'SELECT cursor, device_id, last_synced_at, target_config_json, cloud_watermarks_json, cloud_target_key, cursor_server_url, applied_deployment_revision FROM sync_state WHERE owner_id = ?',
      [this.ownerId]
    );
    if (existing.length === 0) {
      const def = createDefaultSyncState(this.initialDeviceId);
      await this.executor.execute(
        `INSERT INTO sync_state (owner_id, cursor, device_id, last_synced_at, target_config_json, cloud_watermarks_json, cloud_target_key, cursor_server_url, applied_deployment_revision, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [this.ownerId, def.cursor, def.deviceId, def.lastSyncedAt, null, '{}', null, null, 0, new Date().toISOString()]
      );
    }
  }

  async init(): Promise<void> {
    await this.initSchema();
  }

  async clearAll(): Promise<void> {
    const state = await this.getSyncState();
    await this.transaction(async (txRepo) => {
      const repo = txRepo as SqlLocalRepository;
      for (const table of [
        'sync_readings',
        'sync_verifications',
        'sync_interpretations',
        'sync_strategies',
        'sync_ai_configs',
        'sync_tombstones',
        'sync_dirty_changes'
      ]) {
        await repo.executor.execute(`DELETE FROM ${table} WHERE owner_id = ?`, [repo.ownerId]);
      }
      await repo.executor.execute(
        `UPDATE sync_state
         SET cursor = 0, last_synced_at = NULL, target_config_json = NULL, cloud_watermarks_json = '{}',
             cloud_target_key = NULL, cursor_server_url = NULL, applied_deployment_revision = 0, updated_at = ?
         WHERE owner_id = ?`,
        [new Date().toISOString(), repo.ownerId]
      );
    });
    if (!state.deviceId) await this.initSchema();
  }

  private mapReading(row: ReadingRow): SyncReadingPayload {
    return {
      chartId: row.chart_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      deletedAt: row.deleted_at,
      ...(row.cleared ? { cleared: true } : {}),
      ...(row.sync_seq !== null ? { syncSeq: row.sync_seq } : {}),
      mode: row.mode,
      method: row.method,
      question: row.question,
      categoryId: row.category_id,
      categoryName: row.category_name,
      benName: row.ben_name,
      bianName: row.bian_name,
      ruleSummary: row.rule_summary,
      ...(row.strategy_version !== null ? { strategyVersion: row.strategy_version } : {}),
      ...(row.starred ? { starred: true } : { starred: false }),
      tags: row.tags_json && row.tags_json !== '[]' ? (JSON.parse(row.tags_json) as string[]) : [],
      remindAt: row.remind_at ?? null,
      chart: JSON.parse(row.chart_json) as Record<string, unknown>
    };
  }

  private mapVerification(row: VerificationRow): SyncVerificationPayload {
    return {
      chartId: row.chart_id,
      outcome: row.outcome,
      accuracyScore: row.accuracy_score,
      timingMatch: row.timing_match,
      actualEvent: row.actual_event,
      feedbackTags: JSON.parse(row.feedback_tags_json) as string[],
      userNotes: row.user_notes,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      deletedAt: row.deleted_at,
      ...(row.sync_seq !== null ? { syncSeq: row.sync_seq } : {})
    };
  }

  private mapInterpretation(row: InterpretationRow): SyncInterpretationPayload {
    return {
      clientUid: row.client_uid,
      chartId: row.chart_id,
      role: row.role,
      content: row.content,
      providerName: row.provider_name,
      model: row.model,
      ...(row.strategy_version !== null ? { strategyVersion: row.strategy_version } : {}),
      promptSnapshot: row.prompt_snapshot,
      usage: row.usage_json ? (JSON.parse(row.usage_json) as SyncInterpretationPayload['usage']) : null,
      createdAt: row.created_at,
      ...(row.sync_seq !== null ? { syncSeq: row.sync_seq } : {})
    };
  }

  private mapStrategy(row: StrategyRow): SyncStrategyPayload {
    return {
      version: row.version,
      name: row.name,
      isActive: Boolean(row.is_active),
      config: JSON.parse(row.config_json) as SyncStrategyPayload['config'],
      changeSummary: row.change_summary,
      rationale: row.rationale,
      evidenceChartIds: JSON.parse(row.evidence_chart_ids_json) as string[],
      createdBy: row.created_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      ...(row.sync_seq !== null ? { syncSeq: row.sync_seq } : {})
    };
  }

  private mapAiConfig(row: AiConfigRow): SyncAiConfigPayload {
    return {
      name: row.name,
      provider: row.provider,
      baseUrl: row.base_url,
      ...(row.api_key !== null ? { apiKey: row.api_key } : {}),
      hasApiKey: Boolean(row.has_api_key),
      model: row.model,
      contextWindow: row.context_window,
      reasoningEffort: row.reasoning_effort,
      isActive: Boolean(row.is_active),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      deletedAt: row.deleted_at,
      ...(row.sync_seq !== null ? { syncSeq: row.sync_seq } : {})
    };
  }

  /**
   * List local readings with SQL-pushed filtering and pagination.
   * Rows outside the requested page are never materialized, so their `chart_json` is never parsed;
   * ordering is `createdAt DESC, chartId ASC` so offset paging stays stable across pages.
   * A `search` keyword is matched against lightweight text columns first and only the matching
   * page is fetched in full, keeping the exact JS `includes` semantics of the other drivers.
   *
   * @param options Include-deleted / mode / category / search filters and optional limit + offset.
   * @returns Matching reading payloads ordered by `createdAt DESC, chartId ASC`.
   */
  async listReadings(options: ListReadingsOptions = {}): Promise<SyncReadingPayload[]> {
    const clauses = ['r.owner_id = ?'];
    const params: SqlParam[] = [this.ownerId];
    if (!options.includeDeleted) clauses.push('r.deleted_at IS NULL');
    if (options.mode) {
      clauses.push('r.mode = ?');
      params.push(options.mode);
    }
    if (options.categoryId) {
      clauses.push('r.category_id = ?');
      params.push(options.categoryId);
    }
    if (options.starred !== undefined) {
      clauses.push('r.starred = ?');
      params.push(options.starred ? 1 : 0);
    }
    if (options.from) {
      clauses.push('substr(r.created_at, 1, 10) >= ?');
      params.push(options.from);
    }
    if (options.to) {
      clauses.push('substr(r.created_at, 1, 10) <= ?');
      params.push(options.to);
    }
    let joinSql = '';
    if (options.dueRemindOnly) {
      const now = new Date();
      const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      joinSql = 'LEFT JOIN sync_verifications v ON v.owner_id = r.owner_id AND v.chart_id = r.chart_id AND v.deleted_at IS NULL';
      clauses.push("r.remind_at IS NOT NULL AND r.remind_at <= ? AND (v.outcome IS NULL OR v.outcome = 'pending')");
      params.push(today);
    }
    const where = clauses.join(' AND ');
    const orderBy = 'ORDER BY r.created_at DESC, r.chart_id ASC';
    const kw = options.search?.trim().toLowerCase() ?? '';
    const tagFilter = options.tag?.trim() ?? '';
    const offset = Math.max(0, Math.floor(options.offset ?? 0));
    const limit = options.limit === undefined ? undefined : Math.max(0, Math.floor(options.limit));

    if (!kw && !tagFilter) {
      const paged = limit !== undefined || offset > 0;
      const pageParams: SqlParam[] = [...params];
      if (paged) pageParams.push(limit ?? -1, offset);
      const rows = await this.executor.query<ReadingRow>(
        `SELECT r.* FROM sync_readings r ${joinSql} WHERE ${where} ${orderBy}${paged ? ' LIMIT ? OFFSET ?' : ''}`,
        pageParams
      );
      return rows.map((row) => this.mapReading(row));
    }

    // Search/tag filtering runs on lightweight columns first so non-page rows never JSON.parse chart_json.
    const candidates = await this.executor.query<ReadingSearchRow & { tags_json: string }>(
      `SELECT r.chart_id, r.question, r.ben_name, r.bian_name, r.category_name, r.rule_summary, r.tags_json
       FROM sync_readings r ${joinSql} WHERE ${where} ${orderBy}`,
      params
    );
    const matchedIds: string[] = [];
    for (const row of candidates) {
      if (tagFilter) {
        const tags = row.tags_json && row.tags_json !== '[]' ? (JSON.parse(row.tags_json) as string[]) : [];
        if (!tags.includes(tagFilter)) continue;
      }
      if (kw) {
        const hay = `${row.chart_id} ${row.question} ${row.ben_name} ${row.bian_name} ${row.category_name} ${row.rule_summary}`.toLowerCase();
        if (!hay.includes(kw)) continue;
      }
      matchedIds.push(row.chart_id);
    }
    const pageIds = matchedIds.slice(offset, limit === undefined ? undefined : offset + limit);
    if (pageIds.length === 0) return [];

    const rowsById = new Map<string, ReadingRow>();
    for (let i = 0; i < pageIds.length; i += READING_PAGE_FETCH_CHUNK) {
      const chunk = pageIds.slice(i, i + READING_PAGE_FETCH_CHUNK);
      const placeholders = chunk.map(() => '?').join(', ');
      const rows = await this.executor.query<ReadingRow>(
        `SELECT * FROM sync_readings WHERE owner_id = ? AND chart_id IN (${placeholders})`,
        [this.ownerId, ...chunk]
      );
      for (const row of rows) rowsById.set(row.chart_id, row);
    }
    const matched: SyncReadingPayload[] = [];
    for (const chartId of pageIds) {
      const row = rowsById.get(chartId);
      if (row) matched.push(this.mapReading(row));
    }
    return matched;
  }

  async getReading(chartId: string): Promise<SyncReadingPayload | null> {
    const rows = await this.executor.query<ReadingRow>(
      'SELECT * FROM sync_readings WHERE owner_id = ? AND chart_id = ?',
      [this.ownerId, chartId]
    );
    return rows[0] ? this.mapReading(rows[0]) : null;
  }

  async upsertReading(reading: SyncReadingPayload, options: WriteEntityOptions = {}): Promise<SyncReadingPayload> {
    await this.executor.execute(
      `INSERT INTO sync_readings (
        owner_id, chart_id, created_at, updated_at, deleted_at, cleared, sync_seq,
        mode, method, question, category_id, category_name, ben_name, bian_name,
        rule_summary, strategy_version, starred, tags_json, remind_at, chart_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(owner_id, chart_id) DO UPDATE SET
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        deleted_at = excluded.deleted_at,
        cleared = excluded.cleared,
        sync_seq = excluded.sync_seq,
        mode = excluded.mode,
        method = excluded.method,
        question = excluded.question,
        category_id = excluded.category_id,
        category_name = excluded.category_name,
        ben_name = excluded.ben_name,
        bian_name = excluded.bian_name,
        rule_summary = excluded.rule_summary,
        strategy_version = excluded.strategy_version,
        starred = excluded.starred,
        tags_json = excluded.tags_json,
        remind_at = excluded.remind_at,
        chart_json = excluded.chart_json`,
      [
        this.ownerId,
        reading.chartId,
        reading.createdAt,
        reading.updatedAt,
        reading.deletedAt ?? null,
        reading.cleared ? 1 : 0,
        reading.syncSeq ?? null,
        reading.mode,
        reading.method,
        reading.question,
        reading.categoryId,
        reading.categoryName,
        reading.benName,
        reading.bianName,
        reading.ruleSummary,
        reading.strategyVersion ?? null,
        reading.starred ? 1 : 0,
        JSON.stringify(reading.tags ?? []),
        reading.remindAt ?? null,
        JSON.stringify(reading.chart)
      ]
    );
    if (reading.deletedAt) {
      await this.upsertTombstone(
        {
          entity: 'readings',
          key: reading.chartId,
          deletedAt: reading.deletedAt,
          ...(reading.syncSeq !== undefined ? { syncSeq: reading.syncSeq } : {}),
          ...(reading.cleared ? { cleared: true } : {})
        },
        { markDirty: false }
      );
    } else {
      await this.executor.execute(
        'DELETE FROM sync_tombstones WHERE owner_id = ? AND entity = ? AND entity_key = ?',
        [this.ownerId, 'readings', reading.chartId]
      );
    }
    if (options.markDirty !== false) {
      await this.markDirty({
        entity: 'readings',
        key: reading.chartId,
        updatedAt: reading.updatedAt,
        deleted: Boolean(reading.deletedAt)
      });
    }
    return structuredClone(reading);
  }

  async deleteReading(
    chartId: string,
    deletedAt = new Date().toISOString(),
    options: DeleteReadingOptions = {}
  ): Promise<boolean> {
    const existing = await this.getReading(chartId);
    const markDirty = options.markDirty !== false;

    if (options.cleared) {
      await this.transaction(async (txRepo) => {
        const repo = txRepo as SqlLocalRepository;
        await repo.executor.execute(
          "DELETE FROM sync_dirty_changes WHERE owner_id = ? AND entity = 'interpretations' AND entity_key IN (SELECT client_uid FROM sync_interpretations WHERE owner_id = ? AND chart_id = ?)",
          [repo.ownerId, repo.ownerId, chartId]
        );
        await repo.executor.execute(
          "DELETE FROM sync_dirty_changes WHERE owner_id = ? AND ((entity = 'readings' AND entity_key = ?) OR (entity = 'verifications' AND entity_key = ?))",
          [repo.ownerId, chartId, chartId]
        );
        await repo.executor.execute('DELETE FROM sync_readings WHERE owner_id = ? AND chart_id = ?', [repo.ownerId, chartId]);
        await repo.executor.execute('DELETE FROM sync_verifications WHERE owner_id = ? AND chart_id = ?', [repo.ownerId, chartId]);
        await repo.executor.execute('DELETE FROM sync_interpretations WHERE owner_id = ? AND chart_id = ?', [repo.ownerId, chartId]);
        await repo.upsertTombstone({ entity: 'readings', key: chartId, deletedAt, cleared: true }, { markDirty });
      });
      return Boolean(existing);
    }

    if (!existing) return false;
    await this.transaction(async (txRepo) => {
      const repo = txRepo as SqlLocalRepository;
      await repo.executor.execute(
        'UPDATE sync_readings SET deleted_at = ?, updated_at = ? WHERE owner_id = ? AND chart_id = ?',
        [deletedAt, deletedAt, repo.ownerId, chartId]
      );
      await repo.upsertTombstone({ entity: 'readings', key: chartId, deletedAt }, { markDirty });
      const verification = await repo.getVerification(chartId);
      if (verification && !verification.deletedAt) {
        await repo.executor.execute(
          'UPDATE sync_verifications SET deleted_at = ?, updated_at = ? WHERE owner_id = ? AND chart_id = ?',
          [deletedAt, deletedAt, repo.ownerId, chartId]
        );
        await repo.upsertTombstone({ entity: 'verifications', key: chartId, deletedAt }, { markDirty });
      }
    });
    return true;
  }

  async listVerifications(options: { includeDeleted?: boolean } = {}): Promise<SyncVerificationPayload[]> {
    const sql = options.includeDeleted
      ? 'SELECT * FROM sync_verifications WHERE owner_id = ? ORDER BY updated_at DESC'
      : 'SELECT * FROM sync_verifications WHERE owner_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC';
    const rows = await this.executor.query<VerificationRow>(sql, [this.ownerId]);
    return rows.map((row) => this.mapVerification(row));
  }

  async getVerification(chartId: string): Promise<SyncVerificationPayload | null> {
    const rows = await this.executor.query<VerificationRow>(
      'SELECT * FROM sync_verifications WHERE owner_id = ? AND chart_id = ?',
      [this.ownerId, chartId]
    );
    return rows[0] ? this.mapVerification(rows[0]) : null;
  }

  async upsertVerification(
    verification: SyncVerificationPayload,
    options: WriteEntityOptions = {}
  ): Promise<SyncVerificationPayload> {
    await this.executor.execute(
      `INSERT INTO sync_verifications (
        owner_id, chart_id, outcome, accuracy_score, timing_match, actual_event,
        feedback_tags_json, user_notes, created_at, updated_at, deleted_at, sync_seq
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(owner_id, chart_id) DO UPDATE SET
        outcome = excluded.outcome,
        accuracy_score = excluded.accuracy_score,
        timing_match = excluded.timing_match,
        actual_event = excluded.actual_event,
        feedback_tags_json = excluded.feedback_tags_json,
        user_notes = excluded.user_notes,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        deleted_at = excluded.deleted_at,
        sync_seq = excluded.sync_seq`,
      [
        this.ownerId,
        verification.chartId,
        verification.outcome,
        verification.accuracyScore,
        verification.timingMatch,
        verification.actualEvent,
        JSON.stringify(verification.feedbackTags),
        verification.userNotes,
        verification.createdAt,
        verification.updatedAt,
        verification.deletedAt ?? null,
        verification.syncSeq ?? null
      ]
    );
    if (verification.deletedAt) {
      await this.upsertTombstone(
        {
          entity: 'verifications',
          key: verification.chartId,
          deletedAt: verification.deletedAt,
          ...(verification.syncSeq !== undefined ? { syncSeq: verification.syncSeq } : {})
        },
        { markDirty: false }
      );
    } else {
      await this.executor.execute(
        'DELETE FROM sync_tombstones WHERE owner_id = ? AND entity = ? AND entity_key = ?',
        [this.ownerId, 'verifications', verification.chartId]
      );
    }
    if (options.markDirty !== false) {
      await this.markDirty({
        entity: 'verifications',
        key: verification.chartId,
        updatedAt: verification.updatedAt,
        deleted: Boolean(verification.deletedAt)
      });
    }
    return structuredClone(verification);
  }

  async deleteVerification(
    chartId: string,
    deletedAt = new Date().toISOString(),
    options: WriteEntityOptions = {}
  ): Promise<boolean> {
    const existing = await this.getVerification(chartId);
    if (!existing) return false;
    await this.executor.execute(
      'UPDATE sync_verifications SET deleted_at = ?, updated_at = ? WHERE owner_id = ? AND chart_id = ?',
      [deletedAt, deletedAt, this.ownerId, chartId]
    );
    await this.upsertTombstone({ entity: 'verifications', key: chartId, deletedAt }, { markDirty: options.markDirty !== false });
    return true;
  }

  async listInterpretations(chartId?: string): Promise<SyncInterpretationPayload[]> {
    const rows = chartId
      ? await this.executor.query<InterpretationRow>(
        'SELECT * FROM sync_interpretations WHERE owner_id = ? AND chart_id = ? ORDER BY created_at ASC, client_uid ASC',
        [this.ownerId, chartId]
      )
      : await this.executor.query<InterpretationRow>(
        'SELECT * FROM sync_interpretations WHERE owner_id = ? ORDER BY created_at ASC, client_uid ASC',
        [this.ownerId]
      );
    return rows.map((row) => this.mapInterpretation(row));
  }

  async getInterpretation(clientUid: string): Promise<SyncInterpretationPayload | null> {
    const rows = await this.executor.query<InterpretationRow>(
      'SELECT * FROM sync_interpretations WHERE owner_id = ? AND client_uid = ?',
      [this.ownerId, clientUid]
    );
    return rows[0] ? this.mapInterpretation(rows[0]) : null;
  }

  async upsertInterpretation(
    interpretation: SyncInterpretationPayload,
    options: WriteEntityOptions = {}
  ): Promise<SyncInterpretationPayload> {
    await this.executor.execute(
      `INSERT INTO sync_interpretations (
        owner_id, client_uid, chart_id, role, content, provider_name, model,
        strategy_version, prompt_snapshot, usage_json, created_at, sync_seq
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(owner_id, client_uid) DO UPDATE SET
        chart_id = excluded.chart_id,
        role = excluded.role,
        content = excluded.content,
        provider_name = excluded.provider_name,
        model = excluded.model,
        strategy_version = excluded.strategy_version,
        prompt_snapshot = excluded.prompt_snapshot,
        usage_json = excluded.usage_json,
        created_at = excluded.created_at,
        sync_seq = excluded.sync_seq`,
      [
        this.ownerId,
        interpretation.clientUid,
        interpretation.chartId,
        interpretation.role,
        interpretation.content,
        interpretation.providerName,
        interpretation.model,
        interpretation.strategyVersion ?? null,
        interpretation.promptSnapshot ?? null,
        interpretation.usage ? JSON.stringify(interpretation.usage) : null,
        interpretation.createdAt,
        interpretation.syncSeq ?? null
      ]
    );
    if (options.markDirty !== false) {
      await this.markDirty({
        entity: 'interpretations',
        key: interpretation.clientUid,
        updatedAt: interpretation.createdAt,
        deleted: false
      });
    }
    return structuredClone(interpretation);
  }

  async deleteInterpretationsByChart(chartId: string): Promise<number> {
    await this.executor.execute(
      "DELETE FROM sync_dirty_changes WHERE owner_id = ? AND entity = 'interpretations' AND entity_key IN (SELECT client_uid FROM sync_interpretations WHERE owner_id = ? AND chart_id = ?)",
      [this.ownerId, this.ownerId, chartId]
    );
    const res = await this.executor.execute(
      'DELETE FROM sync_interpretations WHERE owner_id = ? AND chart_id = ?',
      [this.ownerId, chartId]
    );
    return res?.changes ?? 0;
  }

  async listStrategies(): Promise<SyncStrategyPayload[]> {
    const rows = await this.executor.query<StrategyRow>(
      'SELECT * FROM sync_strategies WHERE owner_id = ? ORDER BY version ASC',
      [this.ownerId]
    );
    return rows.map((row) => this.mapStrategy(row));
  }

  async getStrategy(version: number): Promise<SyncStrategyPayload | null> {
    const rows = await this.executor.query<StrategyRow>(
      'SELECT * FROM sync_strategies WHERE owner_id = ? AND version = ?',
      [this.ownerId, version]
    );
    return rows[0] ? this.mapStrategy(rows[0]) : null;
  }

  async upsertStrategy(strategy: SyncStrategyPayload, options: WriteEntityOptions = {}): Promise<SyncStrategyPayload> {
    await this.executor.execute(
      `INSERT INTO sync_strategies (
        owner_id, version, name, is_active, config_json, change_summary, rationale,
        evidence_chart_ids_json, created_by, created_at, updated_at, sync_seq
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(owner_id, version) DO UPDATE SET
        name = excluded.name,
        is_active = excluded.is_active,
        config_json = excluded.config_json,
        change_summary = excluded.change_summary,
        rationale = excluded.rationale,
        evidence_chart_ids_json = excluded.evidence_chart_ids_json,
        created_by = excluded.created_by,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        sync_seq = excluded.sync_seq`,
      [
        this.ownerId,
        strategy.version,
        strategy.name,
        strategy.isActive ? 1 : 0,
        JSON.stringify(strategy.config),
        strategy.changeSummary,
        strategy.rationale,
        JSON.stringify(strategy.evidenceChartIds),
        strategy.createdBy,
        strategy.createdAt,
        strategy.updatedAt,
        strategy.syncSeq ?? null
      ]
    );
    if (options.markDirty !== false) {
      await this.markDirty({
        entity: 'strategies',
        key: String(strategy.version),
        updatedAt: strategy.updatedAt,
        deleted: false
      });
    }
    return structuredClone(strategy);
  }

  async listAiConfigs(options: { includeDeleted?: boolean } = {}): Promise<SyncAiConfigPayload[]> {
    const sql = options.includeDeleted
      ? 'SELECT * FROM sync_ai_configs WHERE owner_id = ? ORDER BY is_active DESC, name ASC'
      : 'SELECT * FROM sync_ai_configs WHERE owner_id = ? AND deleted_at IS NULL ORDER BY is_active DESC, name ASC';
    const rows = await this.executor.query<AiConfigRow>(sql, [this.ownerId]);
    return rows.map((row) => this.mapAiConfig(row));
  }

  async getAiConfig(name: string): Promise<SyncAiConfigPayload | null> {
    const rows = await this.executor.query<AiConfigRow>(
      'SELECT * FROM sync_ai_configs WHERE owner_id = ? AND name = ?',
      [this.ownerId, name]
    );
    return rows[0] ? this.mapAiConfig(rows[0]) : null;
  }

  async upsertAiConfig(config: SyncAiConfigPayload, options: WriteEntityOptions = {}): Promise<SyncAiConfigPayload> {
    await this.executor.execute(
      `INSERT INTO sync_ai_configs (
        owner_id, name, provider, base_url, api_key, has_api_key, model,
        context_window, reasoning_effort, is_active, created_at, updated_at, deleted_at, sync_seq
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(owner_id, name) DO UPDATE SET
        provider = excluded.provider,
        base_url = excluded.base_url,
        api_key = excluded.api_key,
        has_api_key = excluded.has_api_key,
        model = excluded.model,
        context_window = excluded.context_window,
        reasoning_effort = excluded.reasoning_effort,
        is_active = excluded.is_active,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        deleted_at = excluded.deleted_at,
        sync_seq = excluded.sync_seq`,
      [
        this.ownerId,
        config.name,
        config.provider,
        config.baseUrl,
        config.apiKey ?? null,
        config.hasApiKey ? 1 : 0,
        config.model,
        config.contextWindow,
        config.reasoningEffort,
        config.isActive ? 1 : 0,
        config.createdAt,
        config.updatedAt,
        config.deletedAt ?? null,
        config.syncSeq ?? null
      ]
    );
    if (config.deletedAt) {
      await this.upsertTombstone(
        {
          entity: 'aiConfigs',
          key: config.name,
          deletedAt: config.deletedAt,
          ...(config.syncSeq !== undefined ? { syncSeq: config.syncSeq } : {})
        },
        { markDirty: false }
      );
    } else {
      await this.executor.execute(
        'DELETE FROM sync_tombstones WHERE owner_id = ? AND entity = ? AND entity_key = ?',
        [this.ownerId, 'aiConfigs', config.name]
      );
    }
    if (options.markDirty !== false) {
      await this.markDirty({
        entity: 'aiConfigs',
        key: config.name,
        updatedAt: config.updatedAt,
        deleted: Boolean(config.deletedAt)
      });
    }
    return structuredClone(config);
  }

  async deleteAiConfig(
    name: string,
    deletedAt = new Date().toISOString(),
    options: WriteEntityOptions = {}
  ): Promise<boolean> {
    const existing = await this.getAiConfig(name);
    if (!existing) return false;
    await this.executor.execute(
      'UPDATE sync_ai_configs SET is_active = 0, deleted_at = ?, updated_at = ? WHERE owner_id = ? AND name = ?',
      [deletedAt, deletedAt, this.ownerId, name]
    );
    await this.upsertTombstone({ entity: 'aiConfigs', key: name, deletedAt }, { markDirty: options.markDirty !== false });
    return true;
  }

  private mapTombstone(row: TombstoneRow): SyncTombstone {
    return {
      entity: row.entity,
      key: row.entity_key,
      deletedAt: row.deleted_at,
      ...(row.sync_seq !== null ? { syncSeq: row.sync_seq } : {}),
      ...(row.cleared ? { cleared: true } : {})
    };
  }

  /**
   * Load rows of one owner table for a set of keys using chunked `IN (...)` queries.
   *
   * @param table Hard-coded table name owned by this repository.
   * @param keyColumn Key column to match against `keys`.
   * @param keys Keys to load (duplicates allowed).
   * @returns Matching rows in unspecified order.
   */
  private async queryRowsByKeys<T>(table: string, keyColumn: string, keys: readonly string[]): Promise<T[]> {
    const unique = [...new Set(keys)];
    const rows: T[] = [];
    for (let i = 0; i < unique.length; i += READING_PAGE_FETCH_CHUNK) {
      const chunk = unique.slice(i, i + READING_PAGE_FETCH_CHUNK);
      const placeholders = chunk.map(() => '?').join(', ');
      const chunkRows = await this.executor.query<T>(
        `SELECT * FROM ${table} WHERE owner_id = ? AND ${keyColumn} IN (${placeholders})`,
        [this.ownerId, ...chunk]
      );
      rows.push(...chunkRows);
    }
    return rows;
  }

  async listTombstones(): Promise<SyncTombstone[]> {
    const rows = await this.executor.query<TombstoneRow>(
      'SELECT entity, entity_key, deleted_at, sync_seq, cleared FROM sync_tombstones WHERE owner_id = ? ORDER BY deleted_at ASC',
      [this.ownerId]
    );
    return rows.map((row) => this.mapTombstone(row));
  }

  async getTombstone(entity: SyncEntityType, key: string): Promise<SyncTombstone | null> {
    const rows = await this.executor.query<TombstoneRow>(
      'SELECT entity, entity_key, deleted_at, sync_seq, cleared FROM sync_tombstones WHERE owner_id = ? AND entity = ? AND entity_key = ?',
      [this.ownerId, entity, key]
    );
    const row = rows[0];
    return row ? this.mapTombstone(row) : null;
  }

  async upsertTombstone(tombstone: SyncTombstone, options: WriteEntityOptions = {}): Promise<SyncTombstone> {
    await this.executor.execute(
      `INSERT INTO sync_tombstones (owner_id, entity, entity_key, deleted_at, sync_seq, cleared)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(owner_id, entity, entity_key) DO UPDATE SET
         deleted_at = excluded.deleted_at,
         sync_seq = excluded.sync_seq,
         cleared = MAX(sync_tombstones.cleared, excluded.cleared)`,
      [
        this.ownerId,
        tombstone.entity,
        tombstone.key,
        tombstone.deletedAt,
        tombstone.syncSeq ?? null,
        tombstone.cleared ? 1 : 0
      ]
    );
    if (options.markDirty !== false) {
      await this.markDirty({
        entity: tombstone.entity,
        key: tombstone.key,
        updatedAt: tombstone.deletedAt,
        deleted: true
      });
    }
    return (await this.getTombstone(tombstone.entity, tombstone.key)) ?? structuredClone(tombstone);
  }

  async getSyncState(): Promise<LocalSyncState> {
    const rows = await this.executor.query<SyncStateRow>(
      'SELECT cursor, device_id, last_synced_at, target_config_json, cloud_watermarks_json, cloud_target_key, cursor_server_url, applied_deployment_revision FROM sync_state WHERE owner_id = ?',
      [this.ownerId]
    );
    const row = rows[0];
    if (!row) {
      await this.initSchema();
      return this.getSyncState();
    }
    return {
      cursor: row.cursor,
      deviceId: row.device_id,
      lastSyncedAt: row.last_synced_at,
      targetConfig: row.target_config_json ? (JSON.parse(row.target_config_json) as LocalSyncTargetConfig) : null,
      cloudWatermarks: JSON.parse(row.cloud_watermarks_json || '{}') as Record<string, number>,
      cloudTargetKey: row.cloud_target_key ?? null,
      cursorServerUrl: row.cursor_server_url ?? null,
      appliedDeploymentRevision: row.applied_deployment_revision
    };
  }

  async updateSyncState(patch: Partial<LocalSyncState>): Promise<LocalSyncState> {
    const sets: string[] = [];
    const params: SqlParam[] = [];
    if (patch.cursor !== undefined) {
      sets.push('cursor = ?');
      params.push(patch.cursor);
    }
    if (patch.deviceId !== undefined) {
      sets.push('device_id = ?');
      params.push(patch.deviceId);
    }
    if (patch.lastSyncedAt !== undefined) {
      sets.push('last_synced_at = ?');
      params.push(patch.lastSyncedAt);
    }
    if (patch.targetConfig !== undefined) {
      sets.push('target_config_json = ?');
      params.push(patch.targetConfig ? JSON.stringify(patch.targetConfig) : null);
    }
    if (patch.cloudWatermarks !== undefined) {
      sets.push('cloud_watermarks_json = ?');
      params.push(JSON.stringify(patch.cloudWatermarks));
    }
    if (patch.cloudTargetKey !== undefined) {
      sets.push('cloud_target_key = ?');
      params.push(patch.cloudTargetKey);
    }
    if (patch.cursorServerUrl !== undefined) {
      sets.push('cursor_server_url = ?');
      params.push(patch.cursorServerUrl);
    }
    if (patch.appliedDeploymentRevision !== undefined) {
      sets.push('applied_deployment_revision = ?');
      params.push(patch.appliedDeploymentRevision);
    }
    if (sets.length > 0) {
      sets.push('updated_at = ?');
      params.push(new Date().toISOString(), this.ownerId);
      await this.executor.execute(
        `UPDATE sync_state SET ${sets.join(', ')} WHERE owner_id = ?`,
        params
      );
    }
    return this.getSyncState();
  }

  async listDirtyChanges(): Promise<DirtyChangeEntry[]> {
    const rows = await this.executor.query<DirtyRow>(
      'SELECT entity, entity_key, updated_at, deleted FROM sync_dirty_changes WHERE owner_id = ?',
      [this.ownerId]
    );
    return rows.map((row) => ({
      entity: row.entity,
      key: row.entity_key,
      updatedAt: row.updated_at,
      deleted: Boolean(row.deleted)
    }));
  }

  async markDirty(entry: DirtyChangeEntry): Promise<void> {
    await this.executor.execute(
      `INSERT INTO sync_dirty_changes (owner_id, entity, entity_key, updated_at, deleted)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(owner_id, entity, entity_key) DO UPDATE SET
         updated_at = excluded.updated_at,
         deleted = excluded.deleted`,
      [this.ownerId, entry.entity, entry.key, entry.updatedAt, entry.deleted ? 1 : 0]
    );
  }

  /**
   * Clear dirty-queue rows. With optimistic expectations, the matching entries are removed in one
   * OR-grouped DELETE per chunk instead of one statement per entry.
   *
   * @param entries Optional optimistic expectations; omit to clear the whole queue.
   */
  async clearDirtyChanges(
    entries?: ReadonlyArray<{
      entity: SyncEntityType;
      key: string;
      expectedUpdatedAt?: string;
      expectedDeleted?: boolean;
    }>
  ): Promise<void> {
    if (!entries) {
      await this.executor.execute('DELETE FROM sync_dirty_changes WHERE owner_id = ?', [this.ownerId]);
      return;
    }
    const CHUNK = 100;
    for (let i = 0; i < entries.length; i += CHUNK) {
      const groups: string[] = [];
      const params: SqlParam[] = [this.ownerId];
      for (const item of entries.slice(i, i + CHUNK)) {
        const parts = ['entity = ?', 'entity_key = ?'];
        params.push(item.entity, item.key);
        if (item.expectedUpdatedAt !== undefined) {
          parts.push('updated_at = ?');
          params.push(item.expectedUpdatedAt);
        }
        if (item.expectedDeleted !== undefined) {
          parts.push('deleted = ?');
          params.push(item.expectedDeleted ? 1 : 0);
        }
        groups.push(`(${parts.join(' AND ')})`);
      }
      await this.executor.execute(
        `DELETE FROM sync_dirty_changes WHERE owner_id = ? AND (${groups.join(' OR ')})`,
        params
      );
    }
  }

  async exportSnapshot(options: ExportSnapshotOptions = {}): Promise<LocalSnapshot> {
    const includeDeleted = options.includeDeleted ?? true;
    const includeAiKeys = options.includeAiKeys ?? false;
    const [readings, verifications, interpretations, strategies, rawAiConfigs, tombstones] = await Promise.all([
      this.listReadings({ includeDeleted }),
      this.listVerifications({ includeDeleted }),
      this.listInterpretations(),
      this.listStrategies(),
      this.listAiConfigs({ includeDeleted }),
      includeDeleted ? this.listTombstones() : Promise.resolve([])
    ]);
    return {
      changes: {
        readings,
        verifications,
        interpretations,
        strategies,
        aiConfigs: sanitizeAiConfigsForExport(
          rawAiConfigs.filter((cfg) => !isLegacyLocalRuleProvider(cfg.provider)),
          includeAiKeys
        )
      },
      tombstones
    };
  }

  /**
   * Export only the queued dirty entities plus tombstones for deleted entries, in dirty-queue order.
   * Each entity table is read with one chunked `IN (...)` query instead of one point query per entry,
   * so push preparation cost stays flat as the dirty queue grows.
   *
   * @param options Whether raw AI API keys are included.
   * @returns LocalSnapshot containing dirty changes and their tombstones.
   */
  async exportDirtyChanges(options: { includeAiKeys?: boolean } = {}): Promise<LocalSnapshot> {
    const includeAiKeys = options.includeAiKeys ?? false;
    const dirtyEntries = await this.listDirtyChanges();
    const keysFor = (entity: SyncEntityType): string[] =>
      dirtyEntries.filter((entry) => entry.entity === entity).map((entry) => entry.key);

    const [readingRows, verificationRows, interpretationRows, strategyRows, aiConfigRows] = await Promise.all([
      this.queryRowsByKeys<ReadingRow>('sync_readings', 'chart_id', keysFor('readings')),
      this.queryRowsByKeys<VerificationRow>('sync_verifications', 'chart_id', keysFor('verifications')),
      this.queryRowsByKeys<InterpretationRow>('sync_interpretations', 'client_uid', keysFor('interpretations')),
      this.queryRowsByKeys<StrategyRow>('sync_strategies', 'version', keysFor('strategies')),
      this.queryRowsByKeys<AiConfigRow>('sync_ai_configs', 'name', keysFor('aiConfigs'))
    ]);
    const readingByKey = new Map(readingRows.map((row) => [row.chart_id, this.mapReading(row)]));
    const verificationByKey = new Map(verificationRows.map((row) => [row.chart_id, this.mapVerification(row)]));
    const interpretationByKey = new Map(interpretationRows.map((row) => [row.client_uid, this.mapInterpretation(row)]));
    const strategyByKey = new Map(strategyRows.map((row) => [String(row.version), this.mapStrategy(row)]));
    const aiConfigByKey = new Map(
      aiConfigRows
        .map((row) => this.mapAiConfig(row))
        .filter((cfg) => !isLegacyLocalRuleProvider(cfg.provider))
        .map((cfg) => [cfg.name, cfg] as const)
    );

    // Tombstones are only exported for dirty entries that are themselves deletions.
    const tombstoneByKey = new Map<string, SyncTombstone>();
    const deletedKeysByEntity = new Map<SyncEntityType, string[]>();
    for (const entry of dirtyEntries) {
      if (!entry.deleted) continue;
      const keys = deletedKeysByEntity.get(entry.entity) ?? [];
      keys.push(entry.key);
      deletedKeysByEntity.set(entry.entity, keys);
    }
    const tombstoneRowGroups = await Promise.all(
      [...deletedKeysByEntity].map(async ([entity, keys]) => ({
        entity,
        rows: await this.queryRowsByKeys<TombstoneRow>('sync_tombstones', 'entity_key', keys)
      }))
    );
    for (const { entity, rows } of tombstoneRowGroups) {
      for (const row of rows) {
        if (row.entity !== entity) continue;
        tombstoneByKey.set(`${row.entity}:${row.entity_key}`, this.mapTombstone(row));
      }
    }

    const readings: SyncReadingPayload[] = [];
    const verifications: SyncVerificationPayload[] = [];
    const interpretations: SyncInterpretationPayload[] = [];
    const strategies: SyncStrategyPayload[] = [];
    const aiConfigs: SyncAiConfigPayload[] = [];
    const tombstones: SyncTombstone[] = [];

    for (const entry of dirtyEntries) {
      if (entry.deleted) {
        const tomb = tombstoneByKey.get(`${entry.entity}:${entry.key}`);
        if (tomb) tombstones.push(tomb);
      }
      if (entry.entity === 'readings') {
        const rec = readingByKey.get(entry.key);
        if (rec) readings.push(rec);
      } else if (entry.entity === 'verifications') {
        const rec = verificationByKey.get(entry.key);
        if (rec) verifications.push(rec);
      } else if (entry.entity === 'interpretations') {
        const rec = interpretationByKey.get(entry.key);
        if (rec) interpretations.push(rec);
      } else if (entry.entity === 'strategies') {
        const rec = strategyByKey.get(entry.key);
        if (rec) strategies.push(rec);
      } else if (entry.entity === 'aiConfigs') {
        const rec = aiConfigByKey.get(entry.key);
        if (rec) aiConfigs.push(...sanitizeAiConfigsForExport([rec], includeAiKeys));
      }
    }

    return {
      changes: { readings, verifications, interpretations, strategies, aiConfigs },
      tombstones
    };
  }

  async transaction<T>(fn: (txRepo: LocalRepository) => Promise<T>): Promise<T> {
    if (this.inTransaction) {
      return fn(this);
    }
    const run = async (): Promise<T> => {
      const txRepo = Object.create(this) as SqlLocalRepository;
      txRepo.inTransaction = true;
      if (this.executor.transaction) {
        return this.executor.transaction((tx) => {
          txRepo.executor = tx ?? this.executor;
          return fn(txRepo);
        });
      }
      await this.executor.execute('BEGIN IMMEDIATE');
      try {
        const result = await fn(txRepo);
        await this.executor.execute('COMMIT');
        return result;
      } catch (err) {
        await this.executor.execute('ROLLBACK');
        throw err;
      }
    };
    const next = this.txChain.then(run, run);
    this.txChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }
}
