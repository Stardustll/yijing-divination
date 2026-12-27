import type { InputHTMLAttributes, Ref } from 'react';
import { cn } from '../../lib/cn';

/** Input 组件属性。 */
export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  ref?: Ref<HTMLInputElement>;
}

/**
 * 语义化单行文本输入框。
 *
 * @param props 原生 input 属性与 ref
 * @returns 输入框元素
 */
export function Input({ className, type = 'text', ref, ...props }: InputProps) {
  return (
    <input
      ref={ref}
      type={type}
      className={cn(
        'flex h-9 w-full rounded-[var(--radius-control)] border border-border-strong bg-surface-panel px-3 py-1.5 text-sm text-ink-primary pointer-coarse:h-11',
        'placeholder:text-ink-muted transition-colors',
        'focus-visible:outline-none focus-visible:border-accent-secondary focus-visible:ring-2 focus-visible:ring-accent-secondary-soft',
        'disabled:cursor-not-allowed disabled:opacity-50',
        className
      )}
      {...props}
    />
  );
}
