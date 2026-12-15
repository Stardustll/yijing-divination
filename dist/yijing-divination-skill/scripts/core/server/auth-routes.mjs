/**
 * @fileoverview 账号认证、访问码通行证、多设备会话管理与个人资料路由处理器。
 */
import {
  buildAccessPassCookie,
  buildSessionCookie,
  DUMMY_PASSWORD_HASH,
  generateSessionToken,
  hashPassword,
  hashToken,
  validateAvatarUrl,
  validateEmail,
  validatePasswordStrength,
  validateUsername,
  verifyPassword
} from '../auth/auth.mjs';

/**
 * 处理 `/api/auth/*` 与 `/api/account/*` 相关接口请求。
 *
 * @param {object} ctx 请求路由上下文
 * @returns {Promise<boolean>} 命中本模块路由并已发送响应时返回 true，否则返回 false
 */
export async function handleAuthAccountRoutes(ctx) {
  const {
    req,
    url,
    method,
    pathname,
    db,
    ownerId,
    authToken,
    authUser,
    rawAccessPassToken,
    accessPass,
    hasSiteAccess,
    runtimeMode,
    trustProxy,
    clientIp,
    userAgent,
    requestId,
    supportsLocalHarnessInstall,
    rateLimitHeaders,
    replyJson,
    parseJsonBody,
    writeAudit,
    proxyRemoteSyncedRequest,
    authLimiter,
    checkAccountLoginLock,
    recordAccountLoginFailure,
    clearAccountLoginFailures,
    isSecureRequest,
    SESSION_MAX_AGE_SEC
  } = ctx;

  if (method === 'GET' && pathname === '/api/auth/policy') {
    const policy = db.getAuthPolicy();
    const rawInvite = url.searchParams.get('invite') || url.searchParams.get('inviteCode') || url.searchParams.get('code') || '';
    const inspected = rawInvite.trim() ? db.inspectInvitation(rawInvite) : null;
    const invitePreview = inspected
      ? {
        code: inspected.code,
        valid: inspected.valid,
        reason: inspected.reason,
        autoApprove: inspected.autoApprove,
        role: inspected.role,
        inviterName: inspected.inviterName,
        boundEmail: inspected.boundEmail,
        remainingUses: inspected.remainingUses,
        expiresAt: inspected.expiresAt
      }
      : null;
    replyJson(200, { ok: true, policy, invitePreview });
    return true;
  }

  if (method === 'POST' && pathname === '/api/auth/register') {
    const body = await parseJsonBody();
    const currentPolicy = db.getAuthPolicy();
    if (currentPolicy.registrationMode === 'closed') {
      replyJson(403, { error: '系统当前暂停开放注册，请联系管理员', code: 'REGISTRATION_CLOSED' });
      return true;
    }
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    const email = body.email && String(body.email).trim() ? String(body.email).trim() : null;
    const usernameError = validateUsername(username);
    if (usernameError) {
      replyJson(400, { error: usernameError });
      return true;
    }
    const passwordError = validatePasswordStrength(password);
    if (passwordError) {
      replyJson(400, { error: passwordError });
      return true;
    }
    const emailError = email ? validateEmail(email) : '';
    if (emailError) {
      replyJson(400, { error: emailError });
      return true;
    }
    const { user, policy } = db.registerUserWithPolicy({
      username,
      email,
      displayName: body.displayName || username,
      password,
      inviteCode: body.inviteCode || '',
      registerNote: body.registerNote || '',
      auditMeta: { ip: clientIp, requestId }
    });
    if (user.status === 'pending') {
      writeAudit({
        action: 'auth.register_pending',
        actorId: user.id,
        actorUsername: user.username,
        targetType: 'user',
        targetId: user.id,
        detail: {
          registrationMode: policy.registrationMode,
          inviteCode: user.inviteCode,
          registerNote: user.registerNote
        }
      });
      replyJson(200, {
        ok: true,
        pendingApproval: true,
        status: 'pending',
        user,
        message: '注册申请已提交，请等待管理员审核通过后登录'
      });
      return true;
    }
    const claimed = supportsLocalHarnessInstall && body.claimLocalData === true ? db.claimLocalDataToUser(user.id) : null;
    const { token, tokenHash } = generateSessionToken();
    const deviceLabel = body.deviceLabel || 'web';
    const session = db.createSession(user.id, { tokenHash, deviceLabel, ip: clientIp, userAgent });
    writeAudit({
      action: 'auth.register',
      actorId: user.id,
      actorUsername: user.username,
      targetType: 'user',
      targetId: user.id,
      detail: {
        sessionId: session.id,
        deviceLabel: session.deviceLabel,
        claimedLocalData: claimed !== null,
        inviteCode: user.inviteCode
      }
    });
    const secureCookie = isSecureRequest(req, trustProxy);
    if (rawAccessPassToken) db.revokeAccessCodeSession(rawAccessPassToken);
    const cookieHeaders = [buildSessionCookie(token, SESSION_MAX_AGE_SEC, { secure: secureCookie })];
    if (rawAccessPassToken) cookieHeaders.push(buildAccessPassCookie('', 0, { secure: secureCookie }));
    replyJson(
      200,
      { ok: true, pendingApproval: false, status: 'active', user, token, sessionId: session.id, claimed },
      { 'Set-Cookie': cookieHeaders.length > 1 ? cookieHeaders : cookieHeaders[0] }
    );
    return true;
  }

  if (method === 'POST' && pathname === '/api/auth/login') {
    const body = await parseJsonBody();
    const account = String(body.account || body.username || body.email || '').trim();
    const password = String(body.password || '');
    const found = db.findUserByAccount(account);
    const lockKeys = found ? [found.id, found.username, found.email, account] : [account];
    const lockStatus = checkAccountLoginLock(lockKeys, clientIp);
    if (lockStatus.locked) {
      writeAudit({
        action: 'auth.login_locked',
        actorId: found?.id || null,
        actorUsername: found?.username || account || null,
        targetType: 'user',
        targetId: found?.id || null,
        status: 'failed',
        detail: { reason: 'account_locked', retryAfterSec: lockStatus.retryAfterSec }
      });
      replyJson(429, {
        error: `登录失败次数过多，该账号已临时锁定，请在 ${lockStatus.retryAfterSec} 秒后重试或联系管理员重置密码`,
        code: 'ACCOUNT_LOCKED',
        retryAfterSec: lockStatus.retryAfterSec
      }, { 'Retry-After': String(lockStatus.retryAfterSec) });
      return true;
    }
    // 不管账号是否存在都执行一次 scrypt 校验，消除用户名探测时序侧信道
    const passwordMatched = verifyPassword(password, found ? found.passwordHash : DUMMY_PASSWORD_HASH);
    if (!found || !passwordMatched) {
      recordAccountLoginFailure(lockKeys, clientIp);
      writeAudit({
        action: 'auth.login_failed',
        actorId: found?.id || null,
        actorUsername: account || null,
        targetType: 'user',
        targetId: found?.id || null,
        status: 'failed',
        detail: { reason: 'invalid_credentials' }
      });
      replyJson(401, { error: '账号或密码错误' });
      return true;
    }
    clearAccountLoginFailures(lockKeys, clientIp);
    if (found.status !== 'active') {
      const reasonMap = {
        pending: {
          reason: 'account_pending',
          code: 'ACCOUNT_PENDING',
          error: '您的账号正在等待管理员审核，审核通过后即可登录'
        },
        rejected: {
          reason: 'account_rejected',
          code: 'ACCOUNT_REJECTED',
          error: found.reviewNote
            ? `您的注册申请未通过审核：${found.reviewNote}`
            : '您的注册申请未通过审核，请联系管理员'
        }
      };
      const blocked = reasonMap[found.status] || {
        reason: 'account_disabled',
        code: 'ACCOUNT_DISABLED',
        error: '该账号已被管理员禁用，请联系系统管理员处理'
      };
      writeAudit({
        action: 'auth.login_failed',
        actorId: found.id,
        actorUsername: found.username,
        targetType: 'user',
        targetId: found.id,
        status: 'failed',
        detail: { reason: blocked.reason }
      });
      const payload = { error: blocked.error, code: blocked.code };
      if (found.status === 'rejected') payload.reviewNote = found.reviewNote || '';
      replyJson(403, payload);
      return true;
    }
    db.recordUserLogin(found.id);
    const claimed = supportsLocalHarnessInstall && body.claimLocalData === true ? db.claimLocalDataToUser(found.id) : null;
    const { token, tokenHash } = generateSessionToken();
    const deviceLabel = body.deviceLabel || 'web';
    const session = db.createSession(found.id, { tokenHash, deviceLabel, ip: clientIp, userAgent });
    const user = db.getUserById(found.id);
    writeAudit({
      action: 'auth.login',
      actorId: user.id,
      actorUsername: user.username,
      targetType: 'session',
      targetId: session.id,
      detail: { deviceLabel, claimedLocalData: claimed !== null }
    });
    const secureCookie = isSecureRequest(req, trustProxy);
    if (rawAccessPassToken) db.revokeAccessCodeSession(rawAccessPassToken);
    const cookieHeaders = [buildSessionCookie(token, SESSION_MAX_AGE_SEC, { secure: secureCookie })];
    if (rawAccessPassToken) cookieHeaders.push(buildAccessPassCookie('', 0, { secure: secureCookie }));
    replyJson(
      200,
      { ok: true, user, token, sessionId: session.id, claimed },
      { 'Set-Cookie': cookieHeaders.length > 1 ? cookieHeaders : cookieHeaders[0] }
    );
    return true;
  }

  if (method === 'POST' && pathname === '/api/auth/access-code/redeem') {
    const body = await parseJsonBody();
    const code = String(body.code || body.accessCode || '').trim();
    const redeemed = db.redeemAccessCode({ code, ip: clientIp, userAgent });
    if (rawAccessPassToken) db.revokeAccessCodeSession(rawAccessPassToken);
    writeAudit({
      action: 'auth.access_code_redeem',
      actorId: redeemed.accessPass.id,
      actorUsername: redeemed.accessPass.code,
      targetType: 'access_code',
      targetId: redeemed.accessPass.accessCodeId,
      detail: {
        code: redeemed.accessPass.code,
        usedCount: redeemed.accessPass.usedCount,
        maxUses: redeemed.accessPass.maxUses,
        remainingUses: redeemed.accessPass.remainingUses,
        expiresAt: redeemed.accessPass.expiresAt
      }
    });
    replyJson(
      200,
      { ok: true, accessPass: redeemed.accessPass, passToken: redeemed.passToken },
      { 'Set-Cookie': buildAccessPassCookie(redeemed.passToken, redeemed.maxAgeSec, { secure: isSecureRequest(req, trustProxy) }) }
    );
    return true;
  }

  if (method === 'POST' && pathname === '/api/auth/access-code/logout') {
    if (rawAccessPassToken) {
      const del = db.revokeAccessCodeSession(rawAccessPassToken);
      if (accessPass || del.deleted) {
        writeAudit({
          action: 'auth.access_code_logout',
          actorId: accessPass?.id || null,
          actorUsername: accessPass?.code || null,
          targetType: 'access_code',
          targetId: accessPass?.accessCodeId || null
        });
      }
    }
    replyJson(200, { ok: true }, { 'Set-Cookie': buildAccessPassCookie('', 0, { secure: isSecureRequest(req, trustProxy) }) });
    return true;
  }

  if (method === 'POST' && pathname === '/api/auth/logout') {
    if (authToken) {
      const del = db.deleteSession(authToken);
      if (authUser || del.deleted) {
        writeAudit({
          action: 'auth.logout',
          targetType: 'user',
          targetId: authUser?.id || null
        });
      }
    }
    replyJson(200, { ok: true }, { 'Set-Cookie': buildSessionCookie('', 0, { secure: isSecureRequest(req, trustProxy) }) });
    return true;
  }

  if (method === 'GET' && pathname === '/api/auth/me') {
    if (await proxyRemoteSyncedRequest({
      onSuccess: (remoteData, curSync) => {
        if (remoteData.authenticated && remoteData.user) {
          db.setSyncState({ user: remoteData.user });
        }
        return {
          authenticated: Boolean(remoteData.authenticated),
          user: remoteData.user || (remoteData.authenticated ? curSync.user : null),
          stats: remoteData.stats || null,
          policy: remoteData.policy || db.getAuthPolicy(),
          runtimeMode,
          sync: db.getSyncState()
        };
      }
    })) return true;
    const policy = db.getAuthPolicy();
    const stats = authUser ? db.getUserAccountStats(authUser.id, authUser.role) : null;
    replyJson(200, {
      authenticated: Boolean(authUser),
      user: authUser,
      accessPass,
      accessRequired: !hasSiteAccess,
      stats,
      policy,
      runtimeMode,
      sync: db.getSyncState()
    });
    return true;
  }

  if (method === 'GET' && pathname === '/api/auth/sessions') {
    if (!authUser) {
      if (await proxyRemoteSyncedRequest()) return true;
      replyJson(401, { error: '请先登录账号' });
      return true;
    }
    const items = db.listUserSessions(authUser.id, hashToken(authToken));
    replyJson(200, { items });
    return true;
  }

  if (method === 'POST' && pathname === '/api/auth/sessions/revoke-others') {
    if (!authUser) {
      if (await proxyRemoteSyncedRequest({ bodyObj: {} })) return true;
      replyJson(401, { error: '请先登录账号' });
      return true;
    }
    const revokedCount = db.revokeOtherUserSessions(authUser.id, hashToken(authToken));
    writeAudit({
      action: 'auth.sessions_revoke_others',
      targetType: 'user',
      targetId: authUser.id,
      detail: { revokedCount }
    });
    replyJson(200, { ok: true, revokedCount });
    return true;
  }

  const sessionDeleteMatch = pathname.match(/^\/api\/auth\/sessions\/([^/]+)$/);
  if (method === 'DELETE' && sessionDeleteMatch) {
    if (!authUser) {
      if (await proxyRemoteSyncedRequest()) return true;
      replyJson(401, { error: '请先登录账号' });
      return true;
    }
    const sessionId = sessionDeleteMatch[1];
    const result = db.revokeUserSession(authUser.id, sessionId, hashToken(authToken));
    writeAudit({
      action: 'auth.session_revoke',
      targetType: 'session',
      targetId: sessionId,
      detail: { revoked: result.revoked, revokedCurrent: result.revokedCurrent }
    });
    const extra = result.revokedCurrent
      ? { 'Set-Cookie': buildSessionCookie('', 0, { secure: isSecureRequest(req, trustProxy) }) }
      : {};
    replyJson(200, { ok: true, revoked: result.revoked, revokedCurrent: result.revokedCurrent, sessionId }, extra);
    return true;
  }

  if (method === 'GET' && pathname === '/api/account/security-logs') {
    if (!authUser) {
      if (await proxyRemoteSyncedRequest()) return true;
      replyJson(401, { error: '请先登录账号' });
      return true;
    }
    const limit = url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : 30;
    replyJson(200, { ok: true, items: db.listAccountSecurityLogs(authUser.id, { limit }) });
    return true;
  }

  if (method === 'GET' && pathname === '/api/account/invites') {
    if (!authUser) {
      if (await proxyRemoteSyncedRequest()) return true;
      replyJson(401, { error: '请先登录账号' });
      return true;
    }
    replyJson(200, { ok: true, ...db.getAccountInvitesOverview(authUser.id, authUser.role) });
    return true;
  }

  if (method === 'POST' && pathname === '/api/account/invites') {
    const body = await parseJsonBody();
    if (!authUser) {
      if (await proxyRemoteSyncedRequest({ bodyObj: body })) return true;
      replyJson(401, { error: '请先登录账号' });
      return true;
    }
    const { invite, remainingQuota, unlimited } = db.createAccountInvite(authUser.id, authUser.role, body);
    writeAudit({
      action: 'invite.create',
      targetType: 'invitation',
      targetId: invite.id,
      detail: {
        code: invite.code,
        maxUses: invite.maxUses,
        autoApprove: invite.autoApprove,
        role: invite.role,
        scope: 'personal'
      }
    });
    replyJson(200, { ok: true, invite, remainingQuota, unlimited });
    return true;
  }

  const accountInviteDeleteMatch = pathname.match(/^\/api\/account\/invites\/([^/]+)$/);
  if (method === 'DELETE' && accountInviteDeleteMatch) {
    if (!authUser) {
      if (await proxyRemoteSyncedRequest()) return true;
      replyJson(401, { error: '请先登录账号' });
      return true;
    }
    const inviteId = accountInviteDeleteMatch[1];
    const { invite, deletedUnused } = db.revokeAccountInvite(authUser.id, inviteId);
    writeAudit({
      action: 'invite.revoke',
      targetType: 'invitation',
      targetId: inviteId,
      detail: { code: invite.code, deletedUnused, scope: 'personal' }
    });
    replyJson(200, { ok: true, invite });
    return true;
  }

  if (method === 'GET' && pathname === '/api/account/export') {
    if (!authUser) {
      replyJson(401, { error: '请先登录账号' });
      return true;
    }
    const includeKeys = url.searchParams.get('includeKeys') === '1';
    if (includeKeys) {
      // 明文 Key 只允许显式 Bearer 令牌读取，避免同机跨端口页面借 Cookie 跨源读取
      const bearerMatch = String(req.headers.authorization || '').match(/^Bearer\s+(\S+)$/i);
      const bearer = bearerMatch ? bearerMatch[1] : '';
      const bearerUser = bearer ? db.getSessionUser(bearer) : null;
      if (!bearerUser || bearerUser.id !== authUser.id) {
        replyJson(403, { error: '导出明文 API Key 必须使用 Bearer 令牌认证' });
        return true;
      }
    }
    const bundle = db.exportAccountBundle(authUser.id, { includeKeys });
    const safeName = String(authUser.username || authUser.id).replace(/[^a-zA-Z0-9._-]/g, '_');
    const dateStamp = new Date().toISOString().slice(0, 10);
    writeAudit({
      action: 'account.export',
      targetType: 'user',
      targetId: authUser.id,
      detail: { readings: bundle.readings.length, strategies: bundle.strategies.length, includeKeys }
    });
    replyJson(200, bundle, {
      'Content-Disposition': `attachment; filename="yijing-account-${safeName}-${dateStamp}.json"`,
      'Cache-Control': 'no-store'
    });
    return true;
  }

  if (method === 'POST' && pathname === '/api/account/import') {
    if (!authUser) {
      replyJson(401, { error: '请先登录账号' });
      return true;
    }
    const body = await parseJsonBody();
    const imported = db.importAccountBundle(authUser.id, body);
    writeAudit({
      action: 'account.import',
      targetType: 'user',
      targetId: authUser.id,
      detail: imported
    });
    replyJson(200, { ok: true, imported });
    return true;
  }

  // 桌面端本地库免登录备份：云端模式必须走带鉴权的 /api/account/export|import
  if (method === 'GET' && pathname === '/api/account/local-export' && runtimeMode !== 'cloud-server') {
    const includeKeys = url.searchParams.get('includeKeys') === '1';
    replyJson(200, db.exportAccountBundle(ownerId, { includeKeys }), { 'Cache-Control': 'no-store' });
    return true;
  }

  if (method === 'POST' && pathname === '/api/account/local-import' && runtimeMode !== 'cloud-server') {
    const body = await parseJsonBody();
    replyJson(200, { ok: true, imported: db.importAccountBundle(ownerId, body) }, { 'Cache-Control': 'no-store' });
    return true;
  }

  if (method === 'POST' && pathname === '/api/account/clear-data') {
    const body = await parseJsonBody();
    if (!authUser) {
      if (await proxyRemoteSyncedRequest({ bodyObj: body })) return true;
      replyJson(401, { error: '请先登录账号' });
      return true;
    }
    const fullUser = db.getUserById(authUser.id, { includePasswordHash: true });
    if (!verifyPassword(String(body.password || ''), fullUser.passwordHash)) {
      replyJson(400, { error: '当前密码不正确，无法清理数据' });
      return true;
    }
    const includeStrategies = body.includeStrategies === true;
    const cleared = db.clearUserData(authUser.id, { includeStrategies });
    writeAudit({
      action: 'account.clear_data',
      targetType: 'user',
      targetId: authUser.id,
      detail: { includeStrategies, cleared }
    });
    replyJson(200, { ok: true, cleared });
    return true;
  }

  if (method === 'DELETE' && pathname === '/api/account') {
    const body = await parseJsonBody();
    if (!authUser) {
      if (await proxyRemoteSyncedRequest({
        bodyObj: body,
        onSuccess: (remoteData) => {
          db.clearSyncState();
          return remoteData;
        }
      })) return true;
      replyJson(401, { error: '请先登录账号' });
      return true;
    }
    const fullUser = db.getUserById(authUser.id, { includePasswordHash: true });
    if (!verifyPassword(String(body.password || ''), fullUser.passwordHash)) {
      replyJson(400, { error: '当前密码不正确，无法注销账号' });
      return true;
    }
    const result = db.selfDeleteUser(authUser.id);
    clearAccountLoginFailures(fullUser);
    writeAudit({
      action: 'account.self_delete',
      actorId: authUser.id,
      actorUsername: authUser.username,
      targetType: 'user',
      targetId: authUser.id,
      detail: { username: result.username }
    });
    replyJson(200, { ok: true, deleted: true, username: result.username }, { 'Set-Cookie': buildSessionCookie('', 0, { secure: isSecureRequest(req, trustProxy) }) });
    return true;
  }

  if (method === 'PUT' && pathname === '/api/auth/profile') {
    const body = await parseJsonBody();
    if (!authUser) {
      if (await proxyRemoteSyncedRequest({
        bodyObj: body,
        onSuccess: (remoteData) => {
          if (remoteData.user) db.setSyncState({ user: remoteData.user });
          return remoteData;
        }
      })) return true;
      replyJson(401, { error: '请先登录账号' });
      return true;
    }
    let passwordHash;
    if (body.newPassword !== undefined && String(body.newPassword).length > 0) {
      if (authLimiter) {
        const pwdCheck = authLimiter.check(`auth:${clientIp}`);
        rateLimitHeaders['X-RateLimit-Remaining'] = String(pwdCheck.remaining);
        rateLimitHeaders['X-RateLimit-Reset'] = String(Math.ceil(pwdCheck.resetAt / 1000));
        if (!pwdCheck.allowed) {
          replyJson(429, {
            error: `修改密码操作过于频繁，请在 ${pwdCheck.retryAfterSec} 秒后重试`,
            retryAfterSec: pwdCheck.retryAfterSec
          }, {
            'Retry-After': String(pwdCheck.retryAfterSec)
          });
          return true;
        }
      }
      const newPwd = String(body.newPassword);
      const passwordError = validatePasswordStrength(newPwd);
      if (passwordError) {
        replyJson(400, { error: passwordError });
        return true;
      }
      const fullUser = db.getUserById(authUser.id, { includePasswordHash: true });
      if (!verifyPassword(String(body.currentPassword || ''), fullUser.passwordHash)) {
        replyJson(400, { error: '当前密码不正确' });
        return true;
      }
      passwordHash = hashPassword(newPwd);
    }
    const emailError = body.email !== undefined && String(body.email || '').trim()
      ? validateEmail(String(body.email).trim())
      : '';
    if (emailError) {
      replyJson(400, { error: emailError });
      return true;
    }
    const avatarError = body.avatarUrl !== undefined
      ? validateAvatarUrl(body.avatarUrl)
      : '';
    if (avatarError) {
      replyJson(400, { error: avatarError });
      return true;
    }
    const updated = db.updateUserProfile(authUser.id, {
      displayName: body.displayName,
      email: body.email,
      bio: body.bio,
      avatarUrl: body.avatarUrl,
      passwordHash
    });
    let revokedOtherCount = 0;
    if (body.revokeOtherSessions === true) {
      revokedOtherCount = db.revokeOtherUserSessions(authUser.id, hashToken(authToken));
      writeAudit({
        action: 'auth.sessions_revoke_others',
        targetType: 'user',
        targetId: authUser.id,
        detail: { revokedCount: revokedOtherCount, source: 'profile_update' }
      });
    }
    const changedFields = [];
    if (body.displayName !== undefined && updated.displayName !== authUser.displayName) changedFields.push('displayName');
    if (body.email !== undefined && updated.email !== authUser.email) changedFields.push('email');
    if (body.bio !== undefined && updated.bio !== authUser.bio) changedFields.push('bio');
    if (body.avatarUrl !== undefined && updated.avatarUrl !== authUser.avatarUrl) changedFields.push('avatarUrl');
    if (changedFields.length > 0) {
      writeAudit({
        action: 'auth.profile_update',
        targetType: 'user',
        targetId: authUser.id,
        detail: { fields: changedFields }
      });
    }
    if (passwordHash) {
      writeAudit({
        action: 'auth.password_change',
        targetType: 'user',
        targetId: authUser.id,
        detail: { revokedOtherCount }
      });
    }
    replyJson(200, { ok: true, user: updated, revokedOtherCount });
    return true;
  }

  return false;
}
