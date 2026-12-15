/**
 * @fileoverview AI 服务配置、流式/同步直接解卦与个人策略演进版本路由处理器。
 */
import { sanitizeSecretText } from '../db/schema.mjs';
import {
  computeStrategyDiff,
  DEFAULT_STRATEGY_CONFIG,
  IMMUTABLE_LAWS,
  STRATEGY_BOUNDS,
  validateAndClampStrategyPatch
} from '../ai/strategy-schema.mjs';
import {
  CONTEXT_WINDOW_PRESETS,
  PROVIDER_PRESETS,
  REASONING_EFFORT_PRESETS,
  fetchProviderModels,
  resolveActiveAiConfig,
  testAiConnection
} from '../ai/provider.mjs';
import { interpretReading } from '../ai/interpreter.mjs';
import {
  applyOptimizationProposal,
  createManualStrategyProposal,
  rejectOptimizationProposal,
  rollbackOptimizationProposal,
  runStrategyOptimization
} from '../ai/optimizer.mjs';

/**
 * 向 SSE 响应流写入单条命名事件帧。
 *
 * @param {import('node:http').ServerResponse} res HTTP 响应对象
 * @param {string} event 事件名（meta / delta / done / error）
 * @param {object} data 事件载荷对象
 */
function sendSseEvent(res, event, data) {
  if (!res.writableEnded) {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }
}

/**
 * 从不同大模型协议返回的 usage 对象中提取统一的输入、输出与总 token 数。
 *
 * @param {object|null|undefined} usage 上游模型用量对象
 * @returns {{ promptTokens: number|null, completionTokens: number|null, totalTokens: number|null }} 规范化 token 统计
 */
function extractUsageTokens(usage) {
  if (!usage || typeof usage !== 'object') {
    return { promptTokens: null, completionTokens: null, totalTokens: null };
  }
  const p = usage.prompt_tokens ?? usage.input_tokens ?? usage.promptTokenCount;
  const c = usage.completion_tokens ?? usage.output_tokens ?? usage.candidatesTokenCount;
  const t = usage.total_tokens ?? usage.totalTokenCount;
  const promptTokens = Number.isFinite(Number(p)) ? Math.round(Number(p)) : null;
  const completionTokens = Number.isFinite(Number(c)) ? Math.round(Number(c)) : null;
  const totalTokens = Number.isFinite(Number(t))
    ? Math.round(Number(t))
    : (promptTokens !== null && completionTokens !== null ? promptTokens + completionTokens : null);
  return { promptTokens, completionTokens, totalTokens };
}

/**
 * 合并本地个人 AI 配置与远端云端托管 AI 配置（桌面连远端模式专用），保证全局至多 1 条配置处于激活态且不泄露远端凭据。
 *
 * @param {object} scopedDb 本地租户数据库句柄
 * @param {object} remoteData 远端 GET /api/ai/configs 返回数据
 * @param {object|null} remoteUser 远端已连接账号信息
 * @param {(db: object) => object} buildAiStatus 汇总本地 AI 状态回调
 * @returns {{ items: Array<object>, aiStatus: object, aiPolicy: object, managedQuota: object }} 合并后的配置列表与状态
 */
