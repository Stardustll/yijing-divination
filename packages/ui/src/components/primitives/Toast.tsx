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
                'group pointer-events-auto relative flex w-full items-start gap-3 overflow-hidden rounded-[var(--radius-panel)] border p-4 pr-9 shadow-popover',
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
                className="absolute right-2.5 top-2.5 inline-flex h-6 w-6 items-center justify-center rounded-md text-ink-muted hover:bg-surface-hover hover:text-ink-primary cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </ToastPrimitive.Close>
            </ToastPrimitive.Root>
          );
        })}
        <ToastPrimitive.Viewport className="fixed bottom-4 right-4 z-[60] flex max-h-screen w-full max-w-sm flex-col gap-2 outline-none" />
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
