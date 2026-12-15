import { randomBytes } from 'node:crypto';
import {
  generateSessionToken,
  hashPassword,
  hashToken,
  resolveDeviceLabel,
  validateAvatarUrl,
  validateEmail,
  validatePasswordStrength,
  validateUsername
} from '../auth/auth.mjs';
import { hasVaultKey } from '../server/crypto-vault.mjs';
import { getKeyringStatus } from '../server/keyring.mjs';
import {
  escapeSqlLike,
  formatAccessCodeRow,
  formatAuditLogRow,
  formatInvitationRow,
  formatUserRow,
  generateInviteCode,
  getDefaultAuthPolicy,
  normalizeAuthPolicy,
  normalizeIdList,
  USER_WITH_REFS_SELECT,
  VALID_ACCESS_CODE_STATUSES,
  VALID_BATCH_USER_ACTIONS,
  VALID_INVITE_STATUSES,
  VALID_ROLES,
  VALID_USER_STATUSES
} from './schema.mjs';

const MAX_SESSIONS_PER_USER = 20;

const USER_SORT_SQL = {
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

/**
 * 构建账号全生命周期、注册策略、邀请码、多设备会话、管理员用户治理与安全审计仓储。
 *
 * @param {object} deps 仓储依赖
 * @param {import('node:sqlite').DatabaseSync} deps.sqlite SQLite 连接实例
 * @param {(fn: () => any) => any} deps.runInTransaction 事务执行器
 * @param {() => string} deps.nextTimestamp 单调递增 ISO 时间戳生成器
 * @param {(ownerId?: string) => void} deps.ensureOwnerBaselineStrategy 租户基线策略确保器
 * @param {() => object} deps.getGlobalDefaultStrategy 全局默认策略读取器
 * @param {(ownerId?: string) => object} deps.getActiveStrategy 租户当前激活策略读取器
 * @param {(ownerId?: string) => Array<object>} deps.listStrategies 租户策略列表读取器
 * @param {(opts?: object) => { items: Array<object>, total: number }} deps.listReadings 租户卦录列表读取器
 * @param {(ownerId?: string) => object} deps.getVerificationAnalytics 租户验卦分析读取器
 * @param {() => object} deps.getAiPolicy 统一 AI 托管策略读取器
 * @param {() => object} deps.getManagedAiOverviewSummary 托管 AI 概览统计读取器
 * @param {() => object} deps.loadUserAiAccessContext 批量用户 AI 接入上下文预加载器
 * @param {(userId: string, userRole: string, ctx: object) => { aiAccessMode: string, aiEffectiveLabel: string }} deps.computeUserAiAccess 单用户 AI 接入状态计算器
 * @param {() => number} deps.countActiveAnnouncements 生效系统公告计数读取器
 * @returns {object} 账号管理仓储方法集合
 */
export function createAccountRepo({
  sqlite,
  runInTransaction,
  nextTimestamp,
  ensureOwnerBaselineStrategy,
  getGlobalDefaultStrategy,
  getActiveStrategy,
  listStrategies,
  listReadings,
  getVerificationAnalytics,
  getAiPolicy,
  getManagedAiOverviewSummary,
  loadUserAiAccessContext,
  computeUserAiAccess,
  countActiveAnnouncements
}) {
  const ensureDefaultAdmin = () => runInTransaction(() => {
    const existingAdmin = sqlite.prepare("SELECT * FROM users WHERE role = 'admin' ORDER BY created_at ASC LIMIT 1").get();
    if (existingAdmin) {
      return { created: false, admin: formatUserRow(existingAdmin, false) };
    }
    const password = String(process.env.YIJING_ADMIN_PASSWORD || '').trim();
    if (!password) return { created: false, admin: null };
    const username = String(process.env.YIJING_ADMIN_USERNAME || 'admin').trim() || 'admin';
    const displayName = (String(process.env.YIJING_ADMIN_NAME || '系统管理员').trim() || '系统管理员').slice(0, 64);
    const now = nextTimestamp();
    const sameName = sqlite.prepare('SELECT * FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1').get(username);
    if (sameName) {
      throw new Error('初始管理员用户名已由普通账号使用；请设置独立的 YIJING_ADMIN_USERNAME');
    }
    const id = `usr_${randomBytes(12).toString('hex')}`;
    const passwordHash = hashPassword(password);
    sqlite.prepare(`
      INSERT INTO users (id, username, email, display_name, password_hash, role, status, created_at, updated_at)
      VALUES (?, ?, NULL, ?, ?, 'admin', 'active', ?, ?)
    `).run(id, username, displayName, passwordHash, now, now);
    ensureOwnerBaselineStrategy(id);
    return { created: true, admin: formatUserRow(sqlite.prepare('SELECT * FROM users WHERE id = ?').get(id), false) };
  });

  const ensureDefaultAuthPolicy = () => {
    const existing = sqlite.prepare("SELECT key FROM system_settings WHERE key = 'auth_policy'").get();
    if (!existing) {
      const now = nextTimestamp();
      sqlite.prepare(`
        INSERT INTO system_settings (key, value_json, updated_by, updated_at)
        VALUES ('auth_policy', ?, 'system', ?)
      `).run(JSON.stringify(getDefaultAuthPolicy()), now);
    }
  };

  const getAuthPolicy = () => {
    const defaults = getDefaultAuthPolicy();
    const row = sqlite.prepare("SELECT value_json FROM system_settings WHERE key = 'auth_policy'").get();
    if (!row) return defaults;
    return normalizeAuthPolicy(JSON.parse(row.value_json), defaults);
  };

  const updateAuthPolicy = (patch = {}, updatedBy = null) => runInTransaction(() => {
    const nextPolicy = normalizeAuthPolicy(patch, getAuthPolicy());
    const now = nextTimestamp();
    sqlite.prepare(`
      INSERT INTO system_settings (key, value_json, updated_by, updated_at)
      VALUES ('auth_policy', ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        value_json = excluded.value_json,
        updated_by = excluded.updated_by,
        updated_at = excluded.updated_at
    `).run(JSON.stringify(nextPolicy), updatedBy || null, now);
    return nextPolicy;
  });

  const recordAuditLog = ({
    actorId = null,
    actorUsername = null,
    action,
    targetType = null,
    targetId = null,
    ip = null,
    requestId = null,
    status = 'ok',
    detail = null
  }) => {
    const cleanAction = String(action || '').trim();
    if (!cleanAction) {
      throw new Error('审计日志缺少必填动作标识 action');
    }
    const createdAt = nextTimestamp();
    const detailJson = detail !== null && detail !== undefined ? JSON.stringify(detail) : null;
    const res = sqlite.prepare(`
      INSERT INTO audit_logs (
        actor_id, actor_username, action, target_type, target_id,
        ip, request_id, status, detail_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      actorId ? String(actorId) : null,
      actorUsername ? String(actorUsername) : null,
      cleanAction,
      targetType ? String(targetType) : null,
      targetId !== null && targetId !== undefined ? String(targetId) : null,
      ip ? String(ip).slice(0, 64) : null,
      requestId ? String(requestId).slice(0, 64) : null,
      String(status || 'ok'),
      detailJson,
      createdAt
    );
    return formatAuditLogRow(sqlite.prepare('SELECT * FROM audit_logs WHERE id = ?').get(res.lastInsertRowid));
  };

  const listAuditLogs = ({ action, actor, status, search, since, until, limit = 80, offset = 0 } = {}) => {
    const where = [];
    const params = [];
    if (action && String(action).trim()) {
      const act = String(action).trim();
      if (act.includes('.')) {
        where.push('action = ?');
        params.push(act);
      } else {
        where.push('(action = ? OR action LIKE ?)');
        params.push(act, `${act}.%`);
      }
    }
    if (actor && String(actor).trim()) {
      const kw = String(actor).trim();
      where.push('(actor_id = ? OR LOWER(COALESCE(actor_username, \'\')) LIKE LOWER(?))');
      params.push(kw, `%${kw}%`);
    }
    if (status && String(status).trim()) {
      where.push('status = ?');
      params.push(String(status).trim());
    }
    if (since && String(since).trim()) {
      where.push('created_at >= ?');
      params.push(String(since).trim());
    }
    if (until && String(until).trim()) {
      where.push('created_at <= ?');
      params.push(String(until).trim());
    }
    if (search && String(search).trim()) {
      const kw = `%${escapeSqlLike(String(search).trim())}%`;
      where.push(`(
        action LIKE ? ESCAPE '\\' OR COALESCE(actor_username, '') LIKE ? ESCAPE '\\' OR COALESCE(actor_id, '') LIKE ? ESCAPE '\\'
        OR COALESCE(target_type, '') LIKE ? ESCAPE '\\' OR COALESCE(target_id, '') LIKE ? ESCAPE '\\'
        OR COALESCE(ip, '') LIKE ? ESCAPE '\\' OR COALESCE(request_id, '') LIKE ? ESCAPE '\\' OR COALESCE(detail_json, '') LIKE ? ESCAPE '\\'
      )`);
      params.push(kw, kw, kw, kw, kw, kw, kw, kw);
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = Number(sqlite.prepare(`SELECT COUNT(*) AS cnt FROM audit_logs ${whereSql}`).get(...params).cnt);
    const safeLimit = Math.min(500, Math.max(1, Number(limit) || 80));
    const safeOffset = Math.max(0, Number(offset) || 0);
    const rows = sqlite.prepare(`
      SELECT * FROM audit_logs
      ${whereSql}
      ORDER BY id DESC
      LIMIT ? OFFSET ?
    `).all(...params, safeLimit, safeOffset);

    return { items: rows.map(formatAuditLogRow), total, limit: safeLimit, offset: safeOffset };
  };

  const listAccountSecurityLogs = (userId, { limit = 30 } = {}) => {
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 30));
    const rows = sqlite.prepare(`
      SELECT * FROM audit_logs
      WHERE (actor_id = ? AND (action LIKE 'auth.%' OR action LIKE 'account.%' OR action LIKE 'invite.%'))
         OR (target_type = 'user' AND target_id = ? AND action IN ('auth.login_failed', 'auth.login_locked', 'admin.user_sessions_revoke', 'admin.user_session_revoke', 'admin.user_update'))
      ORDER BY id DESC
      LIMIT ?
    `).all(userId, userId, safeLimit);
    return rows.map((row) => {
      const formatted = formatAuditLogRow(row);
      return {
        id: formatted.id,
        action: formatted.action,
        status: formatted.status,
        ip: formatted.ip,
        detail: formatted.detail,
        createdAt: formatted.createdAt
      };
    });
  };

  const loadUsagesMap = (invitationIds) => {
    const map = new Map();
    if (!invitationIds || invitationIds.length === 0) return map;
    const rows = sqlite.prepare(`
      SELECT iu.*, COALESCE(u.display_name, iu.username) AS display_name
      FROM invitation_usages iu
      LEFT JOIN users u ON u.id = iu.user_id
      WHERE iu.invitation_id IN (${invitationIds.map(() => '?').join(',')})
      ORDER BY iu.id DESC
    `).all(...invitationIds);
    for (const r of rows) {
      if (!map.has(r.invitation_id)) map.set(r.invitation_id, []);
      map.get(r.invitation_id).push({
        id: Number(r.id),
        userId: r.user_id,
        username: r.username,
        displayName: r.display_name || r.username,
        usedAt: r.used_at
      });
    }
    return map;
  };

  const getInvitationById = (id) => {
    const row = sqlite.prepare(`
      SELECT i.*, COALESCE(u.display_name, u.username) AS created_by_name
      FROM invitations i
      LEFT JOIN users u ON u.id = i.created_by
      WHERE i.id = ?
    `).get(id);
    if (!row) return null;
    const usages = loadUsagesMap([row.id]).get(row.id) || [];
    return formatInvitationRow(row, usages);
  };

  const inspectInvitation = (code, email = null) => {
    const normalized = String(code || '').trim().toUpperCase();
    if (!normalized) return null;
    const row = sqlite.prepare(`
      SELECT i.*, COALESCE(u.display_name, u.username) AS created_by_name
      FROM invitations i
      LEFT JOIN users u ON u.id = i.created_by
      WHERE UPPER(i.code) = ?
      LIMIT 1
    `).get(normalized);
    if (!row) {
      return {
        id: null,
        code: normalized,
        valid: false,
        reason: '邀请码不存在',
        autoApprove: false,
        role: 'user',
        inviterName: null,
        boundEmail: null,
        remainingUses: 0,
        expiresAt: null
      };
    }
    const formatted = formatInvitationRow(row, []);
    let valid = formatted.effectiveStatus === 'active';
    let reason = '';
    if (formatted.effectiveStatus === 'revoked') reason = '该邀请码已被吊销';
    else if (formatted.effectiveStatus === 'expired') reason = '该邀请码已过期';
    else if (formatted.effectiveStatus === 'exhausted') reason = '该邀请码已达到使用次数上限';
    if (valid && email !== null && formatted.boundEmail) {
      const cleanEmail = String(email || '').trim().toLowerCase();
      if (!cleanEmail || cleanEmail !== formatted.boundEmail.toLowerCase()) {
        valid = false;
        reason = '该邀请码已限定绑定邮箱，请使用指定邮箱注册';
      }
    }
    return {
      id: formatted.id,
      code: formatted.code,
      valid,
      reason,
      autoApprove: formatted.autoApprove,
      role: formatted.role,
      createdBy: formatted.createdBy,
      createdByRole: formatted.createdByRole,
      inviterName: formatted.createdByName,
      boundEmail: formatted.boundEmail,
      remainingUses: formatted.remainingUses,
      expiresAt: formatted.expiresAt
    };
  };

  const createInvitations = ({
    createdBy,
    createdByRole = 'admin',
    count = 1,
    prefix = 'YJ',
    role = 'user',
    autoApprove = true,
    maxUses = 1,
    expiresInDays = null,
    boundEmail = null,
    note = ''
  }) => runInTransaction(() => {
    const total = Number(count);
    if (!Number.isInteger(total) || total < 1 || total > 20) {
      throw new Error('单次生成邀请码数量须在 1~20 之间');
    }
    const safeCreatorRole = VALID_ROLES.has(createdByRole) ? createdByRole : 'admin';
    const assignedRole = safeCreatorRole === 'admin' ? role : 'user';
    if (!VALID_ROLES.has(assignedRole)) {
      throw new Error('无效的邀请角色（仅支持 user 或 admin）');
    }
    const parsedMaxUses = maxUses === undefined || maxUses === null || maxUses === '' ? 1 : Number(maxUses);
    if (!Number.isInteger(parsedMaxUses) || parsedMaxUses < 0 || parsedMaxUses > 10000) {
      throw new Error('邀请码使用次数上限须为 0~10000 的整数（0 表示不限）');
    }
    const cleanEmail = boundEmail && String(boundEmail).trim() ? String(boundEmail).trim().toLowerCase() : null;
    if (cleanEmail && validateEmail(cleanEmail)) {
      throw new Error('限定邮箱格式不正确');
    }
    let expiresAt = null;
    if (expiresInDays !== undefined && expiresInDays !== null && expiresInDays !== '' && Number(expiresInDays) !== 0) {
      const days = Number(expiresInDays);
      if (!Number.isFinite(days) || days < 0 || days > 3650) {
        throw new Error('有效期天数须为 0~3650 之间的数字（0 表示永久有效）');
      }
      expiresAt = new Date(Date.now() + days * 86400000).toISOString();
    }
    const cleanNote = String(note || '').trim().slice(0, 200);
    const createdIds = [];
    for (let i = 0; i < total; i++) {
      let code = generateInviteCode(prefix);
      while (sqlite.prepare('SELECT id FROM invitations WHERE UPPER(code) = ?').get(code)) {
        code = generateInviteCode(prefix);
      }
      const id = `inv_${randomBytes(10).toString('hex')}`;
      const now = nextTimestamp();
      sqlite.prepare(`
        INSERT INTO invitations (
          id, code, created_by, created_by_role, role, auto_approve, max_uses,
          used_count, bound_email, note, status, expires_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 'active', ?, ?, ?)
      `).run(
        id,
        code,
        String(createdBy || 'cli'),
        safeCreatorRole,
        assignedRole,
        autoApprove ? 1 : 0,
        parsedMaxUses,
        cleanEmail,
        cleanNote,
        expiresAt,
        now,
        now
      );
      createdIds.push(id);
    }
    return createdIds.map((id) => getInvitationById(id));
  });

  const listInvitationsAdmin = ({ status, search, createdBy } = {}) => {
    const nowMs = Date.now();
    const rows = sqlite.prepare(`
      SELECT i.*, COALESCE(u.display_name, u.username) AS created_by_name
      FROM invitations i
      LEFT JOIN users u ON u.id = i.created_by
      ORDER BY i.created_at DESC
    `).all();
    const usagesMap = loadUsagesMap(rows.map((r) => r.id));
    const allItems = rows.map((r) => formatInvitationRow(r, usagesMap.get(r.id) || [], nowMs));
    const statusCounts = { active: 0, exhausted: 0, expired: 0, revoked: 0, total: allItems.length };
    for (const item of allItems) {
      if (statusCounts[item.effectiveStatus] !== undefined) {
        statusCounts[item.effectiveStatus] += 1;
      }
    }
    const kw = String(search || '').trim().toLowerCase();
    const creatorFilter = String(createdBy || '').trim();
    const statusFilter = String(status || '').trim().toLowerCase();
    const filtered = allItems.filter((item) => {
      if (statusFilter && statusFilter !== 'all' && item.effectiveStatus !== statusFilter) return false;
      if (creatorFilter && item.createdBy !== creatorFilter) return false;
      if (kw) {
        const hay = `${item.code} ${item.note} ${item.boundEmail || ''} ${item.createdByName || ''} ${item.createdBy}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });
    return { total: filtered.length, activeCount: statusCounts.active, statusCounts, items: filtered };
  };

  const updateInvitationAdmin = (id, patch = {}) => runInTransaction(() => {
    const current = sqlite.prepare('SELECT * FROM invitations WHERE id = ?').get(id);
    if (!current) {
      throw new Error(`未找到邀请码 ID: ${id}`);
    }
    const sets = [];
    const params = [];
    if (patch.status !== undefined) {
      if (!VALID_INVITE_STATUSES.has(patch.status)) {
        throw new Error('无效的邀请码状态（仅支持 active 或 revoked）');
      }
      sets.push('status = ?');
      params.push(patch.status);
    }
    if (patch.role !== undefined) {
      if (!VALID_ROLES.has(patch.role)) {
        throw new Error('无效的邀请角色（仅支持 user 或 admin）');
      }
      sets.push('role = ?');
      params.push(current.created_by_role === 'admin' ? patch.role : 'user');
    }
    if (patch.autoApprove !== undefined) {
      sets.push('auto_approve = ?');
      params.push(patch.autoApprove ? 1 : 0);
    }
    if (patch.maxUses !== undefined) {
      const parsedMax = Number(patch.maxUses);
      if (!Number.isInteger(parsedMax) || parsedMax < 0 || parsedMax > 10000) {
        throw new Error('邀请码使用次数上限须为 0~10000 的整数');
      }
      sets.push('max_uses = ?');
      params.push(parsedMax);
    }
    if (patch.expiresInDays !== undefined) {
      if (patch.expiresInDays === null || patch.expiresInDays === '' || Number(patch.expiresInDays) === 0) {
        sets.push('expires_at = NULL');
      } else {
        const days = Number(patch.expiresInDays);
        if (!Number.isFinite(days) || days < 0 || days > 3650) {
          throw new Error('有效期天数须为 0~3650 之间的数字');
        }
        sets.push('expires_at = ?');
        params.push(new Date(Date.now() + days * 86400000).toISOString());
      }
    }
    if (patch.boundEmail !== undefined) {
      const cleanEmail = patch.boundEmail && String(patch.boundEmail).trim() ? String(patch.boundEmail).trim().toLowerCase() : null;
      if (cleanEmail && validateEmail(cleanEmail)) {
        throw new Error('限定邮箱格式不正确');
      }
      sets.push('bound_email = ?');
      params.push(cleanEmail);
    }
    if (patch.note !== undefined) {
      sets.push('note = ?');
      params.push(String(patch.note || '').trim().slice(0, 200));
    }
    if (sets.length > 0) {
      sets.push('updated_at = ?');
      params.push(nextTimestamp(), id);
      sqlite.prepare(`UPDATE invitations SET ${sets.join(', ')} WHERE id = ?`).run(...params);
    }
    return getInvitationById(id);
  });

  const deleteInvitationAdmin = (id) => runInTransaction(() => {
    const current = sqlite.prepare('SELECT id, code FROM invitations WHERE id = ?').get(id);
    if (!current) {
      throw new Error(`未找到邀请码 ID: ${id}`);
    }
    sqlite.prepare('DELETE FROM invitation_usages WHERE invitation_id = ?').run(id);
    sqlite.prepare('DELETE FROM invitations WHERE id = ?').run(id);
    return { deleted: true, id, code: current.code };
  });

  const loadAccessCodeUsagesMap = (accessCodeIds) => {
    const map = new Map();
    if (!accessCodeIds || accessCodeIds.length === 0) return map;
    const rows = sqlite.prepare(`
      SELECT id, access_code_id, code, ip, user_agent, used_at
      FROM access_code_usages
      WHERE access_code_id IN (${accessCodeIds.map(() => '?').join(',')})
      ORDER BY id DESC
    `).all(...accessCodeIds);
    for (const r of rows) {
      if (!map.has(r.access_code_id)) map.set(r.access_code_id, []);
      const list = map.get(r.access_code_id);
      if (list.length < 20) {
        list.push({
          id: Number(r.id),
          ip: r.ip || null,
          deviceLabel: resolveDeviceLabel('', r.user_agent || ''),
          usedAt: r.used_at
        });
      }
    }
    return map;
  };

  const loadAccessCodeActiveSessionsMap = (accessCodeIds, nowIso) => {
    const map = new Map();
    if (!accessCodeIds || accessCodeIds.length === 0) return map;
    const rows = sqlite.prepare(`
      SELECT access_code_id, COUNT(*) AS cnt
      FROM access_code_sessions
      WHERE access_code_id IN (${accessCodeIds.map(() => '?').join(',')}) AND expires_at > ?
      GROUP BY access_code_id
    `).all(...accessCodeIds, nowIso);
    for (const r of rows) {
      map.set(r.access_code_id, Number(r.cnt || 0));
    }
    return map;
  };

  const getAccessCodeById = (id) => {
    const row = sqlite.prepare(`
      SELECT a.*, COALESCE(u.display_name, u.username) AS created_by_name
      FROM access_codes a
      LEFT JOIN users u ON u.id = a.created_by
      WHERE a.id = ?
    `).get(id);
    if (!row) return null;
    const nowIso = new Date().toISOString();
    const usages = loadAccessCodeUsagesMap([row.id]).get(row.id) || [];
    const activeSessionsCount = loadAccessCodeActiveSessionsMap([row.id], nowIso).get(row.id) || 0;
    return formatAccessCodeRow(row, usages, activeSessionsCount);
  };

  const createAccessCodes = ({
    createdBy,
    count = 1,
    prefix = 'AK',
    maxUses = 1,
    expiresInDays = null,
    sessionHours = null,
    note = ''
  }) => runInTransaction(() => {
    const total = Number(count);
    if (!Number.isInteger(total) || total < 1 || total > 20) {
      throw new Error('单次生成访问码数量须在 1~20 之间');
    }
    const parsedMaxUses = maxUses === undefined || maxUses === null || maxUses === '' ? 1 : Number(maxUses);
    if (!Number.isInteger(parsedMaxUses) || parsedMaxUses < 0 || parsedMaxUses > 10000) {
      throw new Error('访问码允许次数须为 0~10000 的整数（0 表示不限次数）');
    }
    const defaultHours = Number(getAuthPolicy().accessCodeSessionHours || 24);
    const parsedHours = sessionHours === undefined || sessionHours === null || sessionHours === ''
      ? defaultHours
      : Number(sessionHours);
    if (!Number.isInteger(parsedHours) || parsedHours < 1 || parsedHours > 720) {
      throw new Error('单次通行有效期须为 1~720 之间的整数小时');
    }
    let expiresAt = null;
    if (expiresInDays !== undefined && expiresInDays !== null && expiresInDays !== '' && Number(expiresInDays) !== 0) {
      const days = Number(expiresInDays);
      if (!Number.isFinite(days) || days < 0 || days > 3650) {
        throw new Error('有效期天数须为 0~3650 之间的数字（0 表示永久有效）');
      }
      expiresAt = new Date(Date.now() + days * 86400000).toISOString();
    }
    const cleanPrefix = String(prefix || 'AK').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12) || 'AK';
    const cleanNote = String(note || '').trim().slice(0, 200);
    const createdIds = [];
    for (let i = 0; i < total; i++) {
      let code = generateInviteCode(cleanPrefix);
      while (sqlite.prepare('SELECT id FROM access_codes WHERE UPPER(code) = ?').get(code)) {
        code = generateInviteCode(cleanPrefix);
      }
      const id = `ac_${randomBytes(10).toString('hex')}`;
      const now = nextTimestamp();
      sqlite.prepare(`
        INSERT INTO access_codes (
          id, code, created_by, max_uses, used_count, session_hours, note,
          status, expires_at, last_used_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 0, ?, ?, 'active', ?, NULL, ?, ?)
      `).run(id, code, String(createdBy || 'cli'), parsedMaxUses, parsedHours, cleanNote, expiresAt, now, now);
      createdIds.push(id);
    }
    return createdIds.map((id) => getAccessCodeById(id));
  });

  const listAccessCodesAdmin = ({ status, search, limit = 100, offset = 0 } = {}) => {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const rows = sqlite.prepare(`
      SELECT a.*, COALESCE(u.display_name, u.username) AS created_by_name
      FROM access_codes a
      LEFT JOIN users u ON u.id = a.created_by
      ORDER BY a.created_at DESC
    `).all();
    const ids = rows.map((r) => r.id);
    const usagesMap = loadAccessCodeUsagesMap(ids);
    const sessionsMap = loadAccessCodeActiveSessionsMap(ids, nowIso);
    const allItems = rows.map((r) => formatAccessCodeRow(
      r,
      usagesMap.get(r.id) || [],
      sessionsMap.get(r.id) || 0,
      nowMs
    ));
    const statusCounts = { active: 0, exhausted: 0, expired: 0, revoked: 0, total: allItems.length };
    for (const item of allItems) {
      if (statusCounts[item.effectiveStatus] !== undefined) {
        statusCounts[item.effectiveStatus] += 1;
      }
    }
    const kw = String(search || '').trim().toLowerCase();
    const statusFilter = String(status || '').trim().toLowerCase();
    const filtered = allItems.filter((item) => {
      if (statusFilter && statusFilter !== 'all' && item.effectiveStatus !== statusFilter) return false;
      if (kw) {
        const hay = `${item.code} ${item.note} ${item.createdByName || ''} ${item.createdBy}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });
    const safeLimit = Math.min(200, Math.max(1, Number(limit) || 100));
    const safeOffset = Math.max(0, Number(offset) || 0);
    return {
      total: filtered.length,
      activeCount: statusCounts.active,
      statusCounts,
      limit: safeLimit,
      offset: safeOffset,
      items: filtered.slice(safeOffset, safeOffset + safeLimit)
    };
  };

  const redeemAccessCode = ({ code, ip = null, userAgent = null }) => runInTransaction(() => {
    const policy = getAuthPolicy();
    if (!policy.allowAccessCode) {
      const err = new Error('当前站点未开启访问码通行，请登录账号');
      err.statusCode = 403;
      err.code = 'ACCESS_CODE_DISABLED';
      throw err;
    }
    const normalized = String(code || '').trim().toUpperCase();
    if (!normalized) {
      const err = new Error('请输入有效的访问码');
      err.statusCode = 400;
      err.code = 'ACCESS_CODE_REQUIRED';
      throw err;
    }
    const row = sqlite.prepare('SELECT * FROM access_codes WHERE UPPER(code) = ? LIMIT 1').get(normalized);
    if (!row) {
      const err = new Error('访问码无效或不存在');
      err.statusCode = 403;
      err.code = 'ACCESS_CODE_INVALID';
      throw err;
    }
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const formatted = formatAccessCodeRow(row, [], 0, nowMs);
    if (formatted.effectiveStatus === 'revoked') {
      const err = new Error('该访问码已被管理员吊销');
      err.statusCode = 403;
      err.code = 'ACCESS_CODE_REVOKED';
      throw err;
    }
    if (formatted.effectiveStatus === 'expired') {
      const err = new Error('该访问码已过期');
      err.statusCode = 403;
      err.code = 'ACCESS_CODE_EXPIRED';
      throw err;
    }
    if (formatted.effectiveStatus === 'exhausted') {
      const err = new Error('该访问码访问次数已用尽');
      err.statusCode = 403;
      err.code = 'ACCESS_CODE_EXHAUSTED';
      throw err;
    }

    const updatedAt = nextTimestamp();
    const bump = sqlite.prepare(`
      UPDATE access_codes
      SET used_count = used_count + 1,
          last_used_at = ?,
          updated_at = ?
      WHERE id = ?
        AND status = 'active'
        AND (expires_at IS NULL OR expires_at > ?)
        AND (max_uses = 0 OR used_count < max_uses)
    `).run(nowIso, updatedAt, row.id, nowIso);
    if (bump.changes !== 1) {
      const err = new Error('该访问码已不可用或访问次数已用尽');
      err.statusCode = 403;
      err.code = 'ACCESS_CODE_EXHAUSTED';
      throw err;
    }

    const safeIp = ip ? String(ip).slice(0, 64) : null;
    const safeUa = userAgent ? String(userAgent).slice(0, 240) : '';
    sqlite.prepare(`
      INSERT INTO access_code_usages (access_code_id, code, ip, user_agent, used_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(row.id, row.code, safeIp, safeUa, nowIso);

    const sessionHours = Math.max(1, Math.min(720, Number(row.session_hours || policy.accessCodeSessionHours || 24)));
    let expiresAtMs = nowMs + sessionHours * 3600000;
    if (row.expires_at) {
      const codeExpMs = Date.parse(row.expires_at);
      if (Number.isFinite(codeExpMs)) expiresAtMs = Math.min(expiresAtMs, codeExpMs);
    }
    const expiresAt = new Date(expiresAtMs).toISOString();
    const { token: passToken, tokenHash } = generateSessionToken();
    const sessId = `acs_${randomBytes(8).toString('hex')}`;
    sqlite.prepare('DELETE FROM access_code_sessions WHERE access_code_id = ? AND expires_at <= ?').run(row.id, nowIso);
    sqlite.prepare(`
      INSERT INTO access_code_sessions (token_hash, id, access_code_id, code, ip, user_agent, last_seen_at, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(tokenHash, sessId, row.id, row.code, safeIp, safeUa, nowIso, expiresAt, nowIso);

    const latestRow = sqlite.prepare('SELECT * FROM access_codes WHERE id = ?').get(row.id);
    const maxUses = Number(latestRow.max_uses ?? 1);
    const usedCount = Number(latestRow.used_count ?? 0);
    return {
      passToken,
      maxAgeSec: Math.max(60, Math.floor((expiresAtMs - nowMs) / 1000)),
      accessPass: {
        id: sessId,
        accessCodeId: row.id,
        code: row.code,
        note: row.note || '',
        maxUses,
        usedCount,
        remainingUses: maxUses === 0 ? null : Math.max(0, maxUses - usedCount),
        sessionHours,
        expiresAt,
        createdAt: nowIso
      }
    };
  });

  const purgeGuestOwnerRecords = (ownerId) => {
    const cleanOwner = String(ownerId || '');
    if (!cleanOwner.startsWith('guest_acs_')) return;
    sqlite.prepare('DELETE FROM ai_interpretations WHERE owner_id = ?').run(cleanOwner);
    sqlite.prepare('DELETE FROM verifications WHERE owner_id = ?').run(cleanOwner);
    sqlite.prepare('DELETE FROM readings WHERE owner_id = ?').run(cleanOwner);
    sqlite.prepare('DELETE FROM received_strategy_deployments WHERE owner_id = ?').run(cleanOwner);
    sqlite.prepare('DELETE FROM strategy_deployments WHERE owner_id = ?').run(cleanOwner);
    sqlite.prepare('DELETE FROM strategy_profiles WHERE owner_id = ?').run(cleanOwner);
    sqlite.prepare('DELETE FROM optimization_runs WHERE owner_id = ?').run(cleanOwner);
    sqlite.prepare('DELETE FROM user_ai_preferences WHERE owner_id = ?').run(cleanOwner);
    sqlite.prepare('DELETE FROM ai_configs WHERE owner_id = ?').run(cleanOwner);
    sqlite.prepare('DELETE FROM cleared_readings WHERE owner_id = ?').run(cleanOwner);
  };

  const getAccessCodeSession = (passToken) => {
    if (!passToken) return null;
    const tokenHash = hashToken(passToken);
    const row = sqlite.prepare(`
      SELECT s.token_hash, s.id, s.access_code_id, s.code, s.last_seen_at, s.expires_at, s.created_at,
        a.note, a.max_uses, a.used_count, a.session_hours, a.status AS code_status, a.expires_at AS code_expires_at
      FROM access_code_sessions s
      JOIN access_codes a ON a.id = s.access_code_id
      WHERE s.token_hash = ?
    `).get(tokenHash);
    if (!row) return null;
    const nowMs = Date.now();
    const sessionExpMs = Date.parse(row.expires_at);
    const codeExpired = Boolean(row.code_expires_at && Date.parse(row.code_expires_at) <= nowMs);
    if (!Number.isFinite(sessionExpMs) || sessionExpMs <= nowMs || row.code_status !== 'active' || codeExpired) {
      runInTransaction(() => {
        sqlite.prepare('DELETE FROM access_code_sessions WHERE token_hash = ?').run(tokenHash);
        purgeGuestOwnerRecords(`guest_${row.id}`);
      });
      return null;
    }
    const lastSeenMs = row.last_seen_at ? Date.parse(row.last_seen_at) : 0;
    if (!lastSeenMs || nowMs - lastSeenMs > 30000) {
      sqlite.prepare('UPDATE access_code_sessions SET last_seen_at = ? WHERE token_hash = ?').run(new Date(nowMs).toISOString(), tokenHash);
    }
    const maxUses = Number(row.max_uses ?? 1);
    const usedCount = Number(row.used_count ?? 0);
    return {
      id: row.id,
      accessCodeId: row.access_code_id,
      code: row.code,
      note: row.note || '',
      maxUses,
      usedCount,
      remainingUses: maxUses === 0 ? null : Math.max(0, maxUses - usedCount),
      sessionHours: Number(row.session_hours ?? 24),
      expiresAt: row.expires_at,
      createdAt: row.created_at
    };
  };

  const revokeAccessCodeSession = (passToken) => runInTransaction(() => {
    if (!passToken) return { deleted: false };
    const tokenHash = hashToken(passToken);
    const existing = sqlite.prepare('SELECT id FROM access_code_sessions WHERE token_hash = ?').get(tokenHash);
    const res = sqlite.prepare('DELETE FROM access_code_sessions WHERE token_hash = ?').run(tokenHash);
    if (existing?.id) {
      purgeGuestOwnerRecords(`guest_${existing.id}`);
    }
    return { deleted: res.changes > 0 };
  });

  const updateAccessCodeAdmin = (id, patch = {}) => runInTransaction(() => {
    const current = sqlite.prepare('SELECT * FROM access_codes WHERE id = ?').get(id);
    if (!current) {
      throw new Error(`未找到访问码 ID: ${id}`);
    }
    const sets = [];
    const params = [];
    let forceClearSessions = false;
    if (patch.status !== undefined) {
      if (!VALID_ACCESS_CODE_STATUSES.has(patch.status)) {
        throw new Error('无效的访问码状态（仅支持 active 或 revoked）');
      }
      sets.push('status = ?');
      params.push(patch.status);
      if (patch.status === 'revoked') forceClearSessions = true;
    }
    if (patch.maxUses !== undefined) {
      const parsedMax = Number(patch.maxUses);
      if (!Number.isInteger(parsedMax) || parsedMax < 0 || parsedMax > 10000) {
        throw new Error('访问码允许次数须为 0~10000 的整数');
      }
      sets.push('max_uses = ?');
      params.push(parsedMax);
    }
    if (patch.sessionHours !== undefined && patch.sessionHours !== null && patch.sessionHours !== '') {
      const parsedHours = Number(patch.sessionHours);
      if (!Number.isInteger(parsedHours) || parsedHours < 1 || parsedHours > 720) {
        throw new Error('单次通行有效期须为 1~720 之间的整数小时');
      }
      sets.push('session_hours = ?');
      params.push(parsedHours);
    }
    if (patch.expiresInDays !== undefined) {
      if (patch.expiresInDays === null || patch.expiresInDays === '' || Number(patch.expiresInDays) === 0) {
        sets.push('expires_at = NULL');
      } else {
        const days = Number(patch.expiresInDays);
        if (!Number.isFinite(days) || days < 0 || days > 3650) {
          throw new Error('有效期天数须为 0~3650 之间的数字');
        }
        sets.push('expires_at = ?');
        params.push(new Date(Date.now() + days * 86400000).toISOString());
      }
    }
    if (patch.note !== undefined) {
      sets.push('note = ?');
      params.push(String(patch.note || '').trim().slice(0, 200));
    }
    if (sets.length > 0) {
      sets.push('updated_at = ?');
      params.push(nextTimestamp(), id);
      sqlite.prepare(`UPDATE access_codes SET ${sets.join(', ')} WHERE id = ?`).run(...params);
    }
    if (forceClearSessions) {
      const boundSessions = sqlite.prepare('SELECT id FROM access_code_sessions WHERE access_code_id = ?').all(id);
      sqlite.prepare('DELETE FROM access_code_sessions WHERE access_code_id = ?').run(id);
      for (const s of boundSessions) {
        purgeGuestOwnerRecords(`guest_${s.id}`);
      }
    }
    return getAccessCodeById(id);
  });

  const deleteAccessCodeAdmin = (id) => runInTransaction(() => {
    const current = sqlite.prepare('SELECT id, code FROM access_codes WHERE id = ?').get(id);
    if (!current) {
      throw new Error(`未找到访问码 ID: ${id}`);
    }
    const boundSessions = sqlite.prepare('SELECT id FROM access_code_sessions WHERE access_code_id = ?').all(id);
    sqlite.prepare('DELETE FROM access_code_sessions WHERE access_code_id = ?').run(id);
    for (const s of boundSessions) {
      purgeGuestOwnerRecords(`guest_${s.id}`);
    }
    sqlite.prepare('DELETE FROM access_code_usages WHERE access_code_id = ?').run(id);
    sqlite.prepare('DELETE FROM access_codes WHERE id = ?').run(id);
    return { deleted: true, id, code: current.code };
  });

  const listInvitedUsersBy = (inviterId) => {
    const rows = sqlite.prepare(`
      SELECT id, username, display_name, status, invite_code, created_at
      FROM users
      WHERE invited_by = ?
      ORDER BY created_at DESC
    `).all(inviterId);
    return rows.map((r) => ({
      id: r.id,
      username: r.username,
      displayName: r.display_name,
      status: VALID_USER_STATUSES.has(r.status) ? r.status : 'active',
      inviteCode: r.invite_code ?? null,
      createdAt: r.created_at
    }));
  };

  const getAccountInvitesOverview = (userId, userRole = 'user') => {
    const policy = getAuthPolicy();
    const isAdmin = userRole === 'admin';
    const rows = sqlite.prepare(`
      SELECT i.*, COALESCE(u.display_name, u.username) AS created_by_name
      FROM invitations i
      LEFT JOIN users u ON u.id = i.created_by
      WHERE i.created_by = ?
      ORDER BY i.created_at DESC
    `).all(userId);
    const usagesMap = loadUsagesMap(rows.map((r) => r.id));
    const items = rows.map((r) => formatInvitationRow(r, usagesMap.get(r.id) || []));
    const createdCount = items.length;
    const allowed = isAdmin || policy.allowUserInvite;
    const quota = isAdmin ? null : policy.userInviteQuota;
    const remainingQuota = isAdmin ? null : (allowed ? Math.max(0, quota - createdCount) : 0);
    return {
      allowed,
      unlimited: isAdmin,
      quota,
      createdCount,
      remainingQuota,
      autoApprove: isAdmin ? true : policy.userInviteAutoApprove,
      items,
      invitedUsers: listInvitedUsersBy(userId)
    };
  };

  const createAccountInvite = (userId, userRole = 'user', { maxUses = 1, expiresInDays = null, note = '' } = {}) => runInTransaction(() => {
    const policy = getAuthPolicy();
    const isAdmin = userRole === 'admin';
    if (!isAdmin && !policy.allowUserInvite) {
      const err = new Error('管理员当前未开放普通用户邀请功能');
      err.statusCode = 403;
      throw err;
    }
    const createdCount = Number(sqlite.prepare('SELECT COUNT(*) AS cnt FROM invitations WHERE created_by = ?').get(userId).cnt);
    if (!isAdmin && createdCount >= policy.userInviteQuota) {
      throw new Error(`已达到个人邀请码配额上限（${policy.userInviteQuota} 个）`);
    }
    const parsedMax = maxUses === undefined || maxUses === null || maxUses === '' ? 1 : Number(maxUses);
    if (!Number.isInteger(parsedMax) || parsedMax < 1 || parsedMax > 10) {
      throw new Error('个人邀请码单码使用次数须在 1~10 次之间');
    }
    const [invite] = createInvitations({
      createdBy: userId,
      createdByRole: isAdmin ? 'admin' : 'user',
      count: 1,
      prefix: 'YJ',
      role: 'user',
      autoApprove: isAdmin ? true : policy.userInviteAutoApprove,
      maxUses: parsedMax,
      expiresInDays,
      note
    });
    const remainingQuota = isAdmin ? null : Math.max(0, policy.userInviteQuota - (createdCount + 1));
    return { invite, remainingQuota, unlimited: isAdmin };
  });

  const revokeAccountInvite = (userId, inviteId) => runInTransaction(() => {
    const row = sqlite.prepare(`
      SELECT i.*, COALESCE(u.display_name, u.username) AS created_by_name
      FROM invitations i
      LEFT JOIN users u ON u.id = i.created_by
      WHERE i.id = ? AND i.created_by = ?
    `).get(inviteId, userId);
    if (!row) {
      throw new Error(`未找到该邀请码或无权操作: ${inviteId}`);
    }
    const usages = loadUsagesMap([row.id]).get(row.id) || [];
    if (Number(row.used_count || 0) > 0) {
      const now = nextTimestamp();
      sqlite.prepare("UPDATE invitations SET status = 'revoked', updated_at = ? WHERE id = ?").run(now, inviteId);
      return { invite: getInvitationById(inviteId), deletedUnused: false };
    }
    const snapshot = formatInvitationRow({ ...row, status: 'revoked' }, usages);
    sqlite.prepare('DELETE FROM invitations WHERE id = ?').run(inviteId);
    return { invite: snapshot, deletedUnused: true };
  });

  const getUserById = (userId, { includePasswordHash = false } = {}) => {
    const row = sqlite.prepare(`${USER_WITH_REFS_SELECT} WHERE u.id = ?`).get(userId);
    return formatUserRow(row, includePasswordHash);
  };

  const createUser = ({
    username,
    email = null,
    displayName = '',
    passwordHash,
    role = 'user',
    status = 'active',
    bio = '',
    invitedBy = null,
    inviteCode = null,
    registerNote = '',
    reviewedBy = null,
    reviewedAt = null,
    reviewNote = ''
  }) => runInTransaction(() => {
    const cleanUsername = String(username || '').trim();
    const usernameErr = validateUsername(cleanUsername);
    if (usernameErr) {
      throw new Error(usernameErr);
    }
    const cleanEmail = email && String(email).trim() ? String(email).trim().toLowerCase() : null;
    if (cleanEmail) {
      const emailErr = validateEmail(cleanEmail);
      if (emailErr) throw new Error(emailErr);
    }
    const cleanDisplayName = (String(displayName || '').trim() || cleanUsername).slice(0, 64);
    const cleanRole = VALID_ROLES.has(role) ? role : 'user';
    const cleanStatus = VALID_USER_STATUSES.has(status) ? status : 'active';

    const dupUser = sqlite.prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)').get(cleanUsername);
    if (dupUser) {
      throw new Error('该用户名已被注册');
    }
    if (cleanEmail) {
      const dupEmail = sqlite.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?)').get(cleanEmail);
      if (dupEmail) {
        throw new Error('该邮箱已被注册');
      }
    }

    const id = `usr_${randomBytes(12).toString('hex')}`;
    const now = nextTimestamp();
    sqlite.prepare(`
      INSERT INTO users (
        id, username, email, display_name, password_hash, role, status,
        bio, invited_by, invite_code, register_note, reviewed_by, reviewed_at,
        review_note, last_login_at, login_count, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?)
    `).run(
      id,
      cleanUsername,
      cleanEmail,
      cleanDisplayName,
      passwordHash,
      cleanRole,
      cleanStatus,
      String(bio || '').trim().slice(0, 500),
      invitedBy || null,
      inviteCode || null,
      String(registerNote || '').trim().slice(0, 500),
      reviewedBy || null,
      reviewedAt || null,
      String(reviewNote || '').trim().slice(0, 500),
      now,
      now
    );

    ensureOwnerBaselineStrategy(id);
    return getUserById(id);
  });

  const registerUserWithPolicy = ({
    username,
    email = null,
    displayName = '',
    password = '',
    passwordHash = '',
    inviteCode = '',
    registerNote = '',
    auditMeta = null
  }) => runInTransaction(() => {
    const policy = getAuthPolicy();
    if (policy.registrationMode === 'closed') {
      const err = new Error('系统当前暂停开放注册，请联系管理员');
      err.statusCode = 403;
      err.code = 'REGISTRATION_CLOSED';
      throw err;
    }

    const cleanUsername = String(username || '').trim();
    const usernameErr = validateUsername(cleanUsername);
    if (usernameErr) {
      throw new Error(usernameErr);
    }

    const cleanEmail = email && String(email).trim() ? String(email).trim().toLowerCase() : null;
    if (cleanEmail) {
      const emailErr = validateEmail(cleanEmail);
      if (emailErr) throw new Error(emailErr);
    }
    if (policy.requireEmailOnRegister && !cleanEmail) {
      throw new Error('系统要求注册时必须填写邮箱');
    }

    if (!passwordHash) {
      const pwdErr = validatePasswordStrength(password);
      if (pwdErr) throw new Error(pwdErr);
    }

    const cleanCode = String(inviteCode || '').trim().toUpperCase();
    const cleanNote = String(registerNote || '').trim().slice(0, 500);

    if (policy.registrationMode === 'invite_only' && !cleanCode) {
      throw new Error('当前系统仅限凭邀请码注册，请填写有效邀请码');
    }

    let checkInvite = null;
    if (cleanCode) {
      checkInvite = inspectInvitation(cleanCode, cleanEmail || '');
      if (!checkInvite || !checkInvite.valid) {
        throw new Error(checkInvite?.reason || '邀请码无效');
      }
    }

    const assignedRole = checkInvite && checkInvite.createdByRole === 'admin' && VALID_ROLES.has(checkInvite.role)
      ? checkInvite.role
      : 'user';
    const initialStatus = policy.registrationMode === 'open' || (checkInvite && checkInvite.autoApprove === true)
      ? 'active'
      : 'pending';

    if (initialStatus === 'pending' && policy.requireReasonOnApproval && !cleanNote) {
      throw new Error('当前注册需管理员审核，请填写申请说明');
    }

    // 在执行核销邀请码与高耗时密码哈希前完成查重，避免无效注册空耗 CPU 或消耗邀请次数
    const dupUser = sqlite.prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)').get(cleanUsername);
    if (dupUser) {
      throw new Error('该用户名已被注册');
    }
    if (cleanEmail) {
      const dupEmail = sqlite.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?)').get(cleanEmail);
      if (dupEmail) {
        throw new Error('该邮箱已被注册');
      }
    }

    let redeemedInvite = null;
    if (checkInvite) {
      const now = nextTimestamp();
      const upd = sqlite.prepare(`
        UPDATE invitations
        SET used_count = used_count + 1, updated_at = ?
        WHERE id = ? AND status = 'active'
          AND (expires_at IS NULL OR expires_at > ?)
          AND (max_uses = 0 OR used_count < max_uses)
      `).run(now, checkInvite.id, now);
      if (Number(upd.changes) !== 1) {
        throw new Error('该邀请码已达到使用次数上限或已失效');
      }
      redeemedInvite = checkInvite;
    }

    const finalPasswordHash = passwordHash || hashPassword(password);
    const user = createUser({
      username: cleanUsername,
      email: cleanEmail,
      displayName: displayName || cleanUsername,
      passwordHash: finalPasswordHash,
      role: assignedRole,
      status: initialStatus,
      invitedBy: redeemedInvite?.createdBy || null,
      inviteCode: redeemedInvite?.code || null,
      registerNote: cleanNote
    });

    if (redeemedInvite) {
      const usedAt = nextTimestamp();
      sqlite.prepare(`
        INSERT INTO invitation_usages (invitation_id, code, user_id, username, used_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(redeemedInvite.id, redeemedInvite.code, user.id, user.username, usedAt);
      recordAuditLog({
        actorId: user.id,
        actorUsername: user.username,
        action: 'invite.redeem',
        targetType: 'invitation',
        targetId: redeemedInvite.id,
        ip: auditMeta?.ip || null,
        requestId: auditMeta?.requestId || null,
        detail: {
          code: redeemedInvite.code,
          inviterId: redeemedInvite.createdBy,
          assignedRole,
          autoApproved: initialStatus === 'active'
        }
      });
    }

    return { user, invite: redeemedInvite, policy };
  });

  const recordUserLogin = (userId) => {
    const now = nextTimestamp();
    sqlite.prepare(`
      UPDATE users
      SET last_login_at = ?, login_count = COALESCE(login_count, 0) + 1
      WHERE id = ?
    `).run(now, userId);
  };

  const findUserByAccount = (account) => {
    const key = String(account || '').trim();
    if (!key) return null;
    const row = key.includes('@')
      ? sqlite.prepare(`${USER_WITH_REFS_SELECT} WHERE LOWER(u.email) = LOWER(?) LIMIT 1`).get(key)
      : sqlite.prepare(`${USER_WITH_REFS_SELECT} WHERE LOWER(u.username) = LOWER(?) LIMIT 1`).get(key);
    return formatUserRow(row, true);
  };

  const getUserAccountStats = (userId, userRole = 'user') => {
    const readingRow = sqlite.prepare(`
      SELECT
        COUNT(r.chart_id) AS readings_count,
        SUM(CASE WHEN v.outcome IN ('accurate', 'partial', 'inaccurate') THEN 1 ELSE 0 END) AS verified_count,
        SUM(CASE WHEN v.outcome = 'accurate' THEN 1 ELSE 0 END) AS accurate_count,
        SUM(CASE WHEN v.outcome = 'partial' THEN 1 ELSE 0 END) AS partial_count
      FROM readings r
      LEFT JOIN verifications v ON v.chart_id = r.chart_id AND v.owner_id = r.owner_id AND v.deleted_at IS NULL
      WHERE r.owner_id = ? AND r.deleted_at IS NULL
    `).get(userId);
    const invRow = sqlite.prepare(`
      SELECT COUNT(*) AS created_count, COALESCE(SUM(used_count), 0) AS used_total
      FROM invitations
      WHERE created_by = ?
    `).get(userId);
    const activeSessionsCount = Number(
      sqlite.prepare('SELECT COUNT(*) AS cnt FROM sessions WHERE user_id = ? AND expires_at > ?').get(userId, new Date().toISOString()).cnt
    );
    const activeStrat = getActiveStrategy(userId);
    const policy = getAuthPolicy();
    const isAdmin = userRole === 'admin';
    const inviteCreatedCount = Number(invRow?.created_count || 0);
    const inviteQuotaRemaining = isAdmin
      ? null
      : (policy.allowUserInvite ? Math.max(0, policy.userInviteQuota - inviteCreatedCount) : 0);
    const verifiedCount = Number(readingRow?.verified_count || 0);
    const accurateCount = Number(readingRow?.accurate_count || 0);
    const partialCount = Number(readingRow?.partial_count || 0);
    return {
      readingsCount: Number(readingRow?.readings_count || 0),
      verifiedCount,
      accuracyRate: verifiedCount > 0
        ? Math.round(((accurateCount + partialCount * 0.5) / verifiedCount) * 10000) / 10000
        : 0,
      activeStrategyVersion: activeStrat?.version ?? 1,
      activeSessionsCount,
      inviteCreatedCount,
      inviteUsedTotal: Number(invRow?.used_total || 0),
      inviteQuotaRemaining
    };
  };

  const updateUserProfile = (userId, { displayName, email, bio, avatarUrl, passwordHash } = {}) => runInTransaction(() => {
    const current = sqlite.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!current) {
      throw new Error(`未找到用户账号: ${userId}`);
    }
    const sets = [];
    const params = [];
    if (displayName !== undefined) {
      const trimmed = String(displayName || '').trim().slice(0, 64);
      if (!trimmed) throw new Error('昵称不能为空');
      sets.push('display_name = ?');
      params.push(trimmed);
    }
    if (email !== undefined) {
      const cleanEmail = email && String(email).trim() ? String(email).trim().toLowerCase() : null;
      if (cleanEmail) {
        const emailErr = validateEmail(cleanEmail);
        if (emailErr) throw new Error(emailErr);
        const dup = sqlite.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?) AND id != ?').get(cleanEmail, userId);
        if (dup) throw new Error('该邮箱已被其他账号使用');
      }
      sets.push('email = ?');
      params.push(cleanEmail);
    }
    if (bio !== undefined) {
      sets.push('bio = ?');
      params.push(String(bio || '').trim().slice(0, 500));
    }
    if (avatarUrl !== undefined) {
      const cleanAvatar = avatarUrl === null ? '' : String(avatarUrl).trim();
      const avatarErr = validateAvatarUrl(cleanAvatar);
      if (avatarErr) throw new Error(avatarErr);
      sets.push('avatar_url = ?');
      params.push(cleanAvatar || null);
    }
    if (passwordHash !== undefined) {
      sets.push('password_hash = ?');
      params.push(passwordHash);
    }
    if (sets.length > 0) {
      sets.push('updated_at = ?');
      params.push(nextTimestamp(), userId);
      sqlite.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...params);
    }
    return getUserById(userId);
  });

  const createSession = (userId, { tokenHash, deviceLabel = '', ttlDays = 30, ip = '', userAgent = '' }) => runInTransaction(() => {
    const id = `sess_${randomBytes(10).toString('hex')}`;
    const nowMs = Date.now();
    const createdAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + Math.max(1, Number(ttlDays) || 30) * 86400000).toISOString();
    const safeUa = String(userAgent || '').slice(0, 240);
    const safeDevice = resolveDeviceLabel(deviceLabel, safeUa);
    const safeIp = String(ip || '').slice(0, 64);

    // 先清理该用户已过期会话，并在超出单账号上限时淘汰最久未活跃会话
    sqlite.prepare('DELETE FROM sessions WHERE user_id = ? AND expires_at <= ?').run(userId, createdAt);
    sqlite.prepare(`
      INSERT INTO sessions (token_hash, id, user_id, device_label, ip, user_agent, last_seen_at, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(tokenHash, id, userId, safeDevice, safeIp, safeUa, createdAt, expiresAt, createdAt);

    const overflowRows = sqlite.prepare(`
      SELECT token_hash FROM sessions
      WHERE user_id = ?
      ORDER BY COALESCE(last_seen_at, created_at) DESC, created_at DESC
      LIMIT -1 OFFSET ?
    `).all(userId, MAX_SESSIONS_PER_USER);
    if (overflowRows.length > 0) {
      const delStmt = sqlite.prepare('DELETE FROM sessions WHERE token_hash = ?');
      for (const row of overflowRows) {
        delStmt.run(row.token_hash);
      }
    }
    return { id, userId, deviceLabel: safeDevice, ip: safeIp, userAgent: safeUa, lastSeenAt: createdAt, expiresAt, createdAt };
  });

  const getSessionUser = (token) => {
    if (!token) return null;
    const tokenHash = hashToken(token);
    const row = sqlite.prepare(`
      SELECT u.*,
        COALESCE(inv.display_name, inv.username) AS inviter_name,
        COALESCE(rev.display_name, rev.username) AS reviewer_name,
        s.expires_at, s.last_seen_at
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      LEFT JOIN users inv ON inv.id = u.invited_by
      LEFT JOIN users rev ON rev.id = u.reviewed_by
      WHERE s.token_hash = ?
    `).get(tokenHash);
    if (!row) return null;
    const nowMs = Date.now();
    if (Date.parse(row.expires_at) <= nowMs) {
      sqlite.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
      return null;
    }
    if (row.status && row.status !== 'active') {
      sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.id);
      return null;
    }
    const lastSeenMs = row.last_seen_at ? Date.parse(row.last_seen_at) : 0;
    if (!lastSeenMs || nowMs - lastSeenMs > 30000) {
      sqlite.prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?').run(new Date(nowMs).toISOString(), tokenHash);
    }
    return formatUserRow(row, false);
  };

  const deleteSession = (token) => {
    if (!token) return { deleted: false };
    const res = sqlite.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
    return { deleted: Number(res.changes) > 0 };
  };

  const listUserSessions = (userId, currentTokenHash = null) => {
    const nowIso = new Date().toISOString();
    const rows = sqlite.prepare(`
      SELECT id, token_hash, device_label, ip, user_agent, created_at, last_seen_at, expires_at
      FROM sessions
      WHERE user_id = ? AND expires_at > ?
      ORDER BY COALESCE(last_seen_at, created_at) DESC, created_at DESC
    `).all(userId, nowIso);
    return rows.map((row) => ({
      id: row.id,
      deviceLabel: row.device_label || resolveDeviceLabel('', row.user_agent || ''),
      ip: row.ip || '',
      userAgent: row.user_agent || '',
      createdAt: row.created_at,
      lastSeenAt: row.last_seen_at || row.created_at,
      expiresAt: row.expires_at,
      isCurrent: Boolean(currentTokenHash && row.token_hash === currentTokenHash)
    }));
  };

  const revokeUserSession = (userId, sessionId, currentTokenHash = null) => {
    const sid = String(sessionId || '').trim();
    if (!sid) return { ok: true, revoked: false, revokedCurrent: false };
    const target = sqlite.prepare('SELECT token_hash FROM sessions WHERE user_id = ? AND id = ?').get(userId, sid);
    if (!target) return { ok: true, revoked: false, revokedCurrent: false };
    const revokedCurrent = Boolean(currentTokenHash && target.token_hash === currentTokenHash);
    const res = sqlite.prepare('DELETE FROM sessions WHERE user_id = ? AND id = ?').run(userId, sid);
    return { ok: true, revoked: Number(res.changes) > 0, revokedCurrent };
  };

  const revokeOtherUserSessions = (userId, currentTokenHash) => {
    const res = sqlite.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(userId, currentTokenHash);
    return Number(res.changes);
  };

  const revokeAllUserSessions = (userId) => {
    const res = sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    return Number(res.changes);
  };

  const purgeExpiredSessions = () => runInTransaction(() => {
    const nowIso = new Date().toISOString();
    const res = sqlite.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso);
    const expiredAccessSessions = sqlite.prepare(`
      SELECT s.token_hash, s.id
      FROM access_code_sessions s
      LEFT JOIN access_codes a ON a.id = s.access_code_id
      WHERE s.expires_at <= ?
         OR a.id IS NULL
         OR a.status != 'active'
         OR (a.expires_at IS NOT NULL AND a.expires_at <= ?)
    `).all(nowIso, nowIso);
    const delStmt = sqlite.prepare('DELETE FROM access_code_sessions WHERE token_hash = ?');
    for (const s of expiredAccessSessions) {
      delStmt.run(s.token_hash);
      purgeGuestOwnerRecords(`guest_${s.id}`);
    }
    const activeGuestIds = new Set(
      sqlite.prepare('SELECT id FROM access_code_sessions').all().map((r) => `guest_${r.id}`)
    );
    const orphanOwners = new Set();
    for (const table of ['readings', 'strategy_profiles', 'ai_configs', 'user_ai_preferences', 'cleared_readings']) {
      const rows = sqlite.prepare(`SELECT DISTINCT owner_id FROM ${table} WHERE owner_id LIKE 'guest_acs_%'`).all();
      for (const r of rows) {
        if (r.owner_id && !activeGuestIds.has(r.owner_id)) {
          orphanOwners.add(r.owner_id);
        }
      }
    }
    for (const orphanOwner of orphanOwners) {
      purgeGuestOwnerRecords(orphanOwner);
    }
    return Number(res.changes) + expiredAccessSessions.length;
  });

  const clearUserData = (userId, { includeStrategies = false } = {}) => runInTransaction(() => {
    sqlite.prepare(`INSERT OR REPLACE INTO cleared_readings(owner_id, chart_id, cleared_at)
      SELECT owner_id, chart_id, ? FROM readings WHERE owner_id = ?`).run(nextTimestamp(), userId);
    const interpretations = Number(sqlite.prepare('DELETE FROM ai_interpretations WHERE owner_id = ?').run(userId).changes);
    const verifications = Number(sqlite.prepare('DELETE FROM verifications WHERE owner_id = ?').run(userId).changes);
    const readings = Number(sqlite.prepare('DELETE FROM readings WHERE owner_id = ?').run(userId).changes);
    sqlite.prepare("DELETE FROM optimization_runs WHERE owner_id = ? AND scope_type = 'self'").run(userId);
    let strategies = 0;
    if (includeStrategies) {
      strategies = Number(sqlite.prepare('DELETE FROM strategy_profiles WHERE owner_id = ?').run(userId).changes);
      ensureOwnerBaselineStrategy(userId);
    }
    return { readings, verifications, interpretations, strategies };
  });

  const purgeUserOwnedRecords = (userId, now) => {
    sqlite.prepare("UPDATE invitations SET status = 'revoked', updated_at = ? WHERE created_by = ? AND status = 'active'").run(now, userId);
    sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    sqlite.prepare('DELETE FROM ai_interpretations WHERE owner_id = ?').run(userId);
    sqlite.prepare('DELETE FROM verifications WHERE owner_id = ?').run(userId);
    sqlite.prepare('DELETE FROM readings WHERE owner_id = ?').run(userId);
    sqlite.prepare('DELETE FROM received_strategy_deployments WHERE owner_id = ?').run(userId);
    sqlite.prepare('DELETE FROM strategy_profiles WHERE owner_id = ?').run(userId);
    sqlite.prepare('DELETE FROM optimization_runs WHERE owner_id = ?').run(userId);
    sqlite.prepare('DELETE FROM user_ai_preferences WHERE owner_id = ?').run(userId);
    sqlite.prepare('DELETE FROM ai_configs WHERE owner_id = ?').run(userId);
    sqlite.prepare('DELETE FROM cleared_readings WHERE owner_id = ?').run(userId);
    sqlite.prepare('DELETE FROM users WHERE id = ?').run(userId);
  };

  const selfDeleteUser = (userId) => runInTransaction(() => {
    const current = sqlite.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!current) {
      throw new Error(`未找到用户账号: ${userId}`);
    }
    if (current.role === 'admin') {
      const activeAdmins = Number(sqlite.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND status = 'active'").get().cnt);
      if (current.status === 'active' && activeAdmins <= 1) {
        throw new Error('系统至少需保留 1 名活跃管理员，禁止唯一活跃管理员自行注销');
      }
    }
    purgeUserOwnedRecords(userId, nextTimestamp());
    return { deleted: true, userId, username: current.username };
  });

  const getAdminOverview = () => {
    const userRow = sqlite.prepare(`
      SELECT
        COUNT(*) AS total_users,
        SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active_users,
        SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending_users,
        SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) AS rejected_users,
        SUM(CASE WHEN status = 'disabled' THEN 1 ELSE 0 END) AS disabled_users,
        SUM(CASE WHEN role = 'admin' THEN 1 ELSE 0 END) AS admin_count
      FROM users
    `).get();

    const readingRow = sqlite.prepare(`
      SELECT
        COUNT(r.chart_id) AS total_readings,
        SUM(CASE WHEN v.outcome IN ('accurate', 'partial', 'inaccurate') THEN 1 ELSE 0 END) AS verified_readings,
        SUM(CASE WHEN v.outcome = 'accurate' THEN 1 ELSE 0 END) AS accurate_count,
        SUM(CASE WHEN v.outcome = 'partial' THEN 1 ELSE 0 END) AS partial_count,
        AVG(CASE WHEN v.accuracy_score IS NOT NULL THEN v.accuracy_score END) AS avg_score
      FROM readings r
      LEFT JOIN verifications v ON v.chart_id = r.chart_id AND v.owner_id = r.owner_id AND v.deleted_at IS NULL
      WHERE r.deleted_at IS NULL AND r.owner_id NOT LIKE 'guest_acs_%'
    `).get();

    const nowIso = new Date().toISOString();
    const invRow = sqlite.prepare(`
      SELECT
        SUM(CASE WHEN status = 'active' AND (expires_at IS NULL OR expires_at > ?) AND (max_uses = 0 OR used_count < max_uses) THEN 1 ELSE 0 END) AS active_invites,
        COALESCE(SUM(used_count), 0) AS total_usages
      FROM invitations
    `).get(nowIso);
    const activeSessionsCount = Number(
      sqlite.prepare('SELECT COUNT(*) AS cnt FROM sessions WHERE expires_at > ?').get(nowIso).cnt
    );
    const acRow = sqlite.prepare(`
      SELECT COUNT(*) AS active_access_codes
      FROM access_codes
      WHERE status = 'active' AND (expires_at IS NULL OR expires_at > ?) AND (max_uses = 0 OR used_count < max_uses)
    `).get(nowIso);

    const optRow = sqlite.prepare("SELECT COUNT(*) AS cnt FROM optimization_runs WHERE scope_type = 'admin_cohort'").get();
    const verifiedReadings = Number(readingRow?.verified_readings || 0);
    const accurateCount = Number(readingRow?.accurate_count || 0);
    const partialCount = Number(readingRow?.partial_count || 0);
    const activeUsersCount = Number(userRow?.active_users || 0);
    const disabledUsersCount = Number(userRow?.disabled_users || 0);
    const pendingUsersCount = Number(userRow?.pending_users || 0);
    const rejectedUsersCount = Number(userRow?.rejected_users || 0);

    return {
      totalUsers: Number(userRow?.total_users || 0),
      activeUsers: activeUsersCount,
      disabledUsers: disabledUsersCount,
      activeUsersCount,
      disabledUsersCount,
      pendingUsersCount,
      rejectedUsersCount,
      adminCount: Number(userRow?.admin_count || 0),
      activeSessionsCount,
      activeInvitesCount: Number(invRow?.active_invites || 0),
      totalInviteUsages: Number(invRow?.total_usages || 0),
      accessCodesActiveCount: Number(acRow?.active_access_codes || 0),
      settings: getAuthPolicy(),
      aiPolicy: getAiPolicy(),
      managedAi: getManagedAiOverviewSummary(),
      activeAnnouncementsCount: countActiveAnnouncements(),
      vaultActive: Boolean(hasVaultKey() || getKeyringStatus().active),
      totalReadings: Number(readingRow?.total_readings || 0),
      verifiedReadings,
      globalAccuracyRate: verifiedReadings > 0
        ? Math.round(((accurateCount + partialCount * 0.5) / verifiedReadings) * 10000) / 10000
        : 0,
      averageScore: readingRow?.avg_score !== null && readingRow?.avg_score !== undefined
        ? Math.round(Number(readingRow.avg_score) * 100) / 100
        : null,
      activeGlobalStrategy: getGlobalDefaultStrategy(),
      recentOptimizationsCount: Number(optRow?.cnt || 0)
    };
  };

  const queryUsersAdmin = ({ search, role, status, sortBy = 'role_created', limit, offset = 0 } = {}) => {
    const where = [];
    const params = [];
    if (role && VALID_ROLES.has(role)) {
      where.push('u.role = ?');
      params.push(role);
    }
    if (status && VALID_USER_STATUSES.has(status)) {
      where.push('u.status = ?');
      params.push(status);
    }
    if (search && String(search).trim()) {
      const kw = `%${escapeSqlLike(String(search).trim())}%`;
      where.push("(u.username LIKE ? ESCAPE '\\' OR u.display_name LIKE ? ESCAPE '\\' OR COALESCE(u.email, '') LIKE ? ESCAPE '\\' OR u.id LIKE ? ESCAPE '\\' OR COALESCE(u.invite_code, '') LIKE ? ESCAPE '\\')");
      params.push(kw, kw, kw, kw, kw);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = Number(sqlite.prepare(`SELECT COUNT(*) AS cnt FROM users u ${whereSql}`).get(...params).cnt);
    const statusRow = sqlite.prepare(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
        SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
        SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) AS rejected,
        SUM(CASE WHEN status = 'disabled' THEN 1 ELSE 0 END) AS disabled
      FROM users
    `).get();
    const orderSql = USER_SORT_SQL[sortBy] || USER_SORT_SQL.role_created;
    const nowIso = new Date().toISOString();
    const hasLimit = limit !== undefined && limit !== null && limit !== '' && Number(limit) > 0;
    const safeLimit = hasLimit ? Math.min(200, Math.max(1, Math.floor(Number(limit)))) : null;
    const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
    const pagingSql = safeLimit ? 'LIMIT ? OFFSET ?' : '';
    const queryParams = safeLimit ? [nowIso, ...params, safeLimit, safeOffset] : [nowIso, ...params];

    const rows = sqlite.prepare(`
      SELECT
        u.*,
        COALESCE(inv.display_name, inv.username) AS inviter_name,
        COALESCE(rev.display_name, rev.username) AS reviewer_name,
        sp.active_strategy_version,
        sp.active_strategy_name,
        COALESCE(sess.active_sessions_count, 0) AS active_sessions_count,
        COUNT(r.chart_id) AS readings_count,
        SUM(CASE WHEN v.outcome IN ('accurate', 'partial', 'inaccurate') THEN 1 ELSE 0 END) AS verified_count,
        SUM(CASE WHEN v.outcome = 'accurate' THEN 1 ELSE 0 END) AS accurate_count,
        SUM(CASE WHEN v.outcome = 'partial' THEN 1 ELSE 0 END) AS partial_count,
        AVG(CASE WHEN v.accuracy_score IS NOT NULL THEN v.accuracy_score END) AS avg_score,
        MAX(r.created_at) AS last_reading_at
      FROM users u
      LEFT JOIN users inv ON inv.id = u.invited_by
      LEFT JOIN users rev ON rev.id = u.reviewed_by
      LEFT JOIN (
        SELECT owner_id, MAX(version) AS active_strategy_version, name AS active_strategy_name
        FROM strategy_profiles
        WHERE is_active = 1
        GROUP BY owner_id
      ) sp ON sp.owner_id = u.id
      LEFT JOIN (
        SELECT user_id, COUNT(*) AS active_sessions_count
        FROM sessions
        WHERE expires_at > ?
        GROUP BY user_id
      ) sess ON sess.user_id = u.id
      LEFT JOIN readings r ON r.owner_id = u.id AND r.deleted_at IS NULL
      LEFT JOIN verifications v ON v.chart_id = r.chart_id AND v.owner_id = r.owner_id AND v.deleted_at IS NULL
      ${whereSql}
      GROUP BY u.id
      ORDER BY ${orderSql}
      ${pagingSql}
    `).all(...queryParams);

    const aiAccessCtx = loadUserAiAccessContext();
    const items = rows.map((row) => {
      const verifiedCount = Number(row.verified_count || 0);
      const accurateCount = Number(row.accurate_count || 0);
      const partialCount = Number(row.partial_count || 0);
      const formattedUser = formatUserRow(row, false);
      const aiAccess = computeUserAiAccess(formattedUser.id, formattedUser.role, aiAccessCtx);
      return {
        ...formattedUser,
        ...aiAccess,
        readingsCount: Number(row.readings_count || 0),
        verifiedCount,
        accuracyRate: verifiedCount > 0
          ? Math.round(((accurateCount + partialCount * 0.5) / verifiedCount) * 10000) / 10000
          : 0,
        averageScore: row.avg_score !== null && row.avg_score !== undefined
          ? Math.round(Number(row.avg_score) * 100) / 100
          : null,
        activeStrategyVersion: row.active_strategy_version === null || row.active_strategy_version === undefined
          ? 1
          : Number(row.active_strategy_version),
        activeStrategyName: row.active_strategy_name || '正统基线策略 v1',
        activeSessionsCount: Number(row.active_sessions_count || 0),
        lastReadingAt: row.last_reading_at || null
      };
    });

    return {
      items,
      total,
      limit: safeLimit,
      offset: safeOffset,
      statusCounts: {
        total: Number(statusRow?.total || 0),
        active: Number(statusRow?.active || 0),
        pending: Number(statusRow?.pending || 0),
        rejected: Number(statusRow?.rejected || 0),
        disabled: Number(statusRow?.disabled || 0)
      }
    };
  };

  const listUsersAdmin = (opts = {}) => queryUsersAdmin(opts).items;

  const listReviewsAdmin = ({ status = 'pending', search = '' } = {}) => {
    const pendingCount = Number(sqlite.prepare("SELECT COUNT(*) AS cnt FROM users WHERE status = 'pending'").get().cnt);
    const where = [];
    const params = [];
    const filterStatus = String(status || 'pending').trim().toLowerCase();
    if (filterStatus === 'pending') {
      where.push("u.status = 'pending'");
    } else if (filterStatus === 'rejected') {
      where.push("u.status = 'rejected'");
    } else if (filterStatus === 'approved') {
      where.push("u.status = 'active' AND u.reviewed_at IS NOT NULL");
    } else {
      where.push("(u.status IN ('pending', 'rejected') OR u.reviewed_at IS NOT NULL OR u.register_note != '')");
    }
    if (search && String(search).trim()) {
      const kw = `%${escapeSqlLike(String(search).trim())}%`;
      where.push("(u.username LIKE ? ESCAPE '\\' OR u.display_name LIKE ? ESCAPE '\\' OR COALESCE(u.email, '') LIKE ? ESCAPE '\\' OR u.register_note LIKE ? ESCAPE '\\' OR COALESCE(u.invite_code, '') LIKE ? ESCAPE '\\' OR u.review_note LIKE ? ESCAPE '\\')");
      params.push(kw, kw, kw, kw, kw, kw);
    }
    const rows = sqlite.prepare(`
      ${USER_WITH_REFS_SELECT}
      WHERE ${where.join(' AND ')}
      ORDER BY CASE WHEN u.status = 'pending' THEN 0 WHEN u.status = 'rejected' THEN 1 ELSE 2 END, u.created_at DESC
    `).all(...params);
    return { pendingCount, items: rows.map((r) => formatUserRow(r, false)) };
  };

  const assertAdminGuardrails = (current, nextRole, nextStatus, operatorId) => {
    if (operatorId && operatorId === current.id) {
      if (nextStatus !== 'active') {
        throw new Error('禁止管理员禁用、驳回或停用当前登录的自身账号');
      }
      if (current.role === 'admin' && nextRole !== 'admin') {
        throw new Error('禁止管理员降权当前登录的自身账号');
      }
    }
    if (current.role === 'admin' && current.status === 'active' && (nextRole !== 'admin' || nextStatus !== 'active')) {
      const activeAdmins = Number(sqlite.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND status = 'active'").get().cnt);
      if (activeAdmins <= 1) {
        throw new Error('系统至少需保留 1 名活跃管理员，禁止降权、驳回或禁用最后一个管理员');
      }
    }
  };

  const adminApproveUser = (userId, { role, reviewNote = '' } = {}, { operatorId } = {}) => runInTransaction(() => {
    const current = sqlite.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!current) {
      throw new Error(`未找到用户账号: ${userId}`);
    }
    const nextRole = role !== undefined ? role : current.role;
    if (!VALID_ROLES.has(nextRole)) {
      throw new Error('无效的用户角色（仅支持 user 或 admin）');
    }
    assertAdminGuardrails(current, nextRole, 'active', operatorId);
    const now = nextTimestamp();
    sqlite.prepare(`
      UPDATE users
      SET status = 'active', role = ?, reviewed_by = ?, reviewed_at = ?, review_note = ?, updated_at = ?
      WHERE id = ?
    `).run(nextRole, operatorId || null, now, String(reviewNote || '').trim().slice(0, 500), now, userId);
    return getUserById(userId);
  });

  const adminRejectUser = (userId, { reviewNote = '' } = {}, { operatorId } = {}) => runInTransaction(() => {
    const current = sqlite.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!current) {
      throw new Error(`未找到用户账号: ${userId}`);
    }
    assertAdminGuardrails(current, current.role, 'rejected', operatorId);
    const now = nextTimestamp();
    sqlite.prepare(`
      UPDATE users
      SET status = 'rejected', reviewed_by = ?, reviewed_at = ?, review_note = ?, updated_at = ?
      WHERE id = ?
    `).run(operatorId || null, now, String(reviewNote || '').trim().slice(0, 500), now, userId);
    sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    return getUserById(userId);
  });

  const adminBatchUserAction = ({ userIds, action, role, reviewNote = '' } = {}, { operatorId } = {}) => runInTransaction(() => {
    const cleanIds = normalizeIdList(userIds);
    if (cleanIds.length === 0) {
      throw new Error('请至少选择 1 位用户执行批量操作');
    }
    if (!VALID_BATCH_USER_ACTIONS.has(action)) {
      throw new Error(`无效的批量操作类型: ${action}`);
    }
    if (action === 'set_role' && !VALID_ROLES.has(role)) {
      throw new Error('无效的用户角色（仅支持 user 或 admin）');
    }
    if (action === 'approve' && role !== undefined && !VALID_ROLES.has(role)) {
      throw new Error('无效的用户角色（仅支持 user 或 admin）');
    }

    const items = [];
    const skippedIds = [];
    const errors = [];
    const cleanNote = String(reviewNote || '').trim().slice(0, 500);
    let totalRevokedSessions = 0;

    for (const uid of cleanIds) {
      const current = sqlite.prepare('SELECT * FROM users WHERE id = ?').get(uid);
      if (!current) {
        skippedIds.push(uid);
        errors.push({ userId: uid, error: '未找到该用户账号' });
        continue;
      }

      if (action === 'revoke_sessions') {
        if (operatorId && uid === operatorId) {
          skippedIds.push(uid);
          errors.push({ userId: uid, error: '批量强踢会话自动跳过当前登录管理员，避免误踢自身' });
          continue;
        }
        totalRevokedSessions += revokeAllUserSessions(uid);
        items.push(getUserById(uid));
        continue;
      }

      const nextRole = (action === 'set_role' || (action === 'approve' && role !== undefined)) ? role : current.role;
      const nextStatus = action === 'approve' || action === 'enable'
        ? 'active'
        : (action === 'reject' ? 'rejected' : (action === 'disable' ? 'disabled' : current.status));

      try {
        assertAdminGuardrails(current, nextRole, nextStatus, operatorId);
      } catch (err) {
        skippedIds.push(uid);
        errors.push({ userId: uid, error: err.message });
        continue;
      }

      const now = nextTimestamp();
      if (action === 'approve') {
        sqlite.prepare(`
          UPDATE users
          SET status = 'active', role = ?, reviewed_by = ?, reviewed_at = ?, review_note = ?, updated_at = ?
          WHERE id = ?
        `).run(nextRole, operatorId || null, now, cleanNote, now, uid);
      } else if (action === 'reject') {
        sqlite.prepare(`
          UPDATE users
          SET status = 'rejected', reviewed_by = ?, reviewed_at = ?, review_note = ?, updated_at = ?
          WHERE id = ?
        `).run(operatorId || null, now, cleanNote, now, uid);
        sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(uid);
      } else if (action === 'enable') {
        sqlite.prepare("UPDATE users SET status = 'active', updated_at = ? WHERE id = ?").run(now, uid);
      } else if (action === 'disable') {
        sqlite.prepare("UPDATE users SET status = 'disabled', updated_at = ? WHERE id = ?").run(now, uid);
        sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(uid);
      } else if (action === 'set_role') {
        sqlite.prepare('UPDATE users SET role = ?, updated_at = ? WHERE id = ?').run(role, now, uid);
      }
      items.push(getUserById(uid));
    }

    return { affectedCount: items.length, skippedIds, errors, items, revokedSessions: totalRevokedSessions };
  });

  const getUserAdminDetail = (userId) => {
    const user = getUserById(userId);
    if (!user) return null;
    const readingsRes = listReadings({ ownerId: userId, limit: 200, offset: 0 });
    const invRows = sqlite.prepare(`
      SELECT i.*, COALESCE(u.display_name, u.username) AS created_by_name
      FROM invitations i
      LEFT JOIN users u ON u.id = i.created_by
      WHERE i.created_by = ?
      ORDER BY i.created_at DESC
    `).all(userId);
    const usagesMap = loadUsagesMap(invRows.map((r) => r.id));
    return {
      user,
      readings: readingsRes.items,
      readingsTotal: readingsRes.total,
      analytics: getVerificationAnalytics(userId),
      activeStrategy: getActiveStrategy(userId),
      strategies: listStrategies(userId),
      sessions: listUserSessions(userId),
      inviter: user.invitedBy ? getUserById(user.invitedBy) : null,
      invitedUsers: listInvitedUsersBy(userId),
      invitations: invRows.map((r) => formatInvitationRow(r, usagesMap.get(r.id) || []))
    };
  };

  const adminCreateUser = ({ username, email = null, password, displayName = '', bio = '', role = 'user', status = 'active' } = {}) => {
    const cleanUsername = String(username || '').trim();
    const rawPassword = String(password || '');
    const cleanEmail = email && String(email).trim() ? String(email).trim().toLowerCase() : null;
    const usernameErr = validateUsername(cleanUsername);
    if (usernameErr) {
      throw new Error(usernameErr);
    }
    const passwordError = validatePasswordStrength(rawPassword);
    if (passwordError) {
      throw new Error(passwordError);
    }
    if (cleanEmail && validateEmail(cleanEmail)) {
      throw new Error('邮箱格式不正确');
    }
    if (!VALID_ROLES.has(role)) {
      throw new Error('无效的用户角色（仅支持 user 或 admin）');
    }
    if (!VALID_USER_STATUSES.has(status)) {
      throw new Error('无效的账号状态（支持 active / pending / rejected / disabled）');
    }
    const passwordHash = hashPassword(rawPassword);
    return createUser({
      username: cleanUsername,
      email: cleanEmail,
      displayName: displayName || cleanUsername,
      bio,
      passwordHash,
      role,
      status
    });
  };

  const adminUpdateUser = (userId, { displayName, email, bio, role, status, reviewNote, resetPassword } = {}, { operatorId } = {}) => runInTransaction(() => {
    const current = sqlite.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!current) {
      throw new Error(`未找到用户账号: ${userId}`);
    }

    const nextRole = role !== undefined ? role : current.role;
    const nextStatus = status !== undefined ? status : current.status;
    if (!VALID_ROLES.has(nextRole)) {
      throw new Error('无效的用户角色（仅支持 user 或 admin）');
    }
    if (!VALID_USER_STATUSES.has(nextStatus)) {
      throw new Error('无效的账号状态（支持 active / pending / rejected / disabled）');
    }
    assertAdminGuardrails(current, nextRole, nextStatus, operatorId);

    const sets = [];
    const params = [];
    if (displayName !== undefined) {
      const trimmed = String(displayName || '').trim().slice(0, 64);
      if (!trimmed) throw new Error('昵称不能为空');
      sets.push('display_name = ?');
      params.push(trimmed);
    }
    if (email !== undefined) {
      const cleanEmail = email && String(email).trim() ? String(email).trim().toLowerCase() : null;
      if (cleanEmail && validateEmail(cleanEmail)) {
        throw new Error('邮箱格式不正确');
      }
      if (cleanEmail) {
        const dup = sqlite.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?) AND id != ?').get(cleanEmail, userId);
        if (dup) throw new Error('该邮箱已被其他账号使用');
      }
      sets.push('email = ?');
      params.push(cleanEmail);
    }
    if (bio !== undefined) {
      sets.push('bio = ?');
      params.push(String(bio || '').trim().slice(0, 500));
    }
    if (role !== undefined) {
      sets.push('role = ?');
      params.push(nextRole);
    }
    if (status !== undefined) {
      sets.push('status = ?');
      params.push(nextStatus);
    }
    if (reviewNote !== undefined) {
      sets.push('review_note = ?');
      params.push(String(reviewNote || '').trim().slice(0, 500));
    }
    const shouldResetPassword = resetPassword !== undefined && String(resetPassword).length > 0;
    if (shouldResetPassword) {
      const pwd = String(resetPassword);
      const passwordError = validatePasswordStrength(pwd);
      if (passwordError) {
        throw new Error(`重置${passwordError}`);
      }
      sets.push('password_hash = ?');
      params.push(hashPassword(pwd));
    }

    if (sets.length > 0) {
      sets.push('updated_at = ?');
      params.push(nextTimestamp(), userId);
      sqlite.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...params);
    }
    if (nextStatus !== 'active' || shouldResetPassword) {
      sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    }
    return getUserById(userId);
  });

  const adminDeleteUser = (userId, { operatorId } = {}) => runInTransaction(() => {
    const current = sqlite.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!current) {
      throw new Error(`未找到用户账号: ${userId}`);
    }
    if (operatorId && operatorId === userId) {
      throw new Error('禁止管理员删除当前登录的自身账号');
    }
    if (current.role === 'admin') {
      const activeAdmins = Number(sqlite.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND status = 'active'").get().cnt);
      const totalAdmins = Number(sqlite.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin'").get().cnt);
      if ((current.status === 'active' && activeAdmins <= 1) || totalAdmins <= 1) {
        throw new Error('系统至少需保留 1 名活跃管理员，禁止删除最后一个管理员');
      }
    }
    purgeUserOwnedRecords(userId, nextTimestamp());
    return { deleted: true, userId, username: current.username };
  });

  return {
    ensureDefaultAdmin,
    ensureDefaultAuthPolicy,
    getAuthPolicy,
    updateAuthPolicy,
    inspectInvitation,
    getInvitationById,
    createInvitations,
    listInvitationsAdmin,
    updateInvitationAdmin,
    deleteInvitationAdmin,
    getAccessCodeById,
    createAccessCodes,
    listAccessCodesAdmin,
    redeemAccessCode,
    getAccessCodeSession,
    revokeAccessCodeSession,
    updateAccessCodeAdmin,
    deleteAccessCodeAdmin,
    getAccountInvitesOverview,
    createAccountInvite,
    revokeAccountInvite,
    createUser,
    registerUserWithPolicy,
    recordUserLogin,
    findUserByAccount,
    getUserById,
    getUserAccountStats,
    updateUserProfile,
    createSession,
    getSessionUser,
    deleteSession,
    listUserSessions,
    revokeUserSession,
    revokeOtherUserSessions,
    revokeAllUserSessions,
    purgeExpiredSessions,
    clearUserData,
    selfDeleteUser,
    getAdminOverview,
    queryUsersAdmin,
    listUsersAdmin,
    listReviewsAdmin,
    adminApproveUser,
    adminRejectUser,
    adminBatchUserAction,
    getUserAdminDetail,
    adminCreateUser,
    adminUpdateUser,
    adminDeleteUser,
    recordAuditLog,
    listAuditLogs,
    listAccountSecurityLogs
  };
}
