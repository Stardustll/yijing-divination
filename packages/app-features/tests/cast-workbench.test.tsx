import { divine } from '@yijing/core';
import { ThemeProvider, ToastProvider } from '@yijing/ui';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CastView } from '../src/core-views/CastView';
import { WorkbenchView } from '../src/core-views/WorkbenchView';
import type { AiSseEvent } from '@yijing/contracts';
import { createMemoryHost } from '../src/host/memoryHost';
import {
  CAST_PREFERENCES_STORAGE_KEY,
  DEFAULT_CAST_PREFERENCES
} from '../src/lib/castPreferences';
import { coreChartToSvgProps } from '../src/lib/chartMapper';
import { YijingApp } from '../src/shell/YijingApp';

/** 渲染纯净起卦视图（Theme + Toast 包裹）。 */
function renderCastView(host: ReturnType<typeof createMemoryHost>) {
  return render(
    <ThemeProvider>
      <ToastProvider>
        <CastView host={host} onCastComplete={() => {}} />
      </ToastProvider>
    </ThemeProvider>
  );
}

describe('CastView & WorkbenchView core flows', () => {
  beforeEach(() => {
    window.localStorage.removeItem(CAST_PREFERENCES_STORAGE_KEY);
  });

  afterEach(() => {
    window.localStorage.removeItem(CAST_PREFERENCES_STORAGE_KEY);
  });

  it('supports all 3 schools, auto-classifies 18 categories, shows clarity hint, and navigates to Workbench on cast', async () => {
    const user = userEvent.setup({ delay: null });
    const host = createMemoryHost();

    render(<YijingApp host={host} initialSpace="cast" />);

    // 1. 切换三大流派按钮均可用
    const meihuaBtn = screen.getByRole('button', { name: /梅花易数/ });
    const zhouyiBtn = screen.getByRole('button', { name: /周易古筮/ });
    const liuyaoBtn = screen.getByRole('button', { name: /京房纳甲六爻/ });

    await user.click(meihuaBtn);
    expect(screen.getByText('梅花易数起卦法（先天象数）')).toBeInTheDocument();

    await user.click(zhouyiBtn);
    expect(screen.getByLabelText('起卦仪轨')).toBeInTheDocument();

    await user.click(liuyaoBtn);

    // 2. 输入模糊问句触发清晰度提示，再输入明确求财问句触发自动分类
    const questionBox = screen.getByLabelText('占问事项');
    await user.type(questionBox, '算一卦');
    expect(screen.getByTestId('clarity-hint')).toBeInTheDocument();

    await user.clear(questionBox);
    await user.type(questionBox, '本月合作投资生意能否顺利求财回款？');
    expect(screen.getByTestId('classified-category-badge')).toHaveTextContent('求财');

    // 3. 点击即刻成六爻 -> 落盘保存并直达 WorkbenchView
    await user.click(screen.getByRole('button', { name: '即刻成六爻' }));

    await waitFor(
      () => {
        expect(screen.getByTestId('workbench-chart-id')).toBeInTheDocument();
      },
      { timeout: 5000 }
    );
    const saved = await host.storage.listReadings();
    expect(saved.total).toBe(1);
    expect(saved.items[0].mode).toBe('liuyao');
  });

  it('enforces strict school isolation in WorkbenchView for Meihua (zero Liuyao terms) and supports line click linkage + locked-chartId follow-up', async () => {
    const user = userEvent.setup({ delay: null });
    const meihuaChart = divine({
      mode: 'meihua',
      method: 'numbers',
      numbers: [3, 8],
      question: '本月项目推进走势如何',
      datetime: '2025-05-10T10:30:00+08:00'
    });
    const host = createMemoryHost({
      initialCharts: [meihuaChart],
      apiOverrides: {
        streamInterpret: async (_req, onEvent) => {
          const text = '卦象总览与定性主线：大象已成，世应得位。';
          await onEvent({ type: 'delta', text } as AiSseEvent);
          const strategy = await host.storage.getActiveStrategy();
          const record = await host.storage.appendInterpretation({
            clientUid: 'test-interpret-a',
            chartId: meihuaChart.chartId,
            role: 'assistant',
            content: text,
            providerName: 'openai',
            model: 'gpt-4o-mini',
            strategyVersionId: strategy.id,
            strategyVersion: strategy.version,
            promptSnapshot: null,
            usage: null,
            createdAt: new Date().toISOString()
          });
          await onEvent({
            type: 'done',
            chartId: meihuaChart.chartId,
            interpretation: text,
            interpretationRecord: record,
            provider: 'openai',
            model: 'gpt-4o-mini',
            latencyMs: 1,
            isManaged: false
          } as AiSseEvent);
        },
        streamFollowUp: async (req, onEvent) => {
          const text = `同盘追问研判：${req.question} 与原盘 ${req.chartId}`;
          await onEvent({ type: 'delta', text } as AiSseEvent);
          const strategy = await host.storage.getActiveStrategy();
          const record = await host.storage.appendInterpretation({
            clientUid: 'test-followup-a',
            chartId: req.chartId,
            role: 'assistant',
            content: text,
            providerName: 'openai',
            model: 'gpt-4o-mini',
            strategyVersionId: strategy.id,
            strategyVersion: strategy.version,
            promptSnapshot: null,
            usage: null,
            createdAt: new Date().toISOString()
          });
          await onEvent({
            type: 'done',
            chartId: req.chartId,
            interpretation: text,
            interpretationRecord: record,
            provider: 'openai',
            model: 'gpt-4o-mini',
            latencyMs: 1,
            isManaged: false
          } as AiSseEvent);
        }
      }
    });

    // 验证 coreChartToSvgProps 严不混入六爻字段
    const mapped = coreChartToSvgProps(meihuaChart);
    expect(mapped.school).toBe('meihua');
    expect(mapped.sanhe).toBeUndefined();
    for (const line of mapped.lines) {
      expect(line.liuqin).toBeUndefined();
      expect(line.liushen).toBeUndefined();
      expect(line.isShi).toBeUndefined();
      expect(line.isYing).toBeUndefined();
    }

    render(
      <ThemeProvider>
        <ToastProvider>
          <WorkbenchView host={host} chart={meihuaChart} onGoCast={() => {}} />
        </ToastProvider>
      </ThemeProvider>
    );

    // 梅花视图严禁出现六爻专属「世」「应」「旬空」「月破」
    const chartSection = screen.getByLabelText('梅花易数排盘视图');
    expect(chartSection).toHaveAttribute('data-school', 'meihua');
    expect(chartSection.textContent).not.toContain('青龙');
    expect(chartSection.textContent).not.toContain('妻财');
    expect(screen.queryByText(/旬空：/)).not.toBeInTheDocument();

    // 点击第 3 爻触发经传栏高亮联动
    const row3 = chartSection.querySelector('[data-line-row="3"]') as HTMLElement;
    expect(row3).not.toBeNull();
    await user.click(row3);

    const yaoci3 = screen.getByTestId('classics-pane').querySelector('[data-yaoci-line="3"]');
    expect(yaoci3).toHaveAttribute('data-highlighted', 'true');

    // 验证原盘 chartId 锁定提示 + AI 解卦与多轮追问
    expect(screen.getByTestId('locked-chart-banner')).toHaveTextContent(meihuaChart.chartId);
    await user.click(screen.getByRole('button', { name: '开始 AI 解卦' }));
    await waitFor(() => {
      expect(screen.getByTestId('ai-pane').textContent).toContain('卦象总览与定性主线');
      expect(screen.queryByRole('button', { name: '停止生成' })).not.toBeInTheDocument();
    });

    const followUpInput = screen.getByLabelText('同盘追问输入');
    await user.type(followUpInput, '具体风险点在哪里？');
    await user.click(screen.getByRole('button', { name: '追问' }));
    await waitFor(() => {
      expect(screen.getByTestId('ai-pane').textContent).toContain('同盘追问研判');
      expect(screen.getByTestId('ai-pane').textContent).toContain(meihuaChart.chartId);
      expect(screen.queryByRole('button', { name: '停止生成' })).not.toBeInTheDocument();
    });
  });

  it('shows unconfigured AI guidance with entry to AI settings when no channel is active', async () => {
    const user = userEvent.setup({ delay: null });
    const meihuaChart = divine({
      mode: 'meihua',
      method: 'numbers',
      numbers: [3, 8],
      question: '未配置 AI 引导态验证',
      datetime: '2025-05-10T10:30:00+08:00'
    });
    const host = createMemoryHost({ initialCharts: [meihuaChart] });
    const goSettings: string[] = [];

    render(
      <ThemeProvider>
        <ToastProvider>
          <WorkbenchView
            host={host}
            chart={meihuaChart}
            onGoCast={() => {}}
            onGoSettings={() => goSettings.push('settings')}
          />
        </ToastProvider>
      </ThemeProvider>
    );

    const guide = await screen.findByTestId('ai-unconfigured-guide');
    expect(guide.textContent).toContain('尚未配置 AI 解卦渠道');
    await user.click(screen.getByRole('button', { name: /前往 AI 设置/ }));
    expect(goSettings).toEqual(['settings']);
  });

  it('supports Meihua text casting in CastView', async () => {
    const user = userEvent.setup({ delay: null });
    const host = createMemoryHost();
    let castedChartId = '';

    render(
      <ThemeProvider>
        <ToastProvider>
          <CastView
            host={host}
            onCastComplete={(c) => {
              castedChartId = c.chartId;
            }}
          />
        </ToastProvider>
      </ThemeProvider>
    );

    await user.click(screen.getByRole('button', { name: /梅花易数/ }));
    await user.click(screen.getByRole('tab', { name: '字占起卦' }));
    await user.type(screen.getByLabelText(/输入所触汉字/), '春风');
    await user.click(screen.getByRole('button', { name: '按字占排梅花盘' }));

    await waitFor(() => {
      expect(castedChartId).toMatch(/^YJ-/);
    });
  });

  it('resets classicTab to ben when switching from moving hexagram to static hexagram', async () => {
    const user = userEvent.setup({ delay: null });
    const host = createMemoryHost();
    const movingChart = divine({
      mode: 'liuyao',
      method: 'manual',
      lines: [9, 7, 7, 7, 7, 7],
      question: '动爻卦例'
    });
    const staticChart = divine({
      mode: 'liuyao',
      method: 'manual',
      lines: [7, 7, 7, 7, 7, 7],
      question: '静卦卦例'
    });
    await host.storage.saveReading(movingChart);
    await host.storage.saveReading(staticChart);

    const { rerender } = render(
      <ThemeProvider>
        <ToastProvider>
          <WorkbenchView host={host} chart={movingChart} onGoCast={() => {}} />
        </ToastProvider>
      </ThemeProvider>
    );

    await user.click(screen.getByRole('tab', { name: /变卦/ }));
    expect(screen.getByRole('tab', { name: /变卦/ })).toHaveAttribute('aria-selected', 'true');

    rerender(
      <ThemeProvider>
        <ToastProvider>
          <WorkbenchView host={host} chart={staticChart} onGoCast={() => {}} />
        </ToastProvider>
      </ThemeProvider>
    );

    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /本卦/ })).toHaveAttribute('aria-selected', 'true');
    });
  });

  it('persists stable casting preferences and restores them after remount', async () => {
    const user = userEvent.setup({ delay: null });
    const host = createMemoryHost();

    const first = renderCastView(host);
    await user.click(screen.getByRole('button', { name: /梅花易数/ }));
    await user.click(screen.getByRole('tab', { name: '报数起卦' }));
    await user.click(screen.getByLabelText('启用真太阳时经度修正'));
    const lonInput = screen.getByLabelText('当地经度');
    await user.clear(lonInput);
    await user.type(lonInput, '104.07');
    await user.click(screen.getByRole('button', { name: '00:00 换日' }));

    const saved = JSON.parse(window.localStorage.getItem(CAST_PREFERENCES_STORAGE_KEY) || '{}') as Record<string, unknown>;
    expect(saved.school).toBe('meihua');
    expect(saved.meihuaMethod).toBe('numbers');
    expect(saved.useTrueSolarTime).toBe(true);
    expect(saved.dayBoundary).toBe('midnight_00');
    first.unmount();

    renderCastView(host);
    expect(screen.getByText('梅花易数起卦法（先天象数）')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '报数起卦' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByLabelText('启用真太阳时经度修正')).toBeChecked();
    expect(screen.getByLabelText('当地经度')).toHaveValue(104.07);
    const restored = JSON.parse(window.localStorage.getItem(CAST_PREFERENCES_STORAGE_KEY) || '{}') as Record<string, unknown>;
    expect(restored.dayBoundary).toBe('midnight_00');
  });

  it('falls back to defaults when stored preference JSON is corrupted or out of range', () => {
    const host = createMemoryHost();
    window.localStorage.setItem(CAST_PREFERENCES_STORAGE_KEY, '{broken json');
    const first = renderCastView(host);
    expect(screen.getByRole('button', { name: /京房纳甲六爻/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('启用真太阳时经度修正')).not.toBeChecked();
    first.unmount();

    window.localStorage.setItem(
      CAST_PREFERENCES_STORAGE_KEY,
      JSON.stringify({ school: 'bogus', ritualMode: 'x', meihuaMethod: 'y', useTrueSolarTime: 'yes', longitude: '999', dayBoundary: 'z' })
    );
    renderCastView(host);
    expect(screen.getByRole('button', { name: /京房纳甲六爻/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('启用真太阳时经度修正')).not.toBeChecked();
    expect(screen.getByLabelText('当地经度')).toHaveValue(Number(DEFAULT_CAST_PREFERENCES.longitude));
  });

  it('falls back to default longitude when stored value is an empty or blank string', () => {
    const host = createMemoryHost();
    window.localStorage.setItem(
      CAST_PREFERENCES_STORAGE_KEY,
      JSON.stringify({ ...DEFAULT_CAST_PREFERENCES, longitude: '' })
    );
    const first = renderCastView(host);
    expect(screen.getByLabelText('当地经度')).toHaveValue(Number(DEFAULT_CAST_PREFERENCES.longitude));
    first.unmount();

    window.localStorage.setItem(
      CAST_PREFERENCES_STORAGE_KEY,
      JSON.stringify({ ...DEFAULT_CAST_PREFERENCES, longitude: '   ' })
    );
    renderCastView(host);
    expect(screen.getByLabelText('当地经度')).toHaveValue(Number(DEFAULT_CAST_PREFERENCES.longitude));
  });

  it('keeps saving preferences after clicking reset while already at defaults', async () => {
    const user = userEvent.setup({ delay: null });
    const host = createMemoryHost();
    renderCastView(host);

    // 默认态点击复位：不触发状态变化，skip 标记不得滞留。
    await user.click(screen.getByTestId('cast-reset-preferences'));
    expect(window.localStorage.getItem(CAST_PREFERENCES_STORAGE_KEY)).toBeNull();

    // 立即切换流派，必须正常落盘。
    await user.click(screen.getByRole('button', { name: /梅花易数/ }));
    const saved = JSON.parse(window.localStorage.getItem(CAST_PREFERENCES_STORAGE_KEY) || '{}') as Record<string, unknown>;
    expect(saved.school).toBe('meihua');
  });

  it('resets preferences to defaults and removes the storage key on reset click', async () => {
    const user = userEvent.setup({ delay: null });
    const host = createMemoryHost();
    renderCastView(host);

    await user.click(screen.getByRole('button', { name: /梅花易数/ }));
    await user.click(screen.getByLabelText('启用真太阳时经度修正'));
    expect(window.localStorage.getItem(CAST_PREFERENCES_STORAGE_KEY)).not.toBeNull();

    await user.click(screen.getByTestId('cast-reset-preferences'));
    expect(window.localStorage.getItem(CAST_PREFERENCES_STORAGE_KEY)).toBeNull();
    expect(screen.getByRole('button', { name: /京房纳甲六爻/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('启用真太阳时经度修正')).not.toBeChecked();
    expect(screen.getByLabelText('当地经度')).toHaveValue(Number(DEFAULT_CAST_PREFERENCES.longitude));
  });
});
