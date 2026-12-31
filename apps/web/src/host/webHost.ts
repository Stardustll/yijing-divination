import {
  buildDirectReadingMessages,
  buildDualEngineProposal,
  consumeSseStream,
  createFetchTransport,
  fetchProviderModels,
  maskApiKey,
  normalizeAiRuntimeConfig,
  PROVIDER_PRESETS,
  streamAiCompletion,
  testAiConnection,
  type RelatedVerifiedCase,
  type VerifiedCaseSummary
} from '@yijing/ai';
import {
  computeVerificationAnalytics,
  cloudTargetIdentity,
  createHostAdminApi,
  createSingleFlight,
  fetchAuthStateFromServer,
  isServerFallbackStatus,
  persistOnlineSseDone,
  resolveUpdatedApiKey,
  runOfflineAiStream as runSharedOfflineAiStream,
  type AppHostAdapter,
  type HostApiClient,
  type HostAuthState,
  type HostSyncStatus
} from '@yijing/app-features';
import {
  APP_VERSION,
  CloudSyncTargetConfigSchema,
  DEFAULT_STRATEGY_CONFIG,
  SYNC_PROTOCOL_VERSION,
  isLegacyLocalRuleProvider,
  isSafeEndpointUrl,
  type AiConfigRecord,
  type AiConfigUpsertRequest,
  type AiInterpretationRecord,
  type AiSseEvent,
  type AiStatus,
  type CategoryId,
  type CloudSyncTargetConfig,
  type ListReadingsQuery,
  type ListReadingsResponse,
  type OptimizationRunRecord,
  type ReadingDetail,
  type ReadingRecord,
  type RunOptimizationRequest,
  type SessionRecord,
  type StrategyProfileRecord,
  type SyncAiConfigPayload,
  type SyncConflictResolutionItem,
  type SyncInterpretationPayload,
  type SyncPreflightResponse,
  type SyncPushPullResponse,
  type SyncReadingPayload,
  type SyncStrategyPayload,
  type UpdateReadingMetaRequest,
  type UpdateStrategyRequest,
  type UpsertVerificationRequest,
  type UserRecord,
  type VerificationRecord
} from '@yijing/contracts';
import { validateAndClampStrategyPatch, type ChartResult } from '@yijing/core';
import {
  CloudSyncEngine,
  IndexedDbLocalRepository,
  MemoryLocalRepository,
  S3SyncTransport,
  ServerSyncEngine,
  WebDavSyncTransport,
  exportYijingArchive,
  importYijingArchive,
  type LocalRepository
} from '@yijing/sync';

/** 创建浏览器 Web 宿主时的可选配置。 */
export interface CreateWebHostOptions {
  dbName?: string;
  ownerId?: string;
  deviceId?: string;
  initialServerUrl?: string | null;
  /** 构建期注入的默认服务器地址（Release 自动填充），仅在无持久化配置且未主动断开时生效。 */
  defaultServerUrl?: string | null;
  autoDetectSameOrigin?: boolean;
  fetchImpl?: typeof fetch;
  appVersion?: string;
  repository?: LocalRepository;
}

/** 标记用户已主动断开默认服务器，避免重载后回弹。 */
const DEFAULT_SERVER_DISABLED_KEY = 'yijing:default_server_disabled';

/** 读取是否已主动断开默认服务器（localStorage 标记）。 */
function readDefaultServerDisabled(): boolean {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem(DEFAULT_SERVER_DISABLED_KEY) === '1';
    }
  } catch {
    // Ignore storage access errors in sandboxed iframes.
  }
  return false;
}

/** 写入/清除主动断开标记。 */
function writeDefaultServerDisabled(disabled: boolean): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      if (disabled) window.localStorage.setItem(DEFAULT_SERVER_DISABLED_KEY, '1');
      else window.localStorage.removeItem(DEFAULT_SERVER_DISABLED_KEY);
    }
  } catch {
    // Ignore storage access errors in sandboxed iframes.
  }
}

function getSummary(chart: ChartResult): string {
  if (chart.mode === 'liuyao' && chart.liuyao) return chart.liuyao.diagnosis.summary;
  if (chart.mode === 'meihua' && chart.meihua) return chart.meihua.diagnosis.summary;
  if (chart.zhouyi) return chart.zhouyi.diagnosis.summary;
  return '';
}

function stripCloudTargetSecrets(target: CloudSyncTargetConfig): CloudSyncTargetConfig {
  if (target.provider === 'webdav') {
    const { password, ...rest } = target;
    return { ...rest, hasCredential: Boolean(password || target.hasCredential) };
  }
  const { secretAccessKey, ...rest } = target;
  return { ...rest, hasCredential: Boolean(secretAccessKey || target.hasCredential) };
}

/**
 * 提取云同步目标中用于判断是否切换目标的稳定标识（忽略凭据字段）。
 *
 * @param target 个人云同步目标
 * @returns 目标标识字符串
 */
/**
 * 判断服务端错误是否属于认证失效（仅 401 或 ACCESS_REQUIRED/UNAUTHORIZED），可切换至直连外部 AI 的离线通道；403 等策略拒绝不得切换。
 *
 * @param err 服务端错误
 * @returns 是否允许本地回退
 */
function isServerFallbackError(err: unknown): boolean {
  const detail = err as { status?: number; code?: string } | null;
  if (!detail) return false;
  return isServerFallbackStatus(detail.status, detail.code);
}

function buildDefaultBaselineStrategy(ts: string): StrategyProfileRecord {
  return {
    id: 1,
    version: 1,
    name: '正统基线策略 v1',
    isActive: true,
    parentVersionId: null,
    config: structuredClone(DEFAULT_STRATEGY_CONFIG),
    changeSummary: '正统古法默认权重与解卦基线',
    rationale: '遵循《增删卜易》《梅花易数》《易学启蒙》原典口径',
    evidenceChartIds: [],
    createdBy: 'system',
    createdAt: ts,
    updatedAt: ts
  };
}

/**
 * 逐帧解析服务端 SSE 响应并异步回调事件，等待每次回调完成后再继续读取。
 *
 * @param response 服务端 SSE 响应
 * @param onEvent 事件回调（可异步，用于先落库再转发 done）
 */
async function consumeServerSseStream(
  response: Response,
  onEvent: (event: AiSseEvent) => void | Promise<void>
): Promise<void> {
  if (!response.body) {
    throw new Error('服务端未返回可读 SSE 流');
  }
  await consumeSseStream<AiSseEvent>(response.body, onEvent);
}

/**
 * 构建浏览器端 `AppHostAdapter` 实现：
 * - 本地持久化与同步：基于 `@yijing/sync`（`IndexedDbLocalRepository` / `ServerSyncEngine` / `CloudSyncEngine` / `.yijing` v2 与 v1.4.3 档案编解码）；
 * - AI 推演与策略优化：离线直连接入真实 `@yijing/ai`（`buildDirectReadingMessages` / `streamAiCompletion` / `testAiConnection` / `buildDualEngineProposal` + `createFetchTransport`）；
 * - 在线服务端模式：100% 对齐 `apps/server` 全量 `/api/v1/{system,auth,readings,ai,strategies,sync,admin/*}` 路由与响应封包。
 *
 * @param options 可选数据库名、初始服务器地址、自定义 fetch 与注入仓库
 * @returns 完整的浏览器 `AppHostAdapter`
 */
