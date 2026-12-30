import type { DayBoundary, DivinationMode } from '@yijing/core';
import type { CastingMode } from '@yijing/ui';

/** 起卦偏好本地持久化键（版本化，供后续迁移）。 */
export const CAST_PREFERENCES_STORAGE_KEY = 'yijing:cast_preferences:v1';

/** 梅花起卦方式。 */
export type MeihuaMethod = 'time' | 'numbers' | 'text' | 'manual';

/** 仅持久化稳定起卦偏好（不含一次性占问文本、干支覆盖与未完成爻值）。 */
export interface CastPreferences {
  school: DivinationMode;
  ritualMode: CastingMode;
  meihuaMethod: MeihuaMethod;
  useTrueSolarTime: boolean;
  longitude: string;
  dayBoundary: DayBoundary;
}

/** 默认起卦偏好。 */
export const DEFAULT_CAST_PREFERENCES: CastPreferences = {
  school: 'liuyao',
  ritualMode: 'coins',
  meihuaMethod: 'time',
  useTrueSolarTime: false,
  longitude: '116.40',
  dayBoundary: 'zi_23'
};

const SCHOOL_VALUES: readonly DivinationMode[] = ['liuyao', 'meihua', 'zhouyi'];
const RITUAL_VALUES: readonly CastingMode[] = ['coins', 'dayan', 'manual'];
const MEIHUA_VALUES: readonly MeihuaMethod[] = ['time', 'numbers', 'text', 'manual'];
const DAY_BOUNDARY_VALUES: readonly DayBoundary[] = ['zi_23', 'midnight_00'];

/**
 * 对单字段做白名单校验：命中枚举/合法范围时返回该值，否则回退默认。
 *
 * @param value 待校验值
 * @param allowed 合法枚举集合
 * @param fallback 默认回退值
 * @returns 合法值或默认回退值
 */
function pickEnum<T>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

/**
 * 校验经度字符串：必须为 `-180 ~ 180` 的有限数值，非法时回退默认。
 *
 * @param value 待校验经度字符串
 * @param fallback 默认回退值
 * @returns 合法经度字符串或默认回退值
 */
function pickLongitude(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < -180 || num > 180) return fallback;
  return trimmed;
}

/**
 * 读取本地起卦偏好：逐字段白名单校验，JSON 损坏或 localStorage 不可用时安全回退默认值。
 *
 * @returns 校验后的起卦偏好
 */
export function loadCastPreferences(): CastPreferences {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(CAST_PREFERENCES_STORAGE_KEY) : null;
    if (!raw) return { ...DEFAULT_CAST_PREFERENCES };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_CAST_PREFERENCES };
    const obj = parsed as Record<string, unknown>;
    return {
      school: pickEnum(obj.school, SCHOOL_VALUES, DEFAULT_CAST_PREFERENCES.school),
      ritualMode: pickEnum(obj.ritualMode, RITUAL_VALUES, DEFAULT_CAST_PREFERENCES.ritualMode),
      meihuaMethod: pickEnum(obj.meihuaMethod, MEIHUA_VALUES, DEFAULT_CAST_PREFERENCES.meihuaMethod),
      useTrueSolarTime: typeof obj.useTrueSolarTime === 'boolean' ? obj.useTrueSolarTime : DEFAULT_CAST_PREFERENCES.useTrueSolarTime,
      longitude: pickLongitude(obj.longitude, DEFAULT_CAST_PREFERENCES.longitude),
      dayBoundary: pickEnum(obj.dayBoundary, DAY_BOUNDARY_VALUES, DEFAULT_CAST_PREFERENCES.dayBoundary)
    };
  } catch {
    return { ...DEFAULT_CAST_PREFERENCES };
  }
}

/**
 * 将当前起卦偏好写入 localStorage（不可用时静默忽略，不影响起卦主流程）。
 *
 * @param prefs 待保存的起卦偏好
 */
export function saveCastPreferences(prefs: CastPreferences): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(CAST_PREFERENCES_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // localStorage 不可用（隐私模式/配额）时静默忽略
  }
}

/**
 * 清除本地起卦偏好键（复位为默认值）。
 */
export function clearCastPreferences(): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.removeItem(CAST_PREFERENCES_STORAGE_KEY);
  } catch {
    // 静默忽略
  }
}
