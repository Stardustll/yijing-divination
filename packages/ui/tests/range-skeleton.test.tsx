import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { RangeSlider } from '../src/components/primitives/RangeSlider';
import { Skeleton } from '../src/components/primitives/Skeleton';

describe('RangeSlider & Skeleton', () => {
  it('renders RangeSlider with tabular value display, updates on change, and resets to defaultValue', async () => {
    const user = userEvent.setup({ delay: null });
    const onChange = vi.fn();

    const { rerender } = render(
      <RangeSlider
        label="六爻月建权重"
        value={1.0}
        defaultValue={1.0}
        min={0.5}
        max={2.0}
        onChange={onChange}
      />
    );

    const slider = screen.getByLabelText('六爻月建权重');
    expect(slider).toHaveAttribute('type', 'range');
    expect(screen.queryByRole('button', { name: '复位六爻月建权重' })).not.toBeInTheDocument();

    fireEvent.change(slider, { target: { value: '1.5' } });
    expect(onChange).toHaveBeenCalledWith(1.5);

    rerender(
      <RangeSlider
        label="六爻月建权重"
        value={1.5}
        defaultValue={1.0}
        min={0.5}
        max={2.0}
        onChange={onChange}
      />
    );

    const resetBtn = screen.getByRole('button', { name: '复位六爻月建权重' });
    await user.click(resetBtn);
    expect(onChange).toHaveBeenLastCalledWith(1.0);
  });

  it('renders Skeleton as aria-hidden animated placeholder block', () => {
    const { container } = render(<Skeleton className="h-5 w-32" />);
    const el = container.firstElementChild as HTMLElement;
    expect(el).toHaveAttribute('aria-hidden', 'true');
    expect(el.className).toContain('animate-pulse');
    expect(el.className).toContain('h-5');
  });
});
