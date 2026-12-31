import { divine, type ChartResult } from '@yijing/core';
import { ThemeProvider, ToastProvider } from '@yijing/ui';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { AiInterpretationRecord, AiSseEvent } from '@yijing/contracts';
import { WorkbenchView } from '../src/core-views/WorkbenchView';
import { createMemoryHost } from '../src/host/memoryHost';
import { buildMarkdownReport } from '../src/lib/markdownReport';

/** 渲染工作台视图（Theme + Toast 包裹）。 */
function renderWorkbench(host: ReturnType<typeof createMemoryHost>, chart: ChartResult) {
  return render(
    <ThemeProvider>
      <ToastProvider>
        <WorkbenchView host={host} chart={chart} onGoCast={() => {}} />
      </ToastProvider>
    </ThemeProvider>
  );
}

/** 构造测试用梅花原盘（固定起卦数保证确定性）。 */
function makeMeihuaChart(question: string): ChartResult {
  return divine({
    mode: 'meihua',
    method: 'numbers',
    numbers: [3, 8],
    question,
    datetime: '2025-05-10T10:30:00+08:00'
  });
}

/** 生成一次完整 assistant 回合的 SSE 事件流（可选推理段）。 */
function makeAssistantDone(_chart: ChartResult, content: string, uid: string, reasoning?: string) {
  return async (
    req: { chartId?: string; question?: string },
    onEvent: (event: AiSseEvent) => void,
    host: ReturnType<typeof createMemoryHost>
  ) => {
    if (reasoning) await onEvent({ type: 'reasoning', text: reasoning } as AiSseEvent);
    await onEvent({ type: 'delta', text: content } as AiSseEvent);
    const strategy = await host.storage.getActiveStrategy();
    // 追问场景：先将用户追问落盘（与真实 host 行为一致）
    if (req.question?.trim()) {
      await host.storage.appendInterpretation({
        clientUid: `${uid}-user`,
        chartId: req.chartId ?? '',
        role: 'user',
        content: req.question.trim(),
        providerName: 'openai',
        model: 'gpt-4o-mini',
        strategyVersionId: strategy.id,
        strategyVersion: strategy.version,
        promptSnapshot: null,
        usage: null,
        createdAt: new Date().toISOString()
      });
    }
    const record = await host.storage.appendInterpretation({
      clientUid: uid,
      chartId: req.chartId ?? '',
      role: 'assistant',
      content,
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
      chartId: req.chartId ?? '',
      interpretation: content,
      interpretationRecord: record,
      provider: 'openai',
      model: 'gpt-4o-mini',
      latencyMs: 1,
      isManaged: false
    } as AiSseEvent);
  };
}

