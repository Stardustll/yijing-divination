import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Search } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type KeyboardEvent,
  type ReactNode
} from 'react';
import { cn } from '../../lib/cn';

/** 命令面板单条命令配置。 */
export interface CommandItem {
  id: string;
  label: string;
  group?: string;
  keywords?: string[];
  shortcut?: string;
  icon?: ReactNode;
  disabled?: boolean;
  onSelect: () => void;
}

/** CommandPalette 组件属性。 */
export interface CommandPaletteProps {
  commands: CommandItem[];
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  onQueryChange?: (query: string) => void;
  placeholder?: string;
  emptyText?: string;
  enableGlobalShortcut?: boolean;
  className?: string;
}

/**
 * 全局快捷命令面板，内置 `Cmd/Ctrl + K` 快捷键唤起、实时关键词筛选与上下键执行。
 *
 * @param props 命令集合、开关控制与交互配置
 * @returns 命令面板对话框
 */
export function CommandPalette({
  commands,
  open,
  defaultOpen = false,
  onOpenChange,
  onQueryChange,
  placeholder = '搜索起卦、主题切换或卷宗操作…',
  emptyText = '未找到匹配命令',
  enableGlobalShortcut = true,
  className
}: CommandPaletteProps) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const isOpen = open !== undefined ? open : internalOpen;

  const setOpen = useCallback(
    (next: boolean) => {
      if (open === undefined) {
        setInternalOpen(next);
      }
      onOpenChange?.(next);
      if (!next) {
        setQuery('');
        setActiveIndex(0);
        onQueryChange?.('');
      }
    },
    [onOpenChange, onQueryChange, open]
  );

  useEffect(() => {
    if (!enableGlobalShortcut) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setOpen(!isOpen);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enableGlobalShortcut, isOpen, setOpen]);

  const filtered = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    if (!normalized) return commands;
    return commands.filter((cmd) => {
      const haystack = [cmd.label, cmd.group ?? '', ...(cmd.keywords ?? [])]
        .join(' ')
        .toLowerCase();
      return haystack.includes(normalized);
    });
  }, [commands, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, isOpen]);

  const grouped = useMemo(() => {
    const map = new Map<string, CommandItem[]>();
    for (const item of filtered) {
      const key = item.group ?? '常用操作';
      const bucket = map.get(key) ?? [];
      bucket.push(item);
      map.set(key, bucket);
    }
    return [...map.entries()];
  }, [filtered]);

  const orderedItems = useMemo(() => grouped.flatMap(([, items]) => items), [grouped]);

  const executeItem = useCallback(
    (item: CommandItem | undefined) => {
      if (!item || item.disabled) return;
      setOpen(false);
      item.onSelect();
    },
    [setOpen]
  );

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (orderedItems.length > 0) {
        setActiveIndex((prev) => (prev + 1) % orderedItems.length);
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (orderedItems.length > 0) {
        setActiveIndex((prev) => (prev - 1 + orderedItems.length) % orderedItems.length);
      }
    } else if (event.key === 'Enter') {
      event.preventDefault();
      executeItem(orderedItems[activeIndex]);
    }
  };

  let flatIndex = -1;

  return (
    <DialogPrimitive.Root open={isOpen} onOpenChange={setOpen}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-surface-overlay backdrop-blur-[2px]" />
        <DialogPrimitive.Content
          aria-label="快捷命令面板"
          className={cn(
            'fixed left-1/2 top-[max(0.75rem,env(safe-area-inset-top,0px))] z-50 flex max-h-[calc(100vh-3rem)] w-[calc(100%-1.5rem)] max-w-xl -translate-x-1/2 flex-col overflow-hidden',
            'supports-[height:100dvh]:max-h-[calc(100dvh-3rem)] md:top-[18%] md:max-h-[calc(82vh-2rem)]',
            'md:supports-[height:100dvh]:max-h-[calc(82dvh-2rem)] md:w-[calc(100%-2rem)]',
            'rounded-[var(--radius-panel)] border border-border-strong bg-surface-panel text-ink-primary shadow-popover focus-visible:outline-none',
            className
          )}
        >
          <DialogPrimitive.Title className="sr-only">快捷命令面板</DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">
            输入关键词筛选命令并按回车执行
          </DialogPrimitive.Description>

          <div className="flex shrink-0 items-center gap-2.5 border-b border-border-subtle px-4 py-3 pointer-coarse:py-3.5">
            <Search className="h-4 w-4 shrink-0 text-ink-muted" />
            <input
              type="text"
              autoFocus
              role="combobox"
              aria-expanded={isOpen}
              aria-controls="yijing-command-list"
              aria-label="搜索命令"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                onQueryChange?.(event.target.value);
              }}
              onKeyDown={handleInputKeyDown}
              placeholder={placeholder}
              className="w-full bg-transparent text-sm text-ink-primary placeholder:text-ink-muted focus:outline-none pointer-coarse:text-base"
            />
            <kbd className="rounded border border-border-subtle bg-surface-elevated px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">
              ESC
            </kbd>
          </div>

          <div
            id="yijing-command-list"
            role="listbox"
            className="max-h-[min(20rem,55vh)] shrink-0 overflow-y-auto overscroll-contain p-2 supports-[height:100dvh]:max-h-[min(20rem,55dvh)]"
          >
            {filtered.length === 0 ? (
              <div className="py-10 text-center text-sm text-ink-muted">{emptyText}</div>
            ) : (
              grouped.map(([groupName, items]) => (
                <div key={groupName} className="mb-2 last:mb-0">
                  <div className="px-2.5 py-1 text-[11px] font-medium text-ink-muted">
                    {groupName}
                  </div>
                  {items.map((item) => {
                    flatIndex += 1;
                    const itemIndex = flatIndex;
                    const isActive = itemIndex === activeIndex;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        disabled={item.disabled}
                        onMouseEnter={() => setActiveIndex(itemIndex)}
                        onClick={() => executeItem(item)}
                        className={cn(
                          'flex w-full touch-manipulation items-center justify-between gap-3 rounded-[var(--radius-control)] px-2.5 py-2 text-left text-sm transition-[color,background-color,transform] duration-150 cursor-pointer active:scale-[0.99] motion-reduce:transition-none motion-reduce:active:scale-100 pointer-coarse:min-h-11 pointer-coarse:py-2.5',
                          isActive
                            ? 'bg-surface-hover text-ink-primary'
                            : 'text-ink-secondary hover:bg-surface-elevated hover:text-ink-primary active:bg-surface-hover',
                          item.disabled && 'pointer-events-none opacity-45'
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          {item.icon && <span className="shrink-0 text-ink-muted">{item.icon}</span>}
                          <span className="truncate font-medium">{item.label}</span>
                        </span>
                        {item.shortcut && (
                          <kbd className="shrink-0 rounded border border-border-subtle bg-surface-elevated px-1.5 py-0.5 font-mono text-[11px] text-ink-muted">
                            {item.shortcut}
                          </kbd>
                        )}
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
