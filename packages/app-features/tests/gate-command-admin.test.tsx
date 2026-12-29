import {
  DEFAULT_STRATEGY_CONFIG,
  type AdminOverviewStats,
  type AuthPolicy,
  type UserRecord
} from '@yijing/contracts';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { createMemoryHost } from '../src/host/memoryHost';
import type { HostAdminApi } from '../src/host/types';
import { YijingApp } from '../src/shell/YijingApp';

const NOW = '2026-05-01T10:00:00.000Z';

function createMockUser(role: 'user' | 'admin'): UserRecord {
  return {
    id: `u-${role}`,
    username: role === 'admin' ? 'rootadmin' : 'normaluser',
    email: `${role}@example.com`,
    displayName: role === 'admin' ? '站长管理员' : '普通研习者',
    role,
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
    lastLoginAt: NOW,
    loginCount: 3,
    createdAt: NOW,
    updatedAt: NOW
  };
}

function createMockAdminApi(): HostAdminApi {
  const policy: AuthPolicy = {
    registrationMode: 'invite_or_approval',
    allowUserInvite: true,
    userInviteQuota: 5,
    userInviteAutoApprove: true,
    requireEmailOnRegister: false,
    requireReasonOnApproval: true,
    requireLoginToAccess: true,
    allowAccessCode: true,
    accessCodeSessionHours: 24
  };
  const globalStrategy = {
    id: 1,
    version: 1,
    name: '正统基线策略 v1',
    isActive: true,
    parentVersionId: null,
    config: DEFAULT_STRATEGY_CONFIG,
    changeSummary: '基线',
    rationale: '基线',
    evidenceChartIds: [],
    createdBy: 'system',
    createdAt: NOW,
    updatedAt: NOW
  };
  const overview: AdminOverviewStats = {
    totalUsers: 12,
    activeUsersCount: 10,
    disabledUsersCount: 1,
    pendingUsersCount: 1,
    rejectedUsersCount: 0,
    adminCount: 1,
    activeSessionsCount: 4,
    activeInvitesCount: 3,
    totalInviteUsages: 7,
    accessCodesActiveCount: 2,
    settings: policy,
    aiPolicy: { enabled: true, allowUserCustomAi: true, dailyLimitPerUser: 30, maxConcurrentPerUser: 3 },
    managedAi: {
      totalConfigs: 1,
      enabledConfigs: 1,
      defaultConfigName: 'DeepSeek',
      defaultModel: 'deepseek-reasoner',
      coveredUsers: 10,
      activeUsersTotal: 10,
      callsToday: 18,
      calls7d: 120
    },
    activeAnnouncementsCount: 1,
    vaultActive: true,
    totalReadings: 50,
    verifiedReadings: 20,
    globalAccuracyRate: 0.78,
    averageScore: 4.1,
    activeGlobalStrategy: globalStrategy,
    recentOptimizationsCount: 1
  };

  return {
    getOverview: vi.fn().mockResolvedValue(overview),
    listUsers: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    createUser: vi.fn().mockResolvedValue(createMockUser('user')),
    updateUser: vi.fn().mockResolvedValue(createMockUser('user')),
    batchUsers: vi.fn().mockResolvedValue({ affected: 1 }),
    getAuthPolicy: vi.fn().mockResolvedValue(policy),
    updateAuthPolicy: vi.fn().mockResolvedValue(policy),
    listReviews: vi.fn().mockResolvedValue([]),
    approveReview: vi.fn().mockResolvedValue(createMockUser('user')),
    rejectReview: vi.fn().mockResolvedValue(createMockUser('user')),
    listInvitations: vi.fn().mockResolvedValue([]),
    createInvitations: vi.fn().mockResolvedValue([]),
    updateInvitation: vi.fn().mockResolvedValue({}),
    listAccessCodes: vi.fn().mockResolvedValue([]),
    createAccessCodes: vi.fn().mockResolvedValue([]),
    updateAccessCode: vi.fn().mockResolvedValue({}),
    listAccessCodeSessions: vi.fn().mockResolvedValue([]),
    revokeAccessCodeSession: vi.fn().mockResolvedValue(undefined),
    listManagedAiConfigs: vi.fn().mockResolvedValue([]),
    upsertManagedAiConfig: vi.fn().mockResolvedValue({}),
    deleteManagedAiConfig: vi.fn().mockResolvedValue(undefined),
    getAiPolicy: vi.fn().mockResolvedValue({ enabled: true, allowUserCustomAi: true, dailyLimitPerUser: 30, maxConcurrentPerUser: 3 }),
    updateAiPolicy: vi.fn().mockResolvedValue({ enabled: true, allowUserCustomAi: true, dailyLimitPerUser: 30, maxConcurrentPerUser: 3 }),
    probeManagedAi: vi.fn().mockResolvedValue({ ok: true, provider: 'deepseek', model: 'deepseek-reasoner', latencyMs: 42 }),
    getManagedAiStats: vi.fn().mockResolvedValue({
      totalManagedConfigs: 1,
      enabledManagedConfigs: 1,
      healthyManagedConfigs: 1,
      activeUsersTotal: 10,
      coveredByManagedUsers: 10,
      usingPersonalAiUsers: 2,
      uncoveredUsers: 0,
      callsToday: 18,
      calls7d: 120,
      activeUsersToday: 5,
      errorRate7d: 0.01,
      avgLatencyMs7d: 420
    }),
    listManagedAiUsage: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    getCohortAnalytics: vi.fn().mockResolvedValue({
      totalReadings: 50,
      verifiedCount: 20,
      pendingCount: 30,
      accuracyRate: 0.78,
      strictAccuracyRate: 0.7,
      averageScore: 4.1,
      outcomeDistribution: { accurate: 14, partial: 3, inaccurate: 3, pending: 30 },
      timingDistribution: { early: 2, exact: 12, late: 3, missed: 3, na: 30 },
      byMode: [],
      byCategory: [],
      byStrategyVersion: [],
      feedbackTagCounts: [],
      suggestOptimize: false,
      distinctUserIds: ['u-1', 'u-2'],
      globalStrategy
    }),
    listCohortOptimizations: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    createManualStrategy: vi.fn().mockResolvedValue({ run: {}, deployment: null }),
    runCohortOptimization: vi.fn().mockResolvedValue({ run: { id: 1 }, deployment: null }),
    applyCohortProposal: vi.fn().mockResolvedValue({}),
    rollbackCohortProposal: vi.fn().mockResolvedValue({ ok: true, restoredVersion: 1 }),
    listAnnouncements: vi.fn().mockResolvedValue([]),
    createAnnouncement: vi.fn().mockResolvedValue({}),
    updateAnnouncement: vi.fn().mockResolvedValue({}),
    deleteAnnouncement: vi.fn().mockResolvedValue(undefined),
    listAuditLogs: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    getHealth: vi.fn().mockResolvedValue({
      ok: true,
      status: 'healthy',
      service: 'yijing-divination',
      version: '2.0.0',
      protocolVersion: 3,
      runtimeMode: 'web-server',
      uptimeSec: 120,
      serverTime: NOW,
      db: { ok: true, encryptedVault: true },
      vault: { active: true, source: 'env' },
      activeStrategyVersion: 1
    }),
    getReady: vi.fn().mockResolvedValue({ ok: true, ready: true, checks: { database: true, corpus: true } }),
    getReconciliation: vi.fn().mockResolvedValue({
      totalUsers: 12,
      totalReadings: 50,
      softDeletedReadings: 2,
      orphanedVerifications: 0,
      orphanedInterpretations: 0,
      activeGuestSessions: 1,
      expiredSessions: 0,
      syncCursorHead: 88,
      checkedAt: NOW
    }),
    exportSanitizedBackup: vi.fn().mockResolvedValue({}),
    restoreSanitizedBackup: vi.fn().mockResolvedValue({ ok: true, dryRun: false, summary: 'restored' })
  };
}

