/**
 * Consolidated 5-workspace admin governance repository:
 * Users directory/CRUD/batch/reviews, announcements, cross-tenant readings,
 * reconciliation diagnostics, sanitized backup export (ZERO private user AI configs/keys!),
 * explicit-confirm restore, and v1.4.3 DB/JSON migration import.
 */
import { randomBytes } from 'node:crypto';
import type {
  AdminBatchDeleteReadingsRequest,
  AdminBatchUserActionRequest,
  AdminCreateAnnouncementRequest,
  AdminCreateUserRequest,
  AdminListAnnouncementsQuery,
  AdminListUsersQuery,
  AdminOverviewStats,
  AdminReadingsGovernanceQuery,
  AdminReconciliationStats,
  AdminRestoreBackupRequest,
  AdminSanitizedBackupExport,
  AdminUpdateAnnouncementRequest,
  AdminUpdateUserRequest,
  AdminUserSummary,
  AnnouncementRecord,
  ReadingRecord,
  UserRecord,
  UserRole,
  UserStatus
} from '@yijing/contracts';
import { hashPassword } from '../../security/auth-crypto.js';
import { HttpStatusError } from '../../security/ssrf.js';
import { hasVaultKey } from '../../security/vault.js';
import { GLOBAL_AI_OWNER, type DatabaseClient } from '../client.js';
import { importLegacyV1SqliteFile } from '../migrate-v1.js';
import type { AiRepo } from './ai-repo.js';
import type { AuthRepo } from './auth-repo.js';
import {
  aggregateVerificationRows,
  escapeSqlLike,
  formatAnnouncementRow,
  formatAuditLogRow,
  formatInterpretationRow,
  formatOptimizationRow,
  formatStrategyRow,
  formatUserRow,
  formatVerificationRow
} from './formatters.js';
import type { StrategyRepo } from './strategy-repo.js';

const USER_SORT_SQL: Record<string, string> = {
  role_created: "CASE WHEN u.role = 'admin' THEN 0 ELSE 1 END ASC, u.created_at DESC",
  created_at_desc: 'u.created_at DESC',
  created_at_asc: 'u.created_at ASC',
  last_login_desc: "COALESCE(u.last_login_at, '') DESC, u.created_at DESC",
  last_login_asc: "COALESCE(u.last_login_at, '') ASC, u.created_at ASC",
  readings_desc: 'readings_count DESC, u.created_at DESC',
  readings_asc: 'readings_count ASC, u.created_at ASC',
  login_count_desc: 'u.login_count DESC, u.created_at DESC',
  username_asc: 'LOWER(u.username) ASC',
  username_desc: 'LOWER(u.username) DESC'
};

export interface AdminRepo {
  getAdminOverview(): AdminOverviewStats;
  queryUsersAdmin(query?: Partial<AdminListUsersQuery>): {
    items: AdminUserSummary[];
    total: number;
    statusCounts: Record<string, number>;
    limit: number;
    offset: number;
  };
  adminCreateUser(input: AdminCreateUserRequest): UserRecord;
  adminUpdateUser(userId: string, patch: AdminUpdateUserRequest, operatorId: string): UserRecord;
  adminDeleteUser(userId: string, operatorId: string): { deleted: boolean; username: string };
  adminApproveUser(userId: string, decision: { role?: UserRole; reviewNote?: string }, operatorId: string): UserRecord;
  adminRejectUser(userId: string, decision: { reviewNote?: string }, operatorId: string): UserRecord;
  adminBatchUserAction(
    input: AdminBatchUserActionRequest,
    operatorId: string
  ): { items: UserRecord[]; affectedCount: number; revokedSessions: number; skippedIds: string[] };
  listReviewsAdmin(query?: { status?: string; search?: string }): { items: UserRecord[]; total: number };
  getUserAdminDetail(userId: string): { user: UserRecord; readingsCount: number; verifiedCount: number; sessions: ReturnType<AuthRepo['listUserSessions']>; activeStrategyVersion: number } | null;
  // Announcements
  listActiveAnnouncements(isAuthenticated: boolean): AnnouncementRecord[];
  listAnnouncementsAdmin(query?: Partial<AdminListAnnouncementsQuery>): { items: AnnouncementRecord[]; activeCount: number; total: number };
  createAnnouncementAdmin(input: AdminCreateAnnouncementRequest, actor: { actorId: string; actorName: string }): AnnouncementRecord;
  updateAnnouncementAdmin(id: string, patch: AdminUpdateAnnouncementRequest): AnnouncementRecord;
  deleteAnnouncementAdmin(id: string): { deleted: boolean; title: string };
  // Cross-tenant readings & governance
  listReadingsAdmin(query?: Partial<AdminReadingsGovernanceQuery>): { items: Array<ReadingRecord & { ownerUsername?: string }>; total: number; limit: number; offset: number };
  adminDeleteReading(chartId: string, ownerId?: string | null): { deleted: boolean; chartId: string };
  adminBatchDeleteReadings(input: AdminBatchDeleteReadingsRequest): { deletedCount: number; deletedChartIds: string[] };
  getReconciliationStats(): AdminReconciliationStats;
  exportSanitizedBackup(): AdminSanitizedBackupExport;
  restoreSanitizedBackup(req: AdminRestoreBackupRequest): { dryRun: boolean; restored: Record<string, number> };
  importLegacyV1(input: { sourceType: 'sqlite_v1_4_3' | 'admin_json_v1' | 'account_json_v1'; sourcePath?: string; payload?: Record<string, unknown>; targetOwnerId?: string; dryRun?: boolean }): Record<string, unknown>;
}

