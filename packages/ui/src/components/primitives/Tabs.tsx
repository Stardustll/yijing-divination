import * as TabsPrimitive from '@radix-ui/react-tabs';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type FocusEvent,
  type Ref,
  type WheelEvent
} from 'react';
import { cn } from '../../lib/cn';

/** 标签页根容器（Radix Tabs.Root）。 */
export const Tabs = TabsPrimitive.Root;

/**
 * 标签页切换轨道栏：支持移动端触摸横滑、桌面端滚轮转横向滚动、左右翻页按钮与键盘焦点自动滚入视口。
 *
 * @param props Radix Tabs.List 属性
 * @returns 轨道栏元素
 */
export function TabsList({
  className,
  ref,
  onWheel,
  onFocus,
  ...props
}: ComponentPropsWithoutRef<typeof TabsPrimitive.List> & { ref?: Ref<HTMLDivElement> }) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const [scrollState, setScrollState] = useState({ left: false, right: false });
  const isFullWidth = typeof className === 'string' && /\bw-full\b/.test(className);

  const assignRef = useCallback(
    (node: HTMLDivElement | null) => {
      listRef.current = node;
      if (typeof ref === 'function') {
        ref(node);
      } else if (ref && 'current' in ref) {
        (ref as { current: HTMLDivElement | null }).current = node;
      }
    },
    [ref]
  );

  const updateScrollState = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    const nextLeft = el.scrollLeft > 1;
    const nextRight = el.scrollLeft < maxScroll - 1;
    setScrollState((prev) =>
      prev.left === nextLeft && prev.right === nextRight
        ? prev
        : { left: nextLeft, right: nextRight }
    );
  }, []);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    updateScrollState();
    el.addEventListener('scroll', updateScrollState, { passive: true });
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(updateScrollState);
      observer.observe(el);
      return () => {
        el.removeEventListener('scroll', updateScrollState);
        observer.disconnect();
      };
    }
    window.addEventListener('resize', updateScrollState);
    return () => {
      el.removeEventListener('scroll', updateScrollState);
      window.removeEventListener('resize', updateScrollState);
    };
  }, [updateScrollState]);

  const handleWheel = (event: WheelEvent<HTMLDivElement>) => {
    onWheel?.(event);
    if (event.defaultPrevented) return;
    const el = listRef.current;
    if (!el) return;
    const maxScroll = el.scrollWidth - el.clientWidth;
    if (maxScroll <= 1 || Math.abs(event.deltaY) <= Math.abs(event.deltaX) || event.deltaY === 0) {
      return;
    }
    const canMoveForward = event.deltaY > 0 && el.scrollLeft < maxScroll - 1;
    const canMoveBackward = event.deltaY < 0 && el.scrollLeft > 1;
    if (!canMoveForward && !canMoveBackward) return;
    event.preventDefault();
    el.scrollLeft += event.deltaY;
    updateScrollState();
  };

  const handleFocus = (event: FocusEvent<HTMLDivElement>) => {
    onFocus?.(event);
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      target.getAttribute('role') === 'tab' &&
      typeof target.scrollIntoView === 'function'
    ) {
      target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  };

  const scrollByDirection = (direction: 'left' | 'right') => {
    const el = listRef.current;
    if (!el) return;
    const step = Math.max(120, Math.round(el.clientWidth * 0.65));
    const target = direction === 'left' ? el.scrollLeft - step : el.scrollLeft + step;
    if (typeof el.scrollTo === 'function') {
      el.scrollTo({ left: target, behavior: 'smooth' });
    } else {
      el.scrollLeft = target;
    }
    updateScrollState();
  };

  return (
    <div
      className={cn(
        'relative max-w-full min-w-0 items-center',
        isFullWidth ? 'flex w-full' : 'inline-flex'
      )}
    >
      <TabsPrimitive.List
        ref={assignRef}
        onWheel={handleWheel}
        onFocus={handleFocus}
        className={cn(
          'inline-flex max-w-full min-w-0 flex-nowrap items-center gap-1 overflow-x-auto overflow-y-hidden overscroll-x-contain whitespace-nowrap [scrollbar-width:none] [&::-webkit-scrollbar]:hidden rounded-[var(--radius-control)] border border-border-subtle bg-surface-rail p-1 text-ink-secondary',
          className
        )}
        {...props}
      />

      {scrollState.left && (
        <div className="pointer-events-none absolute inset-y-px left-px flex items-center rounded-l-[calc(var(--radius-control)-1px)] bg-gradient-to-r from-surface-rail via-surface-rail/95 to-transparent pl-0.5 pr-4">
          <button
            type="button"
            aria-label="向左滚动标签栏"
            onClick={() => scrollByDirection('left')}
            className="pointer-events-auto inline-flex h-6 w-6 items-center justify-center rounded-[calc(var(--radius-control)-4px)] border border-border-subtle bg-surface-panel/95 text-ink-secondary shadow-subtle transition-colors hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-secondary cursor-pointer"
          >
            <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {scrollState.right && (
        <div className="pointer-events-none absolute inset-y-px right-px flex items-center rounded-r-[calc(var(--radius-control)-1px)] bg-gradient-to-l from-surface-rail via-surface-rail/95 to-transparent pl-4 pr-0.5">
          <button
            type="button"
            aria-label="向右滚动标签栏"
            onClick={() => scrollByDirection('right')}
            className="pointer-events-auto inline-flex h-6 w-6 items-center justify-center rounded-[calc(var(--radius-control)-4px)] border border-border-subtle bg-surface-panel/95 text-ink-secondary shadow-subtle transition-colors hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-secondary cursor-pointer"
          >
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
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
