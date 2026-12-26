import type { AuthPolicy, ReadingRecord } from '@yijing/contracts';
import type { ChartResult } from '@yijing/core';
import {
  Badge,
  Button,
  MobileBottomNav,
  Skeleton,
  ThemeProvider,
  ToastProvider,
  useTheme,
  useToast,
  type MobileNavItem,
  type ThemeId
} from '@yijing/ui';
import {
  BookOpen,
  History,
  LayoutDashboard,
  LogIn,
  Palette,
  Search,
  Settings,
  ShieldAlert,
  Sparkles,
  User as UserIcon,
  X
} from 'lucide-react';
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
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

type SettingsTabId = 'strategy' | 'appearance' | 'ai' | 'account' | 'sync' | 'about';

const VALID_SPACES: readonly AppSpaceId[] = ['cast', 'workbench', 'ledger', 'library', 'settings', 'admin'];
const VALID_SETTINGS_TABS: readonly SettingsTabId[] = [
  'strategy',
  'appearance',
  'ai',
  'account',
  'sync',
  'about'
];

interface ParsedHashRoute {
  space: AppSpaceId;
  chartId: string | null;
  hexNumber: number | null;
  settingsTab: SettingsTabId | null;
}

/**
 * 解析 URL hash 为内部导航目标（格式：`#cast`、`#workbench/<chartId>`、`#library/<num>`、`#settings/<tab>`、`#admin`）。
 */
