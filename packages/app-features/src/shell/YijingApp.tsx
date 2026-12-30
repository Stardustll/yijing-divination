import type { AuthPolicy, ReadingRecord } from '@yijing/contracts';
import type { ChartResult } from '@yijing/core';
import {
  Badge,
  Button,
  MobileBottomNav,
  Skeleton,
  ThemeProvider,
  ToastProvider,
  useToast,
  type HexagramLineTuple,
  type MobileNavItem,
  type ThemeId
} from '@yijing/ui';
import {
  BookOpen,
  History,
  LayoutDashboard,
  LogIn,
  Maximize2,
  Minus,
  Pin,
  PinOff,
  Search,
  Settings,
  ShieldAlert,
  Sparkles,
  User as UserIcon,
  X
} from 'lucide-react';
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CastView } from '../core-views/CastView';
import type { AppHostAdapter, HostAuthState, HostSyncStatus } from '../host/types';
import { ANNOUNCEMENT_LEVEL_TONE } from '../lib/labels';
import { AppSidebar, type AppSpaceId } from './AppSidebar';
import { SiteAccessGate } from './SiteAccessGate';
import { ThemePickerMenu } from './ThemePickerMenu';

// 严格按需动态加载管理后台：Rollup / Vite 将其拆分为独立异步 chunk，普通用户或离线用户永不下载！
const LazyAdminShell = lazy(() => import('../admin-views/AdminShell'));
// 非首屏核心视图按空间按需分包，避免首屏同步下载卦录/典籍/设置策略/工作台代码
const LazyLedgerView = lazy(() =>
  import('../core-views/LedgerView').then((m) => ({ default: m.LedgerView }))
);
const LazyLibraryView = lazy(() =>
  import('../core-views/LibraryView').then((m) => ({ default: m.LibraryView }))
);
const LazySettingsStrategyView = lazy(() =>
  import('../core-views/SettingsStrategyView').then((m) => ({ default: m.SettingsStrategyView }))
);
const LazyWorkbenchView = lazy(() =>
  import('../core-views/WorkbenchView').then((m) => ({ default: m.WorkbenchView }))
);
// 命令面板顶层读取 64 卦元数据且常驻挂载代价高，延迟到首次唤起时再加载并保持挂载
const LazyGlobalCommandPalette = lazy(() =>
  import('./GlobalCommandPalette').then((m) => ({ default: m.GlobalCommandPalette }))
);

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

/** Android 物理返回键读取的应用内历史可用性标记（挂在 documentElement.dataset）。 */
export const YIJING_APP_CAN_GO_BACK_DATASET = 'yijingCanGoBack';

