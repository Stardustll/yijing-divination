import {
  buildDirectReadingMessages,
  buildDualEngineProposal,
  buildLocalRuleInterpretation,
  computeContextBudget,
  fetchProviderModels,
  maskApiKey,
  normalizeAiRuntimeConfig,
  PROVIDER_PRESETS,
  streamAiCompletion,
  testAiConnection as probeAiEndpoint,
  type HttpTransport,
  type RelatedVerifiedCase
} from '@yijing/ai';
import {
  computeVerificationAnalytics,
  type AppHostAdapter,
  type ArchiveImportSummary,
  type HostAdminApi,
  type HostApiClient,
  type HostAuthState,
  type HostLocalStorage,
  type HostSyncBridge,
  type HostSyncStatus
} from '@yijing/app-features';
import {
  CloudSyncTargetConfigSchema,
  DEFAULT_STRATEGY_CONFIG,
  type AiConfigRecord,
  type AiConfigUpsertRequest,
  type AiInterpretationRecord,
  type AiSseEvent,
  type AiStatus,
  type ArchiveScope,
  type CategoryId,
  type CloudSyncTargetConfig,
  type FollowUpRequest,
  type InterpretRequest,
  type ListReadingsQuery,
  type ListReadingsResponse,
  type OptimizationRunRecord,
  type ReadingDetail,
  type ReadingRecord,
  type RunOptimizationRequest,
  type StrategyProfileRecord,
  type SyncAiConfigPayload,
  type SyncConflictResolutionItem,
  type SyncPreflightResponse,
  type SyncPushPullResponse,
  type SyncReadingPayload,
  type UpdateStrategyRequest,
  type UpsertVerificationRequest,
  type VerificationRecord,
  type YijingArchiveEncryptedV2,
  type YijingArchivePlainV2
} from '@yijing/contracts';
import { validateAndClampStrategyPatch, type ChartResult } from '@yijing/core';
import {
  assertSafeSyncUrl,
  CloudSyncEngine,
  exportYijingArchive,
  importYijingArchive,
  S3SyncTransport,
  ServerSyncEngine,
  WebDavSyncTransport,
  type LocalRepository,
  type SqlExecutor
} from '@yijing/sync';
import {
  exportMobileArchiveFile,
  importMobileArchiveFile,
  type ExportMobileArchiveFileResult,
  type MobileFileBridgeOptions
} from '../native/fileBridge';
import {
  consumeSseFrames,
  createMobileFetch,
  createMobileHttpTransport,
  type CapacitorHttpLike
} from '../native/nativeHttp';
import {
  createMobileSecureVault,
  type MobileSecureVault
} from '../native/secureVault';
import { createMobileRepository } from '../native/sqliteExecutor';

const VAULT_KEYS = {
  serverUrl: 'sync.serverUrl',
  bearerToken: 'auth.bearerToken',
  accessPassToken: 'auth.accessPassToken',
  cloudPassphrase: 'sync.cloudPassphrase',
  cloudCredential: 'sync.cloudCredential',
  autoSyncEnabled: 'sync.autoSyncEnabled',
  optimizations: 'meta.optimizations',
  dbEncryptionSecret: 'db.encryptionSecret',
  aiKeyPrefix: 'ai.apiKey.'
} as const;

/** Configuration options for creating the Capacitor mobile `AppHostAdapter`. */
export interface CreateMobileHostOptions {
  ownerId?: string;
  deviceId?: string;
  database?: string;
  encryptedDb?: boolean;
  appVersion?: string;
  initialServerUrl?: string | null;
  sqlExecutor?: SqlExecutor;
  repository?: LocalRepository;
  vault?: MobileSecureVault;
  nativeHttp?: boolean;
  capacitorHttp?: CapacitorHttpLike;
  fetchImpl?: typeof globalThis.fetch;
  fileBridge?: MobileFileBridgeOptions;
}

/** Extended mobile host adapter exposing native archive export/import helpers and diagnostics. */
export interface MobileHostAdapter extends AppHostAdapter {
  readonly platform: 'mobile';
  readonly storageBackend: 'sqlite' | 'indexeddb' | 'memory';
  readonly repository: LocalRepository;
  readonly vault: MobileSecureVault;
  exportArchiveToDevice(options?: {
    scope?: ArchiveScope;
    includeAiKeys?: boolean;
    passphrase?: string;
  }): Promise<ExportMobileArchiveFileResult>;
  importArchiveFromDevice(
    source?: File | { path: string },
    passphrase?: string
  ): Promise<ArchiveImportSummary>;
}

/** Parameters for `interpretChartStream` handling both online server SSE and offline direct AI. */
export interface InterpretChartStreamParams {
  serverUrl: string | null;
  bearerToken: string | null;
  accessPassToken: string | null;
  endpointPath: '/api/v1/ai/interpret' | '/api/v1/ai/followup';
  requestBody: InterpretRequest | FollowUpRequest;
  chart?: ChartResult;
  followUpQuestion?: string;
  allowLocalFallback: boolean;
  storage: HostLocalStorage;
  resolveOfflineAiConfig: () => Promise<{
    record: AiConfigRecord;
    rawApiKey: string;
  }>;
  fetchFn: typeof globalThis.fetch;
  aiTransport: HttpTransport;
  onEvent: (event: AiSseEvent) => void;
  /**
   * Optional persistence hook for server-streamed AI turns. The mobile host stores online
   * turns with `markDirty: false` so synced server data is not pushed back as local dirt.
   */
  persistServerTurn?: (record: Omit<AiInterpretationRecord, 'id'>) => Promise<AiInterpretationRecord>;
  signal?: AbortSignal;
}

function getChartSummary(chart: ChartResult): string {
  if (chart.mode === 'liuyao' && chart.liuyao) return chart.liuyao.diagnosis.summary;
  if (chart.mode === 'meihua' && chart.meihua) return chart.meihua.diagnosis.summary;
  if (chart.zhouyi) return chart.zhouyi.diagnosis.summary;
  return '';
}

function buildQueryString(params: Record<string, unknown> | undefined): string {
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

function sanitizeCloudTargetForState(target: CloudSyncTargetConfig): {
  sanitized: CloudSyncTargetConfig;
  credential: string | null;
} {
  if (target.provider === 'webdav') {
    const { password, ...rest } = target;
    return {
      sanitized: { ...rest, hasCredential: Boolean(password || target.hasCredential) },
      credential: password ?? null
    };
  }
  const { secretAccessKey, ...rest } = target;
  return {
    sanitized: { ...rest, hasCredential: Boolean(secretAccessKey || target.hasCredential) },
    credential: secretAccessKey ?? null
  };
}

/**
 * Check whether an API request error indicates missing/expired authentication rather than
 * a business or transport failure.
 *
 * @param err Error thrown by `apiRequest`.
 * @returns True for HTTP 401 or `ACCESS_REQUIRED` errors.
 */
function isAuthRequiredError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const apiError = err as Error & { status?: number; code?: string };
  return apiError.status === 401 || apiError.code === 'ACCESS_REQUIRED';
}

/**
 * Wrap a repository so AI API keys are always persisted in the secure vault, never in SQLite,
 * while read/export calls still expose vault keys to preserve `includeAiKeys` semantics.
 *
 * @param repository Underlying local repository.
 * @param vault Mobile secure vault holding per-channel API keys.
 * @returns Repository proxy for host storage, sync engines, and archive import/export.
 */
