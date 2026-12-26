import { cn } from '../../lib/cn';

/** Skeleton 骨架屏占位块属性。 */
export interface SkeletonProps {
  className?: string;
}

/**
 * 轻量语义化脉冲骨架屏占位块，用于异步列表与懒加载模块过渡，替代裸文本加载提示。
 *
 * @param props 附加尺寸与布局类名
 * @returns 占位动画块
 */
export function Skeleton({ className }: SkeletonProps) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        'animate-pulse rounded-[var(--radius-control)] bg-surface-elevated',
        className
      )}
    />
  );
}
