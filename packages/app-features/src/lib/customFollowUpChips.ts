import { MEIHUA_FORBIDDEN_TERM_PATTERN } from '@yijing/contracts';
import type { DivinationMode } from '@yijing/core';

/** 自定义快捷追问词本地持久化键（按流派分桶，版本化）。 */
export const CUSTOM_FOLLOWUP_CHIPS_STORAGE_KEY = 'yijing:custom_followup_chips:v1';

/** 每个流派最多保存的自定义快捷追问词条数。 */
export const MAX_CUSTOM_CHIPS_PER_SCHOOL = 8;

/** 单条自定义快捷追问词最大字符长度。 */
export const MAX_CUSTOM_CHIP_LENGTH = 40;

/** 按三大流派分桶的自定义快捷追问词映射。 */
export type CustomFollowUpChipsBySchool = Record<DivinationMode, string[]>;

const SCHOOLS: readonly DivinationMode[] = ['liuyao', 'meihua', 'zhouyi'];

function emptyMap(): CustomFollowUpChipsBySchool {
  return { liuyao: [], meihua: [], zhouyi: [] };
}

/**
 * 校验文本在指定流派下是否触犯三派术语隔离红线（梅花/周易禁止六爻 10 个专属术语）。
 *
 * @param school 流派标识
 * @param text 待校验追问词
 * @returns 命中的禁用词，合规时返回 null
 */
export function findForbiddenTermForSchool(school: DivinationMode, text: string): string | null {
  if (school === 'liuyao') return null;
  const match = MEIHUA_FORBIDDEN_TERM_PATTERN.exec(text);
  return match ? match[0] : null;
}

function sanitizeSchoolList(school: DivinationMode, raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > MAX_CUSTOM_CHIP_LENGTH) continue;
    if (findForbiddenTermForSchool(school, trimmed)) continue;
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
    if (result.length >= MAX_CUSTOM_CHIPS_PER_SCHOOL) break;
  }
  return result;
}

/**
 * 读取本地自定义快捷追问词：读盘时按流派过滤禁用术语、去重并限制条数与长度；
 * JSON 损坏或 `localStorage` 不可用时静默回退为空桶。
 *
 * @returns 清洗后的三派追问词映射
 */
export function loadCustomFollowUpChips(): CustomFollowUpChipsBySchool {
  try {
    const raw =
      typeof window !== 'undefined'
        ? window.localStorage.getItem(CUSTOM_FOLLOWUP_CHIPS_STORAGE_KEY)
        : null;
    if (!raw) return emptyMap();
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return emptyMap();
    const obj = parsed as Record<string, unknown>;
    const result = emptyMap();
    for (const school of SCHOOLS) {
      result[school] = sanitizeSchoolList(school, obj[school]);
    }
    return result;
  } catch {
    return emptyMap();
  }
}

/**
 * 将自定义快捷追问词写入 `localStorage`（不可用时静默忽略）。
 *
 * @param chips 待持久化的三派映射
 */
export function saveCustomFollowUpChips(chips: CustomFollowUpChipsBySchool): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(CUSTOM_FOLLOWUP_CHIPS_STORAGE_KEY, JSON.stringify(chips));
  } catch {
    // 隐私模式或配额不足时静默忽略
  }
}

/**
 * 为指定流派新增一条自定义快捷追问词并持久化。
 *
 * @param current 当前三派映射
 * @param school 目标流派
 * @param rawText 用户输入原文
 * @returns 校验结果与更新后的映射
 */
export function addCustomFollowUpChip(
  current: CustomFollowUpChipsBySchool,
  school: DivinationMode,
  rawText: string
): { ok: true; next: CustomFollowUpChipsBySchool } | { ok: false; error: string } {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, error: '请输入快捷追问词内容' };
  }
  if (trimmed.length > MAX_CUSTOM_CHIP_LENGTH) {
    return { ok: false, error: `单条追问词不能超过 ${MAX_CUSTOM_CHIP_LENGTH} 个字符` };
  }
  const forbidden = findForbiddenTermForSchool(school, trimmed);
  if (forbidden) {
    const schoolName = school === 'meihua' ? '梅花易数' : '周易古筮';
    return { ok: false, error: `${schoolName}流派禁止包含六爻术语「${forbidden}」` };
  }
  const existing = current[school];
  if (existing.includes(trimmed)) {
    return { ok: false, error: '该快捷追问词已存在' };
  }
  if (existing.length >= MAX_CUSTOM_CHIPS_PER_SCHOOL) {
    return { ok: false, error: `每派最多保存 ${MAX_CUSTOM_CHIPS_PER_SCHOOL} 条自定义追问词` };
  }
  const next: CustomFollowUpChipsBySchool = {
    ...current,
    [school]: [...existing, trimmed]
  };
  saveCustomFollowUpChips(next);
  return { ok: true, next };
}

/**
 * 删除指定流派中的单条自定义快捷追问词并持久化。
 *
 * @param current 当前三派映射
 * @param school 目标流派
 * @param chip 待删除的追问词文本
 * @returns 更新后的映射
 */
export function removeCustomFollowUpChip(
  current: CustomFollowUpChipsBySchool,
  school: DivinationMode,
  chip: string
): CustomFollowUpChipsBySchool {
  const next: CustomFollowUpChipsBySchool = {
    ...current,
    [school]: current[school].filter((item) => item !== chip)
  };
  saveCustomFollowUpChips(next);
  return next;
}

/**
 * 清空指定流派的全部自定义快捷追问词并持久化。
 *
 * @param current 当前三派映射
 * @param school 目标流派
 * @returns 更新后的映射
 */
export function clearCustomFollowUpChips(
  current: CustomFollowUpChipsBySchool,
  school: DivinationMode
): CustomFollowUpChipsBySchool {
  const next: CustomFollowUpChipsBySchool = {
    ...current,
    [school]: []
  };
  saveCustomFollowUpChips(next);
  return next;
}
