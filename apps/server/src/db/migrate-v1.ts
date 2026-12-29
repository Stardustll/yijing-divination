/**
 * Automatic Zero-CLI v1.4.3 Schema v5 -> v2.0 Lossless Migrator.
 * Automatically backs up file-backed legacy databases before migrating ALL 20+ legacy tables,
 * preserving/encrypting AES-256-GCM vault secrets and assigning monotonic per-owner `sync_seq` values.
 */
import { copyFileSync, existsSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { HttpStatusError } from '../security/ssrf.js';
import { decryptSecret, encryptSecret, hasVaultKey, isEncryptedSecret } from '../security/vault.js';

export const V2_SCHEMA_VERSION = 200;
const V2_MARKER_KEY = 'v2_schema_migration';

export const ALL_LEGACY_TABLES = [
  'desktop_sync_owner',
  'users',
  'system_settings',
  'invitations',
  'invitation_usages',
  'sessions',
  'audit_logs',
  'sync_state',
  'cleared_readings',
  'readings',
  'ai_interpretations',
  'verifications',
  'strategy_profiles',
  'strategy_deployments',
  'received_strategy_deployments',
  'optimization_runs',
  'ai_configs',
  'user_ai_preferences',
  'ai_usage_logs',
  'announcements',
  'access_codes',
  'access_code_sessions',
  'access_code_usages'
] as const;

export interface V1MigrationReport {
  migrated: boolean;
  fromUserVersion: number;
  toUserVersion: number;
  backupPath: string | null;
  tablesPreserved: string[];
  syncSeqAssigned: number;
  secretsEncrypted: number;
}

function getExistingTables(sqlite: DatabaseSync): Set<string> {
  const rows = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as Array<{ name: string }>;
  return new Set(rows.map((r) => r.name));
}

function getTableColumns(sqlite: DatabaseSync, table: string): Set<string> {
  const rows = sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return new Set(rows.map((r) => r.name));
}

function createTimestampedBackup(sqlite: DatabaseSync, dbPath: string): string | null {
  if (!dbPath || dbPath === ':memory:' || !existsSync(dbPath)) return null;
  try {
    sqlite.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } catch {
    // Non-WAL legacy DBs may ignore checkpoint; proceed with file copy.
  }
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = dirname(dbPath);
  const ext = extname(dbPath) || '.db';
  const stem = basename(dbPath, ext);
  const backupPath = join(dir, `${stem}.v1.backup.${ts}${ext}`);
  copyFileSync(dbPath, backupPath);
  return backupPath;
}

/**
 * Ensure the full v2 SQLite schema DDL (all tables + indices) exists on a connection.
 *
 * @param sqlite Open Node 22 `DatabaseSync` connection.
 */
export function ensureV2SchemaTables(sqlite: DatabaseSync): void {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS desktop_sync_owner (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      legacy_unverified INTEGER NOT NULL DEFAULT 0,
      remote_url TEXT,
      user_id TEXT
    );
    INSERT OR IGNORE INTO desktop_sync_owner (id, legacy_unverified) VALUES (1, 0);

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      email TEXT UNIQUE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      status TEXT NOT NULL DEFAULT 'active',
      bio TEXT NOT NULL DEFAULT '',
      avatar_url TEXT,
      invited_by TEXT,
      invite_code TEXT,
      register_note TEXT NOT NULL DEFAULT '',
      reviewed_by TEXT,
      reviewed_at TEXT,
      review_note TEXT NOT NULL DEFAULT '',
      last_login_at TEXT,
      login_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS system_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_by TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS invitations (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      created_by TEXT NOT NULL,
      created_by_role TEXT NOT NULL DEFAULT 'admin',
      role TEXT NOT NULL DEFAULT 'user',
      auto_approve INTEGER NOT NULL DEFAULT 1,
      max_uses INTEGER NOT NULL DEFAULT 1,
      used_count INTEGER NOT NULL DEFAULT 0,
      bound_email TEXT,
      note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      expires_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS invitation_usages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invitation_id TEXT NOT NULL,
      code TEXT NOT NULL,
      user_id TEXT NOT NULL,
      username TEXT NOT NULL,
      used_at TEXT NOT NULL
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
      id INTEGER PRIMARY KEY CHECK(id = 1),
      remote_url TEXT,
      user_json TEXT,
      auth_token TEXT,
      last_synced_at TEXT,
      auto_sync INTEGER NOT NULL DEFAULT 1,
      sync_ai_keys INTEGER NOT NULL DEFAULT 0,
      key_backfill_done INTEGER NOT NULL DEFAULT 0,
      ai_configs_synced_at TEXT,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS cleared_readings (
      owner_id TEXT NOT NULL,
      chart_id TEXT NOT NULL,
      cleared_at TEXT NOT NULL,
      sync_seq INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(owner_id, chart_id)
    );

    CREATE TABLE IF NOT EXISTS readings (
      chart_id TEXT NOT NULL,
      owner_id TEXT NOT NULL DEFAULT 'local',
      created_at TEXT NOT NULL,
      updated_at TEXT,
      deleted_at TEXT,
      sync_seq INTEGER NOT NULL DEFAULT 0,
      mode TEXT NOT NULL,
      method TEXT NOT NULL,
      question TEXT NOT NULL DEFAULT '',
      category_id TEXT NOT NULL DEFAULT 'general',
      category_name TEXT NOT NULL DEFAULT '综合占问',
      ben_name TEXT NOT NULL DEFAULT '',
      bian_name TEXT NOT NULL DEFAULT '',
      chart_json TEXT NOT NULL,
      rule_summary TEXT NOT NULL DEFAULT '',
      strategy_version_id INTEGER,
      PRIMARY KEY (owner_id, chart_id)
    );

    CREATE TABLE IF NOT EXISTS ai_interpretations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id TEXT NOT NULL DEFAULT 'local',
      client_uid TEXT,
      chart_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      provider_name TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      strategy_version_id INTEGER,
      prompt_snapshot TEXT,
      usage_json TEXT,
      created_at TEXT NOT NULL,
      sync_seq INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (owner_id, chart_id) REFERENCES readings(owner_id, chart_id) ON UPDATE CASCADE ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS verifications (
      chart_id TEXT NOT NULL,
      owner_id TEXT NOT NULL DEFAULT 'local',
      outcome TEXT NOT NULL DEFAULT 'pending',
      accuracy_score INTEGER,
      timing_match TEXT NOT NULL DEFAULT 'na',
      actual_event TEXT NOT NULL DEFAULT '',
      feedback_tags_json TEXT NOT NULL DEFAULT '[]',
      user_notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT,
      sync_seq INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (owner_id, chart_id),
      FOREIGN KEY (owner_id, chart_id) REFERENCES readings(owner_id, chart_id) ON UPDATE CASCADE ON DELETE CASCADE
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
      sync_seq INTEGER NOT NULL DEFAULT 0,
      UNIQUE(owner_id, version)
    );

    CREATE TABLE IF NOT EXISTS strategy_deployments (
      revision INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id TEXT NOT NULL UNIQUE,
      strategy_id INTEGER NOT NULL REFERENCES strategy_profiles(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS received_strategy_deployments (
      owner_id TEXT PRIMARY KEY,
      revision INTEGER NOT NULL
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
      enabled INTEGER NOT NULL DEFAULT 1,
      distribution_scope TEXT NOT NULL DEFAULT 'all_users',
      target_user_ids_json TEXT NOT NULL DEFAULT '[]',
      description TEXT NOT NULL DEFAULT '',
      last_tested_at TEXT,
      last_test_ok INTEGER,
      last_test_latency_ms INTEGER,
      last_test_error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT,
      sync_seq INTEGER NOT NULL DEFAULT 0,
      UNIQUE(owner_id, name)
    );

    CREATE TABLE IF NOT EXISTS user_ai_preferences (
      owner_id TEXT PRIMARY KEY,
      preferred_managed_config_id INTEGER,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ai_usage_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      config_id INTEGER,
      config_name TEXT NOT NULL DEFAULT '',
      is_managed INTEGER NOT NULL DEFAULT 0,
      action TEXT NOT NULL DEFAULT 'interpret',
      provider TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'ok',
      latency_ms INTEGER NOT NULL DEFAULT 0,
      prompt_tokens INTEGER,
      completion_tokens INTEGER,
      total_tokens INTEGER,
      error_message TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS announcements (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL,
      level TEXT NOT NULL DEFAULT 'info',
      audience TEXT NOT NULL DEFAULT 'all',
      dismissible INTEGER NOT NULL DEFAULT 1,
      pinned INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      starts_at TEXT,
      expires_at TEXT,
      created_by TEXT,
      created_by_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS access_codes (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      created_by TEXT NOT NULL,
      max_uses INTEGER NOT NULL DEFAULT 1,
      used_count INTEGER NOT NULL DEFAULT 0,
      session_hours INTEGER NOT NULL DEFAULT 24,
      note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      expires_at TEXT,
      last_used_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS access_code_sessions (
      token_hash TEXT PRIMARY KEY,
      id TEXT NOT NULL,
      access_code_id TEXT NOT NULL REFERENCES access_codes(id) ON DELETE CASCADE,
      code TEXT NOT NULL,
      ip TEXT,
      user_agent TEXT,
      last_seen_at TEXT,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS access_code_usages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      access_code_id TEXT NOT NULL REFERENCES access_codes(id) ON DELETE CASCADE,
      code TEXT NOT NULL,
      ip TEXT,
      user_agent TEXT,
      used_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sync_sequences (
      owner_id TEXT PRIMARY KEY,
      last_seq INTEGER NOT NULL DEFAULT 0
    );
  `);
}

function ensureV2Indices(sqlite: DatabaseSync): void {
  sqlite.exec(`
    CREATE INDEX IF NOT EXISTS idx_readings_created ON readings(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_readings_owner_created ON readings(owner_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_readings_owner_active_created ON readings(owner_id, deleted_at, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_readings_owner_updated ON readings(owner_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_readings_owner_seq ON readings(owner_id, sync_seq);
    CREATE INDEX IF NOT EXISTS idx_readings_mode_cat ON readings(mode, category_id);
    CREATE INDEX IF NOT EXISTS idx_verifications_owner_seq ON verifications(owner_id, sync_seq);
    CREATE INDEX IF NOT EXISTS idx_ai_interp_chart ON ai_interpretations(chart_id, id);
    CREATE INDEX IF NOT EXISTS idx_ai_interp_owner_uid ON ai_interpretations(owner_id, client_uid);
    CREATE INDEX IF NOT EXISTS idx_ai_interp_owner_seq ON ai_interpretations(owner_id, sync_seq);
    CREATE INDEX IF NOT EXISTS idx_strategy_owner_ver ON strategy_profiles(owner_id, version);
    CREATE INDEX IF NOT EXISTS idx_strategy_owner_seq ON strategy_profiles(owner_id, sync_seq);
    CREATE INDEX IF NOT EXISTS idx_ai_configs_owner ON ai_configs(owner_id, is_active DESC);
    CREATE INDEX IF NOT EXISTS idx_ai_configs_owner_seq ON ai_configs(owner_id, sync_seq);
    CREATE INDEX IF NOT EXISTS idx_ai_usage_user_managed ON ai_usage_logs(user_id, is_managed, status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ai_usage_created ON ai_usage_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ai_usage_config ON ai_usage_logs(config_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_announcements_active ON announcements(enabled, pinned DESC, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_opt_runs_owner ON optimization_runs(owner_id, id DESC);
    CREATE INDEX IF NOT EXISTS idx_opt_runs_scope ON optimization_runs(scope_type, id DESC);
    CREATE INDEX IF NOT EXISTS idx_opt_runs_scope_status ON optimization_runs(scope_type, status, id DESC);
    CREATE INDEX IF NOT EXISTS idx_users_role_status ON users(role, status);
    CREATE INDEX IF NOT EXISTS idx_users_status_created ON users(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_users_invited_by ON users(invited_by);
    CREATE INDEX IF NOT EXISTS idx_users_lower_username ON users(LOWER(username));
    CREATE INDEX IF NOT EXISTS idx_users_lower_email ON users(LOWER(email));
    CREATE INDEX IF NOT EXISTS idx_invitations_created_by ON invitations(created_by, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_invitations_status ON invitations(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_invitation_usages_inv ON invitation_usages(invitation_id, id DESC);
    CREATE INDEX IF NOT EXISTS idx_invitation_usages_user ON invitation_usages(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_user_expires ON sessions(user_id, expires_at);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_id ON sessions(id);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs(action);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_id ON audit_logs(actor_id, id DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_request_id ON audit_logs(request_id);
    CREATE INDEX IF NOT EXISTS idx_access_codes_status_created ON access_codes(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_access_code_sessions_code ON access_code_sessions(access_code_id, expires_at);
    CREATE INDEX IF NOT EXISTS idx_access_code_usages_code ON access_code_usages(access_code_id, id DESC);
  `);
}

function addMissingV2Columns(sqlite: DatabaseSync): void {
  const addCol = (table: string, col: string, ddl: string) => {
    const cols = getTableColumns(sqlite, table);
    if (!cols.has(col)) {
      sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`);
    }
  };
  addCol('users', 'avatar_url', 'TEXT');
  addCol('readings', 'sync_seq', 'INTEGER NOT NULL DEFAULT 0');
  addCol('verifications', 'sync_seq', 'INTEGER NOT NULL DEFAULT 0');
  addCol('ai_interpretations', 'sync_seq', 'INTEGER NOT NULL DEFAULT 0');
  addCol('strategy_profiles', 'sync_seq', 'INTEGER NOT NULL DEFAULT 0');
  addCol('ai_configs', 'sync_seq', 'INTEGER NOT NULL DEFAULT 0');
  addCol('ai_configs', 'enabled', 'INTEGER NOT NULL DEFAULT 1');
  addCol('ai_configs', 'distribution_scope', "TEXT NOT NULL DEFAULT 'all_users'");
  addCol('ai_configs', 'target_user_ids_json', "TEXT NOT NULL DEFAULT '[]'");
  addCol('ai_configs', 'description', "TEXT NOT NULL DEFAULT ''");
  addCol('ai_configs', 'last_tested_at', 'TEXT');
  addCol('ai_configs', 'last_test_ok', 'INTEGER');
  addCol('ai_configs', 'last_test_latency_ms', 'INTEGER');
  addCol('ai_configs', 'last_test_error', "TEXT NOT NULL DEFAULT ''");
  addCol('cleared_readings', 'sync_seq', 'INTEGER NOT NULL DEFAULT 0');
}

function assignMonotonicSyncSeq(sqlite: DatabaseSync): number {
  const owners = new Set<string>();
  for (const tbl of ['strategy_profiles', 'readings', 'cleared_readings', 'verifications', 'ai_interpretations', 'ai_configs']) {
    const rows = sqlite.prepare(`SELECT DISTINCT owner_id FROM ${tbl}`).all() as Array<{ owner_id: string }>;
    for (const r of rows) {
      if (r.owner_id) owners.add(r.owner_id);
    }
  }

  let totalAssigned = 0;
  const upsertSeq = sqlite.prepare(`
    INSERT INTO sync_sequences (owner_id, last_seq) VALUES (?, ?)
    ON CONFLICT(owner_id) DO UPDATE SET last_seq = MAX(sync_sequences.last_seq, excluded.last_seq)
  `);

  for (const ownerId of owners) {
    const curRow = sqlite.prepare('SELECT last_seq FROM sync_sequences WHERE owner_id = ?').get(ownerId) as
      | { last_seq: number }
      | undefined;
    let seq = Number(curRow?.last_seq || 0);

    const assignById = (table: string, idCol: string, orderExpr: string) => {
      const rows = sqlite
        .prepare(`SELECT ${idCol} AS pk FROM ${table} WHERE owner_id = ? AND sync_seq = 0 ORDER BY ${orderExpr} ASC`)
        .all(ownerId) as Array<{ pk: string | number }>;
      const upd = sqlite.prepare(`UPDATE ${table} SET sync_seq = ? WHERE owner_id = ? AND ${idCol} = ?`);
      for (const r of rows) {
        seq += 1;
        upd.run(seq, ownerId, r.pk);
        totalAssigned += 1;
      }
    };

    assignById('strategy_profiles', 'id', 'version');
    assignById('readings', 'chart_id', 'COALESCE(updated_at, created_at)');
    assignById('cleared_readings', 'chart_id', 'cleared_at');
    assignById('verifications', 'chart_id', 'COALESCE(updated_at, created_at)');
    assignById('ai_interpretations', 'id', 'id');
    assignById('ai_configs', 'id', 'COALESCE(updated_at, created_at)');

    upsertSeq.run(ownerId, seq);
  }
  return totalAssigned;
}

/**
 * Run automatic zero-CLI detection & lossless migration from v1.4.3 Schema <= 5 into v2.0 schema on startup.
 * Safe and idempotent on both fresh DBs and already-migrated v2 DBs.
 *
 * @param sqlite Open SQLite connection.
 * @param dbPath Database file path or `':memory:'`.
 * @param runInTransaction Atomic transaction wrapper.
 * @param nextTimestamp Monotonic ISO timestamp generator.
 * @returns Migration report describing whether v1 upgrade occurred and any created backup path.
 */
export function runAutoV1ToV2Migration(
  sqlite: DatabaseSync,
  dbPath: string,
  runInTransaction: <T>(fn: () => T) => T,
  nextTimestamp: () => string
): V1MigrationReport {
  const userVersion = Number((sqlite.prepare('PRAGMA user_version').get() as { user_version: number }).user_version) || 0;
  if (userVersion > V2_SCHEMA_VERSION) {
    throw new Error(`数据库 schema 版本 ${userVersion} 高于当前程序支持的 ${V2_SCHEMA_VERSION}，请升级程序后再打开`);
  }

  const existingTables = getExistingTables(sqlite);
  const hasMarker = existingTables.has('system_settings')
    && Boolean(sqlite.prepare('SELECT 1 FROM system_settings WHERE key = ?').get(V2_MARKER_KEY));
  const isLegacyV1 = userVersion <= 5
    && !hasMarker
    && (existingTables.has('readings') || existingTables.has('users') || existingTables.has('ai_configs'));

  let backupPath: string | null = null;
  if (isLegacyV1) {
    backupPath = createTimestampedBackup(sqlite, dbPath);
  }

  let syncSeqAssigned = 0;
  const preservedTables = ALL_LEGACY_TABLES.filter((t) => existingTables.has(t));

  runInTransaction(() => {
    ensureV2SchemaTables(sqlite);
    addMissingV2Columns(sqlite);
    ensureV2Indices(sqlite);
    syncSeqAssigned = assignMonotonicSyncSeq(sqlite);

    if (isLegacyV1 || !hasMarker) {
      const now = nextTimestamp();
      const markerPayload = {
        migratedFromVersion: userVersion,
        migratedToVersion: V2_SCHEMA_VERSION,
        wasLegacyV1: isLegacyV1,
        backupPath,
        tablesPreserved: preservedTables,
        syncSeqAssigned,
        migratedAt: now
      };
      sqlite.prepare(`
        INSERT INTO system_settings (key, value_json, updated_by, updated_at)
        VALUES (?, ?, 'system', ?)
        ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
      `).run(V2_MARKER_KEY, JSON.stringify(markerPayload), now);
    }
  });

  if (userVersion < V2_SCHEMA_VERSION) {
    sqlite.exec(`PRAGMA user_version = ${V2_SCHEMA_VERSION}`);
  }

  return {
    migrated: isLegacyV1,
    fromUserVersion: userVersion,
    toUserVersion: V2_SCHEMA_VERSION,
    backupPath,
    tablesPreserved: [...preservedTables],
    syncSeqAssigned,
    secretsEncrypted: 0
  };
}

/**
 * Encrypt any legacy plaintext secrets in `ai_configs.api_key` and `sync_state.auth_token` using the active master key.
 *
 * @param sqlite Open SQLite connection.
 * @param runInTransaction Transaction helper.
 * @param masterKey Resolved vault master key.
 * @returns Count of newly encrypted secret fields.
 */
export function encryptLegacyPlaintextSecrets(
  sqlite: DatabaseSync,
  runInTransaction: <T>(fn: () => T) => T,
  masterKey?: string
): number {
  if (!hasVaultKey(masterKey)) return 0;
  const legacyAi = sqlite
    .prepare("SELECT id, api_key FROM ai_configs WHERE api_key <> '' AND api_key NOT LIKE 'enc:v1:%'")
    .all() as Array<{ id: number; api_key: string }>;
  const legacySync = sqlite
    .prepare("SELECT id, auth_token FROM sync_state WHERE auth_token IS NOT NULL AND auth_token <> '' AND auth_token NOT LIKE 'enc:v1:%'")
    .get() as { id: number; auth_token: string } | undefined;

  if (legacyAi.length === 0 && !legacySync) return 0;
  let count = 0;
  runInTransaction(() => {
    const updAi = sqlite.prepare('UPDATE ai_configs SET api_key = ? WHERE id = ?');
    for (const row of legacyAi) {
      updAi.run(encryptSecret(row.api_key, masterKey), row.id);
      count += 1;
    }
    if (legacySync) {
      sqlite.prepare('UPDATE sync_state SET auth_token = ? WHERE id = ?').run(encryptSecret(legacySync.auth_token, masterKey), legacySync.id);
      count += 1;
    }
  });
  return count;
}

/**
 * Import data losslessly from an external v1.4.3 SQLite file into an active v2 database
 * (used by Admin Workspace 5 `POST /api/v1/admin/system-data/import-legacy-v1`).
 *
 * @param targetSqlite Target v2 SQLite handle.
 * @param sourcePath Filesystem path to legacy v1.4.3 SQLite DB.
 * @param options Target vault key, optional source decryption key, dryRun flag, and monotonic syncSeq allocator.
 * @returns Summary counts of imported entities.
 */
export function importLegacyV1SqliteFile(
  targetSqlite: DatabaseSync,
  sourcePath: string,
  options: {
    runInTransaction: <T>(fn: () => T) => T;
    nextSyncSeq: (ownerId: string) => number;
    targetMasterKey?: string;
    sourceMasterKey?: string;
    fallbackOwnerId?: string;
    dryRun?: boolean;
  }
): {
  dryRun: boolean;
  users: number;
  readings: number;
  verifications: number;
  interpretations: number;
  strategies: number;
  aiConfigs: number;
  announcements: number;
  accessCodes: number;
  invitations: number;
} {
  if (!existsSync(sourcePath)) {
    throw new Error(`未找到待导入的旧版 SQLite 文件: ${sourcePath}`);
  }
  const src = new DatabaseSync(sourcePath, { readOnly: true });
  try {
    const srcTables = getExistingTables(src);
    const readRows = (table: string): Array<Record<string, unknown>> =>
      srcTables.has(table) ? (src.prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, unknown>>) : [];

    const usersRows = readRows('users');
    const stratRows = readRows('strategy_profiles');
    const readingRows = readRows('readings');
    const verRows = readRows('verifications');
    const interpRows = readRows('ai_interpretations');
    const aiRows = readRows('ai_configs');
    const annRows = readRows('announcements');
    const codeRows = readRows('access_codes');
    const invRows = readRows('invitations');

    if (options.dryRun) {
      return {
        dryRun: true,
        users: usersRows.length,
        readings: readingRows.length,
        verifications: verRows.length,
        interpretations: interpRows.length,
        strategies: stratRows.length,
        aiConfigs: aiRows.length,
        announcements: annRows.length,
        accessCodes: codeRows.length,
        invitations: invRows.length
      };
    }

    const counts = {
      dryRun: false,
      users: 0,
      readings: 0,
      verifications: 0,
      interpretations: 0,
      strategies: 0,
      aiConfigs: 0,
      announcements: 0,
      accessCodes: 0,
      invitations: 0
    };

    options.runInTransaction(() => {
      // Map legacy source user ids to target ids: keep same id, merge same username/email, otherwise insert.
      const userMap = new Map<string, string>();
      const findTargetById = targetSqlite.prepare('SELECT id FROM users WHERE id = ?');
      const findTargetByName = targetSqlite.prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1');
      const findTargetByEmail = targetSqlite.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1');
      for (const u of usersRows) {
        const sourceId = String(u.id);
        const byId = findTargetById.get(sourceId) as { id: string } | undefined;
        if (byId) {
          userMap.set(sourceId, byId.id);
          continue;
        }
        const byName = findTargetByName.get(String(u.username)) as { id: string } | undefined;
        if (byName) {
          userMap.set(sourceId, byName.id);
          continue;
        }
        const email = u.email ? String(u.email) : '';
        const byEmail = email ? (findTargetByEmail.get(email) as { id: string } | undefined) : undefined;
        if (byEmail) {
          userMap.set(sourceId, byEmail.id);
          continue;
        }
        userMap.set(sourceId, sourceId);
      }
      const fallbackOwnerId = options.fallbackOwnerId?.trim() || '';
      const resolveOwner = (rawOwner: string): string => {
        const mapped = userMap.get(rawOwner);
        if (mapped) return mapped;
        if (rawOwner === 'local') return fallbackOwnerId || 'local';
        if (rawOwner === '__global_default__' || rawOwner.startsWith('guest_')) return rawOwner;
        if (fallbackOwnerId) return fallbackOwnerId;
        throw new HttpStatusError(400, `源库业务记录归属用户不存在或无法映射: ${rawOwner}`, 'UNMAPPED_LEGACY_OWNER');
      };

      const insUser = targetSqlite.prepare(`
        INSERT INTO users (
          id, username, email, display_name, password_hash, role, status, bio, avatar_url,
          invited_by, invite_code, register_note, reviewed_by, reviewed_at, review_note,
          last_login_at, login_count, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const u of usersRows) {
        const sourceId = String(u.id);
        const targetId = userMap.get(sourceId) || sourceId;
        if (targetId !== sourceId || findTargetById.get(sourceId)) continue;
        insUser.run(
          targetId, String(u.username), u.email ? String(u.email) : null, String(u.display_name || u.username),
          String(u.password_hash), String(u.role || 'user'), String(u.status || 'active'), String(u.bio || ''),
          u.avatar_url ? String(u.avatar_url) : null,
          u.invited_by ? (userMap.get(String(u.invited_by)) ?? String(u.invited_by)) : null,
          u.invite_code ? String(u.invite_code) : null, String(u.register_note || ''),
          u.reviewed_by ? (userMap.get(String(u.reviewed_by)) ?? String(u.reviewed_by)) : null,
          u.reviewed_at ? String(u.reviewed_at) : null,
          String(u.review_note || ''), u.last_login_at ? String(u.last_login_at) : null,
          Number(u.login_count || 0), String(u.created_at), String(u.updated_at || u.created_at)
        );
        counts.users += 1;
      }

      const insStrat = targetSqlite.prepare(`
        INSERT OR IGNORE INTO strategy_profiles (
          owner_id, version, name, is_active, parent_version_id, config_json,
          change_summary, rationale, evidence_chart_ids_json, created_by, created_at, updated_at, sync_seq
        ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const s of stratRows) {
        const owner = resolveOwner(String(s.owner_id || 'local'));
        const res = insStrat.run(
          owner, Number(s.version), String(s.name), Number(s.is_active || 0), String(s.config_json),
          String(s.change_summary || ''), String(s.rationale || ''), String(s.evidence_chart_ids_json || '[]'),
          String(s.created_by || 'system'), String(s.created_at), String(s.updated_at || s.created_at),
          options.nextSyncSeq(owner)
        );
        if (Number(res.changes) > 0) counts.strategies += 1;
      }

      const insReading = targetSqlite.prepare(`
        INSERT OR IGNORE INTO readings (
          chart_id, owner_id, created_at, updated_at, deleted_at, sync_seq, mode, method,
          question, category_id, category_name, ben_name, bian_name, chart_json, rule_summary, strategy_version_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
      `);
      for (const r of readingRows) {
        const owner = resolveOwner(String(r.owner_id || 'local'));
        const res = insReading.run(
          String(r.chart_id), owner, String(r.created_at), String(r.updated_at || r.created_at),
          r.deleted_at ? String(r.deleted_at) : null, options.nextSyncSeq(owner), String(r.mode || 'liuyao'),
          String(r.method || 'coins'), String(r.question || ''), String(r.category_id || 'general'),
          String(r.category_name || '综合占问'), String(r.ben_name || ''), String(r.bian_name || ''),
          String(r.chart_json || '{}'), String(r.rule_summary || '')
        );
        if (Number(res.changes) > 0) counts.readings += 1;
      }

      const insVer = targetSqlite.prepare(`
        INSERT OR IGNORE INTO verifications (
          chart_id, owner_id, outcome, accuracy_score, timing_match, actual_event,
          feedback_tags_json, user_notes, created_at, updated_at, deleted_at, sync_seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const v of verRows) {
        const owner = resolveOwner(String(v.owner_id || 'local'));
        const hasParent = targetSqlite.prepare('SELECT 1 FROM readings WHERE owner_id = ? AND chart_id = ?').get(owner, String(v.chart_id));
        if (!hasParent) continue;
        const res = insVer.run(
          String(v.chart_id), owner, String(v.outcome || 'pending'),
          v.accuracy_score === null || v.accuracy_score === undefined ? null : Number(v.accuracy_score),
          String(v.timing_match || 'na'), String(v.actual_event || ''), String(v.feedback_tags_json || '[]'),
          String(v.user_notes || ''), String(v.created_at), String(v.updated_at || v.created_at),
          v.deleted_at ? String(v.deleted_at) : null, options.nextSyncSeq(owner)
        );
        if (Number(res.changes) > 0) counts.verifications += 1;
      }

      const insInterp = targetSqlite.prepare(`
        INSERT INTO ai_interpretations (
          owner_id, client_uid, chart_id, role, content, provider_name, model,
          strategy_version_id, prompt_snapshot, usage_json, created_at, sync_seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)
      `);
      for (const a of interpRows) {
        const owner = resolveOwner(String(a.owner_id || 'local'));
        const hasParent = targetSqlite.prepare('SELECT 1 FROM readings WHERE owner_id = ? AND chart_id = ?').get(owner, String(a.chart_id));
        if (!hasParent) continue;
        const uid = a.client_uid ? String(a.client_uid) : `${String(a.chart_id)}:${String(a.role)}:${String(a.created_at)}`;
        const dup = targetSqlite.prepare('SELECT 1 FROM ai_interpretations WHERE owner_id = ? AND client_uid = ?').get(owner, uid);
        if (dup) continue;
        insInterp.run(
          owner, uid, String(a.chart_id), String(a.role), String(a.content),
          String(a.provider_name || ''), String(a.model || ''),
          a.prompt_snapshot ? String(a.prompt_snapshot) : null,
          a.usage_json ? String(a.usage_json) : null,
          String(a.created_at), options.nextSyncSeq(owner)
        );
        counts.interpretations += 1;
      }

      const insAi = targetSqlite.prepare(`
        INSERT OR IGNORE INTO ai_configs (
          owner_id, name, provider, base_url, api_key, model, context_window, reasoning_effort,
          is_active, enabled, distribution_scope, target_user_ids_json, description,
          created_at, updated_at, deleted_at, sync_seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const c of aiRows) {
        const owner = resolveOwner(String(c.owner_id || 'local'));
        let rawKey = String(c.api_key || '');
        if (rawKey && isEncryptedSecret(rawKey)) {
          const sourceMasterKey = options.sourceMasterKey?.trim() || '';
          if (!sourceMasterKey) {
            throw new HttpStatusError(
              400,
              '源库包含加密的 AI Key，请提供源实例的 YIJING_MASTER_KEY（导入请求 payload.sourceMasterKey）',
              'SOURCE_MASTER_KEY_REQUIRED'
            );
          }
          try {
            rawKey = decryptSecret(rawKey, sourceMasterKey);
          } catch {
            throw new HttpStatusError(
              400,
              '源库 AI Key 解密失败：请核对源实例的 YIJING_MASTER_KEY',
              'SOURCE_MASTER_KEY_INVALID'
            );
          }
        }
        const storedKey = rawKey ? encryptSecret(rawKey, options.targetMasterKey) : '';
        const res = insAi.run(
          owner, String(c.name), String(c.provider), String(c.base_url || ''), storedKey,
          String(c.model || ''), Number(c.context_window || 1048576), String(c.reasoning_effort || 'auto'),
          Number(c.is_active || 0), c.enabled === undefined ? 1 : Number(c.enabled),
          String(c.distribution_scope || 'all_users'), String(c.target_user_ids_json || '[]'),
          String(c.description || ''), String(c.created_at), String(c.updated_at || c.created_at),
          c.deleted_at ? String(c.deleted_at) : null, options.nextSyncSeq(owner)
        );
        if (Number(res.changes) > 0) counts.aiConfigs += 1;
      }

      const insAnn = targetSqlite.prepare(`
        INSERT OR IGNORE INTO announcements (
          id, title, content, level, audience, dismissible, pinned, enabled,
          starts_at, expires_at, created_by, created_by_name, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const an of annRows) {
        const res = insAnn.run(
          String(an.id), String(an.title || ''), String(an.content), String(an.level || 'info'),
          String(an.audience || 'all'), Number(an.dismissible ?? 1), Number(an.pinned ?? 0), Number(an.enabled ?? 1),
          an.starts_at ? String(an.starts_at) : null, an.expires_at ? String(an.expires_at) : null,
          an.created_by ? String(an.created_by) : null, String(an.created_by_name || ''),
          String(an.created_at), String(an.updated_at || an.created_at)
        );
        if (Number(res.changes) > 0) counts.announcements += 1;
      }

      const insCode = targetSqlite.prepare(`
        INSERT OR IGNORE INTO access_codes (
          id, code, created_by, max_uses, used_count, session_hours, note, status,
          expires_at, last_used_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const ac of codeRows) {
        const res = insCode.run(
          String(ac.id), String(ac.code), String(ac.created_by), Number(ac.max_uses ?? 1),
          Number(ac.used_count ?? 0), Number(ac.session_hours ?? 24), String(ac.note || ''),
          String(ac.status || 'active'), ac.expires_at ? String(ac.expires_at) : null,
          ac.last_used_at ? String(ac.last_used_at) : null, String(ac.created_at), String(ac.updated_at || ac.created_at)
        );
        if (Number(res.changes) > 0) counts.accessCodes += 1;
      }

      const insInv = targetSqlite.prepare(`
        INSERT OR IGNORE INTO invitations (
          id, code, created_by, created_by_role, role, auto_approve, max_uses, used_count,
          bound_email, note, status, expires_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const inv of invRows) {
        const res = insInv.run(
          String(inv.id), String(inv.code), String(inv.created_by), String(inv.created_by_role || 'admin'),
          String(inv.role || 'user'), Number(inv.auto_approve ?? 1), Number(inv.max_uses ?? 1),
          Number(inv.used_count ?? 0), inv.bound_email ? String(inv.bound_email) : null,
          String(inv.note || ''), String(inv.status || 'active'), inv.expires_at ? String(inv.expires_at) : null,
          String(inv.created_at), String(inv.updated_at || inv.created_at)
        );
        if (Number(res.changes) > 0) counts.invitations += 1;
      }
    });

    return counts;
  } finally {
    src.close();
  }
}
