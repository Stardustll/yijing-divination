import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import type { ComponentPropsWithoutRef, Ref } from 'react';
import { cn } from '../../lib/cn';

/** Tooltip 全局延迟与分组上下文提供器。 */
export const TooltipProvider = TooltipPrimitive.Provider;

/** 单个 Tooltip 根容器。 */
export const Tooltip = TooltipPrimitive.Root;

/** Tooltip 触发节点。 */
export const TooltipTrigger = TooltipPrimitive.Trigger;

/**
 * Tooltip 悬浮提示浮层，常用于古籍规则标签与按钮快捷提示。
 *
 * @param props Radix Tooltip.Content 属性
 * @returns 提示气泡元素
 */
export function TooltipContent({
  className,
  sideOffset = 6,
  ref,
  ...props
}: ComponentPropsWithoutRef<typeof TooltipPrimitive.Content> & { ref?: Ref<HTMLDivElement> }) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        ref={ref}
        sideOffset={sideOffset}
        className={cn(
          'z-50 max-w-xs rounded-[var(--radius-control)] border border-border-strong bg-surface-panel px-3 py-1.5 text-xs text-ink-primary shadow-popover leading-relaxed',
          className
        )}
        {...props}
      />
    </TooltipPrimitive.Portal>
  );
}