export function mergeRemoteManagedAiView(scopedDb, remoteData, remoteUser, buildAiStatus) {
  const remotePolicy = remoteData?.aiPolicy || scopedDb.getAiPolicy();
  const managedQuota = remoteData?.managedQuota || scopedDb.getManagedAiQuotaStatus();
  const remoteForceManaged = remoteUser?.role !== 'admin' && remotePolicy.allowUserCustomAi === false;
  const localPersonal = scopedDb.listPrivateAiConfigs().map((c) => ({
    ...c,
    isGlobal: false,
    isManaged: false,
    readOnly: false
  }));
  const activePersonal = remoteForceManaged ? null : (localPersonal.find((c) => c.isActive) || null);
  const rawRemoteManaged = (Array.isArray(remoteData?.items) ? remoteData.items : [])
    .filter((c) => c && (c.isManaged || c.isGlobal))
    .map((c) => ({
      id: Number(c.id),
      name: String(c.name || ''),
      provider: String(c.provider || 'custom'),
      baseUrl: '',
      apiKey: '',
      hasApiKey: Boolean(c.hasApiKey),
      model: String(c.model || ''),
      contextWindow: Number(c.contextWindow || 1048576),
      reasoningEffort: String(c.reasoningEffort || 'auto'),
      description: String(c.description || ''),
      isActive: Boolean(c.isActive),
      isDefaultManaged: Boolean(c.isDefaultManaged),
      isGlobal: true,
      isManaged: true,
      readOnly: true,
      remoteManaged: true,
      managedScopeLabel: String(c.managedScopeLabel || '全员托管'),
      createdAt: c.createdAt,
      updatedAt: c.updatedAt
    }));

  let activeRemoteManaged = null;
  if (!activePersonal && rawRemoteManaged.length > 0) {
    activeRemoteManaged = rawRemoteManaged.find((c) => c.isActive)
      || rawRemoteManaged.find((c) => c.isDefaultManaged)
      || rawRemoteManaged[0];
  }

  const mergedPersonal = localPersonal.map((c) => ({
    ...c,
    isActive: Boolean(activePersonal && c.id === activePersonal.id)
  }));
  const mergedManaged = rawRemoteManaged.map((c) => ({
    ...c,
    isActive: Boolean(activeRemoteManaged && c.id === activeRemoteManaged.id)
  }));

  let aiStatus;
  if (activePersonal) {
    aiStatus = {
      ...buildAiStatus(scopedDb),
      allowUserCustomAi: Boolean(remotePolicy.allowUserCustomAi),
      managedQuota
    };
  } else if (activeRemoteManaged) {
    const preset = PROVIDER_PRESETS[activeRemoteManaged.provider] || PROVIDER_PRESETS.custom;
    const isLocalRule = activeRemoteManaged.provider === 'local-rule';
    const configured = !isLocalRule && (!preset.requiresApiKey || Boolean(activeRemoteManaged.hasApiKey));
    aiStatus = {
      configured,
      provider: activeRemoteManaged.provider,
      model: activeRemoteManaged.model,
      name: activeRemoteManaged.name,
      id: activeRemoteManaged.id,
      isLocalRule,
      contextWindow: activeRemoteManaged.contextWindow,
      reasoningEffort: activeRemoteManaged.reasoningEffort,
      source: 'managed',
      isManaged: true,
      remoteManaged: true,
      allowUserCustomAi: Boolean(remotePolicy.allowUserCustomAi),
      managedQuota
    };
  } else {
    aiStatus = {
      ...buildAiStatus(scopedDb),
      allowUserCustomAi: Boolean(remotePolicy.allowUserCustomAi),
      managedQuota
    };
  }

  return {
    items: [...mergedPersonal, ...mergedManaged],
    aiStatus,
    aiPolicy: remotePolicy,
    managedQuota
  };
}

/**
 * 处理 `/api/ai/*` 与 `/api/strategy/*` 相关接口请求。
 *
 * @param {object} ctx 请求路由上下文
 * @returns {Promise<boolean>} 命中本模块路由并已发送响应时返回 true，否则返回 false
 */
