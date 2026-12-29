/**
 * 跨端宿主共享层：查询串编码、管理后台 `HostAdminApi` 统一工厂、在线 SSE 落库与离线 AI 回退状态机。
 * 仅依赖 `@yijing/contracts` 与宿主接口类型，不引入 React / `@yijing/ai` / `@yijing/sync` 运行时依赖。
 */
import type {
  AccessCodeRecord,
  AccessCodeSessionRecord,
  AdminAiProbeResponse,
  AdminCohortAnalyticsResponse,
  AdminManagedAiConfigRecord,
  AdminManagedAiStats,
  AdminOverviewStats,
  AdminReconciliationStats,
  AdminSanitizedBackupExport,
  AdminStrategyDeploymentSummary,
  AdminUserSummary,
  AiInterpretationRecord,
  AiPolicy,
  AiProvider,
  AiSseEvent,
  AiUsageLogRecord,
  AnnouncementRecord,
  AuditLogRecord,
  AuthPolicy,
  CloudSyncTargetConfig,
  InvitationRecord,
  OptimizationRunRecord,
  ReasoningEffort,
  StrategyProfileRecord,
  SyncInterpretationPayload,
  SystemHealthStatus,
  SystemReadyStatus,
  UserRecord
} from '@yijing/contracts';
import type { HostAdminApi, HostAuthState, HostLocalStorage } from './types';

/**
 * 解析 AI 配置更新或测活时的 API Key：空值或包含脱敏掩码 `****` 时保留既有密钥。
 *
 * @param incoming 前端传入的候选密钥
 * @param prior 本地仓储或密库中已保存的旧密钥
 * @returns 应持久化或用于请求的真实密钥
 */
export function resolveUpdatedApiKey(
  incoming: string | undefined,
  prior: string | undefined
): string {
  const trimmed = incoming?.trim() ?? '';
  if (!trimmed || trimmed.includes('****')) return prior ?? '';
  return trimmed;
}

/**
 * 判断服务端 HTTP 状态码或错误码是否属于认证失效，可按 `allowLocalFallback` 回退本地。
 * 403 等策略拒绝不得回退。
 *
 * @param status HTTP 状态码（可选）
 * @param code 服务端业务错误码（可选）
 * @returns 仅在 401、`UNAUTHORIZED` 或 `ACCESS_REQUIRED` 时返回 true
 */
export function isServerFallbackStatus(status: number | undefined, code?: string): boolean {
  return status === 401 || code === 'UNAUTHORIZED' || code === 'ACCESS_REQUIRED';
}

/**
 * 提取云同步目标中用于判断是否切换目标的稳定标识（忽略凭据字段）。
 *
 * @param target 个人云同步目标配置
 * @returns 目标标识字符串
 */
export function cloudTargetIdentity(target: CloudSyncTargetConfig): string {
  if (target.provider === 'webdav') {
    return `webdav|${target.endpointUrl}|${target.basePath}|${target.username}`;
  }
  return `s3|${target.endpointUrl}|${target.region}|${target.bucket}|${target.prefix}|${target.accessKeyId}`;
}

/**
 * 统一拉取自建服务器的鉴权态与站点公告；`/api/v1/auth/me` 失败或省略 `policy` 时回退 `/api/v1/auth/policy`。
 *
 * @param serverUrl 当前绑定的服务器 URL（为空时返回离线态）
 * @param apiRequest 宿主侧 API 请求函数
 * @returns 完整 `HostAuthState`
 */
export async function fetchAuthStateFromServer(
  serverUrl: string | null,
  apiRequest: HostApiRequester
): Promise<HostAuthState> {
  if (!serverUrl) {
    return {
      connected: false,
      serverUrl: null,
      policy: null,
      user: null,
      accessSession: null,
      announcements: []
    };
  }
  const [meRes, annRes] = await Promise.all([
    apiRequest<{
      user?: UserRecord | null;
      accessPass?: AccessCodeSessionRecord | null;
      policy?: AuthPolicy | null;
    }>('/api/v1/auth/me').catch(() => ({ user: null, accessPass: null, policy: null })),
    apiRequest<{ items?: AnnouncementRecord[] }>('/api/v1/system/announcements').catch(() => ({
      items: []
    }))
  ]);
  const policy =
    meRes.policy ??
    (await apiRequest<{ policy?: AuthPolicy | null }>('/api/v1/auth/policy')
      .then((r) => r.policy ?? null)
      .catch(() => null));
  return {
    connected: true,
    serverUrl,
    policy,
    user: meRes.user ?? null,
    accessSession: meRes.accessPass ?? null,
    announcements: annRes.items ?? []
  };
}

