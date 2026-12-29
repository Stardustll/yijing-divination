import { describe, expect, it } from 'vitest';
import { GanzhiOverrideSchema } from '../../contracts/src/readings.js';
import {
  IMMUTABLE_LAWS as CONTRACT_IMMUTABLE_LAWS,
  MEIHUA_FORBIDDEN_TERMS as CONTRACT_FORBIDDEN_TERMS,
  MEIHUA_FORBIDDEN_TERM_PATTERN,
  FORBIDDEN_GUIDELINE_PATTERN
} from '../../contracts/src/strategies.js';
import { buildCalendarInfo, SEXAGENARY_CYCLE_SET } from '../src/calendar';
import {
  FORBIDDEN_GUIDELINE_RE,
  IMMUTABLE_LAWS,
  MEIHUA_FORBIDDEN_TERM_RE,
  MEIHUA_FORBIDDEN_TERMS
} from '../src/strategy';

const HEAVENLY_STEMS = [...'甲乙丙丁戊己庚辛壬癸'];
const EARTHLY_BRANCHES = [...'子丑寅卯辰巳午未申酉戌亥'];

/** 构造六十甲子合法干支列表（按阳干配阳支、阴干配阴支推导，不依赖被测集合）。 */
function buildLegalSexagenaryList(): string[] {
  const result: string[] = [];
  for (let i = 0; i < 60; i++) {
    result.push(`${HEAVENLY_STEMS[i % 10]}${EARTHLY_BRANCHES[i % 12]}`);
  }
  return result;
}

describe('@yijing/core single-source contracts (Batch 3)', () => {
  it('IMMUTABLE_LAWS 与 10 词禁用词表在 core/contracts 间保持一致且未缩水', () => {
    expect(IMMUTABLE_LAWS).toHaveLength(6);
    for (const law of IMMUTABLE_LAWS) {
      expect(law).toContain('绝对不可篡改');
    }
    expect(CONTRACT_IMMUTABLE_LAWS).toEqual(IMMUTABLE_LAWS);

    expect([...MEIHUA_FORBIDDEN_TERMS]).toEqual([
      '纳甲', '世应', '六亲', '六神', '用神', '忌神', '三合', '伏神', '旬空', '月破'
    ]);
    expect(CONTRACT_FORBIDDEN_TERMS).toEqual(MEIHUA_FORBIDDEN_TERMS);
    for (const term of MEIHUA_FORBIDDEN_TERMS) {
      expect(MEIHUA_FORBIDDEN_TERM_RE.test(`核对${term}关系`), term).toBe(true);
      expect(MEIHUA_FORBIDDEN_TERM_PATTERN.test(`核对${term}关系`), term).toBe(true);
    }
    expect(FORBIDDEN_GUIDELINE_PATTERN.test('梅花解卦时混入六亲和六神综合判断')).toBe(true);
    expect(FORBIDDEN_GUIDELINE_RE.test('梅花解卦时混入六亲和六神综合判断')).toBe(true);
  });

  it('六十甲子合法集合单一来源：覆盖全部 60 组、拒绝其余 60 组伪干支并与 schema 一致', () => {
    const legal = buildLegalSexagenaryList();
    expect(SEXAGENARY_CYCLE_SET.size).toBe(60);
    for (const ganzhi of legal) {
      expect(SEXAGENARY_CYCLE_SET.has(ganzhi), ganzhi).toBe(true);
      expect(GanzhiOverrideSchema.safeParse({ yearGanZhi: ganzhi }).success, `schema ${ganzhi}`).toBe(true);
      expect(() => buildCalendarInfo({ ganzhiOverride: { yearGanZhi: ganzhi } }), `core ${ganzhi}`).not.toThrow();
    }

    const illegal: string[] = [];
    for (const stem of HEAVENLY_STEMS) {
      for (const branch of EARTHLY_BRANCHES) {
        const pair = `${stem}${branch}`;
        if (!SEXAGENARY_CYCLE_SET.has(pair)) illegal.push(pair);
      }
    }
    expect(illegal).toHaveLength(60);
    for (const bad of ['甲丑', '乙午', '丙', '甲辰年']) {
      expect(SEXAGENARY_CYCLE_SET.has(bad), bad).toBe(false);
      expect(GanzhiOverrideSchema.safeParse({ yearGanZhi: bad }).success, `schema ${bad}`).toBe(false);
      expect(() => buildCalendarInfo({ ganzhiOverride: { yearGanZhi: bad } }), `core ${bad}`).toThrow();
    }
  });

  it('月建与月干支一致性校验在 core/contracts 两端均保留', () => {
    expect(GanzhiOverrideSchema.safeParse({ monthBranch: '寅', monthGanZhi: '丙寅' }).success).toBe(true);
    expect(() => buildCalendarInfo({ ganzhiOverride: { monthBranch: '寅', monthGanZhi: '丙寅' } })).not.toThrow();

    expect(GanzhiOverrideSchema.safeParse({ monthBranch: '申', monthGanZhi: '丙寅' }).success).toBe(false);
    expect(() => buildCalendarInfo({ ganzhiOverride: { monthBranch: '申', monthGanZhi: '丙寅' } })).toThrow(
      /月建 申 与月干支 丙寅 的地支不一致/
    );
  });
});