export async function handleAiStrategyRoutes(ctx) {
  const {
    req,
    res,
    url,
    method,
    pathname,
    db,
    scopedDb,
    ownerId,
    authUser,
    baseHeaders,
    rateLimitHeaders,
    replyJson,
    parseJsonBody,
    writeAudit,
    assertAllowedAiUrl,
    activeStreams,
    inFlightManagedCalls,
    buildAiStatus,
    getDesktopRemoteSync,
    fetchRemoteJsonSafe
  } = ctx;

  const buildUserAiResponse = async (extra = {}) => {
    const remoteSync = getDesktopRemoteSync();
    if (remoteSync) {
      const remoteRes = await fetchRemoteJsonSafe(remoteSync, '/api/ai/configs', { timeoutMs: 5000 });
      if (remoteRes?.ok && remoteRes.data) {
        const merged = mergeRemoteManagedAiView(scopedDb, remoteRes.data, remoteSync.user, buildAiStatus);
        return {
          ...extra,
          items: merged.items,
          configs: merged.items,
          aiStatus: merged.aiStatus,
          aiPolicy: merged.aiPolicy,
          managedQuota: merged.managedQuota
        };
      }
    }
    const items = scopedDb.listAiConfigs();
    return {
      ...extra,
      items,
      configs: items,
      aiStatus: buildAiStatus(scopedDb),
      aiPolicy: db.getAiPolicy(),
      managedQuota: scopedDb.getManagedAiQuotaStatus()
    };
  };

  if (method === 'GET' && pathname === '/api/ai/configs') {
    const payload = await buildUserAiResponse({
      presets: PROVIDER_PRESETS,
      aiPresets: {
        contextWindows: CONTEXT_WINDOW_PRESETS,
        reasoningEfforts: REASONING_EFFORT_PRESETS
      }
    });
    replyJson(200, payload);
    return true;
  }

  if (method === 'POST' && pathname === '/api/ai/configs') {
    if (scopedDb.isForceManaged()) {
      replyJson(403, { error: '管理员当前已启用统一托管模式，暂不允许自行配置个人 AI 服务', code: 'CUSTOM_AI_DISABLED' });
      return true;
    }
    const body = await parseJsonBody();
    delete body.ownerId;
    if (body?.provider !== 'local-rule' && body?.baseUrl) {
      await assertAllowedAiUrl(body.baseUrl, { requireDnsResolution: false });
    }
    const config = scopedDb.upsertAiConfig(body);
    replyJson(200, await buildUserAiResponse({ config }));
    return true;
  }

  const aiActivateMatch = pathname.match(/^\/api\/ai\/configs\/(\d+)\/activate$/);
  if (method === 'POST' && aiActivateMatch) {
    const body = await parseJsonBody();
    const remoteSync = body?.remoteManaged === true ? getDesktopRemoteSync() : null;
    if (remoteSync) {
      scopedDb.deactivatePersonalAiConfigs();
      const remoteRes = await fetchRemoteJsonSafe(remoteSync, `/api/ai/configs/${aiActivateMatch[1]}/activate`, {
        method: 'POST',
        bodyObj: {},
        timeoutMs: 10000
      });
      if (!remoteRes) {
        replyJson(502, { error: '无法连接远端服务器，请检查网络连接' });
        return true;
      }
      if (!remoteRes.ok) {
        replyJson(remoteRes.status, remoteRes.data || { error: `远端激活失败 (HTTP ${remoteRes.status})` });
        return true;
      }
      const merged = mergeRemoteManagedAiView(scopedDb, remoteRes.data, remoteSync.user, buildAiStatus);
      replyJson(200, {
        config: remoteRes.data?.config ? { ...remoteRes.data.config, baseUrl: '', apiKey: '', remoteManaged: true } : null,
        items: merged.items,
        aiStatus: merged.aiStatus,
        aiPolicy: merged.aiPolicy,
        managedQuota: merged.managedQuota
      });
      return true;
    }
    const config = scopedDb.activateAiConfig(Number(aiActivateMatch[1]));
    replyJson(200, await buildUserAiResponse({ config }));
    return true;
  }

  const aiDeleteMatch = pathname.match(/^\/api\/ai\/configs\/(\d+)$/);
  if (method === 'DELETE' && aiDeleteMatch) {
    const result = scopedDb.deleteAiConfig(Number(aiDeleteMatch[1]));
    if (!result.deleted) {
      replyJson(404, { error: `未找到 AI 配置 ID: ${aiDeleteMatch[1]}` });
      return true;
    }
    replyJson(200, await buildUserAiResponse(result));
    return true;
  }

  if (method === 'POST' && pathname === '/api/ai/models') {
    const body = await parseJsonBody();
    if (body?.remoteManaged === true) {
      replyJson(403, { error: '统一托管 AI 通道不支持普通用户拉取上游模型列表' });
      return true;
    }
    if (scopedDb.isForceManaged()) {
      replyJson(403, { error: '管理员当前已启用统一托管模式，暂不允许拉取自定义模型列表', code: 'CUSTOM_AI_DISABLED' });
      return true;
    }
    const refId = body?.id ?? body?.configId;
    if (refId && db.getGlobalAiConfigById(refId)) {
      replyJson(403, { error: '统一托管 AI 通道不支持普通用户拉取上游模型列表' });
      return true;
    }
    const hasOverride = body && (refId || body.provider || body.baseUrl || body.apiKey || body.name);
    const overrideTarget = hasOverride
      ? (refId && !(body.provider || body.baseUrl || body.apiKey)
        ? refId
        : { ...body, id: refId })
      : undefined;
    const targetConfig = resolveActiveAiConfig(scopedDb, overrideTarget);
    if (targetConfig && (targetConfig.isManaged || targetConfig.isGlobal)) {
      replyJson(403, { error: '统一托管 AI 通道不支持普通用户拉取上游模型列表' });
      return true;
    }
    if (targetConfig && targetConfig.provider !== 'local-rule' && targetConfig.baseUrl) {
      await assertAllowedAiUrl(targetConfig.baseUrl, { requireDnsResolution: true });
    }
    const result = await fetchProviderModels(targetConfig);
    replyJson(200, result);
    return true;
  }

  if (method === 'POST' && pathname === '/api/ai/test') {
    const body = await parseJsonBody();
    const remoteSync = body?.remoteManaged === true ? getDesktopRemoteSync() : null;
    if (remoteSync) {
      const remoteRes = await fetchRemoteJsonSafe(remoteSync, '/api/ai/test', {
        method: 'POST',
        bodyObj: { id: body.id ?? body.configId },
        timeoutMs: 25000
      });
      if (!remoteRes) {
        replyJson(502, { ok: false, error: '无法连接远端服务器，请检查网络连接' });
        return true;
      }
      replyJson(remoteRes.status, remoteRes.data);
      return true;
    }
    const refId = body?.id ?? body?.configId;
    const forceManaged = scopedDb.isForceManaged();
    if (refId) {
      const scopedFound = scopedDb.getAiConfigById(refId);
      if (!scopedFound && db.getGlobalAiConfigById(refId)) {
        replyJson(403, { error: '无权访问该托管 AI 配置或该服务已停用' });
        return true;
      }
      if (forceManaged && scopedFound && !scopedFound.isManaged && !scopedFound.isGlobal) {
        replyJson(403, { error: '管理员当前已启用统一托管模式，暂不允许测试个人 AI 配置', code: 'CUSTOM_AI_DISABLED' });
        return true;
      }
    } else if (forceManaged && body && (body.provider || body.baseUrl || body.apiKey || body.model)) {
      replyJson(403, { error: '管理员当前已启用统一托管模式，暂不允许测试自定义 AI 配置', code: 'CUSTOM_AI_DISABLED' });
      return true;
    }
    const hasOverride = body && (refId || body.provider || body.baseUrl || body.model || body.name);
    const overrideTarget = hasOverride
      ? (refId ? (body.provider || body.baseUrl || body.model ? { ...body, id: refId } : refId) : body)
      : undefined;
    const targetConfig = resolveActiveAiConfig(scopedDb, overrideTarget);
    if (targetConfig && !targetConfig.isManaged && !targetConfig.isGlobal && targetConfig.provider !== 'local-rule' && targetConfig.baseUrl) {
      await assertAllowedAiUrl(targetConfig.baseUrl, { requireDnsResolution: true });
    }
    const result = await testAiConnection(targetConfig);
    replyJson(200, result);
    return true;
  }

  if (method === 'POST' && pathname === '/api/ai/interpret') {
    const body = await parseJsonBody();
    const remoteSync = getDesktopRemoteSync();
    const hasLocalActive = Boolean(scopedDb.getActiveAiConfig());
    const shouldProxyRemoteInterpret = Boolean(
      remoteSync && (
        body.remoteManaged === true
        || (!hasLocalActive && !body.aiConfig && !body.aiConfigId)
      )
    );
    if (shouldProxyRemoteInterpret) {
      const localReading = !body.chart && body.chartId ? scopedDb.getReading(body.chartId) : null;
      const proxyBody = {
        chartId: body.chartId,
        chart: body.chart || localReading?.chart,
        followUpQuestion: body.followUpQuestion || '',
        stream: body.stream === true,
        allowLocalFallback: Boolean(body.allowLocalFallback),
        ...(body.remoteManaged === true && (body.aiConfigId || body.aiConfig?.id)
          ? { aiConfigId: body.aiConfigId ?? body.aiConfig.id }
          : {})
      };
      const persistRemoteInterpretLocally = (donePayload) => {
        const targetChartId = donePayload?.chartId || proxyBody.chartId;
        if (!targetChartId || !scopedDb.getReading(targetChartId)) return;
        const existingIds = new Set(scopedDb.listInterpretations(targetChartId).map((i) => i.clientUid).filter(Boolean));
        const followUp = String(proxyBody.followUpQuestion || '').trim();
        if (followUp && Array.isArray(donePayload.history)) {
          for (const item of donePayload.history) {
            if (item?.clientUid && !existingIds.has(item.clientUid)) {
              scopedDb.saveInterpretation({
                chartId: targetChartId,
                role: item.role,
                content: item.content,
                providerName: item.providerName || '',
                model: item.model || '',
                strategyVersionId: null,
                promptSnapshot: item.promptSnapshot ?? null,
                usage: item.usage ?? null,
                clientUid: item.clientUid
              });
              existingIds.add(item.clientUid);
            }
          }
        } else if (donePayload.interpretationRecord?.clientUid && !existingIds.has(donePayload.interpretationRecord.clientUid)) {
          const rec = donePayload.interpretationRecord;
          scopedDb.saveInterpretation({
            chartId: targetChartId,
            role: rec.role || 'assistant',
            content: rec.content,
            providerName: rec.providerName || donePayload.provider || '',
            model: rec.model || donePayload.model || '',
            strategyVersionId: null,
            promptSnapshot: rec.promptSnapshot ?? null,
            usage: rec.usage ?? null,
            clientUid: rec.clientUid
          });
        }
      };

      const abortController = new AbortController();
      const timeoutSignal = AbortSignal.timeout(120000);
      const signal = AbortSignal.any([timeoutSignal, abortController.signal]);
      let remoteRes;
      try {
        remoteRes = await fetch(`${remoteSync.remoteUrl.replace(/\/+$/, '')}/api/ai/interpret`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: body.stream === true ? 'text/event-stream' : 'application/json',
            Authorization: `Bearer ${remoteSync.authToken}`
          },
          body: JSON.stringify(proxyBody),
          redirect: 'error',
          signal
        });
      } catch (err) {
        if (!body.allowLocalFallback) {
          replyJson(502, { error: `无法连接远端托管 AI 服务: ${sanitizeSecretText(err.message)}` });
          return true;
        }
        remoteRes = null;
      }

      if (remoteRes) {
        if (!remoteRes.ok) {
          const rawText = await remoteRes.text();
          const trimmed = rawText.trim();
          const errData = trimmed.startsWith('{') ? JSON.parse(rawText) : { error: sanitizeSecretText(trimmed) || `远端解卦失败 (HTTP ${remoteRes.status})` };
          replyJson(remoteRes.status, errData);
          return true;
        }
        if (body.stream === true) {
          res.writeHead(200, {
            ...baseHeaders,
            ...rateLimitHeaders,
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no'
          });
          const streamEntry = { res, abortController };
          activeStreams.add(streamEntry);
          const handleClientAbort = () => {
            if (!res.writableEnded) abortController.abort();
          };
          req.on('aborted', handleClientAbort);
          res.on('close', handleClientAbort);
          const reader = remoteRes.body.getReader();
          const decoder = new TextDecoder('utf-8');
          let sseBuf = '';
          let currentEvent = '';
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (!res.writableEnded) res.write(value);
              sseBuf += decoder.decode(value, { stream: true });
              const lines = sseBuf.split(/\r?\n/);
              sseBuf = lines.pop() ?? '';
              for (const line of lines) {
                if (line.startsWith('event:')) currentEvent = line.slice(6).trim();
                else if (line.startsWith('data:') && currentEvent === 'done') {
                  try {
                    persistRemoteInterpretLocally(JSON.parse(line.slice(5).trim()));
                  } catch {
                    // 忽略半截流式分片解析错误
                  }
                } else if (!line.trim()) {
                  currentEvent = '';
                }
              }
            }
          } catch (err) {
            if (!abortController.signal.aborted && err?.name !== 'AbortError') {
              sendSseEvent(res, 'error', { error: sanitizeSecretText(err.message || '远端流式解卦中断') });
            }
          } finally {
            activeStreams.delete(streamEntry);
            req.off('aborted', handleClientAbort);
            res.off('close', handleClientAbort);
            if (!res.writableEnded) res.end();
          }
          return true;
        }
        const remoteData = await remoteRes.json();
        persistRemoteInterpretLocally(remoteData);
        replyJson(200, remoteData);
        return true;
      }
    }

    const forceManaged = scopedDb.isForceManaged();
    if (forceManaged) {
      if (body.aiConfig && typeof body.aiConfig === 'object') {
        replyJson(403, { error: '管理员当前已启用统一托管模式，暂不允许传入自定义 AI 配置', code: 'CUSTOM_AI_DISABLED' });
        return true;
      }
      if (body.aiConfigId) {
        const target = scopedDb.getAiConfigById(body.aiConfigId);
        if (target && !target.isManaged && !target.isGlobal) {
          replyJson(403, { error: '管理员当前已启用统一托管模式，暂不允许使用个人 AI 配置', code: 'CUSTOM_AI_DISABLED' });
          return true;
        }
      }
    }
    if (body.aiConfigId && !scopedDb.getAiConfigById(body.aiConfigId) && db.getGlobalAiConfigById(body.aiConfigId)) {
      replyJson(403, { error: '无权使用该托管 AI 配置或该服务已停用' });
      return true;
    }

    const aiConfigOverride = body.aiConfigId ?? body.aiConfig;
    const resolvedTarget = resolveActiveAiConfig(scopedDb, aiConfigOverride);
    const isManagedCall = Boolean(
      resolvedTarget
      && (resolvedTarget.isManaged || resolvedTarget.isGlobal || resolvedTarget.source === 'managed')
      && resolvedTarget.provider !== 'local-rule'
    );
    if (!isManagedCall && resolvedTarget && resolvedTarget.provider !== 'local-rule' && resolvedTarget.baseUrl) {
      await assertAllowedAiUrl(resolvedTarget.baseUrl, { requireDnsResolution: true });
    }
    const aiPolicy = db.getAiPolicy();
    let reservedManagedSlot = false;
    const releaseManagedSlot = () => {
      if (!reservedManagedSlot) return;
      reservedManagedSlot = false;
      const next = (inFlightManagedCalls.get(ownerId) || 0) - 1;
      if (next > 0) inFlightManagedCalls.set(ownerId, next);
      else inFlightManagedCalls.delete(ownerId);
    };
    if (isManagedCall && authUser?.role !== 'admin' && aiPolicy.dailyLimitPerUser > 0) {
      const quota = scopedDb.getManagedAiQuotaStatus();
      const inFlight = inFlightManagedCalls.get(ownerId) || 0;
      if (quota.dailyLimit > 0 && (quota.usedToday + inFlight) >= quota.dailyLimit) {
        replyJson(429, {
          code: 'MANAGED_AI_QUOTA_EXCEEDED',
          quota: { ...quota, remaining: Math.max(0, quota.dailyLimit - quota.usedToday) },
          error: `今日统一托管 AI 额度已用完（${quota.usedToday}/${quota.dailyLimit}），请明日再试`
        });
        return true;
      }
      inFlightManagedCalls.set(ownerId, inFlight + 1);
      reservedManagedSlot = true;
    }

    const usageAction = String(body.followUpQuestion || '').trim() ? 'followup' : 'interpret';
    const formatInterpretResult = (resObj) => ({
      ...resObj,
      isManaged: isManagedCall && !resObj.usedFallback,
      managedQuota: scopedDb.getManagedAiQuotaStatus(),
      interpretationRecord: resObj.interpretation,
      interpretation: typeof resObj.interpretation === 'object' && resObj.interpretation
        ? resObj.interpretation.content
        : String(resObj.interpretation || '')
    });
    const logInterpretSuccess = (resObj) => {
      if (resObj.usedFallback) return;
      const tokens = extractUsageTokens(resObj.interpretation?.usage);
      db.recordAiUsageLog({
        userId: ownerId,
        configId: resolvedTarget?.id ?? null,
        configName: resolvedTarget?.name || '',
        isManaged: isManagedCall,
        action: usageAction,
        provider: resObj.provider || resolvedTarget?.provider || '',
        model: resObj.model || resolvedTarget?.model || '',
        status: 'ok',
        latencyMs: resObj.latencyMs || 0,
        ...tokens,
        errorMessage: ''
      });
    };
    const logInterpretError = (startedMs, err) => {
      if (!resolvedTarget || resolvedTarget.provider === 'local-rule') return;
      db.recordAiUsageLog({
        userId: ownerId,
        configId: resolvedTarget.id ?? null,
        configName: resolvedTarget.name || '',
        isManaged: isManagedCall,
        action: usageAction,
        provider: resolvedTarget.provider || '',
        model: resolvedTarget.model || '',
        status: 'error',
        latencyMs: Date.now() - startedMs,
        errorMessage: err?.message || 'AI 解卦失败'
      });
    };

    const startedMs = Date.now();
    if (body.stream === true) {
      res.writeHead(200, {
        ...baseHeaders,
        ...rateLimitHeaders,
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
      });
      const abortController = new AbortController();
      const streamEntry = { res, abortController };
      activeStreams.add(streamEntry);
      const handleClientAbort = () => {
        if (!res.writableEnded) {
          abortController.abort();
        }
      };
      req.on('aborted', handleClientAbort);
      res.on('close', handleClientAbort);

      const activeStrategy = scopedDb.getActiveStrategy();
      const aiStatus = buildAiStatus(scopedDb);
      sendSseEvent(res, 'meta', {
        chartId: body.chartId || body.chart?.chartId || null,
        strategy: activeStrategy
          ? { id: activeStrategy.id, version: activeStrategy.version, name: activeStrategy.name }
          : null,
        aiStatus,
        isManaged: isManagedCall,
        provider: resolvedTarget?.provider || 'local-rule',
        model: resolvedTarget?.model || 'classical-rule-engine',
        contextWindow: resolvedTarget?.contextWindow ?? 1048576,
        reasoningEffort: resolvedTarget?.reasoningEffort ?? 'off'
      });
      try {
        const result = await interpretReading(scopedDb, {
          chartId: body.chartId,
          chart: body.chart,
          followUpQuestion: body.followUpQuestion || '',
          aiConfigOverride,
          allowLocalFallback: Boolean(body.allowLocalFallback),
          stream: true,
          signal: abortController.signal,
          onDelta: (text) => sendSseEvent(res, 'delta', { text })
        });
        logInterpretSuccess(result);
        if (!abortController.signal.aborted) {
          sendSseEvent(res, 'done', formatInterpretResult(result));
        }
      } catch (err) {
        if (!abortController.signal.aborted && err?.name !== 'AbortError') {
          logInterpretError(startedMs, err);
          sendSseEvent(res, 'error', { error: sanitizeSecretText(err.message || 'AI 流式解卦失败') });
        }
      } finally {
        releaseManagedSlot();
        activeStreams.delete(streamEntry);
        req.off('aborted', handleClientAbort);
        res.off('close', handleClientAbort);
        if (!res.writableEnded) res.end();
      }
      return true;
    }

    let result;
    try {
      result = await interpretReading(scopedDb, {
        chartId: body.chartId,
        chart: body.chart,
        followUpQuestion: body.followUpQuestion || '',
        aiConfigOverride,
        allowLocalFallback: Boolean(body.allowLocalFallback),
        stream: false
      });
      logInterpretSuccess(result);
    } catch (err) {
      logInterpretError(startedMs, err);
      err.message = sanitizeSecretText(err.message || 'AI 解卦失败');
      throw err;
    } finally {
      releaseManagedSlot();
    }
    replyJson(200, formatInterpretResult(result));
    return true;
  }

  // 策略版本管控与基于本地验卦反馈的 AI 自优化 API
  if (method === 'GET' && pathname === '/api/strategy/current') {
    replyJson(200, {
      strategy: scopedDb.getActiveStrategy(),
      immutableLaws: IMMUTABLE_LAWS,
      bounds: STRATEGY_BOUNDS,
      defaultConfig: DEFAULT_STRATEGY_CONFIG
    });
    return true;
  }

  if (method === 'PUT' && pathname === '/api/strategy/current') {
    const body = await parseJsonBody();
    const current = scopedDb.getActiveStrategy();
    const patchObj = body.patch || body.config || body;
    const validated = validateAndClampStrategyPatch(current.config, patchObj);
    const diff = computeStrategyDiff(current.config, validated.config);
    if (diff.length === 0) {
      replyJson(200, {
        strategy: current,
        diff,
        warnings: validated.warnings,
        clampedFields: validated.clampedFields,
        unchanged: true
      });
      return true;
    }
    const created = scopedDb.createStrategyVersion({
      name: body.name || `手工微调策略 v${Math.max(...scopedDb.listStrategies().map((s) => s.version), 0) + 1}`,
      config: validated.config,
      changeSummary: body.changeSummary || `手工调整 ${diff.length} 项策略参数`,
      rationale: body.rationale || '用户基于本地使用与验卦体验手工微调策略配置',
      evidenceChartIds: Array.isArray(body.evidenceChartIds) ? body.evidenceChartIds : [],
      createdBy: 'user',
      parentVersionId: current.id,
      activate: true
    });
    let proposalRun = null;
    if (body.recordProposal === true) {
      proposalRun = scopedDb.createOptimizationRun({
        triggerType: 'manual_tune',
        analyzerMode: 'manual',
        scopeType: 'self',
        sampleCount: 0,
        metrics: {
          changeSummary: created.changeSummary,
          customName: created.name,
          warnings: validated.warnings,
          clampedFields: validated.clampedFields,
          baseStrategyVersion: current.version
        },
        diagnosisMarkdown: `## 个人手动策略微调（v${current.version} → v${created.version}）\n\n- **变更项数**：${diff.length} 项\n- **调整说明**：${created.rationale}`,
        proposedConfig: validated.config,
        diff,
        rationale: created.rationale,
        evidenceChartIds: created.evidenceChartIds,
        appliedStrategyId: created.id,
        status: 'applied',
        resolvedAt: new Date().toISOString()
      });
    }
    if (authUser) {
      writeAudit({
        action: 'strategy.manual_tune',
        targetType: 'strategy',
        targetId: String(created.id),
        detail: { version: created.version, diffCount: diff.length, proposalId: proposalRun?.id ?? null }
      });
    }
    replyJson(200, {
      strategy: created,
      run: proposalRun,
      diff,
      warnings: validated.warnings,
      clampedFields: validated.clampedFields,
      unchanged: false,
      versions: scopedDb.listStrategies()
    });
    return true;
  }

  if (method === 'GET' && pathname === '/api/strategy/versions') {
    const versions = scopedDb.listStrategies();
    replyJson(200, { items: versions, versions, activeStrategy: scopedDb.getActiveStrategy() });
    return true;
  }

  const stratActivateMatch = pathname.match(/^\/api\/strategy\/versions\/(\d+)\/activate$/);
  if (method === 'POST' && stratActivateMatch) {
    const strategy = scopedDb.activateStrategyVersion(Number(stratActivateMatch[1]));
    const versions = scopedDb.listStrategies();
    replyJson(200, { strategy, versions });
    return true;
  }

  if (method === 'GET' && pathname === '/api/strategy/optimizations') {
    const result = scopedDb.queryOptimizationRuns({
      search: url.searchParams.get('search') || '',
      status: url.searchParams.get('status') || '',
      analyzerMode: url.searchParams.get('analyzerMode') || '',
      limit: url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : 50,
      offset: url.searchParams.get('offset') ? Number(url.searchParams.get('offset')) : 0
    });
    replyJson(200, { items: result.items, runs: result.items, total: result.total, statusCounts: result.statusCounts });
    return true;
  }

  if (method === 'POST' && pathname === '/api/strategy/manual') {
    const body = await parseJsonBody();
    const result = createManualStrategyProposal(scopedDb, {
      patch: body.patch,
      config: body.config,
      name: body.name || '',
      changeSummary: body.changeSummary || '',
      rationale: body.rationale || '',
      apply: Boolean(body.apply)
    });
    if (authUser && result.ok) {
      writeAudit({
        action: 'strategy.manual_tune',
        targetType: 'optimization_run',
        targetId: result.run ? String(result.run.id) : null,
        detail: { apply: Boolean(body.apply), diffCount: result.diff.length }
      });
    }
    replyJson(200, { ...result, versions: scopedDb.listStrategies() });
    return true;
  }

  if (method === 'POST' && pathname === '/api/strategy/optimize') {
    const body = await parseJsonBody();
    if (scopedDb.isForceManaged() && body.aiConfig && typeof body.aiConfig === 'object') {
      replyJson(403, { error: '管理员当前已启用统一托管模式，暂不允许传入自定义 AI 配置', code: 'CUSTOM_AI_DISABLED' });
      return true;
    }
    if (body.preferAi !== false) {
      const optTarget = resolveActiveAiConfig(scopedDb, body.aiConfigId ?? body.aiConfig);
      if (optTarget && !optTarget.isManaged && !optTarget.isGlobal && optTarget.provider !== 'local-rule' && optTarget.baseUrl) {
        await assertAllowedAiUrl(optTarget.baseUrl, { requireDnsResolution: true });
      }
    }
    const result = await runStrategyOptimization(scopedDb, {
      triggerType: body.triggerType || 'manual',
      apply: Boolean(body.apply),
      preferAi: body.preferAi !== false,
      focusNote: body.focusNote || '',
      aiConfigOverride: body.aiConfigId ?? body.aiConfig
    });
    replyJson(200, result);
    return true;
  }

  const optApplyMatch = pathname.match(/^\/api\/strategy\/optimizations\/(\d+)\/apply$/);
  if (method === 'POST' && optApplyMatch) {
    const result = applyOptimizationProposal(scopedDb, Number(optApplyMatch[1]));
    replyJson(200, { ...result, versions: scopedDb.listStrategies() });
    return true;
  }

  const optRollbackMatch = pathname.match(/^\/api\/strategy\/optimizations\/(\d+)\/rollback$/);
  if (method === 'POST' && optRollbackMatch) {
    const runId = Number(optRollbackMatch[1]);
    const result = rollbackOptimizationProposal(scopedDb, runId);
    if (authUser && result.changed) {
      writeAudit({
        action: 'strategy.proposal_rollback',
        targetType: 'optimization_run',
        targetId: String(runId),
        detail: { restoredVersion: result.activeStrategy?.version ?? null }
      });
    }
    replyJson(200, { ok: true, ...result });
    return true;
  }

  const optRejectMatch = pathname.match(/^\/api\/strategy\/optimizations\/(\d+)\/reject$/);
  if (method === 'POST' && optRejectMatch) {
    replyJson(200, rejectOptimizationProposal(scopedDb, Number(optRejectMatch[1])));
    return true;
  }

  return false;
}
