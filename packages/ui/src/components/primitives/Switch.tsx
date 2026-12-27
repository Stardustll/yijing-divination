import * as SwitchPrimitive from '@radix-ui/react-switch';
import type { ComponentPropsWithoutRef, Ref } from 'react';
import { cn } from '../../lib/cn';

/** Switch 开关属性。 */
export interface SwitchProps extends ComponentPropsWithoutRef<typeof SwitchPrimitive.Root> {
  ref?: Ref<HTMLButtonElement>;
}

/**
 * 无障碍拨动开关组件（基于 Radix Switch），全部使用语义主题令牌。
 *
 * @param props 开关属性
 * @returns 开关元素
 */
export function Switch({ className, ref, ...props }: SwitchProps) {
  return (
    <SwitchPrimitive.Root
      ref={ref}
      className={cn(
        'peer relative inline-flex h-5 w-9 shrink-0 touch-manipulation cursor-pointer items-center rounded-full border border-border-strong bg-surface-elevated transition-colors',
        'before:absolute before:-inset-2.5 before:content-[\'\']',
        'data-[state=checked]:bg-accent-primary-solid data-[state=checked]:border-transparent',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-secondary focus-visible:ring-offset-2 focus-visible:ring-offset-surface-canvas',
        'disabled:cursor-not-allowed disabled:opacity-45',
        className
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        className={cn(
          'pointer-events-none block h-4 w-4 rounded-full bg-surface-panel shadow-subtle transition-transform',
          'translate-x-0.5 data-[state=checked]:translate-x-4 data-[state=checked]:bg-accent-primary-fg'
        )}
      />
    </SwitchPrimitive.Root>
  );
}
