import { Slot } from '@radix-ui/react-slot';
import type { ButtonHTMLAttributes, Ref } from 'react';
import { cn } from '../../lib/cn';

/** 按钮语义视觉变体。 */
export type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger';

/** 按钮尺寸档位。 */
export type ButtonSize = 'sm' | 'md' | 'lg' | 'icon';

/** Button 组件属性。 */
export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  asChild?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

const VARIANT_STYLES: Record<ButtonVariant, string> = {
  primary:
    'bg-accent-primary-solid text-accent-primary-fg border-transparent hover:bg-accent-primary-hover shadow-subtle',
  secondary:
    'bg-surface-elevated text-ink-primary border-border-subtle hover:bg-surface-hover hover:border-border-strong',
  outline:
    'bg-surface-panel text-ink-primary border-border-strong hover:bg-surface-elevated',
  ghost:
    'bg-transparent text-ink-secondary border-transparent hover:bg-surface-hover hover:text-ink-primary',
  danger:
    'bg-accent-primary-soft text-accent-primary border-accent-primary-border hover:bg-accent-primary-solid hover:text-accent-primary-fg'
};

const SIZE_STYLES: Record<ButtonSize, string> = {
  sm: 'h-8 px-3 text-xs gap-1.5 pointer-coarse:h-10 pointer-coarse:px-3.5',
  md: 'h-9 px-4 text-sm gap-2 pointer-coarse:h-11',
  lg: 'h-10 px-5 text-sm gap-2 pointer-coarse:h-11',
  icon: 'h-9 w-9 p-0 justify-center pointer-coarse:h-11 pointer-coarse:w-11'
};

/**
 * 通用语义按钮组件，支持多变体、尺寸档位与 Radix Slot 透传。
 *
 * @param props 按钮属性与原生 HTML button 属性
 * @returns 渲染后的按钮元素
 */
export function Button({
  className,
  variant = 'primary',
  size = 'md',
  asChild = false,
  type = 'button',
  ref,
  ...props
}: ButtonProps) {
  const Comp = asChild ? Slot : 'button';
  return (
    <Comp
      ref={ref}
      type={asChild ? undefined : type}
      className={cn(
        'inline-flex touch-manipulation items-center justify-center rounded-[var(--radius-control)] border font-medium whitespace-nowrap transition-[color,background-color,border-color,box-shadow,transform] duration-150 select-none cursor-pointer active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-secondary focus-visible:ring-offset-2 focus-visible:ring-offset-surface-canvas',
        'disabled:pointer-events-none disabled:opacity-45',
        VARIANT_STYLES[variant],
        SIZE_STYLES[size],
        className
      )}
      {...props}
    />
  );
}
