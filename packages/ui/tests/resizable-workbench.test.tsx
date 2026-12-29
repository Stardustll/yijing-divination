import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { WorkbenchLayout } from '../src/components/divination/WorkbenchLayout';
import { ResizableSplitPane } from '../src/components/primitives/ResizableSplitPane';

describe('ResizableSplitPane & WorkbenchLayout', () => {
  it('renders horizontal panes, resizes via keyboard separator, and toggles focus mode', async () => {
    const user = userEvent.setup({ delay: null });
    const onFocusChange = vi.fn();
    const onSizesChange = vi.fn();

    const { container } = render(
      <ResizableSplitPane
        onFocusChange={onFocusChange}
        onSizesChange={onSizesChange}
        panes={[
          { id: 'chart', title: '卦盘', content: <div>卦盘内容</div>, defaultSize: 40 },
          { id: 'classics', title: '经传', content: <div>经传内容</div>, defaultSize: 30 },
          { id: 'ai', title: 'AI 解卦', content: <div>解卦内容</div>, defaultSize: 30 }
        ]}
      />
    );

    const root = container.firstElementChild as HTMLElement;
    expect(root.dataset.focusMode).toBe('false');
    expect(screen.getAllByRole('separator')).toHaveLength(2);
    expect(screen.getByText('卦盘内容')).toBeInTheDocument();
    expect(screen.getByText('经传内容')).toBeInTheDocument();
    expect(screen.getByText('解卦内容')).toBeInTheDocument();

    // 键盘微调第一条分栏线
    const firstDivider = screen.getAllByRole('separator')[0];
    fireEvent.keyDown(firstDivider, { key: 'ArrowRight' });
    expect(onSizesChange).toHaveBeenCalledWith([44, 26, 30]);

    // 鼠标拖拽第一条分栏线（容器宽 1000px，向右拖 60px → +6%）
    vi.spyOn(root, 'getBoundingClientRect').mockReturnValue({
      width: 1000,
      height: 600,
      top: 0,
      left: 0,
      bottom: 600,
      right: 1000,
      x: 0,
      y: 0,
      toJSON: () => ({})
    });
    fireEvent.mouseDown(firstDivider, { clientX: 440 });
    fireEvent.mouseMove(window, { clientX: 500 });
    fireEvent.mouseUp(window);
    expect(onSizesChange).toHaveBeenLastCalledWith([50, 20, 30]);

    // 开启经传栏专注模式：仅保留经传栏且宽 100%
    await user.click(screen.getByRole('button', { name: '专注模式：经传' }));
    expect(onFocusChange).toHaveBeenCalledWith('classics');
    expect(root.dataset.focusMode).toBe('true');
    expect(screen.queryByText('卦盘内容')).not.toBeInTheDocument();
    expect(screen.getByText('经传内容')).toBeInTheDocument();
    expect(screen.queryByText('解卦内容')).not.toBeInTheDocument();
    expect(container.querySelector<HTMLElement>('[data-pane-id="classics"]')?.style.width).toBe(
      '100%'
    );

    // 退出专注模式：恢复全部三栏并保留先前调好的比例
    await user.click(screen.getByRole('button', { name: '退出专注模式：经传' }));
    expect(onFocusChange).toHaveBeenCalledWith(null);
    expect(root.dataset.focusMode).toBe('false');
    expect(screen.getByText('卦盘内容')).toBeInTheDocument();
    expect(screen.getByText('解卦内容')).toBeInTheDocument();
    expect(container.querySelector<HTMLElement>('[data-pane-id="chart"]')?.style.width).toBe('50%');
  });

  it('adapts WorkbenchLayout cleanly between desktop resizable panes and mobile tabs + MobileBottomNav', async () => {
    const user = userEvent.setup({ delay: null });

    const { rerender } = render(
      <WorkbenchLayout
        forceViewport="desktop"
        chartPane={<div>桌面卦盘</div>}
        classicsPane={<div>桌面经传</div>}
        aiPane={<div>桌面AI流</div>}
      />
    );

    expect(screen.getAllByRole('separator')).toHaveLength(2);
    expect(screen.queryByRole('navigation', { name: '移动端工作台导航' })).not.toBeInTheDocument();

    // 2-pane 桌面模式（不传 classicsPane）
    rerender(
      <WorkbenchLayout
        forceViewport="desktop"
        chartPane={<div>双栏卦盘</div>}
        aiPane={<div>双栏AI流</div>}
      />
    );
    expect(screen.getAllByRole('separator')).toHaveLength(1);

    // 移动端视口（< 768px）：默认仅渲染顶部 Tabs，避免与主应用底栏叠压
    rerender(
      <WorkbenchLayout
        forceViewport="mobile"
        chartPane={<div>移动卦盘内容</div>}
        classicsPane={<div>移动经传内容</div>}
        aiPane={<div>移动AI解卦流</div>}
      />
    );

    expect(screen.queryByRole('navigation', { name: '移动端工作台导航' })).not.toBeInTheDocument();
    expect(screen.getByText('移动卦盘内容')).toBeInTheDocument();

    // 显式开启 showMobileBottomNav 时仍支持独立底部导航切换
    rerender(
      <WorkbenchLayout
        forceViewport="mobile"
        showMobileBottomNav
        chartPane={<div>移动卦盘内容</div>}
        classicsPane={<div>移动经传内容</div>}
        aiPane={<div>移动AI解卦流</div>}
      />
    );

    const bottomNav = screen.getByRole('navigation', { name: '移动端工作台导航' });
    expect(bottomNav).toBeInTheDocument();

    // 点击底部导航切换到 AI 解卦
    const aiBottomBtn = Array.from(bottomNav.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('AI 解卦')
    )!;
    await user.click(aiBottomBtn);
    expect(screen.getByText('移动AI解卦流')).toBeInTheDocument();

    // 中等/小桌面视口（compact）：自动降级为 2 栏（左卦盘 | 右侧 AI/经传切换）
    rerender(
      <WorkbenchLayout
        forceViewport="compact"
        chartPane={<div>紧凑卦盘</div>}
        classicsPane={<div>紧凑经传</div>}
        aiPane={<div>紧凑AI解卦</div>}
      />
    );
    expect(screen.getAllByRole('separator')).toHaveLength(1);
    expect(screen.getByText('紧凑卦盘')).toBeInTheDocument();
    expect(screen.getByText('紧凑AI解卦')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: '经传典籍' }));
    expect(screen.getByText('紧凑经传')).toBeInTheDocument();
  });
});
