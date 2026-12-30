import {
  AdminManagedAiUpsertRequestSchema,
  DEFAULT_STRATEGY_CONFIG,
  type AdminCohortAnalyticsResponse,
  type AdminListUsersQuery,
  type AdminUserSummary,
  type AiInterpretationRecord,
  type AiPolicy,
  type AiSseEvent,
  type AuthPolicy,
  type InterpretRequest,
  type OptimizationRunRecord,
  type UserRecord
} from '@yijing/contracts';
import { divine } from '@yijing/core';
import { ThemeProvider, ToastProvider } from '@yijing/ui';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ManagedAiWorkspace } from '../src/admin-views/ManagedAiWorkspace';
import { StrategyCohortWorkspace } from '../src/admin-views/StrategyCohortWorkspace';
import { UsersAccessWorkspace } from '../src/admin-views/UsersAccessWorkspace';
import { CastView } from '../src/core-views/CastView';
import { WorkbenchView } from '../src/core-views/WorkbenchView';
import { createMemoryHost } from '../src/host/memoryHost';
import type { HostAdminApi } from '../src/host/types';

const NOW = '2026-05-01T10:00:00.000Z';

/**
 * 以主题与 Toast Provider 包裹被测视图。
 *
 * @param ui 被测 React 节点
 * @returns Testing Library 渲染结果
 */
function renderWithProviders(ui: ReactElement) {
  return render(
    <ThemeProvider>
      <ToastProvider>{ui}</ToastProvider>
    </ThemeProvider>
  );
}

/**
 * 构造管理员用户汇总行。
 *
 * @param id 用户 ID
 * @param username 用户名
 * @param displayName 显示名
 * @returns 完整 AdminUserSummary 对象
 */
function createAdminUser(id: string, username: string, displayName: string): AdminUserSummary {
  const base: UserRecord = {
    id,
    username,
    email: `${username}@example.com`,
    displayName,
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
    lastLoginAt: NOW,
    loginCount: 1,
    createdAt: NOW,
    updatedAt: NOW
  };
  return {
    ...base,
    readingsCount: 1,
    verifiedCount: 1,
    activeSessionsCount: 0,
    aiAccessMode: 'personal',
    aiEffectiveLabel: '个人 AI'
  };
}

