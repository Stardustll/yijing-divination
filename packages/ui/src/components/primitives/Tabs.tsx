import * as TabsPrimitive from '@radix-ui/react-tabs';
import type { ComponentPropsWithoutRef, Ref } from 'react';
import { cn } from '../../lib/cn';

/** 标签页根容器（Radix Tabs.Root）。 */
export const Tabs = TabsPrimitive.Root;

/**
 * 标签页切换轨道栏。
 *
 * @param props Radix Tabs.List 属性
 * @returns 轨道栏元素
 */
export function TabsList({
  className,
  ref,
  ...props
}: ComponentPropsWithoutRef<typeof TabsPrimitive.List> & { ref?: Ref<HTMLDivElement> }) {
  return (
    <TabsPrimitive.List
      ref={ref}
      className={cn(
        'inline-flex max-w-full min-w-0 flex-nowrap items-center gap-1 overflow-x-auto overflow-y-hidden overscroll-x-contain whitespace-nowrap [scrollbar-width:none] [&::-webkit-scrollbar]:hidden rounded-[var(--radius-control)] border border-border-subtle bg-surface-rail p-1 text-ink-secondary',
        className
      )}
      {...props}
    />
  );
}

/**
 * 单个标签页切换触发器。
 *
 * @param props Radix Tabs.Trigger 属性
 * @returns 标签触发按钮
 */
export function TabsTrigger({
  className,
  ref,
  ...props
}: ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger> & { ref?: Ref<HTMLButtonElement> }) {
  return (
    <TabsPrimitive.Trigger
      ref={ref}
      className={cn(
        'inline-flex shrink-0 touch-manipulation items-center justify-center gap-1.5 rounded-[calc(var(--radius-control)-2px)] px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-[color,background-color,box-shadow,transform] duration-150 cursor-pointer active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100 pointer-coarse:min-h-11 pointer-coarse:px-4',
        'text-ink-secondary hover:text-ink-primary',
        'data-[state=active]:bg-surface-panel data-[state=active]:text-accent-primary data-[state=active]:shadow-subtle',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-secondary',
        'disabled:pointer-events-none disabled:opacity-45',
        className
      )}
      {...props}
    />
  );
}

/**
 * 标签页对应内容面板。
 *
 * @param props Radix Tabs.Content 属性
 * @returns 内容面板元素
 */
export function TabsContent({
  className,
  ref,
  ...props
}: ComponentPropsWithoutRef<typeof TabsPrimitive.Content> & { ref?: Ref<HTMLDivElement> }) {
  return (
    <TabsPrimitive.Content
      ref={ref}
      className={cn(
        'mt-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-secondary rounded-[var(--radius-control)]',
        className
      )}
      {...props}
    />
  );
}
