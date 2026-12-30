import { DEFAULT_STRATEGY_CONFIG } from '@yijing/core';
import type {
  AiConfigRecord,
  AiStatus,
  OptimizationRunRecord,
  SessionRecord,
  StrategyConfig,
  StrategyProfileRecord,
  VerificationAnalytics
} from '@yijing/contracts';
import { Tabs, TabsList, TabsTrigger } from '@yijing/ui';
import { Cloud, Info, KeyRound, Palette, Sliders, User as UserIcon } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { AppHostAdapter, HostAuthState, HostSyncStatus } from '../host/types';
import { SCHOOL_LABELS } from '../lib/labels';
import { AboutTab } from './settings/AboutTab';
import { AccountTab } from './settings/AccountTab';
import { AiConfigTab } from './settings/AiConfigTab';
import { AppearanceTab } from './settings/AppearanceTab';
import { StrategyTab } from './settings/StrategyTab';
import { SyncTab } from './settings/SyncTab';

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

/**
 * 综合设置与个人策略进化视图壳层：拆分为 6 个内聚标签页组件（严禁从 `index.ts` 或 `AppSidebar` 静态引入以保持独立异步分包）。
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
  const [internalTab, setInternalTab] = useState<SettingsTabValue>(defaultTab);
  const currentTab = activeTab ?? internalTab;
  const setTab = (next: SettingsTabValue) => {
    if (activeTab === undefined) setInternalTab(next);
    onTabChange?.(next);
  };

  const [analytics, setAnalytics] = useState<VerificationAnalytics | null>(null);
  const [strategies, setStrategies] = useState<StrategyProfileRecord[]>([]);
  const [optimizations, setOptimizations] = useState<OptimizationRunRecord[]>([]);
  const [compareVersionId, setCompareVersionId] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState<StrategyConfig>(() =>
    structuredClone(DEFAULT_STRATEGY_CONFIG)
  );
  const [editStrategyName, setEditStrategyName] = useState('');
  const [editGuidelinesText, setEditGuidelinesText] = useState('');

  const [aiConfigs, setAiConfigs] = useState<AiConfigRecord[]>([]);
  const [aiStatus, setAiStatus] = useState<AiStatus | null>(null);
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [syncStatus, setSyncStatus] = useState<HostSyncStatus | null>(null);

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
    onSyncStatusChange?.(sync);

    const activeStrat = strats.find((s) => s.isActive) ?? strats[0];
    if (activeStrat) {
      setEditDraft(structuredClone(activeStrat.config));
      setEditGuidelinesText(
        activeStrat.config.aiReadingStyle.customGuidelines.map((g) => g.rule).join('\n')
      );
      setEditStrategyName(`调优策略 v${strats.length + 1}`);
      if (strats.length > 1) {
        const other = strats.find((s) => s.id !== activeStrat.id);
        if (other) {
          setCompareVersionId((prev) => (prev === null ? other.id : prev));
        }
      }
    }

    if (authState.user) {
      const sess = await host.apiClient.listSessions();
      setSessions(sess);
    }
  }, [authState.user, host.apiClient, host.storage, host.syncBridge, onSyncStatusChange]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSyncStatusChange = (next: HostSyncStatus) => {
    setSyncStatus(next);
    onSyncStatusChange?.(next);
  };

  return (
    <div className="mx-auto flex w-full max-w-6xl min-w-0 flex-col gap-3 p-3 sm:gap-4 sm:p-4 md:p-6">
      <header>
        <h1 className="font-serif text-2xl font-bold tracking-wide text-ink-primary">设置与策略中心</h1>
        <p className="mt-0.5 text-xs text-ink-muted">
          管理验卦准确率与个人策略版本、四套视觉主题、AI 渠道、账号资料及多通道离线/云端同步
        </p>
      </header>

      <Tabs
        value={currentTab}
        onValueChange={(v) => setTab(v as SettingsTabValue)}
        className="min-w-0"
      >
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

        <StrategyTab
          host={host}
          analytics={analytics}
          strategies={strategies}
          optimizations={optimizations}
          editDraft={editDraft}
          setEditDraft={setEditDraft}
          editStrategyName={editStrategyName}
          setEditStrategyName={setEditStrategyName}
          editGuidelinesText={editGuidelinesText}
          setEditGuidelinesText={setEditGuidelinesText}
          compareVersionId={compareVersionId}
          setCompareVersionId={setCompareVersionId}
          onOpenChart={onOpenChart}
          onReload={loadAll}
        />

        <AppearanceTab />

        <AiConfigTab
          host={host}
          aiConfigs={aiConfigs}
          aiStatus={aiStatus}
          onReload={loadAll}
        />

        <AccountTab
          host={host}
          authState={authState}
          sessions={sessions}
          onAuthChange={onAuthChange}
          onOpenAuth={onOpenAuth}
          onReload={loadAll}
        />

        <SyncTab
          host={host}
          syncStatus={syncStatus}
          onSyncStatusChange={handleSyncStatusChange}
          onAuthChange={onAuthChange}
          onReload={loadAll}
        />

        <AboutTab host={host} authState={authState} />
      </Tabs>

      {/* 隐藏语义校验占位：确保三派枚举被类型使用 */}
      <span className="sr-only">{Object.values(SCHOOL_LABELS).join(' ')}</span>
    </div>
  );
}
