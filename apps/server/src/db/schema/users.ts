import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(),
    username: text('username').notNull().unique(),
    email: text('email').unique(),
    displayName: text('display_name').notNull(),
    passwordHash: text('password_hash').notNull(),
    role: text('role').notNull().default('user'),
    status: text('status').notNull().default('active'),
    bio: text('bio').notNull().default(''),
    avatarUrl: text('avatar_url'),
    invitedBy: text('invited_by'),
    inviteCode: text('invite_code'),
    registerNote: text('register_note').notNull().default(''),
    reviewedBy: text('reviewed_by'),
    reviewedAt: text('reviewed_at'),
    reviewNote: text('review_note').notNull().default(''),
    lastLoginAt: text('last_login_at'),
    loginCount: integer('login_count').notNull().default(0),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull()
  },
  (t) => [
    index('idx_users_role_status').on(t.role, t.status),
    index('idx_users_status_created').on(t.status, t.createdAt),
    index('idx_users_invited_by').on(t.invitedBy)
  ]
);

export const sessions = sqliteTable(
  'sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    id: text('id'),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    deviceLabel: text('device_label'),
    ip: text('ip'),
    userAgent: text('user_agent'),
    lastSeenAt: text('last_seen_at'),
    expiresAt: text('expires_at').notNull(),
    createdAt: text('created_at').notNull()
  },
  (t) => [
    index('idx_sessions_user').on(t.userId),
    index('idx_sessions_user_expires').on(t.userId, t.expiresAt),
    uniqueIndex('idx_sessions_id').on(t.id)
  ]
);

export const invitations = sqliteTable(
  'invitations',
  {
    id: text('id').primaryKey(),
    code: text('code').notNull().unique(),
    createdBy: text('created_by').notNull(),
    createdByRole: text('created_by_role').notNull().default('admin'),
    role: text('role').notNull().default('user'),
    autoApprove: integer('auto_approve').notNull().default(1),
    maxUses: integer('max_uses').notNull().default(1),
    usedCount: integer('used_count').notNull().default(0),
    boundEmail: text('bound_email'),
    note: text('note').notNull().default(''),
    status: text('status').notNull().default('active'),
    expiresAt: text('expires_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull()
  },
  (t) => [
    index('idx_invitations_created_by').on(t.createdBy, t.createdAt),
    index('idx_invitations_status').on(t.status, t.createdAt)
  ]
);

export const invitationUsages = sqliteTable(
  'invitation_usages',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    invitationId: text('invitation_id').notNull(),
    code: text('code').notNull(),
    userId: text('user_id').notNull(),
    username: text('username').notNull(),
    usedAt: text('used_at').notNull()
  },
  (t) => [
    index('idx_invitation_usages_inv').on(t.invitationId, t.id),
    index('idx_invitation_usages_user').on(t.userId)
  ]
);

export const accessCodes = sqliteTable(
  'access_codes',
  {
    id: text('id').primaryKey(),
    code: text('code').notNull().unique(),
    createdBy: text('created_by').notNull(),
    maxUses: integer('max_uses').notNull().default(1),
    usedCount: integer('used_count').notNull().default(0),
    sessionHours: integer('session_hours').notNull().default(24),
    note: text('note').notNull().default(''),
    status: text('status').notNull().default('active'),
    expiresAt: text('expires_at'),
    lastUsedAt: text('last_used_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull()
  },
  (t) => [index('idx_access_codes_status_created').on(t.status, t.createdAt)]
);

export const accessCodeSessions = sqliteTable(
  'access_code_sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    id: text('id').notNull(),
    accessCodeId: text('access_code_id')
      .notNull()
      .references(() => accessCodes.id, { onDelete: 'cascade' }),
    code: text('code').notNull(),
    ip: text('ip'),
    userAgent: text('user_agent'),
    lastSeenAt: text('last_seen_at'),
    expiresAt: text('expires_at').notNull(),
    createdAt: text('created_at').notNull()
  },
  (t) => [index('idx_access_code_sessions_code').on(t.accessCodeId, t.expiresAt)]
);

export const accessCodeUsages = sqliteTable(
  'access_code_usages',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    accessCodeId: text('access_code_id')
      .notNull()
      .references(() => accessCodes.id, { onDelete: 'cascade' }),
    code: text('code').notNull(),
    ip: text('ip'),
    userAgent: text('user_agent'),
    usedAt: text('used_at').notNull()
  },
  (t) => [index('idx_access_code_usages_code').on(t.accessCodeId, t.id)]
);