/**
 * 编码对象为查询串（跳过 undefined/null/空串，数组重复追加同名键，URLSearchParams 编码）。
 *
 * @param params 查询参数对象
 * @returns 以 `?` 开头的查询串，空参数返回空串
 */
export function buildQueryString(params: Record<string, unknown> | undefined): string {
  if (!params) return '';
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) {
      for (const item of v) sp.append(k, String(item));
    } else {
      sp.set(k, String(v));
    }
  }
  const str = sp.toString();
  return str ? `?${str}` : '';
}

/** 宿主通用 JSON API 请求函数签名（由各宿主按自身传输与鉴权实现）。 */
export type HostApiRequester = <T>(path: string, init?: RequestInit) => Promise<T>;

/**
 * 创建 42 个方法与管理端 `/api/v1/admin/*` 严格对齐的 `HostAdminApi`。
 * 三端共享同一路由映射、响应解包与错误语义（含托管探针按已保存 ID 走 `/configs/{id}/test`）。
 *
 * @param apiRequest 宿主侧 API 请求函数
 * @returns 完整 `HostAdminApi`
 */
export function createHostAdminApi(apiRequest: HostApiRequester): HostAdminApi {
  return {
    // Overview & Workspace 5: system-data
    getOverview: async () =>
      (await apiRequest<{ overview: AdminOverviewStats }>('/api/v1/admin/system-data/overview')).overview,

    // Workspace 1: users-access
    listUsers: async (q) => {
      const res = await apiRequest<{ items: AdminUserSummary[]; total: number }>(
        `/api/v1/admin/users-access/users${buildQueryString(q)}`
      );
      return { items: res.items, total: res.total };
    },
    createUser: async (req) =>
      (
        await apiRequest<{ user: UserRecord }>('/api/v1/admin/users-access/users', {
          method: 'POST',
          body: JSON.stringify(req)
        })
      ).user,
    updateUser: async (id, req) =>
      (
        await apiRequest<{ user: UserRecord }>(`/api/v1/admin/users-access/users/${encodeURIComponent(id)}`, {
          method: 'PUT',
          body: JSON.stringify(req)
        })
      ).user,
    batchUsers: async (req) => {
      const res = await apiRequest<{ affectedCount: number }>(
        '/api/v1/admin/users-access/users/batch-action',
        {
          method: 'POST',
          body: JSON.stringify(req)
        }
      );
      return { affected: res.affectedCount };
    },
    getAuthPolicy: async () =>
      (await apiRequest<{ policy: AuthPolicy }>('/api/v1/admin/users-access/policy')).policy,
    updateAuthPolicy: async (req) =>
      (
        await apiRequest<{ policy: AuthPolicy }>('/api/v1/admin/users-access/policy', {
          method: 'PUT',
          body: JSON.stringify(req)
        })
      ).policy,
    listReviews: async (q) =>
      (await apiRequest<{ items: UserRecord[] }>(`/api/v1/admin/users-access/reviews${buildQueryString(q)}`)).items,
    approveReview: async (id, req) =>
      (
        await apiRequest<{ user: UserRecord }>(
          `/api/v1/admin/users-access/reviews/${encodeURIComponent(id)}/approve`,
          { method: 'POST', body: JSON.stringify(req) }
        )
      ).user,
    rejectReview: async (id, req) =>
      (
        await apiRequest<{ user: UserRecord }>(
          `/api/v1/admin/users-access/reviews/${encodeURIComponent(id)}/reject`,
          { method: 'POST', body: JSON.stringify(req) }
        )
      ).user,
    listInvitations: async (q) =>
      (
        await apiRequest<{ items: InvitationRecord[] }>(
          `/api/v1/admin/users-access/invites${buildQueryString(q)}`
        )
      ).items,
    createInvitations: async (req) =>
      (
        await apiRequest<{ items: InvitationRecord[] }>('/api/v1/admin/users-access/invites', {
          method: 'POST',
          body: JSON.stringify(req)
        })
      ).items,
    updateInvitation: async (id, req) =>
      (
        await apiRequest<{ invite: InvitationRecord }>(
          `/api/v1/admin/users-access/invites/${encodeURIComponent(id)}`,
          { method: 'PUT', body: JSON.stringify(req) }
        )
      ).invite,
    listAccessCodes: async (q) =>
      (
        await apiRequest<{ items: AccessCodeRecord[] }>(
          `/api/v1/admin/users-access/access-codes${buildQueryString(q)}`
        )
      ).items,
    createAccessCodes: async (req) =>
      (
        await apiRequest<{ items: AccessCodeRecord[] }>('/api/v1/admin/users-access/access-codes', {
          method: 'POST',
          body: JSON.stringify(req)
        })
      ).items,
    updateAccessCode: async (id, req) =>
      (
        await apiRequest<{ accessCode: AccessCodeRecord }>(
          `/api/v1/admin/users-access/access-codes/${encodeURIComponent(id)}`,
          { method: 'PUT', body: JSON.stringify(req) }
        )
      ).accessCode,
    listAccessCodeSessions: async () =>
      (
        await apiRequest<{ items: AccessCodeSessionRecord[] }>(
          '/api/v1/admin/users-access/guest-sessions'
        )
      ).items,
    revokeAccessCodeSession: async (id) => {
      await apiRequest(`/api/v1/admin/users-access/guest-sessions/${encodeURIComponent(id)}`, {
        method: 'DELETE'
      });
    },

    // Workspace 2: managed-ai
    listManagedAiConfigs: async () =>
      (
        await apiRequest<{ items: AdminManagedAiConfigRecord[] }>('/api/v1/admin/managed-ai/configs')
      ).items,
    upsertManagedAiConfig: async (req) => {
      const path = req.id ? `/api/v1/admin/managed-ai/configs/${req.id}` : '/api/v1/admin/managed-ai/configs';
      const method = req.id ? 'PUT' : 'POST';
      const res = await apiRequest<{ config: AdminManagedAiConfigRecord }>(path, {
        method,
        body: JSON.stringify(req)
      });
      return res.config;
    },
    deleteManagedAiConfig: async (id) => {
      await apiRequest(`/api/v1/admin/managed-ai/configs/${id}`, { method: 'DELETE' });
    },
    getAiPolicy: async () =>
      (await apiRequest<{ policy: AiPolicy }>('/api/v1/admin/managed-ai/policy')).policy,
    updateAiPolicy: async (req) =>
      (
        await apiRequest<{ policy: AiPolicy }>('/api/v1/admin/managed-ai/policy', {
          method: 'PUT',
          body: JSON.stringify(req)
        })
      ).policy,
    probeManagedAi: async (req) => {
      if (req.id && !req.provider && !req.baseUrl && !req.apiKey && !req.model) {
        const res = await apiRequest<{ result: AdminAiProbeResponse }>(
          `/api/v1/admin/managed-ai/configs/${req.id}/test`,
          { method: 'POST' }
        );
        return res.result;
      }
      return apiRequest<AdminAiProbeResponse>('/api/v1/admin/managed-ai/test', {
        method: 'POST',
        body: JSON.stringify(req)
      });
    },
    getManagedAiStats: async () =>
      (await apiRequest<{ stats: AdminManagedAiStats }>('/api/v1/admin/managed-ai/stats')).stats,
    listManagedAiUsage: async (q) => {
      const res = await apiRequest<{ items: AiUsageLogRecord[]; total: number }>(
        `/api/v1/admin/managed-ai/usage${buildQueryString(q)}`
      );
      return { items: res.items, total: res.total };
    },

    // Workspace 3: strategy-cohort
    getCohortAnalytics: (q) =>
      apiRequest<AdminCohortAnalyticsResponse>('/api/v1/admin/strategy-cohort/analytics', {
        method: 'POST',
        body: JSON.stringify(q ?? {})
      }),
    listCohortOptimizations: async (q) => {
      const res = await apiRequest<{ items: OptimizationRunRecord[]; total: number }>(
        `/api/v1/admin/strategy-cohort/optimizations${buildQueryString(q)}`
      );
      return { items: res.items, total: res.total };
    },
    createManualStrategy: async (req) => {
      const res = await apiRequest<{
        run: OptimizationRunRecord;
        appliedResult?: AdminStrategyDeploymentSummary | null;
      }>('/api/v1/admin/strategy-cohort/manual', {
        method: 'POST',
        body: JSON.stringify(req)
      });
      return { run: res.run, deployment: res.appliedResult ?? null };
    },
    runCohortOptimization: async (req) => {
      const res = await apiRequest<{
        run: OptimizationRunRecord;
        appliedResult?: AdminStrategyDeploymentSummary | null;
      }>('/api/v1/admin/strategy-cohort/optimize', {
        method: 'POST',
        body: JSON.stringify(req)
      });
      return { run: res.run, deployment: res.appliedResult ?? null };
    },
    applyCohortProposal: async (runId, req) =>
      (
        await apiRequest<{ appliedResult: AdminStrategyDeploymentSummary }>(
          `/api/v1/admin/strategy-cohort/optimizations/${runId}/apply`,
          { method: 'POST', body: JSON.stringify(req) }
        )
      ).appliedResult,
    rollbackCohortProposal: async (runId) => {
      const res = await apiRequest<{
        ok?: boolean;
        restoredVersion?: number;
        globalStrategy?: StrategyProfileRecord | null;
      }>(`/api/v1/admin/strategy-cohort/optimizations/${runId}/rollback`, { method: 'POST' });
      return {
        ok: res.ok === true,
        restoredVersion: res.restoredVersion ?? res.globalStrategy?.version ?? 1
      };
    },

    // Workspace 4: announcements-audit
    listAnnouncements: async (q) =>
      (
        await apiRequest<{ items: AnnouncementRecord[] }>(
          `/api/v1/admin/announcements-audit/announcements${buildQueryString(q)}`
        )
      ).items,
    createAnnouncement: async (req) =>
      (
        await apiRequest<{ announcement: AnnouncementRecord }>(
          '/api/v1/admin/announcements-audit/announcements',
          { method: 'POST', body: JSON.stringify(req) }
        )
      ).announcement,
    updateAnnouncement: async (id, req) =>
      (
        await apiRequest<{ announcement: AnnouncementRecord }>(
          `/api/v1/admin/announcements-audit/announcements/${encodeURIComponent(id)}`,
          { method: 'PUT', body: JSON.stringify(req) }
        )
      ).announcement,
    deleteAnnouncement: async (id) => {
      await apiRequest(`/api/v1/admin/announcements-audit/announcements/${encodeURIComponent(id)}`, {
        method: 'DELETE'
      });
    },
    listAuditLogs: async (q) => {
      const res = await apiRequest<{ items: AuditLogRecord[]; total: number }>(
        `/api/v1/admin/announcements-audit/audit-logs${buildQueryString(q)}`
      );
      return { items: res.items, total: res.total };
    },

    // Workspace 5: system-data + public system health/ready
    getHealth: () => apiRequest<SystemHealthStatus>('/api/v1/system/health'),
    getReady: () => apiRequest<SystemReadyStatus>('/api/v1/system/ready'),
    getReconciliation: async () =>
      (await apiRequest<{ reconciliation: AdminReconciliationStats }>('/api/v1/admin/system-data/reconciliation'))
        .reconciliation,
    exportSanitizedBackup: () => apiRequest<AdminSanitizedBackupExport>('/api/v1/admin/system-data/backup'),
    restoreSanitizedBackup: async (req) => {
      const res = await apiRequest<{
        ok: boolean;
        dryRun: boolean;
        restored?: Record<string, number>;
      }>('/api/v1/admin/system-data/restore', {
        method: 'POST',
        body: JSON.stringify(req)
      });
      const counts = res.restored
        ? Object.entries(res.restored)
            .map(([k, v]) => `${k}=${v}`)
            .join(', ')
        : '完成';
      return { ok: Boolean(res.ok), dryRun: Boolean(res.dryRun), summary: counts };
    }
  };
}

