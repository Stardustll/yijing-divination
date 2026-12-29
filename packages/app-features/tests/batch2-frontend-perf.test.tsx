import type { AiSseEvent, InterpretRequest } from '@yijing/contracts';
import { divine } from '@yijing/core';
import { ThemeProvider, ToastProvider } from '@yijing/ui';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { WorkbenchView } from '../src/core-views/WorkbenchView';
import { createMemoryHost } from '../src/host/memoryHost';
import { YijingApp } from '../src/shell/YijingApp';

describe('batch2 frontend perf: lazy views, lazy command palette, batched streaming', () => {
  it('按需懒加载非首屏核心视图并保留起卦首页首屏渲染', async () => {
    const host = createMemoryHost();
    render(<YijingApp host={host} />);

    expect(await screen.findByText('起卦排盘')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '卦录卷宗' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '《周易》六十四卦典籍库' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '设置与策略中心' })).not.toBeInTheDocument();

    fireEvent.click(document.querySelector('[data-nav-space="ledger"]')!);
    expect(
      await screen.findByRole('heading', { name: '卦录卷宗' }, { timeout: 5000 })
    ).toBeInTheDocument();

    fireEvent.click(document.querySelector('[data-nav-space="library"]')!);
    expect(
      await screen.findByRole('heading', { name: '《周易》六十四卦典籍库' }, { timeout: 5000 })
    ).toBeInTheDocument();

    fireEvent.click(document.querySelector('[data-nav-space="settings"]')!);
    expect(
      await screen.findByRole('heading', { name: '设置与策略中心' }, { timeout: 5000 })
    ).toBeInTheDocument();
  });

  it('命令面板延迟到首次唤起才挂载，关闭后保持挂载并继续由 Ctrl+K 开关', async () => {
    render(<YijingApp host={createMemoryHost()} />);
    await screen.findByText('起卦排盘');
    expect(screen.queryByLabelText('搜索命令')).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const input = await screen.findByLabelText('搜索命令', {}, { timeout: 5000 });
    fireEvent.keyDown(input, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByLabelText('搜索命令')).not.toBeInTheDocument());

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(await screen.findByLabelText('搜索命令', {}, { timeout: 5000 })).toBeInTheDocument();
  });

  it('流式多个 delta 合帧刷新且不丢失尾部文本', async () => {
    const chart = divine({
      mode: 'liuyao',
      method: 'manual',
      lines: [7, 8, 9, 8, 7, 8],
      question: '流式合帧测试',
      datetime: '2025-06-02T10:00:00+08:00'
    });
    let onEvent: ((event: AiSseEvent) => void) | null = null;
    const host = createMemoryHost({
      initialCharts: [chart],
      apiOverrides: {
        streamInterpret: vi.fn(
          (_req: InterpretRequest, cb: (event: AiSseEvent) => void) => {
            onEvent = cb;
            return new Promise<void>(() => {});
          }
        )
      }
    });

    render(
      <ThemeProvider>
        <ToastProvider>
          <WorkbenchView host={host} chart={chart} onGoCast={() => {}} />
        </ToastProvider>
      </ThemeProvider>
    );

    await userEvent.setup({ delay: null }).click(
      screen.getByRole('button', { name: '开始 AI 解卦' })
    );
    await waitFor(() => expect(onEvent).not.toBeNull());

    onEvent!({ type: 'delta', text: '第一段' });
    onEvent!({ type: 'delta', text: '第二段' });
    onEvent!({ type: 'delta', text: '第三段' });

    await waitFor(() =>
      expect(screen.getByTestId('ai-streaming-card')).toHaveTextContent('第一段第二段第三段')
    );
  });
});
