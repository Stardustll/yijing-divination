/**
 * `/api/v1/admin/*` routes strictly RBAC-guarded and organized into the 5 consolidated Admin Workspaces:
 * 1. `users-access`
 * 2. `managed-ai`
 * 3. `strategy-cohort`
 * 4. `announcements-audit`
 * 5. `system-data`
 * ZERO CLI and ZERO Agent Skill installer routes!
 */
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  buildDualEngineProposal,
  computeStrategyDiff,
  fetchProviderModels,
  sanitizeSecretText,
  testAiConnection,
  validateAndClampStrategyPatch
} from '@yijing/ai';
import {
  AdminAiProbeRequestSchema,
  AdminBatchDeleteReadingsRequestSchema,
  AdminBatchUserActionRequestSchema,
  AdminCohortAnalyticsQuerySchema,
  AdminCreateAccessCodesRequestSchema,
  AdminCreateAnnouncementRequestSchema,
  AdminCreateInvitationsRequestSchema,
  AdminCreateUserRequestSchema,
  AdminListAccessCodesQuerySchema,
  AdminListAnnouncementsQuerySchema,
  AdminListAuditLogsQuerySchema,
  AdminListInvitationsQuerySchema,
  AdminListOptimizationsQuerySchema,
  AdminListReviewsQuerySchema,
  AdminListUsersQuerySchema,
  AdminManagedAiUpsertRequestSchema,
  AdminManagedAiUsageQuerySchema,
  AdminReadingsGovernanceQuerySchema,
  AdminRestoreBackupRequestSchema,
  AdminReviewDecisionRequestSchema,
  AdminStrategyApplyProposalRequestSchema,
  AdminStrategyManualRequestSchema,
  AdminStrategyOptimizeRequestSchema,
  AdminUpdateAccessCodeRequestSchema,
  AdminUpdateAiPolicyRequestSchema,
  AdminUpdateAnnouncementRequestSchema,
  AdminUpdateAuthPolicyRequestSchema,
  AdminUpdateInvitationRequestSchema,
  AdminUpdateUserRequestSchema,
  SYNC_PROTOCOL_VERSION
} from '@yijing/contracts';
import {
  assertAllowedAiUpstreamUrl,
  assertAllowedManagedAiUpstreamUrl,
  createAdminGuardMiddleware,
  resolveAiTransport,
  withNonEmptyProbeResult,
  writeRequestAudit,
  type AppEnv,
  type AppRuntimeDeps
} from '../middleware/context.js';
import { hashPassword } from '../security/auth-crypto.js';
import { HttpStatusError } from '../security/ssrf.js';
import { hasVaultKey } from '../security/vault.js';

/**
 * Mount `/api/v1/admin/*` OpenAPI routes covering all 5 consolidated admin workspaces.
 *
 * @param deps Shared server runtime dependencies.
 * @returns Configured `OpenAPIHono` router.
 */
