import type { Ref, TextareaHTMLAttributes } from 'react';
import { cn } from '../../lib/cn';

/** Textarea 组件属性。 */
export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  ref?: Ref<HTMLTextAreaElement>;
}

/**
 * 语义化多行文本输入域，适用于占问描述、外应记录与批注编辑。
 *
 * @param props 原生 textarea 属性与 ref
 * @returns 文本域元素
 */
export function Textarea({ className, ref, ...props }: TextareaProps) {
  return (
    <textarea
      ref={ref}
      className={cn(
        'flex min-h-24 w-full rounded-[var(--radius-control)] border border-border-strong bg-surface-panel px-3 py-2 text-sm text-ink-primary leading-relaxed',
        'placeholder:text-ink-muted transition-colors resize-y',
        'focus-visible:outline-none focus-visible:border-accent-secondary focus-visible:ring-2 focus-visible:ring-accent-secondary-soft',
        'disabled:cursor-not-allowed disabled:opacity-50',
        className
      )}
      {...props}
    />
  );
}
