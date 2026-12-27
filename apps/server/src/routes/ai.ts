/**
 * `/api/v1/ai/*` routes: personal & managed AI config resolution, connectivity probe, model discovery,
 * Hono `streamSSE` streaming interpretation & locked-chartId follow-ups, daily quota + concurrency guard, and usage logs.
 */
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { streamSSE } from 'hono/streaming';
import type { ChartResult } from '@yijing/core';
import {
  buildDirectReadingMessages,
  buildLocalRuleInterpretation,
  callAiCompletion,
  computeContextBudget,
  CONTEXT_WINDOW_PRESETS,
  fetchProviderModels,
  PROVIDER_PRESETS,
  REASONING_EFFORT_PRESETS,
  sanitizeSecretText,
  streamAiCompletion,
  testAiConnection,
  type AiRuntimeConfig,
  type RelatedVerifiedCase
} from '@yijing/ai';
import {
  AiConfigUpsertRequestSchema,
  FollowUpRequestSchema,
  InterpretRequestSchema,
  type AiSseEvent
} from '@yijing/contracts';
import { HttpStatusError } from '../security/ssrf.js';
import {
  assertAllowedAiUpstreamUrl,
  assertAllowedManagedAiUpstreamUrl,
  type AppEnv,
  type AppRuntimeDeps
} from '../middleware/context.js';

/**
 * Mount `/api/v1/ai/*` OpenAPI routes.
 *
 * @param deps Shared server runtime dependencies.
 * @returns Configured `OpenAPIHono` router.
 */
