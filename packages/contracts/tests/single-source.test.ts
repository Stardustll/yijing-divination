import { describe, expect, it } from 'vitest';
import { SEXAGENARY_CYCLE_SET } from '@yijing/core/calendar';
import {
  FORBIDDEN_GUIDELINE_RE,
  IMMUTABLE_LAWS as CORE_IMMUTABLE_LAWS,
  MEIHUA_FORBIDDEN_TERMS as CORE_FORBIDDEN_TERMS,
  MEIHUA_FORBIDDEN_TERM_RE
} from '@yijing/core/strategy';
import {
  FORBIDDEN_GUIDELINE_PATTERN,
  GanzhiOverrideSchema,
  IMMUTABLE_LAWS,
  MEIHUA_FORBIDDEN_TERM_PATTERN,
  MEIHUA_FORBIDDEN_TERMS
} from '../src/index.js';

const HEAVENLY_STEMS = [...'甲乙丙丁戊己庚辛壬癸'];
const EARTHLY_BRANCHES = [...'子丑寅卯辰巳午未申酉戌亥'];

/** 构造六十甲子合法干支列表（独立于被测集合推导）。 */
function buildLegalSexagenaryList(): string[] {
  return Array.from({ length: 60 }, (_, i) => `${HEAVENLY_STEMS[i % 10]}${EARTHLY_BRANCHES[i % 12]}`);
}

describe('@yijing/contracts single-source constants (Batch 3)', () => {
  it('re-exports IMMUTABLE_LAWS / 10 词 / 正则以 @yijing/core 为唯一来源（引用同一实例）', () => {
    expect(IMMUTABLE_LAWS).toBe(CORE_IMMUTABLE_LAWS);
    expect(MEIHUA_FORBIDDEN_TERMS).toBe(CORE_FORBIDDEN_TERMS);
    expect(MEIHUA_FORBIDDEN_TERM_PATTERN).toBe(MEIHUA_FORBIDDEN_TERM_RE);
    expect(FORBIDDEN_GUIDELINE_PATTERN).toBe(FORBIDDEN_GUIDELINE_RE);
  });

  it('保留 6 条铁律与 10 词门禁强度', () => {
    expect(IMMUTABLE_LAWS).toHaveLength(6);
    for (const law of IMMUTABLE_LAWS) {
      expect(law).toContain('绝对不可篡改');
    }
    expect([...MEIHUA_FORBIDDEN_TERMS]).toEqual([
      '纳甲', '世应', '六亲', '六神', '用神', '忌神', '三合', '伏神', '旬空', '月破'
    ]);
    for (const term of MEIHUA_FORBIDDEN_TERMS) {
      expect(MEIHUA_FORBIDDEN_TERM_PATTERN.test(`核对${term}关系`), term).toBe(true);
    }
    expect(FORBIDDEN_GUIDELINE_PATTERN.test('梅花解卦时混入六亲和六神综合判断')).toBe(true);
    expect(FORBIDDEN_GUIDELINE_PATTERN.test('下断前核对体用旺衰')).toBe(false);
  });

  it('六十甲子合法集合来自 @yijing/core/calendar 单一来源，schema 与月建一致性保持', () => {
    const legal = buildLegalSexagenaryList();
    expect(SEXAGENARY_CYCLE_SET.size).toBe(60);
    for (const ganzhi of legal) {
      expect(SEXAGENARY_CYCLE_SET.has(ganzhi), ganzhi).toBe(true);
      for (const field of ['yearGanZhi', 'monthGanZhi', 'dayGanZhi', 'hourGanZhi'] as const) {
        expect(
          GanzhiOverrideSchema.safeParse({ [field]: ganzhi }).success,
          `${field}=${ganzhi}`
        ).toBe(true);
      }
    }

    for (const stem of HEAVENLY_STEMS) {
      for (const branch of EARTHLY_BRANCHES) {
        const pair = `${stem}${branch}`;
        if (SEXAGENARY_CYCLE_SET.has(pair)) continue;
        expect(GanzhiOverrideSchema.safeParse({ dayGanZhi: pair }).success, pair).toBe(false);
      }
    }
    expect(SEXAGENARY_CYCLE_SET.has('甲丑')).toBe(false);
    expect(SEXAGENARY_CYCLE_SET.has('乙午')).toBe(false);

    for (const branch of EARTHLY_BRANCHES) {
      expect(GanzhiOverrideSchema.safeParse({ monthBranch: branch }).success, branch).toBe(true);
    }
    expect(GanzhiOverrideSchema.safeParse({ monthBranch: 'X' }).success).toBe(false);
    expect(GanzhiOverrideSchema.safeParse({ monthBranch: '寅', monthGanZhi: '丙寅' }).success).toBe(true);
    expect(GanzhiOverrideSchema.safeParse({ monthBranch: '申', monthGanZhi: '丙寅' }).success).toBe(false);
    expect(GanzhiOverrideSchema.safeParse({}).success).toBe(false);
  });
});
