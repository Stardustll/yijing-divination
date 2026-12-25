import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

/** 移动端底部导航单一项。 */
export interface MobileNavItem {
  id: string;
  label: string;
  icon: ReactNode;
  badge?: string | number;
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
        'sticky bottom-0 z-30 flex items-center justify-around border-t border-border-subtle bg-surface-rail px-2 py-1.5',
        className
      )}
    >
      {items.map((item) => {
        const isActive = item.id === activeId;
        return (
          <button
            key={item.id}
            type="button"
            aria-current={isActive ? 'page' : undefined}
            onClick={() => onSelect(item.id)}
            className={cn(
              'relative flex min-w-16 flex-col items-center justify-center gap-0.5 rounded-[var(--radius-control)] px-3 py-1.5 text-[11px] font-medium transition-colors cursor-pointer',
              isActive
                ? 'bg-accent-primary-soft text-accent-primary'
                : 'text-ink-muted hover:text-ink-primary'
            )}
          >
            <span className="relative flex h-5 w-5 items-center justify-center">
              {item.icon}
              {item.badge !== undefined && (
                <span className="absolute -right-2 -top-1 rounded-full bg-accent-primary-solid px-1 font-mono text-[9px] leading-tight text-accent-primary-fg">
                  {item.badge}
                </span>
              )}
            </span>
            <span>{item.label}</span>
          </button>
        );
      })}
    </nav>
  );
}
