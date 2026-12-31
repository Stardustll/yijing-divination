import { Button, useTheme } from '@yijing/ui';
import { Check, Palette } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react';
import { createPortal } from 'react-dom';

const MENU_WIDTH = 228;
const MENU_ESTIMATED_HEIGHT = 256;
const VIEWPORT_MARGIN = 8;
const TRIGGER_GAP = 6;

/** ThemePickerMenu 主题选择浮窗属性。 */
export interface ThemePickerMenuProps {
  /** 弹出方向偏好：桌面侧栏向右侧展开，移动端顶栏向下方右对齐展开。 */
  placement?: 'sidebar' | 'header';
  /** 触发按钮尺寸与附加样式类名。 */
  className?: string;
  /** 调色板图标尺寸类名。 */
  iconClassName?: string;
}

/**
 * 基于 Portal 的四套语义主题直选浮窗按钮：复用 `tokens.css` 语义变量实时预览配色，
 * 自动防视口溢出，支持触控/鼠标外点关闭、完整键盘导航（方向键/Home/End/Tab/Escape）与选中后自动关闭。
 *
 * @param props 弹出方向与按钮样式配置
 * @returns 主题浮窗触发按钮与 Portal 菜单
 */
export function ThemePickerMenu({
  placement = 'header',
  className,
  iconClassName = 'h-4 w-4'
}: ThemePickerMenuProps) {
  const { theme, setTheme, themes } = useTheme();
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuId = useId();

  const currentThemeMeta = themes.find((item) => item.id === theme);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const menuHeight = menuRef.current?.offsetHeight || MENU_ESTIMATED_HEIGHT;

    let left = 0;
    let top = 0;
    if (placement === 'sidebar' && rect.right + TRIGGER_GAP + MENU_WIDTH <= vw - VIEWPORT_MARGIN) {
      left = rect.right + TRIGGER_GAP;
      top = Math.max(VIEWPORT_MARGIN, Math.min(rect.bottom - menuHeight, vh - menuHeight - VIEWPORT_MARGIN));
    } else if (placement === 'sidebar') {
      left = Math.max(VIEWPORT_MARGIN, Math.min(rect.left, vw - MENU_WIDTH - VIEWPORT_MARGIN));
      top = Math.max(VIEWPORT_MARGIN, rect.top - TRIGGER_GAP - menuHeight);
    } else {
      left = Math.max(VIEWPORT_MARGIN, Math.min(rect.right - MENU_WIDTH, vw - MENU_WIDTH - VIEWPORT_MARGIN));
      top = Math.max(VIEWPORT_MARGIN, Math.min(rect.bottom + TRIGGER_GAP, vh - menuHeight - VIEWPORT_MARGIN));
    }
    setCoords({ top, left });
  }, [placement]);

  useEffect(() => {
    if (!open) return;
    updatePosition();

    const selectedItem = menuRef.current?.querySelector<HTMLButtonElement>(
      '[role="menuitemradio"][aria-checked="true"]'
    );
    const firstItem = menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitemradio"]');
    (selectedItem ?? firstItem)?.focus();

    const outsideEventName =
      typeof window !== 'undefined' && 'PointerEvent' in window ? 'pointerdown' : 'mousedown';

    const handleOutsideDown = (event: Event) => {
      const target = event.target as Node | null;
      if (
        target &&
        !triggerRef.current?.contains(target) &&
        !menuRef.current?.contains(target)
      ) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, { capture: true, passive: true });
    document.addEventListener(outsideEventName, handleOutsideDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      document.removeEventListener(outsideEventName, handleOutsideDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, updatePosition]);

  const handleToggle = () => {
    if (!open) {
      updatePosition();
      setOpen(true);
    } else {
      setOpen(false);
    }
  };

  const handleTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (!open && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      updatePosition();
      setOpen(true);
    }
  };

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Tab') {
      setOpen(false);
      return;
    }
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? []
    );
    if (items.length === 0) return;
    const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      items[(currentIndex + 1) % items.length]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      const nextIndex = currentIndex <= 0 ? items.length - 1 : currentIndex - 1;
      items[nextIndex]?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      items[items.length - 1]?.focus();
    }
  };

  return (
    <>
      <Button
        ref={triggerRef}
        type="button"
        size="icon"
        variant="ghost"
        aria-label={`选择主题（当前：${currentThemeMeta?.name ?? theme}）`}
        title={`选择主题：${currentThemeMeta?.name ?? theme}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={handleToggle}
        onKeyDown={handleTriggerKeyDown}
        className={className}
      >
        <Palette className={iconClassName} />
      </Button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            id={menuId}
            role="menu"
            aria-label="主题选择浮窗"
            onKeyDown={handleMenuKeyDown}
            style={{ top: `${coords.top}px`, left: `${coords.left}px`, width: `${MENU_WIDTH}px` }}
            className="fixed z-50 flex flex-col gap-0.5 rounded-[var(--radius-panel)] border border-border-strong bg-surface-panel p-1.5 text-ink-primary shadow-popover"
          >
            <div className="px-2 py-1 text-[11px] font-medium text-ink-muted">选择主题</div>
            {themes.map((item) => {
              const selected = theme === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  data-theme-option={item.id}
                  onClick={() => {
                    setTheme(item.id);
                    setOpen(false);
                    triggerRef.current?.focus();
                  }}
                  className={`flex w-full items-center gap-2.5 rounded-[var(--radius-control)] px-2 py-1.5 text-left transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-secondary ${
                    selected
                      ? 'bg-accent-primary-soft text-accent-primary'
                      : 'text-ink-primary hover:bg-surface-hover'
                  }`}
                >
                  <span
                    data-theme={item.id}
                    aria-hidden="true"
                    className="flex h-7 w-9 shrink-0 items-center justify-center gap-0.5 rounded-[6px] border border-border-subtle bg-surface-canvas px-1"
                  >
                    <span className="h-3.5 w-2 rounded-[2px] bg-ink-primary" />
                    <span className="h-3.5 w-2 rounded-[2px] bg-accent-primary-solid" />
                    <span className="h-3.5 w-2 rounded-[2px] bg-accent-secondary" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-serif text-xs font-semibold leading-tight">
                      {item.name}
                    </span>
                    <span className="block truncate text-[10px] leading-snug text-ink-muted">
                      {item.description}
                    </span>
                  </span>
                  {selected && (
                    <Check className="h-3.5 w-3.5 shrink-0 text-accent-primary" aria-hidden="true" />
                  )}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </>
  );
}
