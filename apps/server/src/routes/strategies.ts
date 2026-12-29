/**
 * `/api/v1/strategies/*` routes: personal strategy versions, accuracy analytics,
 * dual-engine optimization proposals, apply, rollback, and reject.
 */
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  buildDualEngineProposal,
  computeStrategyDiff,
  DEFAULT_STRATEGY_CONFIG,
  IMMUTABLE_LAWS,
  sanitizeSecretText,
  STRATEGY_BOUNDS,
  validateAndClampStrategyPatch
} from '@yijing/ai';
import {
  RunOptimizationRequestSchema,
  UpdateStrategyRequestSchema
} from '@yijing/contracts';
import { HttpStatusError } from '../security/ssrf.js';
import {
  assertAllowedAiUpstreamUrl,
  assertAllowedManagedAiUpstreamUrl,
  resolveAiTransport,
  writeRequestAudit,
  type AppEnv,
  type AppRuntimeDeps
} from '../middleware/context.js';

/**
 * Mount `/api/v1/strategies/*` OpenAPI routes.
 *
 * @param deps Shared server runtime dependencies.
 * @returns Configured `OpenAPIHono` router.
 */
export function createStrategiesRoutes(deps: AppRuntimeDeps): OpenAPIHono<AppEnv> {
  const app = new OpenAPIHono<AppEnv>();

  app.openapi(
    createRoute({
      method: 'get',
      path: '/current',
      tags: ['Strategies'],
      summary: 'Get active personal strategy profile, immutable laws, and bounds',
      responses: {
        200: { description: 'Current active strategy', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    (c) =>
      c.json({
        ok: true,
        strategy: deps.db.strategies.getActiveStrategy(c.get('ownerId')),
        immutableLaws: IMMUTABLE_LAWS,
        bounds: STRATEGY_BOUNDS,
        defaultConfig: DEFAULT_STRATEGY_CONFIG
      })
  );

  app.openapi(
    createRoute({
      method: 'put',
      path: '/current',
      tags: ['Strategies'],
      summary: 'Tune personal strategy config with automatic clamping and versioning',
      request: { body: { content: { 'application/json': { schema: UpdateStrategyRequestSchema } } } },
      responses: {
        200: { description: 'Created or unchanged strategy version', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    (c) => {
      const ownerId = c.get('ownerId');
      const body = c.req.valid('json');
      const current = deps.db.strategies.getActiveStrategy(ownerId);
      const validated = validateAndClampStrategyPatch(current.config, body.patch ?? body.config);
      const diff = computeStrategyDiff(current.config, validated.config);

      if (diff.length === 0) {
        return c.json({
          ok: true,
          strategy: current,
          diff,
          warnings: validated.warnings,
          clampedFields: validated.clampedFields,
          unchanged: true
        });
      }

      const nextVer = Math.max(...deps.db.strategies.listStrategies(ownerId).map((s) => s.version), 0) + 1;
      const created = deps.db.strategies.createStrategyVersion({
        ownerId,
        name: body.name || `手工微调策略 v${nextVer}`,
        config: validated.config,
        changeSummary: body.changeSummary || `手工调整 ${diff.length} 项策略参数`,
        rationale: body.rationale || '用户基于本地验卦体验手工微调策略配置',
        evidenceChartIds: body.evidenceChartIds || [],
        createdBy: 'user',
        parentVersionId: current.id,
        activate: true
      });

      let proposalRun = null;
      if (body.recordProposal) {
        proposalRun = deps.db.strategies.createOptimizationRun({
          ownerId,
          triggerType: 'manual_tune',
          analyzerMode: 'manual',
          scopeType: 'self',
          sampleCount: 0,
          metrics: { changeSummary: created.changeSummary, warnings: validated.warnings, clampedFields: validated.clampedFields },
          diagnosisMarkdown: `## 个人手动策略微调（v${current.version} → v${created.version}）\n\n- **变更项数**：${diff.length} 项`,
          proposedConfig: validated.config,
          diff,
          rationale: created.rationale,
          evidenceChartIds: created.evidenceChartIds,
          appliedStrategyId: created.id,
          status: 'applied',
          resolvedAt: new Date().toISOString()
        });
      }

      if (c.get('authUser')) {
        writeRequestAudit(c, deps.db, {
          action: 'strategy.manual_tune',
          targetType: 'strategy',
          targetId: String(created.id),
          detail: { version: created.version, diffCount: diff.length }
        });
      }

      return c.json({
        ok: true,
        strategy: created,
        run: proposalRun,
        diff,
        warnings: validated.warnings,
        clampedFields: validated.clampedFields,
        unchanged: false,
        versions: deps.db.strategies.listStrategies(ownerId)
      });
    }
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/versions',
      tags: ['Strategies'],
      summary: 'List all personal strategy versions',
      responses: {
        200: { description: 'Strategy versions', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    (c) => {
      const ownerId = c.get('ownerId');
      const versions = deps.db.strategies.listStrategies(ownerId);
      return c.json({ ok: true, items: versions, versions, activeStrategy: deps.db.strategies.getActiveStrategy(ownerId) });
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/versions/{id}/activate',
      tags: ['Strategies'],
      summary: 'Activate/rollback to a specific personal strategy version',
      request: { params: z.object({ id: z.coerce.number().int().positive() }) },
      responses: {
        200: { description: 'Activated strategy version', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    (c) => {
      const { id } = c.req.valid('param');
      const ownerId = c.get('ownerId');
      const strategy = deps.db.strategies.activateStrategyVersion(id, ownerId);
      return c.json({ ok: true, strategy, versions: deps.db.strategies.listStrategies(ownerId) });
    }
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/analytics',
      tags: ['Strategies'],
      summary: 'Personal accuracy analytics grouped by school, category, and strategy version',
      responses: {
        200: { description: 'Strategy accuracy analytics', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    (c) => {
      const ownerId = c.get('ownerId');
      return c.json({
        ok: true,
        analytics: deps.db.readings.getVerificationAnalytics(ownerId),
        activeStrategy: deps.db.strategies.getActiveStrategy(ownerId)
      });
    }
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/optimizations',
      tags: ['Strategies'],
      summary: 'List personal strategy optimization runs',
      request: {
        query: z.object({
          search: z.string().trim().max(200).optional(),
          status: z.string().optional(),
          analyzerMode: z.string().optional(),
          limit: z.coerce.number().int().min(1).max(200).default(50),
          offset: z.coerce.number().int().min(0).default(0)
        })
      },
      responses: {
        200: { description: 'Optimization runs', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    (c) => {
      const q = c.req.valid('query');
      const res = deps.db.strategies.queryOptimizationRuns(c.get('ownerId'), q);
      return c.json({ ok: true, ...res });
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/optimize',
      tags: ['Strategies'],
      summary: 'Generate a statistical or AI-assisted strategy optimization proposal',
      request: { body: { content: { 'application/json': { schema: RunOptimizationRequestSchema } } } },
      responses: {
        200: { description: 'Optimization proposal', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } },
        403: { description: 'Forbidden AI configuration or forced managed policy', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } },
        429: { description: 'Managed AI daily quota exceeded', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    async (c) => {
      const startedMs = Date.now();
      const ownerId = c.get('ownerId');
      const role = c.get('authUser')?.role;
      const body = c.req.valid('json');
      const currentStrategy = deps.db.strategies.getActiveStrategy(ownerId);
      const analytics = deps.db.readings.getVerificationAnalytics(ownerId);
      const verifiedCases = analytics.recentVerifiedCases;

      if (verifiedCases.length === 0) {
        return c.json({
          ok: false,
          needsFeedback: true,
          message: '尚无已验卦或用户反馈记录，请先至少补充 1 条验卦结果或反馈标签后再运行策略优化。',
          run: null,
          appliedStrategy: null,
          warnings: [],
          clampedFields: []
        });
      }

      const forceManaged = deps.db.ai.isForceManaged(ownerId, role);
      if (body.preferAi && body.aiConfigId) {
        const found = deps.db.ai.getUserAiConfigById(ownerId, body.aiConfigId, role, false);
        if (!found && deps.db.ai.getGlobalAiConfigById(body.aiConfigId)) {
          throw new HttpStatusError(403, '无权使用该托管 AI 配置或该服务已停用');
        }
        if (forceManaged && found && !found.isManaged) {
          throw new HttpStatusError(403, '管理员当前已启用统一托管模式，暂不允许使用个人 AI 配置', 'CUSTOM_AI_DISABLED');
        }
      }

      const aiConfig = body.preferAi ? deps.db.ai.resolveActiveRuntimeConfig(ownerId, role, body.aiConfigId) : null;
      const isManagedCall = Boolean(aiConfig && aiConfig.isManaged && aiConfig.provider !== 'local-rule');
      if (aiConfig && aiConfig.provider !== 'local-rule' && aiConfig.baseUrl) {
        if (aiConfig.isManaged) {
          await assertAllowedManagedAiUpstreamUrl(aiConfig.baseUrl, true);
        } else {
          await assertAllowedAiUpstreamUrl(c, deps, aiConfig.baseUrl, true);
        }
      }

      let reservedSlot = false;
      const releaseSlot = () => {
        if (!reservedSlot) return;
        reservedSlot = false;
        const next = (deps.inFlightManagedCalls.get(ownerId) || 0) - 1;
        if (next > 0) deps.inFlightManagedCalls.set(ownerId, next);
        else deps.inFlightManagedCalls.delete(ownerId);
      };

      const aiPolicy = deps.db.ai.getAiPolicy();
      if (isManagedCall && role !== 'admin') {
        const inFlight = deps.inFlightManagedCalls.get(ownerId) || 0;
        if (inFlight >= aiPolicy.maxConcurrentPerUser) {
          c.header('Retry-After', '2');
          return c.json(
            {
              error: `统一托管 AI 并发请求过多（最多 ${aiPolicy.maxConcurrentPerUser} 个并发），请稍后再试`,
              code: 'MANAGED_AI_CONCURRENCY_EXCEEDED',
              maxConcurrent: aiPolicy.maxConcurrentPerUser
            },
            429
          );
        }
        const quota = deps.db.ai.getManagedAiQuotaStatus(ownerId, role);
        if (quota.dailyLimit > 0 && quota.usedToday + inFlight >= quota.dailyLimit) {
          return c.json(
            {
              error: `今日统一托管 AI 额度已用完（${quota.usedToday}/${quota.dailyLimit}），请明日再试`,
              code: 'MANAGED_AI_QUOTA_EXCEEDED',
              quota
            },
            429
          );
        }
        deps.inFlightManagedCalls.set(ownerId, inFlight + 1);
        reservedSlot = true;
      }

      let usageLogged = false;
      const recordUsageOnce = (entry: Parameters<typeof deps.db.ai.recordAiUsageLog>[0]) => {
        if (usageLogged) return;
        usageLogged = true;
        deps.db.ai.recordAiUsageLog(entry);
      };

      let finalProposal: Awaited<ReturnType<typeof buildDualEngineProposal>>['finalProposal'];
      let analyzerMode: 'ai' | 'statistical';
      let aiFallbackReason: string | null;
      try {
        ({ finalProposal, analyzerMode, aiFallbackReason } = await buildDualEngineProposal(
          aiConfig,
          { version: currentStrategy.version, config: currentStrategy.config },
          analytics,
          verifiedCases,
          { focusNote: body.focusNote, transport: resolveAiTransport(c, deps, isManagedCall), signal: c.req.raw.signal }
        ));
        if (c.req.raw.signal.aborted) {
          if (aiConfig && aiConfig.provider !== 'local-rule') {
            recordUsageOnce({
              userId: ownerId,
              configId: aiConfig.id,
              configName: aiConfig.name,
              isManaged: isManagedCall,
              action: 'optimize',
              provider: aiConfig.provider,
              model: aiConfig.model,
              status: 'aborted',
              latencyMs: Date.now() - startedMs,
              errorMessage: '客户端已断开，策略优化中止'
            });
          }
          throw new HttpStatusError(499, '请求已取消', 'REQUEST_ABORTED');
        }
        if (aiConfig && aiConfig.provider !== 'local-rule') {
          if (analyzerMode === 'ai') {
            recordUsageOnce({
              userId: ownerId,
              configId: aiConfig.id,
              configName: aiConfig.name,
              isManaged: isManagedCall,
              action: 'optimize',
              provider: aiConfig.provider,
              model: aiConfig.model,
              status: 'ok',
              latencyMs: Date.now() - startedMs
            });
          } else if (aiFallbackReason) {
            recordUsageOnce({
              userId: ownerId,
              configId: aiConfig.id,
              configName: aiConfig.name,
              isManaged: isManagedCall,
              action: 'optimize',
              provider: aiConfig.provider,
              model: aiConfig.model,
              status: 'error',
              latencyMs: Date.now() - startedMs,
              errorMessage: sanitizeSecretText(aiFallbackReason).slice(0, 500)
            });
          }
        }
      } finally {
        if (aiConfig && aiConfig.provider !== 'local-rule' && !usageLogged && isManagedCall) {
          recordUsageOnce({
            userId: ownerId,
            configId: aiConfig.id,
            configName: aiConfig.name,
            isManaged: isManagedCall,
            action: 'optimize',
            provider: aiConfig.provider,
            model: aiConfig.model,
            status: 'error',
            latencyMs: Date.now() - startedMs,
            errorMessage: '策略优化调用未正常完成'
          });
        }
        releaseSlot();
      }

      const createdRun = deps.db.strategies.createOptimizationRun({
        ownerId,
        triggerType: body.triggerType,
        analyzerMode,
        scopeType: 'self',
        sampleCount: verifiedCases.length,
        metrics: {
          totalReadings: analytics.totalReadings,
          verifiedCount: analytics.verifiedCount,
          accuracyRate: analytics.accuracyRate,
          targetedIssues: finalProposal.targetedIssues,
          warnings: finalProposal.warnings,
          clampedFields: finalProposal.clampedFields,
          changeSummary: finalProposal.changeSummary,
          aiFallbackReason: aiFallbackReason ? sanitizeSecretText(aiFallbackReason).slice(0, 500) : aiFallbackReason
        },
        diagnosisMarkdown: finalProposal.diagnosisMarkdown,
        proposedConfig: finalProposal.proposedConfig,
        diff: finalProposal.diff,
        rationale: finalProposal.rationale,
        evidenceChartIds: finalProposal.evidenceChartIds,
        status: 'proposed'
      });

      if (body.apply && finalProposal.diff.length > 0) {
        const applied = deps.db.strategies.applyPersonalProposal(ownerId, createdRun.id);
        return c.json({
          ok: true,
          run: applied.run,
          appliedStrategy: applied.appliedStrategy,
          warnings: finalProposal.warnings,
          clampedFields: finalProposal.clampedFields,
          analyzerMode
        });
      }

      return c.json({
        ok: true,
        run: createdRun,
        appliedStrategy: null,
        warnings: finalProposal.warnings,
        clampedFields: finalProposal.clampedFields,
        analyzerMode
      });
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/optimizations/{id}/apply',
      tags: ['Strategies'],
      summary: 'Apply a proposed strategy optimization and activate the new version',
      request: { params: z.object({ id: z.coerce.number().int().positive() }) },
      responses: {
        200: { description: 'Applied strategy', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    (c) => {
      const { id } = c.req.valid('param');
      const ownerId = c.get('ownerId');
      const res = deps.db.strategies.applyPersonalProposal(ownerId, id);
      return c.json({ ok: true, ...res, versions: deps.db.strategies.listStrategies(ownerId) });
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/optimizations/{id}/rollback',
      tags: ['Strategies'],
      summary: 'Rollback an applied personal strategy optimization to its parent version',
      request: { params: z.object({ id: z.coerce.number().int().positive() }) },
      responses: {
        200: { description: 'Rollback result', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    (c) => {
      const { id } = c.req.valid('param');
      const ownerId = c.get('ownerId');
      const res = deps.db.strategies.rollbackPersonalProposal(ownerId, id);
      if (c.get('authUser') && res.changed) {
        writeRequestAudit(c, deps.db, {
          action: 'strategy.proposal_rollback',
          targetType: 'optimization_run',
          targetId: String(id),
          detail: { restoredVersion: res.activeStrategy.version }
        });
      }
      return c.json({ ok: true, ...res, versions: deps.db.strategies.listStrategies(ownerId) });
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/optimizations/{id}/reject',
      tags: ['Strategies'],
      summary: 'Reject a proposed strategy optimization',
      request: { params: z.object({ id: z.coerce.number().int().positive() }) },
      responses: {
        200: { description: 'Rejected proposal', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    (c) => {
      const { id } = c.req.valid('param');
      const res = deps.db.strategies.rejectPersonalProposal(c.get('ownerId'), id);
      return c.json({ ok: true, ...res });
    }
  );

  return app;
}
