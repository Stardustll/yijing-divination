import type { AuthPolicy, ReadingRecord } from '@yijing/contracts';
import type { ChartResult } from '@yijing/core';
import {
  Badge,
  MobileBottomNav,
  ThemeProvider,
  ToastProvider,
  type MobileNavItem,
  type ThemeId
} from '@yijing/ui';
import {
  BookOpen,
  History,
  LayoutDashboard,
  Settings,
  ShieldAlert,
  Sparkles,
  X
} from 'lucide-react';
import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { CastView } from '../core-views/CastView';
import { LedgerView } from '../core-views/LedgerView';
import { LibraryView } from '../core-views/LibraryView';
import { SettingsStrategyView } from '../core-views/SettingsStrategyView';
import { WorkbenchView } from '../core-views/WorkbenchView';
import type { AppHostAdapter, HostAuthState, HostSyncStatus } from '../host/types';
import { ANNOUNCEMENT_LEVEL_TONE } from '../lib/labels';
import { AppSidebar, type AppSpaceId } from './AppSidebar';
import { GlobalCommandPalette } from './GlobalCommandPalette';
import { SiteAccessGate } from './SiteAccessGate';

// 严格按需动态加载管理后台：Rollup / Vite 将其拆分为独立异步 chunk，普通用户或离线用户永不下载！
const LazyAdminShell = lazy(() => import('../admin-views/AdminShell'));

/** YijingApp 跨平台应用总壳层属性。 */
export interface YijingAppProps {
  host: AppHostAdapter;
  defaultTheme?: ThemeId;
  initialSpace?: AppSpaceId;
}

const DEFAULT_OPEN_AUTH_POLICY: AuthPolicy = {
  registrationMode: 'open',
  allowUserInvite: true,
  userInviteQuota: 5,
  userInviteAutoApprove: true,
  requireEmailOnRegister: false,
  requireReasonOnApproval: false,
  requireLoginToAccess: false,
  allowAccessCode: false,
  accessCodeSessionHours: 24
};

