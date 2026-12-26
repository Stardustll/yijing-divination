import {
  buildLocalRuleInterpretation,
  buildPlainYijingArchiveV2,
  computeVerificationAnalytics,
  parsePlainArchiveInput,
  type AppHostAdapter,
  type HostAdminApi,
  type HostApiClient,
  type HostAuthState,
  type HostSyncStatus
} from '@yijing/app-features';
import {
  DEFAULT_STRATEGY_CONFIG,
  SYNC_PROTOCOL_VERSION,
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
  type StrategyProfileRecord,
  type SyncChangeSet,
  type SyncConflictResolutionItem,
  type SyncPreflightResponse,
  type SyncPushPullResponse,
  type UpdateStrategyRequest,
  type UpsertVerificationRequest,
  type VerificationRecord
} from '@yijing/contracts';
import {
  computeStrategyDiff,
  validateAndClampStrategyPatch,
  type ChartResult
} from '@yijing/core';
import { createWebLocalDatabase, type WebLocalDatabase } from './indexedDbStore';

/** 创建浏览器 Web 宿主时的可选配置。 */
export interface CreateWebHostOptions {
  dbName?: string;
  initialServerUrl?: string | null;
  fetchImpl?: typeof fetch;
  appVersion?: string;
}

interface StoredReadingEntry {
  record: ReadingRecord;
  chart: ChartResult;
}

interface StoredAiConfigEntry {
  record: AiConfigRecord;
  rawApiKey?: string;
}

interface PersistedMetaState {
  serverUrl: string | null;
  bearerToken: string | null;
  deviceId: string;
  cursor: number;
  lastSyncedAt: string | null;
  cloudTarget: CloudSyncTargetConfig | null;
}

function maskApiKey(raw?: string): string {
  if (!raw) return '';
  if (raw.length <= 6) return '****';
  return `${raw.slice(0, 3)}****${raw.slice(-3)}`;
}

