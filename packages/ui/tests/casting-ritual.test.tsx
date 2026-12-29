import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { CastingRitual } from '../src/components/divination/CastingRitual';

describe('CastingRitual', () => {
  it('renders manual line picker bottom-to-top visually and outputs [初爻..上爻] in exact order', async () => {
    const user = userEvent.setup({ delay: null });
    const onComplete = vi.fn();

    const { container } = render(
      <CastingRitual defaultMode="manual" onComplete={onComplete} />
    );

    // 视觉 DOM 顺序必须是上爻(6)在最上、初爻(1)在最底，防止用户上下倒置
    const picker = screen.getByTestId('manual-line-picker');
    const rowOrder = Array.from(picker.querySelectorAll<HTMLElement>('[data-manual-line]')).map(
      (el) => el.dataset.manualLine
    );
    expect(rowOrder).toEqual(['6', '5', '4', '3', '2', '1']);

    // 确认按钮在未填满六爻前处于禁用态
    const submitBtn = screen.getByRole('button', { name: '确认排盘' });
    expect(submitBtn).toBeDisabled();

    // 刻意乱序勾选各爻：初爻=9，二爻=6，三爻=7，四爻=8，五爻=9，上爻=7
    await user.click(screen.getByRole('button', { name: '上爻 7 少阳' }));
    await user.click(screen.getByRole('button', { name: '初爻 9 老阳' }));
    await user.click(screen.getByRole('button', { name: '三爻 7 少阳' }));
    await user.click(screen.getByRole('button', { name: '二爻 6 老阴' }));
    await user.click(screen.getByRole('button', { name: '五爻 9 老阳' }));
    await user.click(screen.getByRole('button', { name: '四爻 8 少阴' }));

    expect(submitBtn).toBeEnabled();
    expect(container).toHaveTextContent('[9, 6, 7, 8, 9, 7]');

    await user.click(submitBtn);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith([9, 6, 7, 8, 9, 7], {
      mode: 'manual',
      animated: false
    });
  });

  it('supports instant three-coin casting and animation/instant switch toggle', async () => {
    const user = userEvent.setup({ delay: null });
    const onComplete = vi.fn();
    // 固定 RNG：全部 < 0.5 → 全背 → 3+3+3 = 9 老阳
    render(
      <CastingRitual
        defaultMode="coins"
        defaultAnimated={true}
        random={() => 0.1}
        onComplete={onComplete}
      />
    );

    const animSwitch = screen.getByRole('switch', { name: '切换仪轨动效与即刻模式' });
    expect(animSwitch).toHaveAttribute('data-state', 'checked');
    await user.click(animSwitch);
    expect(animSwitch).toHaveAttribute('data-state', 'unchecked');

    await user.click(screen.getByRole('button', { name: '即刻成六爻' }));
    expect(onComplete).toHaveBeenCalledWith([9, 9, 9, 9, 9, 9], {
      mode: 'coins',
      animated: false
    });

    // 重置并逐爻摇完六爻（初爻→上爻）
    await user.click(screen.getByRole('button', { name: '重置起卦' }));
    onComplete.mockClear();
    for (const label of ['摇初爻', '摇二爻', '摇三爻', '摇四爻', '摇五爻', '摇上爻']) {
      await user.click(screen.getByRole('button', { name: label }));
    }
    expect(onComplete).toHaveBeenCalledWith([9, 9, 9, 9, 9, 9], {
      mode: 'coins',
      animated: false
    });
  });

  it('supports dayan stalk casting producing valid 6/7/8/9 lines', async () => {
    const user = userEvent.setup({ delay: null });
    const onComplete = vi.fn();

    render(
      <CastingRitual
        defaultMode="dayan"
        defaultAnimated={false}
        random={() => 0.5}
        onComplete={onComplete}
      />
    );

    await user.click(screen.getByRole('button', { name: '即刻十八变成卦' }));
    expect(onComplete).toHaveBeenCalledTimes(1);
    const [lines, meta] = onComplete.mock.calls[0];
    expect(lines).toHaveLength(6);
    for (const val of lines) {
      expect([6, 7, 8, 9]).toContain(val);
    }
    expect(meta.mode).toBe('dayan');
  });
});
