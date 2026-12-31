import { divine } from '@yijing/core';
import { ThemeProvider, ToastProvider } from '@yijing/ui';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { LedgerView } from '../src/core-views/LedgerView';
import { createMemoryHost } from '../src/host/memoryHost';
import { buildMarkdownReport } from '../src/lib/markdownReport';

describe('P1-1 LedgerView batch management, insights, and clear filters', () => {
  it('supports batch tagging with dedupe/preserve, batch star/unstar, and batch Markdown export', async () => {
    const user = userEvent.setup({ delay: null });
    const exportFile = vi.fn().mockResolvedValue(true);
    const r1 = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'p11-batch-1',
      question: '批量一卦问事业'
    });
    const r2 = divine({
      mode: 'meihua',
      method: 'numbers',
      numbers: [3, 5],
      question: '批量二卦问出行'
    });
    const baseHost = createMemoryHost({ initialCharts: [r1, r2] });
    const host = { ...baseHost, exportFile };
    await host.storage.updateReadingMeta(r1.chartId, { tags: ['旧标签'] });

    render(
      <ThemeProvider>
        <ToastProvider>
          <LedgerView host={host} onOpenReading={() => {}} />
        </ToastProvider>
      </ThemeProvider>
    );

    await waitFor(() => {
      expect(screen.getByText(/批量一卦问事业/)).toBeInTheDocument();
      expect(screen.getByText(/批量二卦问出行/)).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: '批量管理' }));
    await user.click(screen.getByRole('button', { name: '全选当前页' }));

    // 1. 批量打标：合并去重且保留原标签
    await user.click(screen.getByRole('button', { name: '批量打标' }));
    const tagInput = await screen.findByLabelText('新增标签');
    await user.type(tagInput, '旧标签，重点复盘  Q4');
    await user.click(screen.getByRole('button', { name: '确认添加标签' }));

    await waitFor(async () => {
      const d1 = await host.storage.getReadingDetail(r1.chartId);
      const d2 = await host.storage.getReadingDetail(r2.chartId);
      expect(d1?.reading.tags).toEqual(['旧标签', '重点复盘', 'Q4']);
      expect(d2?.reading.tags).toEqual(['旧标签', '重点复盘', 'Q4']);
    });

    // 2. 批量星标 / 取消星标
    await user.click(screen.getByRole('button', { name: '批量星标' }));
    await waitFor(async () => {
      expect((await host.storage.getReadingDetail(r1.chartId))?.reading.starred).toBe(true);
      expect((await host.storage.getReadingDetail(r2.chartId))?.reading.starred).toBe(true);
    });
    await user.click(screen.getByRole('button', { name: '取消星标' }));
    await waitFor(async () => {
      expect((await host.storage.getReadingDetail(r1.chartId))?.reading.starred).toBe(false);
      expect((await host.storage.getReadingDetail(r2.chartId))?.reading.starred).toBe(false);
    });

    // 3. 批量导出 Markdown 合集
    await user.click(screen.getByRole('button', { name: '批量导出 MD' }));
    await waitFor(() => {
      expect(exportFile).toHaveBeenCalledTimes(1);
    });
    const [filename, content, mimeType] = exportFile.mock.calls[0]!;
    expect(filename).toMatch(/^yijing-ledger-batch-\d{8}\.md$/);
    expect(mimeType).toBe('text/markdown;charset=utf-8');
    expect(content).toContain('# 易道卷宗 · 卦录批量复盘合集');
    expect(content).toContain('批量一卦问事业');
    expect(content).toContain('批量二卦问出行');
  });

  it('expands accuracy insights panel, cross-filters by mode/category, clears all filters, and refreshes analytics on verify', async () => {
    const user = userEvent.setup({ delay: null });
    const lyChart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'p11-ins-ly',
      question: '六爻求财洞察测试'
    });
    const mhChart = divine({
      mode: 'meihua',
      method: 'numbers',
      numbers: [2, 6],
      question: '梅花出行洞察测试'
    });
    const host = createMemoryHost({ initialCharts: [lyChart, mhChart] });
    await host.storage.upsertVerification(lyChart.chartId, {
      outcome: 'accurate',
      accuracyScore: 5,
      timingMatch: 'exact',
      actualEvent: '如期落袋',
      feedbackTags: [],
      userNotes: ''
    });

    const { container } = render(
      <ThemeProvider>
        <ToastProvider>
          <LedgerView host={host} onOpenReading={() => {}} />
        </ToastProvider>
      </ThemeProvider>
    );

    const insightsCard = await screen.findByTestId('ledger-insights-panel');
    const toggle = screen.getByTestId('ledger-insights-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');

    // 点击洞察中的「梅花易数」行联动筛选列表，仅剩梅花卦录
    const meihuaBtn = insightsCard.querySelector('[data-insight-mode="meihua"]') as HTMLElement;
    expect(meihuaBtn).not.toBeNull();
    await user.click(meihuaBtn);

    await waitFor(() => {
      const list = container.querySelector('[data-ledger-view]') as HTMLElement;
      expect(within(list).getByText(/梅花出行洞察测试/)).toBeInTheDocument();
      expect(within(list).queryByText(/六爻求财洞察测试/)).not.toBeInTheDocument();
    });

    // 清空筛选一键复位所有条件（含搜索与星标）
    const clearBtn = screen.getByRole('button', { name: '清空筛选' });
    await user.click(clearBtn);
    await waitFor(() => {
      const list = container.querySelector('[data-ledger-view]') as HTMLElement;
      expect(within(list).getByText(/梅花出行洞察测试/)).toBeInTheDocument();
      expect(within(list).getByText(/六爻求财洞察测试/)).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: '清空筛选' })).not.toBeInTheDocument();

    // 验证对梅花卦录快捷标验后洞察面板「已验」总数实时刷新（1 → 2）
    const meihuaCard = within(container.querySelector('[data-ledger-view]') as HTMLElement)
      .getByText(/梅花出行洞察测试/)
      .closest('[class*="flex-col justify-between"]') as HTMLElement;
    await user.click(within(meihuaCard).getByRole('button', { name: '快捷标验' }));
    await user.click(await screen.findByRole('button', { name: '准确应验' }));
    await user.click(screen.getByRole('button', { name: '保存验卦' }));

    await waitFor(() => {
      expect(within(insightsCard).getByText('已验 2')).toBeInTheDocument();
    });
  });

  it('buildMarkdownReport does not throw when user question in meihua mode contains liuyao terms', () => {
    const meihuaChart = divine({
      mode: 'meihua',
      method: 'numbers',
      numbers: [1, 4],
      question: '想对比六爻用神和世应说法该如何理解？',
      datetime: '2025-06-02T10:00:00+08:00'
    });

    const md = buildMarkdownReport({
      chart: meihuaChart,
      interpretations: [],
      verification: null
    });
    expect(md).toContain('想对比六爻用神和世应说法该如何理解？');
    expect(md).toContain('梅花易数');
  });
});