export function createAiRoutes(deps: AppRuntimeDeps): OpenAPIHono<AppEnv> {
  const app = new OpenAPIHono<AppEnv>();

  const buildConfigsResponse = (ownerId: string, role?: 'user' | 'admin' | null) => ({
    ok: true,
    items: deps.db.ai.listUserAiConfigs(ownerId, role),
    aiStatus: deps.db.ai.buildAiStatus(ownerId, role),
    aiPolicy: deps.db.ai.getAiPolicy(),
    managedQuota: deps.db.ai.getManagedAiQuotaStatus(ownerId, role),
    presets: PROVIDER_PRESETS,
    contextWindowPresets: CONTEXT_WINDOW_PRESETS,
    reasoningEffortPresets: REASONING_EFFORT_PRESETS
  });

  app.openapi(
    createRoute({
      method: 'get',
      path: '/configs',
      tags: ['AI'],
      summary: 'List personal + eligible managed AI configs (secrets masked, managed baseUrl hidden)',
      responses: {
        200: { description: 'AI config list and quota status', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    (c) => c.json(buildConfigsResponse(c.get('ownerId'), c.get('authUser')?.role))
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/configs',
      tags: ['AI'],
      summary: 'Create or update a personal AI configuration (AES-256-GCM encrypted at rest)',
      request: { body: { content: { 'application/json': { schema: AiConfigUpsertRequestSchema } } } },
      responses: {
        200: { description: 'Saved personal AI config', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    async (c) => {
      const ownerId = c.get('ownerId');
      const role = c.get('authUser')?.role;
      if (deps.db.ai.isForceManaged(ownerId, role)) {
        throw new HttpStatusError(403, '管理员当前已启用统一托管模式，暂不允许自行配置个人 AI 服务', 'CUSTOM_AI_DISABLED');
      }
      const body = c.req.valid('json');
      if (body.provider !== 'local-rule' && body.baseUrl) {
        await assertAllowedAiUpstreamUrl(c, deps, body.baseUrl, false);
      }
      const config = deps.db.ai.upsertPersonalAiConfig(ownerId, body);
      return c.json({ ...buildConfigsResponse(ownerId, role), config });
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/configs/{id}/activate',
      tags: ['AI'],
      summary: 'Activate a personal AI config or select an eligible managed AI channel',
      request: { params: z.object({ id: z.coerce.number().int().positive() }) },
      responses: {
        200: { description: 'Activated AI config', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    (c) => {
      const { id } = c.req.valid('param');
      const ownerId = c.get('ownerId');
      const role = c.get('authUser')?.role;
      const config = deps.db.ai.activateUserAiConfig(ownerId, id, role);
      return c.json({ ...buildConfigsResponse(ownerId, role), config });
    }
  );

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/configs/{id}',
      tags: ['AI'],
      summary: 'Soft-delete a personal AI config (managed configs cannot be deleted by users)',
      request: { params: z.object({ id: z.coerce.number().int().positive() }) },
      responses: {
        200: { description: 'Deleted AI config', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    (c) => {
      const { id } = c.req.valid('param');
      const ownerId = c.get('ownerId');
      const res = deps.db.ai.deletePersonalAiConfig(ownerId, id);
      if (!res.deleted) throw new HttpStatusError(404, `未找到 AI 配置 ID: ${id}`);
      return c.json({ ...buildConfigsResponse(ownerId, c.get('authUser')?.role), ...res });
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/test',
      tags: ['AI'],
      summary: 'Probe AI provider connectivity (SSRF checked for personal URLs)',
      request: {
        body: {
          content: {
            'application/json': {
              schema: z.object({
                id: z.number().int().positive().optional(),
                provider: z.string().optional(),
                baseUrl: z.string().optional(),
                apiKey: z.string().optional(),
                model: z.string().optional()
              })
            }
          }
        }
      },
      responses: {
        200: { description: 'Connectivity test result', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    async (c) => {
      const body = c.req.valid('json');
      const ownerId = c.get('ownerId');
      const role = c.get('authUser')?.role;
      const forceManaged = deps.db.ai.isForceManaged(ownerId, role);

      let target: AiRuntimeConfig | null = null;
      if (body.id) {
        target = deps.db.ai.resolveActiveRuntimeConfig(ownerId, role, body.id);
        if (!target && deps.db.ai.getGlobalAiConfigById(body.id)) {
          throw new HttpStatusError(403, '无权访问该托管 AI 配置或该服务已停用');
        }
        if (forceManaged && target && !target.isManaged) {
          throw new HttpStatusError(403, '管理员当前已启用统一托管模式，暂不允许测试个人 AI 配置', 'CUSTOM_AI_DISABLED');
        }
      } else if (body.provider || body.baseUrl || body.model) {
        if (forceManaged) throw new HttpStatusError(403, '管理员当前已启用统一托管模式，暂不允许测试自定义 AI 配置', 'CUSTOM_AI_DISABLED');
        target = {
          id: null,
          name: 'draft',
          provider: (body.provider || 'custom') as AiRuntimeConfig['provider'],
          protocol: (PROVIDER_PRESETS[(body.provider || 'custom') as keyof typeof PROVIDER_PRESETS] ?? PROVIDER_PRESETS.custom).protocol,
          baseUrl: body.baseUrl || '',
          apiKey: body.apiKey || '',
          model: body.model || '',
          contextWindow: 1048576,
          reasoningEffort: 'auto',
          isActive: false,
          isGlobal: false,
          isManaged: false,
          source: 'personal'
        };
      } else {
        target = deps.db.ai.resolveActiveRuntimeConfig(ownerId, role);
      }

      if (target && target.provider !== 'local-rule' && target.baseUrl) {
        if (target.isManaged) {
          await assertAllowedManagedAiUpstreamUrl(target.baseUrl, true);
        } else {
          await assertAllowedAiUpstreamUrl(c, deps, target.baseUrl, true);
        }
      }
      const result = await testAiConnection(target, { transport: deps.aiTransport });
      return c.json(result);
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/models',
      tags: ['AI'],
      summary: 'Fetch upstream models list (forbidden on managed channels)',
      request: {
        body: {
          content: {
            'application/json': {
              schema: z.object({
                id: z.number().int().positive().optional(),
                provider: z.string().optional(),
                baseUrl: z.string().optional(),
                apiKey: z.string().optional()
              })
            }
          }
        }
      },
      responses: {
        200: { description: 'Models discovery result', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    async (c) => {
      const body = c.req.valid('json');
      const ownerId = c.get('ownerId');
      const role = c.get('authUser')?.role;
      if (deps.db.ai.isForceManaged(ownerId, role)) {
        throw new HttpStatusError(403, '管理员当前已启用统一托管模式，暂不允许拉取自定义模型列表', 'CUSTOM_AI_DISABLED');
      }
      if (body.id && deps.db.ai.getGlobalAiConfigById(body.id)) {
        throw new HttpStatusError(403, '统一托管 AI 通道不支持普通用户拉取上游模型列表');
      }
      const target = body.id
        ? deps.db.ai.resolveActiveRuntimeConfig(ownerId, role, body.id)
        : (body.provider || body.baseUrl
          ? { provider: body.provider || 'custom', baseUrl: body.baseUrl || '', apiKey: body.apiKey || '' }
          : deps.db.ai.resolveActiveRuntimeConfig(ownerId, role));
      if (target && 'isManaged' in target && target.isManaged) {
        throw new HttpStatusError(403, '统一托管 AI 通道不支持普通用户拉取上游模型列表');
      }
      if (target && target.provider !== 'local-rule' && target.baseUrl) {
        await assertAllowedAiUpstreamUrl(c, deps, target.baseUrl, true);
      }
      const result = await fetchProviderModels(target, { transport: deps.aiTransport });
      return c.json(result);
    }
  );

  // Shared core execution for both `/interpret` and `/followup`
  const executeInterpret = async (
    c: Parameters<Parameters<typeof app.openapi>[1]>[0],
    params: {
      chartId?: string;
      chart?: Record<string, unknown>;
      followUpQuestion?: string;
      aiConfigId?: number;
      stream: boolean;
      allowLocalFallback: boolean;
    }
  ) => {
    const startedMs = Date.now();
    const ownerId = c.get('ownerId');
    const role = c.get('authUser')?.role;
    const forceManaged = deps.db.ai.isForceManaged(ownerId, role);

    if (params.aiConfigId) {
      const found = deps.db.ai.getUserAiConfigById(ownerId, params.aiConfigId, role, false);
      if (!found && deps.db.ai.getGlobalAiConfigById(params.aiConfigId)) {
        throw new HttpStatusError(403, '无权使用该托管 AI 配置或该服务已停用');
      }
      if (forceManaged && found && !found.isManaged) {
        throw new HttpStatusError(403, '管理员当前已启用统一托管模式，暂不允许使用个人 AI 配置', 'CUSTOM_AI_DISABLED');
      }
    }

    const resolvedTarget = deps.db.ai.resolveActiveRuntimeConfig(ownerId, role, params.aiConfigId);
    const useLocal = resolvedTarget?.provider === 'local-rule' || (!resolvedTarget && params.allowLocalFallback);
    if (!resolvedTarget && !params.allowLocalFallback) {
      throw new HttpStatusError(400, '尚未配置并激活外部 AI 服务；请先配置 AI 服务或开启本地正统规则推演', 'AI_NOT_CONFIGURED');
    }
    if (!useLocal && resolvedTarget) {
      const preset = PROVIDER_PRESETS[resolvedTarget.provider] || PROVIDER_PRESETS.custom;
      if (preset.requiresApiKey && !resolvedTarget.apiKey) {
        throw new HttpStatusError(400, `当前激活的 AI 服务（${resolvedTarget.name}）尚未填写 API Key`);
      }
    }

    const isManagedCall = Boolean(!useLocal && resolvedTarget?.isManaged);
    if (!useLocal && resolvedTarget?.baseUrl) {
      if (isManagedCall) {
        await assertAllowedManagedAiUpstreamUrl(resolvedTarget.baseUrl, true);
      } else {
        await assertAllowedAiUpstreamUrl(c, deps, resolvedTarget.baseUrl, true);
      }
    }

    // Reserve daily quota + in-flight concurrency slot for managed calls (admins exempt)
    let reservedSlot = false;
    const releaseSlot = () => {
      if (!reservedSlot) return;
      reservedSlot = false;
      const next = (deps.inFlightManagedCalls.get(ownerId) || 0) - 1;
      if (next > 0) deps.inFlightManagedCalls.set(ownerId, next);
      else deps.inFlightManagedCalls.delete(ownerId);
    };

    const aiPolicy = deps.db.ai.getAiPolicy();
    if (isManagedCall && role !== 'admin' && aiPolicy.dailyLimitPerUser > 0) {
      const quota = deps.db.ai.getManagedAiQuotaStatus(ownerId, role);
      const inFlight = deps.inFlightManagedCalls.get(ownerId) || 0;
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

    try {
      const targetId = params.chartId || (typeof params.chart?.chartId === 'string' ? params.chart.chartId : undefined);
      let detail = targetId ? deps.db.readings.getReading(ownerId, targetId) : null;
      if (!detail) {
        if (!params.chart || typeof params.chart.chartId !== 'string') {
          throw new HttpStatusError(404, '未找到对应卦盘记录，且未提供可入库的排盘数据');
        }
        deps.db.readings.saveReading(ownerId, params.chart as unknown as ChartResult);
        detail = deps.db.readings.getReading(ownerId, params.chart.chartId);
      }
      if (!detail) throw new HttpStatusError(404, '未找到对应卦盘记录');

      const activeChart = detail.chart as unknown as ChartResult;
      const activeStrategy = deps.db.strategies.getActiveStrategy(ownerId);
      const contextWindow = useLocal ? 1048576 : (resolvedTarget?.contextWindow || 1048576);
      const reasoningEffort = useLocal ? 'off' : (resolvedTarget?.reasoningEffort || 'auto');
      const budget = computeContextBudget(contextWindow);

      const analytics = deps.db.readings.getVerificationAnalytics(ownerId);
      const relatedCases: RelatedVerifiedCase[] = analytics.recentVerifiedCases
        .filter((item) => item.chartId !== activeChart.chartId && (item.categoryId === activeChart.category?.id || item.mode === activeChart.mode))
        .slice(0, budget.maxRelatedCases);

      const prompt = buildDirectReadingMessages(activeChart, activeStrategy, {
        history: detail.interpretations,
        followUpQuestion: params.followUpQuestion || '',
        relatedCases,
        contextWindow
      });
      const usageAction = params.followUpQuestion?.trim() ? 'followup' : 'interpret';

      const persistAndFormat = (
        replyText: string,
        provider: string,
        model: string,
        usage: { promptTokens?: number | null; completionTokens?: number | null; totalTokens?: number | null; reasoningTokens?: number | null } | null,
        usedFallback: boolean
      ) => {
        const trimmedQ = String(params.followUpQuestion || '').trim();
        if (trimmedQ) {
          deps.db.readings.saveInterpretation(ownerId, {
            chartId: activeChart.chartId,
            role: 'user',
            content: trimmedQ,
            providerName: provider,
            model,
            strategyVersionId: activeStrategy.id
          });
        }
        const savedAssistant = deps.db.readings.saveInterpretation(ownerId, {
          chartId: activeChart.chartId,
          role: 'assistant',
          content: replyText,
          providerName: provider,
          model,
          strategyVersionId: activeStrategy.id,
          promptSnapshot: JSON.stringify({
            messageCount: prompt.messages.length,
            relatedCaseCount: relatedCases.length,
            contextWindow,
            reasoningEffort
          }),
          usage
        });
        const latencyMs = Date.now() - startedMs;
        if (!usedFallback) {
          deps.db.ai.recordAiUsageLog({
            userId: ownerId,
            configId: resolvedTarget?.id ?? null,
            configName: resolvedTarget?.name || '',
            isManaged: isManagedCall,
            action: usageAction,
            provider,
            model,
            status: 'ok',
            latencyMs,
            promptTokens: usage?.promptTokens ?? null,
            completionTokens: usage?.completionTokens ?? null,
            totalTokens: usage?.totalTokens ?? null
          });
        }
        return {
          chartId: activeChart.chartId,
          interpretation: replyText,
          interpretationRecord: savedAssistant,
          provider,
          model,
          latencyMs,
          usedFallback,
          isManaged: isManagedCall && !usedFallback,
          usage,
          managedQuota: deps.db.ai.getManagedAiQuotaStatus(ownerId, role)
        };
      };

      if (params.stream) {
        return streamSSE(c, async (stream) => {
          const abortController = new AbortController();
          stream.onAbort(() => abortController.abort());

          let writeChain = Promise.resolve();
          const writeEvent = (ev: AiSseEvent): Promise<void> => {
            writeChain = writeChain
              .then(async () => {
                if (!abortController.signal.aborted) {
                  await stream.writeSSE({ event: ev.type, data: JSON.stringify(ev) });
                }
              })
              .catch(() => undefined);
            return writeChain;
          };

          try {
            await writeEvent({
              type: 'meta',
              chartId: activeChart.chartId,
              strategy: { id: activeStrategy.id, version: activeStrategy.version, name: activeStrategy.name },
              isManaged: isManagedCall,
              provider: useLocal ? 'local-rule' : resolvedTarget!.provider,
              model: useLocal ? 'classical-rule-engine' : resolvedTarget!.model,
              contextWindow,
              reasoningEffort,
              aiStatus: deps.db.ai.buildAiStatus(ownerId, role)
            });

            if (useLocal) {
              const text = buildLocalRuleInterpretation(activeChart, activeStrategy, {
                followUpQuestion: params.followUpQuestion,
                appliedGuidelines: prompt.appliedGuidelines
              });
              for (let i = 0; i < text.length; i += 64) {
                if (abortController.signal.aborted) return;
                await writeEvent({ type: 'delta', text: text.slice(i, i + 64) });
              }
              const donePayload = persistAndFormat(text, 'local-rule', 'classical-rule-engine', null, true);
              await writeEvent({ type: 'done', ...donePayload });
            } else {
              const res = await streamAiCompletion(resolvedTarget!, {
                systemPrompt: prompt.systemPrompt,
                messages: prompt.messages,
                reasoningEffort,
                signal: abortController.signal,
                transport: deps.aiTransport,
                onEvent: (ev) => {
                  writeEvent(ev);
                }
              });
              await writeChain;
              if (abortController.signal.aborted) return;
              const donePayload = persistAndFormat(res.text, res.provider, res.model, res.usage, false);
              await writeEvent({ type: 'done', ...donePayload });
            }
          } catch (err) {
            await writeChain;
            if (!abortController.signal.aborted) {
              const msg = sanitizeSecretText(err instanceof Error ? err.message : String(err)).slice(0, 500);
              if (!useLocal && resolvedTarget) {
                deps.db.ai.recordAiUsageLog({
                  userId: ownerId,
                  configId: resolvedTarget.id,
                  configName: resolvedTarget.name,
                  isManaged: isManagedCall,
                  action: usageAction,
                  provider: resolvedTarget.provider,
                  model: resolvedTarget.model,
                  status: 'error',
                  latencyMs: Date.now() - startedMs,
                  errorMessage: msg
                });
              }
              await writeEvent({ type: 'error', error: msg });
            }
          } finally {
            await writeChain;
            releaseSlot();
          }
        });
      }

      // Synchronous JSON response
      try {
        if (useLocal) {
          const text = buildLocalRuleInterpretation(activeChart, activeStrategy, {
            followUpQuestion: params.followUpQuestion,
            appliedGuidelines: prompt.appliedGuidelines
          });
          const payload = persistAndFormat(text, 'local-rule', 'classical-rule-engine', null, true);
          return c.json({ ok: true, ...payload, history: deps.db.readings.listInterpretations(ownerId, activeChart.chartId) });
        }
        const res = await callAiCompletion(resolvedTarget!, {
          systemPrompt: prompt.systemPrompt,
          messages: prompt.messages,
          reasoningEffort,
          transport: deps.aiTransport
        });
        const payload = persistAndFormat(res.text, res.provider, res.model, res.usage, false);
        return c.json({ ok: true, ...payload, history: deps.db.readings.listInterpretations(ownerId, activeChart.chartId) });
      } catch (err) {
        const msg = sanitizeSecretText(err instanceof Error ? err.message : String(err)).slice(0, 500);
        if (!useLocal && resolvedTarget) {
          deps.db.ai.recordAiUsageLog({
            userId: ownerId,
            configId: resolvedTarget.id,
            configName: resolvedTarget.name,
            isManaged: isManagedCall,
            action: usageAction,
            provider: resolvedTarget.provider,
            model: resolvedTarget.model,
            status: 'error',
            latencyMs: Date.now() - startedMs,
            errorMessage: msg
          });
        }
        throw new HttpStatusError(502, msg);
      } finally {
        releaseSlot();
      }
    } catch (err) {
      releaseSlot();
      throw err;
    }
  };

  app.openapi(
    createRoute({
      method: 'post',
      path: '/interpret',
      tags: ['AI'],
      summary: 'Interpret a reading (streaming Hono SSE or synchronous JSON) with quota & concurrency guard',
      request: { body: { content: { 'application/json': { schema: InterpretRequestSchema } } } },
      responses: {
        200: {
          description: 'SSE event stream or JSON reading result',
          content: {
            'application/json': { schema: z.any().openapi({ type: 'object' }) },
            'text/event-stream': { schema: z.string() }
          }
        },
        429: {
          description: 'Managed AI daily quota exceeded',
          content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } }
        }
      }
    }),
    async (c) => {
      const body = c.req.valid('json');
      return executeInterpret(c, {
        chartId: body.chartId,
        chart: body.chart,
        followUpQuestion: body.followUpQuestion,
        aiConfigId: body.aiConfigId,
        stream: body.stream,
        allowLocalFallback: body.allowLocalFallback
      });
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/followup',
      tags: ['AI'],
      summary: 'Ask a follow-up question locked to an existing chartId',
      request: { body: { content: { 'application/json': { schema: FollowUpRequestSchema } } } },
      responses: {
        200: {
          description: 'SSE event stream or JSON follow-up result',
          content: {
            'application/json': { schema: z.any().openapi({ type: 'object' }) },
            'text/event-stream': { schema: z.string() }
          }
        },
        429: {
          description: 'Managed AI daily quota exceeded',
          content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } }
        }
      }
    }),
    async (c) => {
      const body = c.req.valid('json');
      return executeInterpret(c, {
        chartId: body.chartId,
        followUpQuestion: body.question,
        aiConfigId: body.aiConfigId,
        stream: body.stream,
        allowLocalFallback: body.allowLocalFallback
      });
    }
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/usage',
      tags: ['AI'],
      summary: 'List personal AI invocation logs and daily managed quota status',
      request: { query: z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }) },
      responses: {
        200: { description: 'AI usage logs', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    (c) => {
      const { limit } = c.req.valid('query');
      const ownerId = c.get('ownerId');
      return c.json({
        ok: true,
        items: deps.db.ai.listUserAiUsageLogs(ownerId, limit),
        managedQuota: deps.db.ai.getManagedAiQuotaStatus(ownerId, c.get('authUser')?.role)
      });
    }
  );

  return app;
}
