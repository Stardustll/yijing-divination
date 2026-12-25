import { GripVertical, Maximize2, Minimize2 } from 'lucide-react';
import {
  Fragment,
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode
} from 'react';
import { cn } from '../../lib/cn';

/** 单个可调分栏面板定义。 */
export interface SplitPaneItem {
  id: string;
  title: string;
  content: ReactNode;
  defaultSize?: number;
  minSize?: number;
  headerActions?: ReactNode;
}

/** ResizableSplitPane 组件属性。 */
export interface ResizableSplitPaneProps {
  panes: SplitPaneItem[];
  focusedPaneId?: string | null;
  defaultFocusedPaneId?: string | null;
  onFocusChange?: (paneId: string | null) => void;
  onSizesChange?: (sizes: number[]) => void;
  showFocusToggle?: boolean;
  className?: string;
}

/**
 * 拖拽可调水平多栏分屏组件，支持鼠标拖动、方向键微调及单栏专注模式（Focus Mode）一键切换。
 *
 * @param props 分栏列表、受控专注状态与尺寸变更回调
 * @returns 可调分栏容器
 */
export function ResizableSplitPane({
  panes,
  focusedPaneId,
  defaultFocusedPaneId = null,
  onFocusChange,
  onSizesChange,
  showFocusToggle = true,
  className
}: ResizableSplitPaneProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const computeSizes = (items: SplitPaneItem[]): number[] => {
    if (items.length === 0) return [];
    const raw = items.map((pane) => pane.defaultSize ?? 100 / items.length);
    const sum = raw.reduce((acc, value) => acc + value, 0);
    return raw.map((value) => (value / sum) * 100);
  };
  const [sizes, setSizes] = useState<number[]>(() => computeSizes(panes));
  const [internalFocusedId, setInternalFocusedId] = useState<string | null>(defaultFocusedPaneId);
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);

  const paneKeySignature = panes.map((p) => p.id).join('|');
  useEffect(() => {
    setSizes(computeSizes(panes));
  }, [paneKeySignature]);

  const activeFocusedId = focusedPaneId !== undefined ? focusedPaneId : internalFocusedId;

  const setFocused = useCallback(
    (nextId: string | null) => {
      if (focusedPaneId === undefined) {
        setInternalFocusedId(nextId);
      }
      onFocusChange?.(nextId);
    },
    [focusedPaneId, onFocusChange]
  );

  const adjustPair = useCallback(
    (leftIndex: number, deltaPercent: number) => {
      setSizes((prev) => {
        const rightIndex = leftIndex + 1;
        if (leftIndex < 0 || rightIndex >= prev.length) return prev;
        const leftMin = panes[leftIndex]?.minSize ?? 18;
        const rightMin = panes[rightIndex]?.minSize ?? 18;
        const combined = prev[leftIndex] + prev[rightIndex];
        const nextLeft = Math.min(Math.max(prev[leftIndex] + deltaPercent, leftMin), combined - rightMin);
        const nextRight = combined - nextLeft;
        const next = [...prev];
        next[leftIndex] = Number(nextLeft.toFixed(2));
        next[rightIndex] = Number(nextRight.toFixed(2));
        onSizesChange?.(next);
        return next;
      });
    },
    [onSizesChange, panes]
  );

  const handleDividerMouseDown = (dividerIndex: number) => (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    const container = containerRef.current;
    if (!container) return;
    const totalWidth = container.getBoundingClientRect().width;
    if (totalWidth <= 0) return;

    const startX = event.clientX;
    const startSizes = [...sizes];
    const leftMin = panes[dividerIndex]?.minSize ?? 18;
    const rightMin = panes[dividerIndex + 1]?.minSize ?? 18;
    const combined = startSizes[dividerIndex] + startSizes[dividerIndex + 1];
    setDraggingIndex(dividerIndex);

    const onMouseMove = (moveEvent: globalThis.MouseEvent) => {
      const deltaPercent = ((moveEvent.clientX - startX) / totalWidth) * 100;
      const nextLeft = Math.min(Math.max(startSizes[dividerIndex] + deltaPercent, leftMin), combined - rightMin);
      const nextRight = combined - nextLeft;
      const next = [...startSizes];
      next[dividerIndex] = Number(nextLeft.toFixed(2));
      next[dividerIndex + 1] = Number(nextRight.toFixed(2));
      setSizes(next);
      onSizesChange?.(next);
    };

    const onMouseUp = () => {
      setDraggingIndex(null);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  };

  const handleDividerKeyDown = (dividerIndex: number) => (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      adjustPair(dividerIndex, -4);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      adjustPair(dividerIndex, 4);
    }
  };

  const isFocusActive = activeFocusedId !== null && panes.some((p) => p.id === activeFocusedId);

  return (
    <div
      ref={containerRef}
      data-focus-mode={isFocusActive ? 'true' : 'false'}
      data-focused-pane={isFocusActive ? activeFocusedId : ''}
      className={cn(
        'flex h-full w-full min-w-0 items-stretch overflow-hidden rounded-[var(--radius-panel)] border border-border-subtle bg-surface-canvas',
        draggingIndex !== null && 'select-none cursor-col-resize',
        className
      )}
    >
      {panes.map((pane, index) => {
        const isThisFocused = isFocusActive && activeFocusedId === pane.id;
        if (isFocusActive && !isThisFocused) {
          return null;
        }
        const widthPercent = isThisFocused ? 100 : (sizes[index] ?? 100 / panes.length);

        return (
          <Fragment key={pane.id}>
            <section
              data-pane-id={pane.id}
              aria-label={pane.title}
              style={{ width: `${widthPercent}%` }}
              className="flex min-w-0 flex-col bg-surface-panel"
            >
              <header className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border-subtle bg-surface-rail px-3">
                <span className="truncate font-serif text-xs font-semibold tracking-wide text-ink-primary">
                  {pane.title}
                </span>
                <div className="flex items-center gap-1">
                  {pane.headerActions}
                  {showFocusToggle && (
                    <button
                      type="button"
                      onClick={() => setFocused(isThisFocused ? null : pane.id)}
                      aria-label={isThisFocused ? `退出专注模式：${pane.title}` : `专注模式：${pane.title}`}
                      aria-pressed={isThisFocused}
                      className={cn(
                        'inline-flex h-7 items-center gap-1 rounded-[var(--radius-control)] px-2 text-[11px] font-medium transition-colors cursor-pointer',
                        isThisFocused
                          ? 'bg-accent-primary-soft text-accent-primary border border-accent-primary-border'
                          : 'text-ink-muted hover:bg-surface-hover hover:text-ink-primary border border-transparent'
                      )}
                    >
                      {isThisFocused ? (
                        <>
                          <Minimize2 className="h-3.5 w-3.5" />
                          <span>恢复分栏</span>
                        </>
                      ) : (
                        <>
                          <Maximize2 className="h-3.5 w-3.5" />
                          <span>专注</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              </header>
              <div className="min-h-0 flex-1 overflow-auto p-4">{pane.content}</div>
            </section>

            {!isFocusActive && index < panes.length - 1 && (
              <button
                type="button"
                role="separator"
                aria-orientation="vertical"
                aria-label={`调整 ${pane.title} 与 ${panes[index + 1].title} 分栏宽度`}
                aria-valuenow={Math.round(widthPercent)}
                aria-valuemin={pane.minSize ?? 18}
                aria-valuemax={100 - (panes[index + 1]?.minSize ?? 18)}
                onMouseDown={handleDividerMouseDown(index)}
                onKeyDown={handleDividerKeyDown(index)}
                className={cn(
                  'group relative flex w-2 shrink-0 cursor-col-resize items-center justify-center bg-surface-rail transition-colors',
                  'hover:bg-accent-secondary-soft focus-visible:outline-none focus-visible:bg-accent-secondary-soft',
                  draggingIndex === index && 'bg-accent-secondary-soft'
                )}
              >
                <span className="h-full w-px bg-border-subtle group-hover:bg-accent-secondary" />
                <GripVertical className="absolute h-3.5 w-3.5 text-ink-muted group-hover:text-accent-secondary" />
              </button>
            )}
          </Fragment>
        );
      })}
    </div>
  );
}