/**
 * Create the consolidated 5-workspace Admin repository.
 *
 * @param client Shared SQLite + Drizzle client.
 * @param deps Auth, AI, and Strategy repositories.
 * @returns AdminRepo instance.
 */
export function createAdminRepo(
  client: DatabaseClient,
  deps: { authRepo: AuthRepo; aiRepo: AiRepo; strategyRepo: StrategyRepo }
): AdminRepo {
  const { sqlite, runInTransaction, nextTimestamp, nextSyncSeq, masterKey } = client;
  const { authRepo, aiRepo, strategyRepo } = deps;

  const listActiveAnnouncements = (isAuthenticated: boolean): AnnouncementRecord[] => {
    const rows = sqlite.prepare('SELECT * FROM announcements WHERE enabled = 1 ORDER BY pinned DESC, updated_at DESC').all() as Array<Record<string, unknown>>;
    return rows
      .map((r) => formatAnnouncementRow(r)!)
      .filter((a) => a.effectiveStatus === 'active' && (a.audience === 'all' || isAuthenticated));
  };

  const listAnnouncementsAdmin: AdminRepo['listAnnouncementsAdmin'] = (query = {}) => {
    const rows = sqlite.prepare('SELECT * FROM announcements ORDER BY pinned DESC, updated_at DESC').all() as Array<Record<string, unknown>>;
    const all = rows.map((r) => formatAnnouncementRow(r)!);
    const activeCount = all.filter((a) => a.effectiveStatus === 'active').length;
    let items = all;
    if (query.status && query.status !== 'all') items = items.filter((a) => a.effectiveStatus === query.status);
    if (query.search?.trim()) {
      const kw = query.search.trim().toLowerCase();
      items = items.filter((a) => a.title.toLowerCase().includes(kw) || a.content.toLowerCase().includes(kw));
    }
    return { items, activeCount, total: items.length };
  };

  const createAnnouncementAdmin: AdminRepo['createAnnouncementAdmin'] = (input, actor) => {
    const now = nextTimestamp();
    const id = `ann_${randomBytes(8).toString('hex')}`;
    sqlite.prepare(`
      INSERT INTO announcements (
        id, title, content, level, audience, dismissible, pinned, enabled,
        starts_at, expires_at, created_by, created_by_name, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, input.title, input.content, input.level, input.audience,
      input.dismissible ? 1 : 0, input.pinned ? 1 : 0, input.enabled ? 1 : 0,
      input.startsAt ?? null, input.expiresAt ?? null, actor.actorId, actor.actorName, now, now
    );
    return formatAnnouncementRow(sqlite.prepare('SELECT * FROM announcements WHERE id = ?').get(id) as Record<string, unknown>)!;
  };

  const updateAnnouncementAdmin: AdminRepo['updateAnnouncementAdmin'] = (id, patch) => {
    const row = sqlite.prepare('SELECT * FROM announcements WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) throw new HttpStatusError(404, `未找到公告 ID: ${id}`);
    const cur = formatAnnouncementRow(row)!;
    const startsAt = patch.startsAt !== undefined ? patch.startsAt : cur.startsAt;
    const expiresAt = patch.expiresAt !== undefined ? patch.expiresAt : cur.expiresAt;
    if (startsAt && expiresAt && Date.parse(expiresAt) <= Date.parse(startsAt)) {
      throw new HttpStatusError(400, '公告过期时间必须晚于生效时间');
    }
    sqlite.prepare(`
      UPDATE announcements
      SET title = ?, content = ?, level = ?, audience = ?, dismissible = ?, pinned = ?, enabled = ?,
          starts_at = ?, expires_at = ?, updated_at = ?
      WHERE id = ?
    `).run(
      patch.title ?? cur.title,
      patch.content ?? cur.content,
      patch.level ?? cur.level,
      patch.audience ?? cur.audience,
      (patch.dismissible ?? cur.dismissible) ? 1 : 0,
      (patch.pinned ?? cur.pinned) ? 1 : 0,
      (patch.enabled ?? cur.enabled) ? 1 : 0,
      startsAt,
      expiresAt,
      nextTimestamp(),
      id
    );
    return formatAnnouncementRow(sqlite.prepare('SELECT * FROM announcements WHERE id = ?').get(id) as Record<string, unknown>)!;
  };

  const deleteAnnouncementAdmin: AdminRepo['deleteAnnouncementAdmin'] = (id) => {
    const row = sqlite.prepare('SELECT title FROM announcements WHERE id = ?').get(id) as { title: string } | undefined;
    if (!row) throw new HttpStatusError(404, `未找到公告 ID: ${id}`);
    sqlite.prepare('DELETE FROM announcements WHERE id = ?').run(id);
    return { deleted: true, title: row.title || '' };
  };

  const getAdminOverview = (): AdminOverviewStats => {
    const uRows = sqlite.prepare('SELECT role, status, COUNT(*) AS cnt FROM users GROUP BY role, status').all() as Array<{ role: string; status: string; cnt: number }>;
    let totalUsers = 0, activeUsersCount = 0, disabledUsersCount = 0, pendingUsersCount = 0, rejectedUsersCount = 0, adminCount = 0;
    for (const r of uRows) {
      const n = Number(r.cnt);
      totalUsers += n;
      if (r.status === 'active') activeUsersCount += n;
      if (r.status === 'disabled') disabledUsersCount += n;
      if (r.status === 'pending') pendingUsersCount += n;
      if (r.status === 'rejected') rejectedUsersCount += n;
      if (r.role === 'admin' && r.status === 'active') adminCount += n;
    }

    const nowIso = new Date().toISOString();
    const activeSessionsCount = Number((sqlite.prepare('SELECT COUNT(*) AS cnt FROM sessions WHERE expires_at > ?').get(nowIso) as { cnt: number }).cnt);
    const invSummary = authRepo.listInvitationsAdmin();
    const activeInvitesCount = invSummary.items.filter((i) => i.effectiveStatus === 'active').length;
    const totalInviteUsages = invSummary.items.reduce((acc, i) => acc + i.usedCount, 0);
    const accessSummary = authRepo.listAccessCodesAdmin();
    const accessCodesActiveCount = accessSummary.items.filter((a) => a.effectiveStatus === 'active').length;

    const managedConfigs = aiRepo.listGlobalAiConfigs();
    const managedStats = aiRepo.getManagedAiStats();
    const defaultManaged = managedConfigs.find((c) => c.isActive && c.enabled) ?? managedConfigs.find((c) => c.enabled);

    const readingRows = sqlite.prepare(`
      SELECT r.chart_id, r.owner_id, r.created_at, r.updated_at, r.mode, r.method, r.question,
             r.category_id, r.category_name, r.ben_name, r.bian_name, r.rule_summary, r.strategy_version_id,
             v.outcome, v.accuracy_score, v.timing_match, v.actual_event, v.feedback_tags_json, v.user_notes
      FROM readings r
      LEFT JOIN verifications v ON v.chart_id = r.chart_id AND v.owner_id = r.owner_id AND v.deleted_at IS NULL
      WHERE r.deleted_at IS NULL AND r.owner_id NOT LIKE 'guest_%'
    `).all() as Array<Record<string, unknown>>;
    const agg = aggregateVerificationRows(readingRows, { caseLimit: 0 });
    const recentOptCount = Number((sqlite.prepare("SELECT COUNT(*) AS cnt FROM optimization_runs WHERE scope_type = 'admin_cohort'").get() as { cnt: number }).cnt);

    return {
      totalUsers,
      activeUsersCount,
      disabledUsersCount,
      pendingUsersCount,
      rejectedUsersCount,
      adminCount,
      activeSessionsCount,
      activeInvitesCount,
      totalInviteUsages,
      accessCodesActiveCount,
      settings: authRepo.getAuthPolicy(),
      aiPolicy: aiRepo.getAiPolicy(),
      managedAi: {
        totalConfigs: managedStats.totalManagedConfigs,
        enabledConfigs: managedStats.enabledManagedConfigs,
        defaultConfigName: defaultManaged?.name || '',
        defaultModel: defaultManaged?.model || '',
        coveredUsers: managedStats.coveredByManagedUsers,
        activeUsersTotal: managedStats.activeUsersTotal,
        callsToday: managedStats.callsToday,
        calls7d: managedStats.calls7d
      },
      activeAnnouncementsCount: listAnnouncementsAdmin().activeCount,
      vaultActive: hasVaultKey(masterKey),
      totalReadings: agg.totalReadings,
      verifiedReadings: agg.verifiedCount,
      globalAccuracyRate: agg.accuracyRate,
      averageScore: agg.averageScore,
      activeGlobalStrategy: strategyRepo.getGlobalDefaultStrategy(),
      recentOptimizationsCount: recentOptCount
    };
  };

  const queryUsersAdmin: AdminRepo['queryUsersAdmin'] = (query = {}) => {
    const statusCounts: Record<string, number> = { all: 0, active: 0, pending: 0, rejected: 0, disabled: 0 };
    for (const r of sqlite.prepare('SELECT status, COUNT(*) AS cnt FROM users GROUP BY status').all() as Array<{ status: string; cnt: number }>) {
      const n = Number(r.cnt);
      statusCounts.all += n;
      if (r.status in statusCounts) statusCounts[r.status] = n;
    }

    const where: string[] = [];
    const params: Array<string | number> = [];
    if (query.role) {
      where.push('u.role = ?');
      params.push(query.role);
    }
    if (query.status) {
      where.push('u.status = ?');
      params.push(query.status);
    }
    if (query.search?.trim()) {
      const kw = `%${escapeSqlLike(query.search.trim())}%`;
      where.push("(u.username LIKE ? ESCAPE '\\' OR u.display_name LIKE ? ESCAPE '\\' OR COALESCE(u.email, '') LIKE ? ESCAPE '\\')");
      params.push(kw, kw, kw);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = Number((sqlite.prepare(`SELECT COUNT(*) AS cnt FROM users u ${whereSql}`).get(...params) as { cnt: number }).cnt);
    const limit = Math.min(200, Math.max(1, Number(query.limit) || 50));
    const offset = Math.max(0, Number(query.offset) || 0);
    const orderSql = USER_SORT_SQL[query.sortBy || 'role_created'] || USER_SORT_SQL.role_created;
    const nowIso = new Date().toISOString();

    const rows = sqlite.prepare(`
      SELECT u.*,
        COALESCE(inv.display_name, inv.username) AS inviter_name,
        COALESCE(rev.display_name, rev.username) AS reviewer_name,
        (SELECT COUNT(*) FROM readings r WHERE r.owner_id = u.id AND r.deleted_at IS NULL) AS readings_count,
        (SELECT COUNT(*) FROM verifications v WHERE v.owner_id = u.id AND v.deleted_at IS NULL AND v.outcome IN ('accurate','partial','inaccurate')) AS verified_count,
        (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?) AS active_sessions_count
      FROM users u
      LEFT JOIN users inv ON inv.id = u.invited_by
      LEFT JOIN users rev ON rev.id = u.reviewed_by
      ${whereSql}
      ORDER BY ${orderSql}
      LIMIT ? OFFSET ?
    `).all(nowIso, ...params, limit, offset) as Array<Record<string, unknown>>;

    const items: AdminUserSummary[] = rows.map((row) => {
      const base = formatUserRow(row)!;
      const aiAccess = aiRepo.computeUserAiAccess(base.id, base.role);
      return {
        ...base,
        readingsCount: Number(row.readings_count || 0),
        verifiedCount: Number(row.verified_count || 0),
        activeSessionsCount: Number(row.active_sessions_count || 0),
        aiAccessMode: aiAccess.aiAccessMode,
        aiEffectiveLabel: aiAccess.aiEffectiveLabel
      };
    });

    return { items, total, statusCounts, limit, offset };
  };

  const adminCreateUser: AdminRepo['adminCreateUser'] = (input) =>
    runInTransaction(() => {
      const username = input.username.trim();
      const email = input.email ? input.email.trim().toLowerCase() : null;
      if (sqlite.prepare('SELECT 1 FROM users WHERE LOWER(username) = LOWER(?)').get(username)) {
        throw new HttpStatusError(409, '该用户名已被占用');
      }
      if (email && sqlite.prepare('SELECT 1 FROM users WHERE LOWER(email) = LOWER(?)').get(email)) {
        throw new HttpStatusError(409, '该邮箱已被占用');
      }
      const now = nextTimestamp();
      const id = `usr_${randomBytes(12).toString('hex')}`;
      sqlite.prepare(`
        INSERT INTO users (id, username, email, display_name, password_hash, role, status, bio, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, username, email, (input.displayName || username).trim().slice(0, 64), hashPassword(input.password), input.role, input.status, input.bio || '', now, now);
      strategyRepo.ensureOwnerBaselineStrategy(id);
      return authRepo.getUserById(id)!;
    });

  const guardLastActiveAdmin = (target: UserRecord, nextRole: UserRole, nextStatus: UserStatus): void => {
    const wasActiveAdmin = target.role === 'admin' && target.status === 'active';
    const willBeActiveAdmin = nextRole === 'admin' && nextStatus === 'active';
    if (wasActiveAdmin && !willBeActiveAdmin && authRepo.countActiveAdmins() <= 1) {
      throw new HttpStatusError(400, '系统必须至少保留 1 位活跃管理员，无法降级或禁用最后一个管理员账号');
    }
  };

  const adminUpdateUser: AdminRepo['adminUpdateUser'] = (userId, patch, operatorId) =>
    runInTransaction(() => {
      const target = authRepo.getUserById(userId, true);
      if (!target) throw new HttpStatusError(404, `未找到用户账号: ${userId}`);
      const nextRole = patch.role ?? target.role;
      const nextStatus = patch.status ?? target.status;
      guardLastActiveAdmin(target, nextRole, nextStatus);

      const nextEmail = patch.email !== undefined ? (patch.email ? patch.email.trim().toLowerCase() : null) : target.email;
      if (nextEmail && nextEmail !== target.email) {
        if (sqlite.prepare('SELECT 1 FROM users WHERE LOWER(email) = LOWER(?) AND id <> ?').get(nextEmail, userId)) {
          throw new HttpStatusError(409, '该邮箱已被其他账号使用');
        }
      }
      const now = nextTimestamp();
      const nextPasswordHash = patch.resetPassword ? hashPassword(patch.resetPassword) : target.passwordHash;
      sqlite.prepare(`
        UPDATE users
        SET display_name = ?, email = ?, bio = ?, role = ?, status = ?, password_hash = ?,
            review_note = ?, reviewed_by = COALESCE(?, reviewed_by), reviewed_at = COALESCE(?, reviewed_at), updated_at = ?
        WHERE id = ?
      `).run(
        patch.displayName ?? target.displayName,
        nextEmail,
        patch.bio ?? target.bio,
        nextRole,
        nextStatus,
        nextPasswordHash,
        patch.reviewNote ?? target.reviewNote,
        patch.status && patch.status !== target.status ? operatorId : null,
        patch.status && patch.status !== target.status ? now : null,
        now,
        userId
      );
      if (nextStatus !== 'active' || patch.resetPassword) {
        authRepo.revokeAllUserSessions(userId);
      }
      return authRepo.getUserById(userId)!;
    });

  const adminDeleteUser: AdminRepo['adminDeleteUser'] = (userId, operatorId) =>
    runInTransaction(() => {
      if (userId === operatorId) throw new HttpStatusError(400, '管理员不可在后台直接删除当前登录账号');
      const target = authRepo.getUserById(userId);
      if (!target) throw new HttpStatusError(404, `未找到用户账号: ${userId}`);
      if (target.role === 'admin' && target.status === 'active' && authRepo.countActiveAdmins() <= 1) {
        throw new HttpStatusError(400, '系统必须至少保留 1 位活跃管理员');
      }
      sqlite.prepare('DELETE FROM readings WHERE owner_id = ?').run(userId);
      sqlite.prepare('DELETE FROM cleared_readings WHERE owner_id = ?').run(userId);
      sqlite.prepare('DELETE FROM strategy_profiles WHERE owner_id = ?').run(userId);
      sqlite.prepare('DELETE FROM optimization_runs WHERE owner_id = ?').run(userId);
      sqlite.prepare('DELETE FROM ai_configs WHERE owner_id = ?').run(userId);
      sqlite.prepare('DELETE FROM user_ai_preferences WHERE owner_id = ?').run(userId);
      sqlite.prepare('DELETE FROM sync_sequences WHERE owner_id = ?').run(userId);
      sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
      sqlite.prepare('DELETE FROM users WHERE id = ?').run(userId);
      return { deleted: true, username: target.username };
    });

  const adminApproveUser: AdminRepo['adminApproveUser'] = (userId, decision, operatorId) =>
    adminUpdateUser(userId, { status: 'active', role: decision.role, reviewNote: decision.reviewNote || '' }, operatorId);

  const adminRejectUser: AdminRepo['adminRejectUser'] = (userId, decision, operatorId) =>
    adminUpdateUser(userId, { status: 'rejected', reviewNote: decision.reviewNote || '' }, operatorId);

  const adminBatchUserAction: AdminRepo['adminBatchUserAction'] = (input, operatorId) =>
    runInTransaction(() => {
      const items: UserRecord[] = [];
      const skippedIds: string[] = [];
      let revokedSessions = 0;
      for (const uid of input.userIds) {
        const target = authRepo.getUserById(uid);
        if (!target) {
          skippedIds.push(uid);
          continue;
        }
        try {
          if (input.action === 'revoke_sessions') {
            revokedSessions += authRepo.revokeAllUserSessions(uid);
            items.push(target);
          } else if (input.action === 'approve') {
            items.push(adminApproveUser(uid, { reviewNote: input.reviewNote }, operatorId));
          } else if (input.action === 'reject') {
            items.push(adminRejectUser(uid, { reviewNote: input.reviewNote }, operatorId));
          } else if (input.action === 'enable') {
            items.push(adminUpdateUser(uid, { status: 'active', reviewNote: input.reviewNote }, operatorId));
          } else if (input.action === 'disable') {
            items.push(adminUpdateUser(uid, { status: 'disabled', reviewNote: input.reviewNote }, operatorId));
          } else if (input.action === 'set_role' && input.role) {
            items.push(adminUpdateUser(uid, { role: input.role }, operatorId));
          }
        } catch {
          skippedIds.push(uid);
        }
      }
      return { items, affectedCount: items.length, revokedSessions, skippedIds };
    });

  const listReviewsAdmin: AdminRepo['listReviewsAdmin'] = (query = {}) => {
    const where: string[] = [];
    const params: string[] = [];
    const status = query.status || 'pending';
    if (status !== 'all') {
      where.push('u.status = ?');
      params.push(status);
    }
    if (query.search?.trim()) {
      const kw = `%${escapeSqlLike(query.search.trim())}%`;
      where.push("(u.username LIKE ? ESCAPE '\\' OR u.display_name LIKE ? ESCAPE '\\' OR COALESCE(u.register_note, '') LIKE ? ESCAPE '\\')");
      params.push(kw, kw, kw);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = sqlite.prepare(`
      SELECT u.*, COALESCE(inv.display_name, inv.username) AS inviter_name, COALESCE(rev.display_name, rev.username) AS reviewer_name
      FROM users u LEFT JOIN users inv ON inv.id = u.invited_by LEFT JOIN users rev ON rev.id = u.reviewed_by
      ${whereSql}
      ORDER BY u.created_at DESC
    `).all(...params) as Array<Record<string, unknown>>;
    const items = rows.map((r) => formatUserRow(r)!);
    return { items, total: items.length };
  };

  const getUserAdminDetail: AdminRepo['getUserAdminDetail'] = (userId) => {
    const user = authRepo.getUserById(userId);
    if (!user) return null;
    const stats = authRepo.getUserAccountStats(userId, user.role);
    // Strict privacy boundary: NEVER returns user's private AI configs or API keys!
    return {
      user,
      readingsCount: stats.readingsCount,
      verifiedCount: stats.verifiedCount,
      sessions: authRepo.listUserSessions(userId),
      activeStrategyVersion: stats.activeStrategyVersion
    };
  };

  const listReadingsAdmin: AdminRepo['listReadingsAdmin'] = (query = {}) => {
    const where = ['r.deleted_at IS NULL'];
    const params: Array<string | number> = [];
    if (!query.includeGuests) {
      where.push("r.owner_id NOT LIKE 'guest_%'");
    }
    if (query.userIds?.length) {
      where.push(`r.owner_id IN (${query.userIds.map(() => '?').join(',')})`);
      params.push(...query.userIds);
    }
    if (query.chartIds?.length) {
      where.push(`r.chart_id IN (${query.chartIds.map(() => '?').join(',')})`);
      params.push(...query.chartIds);
    }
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
    if (query.onlyVerified) where.push("v.outcome IN ('accurate','partial','inaccurate')");
    if (query.search?.trim()) {
      const kw = `%${escapeSqlLike(query.search.trim())}%`;
      where.push("(r.chart_id LIKE ? ESCAPE '\\' OR r.question LIKE ? ESCAPE '\\' OR r.ben_name LIKE ? ESCAPE '\\')");
      params.push(kw, kw, kw);
    }
    const whereSql = `WHERE ${where.join(' AND ')}`;
    const total = Number((sqlite.prepare(`SELECT COUNT(*) AS cnt FROM readings r LEFT JOIN verifications v ON v.chart_id = r.chart_id AND v.owner_id = r.owner_id AND v.deleted_at IS NULL ${whereSql}`).get(...params) as { cnt: number }).cnt);
    const limit = Math.min(500, Math.max(1, Number(query.limit) || 50));
    const offset = Math.max(0, Number(query.offset) || 0);
    const rows = sqlite.prepare(`
      SELECT r.*, u.username AS owner_username,
        v.outcome AS v_outcome, v.accuracy_score AS v_score, v.timing_match AS v_timing,
        v.actual_event AS v_actual_event, v.feedback_tags_json AS v_tags, v.user_notes AS v_notes,
        v.created_at AS v_created_at, v.updated_at AS v_updated_at
      FROM readings r
      LEFT JOIN users u ON u.id = r.owner_id
      LEFT JOIN verifications v ON v.chart_id = r.chart_id AND v.owner_id = r.owner_id AND v.deleted_at IS NULL
      ${whereSql}
      ORDER BY r.created_at DESC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset) as Array<Record<string, unknown>>;

    const items = rows.map((row) => ({
      chartId: String(row.chart_id),
      ownerId: String(row.owner_id),
      ownerUsername: row.owner_username ? String(row.owner_username) : String(row.owner_id),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at || row.created_at),
      mode: String(row.mode) as ReadingRecord['mode'],
      method: String(row.method) as ReadingRecord['method'],
      question: String(row.question || ''),
      categoryId: String(row.category_id) as ReadingRecord['categoryId'],
      categoryName: String(row.category_name),
      benName: String(row.ben_name || ''),
      bianName: String(row.bian_name || ''),
      ruleSummary: String(row.rule_summary || ''),
      strategyVersionId: row.strategy_version_id === null ? null : Number(row.strategy_version_id),
      verification: row.v_outcome
        ? {
            chartId: String(row.chart_id),
            outcome: String(row.v_outcome) as 'pending' | 'accurate' | 'partial' | 'inaccurate',
            accuracyScore: row.v_score === null ? null : Number(row.v_score),
            timingMatch: String(row.v_timing || 'na') as 'early' | 'exact' | 'late' | 'missed' | 'na',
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

  const adminDeleteReading: AdminRepo['adminDeleteReading'] = (chartId, ownerId) => {
    const res = ownerId
      ? sqlite.prepare('DELETE FROM readings WHERE chart_id = ? AND owner_id = ?').run(chartId, ownerId)
      : sqlite.prepare('DELETE FROM readings WHERE chart_id = ?').run(chartId);
    return { deleted: Number(res.changes) > 0, chartId };
  };

  const adminBatchDeleteReadings: AdminRepo['adminBatchDeleteReadings'] = (input) =>
    runInTransaction(() => {
      const deletedChartIds: string[] = [];
      for (const item of input.items || []) {
        const r = adminDeleteReading(item.chartId, item.ownerId);
        if (r.deleted) deletedChartIds.push(item.chartId);
      }
      for (const cid of input.chartIds || []) {
        const r = adminDeleteReading(cid, null);
        if (r.deleted) deletedChartIds.push(cid);
      }
      return { deletedCount: deletedChartIds.length, deletedChartIds };
    });

  const getReconciliationStats = (): AdminReconciliationStats => {
    const nowIso = new Date().toISOString();
    const totalUsers = Number((sqlite.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number }).cnt);
    const totalReadings = Number((sqlite.prepare("SELECT COUNT(*) AS cnt FROM readings WHERE deleted_at IS NULL AND owner_id NOT LIKE 'guest_%'").get() as { cnt: number }).cnt);
    const softDeletedReadings = Number((sqlite.prepare('SELECT COUNT(*) AS cnt FROM readings WHERE deleted_at IS NOT NULL').get() as { cnt: number }).cnt);
    const orphanedVerifications = Number((sqlite.prepare('SELECT COUNT(*) AS cnt FROM verifications v LEFT JOIN readings r ON r.owner_id = v.owner_id AND r.chart_id = v.chart_id WHERE r.chart_id IS NULL').get() as { cnt: number }).cnt);
    const orphanedInterpretations = Number((sqlite.prepare('SELECT COUNT(*) AS cnt FROM ai_interpretations a LEFT JOIN readings r ON r.owner_id = a.owner_id AND r.chart_id = a.chart_id WHERE r.chart_id IS NULL').get() as { cnt: number }).cnt);
    const activeGuestSessions = Number((sqlite.prepare('SELECT COUNT(*) AS cnt FROM access_code_sessions WHERE expires_at > ?').get(nowIso) as { cnt: number }).cnt);
    const expiredSessions = Number((sqlite.prepare('SELECT COUNT(*) AS cnt FROM sessions WHERE expires_at <= ?').get(nowIso) as { cnt: number }).cnt);
    const syncCursorHead = Number((sqlite.prepare('SELECT COALESCE(MAX(last_seq), 0) AS mx FROM sync_sequences').get() as { mx: number }).mx);
    return {
      totalUsers,
      totalReadings,
      softDeletedReadings,
      orphanedVerifications,
      orphanedInterpretations,
      activeGuestSessions,
      expiredSessions,
      syncCursorHead,
      checkedAt: nextTimestamp()
    };
  };

  const exportSanitizedBackup = (): AdminSanitizedBackupExport => {
    // STRICT SANITIZATION: ZERO password hashes, ZERO session tokens, ZERO private user AI configs!
    const usersRows = sqlite.prepare(`
      SELECT u.*, COALESCE(inv.display_name, inv.username) AS inviter_name, COALESCE(rev.display_name, rev.username) AS reviewer_name
      FROM users u LEFT JOIN users inv ON inv.id = u.invited_by LEFT JOIN users rev ON rev.id = u.reviewed_by
      ORDER BY u.created_at ASC
    `).all() as Array<Record<string, unknown>>;

    const readingRows = sqlite.prepare("SELECT * FROM readings WHERE deleted_at IS NULL AND owner_id NOT LIKE 'guest_%' ORDER BY created_at ASC").all() as Array<Record<string, unknown>>;
    const verRows = sqlite.prepare("SELECT * FROM verifications WHERE deleted_at IS NULL AND owner_id NOT LIKE 'guest_%' ORDER BY created_at ASC").all() as Array<Record<string, unknown>>;
    const interpRows = sqlite.prepare("SELECT * FROM ai_interpretations WHERE owner_id NOT LIKE 'guest_%' ORDER BY id ASC").all() as Array<Record<string, unknown>>;
    const stratRows = sqlite.prepare("SELECT * FROM strategy_profiles WHERE owner_id NOT LIKE 'guest_%' ORDER BY owner_id ASC, version ASC").all() as Array<Record<string, unknown>>;
    const optRows = sqlite.prepare("SELECT * FROM optimization_runs WHERE owner_id NOT LIKE 'guest_%' ORDER BY id ASC").all() as Array<Record<string, unknown>>;
    const auditRows = sqlite.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 200').all() as Array<Record<string, unknown>>;

    // Managed AI configs ONLY (owner_id = GLOBAL_AI_OWNER), with secrets strictly masked!
    const managedAiConfigs = aiRepo.listGlobalAiConfigs().map(({ targetUsers: _t, usageToday: _ut, usage7d: _u7, ...cfg }) => cfg);

    return {
      format: 'yijing-admin-backup',
      schemaVersion: 2,
      sanitized: true,
      exportedAt: nextTimestamp(),
      overview: getAdminOverview(),
      settings: authRepo.getAuthPolicy(),
      aiPolicy: aiRepo.getAiPolicy(),
      announcements: listAnnouncementsAdmin().items,
      users: usersRows.map((r) => formatUserRow(r)!),
      invitations: authRepo.listInvitationsAdmin().items,
      accessCodes: authRepo.listAccessCodesAdmin().items,
      readings: readingRows.map((row) => ({
        chartId: String(row.chart_id),
        ownerId: String(row.owner_id),
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at || row.created_at),
        mode: String(row.mode) as ReadingRecord['mode'],
        method: String(row.method) as ReadingRecord['method'],
        question: String(row.question || ''),
        categoryId: String(row.category_id) as ReadingRecord['categoryId'],
        categoryName: String(row.category_name),
        benName: String(row.ben_name || ''),
        bianName: String(row.bian_name || ''),
        ruleSummary: String(row.rule_summary || ''),
        strategyVersionId: row.strategy_version_id === null ? null : Number(row.strategy_version_id),
        chart: JSON.parse(String(row.chart_json))
      })),
      verifications: verRows.map((r) => formatVerificationRow(r)!),
      interpretations: interpRows.map((r) => formatInterpretationRow(r)!),
      strategies: stratRows.map((r) => formatStrategyRow(r)!),
      optimizationRuns: optRows.map((r) => formatOptimizationRow(r)!),
      managedAiConfigs,
      recentAuditLogs: auditRows.map((r) => formatAuditLogRow(r)!)
    };
  };

  const restoreSanitizedBackup: AdminRepo['restoreSanitizedBackup'] = (req) => {
    const b = req.backup;
    if (req.dryRun) {
      return {
        dryRun: true,
        restored: {
          announcements: b.announcements.length,
          readings: b.readings.length,
          verifications: b.verifications.length,
          interpretations: b.interpretations.length,
          strategies: b.strategies.length
        }
      };
    }

    const counts = { announcements: 0, readings: 0, verifications: 0, interpretations: 0, strategies: 0 };
    runInTransaction(() => {
      authRepo.updateAuthPolicy(b.settings, 'restore');
      aiRepo.updateAiPolicy(b.aiPolicy, 'restore');
      if (req.mode === 'replace') {
        sqlite.prepare('DELETE FROM announcements').run();
        sqlite.prepare("DELETE FROM readings WHERE owner_id NOT LIKE 'guest_%'").run();
      }
      const insAnn = sqlite.prepare(`
        INSERT OR REPLACE INTO announcements (
          id, title, content, level, audience, dismissible, pinned, enabled,
          starts_at, expires_at, created_by, created_by_name, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const a of b.announcements) {
        insAnn.run(a.id, a.title, a.content, a.level, a.audience, a.dismissible ? 1 : 0, a.pinned ? 1 : 0, a.enabled ? 1 : 0, a.startsAt, a.expiresAt, a.createdBy, a.createdByName, a.createdAt, a.updatedAt);
        counts.announcements += 1;
      }

      const insStrat = sqlite.prepare(`
        INSERT OR IGNORE INTO strategy_profiles (
          owner_id, version, name, is_active, parent_version_id, config_json,
          change_summary, rationale, evidence_chart_ids_json, created_by, created_at, updated_at, sync_seq
        ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const s of b.strategies) {
        const owner = s.ownerId || 'local';
        const res = insStrat.run(owner, s.version, s.name, s.isActive ? 1 : 0, JSON.stringify(s.config), s.changeSummary, s.rationale, JSON.stringify(s.evidenceChartIds), s.createdBy, s.createdAt, s.updatedAt, nextSyncSeq(owner));
        if (Number(res.changes) > 0) counts.strategies += 1;
      }

      const insReading = sqlite.prepare(`
        INSERT OR REPLACE INTO readings (
          chart_id, owner_id, created_at, updated_at, deleted_at, sync_seq, mode, method,
          question, category_id, category_name, ben_name, bian_name, chart_json, rule_summary, strategy_version_id
        ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
      `);
      for (const r of b.readings) {
        const owner = r.ownerId || 'local';
        insReading.run(r.chartId, owner, r.createdAt, r.updatedAt, nextSyncSeq(owner), r.mode, r.method, r.question, r.categoryId, r.categoryName, r.benName, r.bianName, JSON.stringify(r.chart || { chartId: r.chartId }), r.ruleSummary);
        counts.readings += 1;
      }

      const insVer = sqlite.prepare(`
        INSERT OR REPLACE INTO verifications (
          chart_id, owner_id, outcome, accuracy_score, timing_match, actual_event,
          feedback_tags_json, user_notes, created_at, updated_at, deleted_at, sync_seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
      `);
      for (const v of b.verifications) {
        const owner = v.ownerId || 'local';
        if (!sqlite.prepare('SELECT 1 FROM readings WHERE owner_id = ? AND chart_id = ?').get(owner, v.chartId)) continue;
        insVer.run(v.chartId, owner, v.outcome, v.accuracyScore, v.timingMatch, v.actualEvent, JSON.stringify(v.feedbackTags), v.userNotes, v.createdAt, v.updatedAt, nextSyncSeq(owner));
        counts.verifications += 1;
      }

      const insInterp = sqlite.prepare(`
        INSERT INTO ai_interpretations (
          owner_id, client_uid, chart_id, role, content, provider_name, model,
          strategy_version_id, prompt_snapshot, usage_json, created_at, sync_seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)
      `);
      for (const a of b.interpretations) {
        const owner = a.ownerId || 'local';
        if (!sqlite.prepare('SELECT 1 FROM readings WHERE owner_id = ? AND chart_id = ?').get(owner, a.chartId)) continue;
        const uid = a.clientUid || `${a.chartId}:${a.role}:${a.createdAt}`;
        if (sqlite.prepare('SELECT 1 FROM ai_interpretations WHERE owner_id = ? AND client_uid = ?').get(owner, uid)) continue;
        insInterp.run(owner, uid, a.chartId, a.role, a.content, a.providerName, a.model, a.promptSnapshot, a.usage ? JSON.stringify(a.usage) : null, a.createdAt, nextSyncSeq(owner));
        counts.interpretations += 1;
      }
    });
    return { dryRun: false, restored: counts };
  };

  const importLegacyV1: AdminRepo['importLegacyV1'] = (input) => {
    if (input.sourceType === 'sqlite_v1_4_3') {
      if (!input.sourcePath) throw new HttpStatusError(400, '缺少 sourcePath');
      return importLegacyV1SqliteFile(sqlite, input.sourcePath, {
        runInTransaction,
        nextSyncSeq,
        targetMasterKey: masterKey,
        sourceMasterKey: masterKey,
        dryRun: input.dryRun
      });
    }
    const payload = input.payload || {};
    const targetOwner = input.targetOwnerId || 'local';
    const readingsList = Array.isArray(payload.readings) ? (payload.readings as Array<Record<string, unknown>>) : [];
    if (input.dryRun) return { dryRun: true, sourceType: input.sourceType, readings: readingsList.length };
    let importedReadings = 0;
    runInTransaction(() => {
      const ins = sqlite.prepare(`
        INSERT OR IGNORE INTO readings (
          chart_id, owner_id, created_at, updated_at, deleted_at, sync_seq, mode, method,
          question, category_id, category_name, ben_name, bian_name, chart_json, rule_summary, strategy_version_id
        ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
      `);
      for (const r of readingsList) {
        const chartId = String(r.chartId || r.chart_id || '');
        if (!chartId) continue;
        const owner = String(r.ownerId || r.owner_id || targetOwner);
        const now = nextTimestamp();
        const res = ins.run(
          chartId, owner, String(r.createdAt || r.created_at || now), String(r.updatedAt || r.updated_at || now),
          nextSyncSeq(owner), String(r.mode || 'liuyao'), String(r.method || 'coins'),
          String(r.question || ''), String(r.categoryId || r.category_id || 'general'),
          String(r.categoryName || r.category_name || '综合占问'), String(r.benName || r.ben_name || ''),
          String(r.bianName || r.bian_name || ''), JSON.stringify(r.chart || { chartId }),
          String(r.ruleSummary || r.rule_summary || '')
        );
        if (Number(res.changes) > 0) importedReadings += 1;
      }
    });
    return { dryRun: false, sourceType: input.sourceType, readings: importedReadings };
  };

  void GLOBAL_AI_OWNER;

  return {
    getAdminOverview,
    queryUsersAdmin,
    adminCreateUser,
    adminUpdateUser,
    adminDeleteUser,
    adminApproveUser,
    adminRejectUser,
    adminBatchUserAction,
    listReviewsAdmin,
    getUserAdminDetail,
    listActiveAnnouncements,
    listAnnouncementsAdmin,
    createAnnouncementAdmin,
    updateAnnouncementAdmin,
    deleteAnnouncementAdmin,
    listReadingsAdmin,
    adminDeleteReading,
    adminBatchDeleteReadings,
    getReconciliationStats,
    exportSanitizedBackup,
    restoreSanitizedBackup,
    importLegacyV1
  };
}