describe('WorkbenchView AI conversation UX (P0-4)', () => {
  it('shows retry banner on first interpret failure and recovers via one-click retry', async () => {
    const user = userEvent.setup({ delay: null });
    const chart = makeMeihuaChart('首轮失败重试验证');
    let calls = 0;
    const host = createMemoryHost({
      initialCharts: [chart],
      apiOverrides: {
        streamInterpret: async (req, onEvent) => {
          calls += 1;
          if (calls === 1) throw new Error('upstream connection reset');
          await makeAssistantDone(chart, '重试后的完整解卦正文。', 'retry-ok-1')(req, onEvent, host);
        }
      }
    });
    renderWorkbench(host, chart);

    await user.click(screen.getByRole('button', { name: '开始 AI 解卦' }));
    const banner = await screen.findByTestId('ai-retry-banner');
    expect(banner.textContent).toContain('AI 解卦失败');
    expect(banner.textContent).toContain('upstream connection reset');

    await user.click(screen.getByRole('button', { name: '一键重试' }));
    await waitFor(() => {
      expect(screen.getByTestId('ai-pane').textContent).toContain('重试后的完整解卦正文。');
    });
    expect(screen.queryByTestId('ai-retry-banner')).not.toBeInTheDocument();
    expect(calls).toBe(2);
  });

  it('shows retry banner on follow-up SSE error and retries with original question', async () => {
    const user = userEvent.setup({ delay: null });
    const chart = makeMeihuaChart('追问失败重试验证');
    let followUpCalls = 0;
    const questions: string[] = [];
    const host = createMemoryHost({
      initialCharts: [chart],
      apiOverrides: {
        streamInterpret: async (req, onEvent) => {
          await makeAssistantDone(chart, '首轮解卦正文。', 'interpret-1')(req, onEvent, host);
        },
        streamFollowUp: async (req, onEvent) => {
          followUpCalls += 1;
          questions.push(req.question);
          if (followUpCalls === 1) {
            await onEvent({ type: 'error', error: 'managed quota exceeded' } as AiSseEvent);
            return;
          }
          await makeAssistantDone(chart, `追问成功：${req.question}`, 'followup-ok-1')(req, onEvent, host);
        }
      }
    });
    renderWorkbench(host, chart);

    await user.click(screen.getByRole('button', { name: '开始 AI 解卦' }));
    await waitFor(() => {
      expect(screen.getByTestId('ai-pane').textContent).toContain('首轮解卦正文。');
    });

    await user.type(screen.getByLabelText('同盘追问输入'), '应期在什么时候？');
    await user.click(screen.getByRole('button', { name: '追问' }));
    const banner = await screen.findByTestId('ai-retry-banner');
    expect(banner.textContent).toContain('同盘追问失败');
    expect(banner.textContent).toContain('managed quota exceeded');

    await user.click(screen.getByRole('button', { name: '一键重试' }));
    await waitFor(() => {
      expect(screen.getByTestId('ai-pane').textContent).toContain('追问成功：应期在什么时候？');
    });
    expect(screen.queryByTestId('ai-retry-banner')).not.toBeInTheDocument();
    expect(questions).toEqual(['应期在什么时候？', '应期在什么时候？']);
  });

  it('regenerates first turn via startInterpret and follow-up turn via original question without touching draft input', async () => {
    const user = userEvent.setup({ delay: null });
    const chart = makeMeihuaChart('重新生成验证');
    let interpretCalls = 0;
    const followUpQuestions: string[] = [];
    const host = createMemoryHost({
      initialCharts: [chart],
      apiOverrides: {
        streamInterpret: async (req, onEvent) => {
          interpretCalls += 1;
          await makeAssistantDone(chart, `第 ${interpretCalls} 次深度解卦。`, `interpret-${interpretCalls}`)(
            req,
            onEvent,
            host
          );
        },
        streamFollowUp: async (req, onEvent) => {
          followUpQuestions.push(req.question);
          await makeAssistantDone(chart, `追问答复：${req.question}`, `followup-${followUpQuestions.length}`)(
            req,
            onEvent,
            host
          );
        }
      }
    });
    renderWorkbench(host, chart);

    // 首轮解卦 + 一轮追问（等待 assistant 气泡数确认回合全部落盘渲染）
    await user.click(screen.getByRole('button', { name: '开始 AI 解卦' }));
    await waitFor(() => {
      expect(document.querySelectorAll('[data-turn-role="assistant"]').length).toBe(1);
    });
    await user.type(screen.getByLabelText('同盘追问输入'), '再细看风险');
    await user.click(screen.getByRole('button', { name: '追问' }));
    await waitFor(() => {
      expect(document.querySelectorAll('[data-turn-role="assistant"]').length).toBe(2);
    });
    expect(screen.getByTestId('ai-pane').textContent).toContain('追问答复：再细看风险');

    // 输入草稿后点击追问轮（turn 0: assistant, 1: user, 2: assistant 答复）「重新生成」：以原追问内容重新发起，草稿不被清空
    await user.type(screen.getByLabelText('同盘追问输入'), '尚未发送的草稿');
    await waitFor(() => {
      expect(document.querySelectorAll('[data-turn-role="assistant"]').length).toBe(2);
      expect(document.querySelectorAll('[data-turn-role="user"]').length).toBe(1);
    });
    const followUpRegen = document
      .querySelectorAll('[data-turn-role="assistant"]')[1]
      .querySelector('button[aria-label="重新生成该轮解卦"]') as HTMLElement;
    await user.click(followUpRegen);
    await waitFor(() => {
      // followUpQuestions[0] = 初始追问，followUpQuestions[1] = 重新生成
      expect(followUpQuestions[1]).toBe('再细看风险');
    });
    expect(screen.getByLabelText('同盘追问输入')).toHaveValue('尚未发送的草稿');

    // 点击首轮「重新生成」：重新发起首轮解卦
    const firstRegen = document
      .querySelectorAll('[data-turn-role="assistant"]')[0]
      .querySelector('button[aria-label="重新生成该轮解卦"]') as HTMLElement;
    await user.click(firstRegen);
    await waitFor(() => {
      expect(interpretCalls).toBe(2);
    });
  });

  it('keeps collapsible reasoning in the assistant bubble after stream done', async () => {
    const user = userEvent.setup({ delay: null });
    const chart = makeMeihuaChart('推理留档验证');
    const host = createMemoryHost({
      initialCharts: [chart],
      apiOverrides: {
        streamInterpret: async (req, onEvent) => {
          await makeAssistantDone(chart, '含推理的解卦正文。', 'reasoning-1', '体卦旺相，用卦生体，逐步推演结论成立。')(
            req,
            onEvent,
            host
          );
        }
      }
    });
    renderWorkbench(host, chart);

    await user.click(screen.getByRole('button', { name: '开始 AI 解卦' }));
    await waitFor(() => {
      expect(screen.getByTestId('ai-pane').textContent).toContain('含推理的解卦正文。');
    });

    // done 后流式卡片消失，但 assistant 气泡内保留可折叠推理回看
    expect(screen.queryByTestId('ai-streaming-card')).not.toBeInTheDocument();
    const summary = screen.getByText('深度推理过程');
    const details = summary.closest('details');
    expect(details).not.toBeNull();
    expect(details).not.toHaveAttribute('open');
    await user.click(summary);
    expect(details).toHaveAttribute('open');
    expect(details!.textContent).toContain('体卦旺相，用卦生体');
  });

  it('builds a complete Markdown report covering chart, AI turns, reasoning and verification with zero Liuyao terms for Meihua', async () => {
    const chart = makeMeihuaChart('报告生成验证');
    const host = createMemoryHost({ initialCharts: [chart] });
    const strategy = await host.storage.getActiveStrategy();
    const turn = (await host.storage.appendInterpretation({
      clientUid: 'report-1',
      chartId: chart.chartId,
      role: 'assistant',
      content: '大象已成，体用相生，本月项目推进整体向好。',
      providerName: 'openai',
      model: 'gpt-4o-mini',
      strategyVersionId: strategy.id,
      strategyVersion: strategy.version,
      promptSnapshot: null,
      usage: null,
      createdAt: new Date().toISOString()
    })) as AiInterpretationRecord;
    const verification = await host.storage.upsertVerification(chart.chartId, {
      outcome: 'accurate',
      accuracyScore: 5,
      timingMatch: 'exact',
      feedbackTags: ['应期准确'],
      actualEvent: '项目如期推进',
      userNotes: '卦理吻合'
    });

    const report = buildMarkdownReport({
      chart,
      interpretations: [turn],
      verification,
      reasoningByTurn: new Map([['report-1', '体卦旺相，用卦生体。']])
    });

    expect(report).toContain(chart.hexagrams.ben.fullName);
    expect(report).toContain('报告生成验证');
    expect(report).toContain('```');
    expect(report).toContain('大象已成，体用相生');
    expect(report).toContain('深度推理过程');
    expect(report).toContain('体卦旺相，用卦生体');
    expect(report).toContain('应验结论');
    expect(report).toContain('项目如期推进');

    // 梅花报告严禁混入六爻禁用术语
    const forbidden = ['纳甲', '世应', '六亲', '六神', '用神', '忌神', '三合', '伏神', '旬空', '月破'];
    for (const term of forbidden) {
      expect(report.includes(term)).toBe(false);
    }
  });

  it('does not throw when AI content or user notes incidentally contain Liuyao terms in a Meihua report (导出不被阻断)', async () => {
    const chart = makeMeihuaChart('隔离边界验证');
    const host = createMemoryHost({ initialCharts: [chart] });
    const strategy = await host.storage.getActiveStrategy();
    const turn = (await host.storage.appendInterpretation({
      clientUid: 'report-free-1',
      chartId: chart.chartId,
      role: 'assistant',
      // AI 自由对话偶然提及六爻术语，不应阻断导出
      content: '若参照六爻纳甲体系，则另有一番论述。',
      providerName: 'openai',
      model: 'gpt-4o-mini',
      strategyVersionId: strategy.id,
      strategyVersion: strategy.version,
      promptSnapshot: null,
      usage: null,
      createdAt: new Date().toISOString()
    })) as AiInterpretationRecord;
    const verification = await host.storage.upsertVerification(chart.chartId, {
      outcome: 'accurate',
      accuracyScore: 4,
      timingMatch: 'exact',
      feedbackTags: ['应期准确'],
      actualEvent: '实际如卦所示',
      userNotes: '对比六爻用神体系的体会'
    });

    const report = buildMarkdownReport({
      chart,
      interpretations: [turn],
      verification,
      reasoningByTurn: new Map([['report-free-1', '体卦旺相，若按纳甲另论。']])
    });
    expect(report).toContain('若参照六爻纳甲体系');
    expect(report).toContain('对比六爻用神体系的体会');
  });
});
