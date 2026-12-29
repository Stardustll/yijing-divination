/**
 * Clean v2 SQLite schema DDL (tables, indices, and `user_version = 200`).
 */
import type { DatabaseSync } from 'node:sqlite';

export const V2_SCHEMA_VERSION = 200;

/**
 * Ensure the clean v2 SQLite schema DDL (all tables + indices) exists and stamp `PRAGMA user_version = 200`
 * inside an atomic transaction.
 *
 * @param sqlite Open Node 22 `DatabaseSync` connection (must not already be inside a transaction).
 */
export function ensureV2SchemaTables(sqlite: DatabaseSync): void {
  const userVersion = Number((sqlite.prepare('PRAGMA user_version').get() as { user_version: number }).user_version) || 0;
  if (userVersion > V2_SCHEMA_VERSION) {
    throw new Error(`数据库 schema 版本 ${userVersion} 高于当前程序支持的 ${V2_SCHEMA_VERSION}，请升级程序后再打开`);
  }

  sqlite.exec('BEGIN IMMEDIATE');
  try {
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
        content_hash TEXT,
        starred INTEGER NOT NULL DEFAULT 0,
        tags_json TEXT NOT NULL DEFAULT '[]',
        remind_at TEXT,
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

      CREATE INDEX IF NOT EXISTS idx_readings_created ON readings(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_readings_owner_created ON readings(owner_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_readings_owner_active_created ON readings(owner_id, deleted_at, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_readings_owner_updated ON readings(owner_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_readings_owner_seq ON readings(owner_id, sync_seq);
      CREATE INDEX IF NOT EXISTS idx_readings_mode_cat ON readings(mode, category_id);
      CREATE INDEX IF NOT EXISTS idx_cleared_readings_owner_seq ON cleared_readings(owner_id, sync_seq);
      CREATE INDEX IF NOT EXISTS idx_verifications_owner_seq ON verifications(owner_id, sync_seq);
      CREATE INDEX IF NOT EXISTS idx_verifications_owner_active_outcome ON verifications(owner_id, deleted_at, outcome);
      CREATE INDEX IF NOT EXISTS idx_ai_interp_chart ON ai_interpretations(chart_id, id);
      CREATE INDEX IF NOT EXISTS idx_ai_interp_owner_uid ON ai_interpretations(owner_id, client_uid);
      CREATE INDEX IF NOT EXISTS idx_ai_interp_owner_seq ON ai_interpretations(owner_id, sync_seq);
      CREATE INDEX IF NOT EXISTS idx_ai_interp_owner_chart_role ON ai_interpretations(owner_id, chart_id, role, created_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_ai_interp_owner_chart_id ON ai_interpretations(owner_id, chart_id, id);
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
      CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_id ON sessions(id);
      CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs(action);
      CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_id ON audit_logs(actor_id, id DESC);
      CREATE INDEX IF NOT EXISTS idx_audit_logs_request_id ON audit_logs(request_id);
      CREATE INDEX IF NOT EXISTS idx_access_codes_status_created ON access_codes(status, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_access_code_sessions_code ON access_code_sessions(access_code_id, expires_at);
      CREATE INDEX IF NOT EXISTS idx_access_code_sessions_expires ON access_code_sessions(expires_at);
      CREATE INDEX IF NOT EXISTS idx_access_code_sessions_id ON access_code_sessions(id);
      CREATE INDEX IF NOT EXISTS idx_access_code_usages_code ON access_code_usages(access_code_id, id DESC);
    `);
    if (userVersion < V2_SCHEMA_VERSION) {
      sqlite.exec(`PRAGMA user_version = ${V2_SCHEMA_VERSION}`);
    }
    sqlite.exec('COMMIT');
  } catch (err) {
    try {
      sqlite.exec('ROLLBACK');
    } catch {
      // Preserve original error.
    }
    throw err;
  }
}
