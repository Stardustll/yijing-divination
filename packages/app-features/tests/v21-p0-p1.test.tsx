import { divine } from '@yijing/core';
import { ThemeProvider, ToastProvider } from '@yijing/ui';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { LedgerView } from '../src/core-views/LedgerView';
import { SettingsStrategyView } from '../src/core-views/SettingsStrategyView';
import { WorkbenchView } from '../src/core-views/WorkbenchView';
import { createMemoryHost } from '../src/host/memoryHost';
import { YijingApp } from '../src/shell/YijingApp';

describe('v2.1 P0 + P1 regressions', () => {
  it('LedgerView quick-verify preserves existing notes/tags/event and delete requires confirmation dialog', async () => {
    const user = userEvent.setup({ delay: null });
    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      lines: [7, 8, 7, 8, 9, 6],
      question: '合同回款何时到账',
      datetime: '2025-06-01T09:00:00+08:00'
    });
    expect(chart.casting.lines).toEqual([7, 8, 7, 8, 9, 6]);
    const host = createMemoryHost({ initialCharts: [chart] });
    await host.storage.upsertVerification(chart.chartId, {
      outcome: 'pending',
      accuracyScore: 4,
      timingMatch: 'exact',
      actualEvent: '已签备忘录等待财务拨付',
      feedbackTags: ['应期准确', '需再观察'],
      userNotes: '不要被快捷标验清空'
    });

    render(
      <ThemeProvider>
        <ToastProvider>
          <LedgerView host={host} onOpenReading={() => {}} />
        </ToastProvider>
      </ThemeProvider>
    );

    await waitFor(() => {
      expect(screen.getByText(/合同回款何时到账/)).toBeInTheDocument();
    });

    // 快捷标验打开轻量弹窗：默认不预选结论，「保存验卦」必须处于禁用态防误点
    await user.click(screen.getByRole('button', { name: '快捷标验' }));
    const saveBtn = await screen.findByRole('button', { name: '保存验卦' });
    expect(saveBtn).toBeDisabled();

    // 选择「部分应验」自动联动推荐分 3 分，并完整保留原有验卦字段
    await user.click(screen.getByRole('button', { name: '部分应验' }));
    expect(screen.getByRole('button', { name: '评分 3 分' })).toHaveAttribute('aria-pressed', 'true');
    expect(saveBtn).not.toBeDisabled();
    await user.click(saveBtn);

    await waitFor(async () => {
      const detail = await host.storage.getReadingDetail(chart.chartId);
      expect(detail?.verification?.outcome).toBe('partial');
      expect(detail?.verification?.accuracyScore).toBe(3);
      expect(detail?.verification?.timingMatch).toBe('exact');
      expect(detail?.verification?.actualEvent).toBe('已签备忘录等待财务拨付');
      expect(detail?.verification?.feedbackTags).toEqual(['应期准确', '需再观察']);
      expect(detail?.verification?.userNotes).toBe('不要被快捷标验清空');
    });

    // 已验卡片保留「修改验卦」，支持退回待验且保留原备注
    await user.click(screen.getByRole('button', { name: '修改验卦' }));
    await user.click(await screen.findByRole('button', { name: '退回待验' }));
    await waitFor(async () => {
      const detail = await host.storage.getReadingDetail(chart.chartId);
      expect(detail?.verification?.outcome).toBe('pending');
      expect(detail?.verification?.accuracyScore).toBeNull();
      expect(detail?.verification?.timingMatch).toBe('na');
      expect(detail?.verification?.userNotes).toBe('不要被快捷标验清空');
    });

    // 全新无历史验卦卡片：选准确不猜「如期」（保持 na），再点一次 5 分可取消留空
    const freshChart = divine({
      mode: 'meihua',
      method: 'numbers',
      numbers: [2, 5],
      question: '下周出行是否顺遂',
      datetime: '2025-06-05T08:00:00+08:00'
    });
    await host.storage.saveReading(freshChart);
    await user.click(screen.getByRole('button', { name: '删除 ' + chart.chartId }));
    await user.click(screen.getByRole('button', { name: '取消' }));
    expect((await host.storage.listReadings()).total).toBe(2);

    // 确认删除旧卡片后验新卡片
    await user.click(screen.getByRole('button', { name: `删除 ${chart.chartId}` }));
    await user.click(screen.getByRole('button', { name: '确认删除' }));
    await waitFor(async () => {
      expect((await host.storage.listReadings()).total).toBe(1);
    });

    await user.click(screen.getByRole('button', { name: '快捷标验' }));
    await user.click(await screen.findByRole('button', { name: '准确应验' }));
    expect(screen.getByRole('button', { name: '评分 5 分' })).toHaveAttribute('aria-pressed', 'true');
    // 再次点击当前分值可留空
    await user.click(screen.getByRole('button', { name: '评分 5 分' }));
    expect(screen.getByRole('button', { name: '评分 5 分' })).toHaveAttribute('aria-pressed', 'false');
    await user.click(screen.getByRole('button', { name: '保存验卦' }));
    await waitFor(async () => {
      const detail = await host.storage.getReadingDetail(freshChart.chartId);
      expect(detail?.verification?.outcome).toBe('accurate');
      expect(detail?.verification?.accuracyScore).toBeNull();
      expect(detail?.verification?.timingMatch).toBe('na');
    });
  });

  it('WorkbenchView renders assistant markdown cleanly and switches Ben/Bian/Hu classics tabs', async () => {
    const user = userEvent.setup({ delay: null });
    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      lines: [7, 8, 9, 8, 7, 8],
      question: '下月项目交付是否顺利',
      datetime: '2025-06-02T10:00:00+08:00'
    });
    expect(chart.casting.lines).toEqual([7, 8, 9, 8, 7, 8]);
    const host = createMemoryHost({ initialCharts: [chart] });
    await host.storage.appendInterpretation({
      clientUid: 'test-md-1',
      chartId: chart.chartId,
      role: 'assistant',
      content: '## 研判摘要\n核心结论：**先紧后松**，按节点推进即可。',
      providerName: 'local-rule',
      model: 'classical-rule-engine',
      strategyVersionId: null,
      promptSnapshot: null,
      usage: null,
      createdAt: '2025-06-02T10:01:00.000Z'
    });

    render(
      <ThemeProvider>
        <ToastProvider>
          <WorkbenchView host={host} chart={chart} onGoCast={() => {}} />
        </ToastProvider>
      </ThemeProvider>
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 2, name: '研判摘要' })).toBeInTheDocument();
      expect(screen.getByText('先紧后松').tagName).toBe('STRONG');
    });
    expect(screen.getByTestId('ai-pane').textContent).not.toContain('## 研判摘要');

    if (chart.hexagrams.bian) {
      await user.click(screen.getByRole('tab', { name: `变卦 · ${chart.hexagrams.bian.name}` }));
      expect(screen.getByText(`《${chart.hexagrams.bian.fullName}》变卦原典`)).toBeInTheDocument();
    }
    if (chart.hexagrams.hu) {
      await user.click(screen.getByRole('tab', { name: `互卦 · ${chart.hexagrams.hu.name}` }));
      expect(screen.getByText(`《${chart.hexagrams.hu.fullName}》互卦原典`)).toBeInTheDocument();
    }
  });

  it('SettingsStrategyView supports proposal review/apply/reject, auto-sync toggle, and fixed GitHub URL', async () => {
    const user = userEvent.setup({ delay: null });
    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      lines: [7, 8, 7, 8, 7, 8],
      question: '求学进修趋势',
      datetime: '2025-06-03T11:00:00+08:00'
    });
    expect(chart.casting.lines).toEqual([7, 8, 7, 8, 7, 8]);
    const host = createMemoryHost({ initialCharts: [chart] });
    await host.storage.upsertVerification(chart.chartId, {
      outcome: 'partial',
      accuracyScore: 3,
      timingMatch: 'late',
      actualEvent: '略晚落地',
      feedbackTags: ['应期偏晚'],
      userNotes: '需要校准'
    });
    const auth = await host.apiClient.getAuthState();

    render(
      <ThemeProvider>
        <ToastProvider>
          <SettingsStrategyView host={host} authState={auth} onAuthChange={() => {}} />
        </ToastProvider>
      </ThemeProvider>
    );

    // 切换三派参数选项卡并生成提案（不自动应用），随后采纳
    await user.click(screen.getByRole('tab', { name: '梅花权重' }));
    expect(screen.getByLabelText('变卦结果权重')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '生成优化建议' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '采纳并应用' })).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: '采纳并应用' }));
    await waitFor(async () => {
      const active = await host.storage.getActiveStrategy();
      expect(active.version).toBe(2);
    });

    // 再生成一条提案并驳回
    await user.click(screen.getByRole('button', { name: '生成优化建议' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '驳回提案' })).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: '驳回提案' }));
    await waitFor(async () => {
      const runs = await host.storage.listOptimizations();
      expect(runs[0].status).toBe('rejected');
    });

    // 同步中心：可切换自动/手动同步
    await user.click(screen.getByRole('tab', { name: '多通道同步' }));
    const autoSyncSwitch = screen.getByRole('switch', { name: '登录后自动同步' });
    expect(autoSyncSwitch).toBeChecked();
    await user.click(autoSyncSwitch);
    await waitFor(async () => {
      expect((await host.syncBridge.getStatus()).autoSyncEnabled).toBe(false);
    });

    // 关于页链接指向正确主仓库、独立 Skills 仓库与在线文档
    await user.click(screen.getByRole('tab', { name: '关于与典籍' }));
    expect(screen.getByRole('link', { name: /本项目开源仓库/ })).toHaveAttribute(
      'href',
      'https://github.com/Stardustll/yijing-divination'
    );
    expect(screen.getByRole('link', { name: /独立易学 Skills 仓库/ })).toHaveAttribute(
      'href',
      'https://github.com/Stardustll/yijing-divination-skill'
    );
    expect(screen.getByRole('link', { name: /GitHub 在线使用文档/ })).toHaveAttribute(
      'href',
      'https://github.com/Stardustll/yijing-divination#readme'
    );

    // AI 配置页：拉取模型列表并通过主题化 Select 选择模型
    await user.click(screen.getByRole('tab', { name: 'AI 服务配置' }));
    await user.click(screen.getByRole('button', { name: '拉取模型列表' }));
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: '从拉取结果选择模型' })).toBeInTheDocument();
    });
  });

  it('YijingApp renders mobile header and syncs hash route', async () => {
    window.location.hash = '#library/1';
    const host = createMemoryHost();
    render(<YijingApp host={host} />);

    expect(screen.getByLabelText('移动端顶部栏')).toBeInTheDocument();
    await waitFor(
      () => {
        expect(screen.getByText(/第 1 卦 · 乾为天/)).toBeInTheDocument();
      },
      { timeout: 5000 }
    );
    expect(window.location.hash).toBe('#library/1');
    window.location.hash = '';
  });

  it('YijingApp auto-syncs on authenticated boot when enabled and skips when switched to manual', async () => {
    const authUser = {
      id: 'u-sync-1',
      username: 'syncer',
      displayName: '同步用户',
      email: 'sync@example.com',
      role: 'user' as const,
      status: 'active' as const,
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
      lastLoginAt: '2025-06-01T00:00:00.000Z',
      loginCount: 1,
      createdAt: '2025-06-01T00:00:00.000Z',
      updatedAt: '2025-06-01T00:00:00.000Z'
    };

    const autoHost = createMemoryHost({
      initialAuth: {
        connected: true,
        serverUrl: 'https://sync.example.com',
        user: authUser
      }
    });
    render(<YijingApp host={autoHost} initialSpace="cast" />);
    await waitFor(async () => {
      expect((await autoHost.syncBridge.getStatus()).cursor).toBe(1);
    });

    const manualHost = createMemoryHost({
      initialAuth: {
        connected: true,
        serverUrl: 'https://sync.example.com',
        user: authUser
      }
    });
    await manualHost.syncBridge.setAutoSyncEnabled?.(false);
    render(<YijingApp host={manualHost} initialSpace="cast" />);
    await new Promise((r) => setTimeout(r, 80));
    expect((await manualHost.syncBridge.getStatus()).cursor).toBe(0);
  });
});
