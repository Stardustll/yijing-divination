import * as ToastPrimitive from '@radix-ui/react-toast';
import { X } from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode
} from 'react';
import { cn } from '../../lib/cn';

/** 轻提示语义色阶。 */
export type ToastTone = 'neutral' | 'good' | 'warn' | 'danger';

/** 发布一条 Toast 所需的数据结构。 */
export interface ToastPayload {
  title: string;
  description?: string;
  tone?: ToastTone;
  duration?: number;
}

interface ToastRecord extends ToastPayload {
  id: string;
}

/** useToast 返回的上下文方法。 */
export interface ToastContextValue {
  toast: (payload: ToastPayload) => string;
  dismiss: (id: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

const TOAST_TONE_STYLES: Record<ToastTone, string> = {
  neutral: 'border-border-strong bg-surface-panel text-ink-primary',
  good: 'border-accent-jade-border bg-surface-panel text-ink-primary',
  warn: 'border-accent-ochre-border bg-surface-panel text-ink-primary',
  danger: 'border-accent-primary-border bg-surface-panel text-ink-primary'
};

const TOAST_DOT_STYLES: Record<ToastTone, string> = {
  neutral: 'bg-ink-muted',
  good: 'bg-accent-jade',
  warn: 'bg-accent-ochre',
  danger: 'bg-accent-primary'
};

let toastCounter = 0;

/**
 * 轻提示上下文与视口容器（基于 Radix Toast），统一管理全局即时反馈消息。
 *
 * @param props 子树节点与默认展示时长
 * @returns ToastProvider 容器
 */
export function ToastProvider({
  children,
  duration = 4000
}: {
  children: ReactNode;
  duration?: number;
}) {
  const [items, setItems] = useState<ToastRecord[]>([]);

  const dismiss = useCallback((id: string) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const toast = useCallback((payload: ToastPayload) => {
    toastCounter += 1;
    const id = `yijing-toast-${toastCounter}`;
    setItems((prev) => [...prev, { ...payload, id }]);
    return id;
  }, []);

  const value = useMemo<ToastContextValue>(() => ({ toast, dismiss }), [toast, dismiss]);

  return (
    <ToastContext.Provider value={value}>
      <ToastPrimitive.Provider duration={duration} swipeDirection="right">
        {children}
        {items.map((item) => {
          const tone = item.tone ?? 'neutral';
          return (
            <ToastPrimitive.Root
              key={item.id}
              duration={item.duration ?? duration}
              onOpenChange={(open) => {
                if (!open) dismiss(item.id);
              }}
              className={cn(
                'group pointer-events-auto relative flex max-h-[calc(100vh-8rem)] w-full items-start gap-3 overflow-x-hidden overflow-y-auto overscroll-contain rounded-[var(--radius-panel)] border p-4 pr-12 shadow-popover',
                'supports-[height:100dvh]:max-h-[calc(100dvh-8rem)]',
                TOAST_TONE_STYLES[tone]
              )}
            >
              <span className={cn('mt-1.5 h-2 w-2 shrink-0 rounded-full', TOAST_DOT_STYLES[tone])} />
              <div className="grid gap-1">
                <ToastPrimitive.Title className="text-sm font-semibold text-ink-primary">
                  {item.title}
                </ToastPrimitive.Title>
                {item.description && (
                  <ToastPrimitive.Description className="text-xs text-ink-secondary leading-relaxed">
                    {item.description}
                  </ToastPrimitive.Description>
                )}
              </div>
              <ToastPrimitive.Close
                aria-label="关闭通知"
                className="absolute right-1.5 top-1.5 inline-flex h-9 w-9 touch-manipulation items-center justify-center rounded-md text-ink-muted hover:bg-surface-hover hover:text-ink-primary transition-[background-color,color,transform] active:scale-95 active:bg-surface-hover motion-reduce:transition-none motion-reduce:active:scale-100 cursor-pointer pointer-coarse:h-11 pointer-coarse:w-11"
              >
                <X className="h-4 w-4 pointer-coarse:h-5 pointer-coarse:w-5" />
              </ToastPrimitive.Close>
            </ToastPrimitive.Root>
          );
        })}
        <ToastPrimitive.Viewport className="fixed inset-x-3 bottom-[calc(4rem+env(safe-area-inset-bottom,0px))] z-[60] flex max-h-[calc(100vh-6rem)] flex-col gap-2 outline-none supports-[height:100dvh]:max-h-[calc(100dvh-6rem)] md:inset-x-auto md:right-4 md:bottom-4 md:max-h-screen md:w-full md:max-w-sm" />
      </ToastPrimitive.Provider>
    </ToastContext.Provider>
  );
}

/**
 * 触发或关闭全局轻提示的 Hook。必须在 `ToastProvider` 内部使用。
 *
 * @returns toast 与 dismiss 方法
 */
export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useToast must be used within a ToastProvider');
  }
  return ctx;
}
