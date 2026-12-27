import { Badge, Button, useTheme } from '@yijing/ui';
import {
  BookOpen,
  Cloud,
  CloudOff,
  Compass,
  History,
  LayoutDashboard,
  LogIn,
  LogOut,
  Maximize2,
  Minus,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
  ShieldAlert,
  Sparkles,
  User as UserIcon,
  X
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { HostAuthState, HostSyncStatus, HostWindowControls } from '../host/types';
import { resolveAvatarPreset } from '../lib/avatars';

/** 主导航空间标识。 */
export type AppSpaceId = 'cast' | 'workbench' | 'ledger' | 'library' | 'settings' | 'admin';

/** AppSidebar 侧边导航栏属性。 */
export interface AppSidebarProps {
  activeSpace: AppSpaceId;
  onSelectSpace: (space: AppSpaceId) => void;
  onOpenCommandPalette: () => void;
  authState: HostAuthState;
  syncStatus: HostSyncStatus | null;
  onLogout: () => void;
  onOpenAuth?: () => void;
  windowControls?: HostWindowControls;
}

const CORE_NAV_ITEMS: readonly { id: AppSpaceId; label: string; icon: ReactNode }[] = [
  { id: 'cast', label: '起卦', icon: <Sparkles className="h-4 w-4" /> },
  { id: 'workbench', label: '工作台', icon: <LayoutDashboard className="h-4 w-4" /> },
  { id: 'ledger', label: '卦录', icon: <History className="h-4 w-4" /> },
  { id: 'library', label: '典籍库', icon: <BookOpen className="h-4 w-4" /> },
  { id: 'settings', label: '设置与策略', icon: <Settings className="h-4 w-4" /> }
];

/**
 * 可折叠桌面侧边栏：含朱砂印章品牌区、五大核心空间导航、仅 `admin` 可见的管理入口、
 * 命令面板唤起钮、主题一键轮换、同步状态指示及用户资料弹出层。
 *
 * @param props 当前激活空间、鉴权与同步状态、窗口控制回调
 * @returns 桌面端侧边导航栏
 */
export function AppSidebar({
  activeSpace,
  onSelectSpace,
  onOpenCommandPalette,
  authState,
  syncStatus,
  onLogout,
  onOpenAuth,
  windowControls
}: AppSidebarProps) {
  const { theme, cycleTheme, themes } = useTheme();
  const [collapsed, setCollapsed] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);

  const isAdmin = authState.user?.role === 'admin';
  const currentThemeMeta = themes.find((t) => t.id === theme);
  const avatarPreset = resolveAvatarPreset(authState.user?.avatarUrl);

  const syncTone =
    syncStatus?.state === 'conflict'
      ? 'warn'
      : syncStatus?.state === 'synced'
        ? 'good'
        : syncStatus?.state === 'error'
          ? 'danger'
          : syncStatus?.mode === 'offline'
            ? 'neutral'
            : 'info';

  const syncLabel =
    syncStatus?.mode === 'offline'
      ? '纯离线'
      : syncStatus?.state === 'conflict'
        ? '存在冲突'
        : syncStatus?.state === 'error'
          ? '同步异常'
          : syncStatus?.state === 'syncing'
            ? '同步中'
            : syncStatus?.state === 'synced'
              ? syncStatus.autoSyncEnabled === false
                ? '已手动同步'
                : '已自动同步'
              : syncStatus?.mode === 'server'
                ? syncStatus.autoSyncEnabled === false
                  ? '手动同步'
                  : '在线'
                : syncStatus?.mode?.toUpperCase() ?? '离线';

  return (
    <aside
      aria-label="主导航侧边栏"
      data-collapsed={collapsed ? 'true' : 'false'}
      className={`hidden md:flex h-full shrink-0 flex-col border-r border-border-subtle bg-surface-rail text-ink-primary transition-all ${
        collapsed ? 'w-16' : 'w-60'
      }`}
    >
      {/* 顶部品牌印章与折叠按钮 */}
      <div className="flex items-center justify-between gap-2 border-b border-border-subtle px-3 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-control)] bg-accent-primary-solid font-serif text-base font-bold text-accent-primary-fg shadow-subtle">
            易
          </div>
          {!collapsed && (
            <div className="min-w-0">
              <div className="truncate font-serif text-sm font-bold tracking-wide text-ink-primary">
                易道卷宗
              </div>
              <div className="truncate text-[10px] text-ink-muted">正统易学排盘台</div>
            </div>
          )}
        </div>
        <Button
          size="icon"
          variant="ghost"
          aria-label={collapsed ? '展开侧边栏' : '折叠侧边栏'}
          onClick={() => setCollapsed((v) => !v)}
          className="h-7 w-7 shrink-0"
        >
          {collapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
        </Button>
      </div>

      {/* 桌面无边框窗口控制（仅 Desktop Tauri 宿主注入时展示） */}
      {windowControls && !collapsed && (
        <div className="flex items-center justify-end gap-1 border-b border-border-subtle px-3 py-1">
          <Button size="icon" variant="ghost" aria-label="最小化窗口" onClick={windowControls.minimize} className="h-6 w-6">
            <Minus className="h-3 w-3" />
          </Button>
          <Button size="icon" variant="ghost" aria-label="最大化或还原窗口" onClick={windowControls.toggleMaximize} className="h-6 w-6">
            <Maximize2 className="h-3 w-3" />
          </Button>
          <Button size="icon" variant="ghost" aria-label="关闭窗口" onClick={windowControls.close} className="h-6 w-6">
            <X className="h-3 w-3" />
          </Button>
        </div>
      )}

      {/* Cmd+K 搜索入口 */}
      <div className="px-2.5 pt-3">
        <button
          type="button"
          onClick={onOpenCommandPalette}
          aria-label="打开快捷命令面板"
          className="flex w-full items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-panel px-2.5 py-1.5 text-xs text-ink-muted transition-colors hover:border-border-strong hover:text-ink-primary cursor-pointer"
        >
          <span className="inline-flex items-center gap-2">
            <Search className="h-3.5 w-3.5 shrink-0" />
            {!collapsed && <span>快捷检索…</span>}
          </span>
          {!collapsed && (
            <kbd className="rounded border border-border-subtle bg-surface-elevated px-1 font-mono text-[10px]">
              ⌘K
            </kbd>
          )}
        </button>
      </div>

      {/* 核心导航区 */}
      <nav aria-label="核心功能空间" className="flex flex-1 flex-col gap-1 px-2.5 py-3">
        {CORE_NAV_ITEMS.map((item) => {
          const active = activeSpace === item.id;
          return (
            <button
              key={item.id}
              type="button"
              data-nav-space={item.id}
              aria-current={active ? 'page' : undefined}
              onClick={() => onSelectSpace(item.id)}
              className={`flex items-center gap-2.5 rounded-[var(--radius-control)] px-2.5 py-2 text-sm font-medium transition-colors cursor-pointer ${
                active
                  ? 'bg-accent-primary-soft text-accent-primary'
                  : 'text-ink-secondary hover:bg-surface-hover hover:text-ink-primary'
              }`}
            >
              <span className="shrink-0">{item.icon}</span>
              {!collapsed && <span className="truncate">{item.label}</span>}
            </button>
          );
        })}

        {/* 管理员入口：严格仅 user.role === 'admin' 可见 */}
        {isAdmin && (
          <button
            type="button"
            data-nav-space="admin"
            aria-current={activeSpace === 'admin' ? 'page' : undefined}
            onClick={() => onSelectSpace('admin')}
            className={`mt-2 flex items-center gap-2.5 rounded-[var(--radius-control)] border px-2.5 py-2 text-sm font-medium transition-colors cursor-pointer ${
              activeSpace === 'admin'
                ? 'border-accent-primary-border bg-accent-primary-soft text-accent-primary'
                : 'border-border-subtle bg-surface-panel text-ink-secondary hover:border-border-strong hover:text-ink-primary'
            }`}
          >
            <ShieldAlert className="h-4 w-4 shrink-0 text-accent-primary" />
            {!collapsed && <span className="truncate">管理中心</span>}
          </button>
        )}
      </nav>

      {/* 底部：同步态 + 主题快切 + 用户资料弹出框 */}
      <div className="relative flex flex-col gap-2 border-t border-border-subtle p-2.5">
        <div className="flex items-center justify-between gap-1.5">
          <button
            type="button"
            onClick={() => onSelectSpace('settings')}
            aria-label="查看同步状态"
            className="inline-flex items-center gap-1.5 rounded-[var(--radius-control)] px-2 py-1 text-xs text-ink-secondary hover:bg-surface-hover cursor-pointer"
          >
            {syncStatus?.mode === 'offline' ? (
              <CloudOff className="h-3.5 w-3.5 text-ink-muted" />
            ) : (
              <Cloud className="h-3.5 w-3.5 text-accent-secondary" />
            )}
            {!collapsed && <Badge tone={syncTone}>{syncLabel}</Badge>}
          </button>

          <Button
            size="icon"
            variant="ghost"
            aria-label={`快速切换主题（当前：${currentThemeMeta?.name ?? theme}）`}
            title={`切换主题：${currentThemeMeta?.name ?? theme}`}
            onClick={cycleTheme}
            className="h-7 w-7"
          >
            <Palette className="h-3.5 w-3.5" />
          </Button>
        </div>

        <button
          type="button"
          aria-expanded={profileOpen}
          onClick={() => setProfileOpen((v) => !v)}
          className="flex w-full items-center gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-panel p-2 text-left hover:border-border-strong cursor-pointer"
        >
          {avatarPreset ? (
            <span
              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border font-serif text-xs font-bold ${avatarPreset.surfaceClass} ${avatarPreset.inkClass} ${avatarPreset.borderClass}`}
            >
              {avatarPreset.glyph}
            </span>
          ) : (
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-border-strong bg-surface-elevated text-ink-secondary">
              {authState.user ? <UserIcon className="h-3.5 w-3.5" /> : <Compass className="h-3.5 w-3.5" />}
            </span>
          )}
          {!collapsed && (
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-semibold text-ink-primary">
                {authState.user?.displayName ??
                  (authState.accessSession
                    ? '访客通行证'
                    : authState.connected
                      ? '未登录（在线）'
                      : '离线研习者')}
              </div>
              <div className="truncate text-[10px] text-ink-muted">
                {authState.user
                  ? `@${authState.user.username} · ${authState.user.role}`
                  : authState.connected
                    ? '点击登录或注册'
                    : '本地模式'}
              </div>
            </div>
          )}
        </button>

        {profileOpen && (
          <div
            role="dialog"
            aria-label="用户账户信息"
            tabIndex={-1}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.stopPropagation();
                setProfileOpen(false);
              }
            }}
            className="absolute bottom-14 left-2.5 z-40 w-56 rounded-[var(--radius-panel)] border border-border-strong bg-surface-panel p-3 text-xs shadow-popover"
          >
            <div className="font-semibold text-ink-primary">
              {authState.user?.displayName ??
                (authState.accessSession
                  ? '访客通行证'
                  : authState.connected
                    ? '在线未登录'
                    : '离线本地账户')}
            </div>
            <div className="mt-0.5 text-[11px] text-ink-muted">
              {authState.serverUrl ? `已连服务器：${authState.serverUrl}` : '数据安全保存在本机'}
            </div>
            <div className="mt-3 flex flex-col gap-1.5">
              {authState.connected && !authState.user && onOpenAuth && (
                <Button
                  size="sm"
                  onClick={() => {
                    setProfileOpen(false);
                    onOpenAuth();
                  }}
                >
                  <LogIn className="h-3.5 w-3.5" />
                  <span>登录 / 注册账号</span>
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setProfileOpen(false);
                  onSelectSpace('settings');
                }}
              >
                资料与同步设置
              </Button>
              {(authState.user || authState.accessSession) && (
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => {
                    setProfileOpen(false);
                    onLogout();
                  }}
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>退出登录</span>
                </Button>
              )}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
