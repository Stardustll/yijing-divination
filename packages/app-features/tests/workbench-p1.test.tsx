import type { AiSseEvent, InterpretRequest } from '@yijing/contracts';
import { divine } from '@yijing/core';
import { ThemeProvider, ToastProvider } from '@yijing/ui';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkbenchView } from '../src/core-views/WorkbenchView';
import { createMemoryHost } from '../src/host/memoryHost';
import {
  CUSTOM_FOLLOWUP_CHIPS_STORAGE_KEY,
  MAX_CUSTOM_CHIPS_PER_SCHOOL,
  addCustomFollowUpChip,
  loadCustomFollowUpChips
} from '../src/lib/customFollowUpChips';

function clearChipsStorage() {
  window.localStorage.removeItem(CUSTOM_FOLLOWUP_CHIPS_STORAGE_KEY);
}

describe('P1-3 dual-model comparison & custom quick follow-up chips', () => {
  beforeEach(clearChipsStorage);
  afterEach(clearChipsStorage);

  it('enforces three-school isolation, length/count caps, and filters polluted legacy entries on load', () => {
    // 1. 梅花与周易拦截六爻 10 个禁用术语
    const empty = loadCustomFollowUpChips();
    const forbiddenMeihua = addCustomFollowUpChip(empty, 'meihua', '帮我看看用神旺衰');
    expect(forbiddenMeihua.ok).toBe(false);
    const forbiddenZhouyi = addCustomFollowUpChip(empty, 'zhouyi', '分析世应关系');
    expect(forbiddenZhouyi.ok).toBe(false);

    // 2. 六爻允许这些术语
    const allowedLiuyao = addCustomFollowUpChip(empty, 'liuyao', '细析用神与世应');
    expect(allowedLiuyao.ok).toBe(true);

    // 3. 长度上限与每派 8 条上限
    const tooLong = addCustomFollowUpChip(empty, 'meihua', '体'.repeat(41));
    expect(tooLong.ok).toBe(false);
    let map = empty;
    for (let i = 1; i <= MAX_CUSTOM_CHIPS_PER_SCHOOL; i += 1) {
      const added = addCustomFollowUpChip(map, 'meihua', `梅花追问${i}`);
      expect(added.ok).toBe(true);
      if (added.ok) map = added.next;
    }
    expect(addCustomFollowUpChip(map, 'meihua', '超出上限').ok).toBe(false);

    // 4. 读盘时静默过滤历史污染词
    window.localStorage.setItem(
      CUSTOM_FOLLOWUP_CHIPS_STORAGE_KEY,
      JSON.stringify({
        liuyao: ['六神解析'],
        meihua: ['体用趋势', '偷渡旬空词', '偷渡月破词'],
        zhouyi: ['爻辞重点', '偷渡伏神词']
      })
    );
    const loaded = loadCustomFollowUpChips();
    expect(loaded.liuyao).toEqual(['六神解析']);
    expect(loaded.meihua).toEqual(['体用趋势']);
    expect(loaded.zhouyi).toEqual(['爻辞重点']);
  });

  it('manages custom follow-up chips in WorkbenchView dialog with school isolation and click-to-fill', async () => {
    const user = userEvent.setup({ delay: null });
    const meihuaChart = divine({
      mode: 'meihua',
      method: 'numbers',
      numbers: [3, 5],
      question: '梅花自定义追问测试'
    });
    const host = createMemoryHost({ initialCharts: [meihuaChart] });

    render(
      <ThemeProvider>
        <ToastProvider>
          <WorkbenchView host={host} chart={meihuaChart} onGoCast={() => {}} />
        </ToastProvider>
      </ThemeProvider>
    );

    await user.click(screen.getByTestId('custom-chips-open'));
    const input = await screen.findByLabelText('新增快捷追问词');

    // 梅花模式下输入六爻禁用词被显式拦截
    await user.type(input, '检查用神与忌神');
    await user.click(screen.getByRole('button', { name: '添加' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('用神');

    // 合规词添加成功并出现在快捷追问栏，点击后自动填入输入框
    await user.clear(input);
    await user.type(input, '梳理三个关键时间点');
    await user.click(screen.getByRole('button', { name: '添加' }));
    await user.click(screen.getByRole('button', { name: '关闭' }));

    const chipRow = screen.getByTestId('quick-followup-chips');
    const customChip = within(chipRow).getByRole('button', { name: '梳理三个关键时间点' });
    await user.click(customChip);
    expect(screen.getByLabelText('同盘追问输入')).toHaveValue('梳理三个关键时间点');

    // 再次打开弹窗删除与清空本派
    await user.click(screen.getByTestId('custom-chips-open'));
    await user.click(screen.getByRole('button', { name: '删除追问词 梳理三个关键时间点' }));
    expect(screen.getByText('暂无自定义追问词')).toBeInTheDocument();
  });

  it('runs parallel dual-model comparison with independent reasoning and persisted refresh', async () => {
    const user = userEvent.setup({ delay: null });
    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'p13-dual-compare',
      question: '双模型对比测试'
    });
    const host = createMemoryHost({ initialCharts: [chart] });
    const cfgA = await host.storage.upsertAiConfig({
      name: '渠道甲',
      provider: 'openai',
      baseUrl: 'https://a.example.org/v1',
      apiKey: 'sk-aaa',
      model: 'model-a',
      isActive: true
    });
    const cfgB = await host.storage.upsertAiConfig({
      name: '渠道乙',
      provider: 'deepseek',
      baseUrl: 'https://b.example.org/v1',
      apiKey: 'sk-bbb',
      model: 'model-b',
      isActive: false
    });

    const streamSpy = vi
      .spyOn(host.apiClient, 'streamInterpret')
      .mockImplementation(async (req: InterpretRequest, onEvent: (e: AiSseEvent) => void) => {
        const isA = req.aiConfigId === cfgA.id;
        onEvent({ type: 'reasoning', text: isA ? '甲思考链' : '乙思考链' });
        onEvent({ type: 'delta', text: isA ? '甲结论：稳步推进' : '乙结论：先守后攻' });
        const content = isA ? '甲结论：稳步推进' : '乙结论：先守后攻';
        const saved = await host.storage.appendInterpretation({
          clientUid: isA ? 'cmp-a-1' : 'cmp-b-1',
          chartId: chart.chartId,
          role: 'assistant',
          content,
          providerName: isA ? cfgA.name : cfgB.name,
          model: isA ? cfgA.model : cfgB.model,
          strategyVersionId: null,
          promptSnapshot: null,
          usage: null,
          createdAt: new Date().toISOString()
        });
        onEvent({
          type: 'done',
          chartId: chart.chartId,
          interpretation: content,
          interpretationRecord: saved,
          provider: isA ? 'openai' : 'deepseek',
          model: isA ? cfgA.model : cfgB.model,
          latencyMs: 10,
          isManaged: false,
          usage: null
        });
      });

    render(
      <ThemeProvider>
        <ToastProvider>
          <WorkbenchView host={host} chart={chart} onGoCast={() => {}} />
        </ToastProvider>
      </ThemeProvider>
    );

    const compareBtn = await screen.findByTestId('ai-compare-toggle');
    await user.click(compareBtn);

    const panel = screen.getByTestId('dual-model-compare-panel');
    await user.click(within(panel).getByRole('button', { name: '开始对比' }));

    await waitFor(() => {
      expect(streamSpy).toHaveBeenCalledTimes(2);
      expect(within(panel).getByTestId('compare-slot-A')).toHaveTextContent('甲结论：稳步推进');
      expect(within(panel).getByTestId('compare-slot-B')).toHaveTextContent('乙结论：先守后攻');
    });
    expect(within(panel).getByTestId('compare-slot-A')).toHaveTextContent('甲思考链');
    expect(within(panel).getByTestId('compare-slot-B')).toHaveTextContent('乙思考链');

    const calledIds = streamSpy.mock.calls.map((call) => call[0].aiConfigId);
    expect(calledIds).toEqual(expect.arrayContaining([cfgA.id, cfgB.id]));

    // 持久化列表已刷新并包含两条各自渠道标识的解读记录
    await waitFor(() => {
      const msgs = screen.getByTestId('ai-messages');
      expect(msgs).toHaveTextContent('渠道甲 · model-a');
      expect(msgs).toHaveTextContent('渠道乙 · model-b');
    });
  });

  it('hides dual-model compare toggle when fewer than 2 AI configs exist', async () => {
    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'p13-single-cfg',
      question: '单渠道隐藏对比'
    });
    const host = createMemoryHost({ initialCharts: [chart] });
    await host.storage.upsertAiConfig({
      name: '唯一渠道',
      provider: 'openai',
      baseUrl: 'https://only.example.org/v1',
      apiKey: 'sk-only',
      model: 'model-only',
      isActive: true
    });

    render(
      <ThemeProvider>
        <ToastProvider>
          <WorkbenchView host={host} chart={chart} onGoCast={() => {}} />
        </ToastProvider>
      </ThemeProvider>
    );

    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: '选择解卦 AI 渠道' })).toBeInTheDocument();
    });
    expect(screen.queryByTestId('ai-compare-toggle')).not.toBeInTheDocument();
  });

  it('aborts both parallel comparison streams on Stop All', async () => {
    const user = userEvent.setup({ delay: null });
    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'p13-abort-all',
      question: '双模型中止测试'
    });
    const host = createMemoryHost({ initialCharts: [chart] });
    await host.storage.upsertAiConfig({
      name: '渠道甲',
      provider: 'openai',
      baseUrl: 'https://a.example.org/v1',
      apiKey: 'sk-aaa',
      model: 'model-a',
      isActive: true
    });
    await host.storage.upsertAiConfig({
      name: '渠道乙',
      provider: 'deepseek',
      baseUrl: 'https://b.example.org/v1',
      apiKey: 'sk-bbb',
      model: 'model-b',
      isActive: false
    });

    const signals: AbortSignal[] = [];
    vi.spyOn(host.apiClient, 'streamInterpret').mockImplementation(
      (_req: InterpretRequest, onEvent: (e: AiSseEvent) => void, signal?: AbortSignal) =>
        new Promise<void>((_resolve, reject) => {
          if (signal) {
            signals.push(signal);
            signal.addEventListener('abort', () => {
              reject(new DOMException('aborted', 'AbortError'));
            });
          }
          onEvent({ type: 'delta', text: '流式片段…' });
        })
    );

    render(
      <ThemeProvider>
        <ToastProvider>
          <WorkbenchView host={host} chart={chart} onGoCast={() => {}} />
        </ToastProvider>
      </ThemeProvider>
    );

    await user.click(await screen.findByTestId('ai-compare-toggle'));
    const panel = screen.getByTestId('dual-model-compare-panel');
    await user.click(within(panel).getByRole('button', { name: '开始对比' }));

    await waitFor(() => expect(signals).toHaveLength(2));
    await user.click(within(panel).getByRole('button', { name: '停止全部' }));

    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(true);
    await waitFor(() => {
      expect(within(panel).getByTestId('compare-slot-A')).toHaveTextContent('已中止');
      expect(within(panel).getByTestId('compare-slot-B')).toHaveTextContent('已中止');
    });
  });

  it('aborts both in-flight streams and discards late events when switching charts', async () => {
    const user = userEvent.setup({ delay: null });
    const chartA = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'p13-switch-a',
      question: '切盘甲卦'
    });
    const chartB = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'p13-switch-b',
      question: '切盘乙卦'
    });
    const host = createMemoryHost({ initialCharts: [chartA, chartB] });
    await host.storage.upsertAiConfig({
      name: '渠道甲',
      provider: 'openai',
      baseUrl: 'https://a.example.org/v1',
      apiKey: 'sk-aaa',
      model: 'model-a',
      isActive: true
    });
    await host.storage.upsertAiConfig({
      name: '渠道乙',
      provider: 'deepseek',
      baseUrl: 'https://b.example.org/v1',
      apiKey: 'sk-bbb',
      model: 'model-b',
      isActive: false
    });

    const signals: AbortSignal[] = [];
    const handlers: Array<(e: AiSseEvent) => void> = [];
    vi.spyOn(host.apiClient, 'streamInterpret').mockImplementation(
      (_req: InterpretRequest, onEvent: (e: AiSseEvent) => void, signal?: AbortSignal) =>
        new Promise<void>((_resolve, reject) => {
          handlers.push(onEvent);
          if (signal) {
            signals.push(signal);
            signal.addEventListener('abort', () => {
              reject(new DOMException('aborted', 'AbortError'));
            });
          }
          onEvent({ type: 'delta', text: '甲卦流式片段' });
        })
    );

    const { rerender } = render(
      <ThemeProvider>
        <ToastProvider>
          <WorkbenchView host={host} chart={chartA} onGoCast={() => {}} />
        </ToastProvider>
      </ThemeProvider>
    );

    await user.click(await screen.findByTestId('ai-compare-toggle'));
    const panel = screen.getByTestId('dual-model-compare-panel');
    await user.click(within(panel).getByRole('button', { name: '开始对比' }));

    await waitFor(() => expect(signals).toHaveLength(2));
    expect(within(panel).getByTestId('compare-slot-A')).toHaveTextContent('甲卦流式片段');

    // 切换至乙卦：应立即中止甲卦两路流并清空槽位，迟到事件必须被丢弃
    rerender(
      <ThemeProvider>
        <ToastProvider>
          <WorkbenchView host={host} chart={chartB} onGoCast={() => {}} />
        </ToastProvider>
      </ThemeProvider>
    );

    await waitFor(() => {
      expect(signals[0]?.aborted).toBe(true);
      expect(signals[1]?.aborted).toBe(true);
    });

    act(() => {
      for (const emit of handlers) {
        emit({ type: 'delta', text: '甲卦迟到脏片段' });
      }
    });

    const refreshedPanel = screen.getByTestId('dual-model-compare-panel');
    expect(refreshedPanel).not.toHaveTextContent('甲卦迟到脏片段');
    expect(refreshedPanel).not.toHaveTextContent('甲卦流式片段');
    expect(within(refreshedPanel).getByTestId('compare-slot-A')).toHaveTextContent('待运行');
    expect(within(refreshedPanel).getByTestId('compare-slot-B')).toHaveTextContent('待运行');
  });
});
