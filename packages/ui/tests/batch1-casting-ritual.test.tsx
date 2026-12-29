import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CastingRitual } from '../src/components/divination/CastingRitual';

afterEach(() => {
  vi.useRealTimers();
});

describe('CastingRitual batch1 sheathed mode tabs and reset semantics', () => {
  it('受控单一 mode 且无 onModeChange 时不渲染不可切换的仪轨 Tab（梅花手动选爻页无死按钮）', () => {
    const onComplete = vi.fn();
    render(<CastingRitual mode="manual" onComplete={onComplete} />);

    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: '三钱摇卦' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: '大衍筮法' })).not.toBeInTheDocument();
    expect(screen.getByTestId('manual-line-picker')).toBeInTheDocument();

    for (const label of ['初爻 7 少阳', '二爻 7 少阳', '三爻 7 少阳', '四爻 7 少阳', '五爻 7 少阳', '上爻 7 少阳']) {
      fireEvent.click(screen.getByRole('button', { name: label }));
    }
    fireEvent.click(screen.getByRole('button', { name: '确认排盘' }));
    expect(onComplete).toHaveBeenCalledWith([7, 7, 7, 7, 7, 7], { mode: 'manual', animated: false });
  });

  it('受控模式提供 onModeChange 时保留仪轨 Tab', async () => {
    const user = userEvent.setup({ delay: null });
    const onModeChange = vi.fn();
    render(<CastingRitual mode="coins" onModeChange={onModeChange} defaultAnimated={false} random={() => 0.1} />);
    expect(screen.getByRole('tablist')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: '大衍筮法' }));
    expect(onModeChange).toHaveBeenCalledWith('dayan');
  });

  it('切换仪轨模式清空未成之爻并取消挂起的摇卦定时器', () => {
    vi.useFakeTimers();
    render(<CastingRitual defaultMode="coins" defaultAnimated={true} random={() => 0.1} />);

    fireEvent.click(screen.getByRole('button', { name: '摇初爻' }));
    expect(screen.getByText(/已完成 0 \/ 6 爻/)).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole('tab', { name: '大衍筮法' }), { button: 0, ctrlKey: false });
    act(() => {
      vi.advanceTimersByTime(250);
    });

    expect(screen.getByText(/已完成 0 \/ 6 爻/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '三变演初爻' })).toBeInTheDocument();
  });
});
