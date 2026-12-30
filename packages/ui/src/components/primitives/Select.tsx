import * as SelectPrimitive from '@radix-ui/react-select';
import { Check, ChevronDown, ChevronUp } from 'lucide-react';
import type { ComponentPropsWithoutRef, Ref } from 'react';
import { cn } from '../../lib/cn';

/** 下拉选择器根容器（Radix Select.Root）。 */
export const Select = SelectPrimitive.Root;

/** 下拉选项分组容器。 */
export const SelectGroup = SelectPrimitive.Group;

/** 下拉选择器当前选中值展示节点。 */
export const SelectValue = SelectPrimitive.Value;

/**
 * 下拉选择器触发按钮。
 *
 * @param props Radix Select.Trigger 属性
 * @returns 触发按钮元素
 */
export function SelectTrigger({
  className,
  children,
  ref,
  ...props
}: ComponentPropsWithoutRef<typeof SelectPrimitive.Trigger> & { ref?: Ref<HTMLButtonElement> }) {
  return (
    <SelectPrimitive.Trigger
      ref={ref}
      className={cn(
        'flex h-9 w-full touch-manipulation items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border-strong bg-surface-panel px-3 text-sm text-ink-primary cursor-pointer pointer-coarse:h-11',
        'data-[placeholder]:text-ink-muted transition-[background-color,border-color,box-shadow] active:bg-surface-elevated',
        'focus-visible:outline-none focus-visible:border-accent-secondary focus-visible:ring-2 focus-visible:ring-accent-secondary-soft',
        'disabled:cursor-not-allowed disabled:opacity-50',
        'min-w-0 overflow-hidden [&>span]:min-w-0 [&>span]:flex-1 [&>span]:truncate [&>span]:text-left',
        className
      )}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon asChild>
        <ChevronDown className="h-4 w-4 shrink-0 text-ink-muted" />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  );
}

/**
 * 下拉选择器弹层内容容器。
 *
 * @param props Radix Select.Content 属性
 * @returns 弹层列表元素
 */
export function SelectContent({
  className,
  children,
  position = 'popper',
  ref,
  ...props
}: ComponentPropsWithoutRef<typeof SelectPrimitive.Content> & { ref?: Ref<HTMLDivElement> }) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        ref={ref}
        position={position}
        className={cn(
          'relative z-[60] max-h-72 min-w-[8rem] max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-[var(--radius-control)] border border-border-strong bg-surface-panel text-ink-primary shadow-popover',
          position === 'popper' && 'translate-y-1',
          className
        )}
        {...props}
      >
        <SelectPrimitive.ScrollUpButton className="flex cursor-default items-center justify-center py-1 text-ink-muted">
          <ChevronUp className="h-4 w-4" />
        </SelectPrimitive.ScrollUpButton>
        <SelectPrimitive.Viewport
          className={cn(
            'p-1',
            position === 'popper' && 'w-full min-w-[var(--radix-select-trigger-width)]'
          )}
        >
          {children}
        </SelectPrimitive.Viewport>
        <SelectPrimitive.ScrollDownButton className="flex cursor-default items-center justify-center py-1 text-ink-muted">
          <ChevronDown className="h-4 w-4" />
        </SelectPrimitive.ScrollDownButton>
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  );
}

/**
 * 下拉选项分组标题。
 *
 * @param props Radix Select.Label 属性
 * @returns 分组标题元素
 */
export function SelectLabel({
  className,
  ref,
  ...props
}: ComponentPropsWithoutRef<typeof SelectPrimitive.Label> & { ref?: Ref<HTMLDivElement> }) {
  return (
    <SelectPrimitive.Label
      ref={ref}
      className={cn('px-2 py-1.5 text-xs font-medium text-ink-muted', className)}
      {...props}
    />
  );
}

/**
 * 下拉单个可选项。
 *
 * @param props Radix Select.Item 属性
 * @returns 选项元素
 */
export function SelectItem({
  className,
  children,
  ref,
  ...props
}: ComponentPropsWithoutRef<typeof SelectPrimitive.Item> & { ref?: Ref<HTMLDivElement> }) {
  return (
    <SelectPrimitive.Item
      ref={ref}
      className={cn(
        'relative flex w-full cursor-pointer select-none items-center rounded-md py-1.5 pl-8 pr-3 text-sm text-ink-primary outline-none transition-colors active:bg-surface-hover pointer-coarse:min-h-11 pointer-coarse:py-2.5',
        'focus:bg-surface-hover data-[disabled]:pointer-events-none data-[disabled]:opacity-45',
        className
      )}
      {...props}
    >
      <span className="absolute left-2 flex h-4 w-4 items-center justify-center text-accent-primary">
        <SelectPrimitive.ItemIndicator>
          <Check className="h-3.5 w-3.5" />
        </SelectPrimitive.ItemIndicator>
      </span>
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
    </SelectPrimitive.Item>
  );
}

/**
 * 下拉选项分隔线。
 *
 * @param props Radix Select.Separator 属性
 * @returns 分隔线元素
 */
export function SelectSeparator({
  className,
  ref,
  ...props
}: ComponentPropsWithoutRef<typeof SelectPrimitive.Separator> & { ref?: Ref<HTMLDivElement> }) {
  return (
    <SelectPrimitive.Separator
      ref={ref}
      className={cn('-mx-1 my-1 h-px bg-border-subtle', className)}
      {...props}
    />
  );
}
