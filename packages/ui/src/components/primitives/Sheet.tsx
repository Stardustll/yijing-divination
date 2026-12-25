import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import type { ComponentPropsWithoutRef, HTMLAttributes, Ref } from 'react';
import { cn } from '../../lib/cn';

/** 抽屉贴边方向。 */
export type SheetSide = 'right' | 'left' | 'bottom' | 'top';

/** 响应式侧边/底部抽屉根容器。 */
export const Sheet = DialogPrimitive.Root;

/** 抽屉触发器。 */
export const SheetTrigger = DialogPrimitive.Trigger;

/** 抽屉关闭器。 */
export const SheetClose = DialogPrimitive.Close;

const SIDE_STYLES: Record<SheetSide, string> = {
  right: 'inset-y-0 right-0 h-full w-full max-w-md border-l border-border-subtle',
  left: 'inset-y-0 left-0 h-full w-full max-w-md border-r border-border-subtle',
  bottom: 'inset-x-0 bottom-0 max-h-[85vh] w-full rounded-t-[var(--radius-panel)] border-t border-border-subtle',
  top: 'inset-x-0 top-0 max-h-[85vh] w-full rounded-b-[var(--radius-panel)] border-b border-border-subtle'
};

/**
 * 抽屉主体面板，支持 `side` 方向指定及 `responsive`（窄屏自动切为底部抽屉、桌面回归侧边抽屉）。
 *
 * @param props Radix Dialog.Content 属性、side 方向与 responsive 开关
 * @returns 抽屉主体元素
 */
export function SheetContent({
  side = 'right',
  responsive = false,
  className,
  children,
  ref,
  ...props
}: ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
  side?: SheetSide;
  responsive?: boolean;
  ref?: Ref<HTMLDivElement>;
}) {
  const positionClass = responsive
    ? 'inset-x-0 bottom-0 max-h-[85vh] w-full rounded-t-[var(--radius-panel)] border-t border-border-subtle md:inset-x-auto md:inset-y-0 md:right-0 md:max-h-none md:h-full md:max-w-md md:rounded-none md:border-t-0 md:border-l'
    : SIDE_STYLES[side];

  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-surface-overlay backdrop-blur-[2px]" />
      <DialogPrimitive.Content
        ref={ref}
        data-sheet-side={side}
        className={cn(
          'fixed z-50 flex flex-col gap-4 bg-surface-panel p-6 text-ink-primary shadow-popover focus-visible:outline-none',
          positionClass,
          className
        )}
        {...props}
      >
        {children}
        <DialogPrimitive.Close
          aria-label="关闭抽屉"
          className={cn(
            'absolute right-4 top-4 inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-control)]',
            'text-ink-muted hover:bg-surface-hover hover:text-ink-primary transition-colors cursor-pointer',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-secondary'
          )}
        >
          <X className="h-4 w-4" />
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

/**
 * 抽屉头部容器。
 *
 * @param props div 属性
 * @returns 头部容器
 */
export function SheetHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('flex flex-col gap-1.5 pr-8 text-left', className)} {...props} />;
}

/**
 * 抽屉底部操作栏。
 *
 * @param props div 属性
 * @returns 底部容器
 */
export function SheetFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('mt-auto flex items-center justify-end gap-2 pt-4 border-t border-border-subtle', className)} {...props} />;
}

/**
 * 抽屉标题。
 *
 * @param props Radix Dialog.Title 属性
 * @returns 标题元素
 */
export function SheetTitle({
  className,
  ref,
  ...props
}: ComponentPropsWithoutRef<typeof DialogPrimitive.Title> & { ref?: Ref<HTMLHeadingElement> }) {
  return (
    <DialogPrimitive.Title
      ref={ref}
      className={cn('font-serif text-base font-semibold tracking-wide text-ink-primary', className)}
      {...props}
    />
  );
}

/**
 * 抽屉描述文本。
 *
 * @param props Radix Dialog.Description 属性
 * @returns 描述元素
 */
export function SheetDescription({
  className,
  ref,
  ...props
}: ComponentPropsWithoutRef<typeof DialogPrimitive.Description> & { ref?: Ref<HTMLParagraphElement> }) {
  return (
    <DialogPrimitive.Description
      ref={ref}
      className={cn('text-xs text-ink-secondary leading-relaxed', className)}
      {...props}
    />
  );
}