function withVaultAiKeys(repository: LocalRepository, vault: MobileSecureVault): LocalRepository {
  const attachKey = async (cfg: SyncAiConfigPayload): Promise<SyncAiConfigPayload> => {
    const apiKey = await vault.get(`${VAULT_KEYS.aiKeyPrefix}${cfg.name}`);
    return apiKey ? { ...cfg, apiKey, hasApiKey: true } : cfg;
  };
  const persistAndStripKey = async (config: SyncAiConfigPayload): Promise<SyncAiConfigPayload> => {
    const { apiKey, ...rest } = config;
    const trimmed = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (!trimmed) {
      return { ...rest, hasApiKey: config.hasApiKey };
    }
    await vault.set(`${VAULT_KEYS.aiKeyPrefix}${config.name}`, trimmed);
    return { ...rest, hasApiKey: true };
  };
  const attachSnapshotKeys = async (
    snapshot: Awaited<ReturnType<LocalRepository['exportSnapshot']>>,
    includeAiKeys?: boolean
  ) => {
    if (!includeAiKeys) return snapshot;
    const aiConfigs = await Promise.all(
      snapshot.changes.aiConfigs.map((cfg) => attachKey(cfg))
    );
    return { ...snapshot, changes: { ...snapshot.changes, aiConfigs } };
  };
  const wrap = (inner: LocalRepository): LocalRepository =>
    new Proxy(inner, {
      get(target, prop) {
        if (prop === 'upsertAiConfig') {
          return async (
            config: SyncAiConfigPayload,
            options?: Parameters<LocalRepository['upsertAiConfig']>[1]
          ) => inner.upsertAiConfig(await persistAndStripKey(config), options);
        }
        if (prop === 'getAiConfig') {
          return async (name: string) => {
            const cfg = await inner.getAiConfig(name);
            return cfg ? attachKey(cfg) : null;
          };
        }
        if (prop === 'listAiConfigs') {
          return async (options?: Parameters<LocalRepository['listAiConfigs']>[0]) => {
            const configs = await inner.listAiConfigs(options);
            return Promise.all(configs.map((cfg) => attachKey(cfg)));
          };
        }
        if (prop === 'deleteAiConfig') {
          return async (
            name: string,
            deletedAt?: string,
            options?: Parameters<LocalRepository['deleteAiConfig']>[2]
          ) => {
            const deleted = await inner.deleteAiConfig(name, deletedAt, options);
            await vault.remove(`${VAULT_KEYS.aiKeyPrefix}${name}`);
            return deleted;
          };
        }
        if (prop === 'exportSnapshot') {
          return async (options?: Parameters<LocalRepository['exportSnapshot']>[0]) =>
            attachSnapshotKeys(await inner.exportSnapshot(options), options?.includeAiKeys);
        }
        if (prop === 'exportDirtyChanges') {
          return async (options?: Parameters<LocalRepository['exportDirtyChanges']>[0]) =>
            attachSnapshotKeys(await inner.exportDirtyChanges(options), options?.includeAiKeys);
        }
        if (prop === 'transaction') {
          return <T>(fn: (txRepo: LocalRepository) => Promise<T>) =>
            inner.transaction((txRepo) => fn(wrap(txRepo)));
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      }
    });
  return wrap(repository);
}

/**
 * Stream a chart interpretation or locked-chartId follow-up via `@yijing/ai`:
 * - When connected to a self-hosted server, consumes `/api/v1/ai/interpret` or `/api/v1/ai/followup` SSE;
 * - When offline, builds zero-hallucination messages via `buildDirectReadingMessages`, streams external
 *   providers via `streamAiCompletion` over `HttpTransport`, or runs `buildLocalRuleInterpretation` offline.
 *
 * @param params Online/offline AI execution parameters, storage callbacks, and SSE event handler.
 */
export async function interpretChartStream(params: InterpretChartStreamParams): Promise<void> {
  const { serverUrl, bearerToken, accessPassToken, onEvent, signal } = params;
  const hasServerAuth = Boolean(bearerToken || accessPassToken);
  const trimmedFollowUp = params.followUpQuestion?.trim() || '';
  const requestChartId = (params.requestBody as { chartId?: string }).chartId;

  if (serverUrl) {
    if (!hasServerAuth && !params.allowLocalFallback) {
      throw new Error(
        '尚未登录自建服务器或提供有效访问码，无法调用服务端 AI 解卦；请先登录/兑换访问码或开启本地回退'
      );
    }
    if (hasServerAuth) {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream'
      };
      if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
      else if (accessPassToken) headers['X-Access-Pass'] = accessPassToken;

      const res = await params.fetchFn(`${serverUrl}${params.endpointPath}`, {
        method: 'POST',
        headers,
        signal,
        body: JSON.stringify(params.requestBody)
      });
      if (res.ok) {
        let metaStrategy: { id: number; version: number; name: string } | null = null;
        let pendingDone: Promise<void> = Promise.resolve();
        await consumeSseFrames(
          res,
          (event) => {
            if (event.type === 'meta') {
              metaStrategy = event.strategy;
              onEvent(event);
              return;
            }
            if (event.type !== 'done') {
              onEvent(event);
              return;
            }
            pendingDone = pendingDone.then(async () => {
              const record = event.interpretationRecord;
              const userRecord =
                (event as typeof event & { userInterpretationRecord?: AiInterpretationRecord | null })
                  .userInterpretationRecord ?? null;
              const chartId =
                event.chartId ?? record?.chartId ?? userRecord?.chartId ?? params.chart?.chartId ?? requestChartId ?? '';
              const persistTurn =
                params.persistServerTurn ??
                ((turn: Omit<AiInterpretationRecord, 'id'>) =>
                  params.storage.appendInterpretation(turn));
              if (trimmedFollowUp || userRecord) {
                await persistTurn({
                  clientUid:
                    userRecord?.clientUid ||
                    `mob-u-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                  chartId,
                  role: 'user',
                  content: userRecord?.content || trimmedFollowUp,
                  providerName: userRecord?.providerName || event.provider,
                  model: userRecord?.model || event.model,
                  strategyVersionId:
                    userRecord?.strategyVersionId ?? metaStrategy?.id ?? record?.strategyVersionId ?? null,
                  strategyVersion:
                    userRecord?.strategyVersion ?? metaStrategy?.version ?? record?.strategyVersion ?? null,
                  promptSnapshot: userRecord?.promptSnapshot ?? null,
                  usage: userRecord?.usage ?? null,
                  createdAt: userRecord?.createdAt || new Date().toISOString()
                });
              }
              const savedAssistant = await persistTurn({
                clientUid:
                  record?.clientUid ||
                  `mob-a-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                chartId,
                role: record?.role ?? 'assistant',
                content: event.interpretation,
                providerName: record?.providerName || event.provider,
                model: record?.model || event.model,
                strategyVersionId: record?.strategyVersionId ?? metaStrategy?.id ?? null,
                strategyVersion: record?.strategyVersion ?? metaStrategy?.version ?? null,
                promptSnapshot: record?.promptSnapshot ?? null,
                usage: event.usage ?? record?.usage ?? null,
                createdAt: record?.createdAt || new Date().toISOString()
              });
              onEvent({ ...event, interpretationRecord: savedAssistant });
            });
          },
          signal
        );
        await pendingDone;
        return;
      }
      const errBody = (await res.json().catch(() => null)) as {
        error?: string;
        code?: string;
      } | null;
      const requiresAuth = res.status === 401 || errBody?.code === 'ACCESS_REQUIRED';
      if (!requiresAuth || !params.allowLocalFallback) {
        if (requiresAuth) {
          throw new Error(
            `服务端需要登录或有效访问码（ACCESS_REQUIRED）：${errBody?.error || '请重新登录或兑换访问码'}`
          );
        }
        throw new Error(errBody?.error || `服务端流式解卦失败（HTTP ${res.status}）`);
      }
    }
  }

  const chart = params.chart;
  if (!chart) {
    onEvent({ type: 'error', error: '本地未找到指定卦盘数据' });
    return;
  }

  const startedAt = Date.now();
  const [activeStrategy, detail, resolvedAi] = await Promise.all([
    params.storage.getActiveStrategy(),
    params.storage.getReadingDetail(chart.chartId),
    params.resolveOfflineAiConfig()
  ]);

  const runtimeCfg = normalizeAiRuntimeConfig({
    id: resolvedAi.record.id,
    name: resolvedAi.record.name,
    provider: resolvedAi.record.provider,
    baseUrl: resolvedAi.record.baseUrl,
    apiKey: resolvedAi.rawApiKey,
    model: resolvedAi.record.model,
    contextWindow: resolvedAi.record.contextWindow,
    reasoningEffort: resolvedAi.record.reasoningEffort,
    isActive: true
  });

  const preset = PROVIDER_PRESETS[runtimeCfg.provider];
  const useLocalRule =
    runtimeCfg.protocol === 'local-rule' ||
    !runtimeCfg.baseUrl ||
    (preset.requiresApiKey && !runtimeCfg.apiKey);

  if (useLocalRule && runtimeCfg.protocol !== 'local-rule' && !params.allowLocalFallback) {
    throw new Error(`当前激活 AI 渠道（${runtimeCfg.name}）缺少 API Key 或 Base URL`);
  }

  if (trimmedFollowUp) {
    await params.storage.appendInterpretation({
      clientUid: `mob-u-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      chartId: chart.chartId,
      role: 'user',
      content: trimmedFollowUp,
      providerName: runtimeCfg.name,
      model: runtimeCfg.model,
      strategyVersionId: activeStrategy.id,
      strategyVersion: activeStrategy.version,
      promptSnapshot: null,
      usage: null,
      createdAt: new Date().toISOString()
    });
  }

  onEvent({
    type: 'meta',
    chartId: chart.chartId,
    strategy: {
      id: activeStrategy.id,
      version: activeStrategy.version,
      name: activeStrategy.name
    },
    isManaged: false,
    provider: useLocalRule ? 'local-rule' : runtimeCfg.provider,
    model: useLocalRule ? 'classical-rule-engine' : runtimeCfg.model,
    contextWindow: runtimeCfg.contextWindow,
    reasoningEffort: useLocalRule ? 'off' : runtimeCfg.reasoningEffort
  });

  const budget = computeContextBudget(runtimeCfg.contextWindow);
  const allReadings = await params.storage.listReadings({ limit: 100, sort: 'verified_desc' });
  const relatedCases: RelatedVerifiedCase[] = allReadings.items
    .filter(
      (r) =>
        r.chartId !== chart.chartId &&
        r.verification &&
        r.verification.outcome !== 'pending' &&
        r.mode === chart.mode
    )
    .slice(0, budget.maxRelatedCases)
    .map((r) => ({
      chartId: r.chartId,
      mode: r.mode,
      categoryId: r.categoryId,
      categoryName: r.categoryName,
      benName: r.benName,
      bianName: r.bianName,
      outcome: r.verification!.outcome,
      timingMatch: r.verification!.timingMatch,
      feedbackTags: r.verification!.feedbackTags,
      actualEvent: r.verification!.actualEvent,
      userNotes: r.verification!.userNotes
    }));

  const prompt = buildDirectReadingMessages(chart, activeStrategy, {
    history: (detail?.interpretations ?? []).map((t) => ({ role: t.role, content: t.content })),
    followUpQuestion: trimmedFollowUp,
    relatedCases,
    contextWindow: runtimeCfg.contextWindow
  });

  let finalText = '';
  let finalUsage: AiInterpretationRecord['usage'] = null;
  let finalProvider: string = useLocalRule ? 'local-rule' : runtimeCfg.provider;
  let finalModel: string = useLocalRule ? 'classical-rule-engine' : runtimeCfg.model;
  let usedFallback = useLocalRule;

  if (!useLocalRule) {
    const result = await streamAiCompletion(runtimeCfg, {
      systemPrompt: prompt.systemPrompt,
      messages: prompt.messages,
      reasoningEffort: runtimeCfg.reasoningEffort,
      signal,
      transport: params.aiTransport,
      onEvent: (ev) => onEvent(ev)
    });
    finalText = result.text;
    finalUsage = result.usage;
    finalProvider = result.provider;
    finalModel = result.model;
  } else {
    finalText = buildLocalRuleInterpretation(chart, activeStrategy, {
      followUpQuestion: trimmedFollowUp,
      appliedGuidelines: prompt.appliedGuidelines
    });
    for (let i = 0; i < finalText.length; i += 96) {
      if (signal?.aborted) {
        throw new DOMException('AI 流式生成已中止', 'AbortError');
      }
      onEvent({ type: 'delta', text: finalText.slice(i, i + 96) });
    }
  }

  const savedAssistant = await params.storage.appendInterpretation({
    clientUid: `mob-a-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    chartId: chart.chartId,
    role: 'assistant',
    content: finalText,
    providerName: usedFallback ? '本地古典理法引擎' : runtimeCfg.name,
    model: finalModel,
    strategyVersionId: activeStrategy.id,
    strategyVersion: activeStrategy.version,
    promptSnapshot: null,
    usage: finalUsage,
    createdAt: new Date().toISOString()
  });

  onEvent({
    type: 'done',
    chartId: chart.chartId,
    interpretation: finalText,
    interpretationRecord: savedAssistant,
    provider: finalProvider,
    model: finalModel,
    latencyMs: Date.now() - startedAt,
    usedFallback,
    isManaged: false,
    usage: finalUsage
  });
}

/**
 * Create the complete Capacitor 7 mobile `AppHostAdapter` (`platform: 'mobile'`):
 * - Native SQLite WAL via `@yijing/sync` `SqlLocalRepository` + `CapacitorSqlExecutor` (with IndexedDB preview fallback);
 * - Secure token/API-key/cloud-credential storage via `MobileSecureVault`;
 * - CORS-free `CapacitorHttp` transport for Sync v3, WebDAV/S3 E2EE personal cloud sync, and direct offline AI;
 * - Full `.yijing` v2 (plain & encrypted) + legacy v1.4.3 archive codec + native SAF/Share Sheet export;
 * - 100% route-aligned `/api/v1/*` API client including all 5 symmetric admin workspaces.
 *
 * @param options Repository, vault, HTTP, and file-bridge overrides.
 * @returns Configured `MobileHostAdapter`.
 */
export function createMobileHost(options: CreateMobileHostOptions = {}): MobileHostAdapter {
  const vault = options.vault ?? createMobileSecureVault();
  const resolveDbEncryptionSecret = async (): Promise<string> => {
    const existing = await vault.get(VAULT_KEYS.dbEncryptionSecret);
    if (existing) return existing;
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    const secret = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    await vault.set(VAULT_KEYS.dbEncryptionSecret, secret);
    return secret;
  };
  const repoSelection = options.repository
    ? { repository: options.repository, backend: 'sqlite' as const }
    : createMobileRepository({
        ownerId: options.ownerId,
        deviceId: options.deviceId,
        database: options.database,
        encrypted: options.encryptedDb,
        encryptionSecret: resolveDbEncryptionSecret,
        sqlExecutor: options.sqlExecutor
      });
  const repo = repoSelection.repository;
  const syncRepository = withVaultAiKeys(repo, vault);
  const appVersion = options.appVersion ?? '2.1.1';

  const mobileFetch = createMobileFetch({
    native: options.nativeHttp,
    capacitorHttp: options.capacitorHttp,
    fetchImpl: options.fetchImpl
  });
  const streamFetch = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const aiTransport = createMobileHttpTransport({
    native: options.nativeHttp,
    capacitorHttp: options.capacitorHttp,
    fetchImpl: options.fetchImpl
  });

  let cachedServerUrl: string | null = options.initialServerUrl
    ? assertSafeSyncUrl(options.initialServerUrl)
    : null;
  let cachedBearerToken: string | null = null;
  let cachedAccessPassToken: string | null = null;
  let authenticated = false;
  let autoSyncEnabled = true;
  let autoSyncTimer: ReturnType<typeof setTimeout> | null = null;
  let autoSyncInFlight = false;
  let runtimeSyncState: HostSyncStatus['state'] | null = null;
  let runtimeSyncError: string | null = null;
  let readyPromise: Promise<void> | null = null;
  const aiIdByName = new Map<string, number>();
  let nextAiId = 1;

  const clearAutoSyncTimer = () => {
    if (autoSyncTimer !== null) {
      clearTimeout(autoSyncTimer);
      autoSyncTimer = null;
    }
  };

  const scheduleAutoSync = () => {
    if (!autoSyncEnabled || !cachedServerUrl || !authenticated || autoSyncInFlight) return;
    clearAutoSyncTimer();
    autoSyncTimer = setTimeout(() => {
      autoSyncTimer = null;
      if (!autoSyncEnabled || !cachedServerUrl || !authenticated || autoSyncInFlight) return;
      void syncBridge.runServerSync().catch(() => undefined);
    }, 1500);
  };

  const ensureAiId = (name: string): number => {
    const existing = aiIdByName.get(name);
    if (existing !== undefined) return existing;
    const assigned = nextAiId++;
    aiIdByName.set(name, assigned);
    return assigned;
  };

  const migrateAiKeysFromDatabase = async (): Promise<void> => {
    const configs = await repo.listAiConfigs({ includeDeleted: true });
    for (const cfg of configs) {
      ensureAiId(cfg.name);
      if (!cfg.apiKey) continue;
      const vaultKeyName = `${VAULT_KEYS.aiKeyPrefix}${cfg.name}`;
      const existingVaultKey = await vault.get(vaultKeyName);
      if (!existingVaultKey) {
        await vault.set(vaultKeyName, cfg.apiKey);
      }
      await repo.upsertAiConfig(
        {
          ...cfg,
          apiKey: undefined,
          hasApiKey: Boolean(existingVaultKey || cfg.apiKey)
        },
        { markDirty: false }
      );
    }
  };

  const ensureBaselineSeeds = async (): Promise<void> => {
    const strategies = await repo.listStrategies();
    if (strategies.length === 0) {
      const ts = new Date().toISOString();
      await repo.upsertStrategy(
        {
          version: 1,
          name: '正统基线策略 v1',
          isActive: true,
          config: structuredClone(DEFAULT_STRATEGY_CONFIG),
          changeSummary: '正统古法默认权重与解卦基线',
          rationale: '遵循《增删卜易》《梅花易数》《易学启蒙》原典口径',
          evidenceChartIds: [],
          createdBy: 'system',
          createdAt: ts,
          updatedAt: ts
        },
        { markDirty: false }
      );
    }

    const aiConfigs = await repo.listAiConfigs({ includeDeleted: false });
    if (aiConfigs.length === 0) {
      const ts = new Date().toISOString();
      await repo.upsertAiConfig(
        {
          name: '本地古典理法引擎',
          provider: 'local-rule',
          baseUrl: '',
          hasApiKey: false,
          model: 'classical-rule-engine',
          contextWindow: 1048576,
          reasoningEffort: 'off',
          isActive: true,
          createdAt: ts,
          updatedAt: ts,
          deletedAt: null
        },
        { markDirty: false }
      );
    }
    await migrateAiKeysFromDatabase();
  };

  const ensureReady = async (): Promise<void> => {
    if (!readyPromise) {
      readyPromise = (async () => {
        await repo.init();
        await ensureBaselineSeeds();
        const [savedUrl, savedToken, savedPass, savedAutoSync] = await Promise.all([
          vault.get(VAULT_KEYS.serverUrl),
          vault.get(VAULT_KEYS.bearerToken),
          vault.get(VAULT_KEYS.accessPassToken),
          vault.get(VAULT_KEYS.autoSyncEnabled)
        ]);
        if (savedAutoSync === '0' || savedAutoSync === 'false') {
          autoSyncEnabled = false;
        }
        if (options.initialServerUrl) {
          cachedServerUrl = assertSafeSyncUrl(options.initialServerUrl);
          await vault.set(VAULT_KEYS.serverUrl, cachedServerUrl);
        } else if (savedUrl) {
          cachedServerUrl = assertSafeSyncUrl(savedUrl);
        }
        cachedBearerToken = savedToken;
        cachedAccessPassToken = savedPass;
      })();
    }
    await readyPromise;
  };

  const apiRequest = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
    await ensureReady();
    if (!cachedServerUrl) {
      throw new Error('尚未连接自建服务器，请先在同步中心配置服务器地址');
    }
    const headers = new Headers(init.headers);
    if (!headers.has('Content-Type') && init.body) {
      headers.set('Content-Type', 'application/json');
    }
    if (cachedBearerToken) {
      headers.set('Authorization', `Bearer ${cachedBearerToken}`);
    } else if (cachedAccessPassToken) {
      headers.set('X-Access-Pass', cachedAccessPassToken);
    }
    const res = await mobileFetch(`${cachedServerUrl}${path}`, {
      ...init,
      headers,
      redirect: 'error'
    });
    if (!res.ok) {
      const errBody = (await res.json().catch(() => null)) as {
        error?: string;
        code?: string;
      } | null;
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

  type TurnStats = { total: number; hasAssistant: boolean; userCount: number };

  /**
   * 将同步层卦录映射为移动端列表/统计共用的 ReadingRecord 结构（解卦轮次仅携带计数摘要）。
   *
   * @param r 同步层卦录负载
   * @param verification 已映射的验卦记录或 null
   * @param stats 解卦轮次计数摘要，缺省视为无对话
   * @returns 宿主层 ReadingRecord
   */
  const mapReading = (
    r: SyncReadingPayload,
    verification: VerificationRecord | null,
    stats?: TurnStats
  ): ReadingRecord => ({
    chartId: r.chartId,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    deletedAt: r.deletedAt ?? null,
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
    chart: r.chart,
    verification,
    interpretationCount: stats?.total ?? 0,
    hasAiInterpretation: stats?.hasAssistant ?? false,
    followUpCount: stats?.userCount ?? 0
  });

  const mapStrategy = (s: Awaited<ReturnType<LocalRepository['listStrategies']>>[number]): StrategyProfileRecord => ({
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
    updatedAt: s.updatedAt
  });

  const mapAiConfig = async (cfg: SyncAiConfigPayload): Promise<AiConfigRecord> => {
    const id = ensureAiId(cfg.name);
    const rawKey = (await vault.get(`${VAULT_KEYS.aiKeyPrefix}${cfg.name}`)) ?? '';
    return {
      id,
      name: cfg.name,
      provider: cfg.provider,
      baseUrl: cfg.baseUrl,
      apiKey: maskApiKey(rawKey),
      hasApiKey: Boolean(rawKey),
      model: cfg.model,
      contextWindow: cfg.contextWindow,
      reasoningEffort: cfg.reasoningEffort,
      isActive: cfg.isActive,
      enabled: true,
      distributionScope: 'all_users',
      targetUserIds: [],
      description: '',
      createdAt: cfg.createdAt,
      updatedAt: cfg.updatedAt,
      deletedAt: cfg.deletedAt ?? null
    };
  };

  const readOptimizations = async (): Promise<OptimizationRunRecord[]> => {
    const raw = await vault.get(VAULT_KEYS.optimizations);
    if (!raw) return [];
    return JSON.parse(raw) as OptimizationRunRecord[];
  };

  const storage: HostLocalStorage = {
    async listReadings(query: Partial<ListReadingsQuery> = {}): Promise<ListReadingsResponse> {
      await ensureReady();
      const [rawReadings, rawVerifications] = await Promise.all([
        repo.listReadings({
          includeDeleted: false,
          mode: query.mode,
          categoryId: query.category,
          search: query.search
        }),
        repo.listVerifications({ includeDeleted: false })
      ]);
      const verMap = new Map<string, VerificationRecord>(
        rawVerifications.map((v) => [
          v.chartId,
          { ...v, deletedAt: v.deletedAt ?? null }
        ])
      );

      let matched = rawReadings;
      if (query.search?.trim()) {
        const kw = query.search.trim().toLowerCase();
        matched = matched.filter((r) =>
          [r.chartId, r.question, r.benName, r.bianName, r.categoryName, r.ruleSummary]
            .join(' ')
            .toLowerCase()
            .includes(kw)
        );
      }
      if (query.outcome) {
        matched = matched.filter(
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
        matched = matched.filter((r) => {
          const stats = turnStatsByChart.get(r.chartId);
          if (query.followUp === 'with_ai') return Boolean(stats?.hasAssistant);
          if (query.followUp === 'without_ai') return !stats?.hasAssistant;
          return (stats?.userCount ?? 0) > 0;
        });
      } else if (query.followUp === 'needs_verification') {
        matched = matched.filter((r) => {
          const verification = verMap.get(r.chartId);
          return !verification || verification.outcome === 'pending';
        });
      }

      const sort = query.sort ?? 'created_desc';
      matched = [...matched].sort((a, b) => {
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
      const page = matched.slice(offset, offset + limit);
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

      const items = page.map((r) =>
        mapReading(r, verMap.get(r.chartId) ?? null, turnStatsByChart.get(r.chartId))
      );
      return { items, total: matched.length, limit, offset };
    },

    async getReadingDetail(chartId: string): Promise<ReadingDetail | null> {
      await ensureReady();
      const reading = await repo.getReading(chartId);
      if (!reading || reading.deletedAt) return null;

      const [verification, rawInterps, strategies] = await Promise.all([
        repo.getVerification(chartId),
        repo.listInterpretations(chartId),
        repo.listStrategies()
      ]);
      const activeVerification =
        verification && !verification.deletedAt
          ? { ...verification, deletedAt: verification.deletedAt ?? null }
          : null;
      const interpretations: AiInterpretationRecord[] = rawInterps.map((item, idx) => ({
        id: idx + 1,
        clientUid: item.clientUid,
        chartId: item.chartId,
        role: item.role,
        content: item.content,
        providerName: item.providerName,
        model: item.model,
        strategyVersionId: item.strategyVersion ?? null,
        strategyVersion: item.strategyVersion ?? null,
        promptSnapshot: item.promptSnapshot ?? null,
        usage: item.usage ?? null,
        createdAt: item.createdAt
      }));
      const matchedStrategy =
        strategies.find((s) => s.version === reading.strategyVersion) ?? strategies[0] ?? null;

      return {
        reading: {
          chartId: reading.chartId,
          createdAt: reading.createdAt,
          updatedAt: reading.updatedAt,
          deletedAt: null,
          mode: reading.mode,
          method: reading.method,
          question: reading.question,
          categoryId: reading.categoryId,
          categoryName: reading.categoryName,
          benName: reading.benName,
          bianName: reading.bianName,
          ruleSummary: reading.ruleSummary,
          strategyVersionId: reading.strategyVersion ?? 1,
          strategyVersion: reading.strategyVersion ?? 1,
          chart: reading.chart,
          verification: activeVerification,
          interpretationCount: interpretations.length,
          hasAiInterpretation: interpretations.some((i) => i.role === 'assistant'),
          followUpCount: interpretations.filter((i) => i.role === 'user').length
        },
        chart: reading.chart,
        verification: activeVerification,
        interpretations,
        strategyVersion: matchedStrategy
          ? (mapStrategy(matchedStrategy) as unknown as Record<string, unknown>)
          : null
      };
    },

    async saveReading(chart: ChartResult): Promise<ReadingRecord> {
      await ensureReady();
      const ts = chart.createdAt || new Date().toISOString();
      const saved = await repo.upsertReading({
        chartId: chart.chartId,
        createdAt: ts,
        updatedAt: ts,
        deletedAt: null,
        mode: chart.mode,
        method: chart.method,
        question: chart.question,
        categoryId: (chart.category.id || 'general') as CategoryId,
        categoryName: chart.category.name,
        benName: chart.hexagrams.ben.fullName,
        bianName: chart.hexagrams.bian?.fullName ?? '',
        ruleSummary: getChartSummary(chart).slice(0, 4000),
        strategyVersion: chart.strategy.version ?? 1,
        chart: chart as unknown as Record<string, unknown>
      });
      scheduleAutoSync();
      return {
        chartId: saved.chartId,
        createdAt: saved.createdAt,
        updatedAt: saved.updatedAt,
        deletedAt: null,
        mode: saved.mode,
        method: saved.method,
        question: saved.question,
        categoryId: saved.categoryId,
        categoryName: saved.categoryName,
        benName: saved.benName,
        bianName: saved.bianName,
        ruleSummary: saved.ruleSummary,
        strategyVersionId: saved.strategyVersion ?? 1,
        strategyVersion: saved.strategyVersion ?? 1,
        strategyName: chart.strategy.name ?? '正统基线策略 v1',
        chart: saved.chart
      };
    },

    async deleteReading(chartId: string): Promise<void> {
      await ensureReady();
      await repo.deleteReading(chartId);
      scheduleAutoSync();
    },

    async upsertVerification(
      chartId: string,
      input: UpsertVerificationRequest
    ): Promise<VerificationRecord> {
      await ensureReady();
      const existing = await repo.getVerification(chartId);
      const ts = new Date().toISOString();
      const saved = await repo.upsertVerification({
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
      });
      const reading = await repo.getReading(chartId);
      if (reading && !reading.deletedAt) {
        await repo.upsertReading({ ...reading, updatedAt: ts });
      }
      scheduleAutoSync();
      return { ...saved, deletedAt: null };
    },

    async appendInterpretation(
      record: Omit<AiInterpretationRecord, 'id'>
    ): Promise<AiInterpretationRecord> {
      await ensureReady();
      const clientUid =
        record.clientUid || `mob-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const saved = await repo.upsertInterpretation({
        clientUid,
        chartId: record.chartId,
        role: record.role,
        content: record.content,
        providerName: record.providerName,
        model: record.model,
        strategyVersion: record.strategyVersion ?? record.strategyVersionId ?? 1,
        promptSnapshot: record.promptSnapshot ?? null,
        usage: record.usage ?? null,
        createdAt: record.createdAt
      });
      const allForChart = await repo.listInterpretations(record.chartId);
      const id = allForChart.findIndex((i) => i.clientUid === clientUid) + 1;
      scheduleAutoSync();
      return {
        ...record,
        id: id > 0 ? id : allForChart.length,
        clientUid: saved.clientUid
      };
    },

    async getAnalytics() {
      await ensureReady();
      const [rawReadings, rawVerifications, strategies] = await Promise.all([
        repo.listReadings({ includeDeleted: false }),
        repo.listVerifications({ includeDeleted: false }),
        storage.listStrategies()
      ]);
      const verMap = new Map<string, VerificationRecord>(
        rawVerifications.map((v) => [v.chartId, { ...v, deletedAt: null }])
      );
      return computeVerificationAnalytics(
        rawReadings.map((r) => mapReading(r, verMap.get(r.chartId) ?? null)),
        verMap,
        strategies
      );
    },

    async listStrategies(): Promise<StrategyProfileRecord[]> {
      await ensureReady();
      const raw = await repo.listStrategies();
      return raw.map(mapStrategy).sort((a, b) => b.version - a.version);
    },

    async getActiveStrategy(): Promise<StrategyProfileRecord> {
      const all = await storage.listStrategies();
      return all.find((s) => s.isActive) ?? all[0];
    },

    async saveStrategy(input: UpdateStrategyRequest): Promise<StrategyProfileRecord> {
      await ensureReady();
      const raw = await repo.listStrategies();
      const active = raw.find((s) => s.isActive) ?? raw[0];
      const { config } = validateAndClampStrategyPatch(
        active.config,
        input.config ?? input.patch ?? {}
      );
      const ts = new Date().toISOString();
      const nextVersion = raw.reduce((max, s) => Math.max(max, s.version), 0) + 1;

      await repo.transaction(async () => {
        for (const s of raw) {
          if (s.isActive) {
            await repo.upsertStrategy({ ...s, isActive: false, updatedAt: ts });
          }
        }
        await repo.upsertStrategy({
          version: nextVersion,
          name: input.name || `移动端调优策略 v${nextVersion}`,
          isActive: true,
          config,
          changeSummary: input.changeSummary || '个人参数调优',
          rationale: input.rationale || '结合历史验卦结果调整推演权重',
          evidenceChartIds: input.evidenceChartIds ?? [],
          createdBy: 'mobile-local',
          createdAt: ts,
          updatedAt: ts
        });
      });

      const created = await repo.getStrategy(nextVersion);
      scheduleAutoSync();
      return mapStrategy(created!);
    },

    async activateStrategy(strategyId: number): Promise<StrategyProfileRecord> {
      await ensureReady();
      const raw = await repo.listStrategies();
      const target = raw.find((s) => s.version === strategyId);
      if (!target) throw new Error('未找到目标策略版本');
      const ts = new Date().toISOString();
      await repo.transaction(async () => {
        for (const s of raw) {
          const isTarget = s.version === strategyId;
          if (s.isActive !== isTarget) {
            await repo.upsertStrategy({ ...s, isActive: isTarget, updatedAt: ts });
          }
        }
      });
      scheduleAutoSync();
      return mapStrategy({ ...target, isActive: true, updatedAt: ts });
    },

    async listOptimizations(): Promise<OptimizationRunRecord[]> {
      await ensureReady();
      const items = await readOptimizations();
      return items.sort((a, b) => b.id - a.id);
    },

    async runOptimization(input: RunOptimizationRequest): Promise<OptimizationRunRecord> {
      await ensureReady();
      const [active, analytics, readingsRes, existingRuns] = await Promise.all([
        storage.getActiveStrategy(),
        storage.getAnalytics(),
        storage.listReadings({ limit: 200, sort: 'verified_desc' }),
        readOptimizations()
      ]);

      const verifiedCases = readingsRes.items
        .filter((r) => r.verification && r.verification.outcome !== 'pending')
        .map((r) => ({
          chartId: r.chartId,
          mode: r.mode,
          categoryId: r.categoryId,
          categoryName: r.categoryName,
          question: r.question,
          benName: r.benName,
          bianName: r.bianName,
          outcome: r.verification!.outcome,
          accuracyScore: r.verification!.accuracyScore,
          timingMatch: r.verification!.timingMatch,
          feedbackTags: r.verification!.feedbackTags,
          actualEvent: r.verification!.actualEvent,
          userNotes: r.verification!.userNotes,
          diagnosisSummary: r.ruleSummary
        }));

      let aiInput = null;
      if (input.preferAi) {
        const resolved = await resolveActiveOfflineAiConfig();
        if (resolved.record.provider !== 'local-rule') {
          aiInput = {
            ...resolved.record,
            apiKey: resolved.rawApiKey
          };
        }
      }

      const { finalProposal, analyzerMode } = await buildDualEngineProposal(
        aiInput,
        { version: active.version, config: active.config },
        analytics,
        verifiedCases,
        { focusNote: input.focusNote, transport: aiTransport }
      );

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

      const ts = new Date().toISOString();
      const nextId = existingRuns.reduce((max, r) => Math.max(max, r.id), 0) + 1;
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
          changeSummary: finalProposal.changeSummary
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

      const nextRuns = [run, ...existingRuns].slice(0, 50);
      await vault.set(VAULT_KEYS.optimizations, JSON.stringify(nextRuns));
      return run;
    },

    async applyOptimization(
      runId: number
    ): Promise<{ run: OptimizationRunRecord; strategy: StrategyProfileRecord }> {
      await ensureReady();
      // Mobile optimization proposals are created and stored locally; their ids never match
      // server-side /strategies/optimizations/:id records, so adoption stays on the local path
      // and lets strategy sync propagate the new version.
      const existingRuns = await readOptimizations();
      const target = existingRuns.find((item) => item.id === runId);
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
      target.resolvedAt = new Date().toISOString();
      await vault.set(VAULT_KEYS.optimizations, JSON.stringify(existingRuns));
      return { run: { ...target }, strategy };
    },

    async rejectOptimization(runId: number): Promise<OptimizationRunRecord> {
      await ensureReady();
      // Local proposal ids are never sent to the remote apply/reject endpoints (see applyOptimization).
      const existingRuns = await readOptimizations();
      const target = existingRuns.find((item) => item.id === runId);
      if (!target) throw new Error('未找到指定优化提案');
      target.status = 'rejected';
      target.resolvedAt = new Date().toISOString();
      await vault.set(VAULT_KEYS.optimizations, JSON.stringify(existingRuns));
      return { ...target };
    },

    async listAiConfigs(): Promise<AiConfigRecord[]> {
      await ensureReady();
      const raw = await repo.listAiConfigs({ includeDeleted: false });
      const mapped = await Promise.all(raw.map(mapAiConfig));
      return mapped.sort((a, b) => a.id - b.id);
    },

    async upsertAiConfig(input: AiConfigUpsertRequest): Promise<AiConfigRecord> {
      await ensureReady();
      const existingList = await repo.listAiConfigs({ includeDeleted: false });
      const byId = input.id
        ? existingList.find((c) => aiIdByName.get(c.name) === input.id)
        : undefined;
      const existing = byId ?? existingList.find((c) => c.name === input.name);
      const ts = new Date().toISOString();

      const priorKey = existing
        ? (await vault.get(`${VAULT_KEYS.aiKeyPrefix}${existing.name}`)) ?? ''
        : '';
      const rawApiKey = input.apiKey?.trim() ? input.apiKey.trim() : priorKey;
      if (rawApiKey) {
        await vault.set(`${VAULT_KEYS.aiKeyPrefix}${input.name}`, rawApiKey);
      }

      const willActivate = input.isActive ?? existing?.isActive ?? false;
      await repo.transaction(async () => {
        if (willActivate) {
          for (const item of existingList) {
            if (item.isActive && item.name !== input.name) {
              await repo.upsertAiConfig({ ...item, isActive: false, updatedAt: ts });
            }
          }
        }
        await repo.upsertAiConfig({
          name: input.name,
          provider: input.provider,
          baseUrl: input.baseUrl,
          hasApiKey: Boolean(rawApiKey),
          model: input.model,
          contextWindow: input.contextWindow ?? existing?.contextWindow ?? 131072,
          reasoningEffort: input.reasoningEffort ?? existing?.reasoningEffort ?? 'auto',
          isActive: willActivate,
          createdAt: existing?.createdAt ?? ts,
          updatedAt: ts,
          deletedAt: null
        });
      });

      const saved = await repo.getAiConfig(input.name);
      return mapAiConfig(saved!);
    },

    async deleteAiConfig(id: number): Promise<void> {
      await ensureReady();
      const list = await repo.listAiConfigs({ includeDeleted: false });
      const target = list.find((c) => aiIdByName.get(c.name) === id);
      if (!target) return;
      await repo.deleteAiConfig(target.name);
      await vault.remove(`${VAULT_KEYS.aiKeyPrefix}${target.name}`);

      const remaining = await repo.listAiConfigs({ includeDeleted: false });
      if (remaining.length > 0 && !remaining.some((c) => c.isActive)) {
        await repo.upsertAiConfig({
          ...remaining[0],
          isActive: true,
          updatedAt: new Date().toISOString()
        });
      }
    },

    async activateAiConfig(id: number): Promise<AiConfigRecord> {
      await ensureReady();
      const list = await repo.listAiConfigs({ includeDeleted: false });
      const target = list.find((c) => aiIdByName.get(c.name) === id);
      if (!target) throw new Error('未找到指定 AI 渠道');
      const ts = new Date().toISOString();
      await repo.transaction(async () => {
        for (const item of list) {
          const isTarget = item.name === target.name;
          if (item.isActive !== isTarget) {
            await repo.upsertAiConfig({ ...item, isActive: isTarget, updatedAt: ts });
          }
        }
      });
      return mapAiConfig({ ...target, isActive: true, updatedAt: ts });
    },

    async getAiStatus(): Promise<AiStatus> {
      const list = await storage.listAiConfigs();
      const active = list.find((c) => c.isActive) ?? list[0] ?? null;
      return {
        configured: Boolean(active),
        provider: active?.provider ?? 'local-rule',
        model: active?.model ?? 'classical-rule-engine',
        name: active?.name ?? '本地古典理法引擎',
        id: active?.id ?? null,
        isLocalRule: !active || active.provider === 'local-rule',
        contextWindow: active?.contextWindow ?? 1048576,
        reasoningEffort: active?.reasoningEffort ?? 'off',
        source: active?.isManaged ? 'managed' : 'personal',
        isManaged: Boolean(active?.isManaged),
        allowUserCustomAi: true,
        managedQuota: { dailyLimit: 0, usedToday: 0, remaining: null }
      };
    }
  };

  /**
   * Persist an online server AI turn locally without marking it dirty or bumping the reading
   * `updatedAt`, so a completed server stream is immediately visible to `getReadingDetail`
   * and later sync pulls dedupe on the server-assigned `clientUid`.
   *
   * @param record Interpretation turn emitted by the server stream.
   * @returns Saved interpretation record with its local ordinal id.
   */
  const persistServerTurn = async (
    record: Omit<AiInterpretationRecord, 'id'>
  ): Promise<AiInterpretationRecord> => {
    await ensureReady();
    const clientUid =
      record.clientUid ||
      `mob-${record.role === 'user' ? 'u' : 'a'}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const saved = await repo.upsertInterpretation(
      {
        clientUid,
        chartId: record.chartId,
        role: record.role,
        content: record.content,
        providerName: record.providerName,
        model: record.model,
        strategyVersion: record.strategyVersion ?? record.strategyVersionId ?? 1,
        promptSnapshot: record.promptSnapshot ?? null,
        usage: record.usage ?? null,
        createdAt: record.createdAt
      },
      { markDirty: false }
    );
    const allForChart = await repo.listInterpretations(record.chartId);
    const id = allForChart.findIndex((item) => item.clientUid === clientUid) + 1;
    return {
      ...record,
      id: id > 0 ? id : allForChart.length,
      clientUid: saved.clientUid
    };
  };

  const resolveActiveOfflineAiConfig = async (): Promise<{
    record: AiConfigRecord;
    rawApiKey: string;
  }> => {
    const configs = await storage.listAiConfigs();
    const active = configs.find((c) => c.isActive) ?? configs[0];
    const rawApiKey = (await vault.get(`${VAULT_KEYS.aiKeyPrefix}${active.name}`)) ?? '';
    return { record: active, rawApiKey };
  };

  const adminApi: HostAdminApi = {
    getOverview: async () =>
      (await apiRequest<{ overview: Awaited<ReturnType<HostAdminApi['getOverview']>> }>(
        '/api/v1/admin/system-data/overview'
      )).overview,

    // Workspace 1: Users & Access Governance
    listUsers: async (q) => {
      const res = await apiRequest<{
        items: Awaited<ReturnType<HostAdminApi['listUsers']>>['items'];
        total: number;
      }>(`/api/v1/admin/users-access/users${buildQueryString(q)}`);
      return { items: res.items ?? [], total: res.total ?? 0 };
    },
    createUser: async (req) =>
      (
        await apiRequest<{ user: Awaited<ReturnType<HostAdminApi['createUser']>> }>(
          '/api/v1/admin/users-access/users',
          { method: 'POST', body: JSON.stringify(req) }
        )
      ).user,
    updateUser: async (userId, req) =>
      (
        await apiRequest<{ user: Awaited<ReturnType<HostAdminApi['updateUser']>> }>(
          `/api/v1/admin/users-access/users/${encodeURIComponent(userId)}`,
          { method: 'PUT', body: JSON.stringify(req) }
        )
      ).user,
    batchUsers: async (req) => {
      const res = await apiRequest<{ affectedCount?: number; affected?: number }>(
        '/api/v1/admin/users-access/users/batch-action',
        { method: 'POST', body: JSON.stringify(req) }
      );
      return { affected: res.affectedCount ?? res.affected ?? 0 };
    },
    getAuthPolicy: async () =>
      (
        await apiRequest<{ policy: Awaited<ReturnType<HostAdminApi['getAuthPolicy']>> }>(
          '/api/v1/admin/users-access/policy'
        )
      ).policy,
    updateAuthPolicy: async (req) =>
      (
        await apiRequest<{ policy: Awaited<ReturnType<HostAdminApi['updateAuthPolicy']>> }>(
          '/api/v1/admin/users-access/policy',
          { method: 'PUT', body: JSON.stringify(req) }
        )
      ).policy,
    listReviews: async (q) =>
      (
        await apiRequest<{ items: Awaited<ReturnType<HostAdminApi['listReviews']>> }>(
          `/api/v1/admin/users-access/reviews${buildQueryString(q)}`
        )
      ).items ?? [],
    approveReview: async (userId, req) =>
      (
        await apiRequest<{ user: Awaited<ReturnType<HostAdminApi['approveReview']>> }>(
          `/api/v1/admin/users-access/reviews/${encodeURIComponent(userId)}/approve`,
          { method: 'POST', body: JSON.stringify(req) }
        )
      ).user,
    rejectReview: async (userId, req) =>
      (
        await apiRequest<{ user: Awaited<ReturnType<HostAdminApi['rejectReview']>> }>(
          `/api/v1/admin/users-access/reviews/${encodeURIComponent(userId)}/reject`,
          { method: 'POST', body: JSON.stringify(req) }
        )
      ).user,
    listInvitations: async (q) =>
      (
        await apiRequest<{ items: Awaited<ReturnType<HostAdminApi['listInvitations']>> }>(
          `/api/v1/admin/users-access/invites${buildQueryString(q)}`
        )
      ).items ?? [],
    createInvitations: async (req) =>
      (
        await apiRequest<{ items: Awaited<ReturnType<HostAdminApi['createInvitations']>> }>(
          '/api/v1/admin/users-access/invites',
          { method: 'POST', body: JSON.stringify(req) }
        )
      ).items ?? [],
    updateInvitation: async (id, req) =>
      (
        await apiRequest<{ invite: Awaited<ReturnType<HostAdminApi['updateInvitation']>> }>(
          `/api/v1/admin/users-access/invites/${encodeURIComponent(id)}`,
          { method: 'PUT', body: JSON.stringify(req) }
        )
      ).invite,
    listAccessCodes: async (q) =>
      (
        await apiRequest<{ items: Awaited<ReturnType<HostAdminApi['listAccessCodes']>> }>(
          `/api/v1/admin/users-access/access-codes${buildQueryString(q)}`
        )
      ).items ?? [],
    createAccessCodes: async (req) =>
      (
        await apiRequest<{ items: Awaited<ReturnType<HostAdminApi['createAccessCodes']>> }>(
          '/api/v1/admin/users-access/access-codes',
          { method: 'POST', body: JSON.stringify(req) }
        )
      ).items ?? [],
    updateAccessCode: async (id, req) =>
      (
        await apiRequest<{ accessCode: Awaited<ReturnType<HostAdminApi['updateAccessCode']>> }>(
          `/api/v1/admin/users-access/access-codes/${encodeURIComponent(id)}`,
          { method: 'PUT', body: JSON.stringify(req) }
        )
      ).accessCode,
    listAccessCodeSessions: async () =>
      (
        await apiRequest<{ items: Awaited<ReturnType<HostAdminApi['listAccessCodeSessions']>> }>(
          '/api/v1/admin/users-access/guest-sessions'
        )
      ).items ?? [],
    revokeAccessCodeSession: async (sessionId) => {
      await apiRequest(`/api/v1/admin/users-access/guest-sessions/${encodeURIComponent(sessionId)}`, {
        method: 'DELETE'
      });
    },

    // Workspace 2: Managed AI Hub
    listManagedAiConfigs: async () =>
      (
        await apiRequest<{ items: Awaited<ReturnType<HostAdminApi['listManagedAiConfigs']>> }>(
          '/api/v1/admin/managed-ai/configs'
        )
      ).items ?? [],
    upsertManagedAiConfig: async (req) =>
      (
        await apiRequest<{ config: Awaited<ReturnType<HostAdminApi['upsertManagedAiConfig']>> }>(
          '/api/v1/admin/managed-ai/configs',
          { method: 'POST', body: JSON.stringify(req) }
        )
      ).config,
    deleteManagedAiConfig: async (id) => {
      await apiRequest(`/api/v1/admin/managed-ai/configs/${id}`, { method: 'DELETE' });
    },
    getAiPolicy: async () =>
      (
        await apiRequest<{ policy: Awaited<ReturnType<HostAdminApi['getAiPolicy']>> }>(
          '/api/v1/admin/managed-ai/policy'
        )
      ).policy,
    updateAiPolicy: async (req) =>
      (
        await apiRequest<{ policy: Awaited<ReturnType<HostAdminApi['updateAiPolicy']>> }>(
          '/api/v1/admin/managed-ai/policy',
          { method: 'PUT', body: JSON.stringify(req) }
        )
      ).policy,
    probeManagedAi: (req) =>
      apiRequest('/api/v1/admin/managed-ai/test', {
        method: 'POST',
        body: JSON.stringify(req)
      }),
    getManagedAiStats: async () =>
      (
        await apiRequest<{ stats: Awaited<ReturnType<HostAdminApi['getManagedAiStats']>> }>(
          '/api/v1/admin/managed-ai/stats'
        )
      ).stats,
    listManagedAiUsage: async (q) => {
      const res = await apiRequest<{
        items: Awaited<ReturnType<HostAdminApi['listManagedAiUsage']>>['items'];
        total: number;
      }>(`/api/v1/admin/managed-ai/usage${buildQueryString(q)}`);
      return { items: res.items ?? [], total: res.total ?? 0 };
    },

    // Workspace 3: Strategy & Cohort Optimization
    getCohortAnalytics: (q) =>
      apiRequest('/api/v1/admin/strategy-cohort/analytics', {
        method: 'POST',
        body: JSON.stringify(q ?? {})
      }),
    listCohortOptimizations: async (q) => {
      const res = await apiRequest<{
        items: Awaited<ReturnType<HostAdminApi['listCohortOptimizations']>>['items'];
        total: number;
      }>(`/api/v1/admin/strategy-cohort/optimizations${buildQueryString(q)}`);
      return { items: res.items ?? [], total: res.total ?? 0 };
    },
    createManualStrategy: async (req) => {
      const res = await apiRequest<{
        run: OptimizationRunRecord;
        appliedResult?: Awaited<ReturnType<HostAdminApi['createManualStrategy']>>['deployment'];
      }>('/api/v1/admin/strategy-cohort/manual', {
        method: 'POST',
        body: JSON.stringify(req)
      });
      return { run: res.run, deployment: res.appliedResult ?? null };
    },
    runCohortOptimization: async (req) => {
      const res = await apiRequest<{
        run: OptimizationRunRecord;
        appliedResult?: Awaited<ReturnType<HostAdminApi['runCohortOptimization']>>['deployment'];
      }>('/api/v1/admin/strategy-cohort/optimize', {
        method: 'POST',
        body: JSON.stringify(req)
      });
      return { run: res.run, deployment: res.appliedResult ?? null };
    },
    applyCohortProposal: async (runId, req) => {
      const res = await apiRequest<{
        appliedResult: Awaited<ReturnType<HostAdminApi['applyCohortProposal']>>;
      }>(`/api/v1/admin/strategy-cohort/optimizations/${runId}/apply`, {
        method: 'POST',
        body: JSON.stringify(req)
      });
      return res.appliedResult;
    },
    rollbackCohortProposal: async (runId) => {
      const res = await apiRequest<{
        restoredVersion?: number;
        globalStrategy?: { version: number };
      }>(`/api/v1/admin/strategy-cohort/optimizations/${runId}/rollback`, {
        method: 'POST'
      });
      return {
        ok: true,
        restoredVersion: res.restoredVersion ?? res.globalStrategy?.version ?? 1
      };
    },

    // Workspace 4: Announcements & Audit Logs
    listAnnouncements: async (q) =>
      (
        await apiRequest<{ items: Awaited<ReturnType<HostAdminApi['listAnnouncements']>> }>(
          `/api/v1/admin/announcements-audit/announcements${buildQueryString(q)}`
        )
      ).items ?? [],
    createAnnouncement: async (req) =>
      (
        await apiRequest<{ announcement: Awaited<ReturnType<HostAdminApi['createAnnouncement']>> }>(
          '/api/v1/admin/announcements-audit/announcements',
          { method: 'POST', body: JSON.stringify(req) }
        )
      ).announcement,
    updateAnnouncement: async (id, req) =>
      (
        await apiRequest<{ announcement: Awaited<ReturnType<HostAdminApi['updateAnnouncement']>> }>(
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
      const res = await apiRequest<{
        items: Awaited<ReturnType<HostAdminApi['listAuditLogs']>>['items'];
        total: number;
      }>(`/api/v1/admin/announcements-audit/audit-logs${buildQueryString(q)}`);
      return { items: res.items ?? [], total: res.total ?? 0 };
    },

    // Workspace 5: System & Data Governance
    getHealth: () => apiRequest('/api/v1/system/health'),
    getReady: () => apiRequest('/api/v1/system/ready'),
    getReconciliation: async () =>
      (
        await apiRequest<{
          reconciliation: Awaited<ReturnType<HostAdminApi['getReconciliation']>>;
        }>('/api/v1/admin/system-data/reconciliation')
      ).reconciliation,
    exportSanitizedBackup: () => apiRequest('/api/v1/admin/system-data/backup'),
    restoreSanitizedBackup: async (req) => {
      const res = await apiRequest<{ summary?: string; restored?: Record<string, unknown> }>(
        '/api/v1/admin/system-data/restore',
        { method: 'POST', body: JSON.stringify(req) }
      );
      return {
        ok: true,
        dryRun: Boolean(req.dryRun),
        summary: res.summary ?? JSON.stringify(res.restored ?? {})
      };
    },
    importLegacyV1: async (req) => {
      const res = await apiRequest<{ summary?: string }>(
        '/api/v1/admin/system-data/import-legacy-v1',
        { method: 'POST', body: JSON.stringify(req) }
      );
      return {
        ok: true,
        dryRun: Boolean(req.dryRun),
        summary: res.summary ?? JSON.stringify(res)
      };
    }
  };

  const apiClient: HostApiClient = {
    isOnline: () => Boolean(cachedServerUrl),
    getServerUrl: () => cachedServerUrl,

    async getAuthState(): Promise<HostAuthState> {
      await ensureReady();
      if (!cachedServerUrl) {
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
          user?: HostAuthState['user'];
          accessPass?: HostAuthState['accessSession'];
          policy?: HostAuthState['policy'];
        }>('/api/v1/auth/me').catch(() => ({ user: null, accessPass: null, policy: null })),
        apiRequest<{ items?: HostAuthState['announcements'] }>('/api/v1/system/announcements').catch(
          () => ({ items: [] })
        )
      ]);
      authenticated = Boolean(meRes.user);
      return {
        connected: true,
        serverUrl: cachedServerUrl,
        policy: meRes.policy ?? null,
        user: meRes.user ?? null,
        accessSession: meRes.accessPass ?? null,
        announcements: annRes.items ?? []
      };
    },

    async verifyInviteCode(code: string) {
      const res = await apiRequest<{
        invitePreview?: { valid: boolean; message?: string; role?: string } | null;
      }>(`/api/v1/auth/policy?invite=${encodeURIComponent(code)}`);
      return {
        valid: Boolean(res.invitePreview?.valid),
        message: res.invitePreview?.message,
        role: res.invitePreview?.role
      };
    },

    async login(req) {
      const res = await apiRequest<{ token?: string }>('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ ...req, deviceLabel: req.deviceLabel || 'mobile' })
      });
      if (res.token) {
        cachedBearerToken = res.token;
        cachedAccessPassToken = null;
        await Promise.all([
          vault.set(VAULT_KEYS.bearerToken, res.token),
          vault.remove(VAULT_KEYS.accessPassToken)
        ]);
      }
      return apiClient.getAuthState();
    },

    async register(req) {
      const res = await apiRequest<{
        token?: string;
        pendingApproval?: boolean;
        message?: string;
      }>('/api/v1/auth/register', {
        method: 'POST',
        body: JSON.stringify({ ...req, deviceLabel: req.deviceLabel || 'mobile' })
      });
      if (res.token) {
        cachedBearerToken = res.token;
        cachedAccessPassToken = null;
        await Promise.all([
          vault.set(VAULT_KEYS.bearerToken, res.token),
          vault.remove(VAULT_KEYS.accessPassToken)
        ]);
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
        cachedBearerToken = null;
        cachedAccessPassToken = res.passToken;
        authenticated = false;
        clearAutoSyncTimer();
        await Promise.all([
          vault.remove(VAULT_KEYS.bearerToken),
          vault.set(VAULT_KEYS.accessPassToken, res.passToken)
        ]);
      }
      return apiClient.getAuthState();
    },

    async logout() {
      await ensureReady();
      if (cachedServerUrl) {
        if (cachedBearerToken) {
          await apiRequest('/api/v1/auth/logout', { method: 'POST' }).catch(() => undefined);
        } else if (cachedAccessPassToken) {
          await apiRequest('/api/v1/auth/access-code/logout', { method: 'POST' }).catch(
            () => undefined
          );
        }
      }
      cachedBearerToken = null;
      cachedAccessPassToken = null;
      authenticated = false;
      clearAutoSyncTimer();
      await Promise.all([
        vault.remove(VAULT_KEYS.bearerToken),
        vault.remove(VAULT_KEYS.accessPassToken)
      ]);
      return apiClient.getAuthState();
    },

    async updateProfile(req) {
      const res = await apiRequest<{ user: Awaited<ReturnType<HostApiClient['updateProfile']>> }>(
        '/api/v1/auth/profile',
        { method: 'PUT', body: JSON.stringify(req) }
      );
      return res.user;
    },

    async listSessions() {
      await ensureReady();
      if (!cachedServerUrl) return [];
      const res = await apiRequest<{ items: Awaited<ReturnType<HostApiClient['listSessions']>> }>(
        '/api/v1/auth/sessions'
      );
      return res.items ?? [];
    },

    async revokeSession(sessionId: string) {
      await apiRequest(`/api/v1/auth/sessions/${encodeURIComponent(sessionId)}`, {
        method: 'DELETE'
      });
    },

    async streamInterpret(req, onEvent, signal) {
      await ensureReady();
      const detail = req.chartId ? await storage.getReadingDetail(req.chartId) : null;
      const chart = (detail?.chart ?? req.chart) as unknown as ChartResult | undefined;
      await interpretChartStream({
        serverUrl: cachedServerUrl,
        bearerToken: cachedBearerToken,
        accessPassToken: cachedAccessPassToken,
        endpointPath: '/api/v1/ai/interpret',
        requestBody: req,
        chart,
        followUpQuestion: req.followUpQuestion,
        allowLocalFallback: req.allowLocalFallback ?? true,
        storage,
        persistServerTurn,
        resolveOfflineAiConfig: resolveActiveOfflineAiConfig,
        fetchFn: streamFetch,
        aiTransport,
        onEvent,
        signal
      });
    },

    async streamFollowUp(req, onEvent, signal) {
      await ensureReady();
      const detail = await storage.getReadingDetail(req.chartId);
      const chart = detail?.chart as unknown as ChartResult | undefined;
      await interpretChartStream({
        serverUrl: cachedServerUrl,
        bearerToken: cachedBearerToken,
        accessPassToken: cachedAccessPassToken,
        endpointPath: '/api/v1/ai/followup',
        requestBody: req,
        chart,
        followUpQuestion: req.question,
        allowLocalFallback: req.allowLocalFallback ?? true,
        storage,
        persistServerTurn,
        resolveOfflineAiConfig: resolveActiveOfflineAiConfig,
        fetchFn: streamFetch,
        aiTransport,
        onEvent,
        signal
      });
    },

    async testAiConnection(config) {
      await ensureReady();
      if (cachedServerUrl && (cachedBearerToken || cachedAccessPassToken)) {
        try {
          return await apiRequest('/api/v1/ai/test', {
            method: 'POST',
            body: JSON.stringify(config)
          });
        } catch (err) {
          if (!isAuthRequiredError(err)) throw err;
        }
      }
      const list = await repo.listAiConfigs({ includeDeleted: false });
      const stored = config.id ? list.find((c) => aiIdByName.get(c.name) === config.id) : undefined;
      const vaultKey = stored ? await vault.get(`${VAULT_KEYS.aiKeyPrefix}${stored.name}`) : null;
      const probeTarget = {
        provider: config.provider ?? stored?.provider ?? 'local-rule',
        baseUrl: config.baseUrl ?? stored?.baseUrl ?? '',
        apiKey: config.apiKey ?? vaultKey ?? '',
        model: config.model ?? stored?.model ?? ''
      };
      return probeAiEndpoint(probeTarget, { transport: aiTransport });
    },

    async fetchAiModels(config) {
      await ensureReady();
      if (cachedServerUrl && (cachedBearerToken || cachedAccessPassToken)) {
        try {
          return await apiRequest('/api/v1/ai/models', {
            method: 'POST',
            body: JSON.stringify(config)
          });
        } catch (err) {
          if (!isAuthRequiredError(err)) throw err;
        }
      }
      const list = await repo.listAiConfigs({ includeDeleted: false });
      const stored = config.id ? list.find((c) => aiIdByName.get(c.name) === config.id) : undefined;
      const vaultKey = stored ? await vault.get(`${VAULT_KEYS.aiKeyPrefix}${stored.name}`) : null;
      return fetchProviderModels(
        {
          provider: config.provider ?? stored?.provider ?? 'local-rule',
          baseUrl: config.baseUrl ?? stored?.baseUrl ?? '',
          apiKey:
            config.apiKey && !config.apiKey.includes('****')
              ? config.apiKey
              : (vaultKey ?? '')
        },
        { transport: aiTransport }
      );
    },

    admin: adminApi
  };

  const syncBridge: HostSyncBridge = {
    async getStatus(): Promise<HostSyncStatus> {
      await ensureReady();
      const state = await repo.getSyncState();
      const cloudTarget =
        state.targetConfig && state.targetConfig.provider !== 'server'
          ? state.targetConfig
          : null;
      return {
        mode: cachedServerUrl ? 'server' : cloudTarget?.provider ?? 'offline',
        state: runtimeSyncState ?? (state.lastSyncedAt ? 'synced' : 'idle'),
        serverUrl: cachedServerUrl,
        lastSyncedAt: state.lastSyncedAt,
        cursor: state.cursor,
        cloudTarget,
        errorMessage: runtimeSyncError,
        autoSyncEnabled
      };
    },

    async setAutoSyncEnabled(enabled: boolean): Promise<HostSyncStatus> {
      await ensureReady();
      autoSyncEnabled = enabled;
      if (!enabled) {
        clearAutoSyncTimer();
      }
      await vault.set(VAULT_KEYS.autoSyncEnabled, enabled ? '1' : '0');
      return syncBridge.getStatus();
    },

    async setServerUrl(url: string | null): Promise<HostSyncStatus> {
      await ensureReady();
      if (!url || !url.trim()) {
        cachedServerUrl = null;
        cachedBearerToken = null;
        cachedAccessPassToken = null;
        authenticated = false;
        clearAutoSyncTimer();
        runtimeSyncState = null;
        runtimeSyncError = null;
        await Promise.all([
          vault.remove(VAULT_KEYS.serverUrl),
          vault.remove(VAULT_KEYS.bearerToken),
          vault.remove(VAULT_KEYS.accessPassToken)
        ]);
        const state = await repo.getSyncState();
        await repo.updateSyncState({
          ...(state.targetConfig?.provider === 'server' ? { targetConfig: null } : {}),
          cursor: 0
        });
        return syncBridge.getStatus();
      }

      const normalized = assertSafeSyncUrl(url);
      const changed = normalized !== cachedServerUrl;
      if (changed) {
        cachedBearerToken = null;
        cachedAccessPassToken = null;
        authenticated = false;
        clearAutoSyncTimer();
        runtimeSyncState = null;
        runtimeSyncError = null;
        await Promise.all([
          vault.remove(VAULT_KEYS.bearerToken),
          vault.remove(VAULT_KEYS.accessPassToken)
        ]);
      }
      cachedServerUrl = normalized;
      await vault.set(VAULT_KEYS.serverUrl, normalized);
      await repo.updateSyncState({
        targetConfig: { provider: 'server', serverUrl: normalized, includeAiKeys: true },
        ...(changed ? { cursor: 0 } : {})
      });
      return syncBridge.getStatus();
    },

    async preflightServerSync(): Promise<SyncPreflightResponse> {
      await ensureReady();
      if (!cachedServerUrl) throw new Error('尚未配置自建服务器地址');
      const engine = new ServerSyncEngine({
        repository: syncRepository,
        serverUrl: cachedServerUrl,
        getAuthToken: () => cachedBearerToken ?? '',
        fetch: mobileFetch,
        includeAiKeys: true
      });
      return engine.preflight();
    },

    async runServerSync(
      decisions: SyncConflictResolutionItem[] = []
    ): Promise<SyncPushPullResponse> {
      await ensureReady();
      if (!cachedServerUrl) throw new Error('尚未配置自建服务器地址');
      clearAutoSyncTimer();
      autoSyncInFlight = true;
      runtimeSyncState = 'syncing';
      runtimeSyncError = null;
      try {
        const engine = new ServerSyncEngine({
          repository: syncRepository,
          serverUrl: cachedServerUrl,
          getAuthToken: () => cachedBearerToken ?? '',
          fetch: mobileFetch,
          includeAiKeys: true
        });
        const result = await engine.sync({ conflictDecisions: decisions });
        await migrateAiKeysFromDatabase();
        runtimeSyncState = result.report.conflictCount > 0 ? 'conflict' : 'synced';
        return {
          ok: true,
          protocolVersion: result.protocolVersion,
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

    async saveCloudTarget(
      target: CloudSyncTargetConfig | null,
      passphrase?: string
    ): Promise<HostSyncStatus> {
      await ensureReady();
      if (!target) {
        await Promise.all([
          vault.remove(VAULT_KEYS.cloudCredential),
          vault.remove(VAULT_KEYS.cloudPassphrase)
        ]);
        const state = await repo.getSyncState();
        await repo.updateSyncState({
          ...(state.targetConfig && state.targetConfig.provider !== 'server'
            ? { targetConfig: null }
            : {}),
          cloudWatermarks: {}
        });
        return syncBridge.getStatus();
      }

      const validated = CloudSyncTargetConfigSchema.parse(target);
      const { sanitized, credential } = sanitizeCloudTargetForState(validated);
      const state = await repo.getSyncState();
      const previousTarget = state.targetConfig;
      const targetChanged =
        !previousTarget ||
        previousTarget.provider === 'server' ||
        JSON.stringify({ ...previousTarget, hasCredential: undefined }) !==
          JSON.stringify({ ...sanitized, hasCredential: undefined });
      if (credential) {
        await vault.set(VAULT_KEYS.cloudCredential, credential);
      }
      if (passphrase?.trim()) {
        await vault.set(VAULT_KEYS.cloudPassphrase, passphrase.trim());
      }
      await repo.updateSyncState({
        targetConfig: sanitized,
        ...(targetChanged ? { cloudWatermarks: {} } : {})
      });
      return syncBridge.getStatus();
    },

    async runCloudSync(
      passphrase?: string
    ): Promise<{ ok: boolean; summary: string; syncedAt: string }> {
      await ensureReady();
      const state = await repo.getSyncState();
      const target = state.targetConfig;
      if (!target || target.provider === 'server') {
        throw new Error('请先配置 WebDAV 或 S3 个人云同步目标');
      }

      const effectivePassphrase =
        passphrase?.trim() || (await vault.get(VAULT_KEYS.cloudPassphrase)) || '';
      if (!effectivePassphrase) {
        throw new Error('个人云 E2EE 同步必须提供加密口令');
      }
      const savedCredential = (await vault.get(VAULT_KEYS.cloudCredential)) || undefined;

      const store =
        target.provider === 'webdav'
          ? new WebDavSyncTransport({
              config: { ...target, password: target.password ?? savedCredential },
              fetch: mobileFetch
            })
          : new S3SyncTransport({
              config: { ...target, secretAccessKey: target.secretAccessKey ?? savedCredential },
              fetch: mobileFetch
            });

      const engine = new CloudSyncEngine({
        repository: syncRepository,
        store,
        passphrase: effectivePassphrase,
        deviceLabel: 'mobile'
      });
      const result = await engine.sync();
      await migrateAiKeysFromDatabase();

      return {
        ok: true,
        summary: `${target.provider.toUpperCase()} E2EE 同步完成：拉取 ${result.pulledDeltas} 份增量包${result.pushedDeltaPath ? '，已加密上传本地变更' : ''}`,
        syncedAt: result.manifest.updatedAt
      };
    },

    async exportArchive(opts = {}): Promise<YijingArchivePlainV2 | YijingArchiveEncryptedV2> {
      await ensureReady();
      return exportYijingArchive(syncRepository, {
        scope: opts.scope ?? 'full',
        includeAiKeys: Boolean(opts.includeAiKeys),
        passphrase: opts.passphrase,
        appVersion
      });
    },

    async importArchive(raw: unknown, passphrase?: string): Promise<ArchiveImportSummary> {
      await ensureReady();
      const { archive } = await importYijingArchive(syncRepository, raw, { passphrase });
      await migrateAiKeysFromDatabase();
      await ensureBaselineSeeds();
      return {
        readings: archive.data.readings.length,
        verifications: archive.data.verifications.length,
        interpretations: archive.data.interpretations.length,
        strategies: archive.data.strategies.length,
        aiConfigs: archive.data.aiConfigs.filter((c) => !c.deletedAt).length
      };
    }
  };

  return {
    platform: 'mobile',
    appVersion,
    storageBackend: repoSelection.backend,
    repository: syncRepository,
    vault,
    storage,
    apiClient,
    syncBridge,
    async exportArchiveToDevice(opts = {}) {
      const archive = await syncBridge.exportArchive(opts);
      const filename = `yijing-backup-${new Date().toISOString().slice(0, 10)}.yijing`;
      return exportMobileArchiveFile(filename, JSON.stringify(archive, null, 2), options.fileBridge);
    },
    async importArchiveFromDevice(source, passphrase) {
      const file = await importMobileArchiveFile(source, options.fileBridge);
      return syncBridge.importArchive(JSON.parse(file.content) as unknown, passphrase);
    }
  };
}
