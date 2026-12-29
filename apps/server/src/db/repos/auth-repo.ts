/**
 * Users, 5-mode registration governance, invitations, multi-device sessions,
 * atomic site access codes with isolated guest sandboxes, and audit logs repository.
 */
import { randomBytes } from 'node:crypto';
import type {
  AccessCodeRecord,
  AccessCodeSessionRecord,
  AdminListAuditLogsQuery,
  AuditLogRecord,
  AuthPolicy,
  InvitationRecord,
  SessionRecord,
  UserAccountStats,
  UserRecord,
  UserRole,
  UserStatus
} from '@yijing/contracts';
import {
   generateSessionToken,
   hashPasswordSync,
   hashToken,
   resolveDeviceLabel
 } from '../../security/auth-crypto.js';
import { HttpStatusError } from '../../security/ssrf.js';
import type { DatabaseClient } from '../client.js';
import {
  escapeSqlLike,
  formatAccessCodeRow,
  formatAuditLogRow,
  formatInvitationRow,
  formatUserRow,
  generateReadableCode,
  getDefaultAuthPolicy
} from './formatters.js';
import type { StrategyRepo } from './strategy-repo.js';

const MAX_SESSIONS_PER_USER = 20;
const SESSION_TTL_MS = 30 * 86400 * 1000;
const LAST_SEEN_REFRESH_INTERVAL_MS = 60_000;

const USER_WITH_REFS_SQL = `
  SELECT u.*,
    COALESCE(inv.display_name, inv.username) AS inviter_name,
    COALESCE(rev.display_name, rev.username) AS reviewer_name
  FROM users u
  LEFT JOIN users inv ON inv.id = u.invited_by
  LEFT JOIN users rev ON rev.id = u.reviewed_by
`;

/**
 * Build a SQL predicate mirroring `formatInvitationRow` / `formatAccessCodeRow` effectiveStatus logic
 * so list filters execute in SQLite instead of loading every row into memory.
 *
 * @param status Requested effective status (or 'all'/undefined).
 * @param nowIso Current ISO timestamp.
 * @param params Parameter accumulator for timestamp placeholders.
 * @param alias Table alias used in the surrounding query.
 * @returns SQL predicate or null when no status filter applies.
 */
function buildEffectiveStatusPredicate(
  status: string | undefined,
  nowIso: string,
  params: string[],
  alias: string
): string | null {
  if (!status || status === 'all') return null;
  const col = (name: string) => `${alias}.${name}`;
  const notRevoked = `${col('status')} <> 'revoked'`;
  const notExpired = `(${col('expires_at')} IS NULL OR ${col('expires_at')} > ?)`;
  if (status === 'revoked') return `${col('status')} = 'revoked'`;
  if (status === 'expired') {
    params.push(nowIso);
    return `${notRevoked} AND ${col('expires_at')} IS NOT NULL AND ${col('expires_at')} <= ?`;
  }
  params.push(nowIso);
  const live = `${notRevoked} AND ${notExpired}`;
  const exhausted = `${col('max_uses')} > 0 AND ${col('used_count')} >= ${col('max_uses')}`;
  if (status === 'exhausted') return `${live} AND ${exhausted}`;
  return `${live} AND (${col('max_uses')} = 0 OR ${col('used_count')} < ${col('max_uses')})`;
}

export interface InvitePreview {
  code: string;
  valid: boolean;
  reason: string;
  autoApprove: boolean;
  role: UserRole;
  inviterName: string;
  boundEmail: string | null;
  remainingUses: number | null;
  expiresAt: string | null;
}

export interface AuthRepo {
  ensureDefaultAdmin(options?: { username?: string; password?: string; displayName?: string }): { created: boolean; admin: UserRecord | null };
  getAuthPolicy(): AuthPolicy;
  updateAuthPolicy(patch: Partial<AuthPolicy>, updatedBy?: string | null): AuthPolicy;
  recordAuditLog(input: {
    actorId?: string | null;
    actorUsername?: string | null;
    action: string;
    targetType?: string | null;
    targetId?: string | null;
    ip?: string | null;
    requestId?: string | null;
    status?: 'ok' | 'failed';
    detail?: Record<string, unknown> | null;
  }): AuditLogRecord;
  listAuditLogs(query?: Partial<AdminListAuditLogsQuery>): { items: AuditLogRecord[]; total: number; limit: number; offset: number };
  listAccountSecurityLogs(userId: string, limit?: number): AuditLogRecord[];
  findUserByAccount(account: string): (UserRecord & { passwordHash: string }) | null;
  getUserById(userId: string, includePasswordHash?: false): UserRecord | null;
  getUserById(userId: string, includePasswordHash: true): (UserRecord & { passwordHash: string }) | null;
  inspectInvitation(code: string, email?: string | null): InvitePreview | null;
  registerUserWithPolicy(input: {
    username: string;
    email?: string | null;
    displayName?: string;
    passwordHash: string;
    inviteCode?: string;
    registerNote?: string;
  }): { user: UserRecord; policy: AuthPolicy };
  recordUserLogin(userId: string): void;
  updateUserProfile(
    userId: string,
    patch: { displayName?: string; email?: string | null; bio?: string; avatarUrl?: string | null; passwordHash?: string }
  ): UserRecord;
  createSession(userId: string, meta: { tokenHash: string; deviceLabel?: string; ip?: string; userAgent?: string }): SessionRecord;
  getSessionUser(rawToken: string): UserRecord | null;
  deleteSession(rawToken: string): { deleted: boolean };
  listUserSessions(userId: string, currentTokenHash?: string | null): SessionRecord[];
  revokeUserSession(userId: string, sessionId: string, currentTokenHash?: string | null): { revoked: boolean; revokedCurrent: boolean };
  revokeOtherUserSessions(userId: string, currentTokenHash: string): number;
  revokeAllUserSessions(userId: string): number;
  purgeExpiredSessions(): { expiredUserSessions: number; expiredGuestSessions: number };
  getUserAccountStats(userId: string, role: UserRole): UserAccountStats;
  clearUserData(userId: string, options?: { includeStrategies?: boolean }): { readings: number; verifications: number; interpretations: number; strategies: number };
  selfDeleteUser(userId: string): { deleted: boolean; username: string };
  // Invitations
  getInvitationById(id: string): InvitationRecord | null;
  getAccountInvitesOverview(userId: string, role: UserRole): { items: InvitationRecord[]; quota: number; used: number; remaining: number | null; allowUserInvite: boolean };
  createAccountInvite(userId: string, role: UserRole, input: { maxUses?: number; expiresInDays?: number | null; boundEmail?: string | null; note?: string }): { invite: InvitationRecord; remainingQuota: number | null; unlimited: boolean };
  revokeAccountInvite(userId: string, inviteId: string): { invite: InvitationRecord; deletedUnused: boolean };
  // Site Access Codes & Guest Sandboxes
  getAccessCodeById(id: string): AccessCodeRecord | null;
  redeemAccessCode(input: { code: string; ip?: string; userAgent?: string }): { accessPass: AccessCodeSessionRecord; passToken: string; maxAgeSec: number };
  getAccessCodeSession(rawPassToken: string): AccessCodeSessionRecord | null;
  revokeAccessCodeSession(rawPassToken: string): { deleted: boolean };
  revokeAccessCodeSessionById(sessionId: string): { deleted: boolean };
  listActiveGuestSessions(): AccessCodeSessionRecord[];
  purgeGuestSandboxData(sessionId: string): void;
  // Admin invitation & access-code helpers
  listInvitationsAdmin(filters?: { status?: string; search?: string; createdBy?: string }): { items: InvitationRecord[]; total: number };
  createInvitationsAdmin(input: {
    createdBy: string;
    count?: number;
    prefix?: string;
    role?: UserRole;
    autoApprove?: boolean;
    maxUses?: number;
    expiresInDays?: number | null;
    boundEmail?: string | null;
    note?: string;
  }): InvitationRecord[];
  updateInvitationAdmin(id: string, patch: { status?: 'active' | 'revoked'; role?: UserRole; autoApprove?: boolean; maxUses?: number; expiresInDays?: number | null; boundEmail?: string | null; note?: string }): InvitationRecord;
  deleteInvitationAdmin(id: string): { deleted: boolean; code: string };
  listAccessCodesAdmin(filters?: { status?: string; search?: string; limit?: number; offset?: number }): { items: AccessCodeRecord[]; total: number };
  createAccessCodesAdmin(input: { createdBy: string; count?: number; prefix?: string; maxUses?: number; expiresInDays?: number | null; sessionHours?: number; note?: string }): AccessCodeRecord[];
  updateAccessCodeAdmin(id: string, patch: { status?: 'active' | 'revoked'; maxUses?: number; expiresInDays?: number | null; sessionHours?: number; note?: string }): AccessCodeRecord;
  deleteAccessCodeAdmin(id: string): { deleted: boolean; code: string };
  countActiveAdmins(): number;
}