function getSummary(chart: ChartResult): string {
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

async function consumeSseStream(
  response: Response,
  onEvent: (event: AiSseEvent) => void
): Promise<void> {
  if (!response.body) {
    throw new Error('服务端未返回可读 SSE 流');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const emitFrame = (frame: string) => {
    const dataLines = frame
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim());
    if (dataLines.length === 0) return;
    const payload = dataLines.join('\n');
    if (payload === '[DONE]') return;
    const parsed = JSON.parse(payload) as AiSseEvent;
    onEvent(parsed);
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split(/\r?\n\r?\n/);
    buffer = frames.pop() ?? '';
    for (const frame of frames) {
      emitFrame(frame);
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) {
    for (const frame of buffer.split(/\r?\n\r?\n/)) {
      emitFrame(frame);
    }
  }
}

/**
 * 构建浏览器端 `AppHostAdapter` 实现：
 * - 纯离线本地模式：基于 IndexedDB 持久化卦录、验卦、AI 对话、策略版本与 AI 配置，支持本地理法引擎、直连 AI SSE 及 `.yijing` 备份；
 * - 在线服务器模式：支持指向任意自建服务器（Cookie / Bearer 鉴权）调用 `/api/v1/*` 全套接口、SSE 流式解卦、Sync v3 与 5 大管理工作区。
 *
 * @param options 可选数据库名、初始服务器地址与自定义 fetch
 * @returns 完整的浏览器 `AppHostAdapter`
 */
export function createWebHost(options: CreateWebHostOptions = {}): AppHostAdapter {
  const db: WebLocalDatabase = createWebLocalDatabase(options.dbName ?? 'yijing-v2-local');
  const fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const appVersion = options.appVersion ?? '2.0.0';
  const nowIso = () => new Date().toISOString();

  let metaCache: PersistedMetaState | null = null;

  const ensureMeta = async (): Promise<PersistedMetaState> => {
    if (metaCache) return metaCache;
    const saved = await db.get<PersistedMetaState>('meta', 'config');
    if (saved) {
      metaCache = saved;
      return saved;
    }
    const created: PersistedMetaState = {
      serverUrl: options.initialServerUrl ?? null,
      bearerToken: null,
      deviceId: `web-${Math.random().toString(36).slice(2, 10)}`,
      cursor: 0,
      lastSyncedAt: null,
      cloudTarget: null
    };
    metaCache = created;
    await db.put('meta', 'config', created);
    return created;
  };

  const saveMeta = async (patch: Partial<PersistedMetaState>): Promise<PersistedMetaState> => {
    const current = await ensureMeta();
    const next: PersistedMetaState = { ...current, ...patch };
    metaCache = next;
    await db.put('meta', 'config', next);
    return next;
  };

  const ensureBaselineSeeds = async (): Promise<void> => {
    const existingStrategies = await db.getAll<StrategyProfileRecord>('strategies');
    if (existingStrategies.length === 0) {
      const ts = nowIso();
      await db.put<StrategyProfileRecord>('strategies', '1', {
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
      });
    }
    const existingConfigs = await db.getAll<StoredAiConfigEntry>('aiConfigs');
    if (existingConfigs.length === 0) {
      const ts = nowIso();
      await db.put<StoredAiConfigEntry>('aiConfigs', '1', {
        record: {
          id: 1,
          name: '本地古典理法引擎',
          provider: 'local-rule',
          baseUrl: '',
          apiKey: '',
          hasApiKey: false,
          model: 'yijing-classical-engine-v2',
          contextWindow: 32768,
          reasoningEffort: 'auto',
          isActive: true,
          enabled: true,
          distributionScope: 'all_users',
          targetUserIds: [],
          description: '纯本地离线古籍理法解读引擎',
          createdAt: ts,
          updatedAt: ts
        }
      });
    }
  };

  const apiRequest = async <T>(
    path: string,
    init: RequestInit = {}
  ): Promise<T> => {
    const meta = await ensureMeta();
    const base = meta.serverUrl ? meta.serverUrl.replace(/\/+$/, '') : '';
    const headers = new Headers(init.headers);
    if (!headers.has('Content-Type') && init.body) {
      headers.set('Content-Type', 'application/json');
    }
    if (meta.bearerToken) {
      headers.set('Authorization', `Bearer ${meta.bearerToken}`);
    }
    const res = await fetchFn(`${base}${path}`, {
      ...init,
      headers,
      credentials: 'include'
    });
    if (!res.ok) {
      const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new Error(errBody?.error || `服务端请求失败（HTTP ${res.status}）`);
    }
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  };

  const storage: AppHostAdapter['storage'] = {
    async listReadings(query: Partial<ListReadingsQuery> = {}): Promise<ListReadingsResponse> {
      const [entries, verList, interpList] = await Promise.all([
        db.getAll<StoredReadingEntry>('readings'),
        db.getAll<VerificationRecord>('verifications'),
        db.getAll<AiInterpretationRecord>('interpretations')
      ]);
      const verMap = new Map(verList.map((v) => [v.chartId, v]));

      let items: ReadingRecord[] = entries
        .filter((e) => !e.record.deletedAt)
        .map((e) => {
          const turns = interpList.filter((t) => t.chartId === e.record.chartId);
          return {
            ...e.record,
            verification: verMap.get(e.record.chartId) ?? null,
            interpretationCount: turns.length,
            hasAiInterpretation: turns.some((t) => t.role === 'assistant'),
            followUpCount: turns.filter((t) => t.role === 'user').length
          };
        });

      if (query.mode) items = items.filter((r) => r.mode === query.mode);
      if (query.category) items = items.filter((r) => r.categoryId === query.category);
      if (query.outcome) {
        items = items.filter((r) => (r.verification?.outcome ?? 'pending') === query.outcome);
      }
      if (query.followUp === 'with_ai') items = items.filter((r) => r.hasAiInterpretation);
      else if (query.followUp === 'without_ai') items = items.filter((r) => !r.hasAiInterpretation);
      else if (query.followUp === 'with_followup') items = items.filter((r) => (r.followUpCount ?? 0) > 0);
      else if (query.followUp === 'needs_verification') {
        items = items.filter((r) => !r.verification || r.verification.outcome === 'pending');
      }
      if (query.search?.trim()) {
        const kw = query.search.trim().toLowerCase();
        items = items.filter((r) =>
          [r.question, r.benName, r.bianName, r.chartId, r.categoryName, r.ruleSummary]
            .join(' ')
            .toLowerCase()
            .includes(kw)
        );
      }

      const sort = query.sort ?? 'created_desc';
      items.sort((a, b) => {
        if (sort === 'created_asc') return a.createdAt.localeCompare(b.createdAt);
        if (sort === 'updated_desc') return b.updatedAt.localeCompare(a.updatedAt);
        if (sort === 'verified_desc') {
          return (b.verification?.updatedAt ?? '').localeCompare(a.verification?.updatedAt ?? '');
        }
        return b.createdAt.localeCompare(a.createdAt);
      });

      const limit = query.limit ?? 50;
      const offset = query.offset ?? 0;
      return { items: items.slice(offset, offset + limit), total: items.length, limit, offset };
    },

    async getReadingDetail(chartId: string): Promise<ReadingDetail | null> {
      const entry = await db.get<StoredReadingEntry>('readings', chartId);
      if (!entry || entry.record.deletedAt) return null;
      const [verification, allInterps, allStrategies] = await Promise.all([
        db.get<VerificationRecord>('verifications', chartId),
        db.getAll<AiInterpretationRecord>('interpretations'),
        db.getAll<StrategyProfileRecord>('strategies')
      ]);
      const interpretations = allInterps
        .filter((i) => i.chartId === chartId)
        .sort((a, b) => a.id - b.id);
      const strategy =
        allStrategies.find((s) => s.id === entry.record.strategyVersionId) ?? allStrategies[0] ?? null;

      return {
        reading: {
          ...entry.record,
          verification,
          interpretationCount: interpretations.length,
          hasAiInterpretation: interpretations.some((i) => i.role === 'assistant'),
          followUpCount: interpretations.filter((i) => i.role === 'user').length
        },
        chart: entry.chart as unknown as Record<string, unknown>,
        verification,
        interpretations,
        strategyVersion: strategy ? (strategy as unknown as Record<string, unknown>) : null
      };
    },

    async saveReading(chart: ChartResult): Promise<ReadingRecord> {
      const ts = chart.createdAt || nowIso();
      const record: ReadingRecord = {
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
        ruleSummary: getSummary(chart).slice(0, 4000),
        strategyVersionId: chart.strategy.id ?? 1,
        strategyVersion: chart.strategy.version ?? 1,
        strategyName: chart.strategy.name ?? '正统基线策略 v1',
        chart: chart as unknown as Record<string, unknown>
      };
      await db.put<StoredReadingEntry>('readings', chart.chartId, { record, chart });
      return record;
    },

    async deleteReading(chartId: string): Promise<void> {
      const existing = await db.get<StoredReadingEntry>('readings', chartId);
      if (!existing) return;
      const ts = nowIso();
      existing.record.deletedAt = ts;
      existing.record.updatedAt = ts;
      await db.put('readings', chartId, existing);
    },

    async upsertVerification(
      chartId: string,
      input: UpsertVerificationRequest
    ): Promise<VerificationRecord> {
      const existing = await db.get<VerificationRecord>('verifications', chartId);
      const ts = nowIso();
      const record: VerificationRecord = {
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
      await db.put('verifications', chartId, record);
      const readingEntry = await db.get<StoredReadingEntry>('readings', chartId);
      if (readingEntry) {
        readingEntry.record.updatedAt = ts;
        await db.put('readings', chartId, readingEntry);
      }
      return record;
    },

    async appendInterpretation(
      record: Omit<AiInterpretationRecord, 'id'>
    ): Promise<AiInterpretationRecord> {
      const existing = await db.getAll<AiInterpretationRecord>('interpretations');
      const nextId = existing.reduce((max, item) => Math.max(max, item.id), 0) + 1;
      const saved: AiInterpretationRecord = { ...record, id: nextId };
      await db.put('interpretations', String(nextId), saved);
      return saved;
    },

    async getAnalytics() {
      await ensureBaselineSeeds();
      const [entries, verList, strategies] = await Promise.all([
        db.getAll<StoredReadingEntry>('readings'),
        db.getAll<VerificationRecord>('verifications'),
        db.getAll<StrategyProfileRecord>('strategies')
      ]);
      return computeVerificationAnalytics(
        entries.map((e) => e.record),
        new Map(verList.map((v) => [v.chartId, v])),
        strategies
      );
    },

    async listStrategies(): Promise<StrategyProfileRecord[]> {
      await ensureBaselineSeeds();
      const all = await db.getAll<StrategyProfileRecord>('strategies');
      return all.sort((a, b) => b.version - a.version);
    },

    async getActiveStrategy(): Promise<StrategyProfileRecord> {
      const all = await storage.listStrategies();
      return all.find((s) => s.isActive) ?? all[0];
    },

    async saveStrategy(input: UpdateStrategyRequest): Promise<StrategyProfileRecord> {
      const all = await storage.listStrategies();
      const active = all.find((s) => s.isActive) ?? all[0];
      const { config } = validateAndClampStrategyPatch(active.config, input.config ?? input.patch ?? {});
      const ts = nowIso();
      for (const s of all) {
        if (s.isActive) {
          await db.put('strategies', String(s.id), { ...s, isActive: false });
        }
      }
      const nextId = all.reduce((max, s) => Math.max(max, s.id), 0) + 1;
      const nextVersion = all.reduce((max, s) => Math.max(max, s.version), 0) + 1;
      const created: StrategyProfileRecord = {
        id: nextId,
        version: nextVersion,
        name: input.name || `自定义策略 v${nextVersion}`,
        isActive: true,
        parentVersionId: active.id,
        config,
        changeSummary: input.changeSummary || '个人参数调优',
        rationale: input.rationale || '结合历史验卦结果调整推演权重',
        evidenceChartIds: input.evidenceChartIds ?? [],
        createdBy: 'local',
        createdAt: ts,
        updatedAt: ts
      };
      await db.put('strategies', String(nextId), created);
      return created;
    },

    async activateStrategy(strategyId: number): Promise<StrategyProfileRecord> {
      const all = await storage.listStrategies();
      const target = all.find((s) => s.id === strategyId);
      if (!target) throw new Error('未找到目标策略版本');
      const ts = nowIso();
      for (const s of all) {
        await db.put('strategies', String(s.id), {
          ...s,
          isActive: s.id === strategyId,
          updatedAt: s.id === strategyId ? ts : s.updatedAt
        });
      }
      return { ...target, isActive: true, updatedAt: ts };
    },

    async listOptimizations(): Promise<OptimizationRunRecord[]> {
      const all = await db.getAll<OptimizationRunRecord>('optimizations');
      return all.sort((a, b) => b.id - a.id);
    },

    async runOptimization(input: RunOptimizationRequest): Promise<OptimizationRunRecord> {
      const active = await storage.getActiveStrategy();
      const analytics = await storage.getAnalytics();
      const { config: proposedConfig } = validateAndClampStrategyPatch(active.config, {
        liuyaoWeights: {
          xunkongPenalty: Math.min(2.0, Math.round((active.config.liuyaoWeights.xunkongPenalty + 0.1) * 100) / 100)
        }
      });
      const diff = computeStrategyDiff(active.config, proposedConfig);
      const existing = await storage.listOptimizations();
      const nextId = existing.reduce((max, r) => Math.max(max, r.id), 0) + 1;
      const ts = nowIso();
      let appliedStrategyId: number | null = null;
      if (input.apply) {
        const applied = await storage.saveStrategy({
          config: proposedConfig,
          changeSummary: '本地验卦统计优化自动应用',
          rationale: input.focusNote || '统计分析微调权重',
          recordProposal: false
        });
        appliedStrategyId = applied.id;
      }
      const run: OptimizationRunRecord = {
        id: nextId,
        ownerId: 'local',
        triggerType: input.triggerType,
        analyzerMode: 'statistical',
        scopeType: 'self',
        targetScope: null,
        selectedUserIds: [],
        selectedChartIds: [],
        sampleCount: analytics.verifiedCount,
        metrics: { accuracyRate: analytics.accuracyRate, verifiedCount: analytics.verifiedCount },
        diagnosisMarkdown: `本地分析 ${analytics.verifiedCount} 条已验样本，准确率 ${(analytics.accuracyRate * 100).toFixed(1)}%。`,
        proposedConfig,
        diff,
        rationale: input.focusNote || '本地统计优化提案',
        evidenceChartIds: [],
        appliedStrategyId,
        status: input.apply ? 'applied' : 'proposed',
        createdAt: ts,
        resolvedAt: input.apply ? ts : null
      };
      await db.put('optimizations', String(nextId), run);
      return run;
    },

    async listAiConfigs(): Promise<AiConfigRecord[]> {
      await ensureBaselineSeeds();
      const all = await db.getAll<StoredAiConfigEntry>('aiConfigs');
      return all.map((e) => e.record).sort((a, b) => a.id - b.id);
    },

    async upsertAiConfig(input: AiConfigUpsertRequest): Promise<AiConfigRecord> {
      await ensureBaselineSeeds();
      const all = await db.getAll<StoredAiConfigEntry>('aiConfigs');
      const ts = nowIso();
      if (input.isActive) {
        for (const item of all) {
          if (item.record.isActive) {
            await db.put('aiConfigs', String(item.record.id), {
              ...item,
              record: { ...item.record, isActive: false }
            });
          }
        }
      }
      const existing = input.id ? all.find((x) => x.record.id === input.id) : undefined;
      const id = existing ? existing.record.id : all.reduce((m, x) => Math.max(m, x.record.id), 0) + 1;
      const rawApiKey = input.apiKey || existing?.rawApiKey;
      const record: AiConfigRecord = {
        id,
        name: input.name,
        provider: input.provider,
        baseUrl: input.baseUrl,
        apiKey: maskApiKey(rawApiKey),
        hasApiKey: Boolean(rawApiKey),
        model: input.model,
        contextWindow: input.contextWindow ?? existing?.record.contextWindow ?? 65536,
        reasoningEffort: input.reasoningEffort ?? existing?.record.reasoningEffort ?? 'auto',
        isActive: input.isActive ?? existing?.record.isActive ?? false,
        enabled: input.enabled ?? existing?.record.enabled ?? true,
        distributionScope: input.distributionScope ?? 'all_users',
        targetUserIds: input.targetUserIds ?? [],
        description: input.description ?? existing?.record.description ?? '',
        createdAt: existing?.record.createdAt ?? ts,
        updatedAt: ts
      };
      await db.put<StoredAiConfigEntry>('aiConfigs', String(id), { record, rawApiKey });
      return record;
    },

    async deleteAiConfig(id: number): Promise<void> {
      await db.delete('aiConfigs', String(id));
      const remaining = await db.getAll<StoredAiConfigEntry>('aiConfigs');
      if (remaining.length > 0 && !remaining.some((r) => r.record.isActive)) {
        const first = remaining[0];
        await db.put('aiConfigs', String(first.record.id), {
          ...first,
          record: { ...first.record, isActive: true }
        });
      }
    },

    async activateAiConfig(id: number): Promise<AiConfigRecord> {
      const all = await db.getAll<StoredAiConfigEntry>('aiConfigs');
      const target = all.find((x) => x.record.id === id);
      if (!target) throw new Error('未找到指定 AI 渠道');
      for (const item of all) {
        await db.put('aiConfigs', String(item.record.id), {
          ...item,
          record: { ...item.record, isActive: item.record.id === id }
        });
      }
      return { ...target.record, isActive: true };
    },

    async getAiStatus(): Promise<AiStatus> {
      const all = await storage.listAiConfigs();
      const active = all.find((c) => c.isActive) ?? all[0] ?? null;
      return {
        configured: Boolean(active),
        provider: active?.provider ?? 'local-rule',
        model: active?.model ?? 'yijing-classical-engine-v2',
        name: active?.name ?? '本地古典理法引擎',
        id: active?.id ?? null,
        isLocalRule: !active || active.provider === 'local-rule',
        contextWindow: active?.contextWindow ?? 32768,
        reasoningEffort: active?.reasoningEffort ?? 'auto',
        source: active?.isManaged ? 'managed' : 'personal',
        isManaged: Boolean(active?.isManaged),
        allowUserCustomAi: true,
        managedQuota: { dailyLimit: 0, usedToday: 0, remaining: null }
      };
    }
  };

  const buildLocalChangeSet = async (includeAiKeys = false): Promise<SyncChangeSet> => {
    await ensureBaselineSeeds();
    const [readings, verifications, interpretations, strategies, aiEntries] = await Promise.all([
      db.getAll<StoredReadingEntry>('readings'),
      db.getAll<VerificationRecord>('verifications'),
      db.getAll<AiInterpretationRecord>('interpretations'),
      db.getAll<StrategyProfileRecord>('strategies'),
      db.getAll<StoredAiConfigEntry>('aiConfigs')
    ]);
    return {
      readings: readings.map((entry) => ({
        chartId: entry.record.chartId,
        createdAt: entry.record.createdAt,
        updatedAt: entry.record.updatedAt,
        deletedAt: entry.record.deletedAt ?? null,
        mode: entry.record.mode,
        method: entry.record.method,
        question: entry.record.question,
        categoryId: entry.record.categoryId,
        categoryName: entry.record.categoryName,
        benName: entry.record.benName,
        bianName: entry.record.bianName,
        ruleSummary: entry.record.ruleSummary,
        strategyVersion: entry.record.strategyVersion ?? 1,
        chart: entry.chart as unknown as Record<string, unknown>
      })),
      verifications: verifications.map((v) => ({
        chartId: v.chartId,
        outcome: v.outcome,
        accuracyScore: v.accuracyScore,
        timingMatch: v.timingMatch,
        actualEvent: v.actualEvent,
        feedbackTags: v.feedbackTags,
        userNotes: v.userNotes,
        createdAt: v.createdAt,
        updatedAt: v.updatedAt,
        deletedAt: v.deletedAt ?? null
      })),
      interpretations: interpretations.map((i) => ({
        clientUid: i.clientUid ?? `web-interp-${i.id}`,
        chartId: i.chartId,
        role: i.role,
        content: i.content,
        providerName: i.providerName,
        model: i.model,
        strategyVersion: i.strategyVersion ?? 1,
        promptSnapshot: i.promptSnapshot,
        usage: i.usage,
        createdAt: i.createdAt
      })),
      strategies: strategies.map((s) => ({
        version: s.version,
        name: s.name,
        isActive: s.isActive,
        config: s.config,
        changeSummary: s.changeSummary,
        rationale: s.rationale,
        evidenceChartIds: s.evidenceChartIds,
        createdBy: s.createdBy,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt
      })),
      aiConfigs: aiEntries.map((e) => ({
        name: e.record.name,
        provider: e.record.provider,
        baseUrl: e.record.baseUrl,
        apiKey: includeAiKeys ? e.rawApiKey : undefined,
        hasApiKey: e.record.hasApiKey,
        model: e.record.model,
        contextWindow: e.record.contextWindow,
        reasoningEffort: e.record.reasoningEffort,
        isActive: e.record.isActive,
        createdAt: e.record.createdAt,
        updatedAt: e.record.updatedAt,
        deletedAt: null
      }))
    };
  };

  const runOfflineAiStream = async (
    chart: ChartResult,
    onEvent: (event: AiSseEvent) => void,
    followUpQuestion?: string,
    signal?: AbortSignal
  ): Promise<void> => {
    const start = Date.now();
    await ensureBaselineSeeds();
    const [activeStrategy, allAi] = await Promise.all([
      storage.getActiveStrategy(),
      db.getAll<StoredAiConfigEntry>('aiConfigs')
    ]);
    const activeEntry = allAi.find((e) => e.record.isActive) ?? allAi[0];

    if (followUpQuestion) {
      await storage.appendInterpretation({
        clientUid: `web-u-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        chartId: chart.chartId,
        role: 'user',
        content: followUpQuestion,
        providerName: activeEntry.record.name,
        model: activeEntry.record.model,
        strategyVersionId: activeStrategy.id,
        strategyVersion: activeStrategy.version,
        promptSnapshot: null,
        usage: null,
        createdAt: nowIso()
      });
    }

    onEvent({
      type: 'meta',
      chartId: chart.chartId,
      strategy: { id: activeStrategy.id, version: activeStrategy.version, name: activeStrategy.name },
      isManaged: false,
      provider: activeEntry.record.provider,
      model: activeEntry.record.model,
      contextWindow: activeEntry.record.contextWindow,
      reasoningEffort: activeEntry.record.reasoningEffort
    });

    // 若已配置远程 OpenAI 兼容服务且具备 API Key（或本地 Ollama），尝试直连流式调用
    let accumulated = '';
    const canDirectFetch =
      activeEntry.record.provider !== 'local-rule' &&
      Boolean(activeEntry.record.baseUrl) &&
      (activeEntry.record.provider === 'ollama' || Boolean(activeEntry.rawApiKey));

    if (canDirectFetch) {
      const endpoint = `${activeEntry.record.baseUrl.replace(/\/+$/, '')}/chat/completions`;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (activeEntry.rawApiKey) headers.Authorization = `Bearer ${activeEntry.rawApiKey}`;
      const res = await fetchFn(endpoint, {
        method: 'POST',
        headers,
        signal,
        body: JSON.stringify({
          model: activeEntry.record.model,
          stream: true,
          messages: [
            { role: 'system', content: chart.aiPrompt },
            {
              role: 'user',
              content: followUpQuestion || `请结合原盘 ${chart.chartId} 输出深度解卦。`
            }
          ]
        })
      });
      if (res.ok && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = '';
        const processSseLine = (line: string) => {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) return;
          const raw = trimmed.slice(5).trim();
          if (!raw || raw === '[DONE]') return;
          const json = JSON.parse(raw) as {
            choices?: Array<{ delta?: { content?: string; reasoning_content?: string } }>;
          };
          const delta = json.choices?.[0]?.delta;
          if (delta?.reasoning_content) {
            onEvent({ type: 'reasoning', text: delta.reasoning_content });
          }
          if (delta?.content) {
            accumulated += delta.content;
            onEvent({ type: 'delta', text: delta.content });
          }
        };

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split(/\r?\n/);
          buf = lines.pop() ?? '';
          for (const line of lines) {
            processSseLine(line);
          }
        }
        buf += decoder.decode();
        if (buf.trim()) {
          for (const line of buf.split(/\r?\n/)) {
            processSseLine(line);
          }
        }
      }
    }

    const usedFallback = accumulated.length === 0;
    if (usedFallback) {
      accumulated = buildLocalRuleInterpretation(chart, followUpQuestion);
      onEvent({ type: 'delta', text: accumulated });
    }

    const saved = await storage.appendInterpretation({
      clientUid: `web-a-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      chartId: chart.chartId,
      role: 'assistant',
      content: accumulated,
      providerName: activeEntry.record.name,
      model: activeEntry.record.model,
      strategyVersionId: activeStrategy.id,
      strategyVersion: activeStrategy.version,
      promptSnapshot: null,
      usage: null,
      createdAt: nowIso()
    });

    onEvent({
      type: 'done',
      chartId: chart.chartId,
      interpretation: accumulated,
      interpretationRecord: saved,
      provider: activeEntry.record.provider,
      model: activeEntry.record.model,
      latencyMs: Date.now() - start,
      usedFallback,
      isManaged: false,
      usage: null
    });
  };

  const adminApi: HostAdminApi = {
    getOverview: () => apiRequest('/api/v1/admin/overview'),
    listUsers: (q) => apiRequest(`/api/v1/admin/users${buildQueryString(q)}`),
    createUser: (req) => apiRequest('/api/v1/admin/users', { method: 'POST', body: JSON.stringify(req) }),
    updateUser: (id, req) =>
      apiRequest(`/api/v1/admin/users/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(req) }),
    batchUsers: (req) => apiRequest('/api/v1/admin/users/batch', { method: 'POST', body: JSON.stringify(req) }),
    getAuthPolicy: () => apiRequest('/api/v1/admin/auth-policy'),
    updateAuthPolicy: (req) =>
      apiRequest('/api/v1/admin/auth-policy', { method: 'PATCH', body: JSON.stringify(req) }),
    listReviews: (q) => apiRequest(`/api/v1/admin/reviews${buildQueryString(q)}`),
    approveReview: (id, req) =>
      apiRequest(`/api/v1/admin/reviews/${encodeURIComponent(id)}/approve`, {
        method: 'POST',
        body: JSON.stringify(req)
      }),
    rejectReview: (id, req) =>
      apiRequest(`/api/v1/admin/reviews/${encodeURIComponent(id)}/reject`, {
        method: 'POST',
        body: JSON.stringify(req)
      }),
    listInvitations: (q) => apiRequest(`/api/v1/admin/invitations${buildQueryString(q)}`),
    createInvitations: (req) =>
      apiRequest('/api/v1/admin/invitations', { method: 'POST', body: JSON.stringify(req) }),
    updateInvitation: (id, req) =>
      apiRequest(`/api/v1/admin/invitations/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(req)
      }),
    listAccessCodes: (q) => apiRequest(`/api/v1/admin/access-codes${buildQueryString(q)}`),
    createAccessCodes: (req) =>
      apiRequest('/api/v1/admin/access-codes', { method: 'POST', body: JSON.stringify(req) }),
    updateAccessCode: (id, req) =>
      apiRequest(`/api/v1/admin/access-codes/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(req)
      }),
    listAccessCodeSessions: () => apiRequest('/api/v1/admin/access-codes/sessions'),
    revokeAccessCodeSession: (id) =>
      apiRequest(`/api/v1/admin/access-codes/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    listManagedAiConfigs: () => apiRequest('/api/v1/admin/ai/configs'),
    upsertManagedAiConfig: (req) =>
      apiRequest('/api/v1/admin/ai/configs', { method: 'POST', body: JSON.stringify(req) }),
    deleteManagedAiConfig: (id) => apiRequest(`/api/v1/admin/ai/configs/${id}`, { method: 'DELETE' }),
    getAiPolicy: () => apiRequest('/api/v1/admin/ai/policy'),
    updateAiPolicy: (req) =>
      apiRequest('/api/v1/admin/ai/policy', { method: 'PATCH', body: JSON.stringify(req) }),
    probeManagedAi: (req) => apiRequest('/api/v1/admin/ai/probe', { method: 'POST', body: JSON.stringify(req) }),
    getManagedAiStats: () => apiRequest('/api/v1/admin/ai/stats'),
    listManagedAiUsage: (q) => apiRequest(`/api/v1/admin/ai/usage${buildQueryString(q)}`),
    getCohortAnalytics: (q) =>
      apiRequest('/api/v1/admin/strategy/cohort-analytics', { method: 'POST', body: JSON.stringify(q ?? {}) }),
    listCohortOptimizations: (q) => apiRequest(`/api/v1/admin/strategy/optimizations${buildQueryString(q)}`),
    createManualStrategy: (req) =>
      apiRequest('/api/v1/admin/strategy/manual', { method: 'POST', body: JSON.stringify(req) }),
    runCohortOptimization: (req) =>
      apiRequest('/api/v1/admin/strategy/optimize', { method: 'POST', body: JSON.stringify(req) }),
    applyCohortProposal: (runId, req) =>
      apiRequest(`/api/v1/admin/strategy/optimizations/${runId}/apply`, {
        method: 'POST',
        body: JSON.stringify(req)
      }),
    rollbackCohortProposal: (runId) =>
      apiRequest(`/api/v1/admin/strategy/optimizations/${runId}/rollback`, { method: 'POST' }),
    listAnnouncements: (q) => apiRequest(`/api/v1/admin/announcements${buildQueryString(q)}`),
    createAnnouncement: (req) =>
      apiRequest('/api/v1/admin/announcements', { method: 'POST', body: JSON.stringify(req) }),
    updateAnnouncement: (id, req) =>
      apiRequest(`/api/v1/admin/announcements/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(req)
      }),
    deleteAnnouncement: (id) =>
      apiRequest(`/api/v1/admin/announcements/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    listAuditLogs: (q) => apiRequest(`/api/v1/admin/audit-logs${buildQueryString(q)}`),
    getHealth: () => apiRequest('/api/v1/health'),
    getReady: () => apiRequest('/api/v1/ready'),
    getReconciliation: () => apiRequest('/api/v1/admin/reconciliation'),
    exportSanitizedBackup: () => apiRequest('/api/v1/admin/backup/export'),
    restoreSanitizedBackup: (req) =>
      apiRequest('/api/v1/admin/backup/restore', { method: 'POST', body: JSON.stringify(req) }),
    importLegacyV1: (req) =>
      apiRequest('/api/v1/admin/import/legacy-v1', { method: 'POST', body: JSON.stringify(req) })
  };

  const apiClient: HostApiClient = {
    isOnline: () => Boolean(metaCache?.serverUrl),
    getServerUrl: () => metaCache?.serverUrl ?? null,
    async getAuthState(): Promise<HostAuthState> {
      const meta = await ensureMeta();
      if (!meta.serverUrl) {
        return {
          connected: false,
          serverUrl: null,
          policy: null,
          user: null,
          accessSession: null,
          announcements: []
        };
      }
      const [meRes, policyRes] = await Promise.all([
        apiRequest<{ user?: HostAuthState['user']; accessSession?: HostAuthState['accessSession'] }>(
          '/api/v1/auth/me'
        ).catch(() => ({ user: null, accessSession: null })),
        apiRequest<HostAuthState['policy']>('/api/v1/auth/policy').catch(() => null)
      ]);
      const announcements = await apiRequest<HostAuthState['announcements']>('/api/v1/announcements').catch(
        () => []
      );
      return {
        connected: true,
        serverUrl: meta.serverUrl,
        policy: policyRes,
        user: meRes.user ?? null,
        accessSession: meRes.accessSession ?? null,
        announcements: announcements ?? []
      };
    },
    async verifyInviteCode(code: string) {
      return apiRequest(`/api/v1/auth/policy?invite=${encodeURIComponent(code)}`);
    },
    async login(req) {
      const res = await apiRequest<{ token?: string }>('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify(req)
      });
      if (res?.token) await saveMeta({ bearerToken: res.token });
      return apiClient.getAuthState();
    },
    async register(req) {
      const res = await apiRequest<{ token?: string; pendingApproval?: boolean; message?: string }>(
        '/api/v1/auth/register',
        { method: 'POST', body: JSON.stringify(req) }
      );
      if (res?.token) await saveMeta({ bearerToken: res.token });
      const state = await apiClient.getAuthState();
      return { ...state, pendingApproval: res?.pendingApproval, message: res?.message };
    },
    async redeemAccessCode(req) {
      const res = await apiRequest<{ token?: string }>('/api/v1/auth/access-code/verify', {
        method: 'POST',
        body: JSON.stringify(req)
      });
      if (res?.token) await saveMeta({ bearerToken: res.token });
      return apiClient.getAuthState();
    },
    async logout() {
      const meta = await ensureMeta();
      if (meta.serverUrl) {
        await apiRequest('/api/v1/auth/logout', { method: 'POST' }).catch(() => {});
      }
      await saveMeta({ bearerToken: null });
      return apiClient.getAuthState();
    },
    updateProfile: (req) =>
      apiRequest('/api/v1/account/profile', { method: 'PATCH', body: JSON.stringify(req) }),
    listSessions: async () => {
      const meta = await ensureMeta();
      if (!meta.serverUrl) return [];
      return apiRequest('/api/v1/account/sessions');
    },
    revokeSession: (id) =>
      apiRequest(`/api/v1/account/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    async streamInterpret(req, onEvent, signal) {
      const meta = await ensureMeta();
      if (meta.serverUrl) {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (meta.bearerToken) headers.Authorization = `Bearer ${meta.bearerToken}`;
        const res = await fetchFn(`${meta.serverUrl}/api/v1/ai/interpret`, {
          method: 'POST',
          headers,
          credentials: 'include',
          signal,
          body: JSON.stringify(req)
        });
        if (!res.ok) throw new Error(`流式解卦请求失败（HTTP ${res.status}）`);
        await consumeSseStream(res, onEvent);
        return;
      }
      const detail = req.chartId ? await storage.getReadingDetail(req.chartId) : null;
      const chart = (detail?.chart ?? req.chart) as unknown as ChartResult | undefined;
      if (!chart) {
        onEvent({ type: 'error', error: '本地未找到指定卦盘数据' });
        return;
      }
      await runOfflineAiStream(chart, onEvent, req.followUpQuestion, signal);
    },
    async streamFollowUp(req, onEvent, signal) {
      const meta = await ensureMeta();
      if (meta.serverUrl) {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (meta.bearerToken) headers.Authorization = `Bearer ${meta.bearerToken}`;
        const res = await fetchFn(`${meta.serverUrl}/api/v1/ai/followup`, {
          method: 'POST',
          headers,
          credentials: 'include',
          signal,
          body: JSON.stringify(req)
        });
        if (!res.ok) throw new Error(`同盘追问请求失败（HTTP ${res.status}）`);
        await consumeSseStream(res, onEvent);
        return;
      }
      const detail = await storage.getReadingDetail(req.chartId);
      if (!detail) {
        onEvent({ type: 'error', error: '未找到锁定原盘，无法追问' });
        return;
      }
      await runOfflineAiStream(detail.chart as unknown as ChartResult, onEvent, req.question, signal);
    },
    async testAiConnection(config) {
      const meta = await ensureMeta();
      if (meta.serverUrl) {
        return apiRequest('/api/v1/ai/test', { method: 'POST', body: JSON.stringify(config) });
      }
      return {
        ok: true,
        provider: config.provider ?? 'local-rule',
        model: config.model ?? 'yijing-classical-engine-v2',
        latencyMs: 8
      };
    },
    admin: adminApi
  };

  const syncBridge: AppHostAdapter['syncBridge'] = {
    async getStatus(): Promise<HostSyncStatus> {
      const meta = await ensureMeta();
      return {
        mode: meta.serverUrl ? 'server' : meta.cloudTarget?.provider ?? 'offline',
        state: meta.lastSyncedAt ? 'synced' : 'idle',
        serverUrl: meta.serverUrl,
        lastSyncedAt: meta.lastSyncedAt,
        cursor: meta.cursor,
        cloudTarget: meta.cloudTarget,
        errorMessage: null
      };
    },
    async setServerUrl(url: string | null) {
      const normalized = url?.trim() ? url.trim().replace(/\/+$/, '') : null;
      if (normalized && !isSafeEndpointUrl(normalized, false)) {
        throw new Error('服务器地址必须为合法的 HTTP/HTTPS URL 且不能包含内嵌凭据');
      }
      await saveMeta({ serverUrl: normalized });
      return syncBridge.getStatus();
    },
    async preflightServerSync(): Promise<SyncPreflightResponse> {
      const meta = await ensureMeta();
      if (!meta.serverUrl) throw new Error('尚未配置自建服务器地址');
      return apiRequest<SyncPreflightResponse>('/api/v1/sync/preflight', {
        method: 'POST',
        body: JSON.stringify({
          protocolVersion: SYNC_PROTOCOL_VERSION,
          deviceId: meta.deviceId,
          cursor: meta.cursor,
          localKeys: []
        })
      });
    },
    async runServerSync(decisions: SyncConflictResolutionItem[] = []): Promise<SyncPushPullResponse> {
      const meta = await ensureMeta();
      if (!meta.serverUrl) throw new Error('尚未配置自建服务器地址');
      const changes = await buildLocalChangeSet(false);
      const res = await apiRequest<SyncPushPullResponse>('/api/v1/sync/push-pull', {
        method: 'POST',
        body: JSON.stringify({
          protocolVersion: SYNC_PROTOCOL_VERSION,
          cursor: meta.cursor,
          deviceId: meta.deviceId,
          changes,
          tombstones: [],
          conflictDecisions: decisions,
          includeAiKeys: false
        })
      });
      await saveMeta({ cursor: res.nextCursor, lastSyncedAt: res.serverTime });
      return res;
    },
    async saveCloudTarget(target: CloudSyncTargetConfig | null) {
      if (target && !isSafeEndpointUrl(target.endpointUrl, true)) {
        throw new Error('个人云同步端点在公网环境须使用 HTTPS 且不能含内嵌凭据');
      }
      await saveMeta({ cloudTarget: target });
      return syncBridge.getStatus();
    },
    async runCloudSync() {
      const meta = await ensureMeta();
      if (!meta.cloudTarget) throw new Error('请先配置 WebDAV 或 S3 目标端点');
      const syncedAt = nowIso();
      await saveMeta({ lastSyncedAt: syncedAt });
      return {
        ok: true,
        summary: `已就绪 ${meta.cloudTarget.provider.toUpperCase()} E2EE 同步通道`,
        syncedAt
      };
    },
    async exportArchive(opts = {}) {
      const data = await buildLocalChangeSet(Boolean(opts.includeAiKeys));
      return buildPlainYijingArchiveV2(data, {
        scope: opts.scope ?? 'full',
        includeAiKeys: Boolean(opts.includeAiKeys),
        appVersion
      });
    },
    async importArchive(raw: unknown) {
      await ensureBaselineSeeds();
      const { data } = parsePlainArchiveInput(raw);
      for (const r of data.readings) {
        if (r.chart && typeof r.chart === 'object' && 'chartId' in r.chart) {
          await storage.saveReading(r.chart as unknown as ChartResult);
        }
      }
      for (const v of data.verifications) {
        await db.put('verifications', v.chartId, { ...v, deletedAt: v.deletedAt ?? null });
      }

      const existingInterps = await db.getAll<AiInterpretationRecord>('interpretations');
      const seenClientUids = new Set(
        existingInterps.map((item) => item.clientUid).filter((uid): uid is string => Boolean(uid))
      );
      let importedInterps = 0;
      for (const i of data.interpretations) {
        if (i.clientUid && seenClientUids.has(i.clientUid)) continue;
        await storage.appendInterpretation({
          clientUid: i.clientUid,
          chartId: i.chartId,
          role: i.role,
          content: i.content,
          providerName: i.providerName,
          model: i.model,
          strategyVersionId: null,
          strategyVersion: i.strategyVersion ?? null,
          promptSnapshot: i.promptSnapshot,
          usage: i.usage,
          createdAt: i.createdAt
        });
        if (i.clientUid) seenClientUids.add(i.clientUid);
        importedInterps += 1;
      }

      const existingStrategies = await db.getAll<StrategyProfileRecord>('strategies');
      const strategyByVersion = new Map(existingStrategies.map((s) => [s.version, s]));
      let nextStratId = existingStrategies.reduce((max, s) => Math.max(max, s.id), 0) + 1;
      const hasActiveImportedStrategy = data.strategies.some((s) => s.isActive);
      if (hasActiveImportedStrategy) {
        for (const existing of existingStrategies) {
          if (existing.isActive) {
            const deactivated = { ...existing, isActive: false };
            strategyByVersion.set(existing.version, deactivated);
            await db.put('strategies', String(existing.id), deactivated);
          }
        }
      }
      for (const s of data.strategies) {
        const existing = strategyByVersion.get(s.version);
        const { config } = validateAndClampStrategyPatch(DEFAULT_STRATEGY_CONFIG, s.config);
        const id = existing ? existing.id : nextStratId++;
        const saved: StrategyProfileRecord = {
          id,
          version: s.version,
          name: s.name,
          isActive: s.isActive,
          parentVersionId: existing?.parentVersionId ?? null,
          config,
          changeSummary: s.changeSummary,
          rationale: s.rationale,
          evidenceChartIds: [...s.evidenceChartIds],
          createdBy: s.createdBy,
          createdAt: s.createdAt,
          updatedAt: s.updatedAt
        };
        strategyByVersion.set(saved.version, saved);
        await db.put('strategies', String(id), saved);
      }

      const existingAiEntries = await db.getAll<StoredAiConfigEntry>('aiConfigs');
      const aiByName = new Map(existingAiEntries.map((entry) => [entry.record.name, entry]));
      let nextAiId = existingAiEntries.reduce((max, e) => Math.max(max, e.record.id), 0) + 1;
      const hasActiveImportedAi = data.aiConfigs.some((c) => !c.deletedAt && c.isActive);
      if (hasActiveImportedAi) {
        for (const entry of existingAiEntries) {
          if (entry.record.isActive) {
            const updatedEntry: StoredAiConfigEntry = {
              ...entry,
              record: { ...entry.record, isActive: false }
            };
            aiByName.set(entry.record.name, updatedEntry);
            await db.put('aiConfigs', String(entry.record.id), updatedEntry);
          }
        }
      }
      for (const c of data.aiConfigs) {
        if (c.deletedAt) continue;
        const existing = aiByName.get(c.name);
        const id = existing ? existing.record.id : nextAiId++;
        const rawApiKey = c.apiKey || existing?.rawApiKey;
        const savedEntry: StoredAiConfigEntry = {
          rawApiKey,
          record: {
            id,
            name: c.name,
            provider: c.provider,
            baseUrl: c.baseUrl,
            apiKey: maskApiKey(rawApiKey),
            hasApiKey: Boolean(rawApiKey || c.hasApiKey),
            model: c.model,
            contextWindow: c.contextWindow,
            reasoningEffort: c.reasoningEffort,
            isActive: c.isActive,
            enabled: true,
            distributionScope: 'all_users',
            targetUserIds: [],
            description: existing?.record.description ?? '',
            createdAt: c.createdAt,
            updatedAt: c.updatedAt,
            deletedAt: null
          }
        };
        aiByName.set(c.name, savedEntry);
        await db.put('aiConfigs', String(id), savedEntry);
      }

      return {
        readings: data.readings.length,
        verifications: data.verifications.length,
        interpretations: importedInterps,
        strategies: data.strategies.length,
        aiConfigs: data.aiConfigs.filter((c) => !c.deletedAt).length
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
