import {
  APP_VERSION,
  DEFAULT_STRATEGY_CONFIG,
  SYNC_PROTOCOL_VERSION,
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
  type UpdateReadingMetaRequest,
  type UpdateStrategyRequest,
  type UpsertVerificationRequest,
  type VerificationRecord
} from '@yijing/contracts';
import {
  computeStrategyDiff,
  validateAndClampStrategyPatch,
  type ChartResult
} from '@yijing/core';
import { AI_PROVIDER_PRESETS, buildLocalRuleInterpretation } from '../lib/aiPresets';
import { computeVerificationAnalytics } from '../lib/analytics';
import { buildPlainYijingArchiveV2, parsePlainArchiveInput } from '../lib/archive';
import type {
  AppHostAdapter,
  HostAdminApi,
  HostApiClient,
  HostAuthState,
  HostPlatform,
  HostSyncStatus,
  HostWindowControls
} from './types';
import { runOfflineAiStream } from './shared';

const LOCAL_RULE_PRESET = AI_PROVIDER_PRESETS.find((preset) => preset.provider === 'local-rule')!;

/** 创建内存宿主时的可选初始化配置。 */
export interface MemoryHostOptions {
  platform?: HostPlatform;
  appVersion?: string;
  initialCharts?: ChartResult[];
  initialAuth?: Partial<HostAuthState>;
  adminApi?: HostAdminApi;
  apiOverrides?: Partial<HostApiClient>;
  windowControls?: HostWindowControls;
}

function maskSecret(key?: string): string {
  if (!key) return '';
  if (key.length <= 6) return '****';
  return `${key.slice(0, 3)}****${key.slice(-3)}`;
}

function extractRuleSummary(chart: ChartResult): string {
  if (chart.mode === 'liuyao' && chart.liuyao) return chart.liuyao.diagnosis.summary;
  if (chart.mode === 'meihua' && chart.meihua) return chart.meihua.diagnosis.summary;
  if (chart.zhouyi) return chart.zhouyi.diagnosis.summary;
  return '';
}

/**
 * 构建自包含内存态 `AppHostAdapter`，用于自动化测试、原型演示及浏览器 IndexedDB 不可用时的离线兜底。
 *
 * @param options 初始盘面、鉴权态与管理接口覆写配置
 * @returns 完整的 `AppHostAdapter` 实例
 */