function YijingAppInner({
  host,
  initialSpace = 'cast'
}: {
  host: AppHostAdapter;
  initialSpace: AppSpaceId;
}) {
  const [activeSpace, setActiveSpace] = useState<AppSpaceId>(initialSpace);
  const [activeChart, setActiveChart] = useState<ChartResult | null>(null);
  const [libraryHexNumber, setLibraryHexNumber] = useState<number | null>(null);
  const [commandOpen, setCommandOpen] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [recentReadings, setRecentReadings] = useState<ReadingRecord[]>([]);
  const [dismissedAnnIds, setDismissedAnnIds] = useState<Set<string>>(new Set());

  const [authState, setAuthState] = useState<HostAuthState>({
    connected: false,
    serverUrl: null,
    policy: null,
    user: null,
    accessSession: null,
    announcements: []
  });
  const [syncStatus, setSyncStatus] = useState<HostSyncStatus | null>(null);
  const [authLoaded, setAuthLoaded] = useState(false);

  const refreshRecentReadings = useCallback(async () => {
    const res = await host.storage.listReadings({ limit: 30, sort: 'created_desc' });
    setRecentReadings(res.items);
  }, [host.storage]);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      host.apiClient.getAuthState(),
      host.syncBridge.getStatus(),
      host.storage.listReadings({ limit: 30, sort: 'created_desc' })
    ]).then(([auth, sync, readings]) => {
      if (cancelled) return;
      setAuthState(auth);
      setSyncStatus(sync);
      setRecentReadings(readings.items);
      setAuthLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, [host]);

  const isAdmin = authState.user?.role === 'admin';
  const gated =
    authLoaded &&
    Boolean(authState.policy?.requireLoginToAccess) &&
    !authState.user &&
    !authState.accessSession;

  // 若退出管理员身份，立即撤出 admin 视图
  useEffect(() => {
    if (activeSpace === 'admin' && !isAdmin) {
      setActiveSpace('cast');
    }
  }, [activeSpace, isAdmin]);

  const handleCastComplete = useCallback(
    (chart: ChartResult) => {
      setActiveChart(chart);
      setActiveSpace('workbench');
      void refreshRecentReadings();
    },
    [refreshRecentReadings]
  );

  const handleOpenReading = useCallback((chart: ChartResult) => {
    setActiveChart(chart);
    setActiveSpace('workbench');
  }, []);

  const handleOpenReadingById = useCallback(
    async (chartId: string) => {
      const detail = await host.storage.getReadingDetail(chartId);
      if (detail) {
        setActiveChart(detail.chart as unknown as ChartResult);
        setActiveSpace('workbench');
      }
    },
    [host.storage]
  );

  const handleOpenHexagram = useCallback((num: number) => {
    setLibraryHexNumber(num);
    setActiveSpace('library');
  }, []);

  const handleLogout = useCallback(async () => {
    const next = await host.apiClient.logout();
    setAuthState(next);
    if (activeSpace === 'admin') setActiveSpace('cast');
  }, [activeSpace, host.apiClient]);

  const handleSwitchOffline = useCallback(async () => {
    const nextSync = await host.syncBridge.setServerUrl(null);
    setSyncStatus(nextSync);
    const nextAuth = await host.apiClient.getAuthState();
    setAuthState(nextAuth);
  }, [host.apiClient, host.syncBridge]);

  const mobileNavItems = useMemo<MobileNavItem[]>(() => {
    const items: MobileNavItem[] = [
      { id: 'cast', label: '起卦', icon: <Sparkles className="h-4 w-4" /> },
      { id: 'workbench', label: '工作台', icon: <LayoutDashboard className="h-4 w-4" /> },
      { id: 'ledger', label: '卦录', icon: <History className="h-4 w-4" /> },
      { id: 'library', label: '典籍', icon: <BookOpen className="h-4 w-4" /> },
      { id: 'settings', label: '设置', icon: <Settings className="h-4 w-4" /> }
    ];
    if (isAdmin) {
      items.push({ id: 'admin', label: '管理', icon: <ShieldAlert className="h-4 w-4" /> });
    }
    return items;
  }, [isAdmin]);

  if (gated && authState.policy) {
    return (
      <SiteAccessGate
        host={host}
        policy={authState.policy}
        serverUrl={authState.serverUrl}
        onAuthenticated={(next) => {
          setAuthState(next);
          void refreshRecentReadings();
        }}
        onSwitchOffline={() => void handleSwitchOffline()}
      />
    );
  }

  const visibleAnnouncements = (authState.announcements ?? []).filter(
    (ann) => ann.effectiveStatus === 'active' && !dismissedAnnIds.has(ann.id)
  );

  return (
    <div className="flex h-screen w-full overflow-hidden bg-surface-canvas text-ink-primary">
      <AppSidebar
        activeSpace={activeSpace}
        onSelectSpace={setActiveSpace}
        onOpenCommandPalette={() => setCommandOpen(true)}
        authState={authState}
        syncStatus={syncStatus}
        onLogout={() => void handleLogout()}
        onOpenAuth={() => setAuthModalOpen(true)}
        windowControls={host.windowControls}
      />

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* 站点公告横幅（仅当在线服务端推送有效公告时渲染） */}
        {visibleAnnouncements.length > 0 && (
          <div className="flex flex-col gap-1 border-b border-border-subtle bg-surface-elevated px-4 py-2 text-xs">
            {visibleAnnouncements.map((ann) => (
              <div key={ann.id} className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Badge tone={ANNOUNCEMENT_LEVEL_TONE[ann.level]}>{ann.title || '公告'}</Badge>
                  <span className="text-ink-primary">{ann.content}</span>
                </div>
                {ann.dismissible && (
                  <button
                    type="button"
                    aria-label="关闭公告"
                    onClick={() => setDismissedAnnIds((prev) => new Set(prev).add(ann.id))}
                    className="text-ink-muted hover:text-ink-primary cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        <main className="min-h-0 flex-1 overflow-auto">
          {activeSpace === 'cast' && <CastView host={host} onCastComplete={handleCastComplete} />}
          {activeSpace === 'workbench' && (
            <WorkbenchView
              host={host}
              chart={activeChart}
              onGoCast={() => setActiveSpace('cast')}
              onVerificationSaved={() => void refreshRecentReadings()}
            />
          )}
          {activeSpace === 'ledger' && (
            <LedgerView host={host} onOpenReading={handleOpenReading} />
          )}
          {activeSpace === 'library' && <LibraryView initialHexagramNumber={libraryHexNumber} />}
          {activeSpace === 'settings' && (
            <SettingsStrategyView
              host={host}
              authState={authState}
              onAuthChange={setAuthState}
              onSyncStatusChange={setSyncStatus}
              onOpenAuth={() => setAuthModalOpen(true)}
            />
          )}
          {activeSpace === 'admin' && isAdmin && (
            <Suspense
              fallback={
                <div className="p-8 text-center text-sm text-ink-muted">正在按需加载管理中心模块…</div>
              }
            >
              <LazyAdminShell adminApi={host.apiClient.admin} />
            </Suspense>
          )}
        </main>

        {/* < 768px 移动端底部导航栏 */}
        <div className="md:hidden">
          <MobileBottomNav
            items={mobileNavItems}
            activeId={activeSpace}
            onSelect={(id) => setActiveSpace(id as AppSpaceId)}
          />
        </div>
      </div>

      <GlobalCommandPalette
        open={commandOpen}
        onOpenChange={setCommandOpen}
        readings={recentReadings}
        isAdmin={isAdmin}
        onNavigateSpace={setActiveSpace}
        onOpenReadingById={(id) => void handleOpenReadingById(id)}
        onOpenHexagram={handleOpenHexagram}
      />

      {authModalOpen && authState.connected && (
        <SiteAccessGate
          host={host}
          policy={authState.policy ?? DEFAULT_OPEN_AUTH_POLICY}
          serverUrl={authState.serverUrl}
          onAuthenticated={(next) => {
            setAuthState(next);
            setAuthModalOpen(false);
            void host.syncBridge.getStatus().then(setSyncStatus);
            void refreshRecentReadings();
          }}
          onDismiss={() => setAuthModalOpen(false)}
        />
      )}
    </div>
  );
}

/**
 * 跨平台易道卷宗应用主入口组件：Web、Desktop (Tauri 2) 与 Mobile (Capacitor 7)
 * 均通过注入各自的 `AppHostAdapter` 挂载同一 `<YijingApp host={...} />`。
 *
 * @param props 宿主适配器、默认主题与初始激活空间
 * @returns 含主题与轻提示上下文的完整应用根节点
 */
export function YijingApp({ host, defaultTheme = 'xuanzhi', initialSpace = 'cast' }: YijingAppProps) {
  return (
    <ThemeProvider defaultTheme={defaultTheme}>
      <ToastProvider>
        <YijingAppInner host={host} initialSpace={initialSpace} />
      </ToastProvider>
    </ThemeProvider>
  );
}
