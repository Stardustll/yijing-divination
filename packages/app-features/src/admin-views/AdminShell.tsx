import type { AdminOverviewStats, AdminWorkspaceId } from '@yijing/contracts';
import { Badge, Card, CardContent, Tabs, TabsContent, TabsList, TabsTrigger } from '@yijing/ui';
import { Bot, Database, Megaphone, ShieldAlert, TrendingUp, Users } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { HostAdminApi } from '../host/types';
import { ADMIN_WORKSPACE_META } from '../lib/labels';
import { AnnouncementsAuditWorkspace } from './AnnouncementsAuditWorkspace';
import { ManagedAiWorkspace } from './ManagedAiWorkspace';
import { StrategyCohortWorkspace } from './StrategyCohortWorkspace';
import { SystemDataWorkspace } from './SystemDataWorkspace';
import { UsersAccessWorkspace } from './UsersAccessWorkspace';

/** AdminShell 懒加载管理后台壳层属性。 */
export interface AdminShellProps {
  adminApi?: HostAdminApi;
  initialWorkspace?: AdminWorkspaceId;
}

/**
 * 严格按需懒加载的管理后台总控壳层：汇聚 5 大管理工作区，
 * 在 Web、Desktop、Mobile 三端以完全对称体验运行（仅限 admin 角色登录后加载独立异步 chunk）。
 *
 * @param props 管理员服务端接口与默认工作区标识
 * @returns 管理后台视图
 */
export function AdminShell({ adminApi, initialWorkspace = 'users_access' }: AdminShellProps) {
  const [workspace, setWorkspace] = useState<AdminWorkspaceId>(initialWorkspace);
  const [overview, setOverview] = useState<AdminOverviewStats | null>(null);

  useEffect(() => {
    if (!adminApi) return;
    let cancelled = false;
    void adminApi.getOverview().then((data) => {
      if (!cancelled) setOverview(data);
    });
    return () => {
      cancelled = true;
    };
  }, [adminApi]);

  if (!adminApi) {
    return (
      <div className="mx-auto max-w-2xl p-6">
        <Card>
          <CardContent className="p-6 text-center text-sm text-ink-secondary">
            当前宿主尚未连接支持管理工作区的在线服务端。
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-5 p-4 md:p-6" data-testid="admin-shell">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldAlert className="h-5 w-5 text-accent-primary" />
            <h1 className="font-serif text-2xl font-bold tracking-wide text-ink-primary">
              站点管理中心
            </h1>
            <Badge tone="accent">管理员专属 · 懒加载模块</Badge>
          </div>
          <p className="mt-1 text-xs text-ink-muted">
            {ADMIN_WORKSPACE_META[workspace].description}
          </p>
        </div>

        {overview && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Badge tone="neutral">活跃用户 {overview.activeUsersCount}</Badge>
            <Badge tone={overview.pendingUsersCount > 0 ? 'warn' : 'neutral'}>
              待审 {overview.pendingUsersCount}
            </Badge>
            <Badge tone="info">全站卦录 {overview.totalReadings}</Badge>
            <Badge tone={overview.vaultActive ? 'good' : 'warn'}>
              Vault {overview.vaultActive ? '加密中' : '未启用'}
            </Badge>
          </div>
        )}
      </header>

      <Tabs value={workspace} onValueChange={(v) => setWorkspace(v as AdminWorkspaceId)}>
        <TabsList className="flex w-full max-w-full flex-nowrap justify-start overflow-x-auto">
          <TabsTrigger value="users_access" className="shrink-0">
            <Users className="h-3.5 w-3.5" />
            <span>{ADMIN_WORKSPACE_META.users_access.label}</span>
          </TabsTrigger>
          <TabsTrigger value="managed_ai" className="shrink-0">
            <Bot className="h-3.5 w-3.5" />
            <span>{ADMIN_WORKSPACE_META.managed_ai.label}</span>
          </TabsTrigger>
          <TabsTrigger value="strategy_cohort" className="shrink-0">
            <TrendingUp className="h-3.5 w-3.5" />
            <span>{ADMIN_WORKSPACE_META.strategy_cohort.label}</span>
          </TabsTrigger>
          <TabsTrigger value="announcements_audit" className="shrink-0">
            <Megaphone className="h-3.5 w-3.5" />
            <span>{ADMIN_WORKSPACE_META.announcements_audit.label}</span>
          </TabsTrigger>
          <TabsTrigger value="system_data" className="shrink-0">
            <Database className="h-3.5 w-3.5" />
            <span>{ADMIN_WORKSPACE_META.system_data.label}</span>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="users_access">
          <UsersAccessWorkspace adminApi={adminApi} />
        </TabsContent>
        <TabsContent value="managed_ai">
          <ManagedAiWorkspace adminApi={adminApi} />
        </TabsContent>
        <TabsContent value="strategy_cohort">
          <StrategyCohortWorkspace adminApi={adminApi} />
        </TabsContent>
        <TabsContent value="announcements_audit">
          <AnnouncementsAuditWorkspace adminApi={adminApi} />
        </TabsContent>
        <TabsContent value="system_data">
          <SystemDataWorkspace adminApi={adminApi} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

export default AdminShell;
