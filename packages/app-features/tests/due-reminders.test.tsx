import { divine } from '@yijing/core';
import { ThemeProvider, ToastProvider } from '@yijing/ui';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { LedgerView } from '../src/core-views/LedgerView';
import { createMemoryHost } from '../src/host/memoryHost';
import { AppSidebar } from '../src/shell/AppSidebar';
import { YijingApp } from '../src/shell/YijingApp';

function formatLocalIso(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function offsetIsoFromToday(days: number): string {
  const next = new Date();
  next.setHours(12, 0, 0, 0);
  next.setDate(next.getDate() + days);
  return formatLocalIso(next);
}

describe('P0-3 due reminder loop', () => {
  it('AppSidebar shows due badge in both expanded and collapsed states with 9+ cap', async () => {
    const user = userEvent.setup({ delay: null });
    const host = createMemoryHost();
    const auth = await host.apiClient.getAuthState();

    render(
      <ThemeProvider>
        <AppSidebar
          activeSpace="cast"
          onSelectSpace={() => {}}
          onOpenCommandPalette={() => {}}
          authState={auth}
          syncStatus={{
            mode: 'offline',
            state: 'idle',
            serverUrl: null,
            lastSyncedAt: null,
            cursor: 0,
            cloudTarget: null
          }}
          onLogout={() => {}}
          dueReminderCount={12}
        />
      </ThemeProvider>
    );

    const ledgerBtn = screen.getByRole('button', { name: '卦录（12 项到期待验）' });
    expect(within(ledgerBtn).getByText('12')).toBeInTheDocument();
    expect(screen.queryByTestId('sidebar-ledger-collapsed-badge')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '折叠侧边栏' }));
    const collapsedBadge = screen.getByTestId('sidebar-ledger-collapsed-badge');
    expect(collapsedBadge).toHaveTextContent('9+');
  });

  it('YijingApp initializes dueReminderCount on cold start and passes badgeCount to MobileBottomNav', async () => {
    const dueChart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'p03-boot-due',
      question: '冷启动到期待验测试'
    });
    const host = createMemoryHost({ initialCharts: [dueChart] });
    await host.storage.updateReadingMeta(dueChart.chartId, { remindAt: offsetIsoFromToday(0) });

    render(<YijingApp host={host} initialSpace="cast" />);

    await waitFor(() => {
      const sidebar = screen.getByLabelText('主导航侧边栏');
      expect(within(sidebar).getByRole('button', { name: '卦录（1 项到期待验）' })).toBeInTheDocument();
      const mobileNav = screen.getByLabelText('移动端工作台导航');
      expect(within(mobileNav).getByRole('button', { name: '卦录（1）' })).toBeInTheDocument();
    });
  });

  it('LedgerView displays collapsible due banner, snoozes +3d, clears reminder, and calls onRemindersChanged', async () => {
    const user = userEvent.setup({ delay: null });
    const overdue = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'p03-overdue',
      question: '逾期三天待验'
    });
    const todayItem = divine({
      mode: 'meihua',
      method: 'numbers',
      numbers: [3, 4],
      question: '今日到期复盘'
    });
    const host = createMemoryHost({ initialCharts: [overdue, todayItem] });
    await host.storage.updateReadingMeta(overdue.chartId, { remindAt: offsetIsoFromToday(-3) });
    await host.storage.updateReadingMeta(todayItem.chartId, { remindAt: offsetIsoFromToday(0) });
    const onRemindersChanged = vi.fn();

    render(
      <ThemeProvider>
        <ToastProvider>
          <LedgerView
            host={host}
            onOpenReading={() => {}}
            onRemindersChanged={onRemindersChanged}
          />
        </ToastProvider>
      </ThemeProvider>
    );

    const card = await screen.findByTestId('due-reminders-card');
    expect(within(card).getByText('已逾期 3 天')).toBeInTheDocument();
    expect(within(card).getByText('今日到期')).toBeInTheDocument();

    // 支持收起与再展开
    const toggle = screen.getByTestId('due-reminders-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('due-reminders-list')).not.toBeInTheDocument();
    await user.click(toggle);
    expect(screen.getByTestId('due-reminders-list')).toBeInTheDocument();

    // 顺延 3 天：remindAt 更新为今日 + 3 天，移出到期列表并通知外层更新角标
    const overdueRow = card.querySelector(
      `[data-due-reminder-id="${overdue.chartId}"]`
    ) as HTMLElement;
    await user.click(within(overdueRow).getByRole('button', { name: '顺延 3 天' }));
    await waitFor(async () => {
      const detail = await host.storage.getReadingDetail(overdue.chartId);
      expect(detail?.reading.remindAt).toBe(offsetIsoFromToday(3));
      expect(card.querySelector(`[data-due-reminder-id="${overdue.chartId}"]`)).toBeNull();
    });
    expect(onRemindersChanged).toHaveBeenCalledTimes(1);

    // 清除提醒：remindAt 置 null，最后一条清除后提醒条整体隐藏
    const todayRow = card.querySelector(
      `[data-due-reminder-id="${todayItem.chartId}"]`
    ) as HTMLElement;
    await user.click(within(todayRow).getByRole('button', { name: '清除提醒' }));
    await waitFor(async () => {
      const detail = await host.storage.getReadingDetail(todayItem.chartId);
      expect(detail?.reading.remindAt).toBeNull();
      expect(screen.queryByTestId('due-reminders-card')).not.toBeInTheDocument();
    });
    expect(onRemindersChanged).toHaveBeenCalledTimes(2);
  });
});
