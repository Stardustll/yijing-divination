import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/**
 * 合并条件类名并按 Tailwind CSS 冲突规则去重。
 *
 * @param inputs 任意数量的类名值、条件对象或数组
 * @returns 合并去重后的 className 字符串
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