function parseHashRoute(hash: string): ParsedHashRoute | null {
  const cleaned = hash.replace(/^#\/?/, '').trim();
  if (!cleaned) return null;
  const [seg0, seg1] = cleaned.split('/');
  if (!VALID_SPACES.includes(seg0 as AppSpaceId)) return null;
  const space = seg0 as AppSpaceId;
  if (space === 'workbench' && seg1) {
    return { space, chartId: decodeURIComponent(seg1), hexNumber: null, settingsTab: null };
  }
  if (space === 'library' && seg1) {
    const n = Number(seg1);
    return {
      space,
      chartId: null,
      hexNumber: Number.isInteger(n) && n >= 1 && n <= 64 ? n : null,
      settingsTab: null
    };
  }
  if (space === 'settings' && seg1 && VALID_SETTINGS_TABS.includes(seg1 as SettingsTabId)) {
    return { space, chartId: null, hexNumber: null, settingsTab: seg1 as SettingsTabId };
  }
  return { space, chartId: null, hexNumber: null, settingsTab: null };
}

function buildHashRoute(
  space: AppSpaceId,
  chartId: string | null,
  hexNumber: number | null,
  settingsTab: SettingsTabId
): string {
  if (space === 'workbench' && chartId) return `#workbench/${encodeURIComponent(chartId)}`;
  if (space === 'library' && hexNumber) return `#library/${hexNumber}`;
  if (space === 'settings') return `#settings/${settingsTab}`;
  return `#${space}`;
}

function YijingAppInner({
  host,
  initialSpace = 'cast'
}: {
  host: AppHostAdapter;
  initialSpace: AppSpaceId;
}) {
  const { toast } = useToast();
  const { cycleTheme, theme, themes } = useTheme();
  const initialHash = useMemo(
    () => (typeof window !== 'undefined' ? parseHashRoute(window.location.hash) : null),
    []
  );
  const [activeSpace, setActiveSpace] = useState<AppSpaceId>(initialHash?.space ?? initialSpace);
  const [activeChart, setActiveChart] = useState<ChartResult | null>(null);
  const [libraryHexNumber, setLibraryHexNumber] = useState<number | null>(
    initialHash?.hexNumber ?? null
  );
  const [settingsTab, setSettingsTab] = useState<SettingsTabId>(
    initialHash?.settingsTab ?? 'strategy'
  );
  const [commandOpen, setCommandOpen] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [recentReadings, setRecentReadings] = useState<ReadingRecord[]>([]);
  const [dismissedAnnIds, setDismissedAnnIds] = useState<Set<string>>(new Set());
  const [syncRevision, setSyncRevision] = useState(0);
  const autoSyncedOnBootRef = useRef(false);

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

  const runAutoSyncAfterAuth = useCallback(
    async (auth: HostAuthState, sync: HostSyncStatus | null) => {
      if (!auth.user || !auth.serverUrl || sync?.autoSyncEnabled === false) return;
      try {
        setSyncStatus((prev) => (prev ? { ...prev, state: 'syncing' } : prev));
        const res = await host.syncBridge.runServerSync();
        const nextSync = await host.syncBridge.getStatus();
        setSyncStatus(nextSync);
        setSyncRevision((v) => v + 1);
        void refreshRecentReadings();
        if (res.report.conflictCount > 0) {
          toast({
            title: `自动同步检测到 ${res.report.conflictCount} 处冲突`,
            description: '未静默覆盖数据，请前往「设置与策略 → 同步」手动裁决',
            tone: 'warn'
          });
        }
      } catch {
        const nextSync = await host.syncBridge.getStatus().catch(() => null);
        if (nextSync) setSyncStatus(nextSync);
      }
    },
    [host.syncBridge, refreshRecentReadings, toast]
  );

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
      if (initialHash?.space === 'workbench' && initialHash.chartId) {
        void host.storage.getReadingDetail(initialHash.chartId).then((detail) => {
          if (!cancelled && detail) {
            setActiveChart(detail.chart as unknown as ChartResult);
          }
        });
      }
      if (!autoSyncedOnBootRef.current && auth.user && auth.serverUrl && sync.autoSyncEnabled !== false) {
        autoSyncedOnBootRef.current = true;
        void runAutoSyncAfterAuth(auth, sync);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [host, initialHash, runAutoSyncAfterAuth]);

  // Hash 路由：状态变化同步写入 hash（若已一致则不触发重复导航）
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const targetHash = buildHashRoute(
      activeSpace,
      activeChart?.chartId ?? null,
      libraryHexNumber,
      settingsTab
    );
    if (window.location.hash !== targetHash) {
      try {
        window.history.replaceState(null, '', targetHash);
      } catch {
        window.location.hash = targetHash;
      }
    }
  }, [activeSpace, activeChart?.chartId, libraryHexNumber, settingsTab]);

  // Hash 路由：响应浏览器前进/后退
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onHashChange = () => {
      const parsed = parseHashRoute(window.location.hash);
      if (!parsed) return;
      setActiveSpace(parsed.space);
      if (parsed.settingsTab) setSettingsTab(parsed.settingsTab);
      if (parsed.space === 'library') {
        setLibraryHexNumber(parsed.hexNumber);
      }
      if (parsed.space === 'workbench' && parsed.chartId) {
        void host.storage.getReadingDetail(parsed.chartId).then((detail) => {
          if (detail) setActiveChart(detail.chart as unknown as ChartResult);
        });
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [host.storage]);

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
          void host.syncBridge.getStatus().then((sync) => {
            setSyncStatus(sync);
            void runAutoSyncAfterAuth(next, sync);
          });
        }}
        onSwitchOffline={() => void handleSwitchOffline()}
      />
    );
  }

  const visibleAnnouncements = (authState.announcements ?? []).filter(
    (ann) => ann.effectiveStatus === 'active' && !dismissedAnnIds.has(ann.id)
  );
  const currentThemeMeta = themes.find((t) => t.id === theme);
  const mobileSyncDotClass =
    syncStatus?.state === 'conflict'
      ? 'bg-status-warn'
      : syncStatus?.state === 'error'
        ? 'bg-status-danger'
        : syncStatus?.state === 'syncing'
          ? 'bg-accent-secondary animate-pulse'
          : syncStatus?.state === 'synced'
            ? 'bg-status-good'
            : syncStatus?.mode === 'server'
              ? 'bg-accent-secondary'
              : 'bg-ink-muted';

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
        {/* < 768px 移动端精简顶栏 */}
        <header
          aria-label="移动端顶部栏"
          className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border-subtle bg-surface-rail px-3 md:hidden"
        >
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-control)] bg-accent-primary-solid font-serif text-sm font-bold text-accent-primary-fg">
              易
            </div>
            <span className="truncate font-serif text-sm font-bold tracking-wide text-ink-primary">
              易道卷宗
            </span>
            <button
              type="button"
              aria-label={
                syncStatus?.state === 'conflict'
                  ? '同步存在冲突，点击处理'
                  : '打开同步设置'
              }
              onClick={() => {
                setSettingsTab('sync');
                setActiveSpace('settings');
              }}
              className="inline-flex h-6 items-center gap-1 rounded-full border border-border-subtle bg-surface-panel px-2 text-[10px] text-ink-secondary cursor-pointer"
            >
              <span className={`h-2 w-2 rounded-full ${mobileSyncDotClass}`} />
              <span>
                {syncStatus?.mode === 'offline'
                  ? '离线'
                  : syncStatus?.state === 'conflict'
                    ? '冲突'
                    : syncStatus?.state === 'syncing'
                      ? '同步中'
                      : syncStatus?.state === 'synced'
                        ? '已同步'
                        : '在线'}
              </span>
            </button>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <Button
              size="icon"
              variant="ghost"
              aria-label="打开快捷检索"
              onClick={() => setCommandOpen(true)}
              className="h-8 w-8"
            >
              <Search className="h-4 w-4" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              aria-label={`切换主题（当前：${currentThemeMeta?.name ?? theme}）`}
              onClick={cycleTheme}
              className="h-8 w-8"
            >
              <Palette className="h-4 w-4" />
            </Button>
            {authState.user ? (
              <button
                type="button"
                aria-label="打开账号设置"
                onClick={() => {
                  setSettingsTab('account');
                  setActiveSpace('settings');
                }}
                className="flex h-7 w-7 items-center justify-center rounded-full border border-border-strong bg-surface-elevated text-xs font-semibold text-ink-primary cursor-pointer"
              >
                {authState.user.displayName?.slice(0, 1) || <UserIcon className="h-3.5 w-3.5" />}
              </button>
            ) : authState.connected ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setAuthModalOpen(true)}
                className="h-7 gap-1 px-2 text-xs"
              >
                <LogIn className="h-3.5 w-3.5" />
                <span>登录</span>
              </Button>
            ) : null}
          </div>
        </header>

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
            <LedgerView
              host={host}
              onOpenReading={handleOpenReading}
              refreshKey={syncRevision}
            />
          )}
          {activeSpace === 'library' && (
            <LibraryView
              initialHexagramNumber={libraryHexNumber}
              onSelectHexagram={setLibraryHexNumber}
            />
          )}
          {activeSpace === 'settings' && (
            <SettingsStrategyView
              host={host}
              authState={authState}
              onAuthChange={setAuthState}
              onSyncStatusChange={setSyncStatus}
              onOpenAuth={() => setAuthModalOpen(true)}
              onOpenChart={(id) => void handleOpenReadingById(id)}
              activeTab={settingsTab}
              onTabChange={setSettingsTab}
            />
          )}
          {activeSpace === 'admin' && isAdmin && (
            <Suspense
              fallback={
                <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 p-6" aria-label="正在加载管理中心">
                  <Skeleton className="h-8 w-56" />
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <Skeleton className="h-20 w-full" />
                    <Skeleton className="h-20 w-full" />
                    <Skeleton className="h-20 w-full" />
                    <Skeleton className="h-20 w-full" />
                  </div>
                  <Skeleton className="h-64 w-full" />
                </div>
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
            void host.syncBridge.getStatus().then((sync) => {
              setSyncStatus(sync);
              void runAutoSyncAfterAuth(next, sync);
            });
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
