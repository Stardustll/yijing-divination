import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const systemSettings = sqliteTable('system_settings', {
  key: text('key').primaryKey(),
  valueJson: text('value_json').notNull(),
  updatedBy: text('updated_by'),
  updatedAt: text('updated_at').notNull()
});

export const announcements = sqliteTable(
  'announcements',
  {
    id: text('id').primaryKey(),
    title: text('title').notNull().default(''),
    content: text('content').notNull(),
    level: text('level').notNull().default('info'),
    audience: text('audience').notNull().default('all'),
    dismissible: integer('dismissible').notNull().default(1),
    pinned: integer('pinned').notNull().default(0),
    enabled: integer('enabled').notNull().default(1),
    startsAt: text('starts_at'),
    expiresAt: text('expires_at'),
    createdBy: text('created_by'),
    createdByName: text('created_by_name').notNull().default(''),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull()
  },
  (t) => [index('idx_announcements_active').on(t.enabled, t.pinned, t.updatedAt)]
);

export const auditLogs = sqliteTable(
  'audit_logs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    actorId: text('actor_id'),
    actorUsername: text('actor_username'),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    ip: text('ip'),
    requestId: text('request_id'),
    status: text('status').notNull().default('ok'),
    detailJson: text('detail_json'),
    createdAt: text('created_at').notNull()
  },
  (t) => [
    index('idx_audit_logs_created_at').on(t.createdAt),
    index('idx_audit_logs_action').on(t.action),
    index('idx_audit_logs_actor_id').on(t.actorId, t.id),
    index('idx_audit_logs_request_id').on(t.requestId)
  ]
);

export const syncState = sqliteTable('sync_state', {
  id: integer('id').primaryKey(),
  remoteUrl: text('remote_url'),
  userJson: text('user_json'),
  authToken: text('auth_token'),
  lastSyncedAt: text('last_synced_at'),
  autoSync: integer('auto_sync').notNull().default(1),
  syncAiKeys: integer('sync_ai_keys').notNull().default(0),
  keyBackfillDone: integer('key_backfill_done').notNull().default(0),
  aiConfigsSyncedAt: text('ai_configs_synced_at'),
  updatedAt: text('updated_at')
});

export const desktopSyncOwner = sqliteTable('desktop_sync_owner', {
  id: integer('id').primaryKey(),
  legacyUnverified: integer('legacy_unverified').notNull().default(0),
  remoteUrl: text('remote_url'),
  userId: text('user_id')
});

export const syncSequences = sqliteTable('sync_sequences', {
  ownerId: text('owner_id').primaryKey(),
  lastSeq: integer('last_seq').notNull().default(0)
});
