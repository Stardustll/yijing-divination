import * as ScrollAreaPrimitive from '@radix-ui/react-scroll-area';
import type { ComponentPropsWithoutRef, Ref } from 'react';
import { cn } from '../../lib/cn';

/**
 * 细雅滚动容器（基于 Radix ScrollArea），保持卷宗与多栏工作台无侵入滚动体验。
 *
 * @param props Radix ScrollArea.Root 属性
 * @returns 滚动区域元素
 */
export function ScrollArea({
  className,
  children,
  ref,
  ...props
}: ComponentPropsWithoutRef<typeof ScrollAreaPrimitive.Root> & { ref?: Ref<HTMLDivElement> }) {
  return (
    <ScrollAreaPrimitive.Root
      ref={ref}
      className={cn('relative overflow-hidden', className)}
      {...props}
    >
      <ScrollAreaPrimitive.Viewport className="h-full w-full rounded-[inherit]">
        {children}
      </ScrollAreaPrimitive.Viewport>
      <ScrollBar />
      <ScrollAreaPrimitive.Corner />
    </ScrollAreaPrimitive.Root>
  );
}

/**
 * ScrollArea 对应的细线条滚动条轨道与滑块。
 *
 * @param props Radix ScrollArea.Scrollbar 属性
 * @returns 滚动条元素
 */
export function ScrollBar({
  className,
  orientation = 'vertical',
  ref,
  ...props
}: ComponentPropsWithoutRef<typeof ScrollAreaPrimitive.ScrollAreaScrollbar> & {
  ref?: Ref<HTMLDivElement>;
}) {
  return (
    <ScrollAreaPrimitive.ScrollAreaScrollbar
      ref={ref}
      orientation={orientation}
      className={cn(
        'flex touch-none select-none transition-colors',
        orientation === 'vertical' && 'h-full w-2 border-l border-l-transparent p-[1px]',
        orientation === 'horizontal' && 'h-2 flex-col border-t border-t-transparent p-[1px]',
        className
      )}
      {...props}
    >
      <ScrollAreaPrimitive.ScrollAreaThumb className="relative flex-1 rounded-full bg-border-strong" />
    </ScrollAreaPrimitive.ScrollAreaScrollbar>
  );
}
