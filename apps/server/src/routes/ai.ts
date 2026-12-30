/**
 * `/api/v1/ai/*` routes: personal & managed AI config resolution, connectivity probe, model discovery,
 * Hono `streamSSE` streaming interpretation & locked-chartId follow-ups, daily quota + concurrency guard, and usage logs.
 */
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { streamSSE } from 'hono/streaming';
import type { ChartResult } from '@yijing/core';
import {
  buildDirectReadingMessages,
  callAiCompletion,
  computeContextBudget,
  CONTEXT_WINDOW_PRESETS,
  fetchProviderModels,
  PROVIDER_PRESETS,
  REASONING_EFFORT_PRESETS,
  sanitizeSecretText,
  streamAiCompletion,
  testAiConnection,
  normalizeAiRuntimeConfig,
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
  reserveManagedAiSlot,
  resolveAiTransport,
  withNonEmptyProbeResult,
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
      if (body.baseUrl) {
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
        200: { description: 'Connectivity test result', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } },
        429: { description: 'Managed AI quota or concurrency exceeded', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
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
        if (target && !target.isManaged && (body.provider || body.baseUrl !== undefined || body.model !== undefined || body.apiKey)) {
          const overlayBase = (body.provider ?? target.provider) as AiRuntimeConfig['provider'];
          const overlayProtocol = (PROVIDER_PRESETS[overlayBase] ?? PROVIDER_PRESETS.custom).protocol;
          // 与 ai-repo 持久化口径一致：仅同端点才允许沿用已存密钥，跨端点且未提供新明文密钥时置空，防止旧密钥被转发到新地址
          const nextBaseUrl = body.baseUrl !== undefined ? body.baseUrl : target.baseUrl;
          const nextApiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
          if (nextApiKey.startsWith('enc:v1:')) {
            throw new HttpStatusError(400, 'API Key 不能为密文格式，请填写明文密钥');
          }
          const hasPlainIncomingKey = Boolean(nextApiKey) && !nextApiKey.includes('****') && !/^\*+$/.test(nextApiKey);
          const sameEndpoint = overlayBase === target.provider && nextBaseUrl === target.baseUrl;
          target = normalizeAiRuntimeConfig({
            ...target,
            provider: overlayBase,
            protocol: overlayProtocol,
            baseUrl: nextBaseUrl,
            model: body.model !== undefined ? body.model : target.model,
            apiKey: hasPlainIncomingKey ? nextApiKey : (sameEndpoint ? target.apiKey : '')
          });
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

      if (target && target.baseUrl) {
        if (target.isManaged) {
          await assertAllowedManagedAiUpstreamUrl(target.baseUrl, true);
        } else {
          await assertAllowedAiUpstreamUrl(c, deps, target.baseUrl, true);
        }
      }
      const isManagedTest = Boolean(target && target.isManaged);
      let releaseSlot: () => void = () => undefined;
      if (isManagedTest) {
        const slot = reserveManagedAiSlot(c, deps, ownerId, role);
        if (!slot.ok) return c.json(slot.error, 429);
        releaseSlot = slot.release;
      }
      const probeStartMs = Date.now();
      try {
        const result = withNonEmptyProbeResult(await testAiConnection(target, { transport: resolveAiTransport(c, deps, Boolean(target?.isManaged)), signal: c.req.raw.signal }));
        if (isManagedTest && target) {
          deps.db.ai.recordAiUsageLog({
            userId: ownerId,
            configId: target.id,
            configName: target.name,
            isManaged: true,
            action: 'test',
            provider: target.provider,
            model: target.model,
            status: c.req.raw.signal.aborted ? 'aborted' : (result.ok ? 'ok' : 'error'),
            latencyMs: Date.now() - probeStartMs,
            errorMessage: result.ok ? '' : sanitizeSecretText(result.error || '').slice(0, 500)
          });
        }
        return c.json(result);
      } finally {
        releaseSlot();
      }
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
                apiKey: z.string().optional(),
                model: z.string().optional()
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
      let target = body.id
        ? deps.db.ai.resolveActiveRuntimeConfig(ownerId, role, body.id)
        : (body.provider || body.baseUrl
          ? { provider: body.provider || 'custom', baseUrl: body.baseUrl || '', apiKey: body.apiKey || '' }
          : deps.db.ai.resolveActiveRuntimeConfig(ownerId, role));
      if (target && body.id && 'isManaged' in target && !target.isManaged && (body.provider || body.baseUrl !== undefined || body.model !== undefined || body.apiKey)) {
        const overlayBase = (body.provider ?? target.provider) as AiRuntimeConfig['provider'];
        const overlayProtocol = (PROVIDER_PRESETS[overlayBase] ?? PROVIDER_PRESETS.custom).protocol;
        // 与 ai-repo 持久化口径一致：仅同端点才允许沿用已存密钥，跨端点且未提供新明文密钥时置空，防止旧密钥被转发到新地址
        const nextBaseUrl = body.baseUrl !== undefined ? body.baseUrl : target.baseUrl;
        const nextApiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
        if (nextApiKey.startsWith('enc:v1:')) {
          throw new HttpStatusError(400, 'API Key 不能为密文格式，请填写明文密钥');
        }
        const hasPlainIncomingKey = Boolean(nextApiKey) && !nextApiKey.includes('****') && !/^\*+$/.test(nextApiKey);
        const sameEndpoint = overlayBase === target.provider && nextBaseUrl === target.baseUrl;
        target = normalizeAiRuntimeConfig({
          ...target,
          provider: overlayBase,
          protocol: overlayProtocol,
          baseUrl: nextBaseUrl,
          model: body.model !== undefined ? body.model : target.model,
          apiKey: hasPlainIncomingKey ? nextApiKey : (sameEndpoint ? target.apiKey : '')
        });
      }
      if (target && 'isManaged' in target && target.isManaged) {
        throw new HttpStatusError(403, '统一托管 AI 通道不支持普通用户拉取上游模型列表');
      }
      if (target && target.baseUrl) {
        await assertAllowedAiUpstreamUrl(c, deps, target.baseUrl, true);
      }
      const result = await fetchProviderModels(target, { transport: resolveAiTransport(c, deps, false), signal: c.req.raw.signal });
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
    if (!resolvedTarget) {
      throw new HttpStatusError(400, '尚未配置并激活外部 AI 服务；请先前往设置配置 AI 模型或选择管理员托管渠道', 'AI_NOT_CONFIGURED');
    }
    const preset = PROVIDER_PRESETS[resolvedTarget.provider] || PROVIDER_PRESETS.custom;
    if (preset.requiresApiKey && !resolvedTarget.apiKey) {
      throw new HttpStatusError(400, `当前激活的 AI 服务（${resolvedTarget.name}）尚未填写 API Key`);
    }

    const isManagedCall = Boolean(resolvedTarget.isManaged);
    if (resolvedTarget.baseUrl) {
      if (isManagedCall) {
        await assertAllowedManagedAiUpstreamUrl(resolvedTarget.baseUrl, true);
      } else {
        await assertAllowedAiUpstreamUrl(c, deps, resolvedTarget.baseUrl, true);
      }
    }

    // Reserve daily quota + in-flight concurrency slot for managed calls (admins exempt)
    let releaseSlot: () => void = () => undefined;
    let usageLogged = false;
    const recordUsageOnce = (entry: Parameters<typeof deps.db.ai.recordAiUsageLog>[0]) => {
      if (usageLogged) return;
      usageLogged = true;
      deps.db.ai.recordAiUsageLog(entry);
    };

    if (isManagedCall) {
      const slot = reserveManagedAiSlot(c, deps, ownerId, role);
      if (!slot.ok) return c.json(slot.error, 429);
      releaseSlot = slot.release;
    }

    let estimatedPromptTokens = 1;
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
      const contextWindow = resolvedTarget.contextWindow || 1048576;
      const reasoningEffort = resolvedTarget.reasoningEffort || 'auto';
      const budget = computeContextBudget(contextWindow);

      const recentCases = deps.db.readings.listRecentVerifiedCases(ownerId, 30);
      const relatedCases: RelatedVerifiedCase[] = recentCases
        .filter((item) => item.chartId !== activeChart.chartId && item.mode === activeChart.mode)
        .slice(0, budget.maxRelatedCases);

      const prompt = buildDirectReadingMessages(activeChart, activeStrategy, {
        history: detail.interpretations,
        followUpQuestion: params.followUpQuestion || '',
        relatedCases,
        contextWindow
      });
      const usageAction = params.followUpQuestion?.trim() ? 'followup' : 'interpret';
      const promptChars = prompt.systemPrompt.length
        + prompt.messages.reduce((total, message) => total + String(message.content || '').length, 0);
      estimatedPromptTokens = Math.max(1, Math.ceil(promptChars / 4));

      const persistAndFormat = (
        replyText: string,
        provider: string,
        model: string,
        usage: { promptTokens?: number | null; completionTokens?: number | null; totalTokens?: number | null; reasoningTokens?: number | null } | null
      ) => {
        if (!String(replyText || '').trim()) {
          throw new Error('AI 服务返回空内容');
        }
        const trimmedQ = String(params.followUpQuestion || '').trim();
        let savedUser: ReturnType<typeof deps.db.readings.saveInterpretation> | null = null;
        if (trimmedQ) {
          savedUser = deps.db.readings.saveInterpretation(ownerId, {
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
        recordUsageOnce({
          userId: ownerId,
          configId: resolvedTarget.id,
          configName: resolvedTarget.name || '',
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
        return {
          chartId: activeChart.chartId,
          interpretation: replyText,
          interpretationRecord: { ...savedAssistant, strategyVersion: activeStrategy.version },
          userInterpretationRecord: savedUser ? { ...savedUser, strategyVersion: activeStrategy.version } : null,
          provider,
          model,
          latencyMs,
          isManaged: isManagedCall,
          usage,
          managedQuota: deps.db.ai.getManagedAiQuotaStatus(ownerId, role)
        };
      };

      if (params.stream) {
        return streamSSE(c, async (stream) => {
          const abortController = new AbortController();
          stream.onAbort(() => abortController.abort());
          const onRequestAbort = () => abortController.abort();
          c.req.raw.signal.addEventListener('abort', onRequestAbort, { once: true });
          if (c.req.raw.signal.aborted) abortController.abort();

          let writeChain = Promise.resolve();
          let pendingWrites = 0;
          const MAX_PENDING_SSE_WRITES = 128;
          const enqueueWrite = (fn: () => Promise<void>): Promise<void> => {
            if (abortController.signal.aborted) return writeChain;
            if (pendingWrites >= MAX_PENDING_SSE_WRITES) {
              abortController.abort();
              return writeChain;
            }
            pendingWrites += 1;
            writeChain = writeChain
              .then(async () => {
                if (!abortController.signal.aborted) await fn();
              })
              .catch(() => {
                abortController.abort();
              })
              .finally(() => {
                pendingWrites = Math.max(0, pendingWrites - 1);
              });
            return writeChain;
          };
          const writeEvent = (ev: AiSseEvent): Promise<void> =>
            enqueueWrite(() => stream.writeSSE({ event: ev.type, data: JSON.stringify(ev) }));
          // Comment keep-alive frames are ignored by all four client SSE parsers (they filter `data:` lines).
          const heartbeat = setInterval(() => {
            void enqueueWrite(async () => {
              await stream.write(': ping\n\n');
            });
          }, 15_000);
          heartbeat.unref?.();
          let streamedText = '';
          let upstreamStarted = false;

          try {
            await writeEvent({
              type: 'meta',
              chartId: activeChart.chartId,
              strategy: { id: activeStrategy.id, version: activeStrategy.version, name: activeStrategy.name },
              isManaged: isManagedCall,
              provider: resolvedTarget.provider,
              model: resolvedTarget.model,
              contextWindow,
              reasoningEffort,
              aiStatus: deps.db.ai.buildAiStatus(ownerId, role)
            });

            upstreamStarted = true;
            const res = await streamAiCompletion(resolvedTarget, {
              systemPrompt: prompt.systemPrompt,
              messages: prompt.messages,
              reasoningEffort,
              signal: abortController.signal,
              transport: resolveAiTransport(c, deps, isManagedCall),
              onEvent: (ev) => {
                if (ev.type === 'delta') streamedText += ev.text;
                writeEvent(ev);
              }
            });
            await writeChain;
            if (abortController.signal.aborted) return;
            const donePayload = persistAndFormat(res.text, res.provider, res.model, res.usage);
            await writeEvent({ type: 'done', ...donePayload });
          } catch (err) {
            await writeChain;
            if (!abortController.signal.aborted) {
              const msg = sanitizeSecretText(err instanceof Error ? err.message : String(err)).slice(0, 500);
              if (upstreamStarted && resolvedTarget) {
                recordUsageOnce({
                  userId: ownerId,
                  configId: resolvedTarget.id,
                  configName: resolvedTarget.name,
                  isManaged: isManagedCall,
                  action: usageAction,
                  provider: resolvedTarget.provider,
                  model: resolvedTarget.model,
                  status: 'error',
                  latencyMs: Date.now() - startedMs,
                  promptTokens: estimatedPromptTokens,
                  completionTokens: streamedText ? Math.ceil(streamedText.length / 4) : 0,
                  totalTokens: estimatedPromptTokens + (streamedText ? Math.ceil(streamedText.length / 4) : 0),
                  errorMessage: msg
                });
              }
              await writeEvent({ type: 'error', error: msg });
            }
          } finally {
            clearInterval(heartbeat);
            c.req.raw.signal.removeEventListener('abort', onRequestAbort);
            await writeChain;
            if (upstreamStarted && resolvedTarget && !usageLogged) {
              const aborted = abortController.signal.aborted;
              const completionTokens = streamedText ? Math.ceil(streamedText.length / 4) : 0;
              recordUsageOnce({
                userId: ownerId,
                configId: resolvedTarget.id,
                configName: resolvedTarget.name,
                isManaged: isManagedCall,
                action: usageAction,
                provider: resolvedTarget.provider,
                model: resolvedTarget.model,
                status: aborted ? 'aborted' : 'error',
                latencyMs: Date.now() - startedMs,
                promptTokens: estimatedPromptTokens,
                completionTokens,
                totalTokens: estimatedPromptTokens + completionTokens,
                errorMessage: aborted ? '客户端已断开，流式响应中止' : '流式调用未正常完成'
              });
            }
            releaseSlot();
          }
        });
      }

      // Synchronous JSON response
      try {
        const res = await callAiCompletion(resolvedTarget, {
          systemPrompt: prompt.systemPrompt,
          messages: prompt.messages,
          reasoningEffort,
          signal: c.req.raw.signal,
          transport: resolveAiTransport(c, deps, isManagedCall)
        });
        if (c.req.raw.signal.aborted) {
          throw new Error('请求已取消');
        }
        const payload = persistAndFormat(res.text, res.provider, res.model, res.usage);
        return c.json({ ok: true, ...payload, history: deps.db.readings.listInterpretations(ownerId, activeChart.chartId) });
      } catch (err) {
        const aborted = c.req.raw.signal.aborted;
        const msg = aborted ? '请求已取消' : sanitizeSecretText(err instanceof Error ? err.message : String(err)).slice(0, 500);
        if (resolvedTarget) {
          recordUsageOnce({
            userId: ownerId,
            configId: resolvedTarget.id,
            configName: resolvedTarget.name,
            isManaged: isManagedCall,
            action: usageAction,
            provider: resolvedTarget.provider,
            model: resolvedTarget.model,
            status: aborted ? 'aborted' : 'error',
            latencyMs: Date.now() - startedMs,
            promptTokens: estimatedPromptTokens,
            completionTokens: 0,
            totalTokens: estimatedPromptTokens,
            errorMessage: aborted ? '客户端已断开，非流式请求中止' : msg
          });
        }
        if (aborted) throw new HttpStatusError(499, '请求已取消', 'REQUEST_ABORTED');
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
        stream: body.stream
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
        stream: body.stream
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