export function createMemoryHost(options: MemoryHostOptions = {}): AppHostAdapter {
  const platform = options.platform ?? 'web';
  const appVersion = options.appVersion ?? APP_VERSION;
  const nowIso = () => new Date().toISOString();

  const chartsMap = new Map<string, ChartResult>();
  const readingsMap = new Map<string, ReadingRecord>();
  const verificationsMap = new Map<string, VerificationRecord>();
  const interpretationsList: AiInterpretationRecord[] = [];
  let interpIdSeq = 1;
  let strategyIdSeq = 1;
  let optIdSeq = 1;
  let aiConfigIdSeq = 1;

  const baseNow = nowIso();
  const strategies: StrategyProfileRecord[] = [
    {
      id: strategyIdSeq++,
      version: 1,
      name: '正统基线策略 v1',
      isActive: true,
      parentVersionId: null,
      config: structuredClone(DEFAULT_STRATEGY_CONFIG),
      changeSummary: '默认正统古法基线配置',
      rationale: '遵循《增删卜易》《梅花易数》《易学启蒙》经典权重基线',
      evidenceChartIds: [],
      createdBy: 'system',
      createdAt: baseNow,
      updatedAt: baseNow
    }
  ];

  const optimizations: OptimizationRunRecord[] = [];
  const aiConfigs: AiConfigRecord[] = [
    {
      id: aiConfigIdSeq++,
      name: '本地古典理法引擎',
      provider: 'local-rule',
      baseUrl: '',
      apiKey: '',
      hasApiKey: false,
      model: LOCAL_RULE_PRESET.defaultModel,
      contextWindow: LOCAL_RULE_PRESET.defaultContextWindow,
      reasoningEffort: 'auto',
      isActive: true,
      enabled: true,
      distributionScope: 'all_users',
      targetUserIds: [],
      description: '零外网依赖的纯确定性古籍规则引擎',
      createdAt: baseNow,
      updatedAt: baseNow
    }
  ];

  const addChartRecord = (chart: ChartResult): ReadingRecord => {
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
      ruleSummary: extractRuleSummary(chart).slice(0, 4000),
      strategyVersionId: chart.strategy.id ?? 1,
      strategyVersion: chart.strategy.version ?? 1,
      strategyName: chart.strategy.name ?? '正统基线策略 v1',
      interpretationCount: 0,
      hasAiInterpretation: false,
      followUpCount: 0,
      verification: null,
      chart: chart as unknown as Record<string, unknown>
    };
    chartsMap.set(chart.chartId, chart);
    readingsMap.set(chart.chartId, record);
    return record;
  };

  for (const chart of options.initialCharts ?? []) {
    addChartRecord(chart);
  }

  let authState: HostAuthState = {
    connected: Boolean(options.initialAuth?.connected),
    serverUrl: options.initialAuth?.serverUrl ?? null,
    policy: options.initialAuth?.policy ?? null,
    user: options.initialAuth?.user ?? null,
    accessSession: options.initialAuth?.accessSession ?? null,
    announcements: options.initialAuth?.announcements ?? []
  };

  let syncStatus: HostSyncStatus = {
    mode: authState.serverUrl ? 'server' : 'offline',
    state: 'idle',
    serverUrl: authState.serverUrl,
    lastSyncedAt: null,
    cursor: 0,
    cloudTarget: null,
    errorMessage: null,
    autoSyncEnabled: true
  };

  const enrichReading = (rec: ReadingRecord): ReadingRecord => {
    const turns = interpretationsList.filter((item) => item.chartId === rec.chartId);
    const ver = verificationsMap.get(rec.chartId) ?? null;
    const followUpCount = turns.filter((item) => item.role === 'user').length;
    return {
      ...rec,
      verification: ver,
      interpretationCount: turns.length,
      hasAiInterpretation: turns.some((item) => item.role === 'assistant'),
      followUpCount
    };
  };

  const storage: AppHostAdapter['storage'] = {
    async listReadings(query: Partial<ListReadingsQuery> = {}): Promise<ListReadingsResponse> {
      let items = [...readingsMap.values()].filter((r) => !r.deletedAt).map(enrichReading);
      if (query.mode) items = items.filter((r) => r.mode === query.mode);
      if (query.category) items = items.filter((r) => r.categoryId === query.category);
      if (query.outcome) {
        items = items.filter((r) => (r.verification?.outcome ?? 'pending') === query.outcome);
      }
      if (query.starred === true) items = items.filter((r) => Boolean(r.starred));
      else if (query.starred === false) items = items.filter((r) => !r.starred);
      if (query.tag?.trim()) {
        const targetTag = query.tag.trim();
        items = items.filter((r) => (r.tags ?? []).includes(targetTag));
      }
      if (query.from) items = items.filter((r) => r.createdAt.slice(0, 10) >= query.from!);
      if (query.to) items = items.filter((r) => r.createdAt.slice(0, 10) <= query.to!);
      if (query.dueRemindOnly === true) {
        const d = new Date();
        const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        items = items.filter(
          (r) =>
            Boolean(r.remindAt) &&
            r.remindAt! <= today &&
            (!r.verification || r.verification.outcome === 'pending')
        );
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
          const av = a.verification?.updatedAt ?? '';
          const bv = b.verification?.updatedAt ?? '';
          return bv.localeCompare(av);
        }
        return b.createdAt.localeCompare(a.createdAt);
      });

      const limit = query.limit ?? 50;
      const offset = query.offset ?? 0;
      return {
        items: items.slice(offset, offset + limit),
        total: items.length,
        limit,
        offset
      };
    },

    async getReadingDetail(chartId: string): Promise<ReadingDetail | null> {
      const rec = readingsMap.get(chartId);
      const chart = chartsMap.get(chartId);
      if (!rec || !chart || rec.deletedAt) return null;
      const strategy = strategies.find((s) => s.id === rec.strategyVersionId) ?? strategies[0] ?? null;
      return {
        reading: enrichReading(rec),
        chart: chart as unknown as Record<string, unknown>,
        verification: verificationsMap.get(chartId) ?? null,
        interpretations: interpretationsList.filter((item) => item.chartId === chartId),
        strategyVersion: strategy ? (strategy as unknown as Record<string, unknown>) : null
      };
    },

    async saveReading(chart: ChartResult): Promise<ReadingRecord> {
      return addChartRecord(chart);
    },

    async updateReadingMeta(
      chartId: string,
      patch: UpdateReadingMetaRequest
    ): Promise<ReadingRecord> {
      const rec = readingsMap.get(chartId);
      if (!rec || rec.deletedAt) throw new Error('未找到指定卦录');
      const next: ReadingRecord = {
        ...rec,
        ...(patch.starred !== undefined ? { starred: patch.starred } : {}),
        ...(patch.tags !== undefined ? { tags: [...patch.tags] } : {}),
        ...(patch.remindAt !== undefined ? { remindAt: patch.remindAt } : {}),
        updatedAt: nowIso()
      };
      readingsMap.set(chartId, next);
      return enrichReading(next);
    },

    async deleteReading(chartId: string): Promise<void> {
      const rec = readingsMap.get(chartId);
      if (rec) {
        rec.deletedAt = nowIso();
        rec.updatedAt = rec.deletedAt;
      }
    },

    async upsertVerification(
      chartId: string,
      input: UpsertVerificationRequest
    ): Promise<VerificationRecord> {
      const existing = verificationsMap.get(chartId);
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
      verificationsMap.set(chartId, record);
      const rec = readingsMap.get(chartId);
      if (rec) rec.updatedAt = ts;
      return record;
    },

    async appendInterpretation(
      record: Omit<AiInterpretationRecord, 'id'>
    ): Promise<AiInterpretationRecord> {
      const saved: AiInterpretationRecord = { ...record, id: interpIdSeq++ };
      interpretationsList.push(saved);
      return saved;
    },

    async getAnalytics() {
      return computeVerificationAnalytics([...readingsMap.values()], verificationsMap, strategies);
    },

    async listStrategies(): Promise<StrategyProfileRecord[]> {
      return [...strategies].sort((a, b) => b.version - a.version);
    },

    async getActiveStrategy(): Promise<StrategyProfileRecord> {
      return strategies.find((s) => s.isActive) ?? strategies[0];
    },

    async saveStrategy(input: UpdateStrategyRequest): Promise<StrategyProfileRecord> {
      const active = strategies.find((s) => s.isActive) ?? strategies[0];
      const patch = input.config ?? input.patch ?? {};
      const { config } = validateAndClampStrategyPatch(active.config, patch);
      for (const s of strategies) s.isActive = false;
      const ts = nowIso();
      const nextVersion = Math.max(...strategies.map((s) => s.version)) + 1;
      const created: StrategyProfileRecord = {
        id: strategyIdSeq++,
        version: nextVersion,
        name: input.name || `自定义策略 v${nextVersion}`,
        isActive: true,
        parentVersionId: active.id,
        config,
        changeSummary: input.changeSummary || '手动调优策略参数',
        rationale: input.rationale || '基于个人验卦复盘调整权重与解卦风格',
        evidenceChartIds: input.evidenceChartIds ?? [],
        createdBy: authState.user?.username ?? 'local',
        createdAt: ts,
        updatedAt: ts
      };
      strategies.push(created);
      return created;
    },

    async activateStrategy(strategyId: number): Promise<StrategyProfileRecord> {
      const target = strategies.find((s) => s.id === strategyId);
      if (!target) throw new Error('未找到指定策略版本');
      for (const s of strategies) s.isActive = s.id === strategyId;
      target.updatedAt = nowIso();
      return target;
    },

    async listOptimizations(): Promise<OptimizationRunRecord[]> {
      return [...optimizations].sort((a, b) => b.id - a.id);
    },

    async runOptimization(input: RunOptimizationRequest): Promise<OptimizationRunRecord> {
      const active = strategies.find((s) => s.isActive) ?? strategies[0];
      const analytics = computeVerificationAnalytics([...readingsMap.values()], verificationsMap, strategies);
      const proposedPatch = {
        liuyaoWeights: {
          xunkongPenalty: Math.min(2.0, Math.round((active.config.liuyaoWeights.xunkongPenalty + 0.1) * 100) / 100)
        },
        aiReadingStyle: {
          directness: analytics.accuracyRate < 0.65 ? ('cautious' as const) : ('balanced' as const)
        }
      };
      const { config: proposedConfig } = validateAndClampStrategyPatch(active.config, proposedPatch);
      const diff = computeStrategyDiff(active.config, proposedConfig);
      const ts = nowIso();
      let appliedStrategyId: number | null = null;
      if (input.apply) {
        const applied = await storage.saveStrategy({
          config: proposedConfig,
          name: `统计进化策略 v${strategies.length + 1}`,
          changeSummary: '本地统计验卦优化自动应用',
          rationale: input.focusNote || '根据历史验卦样本自动微调空破警示与断语稳健度',
          recordProposal: false
        });
        appliedStrategyId = applied.id;
      }
      const run: OptimizationRunRecord = {
        id: optIdSeq++,
        ownerId: authState.user?.id ?? 'local',
        triggerType: input.triggerType,
        analyzerMode: 'statistical',
        scopeType: 'self',
        targetScope: null,
        selectedUserIds: [],
        selectedChartIds: [],
        sampleCount: analytics.verifiedCount,
        metrics: {
          accuracyRate: analytics.accuracyRate,
          verifiedCount: analytics.verifiedCount
        },
        diagnosisMarkdown: `基于本地 ${analytics.verifiedCount} 条已验卦录统计分析，综合准确率 ${(analytics.accuracyRate * 100).toFixed(1)}%。建议适度提高旬空折损权重并保持审慎断语。`,
        proposedConfig,
        diff,
        rationale: input.focusNote || '统计闭环优化提案',
        evidenceChartIds: [],
        appliedStrategyId,
        status: input.apply ? 'applied' : 'proposed',
        createdAt: ts,
        resolvedAt: input.apply ? ts : null
      };
      optimizations.push(run);
      return run;
    },

    async applyOptimization(
      runId: number
    ): Promise<{ run: OptimizationRunRecord; strategy: StrategyProfileRecord }> {
      const target = optimizations.find((item) => item.id === runId);
      if (!target) throw new Error('未找到指定优化提案');
      if (target.status !== 'proposed') {
        const current = strategies.find((s) => s.id === target.appliedStrategyId) ?? strategies[0];
        return { run: target, strategy: current };
      }
      const strategy = await storage.saveStrategy({
        config: target.proposedConfig,
        name: `提案应用策略 v${strategies.length + 1}`,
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
      const target = optimizations.find((item) => item.id === runId);
      if (!target) throw new Error('未找到指定优化提案');
      target.status = 'rejected';
      target.resolvedAt = nowIso();
      return { ...target };
    },

    async listAiConfigs(): Promise<AiConfigRecord[]> {
      return [...aiConfigs];
    },

    async upsertAiConfig(input: AiConfigUpsertRequest): Promise<AiConfigRecord> {
      const ts = nowIso();
      if (input.isActive) {
        for (const cfg of aiConfigs) cfg.isActive = false;
      }
      if (input.id) {
        const idx = aiConfigs.findIndex((c) => c.id === input.id);
        if (idx >= 0) {
          const prev = aiConfigs[idx];
          const updated: AiConfigRecord = {
            ...prev,
            name: input.name,
            provider: input.provider,
            baseUrl: input.baseUrl,
            apiKey: input.apiKey ? maskSecret(input.apiKey) : prev.apiKey,
            hasApiKey: Boolean(input.apiKey || prev.hasApiKey),
            model: input.model,
            contextWindow: input.contextWindow ?? prev.contextWindow,
            reasoningEffort: input.reasoningEffort ?? prev.reasoningEffort,
            isActive: input.isActive ?? prev.isActive,
            enabled: input.enabled ?? prev.enabled,
            description: input.description ?? prev.description,
            updatedAt: ts
          };
          aiConfigs[idx] = updated;
          return updated;
        }
      }
      const created: AiConfigRecord = {
        id: aiConfigIdSeq++,
        name: input.name,
        provider: input.provider,
        baseUrl: input.baseUrl,
        apiKey: maskSecret(input.apiKey),
        hasApiKey: Boolean(input.apiKey),
        model: input.model,
        contextWindow: input.contextWindow ?? 65536,
        reasoningEffort: input.reasoningEffort ?? 'auto',
        isActive: input.isActive ?? false,
        enabled: input.enabled ?? true,
        distributionScope: 'all_users',
        targetUserIds: [],
        description: input.description ?? '',
        createdAt: ts,
        updatedAt: ts
      };
      aiConfigs.push(created);
      return created;
    },

    async deleteAiConfig(id: number): Promise<void> {
      const idx = aiConfigs.findIndex((c) => c.id === id);
      if (idx >= 0) aiConfigs.splice(idx, 1);
      if (aiConfigs.length > 0 && !aiConfigs.some((c) => c.isActive)) {
        aiConfigs[0].isActive = true;
      }
    },

    async activateAiConfig(id: number): Promise<AiConfigRecord> {
      const target = aiConfigs.find((c) => c.id === id);
      if (!target) throw new Error('未找到指定 AI 配置');
      for (const cfg of aiConfigs) cfg.isActive = cfg.id === id;
      return target;
    },

    async getAiStatus(): Promise<AiStatus> {
      const active = aiConfigs.find((c) => c.isActive) ?? aiConfigs[0] ?? null;
      return {
        configured: Boolean(active),
        provider: active?.provider ?? 'local-rule',
        model: active?.model ?? LOCAL_RULE_PRESET.defaultModel,
        name: active?.name ?? '本地古典理法引擎',
        id: active?.id ?? null,
        isLocalRule: !active || active.provider === 'local-rule',
        contextWindow: active?.contextWindow ?? LOCAL_RULE_PRESET.defaultContextWindow,
        reasoningEffort: active?.reasoningEffort ?? 'auto',
        source: active?.isManaged ? 'managed' : 'personal',
        isManaged: Boolean(active?.isManaged),
        allowUserCustomAi: true,
        managedQuota: { dailyLimit: 0, usedToday: 0, remaining: null }
      };
    }
  };

  const buildCurrentChangeSet = (): SyncChangeSet => ({
    readings: [...readingsMap.values()].map((r) => ({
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
      strategyVersion: r.strategyVersion ?? 1,
      chart: (chartsMap.get(r.chartId) as unknown as Record<string, unknown>) ?? {}
    })),
    verifications: [...verificationsMap.values()].map((v) => ({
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
    interpretations: interpretationsList.map((i) => ({
      clientUid: i.clientUid ?? `interp-${i.id}`,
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
    aiConfigs: aiConfigs.map((c) => ({
      name: c.name,
      provider: c.provider,
      baseUrl: c.baseUrl,
      hasApiKey: c.hasApiKey,
      model: c.model,
      contextWindow: c.contextWindow,
      reasoningEffort: c.reasoningEffort,
      isActive: c.isActive,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      deletedAt: null
    }))
  });

  const emitLocalStream = async (
    chart: ChartResult,
    onEvent: (event: AiSseEvent) => void,
    followUpQuestion?: string
  ) => {
    const activeStrategy = await storage.getActiveStrategy();
    const activeAi = await storage.getAiStatus();
    // 内存宿主无外部直连能力（未提供 streamExternal）：无论当前配置何种渠道，均固定以本地古典理法引擎输出，
    // 不允许共享状态机因 allowLocalFallback=false 而抛「缺少 API Key 或 Base URL」。
    await runOfflineAiStream({
      chartId: chart.chartId,
      strategy: { id: activeStrategy.id, version: activeStrategy.version, name: activeStrategy.name },
      runtime: {
        name: activeAi.name,
        provider: activeAi.provider ?? 'local-rule',
        protocol: 'local-rule',
        model: activeAi.model,
        contextWindow: activeAi.contextWindow,
        reasoningEffort: activeAi.reasoningEffort
      },
      followUpQuestion,
      allowLocalFallback: true,
      clientUidPrefix: 'mem',
      nowIso,
      onEvent,
      storage,
      buildLocalRuleText: () => buildLocalRuleInterpretation(chart, followUpQuestion)
    });
  };

  const apiClient: HostApiClient = {
    isOnline: () => authState.connected,
    getServerUrl: () => authState.serverUrl,
    async getAuthState() {
      return { ...authState };
    },
    async verifyInviteCode(code: string) {
      return { valid: code.trim().length >= 4, message: code.trim().length >= 4 ? '邀请码有效' : '邀请码格式无效' };
    },
    async login(req) {
      const ts = nowIso();
      authState = {
        ...authState,
        connected: true,
        user: {
          id: 'u-demo',
          username: req.account.split('@')[0] || 'demo',
          email: req.account.includes('@') ? req.account : null,
          displayName: req.account.split('@')[0] || '易学研习者',
          role: 'user',
          status: 'active',
          bio: '',
          avatarUrl: 'preset:taiji',
          invitedBy: null,
          inviterName: null,
          inviteCode: null,
          registerNote: '',
          reviewedBy: null,
          reviewerName: null,
          reviewedAt: null,
          reviewNote: '',
          lastLoginAt: ts,
          loginCount: 1,
          createdAt: ts,
          updatedAt: ts
        }
      };
      return { ...authState };
    },
    async register(req) {
      const mode = authState.policy?.registrationMode ?? 'open';
      if (mode === 'approval') {
        return { ...authState, pendingApproval: true, message: '注册申请已提交，请等待管理员审批。' };
      }
      const ts = nowIso();
      authState = {
        ...authState,
        connected: true,
        user: {
          id: `u-${Date.now()}`,
          username: req.username,
          email: req.email ?? null,
          displayName: req.displayName || req.username,
          role: 'user',
          status: 'active',
          bio: '',
          avatarUrl: 'preset:cinnabar',
          invitedBy: null,
          inviterName: null,
          inviteCode: req.inviteCode ?? null,
          registerNote: req.registerNote ?? '',
          reviewedBy: null,
          reviewerName: null,
          reviewedAt: null,
          reviewNote: '',
          lastLoginAt: ts,
          loginCount: 1,
          createdAt: ts,
          updatedAt: ts
        }
      };
      return { ...authState };
    },
    async redeemAccessCode(req) {
      const ts = nowIso();
      authState = {
        ...authState,
        connected: true,
        accessSession: {
          id: `acs-${Date.now()}`,
          accessCodeId: 'ac-1',
          code: req.code,
          note: '访客临时通行证',
          maxUses: 10,
          usedCount: 1,
          remainingUses: 9,
          sessionHours: 24,
          expiresAt: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
          createdAt: ts
        }
      };
      return { ...authState };
    },
    async logout() {
      authState = { ...authState, user: null, accessSession: null };
      return { ...authState };
    },
    async updateProfile(req) {
      if (!authState.user) throw new Error('当前未登录');
      authState.user = {
        ...authState.user,
        displayName: req.displayName ?? authState.user.displayName,
        email: req.email !== undefined ? req.email : authState.user.email,
        bio: req.bio ?? authState.user.bio,
        avatarUrl: req.avatarUrl !== undefined ? req.avatarUrl : authState.user.avatarUrl,
        updatedAt: nowIso()
      };
      return authState.user;
    },
    async listSessions() {
      return [];
    },
    async revokeSession() {},
    async streamInterpret(req, onEvent) {
      const chart =
        (req.chartId ? chartsMap.get(req.chartId) : undefined) ??
        (req.chart as unknown as ChartResult | undefined);
      if (!chart) {
        onEvent({ type: 'error', error: '未找到指定原盘，无法执行解卦' });
        return;
      }
      await emitLocalStream(chart, onEvent, req.followUpQuestion);
    },
    async streamFollowUp(req, onEvent) {
      const chart = chartsMap.get(req.chartId);
      if (!chart) {
        onEvent({ type: 'error', error: '未找到锁定原盘编号，无法执行同盘追问' });
        return;
      }
      await emitLocalStream(chart, onEvent, req.question);
    },
    async testAiConnection(cfg) {
      return {
        ok: true,
        provider: cfg.provider ?? 'local-rule',
        model: cfg.model ?? LOCAL_RULE_PRESET.defaultModel,
        latencyMs: 12
      };
    },
    async fetchAiModels(cfg) {
      const provider = cfg.provider ?? 'local-rule';
      if (provider === 'local-rule') {
        return {
          ok: true,
          provider,
          models: [LOCAL_RULE_PRESET.defaultModel],
          source: 'preset'
        };
      }
      const preset = AI_PROVIDER_PRESETS.find((p) => p.provider === provider);
      return {
        ok: true,
        provider,
        models: preset ? [preset.defaultModel] : [],
        source: 'preset'
      };
    },
    admin: options.adminApi,
    ...options.apiOverrides
  };

  const syncBridge: AppHostAdapter['syncBridge'] = {
    async getStatus() {
      return { ...syncStatus };
    },
    async setAutoSyncEnabled(enabled: boolean) {
      syncStatus = { ...syncStatus, autoSyncEnabled: enabled };
      return { ...syncStatus };
    },
    async setServerUrl(url: string | null) {
      const normalized = url?.trim() ? url.trim().replace(/\/+$/, '') : null;
      authState = { ...authState, serverUrl: normalized, connected: Boolean(normalized) };
      syncStatus = {
        ...syncStatus,
        serverUrl: normalized,
        mode: normalized ? 'server' : syncStatus.cloudTarget?.provider ?? 'offline',
        state: 'idle',
        errorMessage: null
      };
      return { ...syncStatus };
    },
    async preflightServerSync() {
      return {
        ok: true,
        protocolVersion: SYNC_PROTOCOL_VERSION,
        serverCursor: syncStatus.cursor,
        serverTime: nowIso(),
        toPushCount: readingsMap.size,
        toPullCount: 0,
        conflicts: [],
        cloudKeys: []
      };
    },
    async runServerSync() {
      syncStatus = {
        ...syncStatus,
        cursor: syncStatus.cursor + 1,
        lastSyncedAt: nowIso(),
        state: 'synced'
      };
      return {
        ok: true,
        protocolVersion: SYNC_PROTOCOL_VERSION,
        nextCursor: syncStatus.cursor,
        serverTime: syncStatus.lastSyncedAt!,
        changes: { readings: [], verifications: [], interpretations: [], strategies: [], aiConfigs: [] },
        tombstones: [],
        report: {
          pushed: readingsMap.size,
          pulled: 0,
          merged: 0,
          conflictCount: 0,
          unchangedCount: 0,
          idempotent: true,
          byEntity: {
            readings: { accepted: readingsMap.size, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
            verifications: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
            interpretations: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
            strategies: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
            aiConfigs: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 }
          }
        },
        strategyDeployment: null
      };
    },
    async saveCloudTarget(target: CloudSyncTargetConfig | null) {
      syncStatus = {
        ...syncStatus,
        cloudTarget: target,
        mode: target ? target.provider : syncStatus.serverUrl ? 'server' : 'offline',
        state: 'idle'
      };
      return { ...syncStatus };
    },
    async runCloudSync() {
      const ts = nowIso();
      syncStatus = { ...syncStatus, lastSyncedAt: ts, state: 'synced' };
      return { ok: true, summary: '端到端加密云端同步完成', syncedAt: ts };
    },
    async exportArchive(opts = {}) {
      const changeSet = buildCurrentChangeSet();
      const idSet = opts.chartIds && opts.chartIds.length > 0 ? new Set(opts.chartIds) : null;
      const filtered: SyncChangeSet = idSet
        ? {
            ...changeSet,
            readings: changeSet.readings.filter((r) => idSet.has(r.chartId)),
            verifications: changeSet.verifications.filter((v) => idSet.has(v.chartId)),
            interpretations: changeSet.interpretations.filter((i) => idSet.has(i.chartId))
          }
        : changeSet;
      return buildPlainYijingArchiveV2(filtered, {
        scope: opts.scope ?? 'full',
        includeAiKeys: opts.includeAiKeys ?? false,
        appVersion
      });
    },
    async importArchive(raw: unknown) {
      const { data } = parsePlainArchiveInput(raw);
      for (const r of data.readings) {
        if (r.chart && typeof r.chart === 'object' && 'chartId' in r.chart) {
          addChartRecord(r.chart as unknown as ChartResult);
        }
      }
      for (const v of data.verifications) {
        verificationsMap.set(v.chartId, { ...v, deletedAt: v.deletedAt ?? null });
      }
      for (const i of data.interpretations) {
        if (!interpretationsList.some((x) => x.clientUid && x.clientUid === i.clientUid)) {
          interpretationsList.push({
            ...i,
            id: interpIdSeq++,
            strategyVersionId: null
          });
        }
      }
      if (data.strategies.some((s) => s.isActive)) {
        for (const existing of strategies) existing.isActive = false;
      }
      for (const s of data.strategies) {
        const { config } = validateAndClampStrategyPatch(DEFAULT_STRATEGY_CONFIG, s.config);
        const existingIdx = strategies.findIndex((item) => item.version === s.version);
        const nextRecord: StrategyProfileRecord = {
          id: existingIdx >= 0 ? strategies[existingIdx].id : strategyIdSeq++,
          version: s.version,
          name: s.name,
          isActive: s.isActive,
          parentVersionId: existingIdx >= 0 ? strategies[existingIdx].parentVersionId : null,
          config,
          changeSummary: s.changeSummary,
          rationale: s.rationale,
          evidenceChartIds: [...s.evidenceChartIds],
          createdBy: s.createdBy,
          createdAt: s.createdAt,
          updatedAt: s.updatedAt
        };
        if (existingIdx >= 0) strategies[existingIdx] = nextRecord;
        else strategies.push(nextRecord);
      }
      if (data.aiConfigs.some((c) => !c.deletedAt && c.isActive)) {
        for (const existing of aiConfigs) existing.isActive = false;
      }
      for (const c of data.aiConfigs) {
        if (c.deletedAt) continue;
        const existingIdx = aiConfigs.findIndex((item) => item.name === c.name);
        const nextConfig: AiConfigRecord = {
          id: existingIdx >= 0 ? aiConfigs[existingIdx].id : aiConfigIdSeq++,
          name: c.name,
          provider: c.provider,
          baseUrl: c.baseUrl,
          apiKey: maskSecret(c.apiKey),
          hasApiKey: Boolean(c.apiKey || c.hasApiKey),
          model: c.model,
          contextWindow: c.contextWindow,
          reasoningEffort: c.reasoningEffort,
          isActive: c.isActive,
          enabled: true,
          distributionScope: 'all_users',
          targetUserIds: [],
          description: existingIdx >= 0 ? aiConfigs[existingIdx].description : '',
          createdAt: c.createdAt,
          updatedAt: c.updatedAt
        };
        if (existingIdx >= 0) aiConfigs[existingIdx] = nextConfig;
        else aiConfigs.push(nextConfig);
      }
      return {
        readings: data.readings.length,
        verifications: data.verifications.length,
        interpretations: data.interpretations.length,
        strategies: data.strategies.length,
        aiConfigs: data.aiConfigs.filter((c) => !c.deletedAt).length
      };
    }
  };

  return {
    platform,
    appVersion,
    storage,
    apiClient,
    syncBridge,
    windowControls: options.windowControls
  };
}
