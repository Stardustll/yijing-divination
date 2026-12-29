import {
  buildDirectReadingMessages,
  buildDualEngineProposal,
  buildLocalRuleInterpretation,
  fetchProviderModels,
  maskApiKey,
  normalizeAiRuntimeConfig,
  PROVIDER_PRESETS,
  sanitizeSecretText,
  streamAiCompletion,
  testAiConnection,
  type AiRuntimeConfigInput,
  type HttpStreamResponse,
  type HttpTransport,
  type RelatedVerifiedCase,
  type VerifiedCaseSummary
} from '@yijing/ai';
import {
  computeVerificationAnalytics,
  type AppHostAdapter,
  type ArchiveImportSummary,
  type HostAdminApi,
  type HostApiClient,
  type HostAuthState,
  type HostSyncStatus
} from '@yijing/app-features';
import {
  DEFAULT_STRATEGY_CONFIG,
  isSafeEndpointUrl,
  type AccessCodeRecord,
  type AccessCodeSessionRecord,
  type AdminAiProbeResponse,
  type AdminCohortAnalyticsResponse,
  type AdminManagedAiConfigRecord,
  type AdminManagedAiStats,
  type AdminOverviewStats,
  type AdminReconciliationStats,
  type AdminSanitizedBackupExport,
  type AdminStrategyDeploymentSummary,
  type AdminUserSummary,
  type AiConfigRecord,
  type AiConfigUpsertRequest,
  type AiInterpretationRecord,
  type AiPolicy,
  type AiSseEvent,
  type AiStatus,
  type AiUsageLogRecord,
  type AnnouncementRecord,
  type AuditLogRecord,
  type AuthPolicy,
  type CategoryId,
  type CloudSyncTargetConfig,
  type InvitationRecord,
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
  type SyncVerificationPayload,
  type SystemHealthStatus,
  type SystemReadyStatus,
  type UpdateStrategyRequest,
  type UpsertVerificationRequest,
  type UserRecord,
  type VerificationRecord
} from '@yijing/contracts';
import { validateAndClampStrategyPatch, type ChartResult } from '@yijing/core';
import {
  assertSafeSyncUrl,
  CloudSyncEngine,
  exportYijingArchive,
  importYijingArchive,
  S3SyncTransport,
  ServerSyncEngine,
  SqlLocalRepository,
  WebDavSyncTransport,
  sha256Hex
} from '@yijing/sync';
import {
  createTauriAiTransport,
  createTauriBridge,
  createTauriFetch,
  createTauriSqlExecutor,
  type TauriBridge,
  type VaultHeaderInjection
} from './tauriBridge';

/** 创建桌面端宿主适配器时的配置项。 */
export interface CreateDesktopHostOptions {
  bridge?: TauriBridge;
  ownerId?: string;
  deviceId?: string;
  initialServerUrl?: string | null;
  appVersion?: string;
}

const VAULT_AUTH_TOKEN_KEY = 'auth:bearer_token';
const VAULT_ACCESS_PASS_KEY = 'auth:access_pass_token';
const VAULT_CLOUD_SECRET_KEY = 'cloud:secret';
const VAULT_CLOUD_PASSPHRASE_KEY = 'cloud:passphrase';

