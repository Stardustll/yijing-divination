/**
 * `/api/v1/auth/*` routes: 5-mode registration, scrypt login w/ lockout, sessions, profile & 160x160 avatar,
 * invitations, site access-code verification w/ isolated guest sandbox, clear-data, and account self-delete.
 */
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  AccessCodeVerifyRequestSchema,
  ClearUserDataRequestSchema,
  EmailSchema,
  LoginRequestSchema,
  RegisterRequestSchema,
  SelfDeleteAccountRequestSchema,
  UpdateProfileRequestSchema
} from '@yijing/contracts';
import {
  buildAccessPassCookie,
  buildSessionCookie,
  DUMMY_PASSWORD_HASH,
  generateSessionToken,
  hashPassword,
  hashToken,
  verifyPassword
} from '../security/auth-crypto.js';
import { HttpStatusError } from '../security/ssrf.js';
import { writeRequestAudit, type AppEnv, type AppRuntimeDeps } from '../middleware/context.js';

const SESSION_MAX_AGE_SEC = 30 * 86400;

/**
 * Mount `/api/v1/auth/*` OpenAPI routes.
 *
 * @param deps Shared server runtime dependencies.
 * @returns Configured `OpenAPIHono` router.
 */
export function createAuthRoutes(deps: AppRuntimeDeps): OpenAPIHono<AppEnv> {
  const app = new OpenAPIHono<AppEnv>();

  app.openapi(
    createRoute({
      method: 'get',
      path: '/policy',
      tags: ['Auth'],
      summary: 'Read registration policy and optionally preview an invite code',
      request: {
        query: z.object({ invite: z.string().trim().max(64).optional() })
      },
      responses: {
        200: { description: 'Auth policy', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    (c) => {
      const { invite } = c.req.valid('query');
      const policy = deps.db.auth.getAuthPolicy();
      const invitePreview = invite ? deps.db.auth.inspectInvitation(invite) : null;
      return c.json({ ok: true, policy, invitePreview });
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/register',
      tags: ['Auth'],
      summary: 'Register a new user account under all 5 registration modes',
      request: {
        body: { content: { 'application/json': { schema: RegisterRequestSchema } } }
      },
      responses: {
        200: { description: 'Registration result', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
   async (c) => {
      const body = c.req.valid('json');
      const passwordHash = await hashPassword(body.password);
      const { user, policy } = deps.db.auth.registerUserWithPolicy({
        username: body.username,
        email: body.email ?? null,
        displayName: body.displayName || body.username,
        passwordHash,
        inviteCode: body.inviteCode || '',
        registerNote: body.registerNote || ''
      });

      if (user.status === 'pending') {
        writeRequestAudit(c, deps.db, {
          action: 'auth.register_pending',
          actorId: user.id,
          actorUsername: user.username,
          targetType: 'user',
          targetId: user.id,
          detail: { registrationMode: policy.registrationMode, inviteCode: user.inviteCode }
        });
        return c.json({
          ok: true,
          pendingApproval: true,
          status: 'pending',
          user,
          message: '注册申请已提交，请等待管理员审核通过后登录'
        });
      }

      const { token, tokenHash } = generateSessionToken();
      const session = deps.db.auth.createSession(user.id, {
        tokenHash,
        deviceLabel: body.deviceLabel || 'web',
        ip: c.get('clientIp'),
        userAgent: c.get('userAgent')
      });
      writeRequestAudit(c, deps.db, {
        action: 'auth.register',
        actorId: user.id,
        actorUsername: user.username,
        targetType: 'user',
        targetId: user.id,
        detail: { sessionId: session.id, inviteCode: user.inviteCode }
      });

      const secure = c.get('isSecure');
      const rawPass = c.get('rawAccessPassToken');
      if (rawPass) deps.db.auth.revokeAccessCodeSession(rawPass);
      c.header('Set-Cookie', buildSessionCookie(token, SESSION_MAX_AGE_SEC, { secure }), { append: true });
      if (rawPass) c.header('Set-Cookie', buildAccessPassCookie('', 0, { secure }), { append: true });

      return c.json({ ok: true, pendingApproval: false, status: 'active', user, token, sessionId: session.id });
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/login',
      tags: ['Auth'],
      summary: 'Authenticate via username or email with scrypt verification and dual Cookie/Bearer token',
      request: {
        body: { content: { 'application/json': { schema: LoginRequestSchema } } }
      },
      responses: {
        200: { description: 'Authenticated session', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } },
        403: { description: 'Account pending, rejected, or disabled', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } },
        429: { description: 'Account temporarily locked', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
   async (c) => {
      const body = c.req.valid('json');
      const clientIp = c.get('clientIp');
      const found = deps.db.auth.findUserByAccount(body.account);
      const lockKeys = found ? [found.id, found.username, found.email, body.account] : [body.account];
      const lock = deps.loginLock.check(lockKeys, clientIp);
      if (lock.locked) {
        writeRequestAudit(c, deps.db, {
          action: 'auth.login_locked',
          actorId: found?.id ?? null,
          actorUsername: found?.username ?? body.account,
          targetType: 'user',
          targetId: found?.id ?? null,
          status: 'failed',
          detail: { reason: 'account_locked', retryAfterSec: lock.retryAfterSec }
        });
        c.header('Retry-After', String(lock.retryAfterSec));
        return c.json(
          {
            error: `登录失败次数过多，该账号已临时锁定，请在 ${lock.retryAfterSec} 秒后重试`,
            code: 'ACCOUNT_LOCKED',
            retryAfterSec: lock.retryAfterSec,
            requestId: c.get('requestId')
          },
          429
        );
      }

      // Always execute scrypt verification to prevent username-enumeration timing oracle.
      const matched = await verifyPassword(body.password, found ? found.passwordHash : DUMMY_PASSWORD_HASH);
      if (!found || !matched) {
        deps.loginLock.recordFailure(lockKeys, clientIp);
        writeRequestAudit(c, deps.db, {
          action: 'auth.login_failed',
          actorId: found?.id ?? null,
          actorUsername: body.account,
          targetType: 'user',
          targetId: found?.id ?? null,
          status: 'failed',
          detail: { reason: 'invalid_credentials' }
        });
        throw new HttpStatusError(401, '账号或密码错误', 'INVALID_CREDENTIALS');
      }

      deps.loginLock.clear(lockKeys, clientIp);
      if (found.status !== 'active') {
        const msgMap = {
          pending: { code: 'ACCOUNT_PENDING', msg: '您的账号正在等待管理员审核，审核通过后即可登录' },
          rejected: { code: 'ACCOUNT_REJECTED', msg: found.reviewNote ? `您的注册申请未通过审核：${found.reviewNote}` : '您的注册申请未通过审核' },
          disabled: { code: 'ACCOUNT_DISABLED', msg: '该账号已被管理员禁用，请联系系统管理员处理' }
        };
        const blocked = msgMap[found.status];
        writeRequestAudit(c, deps.db, {
          action: 'auth.login_failed',
          actorId: found.id,
          actorUsername: found.username,
          targetType: 'user',
          targetId: found.id,
          status: 'failed',
          detail: { reason: blocked.code }
        });
        return c.json({ error: blocked.msg, code: blocked.code, requestId: c.get('requestId') }, 403);
      }

      deps.db.auth.recordUserLogin(found.id);
      const { token, tokenHash } = generateSessionToken();
      const session = deps.db.auth.createSession(found.id, {
        tokenHash,
        deviceLabel: body.deviceLabel || 'web',
        ip: clientIp,
        userAgent: c.get('userAgent')
      });
      const user = deps.db.auth.getUserById(found.id)!;
      writeRequestAudit(c, deps.db, {
        action: 'auth.login',
        actorId: user.id,
        actorUsername: user.username,
        targetType: 'session',
        targetId: session.id,
        detail: { deviceLabel: session.deviceLabel }
      });

      const secure = c.get('isSecure');
      const rawPass = c.get('rawAccessPassToken');
      if (rawPass) deps.db.auth.revokeAccessCodeSession(rawPass);
      c.header('Set-Cookie', buildSessionCookie(token, SESSION_MAX_AGE_SEC, { secure }), { append: true });
      if (rawPass) c.header('Set-Cookie', buildAccessPassCookie('', 0, { secure }), { append: true });

      return c.json({ ok: true, user, token, sessionId: session.id });
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/logout',
      tags: ['Auth'],
      summary: 'Revoke current session and clear session cookie',
      responses: {
        200: { description: 'Logged out', content: { 'application/json': { schema: z.object({ ok: z.literal(true) }) } } }
      }
    }),
    (c) => {
      const token = c.get('authToken');
      const user = c.get('authUser');
      if (token) {
        deps.db.auth.deleteSession(token);
        if (user) {
          writeRequestAudit(c, deps.db, { action: 'auth.logout', targetType: 'user', targetId: user.id });
        }
      }
      c.header('Set-Cookie', buildSessionCookie('', 0, { secure: c.get('isSecure') }));
      return c.json({ ok: true as const });
    }
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/me',
      tags: ['Auth'],
      summary: 'Get current user, guest pass, stats, and access gate status',
      responses: {
        200: { description: 'Identity snapshot', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    (c) => {
      const user = c.get('authUser');
      const policy = deps.db.auth.getAuthPolicy();
      const stats = user ? deps.db.auth.getUserAccountStats(user.id, user.role) : null;
      return c.json({
        ok: true,
        authenticated: Boolean(user),
        user,
        accessPass: c.get('accessPass'),
        accessRequired: !c.get('hasSiteAccess'),
        ownerId: c.get('ownerId'),
        stats,
        policy,
        runtimeMode: deps.runtimeMode
      });
    }
  );

  app.openapi(
    createRoute({
      method: 'put',
      path: '/profile',
      tags: ['Auth'],
      summary: 'Update user profile, 160x160 avatar/preset, or password',
      request: {
        body: { content: { 'application/json': { schema: UpdateProfileRequestSchema } } }
      },
      responses: {
        200: { description: 'Updated profile', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
   async (c) => {
      const authUser = c.get('authUser');
      if (!authUser) throw new HttpStatusError(401, '请先登录账号', 'UNAUTHORIZED');
      const body = c.req.valid('json');
      let passwordHash: string | undefined;
      if (body.newPassword) {
        if (body.newPassword === body.currentPassword) {
          throw new HttpStatusError(400, '新密码不能与当前密码相同', 'PASSWORD_UNCHANGED');
        }
        const full = deps.db.auth.getUserById(authUser.id, true);
        if (!full || !(await verifyPassword(body.currentPassword || '', full.passwordHash))) {
          throw new HttpStatusError(400, '当前密码不正确', 'INVALID_PASSWORD');
        }
        passwordHash = await hashPassword(body.newPassword);
      }
      const updated = deps.db.auth.updateUserProfile(authUser.id, {
        displayName: body.displayName,
        email: body.email,
        bio: body.bio,
        avatarUrl: body.avatarUrl,
        passwordHash
      });
      let revokedOtherCount = 0;
      const authToken = c.get('authToken');
      if (body.revokeOtherSessions && authToken) {
        revokedOtherCount = deps.db.auth.revokeOtherUserSessions(authUser.id, hashToken(authToken));
      }
      writeRequestAudit(c, deps.db, {
        action: passwordHash ? 'auth.password_change' : 'auth.profile_update',
        targetType: 'user',
        targetId: authUser.id,
        detail: { revokedOtherCount }
      });
      return c.json({ ok: true, user: updated, revokedOtherCount });
    }
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/sessions',
      tags: ['Auth'],
      summary: 'List active sessions for the current user',
      responses: {
        200: { description: 'Active sessions', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    (c) => {
      const authUser = c.get('authUser');
      if (!authUser) throw new HttpStatusError(401, '请先登录账号', 'UNAUTHORIZED');
      const token = c.get('authToken');
      const items = deps.db.auth.listUserSessions(authUser.id, token ? hashToken(token) : null);
      return c.json({ ok: true, items });
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/sessions/revoke-others',
      tags: ['Auth'],
      summary: 'Revoke all sessions except the current one',
      responses: {
        200: { description: 'Revocation count', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    (c) => {
      const authUser = c.get('authUser');
      const token = c.get('authToken');
      if (!authUser || !token) throw new HttpStatusError(401, '请先登录账号', 'UNAUTHORIZED');
      const revokedCount = deps.db.auth.revokeOtherUserSessions(authUser.id, hashToken(token));
      writeRequestAudit(c, deps.db, {
        action: 'auth.sessions_revoke_others',
        targetType: 'user',
        targetId: authUser.id,
        detail: { revokedCount }
      });
      return c.json({ ok: true, revokedCount });
    }
  );

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/sessions/{sessionId}',
      tags: ['Auth'],
      summary: 'Revoke one specific user session',
      request: { params: z.object({ sessionId: z.string().min(1) }) },
      responses: {
        200: { description: 'Session revoked', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    (c) => {
      const authUser = c.get('authUser');
      if (!authUser) throw new HttpStatusError(401, '请先登录账号', 'UNAUTHORIZED');
      const { sessionId } = c.req.valid('param');
      const token = c.get('authToken');
      const result = deps.db.auth.revokeUserSession(authUser.id, sessionId, token ? hashToken(token) : null);
      writeRequestAudit(c, deps.db, {
        action: 'auth.session_revoke',
        targetType: 'session',
        targetId: sessionId,
        detail: result
      });
      if (result.revokedCurrent) {
        c.header('Set-Cookie', buildSessionCookie('', 0, { secure: c.get('isSecure') }));
      }
      return c.json({ ok: true, ...result, sessionId });
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/access-code/verify',
      tags: ['Auth'],
      summary: 'Redeem a site access code into an isolated guest sandbox (`guest_<sessionId>`)',
      request: {
        body: { content: { 'application/json': { schema: AccessCodeVerifyRequestSchema } } }
      },
      responses: {
        200: { description: 'Guest pass issued', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    (c) => {
      const body = c.req.valid('json');
      const redeemed = deps.db.auth.redeemAccessCode({
        code: body.code,
        ip: c.get('clientIp'),
        userAgent: c.get('userAgent')
      });
      const prevPass = c.get('rawAccessPassToken');
      if (prevPass) deps.db.auth.revokeAccessCodeSession(prevPass);
      writeRequestAudit(c, deps.db, {
        action: 'auth.access_code_redeem',
        actorId: redeemed.accessPass.id,
        actorUsername: redeemed.accessPass.code,
        targetType: 'access_code',
        targetId: redeemed.accessPass.accessCodeId,
        detail: { code: redeemed.accessPass.code, usedCount: redeemed.accessPass.usedCount, remainingUses: redeemed.accessPass.remainingUses }
      });
      c.header('Set-Cookie', buildAccessPassCookie(redeemed.passToken, redeemed.maxAgeSec, { secure: c.get('isSecure') }));
      return c.json({
        ok: true,
        accessPass: redeemed.accessPass,
        passToken: redeemed.passToken,
        sandboxOwnerId: `guest_${redeemed.accessPass.id}`
      });
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/access-code/logout',
      tags: ['Auth'],
      summary: 'End guest pass session and purge its isolated sandbox data',
      responses: {
        200: { description: 'Guest pass cleared', content: { 'application/json': { schema: z.object({ ok: z.literal(true) }) } } }
      }
    }),
    (c) => {
      const rawPass = c.get('rawAccessPassToken');
      const pass = c.get('accessPass');
      if (rawPass) {
        deps.db.auth.revokeAccessCodeSession(rawPass);
        if (pass) {
          writeRequestAudit(c, deps.db, {
            action: 'auth.access_code_logout',
            actorId: pass.id,
            actorUsername: pass.code,
            targetType: 'access_code',
            targetId: pass.accessCodeId
          });
        }
      }
      c.header('Set-Cookie', buildAccessPassCookie('', 0, { secure: c.get('isSecure') }));
      return c.json({ ok: true as const });
    }
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/invites',
      tags: ['Auth'],
      summary: 'List personal invitation codes and remaining quota',
      responses: {
        200: { description: 'User invites overview', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    (c) => {
      const authUser = c.get('authUser');
      if (!authUser) throw new HttpStatusError(401, '请先登录账号', 'UNAUTHORIZED');
      return c.json({ ok: true, ...deps.db.auth.getAccountInvitesOverview(authUser.id, authUser.role) });
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/invites',
      tags: ['Auth'],
      summary: 'Generate a personal invitation code within quota',
      request: {
        body: {
          content: {
            'application/json': {
              schema: z.object({
                maxUses: z.number().int().min(0).max(100).optional(),
                expiresInDays: z.number().min(0).max(3650).nullable().optional(),
                boundEmail: EmailSchema.nullable().optional(),
                note: z.string().trim().max(200).optional()
              })
            }
          }
        }
      },
      responses: {
        200: { description: 'Created invitation', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    (c) => {
      const authUser = c.get('authUser');
      if (!authUser) throw new HttpStatusError(401, '请先登录账号', 'UNAUTHORIZED');
      const body = c.req.valid('json');
      const res = deps.db.auth.createAccountInvite(authUser.id, authUser.role, body);
      writeRequestAudit(c, deps.db, {
        action: 'invite.create',
        targetType: 'invitation',
        targetId: res.invite.id,
        detail: { code: res.invite.code, scope: 'personal' }
      });
      return c.json({ ok: true, ...res });
    }
  );

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/invites/{id}',
      tags: ['Auth'],
      summary: 'Revoke a personal invitation code',
      request: { params: z.object({ id: z.string().min(1) }) },
      responses: {
        200: { description: 'Revoked invitation', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    (c) => {
      const authUser = c.get('authUser');
      if (!authUser) throw new HttpStatusError(401, '请先登录账号', 'UNAUTHORIZED');
      const { id } = c.req.valid('param');
      const res = deps.db.auth.revokeAccountInvite(authUser.id, id);
      writeRequestAudit(c, deps.db, { action: 'invite.revoke', targetType: 'invitation', targetId: id });
      return c.json({ ok: true, ...res });
    }
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/security-logs',
      tags: ['Auth'],
      summary: 'List personal security audit events',
      request: { query: z.object({ limit: z.coerce.number().int().min(1).max(100).default(30) }) },
      responses: {
        200: { description: 'Security logs', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    (c) => {
      const authUser = c.get('authUser');
      if (!authUser) throw new HttpStatusError(401, '请先登录账号', 'UNAUTHORIZED');
      const { limit } = c.req.valid('query');
      return c.json({ ok: true, items: deps.db.auth.listAccountSecurityLogs(authUser.id, limit) });
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/clear-data',
      tags: ['Auth'],
      summary: 'Clear user readings/verifications/interpretations with password verification',
      request: { body: { content: { 'application/json': { schema: ClearUserDataRequestSchema } } } },
      responses: {
        200: { description: 'Cleared summary', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
   async (c) => {
      const authUser = c.get('authUser');
      if (!authUser) throw new HttpStatusError(401, '请先登录账号', 'UNAUTHORIZED');
      const body = c.req.valid('json');
      const full = deps.db.auth.getUserById(authUser.id, true);
      if (!full || !(await verifyPassword(body.password, full.passwordHash))) {
        throw new HttpStatusError(400, '当前密码不正确，无法清理数据');
      }
      const cleared = deps.db.auth.clearUserData(authUser.id, { includeStrategies: body.includeStrategies });
      writeRequestAudit(c, deps.db, { action: 'account.clear_data', targetType: 'user', targetId: authUser.id, detail: cleared });
      return c.json({ ok: true, cleared });
    }
  );

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/account',
      tags: ['Auth'],
      summary: 'Self-delete user account with password confirmation',
      request: { body: { content: { 'application/json': { schema: SelfDeleteAccountRequestSchema } } } },
      responses: {
        200: { description: 'Account deleted', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
   async (c) => {
      const authUser = c.get('authUser');
      if (!authUser) throw new HttpStatusError(401, '请先登录账号', 'UNAUTHORIZED');
      const body = c.req.valid('json');
      const full = deps.db.auth.getUserById(authUser.id, true);
      if (!full || !(await verifyPassword(body.password, full.passwordHash))) {
        throw new HttpStatusError(400, '当前密码不正确，无法注销账号');
      }
      const res = deps.db.auth.selfDeleteUser(authUser.id);
      deps.loginLock.clear([full.id, full.username, full.email]);
      writeRequestAudit(c, deps.db, {
        action: 'account.self_delete',
        actorId: authUser.id,
        actorUsername: authUser.username,
        targetType: 'user',
        targetId: authUser.id,
        detail: { username: res.username }
      });
      c.header('Set-Cookie', buildSessionCookie('', 0, { secure: c.get('isSecure') }));
      return c.json({ ok: true, ...res });
    }
  );

  return app;
}