/** 在线 SSE 落库所需的最小仓储能力（由 `@yijing/sync` LocalRepository 结构化满足）。 */
export interface OnlineSseTurnStore {
  upsertInterpretation(payload: SyncInterpretationPayload, options?: { markDirty?: boolean }): Promise<unknown>;
  listInterpretations(chartId?: string): Promise<SyncInterpretationPayload[]>;
}

/** 在线 SSE `done` 事件落库参数。 */
export interface PersistOnlineSseDoneParams {
  event: Extract<AiSseEvent, { type: 'done' }>;
  store: OnlineSseTurnStore;
  chartId?: string | null;
  followUpQuestion?: string;
  metaStrategyVersion?: number | null;
  /** 缺失策略版本时的兜底读取（读取当前激活策略版本）。 */
  getActiveStrategyVersion: () => Promise<number | null>;
  /** 合成 clientUid 的平台前缀（`web` / `desktop` / `mob`）。 */
  clientUidPrefix: string;
  nowIso?: () => string;
}

/**
 * 将在线 SSE `done` 事件中的 assistant 记录与 user 追问轮次以 `markDirty:false` 落入本地仓库（不触达卦录 `updatedAt`），
 * 复用服务端 `interpretationRecord` / `userInterpretationRecord` 的 `clientUid`，返回补齐本地 `interpretationRecord` 的新 done 事件。
 *
 * @param params 事件、仓储与策略版本兜底能力
 * @returns 供回调转发的 done 事件
 */