describe('SiteAccessGate, CommandPalette, and lazy-loaded Admin Workspaces', () => {
  it('displays SiteAccessGate with Login, Register (mode banner + invite check), and Access Code tabs when gated', async () => {
    const user = userEvent.setup({ delay: null });
    const host = createMemoryHost({
      initialAuth: {
        connected: true,
        serverUrl: 'https://gated.example.com',
        user: null,
        accessSession: null,
        policy: {
          registrationMode: 'invite_only',
          allowUserInvite: false,
          userInviteQuota: 0,
          userInviteAutoApprove: false,
          requireEmailOnRegister: false,
          requireReasonOnApproval: false,
          requireLoginToAccess: true,
          allowAccessCode: true,
          accessCodeSessionHours: 12
        }
      }
    });

    render(<YijingApp host={host} />);

    await waitFor(() => {
      expect(screen.getByTestId('site-access-gate')).toBeInTheDocument();
    });

    // 注册页签显示 invite_only 策略横幅并支持邀请码核验
    await user.click(screen.getByRole('tab', { name: '注册' }));
    expect(screen.getByTestId('registration-mode-banner')).toHaveAttribute(
      'data-registration-mode',
      'invite_only'
    );
    await user.type(screen.getByLabelText(/邀请码/), 'YJ-2026-DEMO');
    await user.click(screen.getByRole('button', { name: '核验' }));
    await waitFor(() => {
      expect(screen.getByText('邀请码有效')).toBeInTheDocument();
    });

    // 访问码页签验证通行进入主应用
    await user.click(screen.getByRole('tab', { name: '访问码' }));
    await user.type(screen.getByLabelText('站点访问码'), 'AK-PASS-9999');
    await user.click(screen.getByRole('button', { name: '验证访问码并进入' }));

    await waitFor(() => {
      expect(screen.queryByTestId('site-access-gate')).not.toBeInTheDocument();
      expect(screen.getByText('起卦排盘')).toBeInTheDocument();
    });
  });

  it('opens CommandPalette on Ctrl+K to search 64 hexagrams and switch themes', async () => {
    const user = userEvent.setup({ delay: null });
    const host = createMemoryHost();

    render(<YijingApp host={host} defaultTheme="xuanzhi" />);

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const searchInput = await screen.findByLabelText('搜索命令', {}, { timeout: 5000 });

    await user.type(searchInput, '暗夜曜墨');
    await user.click(screen.getByRole('option', { name: /切换主题：暗夜曜墨/ }));
    expect(document.documentElement.dataset.theme).toBe('yaomo');

    // 再次打开检索 64 卦「水雷屯」并直达典籍库详情
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const input2 = await screen.findByLabelText('搜索命令', {}, { timeout: 5000 });
    await user.type(input2, '水雷屯');
    await user.click(screen.getByRole('option', { name: /第3卦 水雷屯/ }));

    await waitFor(
      () => {
        expect(screen.getByText(/第 3 卦 · 水雷屯/)).toBeInTheDocument();
      },
      { timeout: 5000 }
    );
  });

  it('hides Admin entry for non-admin/offline users and lazy-loads all 5 Admin Workspaces strictly for admin role', async () => {
    const user = userEvent.setup({ delay: null });

    // 1. 普通用户不可见管理入口
    const userHost = createMemoryHost({
      initialAuth: { connected: true, serverUrl: 'https://srv.example.com', user: createMockUser('user') }
    });
    const { unmount } = render(<YijingApp host={userHost} />);
    await waitFor(() => {
      expect(screen.getByLabelText('核心功能空间')).toBeInTheDocument();
    });
    expect(document.querySelector('[data-nav-space="admin"]')).toBeNull();
    unmount();

    // 2. 管理员登录后可见管理入口，点击懒加载全部 5 大管理工作区
    const adminApi = createMockAdminApi();
    const adminHost = createMemoryHost({
      initialAuth: { connected: true, serverUrl: 'https://srv.example.com', user: createMockUser('admin') },
      adminApi
    });
    render(<YijingApp host={adminHost} />);

    const adminNav = await waitFor(() => {
      const el = document.querySelector('[data-nav-space="admin"]') as HTMLElement | null;
      expect(el).not.toBeNull();
      return el!;
    });
    await user.click(adminNav);

    await waitFor(
      () => {
        expect(screen.getByTestId('admin-shell')).toBeInTheDocument();
      },
      { timeout: 5000 }
    );
    expect(document.querySelector('[data-admin-workspace="users_access"]')).not.toBeNull();

    await user.click(screen.getByRole('tab', { name: '托管 AI 枢纽' }));
    expect(document.querySelector('[data-admin-workspace="managed_ai"]')).not.toBeNull();

    await user.click(screen.getByRole('tab', { name: '策略与群组进化' }));
    expect(document.querySelector('[data-admin-workspace="strategy_cohort"]')).not.toBeNull();

    await user.click(screen.getByRole('tab', { name: '公告与安全审计' }));
    expect(document.querySelector('[data-admin-workspace="announcements_audit"]')).not.toBeNull();

    await user.click(screen.getByRole('tab', { name: '系统健康与数据治理' }));
    await waitFor(
      () => {
        expect(document.querySelector('[data-admin-workspace="system_data"]')).not.toBeNull();
        expect(screen.getByPlaceholderText('输入 RESTORE_CONFIRMED')).toBeInTheDocument();
      },
      { timeout: 5000 }
    );
  });

  it('shows online-unauthenticated state in sidebar when server is connected without gate and opens login modal', async () => {
    const user = userEvent.setup({ delay: null });
    const host = createMemoryHost({
      initialAuth: {
        connected: true,
        serverUrl: 'https://server.example.com',
        user: null,
        accessSession: null,
        policy: {
          registrationMode: 'open',
          allowUserInvite: true,
          userInviteQuota: 5,
          userInviteAutoApprove: true,
          requireEmailOnRegister: false,
          requireReasonOnApproval: false,
          requireLoginToAccess: false,
          allowAccessCode: false,
          accessCodeSessionHours: 24
        }
      }
    });

    render(<YijingApp host={host} />);

    await waitFor(() => {
      expect(screen.getByText('未登录（在线）')).toBeInTheDocument();
    });
    expect(screen.queryByText('离线研习者')).not.toBeInTheDocument();
    expect(screen.queryByTestId('site-access-gate')).not.toBeInTheDocument();

    // 点击侧栏账号区弹出菜单并打开主动登录弹窗
    await user.click(screen.getByText('未登录（在线）'));
    await user.click(screen.getByRole('button', { name: '登录 / 注册账号' }));

    await waitFor(() => {
      expect(screen.getByTestId('site-access-gate')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '暂不登录，继续使用' })).toBeInTheDocument();
    });

    // 关闭弹窗回到工作台
    await user.click(screen.getByRole('button', { name: '暂不登录，继续使用' }));
    await waitFor(() => {
      expect(screen.queryByTestId('site-access-gate')).not.toBeInTheDocument();
    });

    // 再次唤起并完成登录
    await user.click(screen.getByText('未登录（在线）'));
    await user.click(screen.getByRole('button', { name: '登录 / 注册账号' }));
    await user.type(screen.getByLabelText('用户名或邮箱'), 'demo');
    await user.type(screen.getByLabelText('密码'), 'DemoPass123!');
    await user.click(screen.getByRole('button', { name: '登录进入' }));

    await waitFor(() => {
      expect(screen.queryByTestId('site-access-gate')).not.toBeInTheDocument();
      expect(screen.queryByText('未登录（在线）')).not.toBeInTheDocument();
    });
  });

  it('keeps desktop drag titlebar and window controls visible after collapsing sidebar', async () => {
    const user = userEvent.setup();
    const minimize = vi.fn();
    const toggleMaximize = vi.fn();
    const close = vi.fn();
    const host = createMemoryHost({
      platform: 'desktop',
      windowControls: { minimize, toggleMaximize, close }
    });

    const { container } = render(<YijingApp host={host} />);

    await waitFor(() => {
      expect(container.querySelector('[data-tauri-drag-region]')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: '折叠侧边栏' }));
    const sidebar = container.querySelector('aside[data-collapsed="true"]');
    expect(sidebar).toBeInTheDocument();

    const minBtn = screen.getByRole('button', { name: '最小化窗口' });
    const maxBtn = screen.getByRole('button', { name: '最大化或还原窗口' });
    const closeBtn = screen.getByRole('button', { name: '关闭窗口' });
    expect(minBtn).toBeVisible();
    expect(maxBtn).toBeVisible();
    expect(closeBtn).toBeVisible();

    await user.click(minBtn);
    await user.click(maxBtn);
    await user.click(closeBtn);
    expect(minimize).toHaveBeenCalledTimes(1);
    expect(toggleMaximize).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });
});
