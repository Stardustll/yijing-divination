import type { HTMLAttributes, Ref } from 'react';
import { cn } from '../../lib/cn';

/** Card 容器属性。 */
export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
}

/**
 * 卡片面板容器，提供纸面背景、细线边框与轻盈层级阴影。
 *
 * @param props 容器属性
 * @returns 卡片根元素
 */
export function Card({ className, ref, ...props }: CardProps) {
  return (
    <div
      ref={ref}
      className={cn(
        'rounded-[var(--radius-panel)] border border-border-subtle bg-surface-panel text-ink-primary shadow-panel',
        className
      )}
      {...props}
    />
  );
}

/**
 * 卡片头部区域容器。
 *
 * @param props 头部 div 属性
 * @returns 卡片头部元素
 */
export function CardHeader({ className, ref, ...props }: CardProps) {
  return (
    <div
      ref={ref}
      className={cn('flex flex-col gap-1.5 px-5 py-4 border-b border-border-subtle', className)}
      {...props}
    />
  );
}

/**
 * 卡片标题元素，采用衬线排版突出卷宗感。
 *
 * @param props 标题元素属性
 * @returns 标题元素
 */
export function CardTitle({
  className,
  ref,
  ...props
}: HTMLAttributes<HTMLHeadingElement> & { ref?: Ref<HTMLHeadingElement> }) {
  return (
    <h3
      ref={ref}
      className={cn('font-serif text-base font-semibold tracking-wide text-ink-primary leading-snug', className)}
      {...props}
    />
  );
}

/**
 * 卡片辅助描述文本。
 *
 * @param props 段落属性
 * @returns 描述文本元素
 */
export function CardDescription({
  className,
  ref,
  ...props
}: HTMLAttributes<HTMLParagraphElement> & { ref?: Ref<HTMLParagraphElement> }) {
  return (
    <p
      ref={ref}
      className={cn('text-xs text-ink-muted leading-relaxed', className)}
      {...props}
    />
  );
}

/**
 * 卡片正文内容容器。
 *
 * @param props 内容容器属性
 * @returns 正文容器元素
 */
export function CardContent({ className, ref, ...props }: CardProps) {
  return <div ref={ref} className={cn('px-5 py-4', className)} {...props} />;
}

/**
 * 卡片底部操作栏容器。
 *
 * @param props 底部容器属性
 * @returns 底部容器元素
 */
export function CardFooter({ className, ref, ...props }: CardProps) {
  return (
    <div
      ref={ref}
      className={cn('flex items-center justify-end gap-2 px-5 py-3 border-t border-border-subtle', className)}
      {...props}
    />
  );
}
