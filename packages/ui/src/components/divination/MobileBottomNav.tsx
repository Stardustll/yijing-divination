import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

/** 移动端底部导航单一项。 */
export interface MobileNavItem {
  id: string;
  label: string;
  icon: ReactNode;
  badge?: string | number;
  badgeCount?: number;
}

/** MobileBottomNav 组件属性。 */
export interface MobileBottomNavProps {
  items: MobileNavItem[];
  activeId: string;
  onSelect: (id: string) => void;
  className?: string;
}

/**
 * 移动端底部导航栏组件（< 768px 视口展示），全语义令牌着色并支持激活态指示与角标。
 * 采用等分流式布局并自带底部安全区留白，5~6 项在 320dp 宽度下均不横向溢出。
 *
 * @param props 导航项列表、当前激活 ID 与切换回调
 * @returns 底部导航栏元素
 */
export function MobileBottomNav({
  items,
  activeId,
  onSelect,
  className
}: MobileBottomNavProps) {
  return (
    <nav
      aria-label="移动端工作台导航"
      className={cn(
        'grid w-full min-w-0 shrink-0 grid-flow-col auto-cols-fr items-stretch gap-0.5 border-t border-border-subtle bg-surface-rail px-2 pt-1 pb-[max(0.25rem,env(safe-area-inset-bottom,0px))]',
        className
      )}
    >
      {items.map((item) => {
        const isActive = item.id === activeId;
        const badgeDisplay =
          item.badge !== undefined
            ? item.badge
            : typeof item.badgeCount === 'number' && item.badgeCount > 0
              ? item.badgeCount > 99
                ? '99+'
                : item.badgeCount
              : undefined;
        return (
          <button
            key={item.id}
            type="button"
            aria-current={isActive ? 'page' : undefined}
            aria-label={
              badgeDisplay !== undefined ? `${item.label}（${badgeDisplay}）` : undefined
            }
            title={item.label}
            onClick={() => onSelect(item.id)}
            className={cn(
              'relative flex min-h-11 w-full min-w-0 flex-col items-center justify-center gap-0.5 overflow-hidden rounded-[var(--radius-control)] px-1 py-1 text-[10px] leading-tight font-medium transition-[color,background-color,transform] duration-150 select-none cursor-pointer active:scale-95 motion-reduce:transition-none motion-reduce:active:scale-100',
              isActive
                ? 'bg-accent-primary-soft text-accent-primary'
                : 'text-ink-muted hover:text-ink-primary active:bg-surface-hover'
            )}
          >
            <span className="relative flex h-[18px] w-[18px] shrink-0 items-center justify-center">
              {item.icon}
              {badgeDisplay !== undefined && (
                <span className="pointer-events-none absolute -right-2 -top-1 flex h-4 min-w-4 max-w-9 items-center justify-center overflow-hidden whitespace-nowrap rounded-full bg-accent-primary-solid px-1 font-mono text-[9px] leading-none tabular-nums text-accent-primary-fg">
                  {badgeDisplay}
                </span>
              )}
            </span>
            <span className="w-full truncate text-center">{item.label}</span>
          </button>
        );
      })}
    </nav>
  );
}