export async function persistOnlineSseDone(params: PersistOnlineSseDoneParams): Promise<AiSseEvent> {
  const { event } = params;
  const nowIso = params.nowIso ?? (() => new Date().toISOString());
  const onlineDone = event as Extract<AiSseEvent, { type: 'done' }> & {
    userInterpretationRecord?: AiInterpretationRecord | null;
  };
  const serverRecord = onlineDone.interpretationRecord ?? null;
  const serverUserRecord = onlineDone.userInterpretationRecord ?? null;
  const resolvedChartId =
    serverRecord?.chartId || serverUserRecord?.chartId || event.chartId || params.chartId || '';
  const content = serverRecord?.content || event.interpretation || '';
  if (!resolvedChartId || !content.trim()) return event;
  const assistantCreatedAt = serverRecord?.createdAt || nowIso();
  let strategyVersion: number | null =
    serverRecord?.strategyVersion ?? serverUserRecord?.strategyVersion ?? params.metaStrategyVersion ?? null;
  if (strategyVersion === null) {
    strategyVersion = await params.getActiveStrategyVersion();
  }
  const providerName = serverRecord?.providerName || event.provider || '';
  const model = serverRecord?.model || event.model || '';

  const userText = serverUserRecord?.content?.trim() || params.followUpQuestion?.trim() || '';
  if (userText) {
    const parsedMs = Date.parse(assistantCreatedAt);
    const fallbackUserCreatedAt = Number.isFinite(parsedMs)
      ? new Date(parsedMs - 1).toISOString()
      : nowIso();
    await params.store.upsertInterpretation(
      {
        clientUid:
          serverUserRecord?.clientUid ||
          `${params.clientUidPrefix}-u-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        chartId: serverUserRecord?.chartId || resolvedChartId,
        role: 'user',
        content: userText,
        providerName: serverUserRecord?.providerName || providerName,
        model: serverUserRecord?.model || model,
        strategyVersion: serverUserRecord?.strategyVersion ?? strategyVersion,
        promptSnapshot: serverUserRecord?.promptSnapshot ?? null,
        usage: serverUserRecord?.usage ?? null,
        createdAt: serverUserRecord?.createdAt || fallbackUserCreatedAt
      },
      { markDirty: false }
    );
  }

  const assistantUid = serverRecord?.clientUid || `${resolvedChartId}:assistant:${assistantCreatedAt}`;
  const assistantPayload: SyncInterpretationPayload = {
    clientUid: assistantUid,
    chartId: resolvedChartId,
    role: 'assistant',
    content,
    providerName,
    model,
    strategyVersion,
    promptSnapshot: serverRecord?.promptSnapshot ?? null,
    usage: serverRecord?.usage ?? event.usage ?? null,
    createdAt: assistantCreatedAt
  };
  await params.store.upsertInterpretation(assistantPayload, { markDirty: false });
  const turns = await params.store.listInterpretations(resolvedChartId);
  const foundIdx = turns.findIndex((turn) => turn.clientUid === assistantUid);
  const ordinal = (foundIdx >= 0 ? foundIdx : turns.length) + 1;
  return {
    ...event,
    chartId: resolvedChartId,
    interpretationRecord: {
      id: ordinal,
      clientUid: assistantUid,
      chartId: resolvedChartId,
      role: 'assistant',
      content,
      providerName,
      model,
      strategyVersionId: strategyVersion,
      strategyVersion,
      promptSnapshot: assistantPayload.promptSnapshot ?? null,
      usage: assistantPayload.usage ?? null,
      createdAt: assistantCreatedAt
    }
  };
}

/** 离线直连 AI 的运行时配置切片（由各宿主从本地配置归一化得到）。 */
export interface OfflineAiRuntime {
  name: string;
  provider: AiProvider;
  protocol: string;
  model: string;
  contextWindow: number;
  reasoningEffort: ReasoningEffort;
}

/** 外部直连流式调用的归并结果。 */
export interface OfflineAiExternalResult {
  text: string;
  provider: string;
  model: string;
  usage: AiInterpretationRecord['usage'];
}

/** 离线 AI 回合执行参数。 */
export interface RunOfflineAiStreamParams {
  chartId: string;
  strategy: { id: number; version: number; name: string };
  runtime: OfflineAiRuntime;
  followUpQuestion?: string;
  /** 外部模型失败时是否允许回退本地规则；缺省视为 false（显式开关）。 */
  allowLocalFallback?: boolean;
  /** 此前已配置服务器但因凭据问题回退到离线时，done.usedFallback 需要标记为 true。 */
  serverFallback?: boolean;
  signal?: AbortSignal;
  startedMs?: number;
  clientUidPrefix: string;
  nowIso?: () => string;
  onEvent: (event: AiSseEvent) => void;
  storage: Pick<HostLocalStorage, 'appendInterpretation'>;
  /** 外部直连流式执行器；缺省表示当前配置无法直连（如 local-rule 或缺少 Key/Base URL）。 */
  streamExternal?: (onEvent: (event: AiSseEvent) => void) => Promise<OfflineAiExternalResult>;
  /** 本地规则解读文案生成器（复用各端既有策略感知实现）。 */
  buildLocalRuleText: () => string;
  /** 本地规则文案的增量分片大小；缺省整段单帧输出。 */
  localDeltaChunkSize?: number;
}

/**
 * 离线 AI 回合统一状态机：发出 meta → 尝试外部直连（仅在尚未输出任何 delta 且允许回退时回退本地规则）→
 * 发出 delta → 落库 user/assistant 轮次（失败时不留下孤儿 user）→ 发出带准确 provider/usedFallback 的 done。
 *
 * @param params 回合上下文、AI 能力回调与本地存储
 */
export async function runOfflineAiStream(params: RunOfflineAiStreamParams): Promise<void> {
  const { chartId, strategy, runtime, onEvent, storage } = params;
  const startedMs = params.startedMs ?? Date.now();
  const nowIso = params.nowIso ?? (() => new Date().toISOString());
  const allowFallback = params.allowLocalFallback === true;
  const canCallExternal = typeof params.streamExternal === 'function';

  if (!canCallExternal && runtime.protocol !== 'local-rule' && !allowFallback) {
    throw new Error(`当前激活 AI 渠道（${runtime.name}）缺少 API Key 或 Base URL`);
  }

  onEvent({
    type: 'meta',
    chartId,
    strategy: { id: strategy.id, version: strategy.version, name: strategy.name },
    isManaged: false,
    provider: canCallExternal ? runtime.provider : 'local-rule',
    model: canCallExternal ? runtime.model : 'classical-rule-engine',
    contextWindow: runtime.contextWindow,
    reasoningEffort: canCallExternal ? runtime.reasoningEffort : 'off'
  });

  let finalText = '';
  let finalUsage: AiInterpretationRecord['usage'] = null;
  let finalProvider: string = runtime.provider;
  let finalModel = runtime.model;
  let usedFallback = false;

  if (canCallExternal && params.streamExternal) {
    let emittedDelta = false;
    try {
      const result = await params.streamExternal((ev) => {
        if (ev.type === 'delta') emittedDelta = true;
        onEvent(ev);
      });
      finalText = result.text;
      finalUsage = result.usage;
      finalProvider = result.provider;
      finalModel = result.model;
    } catch (err) {
      if ((err as Error)?.name === 'AbortError' || !allowFallback || emittedDelta) throw err;
      usedFallback = true;
    }
  } else {
    usedFallback = true;
  }

  if (usedFallback || !finalText) {
    usedFallback = true;
    finalText = params.buildLocalRuleText();
    finalProvider = 'local-rule';
    finalModel = 'classical-rule-engine';
    const chunkSize = params.localDeltaChunkSize && params.localDeltaChunkSize > 0 ? params.localDeltaChunkSize : 0;
    if (params.signal?.aborted) throw new DOMException('AI 流式生成已中止', 'AbortError');
    if (chunkSize > 0) {
      for (let i = 0; i < finalText.length; i += chunkSize) {
        if (params.signal?.aborted) throw new DOMException('AI 流式生成已中止', 'AbortError');
        onEvent({ type: 'delta', text: finalText.slice(i, i + chunkSize) });
      }
    } else {
      onEvent({ type: 'delta', text: finalText });
    }
  }

  const trimmedFollowUp = String(params.followUpQuestion ?? '').trim();
  if (trimmedFollowUp) {
    await storage.appendInterpretation({
      clientUid: `${params.clientUidPrefix}-u-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      chartId,
      role: 'user',
      content: trimmedFollowUp,
      providerName: runtime.name,
      model: runtime.model,
      strategyVersionId: strategy.id,
      strategyVersion: strategy.version,
      promptSnapshot: null,
      usage: null,
      createdAt: nowIso()
    });
  }

  const saved = await storage.appendInterpretation({
    clientUid: `${params.clientUidPrefix}-a-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    chartId,
    role: 'assistant',
    content: finalText,
    providerName: usedFallback ? 'local-rule' : runtime.name,
    model: finalModel,
    strategyVersionId: strategy.id,
    strategyVersion: strategy.version,
    promptSnapshot: null,
    usage: finalUsage,
    createdAt: nowIso()
  });

  onEvent({
    type: 'done',
    chartId,
    interpretation: finalText,
    interpretationRecord: saved,
    provider: finalProvider,
    model: finalModel,
    latencyMs: Date.now() - startedMs,
    usedFallback: usedFallback || Boolean(params.serverFallback),
    isManaged: false,
    usage: finalUsage
  });
}

/** 单飞执行器：并发调用复用同一在途 Promise，结束后自动释放。 */
export interface SingleFlightRunner<TArgs extends unknown[], TResult> {
  run(...args: TArgs): Promise<TResult>;
  readonly active: boolean;
}

/** 单飞执行器可选策略。 */
export interface SingleFlightOptions<TArgs extends unknown[]> {
  /** 判定本次并发调用是否必须排队等待在途任务结束后再执行（例如手动同步携带非空冲突决策）。 */
  shouldQueue?: (...args: TArgs) => boolean;
}

/**
 * 创建在途互斥执行器，防止手动同步等操作并发重入；
 * 默认复用同一在途 Promise，命中 `shouldQueue` 的调用排队等待在途任务结束后重新执行，避免静默丢弃参数。
 *
 * @param task 实际执行函数
 * @param options 并发排队策略
 * @returns 复用同一在途 Promise 的执行器
 */
export function createSingleFlight<TArgs extends unknown[], TResult>(
  task: (...args: TArgs) => Promise<TResult>,
  options: SingleFlightOptions<TArgs> = {}
): SingleFlightRunner<TArgs, TResult> {
  let inFlight: Promise<TResult> | null = null;
  const run = (...args: TArgs): Promise<TResult> => {
    if (inFlight) {
      if (options.shouldQueue?.(...args)) {
        const pending = inFlight;
        return pending.catch(() => undefined).then(() => run(...args));
      }
      return inFlight;
    }
    let shared: Promise<TResult> | null = null;
    shared = task(...args).finally(() => {
      if (inFlight === shared) inFlight = null;
    });
    inFlight = shared;
    return shared;
  };
  return {
    run,
    get active(): boolean {
      return inFlight !== null;
    }
  };
}