const AUTH_POLICY: AuthPolicy = {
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

const AI_POLICY: AiPolicy = {
  enabled: true,
  allowUserCustomAi: true,
  dailyLimitPerUser: 30,
  maxConcurrentPerUser: 3
};

const GLOBAL_STRATEGY = {
  id: 1,
  version: 3,
  name: '正统基线策略 v3',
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

const COHORT: AdminCohortAnalyticsResponse = {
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
  globalStrategy: GLOBAL_STRATEGY
};

const APPLIED_RUN: OptimizationRunRecord = {
  id: 5,
  ownerId: 'u-admin',
  triggerType: 'cohort',
  analyzerMode: 'statistical',
  scopeType: 'admin_cohort',
  targetScope: 'global_default',
  selectedUserIds: [],
  selectedChartIds: [],
  sampleCount: 3,
  metrics: {},
  diagnosisMarkdown: '群组提案说明',
  proposedConfig: DEFAULT_STRATEGY_CONFIG,
  diff: [],
  rationale: '群组提案理由',
  evidenceChartIds: [],
  appliedStrategyId: 2,
  status: 'applied',
  createdAt: NOW,
  resolvedAt: NOW
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('batch1 app-ui regressions', () => {
  it('P1-43：CastView 切换起卦方式与流派清空未成爻值，梅花手动页不渲染死仪轨 Tab', async () => {
    const user = userEvent.setup({ delay: null });
    const host = createMemoryHost();
    renderWithProviders(<CastView host={host} onCastComplete={() => {}} />);

    await user.click(screen.getByRole('tab', { name: '手动选爻（自下而上）' }));
    await user.click(screen.getByRole('button', { name: '初爻 6 老阴' }));
    await user.click(screen.getByRole('button', { name: '二爻 7 少阳' }));
    expect(screen.getByText(/\[6, 7, ·, ·, ·, ·\]/)).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: '大衍筮法' }));
    expect(screen.getByText(/已完成 0 \/ 6 爻/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '三变演初爻' })).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: '手动选爻（自下而上）' }));
    await user.click(screen.getByRole('button', { name: '初爻 6 老阴' }));
    await user.click(screen.getByRole('button', { name: /梅花易数/ }));
    await user.click(screen.getByRole('tab', { name: '手动选爻' }));

    expect(screen.getByText(/\[·, ·, ·, ·, ·, ·\]/)).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: '三钱摇卦' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: '大衍筮法' })).not.toBeInTheDocument();
  });

  it('P1-44：WorkbenchView 切换卦盘中断在途流并丢弃旧卦 delta/done，不覆盖新卦解读', async () => {
    const chartA = divine({
      mode: 'liuyao',
      method: 'manual',
      lines: [7, 8, 9, 8, 7, 8],
      question: '卦A切换测试',
      datetime: '2025-06-02T10:00:00+08:00'
    });
    const chartB = divine({
      mode: 'liuyao',
      method: 'manual',
      lines: [8, 8, 7, 7, 6, 8],
      question: '卦B切换测试',
      datetime: '2025-06-02T11:00:00+08:00'
    });
    let capturedOnEvent: ((event: AiSseEvent) => void) | null = null;
    let capturedSignal: AbortSignal | undefined;
    let resolveStream: (() => void) | null = null;
    const host = createMemoryHost({
      initialCharts: [chartA, chartB],
      apiOverrides: {
        streamInterpret: vi.fn((_req: InterpretRequest, onEvent: (event: AiSseEvent) => void, signal?: AbortSignal) => {
          capturedOnEvent = onEvent;
          capturedSignal = signal;
          return new Promise<void>((resolve) => {
            resolveStream = resolve;
          });
        })
      }
    });
    await host.storage.appendInterpretation({
      clientUid: 'b-old-answer',
      chartId: chartB.chartId,
      role: 'assistant',
      content: '卦B专属解卦结论',
      providerName: 'DeepSeek 渠道',
      model: 'deepseek-chat',
      strategyVersionId: 1,
      strategyVersion: 1,
      promptSnapshot: null,
      usage: null,
      createdAt: '2025-06-02T11:01:00.000Z'
    });

    const { rerender } = renderWithProviders(
      <WorkbenchView host={host} chart={chartA} onGoCast={() => {}} />
    );

    await userEvent.setup({ delay: null }).click(screen.getByRole('button', { name: '开始 AI 解卦' }));
    await waitFor(() => expect(capturedOnEvent).not.toBeNull());
    act(() => {
      capturedOnEvent!({ type: 'delta', text: 'A正在生成的流式内容' });
    });
    await waitFor(() =>
      expect(screen.getByTestId('ai-streaming-card')).toHaveTextContent('A正在生成的流式内容')
    );

    rerender(
      <ThemeProvider>
        <ToastProvider>
          <WorkbenchView host={host} chart={chartB} onGoCast={() => {}} />
        </ToastProvider>
      </ThemeProvider>
    );

    await waitFor(() => expect(capturedSignal?.aborted).toBe(true));
    expect(screen.queryByRole('button', { name: '停止生成' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('ai-streaming-card')).not.toBeInTheDocument();
    await screen.findByText('卦B专属解卦结论');

    act(() => {
      capturedOnEvent!({ type: 'delta', text: '+A迟到增量片段' });
      capturedOnEvent!({
        type: 'done',
        chartId: chartA.chartId,
        interpretation: '卦A专属解卦结论',
        interpretationRecord: null,
        provider: 'external',
        model: 'model-a',
        latencyMs: 20,
        isManaged: false,
        usage: null
      });
      resolveStream?.();
    });

    await waitFor(() => {
      const aiPane = screen.getByTestId('ai-pane');
      expect(aiPane.textContent).not.toContain('A迟到增量片段');
      expect(aiPane.textContent).not.toContain('卦A专属解卦结论');
      expect(aiPane.textContent).toContain('卦B专属解卦结论');
    });
  });

  it('P1-41/UV-38：在线流 done 优先使用 interpretationRecord 并落库展示', async () => {
    const chart = divine({
      mode: 'liuyao',
      method: 'manual',
      lines: [7, 8, 9, 8, 7, 8],
      question: '在线流落库测试',
      datetime: '2025-06-02T10:00:00+08:00'
    });
    const requests: InterpretRequest[] = [];
    let onEventRef: ((event: AiSseEvent) => void) | null = null;
    let resolveRef: (() => void) | null = null;
    const host = createMemoryHost({
      initialCharts: [chart],
      apiOverrides: {
        streamInterpret: vi.fn((req: InterpretRequest, onEvent: (event: AiSseEvent) => void) => {
          requests.push(req);
          onEventRef = onEvent;
          return new Promise<void>((resolve) => {
            resolveRef = resolve;
          });
        })
      }
    });

    renderWithProviders(<WorkbenchView host={host} chart={chart} onGoCast={() => {}} />);
    const user = userEvent.setup({ delay: null });
    await user.click(screen.getByRole('button', { name: '开始 AI 解卦' }));
    await waitFor(() => expect(requests).toHaveLength(1));

    act(() => {
      onEventRef!({ type: 'delta', text: '外部模型已输出半句' });
    });
    await waitFor(() =>
      expect(screen.getByTestId('ai-streaming-card')).toHaveTextContent('外部模型已输出半句')
    );

    const record: AiInterpretationRecord = {
      id: 99,
      clientUid: 'a-done-record',
      chartId: chart.chartId,
      role: 'assistant',
      content: '外部模型完整答案',
      providerName: 'DeepSeek 渠道',
      model: 'deepseek-chat',
      strategyVersionId: 1,
      strategyVersion: 1,
      promptSnapshot: null,
      usage: null,
      createdAt: '2025-06-02T10:02:00.000Z'
    };
    act(() => {
      onEventRef!({
        type: 'done',
        chartId: chart.chartId,
        interpretation: '外部模型完整答案',
        interpretationRecord: record,
        provider: 'deepseek',
        model: 'deepseek-chat',
        latencyMs: 15,
        isManaged: false,
        usage: null
      });
      resolveRef?.();
    });

    await waitFor(() => {
      expect(screen.getByTestId('ai-messages')).toHaveTextContent('外部模型完整答案');
      expect(screen.queryByText('外部模型已输出半句')).not.toBeInTheDocument();
    });
  });

  it('WorkbenchView 未配置 AI 渠道时展示引导提示并可跳转 AI 设置', async () => {
    const chart = divine({
      mode: 'liuyao',
      method: 'manual',
      lines: [7, 8, 9, 8, 7, 8],
      question: '未配置渠道引导测试',
      datetime: '2025-06-02T10:00:00+08:00'
    });
    const host = createMemoryHost({ initialCharts: [chart] });
    const onGoSettings = vi.fn();
    renderWithProviders(<WorkbenchView host={host} chart={chart} onGoCast={() => {}} onGoSettings={onGoSettings} />);
    const user = userEvent.setup({ delay: null });
    const guide = await screen.findByTestId('ai-unconfigured-guide');
    expect(guide).toHaveTextContent('尚未配置 AI 解卦渠道');
    await user.click(screen.getByRole('button', { name: /前往 AI 设置/ }));
    expect(onGoSettings).toHaveBeenCalledTimes(1);
  });

  it('P1-45：用户治理搜索清空隐藏勾选、250ms 防抖且批量操作确认仅传可见用户', async () => {
    const alice = createAdminUser('u-alice', 'alice', 'Alice 账户');
    const bob = createAdminUser('u-bob', 'bob', 'Bob 账户');
    const listUsers = vi.fn(async (query?: Partial<AdminListUsersQuery>) => {
      const kw = query?.search?.toLowerCase() ?? '';
      const items = kw ? [alice, bob].filter((u) => u.username.includes(kw)) : [alice, bob];
      return { items, total: items.length };
    });
    const batchUsers = vi.fn().mockResolvedValue({ affected: 1 });
    const getAuthPolicy = vi.fn().mockResolvedValue(AUTH_POLICY);
    const adminApi = {
      listUsers,
      batchUsers,
      getAuthPolicy,
      listReviews: vi.fn().mockResolvedValue([]),
      listInvitations: vi.fn().mockResolvedValue([]),
      listAccessCodes: vi.fn().mockResolvedValue([]),
      listAccessCodeSessions: vi.fn().mockResolvedValue([])
    } as unknown as HostAdminApi;
    const user = userEvent.setup({ delay: null });

    renderWithProviders(<UsersAccessWorkspace adminApi={adminApi} />);
    await screen.findByText('Alice 账户');
    expect(listUsers).toHaveBeenCalledTimes(1);
    expect(getAuthPolicy).toHaveBeenCalledTimes(1);

    await user.click(screen.getByLabelText('选择用户 alice'));
    expect(screen.getByRole('button', { name: /批量禁用（已选 1 人）/ })).toBeEnabled();

    fireEvent.change(screen.getByLabelText('筛选用户'), { target: { value: 'b' } });
    fireEvent.change(screen.getByLabelText('筛选用户'), { target: { value: 'bo' } });
    fireEvent.change(screen.getByLabelText('筛选用户'), { target: { value: 'bob' } });
    await waitFor(() => {
      expect(listUsers).toHaveBeenCalledWith({ search: 'bob' });
      expect(screen.getByText('Bob 账户')).toBeInTheDocument();
    });
    expect(listUsers).toHaveBeenCalledTimes(2);
    expect(getAuthPolicy).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Alice 账户')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /批量禁用（已选 0 人）/ })).toBeDisabled();

    await user.click(screen.getByLabelText('选择用户 bob'));
    await user.click(screen.getByRole('button', { name: /批量禁用（已选 1 人）/ }));
    expect(screen.getByText(/当前可见的 1/)).toBeInTheDocument();
    expect(batchUsers).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '确认执行' }));
    await waitFor(() => expect(batchUsers).toHaveBeenCalledTimes(1));
    expect(batchUsers).toHaveBeenCalledWith({
      userIds: ['u-bob'],
      action: 'disable',
      role: undefined
    });
  });

  it('P1-46：托管 AI 定向用户选择、提交前校验并提交契约合法 targetUserIds', async () => {
    const alice = createAdminUser('u-alice', 'alice', 'Alice 账户');
    const bob = createAdminUser('u-bob', 'bob', 'Bob 账户');
    const listUsers = vi.fn(async (query?: Partial<AdminListUsersQuery>) => {
      const kw = query?.search?.toLowerCase() ?? '';
      if (kw === 'bob') return { items: [bob], total: 1 };
      if ((query?.offset ?? 0) === 0) return { items: [alice], total: 2 };
      return { items: [bob], total: 2 };
    });
    const upsertManagedAiConfig = vi.fn().mockResolvedValue({});
    const adminApi = {
      listManagedAiConfigs: vi.fn().mockResolvedValue([]),
      getAiPolicy: vi.fn().mockResolvedValue(AI_POLICY),
      getManagedAiStats: vi.fn().mockResolvedValue({
        totalManagedConfigs: 0,
        enabledManagedConfigs: 0,
        healthyManagedConfigs: 0,
        activeUsersTotal: 0,
        coveredByManagedUsers: 0,
        usingPersonalAiUsers: 0,
        uncoveredUsers: 0,
        callsToday: 0,
        calls7d: 0,
        activeUsersToday: 0,
        errorRate7d: 0,
        avgLatencyMs7d: 0
      }),
      listManagedAiUsage: vi.fn().mockResolvedValue({ items: [], total: 0 }),
      listUsers,
      upsertManagedAiConfig
    } as unknown as HostAdminApi;
    const user = userEvent.setup({ delay: null });

    renderWithProviders(<ManagedAiWorkspace adminApi={adminApi} />);
    await user.type(screen.getByLabelText('托管渠道名称'), '定向渠道');
    await user.click(screen.getByRole('combobox', { name: '下发范围' }));
    await user.click(screen.getByRole('option', { name: /定向用户（selected_users）/ }));

    await user.click(screen.getByRole('button', { name: '新增托管渠道' }));
    expect(await screen.findByTestId('managed-ai-form-error')).toHaveTextContent(
      '定向下发模式必须至少选择 1 位目标用户'
    );
    expect(upsertManagedAiConfig).not.toHaveBeenCalled();

    await screen.findByLabelText('选择目标用户 alice');
    expect(screen.getByRole('button', { name: /加载更多（已显示 1 \/ 2）/ })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /加载更多/ }));
    await waitFor(() => expect(listUsers).toHaveBeenCalledWith(expect.objectContaining({ offset: 1, limit: 50 })));

    fireEvent.change(screen.getByLabelText('搜索目标用户'), { target: { value: 'bob' } });
    await waitFor(() => expect(listUsers).toHaveBeenCalledWith(expect.objectContaining({ search: 'bob', offset: 0 })));
    await screen.findByLabelText('选择目标用户 bob');
    await user.click(screen.getByLabelText('选择目标用户 bob'));
    await user.click(screen.getByRole('button', { name: '新增托管渠道' }));

    await waitFor(() => expect(upsertManagedAiConfig).toHaveBeenCalledTimes(1));
    const payload = upsertManagedAiConfig.mock.calls[0][0];
    expect(AdminManagedAiUpsertRequestSchema.safeParse(payload).success).toBe(true);
    expect(payload.distributionScope).toBe('selected_users');
    expect(payload.targetUserIds).toEqual(['u-bob']);
  });

  it('P1-47：群组优化空样本 run:null 或 4xx 显示无符合条件样本且不弹假成功', async () => {
    const runCohortOptimization = vi.fn().mockResolvedValue({
      run: null,
      deployment: null,
      ok: false,
      message: '所选样本范围内尚无已验卦或反馈记录。'
    });
    const adminApi = {
      getCohortAnalytics: vi.fn().mockResolvedValue(COHORT),
      listCohortOptimizations: vi.fn().mockResolvedValue({ items: [], total: 0 }),
      runCohortOptimization
    } as unknown as HostAdminApi;
    const user = userEvent.setup({ delay: null });

    renderWithProviders(<StrategyCohortWorkspace adminApi={adminApi} />);
    await screen.findByRole('button', { name: '生成群组提案' });
    const focusInput = screen.getByLabelText('群组优化重点说明');
    fireEvent.change(focusInput, { target: { value: '保留输入' } });

    await user.click(screen.getByRole('button', { name: '生成群组提案' }));
    await screen.findByText('无符合条件的验卦样本');
    expect(screen.queryByText(/已生成群组提案/)).not.toBeInTheDocument();
    expect(focusInput).toHaveValue('保留输入');

    await user.click(screen.getByRole('button', { name: '优化并立即下发' }));
    await waitFor(() => expect(runCohortOptimization).toHaveBeenCalledTimes(2));
    expect(screen.queryByText('群组策略优化已下发部署')).not.toBeInTheDocument();
    expect(focusInput).toHaveValue('保留输入');
  });

  it('P1-47：群组优化服务端 4xx 空样本也展示无符合条件样本提示', async () => {
    const runCohortOptimization = vi.fn().mockRejectedValue(
      Object.assign(new Error('所选样本范围内尚无已验卦或反馈记录。'), {
        code: 'NO_ELIGIBLE_SAMPLES'
      })
    );
    const adminApi = {
      getCohortAnalytics: vi.fn().mockResolvedValue(COHORT),
      listCohortOptimizations: vi.fn().mockResolvedValue({ items: [], total: 0 }),
      runCohortOptimization
    } as unknown as HostAdminApi;
    const user = userEvent.setup({ delay: null });

    renderWithProviders(<StrategyCohortWorkspace adminApi={adminApi} />);
    await screen.findByRole('button', { name: '生成群组提案' });
    await user.click(screen.getByRole('button', { name: '生成群组提案' }));
    await screen.findByText('无符合条件的验卦样本');
  });

  it('P1-47：回滚 toast 使用服务端实际返回版本而非全局默认策略版本', async () => {
    const rollbackCohortProposal = vi.fn().mockResolvedValue({ ok: true, restoredVersion: 7 });
    const adminApi = {
      getCohortAnalytics: vi.fn().mockResolvedValue(COHORT),
      listCohortOptimizations: vi.fn().mockResolvedValue({ items: [APPLIED_RUN], total: 1 }),
      rollbackCohortProposal
    } as unknown as HostAdminApi;
    const user = userEvent.setup({ delay: null });

    renderWithProviders(<StrategyCohortWorkspace adminApi={adminApi} />);
    await screen.findByText('提案 #5');
    await user.click(screen.getByRole('button', { name: '回滚' }));
    await waitFor(() => expect(rollbackCohortProposal).toHaveBeenCalledWith(5));
    await screen.findByText('已回滚至策略 v7');
    expect(screen.queryByText('已回滚至策略 v3')).not.toBeInTheDocument();
  });

  it('UV-25：群组定向候选人走服务端搜索与分页而非首 100 人本地过滤', async () => {
    const bob = createAdminUser('u-bob', 'bob', 'Bob 账户');
    const carol = createAdminUser('u-carol', 'carol', 'Carol 账户');
    const listUsers = vi.fn(async (query?: Partial<AdminListUsersQuery>) => {
      if ((query?.offset ?? 0) > 0) return { items: [carol], total: 2 };
      if (query?.search) return { items: [bob], total: 1 };
      return { items: [bob], total: 2 };
    });
    const adminApi = {
      getCohortAnalytics: vi.fn().mockResolvedValue(COHORT),
      listCohortOptimizations: vi.fn().mockResolvedValue({ items: [], total: 0 }),
      listUsers,
      runCohortOptimization: vi.fn()
    } as unknown as HostAdminApi;
    const user = userEvent.setup({ delay: null });

    renderWithProviders(<StrategyCohortWorkspace adminApi={adminApi} />);
    await user.click(screen.getByRole('combobox', { name: '目标下发范围' }));
    await user.click(screen.getByRole('option', { name: /定向用户组（selected_users）/ }));
    await waitFor(() =>
      expect(listUsers).toHaveBeenCalledWith(expect.objectContaining({ limit: 50, offset: 0 }))
    );
    await screen.findByLabelText('选择定向用户 bob');
    expect(screen.getByRole('button', { name: /加载更多（已显示 1 \/ 2）/ })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /加载更多/ }));
    await waitFor(() =>
      expect(listUsers).toHaveBeenCalledWith(expect.objectContaining({ limit: 50, offset: 1 }))
    );
    await screen.findByLabelText('选择定向用户 carol');

    fireEvent.change(screen.getByLabelText('筛选目标用户'), { target: { value: 'bob' } });
    await waitFor(() =>
      expect(listUsers).toHaveBeenCalledWith(expect.objectContaining({ search: 'bob', offset: 0 }))
    );
  });
});