/**
 * Create the authentication, invitation, site access-code, and audit-log repository.
 *
 * @param client Shared SQLite + Drizzle client.
 * @param strategyRepo Strategy repository for baseline initialization.
 * @param readingsRepo Readings repository for account statistics.
 * @returns AuthRepo instance.
 */
export function createAuthRepo(client: DatabaseClient, strategyRepo: StrategyRepo): AuthRepo {
  const { sqlite, runInTransaction, nextTimestamp, nextSyncSeq } = client;

  const ensureDefaultAuthPolicy = (): void => {
    const exists = sqlite.prepare("SELECT 1 FROM system_settings WHERE key = 'auth_policy'").get();
    if (!exists) {
      sqlite.prepare("INSERT INTO system_settings (key, value_json, updated_by, updated_at) VALUES ('auth_policy', ?, 'system', ?)")
        .run(JSON.stringify(getDefaultAuthPolicy()), nextTimestamp());
    }
  };

  const getAuthPolicy = (): AuthPolicy => {
    const defaults = getDefaultAuthPolicy();
    const row = sqlite.prepare("SELECT value_json FROM system_settings WHERE key = 'auth_policy'").get() as { value_json: string } | undefined;
    if (!row) return defaults;
    return { ...defaults, ...(JSON.parse(row.value_json) as Partial<AuthPolicy>) };
  };

  const updateAuthPolicy = (patch: Partial<AuthPolicy>, updatedBy: string | null = null): AuthPolicy =>
    runInTransaction(() => {
      const next: AuthPolicy = { ...getAuthPolicy(), ...patch };
      const now = nextTimestamp();
      sqlite.prepare(`
        INSERT INTO system_settings (key, value_json, updated_by, updated_at)
        VALUES ('auth_policy', ?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at
      `).run(JSON.stringify(next), updatedBy, now);
      return next;
    });

  function getUserByIdInternal(userId: string, includePasswordHash?: false): UserRecord | null;
  function getUserByIdInternal(userId: string, includePasswordHash: true): (UserRecord & { passwordHash: string }) | null;
  function getUserByIdInternal(userId: string, includePasswordHash = false): UserRecord | (UserRecord & { passwordHash: string }) | null {
    const row = sqlite.prepare(`${USER_WITH_REFS_SQL} WHERE u.id = ?`).get(userId) as Record<string, unknown> | undefined;
    const formatted = formatUserRow(row);
    if (!formatted) return null;
    if (includePasswordHash) return { ...formatted, passwordHash: String(row!.password_hash) };
    return formatted;
  }

  const ensureDefaultAdmin: AuthRepo['ensureDefaultAdmin'] = (options = {}) =>
    runInTransaction(() => {
      const existingAdmin = sqlite.prepare("SELECT * FROM users WHERE role = 'admin' ORDER BY created_at ASC LIMIT 1").get() as
        | Record<string, unknown>
        | undefined;
      if (existingAdmin) return { created: false, admin: formatUserRow(existingAdmin) };
      const password = String(options.password ?? process.env.YIJING_ADMIN_PASSWORD ?? '').trim();
      if (!password) return { created: false, admin: null };
      const username = String(options.username ?? process.env.YIJING_ADMIN_USERNAME ?? 'admin').trim() || 'admin';
      const displayName = (String(options.displayName ?? process.env.YIJING_ADMIN_NAME ?? '系统管理员').trim() || '系统管理员').slice(0, 64);
      const sameName = sqlite.prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1').get(username);
      if (sameName) {
        throw new Error('初始管理员用户名已由普通账号使用；请设置独立的 YIJING_ADMIN_USERNAME');
      }
      const now = nextTimestamp();
      const id = `usr_${randomBytes(12).toString('hex')}`;
      sqlite.prepare(`
        INSERT INTO users (id, username, email, display_name, password_hash, role, status, created_at, updated_at)
        VALUES (?, ?, NULL, ?, ?, 'admin', 'active', ?, ?)
      `).run(id, username, displayName, hashPasswordSync(password), now, now);
      strategyRepo.ensureOwnerBaselineStrategy(id);
      return { created: true, admin: getUserByIdInternal(id) };
    });

  const recordAuditLog: AuthRepo['recordAuditLog'] = (input) => {
    const now = nextTimestamp();
    const res = sqlite.prepare(`
      INSERT INTO audit_logs (actor_id, actor_username, action, target_type, target_id, ip, request_id, status, detail_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.actorId ? String(input.actorId) : null,
      input.actorUsername ? String(input.actorUsername) : null,
      input.action,
      input.targetType ? String(input.targetType) : null,
      input.targetId !== undefined && input.targetId !== null ? String(input.targetId) : null,
      input.ip ? String(input.ip).slice(0, 64) : null,
      input.requestId ? String(input.requestId).slice(0, 64) : null,
      input.status || 'ok',
      input.detail !== undefined && input.detail !== null ? JSON.stringify(input.detail) : null,
      now
    );
    return formatAuditLogRow(sqlite.prepare('SELECT * FROM audit_logs WHERE id = ?').get(Number(res.lastInsertRowid)) as Record<string, unknown>)!;
  };

  const listAuditLogs: AuthRepo['listAuditLogs'] = (query = {}) => {
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (query.action?.trim()) {
      const act = query.action.trim();
      if (act.includes('.')) {
        where.push('action = ?');
        params.push(act);
      } else {
        where.push('(action = ? OR action LIKE ?)');
        params.push(act, `${act}.%`);
      }
    }
    if (query.actor?.trim()) {
      const kw = query.actor.trim();
      where.push("(actor_id = ? OR LOWER(COALESCE(actor_username, '')) LIKE LOWER(?))");
      params.push(kw, `%${kw}%`);
    }
    if (query.status) {
      where.push('status = ?');
      params.push(query.status);
    }
    if (query.requestId?.trim()) {
      where.push('request_id = ?');
      params.push(query.requestId.trim());
    }
    if (query.since?.trim()) {
      where.push('created_at >= ?');
      params.push(query.since.trim());
    }
    if (query.until?.trim()) {
      where.push('created_at <= ?');
      params.push(query.until.trim());
    }
    if (query.search?.trim()) {
      const kw = `%${escapeSqlLike(query.search.trim())}%`;
      where.push(`(
        action LIKE ? ESCAPE '\\' OR COALESCE(actor_username, '') LIKE ? ESCAPE '\\' OR COALESCE(actor_id, '') LIKE ? ESCAPE '\\'
        OR COALESCE(target_type, '') LIKE ? ESCAPE '\\' OR COALESCE(target_id, '') LIKE ? ESCAPE '\\'
        OR COALESCE(ip, '') LIKE ? ESCAPE '\\' OR COALESCE(request_id, '') LIKE ? ESCAPE '\\' OR COALESCE(detail_json, '') LIKE ? ESCAPE '\\'
      )`);
      params.push(kw, kw, kw, kw, kw, kw, kw, kw);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = Number((sqlite.prepare(`SELECT COUNT(*) AS cnt FROM audit_logs ${whereSql}`).get(...params) as { cnt: number }).cnt);
    const limit = Math.min(500, Math.max(1, Number(query.limit) || 80));
    const offset = Math.max(0, Number(query.offset) || 0);
    const rows = sqlite.prepare(`SELECT * FROM audit_logs ${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as Array<Record<string, unknown>>;
    return { items: rows.map((r) => formatAuditLogRow(r)!), total, limit, offset };
  };

  const listAccountSecurityLogs = (userId: string, limit = 30): AuditLogRecord[] => {
    const safeLimit = Math.min(100, Math.max(1, limit));
    const rows = sqlite.prepare(`
      SELECT * FROM audit_logs
      WHERE (actor_id = ? AND (action LIKE 'auth.%' OR action LIKE 'account.%' OR action LIKE 'invite.%'))
         OR (target_type = 'user' AND target_id = ? AND action IN ('auth.login_failed', 'auth.login_locked', 'admin.user_sessions_revoke', 'admin.user_session_revoke', 'admin.user_update'))
      ORDER BY id DESC LIMIT ?
    `).all(userId, userId, safeLimit) as Array<Record<string, unknown>>;
    return rows.map((r) => formatAuditLogRow(r)!);
  };

  const findUserByAccount = (account: string): (UserRecord & { passwordHash: string }) | null => {
    const clean = String(account || '').trim();
    if (!clean) return null;
    const row = sqlite.prepare(`${USER_WITH_REFS_SQL} WHERE LOWER(u.username) = LOWER(?) OR LOWER(COALESCE(u.email, '')) = LOWER(?) LIMIT 1`)
      .get(clean, clean) as Record<string, unknown> | undefined;
    if (!row) return null;
    return { ...formatUserRow(row)!, passwordHash: String(row.password_hash) };
  };

  const loadInviteUsagesMap = (ids: string[]) => {
    const map = new Map<string, InvitationRecord['usages']>();
    if (ids.length === 0) return map;
    const rows = sqlite.prepare(`
      SELECT iu.*, COALESCE(u.display_name, iu.username) AS display_name
      FROM invitation_usages iu
      LEFT JOIN users u ON u.id = iu.user_id
      WHERE iu.invitation_id IN (${ids.map(() => '?').join(',')})
      ORDER BY iu.id DESC
    `).all(...ids) as Array<Record<string, unknown>>;
    for (const r of rows) {
      const key = String(r.invitation_id);
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push({
        id: Number(r.id),
        userId: String(r.user_id),
        username: String(r.username),
        displayName: String(r.display_name || r.username),
        usedAt: String(r.used_at)
      });
    }
    return map;
  };

  const getInvitationById = (id: string): InvitationRecord | null => {
    const row = sqlite.prepare(`
      SELECT i.*, COALESCE(u.display_name, u.username) AS created_by_name
      FROM invitations i
      LEFT JOIN users u ON u.id = i.created_by
      WHERE i.id = ?
    `).get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    return formatInvitationRow(row, loadInviteUsagesMap([id]).get(id) || []);
  };

  const inspectInvitation = (code: string, email: string | null = null): InvitePreview | null => {
    const normalized = String(code || '').trim().toUpperCase();
    if (!normalized) return null;
    const row = sqlite.prepare(`
      SELECT i.*, COALESCE(u.display_name, u.username) AS created_by_name
      FROM invitations i
      LEFT JOIN users u ON u.id = i.created_by
      WHERE UPPER(i.code) = ? LIMIT 1
    `).get(normalized) as Record<string, unknown> | undefined;
    if (!row) {
      return { code: normalized, valid: false, reason: '邀请码不存在', autoApprove: false, role: 'user', inviterName: '', boundEmail: null, remainingUses: 0, expiresAt: null };
    }
    const inv = formatInvitationRow(row)!;
    let valid = inv.effectiveStatus === 'active';
    let reason = valid ? '' : (inv.effectiveStatus === 'revoked' ? '邀请码已吊销' : (inv.effectiveStatus === 'expired' ? '邀请码已过期' : '邀请码已用完'));
    if (valid && inv.boundEmail && email && inv.boundEmail.toLowerCase() !== email.toLowerCase()) {
      valid = false;
      reason = '该邀请码绑定了特定邮箱，与当前注册邮箱不符';
    }
    return {
      code: inv.code,
      valid,
      reason,
      autoApprove: inv.autoApprove,
      role: inv.role,
      inviterName: inv.createdByName,
      boundEmail: inv.boundEmail,
      remainingUses: inv.remainingUses,
      expiresAt: inv.expiresAt
    };
  };

  const registerUserWithPolicy: AuthRepo['registerUserWithPolicy'] = (input) =>
    runInTransaction(() => {
      const policy = getAuthPolicy();
      if (policy.registrationMode === 'closed') {
        throw new HttpStatusError(403, '系统当前暂停开放注册，请联系管理员', 'REGISTRATION_CLOSED');
      }
      const username = input.username.trim();
      const email = input.email ? input.email.trim().toLowerCase() : null;
      const inviteCode = String(input.inviteCode || '').trim().toUpperCase();
      const registerNote = String(input.registerNote || '').trim();

      if (policy.requireEmailOnRegister && !email) {
        throw new HttpStatusError(400, '当前站点要求注册时填写有效邮箱', 'EMAIL_REQUIRED');
      }

      const dupUser = sqlite.prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1').get(username);
      if (dupUser) throw new HttpStatusError(409, '该用户名已被占用', 'USERNAME_TAKEN');
      if (email) {
        const dupEmail = sqlite.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1').get(email);
        if (dupEmail) throw new HttpStatusError(409, '该邮箱已被注册', 'EMAIL_TAKEN');
      }

      let invRow: Record<string, unknown> | undefined;
      if (inviteCode) {
        invRow = sqlite.prepare('SELECT * FROM invitations WHERE UPPER(code) = ? LIMIT 1').get(inviteCode) as Record<string, unknown> | undefined;
        if (!invRow) throw new HttpStatusError(400, '邀请码不存在或已失效', 'INVALID_INVITE');
        const inv = formatInvitationRow(invRow)!;
        if (inv.effectiveStatus !== 'active') {
          throw new HttpStatusError(400, `邀请码不可用（状态：${inv.effectiveStatus}）`, 'INVALID_INVITE');
        }
        if (inv.boundEmail && (!email || inv.boundEmail.toLowerCase() !== email.toLowerCase())) {
          throw new HttpStatusError(400, '该邀请码已绑定指定邮箱，请使用匹配邮箱注册', 'INVITE_EMAIL_MISMATCH');
        }
      }

      let status: UserStatus = 'active';
      let role: UserRole = 'user';
      if (policy.registrationMode === 'invite_only') {
        if (!invRow) throw new HttpStatusError(403, '当前站点仅限受邀注册，请填写有效邀请码', 'INVITE_REQUIRED');
        status = Boolean(invRow.auto_approve) ? 'active' : 'pending';
        role = invRow.created_by_role === 'admin' && invRow.role === 'admin' ? 'admin' : 'user';
      } else if (policy.registrationMode === 'approval') {
        status = invRow && Boolean(invRow.auto_approve) ? 'active' : 'pending';
        if (invRow && invRow.created_by_role === 'admin' && invRow.role === 'admin') role = 'admin';
      } else if (policy.registrationMode === 'invite_or_approval') {
        if (invRow) {
          status = Boolean(invRow.auto_approve) ? 'active' : 'pending';
          if (invRow.created_by_role === 'admin' && invRow.role === 'admin') role = 'admin';
        } else {
          status = 'pending';
        }
      } else if (invRow && invRow.created_by_role === 'admin' && invRow.role === 'admin') {
        role = 'admin';
      }

      if (status === 'pending' && policy.requireReasonOnApproval && !registerNote) {
        throw new HttpStatusError(400, '当前注册需要管理员审核，请填写申请说明', 'APPROVAL_REASON_REQUIRED');
      }

      const now = nextTimestamp();
      const userId = `usr_${randomBytes(12).toString('hex')}`;

      if (invRow) {
        const invId = String(invRow.id);
        const maxUses = Number(invRow.max_uses ?? 1);
        const upd = maxUses > 0
          ? sqlite.prepare("UPDATE invitations SET used_count = used_count + 1, updated_at = ? WHERE id = ? AND status = 'active' AND used_count < max_uses").run(now, invId)
          : sqlite.prepare("UPDATE invitations SET used_count = used_count + 1, updated_at = ? WHERE id = ? AND status = 'active'").run(now, invId);
        if (Number(upd.changes) === 0) {
          throw new HttpStatusError(400, '邀请码名额已被用尽或已失效', 'INVALID_INVITE');
        }
        sqlite.prepare('INSERT INTO invitation_usages (invitation_id, code, user_id, username, used_at) VALUES (?, ?, ?, ?, ?)')
          .run(invId, String(invRow.code), userId, username, now);
      }

      sqlite.prepare(`
        INSERT INTO users (
          id, username, email, display_name, password_hash, role, status,
          invited_by, invite_code, register_note, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        userId,
        username,
        email,
        (input.displayName || username).trim().slice(0, 64),
         input.passwordHash,
        role,
        status,
        invRow ? String(invRow.created_by) : null,
        invRow ? String(invRow.code) : null,
        registerNote,
        now,
        now
      );
      strategyRepo.ensureOwnerBaselineStrategy(userId);
      return { user: getUserByIdInternal(userId)!, policy };
    });

  const recordUserLogin = (userId: string): void => {
    const now = nextTimestamp();
    sqlite.prepare('UPDATE users SET last_login_at = ?, login_count = login_count + 1, updated_at = ? WHERE id = ?').run(now, now, userId);
  };

  const updateUserProfile: AuthRepo['updateUserProfile'] = (userId, patch) =>
    runInTransaction(() => {
      const existing = getUserByIdInternal(userId, true);
      if (!existing) throw new HttpStatusError(404, '账号不存在');
      const nextEmail = patch.email !== undefined ? (patch.email ? patch.email.trim().toLowerCase() : null) : existing.email;
      if (nextEmail && nextEmail !== existing.email) {
        const dup = sqlite.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?) AND id <> ?').get(nextEmail, userId);
        if (dup) throw new HttpStatusError(409, '该邮箱已被其他账号使用');
      }
      const now = nextTimestamp();
      sqlite.prepare(`
        UPDATE users
        SET display_name = ?, email = ?, bio = ?, avatar_url = ?, password_hash = ?, updated_at = ?
        WHERE id = ?
      `).run(
        patch.displayName !== undefined ? patch.displayName.trim().slice(0, 64) : existing.displayName,
        nextEmail,
        patch.bio !== undefined ? patch.bio.trim().slice(0, 500) : existing.bio,
        patch.avatarUrl !== undefined ? (patch.avatarUrl ? patch.avatarUrl.trim() : null) : existing.avatarUrl,
        patch.passwordHash ?? existing.passwordHash,
        now,
        userId
      );
      return getUserByIdInternal(userId)!;
    });

  const createSession: AuthRepo['createSession'] = (userId, meta) =>
    runInTransaction(() => {
      const now = nextTimestamp();
      const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
      const id = `sess_${randomBytes(10).toString('hex')}`;
      const deviceLabel = resolveDeviceLabel(meta.deviceLabel, meta.userAgent);
      sqlite.prepare(`
        INSERT INTO sessions (token_hash, id, user_id, device_label, ip, user_agent, last_seen_at, expires_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(meta.tokenHash, id, userId, deviceLabel, meta.ip || '', (meta.userAgent || '').slice(0, 240), now, expiresAt, now);

      // Keep at most MAX_SESSIONS_PER_USER active sessions per user (evict oldest)
      sqlite.prepare(`
        DELETE FROM sessions WHERE user_id = ? AND token_hash NOT IN (
          SELECT token_hash FROM sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT ?
        )
      `).run(userId, userId, MAX_SESSIONS_PER_USER);

      return {
        id,
        userId,
        deviceLabel,
        ip: meta.ip || '',
        userAgent: (meta.userAgent || '').slice(0, 240),
        createdAt: now,
        lastSeenAt: now,
        expiresAt,
        isCurrent: true
      };
    });

  const getSessionUser = (rawToken: string): UserRecord | null => {
    if (!rawToken) return null;
    const tokenHash = hashToken(rawToken);
    const nowIso = new Date().toISOString();
    const sess = sqlite.prepare('SELECT user_id, expires_at, last_seen_at FROM sessions WHERE token_hash = ?').get(tokenHash) as
      | { user_id: string; expires_at: string; last_seen_at: string | null }
      | undefined;
    if (!sess) return null;
    if (sess.expires_at <= nowIso) {
      sqlite.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
      return null;
    }
    const user = getUserByIdInternal(sess.user_id);
    if (!user || user.status !== 'active') return null;
    const lastSeenMs = sess.last_seen_at ? Date.parse(sess.last_seen_at) : Number.NaN;
    if (!Number.isFinite(lastSeenMs) || Date.parse(nowIso) - lastSeenMs > LAST_SEEN_REFRESH_INTERVAL_MS) {
      sqlite.prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?').run(nowIso, tokenHash);
    }
    return user;
  };

  const deleteSession = (rawToken: string): { deleted: boolean } => {
    const res = sqlite.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(rawToken));
    return { deleted: Number(res.changes) > 0 };
  };

  const listUserSessions = (userId: string, currentTokenHash: string | null = null): SessionRecord[] => {
    const nowIso = new Date().toISOString();
    const rows = sqlite.prepare('SELECT * FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_seen_at DESC, created_at DESC')
      .all(userId, nowIso) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
      deviceLabel: String(r.device_label || 'web'),
      ip: String(r.ip || ''),
      userAgent: String(r.user_agent || ''),
      createdAt: String(r.created_at),
      lastSeenAt: String(r.last_seen_at || r.created_at),
      expiresAt: String(r.expires_at),
      isCurrent: Boolean(currentTokenHash && r.token_hash === currentTokenHash)
    }));
  };

  const revokeUserSession = (userId: string, sessionId: string, currentTokenHash: string | null = null) => {
    const row = sqlite.prepare('SELECT token_hash FROM sessions WHERE user_id = ? AND id = ?').get(userId, sessionId) as
      | { token_hash: string }
      | undefined;
    if (!row) return { revoked: false, revokedCurrent: false };
    const revokedCurrent = Boolean(currentTokenHash && row.token_hash === currentTokenHash);
    sqlite.prepare('DELETE FROM sessions WHERE token_hash = ?').run(row.token_hash);
    return { revoked: true, revokedCurrent };
  };

  const revokeOtherUserSessions = (userId: string, currentTokenHash: string): number => {
    const res = sqlite.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').run(userId, currentTokenHash);
    return Number(res.changes || 0);
  };

  const revokeAllUserSessions = (userId: string): number => {
    const res = sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    return Number(res.changes || 0);
  };

  const purgeGuestSandboxData = (sessionId: string): void => {
    const guestOwner = `guest_${sessionId}`;
    sqlite.prepare('DELETE FROM readings WHERE owner_id = ?').run(guestOwner);
    sqlite.prepare('DELETE FROM strategy_profiles WHERE owner_id = ?').run(guestOwner);
    sqlite.prepare('DELETE FROM optimization_runs WHERE owner_id = ?').run(guestOwner);
    sqlite.prepare('DELETE FROM ai_configs WHERE owner_id = ?').run(guestOwner);
    sqlite.prepare('DELETE FROM user_ai_preferences WHERE owner_id = ?').run(guestOwner);
    sqlite.prepare('DELETE FROM sync_sequences WHERE owner_id = ?').run(guestOwner);
  };

  const purgeExpiredSessions = () =>
    runInTransaction(() => {
      const nowIso = new Date().toISOString();
      const uRes = sqlite.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso);
      const expiredGuests = sqlite.prepare('SELECT id, token_hash FROM access_code_sessions WHERE expires_at <= ?').all(nowIso) as Array<{ id: string; token_hash: string }>;
      for (const g of expiredGuests) {
        purgeGuestSandboxData(g.id);
        sqlite.prepare('DELETE FROM access_code_sessions WHERE token_hash = ?').run(g.token_hash);
      }
      return { expiredUserSessions: Number(uRes.changes || 0), expiredGuestSessions: expiredGuests.length };
    });

  const getUserAccountStats = (userId: string, role: UserRole): UserAccountStats => {
    const agg = sqlite.prepare(`
      SELECT COUNT(*) AS readings_count,
        COALESCE(SUM(CASE WHEN v.outcome IN ('accurate','partial','inaccurate') THEN 1 ELSE 0 END), 0) AS verified_count,
        COALESCE(SUM(CASE WHEN v.outcome = 'accurate' THEN 1.0 WHEN v.outcome = 'partial' THEN 0.5 ELSE 0 END), 0) AS weighted_ok
      FROM readings r
      LEFT JOIN verifications v ON v.owner_id = r.owner_id AND v.chart_id = r.chart_id AND v.deleted_at IS NULL
      WHERE r.owner_id = ? AND r.deleted_at IS NULL
    `).get(userId) as { readings_count: number; verified_count: number; weighted_ok: number };
    const verifiedCount = Number(agg.verified_count || 0);
    const activeStrategy = strategyRepo.getActiveStrategy(userId);
    const sessionsCount = listUserSessions(userId).length;
    const invRow = sqlite.prepare('SELECT COUNT(*) AS cnt, COALESCE(SUM(used_count), 0) AS used_sum FROM invitations WHERE created_by = ?').get(userId) as { cnt: number; used_sum: number };
    const policy = getAuthPolicy();
    const createdCount = Number(invRow.cnt || 0);
    return {
      readingsCount: Number(agg.readings_count || 0),
      verifiedCount,
      accuracyRate: verifiedCount > 0 ? Math.round((Number(agg.weighted_ok || 0) / verifiedCount) * 10000) / 10000 : 0,
      activeStrategyVersion: activeStrategy.version,
      activeSessionsCount: sessionsCount,
      inviteCreatedCount: createdCount,
      inviteUsedTotal: Number(invRow.used_sum || 0),
      inviteQuotaRemaining: role === 'admin' ? null : Math.max(0, policy.userInviteQuota - createdCount)
    };
  };

  const clearUserData: AuthRepo['clearUserData'] = (userId, options = {}) =>
    runInTransaction(() => {
      const now = nextTimestamp();
      const existingReadings = sqlite.prepare('SELECT chart_id FROM readings WHERE owner_id = ?').all(userId) as Array<{ chart_id: string }>;
      const insCleared = sqlite.prepare('INSERT OR REPLACE INTO cleared_readings (owner_id, chart_id, cleared_at, sync_seq) VALUES (?, ?, ?, ?)');
      for (const r of existingReadings) {
        insCleared.run(userId, r.chart_id, now, nextSyncSeq(userId));
      }
      const interpChanges = Number(sqlite.prepare('DELETE FROM ai_interpretations WHERE owner_id = ?').run(userId).changes || 0);
      const verChanges = Number(sqlite.prepare('DELETE FROM verifications WHERE owner_id = ?').run(userId).changes || 0);
      const readingChanges = Number(sqlite.prepare('DELETE FROM readings WHERE owner_id = ?').run(userId).changes || 0);
      let stratChanges = 0;
      if (options.includeStrategies) {
        sqlite.prepare('DELETE FROM optimization_runs WHERE owner_id = ?').run(userId);
        stratChanges = Number(sqlite.prepare('DELETE FROM strategy_profiles WHERE owner_id = ?').run(userId).changes || 0);
        strategyRepo.ensureOwnerBaselineStrategy(userId);
      }
      return { readings: readingChanges, verifications: verChanges, interpretations: interpChanges, strategies: stratChanges };
    });

  const countActiveAdmins = (): number => {
    const row = sqlite.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND status = 'active'").get() as { cnt: number };
    return Number(row.cnt || 0);
  };

  const selfDeleteUser = (userId: string): { deleted: boolean; username: string } =>
    runInTransaction(() => {
      const target = getUserByIdInternal(userId);
      if (!target) throw new HttpStatusError(404, '账号不存在');
      if (target.role === 'admin' && target.status === 'active' && countActiveAdmins() <= 1) {
        throw new HttpStatusError(400, '系统必须至少保留 1 位活跃管理员，无法注销最后一个管理员账号');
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

  const getAccountInvitesOverview: AuthRepo['getAccountInvitesOverview'] = (userId, role) => {
    const policy = getAuthPolicy();
    const rows = sqlite.prepare(`
      SELECT i.*, COALESCE(u.display_name, u.username) AS created_by_name
      FROM invitations i
      LEFT JOIN users u ON u.id = i.created_by
      WHERE i.created_by = ?
      ORDER BY i.created_at DESC
    `).all(userId) as Array<Record<string, unknown>>;
    const usagesMap = loadInviteUsagesMap(rows.map((r) => String(r.id)));
    const items = rows.map((r) => formatInvitationRow(r, usagesMap.get(String(r.id)) || [])!);
    const used = items.length;
    return {
      items,
      quota: policy.userInviteQuota,
      used,
      remaining: role === 'admin' ? null : Math.max(0, policy.userInviteQuota - used),
      allowUserInvite: role === 'admin' || policy.allowUserInvite
    };
  };

  const createAccountInvite: AuthRepo['createAccountInvite'] = (userId, role, input) =>
    runInTransaction(() => {
      const policy = getAuthPolicy();
      if (role !== 'admin' && !policy.allowUserInvite) {
        throw new HttpStatusError(403, '管理员当前未开放普通用户生成邀请码');
      }
      const existingCount = Number((sqlite.prepare('SELECT COUNT(*) AS cnt FROM invitations WHERE created_by = ?').get(userId) as { cnt: number }).cnt);
      if (role !== 'admin' && existingCount >= policy.userInviteQuota) {
        throw new HttpStatusError(400, `您的邀请码创建配额已用完（上限 ${policy.userInviteQuota} 个）`);
      }
      const now = nextTimestamp();
      const id = `inv_${randomBytes(10).toString('hex')}`;
      const code = generateReadableCode('YJ');
      const expiresAt = input.expiresInDays && input.expiresInDays > 0
        ? new Date(Date.now() + input.expiresInDays * 86400 * 1000).toISOString()
        : null;
      const maxUses = role === 'admin' ? Math.max(0, input.maxUses ?? 1) : 1;
      const autoApprove = role === 'admin' ? true : policy.userInviteAutoApprove;
      sqlite.prepare(`
        INSERT INTO invitations (
          id, code, created_by, created_by_role, role, auto_approve, max_uses, used_count,
          bound_email, note, status, expires_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'user', ?, ?, 0, ?, ?, 'active', ?, ?, ?)
      `).run(
        id, code, userId, role, autoApprove ? 1 : 0, maxUses,
        input.boundEmail ? input.boundEmail.trim().toLowerCase() : null,
        String(input.note || '').trim().slice(0, 200), expiresAt, now, now
      );
      const invite = getInvitationById(id)!;
      return {
        invite,
        remainingQuota: role === 'admin' ? null : Math.max(0, policy.userInviteQuota - (existingCount + 1)),
        unlimited: role === 'admin'
      };
    });

  const revokeAccountInvite: AuthRepo['revokeAccountInvite'] = (userId, inviteId) =>
    runInTransaction(() => {
      const inv = getInvitationById(inviteId);
      if (!inv || inv.createdBy !== userId) throw new HttpStatusError(404, '未找到该邀请码');
      if (inv.usedCount === 0) {
        sqlite.prepare('DELETE FROM invitations WHERE id = ?').run(inviteId);
        return { invite: { ...inv, status: 'revoked', effectiveStatus: 'revoked' }, deletedUnused: true };
      }
      sqlite.prepare("UPDATE invitations SET status = 'revoked', updated_at = ? WHERE id = ?").run(nextTimestamp(), inviteId);
      return { invite: getInvitationById(inviteId)!, deletedUnused: false };
    });

  const loadAccessCodeUsages = (ids: string[]) => {
    const map = new Map<string, AccessCodeRecord['usages']>();
    if (ids.length === 0) return map;
    const rows = sqlite.prepare(`
      SELECT id, access_code_id, ip, user_agent, used_at FROM (
        SELECT id, access_code_id, ip, user_agent, used_at,
          ROW_NUMBER() OVER (PARTITION BY access_code_id ORDER BY id DESC) AS rn
        FROM access_code_usages
        WHERE access_code_id IN (${ids.map(() => '?').join(',')})
      ) WHERE rn <= 50
      ORDER BY id DESC
    `).all(...ids) as Array<Record<string, unknown>>;
    for (const r of rows) {
      const k = String(r.access_code_id);
      if (!map.has(k)) map.set(k, []);
      map.get(k)!.push({
        id: Number(r.id),
        ip: r.ip ? String(r.ip) : null,
        deviceLabel: resolveDeviceLabel('', String(r.user_agent || '')),
        usedAt: String(r.used_at)
      });
    }
    return map;
  };

  const getAccessCodeById = (id: string): AccessCodeRecord | null => {
    const row = sqlite.prepare(`
      SELECT a.*, COALESCE(u.display_name, u.username) AS created_by_name
      FROM access_codes a LEFT JOIN users u ON u.id = a.created_by WHERE a.id = ?
    `).get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    const nowIso = new Date().toISOString();
    const activeCnt = Number((sqlite.prepare('SELECT COUNT(*) AS cnt FROM access_code_sessions WHERE access_code_id = ? AND expires_at > ?').get(id, nowIso) as { cnt: number }).cnt);
    return formatAccessCodeRow(row, loadAccessCodeUsages([id]).get(id) || [], activeCnt);
  };

  const redeemAccessCode: AuthRepo['redeemAccessCode'] = ({ code, ip = '', userAgent = '' }) =>
    runInTransaction(() => {
      const policy = getAuthPolicy();
      if (!policy.allowAccessCode) {
        throw new HttpStatusError(403, '站点当前未开启访问码通行方式', 'ACCESS_CODE_DISABLED');
      }
      const normalized = String(code || '').trim().toUpperCase();
      if (!normalized) throw new HttpStatusError(400, '请输入有效访问码');
      const row = sqlite.prepare('SELECT * FROM access_codes WHERE UPPER(code) = ? LIMIT 1').get(normalized) as
        | Record<string, unknown>
        | undefined;
      if (!row) throw new HttpStatusError(401, '访问码无效或不存在', 'INVALID_ACCESS_CODE');
      const ac = formatAccessCodeRow(row)!;
      if (ac.effectiveStatus !== 'active') {
        throw new HttpStatusError(403, `访问码不可用（状态：${ac.effectiveStatus}）`, 'INVALID_ACCESS_CODE');
      }

      const now = nextTimestamp();
      // Atomic conditional increment prevents concurrent over-redemption!
      const upd = ac.maxUses > 0
        ? sqlite.prepare("UPDATE access_codes SET used_count = used_count + 1, last_used_at = ?, updated_at = ? WHERE id = ? AND status = 'active' AND used_count < max_uses").run(now, now, ac.id)
        : sqlite.prepare("UPDATE access_codes SET used_count = used_count + 1, last_used_at = ?, updated_at = ? WHERE id = ? AND status = 'active'").run(now, now, ac.id);
      if (Number(upd.changes) === 0) {
        throw new HttpStatusError(403, '访问码使用次数已耗尽或已吊销', 'ACCESS_CODE_EXHAUSTED');
      }

      const { token: passToken, tokenHash } = generateSessionToken();
      const sessionId = `acs_${randomBytes(10).toString('hex')}`;
      const sessionHours = Math.max(1, Math.min(720, ac.sessionHours || policy.accessCodeSessionHours || 24));
      const maxAgeSec = sessionHours * 3600;
      const expiresAt = new Date(Date.now() + maxAgeSec * 1000).toISOString();

      sqlite.prepare(`
        INSERT INTO access_code_sessions (token_hash, id, access_code_id, code, ip, user_agent, last_seen_at, expires_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(tokenHash, sessionId, ac.id, ac.code, ip.slice(0, 64), userAgent.slice(0, 240), now, expiresAt, now);

      sqlite.prepare('INSERT INTO access_code_usages (access_code_id, code, ip, user_agent, used_at) VALUES (?, ?, ?, ?, ?)')
        .run(ac.id, ac.code, ip.slice(0, 64), userAgent.slice(0, 240), now);

      const refreshed = getAccessCodeById(ac.id)!;
      return {
        passToken,
        maxAgeSec,
        accessPass: {
          id: sessionId,
          accessCodeId: refreshed.id,
          code: refreshed.code,
          note: refreshed.note,
          maxUses: refreshed.maxUses,
          usedCount: refreshed.usedCount,
          remainingUses: refreshed.remainingUses,
          sessionHours,
          ip: ip || null,
          userAgent: userAgent.slice(0, 240),
          lastSeenAt: now,
          expiresAt,
          createdAt: now
        }
      };
    });

  const getAccessCodeSession = (rawPassToken: string): AccessCodeSessionRecord | null => {
    if (!rawPassToken) return null;
    const tokenHash = hashToken(rawPassToken);
    const nowIso = new Date().toISOString();
    const row = sqlite.prepare(`
      SELECT s.*, a.note, a.max_uses, a.used_count, a.session_hours, a.status AS code_status, a.expires_at AS code_expires_at
      FROM access_code_sessions s
      JOIN access_codes a ON a.id = s.access_code_id
      WHERE s.token_hash = ?
    `).get(tokenHash) as Record<string, unknown> | undefined;
    if (!row) return null;
    if (String(row.expires_at) <= nowIso || row.code_status === 'revoked' || (row.code_expires_at && String(row.code_expires_at) <= nowIso)) {
      runInTransaction(() => {
        purgeGuestSandboxData(String(row.id));
        sqlite.prepare('DELETE FROM access_code_sessions WHERE token_hash = ?').run(tokenHash);
      });
      return null;
    }
    const lastSeenMs = row.last_seen_at ? Date.parse(String(row.last_seen_at)) : Number.NaN;
    const shouldRefresh = !Number.isFinite(lastSeenMs) || Date.parse(nowIso) - lastSeenMs > LAST_SEEN_REFRESH_INTERVAL_MS;
    if (shouldRefresh) {
      sqlite.prepare('UPDATE access_code_sessions SET last_seen_at = ? WHERE token_hash = ?').run(nowIso, tokenHash);
    }
    const maxUses = Number(row.max_uses ?? 1);
    const usedCount = Number(row.used_count ?? 0);
    return {
      id: String(row.id),
      accessCodeId: String(row.access_code_id),
      code: String(row.code),
      note: String(row.note || ''),
      maxUses,
      usedCount,
      remainingUses: maxUses === 0 ? null : Math.max(0, maxUses - usedCount),
      sessionHours: Number(row.session_hours ?? 24),
      ip: row.ip ? String(row.ip) : null,
      userAgent: String(row.user_agent || ''),
      lastSeenAt: shouldRefresh ? nowIso : String(row.last_seen_at || nowIso),
      expiresAt: String(row.expires_at),
      createdAt: String(row.created_at)
    };
  };

  const revokeAccessCodeSession = (rawPassToken: string): { deleted: boolean } =>
    runInTransaction(() => {
      const tokenHash = hashToken(rawPassToken);
      const row = sqlite.prepare('SELECT id FROM access_code_sessions WHERE token_hash = ?').get(tokenHash) as { id: string } | undefined;
      if (!row) return { deleted: false };
      purgeGuestSandboxData(row.id);
      sqlite.prepare('DELETE FROM access_code_sessions WHERE token_hash = ?').run(tokenHash);
      return { deleted: true };
    });

  const revokeAccessCodeSessionById = (sessionId: string): { deleted: boolean } =>
    runInTransaction(() => {
      const row = sqlite.prepare('SELECT token_hash FROM access_code_sessions WHERE id = ?').get(sessionId) as { token_hash: string } | undefined;
      if (!row) return { deleted: false };
      purgeGuestSandboxData(sessionId);
      sqlite.prepare('DELETE FROM access_code_sessions WHERE token_hash = ?').run(row.token_hash);
      return { deleted: true };
    });

  const listActiveGuestSessions = (): AccessCodeSessionRecord[] => {
    const nowIso = new Date().toISOString();
    const rows = sqlite.prepare(`
      SELECT s.*, a.note, a.max_uses, a.used_count, a.session_hours
      FROM access_code_sessions s
      JOIN access_codes a ON a.id = s.access_code_id
      WHERE s.expires_at > ? AND a.status = 'active'
      ORDER BY s.created_at DESC
    `).all(nowIso) as Array<Record<string, unknown>>;
    return rows.map((row) => {
      const maxUses = Number(row.max_uses ?? 1);
      const usedCount = Number(row.used_count ?? 0);
      return {
        id: String(row.id),
        accessCodeId: String(row.access_code_id),
        code: String(row.code),
        note: String(row.note || ''),
        maxUses,
        usedCount,
        remainingUses: maxUses === 0 ? null : Math.max(0, maxUses - usedCount),
        sessionHours: Number(row.session_hours ?? 24),
        ip: row.ip ? String(row.ip) : null,
        userAgent: String(row.user_agent || ''),
        lastSeenAt: row.last_seen_at ? String(row.last_seen_at) : null,
        expiresAt: String(row.expires_at),
        createdAt: String(row.created_at)
      };
    });
  };

  const listInvitationsAdmin: AuthRepo['listInvitationsAdmin'] = (filters = {}) => {
    const nowIso = new Date().toISOString();
    const where: string[] = [];
    const params: string[] = [];
    if (filters.createdBy) {
      where.push('i.created_by = ?');
      params.push(filters.createdBy);
    }
    const statusPred = buildEffectiveStatusPredicate(filters.status, nowIso, params, 'i');
    if (statusPred) where.push(statusPred);
    if (filters.search?.trim()) {
      const kw = `%${escapeSqlLike(filters.search.trim())}%`;
      where.push("(i.code LIKE ? ESCAPE '\\' OR i.note LIKE ? ESCAPE '\\' OR COALESCE(i.bound_email, '') LIKE ? ESCAPE '\\')");
      params.push(kw, kw, kw);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = sqlite.prepare(`
      SELECT i.*, COALESCE(u.display_name, u.username) AS created_by_name
      FROM invitations i LEFT JOIN users u ON u.id = i.created_by
      ${whereSql}
      ORDER BY i.created_at DESC
    `).all(...params) as Array<Record<string, unknown>>;
    const usagesMap = loadInviteUsagesMap(rows.map((r) => String(r.id)));
    const items = rows.map((r) => formatInvitationRow(r, usagesMap.get(String(r.id)) || [])!);
    return { items, total: items.length };
  };

  const createInvitationsAdmin: AuthRepo['createInvitationsAdmin'] = (input) =>
    runInTransaction(() => {
      const count = Math.min(20, Math.max(1, input.count ?? 1));
      const now = nextTimestamp();
      const expiresAt = input.expiresInDays && input.expiresInDays > 0
        ? new Date(Date.now() + input.expiresInDays * 86400 * 1000).toISOString()
        : null;
      const created: InvitationRecord[] = [];
      for (let i = 0; i < count; i++) {
        const id = `inv_${randomBytes(10).toString('hex')}`;
        const code = generateReadableCode(input.prefix || 'YJ');
        sqlite.prepare(`
          INSERT INTO invitations (
            id, code, created_by, created_by_role, role, auto_approve, max_uses, used_count,
            bound_email, note, status, expires_at, created_at, updated_at
          ) VALUES (?, ?, ?, 'admin', ?, ?, ?, 0, ?, ?, 'active', ?, ?, ?)
        `).run(
          id, code, input.createdBy, input.role || 'user', input.autoApprove !== false ? 1 : 0,
          input.maxUses ?? 1, input.boundEmail ? input.boundEmail.trim().toLowerCase() : null,
          String(input.note || '').trim().slice(0, 200), expiresAt, now, now
        );
        created.push(getInvitationById(id)!);
      }
      return created;
    });

  const updateInvitationAdmin: AuthRepo['updateInvitationAdmin'] = (id, patch) =>
    runInTransaction(() => {
      const cur = getInvitationById(id);
      if (!cur) throw new HttpStatusError(404, `未找到邀请码 ID: ${id}`);
      const expiresAt = patch.expiresInDays === undefined
        ? cur.expiresAt
        : (patch.expiresInDays && patch.expiresInDays > 0 ? new Date(Date.now() + patch.expiresInDays * 86400 * 1000).toISOString() : null);
      sqlite.prepare(`
        UPDATE invitations
        SET status = ?, role = ?, auto_approve = ?, max_uses = ?, bound_email = ?, note = ?, expires_at = ?, updated_at = ?
        WHERE id = ?
      `).run(
        patch.status ?? cur.status,
        patch.role ?? cur.role,
        (patch.autoApprove ?? cur.autoApprove) ? 1 : 0,
        patch.maxUses ?? cur.maxUses,
        patch.boundEmail !== undefined ? (patch.boundEmail ? patch.boundEmail.trim().toLowerCase() : null) : cur.boundEmail,
        patch.note !== undefined ? patch.note.trim().slice(0, 200) : cur.note,
        expiresAt,
        nextTimestamp(),
        id
      );
      return getInvitationById(id)!;
    });

  const deleteInvitationAdmin: AuthRepo['deleteInvitationAdmin'] = (id) =>
    runInTransaction(() => {
      const cur = getInvitationById(id);
      if (!cur) throw new HttpStatusError(404, `未找到邀请码 ID: ${id}`);
      sqlite.prepare('DELETE FROM invitation_usages WHERE invitation_id = ?').run(id);
      sqlite.prepare('DELETE FROM invitations WHERE id = ?').run(id);
      return { deleted: true, code: cur.code };
    });

  const listAccessCodesAdmin: AuthRepo['listAccessCodesAdmin'] = (filters = {}) => {
    const nowIso = new Date().toISOString();
    const where: string[] = [];
    const params: string[] = [];
    const statusPred = buildEffectiveStatusPredicate(filters.status, nowIso, params, 'a');
    if (statusPred) where.push(statusPred);
    if (filters.search?.trim()) {
      const kw = `%${escapeSqlLike(filters.search.trim())}%`;
      where.push("(a.code LIKE ? ESCAPE '\\' OR a.note LIKE ? ESCAPE '\\')");
      params.push(kw, kw);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = Number((sqlite.prepare(`SELECT COUNT(*) AS cnt FROM access_codes a ${whereSql}`).get(...params) as { cnt: number }).cnt);
    const offset = Math.max(0, Number(filters.offset) || 0);
    const limit = Math.min(200, Math.max(1, Number(filters.limit) || 100));
    const rows = sqlite.prepare(`
      SELECT a.*, COALESCE(u.display_name, u.username) AS created_by_name
      FROM access_codes a LEFT JOIN users u ON u.id = a.created_by
      ${whereSql}
      ORDER BY a.created_at DESC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset) as Array<Record<string, unknown>>;
    const ids = rows.map((r) => String(r.id));
    const usagesMap = loadAccessCodeUsages(ids);
    const sessCounts = new Map<string, number>();
    if (ids.length > 0) {
      const sRows = sqlite.prepare(`
        SELECT access_code_id, COUNT(*) AS cnt FROM access_code_sessions
        WHERE expires_at > ? AND access_code_id IN (${ids.map(() => '?').join(',')})
        GROUP BY access_code_id
      `).all(nowIso, ...ids) as Array<{ access_code_id: string; cnt: number }>;
      for (const s of sRows) sessCounts.set(s.access_code_id, Number(s.cnt));
    }
    const items = rows.map((r) => formatAccessCodeRow(r, usagesMap.get(String(r.id)) || [], sessCounts.get(String(r.id)) || 0)!);
    return { items, total };
  };

  const createAccessCodesAdmin: AuthRepo['createAccessCodesAdmin'] = (input) =>
    runInTransaction(() => {
      const policy = getAuthPolicy();
      const count = Math.min(20, Math.max(1, input.count ?? 1));
      const now = nextTimestamp();
      const expiresAt = input.expiresInDays && input.expiresInDays > 0
        ? new Date(Date.now() + input.expiresInDays * 86400 * 1000).toISOString()
        : null;
      const sessionHours = input.sessionHours ?? policy.accessCodeSessionHours ?? 24;
      const created: AccessCodeRecord[] = [];
      for (let i = 0; i < count; i++) {
        const id = `ac_${randomBytes(10).toString('hex')}`;
        const code = generateReadableCode(input.prefix || 'AK');
        sqlite.prepare(`
          INSERT INTO access_codes (
            id, code, created_by, max_uses, used_count, session_hours, note, status, expires_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, 0, ?, ?, 'active', ?, ?, ?)
        `).run(id, code, input.createdBy, input.maxUses ?? 1, sessionHours, String(input.note || '').trim().slice(0, 200), expiresAt, now, now);
        created.push(getAccessCodeById(id)!);
      }
      return created;
    });

  const updateAccessCodeAdmin: AuthRepo['updateAccessCodeAdmin'] = (id, patch) =>
    runInTransaction(() => {
      const cur = getAccessCodeById(id);
      if (!cur) throw new HttpStatusError(404, `未找到访问码 ID: ${id}`);
      const expiresAt = patch.expiresInDays === undefined
        ? cur.expiresAt
        : (patch.expiresInDays && patch.expiresInDays > 0 ? new Date(Date.now() + patch.expiresInDays * 86400 * 1000).toISOString() : null);
      const nextStatus = patch.status ?? cur.status;
      sqlite.prepare(`
        UPDATE access_codes SET status = ?, max_uses = ?, session_hours = ?, note = ?, expires_at = ?, updated_at = ?
        WHERE id = ?
      `).run(nextStatus, patch.maxUses ?? cur.maxUses, patch.sessionHours ?? cur.sessionHours, patch.note !== undefined ? patch.note.trim().slice(0, 200) : cur.note, expiresAt, nextTimestamp(), id);
      if (nextStatus === 'revoked') {
        const sessions = sqlite.prepare('SELECT id FROM access_code_sessions WHERE access_code_id = ?').all(id) as Array<{ id: string }>;
        for (const s of sessions) purgeGuestSandboxData(s.id);
        sqlite.prepare('DELETE FROM access_code_sessions WHERE access_code_id = ?').run(id);
      }
      return getAccessCodeById(id)!;
    });

  const deleteAccessCodeAdmin: AuthRepo['deleteAccessCodeAdmin'] = (id) =>
    runInTransaction(() => {
      const cur = getAccessCodeById(id);
      if (!cur) throw new HttpStatusError(404, `未找到访问码 ID: ${id}`);
      const sessions = sqlite.prepare('SELECT id FROM access_code_sessions WHERE access_code_id = ?').all(id) as Array<{ id: string }>;
      for (const s of sessions) purgeGuestSandboxData(s.id);
      sqlite.prepare('DELETE FROM access_codes WHERE id = ?').run(id);
      return { deleted: true, code: cur.code };
    });

  ensureDefaultAuthPolicy();

  return {
    ensureDefaultAdmin,
    getAuthPolicy,
    updateAuthPolicy,
    recordAuditLog,
    listAuditLogs,
    listAccountSecurityLogs,
    findUserByAccount,
    getUserById: getUserByIdInternal as AuthRepo['getUserById'],
    inspectInvitation,
    registerUserWithPolicy,
    recordUserLogin,
    updateUserProfile,
    createSession,
    getSessionUser,
    deleteSession,
    listUserSessions,
    revokeUserSession,
    revokeOtherUserSessions,
    revokeAllUserSessions,
    purgeExpiredSessions,
    getUserAccountStats,
    clearUserData,
    selfDeleteUser,
    getInvitationById,
    getAccountInvitesOverview,
    createAccountInvite,
    revokeAccountInvite,
    getAccessCodeById,
    redeemAccessCode,
    getAccessCodeSession,
    revokeAccessCodeSession,
    revokeAccessCodeSessionById,
    listActiveGuestSessions,
    purgeGuestSandboxData,
    listInvitationsAdmin,
    createInvitationsAdmin,
    updateInvitationAdmin,
    deleteInvitationAdmin,
    listAccessCodesAdmin,
    createAccessCodesAdmin,
    updateAccessCodeAdmin,
    deleteAccessCodeAdmin,
    countActiveAdmins
  };
}
