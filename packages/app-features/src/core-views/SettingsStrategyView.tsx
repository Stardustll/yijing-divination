import {
  DEFAULT_STRATEGY_CONFIG,
  IMMUTABLE_LAWS,
  computeStrategyDiff,
  getMeta
} from '@yijing/core';
import type {
  AiConfigRecord,
  AiProvider,
  AiStatus,
  CloudSyncTargetConfig,
  OptimizationRunRecord,
  ReasoningEffort,
  SessionRecord,
  StrategyConfig,
  StrategyProfileRecord,
  SyncConflictDecision,
  SyncPreflightResponse,
  VerificationAnalytics
} from '@yijing/contracts';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  MarkdownProse,
  RangeSlider,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  useTheme,
  useToast,
  type ThemeId
} from '@yijing/ui';
import {
  Check,
  Cloud,
  ExternalLink,
  FileDown,
  FileUp,
  Info,
  KeyRound,
  LogIn,
  Palette,
  RefreshCw,
  RotateCcw,
  Shield,
  Sliders,
  Sparkles,
  Trash2,
  Upload,
  User as UserIcon
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppHostAdapter, HostAuthState, HostSyncStatus } from '../host/types';
import { AI_PROVIDER_PRESETS } from '../lib/aiPresets';
import { triggerBrowserDownload } from '../lib/archive';
import { AVATAR_PRESETS, resizeAvatarFileToDataUrl, resolveAvatarPreset } from '../lib/avatars';
import { SCHOOL_LABELS } from '../lib/labels';

type SettingsTabValue = 'strategy' | 'appearance' | 'ai' | 'account' | 'sync' | 'about';

/** SettingsStrategyView 设置与策略进化中心属性。 */
export interface SettingsStrategyViewProps {
  host: AppHostAdapter;
  authState: HostAuthState;
  onAuthChange: (next: HostAuthState) => void;
  onSyncStatusChange?: (next: HostSyncStatus) => void;
  onOpenAuth?: () => void;
  onOpenChart?: (chartId: string) => void;
  defaultTab?: SettingsTabValue;
  activeTab?: SettingsTabValue;
  onTabChange?: (tab: SettingsTabValue) => void;
}

const META = getMeta();
const DEFAULT_AI_PROVIDER: AiProvider = 'deepseek';
const DEFAULT_AI_PRESET = AI_PROVIDER_PRESETS.find(
  (preset) => preset.provider === DEFAULT_AI_PROVIDER
)!;
const GITHUB_REPO_URL = 'https://github.com/Stardustll/yijing-divination';
const GITHUB_DOCS_URL = 'https://github.com/Stardustll/yijing-divination#readme';
const GITHUB_SKILLS_URL = 'https://github.com/Stardustll/yijing-divination-skill';

/**
 * 综合设置与个人策略进化视图：
 * - 策略与准确率画像（个人验卦统计可视化、三派完整参数调优、双引擎提案 Diff 审阅/采纳/驳回与一键回滚）
 * - 四套主题实时预览切换器（宣纸朱砂 / 暗夜曜墨 / 极简素白 / 极简石墨，纯语义令牌渲染）
 * - AI 服务配置（私有渠道 CRUD + 托管渠道只读选择 + 连通测试）
 * - 账号资料（8 款古典头像预设 + 160x160 Canvas 上传裁切 + 多端会话管理）
 * - 多通道同步中心（自建服务器 Sync v3 + 自动/手动同步切换 + 冲突预览弹窗 / WebDAV & S3 E2EE / `.yijing` 备份导入）
 * - 关于页面（运行模式、版本号、典籍书目与静态文档链接 — 严禁任何 CLI 或 Skill 安装器 UI）
 *
 * @param props 宿主适配器、鉴权态与回调
 * @returns 设置与策略中心视图
 */