export function createAdminRoutes(deps: AppRuntimeDeps): OpenAPIHono<AppEnv> {
  const app = new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success) {
        const firstIssue = result.error.issues[0];
        const msg = firstIssue ? `${firstIssue.path.join('.') || 'body'}: ${firstIssue.message}` : '请求参数校验失败';
        return c.json(
          {
            error: msg,
            code: 'VALIDATION_ERROR',
            requestId: c.get('requestId'),
            details: result.error.issues
          },
          400
        );
      }
      return undefined;
    }
  });
  app.use('*', createAdminGuardMiddleware());

  /* ==========================================================================
   * Workspace 1: Users & Access Governance (`/users-access/*`)
   * ========================================================================== */

  app.openapi(
    createRoute({
      method: 'get',
      path: '/users-access/users',
      tags: ['Admin: Users & Access'],
      summary: 'List users directory with stats and AI access mode (never exposes private user AI configs)',
      request: { query: AdminListUsersQuerySchema },
      responses: { 200: { description: 'Users directory', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      const q = c.req.valid('query');
      return c.json({ ok: true, ...deps.db.admin.queryUsersAdmin(q) });
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/users-access/users',
      tags: ['Admin: Users & Access'],
      summary: 'Create a user directly as admin',
      request: { body: { content: { 'application/json': { schema: AdminCreateUserRequestSchema } } } },
      responses: { 200: { description: 'Created user', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    async (c) => {
      const body = c.req.valid('json');
      const passwordHash = await hashPassword(body.password);
      const user = deps.db.admin.adminCreateUser(body, passwordHash);
      writeRequestAudit(c, deps.db, {
        action: 'admin.user_create',
        targetType: 'user',
        targetId: user.id,
        detail: { username: user.username, role: user.role, status: user.status }
      });
      return c.json({ ok: true, user });
    }
  );

  app.openapi(
    createRoute({
      method: 'put',
      path: '/users-access/users/{id}',
      tags: ['Admin: Users & Access'],
      summary: 'Update user role/status/profile or reset password (protects last active admin)',
      request: {
        params: z.object({ id: z.string().min(1) }),
        body: { content: { 'application/json': { schema: AdminUpdateUserRequestSchema } } }
      },
      responses: { 200: { description: 'Updated user', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');
      const resetPasswordHash = body.resetPassword ? await hashPassword(body.resetPassword) : undefined;
      const user = deps.db.admin.adminUpdateUser(id, body, c.get('authUser')!.id, resetPasswordHash);
      if (body.resetPassword || body.status === 'active' || body.unlockLogin) {
        deps.loginLock.clear([user.id, user.username, user.email]);
      }
      writeRequestAudit(c, deps.db, {
        action: 'admin.user_update',
        targetType: 'user',
        targetId: id,
        detail: { username: user.username, role: user.role, status: user.status, passwordReset: Boolean(body.resetPassword) }
      });
      return c.json({ ok: true, user });
    }
  );

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/users-access/users/{id}',
      tags: ['Admin: Users & Access'],
      summary: 'Delete user account and associated data',
      request: { params: z.object({ id: z.string().min(1) }) },
      responses: { 200: { description: 'Deleted user', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      const { id } = c.req.valid('param');
      const before = deps.db.auth.getUserById(id);
      const res = deps.db.admin.adminDeleteUser(id, c.get('authUser')!.id);
      if (before) deps.loginLock.clear([before.id, before.username, before.email]);
      writeRequestAudit(c, deps.db, { action: 'admin.user_delete', targetType: 'user', targetId: id, detail: { username: res.username } });
      return c.json({ ok: true, ...res });
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/users-access/users/batch-action',
      tags: ['Admin: Users & Access'],
      summary: 'Batch approve/reject/enable/disable/set_role/revoke_sessions on selected users',
      request: { body: { content: { 'application/json': { schema: AdminBatchUserActionRequestSchema } } } },
      responses: { 200: { description: 'Batch action result', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      const body = c.req.valid('json');
      const res = deps.db.admin.adminBatchUserAction(body, c.get('authUser')!.id);
      if (body.action === 'enable' || body.action === 'approve') {
        for (const u of res.items) deps.loginLock.clear([u.id, u.username, u.email]);
      }
      writeRequestAudit(c, deps.db, {
        action: `admin.user_batch_${body.action}`,
        targetType: 'users_batch',
        targetId: res.items.map((u) => u.id).slice(0, 20).join(',') || null,
        detail: { action: body.action, affectedCount: res.affectedCount, skippedIds: res.skippedIds }
      });
      return c.json({ ok: true, ...res });
    }
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/users-access/users/{id}/data',
      tags: ['Admin: Users & Access'],
      summary: 'Inspect user summary and active sessions (strictly excludes private user AI configs)',
      request: { params: z.object({ id: z.string().min(1) }) },
      responses: { 200: { description: 'User detail', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      const { id } = c.req.valid('param');
      const detail = deps.db.admin.getUserAdminDetail(id);
      if (!detail) throw new HttpStatusError(404, `未找到用户账号: ${id}`);
      return c.json({ ok: true, ...detail });
    }
  );

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/users-access/users/{id}/sessions',
      tags: ['Admin: Users & Access'],
      summary: 'Force-revoke all sessions for a user',
      request: { params: z.object({ id: z.string().min(1) }) },
      responses: { 200: { description: 'Revoked sessions count', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      const { id } = c.req.valid('param');
      const revokedCount = deps.db.auth.revokeAllUserSessions(id);
      writeRequestAudit(c, deps.db, { action: 'admin.user_sessions_revoke', targetType: 'user', targetId: id, detail: { revokedCount } });
      return c.json({ ok: true, userId: id, revokedCount });
    }
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/users-access/policy',
      tags: ['Admin: Users & Access'],
      summary: 'Read site registration, invitation, and access-gate policy',
      responses: { 200: { description: 'Auth policy', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      const policy = deps.db.auth.getAuthPolicy();
      return c.json({ ok: true, policy, settings: policy });
    }
  );

  app.openapi(
    createRoute({
      method: 'put',
      path: '/users-access/policy',
      tags: ['Admin: Users & Access'],
      summary: 'Update site registration mode, invitation quota, and access-gate switches',
      request: { body: { content: { 'application/json': { schema: AdminUpdateAuthPolicyRequestSchema } } } },
      responses: { 200: { description: 'Updated auth policy', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      const body = c.req.valid('json');
      const policy = deps.db.auth.updateAuthPolicy(body, c.get('authUser')!.id);
      writeRequestAudit(c, deps.db, { action: 'admin.settings_update', targetType: 'settings', targetId: 'auth_policy', detail: policy });
      return c.json({ ok: true, policy, settings: policy });
    }
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/users-access/reviews',
      tags: ['Admin: Users & Access'],
      summary: 'List registration approval queue',
      request: { query: AdminListReviewsQuerySchema },
      responses: { 200: { description: 'Registration reviews', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => c.json({ ok: true, ...deps.db.admin.listReviewsAdmin(c.req.valid('query')) })
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/users-access/reviews/{id}/approve',
      tags: ['Admin: Users & Access'],
      summary: 'Approve a pending registration application',
      request: {
        params: z.object({ id: z.string().min(1) }),
        body: { content: { 'application/json': { schema: AdminReviewDecisionRequestSchema } } }
      },
      responses: { 200: { description: 'Approved user', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');
      const user = deps.db.admin.adminApproveUser(id, body, c.get('authUser')!.id);
      writeRequestAudit(c, deps.db, { action: 'admin.user_approve', targetType: 'user', targetId: id, detail: { username: user.username } });
      return c.json({ ok: true, user });
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/users-access/reviews/{id}/reject',
      tags: ['Admin: Users & Access'],
      summary: 'Reject a pending registration application',
      request: {
        params: z.object({ id: z.string().min(1) }),
        body: { content: { 'application/json': { schema: AdminReviewDecisionRequestSchema } } }
      },
      responses: { 200: { description: 'Rejected user', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');
      const user = deps.db.admin.adminRejectUser(id, body, c.get('authUser')!.id);
      writeRequestAudit(c, deps.db, { action: 'admin.user_reject', targetType: 'user', targetId: id, detail: { username: user.username, reviewNote: user.reviewNote } });
      return c.json({ ok: true, user });
    }
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/users-access/invites',
      tags: ['Admin: Users & Access'],
      summary: 'List invitation codes',
      request: { query: AdminListInvitationsQuerySchema },
      responses: { 200: { description: 'Invitations list', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => c.json({ ok: true, ...deps.db.auth.listInvitationsAdmin(c.req.valid('query')) })
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/users-access/invites',
      tags: ['Admin: Users & Access'],
      summary: 'Batch-generate invitation codes',
      request: { body: { content: { 'application/json': { schema: AdminCreateInvitationsRequestSchema } } } },
      responses: { 200: { description: 'Created invitations', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      const body = c.req.valid('json');
      const items = deps.db.auth.createInvitationsAdmin({ ...body, createdBy: c.get('authUser')!.id });
      writeRequestAudit(c, deps.db, { action: 'invite.create', targetType: 'invitation', targetId: items[0]?.id ?? null, detail: { count: items.length } });
      return c.json({ ok: true, items, invite: items[0] ?? null });
    }
  );

  app.openapi(
    createRoute({
      method: 'put',
      path: '/users-access/invites/{id}',
      tags: ['Admin: Users & Access'],
      summary: 'Update or revoke an invitation code',
      request: {
        params: z.object({ id: z.string().min(1) }),
        body: { content: { 'application/json': { schema: AdminUpdateInvitationRequestSchema } } }
      },
      responses: { 200: { description: 'Updated invitation', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      const { id } = c.req.valid('param');
      const invite = deps.db.auth.updateInvitationAdmin(id, c.req.valid('json'));
      writeRequestAudit(c, deps.db, { action: 'invite.update', targetType: 'invitation', targetId: id, detail: { status: invite.status } });
      return c.json({ ok: true, invite });
    }
  );

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/users-access/invites/{id}',
      tags: ['Admin: Users & Access'],
      summary: 'Delete an invitation code',
      request: { params: z.object({ id: z.string().min(1) }) },
      responses: { 200: { description: 'Deleted invitation', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      const { id } = c.req.valid('param');
      const res = deps.db.auth.deleteInvitationAdmin(id);
      writeRequestAudit(c, deps.db, { action: 'invite.delete', targetType: 'invitation', targetId: id, detail: res });
      return c.json({ ok: true, ...res });
    }
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/users-access/access-codes',
      tags: ['Admin: Users & Access'],
      summary: 'List site access codes',
      request: { query: AdminListAccessCodesQuerySchema },
      responses: { 200: { description: 'Access codes', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => c.json({ ok: true, ...deps.db.auth.listAccessCodesAdmin(c.req.valid('query')) })
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/users-access/access-codes',
      tags: ['Admin: Users & Access'],
      summary: 'Generate limited-use site access codes',
      request: { body: { content: { 'application/json': { schema: AdminCreateAccessCodesRequestSchema } } } },
      responses: { 200: { description: 'Created access codes', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      const body = c.req.valid('json');
      const items = deps.db.auth.createAccessCodesAdmin({ ...body, createdBy: c.get('authUser')!.id });
      writeRequestAudit(c, deps.db, { action: 'access_code.create', targetType: 'access_code', targetId: items[0]?.id ?? null, detail: { count: items.length } });
      return c.json({ ok: true, items, accessCode: items[0] ?? null });
    }
  );

  app.openapi(
    createRoute({
      method: 'put',
      path: '/users-access/access-codes/{id}',
      tags: ['Admin: Users & Access'],
      summary: 'Update or revoke a site access code (revoking kicks active guest sessions & purges sandboxes)',
      request: {
        params: z.object({ id: z.string().min(1) }),
        body: { content: { 'application/json': { schema: AdminUpdateAccessCodeRequestSchema } } }
      },
      responses: { 200: { description: 'Updated access code', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      const { id } = c.req.valid('param');
      const accessCode = deps.db.auth.updateAccessCodeAdmin(id, c.req.valid('json'));
      writeRequestAudit(c, deps.db, { action: 'access_code.update', targetType: 'access_code', targetId: id, detail: { status: accessCode.status } });
      return c.json({ ok: true, accessCode });
    }
  );

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/users-access/access-codes/{id}',
      tags: ['Admin: Users & Access'],
      summary: 'Delete a site access code and purge its guest sandboxes',
      request: { params: z.object({ id: z.string().min(1) }) },
      responses: { 200: { description: 'Deleted access code', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      const { id } = c.req.valid('param');
      const res = deps.db.auth.deleteAccessCodeAdmin(id);
      writeRequestAudit(c, deps.db, { action: 'access_code.delete', targetType: 'access_code', targetId: id, detail: res });
      return c.json({ ok: true, ...res });
    }
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/users-access/guest-sessions',
      tags: ['Admin: Users & Access'],
      summary: 'List active access-code guest sessions',
      responses: { 200: { description: 'Guest sessions', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => c.json({ ok: true, items: deps.db.auth.listActiveGuestSessions() })
  );

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/users-access/guest-sessions/{id}',
      tags: ['Admin: Users & Access'],
      summary: 'Kick a guest pass session and purge its sandbox',
      request: { params: z.object({ id: z.string().min(1) }) },
      responses: { 200: { description: 'Guest session kicked', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      const { id } = c.req.valid('param');
      const res = deps.db.auth.revokeAccessCodeSessionById(id);
      writeRequestAudit(c, deps.db, { action: 'access_code.guest_kick', targetType: 'access_code_session', targetId: id, detail: res });
      return c.json({ ok: true, ...res });
    }
  );

  /* ==========================================================================
   * Workspace 2: Managed AI Hub (`/managed-ai/*`)
   * ========================================================================== */

  app.openapi(
    createRoute({
      method: 'get',
      path: '/managed-ai/configs',
      tags: ['Admin: Managed AI'],
      summary: 'List managed AI pool channels (ONLY managed pool; never private user configs)',
      responses: { 200: { description: 'Managed AI pool', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) =>
      c.json({
        ok: true,
        items: deps.db.ai.listGlobalAiConfigs(),
        policy: deps.db.ai.getAiPolicy(),
        stats: deps.db.ai.getManagedAiStats()
      })
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/managed-ai/configs',
      tags: ['Admin: Managed AI'],
      summary: 'Create or upsert a managed AI channel',
      request: { body: { content: { 'application/json': { schema: AdminManagedAiUpsertRequestSchema } } } },
      responses: { 200: { description: 'Saved managed AI config', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    async (c) => {
      const body = c.req.valid('json');
      if (body.provider !== 'local-rule' && body.baseUrl) {
        await assertAllowedManagedAiUpstreamUrl(body.baseUrl, false);
      }
      const config = deps.db.ai.upsertGlobalAiConfig(body);
      writeRequestAudit(c, deps.db, {
        action: 'admin.ai_config_upsert',
        targetType: 'ai_config',
        targetId: String(config.id),
        detail: { name: config.name, provider: config.provider, distributionScope: config.distributionScope }
      });
      return c.json({ ok: true, config, items: deps.db.ai.listGlobalAiConfigs(), policy: deps.db.ai.getAiPolicy(), stats: deps.db.ai.getManagedAiStats() });
    }
  );

  app.openapi(
    createRoute({
      method: 'put',
      path: '/managed-ai/configs/{id}',
      tags: ['Admin: Managed AI'],
      summary: 'Update a managed AI channel',
      request: {
        params: z.object({ id: z.coerce.number().int().positive() }),
        body: { content: { 'application/json': { schema: AdminManagedAiUpsertRequestSchema } } }
      },
      responses: { 200: { description: 'Updated managed AI config', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');
      if (body.provider !== 'local-rule' && body.baseUrl) {
        await assertAllowedManagedAiUpstreamUrl(body.baseUrl, false);
      }
      const config = deps.db.ai.upsertGlobalAiConfig({ ...body, id });
      writeRequestAudit(c, deps.db, { action: 'admin.ai_config_update', targetType: 'ai_config', targetId: String(id), detail: { name: config.name } });
      return c.json({ ok: true, config, items: deps.db.ai.listGlobalAiConfigs(), policy: deps.db.ai.getAiPolicy(), stats: deps.db.ai.getManagedAiStats() });
    }
  );

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/managed-ai/configs/{id}',
      tags: ['Admin: Managed AI'],
      summary: 'Delete a managed AI channel',
      request: { params: z.object({ id: z.coerce.number().int().positive() }) },
      responses: { 200: { description: 'Deleted managed AI config', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      const { id } = c.req.valid('param');
      const res = deps.db.ai.deleteGlobalAiConfig(id);
      writeRequestAudit(c, deps.db, { action: 'admin.ai_config_delete', targetType: 'ai_config', targetId: String(id), detail: res });
      return c.json({ ok: true, ...res, items: deps.db.ai.listGlobalAiConfigs(), stats: deps.db.ai.getManagedAiStats() });
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/managed-ai/configs/{id}/activate',
      tags: ['Admin: Managed AI'],
      summary: 'Set a managed AI channel as the global default',
      request: { params: z.object({ id: z.coerce.number().int().positive() }) },
      responses: { 200: { description: 'Activated managed channel', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      const { id } = c.req.valid('param');
      const config = deps.db.ai.activateGlobalAiConfig(id);
      writeRequestAudit(c, deps.db, { action: 'admin.ai_config_activate', targetType: 'ai_config', targetId: String(id), detail: { name: config.name } });
      return c.json({ ok: true, config, items: deps.db.ai.listGlobalAiConfigs(), stats: deps.db.ai.getManagedAiStats() });
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/managed-ai/configs/{id}/test',
      tags: ['Admin: Managed AI'],
      summary: 'Probe a saved managed AI channel and persist health metrics',
      request: { params: z.object({ id: z.coerce.number().int().positive() }) },
      responses: { 200: { description: 'Probe result', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const stored = deps.db.ai.getGlobalAiConfigById(id, true);
      if (!stored) throw new HttpStatusError(404, `未找到托管 AI 配置 ID: ${id}`);
      if (stored.provider !== 'local-rule' && stored.baseUrl) {
        await assertAllowedManagedAiUpstreamUrl(stored.baseUrl, true);
      }
      const result = withNonEmptyProbeResult(await testAiConnection(stored, { transport: resolveAiTransport(c, deps, true), signal: c.req.raw.signal }));
      const config = deps.db.ai.recordGlobalAiTestResult(id, result);
      writeRequestAudit(c, deps.db, {
        action: 'admin.ai_config_test',
        targetType: 'ai_config',
        targetId: String(id),
        status: result.ok ? 'ok' : 'failed',
        detail: { ok: result.ok, latencyMs: result.latencyMs, error: result.error ? sanitizeSecretText(result.error) : '' }
      });
      return c.json({ ok: result.ok, result, config, stats: deps.db.ai.getManagedAiStats() });
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/managed-ai/test',
      tags: ['Admin: Managed AI'],
      summary: 'Probe an unsaved draft or saved managed AI channel',
      request: { body: { content: { 'application/json': { schema: AdminAiProbeRequestSchema } } } },
      responses: { 200: { description: 'Probe result', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    async (c) => {
      const body = c.req.valid('json');
      const stored = body.id ? deps.db.ai.getGlobalAiConfigById(body.id, true) : null;
      const incomingKey = String(body.apiKey || '').trim();
      const maskedIncoming = !incomingKey || incomingKey.includes('****') || /^\*+$/.test(incomingKey);
      const nextProvider = String(body.provider || stored?.provider || '');
      const nextBaseUrl = String(body.baseUrl || stored?.baseUrl || '');
      const sameEndpoint = Boolean(stored)
        && nextProvider === String(stored!.provider || '')
        && nextBaseUrl === String(stored!.baseUrl || '');
      if (stored && maskedIncoming && !sameEndpoint) {
        throw new HttpStatusError(400, '修改 Base URL 或服务商后必须重新填写 API Key');
      }
      const draft = stored || body.provider || body.baseUrl
        ? {
            ...(stored || {}),
            ...body,
            apiKey: maskedIncoming ? (sameEndpoint ? stored!.apiKey : '') : incomingKey
          }
        : null;
      if (draft && draft.provider !== 'local-rule' && draft.baseUrl) {
        await assertAllowedManagedAiUpstreamUrl(draft.baseUrl, true);
      }
      const result = withNonEmptyProbeResult(await testAiConnection(draft, { transport: resolveAiTransport(c, deps, true), signal: c.req.raw.signal }));
      return c.json(result);
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/managed-ai/models',
      tags: ['Admin: Managed AI'],
      summary: 'Fetch available models for a managed AI channel draft',
      request: { body: { content: { 'application/json': { schema: AdminAiProbeRequestSchema } } } },
      responses: { 200: { description: 'Model list', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    async (c) => {
      const body = c.req.valid('json');
      const stored = body.id ? deps.db.ai.getGlobalAiConfigById(body.id, true) : null;
      const incomingKey = String(body.apiKey || '').trim();
      const maskedIncoming = !incomingKey || incomingKey.includes('****') || /^\*+$/.test(incomingKey);
      const nextProvider = String(body.provider || stored?.provider || '');
      const nextBaseUrl = String(body.baseUrl || stored?.baseUrl || '');
      const sameEndpoint = Boolean(stored)
        && nextProvider === String(stored!.provider || '')
        && nextBaseUrl === String(stored!.baseUrl || '');
      if (stored && maskedIncoming && !sameEndpoint) {
        throw new HttpStatusError(400, '修改 Base URL 或服务商后必须重新填写 API Key');
      }
      const draft = stored || body.provider || body.baseUrl
        ? { ...(stored || {}), ...body, apiKey: maskedIncoming ? (sameEndpoint ? stored!.apiKey : '') : incomingKey }
        : null;
      if (draft && draft.provider !== 'local-rule' && draft.baseUrl) {
        await assertAllowedManagedAiUpstreamUrl(draft.baseUrl, true);
      }
      return c.json(await fetchProviderModels(draft, { transport: resolveAiTransport(c, deps, true), signal: c.req.raw.signal }));
    }
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/managed-ai/policy',
      tags: ['Admin: Managed AI'],
      summary: 'Read managed AI distribution and daily quota policy',
      responses: { 200: { description: 'Managed AI policy', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => c.json({ ok: true, policy: deps.db.ai.getAiPolicy(), stats: deps.db.ai.getManagedAiStats() })
  );

  app.openapi(
    createRoute({
      method: 'put',
      path: '/managed-ai/policy',
      tags: ['Admin: Managed AI'],
      summary: 'Update managed AI policy (enabled, allowUserCustomAi, dailyLimitPerUser)',
      request: { body: { content: { 'application/json': { schema: AdminUpdateAiPolicyRequestSchema } } } },
      responses: { 200: { description: 'Updated AI policy', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      const policy = deps.db.ai.updateAiPolicy(c.req.valid('json'), c.get('authUser')!.id);
      writeRequestAudit(c, deps.db, { action: 'admin.ai_policy_update', targetType: 'settings', targetId: 'ai_policy', detail: policy });
      return c.json({ ok: true, policy, stats: deps.db.ai.getManagedAiStats() });
    }
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/managed-ai/usage',
      tags: ['Admin: Managed AI'],
      summary: 'Query managed AI usage telemetry logs',
      request: { query: AdminManagedAiUsageQuerySchema },
      responses: { 200: { description: 'Usage logs', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => c.json({ ok: true, ...deps.db.ai.listAdminAiUsageLogs(c.req.valid('query')) })
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/managed-ai/stats',
      tags: ['Admin: Managed AI'],
      summary: 'Aggregated managed AI pool coverage and 7-day reliability metrics',
      responses: { 200: { description: 'Managed AI stats', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => c.json({ ok: true, stats: deps.db.ai.getManagedAiStats() })
  );

  /* ==========================================================================
   * Workspace 3: Strategy & Cohort Optimization (`/strategy-cohort/*`)
   * ========================================================================== */

  app.openapi(
    createRoute({
      method: 'get',
      path: '/strategy-cohort/global',
      tags: ['Admin: Strategy & Cohort'],
      summary: 'Get global default strategy inherited by new accounts',
      responses: { 200: { description: 'Global default strategy', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => c.json({ ok: true, globalStrategy: deps.db.strategies.getGlobalDefaultStrategy() })
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/strategy-cohort/analytics',
      tags: ['Admin: Strategy & Cohort'],
      summary: 'Compute cross-user cohort verification analytics',
      request: { body: { content: { 'application/json': { schema: AdminCohortAnalyticsQuerySchema } } } },
      responses: { 200: { description: 'Cohort analytics', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      const analytics = deps.db.strategies.getCohortAnalytics(c.req.valid('json'));
      return c.json({ ok: true, ...analytics, globalStrategy: deps.db.strategies.getGlobalDefaultStrategy() });
    }
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/strategy-cohort/optimizations',
      tags: ['Admin: Strategy & Cohort'],
      summary: 'List admin cohort strategy optimization runs',
      request: { query: AdminListOptimizationsQuerySchema },
      responses: { 200: { description: 'Admin optimization runs', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      const res = deps.db.strategies.queryAdminOptimizationRuns(c.req.valid('query'));
      return c.json({ ok: true, ...res, globalStrategy: deps.db.strategies.getGlobalDefaultStrategy() });
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/strategy-cohort/manual',
      tags: ['Admin: Strategy & Cohort'],
      summary: 'Create (and optionally deploy) a manual cohort strategy decision',
      request: { body: { content: { 'application/json': { schema: AdminStrategyManualRequestSchema } } } },
      responses: { 200: { description: 'Manual decision result', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      const body = c.req.valid('json');
      const globalStrat = deps.db.strategies.getGlobalDefaultStrategy();
      const validated = validateAndClampStrategyPatch(globalStrat.config, body.patch ?? body.config);
      const diff = computeStrategyDiff(globalStrat.config, validated.config);
      const run = deps.db.strategies.createOptimizationRun({
        ownerId: c.get('authUser')!.id,
        triggerType: 'admin_manual',
        analyzerMode: 'manual',
        scopeType: 'admin_cohort',
        targetScope: body.targetScope,
        selectedUserIds: body.userIds || [],
        sampleCount: 0,
        metrics: { changeSummary: body.changeSummary || `管理员手动策略决策（${diff.length} 项）`, warnings: validated.warnings },
        diagnosisMarkdown: `## 管理员手动策略决策\n\n- **目标范围**：${body.targetScope}\n- **变更项数**：${diff.length}`,
        proposedConfig: validated.config,
        diff,
        rationale: body.rationale || '管理员基于全站运营观察发布的策略微调。',
        status: 'proposed'
      });

      let appliedResult = null;
      let finalRun = run;
      if (body.apply) {
        const applied = deps.db.strategies.applyAdminProposal(run.id, { targetScope: body.targetScope, userIds: body.userIds });
        finalRun = applied.run;
        appliedResult = applied.appliedResult;
      }
      writeRequestAudit(c, deps.db, {
        action: 'admin.strategy_manual',
        targetType: 'optimization_run',
        targetId: String(run.id),
        detail: { targetScope: body.targetScope, apply: body.apply, diffCount: diff.length }
      });
      return c.json({ ok: true, run: finalRun, appliedResult, diff, warnings: validated.warnings, globalStrategy: deps.db.strategies.getGlobalDefaultStrategy() });
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/strategy-cohort/optimize',
      tags: ['Admin: Strategy & Cohort'],
      summary: 'Run cohort strategy optimization across selected users/charts',
      request: { body: { content: { 'application/json': { schema: AdminStrategyOptimizeRequestSchema } } } },
      responses: {
        200: { description: 'Cohort optimization result', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } },
        400: { description: 'No eligible verified samples (NO_ELIGIBLE_SAMPLES)', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    async (c) => {
      const body = c.req.valid('json');
      const globalStrat = deps.db.strategies.getGlobalDefaultStrategy();
      const cohort = deps.db.strategies.getCohortAnalytics({ userIds: body.userIds, chartIds: body.chartIds });
      if (cohort.recentVerifiedCases.length === 0) {
        throw new HttpStatusError(400, '所选样本范围内尚无已验卦或反馈记录。', 'NO_ELIGIBLE_SAMPLES');
      }
      const aiConfig = body.preferAi ? deps.db.ai.resolveActiveRuntimeConfig(c.get('authUser')!.id, 'admin', body.aiConfigId) : null;
      if (aiConfig && aiConfig.provider !== 'local-rule' && aiConfig.baseUrl) {
        await assertAllowedAiUpstreamUrl(c, deps, aiConfig.baseUrl, true);
      }
      const optimizeStartMs = Date.now();
      const proposalResult = await buildDualEngineProposal(
        aiConfig,
        { version: globalStrat.version, config: globalStrat.config },
        cohort,
        cohort.recentVerifiedCases,
        {
          focusNote: body.focusNote,
          cohortSummary: {
            matchedUserCount: cohort.distinctUserIds.length,
            totalReadings: cohort.totalReadings,
            sampleCount: cohort.recentVerifiedCases.length,
            baseStrategyVersion: globalStrat.version
          },
          transport: resolveAiTransport(c, deps, Boolean(aiConfig?.isManaged)),
          signal: c.req.raw.signal
        }
      );
      const { finalProposal, analyzerMode, aiFallbackReason } = proposalResult;
      const proposalUsage = (proposalResult as { usage?: { promptTokens?: number | null; completionTokens?: number | null; totalTokens?: number | null } | null }).usage;
      const safeFallbackReason = aiFallbackReason ? sanitizeSecretText(aiFallbackReason).slice(0, 500) : aiFallbackReason;
      if (aiConfig && aiConfig.provider !== 'local-rule') {
        deps.db.ai.recordAiUsageLog({
          userId: c.get('authUser')!.id,
          configId: aiConfig.id,
          configName: aiConfig.name,
          isManaged: Boolean(aiConfig.isManaged),
          action: 'optimize',
          provider: aiConfig.provider,
          model: aiConfig.model,
          status: analyzerMode === 'ai' ? 'ok' : (c.req.raw.signal.aborted ? 'aborted' : 'error'),
          latencyMs: Date.now() - optimizeStartMs,
          promptTokens: proposalUsage?.promptTokens ?? null,
          completionTokens: proposalUsage?.completionTokens ?? null,
          totalTokens: proposalUsage?.totalTokens ?? null,
          errorMessage: safeFallbackReason || ''
        });
      }
      const run = deps.db.strategies.createOptimizationRun({
        ownerId: c.get('authUser')!.id,
        triggerType: 'admin_cohort',
        analyzerMode,
        scopeType: 'admin_cohort',
        targetScope: body.targetScope,
        selectedUserIds: body.userIds || [],
        selectedChartIds: body.chartIds || [],
        sampleCount: cohort.recentVerifiedCases.length,
        metrics: { changeSummary: finalProposal.changeSummary, warnings: finalProposal.warnings, aiFallbackReason: safeFallbackReason },
        diagnosisMarkdown: finalProposal.diagnosisMarkdown,
        proposedConfig: finalProposal.proposedConfig,
        diff: finalProposal.diff,
        rationale: finalProposal.rationale,
        evidenceChartIds: finalProposal.evidenceChartIds,
        status: 'proposed'
      });

      let appliedResult = null;
      let finalRun = run;
      if (body.apply && finalProposal.diff.length > 0) {
        const applied = deps.db.strategies.applyAdminProposal(run.id, { targetScope: body.targetScope, userIds: body.userIds });
        finalRun = applied.run;
        appliedResult = applied.appliedResult;
      }
      writeRequestAudit(c, deps.db, {
        action: 'admin.strategy_optimize',
        targetType: 'optimization_run',
        targetId: String(run.id),
        detail: { targetScope: body.targetScope, apply: body.apply, sampleCount: cohort.recentVerifiedCases.length }
      });
      return c.json({ ok: true, run: finalRun, appliedResult, analyzerMode, globalStrategy: deps.db.strategies.getGlobalDefaultStrategy() });
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/strategy-cohort/optimizations/{id}/apply',
      tags: ['Admin: Strategy & Cohort'],
      summary: 'Deploy an admin cohort optimization proposal to target scope',
      request: {
        params: z.object({ id: z.coerce.number().int().positive() }),
        body: { content: { 'application/json': { schema: AdminStrategyApplyProposalRequestSchema } } }
      },
      responses: { 200: { description: 'Deployment summary', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');
      const res = deps.db.strategies.applyAdminProposal(id, body);
      writeRequestAudit(c, deps.db, {
        action: 'admin.strategy_apply',
        targetType: 'optimization_run',
        targetId: String(id),
        detail: { targetScope: res.appliedResult.targetScope, affectedUserCount: res.appliedResult.affectedUserCount }
      });
      return c.json({ ok: true, ...res, globalStrategy: deps.db.strategies.getGlobalDefaultStrategy() });
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/strategy-cohort/optimizations/{id}/rollback',
      tags: ['Admin: Strategy & Cohort'],
      summary: 'Atomically rollback a deployed admin cohort strategy optimization',
      request: { params: z.object({ id: z.coerce.number().int().positive() }) },
      responses: { 200: { description: 'Rollback result', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      const { id } = c.req.valid('param');
      const res = deps.db.strategies.rollbackAdminProposal(id);
      if (res.changed) {
        writeRequestAudit(c, deps.db, { action: 'admin.strategy_rollback', targetType: 'optimization_run', targetId: String(id) });
      }
      return c.json({ ok: true, ...res });
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/strategy-cohort/optimizations/{id}/reject',
      tags: ['Admin: Strategy & Cohort'],
      summary: 'Reject an admin cohort strategy proposal',
      request: { params: z.object({ id: z.coerce.number().int().positive() }) },
      responses: { 200: { description: 'Rejected proposal', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      const { id } = c.req.valid('param');
      return c.json({ ok: true, ...deps.db.strategies.rejectAdminProposal(id) });
    }
  );

  /* ==========================================================================
   * Workspace 4: Announcements & Audit Logs (`/announcements-audit/*`)
   * ========================================================================== */

  app.openapi(
    createRoute({
      method: 'get',
      path: '/announcements-audit/announcements',
      tags: ['Admin: Announcements & Audit'],
      summary: 'List all announcements with status filtering',
      request: { query: AdminListAnnouncementsQuerySchema },
      responses: { 200: { description: 'Announcements list', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => c.json({ ok: true, ...deps.db.admin.listAnnouncementsAdmin(c.req.valid('query')) })
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/announcements-audit/announcements',
      tags: ['Admin: Announcements & Audit'],
      summary: 'Create a system announcement',
      request: { body: { content: { 'application/json': { schema: AdminCreateAnnouncementRequestSchema } } } },
      responses: { 200: { description: 'Created announcement', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      const admin = c.get('authUser')!;
      const announcement = deps.db.admin.createAnnouncementAdmin(c.req.valid('json'), {
        actorId: admin.id,
        actorName: admin.displayName || admin.username
      });
      writeRequestAudit(c, deps.db, { action: 'admin.announcement_create', targetType: 'announcement', targetId: announcement.id, detail: { title: announcement.title } });
      return c.json({ ok: true, announcement, ...deps.db.admin.listAnnouncementsAdmin() });
    }
  );

  app.openapi(
    createRoute({
      method: 'put',
      path: '/announcements-audit/announcements/{id}',
      tags: ['Admin: Announcements & Audit'],
      summary: 'Update a system announcement',
      request: {
        params: z.object({ id: z.string().min(1) }),
        body: { content: { 'application/json': { schema: AdminUpdateAnnouncementRequestSchema } } }
      },
      responses: { 200: { description: 'Updated announcement', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      const { id } = c.req.valid('param');
      const announcement = deps.db.admin.updateAnnouncementAdmin(id, c.req.valid('json'));
      writeRequestAudit(c, deps.db, { action: 'admin.announcement_update', targetType: 'announcement', targetId: id, detail: { enabled: announcement.enabled } });
      return c.json({ ok: true, announcement, ...deps.db.admin.listAnnouncementsAdmin() });
    }
  );

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/announcements-audit/announcements/{id}',
      tags: ['Admin: Announcements & Audit'],
      summary: 'Delete a system announcement',
      request: { params: z.object({ id: z.string().min(1) }) },
      responses: { 200: { description: 'Deleted announcement', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      const { id } = c.req.valid('param');
      const res = deps.db.admin.deleteAnnouncementAdmin(id);
      writeRequestAudit(c, deps.db, { action: 'admin.announcement_delete', targetType: 'announcement', targetId: id, detail: res });
      return c.json({ ok: true, ...res, ...deps.db.admin.listAnnouncementsAdmin() });
    }
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/announcements-audit/audit-logs',
      tags: ['Admin: Announcements & Audit'],
      summary: 'Query security audit logs filterable by action, actor, status, requestId, and time range',
      request: { query: AdminListAuditLogsQuerySchema },
      responses: { 200: { description: 'Audit logs', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => c.json({ ok: true, ...deps.db.auth.listAuditLogs(c.req.valid('query')) })
  );

  /* ==========================================================================
   * Workspace 5: System & Data Governance (`/system-data/*`)
   * ========================================================================== */

  app.openapi(
    createRoute({
      method: 'get',
      path: '/system-data/overview',
      tags: ['Admin: System & Data'],
      summary: 'Full site governance overview statistics',
      responses: { 200: { description: 'Overview stats', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => c.json({ ok: true, overview: deps.db.admin.getAdminOverview() })
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/system-data/health',
      tags: ['Admin: System & Data'],
      summary: 'Detailed server runtime, DB, keyring, and v1 migration diagnostics',
      responses: { 200: { description: 'System diagnostics', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      const vaultActive = hasVaultKey(deps.db.client.masterKey);
      return c.json({
        ok: true,
        status: 'healthy',
        service: 'yijing-divination',
        version: deps.version,
        protocolVersion: SYNC_PROTOCOL_VERSION,
        runtimeMode: deps.runtimeMode,
        uptimeSec: Math.max(0, Math.floor((Date.now() - deps.startedAtMs) / 1000)),
        serverTime: new Date().toISOString(),
        db: { ok: true, encryptedVault: vaultActive },
        vault: { active: vaultActive, source: deps.db.client.keyringStatus.source },
        activeStrategyVersion: deps.db.strategies.getGlobalDefaultStrategy().version
      });
    }
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/system-data/reconciliation',
      tags: ['Admin: System & Data'],
      summary: 'Database integrity, orphan records, guest session, and sync cursor reconciliation report',
      responses: { 200: { description: 'Reconciliation report', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => c.json({ ok: true, reconciliation: deps.db.admin.getReconciliationStats() })
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/system-data/readings',
      tags: ['Admin: System & Data'],
      summary: 'Cross-tenant readings governance list (excludes ephemeral guest sandboxes by default)',
      request: { query: AdminReadingsGovernanceQuerySchema },
      responses: { 200: { description: 'Readings list', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => c.json({ ok: true, ...deps.db.admin.listReadingsAdmin(c.req.valid('query')) })
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/system-data/readings/batch-delete',
      tags: ['Admin: System & Data'],
      summary: 'Batch delete readings across tenants',
      request: { body: { content: { 'application/json': { schema: AdminBatchDeleteReadingsRequestSchema } } } },
      responses: { 200: { description: 'Batch delete result', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      const res = deps.db.admin.adminBatchDeleteReadings(c.req.valid('json'));
      writeRequestAudit(c, deps.db, { action: 'admin.reading_batch_delete', targetType: 'reading', detail: res });
      return c.json({ ok: true, ...res });
    }
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/system-data/backup',
      tags: ['Admin: System & Data'],
      summary: 'Export sanitized full-site v2 backup (zero password hashes, zero session tokens, zero private user AI configs)',
      responses: { 200: { description: 'Sanitized backup JSON', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      writeRequestAudit(c, deps.db, { action: 'admin.backup_export', targetType: 'backup', targetId: 'full-site' });
      const backup = deps.db.admin.exportSanitizedBackup();
      c.header('Content-Disposition', `attachment; filename="yijing-admin-backup-${new Date().toISOString().slice(0, 10)}.json"`);
      return c.json(backup);
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/system-data/restore',
      tags: ['Admin: System & Data'],
      summary: 'Restore a sanitized v2 backup with explicit `RESTORE_CONFIRMED` confirmation',
      request: { body: { content: { 'application/json': { schema: AdminRestoreBackupRequestSchema } } } },
      responses: { 200: { description: 'Restore summary', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } } }
    }),
    (c) => {
      const body = c.req.valid('json');
      const res = deps.db.admin.restoreSanitizedBackup(body);
      writeRequestAudit(c, deps.db, { action: 'admin.backup_restore', targetType: 'backup', detail: { mode: body.mode, dryRun: body.dryRun, restored: res.restored } });
      return c.json({ ok: true, ...res });
    }
  );

  return app;
}
