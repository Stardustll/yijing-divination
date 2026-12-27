import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import type { ComponentPropsWithoutRef, HTMLAttributes, Ref } from 'react';
import { cn } from '../../lib/cn';

/** 模态对话框根容器（Radix Dialog.Root）。 */
export const Dialog = DialogPrimitive.Root;

/** 打开对话框的触发器。 */
export const DialogTrigger = DialogPrimitive.Trigger;

/** 对话框传送门。 */
export const DialogPortal = DialogPrimitive.Portal;

/** 关闭对话框的动作节点。 */
export const DialogClose = DialogPrimitive.Close;

/**
 * 对话框背景遮罩层。
 *
 * @param props Radix Dialog.Overlay 属性
 * @returns 遮罩层元素
 */
export function DialogOverlay({
  className,
  ref,
  ...props
}: ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay> & { ref?: Ref<HTMLDivElement> }) {
  return (
    <DialogPrimitive.Overlay
      ref={ref}
      className={cn(
        'fixed inset-0 z-50 bg-surface-overlay backdrop-blur-[2px] transition-opacity',
        className
      )}
      {...props}
    />
  );
}

/**
 * 对话框主体内容卡片，默认包含右上角关闭按钮。
 *
 * @param props Radix Dialog.Content 属性与 hideCloseButton 开关
 * @returns 模态框主体元素
 */
export function DialogContent({
  className,
  children,
  hideCloseButton = false,
  ref,
  ...props
}: ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
  hideCloseButton?: boolean;
  ref?: Ref<HTMLDivElement>;
}) {
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        ref={ref}
        className={cn(
          'fixed left-1/2 top-1/2 z-50 grid max-h-[calc(100vh-1.5rem)] w-[calc(100%-1.5rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 gap-3 overflow-y-auto overscroll-contain',
          'supports-[height:100dvh]:max-h-[calc(100dvh-1.5rem)]',
          'rounded-[var(--radius-panel)] border border-border-subtle bg-surface-panel p-4 text-ink-primary shadow-popover sm:gap-4 sm:p-6',
          'focus-visible:outline-none',
          className
        )}
        {...props}
      >
        {children}
        {!hideCloseButton && (
          <DialogPrimitive.Close
            aria-label="关闭对话框"
            className={cn(
              'absolute right-3 top-3 inline-flex h-9 w-9 touch-manipulation items-center justify-center rounded-[var(--radius-control)]',
              'pointer-coarse:h-11 pointer-coarse:w-11',
              'text-ink-muted hover:bg-surface-hover hover:text-ink-primary transition-[background-color,color,transform] active:scale-95 active:bg-surface-hover motion-reduce:transition-none motion-reduce:active:scale-100 cursor-pointer',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-secondary'
            )}
          >
            <X className="h-4 w-4 pointer-coarse:h-5 pointer-coarse:w-5" />
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

/**
 * 对话框头部排版容器。
 *
 * @param props div 属性
 * @returns 头部元素
 */
export function DialogHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('flex flex-col gap-1.5 pr-8 text-left pointer-coarse:pr-10', className)} {...props} />;
}

/**
 * 对话框底部操作区容器。
 *
 * @param props div 属性
 * @returns 底部容器元素
 */
export function DialogFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn('flex flex-col-reverse gap-2 sm:flex-row sm:justify-end', className)}
      {...props}
    />
  );
}

/**
 * 对话框衬线标题。
 *
 * @param props Radix Dialog.Title 属性
 * @returns 标题元素
 */
export function DialogTitle({
  className,
  ref,
  ...props
}: ComponentPropsWithoutRef<typeof DialogPrimitive.Title> & { ref?: Ref<HTMLHeadingElement> }) {
  return (
    <DialogPrimitive.Title
      ref={ref}
      className={cn('font-serif text-lg font-semibold tracking-wide text-ink-primary', className)}
      {...props}
    />
  );
}

/**
 * 对话框辅助说明文本。
 *
 * @param props Radix Dialog.Description 属性
 * @returns 说明元素
 */
export function DialogDescription({
  className,
  ref,
  ...props
}: ComponentPropsWithoutRef<typeof DialogPrimitive.Description> & { ref?: Ref<HTMLParagraphElement> }) {
  return (
    <DialogPrimitive.Description
      ref={ref}
      className={cn('text-sm text-ink-secondary leading-relaxed', className)}
      {...props}
    />
  );
}