/** 判断 YijingApp 当前是否存在可回退的应用内导航历史。 */
export function isYijingAppHistoryAvailable(): boolean {
  if (typeof document === 'undefined') return false;
  return document.documentElement.dataset[YIJING_APP_CAN_GO_BACK_DATASET] === 'true';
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
  const [paletteLoaded, setPaletteLoaded] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [windowPinned, setWindowPinned] = useState(false);
  const [recentReadings, setRecentReadings] = useState<ReadingRecord[]>([]);
  const [dueReminderCount, setDueReminderCount] = useState(0);
  const [presetLines, setPresetLines] = useState<{ lines: HexagramLineTuple; label: string } | null>(null);
  const [dismissedAnnIds, setDismissedAnnIds] = useState<Set<string>>(new Set());
  const [syncRevision, setSyncRevision] = useState(0);
  const autoSyncedOnBootRef = useRef(false);
  const mainScrollRef = useRef<HTMLElement | null>(null);
  const lastSyncedHashRef = useRef<string | null>(null);
  const lastHandledRawHashRef = useRef<string | null>(null);
  const pendingHistoryHashRef = useRef<string | null>(null);
  const historyStackRef = useRef<string[]>([]);
  const historyIndexRef = useRef(0);
  const routeEpochRef = useRef(0);

  // 最新渲染值引用，供 popstate / hashchange 监听读取
  const activeSpaceRef = useRef(activeSpace);
  activeSpaceRef.current = activeSpace;
  const activeChartIdRef = useRef(activeChart?.chartId ?? null);
  activeChartIdRef.current = activeChart?.chartId ?? null;
  const libraryHexNumberRef = useRef(libraryHexNumber);
  libraryHexNumberRef.current = libraryHexNumber;
  const settingsTabRef = useRef(settingsTab);
  settingsTabRef.current = settingsTab;

  const publishCanGoBack = useCallback(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.dataset[YIJING_APP_CAN_GO_BACK_DATASET] =
      historyIndexRef.current > 0 ? 'true' : 'false';
  }, []);

  const openCommandPalette = useCallback(() => {
    setPaletteLoaded(true);
    setCommandOpen(true);
  }, []);

  // 命令面板懒挂载前由壳层捕获 Cmd/Ctrl+K；挂载后由面板内置快捷键接管开关
  useEffect(() => {
    if (paletteLoaded) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        openCommandPalette();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [paletteLoaded, openCommandPalette]);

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
    const [res, due] = await Promise.all([
      host.storage.listReadings({ limit: 30, sort: 'created_desc' }),
      host.storage.listReadings({ dueRemindOnly: true, limit: 1 })
    ]);
    setRecentReadings(res.items);
    setDueReminderCount(due.total);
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
    const bootEpoch = routeEpochRef.current;
    void Promise.all([
      host.apiClient.getAuthState(),
      host.syncBridge.getStatus(),
      host.storage.listReadings({ limit: 30, sort: 'created_desc' }),
      host.storage.listReadings({ dueRemindOnly: true, limit: 1 })
    ]).then(([auth, sync, readings, due]) => {
      if (cancelled) return;
      setAuthState(auth);
      setSyncStatus(sync);
      setRecentReadings(readings.items);
      setDueReminderCount(due.total);
      setAuthLoaded(true);
      if (initialHash?.space === 'workbench' && initialHash.chartId) {
        const requestedId = initialHash.chartId;
        const fallbackMissingDeepLink = () => {
          if (cancelled || bootEpoch !== routeEpochRef.current) return;
          // 深链目标已不存在：无新增历史地回退到空工作台
          pendingHistoryHashRef.current = null;
          const fallbackHash = '#workbench';
          const stack = historyStackRef.current;
          if (stack.length > 0) stack[historyIndexRef.current] = fallbackHash;
          lastSyncedHashRef.current = fallbackHash;
          lastHandledRawHashRef.current = fallbackHash;
          try {
            window.history.replaceState(null, '', fallbackHash);
          } catch {
            // ignore
          }
          publishCanGoBack();
        };
        if (bootEpoch === routeEpochRef.current) {
          void host.storage
            .getReadingDetail(requestedId)
            .then((detail) => {
              if (cancelled || bootEpoch !== routeEpochRef.current) return;
              if (detail) {
                setActiveChart(detail.chart as unknown as ChartResult);
              } else {
                fallbackMissingDeepLink();
              }
            })
            .catch(() => fallbackMissingDeepLink());
        }
      }
      if (!autoSyncedOnBootRef.current && auth.user && auth.serverUrl && sync.autoSyncEnabled !== false) {
        autoSyncedOnBootRef.current = true;
        void runAutoSyncAfterAuth(auth, sync);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [host, initialHash, publishCanGoBack, runAutoSyncAfterAuth]);

  // 首次挂载：同步深链 hash（replaceState，不新增历史）并初始化应用内历史栈
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const initialTargetHash =
      initialHash?.space === 'workbench' && initialHash.chartId
        ? buildHashRoute('workbench', initialHash.chartId, null, settingsTabRef.current)
        : buildHashRoute(
            activeSpaceRef.current,
            activeChartIdRef.current,
            libraryHexNumberRef.current,
            settingsTabRef.current
          );
    if (historyStackRef.current.length === 0) {
      try {
        window.history.replaceState(null, '', initialTargetHash);
      } catch {
        try {
          window.location.hash = initialTargetHash;
        } catch {
          // ignore
        }
      }
      lastSyncedHashRef.current = initialTargetHash;
      lastHandledRawHashRef.current = initialTargetHash;
      pendingHistoryHashRef.current = initialTargetHash;
      historyStackRef.current = [initialTargetHash];
      historyIndexRef.current = 0;
    }
    publishCanGoBack();
    return () => {
      if (typeof document !== 'undefined') {
        delete document.documentElement.dataset[YIJING_APP_CAN_GO_BACK_DATASET];
      }
    };
  }, [initialHash, publishCanGoBack]);

  // 状态变化：应用内导航写入 hash（pushState；同一目标不重复写入，历史回放不重复写入）
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const targetHash = buildHashRoute(
      activeSpace,
      activeChart?.chartId ?? null,
      libraryHexNumber,
      settingsTab
    );
    const pending = pendingHistoryHashRef.current;
    if (pending !== null) {
      if (targetHash === pending) {
        pendingHistoryHashRef.current = null;
        if (window.location.hash !== targetHash) {
          try {
            window.history.replaceState(null, '', targetHash);
          } catch {
            // ignore
          }
        }
        lastHandledRawHashRef.current = targetHash;
        lastSyncedHashRef.current = targetHash;
        return;
      }
      // 仅在等待 workbench 深链详情解析（同一空间、chart 尚未加载）时保持等待；
      // 其它不一致视为用户主导的新导航，取消 pending 并让旧的异步解析失效。
      const pendingParsed = parseHashRoute(pending);
      const waitingForWorkbenchDetail =
        pendingParsed?.space === 'workbench' &&
        pendingParsed.chartId !== null &&
        activeSpace === 'workbench' &&
        (activeChart?.chartId ?? null) === null;
      if (waitingForWorkbenchDetail) return;
      pendingHistoryHashRef.current = null;
      routeEpochRef.current += 1;
    }
    if (lastSyncedHashRef.current === null) return;
    if (targetHash === lastSyncedHashRef.current) return;

    // 用户主导的新导航：递增 epoch，使任何未完成的旧详情/回放结果失效
    routeEpochRef.current += 1;
    try {
      window.history.pushState(null, '', targetHash);
    } catch {
      window.location.hash = targetHash;
    }
    lastSyncedHashRef.current = targetHash;
    lastHandledRawHashRef.current = targetHash;
    const stack = historyStackRef.current;
    const idx = historyIndexRef.current;
    if (stack[idx] !== targetHash) {
      stack.splice(idx + 1);
      stack.push(targetHash);
      historyIndexRef.current = stack.length - 1;
    }
    publishCanGoBack();
  }, [activeSpace, activeChart?.chartId, libraryHexNumber, settingsTab, publishCanGoBack]);

  // Hash 路由：响应浏览器前进/后退、Android 返回键与外部 hash 变化
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const applyResolvedRoute = (
      parsed: ParsedHashRoute,
      resolvedChart: ChartResult | null,
      effectiveChartId: string | null
    ) => {
      const nextSpace = parsed.space;
      const nextChartId = nextSpace === 'workbench' ? effectiveChartId : activeChartIdRef.current;
      const nextHex = nextSpace === 'library' ? parsed.hexNumber : libraryHexNumberRef.current;
      const nextTab =
        nextSpace === 'settings'
          ? (parsed.settingsTab ?? 'strategy')
          : (parsed.settingsTab ?? settingsTabRef.current);
      const canonical = buildHashRoute(nextSpace, nextChartId, nextHex, nextTab);
      const alreadyMatches =
        activeSpaceRef.current === nextSpace &&
        activeChartIdRef.current === nextChartId &&
        libraryHexNumberRef.current === nextHex &&
        settingsTabRef.current === nextTab;

      if (alreadyMatches) {
        pendingHistoryHashRef.current = null;
        lastSyncedHashRef.current = canonical;
        lastHandledRawHashRef.current = canonical;
        if (window.location.hash !== canonical) {
          try {
            window.history.replaceState(null, '', canonical);
          } catch {
            // ignore
          }
        }
        return;
      }

      pendingHistoryHashRef.current = canonical;
      setActiveSpace(nextSpace);
      if (nextSpace === 'settings' || parsed.settingsTab) setSettingsTab(nextTab);
      if (nextSpace === 'library') setLibraryHexNumber(nextHex);
      if (nextSpace === 'workbench') setActiveChart(resolvedChart);
    };

    const onLocationChange = () => {
      const rawHash = window.location.hash;
      if (rawHash === lastHandledRawHashRef.current) return;
      lastHandledRawHashRef.current = rawHash;
      const parsed = parseHashRoute(rawHash);
      if (!parsed) return;

      // 新的外部/回放路由优先：取消旧的待确认目标，并通过 epoch 使旧异步详情失效
      pendingHistoryHashRef.current = null;

      // 同步应用内历史栈索引（返回 / 前进 / 外部新 hash）
      const stack = historyStackRef.current;
      const idx = historyIndexRef.current;
      if (idx > 0 && stack[idx - 1] === rawHash) {
        historyIndexRef.current = idx - 1;
      } else if (idx < stack.length - 1 && stack[idx + 1] === rawHash) {
        historyIndexRef.current = idx + 1;
      } else {
        stack.splice(idx + 1);
        stack.push(rawHash);
        historyIndexRef.current = stack.length - 1;
      }
      publishCanGoBack();

      const epoch = ++routeEpochRef.current;
      if (parsed.space === 'workbench' && parsed.chartId) {
        void host.storage
          .getReadingDetail(parsed.chartId)
          .then((detail) => {
            if (epoch !== routeEpochRef.current) return;
            if (detail) {
              applyResolvedRoute(parsed, detail.chart as unknown as ChartResult, parsed.chartId);
            } else {
              applyResolvedRoute({ ...parsed, chartId: null }, null, null);
            }
          })
          .catch(() => {
            if (epoch !== routeEpochRef.current) return;
            applyResolvedRoute({ ...parsed, chartId: null }, null, null);
          });
        return;
      }
      applyResolvedRoute(parsed, null, null);
    };

    window.addEventListener('popstate', onLocationChange);
    window.addEventListener('hashchange', onLocationChange);
    return () => {
      window.removeEventListener('popstate', onLocationChange);
      window.removeEventListener('hashchange', onLocationChange);
    };
  }, [host.storage, publishCanGoBack]);

  // 切换主导航空间时重置 main 滚动位置
  useEffect(() => {
    const main = mainScrollRef.current;
    if (main) main.scrollTop = 0;
  }, [activeSpace]);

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

  const handleToggleWindowPin = useCallback(async () => {
    if (!host.windowControls?.togglePin) return;
    const next = await host.windowControls.togglePin();
    setWindowPinned(Boolean(next));
  }, [host.windowControls]);

  const handleSearchReadings = useCallback(
    async (query: string) => {
      const res = await host.storage.listReadings({ search: query, limit: 20, sort: 'created_desc' });
      return res.items;
    },
    [host.storage]
  );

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
      {
        id: 'ledger',
        label: '卦录',
        icon: <History className="h-4 w-4" />,
        badgeCount: dueReminderCount > 0 ? dueReminderCount : undefined
      },
      { id: 'library', label: '典籍', icon: <BookOpen className="h-4 w-4" /> },
      { id: 'settings', label: '设置', icon: <Settings className="h-4 w-4" /> }
    ];
    if (isAdmin) {
      items.push({ id: 'admin', label: '管理', icon: <ShieldAlert className="h-4 w-4" /> });
    }
    return items;
  }, [dueReminderCount, isAdmin]);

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
    <div
      className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-surface-canvas text-ink-primary"
      data-yijing-app-shell=""
    >
      {/* 桌面端无边框窗口拖拽标题栏（侧栏折叠或窄视口下保持始终可见） */}
      {host.windowControls && (
        <div
          data-tauri-drag-region=""
          className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-border-subtle bg-surface-rail px-3 select-none"
        >
          <div className="flex min-w-0 items-center gap-1.5 text-[11px] font-medium text-ink-muted pointer-events-none">
            <span className="truncate font-serif font-bold tracking-wide text-ink-primary">
              易道卷宗
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            {host.windowControls.togglePin && (
              <Button
                size="icon"
                variant="ghost"
                aria-label={windowPinned ? '取消窗口置顶' : '窗口置顶'}
                aria-pressed={windowPinned}
                onClick={() => void handleToggleWindowPin()}
                className="h-6 w-6"
              >
                {windowPinned ? <PinOff className="h-3 w-3 text-accent-primary" /> : <Pin className="h-3 w-3" />}
              </Button>
            )}
            <Button
              size="icon"
              variant="ghost"
              aria-label="最小化窗口"
              onClick={host.windowControls.minimize}
              className="h-6 w-6"
            >
              <Minus className="h-3 w-3" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              aria-label="最大化或还原窗口"
              onClick={host.windowControls.toggleMaximize}
              className="h-6 w-6"
            >
              <Maximize2 className="h-3 w-3" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              aria-label="关闭窗口"
              onClick={host.windowControls.close}
              className="h-6 w-6"
            >
              <X className="h-3 w-3" />
            </Button>
          </div>
        </div>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden">
      <AppSidebar
        activeSpace={activeSpace}
        onSelectSpace={setActiveSpace}
        onOpenCommandPalette={openCommandPalette}
        authState={authState}
        syncStatus={syncStatus}
        onLogout={() => void handleLogout()}
        onOpenAuth={() => setAuthModalOpen(true)}
        dueReminderCount={dueReminderCount}
      />

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* < 768px 移动端精简顶栏 */}
        <header
          aria-label="移动端顶部栏"
          className="flex h-12 shrink-0 items-center justify-between gap-1.5 border-b border-border-subtle bg-surface-rail px-2 md:hidden"
        >
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-control)] bg-accent-primary-solid font-serif text-sm font-bold text-accent-primary-fg">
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
              title={
                syncStatus?.state === 'conflict'
                  ? '同步存在冲突，点击处理'
                  : '打开同步设置'
              }
              onClick={() => {
                setSettingsTab('sync');
                setActiveSpace('settings');
              }}
              className="inline-flex h-9 shrink-0 items-center gap-1 rounded-full border border-border-subtle bg-surface-panel px-2 text-[10px] text-ink-secondary pointer-coarse:h-11 cursor-pointer"
            >
              <span className={`h-2 w-2 shrink-0 rounded-full ${mobileSyncDotClass}`} />
              <span className="max-[359px]:hidden">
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

          <div className="flex shrink-0 items-center gap-0.5">
            <Button
              size="icon"
              variant="ghost"
              aria-label="打开快捷检索"
              onClick={openCommandPalette}
              className="h-10 w-10"
            >
              <Search className="h-5 w-5" />
            </Button>
            <ThemePickerMenu
              placement="header"
              className="h-10 w-10"
              iconClassName="h-5 w-5"
            />
            {authState.user ? (
              <button
                type="button"
                aria-label="打开账号设置"
                onClick={() => {
                  setSettingsTab('account');
                  setActiveSpace('settings');
                }}
                className="flex h-10 w-10 items-center justify-center rounded-full border border-border-strong bg-surface-elevated text-xs font-semibold text-ink-primary cursor-pointer"
              >
                {authState.user.displayName?.slice(0, 1) || <UserIcon className="h-4 w-4" />}
              </button>
            ) : authState.connected ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setAuthModalOpen(true)}
                className="h-10 gap-1 px-2.5 text-xs"
              >
                <LogIn className="h-4 w-4" />
                <span>登录</span>
              </Button>
            ) : null}
          </div>
        </header>

        {/* 站点公告横幅（仅当在线服务端推送有效公告时渲染） */}
        {visibleAnnouncements.length > 0 && (
          <div className="flex shrink-0 flex-col gap-1 border-b border-border-subtle bg-surface-elevated px-4 py-2 text-xs">
            {visibleAnnouncements.map((ann) => (
              <div key={ann.id} className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <Badge tone={ANNOUNCEMENT_LEVEL_TONE[ann.level]}>{ann.title || '公告'}</Badge>
                  <span className="min-w-0 break-words text-ink-primary">{ann.content}</span>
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

        <main
          ref={mainScrollRef}
          data-app-main-scroll=""
          className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain"
        >
          <Suspense
            fallback={
              <div
                role="status"
                className="mx-auto flex w-full max-w-6xl items-center justify-center p-10 text-xs text-ink-muted"
              >
                载入中…
              </div>
            }
          >
            {activeSpace === 'cast' && (
              <CastView
                host={host}
                onCastComplete={handleCastComplete}
                presetLines={presetLines}
                onClearPresetLines={() => setPresetLines(null)}
              />
            )}
            {activeSpace === 'workbench' && (
              <LazyWorkbenchView
                host={host}
                chart={activeChart}
                onGoCast={() => setActiveSpace('cast')}
                onOpenReading={handleOpenReading}
                onVerificationSaved={() => void refreshRecentReadings()}
                onGoSettings={() => {
                  setSettingsTab('ai');
                  setActiveSpace('settings');
                }}
              />
            )}
            {activeSpace === 'ledger' && (
              <LazyLedgerView
                host={host}
                onOpenReading={handleOpenReading}
                refreshKey={syncRevision}
                onRemindersChanged={() => void refreshRecentReadings()}
              />
            )}
            {activeSpace === 'library' && (
              <LazyLibraryView
                initialHexagramNumber={libraryHexNumber}
                onSelectHexagram={setLibraryHexNumber}
                host={host}
                onOpenReading={handleOpenReading}
                onCastFromHexagram={(lines, label) => {
                  setPresetLines({ lines, label });
                  setActiveSpace('cast');
                }}
              />
            )}
            {activeSpace === 'settings' && (
              <LazySettingsStrategyView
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
                    <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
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
          </Suspense>
        </main>

        {/* < 768px 移动端底部导航栏 */}
        <div className="relative z-30 shrink-0 md:hidden" data-mobile-nav-wrapper="">
          <MobileBottomNav
            items={mobileNavItems}
            activeId={activeSpace}
            onSelect={(id) => setActiveSpace(id as AppSpaceId)}
          />
        </div>
      </div>
      </div>

      {paletteLoaded && (
        <Suspense fallback={null}>
          <LazyGlobalCommandPalette
            open={commandOpen}
            onOpenChange={setCommandOpen}
            readings={recentReadings}
            isAdmin={isAdmin}
            onNavigateSpace={setActiveSpace}
            onOpenReadingById={(id) => void handleOpenReadingById(id)}
            onOpenHexagram={handleOpenHexagram}
            onSearchReadings={handleSearchReadings}
          />
        </Suspense>
      )}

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
