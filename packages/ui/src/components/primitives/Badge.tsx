import type { HTMLAttributes, Ref } from 'react';
import { cn } from '../../lib/cn';

/** 徽章语义色阶。 */
export type BadgeTone = 'neutral' | 'accent' | 'info' | 'good' | 'warn' | 'danger' | 'outline';

/** Badge 组件属性。 */
export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  ref?: Ref<HTMLSpanElement>;
}

const TONE_STYLES: Record<BadgeTone, string> = {
  neutral: 'bg-surface-elevated text-ink-secondary border-border-subtle',
  accent: 'bg-accent-primary-soft text-accent-primary border-accent-primary-border',
  info: 'bg-accent-secondary-soft text-accent-secondary border-accent-secondary-border',
  good: 'bg-accent-jade-soft text-accent-jade border-accent-jade-border',
  warn: 'bg-accent-ochre-soft text-accent-ochre border-accent-ochre-border',
  danger: 'bg-accent-primary-soft text-accent-primary border-accent-primary-border font-semibold',
  outline: 'bg-transparent text-ink-secondary border-border-strong'
};

/**
 * 紧凑语义状态徽章，用于展示卦象属性、规则标注与状态标签。
 *
 * @param props 徽章属性
 * @returns 渲染后的 span 元素
 */
export function Badge({ className, tone = 'neutral', ref, ...props }: BadgeProps) {
  return (
    <span
      ref={ref}
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium leading-tight whitespace-nowrap',
        TONE_STYLES[tone],
        className
      )}
      {...props}
    />
  );
}