export function SettingsStrategyView({
  host,
  authState,
  onAuthChange,
  onSyncStatusChange,
  onOpenAuth,
  onOpenChart,
  defaultTab = 'strategy',
  activeTab,
  onTabChange
}: SettingsStrategyViewProps) {
  const { toast } = useToast();
  const { theme, setTheme, themes } = useTheme();
  const [internalTab, setInternalTab] = useState<SettingsTabValue>(defaultTab);
  const currentTab = activeTab ?? internalTab;
  const setTab = (next: SettingsTabValue) => {
    if (activeTab === undefined) setInternalTab(next);
    onTabChange?.(next);
  };

  // 1. 策略与准确率
  const [analytics, setAnalytics] = useState<VerificationAnalytics | null>(null);
  const [strategies, setStrategies] = useState<StrategyProfileRecord[]>([]);
  const [optimizations, setOptimizations] = useState<OptimizationRunRecord[]>([]);
  const [compareVersionId, setCompareVersionId] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState<StrategyConfig>(() =>
    structuredClone(DEFAULT_STRATEGY_CONFIG)
  );
  const [editStrategyName, setEditStrategyName] = useState('');
  const [editGuidelinesText, setEditGuidelinesText] = useState('');
  const [optFocusNote, setOptFocusNote] = useState('');
  const [optPreferAi, setOptPreferAi] = useState(false);
  const [optAutoApply, setOptAutoApply] = useState(false);

  // 2. AI 配置
  const [aiConfigs, setAiConfigs] = useState<AiConfigRecord[]>([]);
  const [aiStatus, setAiStatus] = useState<AiStatus | null>(null);
  const [aiName, setAiName] = useState('');
  const [aiProvider, setAiProvider] = useState<AiProvider>(DEFAULT_AI_PROVIDER);
  const [aiBaseUrl, setAiBaseUrl] = useState(DEFAULT_AI_PRESET.defaultBaseUrl);
  const [aiModel, setAiModel] = useState(DEFAULT_AI_PRESET.defaultModel);
  const [aiApiKey, setAiApiKey] = useState('');
  const [aiReasoning, setAiReasoning] = useState<ReasoningEffort>('auto');
  const [aiContextWindow, setAiContextWindow] = useState(
    String(DEFAULT_AI_PRESET.defaultContextWindow)
  );
  const currentAiPreset = AI_PROVIDER_PRESETS.find(
    (preset) => preset.provider === aiProvider
  )!;
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [fetchedModelsSource, setFetchedModelsSource] = useState<'remote' | 'preset' | null>(null);
  const [fetchingModels, setFetchingModels] = useState(false);

  // 3. 个人资料
  const [displayName, setDisplayName] = useState(authState.user?.displayName ?? '');
  const [email, setEmail] = useState(authState.user?.email ?? '');
  const [bio, setBio] = useState(authState.user?.bio ?? '');
  const [avatarUrl, setAvatarUrl] = useState(authState.user?.avatarUrl ?? 'preset:taiji');
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const avatarFileRef = useRef<HTMLInputElement | null>(null);

  // 4. 同步中心
  const [syncStatus, setSyncStatus] = useState<HostSyncStatus | null>(null);
  const [serverUrlInput, setServerUrlInput] = useState(authState.serverUrl ?? '');
  const [preflight, setPreflight] = useState<SyncPreflightResponse | null>(null);
  const [conflictModalOpen, setConflictModalOpen] = useState(false);
  const [conflictDecisions, setConflictDecisions] = useState<Record<string, SyncConflictDecision>>({});

  // WebDAV / S3 E2EE
  const [cloudProvider, setCloudProvider] = useState<'webdav' | 's3'>('webdav');
  const [cloudEndpoint, setCloudEndpoint] = useState('');
  const [cloudUserOrKey, setCloudUserOrKey] = useState('');
  const [cloudSecret, setCloudSecret] = useState('');
  const [cloudBucketOrPath, setCloudBucketOrPath] = useState('/yijing-sync');
  const [cloudRegion, setCloudRegion] = useState('auto');
  const [cloudPassphrase, setCloudPassphrase] = useState('');
  const archiveFileRef = useRef<HTMLInputElement | null>(null);

  const loadAll = useCallback(async () => {
    const [an, strats, opts, cfgs, st, sync] = await Promise.all([
      host.storage.getAnalytics(),
      host.storage.listStrategies(),
      host.storage.listOptimizations(),
      host.storage.listAiConfigs(),
      host.storage.getAiStatus(),
      host.syncBridge.getStatus()
    ]);
    setAnalytics(an);
    setStrategies(strats);
    setOptimizations(opts);
    setAiConfigs(cfgs);
    setAiStatus(st);
    setSyncStatus(sync);
    setServerUrlInput(sync.serverUrl ?? '');
    onSyncStatusChange?.(sync);

    const activeStrat = strats.find((s) => s.isActive) ?? strats[0];
    if (activeStrat) {
      setEditDraft(structuredClone(activeStrat.config));
      setEditGuidelinesText(
        activeStrat.config.aiReadingStyle.customGuidelines.map((g) => g.rule).join('\n')
      );
      setEditStrategyName(`调优策略 v${strats.length + 1}`);
      if (strats.length > 1 && compareVersionId === null) {
        const other = strats.find((s) => s.id !== activeStrat.id);
        if (other) setCompareVersionId(other.id);
      }
    }

    if (authState.user) {
      const sess = await host.apiClient.listSessions();
      setSessions(sess);
    }
  }, [authState.user, compareVersionId, host.apiClient, host.storage, host.syncBridge, onSyncStatusChange]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    setDisplayName(authState.user?.displayName ?? '');
    setEmail(authState.user?.email ?? '');
    setBio(authState.user?.bio ?? '');
    setAvatarUrl(authState.user?.avatarUrl ?? 'preset:taiji');
  }, [authState.user]);

  const activeStrategy = useMemo(
    () => strategies.find((s) => s.isActive) ?? strategies[0] ?? null,
    [strategies]
  );

  const compareStrategy = useMemo(
    () => strategies.find((s) => s.id === compareVersionId) ?? null,
    [compareVersionId, strategies]
  );

  const strategyDiff = useMemo(() => {
    if (!activeStrategy || !compareStrategy) return [];
    return computeStrategyDiff(compareStrategy.config, activeStrategy.config);
  }, [activeStrategy, compareStrategy]);

  const handleSaveStrategy = async () => {
    const customGuidelines = editGuidelinesText
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 12)
      .map((rule, idx) => ({
        id: `custom-${idx + 1}`,
        scope: 'all' as const,
        rule: rule.slice(0, 240),
        evidenceChartIds: []
      }));
    await host.storage.saveStrategy({
      name: editStrategyName.trim() || undefined,
      config: {
        ...editDraft,
        aiReadingStyle: {
          ...editDraft.aiReadingStyle,
          customGuidelines
        }
      },
      changeSummary: `月建=${editDraft.liuyaoWeights.monthWeight.toFixed(2)} / 日辰=${editDraft.liuyaoWeights.dayWeight.toFixed(2)} / 梅花结果=${editDraft.meihuaWeights.outcomeWeight.toFixed(2)} / 风格=${editDraft.aiReadingStyle.directness}`,
      recordProposal: false
    });
    toast({ title: '新策略版本已保存并生效', tone: 'good' });
    await loadAll();
  };

  const handleResetStrategyDraft = () => {
    setEditDraft(structuredClone(DEFAULT_STRATEGY_CONFIG));
    setEditGuidelinesText('');
    toast({ title: '已重置为正统基线参数（点击「保存为新版本」生效）', tone: 'neutral' });
  };

  const handleRunOptimizer = async (applyOverride?: boolean) => {
    const shouldApply = applyOverride ?? optAutoApply;
    const run = await host.storage.runOptimization({
      triggerType: 'manual',
      apply: shouldApply,
      preferAi: optPreferAi,
      focusNote: optFocusNote.trim() || '基于本地验卦反馈执行策略参数体检'
    });
    toast({
      title: shouldApply ? '已生成并应用优化策略' : `已生成优化提案 #${run.id}`,
      description: `分析样本 ${run.sampleCount} 份，检测到 ${run.diff.length} 项建议调整`,
      tone: 'good'
    });
    await loadAll();
  };

  const handleApplyProposal = async (runId: number) => {
    const res = await host.storage.applyOptimization(runId);
    toast({ title: `已采纳提案 #${runId}，生效版本 v${res.strategy.version}`, tone: 'good' });
    await loadAll();
  };

  const handleRejectProposal = async (runId: number) => {
    await host.storage.rejectOptimization(runId);
    toast({ title: `已驳回提案 #${runId}`, tone: 'neutral' });
    await loadAll();
  };

  const handleToggleAutoSync = async (enabled: boolean) => {
    if (!host.syncBridge.setAutoSyncEnabled) return;
    const next = await host.syncBridge.setAutoSyncEnabled(enabled);
    setSyncStatus(next);
    onSyncStatusChange?.(next);
    toast({
      title: enabled ? '已开启登录后自动同步' : '已切换为纯手动同步',
      description: enabled ? '登录即拉取，本地变更 1.5 秒后自动静默同步' : '仅在点击同步按钮时触发上传拉取',
      tone: 'good'
    });
  };

  const handleRollbackStrategy = async (strategyId: number) => {
    const activated = await host.storage.activateStrategy(strategyId);
    toast({ title: `已切换至策略 v${activated.version}`, tone: 'good' });
    await loadAll();
  };

  const handleSelectProviderPreset = (provider: AiProvider) => {
    setAiProvider(provider);
    setFetchedModels([]);
    setFetchedModelsSource(null);
    const preset = AI_PROVIDER_PRESETS.find((p) => p.provider === provider);
    if (preset) {
      setAiBaseUrl(preset.defaultBaseUrl);
      setAiModel(preset.defaultModel);
      setAiContextWindow(String(preset.defaultContextWindow));
      if (!aiName.trim()) setAiName(preset.label);
    }
  };

  const handleFetchModels = async () => {
    if (aiProvider === 'local-rule') return;
    setFetchingModels(true);
    try {
      const res = await host.apiClient.fetchAiModels({
        provider: aiProvider,
        baseUrl: aiBaseUrl.trim(),
        apiKey: aiApiKey.trim() || undefined
      });
      setFetchedModels(res.models);
      setFetchedModelsSource(res.source);
      if (res.models.length > 0 && (!aiModel.trim() || !res.models.includes(aiModel.trim()))) {
        setAiModel(res.models[0]!);
      }
      toast({
        title:
          res.source === 'remote'
            ? `已从远端拉取 ${res.models.length} 个可用模型`
            : `已加载 ${res.models.length} 个预设推荐模型`,
        description: res.error ? `远端提示：${res.error}` : undefined,
        tone: res.ok && res.source === 'remote' ? 'good' : 'warn'
      });
    } catch (err) {
      toast({
        title: '拉取模型列表失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    } finally {
      setFetchingModels(false);
    }
  };

  const handleSaveAiConfig = async () => {
    if (!aiName.trim()) {
      toast({ title: '请填写配置名称', tone: 'warn' });
      return;
    }
    await host.storage.upsertAiConfig({
      name: aiName.trim(),
      provider: aiProvider,
      baseUrl: aiBaseUrl.trim(),
      apiKey: aiApiKey.trim() || undefined,
      model: aiModel.trim(),
      contextWindow: Number(aiContextWindow) || currentAiPreset.defaultContextWindow,
      reasoningEffort: aiReasoning,
      isActive: true
    });
    setAiApiKey('');
    toast({ title: 'AI 渠道配置已保存并设为当前激活', tone: 'good' });
    await loadAll();
  };

  const handleTestAi = async (cfg?: AiConfigRecord) => {
    const res = await host.apiClient.testAiConnection(
      cfg
        ? { id: cfg.id, provider: cfg.provider, baseUrl: cfg.baseUrl, model: cfg.model }
        : { provider: aiProvider, baseUrl: aiBaseUrl, apiKey: aiApiKey || undefined, model: aiModel }
    );
    toast({
      title: res.ok ? `连通正常（${res.latencyMs}ms）` : '连通探测失败',
      description: res.ok ? `${res.provider} / ${res.model}` : res.error,
      tone: res.ok ? 'good' : 'danger'
    });
  };

  const handleAvatarUpload = async (file: File) => {
    try {
      const dataUrl = await resizeAvatarFileToDataUrl(file);
      setAvatarUrl(dataUrl);
      toast({ title: '头像已裁切缩放至 160×160', tone: 'good' });
    } catch (err) {
      toast({
        title: '头像处理失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  const handleSaveProfile = async () => {
    if (!authState.user) {
      toast({ title: '当前为纯离线访客模式，头像偏好已暂存本地', tone: 'neutral' });
      return;
    }
    try {
      const updated = await host.apiClient.updateProfile({
        displayName: displayName.trim() || undefined,
        email: email.trim() || null,
        bio: bio.trim(),
        avatarUrl
      });
      onAuthChange({ ...authState, user: updated });
      toast({ title: '个人资料已保存', tone: 'good' });
    } catch (err) {
      toast({
        title: '保存资料失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  const handleConnectServer = async () => {
    try {
      const next = await host.syncBridge.setServerUrl(serverUrlInput.trim() || null);
      setSyncStatus(next);
      onSyncStatusChange?.(next);
      const nextAuth = await host.apiClient.getAuthState();
      onAuthChange(nextAuth);
      toast({
        title: next.serverUrl ? `已指向服务器 ${next.serverUrl}` : '已切换为纯离线本地模式',
        tone: 'good'
      });
    } catch (err) {
      toast({
        title: '服务器地址配置失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  const handlePreflightSync = async () => {
    try {
      const pf = await host.syncBridge.preflightServerSync();
      setPreflight(pf);
      const defaults: Record<string, SyncConflictDecision> = {};
      for (const c of pf.conflicts) defaults[`${c.entity}:${c.key}`] = 'both';
      setConflictDecisions(defaults);
      setConflictModalOpen(true);
    } catch (err) {
      toast({
        title: '同步预检失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  const handleConfirmServerSync = async () => {
    try {
      const decisions = (preflight?.conflicts ?? []).map((c) => ({
        entity: c.entity,
        key: c.key,
        decision: conflictDecisions[`${c.entity}:${c.key}`] ?? 'both'
      }));
      const res = await host.syncBridge.runServerSync(decisions);
      setConflictModalOpen(false);
      toast({
        title: '服务器 Sync v3 同步完成',
        description: `上传 ${res.report.pushed} 项，拉取 ${res.report.pulled} 项，新游标 #${res.nextCursor}`,
        tone: 'good'
      });
      await loadAll();
    } catch (err) {
      toast({
        title: '执行同步失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  const handleSaveCloudTarget = async () => {
    try {
      const target: CloudSyncTargetConfig =
        cloudProvider === 'webdav'
          ? {
              provider: 'webdav',
              endpointUrl: cloudEndpoint.trim(),
              basePath: cloudBucketOrPath.trim() || '/yijing-sync',
              username: cloudUserOrKey.trim(),
              password: cloudSecret || undefined
            }
          : {
              provider: 's3',
              endpointUrl: cloudEndpoint.trim(),
              region: cloudRegion.trim() || 'auto',
              bucket: cloudBucketOrPath.trim(),
              prefix: 'yijing-sync/',
              accessKeyId: cloudUserOrKey.trim(),
              secretAccessKey: cloudSecret || undefined,
              forcePathStyle: true
            };
      const next = await host.syncBridge.saveCloudTarget(target, cloudPassphrase || undefined);
      setSyncStatus(next);
      onSyncStatusChange?.(next);
      toast({ title: `已保存 ${cloudProvider.toUpperCase()} 端到端加密同步配置`, tone: 'good' });
    } catch (err) {
      toast({
        title: '云同步配置无效',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  const handleRunCloudSync = async () => {
    try {
      const res = await host.syncBridge.runCloudSync(cloudPassphrase || undefined);
      toast({ title: res.summary, tone: 'good' });
      await loadAll();
    } catch (err) {
      toast({
        title: '云同步失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  const handleExportArchive = async () => {
    const archive = await host.syncBridge.exportArchive({ scope: 'full', includeAiKeys: false });
    triggerBrowserDownload(
      `yijing-backup-${new Date().toISOString().slice(0, 10)}.yijing`,
      JSON.stringify(archive, null, 2),
      'application/json;charset=utf-8'
    );
    toast({ title: '.yijing 便携备份已导出', tone: 'good' });
  };

  const handleImportArchive = async (file: File) => {
    try {
      const parsed: unknown = JSON.parse(await file.text());
      const res = await host.syncBridge.importArchive(parsed);
      toast({
        title: '档案导入成功',
        description: `已合入 ${res.readings} 份卦录、${res.strategies} 个策略版本`,
        tone: 'good'
      });
      await loadAll();
    } catch (err) {
      toast({
        title: '导入失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  const activePreset = resolveAvatarPreset(avatarUrl);

  return (
     <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 p-3 sm:gap-4 sm:p-4 md:p-6">
      <header>
        <h1 className="font-serif text-2xl font-bold tracking-wide text-ink-primary">设置与策略中心</h1>
        <p className="mt-0.5 text-xs text-ink-muted">
          管理验卦准确率与个人策略版本、四套视觉主题、AI 渠道、账号资料及多通道离线/云端同步
        </p>
      </header>

      <Tabs value={currentTab} onValueChange={(v) => setTab(v as SettingsTabValue)}>
        <TabsList
          data-testid="settings-main-tabs"
          className="w-full justify-start overflow-x-auto"
        >
          <TabsTrigger value="strategy" className="shrink-0 whitespace-nowrap">
            <Sliders className="h-3.5 w-3.5" />
            <span>策略与准确度</span>
          </TabsTrigger>
          <TabsTrigger value="appearance" className="shrink-0 whitespace-nowrap">
            <Palette className="h-3.5 w-3.5" />
            <span>主题外观</span>
          </TabsTrigger>
          <TabsTrigger value="ai" className="shrink-0 whitespace-nowrap">
            <KeyRound className="h-3.5 w-3.5" />
            <span>AI 服务配置</span>
          </TabsTrigger>
          <TabsTrigger value="account" className="shrink-0 whitespace-nowrap">
            <UserIcon className="h-3.5 w-3.5" />
            <span>账号与头像</span>
          </TabsTrigger>
          <TabsTrigger value="sync" className="shrink-0 whitespace-nowrap">
            <Cloud className="h-3.5 w-3.5" />
            <span>多通道同步</span>
          </TabsTrigger>
          <TabsTrigger value="about" className="shrink-0 whitespace-nowrap">
            <Info className="h-3.5 w-3.5" />
            <span>关于与典籍</span>
          </TabsTrigger>
        </TabsList>

        {/* Tab 1: 个人策略与准确率画像 */}
        <TabsContent value="strategy" className="flex flex-col gap-4">
          {analytics && (
            <div
              data-testid="strategy-metrics-grid"
              className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4"
            >
              <Card>
                <CardContent className="min-w-0 p-3 sm:p-4">
                  <div className="break-words text-xs text-ink-muted">累计排盘</div>
                  <div className="mt-1 font-mono tabular-nums text-xl font-bold text-ink-primary sm:text-2xl">
                    {analytics.totalReadings}
                  </div>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="min-w-0 p-3 sm:p-4">
                  <div className="break-words text-xs text-ink-muted">已验卦数</div>
                  <div className="mt-1 font-mono tabular-nums text-xl font-bold text-ink-primary sm:text-2xl">
                    {analytics.verifiedCount}
                  </div>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="min-w-0 p-3 sm:p-4">
                  <div className="break-words text-xs text-ink-muted">综合准确率</div>
                  <div className="mt-1 font-mono tabular-nums text-xl font-bold text-accent-jade sm:text-2xl">
                    {(analytics.accuracyRate * 100).toFixed(1)}%
                  </div>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="min-w-0 p-3 sm:p-4">
                  <div className="break-words text-xs text-ink-muted">平均评分</div>
                  <div className="mt-1 font-mono tabular-nums text-xl font-bold text-accent-secondary sm:text-2xl">
                    {analytics.averageScore ? `${analytics.averageScore} / 5` : '—'}
                  </div>
                </CardContent>
              </Card>
            </div>
          )}

          {analytics && analytics.verifiedCount > 0 && (
            <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
              <Card>
                <CardHeader className="py-3">
                  <CardTitle className="text-sm">各流派准确率分布</CardTitle>
                </CardHeader>
                <CardContent className="flex flex-col gap-2.5 text-xs">
                  {analytics.byMode.map((item) => (
                    <div key={item.mode} className="flex flex-col gap-1">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-ink-primary">{SCHOOL_LABELS[item.mode]}</span>
                        <span className="font-mono text-ink-secondary">
                          {(item.accuracyRate * 100).toFixed(1)}%（{item.verified} 条已验）
                        </span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-surface-elevated">
                        <div
                          className="h-full rounded-full bg-accent-jade transition-all"
                          style={{ width: `${Math.max(2, Math.round(item.accuracyRate * 100))}%` }}
                        />
                      </div>
                    </div>
                  ))}
                  <div className="mt-1 flex flex-wrap items-center gap-2 border-t border-border-subtle pt-2 text-[11px] text-ink-muted">
                    <span>应期分布：</span>
                    <Badge tone="good">如期 {analytics.timingDistribution.exact}</Badge>
                    <Badge tone="info">偏早 {analytics.timingDistribution.early}</Badge>
                    <Badge tone="warn">偏晚 {analytics.timingDistribution.late}</Badge>
                    <Badge tone="danger">失期 {analytics.timingDistribution.missed}</Badge>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="py-3">
                  <CardTitle className="text-sm">门类表现与高频复盘标签</CardTitle>
                </CardHeader>
                <CardContent className="flex flex-col gap-2.5 text-xs">
                  {analytics.byCategory.slice(0, 5).map((cat) => (
                    <div key={cat.categoryId} className="flex flex-col gap-1">
                      <div className="flex items-center justify-between">
                        <span className="text-ink-primary">{cat.categoryName}</span>
                        <span className="font-mono text-ink-secondary">
                          {(cat.accuracyRate * 100).toFixed(1)}%（{cat.verified}/{cat.total}）
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-elevated">
                        <div
                          className={`h-full rounded-full ${
                            cat.accuracyRate >= 0.7 ? 'bg-accent-jade' : 'bg-accent-ochre'
                          }`}
                          style={{ width: `${Math.max(2, Math.round(cat.accuracyRate * 100))}%` }}
                        />
                      </div>
                    </div>
                  ))}
                  {analytics.feedbackTagCounts.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1.5 border-t border-border-subtle pt-2">
                      {analytics.feedbackTagCounts.slice(0, 8).map((tag) => (
                        <Badge key={tag.tag} tone="neutral">
                          {tag.tag} ×{tag.count}
                        </Badge>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>
          )}

          <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
            {/* 手动调参（完整三派 + 解卦风格） & 双引擎进化 */}
            <Card>
              <CardHeader>
                <CardTitle>个人策略参数调优与进化</CardTitle>
                <CardDescription>
                  覆盖六爻、梅花、周易三派权重与解卦风格，均受古法安全边界夹紧保护
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-3 text-xs">
                <div className="flex flex-col gap-1">
                  <label htmlFor="strat-name" className="text-ink-secondary">
                    新版本名称
                  </label>
                  <Input
                    id="strat-name"
                    value={editStrategyName}
                    onChange={(e) => setEditStrategyName(e.target.value)}
                  />
                </div>

                <Tabs defaultValue="liuyao">
                  <TabsList
                    data-testid="strategy-sub-tabs"
                    className="w-full justify-start overflow-x-auto"
                  >
                    <TabsTrigger value="liuyao" className="shrink-0 whitespace-nowrap">
                      六爻权重
                    </TabsTrigger>
                    <TabsTrigger value="meihua" className="shrink-0 whitespace-nowrap">
                      梅花权重
                    </TabsTrigger>
                    <TabsTrigger value="zhouyi" className="shrink-0 whitespace-nowrap">
                      周易开关
                    </TabsTrigger>
                    <TabsTrigger value="style" className="shrink-0 whitespace-nowrap">
                      解卦风格
                    </TabsTrigger>
                  </TabsList>

                  <TabsContent value="liuyao" className="flex flex-col gap-2.5 pt-2">
                    {[
                      { key: 'monthWeight' as const, label: '六爻月建权重', min: 0.5, max: 2.0 },
                      { key: 'dayWeight' as const, label: '六爻日辰权重', min: 0.5, max: 2.0 },
                      { key: 'movingLineWeight' as const, label: '动爻权重', min: 0.6, max: 2.2 },
                      { key: 'shiYingWeight' as const, label: '世应权重', min: 0.5, max: 2.0 },
                      { key: 'xunkongPenalty' as const, label: '旬空折损惩罚', min: 0.5, max: 2.0 },
                      { key: 'yuepoPenalty' as const, label: '月破折损惩罚', min: 0.5, max: 2.0 },
                      { key: 'andongBonus' as const, label: '暗动加权', min: 0.5, max: 2.0 }
                    ].map((field) => (
                      <RangeSlider
                        key={field.key}
                        label={field.label}
                        value={editDraft.liuyaoWeights[field.key]}
                        defaultValue={DEFAULT_STRATEGY_CONFIG.liuyaoWeights[field.key]}
                        min={field.min}
                        max={field.max}
                        step={0.05}
                        onChange={(val) =>
                          setEditDraft((prev) => ({
                            ...prev,
                            liuyaoWeights: {
                              ...prev.liuyaoWeights,
                              [field.key]: val
                            }
                          }))
                        }
                      />
                    ))}
                    <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                      <div className="flex flex-col gap-1">
                        <label htmlFor="strat-classic" className="text-ink-secondary">
                          经典规则取舍
                        </label>
                        <Select
                          value={editDraft.liuyaoWeights.strictClassicPriority}
                          onValueChange={(v) =>
                            setEditDraft((prev) => ({
                              ...prev,
                              liuyaoWeights: {
                                ...prev.liuyaoWeights,
                                strictClassicPriority: v as 'zengshan' | 'bushi' | 'balanced'
                              }
                            }))
                          }
                        >
                          <SelectTrigger id="strat-classic" aria-label="经典规则取舍" className="h-9 text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="zengshan">增删卜易优先</SelectItem>
                            <SelectItem value="bushi">卜筮正宗优先</SelectItem>
                            <SelectItem value="balanced">折中平衡</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="flex flex-col gap-1">
                        <label htmlFor="strat-yingqi" className="text-ink-secondary">
                          应期推演倾向
                        </label>
                        <Select
                          value={editDraft.liuyaoWeights.yingqiBias}
                          onValueChange={(v) =>
                            setEditDraft((prev) => ({
                              ...prev,
                              liuyaoWeights: {
                                ...prev.liuyaoWeights,
                                yingqiBias: v as 'near_term' | 'balanced' | 'conservative'
                              }
                            }))
                          }
                        >
                          <SelectTrigger id="strat-yingqi" aria-label="应期推演倾向" className="h-9 text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="near_term">偏近期</SelectItem>
                            <SelectItem value="balanced">均衡</SelectItem>
                            <SelectItem value="conservative">审慎偏远</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                  </TabsContent>

                  <TabsContent value="meihua" className="flex flex-col gap-2.5 pt-2">
                    {[
                      { key: 'outcomeWeight' as const, label: '变卦结果权重', min: 1.0, max: 2.5 },
                      { key: 'processWeight' as const, label: '互卦过程权重', min: 0.5, max: 2.0 },
                      { key: 'seasonalQiWeight' as const, label: '时令旺衰权重', min: 0.5, max: 2.0 }
                    ].map((field) => (
                      <RangeSlider
                        key={field.key}
                        label={field.label}
                        value={editDraft.meihuaWeights[field.key]}
                        defaultValue={DEFAULT_STRATEGY_CONFIG.meihuaWeights[field.key]}
                        min={field.min}
                        max={field.max}
                        step={0.05}
                        onChange={(val) =>
                          setEditDraft((prev) => ({
                            ...prev,
                            meihuaWeights: {
                              ...prev.meihuaWeights,
                              [field.key]: val
                            }
                          }))
                        }
                      />
                    ))}
                    <div className="flex items-center justify-between rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated px-3 py-2">
                      <span>结合外应参考</span>
                      <Switch
                        checked={editDraft.meihuaWeights.useExternalOmen}
                        onCheckedChange={(checked) =>
                          setEditDraft((prev) => ({
                            ...prev,
                            meihuaWeights: { ...prev.meihuaWeights, useExternalOmen: checked }
                          }))
                        }
                      />
                    </div>
                    <div className="flex items-center justify-between rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated px-3 py-2">
                      <span>附带错综卦象参看</span>
                      <Switch
                        checked={editDraft.meihuaWeights.includeCuoZong}
                        onCheckedChange={(checked) =>
                          setEditDraft((prev) => ({
                            ...prev,
                            meihuaWeights: { ...prev.meihuaWeights, includeCuoZong: checked }
                          }))
                        }
                      />
                    </div>
                  </TabsContent>

                  <TabsContent value="zhouyi" className="flex flex-col gap-2.5 pt-2">
                    <div className="flex items-center justify-between rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated px-3 py-2">
                      <span>参考互卦与错综卦</span>
                      <Switch
                        checked={editDraft.zhouyiStrategy.includeMutualAndOpposite}
                        onCheckedChange={(checked) =>
                          setEditDraft((prev) => ({
                            ...prev,
                            zhouyiStrategy: {
                              ...prev.zhouyiStrategy,
                              includeMutualAndOpposite: checked
                            }
                          }))
                        }
                      />
                    </div>
                    <div className="flex items-center justify-between rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated px-3 py-2">
                      <span>侧重彖传与大小象</span>
                      <Switch
                        checked={editDraft.zhouyiStrategy.emphasizeXiangzhuan}
                        onCheckedChange={(checked) =>
                          setEditDraft((prev) => ({
                            ...prev,
                            zhouyiStrategy: {
                              ...prev.zhouyiStrategy,
                              emphasizeXiangzhuan: checked
                            }
                          }))
                        }
                      />
                    </div>
                    <div className="flex items-center justify-between rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated px-3 py-2">
                      <span>结合现代处境阐发</span>
                      <Switch
                        checked={editDraft.zhouyiStrategy.gaodaoModernContext}
                        onCheckedChange={(checked) =>
                          setEditDraft((prev) => ({
                            ...prev,
                            zhouyiStrategy: {
                              ...prev.zhouyiStrategy,
                              gaodaoModernContext: checked
                            }
                          }))
                        }
                      />
                    </div>
                  </TabsContent>

                  <TabsContent value="style" className="flex flex-col gap-2.5 pt-2">
                    <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                      <div className="flex flex-col gap-1">
                        <label htmlFor="strat-directness" className="text-ink-secondary">
                          AI 断语直白度
                        </label>
                        <Select
                          value={editDraft.aiReadingStyle.directness}
                          onValueChange={(v) =>
                            setEditDraft((prev) => ({
                              ...prev,
                              aiReadingStyle: {
                                ...prev.aiReadingStyle,
                                directness: v as 'decisive' | 'balanced' | 'cautious'
                              }
                            }))
                          }
                        >
                          <SelectTrigger id="strat-directness" aria-label="AI 断语直白度" className="h-9 text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="decisive">旗帜鲜明（decisive）</SelectItem>
                            <SelectItem value="balanced">顺逆平衡（balanced）</SelectItem>
                            <SelectItem value="cautious">审慎风险前置（cautious）</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="flex flex-col gap-1">
                        <label htmlFor="strat-citation" className="text-ink-secondary">
                          引经深度
                        </label>
                        <Select
                          value={editDraft.aiReadingStyle.classicalCitationDepth}
                          onValueChange={(v) =>
                            setEditDraft((prev) => ({
                              ...prev,
                              aiReadingStyle: {
                                ...prev.aiReadingStyle,
                                classicalCitationDepth: v as 'concise' | 'standard' | 'deep'
                              }
                            }))
                          }
                        >
                          <SelectTrigger id="strat-citation" aria-label="引经深度" className="h-9 text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="concise">精简直达</SelectItem>
                            <SelectItem value="standard">标准引证</SelectItem>
                            <SelectItem value="deep">深考原典</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                    <div className="flex flex-col gap-1">
                      <label htmlFor="strat-guidelines" className="text-ink-secondary">
                        自定义解卦准则（每行一条，最多 12 条）
                      </label>
                      <Textarea
                        id="strat-guidelines"
                        rows={3}
                        value={editGuidelinesText}
                        onChange={(e) => setEditGuidelinesText(e.target.value)}
                        placeholder="例：论财局先核子孙原神与财爻旺衰，再言应期。"
                      />
                    </div>
                  </TabsContent>
                </Tabs>

                <div className="flex flex-wrap gap-2 pt-1">
                  <Button size="sm" onClick={handleSaveStrategy}>
                    保存为新版本
                  </Button>
                  <Button size="sm" variant="outline" onClick={handleResetStrategyDraft}>
                    重置为基线
                  </Button>
                </div>

                {/* 发起策略优化提案 */}
                <div className="mt-2 flex flex-col gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-3">
                  <div className="font-semibold text-ink-primary">运行双引擎策略诊断与提案</div>
                  <Input
                    aria-label="本次优化聚焦方向"
                    value={optFocusNote}
                    onChange={(e) => setOptFocusNote(e.target.value)}
                    placeholder="可选：填写优化聚焦方向（如：近期事业占应期偏晚）"
                  />
                  <div className="flex flex-wrap items-center gap-4 text-[11px] text-ink-secondary">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <Switch checked={optPreferAi} onCheckedChange={setOptPreferAi} aria-label="启用 AI 深度诊断" />
                      <span>启用 AI 深度诊断</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <Switch checked={optAutoApply} onCheckedChange={setOptAutoApply} aria-label="生成后自动应用" />
                      <span>生成后自动应用</span>
                    </label>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="secondary" onClick={() => void handleRunOptimizer(false)}>
                      <Sparkles className="h-3.5 w-3.5" />
                      <span>生成优化建议</span>
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => void handleRunOptimizer(true)}>
                      一键优化并应用
                    </Button>
                  </div>
                </div>

                {/* 提案列表（Markdown 诊断 + Diff + 证据链 + 采纳/驳回） */}
                {optimizations.length > 0 && (
                  <div className="flex flex-col gap-2.5 pt-1">
                    {optimizations.slice(0, 5).map((run) => {
                      const clampedFields = Array.isArray(run.metrics?.clampedFields)
                        ? (run.metrics.clampedFields as string[])
                        : [];
                      return (
                        <div
                          key={run.id}
                          className="rounded-[var(--radius-control)] border border-border-subtle bg-surface-panel p-3"
                        >
                          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                              <span className="font-semibold text-ink-primary">
                                提案 #{run.id}
                              </span>
                              <Badge
                                tone={
                                  run.status === 'applied'
                                    ? 'good'
                                    : run.status === 'rejected'
                                      ? 'neutral'
                                      : 'info'
                                }
                              >
                                {run.status}
                              </Badge>
                              <Badge tone="outline">{run.analyzerMode}</Badge>
                            </div>
                            <span className="font-mono text-[10px] text-ink-muted">
                              样本 {run.sampleCount} 条
                            </span>
                          </div>

                          <MarkdownProse content={run.diagnosisMarkdown} />

                          {run.diff.length > 0 && (
                            <div className="mt-2 flex flex-col gap-1 rounded border border-border-subtle bg-surface-elevated p-2 font-mono text-[11px]">
                              {run.diff.map((d) => (
                                <div key={d.path} className="flex flex-wrap items-center gap-1.5">
                                  <span className="text-ink-secondary">{d.path}:</span>
                                  <span className="text-ink-muted line-through">
                                    {JSON.stringify(d.before)}
                                  </span>
                                  <span>→</span>
                                  <span className="font-semibold text-accent-jade">
                                    {JSON.stringify(d.after)}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}

                          {clampedFields.length > 0 && (
                            <p className="mt-1.5 text-[11px] text-accent-ochre">
                              已安全夹紧越界字段：{clampedFields.join('、')}
                            </p>
                          )}

                          {run.evidenceChartIds.length > 0 && (
                            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                              <span className="text-ink-muted">证据卦例：</span>
                              {run.evidenceChartIds.map((cid) => (
                                <button
                                  key={cid}
                                  type="button"
                                  onClick={() => onOpenChart?.(cid)}
                                  className="rounded border border-border-subtle bg-surface-elevated px-1.5 py-0.5 font-mono text-accent-secondary hover:border-border-strong cursor-pointer"
                                >
                                  {cid}
                                </button>
                              ))}
                            </div>
                          )}

                          {run.status === 'proposed' && (
                            <div className="mt-2.5 flex flex-wrap gap-2 border-t border-border-subtle pt-2">
                              <Button size="sm" onClick={() => void handleApplyProposal(run.id)}>
                                采纳并应用
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => void handleRejectProposal(run.id)}
                              >
                                驳回提案
                              </Button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </CardContent>
            </Card>

            {/* 版本历史、对比 Diff 与回滚 */}
            <Card>
              <CardHeader>
                <CardTitle>策略版本历史与一键回滚</CardTitle>
                <CardDescription>支持对比任意历史版本与当前生效策略的字段差异</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-3 text-xs">
                <div className="flex flex-col gap-2">
                  {strategies.map((strat) => (
                    <div
                      key={strat.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated px-3 py-2"
                    >
                      <div className="min-w-0 flex-1 basis-48">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="break-words font-semibold text-ink-primary">
                            v{strat.version} · {strat.name}
                          </span>
                          {strat.isActive && <Badge tone="good">生效中</Badge>}
                        </div>
                        <div className="break-words text-[11px] text-ink-muted">
                          {strat.changeSummary}
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-1">
                        {!strat.isActive && (
                          <>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => setCompareVersionId(strat.id)}
                            >
                              对比 Diff
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => void handleRollbackStrategy(strat.id)}
                            >
                              <RotateCcw className="h-3 w-3" />
                              <span>回滚</span>
                            </Button>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                {compareStrategy && activeStrategy && (
                  <div className="rounded-[var(--radius-control)] border border-border-subtle bg-surface-canvas p-3">
                    <div className="mb-1.5 font-semibold text-ink-primary">
                      版本差异：v{compareStrategy.version} → v{activeStrategy.version}
                    </div>
                    {strategyDiff.length === 0 ? (
                      <p className="text-ink-muted">两版本参数完全一致</p>
                    ) : (
                      <ul className="flex flex-col gap-1">
                        {strategyDiff.map((d) => (
                          <li key={d.path} className="font-mono text-[11px] text-ink-secondary">
                            {d.label}: {JSON.stringify(d.before)} → {JSON.stringify(d.after)}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}

                <details className="rounded-[var(--radius-control)] border border-border-subtle bg-surface-panel p-3">
                  <summary className="cursor-pointer font-semibold text-ink-primary">
                    <Shield className="mr-1 inline h-3.5 w-3.5 text-accent-primary" />
                    六条不可篡改古典铁律（受内核强校验保护）
                  </summary>
                  <ul className="mt-2 list-disc space-y-1 pl-4 text-ink-secondary">
                    {IMMUTABLE_LAWS.map((law, i) => (
                      <li key={i}>{law}</li>
                    ))}
                  </ul>
                </details>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* Tab 2: 四套主题外观切换器（零硬编码颜色，纯 data-theme 实时预览色板） */}
        <TabsContent value="appearance">
          <Card>
            <CardHeader>
              <CardTitle>主题皮肤（四套正统与极简语义配色）</CardTitle>
              <CardDescription>
                即时生效并持久化到本地偏好，所有排盘 SVG、卦线与卡片自动随语义令牌切换
              </CardDescription>
            </CardHeader>
            <CardContent className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
              {themes.map((item) => {
                const selected = theme === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-theme-card={item.id}
                    aria-pressed={selected}
                    onClick={() => setTheme(item.id as ThemeId)}
                    className={`flex flex-col gap-3 rounded-[var(--radius-panel)] border p-4 text-left transition-colors cursor-pointer ${
                      selected
                        ? 'border-accent-primary-border bg-accent-primary-soft shadow-subtle'
                        : 'border-border-subtle bg-surface-panel hover:border-border-strong'
                    }`}
                  >
                    {/* 嵌套 data-theme 实时色板预览（严格零硬编码十六进制色值） */}
                    <div
                      data-theme={item.id}
                      className="flex flex-col gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-canvas p-3 text-ink-primary"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-serif text-xs font-bold text-ink-primary">
                          乾为天 · 卦盘预览
                        </span>
                        <span className="rounded-full bg-accent-primary-solid px-2 py-0.5 text-[10px] text-accent-primary-fg">
                          世爻
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <span className="h-3 flex-1 rounded-sm bg-ink-primary" />
                        <span className="h-3 w-8 rounded-sm bg-accent-primary-solid" />
                        <span className="h-3 w-8 rounded-sm bg-accent-secondary" />
                        <span className="h-3 w-6 rounded-sm bg-accent-jade" />
                        <span className="h-3 w-6 rounded-sm bg-accent-ochre" />
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="font-serif text-sm font-bold text-ink-primary">
                          {item.name}
                        </div>
                        <div className="text-xs text-ink-muted">{item.description}</div>
                      </div>
                      {selected && (
                        <Badge tone="accent">
                          <Check className="h-3 w-3" />
                          <span>当前</span>
                        </Badge>
                      )}
                    </div>
                  </button>
                );
              })}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 3: AI 服务与托管渠道配置 */}
        <TabsContent value="ai" className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>已配置的 AI 渠道（含托管与私有）</CardTitle>
              <CardDescription>
                当前激活：{aiStatus?.name ?? '本地古典理法引擎'}（{aiStatus?.model ?? 'local-rule'}）
                {aiStatus?.managedQuota?.dailyLimit
                  ? ` · 托管日配额剩余 ${aiStatus.managedQuota.remaining ?? 0}/${aiStatus.managedQuota.dailyLimit}`
                  : ''}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-2.5">
              {aiConfigs.map((cfg) => (
                <div
                  key={cfg.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-3 text-xs"
                >
                  <div className="min-w-0 flex-1 basis-40">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-ink-primary">{cfg.name}</span>
                      <Badge tone="neutral">{cfg.provider}</Badge>
                      {cfg.isManaged && <Badge tone="info">站点托管</Badge>}
                      {cfg.isActive && <Badge tone="good">使用中</Badge>}
                    </div>
                    <div className="mt-0.5 break-words font-mono text-[11px] text-ink-muted">
                      {cfg.model || '默认模型'} · 推理强度：{cfg.reasoningEffort}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    {!cfg.isActive && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={async () => {
                          await host.storage.activateAiConfig(cfg.id);
                          toast({ title: `已切换 AI 渠道为 ${cfg.name}`, tone: 'good' });
                          await loadAll();
                        }}
                      >
                        启用
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" onClick={() => void handleTestAi(cfg)}>
                      测速
                    </Button>
                    {!cfg.readOnly && cfg.provider !== 'local-rule' && (
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`删除 AI 配置 ${cfg.name}`}
                        onClick={async () => {
                          await host.storage.deleteAiConfig(cfg.id);
                          await loadAll();
                        }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>新增私有 AI 渠道</CardTitle>
              <CardDescription>
                密钥仅在本地或经服务器 AES-256-GCM 密库保护，前端绝不回显明文
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3 text-xs">
              <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <label htmlFor="ai-provider" className="text-ink-secondary">
                    服务商预设
                  </label>
                  <Select
                    value={aiProvider}
                    onValueChange={(v) => handleSelectProviderPreset(v as AiProvider)}
                  >
                    <SelectTrigger id="ai-provider" aria-label="服务商预设" className="h-9 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {AI_PROVIDER_PRESETS.map((p) => (
                        <SelectItem key={p.provider} value={p.provider}>
                          {p.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="ai-name" className="text-ink-secondary">
                    配置名称
                  </label>
                  <Input
                    id="ai-name"
                    value={aiName}
                    onChange={(e) => setAiName(e.target.value)}
                    placeholder="如：主力 DeepSeek"
                  />
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="ai-baseurl" className="text-ink-secondary">
                  Base URL
                </label>
                <Input
                  id="ai-baseurl"
                  value={aiBaseUrl}
                  onChange={(e) => setAiBaseUrl(e.target.value)}
                  placeholder={currentAiPreset.defaultBaseUrl}
                />
              </div>

              <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label htmlFor="ai-model" className="text-ink-secondary">
                      模型名称
                    </label>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={fetchingModels || aiProvider === 'local-rule'}
                      onClick={() => void handleFetchModels()}
                      className="h-6 shrink-0 px-2 text-[11px]"
                    >
                      <RefreshCw className={`h-3 w-3 ${fetchingModels ? 'animate-spin' : ''}`} />
                      <span>{fetchingModels ? '拉取中…' : '拉取模型列表'}</span>
                    </Button>
                  </div>
                  <Input
                    id="ai-model"
                    value={aiModel}
                    onChange={(e) => setAiModel(e.target.value)}
                    placeholder={currentAiPreset.defaultModel}
                  />
                  {fetchedModels.length > 0 && (
                    <div className="flex flex-col gap-1 pt-1">
                      <div className="flex items-center gap-1.5">
                        <Badge tone={fetchedModelsSource === 'remote' ? 'good' : 'warn'}>
                          {fetchedModelsSource === 'remote'
                            ? `远端已拉取 ${fetchedModels.length} 个`
                            : `预设推荐 ${fetchedModels.length} 个`}
                        </Badge>
                      </div>
                      <Select
                        value={fetchedModels.includes(aiModel) ? aiModel : fetchedModels[0]}
                        onValueChange={(v) => setAiModel(v)}
                      >
                        <SelectTrigger aria-label="从拉取结果选择模型" className="h-8 text-xs">
                          <SelectValue placeholder="选择可用模型…" />
                        </SelectTrigger>
                        <SelectContent>
                          {fetchedModels.map((m) => (
                            <SelectItem key={m} value={m}>
                              {m}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="ai-reasoning" className="text-ink-secondary">
                    推理深度（Reasoning Effort）
                  </label>
                  <Select
                    value={aiReasoning}
                    onValueChange={(v) => setAiReasoning(v as ReasoningEffort)}
                  >
                    <SelectTrigger id="ai-reasoning" aria-label="推理深度（Reasoning Effort）" className="h-9 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="auto">自动（auto）</SelectItem>
                      <SelectItem value="off">关闭（off）</SelectItem>
                      <SelectItem value="low">轻量（low）</SelectItem>
                      <SelectItem value="medium">均衡（medium）</SelectItem>
                      <SelectItem value="high">深度（high）</SelectItem>
                      <SelectItem value="max">极限（max）</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <label htmlFor="ai-key" className="text-ink-secondary">
                    API Key
                  </label>
                  <Input
                    id="ai-key"
                    type="password"
                    value={aiApiKey}
                    onChange={(e) => setAiApiKey(e.target.value)}
                    placeholder="sk-..."
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="ai-ctx" className="text-ink-secondary">
                    上下文窗口（Tokens）
                  </label>
                  <Input
                    id="ai-ctx"
                    type="number"
                    value={aiContextWindow}
                    onChange={(e) => setAiContextWindow(e.target.value)}
                  />
                </div>
              </div>

              <div className="flex flex-wrap gap-2 pt-1">
                <Button size="sm" onClick={handleSaveAiConfig}>
                  保存并激活
                </Button>
                <Button size="sm" variant="outline" onClick={() => void handleTestAi()}>
                  测试连通性
                </Button>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 4: 账号资料、8 款古典预设头像与 160x160 Canvas 上传 */}
        <TabsContent value="account" className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>个人资料与古典印章头像</CardTitle>
              <CardDescription>
                支持 8 款内置易学意象头像或上传本地图片自动居中裁切为 160×160
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4 text-xs">
              <div className="flex flex-wrap items-center gap-3 sm:gap-4">
                {activePreset ? (
                  <div
                    className={`flex h-16 w-16 items-center justify-center rounded-full border-2 font-serif text-2xl font-bold ${activePreset.surfaceClass} ${activePreset.inkClass} ${activePreset.borderClass}`}
                  >
                    {activePreset.glyph}
                  </div>
                ) : avatarUrl ? (
                  <img
                    src={avatarUrl}
                    alt="当前头像"
                    className="h-16 w-16 rounded-full border-2 border-border-strong object-cover"
                  />
                ) : null}
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <Button
                    size="sm"
                    variant="outline"
                    className="self-start whitespace-normal text-left"
                    onClick={() => avatarFileRef.current?.click()}
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>上传本地图片（160×160）</span>
                  </Button>
                  <input
                    ref={avatarFileRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleAvatarUpload(f);
                      e.target.value = '';
                    }}
                  />
                  <span className="text-[11px] text-ink-muted">仅接受 PNG/JPEG/WebP，禁止外链与 SVG</span>
                </div>
              </div>

              <div className="grid grid-cols-4 gap-2" aria-label="古典预设头像">
                {AVATAR_PRESETS.map((preset) => {
                  const isPicked = avatarUrl === preset.value;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      data-avatar-preset={preset.id}
                      aria-pressed={isPicked}
                      onClick={() => setAvatarUrl(preset.value)}
                      className={`flex flex-col items-center gap-1 rounded-[var(--radius-control)] border p-2 cursor-pointer ${
                        isPicked
                          ? 'border-accent-primary-border bg-accent-primary-soft'
                          : 'border-border-subtle bg-surface-elevated hover:border-border-strong'
                      }`}
                    >
                      <span
                        className={`flex h-9 w-9 items-center justify-center rounded-full border font-serif text-base font-bold ${preset.surfaceClass} ${preset.inkClass} ${preset.borderClass}`}
                      >
                        {preset.glyph}
                      </span>
                      <span className="text-[11px] text-ink-secondary">{preset.label}</span>
                    </button>
                  );
                })}
              </div>

              <div className="grid min-w-0 grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <label htmlFor="profile-displayname" className="text-ink-secondary">
                    显示昵称
                  </label>
                  <Input
                    id="profile-displayname"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="易学研习者"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="profile-email" className="text-ink-secondary">
                    绑定邮箱
                  </label>
                  <Input
                    id="profile-email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="optional@example.com"
                  />
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="profile-bio" className="text-ink-secondary">
                  个人简介
                </label>
                <Textarea
                  id="profile-bio"
                  rows={2}
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                />
              </div>

              <Button size="sm" className="self-start" onClick={handleSaveProfile}>
                保存资料
              </Button>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>账号状态与登录设备</CardTitle>
              <CardDescription>
                {authState.user
                  ? `已登录：${authState.user.username}（角色：${authState.user.role}）`
                  : authState.connected
                    ? `已连接服务器 ${authState.serverUrl ?? ''}（当前未登录，登录后可同步数据或进入管理后台）`
                    : '当前为纯离线本地使用模式，连接自建服务器后可启用跨设备账号同步'}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3 text-xs">
              {authState.connected && !authState.user && onOpenAuth && (
                <Button size="sm" className="self-start" onClick={onOpenAuth}>
                  <LogIn className="h-3.5 w-3.5" />
                  <span>登录 / 注册账号</span>
                </Button>
              )}
              {sessions.length === 0 ? (
                <p className="text-ink-muted">暂无其他在线设备会话记录</p>
              ) : (
                sessions.map((s) => (
                  <div
                    key={s.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-2.5"
                  >
                    <div className="min-w-0 flex-1 basis-40">
                      <div className="font-semibold text-ink-primary">
                        {s.deviceLabel || '浏览器会话'} {s.isCurrent && <Badge tone="good">本机</Badge>}
                      </div>
                      <div className="break-all font-mono text-[11px] text-ink-muted">
                        IP: {s.ip} · 活跃: {s.lastSeenAt.slice(0, 16)}
                      </div>
                    </div>
                    {!s.isCurrent && (
                      <Button
                        size="sm"
                        variant="danger"
                        className="shrink-0"
                        onClick={async () => {
                          await host.apiClient.revokeSession(s.id);
                          await loadAll();
                        }}
                      >
                        注销
                      </Button>
                    )}
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 5: 多通道同步中心（Server Sync v3 / WebDAV / S3 E2EE / .yijing） */}
        <TabsContent value="sync" className="flex flex-col gap-4">
          <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
            {/* 通道 A：自建服务器 Sync v3 */}
            <Card>
              <CardHeader>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle>自建服务器同步（Sync Protocol v3）</CardTitle>
                  <Badge tone={syncStatus?.serverUrl ? 'good' : 'neutral'}>
                    {syncStatus?.serverUrl ? `游标 #${syncStatus.cursor}` : '未连接'}
                  </Badge>
                </div>
                <CardDescription>
                  支持单调 syncSeq 增量游标、变更预检与三选一（保留本地 / 云端 / 双留）冲突裁决
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-3 text-xs">
                <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
                  <Input
                    aria-label="自建服务器地址"
                    className="min-w-0 flex-1"
                    value={serverUrlInput}
                    onChange={(e) => setServerUrlInput(e.target.value)}
                    placeholder="https://yijing.example.com（留空切回纯离线）"
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={handleConnectServer}
                    className="w-full shrink-0 sm:w-auto"
                  >
                    应用
                  </Button>
                </div>
                <div className="flex items-center justify-between gap-3 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated px-3 py-2">
                  <div className="min-w-0">
                    <div className="font-medium text-ink-primary">登录后自动同步</div>
                    <div className="text-[11px] text-ink-muted">
                      开启后登录即拉取，本地修改 1.5 秒防抖自动同步；关闭后仅手动点击同步
                    </div>
                  </div>
                  <Switch
                    aria-label="登录后自动同步"
                    checked={syncStatus?.autoSyncEnabled !== false}
                    onCheckedChange={(checked) => void handleToggleAutoSync(checked)}
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" onClick={handlePreflightSync} disabled={!syncStatus?.serverUrl}>
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>同步预检与冲突预览</span>
                  </Button>
                  {syncStatus?.lastSyncedAt && (
                    <span className="font-mono text-[11px] text-ink-muted">
                      上次同步：{syncStatus.lastSyncedAt.slice(0, 19).replace('T', ' ')}
                    </span>
                  )}
                </div>
              </CardContent>
            </Card>

            {/* 通道 B：WebDAV / S3 E2EE 个人云 */}
            <Card>
              <CardHeader>
                <CardTitle>个人云端到端加密同步（WebDAV / S3）</CardTitle>
                <CardDescription>
                  本地 AES-GCM + PBKDF2 加密后上传至自有网盘或对象存储，零第三方明文暴露
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-2.5 text-xs">
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant={cloudProvider === 'webdav' ? 'primary' : 'outline'}
                    onClick={() => setCloudProvider('webdav')}
                  >
                    WebDAV
                  </Button>
                  <Button
                    size="sm"
                    variant={cloudProvider === 's3' ? 'primary' : 'outline'}
                    onClick={() => setCloudProvider('s3')}
                  >
                    S3 兼容对象存储
                  </Button>
                </div>
                <Input
                  aria-label="云同步端点 URL"
                  value={cloudEndpoint}
                  onChange={(e) => setCloudEndpoint(e.target.value)}
                  placeholder={cloudProvider === 'webdav' ? 'https://dav.example.com' : 'https://s3.example.com'}
                />
                <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                  <Input
                    aria-label={cloudProvider === 'webdav' ? 'WebDAV 用户名' : 'Access Key ID'}
                    value={cloudUserOrKey}
                    onChange={(e) => setCloudUserOrKey(e.target.value)}
                    placeholder={cloudProvider === 'webdav' ? '用户名' : 'Access Key ID'}
                  />
                  <Input
                    aria-label={cloudProvider === 'webdav' ? 'WebDAV 密码' : 'Secret Access Key'}
                    type="password"
                    value={cloudSecret}
                    onChange={(e) => setCloudSecret(e.target.value)}
                    placeholder={cloudProvider === 'webdav' ? '密码 / 应用专用口令' : 'Secret Access Key'}
                  />
                </div>
                <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                  <Input
                    aria-label={cloudProvider === 'webdav' ? '远端目录' : 'Bucket 名称'}
                    value={cloudBucketOrPath}
                    onChange={(e) => setCloudBucketOrPath(e.target.value)}
                    placeholder={cloudProvider === 'webdav' ? '/yijing-sync' : 'my-yijing-bucket'}
                  />
                  {cloudProvider === 's3' ? (
                    <Input
                      aria-label="S3 Region"
                      value={cloudRegion}
                      onChange={(e) => setCloudRegion(e.target.value)}
                      placeholder="auto / us-east-1"
                    />
                  ) : (
                    <Input
                      aria-label="E2EE 加密口令"
                      type="password"
                      value={cloudPassphrase}
                      onChange={(e) => setCloudPassphrase(e.target.value)}
                      placeholder="端到端加密口令"
                    />
                  )}
                </div>
                {cloudProvider === 's3' && (
                  <Input
                    aria-label="E2EE 加密口令"
                    type="password"
                    value={cloudPassphrase}
                    onChange={(e) => setCloudPassphrase(e.target.value)}
                    placeholder="端到端加密口令"
                  />
                )}
                <div className="flex flex-wrap gap-2 pt-1">
                  <Button size="sm" variant="outline" onClick={handleSaveCloudTarget}>
                    保存云端配置
                  </Button>
                  <Button size="sm" onClick={handleRunCloudSync}>
                    立即 E2EE 同步
                  </Button>
                </div>
              </CardContent>
            </Card>
          </div>

          {/* 通道 C：.yijing 便携离线档案 */}
          <Card>
            <CardHeader>
              <CardTitle>便携离线档案（.yijing v2 & v1.4.3 兼容）</CardTitle>
              <CardDescription>无需任何服务器即可跨设备完整迁移卦录、验卦、AI 对话与策略历史</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap items-center gap-2">
              <Button size="sm" onClick={handleExportArchive}>
                <FileDown className="h-3.5 w-3.5" />
                <span>导出完整 .yijing 备份</span>
              </Button>
              <Button size="sm" variant="outline" onClick={() => archiveFileRef.current?.click()}>
                <FileUp className="h-3.5 w-3.5" />
                <span>导入 .yijing / v1.4.3 JSON</span>
              </Button>
              <input
                ref={archiveFileRef}
                type="file"
                accept=".yijing,.json,application/json"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleImportArchive(f);
                  e.target.value = '';
                }}
              />
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 6: 关于与典籍（严格零 CLI、零 Agent Skill 安装器 UI，仅保留静态文档外链） */}
        <TabsContent value="about" className="flex flex-col gap-4">
          <Card>
            <CardHeader>
              <CardTitle>关于易道卷宗 v{host.appVersion}</CardTitle>
              <CardDescription>
                跨平台正统易学排盘与典籍研习工作台（京房纳甲六爻 · 梅花易数 · 周易古筮）
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="accent">运行终端：{host.platform.toUpperCase()}</Badge>
                <Badge tone={authState.connected ? 'good' : 'neutral'}>
                  连接模式：
                  {authState.connected
                    ? `在线协作模式${authState.serverUrl ? `（${authState.serverUrl}）` : ''}`
                    : '纯离线本地优先模式'}
                </Badge>
                <Badge tone="info">软件版本：v{host.appVersion}</Badge>
              </div>
              <p className="leading-relaxed text-ink-secondary">
                本软件坚持纯粹典籍研习与理性决策辅助定位：核心天文历法、六十四卦经传、三派排盘引擎均在端侧确定性运行，
                支持全离线隐私留存或通过自建服务器、WebDAV、S3 端到端加密同步。
              </p>
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <a
                  href={GITHUB_REPO_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated px-3 py-1.5 font-medium text-ink-primary transition-colors hover:border-border-strong hover:text-accent-primary"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>本项目开源仓库（GitHub）</span>
                </a>
                <a
                  href={GITHUB_SKILLS_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated px-3 py-1.5 font-medium text-ink-primary transition-colors hover:border-border-strong hover:text-accent-secondary"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>独立易学 Skills 仓库（GitHub）</span>
                </a>
                <a
                  href={GITHUB_DOCS_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 self-center font-medium text-accent-secondary hover:underline"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>查阅 GitHub 在线使用文档与开源说明</span>
                </a>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>核心参考文献与三派古籍底座</CardTitle>
            </CardHeader>
            <CardContent className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2 text-xs">
              {META.classics.map((book) => (
                <div
                  key={book.title}
                  className="rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-serif font-bold text-ink-primary">{book.title}</span>
                    <Badge tone="neutral">{book.tradition}</Badge>
                  </div>
                  <div className="mt-0.5 text-[11px] text-ink-muted">{book.author}</div>
                  <p className="mt-1 text-ink-secondary">{book.role}</p>
                </div>
              ))}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Sync v3 冲突预览与裁决弹窗 */}
      <Dialog open={conflictModalOpen} onOpenChange={setConflictModalOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>服务器同步预检与冲突裁决</DialogTitle>
            <DialogDescription>
              待上传 {preflight?.toPushCount ?? 0} 项 · 待拉取 {preflight?.toPullCount ?? 0} 项 ·
              检测到 {preflight?.conflicts.length ?? 0} 项冲突
            </DialogDescription>
          </DialogHeader>

          <div className="flex max-h-72 flex-col gap-2 overflow-y-auto text-xs">
            {!preflight || preflight.conflicts.length === 0 ? (
              <p className="rounded-[var(--radius-control)] border border-accent-jade-border bg-accent-jade-soft p-3 text-accent-jade">
                未发现数据冲突，可直接安全执行双向增量合并。
              </p>
            ) : (
              preflight.conflicts.map((conflict) => {
                const mapKey = `${conflict.entity}:${conflict.key}`;
                const chosen = conflictDecisions[mapKey] ?? 'both';
                return (
                  <div
                    key={mapKey}
                    className="flex flex-col gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="min-w-0 break-all font-mono font-semibold text-ink-primary">
                        [{conflict.entity}] {conflict.key}
                      </span>
                      <Badge tone="warn">冲突</Badge>
                    </div>
                    <div className="break-words text-[11px] text-ink-muted">
                      本地更新：{conflict.local.updatedAt.slice(0, 19)} ｜ 云端更新：
                      {conflict.cloud.updatedAt.slice(0, 19)}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {(['local', 'cloud', 'both'] as SyncConflictDecision[]).map((dec) => (
                        <Button
                          key={dec}
                          size="sm"
                          variant={chosen === dec ? 'primary' : 'outline'}
                          onClick={() =>
                            setConflictDecisions((prev) => ({ ...prev, [mapKey]: dec }))
                          }
                        >
                          {dec === 'local' ? '保留本地' : dec === 'cloud' ? '采用云端' : '双份保留'}
                        </Button>
                      ))}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setConflictModalOpen(false)}>
              取消
            </Button>
            <Button onClick={handleConfirmServerSync}>确认执行同步</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 隐藏语义校验占位：确保三派枚举被类型使用 */}
      <span className="sr-only">{Object.values(SCHOOL_LABELS).join(' ')}</span>
    </div>
  );
}