export function createWebHost(options: CreateWebHostOptions = {}): AppHostAdapter {
  const fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const appVersion = options.appVersion ?? APP_VERSION;
  const nowIso = () => new Date().toISOString();

  const repo: LocalRepository =
    options.repository ??
    (typeof indexedDB !== 'undefined'
      ? new IndexedDbLocalRepository({
          ownerId: options.ownerId ?? 'local',
          dbNamePrefix: options.dbName ?? 'yijing-v2-local',
          deviceId: options.deviceId
        })
      : new MemoryLocalRepository({
          ownerId: options.ownerId ?? 'local',
          deviceId: options.deviceId
        }));

  /** 读取本地 AI 渠道列表并静默忽略历史遗留的本地模板解卦记录。 */
  const listUsableAiConfigs = async (): Promise<SyncAiConfigPayload[]> =>
    (await repo.listAiConfigs({ includeDeleted: false })).filter((cfg) => !isLegacyLocalRuleProvider(cfg.provider));

  let initPromise: Promise<void> | null = null;
  let serverUrl: string | null = options.initialServerUrl
    ? options.initialServerUrl.trim().replace(/\/+$/, '')
    : null;
  let bearerToken: string | null = null;
  let accessPassToken: string | null = null;
  let authenticated = false;
  let cookieSessionActive = false;
  /** 判断是否持有服务端有效凭据（含仅 HttpOnly Cookie 的登录/访问码会话）。 */
  const hasServerCredentials = (): boolean =>
    Boolean(authenticated || cookieSessionActive || bearerToken || accessPassToken);
  /** 服务端健康探测结果（来自 `/api/v1/system/health` 与 `/api/v1/system/info`）。 */
  let serverRuntimeMode: string | null = null;
  let serverAuthPolicy: { requireLoginToAccess: boolean } | null = null;
  /** 判断地址是否本机回环（`127.0.0.1` / `localhost` / `[::1]`）。 */
  const isLoopbackUrl = (value: string): boolean => {
    try {
      const hostname = new URL(value).hostname;
      return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]';
    } catch {
      return false;
    }
  };
  /**
   * 判断当前服务端是否允许本机回环免登访问（与服务端 `context.ts` 回环放行保持一致）：
   * 仅当服务端地址为回环地址、运行模式非 `cloud-server` 且未开启全站登录访问控制时成立。
   */
  const canUseLocalLoopbackServer = (): boolean =>
    Boolean(
      serverUrl
      && isLoopbackUrl(serverUrl)
      && serverRuntimeMode !== null
      && serverRuntimeMode !== 'cloud-server'
      && !serverAuthPolicy?.requireLoginToAccess
    );
  /** 是否可通过同源服务端代理调用 `/api/v1/*`（已登录/凭据，或本机回环免登）。 */
  const canUseServerPersonalApi = (): boolean => hasServerCredentials() || canUseLocalLoopbackServer();
  /** 是否以本机回环免登访客身份直连服务端 `/api/v1/ai/configs`（未登录且回环放行时）。 */
  const shouldUseServerAiConfigsDirect = (): boolean => Boolean(serverUrl && canUseLocalLoopbackServer() && !hasServerCredentials());
  /**
   * 在 `ensureReady` 阶段尽量拉取服务端运行模式与访问策略，供回环免登判定使用；
   * 仅在尚未明确回环可用时才发起探测，避免每次初始化重复请求。
   */
  const primeServerPolicy = async (): Promise<void> => {
    if (!serverUrl || !isLoopbackUrl(serverUrl) || canUseLocalLoopbackServer()) return;
    try {
      const res = await fetchFn(`${serverUrl}/api/v1/system/health`, { credentials: 'include', cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as { runtimeMode?: string };
        if (typeof data?.runtimeMode === 'string') serverRuntimeMode = data.runtimeMode;
      }
    } catch {
      // 服务端暂不可达时保持凭据模式判定。
    }
    try {
      const res = await fetchFn(`${serverUrl}/api/v1/system/info`, { credentials: 'include', cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as { runtimeMode?: string; authPolicy?: { requireLoginToAccess?: boolean } | null };
        if (typeof data?.runtimeMode === 'string') serverRuntimeMode = data.runtimeMode;
        serverAuthPolicy = { requireLoginToAccess: Boolean(data?.authPolicy?.requireLoginToAccess) };
      }
    } catch {
      // 同上。
    }
  };
  let runtimeCloudTarget: CloudSyncTargetConfig | null = null;
  let runtimeCloudPassphrase: string | null = null;
  let autoSyncEnabled = (() => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const raw = window.localStorage.getItem('yijing:auto_sync_enabled');
        if (raw === '0' || raw === 'false') return false;
      }
    } catch {
      // Ignore storage access errors in sandboxed iframes.
    }
    return true;
  })();
  let autoSyncTimer: ReturnType<typeof setTimeout> | null = null;
  let autoSyncInFlight = false;
  let runtimeSyncState: HostSyncStatus['state'] | null = null;
  let runtimeSyncError: string | null = null;
  const optimizations: OptimizationRunRecord[] = [];
  const remoteOptimizationIds = new Set<number>();
  const aiNameToId = new Map<string, number>();
  let nextAiConfigId = 1;

  const clearAutoSyncTimer = () => {
    if (autoSyncTimer !== null) {
      clearTimeout(autoSyncTimer);
      autoSyncTimer = null;
    }
  };

  const scheduleAutoSync = () => {
    if (!autoSyncEnabled || !serverUrl || !authenticated || autoSyncInFlight) return;
    clearAutoSyncTimer();
    autoSyncTimer = setTimeout(() => {
      autoSyncTimer = null;
      if (!autoSyncEnabled || !serverUrl || !authenticated || autoSyncInFlight) return;
      void syncBridge.runServerSync().catch(() => undefined);
    }, 1500);
  };

  const ensureReady = async (): Promise<void> => {
    if (!initPromise) {
      initPromise = (async () => {
        await repo.init();
        const state = await repo.getSyncState();
        if (serverUrl === null && state.targetConfig?.provider === 'server') {
          serverUrl = state.targetConfig.serverUrl;
        }
        if (!runtimeCloudTarget && state.targetConfig && state.targetConfig.provider !== 'server') {
          runtimeCloudTarget = state.targetConfig;
        }
        if (
          options.autoDetectSameOrigin &&
          serverUrl === null &&
          !state.targetConfig &&
          typeof window !== 'undefined' &&
          /^https?:$/i.test(window.location.protocol)
        ) {
          const origin = window.location.origin.replace(/\/+$/, '');
          try {
            const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
              ? AbortSignal.timeout(3000)
              : undefined;
            const res = await fetchFn(`${origin}/api/v1/system/health`, {
              credentials: 'include',
              cache: 'no-store',
              signal
            });
            if (res.ok) {
              const data = (await res.json()) as { ok?: boolean; service?: string; runtimeMode?: string };
              if (data?.ok === true && data?.service === 'yijing-divination') {
                serverUrl = origin;
                if (typeof data.runtimeMode === 'string') serverRuntimeMode = data.runtimeMode;
              }
            }
          } catch {
            // Static CDN / offline hosting without backend silently stays in offline mode.
          }
        }
        // ④ 仅在纯静态离线托管（无同源后端）、无持久化配置且未主动断开时回退默认服务器
        if (
          serverUrl === null &&
          !state.targetConfig &&
          !readDefaultServerDisabled() &&
          options.defaultServerUrl &&
          isSafeEndpointUrl(options.defaultServerUrl, true)
        ) {
          serverUrl = options.defaultServerUrl.trim().replace(/\/+$/, '');
        }
        await primeServerPolicy();
      })().catch((err) => {
        initPromise = null;
        throw err;
      });
    }
    await initPromise;
  };

  const getAiConfigId = (name: string): number => {
    const existing = aiNameToId.get(name);
    if (existing !== undefined) return existing;
    const assigned = nextAiConfigId++;
    aiNameToId.set(name, assigned);
    return assigned;
  };

  const findAiNameById = (id: number): string | null => {
    for (const [name, mappedId] of aiNameToId.entries()) {
      if (mappedId === id) return name;
    }
    return null;
  };

  const toReadingRecord = (r: SyncReadingPayload): ReadingRecord => ({
    chartId: r.chartId,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    deletedAt: r.deletedAt ?? null,
    syncSeq: r.syncSeq,
    mode: r.mode,
    method: r.method,
    question: r.question,
    categoryId: r.categoryId,
    categoryName: r.categoryName,
    benName: r.benName,
    bianName: r.bianName,
    ruleSummary: r.ruleSummary,
    strategyVersionId: r.strategyVersion ?? 1,
    strategyVersion: r.strategyVersion ?? 1,
    starred: Boolean(r.starred),
    tags: r.tags ? [...r.tags] : [],
    remindAt: r.remindAt ?? null,
    chart: r.chart
  });

  const toStrategyRecord = (s: SyncStrategyPayload): StrategyProfileRecord => ({
    id: s.version,
    version: s.version,
    name: s.name,
    isActive: s.isActive,
    parentVersionId: s.version > 1 ? s.version - 1 : null,
    config: s.config,
    changeSummary: s.changeSummary,
    rationale: s.rationale,
    evidenceChartIds: s.evidenceChartIds,
    createdBy: s.createdBy,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    syncSeq: s.syncSeq
  });

  const toInterpretationRecord = (
    item: SyncInterpretationPayload,
    index: number
  ): AiInterpretationRecord => ({
    id: index + 1,
    clientUid: item.clientUid,
    chartId: item.chartId,
    role: item.role,
    content: item.content,
    providerName: item.providerName,
    model: item.model,
    strategyVersionId: item.strategyVersion ?? null,
    strategyVersion: item.strategyVersion ?? null,
    promptSnapshot: item.promptSnapshot,
    usage: item.usage,
    createdAt: item.createdAt,
    syncSeq: item.syncSeq
  });

  /**
   * 将在线 SSE done 事件中的 assistant 记录与本地 user 追问轮次落入本地仓库（markDirty:false），
   * 返回携带本地持久化记录的新 done 事件，保证回调收到 done 时本地历史已完整可读。
   *
   * @param ev 服务端 done 事件
   * @param chartId 请求上下文中的卦录 ID（事件未携带时使用）
   * @param followUpQuestion 本次追问文本（若有）
   * @param metaStrategyVersion 本次 SSE meta 事件携带的真实策略版本号
   * @returns 补齐 interpretationRecord 的 done 事件
   */
  const persistOnlineDone = (
    ev: Extract<AiSseEvent, { type: 'done' }>,
    chartId: string | null | undefined,
    followUpQuestion?: string,
    metaStrategyVersion?: number | null
  ): Promise<AiSseEvent> =>
    persistOnlineSseDone({
      event: ev,
      store: repo,
      chartId,
      followUpQuestion,
      metaStrategyVersion,
      getActiveStrategyVersion: async () => (await storage.getActiveStrategy())?.version ?? null,
      clientUidPrefix: 'web',
      nowIso
    });

  const toAiConfigRecord = (cfg: SyncAiConfigPayload): AiConfigRecord => ({
    id: getAiConfigId(cfg.name),
    name: cfg.name,
    provider: cfg.provider,
    baseUrl: cfg.baseUrl,
    apiKey: maskApiKey(cfg.apiKey),
    hasApiKey: Boolean(cfg.apiKey || cfg.hasApiKey),
    model: cfg.model,
    contextWindow: cfg.contextWindow,
    reasoningEffort: cfg.reasoningEffort,
    isActive: cfg.isActive,
    enabled: true,
    distributionScope: 'all_users',
    targetUserIds: [],
    description: PROVIDER_PRESETS[cfg.provider]?.description ?? '',
    createdAt: cfg.createdAt,
    updatedAt: cfg.updatedAt,
    deletedAt: cfg.deletedAt ?? null,
    syncSeq: cfg.syncSeq
  });

  const syncFetch: typeof fetch = (input, init) =>
    fetchFn(input, { ...init, credentials: init?.credentials ?? 'include' });

  const createServerSyncEngine = async (): Promise<ServerSyncEngine> => {
    await ensureReady();
    if (!serverUrl) throw new Error('尚未配置自建服务器地址');
    return new ServerSyncEngine({
      repository: repo,
      serverUrl,
      getAuthToken: () => bearerToken ?? '',
      includeAiKeys: true,
      fetch: syncFetch
    });
  };

  const apiRequest = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
    await ensureReady();
    const base = serverUrl ? serverUrl.replace(/\/+$/, '') : '';
    const headers = new Headers(init.headers);
    if (!headers.has('Content-Type') && init.body) {
      headers.set('Content-Type', 'application/json');
    }
    if (bearerToken) {
      headers.set('Authorization', `Bearer ${bearerToken}`);
    } else if (accessPassToken) {
      headers.set('X-Access-Pass', accessPassToken);
    }
    const res = await fetchFn(`${base}${path}`, {
      ...init,
      headers,
      credentials: 'include'
    });
    if (!res.ok) {
      const errBody = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
      const error = new Error(errBody?.error || `服务端请求失败（HTTP ${res.status}）`) as Error & {
        status?: number;
        code?: string;
      };
      error.status = res.status;
      error.code = errBody?.code;
      throw error;
    }
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  };

  const storage: AppHostAdapter['storage'] = {
    async listReadings(query: Partial<ListReadingsQuery> = {}): Promise<ListReadingsResponse> {
      await ensureReady();
      type TurnStats = { total: number; hasAssistant: boolean; userCount: number };
      const [rawReadings, rawVerifications] = await Promise.all([
        repo.listReadings({
          includeDeleted: false,
          mode: query.mode,
          categoryId: query.category,
          search: query.search,
          starred: query.starred,
          tag: query.tag,
          from: query.from,
          to: query.to,
          dueRemindOnly: query.dueRemindOnly
        }),
        repo.listVerifications({ includeDeleted: false })
      ]);
      const verMap = new Map<string, VerificationRecord>(
        rawVerifications.map((v) => [v.chartId, { ...v, deletedAt: v.deletedAt ?? null }])
      );

      let readings = rawReadings;
      if (query.search?.trim()) {
        const kw = query.search.trim().toLowerCase();
        readings = readings.filter((r) =>
          [r.chartId, r.question, r.benName, r.bianName, r.categoryName, r.ruleSummary]
            .join(' ')
            .toLowerCase()
            .includes(kw)
        );
      }
      if (query.outcome) {
        readings = readings.filter(
          (r) => (verMap.get(r.chartId)?.outcome ?? 'pending') === query.outcome
        );
      }

      // Only turn-based follow-up filters need stats for every candidate; other queries read turns for the current page.
      const needsAllTurnStats =
        query.followUp === 'with_ai' ||
        query.followUp === 'without_ai' ||
        query.followUp === 'with_followup';
      const turnStatsByChart = new Map<string, TurnStats>();
      if (needsAllTurnStats) {
        for (const turn of await repo.listInterpretations()) {
          let stats = turnStatsByChart.get(turn.chartId);
          if (!stats) {
            stats = { total: 0, hasAssistant: false, userCount: 0 };
            turnStatsByChart.set(turn.chartId, stats);
          }
          stats.total += 1;
          if (turn.role === 'assistant') stats.hasAssistant = true;
          else if (turn.role === 'user') stats.userCount += 1;
        }
        readings = readings.filter((r) => {
          const stats = turnStatsByChart.get(r.chartId);
          if (query.followUp === 'with_ai') return Boolean(stats?.hasAssistant);
          if (query.followUp === 'without_ai') return !stats?.hasAssistant;
          return (stats?.userCount ?? 0) > 0;
        });
      } else if (query.followUp === 'needs_verification') {
        readings = readings.filter((r) => {
          const verification = verMap.get(r.chartId);
          return !verification || verification.outcome === 'pending';
        });
      }

      const sort = query.sort ?? 'created_desc';
      readings = [...readings].sort((a, b) => {
        if (sort === 'created_asc') return a.createdAt.localeCompare(b.createdAt);
        if (sort === 'updated_desc') return b.updatedAt.localeCompare(a.updatedAt);
        if (sort === 'verified_desc') {
          return (verMap.get(b.chartId)?.updatedAt ?? '').localeCompare(
            verMap.get(a.chartId)?.updatedAt ?? ''
          );
        }
        return b.createdAt.localeCompare(a.createdAt);
      });

      const limit = query.limit ?? 50;
      const offset = query.offset ?? 0;
      const page = readings.slice(offset, offset + limit);
      if (!needsAllTurnStats) {
        await Promise.all(
          page.map(async (r) => {
            const stats: TurnStats = { total: 0, hasAssistant: false, userCount: 0 };
            for (const turn of await repo.listInterpretations(r.chartId)) {
              stats.total += 1;
              if (turn.role === 'assistant') stats.hasAssistant = true;
              else if (turn.role === 'user') stats.userCount += 1;
            }
            turnStatsByChart.set(r.chartId, stats);
          })
        );
      }

      const items: ReadingRecord[] = page.map((r) => {
        const stats = turnStatsByChart.get(r.chartId);
        return {
          ...toReadingRecord(r),
          verification: verMap.get(r.chartId) ?? null,
          interpretationCount: stats?.total ?? 0,
          hasAiInterpretation: stats?.hasAssistant ?? false,
          followUpCount: stats?.userCount ?? 0
        };
      });
      return { items, total: readings.length, limit, offset };
    },

    async getReadingDetail(chartId: string): Promise<ReadingDetail | null> {
      await ensureReady();
      const raw = await repo.getReading(chartId);
      if (!raw || raw.deletedAt) return null;
      const [rawVer, rawInterps, allStrategies] = await Promise.all([
        repo.getVerification(chartId),
        repo.listInterpretations(chartId),
        storage.listStrategies()
      ]);
      const verification: VerificationRecord | null =
        rawVer && !rawVer.deletedAt ? { ...rawVer, deletedAt: null } : null;
      const interpretations = rawInterps.map((item, idx) => toInterpretationRecord(item, idx));
      const strategy =
        allStrategies.find((s) => s.version === (raw.strategyVersion ?? 1)) ?? allStrategies[0] ?? null;

      return {
        reading: {
          ...toReadingRecord(raw),
          verification,
          interpretationCount: interpretations.length,
          hasAiInterpretation: interpretations.some((i) => i.role === 'assistant'),
          followUpCount: interpretations.filter((i) => i.role === 'user').length
        },
        chart: raw.chart,
        verification,
        interpretations,
        strategyVersion: strategy ? (strategy as unknown as Record<string, unknown>) : null
      };
    },

    async saveReading(chart: ChartResult): Promise<ReadingRecord> {
      await ensureReady();
      const existing = await repo.getReading(chart.chartId);
      const createdAt = existing?.createdAt ?? (chart.createdAt || nowIso());
      const updatedAt = existing ? nowIso() : createdAt;
      const payload: SyncReadingPayload = {
        chartId: chart.chartId,
        createdAt,
        updatedAt,
        deletedAt: null,
        mode: chart.mode,
        method: chart.method,
        question: chart.question,
        categoryId: (chart.category.id || 'general') as CategoryId,
        categoryName: chart.category.name,
        benName: chart.hexagrams.ben.fullName,
        bianName: chart.hexagrams.bian?.fullName ?? '',
        ruleSummary: getSummary(chart).slice(0, 4000),
        strategyVersion: chart.strategy.version ?? 1,
        chart: chart as unknown as Record<string, unknown>
      };
      await repo.upsertReading(payload, { markDirty: true });
      scheduleAutoSync();
      return {
        ...toReadingRecord(payload),
        strategyName: chart.strategy.name ?? '正统基线策略 v1'
      };
    },

    async updateReadingMeta(
      chartId: string,
      patch: UpdateReadingMetaRequest
    ): Promise<ReadingRecord> {
      await ensureReady();
      const existing = await repo.getReading(chartId);
      if (!existing || existing.deletedAt) throw new Error('未找到指定卦录');
      const updated: SyncReadingPayload = {
        ...existing,
        ...(patch.starred !== undefined ? { starred: patch.starred } : {}),
        ...(patch.tags !== undefined ? { tags: [...patch.tags] } : {}),
        ...(patch.remindAt !== undefined ? { remindAt: patch.remindAt } : {}),
        updatedAt: nowIso()
      };
      await repo.upsertReading(updated, { markDirty: true });
      scheduleAutoSync();
      return toReadingRecord(updated);
    },

    async deleteReading(chartId: string): Promise<void> {
      await ensureReady();
      await repo.deleteReading(chartId, nowIso(), { markDirty: true });
      scheduleAutoSync();
    },

    async upsertVerification(
      chartId: string,
      input: UpsertVerificationRequest
    ): Promise<VerificationRecord> {
      await ensureReady();
      const existing = await repo.getVerification(chartId);
      const ts = nowIso();
      const payload = {
        chartId,
        outcome: input.outcome,
        accuracyScore: input.accuracyScore ?? null,
        timingMatch: input.timingMatch,
        actualEvent: input.actualEvent,
        feedbackTags: input.feedbackTags,
        userNotes: input.userNotes,
        createdAt: existing?.createdAt ?? ts,
        updatedAt: ts,
        deletedAt: null
      };
      await repo.upsertVerification(payload, { markDirty: true });
      scheduleAutoSync();
      return payload;
    },

    async appendInterpretation(
      record: Omit<AiInterpretationRecord, 'id'>
    ): Promise<AiInterpretationRecord> {
      await ensureReady();
      const clientUid =
        record.clientUid || `web-${record.role}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const payload: SyncInterpretationPayload = {
        clientUid,
        chartId: record.chartId,
        role: record.role,
        content: record.content,
        providerName: record.providerName,
        model: record.model,
        ...(record.strategyVersion ? { strategyVersion: record.strategyVersion } : {}),
        promptSnapshot: record.promptSnapshot ?? null,
        usage: record.usage ?? null,
        createdAt: record.createdAt || nowIso()
      };
      await repo.upsertInterpretation(payload, { markDirty: true });
      scheduleAutoSync();
      const turns = await repo.listInterpretations(record.chartId);
      const idx = Math.max(0, turns.findIndex((t) => t.clientUid === clientUid));
      return toInterpretationRecord(payload, idx);
    },

    async getAnalytics() {
      await ensureReady();
      const [rawReadings, rawVerifications, strategies] = await Promise.all([
        repo.listReadings({ includeDeleted: false }),
        repo.listVerifications({ includeDeleted: false }),
        storage.listStrategies()
      ]);
      return computeVerificationAnalytics(
        rawReadings.map(toReadingRecord),
        new Map(rawVerifications.map((v) => [v.chartId, { ...v, deletedAt: null }])),
        strategies
      );
    },

    async listStrategies(): Promise<StrategyProfileRecord[]> {
      await ensureReady();
      const stored = await repo.listStrategies();
      if (stored.length === 0) {
        return [buildDefaultBaselineStrategy(nowIso())];
      }
      return stored.map(toStrategyRecord).sort((a, b) => b.version - a.version);
    },

    async getActiveStrategy(): Promise<StrategyProfileRecord> {
      const all = await storage.listStrategies();
      return all.find((s) => s.isActive) ?? all[0]!;
    },

    async saveStrategy(input: UpdateStrategyRequest): Promise<StrategyProfileRecord> {
      await ensureReady();
      const existing = await repo.listStrategies();
      const ts = nowIso();
      if (existing.length === 0) {
        const baseline = buildDefaultBaselineStrategy(ts);
        await repo.upsertStrategy(
          {
            version: baseline.version,
            name: baseline.name,
            isActive: false,
            config: baseline.config,
            changeSummary: baseline.changeSummary,
            rationale: baseline.rationale,
            evidenceChartIds: baseline.evidenceChartIds,
            createdBy: baseline.createdBy,
            createdAt: baseline.createdAt,
            updatedAt: baseline.updatedAt
          },
          { markDirty: false }
        );
      } else {
        for (const s of existing) {
          if (s.isActive) {
            await repo.upsertStrategy({ ...s, isActive: false }, { markDirty: true });
          }
        }
      }

      const activeBase = existing.find((s) => s.isActive)?.config ?? DEFAULT_STRATEGY_CONFIG;
      const { config } = validateAndClampStrategyPatch(activeBase, input.config ?? input.patch ?? {});
      const nextVersion = existing.reduce((max, s) => Math.max(max, s.version), 1) + 1;
      const created: SyncStrategyPayload = {
        version: nextVersion,
        name: input.name || `自定义策略 v${nextVersion}`,
        isActive: true,
        config,
        changeSummary: input.changeSummary || '个人参数调优',
        rationale: input.rationale || '结合历史验卦结果调整推演权重',
        evidenceChartIds: input.evidenceChartIds ?? [],
        createdBy: 'local',
        createdAt: ts,
        updatedAt: ts
      };
      await repo.upsertStrategy(created, { markDirty: true });
      scheduleAutoSync();
      return toStrategyRecord(created);
    },

    async activateStrategy(strategyId: number): Promise<StrategyProfileRecord> {
      await ensureReady();
      const all = await repo.listStrategies();
      const target = all.find((s) => s.version === strategyId);
      if (!target) throw new Error('未找到目标策略版本');
      const ts = nowIso();
      for (const s of all) {
        await repo.upsertStrategy(
          {
            ...s,
            isActive: s.version === strategyId,
            updatedAt: s.version === strategyId ? ts : s.updatedAt
          },
          { markDirty: true }
        );
      }
      scheduleAutoSync();
      return toStrategyRecord({ ...target, isActive: true, updatedAt: ts });
    },

    async listOptimizations(): Promise<OptimizationRunRecord[]> {
      await ensureReady();
      if (serverUrl && authenticated) {
        try {
          const res = await apiRequest<{ items: OptimizationRunRecord[] }>(
            '/api/v1/strategies/optimizations?limit=200'
          );
          remoteOptimizationIds.clear();
          for (const item of res.items) remoteOptimizationIds.add(item.id);
          return res.items;
        } catch (err) {
          if (!isServerFallbackError(err)) throw err;
        }
      }
      return [...optimizations].sort((a, b) => b.id - a.id);
    },

    async runOptimization(input: RunOptimizationRequest): Promise<OptimizationRunRecord> {
      await ensureReady();
      if (serverUrl && authenticated) {
        try {
          const res = await apiRequest<{
            run?: OptimizationRunRecord | null;
            appliedStrategy?: StrategyProfileRecord | null;
            message?: string;
          }>('/api/v1/strategies/optimize', {
            method: 'POST',
            body: JSON.stringify(input)
          });
          if (!res.run) {
            throw new Error(res.message || '尚无已验卦或用户反馈记录，请先补充验卦后再运行策略优化。');
          }
          if (res.appliedStrategy) {
            const s = res.appliedStrategy;
            await repo.upsertStrategy(
              {
                version: s.version,
                name: s.name,
                isActive: true,
                config: s.config,
                changeSummary: s.changeSummary,
                rationale: s.rationale,
                evidenceChartIds: s.evidenceChartIds,
                createdBy: s.createdBy,
                createdAt: s.createdAt,
                updatedAt: s.updatedAt
              },
              { markDirty: false }
            );
          }
          remoteOptimizationIds.add(res.run.id);
          return res.run;
        } catch (err) {
          if (!isServerFallbackError(err)) throw err;
        }
      }
      const [activeStrategy, analytics, rawReadings, rawVerifications, rawAiConfigs] = await Promise.all([
        storage.getActiveStrategy(),
        storage.getAnalytics(),
        repo.listReadings({ includeDeleted: false }),
        repo.listVerifications({ includeDeleted: false }),
        listUsableAiConfigs()
      ]);
      const verMap = new Map(rawVerifications.map((v) => [v.chartId, v]));
      const verifiedCases: VerifiedCaseSummary[] = [];
      for (const r of rawReadings) {
        const v = verMap.get(r.chartId);
        if (!v || (v.outcome === 'pending' && v.feedbackTags.length === 0 && !v.userNotes && !v.actualEvent)) {
          continue;
        }
        verifiedCases.push({
          chartId: r.chartId,
          mode: r.mode,
          categoryId: r.categoryId,
          categoryName: r.categoryName,
          question: r.question,
          benName: r.benName,
          bianName: r.bianName,
          outcome: v.outcome,
          accuracyScore: v.accuracyScore,
          timingMatch: v.timingMatch,
          feedbackTags: v.feedbackTags,
          actualEvent: v.actualEvent,
          userNotes: v.userNotes
        });
      }

      const activeAi = input.preferAi
        ? (rawAiConfigs.find((c) => c.isActive) ?? null)
        : null;
      const { finalProposal, analyzerMode } = await buildDualEngineProposal(
        activeAi ? normalizeAiRuntimeConfig(activeAi) : null,
        { version: activeStrategy.version, config: activeStrategy.config },
        analytics,
        verifiedCases,
        { focusNote: input.focusNote, transport: createFetchTransport(fetchFn) }
      );

      const ts = nowIso();
      let appliedStrategyId: number | null = null;
      if (input.apply && finalProposal.diff.length > 0) {
        const applied = await storage.saveStrategy({
          config: finalProposal.proposedConfig,
          changeSummary: finalProposal.changeSummary,
          rationale: finalProposal.rationale,
          evidenceChartIds: finalProposal.evidenceChartIds,
          recordProposal: false
        });
        appliedStrategyId = applied.id;
      }

      const nextId = optimizations.reduce((max, r) => Math.max(max, r.id), 0) + 1;
      const run: OptimizationRunRecord = {
        id: nextId,
        ownerId: repo.ownerId,
        triggerType: input.triggerType,
        analyzerMode,
        scopeType: 'self',
        targetScope: null,
        selectedUserIds: [],
        selectedChartIds: [],
        sampleCount: verifiedCases.length,
        metrics: {
          accuracyRate: analytics.accuracyRate,
          verifiedCount: analytics.verifiedCount,
          targetedIssues: finalProposal.targetedIssues
        },
        diagnosisMarkdown: finalProposal.diagnosisMarkdown,
        proposedConfig: finalProposal.proposedConfig,
        diff: finalProposal.diff,
        rationale: finalProposal.rationale,
        evidenceChartIds: finalProposal.evidenceChartIds,
        appliedStrategyId,
        status: appliedStrategyId ? 'applied' : 'proposed',
        createdAt: ts,
        resolvedAt: appliedStrategyId ? ts : null
      };
      optimizations.push(run);
      return run;
    },

    async applyOptimization(
      runId: number
    ): Promise<{ run: OptimizationRunRecord; strategy: StrategyProfileRecord }> {
      await ensureReady();
      const isLocalOnlyRun = optimizations.some((item) => item.id === runId) && !remoteOptimizationIds.has(runId);
      if (serverUrl && authenticated && !isLocalOnlyRun) {
        try {
          const res = await apiRequest<{ run: OptimizationRunRecord; appliedStrategy: StrategyProfileRecord }>(
            `/api/v1/strategies/optimizations/${runId}/apply`,
            { method: 'POST' }
          );
          const s = res.appliedStrategy;
          await repo.upsertStrategy(
            {
              version: s.version,
              name: s.name,
              isActive: true,
              config: s.config,
              changeSummary: s.changeSummary,
              rationale: s.rationale,
              evidenceChartIds: s.evidenceChartIds,
              createdBy: s.createdBy,
              createdAt: s.createdAt,
              updatedAt: s.updatedAt
            },
            { markDirty: false }
          );
          remoteOptimizationIds.add(res.run.id);
          return { run: res.run, strategy: s };
        } catch (err) {
          if (!isServerFallbackError(err)) throw err;
          if (!optimizations.some((item) => item.id === runId)) throw err;
        }
      }
      const target = optimizations.find((item) => item.id === runId);
      if (!target) throw new Error('未找到指定优化提案');
      if (target.status !== 'proposed') {
        const active = await storage.getActiveStrategy();
        return { run: target, strategy: active };
      }
      const strategy = await storage.saveStrategy({
        config: target.proposedConfig,
        changeSummary: `采纳优化提案 #${target.id}`,
        rationale: target.rationale || '采纳策略优化建议',
        evidenceChartIds: target.evidenceChartIds,
        recordProposal: false
      });
      target.status = 'applied';
      target.appliedStrategyId = strategy.id;
      target.resolvedAt = nowIso();
      return { run: { ...target }, strategy };
    },

    async rejectOptimization(runId: number): Promise<OptimizationRunRecord> {
      await ensureReady();
      const isLocalOnlyRun = optimizations.some((item) => item.id === runId) && !remoteOptimizationIds.has(runId);
      if (serverUrl && authenticated && !isLocalOnlyRun) {
        try {
          const res = await apiRequest<{ run: OptimizationRunRecord }>(
            `/api/v1/strategies/optimizations/${runId}/reject`,
            { method: 'POST' }
          );
          remoteOptimizationIds.add(res.run.id);
          return res.run;
        } catch (err) {
          if (!isServerFallbackError(err)) throw err;
          if (!optimizations.some((item) => item.id === runId)) throw err;
        }
      }
      const target = optimizations.find((item) => item.id === runId);
      if (!target) throw new Error('未找到指定优化提案');
      target.status = 'rejected';
      target.resolvedAt = nowIso();
      return { ...target };
    },

    async listAiConfigs(): Promise<AiConfigRecord[]> {
      await ensureReady();
      if (shouldUseServerAiConfigsDirect()) {
        // 回环免登：直接读写服务端共享 SQLite 密库，保证渠道 id 与测速/解卦链路一致
        const res = await apiRequest<{ items: AiConfigRecord[] }>('/api/v1/ai/configs');
        return res.items;
      }
      const stored = await listUsableAiConfigs();
      return stored.map(toAiConfigRecord).sort((a, b) => a.id - b.id);
    },

    async upsertAiConfig(input: AiConfigUpsertRequest): Promise<AiConfigRecord> {
      await ensureReady();
      if (shouldUseServerAiConfigsDirect()) {
        const res = await apiRequest<{ config: AiConfigRecord }>('/api/v1/ai/configs', {
          method: 'POST',
          body: JSON.stringify(input)
        });
        return res.config;
      }
      const ts = nowIso();
      const existing = await listUsableAiConfigs();

      if (input.isActive) {
        for (const item of existing) {
          if (item.isActive && item.name !== input.name) {
            await repo.upsertAiConfig({ ...item, isActive: false }, { markDirty: true });
          }
        }
      }

      const matchedByIdName = input.id ? findAiNameById(input.id) : null;
      const prior =
        (matchedByIdName ? await repo.getAiConfig(matchedByIdName) : null) ??
        (await repo.getAiConfig(input.name));
      const preset = PROVIDER_PRESETS[input.provider] ?? PROVIDER_PRESETS.custom;
      const rawApiKey = resolveUpdatedApiKey(input.apiKey, prior?.apiKey);

      if (matchedByIdName && matchedByIdName !== input.name) {
        await repo.deleteAiConfig(matchedByIdName, ts, { markDirty: true });
      }

      const payload: SyncAiConfigPayload = {
        name: input.name,
        provider: input.provider,
        baseUrl: input.baseUrl,
        ...(rawApiKey ? { apiKey: rawApiKey } : {}),
        hasApiKey: Boolean(rawApiKey || prior?.hasApiKey),
        model: input.model || preset.defaultModel,
        contextWindow: input.contextWindow ?? prior?.contextWindow ?? preset.defaultContextWindow,
        reasoningEffort: input.reasoningEffort ?? prior?.reasoningEffort ?? preset.defaultReasoningEffort,
        isActive: input.isActive ?? prior?.isActive ?? false,
        createdAt: prior?.createdAt ?? ts,
        updatedAt: ts,
        deletedAt: null
      };
      await repo.upsertAiConfig(payload, { markDirty: true });
      scheduleAutoSync();
      return toAiConfigRecord(payload);
    },

    async deleteAiConfig(id: number): Promise<void> {
      await ensureReady();
      if (shouldUseServerAiConfigsDirect()) {
        await apiRequest(`/api/v1/ai/configs/${id}`, { method: 'DELETE' });
        return;
      }
      const targetName = findAiNameById(id);
      if (!targetName) return;
      await repo.deleteAiConfig(targetName, nowIso(), { markDirty: true });
      const remaining = await listUsableAiConfigs();
      if (remaining.length > 0 && !remaining.some((c) => c.isActive)) {
        await repo.upsertAiConfig({ ...remaining[0]!, isActive: true }, { markDirty: true });
      }
      scheduleAutoSync();
    },

    async activateAiConfig(id: number): Promise<AiConfigRecord> {
      await ensureReady();
      if (shouldUseServerAiConfigsDirect()) {
        const res = await apiRequest<{ config: AiConfigRecord }>(`/api/v1/ai/configs/${id}/activate`, {
          method: 'POST'
        });
        return res.config;
      }
      const targetName = findAiNameById(id);
      const all = await listUsableAiConfigs();
      const target = targetName ? all.find((c) => c.name === targetName) : null;
      if (!target) throw new Error('未找到指定 AI 渠道');
      const ts = nowIso();
      for (const item of all) {
        await repo.upsertAiConfig(
          {
            ...item,
            isActive: item.name === target.name,
            updatedAt: item.name === target.name ? ts : item.updatedAt
          },
          { markDirty: true }
        );
      }
      scheduleAutoSync();
      return toAiConfigRecord({ ...target, isActive: true, updatedAt: ts });
    },

    async getAiStatus(): Promise<AiStatus> {
      await ensureReady();
      if (shouldUseServerAiConfigsDirect()) {
        const res = await apiRequest<{ aiStatus: AiStatus }>('/api/v1/ai/configs');
        return res.aiStatus;
      }
      const all = await storage.listAiConfigs();
      const active = all.find((c) => c.isActive) ?? all[0] ?? null;
      if (!active) {
        return {
          configured: false,
          provider: null,
          model: '',
          name: '',
          id: null,
          contextWindow: 1048576,
          reasoningEffort: 'auto',
          source: 'none',
          isManaged: false,
          allowUserCustomAi: true,
          managedQuota: { dailyLimit: 0, usedToday: 0, remaining: null }
        };
      }
      const preset = PROVIDER_PRESETS[active.provider] ?? PROVIDER_PRESETS.custom;
      return {
        configured: !preset.requiresApiKey || active.hasApiKey,
        provider: active.provider,
        model: active.model,
        name: active.name,
        id: active.id,
        contextWindow: active.contextWindow,
        reasoningEffort: active.reasoningEffort,
        source: active.isManaged ? 'managed' : 'personal',
        isManaged: Boolean(active.isManaged),
        allowUserCustomAi: true,
        managedQuota: { dailyLimit: 0, usedToday: 0, remaining: null }
      };
    }
  };

  const runOfflineAiStream = async (
    chart: ChartResult,
    onEvent: (event: AiSseEvent) => void,
    optionsStream: {
      followUpQuestion?: string;
      signal?: AbortSignal;
    }
  ): Promise<void> => {
    await ensureReady();
    const startedMs = Date.now();
    const [activeStrategy, rawAiConfigs, detail, rawReadings, rawVerifications] = await Promise.all([
      storage.getActiveStrategy(),
      listUsableAiConfigs(),
      storage.getReadingDetail(chart.chartId),
      repo.listReadings({ includeDeleted: false }),
      repo.listVerifications({ includeDeleted: false })
    ]);

    const activeCfg = rawAiConfigs.find((c) => c.isActive) ?? rawAiConfigs[0] ?? null;
    if (!activeCfg) {
      throw new Error('尚未配置并激活外部 AI 服务；请先前往设置配置 AI 模型或选择管理员托管渠道');
    }
    const runtimeConfig = normalizeAiRuntimeConfig(activeCfg);
    const preset = PROVIDER_PRESETS[runtimeConfig.provider] ?? PROVIDER_PRESETS.custom;
    const canCallExternal =
      Boolean(runtimeConfig.baseUrl) &&
      (!preset.requiresApiKey || Boolean(runtimeConfig.apiKey));
    if (!canCallExternal) {
      throw new Error(`当前激活的 AI 服务（${runtimeConfig.name}）缺少 API Key 或 Base URL，请先前往设置补全配置`);
    }

    const verMap = new Map(rawVerifications.map((v) => [v.chartId, v]));
    const relatedCases: RelatedVerifiedCase[] = [];
    for (const r of rawReadings) {
      if (relatedCases.length >= 5) break;
      if (r.chartId === chart.chartId || r.mode !== chart.mode) {
        continue;
      }
      const v = verMap.get(r.chartId);
      if (!v || v.outcome === 'pending') continue;
      relatedCases.push({
        chartId: r.chartId,
        mode: r.mode,
        categoryId: r.categoryId,
        categoryName: r.categoryName,
        benName: r.benName,
        bianName: r.bianName,
        outcome: v.outcome,
        timingMatch: v.timingMatch,
        feedbackTags: v.feedbackTags,
        actualEvent: v.actualEvent,
        userNotes: v.userNotes
      });
    }

    const prompt = buildDirectReadingMessages(chart, activeStrategy, {
      history: (detail?.interpretations ?? []).map((t) => ({ role: t.role, content: t.content })),
      followUpQuestion: optionsStream.followUpQuestion ?? '',
      relatedCases,
      contextWindow: runtimeConfig.contextWindow
    });

    await runSharedOfflineAiStream({
      chartId: chart.chartId,
      strategy: { id: activeStrategy.id, version: activeStrategy.version, name: activeStrategy.name },
      runtime: {
        name: runtimeConfig.name,
        provider: runtimeConfig.provider,
        protocol: runtimeConfig.protocol,
        model: runtimeConfig.model,
        contextWindow: runtimeConfig.contextWindow,
        reasoningEffort: runtimeConfig.reasoningEffort
      },
      followUpQuestion: optionsStream.followUpQuestion,
      signal: optionsStream.signal,
      startedMs,
      clientUidPrefix: 'web',
      nowIso,
      onEvent,
      storage,
      streamExternal: async (emit) => {
        const res = await streamAiCompletion(runtimeConfig, {
          systemPrompt: prompt.systemPrompt,
          messages: prompt.messages,
          reasoningEffort: runtimeConfig.reasoningEffort,
          signal: optionsStream.signal,
          transport: createFetchTransport(fetchFn),
          onEvent: emit
        });
        return {
          text: res.text,
          usage: res.usage,
          provider: runtimeConfig.provider,
          model: res.model || runtimeConfig.model
        };
      }
    });
  };

  /* ==========================================================================
   * 5 Consolidated Admin Workspaces — 100% aligned with apps/server `/api/v1/admin/*`
   * ========================================================================== */
  const adminApi = createHostAdminApi(apiRequest);

  const apiClient: HostApiClient = {
    isOnline: () => Boolean(serverUrl),
    getServerUrl: () => serverUrl,

    async getAuthState(): Promise<HostAuthState> {
      await ensureReady();
      const state = await fetchAuthStateFromServer(serverUrl, apiRequest);
      if (state.policy) serverAuthPolicy = { requireLoginToAccess: Boolean(state.policy.requireLoginToAccess) };
      authenticated = Boolean(state.user);
      if (!authenticated) remoteOptimizationIds.clear();
      cookieSessionActive = Boolean(state.user || state.accessSession);
      return state;
    },

    async verifyInviteCode(code: string) {
      const res = await apiRequest<{
        invitePreview?: { valid: boolean; message?: string; role?: string } | null;
      }>(`/api/v1/auth/policy?invite=${encodeURIComponent(code)}`);
      return res.invitePreview ?? { valid: false, message: '邀请码无效' };
    },

    async login(req) {
      const res = await apiRequest<{ token?: string }>('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify(req)
      });
      if (res.token) {
        bearerToken = res.token;
        accessPassToken = null;
      }
      return apiClient.getAuthState();
    },

    async register(req) {
      const res = await apiRequest<{ token?: string; pendingApproval?: boolean; message?: string }>(
        '/api/v1/auth/register',
        { method: 'POST', body: JSON.stringify(req) }
      );
      if (res.token) {
        bearerToken = res.token;
        accessPassToken = null;
      }
      const state = await apiClient.getAuthState();
      return { ...state, pendingApproval: res.pendingApproval, message: res.message };
    },

    async redeemAccessCode(req) {
      const res = await apiRequest<{ passToken?: string }>('/api/v1/auth/access-code/verify', {
        method: 'POST',
        body: JSON.stringify(req)
      });
      if (res.passToken) {
        accessPassToken = res.passToken;
        bearerToken = null;
      }
      return apiClient.getAuthState();
    },

    async logout() {
      await ensureReady();
      if (serverUrl) {
        await apiRequest('/api/v1/auth/logout', { method: 'POST' }).catch(() => undefined);
        await apiRequest('/api/v1/auth/access-code/logout', { method: 'POST' }).catch(() => undefined);
      }
      bearerToken = null;
      accessPassToken = null;
      authenticated = false;
      cookieSessionActive = false;
      clearAutoSyncTimer();
      return apiClient.getAuthState();
    },

    updateProfile: async (req) =>
      (
        await apiRequest<{ user: UserRecord }>('/api/v1/auth/profile', {
          method: 'PUT',
          body: JSON.stringify(req)
        })
      ).user,

    listSessions: async () => {
      await ensureReady();
      if (!serverUrl) return [];
      const res = await apiRequest<{ items: SessionRecord[] }>('/api/v1/auth/sessions');
      return res.items;
    },

    revokeSession: async (id) => {
      await apiRequest(`/api/v1/auth/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },

    async streamInterpret(req, onEvent, signal) {
      await ensureReady();
      if (serverUrl && canUseServerPersonalApi()) {
        let onlineStrategyVersion: number | null = null;
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
        else if (accessPassToken) headers['X-Access-Pass'] = accessPassToken;

        const onlineQuestion = req.followUpQuestion;
        let payload: typeof req & { chart?: unknown } = req;
        if (!payload.chart && payload.chartId) {
          // 回环免登下本地卦盘未在服务端落盘：自动补齐 chart 触发服务端自动落盘，保证后续追问命中 chartId
          const detail = await storage.getReadingDetail(payload.chartId).catch(() => null);
          if (detail?.chart) payload = { ...payload, chart: detail.chart };
        }
        const res = await fetchFn(`${serverUrl}/api/v1/ai/interpret`, {
          method: 'POST',
          headers,
          credentials: 'include',
          signal,
          body: JSON.stringify(payload)
        });
        if (!res.ok) {
          const errBody = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
          const error = new Error(errBody?.error || `流式解卦请求失败（HTTP ${res.status}）`) as Error & {
            status?: number;
            code?: string;
          };
          error.status = res.status;
          error.code = errBody?.code;
          throw error;
        }
        await consumeServerSseStream(res, async (ev) => {
          if (ev.type === 'meta' && ev.strategy) onlineStrategyVersion = ev.strategy.version;
          if (ev.type === 'done') {
            onEvent(await persistOnlineDone(ev, req.chartId, onlineQuestion, onlineStrategyVersion));
            return;
          }
          onEvent(ev);
        });
        return;
      }
      if (serverUrl) {
        throw new Error('尚未登录自建服务器或缺少有效访问凭据，无法使用服务端 AI 解卦；请先登录或使用有效访问码');
      }

      const detail = req.chartId ? await storage.getReadingDetail(req.chartId) : null;
      const chart = (detail?.chart ?? req.chart) as unknown as ChartResult | undefined;
      if (!chart) {
        onEvent({ type: 'error', error: '本地未找到指定卦盘数据' });
        return;
      }
      await runOfflineAiStream(chart, onEvent, {
        followUpQuestion: req.followUpQuestion,
        signal
      });
    },

    async streamFollowUp(req, onEvent, signal) {
      await ensureReady();
      if (serverUrl && canUseServerPersonalApi()) {
        let onlineStrategyVersion: number | null = null;
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
        else if (accessPassToken) headers['X-Access-Pass'] = accessPassToken;

        const onlineQuestion = req.question;
        const res = await fetchFn(`${serverUrl}/api/v1/ai/followup`, {
          method: 'POST',
          headers,
          credentials: 'include',
          signal,
          body: JSON.stringify(req)
        });
        if (!res.ok) {
          const errBody = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
          const error = new Error(errBody?.error || `同盘追问请求失败（HTTP ${res.status}）`) as Error & {
            status?: number;
            code?: string;
          };
          error.status = res.status;
          error.code = errBody?.code;
          throw error;
        }
        await consumeServerSseStream(res, async (ev) => {
          if (ev.type === 'meta' && ev.strategy) onlineStrategyVersion = ev.strategy.version;
          if (ev.type === 'done') {
            onEvent(await persistOnlineDone(ev, req.chartId, onlineQuestion, onlineStrategyVersion));
            return;
          }
          onEvent(ev);
        });
        return;
      }
      if (serverUrl) {
        throw new Error('尚未登录自建服务器或缺少有效访问凭据，无法使用服务端 AI 追问；请先登录或使用有效访问码');
      }

      const detail = await storage.getReadingDetail(req.chartId);
      if (!detail) {
        onEvent({ type: 'error', error: '未找到锁定原盘，无法追问' });
        return;
      }
      await runOfflineAiStream(detail.chart as unknown as ChartResult, onEvent, {
        followUpQuestion: req.question,
        signal
      });
    },

    async testAiConnection(config) {
      await ensureReady();
      if (serverUrl && canUseServerPersonalApi()) {
        try {
          return await apiRequest('/api/v1/ai/test', { method: 'POST', body: JSON.stringify(config) });
        } catch (err) {
          if (!isServerFallbackError(err)) throw err;
        }
      }
      const matchedName = config.id ? findAiNameById(config.id) : null;
      const stored = matchedName ? await repo.getAiConfig(matchedName) : null;
      const draft = stored
        ? {
            ...stored,
            ...config,
            apiKey: resolveUpdatedApiKey(config.apiKey, stored.apiKey)
          }
        : config;
      return testAiConnection(draft, { transport: createFetchTransport(fetchFn) });
    },

    async fetchAiModels(config) {
      await ensureReady();
      if (serverUrl && canUseServerPersonalApi()) {
        try {
          return await apiRequest('/api/v1/ai/models', { method: 'POST', body: JSON.stringify(config) });
        } catch (err) {
          if (!isServerFallbackError(err)) throw err;
        }
      }
      const matchedName = config.id ? findAiNameById(config.id) : null;
      const stored = matchedName ? await repo.getAiConfig(matchedName) : null;
      const draft = stored
        ? {
            ...stored,
            ...config,
            apiKey: resolveUpdatedApiKey(config.apiKey, stored.apiKey)
          }
        : config;
      return fetchProviderModels(draft, { transport: createFetchTransport(fetchFn) });
    },

    admin: adminApi
  };

  const runServerSyncTask = createSingleFlight(
    async (decisions: SyncConflictResolutionItem[]): Promise<SyncPushPullResponse> => {
      clearAutoSyncTimer();
      autoSyncInFlight = true;
      runtimeSyncState = 'syncing';
      runtimeSyncError = null;
      try {
        const engine = await createServerSyncEngine();
        const result = await engine.sync({ conflictDecisions: decisions });
        const hasConflicts = result.report.conflictCount > 0;
        runtimeSyncState = hasConflicts ? 'conflict' : 'synced';
        return {
          ok: true,
          protocolVersion: SYNC_PROTOCOL_VERSION,
          nextCursor: result.cursor,
          serverTime: result.serverTime,
          changes: {
            readings: [],
            verifications: [],
            interpretations: [],
            strategies: [],
            aiConfigs: []
          },
          tombstones: [],
          report: result.report,
          strategyDeployment: result.strategyDeployment
        };
      } catch (err) {
        runtimeSyncState = 'error';
        runtimeSyncError = err instanceof Error ? err.message : String(err);
        throw err;
      } finally {
        autoSyncInFlight = false;
      }
    },
    { shouldQueue: (decisions) => decisions.length > 0 }
  );

  const syncBridge: AppHostAdapter['syncBridge'] = {
    async getStatus(): Promise<HostSyncStatus> {
      await ensureReady();
      const state = await repo.getSyncState();
      const persistedCloud =
        runtimeCloudTarget ??
        (state.targetConfig && state.targetConfig.provider !== 'server' ? state.targetConfig : null);
      return {
        mode: serverUrl ? 'server' : (persistedCloud?.provider ?? 'offline'),
        state: runtimeSyncState ?? (state.lastSyncedAt ? 'synced' : 'idle'),
        serverUrl,
        lastSyncedAt: state.lastSyncedAt,
        cursor: state.cursor,
        cloudTarget: persistedCloud ? stripCloudTargetSecrets(persistedCloud) : null,
        errorMessage: runtimeSyncError,
        autoSyncEnabled
      };
    },

    async setAutoSyncEnabled(enabled: boolean): Promise<HostSyncStatus> {
      autoSyncEnabled = enabled;
      if (!enabled) {
        clearAutoSyncTimer();
      }
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          window.localStorage.setItem('yijing:auto_sync_enabled', enabled ? '1' : '0');
        }
      } catch {
        // Ignore storage write errors in sandboxed iframes.
      }
      return syncBridge.getStatus();
    },

    async setServerUrl(url: string | null) {
      await ensureReady();
      const normalized = url?.trim() ? url.trim().replace(/\/+$/, '') : null;
      if (normalized && !isSafeEndpointUrl(normalized, true)) {
        throw new Error('服务器地址在公网须使用 HTTPS（本机/局域网允许 HTTP），且不能含内嵌凭据');
      }
      const changed = normalized !== serverUrl;
      // 主动断开写入防回弹标记，再次配置则清除
      writeDefaultServerDisabled(normalized === null);
      if (changed) {
        bearerToken = null;
        accessPassToken = null;
        authenticated = false;
        cookieSessionActive = false;
        serverRuntimeMode = null;
        serverAuthPolicy = null;
        remoteOptimizationIds.clear();
        clearAutoSyncTimer();
        runtimeSyncState = null;
        runtimeSyncError = null;
      }
      serverUrl = normalized;
      await primeServerPolicy();
      await repo.updateSyncState({
        ...(changed ? { cursor: 0 } : {}),
        targetConfig: normalized
          ? { provider: 'server', serverUrl: normalized, includeAiKeys: true }
          : (runtimeCloudTarget ? stripCloudTargetSecrets(runtimeCloudTarget) : null)
      });
      return syncBridge.getStatus();
    },

    async preflightServerSync(): Promise<SyncPreflightResponse> {
      const engine = await createServerSyncEngine();
      return engine.preflight();
    },

    runServerSync: (decisions: SyncConflictResolutionItem[] = []) => runServerSyncTask.run(decisions),

    async saveCloudTarget(target: CloudSyncTargetConfig | null, passphrase?: string) {
      await ensureReady();
      const currentState = await repo.getSyncState();
      const previousCloud =
        runtimeCloudTarget ??
        (currentState.targetConfig && currentState.targetConfig.provider !== 'server'
          ? currentState.targetConfig
          : null);
      if (!target) {
        runtimeCloudTarget = null;
        runtimeCloudPassphrase = null;
        await repo.updateSyncState({
          ...(previousCloud || currentState.targetConfig ? { cloudWatermarks: {} } : {}),
          targetConfig: serverUrl ? { provider: 'server', serverUrl, includeAiKeys: true } : null
        });
        return syncBridge.getStatus();
      }
      const parsed = CloudSyncTargetConfigSchema.parse(target);
      const targetChanged = !previousCloud || cloudTargetIdentity(previousCloud) !== cloudTargetIdentity(parsed);
      runtimeCloudTarget = parsed;
      if (passphrase) runtimeCloudPassphrase = passphrase;
      await repo.updateSyncState({
        ...(targetChanged ? { cloudWatermarks: {} } : {}),
        targetConfig: stripCloudTargetSecrets(parsed)
      });
      return syncBridge.getStatus();
    },

    async runCloudSync(passphrase?: string) {
      await ensureReady();
      const target = runtimeCloudTarget;
      if (!target) throw new Error('请先配置 WebDAV 或 S3 目标端点与访问凭据');
      const secretPass = passphrase ?? runtimeCloudPassphrase;
      if (!secretPass) throw new Error('个人云 E2EE 同步必须提供加密口令');

      const store =
        target.provider === 'webdav'
          ? new WebDavSyncTransport({ config: target, fetch: fetchFn })
          : new S3SyncTransport({ config: target, fetch: fetchFn });
      const engine = new CloudSyncEngine({
        repository: repo,
        store,
        passphrase: secretPass,
        includeAiKeys: true
      });
      const res = await engine.sync();
      return {
        ok: true,
        summary: `${target.provider.toUpperCase()} E2EE 同步完成：上传 ${res.mergeReport.pushed} 项，拉取 ${res.mergeReport.pulled} 项`,
        syncedAt: res.manifest.updatedAt
      };
    },

    async exportArchive(opts = {}) {
      await ensureReady();
      return exportYijingArchive(repo, {
        scope: opts.scope ?? 'full',
        includeAiKeys: Boolean(opts.includeAiKeys),
        passphrase: opts.passphrase,
        chartIds: opts.chartIds,
        appVersion
      });
    },

    async importArchive(raw: unknown, passphrase?: string) {
      await ensureReady();
      const result = await importYijingArchive(repo, raw, {
        passphrase,
        markDirty: true
      });
      return {
        readings: result.archive.data.readings.length,
        verifications: result.archive.data.verifications.length,
        interpretations: result.mergeResult.report.byEntity.interpretations.accepted,
        strategies: result.archive.data.strategies.length,
        aiConfigs: result.archive.data.aiConfigs.filter((c) => !c.deletedAt).length
      };
    }
  };

  return {
    platform: 'web',
    appVersion,
    storage,
    apiClient,
    syncBridge
  };
}
