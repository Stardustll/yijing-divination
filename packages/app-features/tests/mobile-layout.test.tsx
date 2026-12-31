import { divine } from '@yijing/core';
import { ThemeProvider, ToastProvider } from '@yijing/ui';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { CastView } from '../src/core-views/CastView';
import { LedgerView } from '../src/core-views/LedgerView';
import { LibraryView } from '../src/core-views/LibraryView';
import { SettingsStrategyView } from '../src/core-views/SettingsStrategyView';
import { WorkbenchView } from '../src/core-views/WorkbenchView';
import { createMemoryHost } from '../src/host/memoryHost';

describe('mobile layout (320-430dp)', () => {
  it('CastView compresses school cards and folds advanced settings by default on mobile', async () => {
    const user = userEvent.setup({ delay: null });
    const host = createMemoryHost();

    render(
      <ThemeProvider>
        <ToastProvider>
          <CastView host={host} onCastComplete={() => {}} />
        </ToastProvider>
      </ThemeProvider>
    );

    const selector = screen.getByTestId('school-selector');
    expect(selector).toHaveClass('grid-cols-3');

    const liuyaoBtn = screen.getByRole('button', { name: /京房纳甲六爻/ });
    expect(liuyaoBtn).toHaveAttribute('aria-pressed', 'true');
    expect(liuyaoBtn).toHaveClass('pointer-coarse:min-h-11');
    // 小屏精致对称分段卡片：居中、最小高度、选中态 ring 与标题强调色
    expect(liuyaoBtn).toHaveClass('items-center');
    expect(liuyaoBtn).toHaveClass('justify-center');
    expect(liuyaoBtn).toHaveClass('min-h-[54px]');
    expect(liuyaoBtn).toHaveClass('ring-1');
    expect(liuyaoBtn).toHaveClass('ring-accent-primary-border');
    expect(liuyaoBtn).toHaveClass('text-center');
    expect(liuyaoBtn).toHaveClass('md:min-h-0');
    expect(liuyaoBtn).toHaveClass('md:items-stretch');
    expect(liuyaoBtn).toHaveClass('md:justify-start');
    expect(liuyaoBtn).toHaveClass('md:text-left');

    // 小屏副标（md:hidden）严格三派隔离
    const liuyaoTagline = within(liuyaoBtn).getByText('纳甲 · 世应');
    expect(liuyaoTagline).toHaveClass('md:hidden');
    expect(liuyaoTagline).toHaveClass('text-[10px]');
    expect(liuyaoTagline).toHaveClass('whitespace-nowrap');
    expect(liuyaoTagline).toHaveClass('text-accent-primary');

    const meihuaBtn = screen.getByRole('button', { name: /梅花易数/ });
    expect(meihuaBtn).toHaveAttribute('aria-pressed', 'false');
    const meihuaTagline = within(meihuaBtn).getByText('体用 · 外应');
    expect(meihuaTagline).toHaveClass('md:hidden');
    expect(meihuaTagline).toHaveClass('text-ink-muted');

    const zhouyiBtn = screen.getByRole('button', { name: /周易古筮/ });
    expect(zhouyiBtn).toHaveAttribute('aria-pressed', 'false');
    const zhouyiTagline = within(zhouyiBtn).getByText('大衍 · 经传');
    expect(zhouyiTagline).toHaveClass('md:hidden');
    expect(zhouyiTagline).toHaveClass('text-ink-muted');

    // 标题行在小屏居中、大屏两端对齐，标题不折行
    const liuyaoTitle = within(liuyaoBtn).getByText('京房纳甲六爻');
    expect(liuyaoTitle).toHaveClass('whitespace-nowrap');
    expect(liuyaoTitle).toHaveClass('text-xs');
    expect(liuyaoTitle).toHaveClass('sm:text-[13px]');
    expect(liuyaoTitle).toHaveClass('md:text-sm');
    expect(liuyaoTitle).toHaveClass('text-accent-primary');
    expect(liuyaoTitle).toHaveClass('md:text-ink-primary');
    expect(liuyaoTitle.parentElement).toHaveClass('justify-center');
    expect(liuyaoTitle.parentElement).toHaveClass('md:justify-between');

    expect(screen.getByRole('button', { name: '下个月换新工作发展如何？' })).toHaveClass(
      'pointer-coarse:min-h-11'
    );
    const sampleRow = screen.getByTestId('cast-sample-prompts');
    expect(sampleRow).toHaveClass('flex-nowrap');
    expect(sampleRow).toHaveClass('overflow-x-auto');

    const toggle = screen.getByTestId('cast-advanced-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveTextContent('高级设置');
    expect(toggle).toHaveClass('md:hidden');
    expect(toggle).toHaveClass('pointer-coarse:min-h-11');

    const panel = screen.getByTestId('cast-advanced-settings');
    expect(panel).toHaveAttribute('data-state', 'closed');
    expect(panel).toHaveClass('hidden');
    expect(panel).toHaveClass('md:flex');

    // 折叠时字段仍保留在 DOM 中，不丢失任何提交数据
    expect(screen.getByLabelText('占问门类（18 类）')).toBeInTheDocument();
    expect(screen.getByLabelText('自占 / 代占主体')).toBeInTheDocument();
    expect(screen.getByLabelText('当地经度')).toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(panel).toHaveAttribute('data-state', 'open');
    expect(panel).not.toHaveClass('hidden');
    expect(panel).toHaveClass('flex');
    expect(panel).toHaveClass('md:flex');

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(panel).toHaveAttribute('data-state', 'closed');
    expect(panel).toHaveClass('hidden');
  });

  it('SettingsStrategyView uses 2-column metrics and single-row scrollable tabs on mobile', async () => {
    const user = userEvent.setup({ delay: null });
    const host = createMemoryHost();
    const auth = await host.apiClient.getAuthState();

    render(
      <ThemeProvider defaultTheme="xuanzhi">
        <ToastProvider>
          <SettingsStrategyView host={host} authState={auth} onAuthChange={() => {}} />
        </ToastProvider>
      </ThemeProvider>
    );

    const metrics = await screen.findByTestId('strategy-metrics-grid');
    expect(metrics).toHaveClass('grid-cols-2');
    expect(metrics).toHaveClass('lg:grid-cols-4');

    const mainTabs = screen.getByTestId('settings-main-tabs');
    expect(mainTabs.className).not.toContain('flex-wrap');
    expect(mainTabs).toHaveClass('w-full');
    expect(mainTabs).toHaveClass('overflow-x-auto');

    for (const name of ['策略与准确度', '主题外观', 'AI 服务配置', '账号与头像', '多通道同步', '关于与典籍']) {
      const tab = screen.getByRole('tab', { name });
      expect(tab).toHaveClass('shrink-0');
      expect(tab).toHaveClass('whitespace-nowrap');
    }

    const subTabs = screen.getByTestId('strategy-sub-tabs');
    expect(subTabs.className).not.toContain('flex-wrap');
    expect(subTabs).toHaveClass('overflow-x-auto');
    for (const name of ['六爻权重', '梅花权重', '周易开关', '解卦风格']) {
      const tab = screen.getByRole('tab', { name });
      expect(tab).toHaveClass('shrink-0');
      expect(tab).toHaveClass('whitespace-nowrap');
    }

    await user.click(screen.getByRole('tab', { name: '多通道同步' }));
    const serverInput = screen.getByLabelText('自建服务器地址');
    expect(serverInput).toHaveClass('min-w-0');
    expect(serverInput.parentElement).toHaveClass('flex-col');
    expect(serverInput.parentElement).toHaveClass('sm:flex-row');
  });

  it('LedgerView folds mobile filters, shows active count, and resets filters', async () => {
    const user = userEvent.setup({ delay: null });
    const host = createMemoryHost();

    render(
      <ThemeProvider>
        <ToastProvider>
          <LedgerView host={host} onOpenReading={() => {}} />
        </ToastProvider>
      </ThemeProvider>
    );

    const toggle = screen.getByTestId('ledger-filter-toggle');
    const panel = screen.getByTestId('ledger-filter-panel');
    expect(screen.getByLabelText('搜索卦录')).toBeInTheDocument();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveTextContent('筛选');
    expect(panel).toHaveAttribute('data-state', 'closed');
    expect(panel).toHaveClass('hidden');
    expect(panel).toHaveClass('md:grid');
    expect(screen.queryByTestId('ledger-filter-count')).not.toBeInTheDocument();
    expect(screen.getByTestId('ledger-filter-status')).toHaveTextContent('已启用筛选：0 项');

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(panel).toHaveAttribute('data-state', 'open');
    expect(panel).not.toHaveClass('hidden');

    await user.click(screen.getByRole('combobox', { name: '按流派筛选' }));
    await user.click(screen.getByRole('option', { name: '六爻' }));

    expect(screen.getByTestId('ledger-filter-count')).toHaveTextContent('1');
    expect(screen.getByTestId('ledger-filter-status')).toHaveTextContent('已启用筛选：1 项');

    const resetButton = screen.getByRole('button', { name: '重置筛选' });
    expect(resetButton).not.toBeDisabled();
    await user.click(resetButton);

    expect(screen.queryByTestId('ledger-filter-count')).not.toBeInTheDocument();
    expect(screen.getByTestId('ledger-filter-status')).toHaveTextContent('已启用筛选：0 项');
    expect(screen.getByRole('button', { name: '重置筛选' })).toBeDisabled();
  });

  it('LibraryView keeps search visible, folds other filters, and resets them', async () => {
    const user = userEvent.setup({ delay: null });

    render(
      <ThemeProvider>
        <LibraryView />
      </ThemeProvider>
    );

    const toggle = screen.getByTestId('library-filter-toggle');
    const panel = screen.getByTestId('library-filter-panel');
    const matrix = screen.getByTestId('hexagram-matrix');
    expect(matrix).toHaveClass('grid-cols-2');
    expect(screen.getByLabelText('搜索六十四卦')).toBeInTheDocument();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(panel).toHaveAttribute('data-state', 'closed');
    expect(panel).toHaveClass('hidden');
    expect(panel).toHaveClass('md:grid');
    expect(screen.queryByTestId('library-filter-count')).not.toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(panel).not.toHaveClass('hidden');

    await user.click(screen.getByRole('combobox', { name: '按八宫筛选' }));
    await user.click(screen.getByRole('option', { name: '乾宫八卦' }));

    expect(screen.getByTestId('library-filter-count')).toHaveTextContent('1');
    expect(screen.getByTestId('library-filter-status')).toHaveTextContent('已启用筛选：1 项');
    expect(matrix.querySelectorAll('[data-hex-number]').length).toBe(8);

    await user.click(screen.getByRole('button', { name: '重置筛选' }));
    expect(screen.queryByTestId('library-filter-count')).not.toBeInTheDocument();
    expect(screen.getByTestId('library-filter-status')).toHaveTextContent('已启用筛选：0 项');
    expect(matrix.querySelectorAll('[data-hex-number]').length).toBe(64);
  });

  it('WorkbenchView keeps hook order when chart transitions from null to loaded', () => {
    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      lines: [7, 8, 7, 8, 9, 6],
      question: '深链加载卦盘不应触发 Hooks 顺序错误',
      datetime: '2025-06-02T10:00:00+08:00'
    });
    expect(chart.casting.lines).toEqual([7, 8, 7, 8, 9, 6]);
    const host = createMemoryHost({ initialCharts: [chart] });

    const { rerender } = render(
      <ThemeProvider>
        <ToastProvider>
          <WorkbenchView host={host} chart={null} onGoCast={() => {}} />
        </ToastProvider>
      </ThemeProvider>
    );
    expect(screen.getByText('当前尚未载入卦盘')).toBeInTheDocument();

    rerender(
      <ThemeProvider>
        <ToastProvider>
          <WorkbenchView host={host} chart={chart} onGoCast={() => {}} />
        </ToastProvider>
      </ThemeProvider>
    );
    expect(screen.getByTestId('workbench-header')).toBeInTheDocument();
    expect(screen.getByTestId('workbench-chart-id')).toHaveTextContent(chart.chartId);
  });

  it('WorkbenchView AI channel selector has responsive width, height and title tooltip', async () => {
    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      lines: [7, 8, 7, 8, 9, 6],
      question: '测试 AI 渠道选择器响应式',
      datetime: '2025-06-02T10:00:00+08:00'
    });
    const host = createMemoryHost({ initialCharts: [chart] });
    await host.storage.upsertAiConfig({
      name: 'DeepSeek 测试渠道',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-test-channel',
      model: 'deepseek-chat',
      isActive: true
    });

    render(
      <ThemeProvider>
        <ToastProvider>
          <WorkbenchView host={host} chart={chart} onGoCast={() => {}} />
        </ToastProvider>
      </ThemeProvider>
    );

    const trigger = await screen.findByRole('combobox', { name: '选择解卦 AI 渠道' });
    expect(trigger).toHaveClass('h-8');
    expect(trigger).toHaveClass('w-full');
    expect(trigger).toHaveClass('min-w-0');
    expect(trigger).toHaveClass('px-2.5');
    expect(trigger).toHaveClass('text-xs');
    expect(trigger).toHaveClass('sm:w-56');
    // 默认选中 __default__ 时 title 为「当前默认激活渠道」
    expect(trigger).toHaveAttribute('title', '当前默认激活渠道');

    // 切换到自定义渠道后 title 跟随更新为完整名称
    await userEvent.setup({ delay: null }).click(trigger);
    await userEvent.setup({ delay: null }).click(screen.getByRole('option', { name: /DeepSeek 测试渠道/ }));
    expect(trigger).toHaveAttribute('title', 'DeepSeek 测试渠道（deepseek-chat）');
  });

  it('WorkbenchView compresses header actions on small screens and constrains AI pane scrolling', async () => {
    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      lines: [7, 8, 7, 8, 9, 6],
      question: '下月项目交付是否顺利推进',
      datetime: '2025-06-02T10:00:00+08:00'
    });
    expect(chart.casting.lines).toEqual([7, 8, 7, 8, 9, 6]);
    const host = createMemoryHost({ initialCharts: [chart] });

    render(
      <ThemeProvider>
        <ToastProvider>
          <WorkbenchView host={host} chart={chart} onGoCast={() => {}} />
        </ToastProvider>
      </ThemeProvider>
    );

    const header = screen.getByTestId('workbench-header');
    expect(header.className).not.toContain('flex-wrap');
    expect(header).toHaveClass('min-w-0');

    const question = screen.getByTestId('workbench-question');
    expect(question).toHaveClass('min-w-0');
    expect(question).toHaveClass('flex-1');
    expect(question).toHaveClass('truncate');

    expect(screen.getByRole('button', { name: /验卦复盘/ })).toBeInTheDocument();

    const copyButton = screen.getByRole('button', { name: '复制盘面' });
    expect(copyButton).toHaveAttribute('aria-label', '复制盘面');
    expect(copyButton).toHaveClass('h-9');
    expect(copyButton).toHaveClass('w-9');
    expect(copyButton).toHaveClass('sm:w-auto');
    const copyLabel = within(copyButton).getByText('复制盘面');
    expect(copyLabel).toHaveClass('hidden');
    expect(copyLabel).toHaveClass('sm:inline');

    const exportButton = screen.getByRole('button', { name: '导出文件' });
    expect(exportButton).toHaveAttribute('aria-label', '导出文件');
    expect(exportButton).toHaveClass('sm:w-auto');
    expect(within(exportButton).getByText('导出文件')).toHaveClass('hidden');
    expect(screen.queryByRole('button', { name: '导出 MD' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '卷宗 HTML' })).not.toBeInTheDocument();

    const aiPane = screen.getByTestId('ai-pane');
    expect(aiPane).toHaveClass('h-full');
    expect(aiPane).toHaveClass('min-h-0');

    const messages = screen.getByTestId('ai-messages');
    expect(messages).toHaveClass('min-h-0');
    expect(messages).toHaveClass('flex-1');
    expect(messages).toHaveClass('overflow-y-auto');

    const banner = screen.getByTestId('locked-chart-banner');
    expect(banner.parentElement?.className || '').not.toContain('flex-wrap');
    const chipRow = screen.getByTestId('quick-followup-chips');
    expect(chipRow).toHaveClass('flex-nowrap');
    expect(chipRow).toHaveClass('overflow-x-auto');

    const followUpInput = screen.getByLabelText('同盘追问输入');
    expect(followUpInput).toHaveClass('min-w-0');
    expect(followUpInput).toHaveClass('flex-1');
  });
});
