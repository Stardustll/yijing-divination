/**
 * @fileoverview 管理员后台 RBAC 鉴权、用户/邀请码/访问码、统一 AI 托管、公告、数据稽核、定向策略演进与审计备份路由处理器。
 */
import { sanitizeSecretText } from '../db/schema.mjs';
import { fetchProviderModels, testAiConnection } from '../ai/provider.mjs';
import {
  applyAdminOptimizationProposal,
  rejectAdminOptimizationProposal,
  runAdminManualStrategyDecision,
  runAdminTargetedOptimization
} from '../ai/optimizer.mjs';

/**
 * 处理 `/api/admin` 与 `/api/admin/*` 相关管理后台请求。
 *
 * @param {object} ctx 请求路由上下文
 * @returns {Promise<boolean>} 命中本模块路由并已发送响应时返回 true，否则返回 false
 */
export async function handleAdminRoutes(ctx) {
  const {
    url,
    method,
    pathname,
    db,
    authUser,
    replyJson,
    parseJsonBody,
    writeAudit,
    proxyRemoteSyncedRequest,
    clearAccountLoginFailures
  } = ctx;

  if (pathname !== '/api/admin' && !pathname.startsWith('/api/admin/')) {
    return false;
  }

  if (!authUser) {
    const bodyObj = method !== 'GET' && method !== 'HEAD' ? await parseJsonBody() : undefined;
    if (await proxyRemoteSyncedRequest({ bodyObj })) return true;
    replyJson(401, { error: '请先使用管理员账号登录' });
    return true;
  }
  if (authUser.role !== 'admin' || authUser.status !== 'active') {
    replyJson(403, { error: '无权访问管理后台，仅限活跃管理员操作' });
    return true;
  }

  if (method === 'GET' && pathname === '/api/admin/overview') {
    replyJson(200, db.getAdminOverview());
    return true;
  }
  if (method === 'GET' && pathname === '/api/admin/settings') {
    const settings = db.getAuthPolicy();
    replyJson(200, { ok: true, settings, policy: settings });
    return true;
  }
  if (method === 'PUT' && pathname === '/api/admin/settings') {
    const body = await parseJsonBody();
    const patch = body.settings || body.policy || body;
    const settings = db.updateAuthPolicy(patch, authUser.id);
    writeAudit({
      action: 'admin.settings_update',
      targetType: 'settings',
      targetId: 'auth_policy',
      detail: settings
    });
    replyJson(200, { ok: true, settings, policy: settings });
    return true;
  }

  if (pathname === '/api/admin/ai/policy') {
    if (method === 'GET') {
      replyJson(200, { ok: true, policy: db.getAiPolicy(), stats: db.getManagedAiStats() });
      return true;
    }
    if (method === 'PUT') {
      const body = await parseJsonBody();
      const policy = db.updateAiPolicy(body.policy || body, authUser.id);
      writeAudit({
        action: 'admin.ai_policy_update',
        targetType: 'settings',
        targetId: 'ai_policy',
        detail: policy
      });
      replyJson(200, { ok: true, policy, stats: db.getManagedAiStats() });
      return true;
    }
    replyJson(404, { error: 'Not Found', path: pathname });
    return true;
  }

  if (method === 'POST' && (pathname === '/api/admin/ai/test' || pathname === '/api/admin/ai/models')) {
    const body = await parseJsonBody();
    const refId = body?.id ?? body?.configId;
    const stored = refId ? db.getGlobalAiConfigById(refId, { includeSecret: true }) : null;
    const incomingKey = String(body?.apiKey || '').trim();
    const useStoredKey = (!incomingKey || incomingKey.includes('****') || /^\*+$/.test(incomingKey)) && stored;
    const draftConfig = stored || body?.provider || body?.baseUrl
      ? {
        ...(stored || {}),
        ...(body || {}),
        id: stored?.id ?? null,
        provider: body?.provider || stored?.provider || 'custom',
        baseUrl: body?.baseUrl !== undefined && String(body.baseUrl).trim() !== '' ? String(body.baseUrl).trim() : (stored?.baseUrl || ''),
        model: body?.model !== undefined && String(body.model).trim() !== '' ? String(body.model).trim() : (stored?.model || ''),
        apiKey: useStoredKey ? stored.apiKey : incomingKey
      }
      : null;
    const result = pathname === '/api/admin/ai/test'
      ? await testAiConnection(draftConfig)
      : await fetchProviderModels(draftConfig);
    replyJson(200, result);
    return true;
  }

  if (pathname === '/api/admin/ai/configs' || pathname.startsWith('/api/admin/ai/configs/')) {
    const adminAiMatch = pathname.match(/^\/api\/admin\/ai\/configs\/(\d+)(?:\/(activate|test))?$/);
    if (method === 'GET' && pathname === '/api/admin/ai/configs') {
      const items = db.listGlobalAiConfigs();
      replyJson(200, { ok: true, items, configs: items, policy: db.getAiPolicy(), stats: db.getManagedAiStats() });
      return true;
    }
    if (method === 'POST' && pathname === '/api/admin/ai/configs') {
      const body = await parseJsonBody();
      delete body.ownerId;
      const config = db.upsertGlobalAiConfig(body);
      writeAudit({
        action: 'admin.ai_config_upsert',
        targetType: 'ai_config',
        targetId: String(config.id),
        detail: {
          scope: 'global',
          name: config.name,
          provider: config.provider,
          model: config.model,
          enabled: config.enabled,
          distributionScope: config.distributionScope,
          targetUserCount: config.targetUserIds.length
        }
      });
      const items = db.listGlobalAiConfigs();
      replyJson(200, { ok: true, config, items, policy: db.getAiPolicy(), stats: db.getManagedAiStats() });
      return true;
    }
    if (adminAiMatch && method === 'PUT' && !adminAiMatch[2]) {
      const body = await parseJsonBody();
      delete body.ownerId;
      const config = db.upsertGlobalAiConfig({ ...body, id: Number(adminAiMatch[1]) });
      writeAudit({
        action: 'admin.ai_config_update',
        targetType: 'ai_config',
        targetId: String(config.id),
        detail: {
          scope: 'global',
          name: config.name,
          provider: config.provider,
          model: config.model,
          enabled: config.enabled,
          distributionScope: config.distributionScope,
          targetUserCount: config.targetUserIds.length
        }
      });
      const items = db.listGlobalAiConfigs();
      replyJson(200, { ok: true, config, items, policy: db.getAiPolicy(), stats: db.getManagedAiStats() });
      return true;
    }
    if (adminAiMatch && method === 'POST' && adminAiMatch[2] === 'activate') {
      const config = db.activateGlobalAiConfig(Number(adminAiMatch[1]));
      writeAudit({
        action: 'admin.ai_config_activate',
        targetType: 'ai_config',
        targetId: String(config.id),
        detail: { scope: 'global', name: config.name }
      });
      const items = db.listGlobalAiConfigs();
      replyJson(200, { ok: true, config, items, policy: db.getAiPolicy(), stats: db.getManagedAiStats() });
      return true;
    }
    if (adminAiMatch && method === 'POST' && adminAiMatch[2] === 'test') {
      const targetId = Number(adminAiMatch[1]);
      const stored = db.getGlobalAiConfigById(targetId, { includeSecret: true });
      if (!stored) {
        replyJson(404, { error: `未找到 AI 配置 ID: ${targetId}` });
        return true;
      }
      const result = await testAiConnection(stored);
      const config = db.recordAiConfigTestResult(targetId, result);
      writeAudit({
        action: 'admin.ai_config_test',
        targetType: 'ai_config',
        targetId: String(targetId),
        status: result.ok ? 'ok' : 'failed',
        detail: {
          scope: 'global',
          name: stored.name,
          provider: result.provider,
          model: result.model,
          ok: result.ok,
          latencyMs: result.latencyMs,
          error: result.error ? sanitizeSecretText(result.error).slice(0, 300) : ''
        }
      });
      const items = db.listGlobalAiConfigs();
      replyJson(200, { ok: result.ok, result, config, items, stats: db.getManagedAiStats() });
      return true;
    }
    if (adminAiMatch && method === 'DELETE' && !adminAiMatch[2]) {
      const result = db.deleteGlobalAiConfig(Number(adminAiMatch[1]));
      writeAudit({
        action: 'admin.ai_config_delete',
        targetType: 'ai_config',
        targetId: String(adminAiMatch[1]),
        detail: { scope: 'global', deleted: result.deleted }
      });
      const items = db.listGlobalAiConfigs();
      replyJson(200, { ok: true, ...result, items, policy: db.getAiPolicy(), stats: db.getManagedAiStats() });
      return true;
    }
    replyJson(404, { error: 'Not Found', path: pathname });
    return true;
  }

  if (pathname === '/api/admin/announcements' || pathname.startsWith('/api/admin/announcements/')) {
    const adminAnnMatch = pathname.match(/^\/api\/admin\/announcements\/([^/]+)$/);
    if (method === 'GET' && pathname === '/api/admin/announcements') {
      const result = db.listAnnouncementsAdmin({
        status: url.searchParams.get('status') || 'all',
        search: url.searchParams.get('search') || ''
      });
      replyJson(200, { ok: true, ...result });
      return true;
    }
    if (method === 'POST' && pathname === '/api/admin/announcements') {
      const body = await parseJsonBody();
      const announcement = db.createAnnouncementAdmin(body, {
        actorId: authUser.id,
        actorName: authUser.displayName || authUser.username
      });
      writeAudit({
        action: 'admin.announcement_create',
        targetType: 'announcement',
        targetId: announcement.id,
        detail: {
          title: announcement.title,
          level: announcement.level,
          audience: announcement.audience,
          pinned: announcement.pinned,
          enabled: announcement.enabled
        }
      });
      const listed = db.listAnnouncementsAdmin();
      replyJson(200, { ok: true, announcement, items: listed.items, activeCount: listed.activeCount });
      return true;
    }
    if (adminAnnMatch && method === 'PUT') {
      const annId = adminAnnMatch[1];
      const body = await parseJsonBody();
      const announcement = db.updateAnnouncementAdmin(annId, body);
      writeAudit({
        action: 'admin.announcement_update',
        targetType: 'announcement',
        targetId: annId,
        detail: {
          title: announcement.title,
          level: announcement.level,
          audience: announcement.audience,
          pinned: announcement.pinned,
          enabled: announcement.enabled
        }
      });
      const listed = db.listAnnouncementsAdmin();
      replyJson(200, { ok: true, announcement, items: listed.items, activeCount: listed.activeCount });
      return true;
    }
    if (adminAnnMatch && method === 'DELETE') {
      const annId = adminAnnMatch[1];
      const result = db.deleteAnnouncementAdmin(annId);
      writeAudit({
        action: 'admin.announcement_delete',
        targetType: 'announcement',
        targetId: annId,
        detail: { title: result.title }
      });
      const listed = db.listAnnouncementsAdmin();
      replyJson(200, { ok: true, deleted: true, id: annId, items: listed.items, activeCount: listed.activeCount });
      return true;
    }
    replyJson(404, { error: 'Not Found', path: pathname });
    return true;
  }

  if (method === 'GET' && pathname === '/api/admin/reviews') {
    const result = db.listReviewsAdmin({
      status: url.searchParams.get('status') || 'pending',
      search: url.searchParams.get('search') || ''
    });
    replyJson(200, { ok: true, ...result });
    return true;
  }

  if (method === 'GET' && pathname === '/api/admin/users') {
    const queryRes = db.queryUsersAdmin({
      search: url.searchParams.get('search') || undefined,
      role: url.searchParams.get('role') || undefined,
      status: url.searchParams.get('status') || undefined,
      sortBy: url.searchParams.get('sortBy') || undefined,
      limit: url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : undefined,
      offset: url.searchParams.get('offset') ? Number(url.searchParams.get('offset')) : 0
    });
    replyJson(200, {
      items: queryRes.items,
      users: queryRes.items,
      total: queryRes.total,
      statusCounts: queryRes.statusCounts,
      limit: queryRes.limit,
      offset: queryRes.offset
    });
    return true;
  }

  if (method === 'POST' && pathname === '/api/admin/users') {
    const body = await parseJsonBody();
    const user = db.adminCreateUser(body);
    writeAudit({
      action: 'admin.user_create',
      targetType: 'user',
      targetId: user.id,
      detail: { username: user.username, role: user.role, status: user.status }
    });
    replyJson(200, { ok: true, user });
    return true;
  }

  if (method === 'POST' && pathname === '/api/admin/users/batch-action') {
    const body = await parseJsonBody();
    const result = db.adminBatchUserAction(body, { operatorId: authUser.id });
    if (body.action === 'enable' || body.action === 'approve') {
      for (const u of result.items) clearAccountLoginFailures(u);
    }
    const auditAction = body.action === 'approve'
      ? 'admin.user_approve'
      : (body.action === 'reject'
        ? 'admin.user_reject'
        : (body.action === 'revoke_sessions' ? 'admin.user_sessions_revoke' : 'admin.user_update'));
    writeAudit({
      action: auditAction,
      targetType: 'users_batch',
      targetId: result.items.map((u) => u.id).slice(0, 20).join(',') || null,
      detail: {
        batchAction: body.action,
        role: body.role,
        reviewNote: body.reviewNote || '',
        affectedCount: result.affectedCount,
        revokedSessions: result.revokedSessions || 0,
        skippedIds: result.skippedIds
      }
    });
    replyJson(200, { ok: true, ...result });
    return true;
  }

  const adminUserApproveMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/approve$/);
  if (method === 'POST' && adminUserApproveMatch) {
    const userId = adminUserApproveMatch[1];
    const body = await parseJsonBody();
    const user = db.adminApproveUser(userId, body, { operatorId: authUser.id });
    writeAudit({
      action: 'admin.user_approve',
      targetType: 'user',
      targetId: userId,
      detail: { username: user.username, role: user.role, reviewNote: user.reviewNote }
    });
    replyJson(200, { ok: true, user });
    return true;
  }

  const adminUserRejectMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/reject$/);
  if (method === 'POST' && adminUserRejectMatch) {
    const userId = adminUserRejectMatch[1];
    const body = await parseJsonBody();
    const user = db.adminRejectUser(userId, body, { operatorId: authUser.id });
    writeAudit({
      action: 'admin.user_reject',
      targetType: 'user',
      targetId: userId,
      detail: { username: user.username, reviewNote: user.reviewNote }
    });
    replyJson(200, { ok: true, user });
    return true;
  }

  const adminUserDataMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/data$/);
  if (adminUserDataMatch) {
    const userId = adminUserDataMatch[1];
    if (method === 'GET') {
      const detail = db.getUserAdminDetail(userId);
      if (!detail) {
        replyJson(404, { error: `未找到用户账号: ${userId}` });
        return true;
      }
      replyJson(200, detail);
      return true;
    }
    if (method === 'DELETE') {
      const targetUser = db.getUserById(userId);
      if (!targetUser) {
        replyJson(404, { error: `未找到用户账号: ${userId}` });
        return true;
      }
      const body = await parseJsonBody();
      const qInc = url.searchParams.get('includeStrategies');
      const includeStrategies = qInc === '1' || qInc === 'true' || body.includeStrategies === true;
      const cleared = db.clearUserData(userId, { includeStrategies });
      writeAudit({
        action: 'admin.user_data_clear',
        targetType: 'user',
        targetId: userId,
        detail: { username: targetUser.username, includeStrategies, cleared }
      });
      replyJson(200, { ok: true, userId, cleared });
      return true;
    }
  }

  const adminUserSingleSessionMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/sessions\/([^/]+)$/);
  if (method === 'DELETE' && adminUserSingleSessionMatch) {
    const userId = adminUserSingleSessionMatch[1];
    const sessionId = adminUserSingleSessionMatch[2];
    const targetUser = db.getUserById(userId);
    if (!targetUser) {
      replyJson(404, { error: `未找到用户账号: ${userId}` });
      return true;
    }
    const result = db.revokeUserSession(userId, sessionId);
    writeAudit({
      action: 'admin.user_session_revoke',
      targetType: 'user',
      targetId: userId,
      detail: { username: targetUser.username, sessionId, revoked: result.revoked }
    });
    replyJson(200, { ok: true, revoked: result.revoked, userId, sessionId });
    return true;
  }

  const adminUserSessionsMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/sessions$/);
  if (method === 'DELETE' && adminUserSessionsMatch) {
    const userId = adminUserSessionsMatch[1];
    const targetUser = db.getUserById(userId);
    if (!targetUser) {
      replyJson(404, { error: `未找到用户账号: ${userId}` });
      return true;
    }
    const revokedCount = db.revokeAllUserSessions(userId);
    writeAudit({
      action: 'admin.user_sessions_revoke',
      targetType: 'user',
      targetId: userId,
      detail: { username: targetUser.username, revokedCount }
    });
    replyJson(200, { ok: true, revokedCount, userId });
    return true;
  }

  const adminUserExportMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/export$/);
  if (method === 'GET' && adminUserExportMatch) {
    const userId = adminUserExportMatch[1];
    const targetUser = db.getUserById(userId);
    if (!targetUser) {
      replyJson(404, { error: `未找到用户账号: ${userId}` });
      return true;
    }
    const bundle = db.exportAccountBundle(userId);
    // 管理员导出不包含用户私有 AI 配置（名称、地址、模型与密钥片段均属私密）
    delete bundle.aiConfigs;
    const safeName = String(targetUser.username || userId).replace(/[^a-zA-Z0-9._-]/g, '_');
    const dateStamp = new Date().toISOString().slice(0, 10);
    writeAudit({
      action: 'admin.user_export',
      targetType: 'user',
      targetId: userId,
      detail: { username: targetUser.username, readings: bundle.readings.length }
    });
    replyJson(200, bundle, {
      'Content-Disposition': `attachment; filename="yijing-user-${safeName}-${dateStamp}.json"`
    });
    return true;
  }

  const adminUserMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)$/);
  if (adminUserMatch) {
    const userId = adminUserMatch[1];
    if (method === 'PUT') {
      const body = await parseJsonBody();
      const user = db.adminUpdateUser(userId, body, { operatorId: authUser.id });
      if (body.resetPassword || body.status === 'active' || body.unlockLogin === true) {
        clearAccountLoginFailures(user);
      }
      writeAudit({
        action: 'admin.user_update',
        targetType: 'user',
        targetId: userId,
        detail: {
          username: user.username,
          role: body.role,
          status: body.status,
          passwordReset: Boolean(body.resetPassword),
          unlockedLogin: Boolean(body.unlockLogin)
        }
      });
      replyJson(200, { ok: true, user });
      return true;
    }
    if (method === 'DELETE') {
      const targetBefore = db.getUserById(userId);
      const result = db.adminDeleteUser(userId, { operatorId: authUser.id });
      if (targetBefore) clearAccountLoginFailures(targetBefore);
      writeAudit({
        action: 'admin.user_delete',
        targetType: 'user',
        targetId: userId,
        detail: { username: result.username }
      });
      replyJson(200, { ok: true, ...result });
      return true;
    }
  }

  if (method === 'GET' && pathname === '/api/admin/invites') {
    const result = db.listInvitationsAdmin({
      status: url.searchParams.get('status') || undefined,
      search: url.searchParams.get('search') || undefined,
      createdBy: url.searchParams.get('createdBy') || undefined
    });
    replyJson(200, { ok: true, ...result });
    return true;
  }

  if (method === 'POST' && pathname === '/api/admin/invites') {
    const body = await parseJsonBody();
    const items = db.createInvitations({
      createdBy: authUser.id,
      createdByRole: 'admin',
      count: body.count ?? 1,
      prefix: body.prefix || 'YJ',
      role: body.role || 'user',
      autoApprove: body.autoApprove !== false,
      maxUses: body.maxUses ?? 1,
      expiresInDays: body.expiresInDays,
      boundEmail: body.boundEmail,
      note: body.note || ''
    });
    writeAudit({
      action: 'invite.create',
      targetType: 'invitation',
      targetId: items[0]?.id || null,
      detail: {
        count: items.length,
        codes: items.map((i) => i.code),
        role: items[0]?.role,
        autoApprove: items[0]?.autoApprove,
        maxUses: items[0]?.maxUses
      }
    });
    replyJson(200, { ok: true, items, invite: items[0] });
    return true;
  }

  const adminInviteMatch = pathname.match(/^\/api\/admin\/invites\/([^/]+)$/);
  if (adminInviteMatch) {
    const inviteId = adminInviteMatch[1];
    if (method === 'PUT') {
      const before = db.getInvitationById(inviteId);
      if (!before) {
        replyJson(404, { error: `未找到邀请码 ID: ${inviteId}` });
        return true;
      }
      const body = await parseJsonBody();
      const invite = db.updateInvitationAdmin(inviteId, body);
      const actionName = body.status === 'revoked' && before.status !== 'revoked' ? 'invite.revoke' : 'invite.update';
      writeAudit({
        action: actionName,
        targetType: 'invitation',
        targetId: inviteId,
        detail: { code: invite.code, status: invite.status, maxUses: invite.maxUses, role: invite.role }
      });
      replyJson(200, { ok: true, invite });
      return true;
    }
    if (method === 'DELETE') {
      const result = db.deleteInvitationAdmin(inviteId);
      writeAudit({
        action: 'invite.delete',
        targetType: 'invitation',
        targetId: inviteId,
        detail: { code: result.code }
      });
      replyJson(200, { ok: true, deleted: true, id: inviteId });
      return true;
    }
  }

  if (method === 'GET' && pathname === '/api/admin/access-codes') {
    const result = db.listAccessCodesAdmin({
      status: url.searchParams.get('status') || undefined,
      search: url.searchParams.get('search') || undefined,
      limit: url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : 100,
      offset: url.searchParams.get('offset') ? Number(url.searchParams.get('offset')) : 0
    });
    replyJson(200, { ok: true, ...result });
    return true;
  }

  if (method === 'POST' && pathname === '/api/admin/access-codes') {
    const body = await parseJsonBody();
    const items = db.createAccessCodes({
      createdBy: authUser.id,
      count: body.count ?? 1,
      prefix: body.prefix || 'AK',
      maxUses: body.maxUses ?? 1,
      expiresInDays: body.expiresInDays,
      sessionHours: body.sessionHours,
      note: body.note || ''
    });
    writeAudit({
      action: 'access_code.create',
      targetType: 'access_code',
      targetId: items[0]?.id || null,
      detail: {
        count: items.length,
        codes: items.map((i) => i.code),
        maxUses: items[0]?.maxUses,
        sessionHours: items[0]?.sessionHours
      }
    });
    replyJson(200, { ok: true, items, accessCode: items[0] });
    return true;
  }

  const adminAccessCodeMatch = pathname.match(/^\/api\/admin\/access-codes\/([^/]+)$/);
  if (adminAccessCodeMatch) {
    const accessCodeId = adminAccessCodeMatch[1];
    if (method === 'PUT' || method === 'PATCH') {
      const before = db.getAccessCodeById(accessCodeId);
      if (!before) {
        replyJson(404, { error: `未找到访问码 ID: ${accessCodeId}` });
        return true;
      }
      const body = await parseJsonBody();
      const accessCode = db.updateAccessCodeAdmin(accessCodeId, body);
      const actionName = body.status === 'revoked' && before.status !== 'revoked' ? 'access_code.revoke' : 'access_code.update';
      writeAudit({
        action: actionName,
        targetType: 'access_code',
        targetId: accessCodeId,
        detail: {
          code: accessCode.code,
          status: accessCode.status,
          maxUses: accessCode.maxUses,
          usedCount: accessCode.usedCount,
          sessionHours: accessCode.sessionHours
        }
      });
      replyJson(200, { ok: true, accessCode });
      return true;
    }
    if (method === 'DELETE') {
      const result = db.deleteAccessCodeAdmin(accessCodeId);
      writeAudit({
        action: 'access_code.delete',
        targetType: 'access_code',
        targetId: accessCodeId,
        detail: { code: result.code }
      });
      replyJson(200, { ok: true, deleted: true, id: accessCodeId });
      return true;
    }
  }

  if (method === 'GET' && pathname === '/api/admin/readings') {
    const onlyVerifiedParam = url.searchParams.get('onlyVerified');
    const result = db.listReadingsAdmin({
      userIds: url.searchParams.get('userIds') || undefined,
      chartIds: url.searchParams.get('chartIds') || undefined,
      mode: url.searchParams.get('mode') || undefined,
      category: url.searchParams.get('category') || undefined,
      outcome: url.searchParams.get('outcome') || undefined,
      onlyVerified: onlyVerifiedParam === 'true' || onlyVerifiedParam === '1',
      search: url.searchParams.get('search') || undefined,
      limit: url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : 50,
      offset: url.searchParams.get('offset') ? Number(url.searchParams.get('offset')) : 0
    });
    replyJson(200, result);
    return true;
  }

  if (method === 'POST' && pathname === '/api/admin/readings/batch-delete') {
    const body = await parseJsonBody();
    const result = db.adminBatchDeleteReadings(body);
    writeAudit({
      action: 'admin.reading_batch_delete',
      targetType: 'reading',
      targetId: result.deletedChartIds.slice(0, 20).join(',') || null,
      detail: { deletedCount: result.deletedCount }
    });
    replyJson(200, { ok: true, ...result });
    return true;
  }

  if (method === 'POST' && pathname === '/api/admin/readings/export') {
    const body = await parseJsonBody();
    const result = db.exportReadingsAdmin({
      userIds: body.userIds,
      chartIds: body.chartIds
    });
    const dateStamp = new Date().toISOString().slice(0, 10);
    writeAudit({
      action: 'admin.readings_export',
      targetType: 'reading',
      targetId: 'batch-export',
      detail: { total: result.total }
    });
    replyJson(200, result, {
      'Content-Disposition': `attachment; filename="yijing-readings-export-${dateStamp}.json"`
    });
    return true;
  }

  const adminVerifyMatch = pathname.match(/^\/api\/admin\/readings\/([^/]+)\/verify$/);
  if (method === 'PUT' && adminVerifyMatch) {
    const chartId = adminVerifyMatch[1];
    const body = await parseJsonBody();
    const timingMatch = body.timingMatch === 'on_time' ? 'exact' : body.timingMatch;
    const verification = db.adminUpsertVerification(chartId, body.ownerId || null, {
      ...body,
      timingMatch
    });
    replyJson(200, { ok: true, verification });
    return true;
  }

  const adminReadingMatch = pathname.match(/^\/api\/admin\/readings\/([^/]+)$/);
  if (adminReadingMatch) {
    const chartId = adminReadingMatch[1];
    const targetOwnerId = url.searchParams.get('ownerId') || null;
    if (method === 'GET') {
      const detail = db.getReadingAdmin(chartId, targetOwnerId);
      if (!detail) {
        replyJson(404, { error: `未找到对应卦盘记录: ${chartId}` });
        return true;
      }
      replyJson(200, detail);
      return true;
    }
    if (method === 'DELETE') {
      const result = db.adminDeleteReading(chartId, targetOwnerId);
      if (!result.deleted) {
        replyJson(404, { error: `未找到对应卦盘记录: ${chartId}` });
        return true;
      }
      writeAudit({
        action: 'admin.reading_delete',
        targetType: 'reading',
        targetId: chartId,
        detail: { ownerId: targetOwnerId }
      });
      replyJson(200, { ok: true, ...result });
      return true;
    }
  }

  if (method === 'GET' && pathname === '/api/admin/strategy/optimizations') {
    const result = db.queryAdminOptimizationRuns({
      search: url.searchParams.get('search') || '',
      status: url.searchParams.get('status') || '',
      targetScope: url.searchParams.get('targetScope') || '',
      analyzerMode: url.searchParams.get('analyzerMode') || '',
      limit: url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : 50,
      offset: url.searchParams.get('offset') ? Number(url.searchParams.get('offset')) : 0
    });
    replyJson(200, {
      items: result.items,
      runs: result.items,
      total: result.total,
      statusCounts: result.statusCounts,
      globalStrategy: db.getGlobalDefaultStrategy()
    });
    return true;
  }

  if (method === 'POST' && pathname === '/api/admin/strategy/manual') {
    const body = await parseJsonBody();
    const result = runAdminManualStrategyDecision(db, {
      adminUserId: authUser.id,
      userIds: body.userIds,
      targetScope: body.targetScope || 'global_default',
      patch: body.patch,
      config: body.config,
      name: body.name || '',
      changeSummary: body.changeSummary || '',
      rationale: body.rationale || '',
      apply: Boolean(body.apply)
    });
    if (result.ok) {
      writeAudit({
        action: 'admin.strategy_manual',
        targetType: 'optimization_run',
        targetId: result.run ? String(result.run.id) : null,
        detail: {
          targetScope: body.targetScope || 'global_default',
          apply: Boolean(body.apply),
          diffCount: result.diff.length
        }
      });
      if (body.apply && result.appliedResult) {
        writeAudit({
          action: 'admin.strategy_apply',
          targetType: 'optimization_run',
          targetId: result.run ? String(result.run.id) : null,
          detail: {
            targetScope: result.appliedResult.targetScope,
            affectedUserCount: result.appliedResult.affectedUserCount,
            source: 'manual'
          }
        });
      }
    }
    replyJson(200, { ...result, globalStrategy: db.getGlobalDefaultStrategy() });
    return true;
  }

  if (method === 'POST' && pathname === '/api/admin/strategy/optimize') {
    const body = await parseJsonBody();
    const result = await runAdminTargetedOptimization(db, {
      adminUserId: authUser.id,
      userIds: body.userIds,
      chartIds: body.chartIds,
      targetScope: body.targetScope || 'global_default',
      apply: Boolean(body.apply),
      preferAi: body.preferAi !== false,
      focusNote: body.focusNote || '',
      aiConfigOverride: body.aiConfigId ?? body.aiConfig
    });
    writeAudit({
      action: 'admin.strategy_optimize',
      targetType: 'optimization_run',
      targetId: result.run ? String(result.run.id) : null,
      detail: {
        targetScope: body.targetScope || 'global_default',
        apply: Boolean(body.apply),
        sampleCount: result.run?.sampleCount || 0,
        ok: Boolean(result.ok)
      }
    });
    if (body.apply && result.ok && result.appliedResult) {
      writeAudit({
        action: 'admin.strategy_apply',
        targetType: 'optimization_run',
        targetId: result.run ? String(result.run.id) : null,
        detail: {
          targetScope: result.appliedResult.targetScope,
          affectedUserCount: result.appliedResult.affectedUserCount
        }
      });
    }
    replyJson(200, result);
    return true;
  }

  const adminOptApplyMatch = pathname.match(/^\/api\/admin\/strategy\/optimizations\/(\d+)\/apply$/);
  if (method === 'POST' && adminOptApplyMatch) {
    const body = await parseJsonBody();
    const runId = Number(adminOptApplyMatch[1]);
    const result = applyAdminOptimizationProposal(db, runId, {
      targetScope: body.targetScope,
      userIds: body.userIds
    });
    writeAudit({
      action: 'admin.strategy_apply',
      targetType: 'optimization_run',
      targetId: String(runId),
      detail: {
        targetScope: result.appliedResult?.targetScope || body.targetScope || null,
        affectedUserCount: result.appliedResult?.affectedUserCount ?? 0
      }
    });
    replyJson(200, { ok: true, ...result, globalStrategy: db.getGlobalDefaultStrategy() });
    return true;
  }

  const rollbackMatch = pathname.match(/^\/api\/admin\/strategy\/optimizations\/(\d+)\/rollback$/);
  if (method === 'POST' && rollbackMatch) {
    const runId = Number(rollbackMatch[1]);
    const result = db.runInTransaction(() => {
      const restored = db.rollbackAdminOptimization(runId);
      if (restored.changed) {
        writeAudit({
          action: 'admin.strategy_rollback',
          targetType: 'optimization_run',
          targetId: String(runId),
          detail: { targetScope: restored.run.targetScope, affectedUserCount: restored.run.metrics.appliedResult.affectedUserCount }
        });
      }
      return restored;
    });
    replyJson(200, { ok: true, ...result });
    return true;
  }

  const adminOptRejectMatch = pathname.match(/^\/api\/admin\/strategy\/optimizations\/(\d+)\/reject$/);
  if (method === 'POST' && adminOptRejectMatch) {
    const result = rejectAdminOptimizationProposal(db, Number(adminOptRejectMatch[1]));
    replyJson(200, { ok: true, ...result });
    return true;
  }

  if (method === 'GET' && pathname === '/api/admin/audit-logs') {
    const result = db.listAuditLogs({
      action: url.searchParams.get('action') || undefined,
      actor: url.searchParams.get('actor') || undefined,
      status: url.searchParams.get('status') || undefined,
      search: url.searchParams.get('search') || undefined,
      since: url.searchParams.get('since') || undefined,
      until: url.searchParams.get('until') || undefined,
      limit: url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : 80,
      offset: url.searchParams.get('offset') ? Number(url.searchParams.get('offset')) : 0
    });
    replyJson(200, result);
    return true;
  }

  if (method === 'GET' && pathname === '/api/admin/backup') {
    writeAudit({
      action: 'admin.backup_export',
      targetType: 'backup',
      targetId: 'full-site'
    });
    const backup = db.exportAdminBackup();
    const dateStamp = new Date().toISOString().slice(0, 10);
    replyJson(200, backup, {
      'Content-Disposition': `attachment; filename="yijing-admin-backup-${dateStamp}.json"`
    });
    return true;
  }

  replyJson(404, { error: 'Not Found', path: pathname });
  return true;
}