const DESKTOP_EXTRA_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS desktop_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS desktop_optimizations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`
];

/**
 * 计算 AI 渠道在 OS Keyring 中的稳定键名：完整渠道名 SHA-256 64 位十六进制，避免截断碰撞。
 *
 * @param name 渠道名称
 * @returns 固定长度且无碰撞的 Vault 键名
 */
async function aiVaultKey(name: string): Promise<string> {
  return `ai:key:${await sha256Hex(name.trim())}`;
}

/**
 * 计算旧版截断键名，仅用于历史密钥迁移与清理。
 *
 * @param name 渠道名称
 * @returns 旧版 `ai:key:<前 96 hex>` 键名
 */
function legacyAiVaultKey(name: string): string {
  const bytes = new TextEncoder().encode(name.trim());
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i]!.toString(16).padStart(2, '0');
  }
  return `ai:key:${hex.slice(0, 96)}`;
}

/**
 * 将宿主错误对象脱敏为不含密钥的 Error，保留 AbortError 语义。
 *
 * @param err 原始错误
 * @returns 脱敏后的 Error
 */
function sanitizeHostError(err: unknown): Error {
  const raw = err as { name?: string; message?: string; status?: number; code?: string } | null;
  if (raw?.name === 'AbortError' || raw?.name === 'TimeoutError') return err as Error;
  const sanitized = new Error(sanitizeSecretText(raw?.message ?? String(err))) as Error & {
    status?: number;
    code?: string;
  };
  if (raw?.name) sanitized.name = raw.name;
  if (raw?.status !== undefined) sanitized.status = raw.status;
  if (raw?.code !== undefined) sanitized.code = raw.code;
  return sanitized;
}

/**
 * 判断服务端错误是否属于认证失效（仅 401 或 ACCESS_REQUIRED/UNAUTHORIZED），可按 allowLocalFallback 回退本地；403 等策略拒绝不得回退。
 *
 * @param err 服务端错误
 * @returns 是否允许本地回退
 */
function isServerFallbackError(err: unknown): boolean {
  const detail = err as { status?: number; code?: string } | null;
  if (!detail) return false;
  return (
    detail.status === 401 ||
    detail.code === 'ACCESS_REQUIRED' ||
    detail.code === 'UNAUTHORIZED'
  );
}

/**
 * 提取云同步目标中用于判断是否切换目标的稳定标识（忽略凭据字段）。
 *
 * @param target 个人云同步目标
 * @returns 目标标识字符串
 */
function cloudTargetIdentity(target: CloudSyncTargetConfig): string {
  if (target.provider === 'webdav') {
    return `webdav|${target.endpointUrl}|${target.basePath}|${target.username}`;
  }
  return `s3|${target.endpointUrl}|${target.region}|${target.bucket}|${target.prefix}|${target.accessKeyId}`;
}

function getChartRuleSummary(chart: ChartResult): string {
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

async function consumeServerSseChunks(
  chunks: AsyncIterable<string>,
  onEvent: (event: AiSseEvent) => void | Promise<void>
): Promise<void> {
  let buffer = '';
  const emitFrame = async (frame: string) => {
    const dataLines = frame
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim());
    if (dataLines.length === 0) return;
    const payload = dataLines.join('\n');
    if (payload === '[DONE]') return;
    await onEvent(JSON.parse(payload) as AiSseEvent);
  };

  for await (const chunk of chunks) {
    buffer += chunk;
    const frames = buffer.split(/\r?\n\r?\n/);
    buffer = frames.pop() ?? '';
    for (const frame of frames) await emitFrame(frame);
  }
  if (buffer.trim()) {
    for (const frame of buffer.split(/\r?\n\r?\n/)) await emitFrame(frame);
  }
}

/**
 * 直接离线流式解卦助手：组合 `@yijing/ai` 的提示词构建、本地古法回退与 `streamAiCompletion`，
 * 经由传入的 `HttpTransport`（桌面端为 Rust `http_stream_start` Tauri Channel）完成零 CORS 流式推演。
 *
 * @param params 卦盘、策略、AI 配置、对话历史、同类验卦案例、事件回调、传输层与取消信号
 * @returns 完整解读文本、模型标识、耗时与是否使用本地规则回退
 */
export async function interpretChartStream(params: {
  chart: ChartResult;
  strategy: StrategyProfileRecord;
  aiConfig: AiRuntimeConfigInput & { vaultKey?: string };
  history: AiInterpretationRecord[];
  relatedCases: RelatedVerifiedCase[];
  followUpQuestion?: string;
  transport: HttpTransport;
  onEvent: (event: AiSseEvent) => void;
  signal?: AbortSignal;
}): Promise<{
  text: string;
  provider: string;
  model: string;
  usage: AiInterpretationRecord['usage'];
  usedFallback: boolean;
}> {
  const { chart, strategy, aiConfig, history, relatedCases, followUpQuestion, transport, onEvent, signal } =
    params;
  const normalized = normalizeAiRuntimeConfig(aiConfig);
  const prompt = buildDirectReadingMessages(chart, strategy, {
    history,
    followUpQuestion: followUpQuestion ?? '',
    relatedCases,
    contextWindow: normalized.contextWindow
  });

  onEvent({
    type: 'meta',
    chartId: chart.chartId,
    strategy: { id: strategy.id, version: strategy.version, name: strategy.name },
    isManaged: false,
    provider: normalized.provider,
    model: normalized.model,
    contextWindow: normalized.contextWindow,
    reasoningEffort: normalized.reasoningEffort
  });

  const preset = PROVIDER_PRESETS[normalized.provider] ?? PROVIDER_PRESETS.custom;
  const canCallRemote =
    normalized.protocol !== 'local-rule' &&
    Boolean(normalized.baseUrl) &&
    (!preset.requiresApiKey || Boolean(normalized.apiKey) || Boolean(aiConfig.vaultKey));

  if (!canCallRemote) {
    const text = buildLocalRuleInterpretation(chart, strategy, {
      followUpQuestion,
      appliedGuidelines: prompt.appliedGuidelines
    });
    if (signal?.aborted) {
      throw new DOMException('AI 流式生成已中止', 'AbortError');
    }
    onEvent({ type: 'delta', text });
    return {
      text,
      provider: 'local-rule',
      model: 'classical-rule-engine',
      usage: null,
      usedFallback: true
    };
  }

  let res: Awaited<ReturnType<typeof streamAiCompletion>>;
  try {
    res = await streamAiCompletion(normalized, {
      systemPrompt: prompt.systemPrompt,
      messages: prompt.messages,
      reasoningEffort: normalized.reasoningEffort,
      transport,
      signal,
      onEvent: (ev) => onEvent(ev)
    });
  } catch (err) {
    throw sanitizeHostError(err);
  }

  return {
    text: res.text,
    provider: res.provider,
    model: res.model,
    usage: res.usage,
    usedFallback: false
  };
}

/**
 * 创建 Tauri 2 桌面端完整 `AppHostAdapter`（`platform: 'desktop'`，零 Node Sidecar、零 CLI、零 Skill）：
 * - 本地持久化：Rust `rusqlite` SQLite WAL + `@yijing/sync` `SqlLocalRepository`；
 * - 密钥安全：OS Keyring Vault（Windows Credential Manager / macOS Keychain / Linux Secret Service）；
 * - 同步矩阵：自建服务器 Sync v3（`ServerSyncEngine`）+ WebDAV / S3 E2EE（`CloudSyncEngine`）+ `.yijing` v2 & v1 归档；
 * - 流式 AI：Rust `http_stream_start` Tauri Channel（零 CORS、`AbortSignal` 真中断、Rust 侧密钥头注入）；
 * - 完整对等 5 大管理工作区（当管理员连接自建服务器登录时由 `<YijingApp>` 按需懒加载 `AdminShell`）。
 *
 * @param options 可选 TauriBridge 覆盖、ownerId、deviceId 与初始服务器地址
 * @returns 完整的桌面端 `AppHostAdapter`
 */
export function createDesktopHost(options: CreateDesktopHostOptions = {}): AppHostAdapter {
  const bridge = options.bridge ?? createTauriBridge();
  const executor = createTauriSqlExecutor(bridge);
  const repo = new SqlLocalRepository(executor, {
    ownerId: options.ownerId ?? 'local',
    deviceId: options.deviceId
  });
  const tauriFetch = createTauriFetch(bridge);
  const appVersion = options.appVersion ?? '2.1.1';
  const nowIso = () => new Date().toISOString();

  let initPromise: Promise<void> | null = null;
  let cachedServerUrl: string | null = options.initialServerUrl ?? null;
  let authenticated = false;
  let autoSyncEnabled = true;
  let autoSyncTimer: ReturnType<typeof setTimeout> | null = null;
  let autoSyncInFlight = false;
  let runtimeSyncState: HostSyncStatus['state'] | null = null;
  let runtimeSyncError: string | null = null;
  const remoteOptimizationIds = new Set<number>();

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

  const getMetaValue = async (key: string): Promise<string | null> => {
    const rows = await executor.query<{ value: string }>('SELECT value FROM desktop_meta WHERE key = ?', [key]);
    return rows[0]?.value ?? null;
  };

  const setMetaValue = async (key: string, value: string | null): Promise<void> => {
    if (value === null) {
      await executor.execute('DELETE FROM desktop_meta WHERE key = ?', [key]);
      return;
    }
    await executor.execute(
      'INSERT INTO desktop_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      [key, value]
    );
  };

  /**
   * 读取 AI 渠道密钥；新键缺失时尝试从旧版截断键迁移并清理旧键。
   *
   * @param name 渠道名称
   * @returns 明文密钥或 null
   */
  const readAiVaultSecret = async (name: string): Promise<string | null> => {
    const key = await aiVaultKey(name);
    const current = await bridge.vaultGet(key);
    if (current) return current;
    const legacyKey = legacyAiVaultKey(name);
    const legacy = await bridge.vaultGet(legacyKey);
    if (!legacy) return null;
    await bridge.vaultSet(key, legacy);
    await bridge.vaultDelete(legacyKey);
    return legacy;
  };

  /**
   * 启动时把旧版截断键迁移到无碰撞的 SHA-256 键；同前缀冲突时仅保留最近更新的渠道并清理旧槽。
   */
  const migrateLegacyAiVaultKeys = async (): Promise<void> => {
    const configs = await repo.listAiConfigs({ includeDeleted: false });
    const groups = new Map<string, SyncAiConfigPayload[]>();
    for (const cfg of configs) {
      const legacyKey = legacyAiVaultKey(cfg.name);
      const group = groups.get(legacyKey);
      if (group) group.push(cfg);
      else groups.set(legacyKey, [cfg]);
    }
    for (const [legacyKey, group] of groups) {
      const legacySecret = await bridge.vaultGet(legacyKey);
      if (!legacySecret) continue;
      let owner: SyncAiConfigPayload | null = null;
      for (const cfg of group) {
        const current = await bridge.vaultGet(await aiVaultKey(cfg.name));
        if (!current && (!owner || cfg.updatedAt > owner.updatedAt)) owner = cfg;
      }
      if (owner) {
        await bridge.vaultSet(await aiVaultKey(owner.name), legacySecret);
        await repo.upsertAiConfig({ ...owner, hasApiKey: true }, { markDirty: false });
      }
      await bridge.vaultDelete(legacyKey);
    }
  };

  const ensureInitialized = async (): Promise<void> => {
    if (!initPromise) {
      initPromise = (async () => {
        await repo.init();
        for (const ddl of DESKTOP_EXTRA_DDL) {
          await executor.execute(ddl);
        }
        const savedAutoSync = await getMetaValue('auto_sync_enabled');
        if (savedAutoSync === '0' || savedAutoSync === 'false') {
          autoSyncEnabled = false;
        }
        const savedUrl = await getMetaValue('server_url');
        if (savedUrl) {
          cachedServerUrl = savedUrl;
        } else if (options.initialServerUrl) {
          const clean = assertSafeSyncUrl(options.initialServerUrl);
          cachedServerUrl = clean;
          await setMetaValue('server_url', clean);
        }

        const strategies = await repo.listStrategies();
        if (strategies.length === 0) {
          const ts = nowIso();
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

        const aiConfigs = await repo.listAiConfigs();
        if (aiConfigs.length === 0) {
          const ts = nowIso();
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
        await migrateLegacyAiVaultKeys();
      })();
    }
    await initPromise;
  };

  const loadAiIdMap = async (): Promise<Record<string, number>> => {
    const raw = await getMetaValue('ai_id_map');
    return raw ? (JSON.parse(raw) as Record<string, number>) : {};
  };

  const assignAiId = async (name: string): Promise<number> => {
    const map = await loadAiIdMap();
    if (map[name]) return map[name]!;
    const next = Object.values(map).reduce((m, id) => Math.max(m, id), 0) + 1;
    map[name] = next;
    await setMetaValue('ai_id_map', JSON.stringify(map));
    return next;
  };

  const absorbPulledAiKeysIntoVault = async (): Promise<void> => {
    const all = await repo.listAiConfigs({ includeDeleted: true });
    for (const cfg of all) {
      if (cfg.apiKey) {
        await bridge.vaultSet(await aiVaultKey(cfg.name), cfg.apiKey);
        await bridge.vaultDelete(legacyAiVaultKey(cfg.name));
        await repo.upsertAiConfig(
          { ...cfg, apiKey: undefined, hasApiKey: true },
          { markDirty: false }
        );
      }
    }
  };

  const hydrateAiKeysForSync = async (includeAiKeys: boolean): Promise<void> => {
    if (!includeAiKeys) return;
    const all = await repo.listAiConfigs({ includeDeleted: false });
    for (const cfg of all) {
      const secret = await readAiVaultSecret(cfg.name);
      if (secret) {
        await repo.upsertAiConfig({ ...cfg, apiKey: secret, hasApiKey: true }, { markDirty: false });
      }
    }
  };

  const scrubSqliteAiKeys = async (): Promise<void> => {
    const all = await repo.listAiConfigs({ includeDeleted: true });
    for (const cfg of all) {
      if (cfg.apiKey !== undefined) {
        await repo.upsertAiConfig({ ...cfg, apiKey: undefined }, { markDirty: false });
      }
    }
  };

  const mapVerification = (v: SyncVerificationPayload): VerificationRecord => ({
    chartId: v.chartId,
    outcome: v.outcome,
    accuracyScore: v.accuracyScore,
    timingMatch: v.timingMatch,
    actualEvent: v.actualEvent,
    feedbackTags: [...v.feedbackTags],
    userNotes: v.userNotes,
    createdAt: v.createdAt,
    updatedAt: v.updatedAt,
    deletedAt: v.deletedAt ?? null
  });

  const mapStrategy = (s: SyncStrategyPayload): StrategyProfileRecord => ({
    id: s.version,
    version: s.version,
    name: s.name,
    isActive: s.isActive,
    parentVersionId: s.version > 1 ? s.version - 1 : null,
    config: structuredClone(s.config),
    changeSummary: s.changeSummary,
    rationale: s.rationale,
    evidenceChartIds: [...s.evidenceChartIds],
    createdBy: s.createdBy,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt
  });

  const mapInterpretation = (item: SyncInterpretationPayload, ordinal: number): AiInterpretationRecord => ({
    id: ordinal,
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
  });

  /**
   * 将在线服务端 done 事件中的 assistant 记录与本地 user 追问轮次写入 SQLite（markDirty:false），
   * 返回携带本地持久化记录的新 done 事件，确保回调收到 done 时本地历史已落盘。
   *
   * @param ev 服务端 done 事件
   * @param chartId 请求上下文中的卦录 ID（事件未携带时使用）
   * @param followUpQuestion 本次追问文本（若有）
   * @param metaStrategyVersion 本次 SSE meta 事件携带的真实策略版本号
   * @returns 补齐 interpretationRecord 的 done 事件
   */
  const persistOnlineSseDone = async (
    ev: Extract<AiSseEvent, { type: 'done' }>,
    chartId: string | null | undefined,
    followUpQuestion?: string,
    metaStrategyVersion?: number | null
  ): Promise<AiSseEvent> => {
    const onlineDone = ev as Extract<AiSseEvent, { type: 'done' }> & {
      userInterpretationRecord?: AiInterpretationRecord | null;
    };
    const serverRecord = onlineDone.interpretationRecord ?? null;
    const serverUserRecord = onlineDone.userInterpretationRecord ?? null;
    const resolvedChartId = serverRecord?.chartId || serverUserRecord?.chartId || ev.chartId || chartId || '';
    const content = serverRecord?.content || ev.interpretation || '';
    if (!resolvedChartId || !content.trim()) return ev;
    const assistantCreatedAt = serverRecord?.createdAt || nowIso();
    let strategyVersion: number | null =
      serverRecord?.strategyVersion ?? serverUserRecord?.strategyVersion ?? metaStrategyVersion ?? null;
    if (strategyVersion === null) {
      const active = await storage.getActiveStrategy();
      strategyVersion = active?.version ?? null;
    }
    const providerName = serverRecord?.providerName || ev.provider || '';
    const model = serverRecord?.model || ev.model || '';

    const userText = serverUserRecord?.content?.trim() || followUpQuestion?.trim() || '';
    if (userText) {
      const parsedMs = Date.parse(assistantCreatedAt);
      const fallbackUserCreatedAt = Number.isFinite(parsedMs)
        ? new Date(parsedMs - 1).toISOString()
        : nowIso();
      await repo.upsertInterpretation(
        {
          clientUid:
            serverUserRecord?.clientUid || `desktop-u-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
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
      usage: serverRecord?.usage ?? ev.usage ?? null,
      createdAt: assistantCreatedAt
    };
    await repo.upsertInterpretation(assistantPayload, { markDirty: false });
    const turns = await repo.listInterpretations(resolvedChartId);
    const idx = turns.findIndex((turn) => turn.clientUid === assistantUid);
    return {
      ...ev,
      chartId: resolvedChartId,
      interpretationRecord: mapInterpretation(assistantPayload, (idx >= 0 ? idx : turns.length) + 1)
    };
  };

  type TurnStats = { total: number; hasAssistant: boolean; userCount: number };

  const mapReading = (
    r: SyncReadingPayload,
    verMap: Map<string, VerificationRecord>,
    turnStatsByChart: Map<string, TurnStats>,
    strategyByVersion: Map<number, SyncStrategyPayload>
  ): ReadingRecord => {
    const stats = turnStatsByChart.get(r.chartId);
    const stratVer = r.strategyVersion ?? 1;
    const strat = strategyByVersion.get(stratVer);
    return {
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
      strategyVersionId: stratVer,
      strategyVersion: stratVer,
      strategyName: strat?.name ?? `策略 v${stratVer}`,
      chart: r.chart,
      verification: verMap.get(r.chartId) ?? null,
      interpretationCount: stats?.total ?? 0,
      hasAiInterpretation: stats?.hasAssistant ?? false,
      followUpCount: stats?.userCount ?? 0
    };
  };

  const toAiConfigRecord = async (cfg: SyncAiConfigPayload): Promise<AiConfigRecord> => {
    const id = await assignAiId(cfg.name);
    const secret = await readAiVaultSecret(cfg.name);
    return {
      id,
      name: cfg.name,
      provider: cfg.provider,
      baseUrl: cfg.baseUrl,
      apiKey: maskApiKey(secret),
      hasApiKey: Boolean(secret),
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

  const getAuthToken = async (): Promise<string> => (await bridge.vaultGet(VAULT_AUTH_TOKEN_KEY)) ?? '';
  const getAccessPassToken = async (): Promise<string> => (await bridge.vaultGet(VAULT_ACCESS_PASS_KEY)) ?? '';

  /**
   * 判断当前是否持有可访问服务端个人接口的有效凭据。
   *
   * @returns 是否已登录或持有访问码会话
   */
  const hasServerCredentials = async (): Promise<boolean> => {
    if (authenticated) return true;
    return Boolean((await getAuthToken()) || (await getAccessPassToken()));
  };

  const apiRequest = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
    await ensureInitialized();
    if (!cachedServerUrl) {
      throw new Error('尚未配置自建服务器地址');
    }
    const headers = new Headers(init.headers);
    if (!headers.has('Content-Type') && init.body) {
      headers.set('Content-Type', 'application/json');
    }
    const token = await getAuthToken();
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    } else {
      const accessPass = await getAccessPassToken();
      if (accessPass) headers.set('X-Access-Pass', accessPass);
    }
    let res: Response;
    try {
      res = await tauriFetch(`${cachedServerUrl}${path}`, { ...init, headers });
    } catch (err) {
      throw sanitizeHostError(err);
    }
    if (!res.ok) {
      const errBody = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
      const error = new Error(
        sanitizeSecretText(errBody?.error || `服务端请求失败（HTTP ${res.status}）`)
      ) as Error & { status?: number; code?: string };
      error.status = res.status;
      error.code = errBody?.code;
      throw error;
    }
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  };

  const storage: AppHostAdapter['storage'] = {
    async listReadings(query: Partial<ListReadingsQuery> = {}): Promise<ListReadingsResponse> {
      await ensureInitialized();
      const [readings, verifications, strategies] = await Promise.all([
        repo.listReadings({
          includeDeleted: false,
          mode: query.mode,
          categoryId: query.category,
          search: query.search
        }),
        repo.listVerifications({ includeDeleted: false }),
        repo.listStrategies()
      ]);

      const verMap = new Map(verifications.map((v) => [v.chartId, mapVerification(v)]));
      const stratMap = new Map(strategies.map((s) => [s.version, s]));

      let matched = readings;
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

      const items = page.map((r) => mapReading(r, verMap, turnStatsByChart, stratMap));
      return { items, total: matched.length, limit, offset };
    },

    async getReadingDetail(chartId: string): Promise<ReadingDetail | null> {
      await ensureInitialized();
      const reading = await repo.getReading(chartId);
      if (!reading || reading.deletedAt) return null;
      const [ver, interps, strategies] = await Promise.all([
        repo.getVerification(chartId),
        repo.listInterpretations(chartId),
        repo.listStrategies()
      ]);
      const mappedVer = ver && !ver.deletedAt ? mapVerification(ver) : null;
      const mappedInterps = interps.map((item, idx) => mapInterpretation(item, idx + 1));
      const stratMap = new Map(strategies.map((s) => [s.version, s]));
      const activeStrat = stratMap.get(reading.strategyVersion ?? 1) ?? strategies[0] ?? null;

      return {
        reading: mapReading(
          reading,
          mappedVer ? new Map([[chartId, mappedVer]]) : new Map(),
          new Map([
            [
              chartId,
              {
                total: interps.length,
                hasAssistant: interps.some((t) => t.role === 'assistant'),
                userCount: interps.filter((t) => t.role === 'user').length
              }
            ]
          ]),
          stratMap
        ),
        chart: reading.chart,
        verification: mappedVer,
        interpretations: mappedInterps,
        strategyVersion: activeStrat ? (mapStrategy(activeStrat) as unknown as Record<string, unknown>) : null
      };
    },

    async saveReading(chart: ChartResult): Promise<ReadingRecord> {
      await ensureInitialized();
      const ts = chart.createdAt || nowIso();
      const payload: SyncReadingPayload = {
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
        ruleSummary: getChartRuleSummary(chart).slice(0, 4000),
        strategyVersion: chart.strategy.version ?? 1,
        chart: chart as unknown as Record<string, unknown>
      };
      await repo.upsertReading(payload);
      scheduleAutoSync();
      return {
        chartId: payload.chartId,
        createdAt: payload.createdAt,
        updatedAt: payload.updatedAt,
        deletedAt: null,
        mode: payload.mode,
        method: payload.method,
        question: payload.question,
        categoryId: payload.categoryId,
        categoryName: payload.categoryName,
        benName: payload.benName,
        bianName: payload.bianName,
        ruleSummary: payload.ruleSummary,
        strategyVersionId: payload.strategyVersion ?? 1,
        strategyVersion: payload.strategyVersion ?? 1,
        strategyName: chart.strategy.name ?? '正统基线策略 v1',
        chart: payload.chart
      };
    },

    async deleteReading(chartId: string): Promise<void> {
      await ensureInitialized();
      await repo.deleteReading(chartId);
      scheduleAutoSync();
    },

    async upsertVerification(
      chartId: string,
      input: UpsertVerificationRequest
    ): Promise<VerificationRecord> {
      await ensureInitialized();
      const existing = await repo.getVerification(chartId);
      const ts = nowIso();
      const saved = await repo.upsertVerification({
        chartId,
        outcome: input.outcome,
        accuracyScore: input.accuracyScore ?? null,
        timingMatch: input.timingMatch,
        actualEvent: input.actualEvent,
        feedbackTags: [...input.feedbackTags],
        userNotes: input.userNotes,
        createdAt: existing?.createdAt ?? ts,
        updatedAt: ts,
        deletedAt: null
      });
      scheduleAutoSync();
      return mapVerification(saved);
    },

    async appendInterpretation(
      record: Omit<AiInterpretationRecord, 'id'>
    ): Promise<AiInterpretationRecord> {
      await ensureInitialized();
      const clientUid =
        record.clientUid ?? `desktop-interp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const saved = await repo.upsertInterpretation({
        clientUid,
        chartId: record.chartId,
        role: record.role,
        content: record.content,
        providerName: record.providerName,
        model: record.model,
        strategyVersion: record.strategyVersion ?? record.strategyVersionId ?? null,
        promptSnapshot: record.promptSnapshot ?? null,
        usage: record.usage ?? null,
        createdAt: record.createdAt || nowIso()
      });
      const existing = await repo.listInterpretations(record.chartId);
      const ordinal = existing.findIndex((i) => i.clientUid === saved.clientUid) + 1;
      scheduleAutoSync();
      return mapInterpretation(saved, ordinal > 0 ? ordinal : existing.length);
    },

    async getAnalytics() {
      await ensureInitialized();
      const [rawReadings, verifications, rawStrategies] = await Promise.all([
        repo.listReadings({ includeDeleted: false }),
        repo.listVerifications({ includeDeleted: false }),
        repo.listStrategies()
      ]);
      const verMap = new Map(verifications.map((v) => [v.chartId, mapVerification(v)]));
      const stratMap = new Map(rawStrategies.map((s) => [s.version, s]));
      const strategies = rawStrategies.map(mapStrategy).sort((a, b) => b.version - a.version);
      const noTurns = new Map<string, TurnStats>();
      return computeVerificationAnalytics(
        rawReadings.map((r) => mapReading(r, verMap, noTurns, stratMap)),
        verMap,
        strategies
      );
    },

    async listStrategies(): Promise<StrategyProfileRecord[]> {
      await ensureInitialized();
      const list = await repo.listStrategies();
      return list.map(mapStrategy).sort((a, b) => b.version - a.version);
    },

    async getActiveStrategy(): Promise<StrategyProfileRecord> {
      const all = await storage.listStrategies();
      return all.find((s) => s.isActive) ?? all[0]!;
    },

    async saveStrategy(input: UpdateStrategyRequest): Promise<StrategyProfileRecord> {
      await ensureInitialized();
      const all = await repo.listStrategies();
      const active = all.find((s) => s.isActive) ?? all[0]!;
      const { config } = validateAndClampStrategyPatch(active.config, input.config ?? input.patch ?? {});
      const ts = nowIso();
      for (const s of all) {
        if (s.isActive) {
          await repo.upsertStrategy({ ...s, isActive: false, updatedAt: ts });
        }
      }
      const nextVersion = all.reduce((max, s) => Math.max(max, s.version), 0) + 1;
      const created = await repo.upsertStrategy({
        version: nextVersion,
        name: input.name || `自定义策略 v${nextVersion}`,
        isActive: true,
        config,
        changeSummary: input.changeSummary || '个人参数调优',
        rationale: input.rationale || '结合历史验卦结果调整推演权重',
        evidenceChartIds: input.evidenceChartIds ?? [],
        createdBy: 'desktop-local',
        createdAt: ts,
        updatedAt: ts
      });
      scheduleAutoSync();
      return mapStrategy(created);
    },

    async activateStrategy(strategyId: number): Promise<StrategyProfileRecord> {
      await ensureInitialized();
      const all = await repo.listStrategies();
      const target = all.find((s) => s.version === strategyId);
      if (!target) throw new Error('未找到目标策略版本');
      const ts = nowIso();
      for (const s of all) {
        if (s.isActive !== (s.version === strategyId)) {
          await repo.upsertStrategy({
            ...s,
            isActive: s.version === strategyId,
            updatedAt: s.version === strategyId ? ts : s.updatedAt
          });
        }
      }
      scheduleAutoSync();
      return mapStrategy({ ...target, isActive: true, updatedAt: ts });
    },

    async listOptimizations(): Promise<OptimizationRunRecord[]> {
      await ensureInitialized();
      if (cachedServerUrl && authenticated) {
        try {
          const res = await apiRequest<{ items: OptimizationRunRecord[] }>(
            '/api/v1/strategies/optimizations?limit=200'
          );
          remoteOptimizationIds.clear();
          for (const item of res.items) remoteOptimizationIds.add(item.id);
          return res.items;
        } catch (err) {
          if (!isServerFallbackError(err)) throw sanitizeHostError(err);
        }
      }
      const rows = await executor.query<{ id: number; payload_json: string }>(
        'SELECT id, payload_json FROM desktop_optimizations ORDER BY id DESC'
      );
      return rows.map((row) => ({
        ...(JSON.parse(row.payload_json) as OptimizationRunRecord),
        id: row.id
      }));
    },

    async runOptimization(input: RunOptimizationRequest): Promise<OptimizationRunRecord> {
      await ensureInitialized();
      if (cachedServerUrl && authenticated) {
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
          if (!isServerFallbackError(err)) throw sanitizeHostError(err);
        }
      }
      const [active, analytics, readingsRes] = await Promise.all([
        storage.getActiveStrategy(),
        storage.getAnalytics(),
        storage.listReadings({ limit: 500, offset: 0 })
      ]);
      const verifiedCases: VerifiedCaseSummary[] = readingsRes.items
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

      let optAiConfig: AiRuntimeConfigInput | null = null;
      if (input.preferAi) {
        const allCfgs = await repo.listAiConfigs({ includeDeleted: false });
        const idMap = await loadAiIdMap();
        const chosen = input.aiConfigId
          ? allCfgs.find((c) => idMap[c.name] === input.aiConfigId)
          : allCfgs.find((c) => c.isActive);
        if (chosen && chosen.provider !== 'local-rule') {
          const secret = (await readAiVaultSecret(chosen.name)) ?? '';
          optAiConfig = {
            name: chosen.name,
            provider: chosen.provider,
            baseUrl: chosen.baseUrl,
            apiKey: secret,
            model: chosen.model,
            contextWindow: chosen.contextWindow,
            reasoningEffort: chosen.reasoningEffort,
            isActive: chosen.isActive
          };
        }
      }

      const { finalProposal, analyzerMode } = await buildDualEngineProposal(
        optAiConfig,
        { version: active.version, config: active.config },
        analytics,
        verifiedCases,
        { focusNote: input.focusNote, transport: createTauriAiTransport(bridge) }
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

      const draftRun: OptimizationRunRecord = {
        id: 0,
        ownerId: repo.ownerId,
        triggerType: input.triggerType,
        analyzerMode,
        scopeType: 'self',
        targetScope: null,
        selectedUserIds: [],
        selectedChartIds: [],
        sampleCount: verifiedCases.length,
        metrics: { accuracyRate: analytics.accuracyRate, verifiedCount: analytics.verifiedCount },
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
      const ins = await executor.execute(
        'INSERT INTO desktop_optimizations (payload_json, created_at) VALUES (?, ?)',
        [JSON.stringify(draftRun), ts]
      );
      return { ...draftRun, id: Number(ins?.lastInsertRowid ?? 1) };
    },

    async applyOptimization(
      runId: number
    ): Promise<{ run: OptimizationRunRecord; strategy: StrategyProfileRecord }> {
      await ensureInitialized();
      const rows = await executor.query<{ id: number; payload_json: string }>(
        'SELECT id, payload_json FROM desktop_optimizations WHERE id = ?',
        [runId]
      );
      const isLocalOnlyRun = rows.length > 0 && !remoteOptimizationIds.has(runId);
      if (cachedServerUrl && authenticated && !isLocalOnlyRun) {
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
          if (!isServerFallbackError(err)) throw sanitizeHostError(err);
          if (rows.length === 0) throw sanitizeHostError(err);
        }
      }
      if (!rows[0]) throw new Error('未找到指定优化提案');
      const target = { ...(JSON.parse(rows[0].payload_json) as OptimizationRunRecord), id: runId };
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
      await executor.execute('UPDATE desktop_optimizations SET payload_json = ? WHERE id = ?', [
        JSON.stringify(target),
        runId
      ]);
      return { run: target, strategy };
    },

    async rejectOptimization(runId: number): Promise<OptimizationRunRecord> {
      await ensureInitialized();
      const rows = await executor.query<{ id: number; payload_json: string }>(
        'SELECT id, payload_json FROM desktop_optimizations WHERE id = ?',
        [runId]
      );
      const isLocalOnlyRun = rows.length > 0 && !remoteOptimizationIds.has(runId);
      if (cachedServerUrl && authenticated && !isLocalOnlyRun) {
        try {
          const res = await apiRequest<{ run: OptimizationRunRecord }>(
            `/api/v1/strategies/optimizations/${runId}/reject`,
            { method: 'POST' }
          );
          remoteOptimizationIds.add(res.run.id);
          return res.run;
        } catch (err) {
          if (!isServerFallbackError(err)) throw sanitizeHostError(err);
          if (rows.length === 0) throw sanitizeHostError(err);
        }
      }
      if (!rows[0]) throw new Error('未找到指定优化提案');
      const target = { ...(JSON.parse(rows[0].payload_json) as OptimizationRunRecord), id: runId };
      target.status = 'rejected';
      target.resolvedAt = nowIso();
      await executor.execute('UPDATE desktop_optimizations SET payload_json = ? WHERE id = ?', [
        JSON.stringify(target),
        runId
      ]);
      return target;
    },

    async listAiConfigs(): Promise<AiConfigRecord[]> {
      await ensureInitialized();
      const raw = await repo.listAiConfigs({ includeDeleted: false });
      const mapped = await Promise.all(raw.map(toAiConfigRecord));
      return mapped.sort((a, b) => a.id - b.id);
    },

    async upsertAiConfig(input: AiConfigUpsertRequest): Promise<AiConfigRecord> {
      await ensureInitialized();
      const all = await repo.listAiConfigs({ includeDeleted: false });
      const idMap = await loadAiIdMap();
      const existing = input.id
        ? all.find((c) => idMap[c.name] === input.id)
        : all.find((c) => c.name === input.name);
      const ts = nowIso();

      if (input.isActive) {
        for (const item of all) {
          if (item.isActive && item.name !== input.name) {
            await repo.upsertAiConfig({ ...item, isActive: false, updatedAt: ts });
          }
        }
      }

      if (input.apiKey?.trim()) {
        const newKey = await aiVaultKey(input.name);
        await bridge.vaultSet(newKey, input.apiKey.trim());
        await bridge.vaultDelete(legacyAiVaultKey(input.name));
      } else if (existing && existing.name !== input.name) {
        const oldSecret = await readAiVaultSecret(existing.name);
        if (oldSecret) {
          await bridge.vaultSet(await aiVaultKey(input.name), oldSecret);
          await bridge.vaultDelete(await aiVaultKey(existing.name));
          await bridge.vaultDelete(legacyAiVaultKey(existing.name));
        }
      }

      const secret = await readAiVaultSecret(input.name);
      const saved = await repo.upsertAiConfig({
        name: input.name,
        provider: input.provider,
        baseUrl: input.baseUrl,
        hasApiKey: Boolean(secret),
        model: input.model,
        contextWindow: input.contextWindow ?? existing?.contextWindow ?? 131072,
        reasoningEffort: input.reasoningEffort ?? existing?.reasoningEffort ?? 'auto',
        isActive: input.isActive ?? existing?.isActive ?? false,
        createdAt: existing?.createdAt ?? ts,
        updatedAt: ts,
        deletedAt: null
      });
      return toAiConfigRecord(saved);
    },

    async deleteAiConfig(id: number): Promise<void> {
      await ensureInitialized();
      const all = await repo.listAiConfigs({ includeDeleted: false });
      const idMap = await loadAiIdMap();
      const target = all.find((c) => idMap[c.name] === id);
      if (!target) return;
      await repo.deleteAiConfig(target.name);
      await bridge.vaultDelete(await aiVaultKey(target.name));
      await bridge.vaultDelete(legacyAiVaultKey(target.name));
      const remaining = await repo.listAiConfigs({ includeDeleted: false });
      if (remaining.length > 0 && !remaining.some((c) => c.isActive)) {
        await repo.upsertAiConfig({ ...remaining[0]!, isActive: true, updatedAt: nowIso() });
      }
    },

    async activateAiConfig(id: number): Promise<AiConfigRecord> {
      await ensureInitialized();
      const all = await repo.listAiConfigs({ includeDeleted: false });
      const idMap = await loadAiIdMap();
      const target = all.find((c) => idMap[c.name] === id);
      if (!target) throw new Error('未找到指定 AI 渠道');
      const ts = nowIso();
      for (const item of all) {
        const shouldBeActive = item.name === target.name;
        if (item.isActive !== shouldBeActive) {
          await repo.upsertAiConfig({ ...item, isActive: shouldBeActive, updatedAt: ts });
        }
      }
      return toAiConfigRecord({ ...target, isActive: true, updatedAt: ts });
    },

    async getAiStatus(): Promise<AiStatus> {
      const all = await storage.listAiConfigs();
      const active = all.find((c) => c.isActive) ?? all[0] ?? null;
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

  const buildDirectAiTransportForConfig = async (
    cfg: SyncAiConfigPayload
  ): Promise<{ runtimeInput: AiRuntimeConfigInput & { vaultKey?: string }; transport: HttpTransport }> => {
    const preset = PROVIDER_PRESETS[cfg.provider] ?? PROVIDER_PRESETS.custom;
    const vaultKey = await aiVaultKey(cfg.name);
    const secret = await readAiVaultSecret(cfg.name);
    const hasSecret = Boolean(secret);

    // For OpenAI-compatible & Anthropic providers, inject the API key inside Rust from OS Keyring
    // so plaintext keys never enter frontend HTTP header payloads or logs.
    if (hasSecret && (preset.protocol === 'openai' || preset.protocol === 'anthropic')) {
      const injection: VaultHeaderInjection =
        preset.protocol === 'anthropic'
          ? { headerName: 'x-api-key', vaultKey, prefix: '' }
          : { headerName: 'Authorization', vaultKey, prefix: 'Bearer ' };
      return {
        runtimeInput: {
          name: cfg.name,
          provider: cfg.provider,
          baseUrl: cfg.baseUrl,
          apiKey: '',
          vaultKey,
          model: cfg.model,
          contextWindow: cfg.contextWindow,
          reasoningEffort: cfg.reasoningEffort,
          isActive: cfg.isActive
        },
        transport: createTauriAiTransport(bridge, [injection])
      };
    }

    return {
      runtimeInput: {
        name: cfg.name,
        provider: cfg.provider,
        baseUrl: cfg.baseUrl,
        apiKey: secret ?? '',
        model: cfg.model,
        contextWindow: cfg.contextWindow,
        reasoningEffort: cfg.reasoningEffort,
        isActive: cfg.isActive
      },
      transport: createTauriAiTransport(bridge)
    };
  };

  const runServerSseCall = async (
    path: string,
    payload: unknown,
    onEvent: (event: AiSseEvent) => void,
    signal?: AbortSignal,
    options: { followUpQuestion?: string; chartId?: string } = {}
  ): Promise<void> => {
    await ensureInitialized();
    const token = await getAuthToken();
    const accessPass = token ? '' : await getAccessPassToken();
    const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'text/event-stream' };
    const vaultHeaders: VaultHeaderInjection[] = token
      ? [{ headerName: 'Authorization', vaultKey: VAULT_AUTH_TOKEN_KEY, prefix: 'Bearer ' }]
      : accessPass
        ? [{ headerName: 'X-Access-Pass', vaultKey: VAULT_ACCESS_PASS_KEY, prefix: '' }]
        : [];
    const transport = createTauriAiTransport(bridge, vaultHeaders);
    let res: HttpStreamResponse;
    let onlineStrategyVersion: number | null = null;
    try {
      res = await transport.stream({
        url: `${cachedServerUrl}${path}`,
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal
      });
    } catch (err) {
      throw sanitizeHostError(err);
    }
    if (!res.ok) {
      const rawBody = await res.text().catch(() => '');
      let errBody: { error?: string; code?: string } | null = null;
      try {
        errBody = JSON.parse(rawBody) as { error?: string; code?: string };
      } catch {
        // 非 JSON 响应仅保留脱敏截断摘要。
      }
      const message = errBody?.error?.trim()
        ? sanitizeSecretText(errBody.error).slice(0, 300)
        : `服务端流式解卦请求失败（HTTP ${res.status}）${rawBody ? `：${sanitizeSecretText(rawBody).slice(0, 300)}` : ''}`;
      const error = new Error(message) as Error & { status?: number; code?: string };
      error.status = res.status;
      error.code = errBody?.code;
      throw error;
    }
    await consumeServerSseChunks(res.stream(), async (ev) => {
      if (ev.type === 'meta' && ev.strategy) onlineStrategyVersion = ev.strategy.version;
      if (ev.type === 'done') {
        onEvent(await persistOnlineSseDone(ev, options.chartId, options.followUpQuestion, onlineStrategyVersion));
        return;
      }
      onEvent(ev);
    });
  };

  const runDirectOfflineStream = async (
    chart: ChartResult,
    onEvent: (event: AiSseEvent) => void,
    followUpQuestion?: string,
    signal?: AbortSignal,
    optionsStream: { serverFallback?: boolean } = {}
  ): Promise<void> => {
    const start = Date.now();
    await ensureInitialized();
    const [activeStrategy, allConfigs, detail, analytics] = await Promise.all([
      storage.getActiveStrategy(),
      repo.listAiConfigs({ includeDeleted: false }),
      storage.getReadingDetail(chart.chartId),
      storage.getAnalytics()
    ]);
    const activeCfg = allConfigs.find((c) => c.isActive) ?? allConfigs[0]!;

    if (followUpQuestion?.trim()) {
      await storage.appendInterpretation({
        clientUid: `desktop-u-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        chartId: chart.chartId,
        role: 'user',
        content: followUpQuestion.trim(),
        providerName: activeCfg.name,
        model: activeCfg.model,
        strategyVersionId: activeStrategy.id,
        strategyVersion: activeStrategy.version,
        promptSnapshot: null,
        usage: null,
        createdAt: nowIso()
      });
    }

    const relatedCases: RelatedVerifiedCase[] = (await storage.listReadings({ limit: 40, offset: 0 })).items
      .filter(
        (r) =>
          r.mode === chart.mode &&
          r.chartId !== chart.chartId &&
          r.verification &&
          r.verification.outcome !== 'pending'
      )
      .slice(0, 6)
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
        userNotes: r.verification!.userNotes,
        diagnosisSummary: r.ruleSummary
      }));

    // analytics read ensures consistent metrics readiness
    void analytics;
    const { runtimeInput, transport } = await buildDirectAiTransportForConfig(activeCfg);
    const result = await interpretChartStream({
      chart,
      strategy: activeStrategy,
      aiConfig: runtimeInput,
      history: detail?.interpretations ?? [],
      relatedCases,
      followUpQuestion,
      transport,
      onEvent,
      signal
    });

    const saved = await storage.appendInterpretation({
      clientUid: `desktop-a-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      chartId: chart.chartId,
      role: 'assistant',
      content: result.text,
      providerName: activeCfg.name,
      model: result.model,
      strategyVersionId: activeStrategy.id,
      strategyVersion: activeStrategy.version,
      promptSnapshot: null,
      usage: result.usage,
      createdAt: nowIso()
    });

    onEvent({
      type: 'done',
      chartId: chart.chartId,
      interpretation: result.text,
      interpretationRecord: saved,
      provider: result.provider,
      model: result.model,
      latencyMs: Date.now() - start,
      usedFallback: result.usedFallback || Boolean(optionsStream.serverFallback),
      isManaged: false,
      usage: result.usage
    });
  };

  // Symmetric 5-workspace Admin API aligned 100% with apps/server `/api/v1/admin/*`
  const adminApi: HostAdminApi = {
    getOverview: async () => {
      const res = await apiRequest<{ overview: AdminOverviewStats }>('/api/v1/admin/system-data/overview');
      return res.overview;
    },

    // Workspace 1: Users & Access Governance
    listUsers: async (q) => {
      const res = await apiRequest<{ items: AdminUserSummary[]; total: number }>(
        `/api/v1/admin/users-access/users${buildQueryString(q)}`
      );
      return { items: res.items, total: res.total };
    },
    createUser: async (req) => {
      const res = await apiRequest<{ user: UserRecord }>('/api/v1/admin/users-access/users', {
        method: 'POST',
        body: JSON.stringify(req)
      });
      return res.user;
    },
    updateUser: async (id, req) => {
      const res = await apiRequest<{ user: UserRecord }>(
        `/api/v1/admin/users-access/users/${encodeURIComponent(id)}`,
        { method: 'PUT', body: JSON.stringify(req) }
      );
      return res.user;
    },
    batchUsers: async (req) => {
      const res = await apiRequest<{ affectedCount?: number; affected?: number }>(
        '/api/v1/admin/users-access/users/batch-action',
        { method: 'POST', body: JSON.stringify(req) }
      );
      return { affected: res.affectedCount ?? res.affected ?? 0 };
    },
    getAuthPolicy: async () => {
      const res = await apiRequest<{ policy: AuthPolicy }>('/api/v1/admin/users-access/policy');
      return res.policy;
    },
    updateAuthPolicy: async (req) => {
      const res = await apiRequest<{ policy: AuthPolicy }>('/api/v1/admin/users-access/policy', {
        method: 'PUT',
        body: JSON.stringify(req)
      });
      return res.policy;
    },
    listReviews: async (q) => {
      const res = await apiRequest<{ items: UserRecord[] }>(
        `/api/v1/admin/users-access/reviews${buildQueryString(q)}`
      );
      return res.items;
    },
    approveReview: async (id, req) => {
      const res = await apiRequest<{ user: UserRecord }>(
        `/api/v1/admin/users-access/reviews/${encodeURIComponent(id)}/approve`,
        { method: 'POST', body: JSON.stringify(req) }
      );
      return res.user;
    },
    rejectReview: async (id, req) => {
      const res = await apiRequest<{ user: UserRecord }>(
        `/api/v1/admin/users-access/reviews/${encodeURIComponent(id)}/reject`,
        { method: 'POST', body: JSON.stringify(req) }
      );
      return res.user;
    },
    listInvitations: async (q) => {
      const res = await apiRequest<{ items: InvitationRecord[] }>(
        `/api/v1/admin/users-access/invites${buildQueryString(q)}`
      );
      return res.items;
    },
    createInvitations: async (req) => {
      const res = await apiRequest<{ items: InvitationRecord[] }>('/api/v1/admin/users-access/invites', {
        method: 'POST',
        body: JSON.stringify(req)
      });
      return res.items;
    },
    updateInvitation: async (id, req) => {
      const res = await apiRequest<{ invite: InvitationRecord }>(
        `/api/v1/admin/users-access/invites/${encodeURIComponent(id)}`,
        { method: 'PUT', body: JSON.stringify(req) }
      );
      return res.invite;
    },
    listAccessCodes: async (q) => {
      const res = await apiRequest<{ items: AccessCodeRecord[] }>(
        `/api/v1/admin/users-access/access-codes${buildQueryString(q)}`
      );
      return res.items;
    },
    createAccessCodes: async (req) => {
      const res = await apiRequest<{ items: AccessCodeRecord[] }>(
        '/api/v1/admin/users-access/access-codes',
        { method: 'POST', body: JSON.stringify(req) }
      );
      return res.items;
    },
    updateAccessCode: async (id, req) => {
      const res = await apiRequest<{ accessCode: AccessCodeRecord }>(
        `/api/v1/admin/users-access/access-codes/${encodeURIComponent(id)}`,
        { method: 'PUT', body: JSON.stringify(req) }
      );
      return res.accessCode;
    },
    listAccessCodeSessions: async () => {
      const res = await apiRequest<{ items: AccessCodeSessionRecord[] }>(
        '/api/v1/admin/users-access/guest-sessions'
      );
      return res.items;
    },
    revokeAccessCodeSession: async (id) => {
      await apiRequest(`/api/v1/admin/users-access/guest-sessions/${encodeURIComponent(id)}`, {
        method: 'DELETE'
      });
    },

    // Workspace 2: Managed AI Hub
    listManagedAiConfigs: async () => {
      const res = await apiRequest<{ items: AdminManagedAiConfigRecord[] }>(
        '/api/v1/admin/managed-ai/configs'
      );
      return res.items;
    },
    upsertManagedAiConfig: async (req) => {
      const res = await apiRequest<{ config: AdminManagedAiConfigRecord }>(
        '/api/v1/admin/managed-ai/configs',
        { method: 'POST', body: JSON.stringify(req) }
      );
      return res.config;
    },
    deleteManagedAiConfig: async (id) => {
      await apiRequest(`/api/v1/admin/managed-ai/configs/${id}`, { method: 'DELETE' });
    },
    getAiPolicy: async () => {
      const res = await apiRequest<{ policy: AiPolicy }>('/api/v1/admin/managed-ai/policy');
      return res.policy;
    },
    updateAiPolicy: async (req) => {
      const res = await apiRequest<{ policy: AiPolicy }>('/api/v1/admin/managed-ai/policy', {
        method: 'PUT',
        body: JSON.stringify(req)
      });
      return res.policy;
    },
    probeManagedAi: (req) =>
      apiRequest<AdminAiProbeResponse>('/api/v1/admin/managed-ai/test', {
        method: 'POST',
        body: JSON.stringify(req)
      }),
    getManagedAiStats: async () => {
      const res = await apiRequest<{ stats: AdminManagedAiStats }>('/api/v1/admin/managed-ai/stats');
      return res.stats;
    },
    listManagedAiUsage: async (q) => {
      const res = await apiRequest<{ items: AiUsageLogRecord[]; total: number }>(
        `/api/v1/admin/managed-ai/usage${buildQueryString(q)}`
      );
      return { items: res.items, total: res.total };
    },

    // Workspace 3: Strategy & Cohort Optimization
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
        deployment?: AdminStrategyDeploymentSummary | null;
      }>('/api/v1/admin/strategy-cohort/manual', { method: 'POST', body: JSON.stringify(req) });
      return { run: res.run, deployment: res.appliedResult ?? res.deployment ?? null };
    },
    runCohortOptimization: async (req) => {
      const res = await apiRequest<{
        run: OptimizationRunRecord;
        appliedResult?: AdminStrategyDeploymentSummary | null;
        deployment?: AdminStrategyDeploymentSummary | null;
      }>('/api/v1/admin/strategy-cohort/optimize', { method: 'POST', body: JSON.stringify(req) });
      return { run: res.run, deployment: res.appliedResult ?? res.deployment ?? null };
    },
    applyCohortProposal: async (runId, req) => {
      const res = await apiRequest<{
        appliedResult?: AdminStrategyDeploymentSummary;
        deployment?: AdminStrategyDeploymentSummary;
      }>(`/api/v1/admin/strategy-cohort/optimizations/${runId}/apply`, {
        method: 'POST',
        body: JSON.stringify(req)
      });
      return (res.appliedResult ?? res.deployment)!;
    },
    rollbackCohortProposal: async (runId) => {
      const res = await apiRequest<{
        ok?: boolean;
        restoredVersion?: number;
        globalStrategy?: { version?: number } | null;
      }>(`/api/v1/admin/strategy-cohort/optimizations/${runId}/rollback`, { method: 'POST' });
      return {
        ok: Boolean(res.ok ?? true),
        restoredVersion: res.restoredVersion ?? res.globalStrategy?.version ?? 1
      };
    },

    // Workspace 4: Announcements & Audit Logs
    listAnnouncements: async (q) => {
      const res = await apiRequest<{ items: AnnouncementRecord[] }>(
        `/api/v1/admin/announcements-audit/announcements${buildQueryString(q)}`
      );
      return res.items;
    },
    createAnnouncement: async (req) => {
      const res = await apiRequest<{ announcement: AnnouncementRecord }>(
        '/api/v1/admin/announcements-audit/announcements',
        { method: 'POST', body: JSON.stringify(req) }
      );
      return res.announcement;
    },
    updateAnnouncement: async (id, req) => {
      const res = await apiRequest<{ announcement: AnnouncementRecord }>(
        `/api/v1/admin/announcements-audit/announcements/${encodeURIComponent(id)}`,
        { method: 'PUT', body: JSON.stringify(req) }
      );
      return res.announcement;
    },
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

    // Workspace 5: System & Data Governance
    getHealth: () => apiRequest<SystemHealthStatus>('/api/v1/admin/system-data/health'),
    getReady: () => apiRequest<SystemReadyStatus>('/api/v1/system/ready'),
    getReconciliation: async () => {
      const res = await apiRequest<{ reconciliation: AdminReconciliationStats }>(
        '/api/v1/admin/system-data/reconciliation'
      );
      return res.reconciliation;
    },
    exportSanitizedBackup: () =>
      apiRequest<AdminSanitizedBackupExport>('/api/v1/admin/system-data/backup'),
    restoreSanitizedBackup: async (req) => {
      const res = await apiRequest<{ ok?: boolean; dryRun?: boolean; summary?: string }>(
        '/api/v1/admin/system-data/restore',
        { method: 'POST', body: JSON.stringify(req) }
      );
      return {
        ok: Boolean(res.ok ?? true),
        dryRun: Boolean(res.dryRun ?? req.dryRun),
        summary: res.summary ?? '备份恢复任务已执行'
      };
    },
    importLegacyV1: async (req) => {
      const res = await apiRequest<{ ok?: boolean; dryRun?: boolean; summary?: string }>(
        '/api/v1/admin/system-data/import-legacy-v1',
        { method: 'POST', body: JSON.stringify(req) }
      );
      return {
        ok: Boolean(res.ok ?? true),
        dryRun: Boolean(res.dryRun ?? req.dryRun),
        summary: res.summary ?? '旧版 v1.4.3 数据导入已完成'
      };
    }
  };

  const apiClient: HostApiClient = {
    isOnline: () => Boolean(cachedServerUrl),
    getServerUrl: () => cachedServerUrl,
    async getAuthState(): Promise<HostAuthState> {
      await ensureInitialized();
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
        apiRequest<{ items?: AnnouncementRecord[] }>('/api/v1/system/announcements').catch(() => ({
          items: []
        }))
      ]);
      authenticated = Boolean(meRes.user);
      if (!authenticated) remoteOptimizationIds.clear();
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
        invitePreview?: { valid?: boolean; message?: string; role?: string } | null;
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
        body: JSON.stringify({ ...req, deviceLabel: req.deviceLabel || 'desktop' })
      });
      if (res.token) {
        await bridge.vaultSet(VAULT_AUTH_TOKEN_KEY, res.token);
        await bridge.vaultDelete(VAULT_ACCESS_PASS_KEY);
      }
      return apiClient.getAuthState();
    },
    async register(req) {
      const res = await apiRequest<{ token?: string; pendingApproval?: boolean; message?: string }>(
        '/api/v1/auth/register',
        {
          method: 'POST',
          body: JSON.stringify({ ...req, deviceLabel: req.deviceLabel || 'desktop' })
        }
      );
      if (res.token) {
        await bridge.vaultSet(VAULT_AUTH_TOKEN_KEY, res.token);
        await bridge.vaultDelete(VAULT_ACCESS_PASS_KEY);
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
        await bridge.vaultSet(VAULT_ACCESS_PASS_KEY, res.passToken);
        await bridge.vaultDelete(VAULT_AUTH_TOKEN_KEY);
      }
      return apiClient.getAuthState();
    },
    async logout() {
      await ensureInitialized();
      const hasUserToken = Boolean(await getAuthToken());
      const hasAccessPass = Boolean(await getAccessPassToken());
      if (cachedServerUrl) {
        if (hasUserToken) {
          await apiRequest('/api/v1/auth/logout', { method: 'POST' }).catch(() => {});
        } else if (hasAccessPass) {
          await apiRequest('/api/v1/auth/access-code/logout', { method: 'POST' }).catch(() => {});
        }
      }
      await bridge.vaultDelete(VAULT_AUTH_TOKEN_KEY);
      await bridge.vaultDelete(VAULT_ACCESS_PASS_KEY);
      authenticated = false;
      remoteOptimizationIds.clear();
      clearAutoSyncTimer();
      return apiClient.getAuthState();
    },
    async updateProfile(req) {
      const res = await apiRequest<{ user: UserRecord }>('/api/v1/auth/profile', {
        method: 'PUT',
        body: JSON.stringify(req)
      });
      return res.user;
    },
    async listSessions() {
      await ensureInitialized();
      if (!cachedServerUrl) return [];
      const res = await apiRequest<{ items: SessionRecord[] }>('/api/v1/auth/sessions');
      return res.items;
    },
    async revokeSession(id) {
      await apiRequest(`/api/v1/auth/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },
    async streamInterpret(req, onEvent, signal) {
      await ensureInitialized();
      const fallbackAllowed = req.allowLocalFallback !== false;
      const credentialsReady = await hasServerCredentials();
      if (cachedServerUrl && credentialsReady) {
        let emittedDelta = false;
        try {
          await runServerSseCall(
            '/api/v1/ai/interpret',
            req,
            (ev) => {
              if (ev.type === 'delta') emittedDelta = true;
              onEvent(ev);
            },
            signal,
            { followUpQuestion: req.followUpQuestion, chartId: req.chartId }
          );
          return;
        } catch (err) {
          if ((err as Error)?.name === 'AbortError') throw err;
          if (!fallbackAllowed || emittedDelta || !isServerFallbackError(err)) {
            throw sanitizeHostError(err);
          }
        }
      } else if (cachedServerUrl && !fallbackAllowed) {
        throw new Error('尚未登录自建服务器或缺少有效访问凭据，无法使用服务端 AI 解卦；请先登录或使用有效访问码');
      }
      const detail = req.chartId ? await storage.getReadingDetail(req.chartId) : null;
      const chart = (detail?.chart ?? req.chart) as unknown as ChartResult | undefined;
      if (!chart) {
        onEvent({ type: 'error', error: '本地未找到指定卦盘数据' });
        return;
      }
      await runDirectOfflineStream(chart, onEvent, req.followUpQuestion, signal, {
        serverFallback: Boolean(cachedServerUrl)
      });
    },
    async streamFollowUp(req, onEvent, signal) {
      await ensureInitialized();
      const fallbackAllowed = req.allowLocalFallback !== false;
      const credentialsReady = await hasServerCredentials();
      if (cachedServerUrl && credentialsReady) {
        let emittedDelta = false;
        try {
          await runServerSseCall(
            '/api/v1/ai/followup',
            req,
            (ev) => {
              if (ev.type === 'delta') emittedDelta = true;
              onEvent(ev);
            },
            signal,
            { followUpQuestion: req.question, chartId: req.chartId }
          );
          return;
        } catch (err) {
          if ((err as Error)?.name === 'AbortError') throw err;
          if (!fallbackAllowed || emittedDelta || !isServerFallbackError(err)) {
            throw sanitizeHostError(err);
          }
        }
      } else if (cachedServerUrl && !fallbackAllowed) {
        throw new Error('尚未登录自建服务器或缺少有效访问凭据，无法使用服务端 AI 追问；请先登录或使用有效访问码');
      }
      const detail = await storage.getReadingDetail(req.chartId);
      if (!detail) {
        onEvent({ type: 'error', error: '未找到锁定原盘，无法追问' });
        return;
      }
      await runDirectOfflineStream(
        detail.chart as unknown as ChartResult,
        onEvent,
        req.question,
        signal,
        { serverFallback: Boolean(cachedServerUrl) }
      );
    },
    async testAiConnection(config) {
      await ensureInitialized();
      if (cachedServerUrl && (await hasServerCredentials())) {
        try {
          return await apiRequest('/api/v1/ai/test', { method: 'POST', body: JSON.stringify(config) });
        } catch (err) {
          if (!isServerFallbackError(err)) throw sanitizeHostError(err);
        }
      }
      if (config.id) {
        const all = await repo.listAiConfigs({ includeDeleted: false });
        const idMap = await loadAiIdMap();
        const found = all.find((c) => idMap[c.name] === config.id);
        if (found) {
          const { runtimeInput, transport } = await buildDirectAiTransportForConfig(found);
          return testAiConnection(runtimeInput, { transport });
        }
      }
      return testAiConnection(
        {
          provider: config.provider ?? 'local-rule',
          baseUrl: config.baseUrl ?? '',
          apiKey: config.apiKey ?? '',
          model: config.model ?? ''
        },
        { transport: createTauriAiTransport(bridge) }
      );
    },
    async fetchAiModels(config) {
      await ensureInitialized();
      if (cachedServerUrl && (await hasServerCredentials())) {
        try {
          return await apiRequest('/api/v1/ai/models', { method: 'POST', body: JSON.stringify(config) });
        } catch (err) {
          if (!isServerFallbackError(err)) throw sanitizeHostError(err);
        }
      }
      if (config.id) {
        const all = await repo.listAiConfigs({ includeDeleted: false });
        const idMap = await loadAiIdMap();
        const found = all.find((c) => idMap[c.name] === config.id);
        if (found) {
          const { runtimeInput, transport } = await buildDirectAiTransportForConfig(found);
          return fetchProviderModels(runtimeInput, { transport });
        }
      }
      return fetchProviderModels(
        {
          provider: config.provider ?? 'local-rule',
          baseUrl: config.baseUrl ?? '',
          apiKey: config.apiKey ?? ''
        },
        { transport: createTauriAiTransport(bridge) }
      );
    },
    admin: adminApi
  };

  const syncBridge: AppHostAdapter['syncBridge'] = {
    async getStatus(): Promise<HostSyncStatus> {
      await ensureInitialized();
      const state = await repo.getSyncState();
      const cloudTarget =
        state.targetConfig && state.targetConfig.provider !== 'server' ? state.targetConfig : null;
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
      await ensureInitialized();
      autoSyncEnabled = enabled;
      if (!enabled) {
        clearAutoSyncTimer();
      }
      await setMetaValue('auto_sync_enabled', enabled ? '1' : '0');
      return syncBridge.getStatus();
    },

    async setServerUrl(url: string | null): Promise<HostSyncStatus> {
      await ensureInitialized();
      const normalized = url?.trim() ? assertSafeSyncUrl(url) : null;
      const changed = normalized !== cachedServerUrl;
      cachedServerUrl = normalized;
      await setMetaValue('server_url', normalized);
      if (changed) {
        authenticated = false;
        remoteOptimizationIds.clear();
        clearAutoSyncTimer();
        runtimeSyncState = null;
        runtimeSyncError = null;
        await bridge.vaultDelete(VAULT_AUTH_TOKEN_KEY);
        await bridge.vaultDelete(VAULT_ACCESS_PASS_KEY);
      }
      const currentState = await repo.getSyncState();
      if (normalized) {
        await repo.updateSyncState({
          ...(changed ? { cursor: 0 } : {}),
          targetConfig: { provider: 'server', serverUrl: normalized, includeAiKeys: true }
        });
      } else if (changed || currentState.targetConfig?.provider === 'server') {
        await repo.updateSyncState({
          ...(changed ? { cursor: 0 } : {}),
          targetConfig: currentState.targetConfig?.provider === 'server' ? null : currentState.targetConfig
        });
      }
      return syncBridge.getStatus();
    },

    async preflightServerSync(): Promise<SyncPreflightResponse> {
      await ensureInitialized();
      if (!cachedServerUrl) throw new Error('尚未配置自建服务器地址');
      await hydrateAiKeysForSync(true);
      try {
        const engine = new ServerSyncEngine({
          repository: repo,
          serverUrl: cachedServerUrl,
          getAuthToken,
          fetch: tauriFetch,
          includeAiKeys: true
        });
        return await engine.preflight();
      } finally {
        await scrubSqliteAiKeys();
      }
    },

    async runServerSync(decisions: SyncConflictResolutionItem[] = []): Promise<SyncPushPullResponse> {
      await ensureInitialized();
      if (!cachedServerUrl) throw new Error('尚未配置自建服务器地址');
      clearAutoSyncTimer();
      autoSyncInFlight = true;
      runtimeSyncState = 'syncing';
      runtimeSyncError = null;
      await hydrateAiKeysForSync(true);
      try {
        const engine = new ServerSyncEngine({
          repository: repo,
          serverUrl: cachedServerUrl,
          getAuthToken,
          fetch: tauriFetch,
          includeAiKeys: true
        });
        const result = await engine.sync({ conflictDecisions: decisions, includeAiKeys: true });
        await absorbPulledAiKeysIntoVault();
        runtimeSyncState = result.report.conflictCount > 0 ? 'conflict' : 'synced';
        return {
          ok: true,
          protocolVersion: result.protocolVersion,
          nextCursor: result.cursor,
          serverTime: result.serverTime,
          report: result.report,
          changes: {
            readings: [],
            verifications: [],
            interpretations: [],
            strategies: [],
            aiConfigs: []
          },
          tombstones: [],
          strategyDeployment: result.strategyDeployment
        };
      } catch (err) {
        const safeError = sanitizeHostError(err);
        runtimeSyncState = 'error';
        runtimeSyncError = safeError.message;
        throw safeError;
      } finally {
        autoSyncInFlight = false;
        await scrubSqliteAiKeys();
      }
    },

    async saveCloudTarget(
      target: CloudSyncTargetConfig | null,
      passphrase?: string
    ): Promise<HostSyncStatus> {
      await ensureInitialized();
      const currentState = await repo.getSyncState();
      if (!target) {
        await repo.updateSyncState({
          ...(currentState.targetConfig ? { cloudWatermarks: {} } : {}),
          targetConfig: null
        });
        await bridge.vaultDelete(VAULT_CLOUD_SECRET_KEY);
        await bridge.vaultDelete(VAULT_CLOUD_PASSPHRASE_KEY);
        return syncBridge.getStatus();
      }
      if (!isSafeEndpointUrl(target.endpointUrl, true)) {
        throw new Error('个人云同步端点在公网环境须使用 HTTPS 且不能含内嵌凭据');
      }

      const secret = target.provider === 'webdav' ? target.password : target.secretAccessKey;
      if (secret) await bridge.vaultSet(VAULT_CLOUD_SECRET_KEY, secret);
      if (passphrase) await bridge.vaultSet(VAULT_CLOUD_PASSPHRASE_KEY, passphrase);

      const sanitizedTarget: CloudSyncTargetConfig =
        target.provider === 'webdav'
          ? { ...target, password: undefined }
          : { ...target, secretAccessKey: undefined };
      const previousCloud = currentState.targetConfig;
      const targetChanged =
        !previousCloud ||
        previousCloud.provider === 'server' ||
        cloudTargetIdentity(previousCloud) !== cloudTargetIdentity(sanitizedTarget);

      await repo.updateSyncState({
        ...(targetChanged ? { cloudWatermarks: {} } : {}),
        targetConfig: sanitizedTarget
      });
      return syncBridge.getStatus();
    },

    async runCloudSync(
      passphrase?: string
    ): Promise<{ ok: boolean; summary: string; syncedAt: string }> {
      await ensureInitialized();
      const state = await repo.getSyncState();
      const target = state.targetConfig;
      if (!target || target.provider === 'server') {
        throw new Error('请先配置 WebDAV 或 S3 个人云同步目标');
      }
      const resolvedPass = passphrase?.trim() || (await bridge.vaultGet(VAULT_CLOUD_PASSPHRASE_KEY)) || '';
      if (!resolvedPass) {
        throw new Error('请提供个人云端到端加密口令');
      }
      const storedSecret = await bridge.vaultGet(VAULT_CLOUD_SECRET_KEY);
      const store =
        target.provider === 'webdav'
          ? new WebDavSyncTransport({
              config: { ...target, password: target.password ?? storedSecret ?? '' },
              fetch: tauriFetch
            })
          : new S3SyncTransport({
              config: { ...target, secretAccessKey: target.secretAccessKey ?? storedSecret ?? '' },
              fetch: tauriFetch
            });

      await hydrateAiKeysForSync(true);
      try {
        const engine = new CloudSyncEngine({
          repository: repo,
          store,
          passphrase: resolvedPass,
          deviceLabel: 'Yijing Desktop (Tauri 2)',
          includeAiKeys: true
        });
        const res = await engine.sync();
        await absorbPulledAiKeysIntoVault();
        return {
          ok: true,
          summary: `${target.provider.toUpperCase()} E2EE 同步完成（上传 ${res.mergeReport.pushed} 项，拉取 ${res.mergeReport.pulled} 项）`,
          syncedAt: res.manifest.updatedAt
        };
      } finally {
        await scrubSqliteAiKeys();
      }
    },

    async exportArchive(opts = {}) {
      await ensureInitialized();
      const includeAiKeys = Boolean(opts.includeAiKeys);
      await hydrateAiKeysForSync(includeAiKeys);
      try {
        return await exportYijingArchive(repo, {
          scope: opts.scope ?? 'full',
          includeAiKeys,
          passphrase: opts.passphrase,
          appVersion
        });
      } finally {
        await scrubSqliteAiKeys();
      }
    },

    async importArchive(raw: unknown, passphrase?: string): Promise<ArchiveImportSummary> {
      await ensureInitialized();
      const { archive } = await importYijingArchive(repo, raw, {
        passphrase,
        persistApiKeys: true,
        markDirty: true
      });
      await absorbPulledAiKeysIntoVault();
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
    platform: 'desktop',
    appVersion,
    storage,
    apiClient,
    syncBridge,
    windowControls: {
      minimize: () => bridge.windowMinimize(),
      toggleMaximize: async () => {
        await bridge.windowToggleMaximize();
      },
      close: () => bridge.windowClose(),
      isMaximized: async () => (await bridge.windowState()).maximized
    }
  };
}
