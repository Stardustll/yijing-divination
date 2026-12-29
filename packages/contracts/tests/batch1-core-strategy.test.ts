import { describe, expect, it } from 'vitest';
import {
  CreateReadingRequestSchema,
  CustomGuidelineSchema,
  DEFAULT_STRATEGY_CONFIG,
  GanzhiOverrideSchema,
  MEIHUA_FORBIDDEN_TERMS,
  MEIHUA_FORBIDDEN_TERM_PATTERN,
  StrategyConfigSchema
} from '../src/index.js';

const FORBIDDEN_TERMS = [...MEIHUA_FORBIDDEN_TERMS];

describe('@yijing/contracts Batch 1 core-strategy regressions', () => {
  it('P1-35 / XP-11：GanzhiOverrideSchema 校验六十甲子合法组合与月建一致', () => {
    expect(GanzhiOverrideSchema.safeParse({
      yearGanZhi: '甲辰',
      monthBranch: '寅',
      monthGanZhi: '丙寅',
      dayGanZhi: '戊午',
      hourGanZhi: '甲子'
    }).success).toBe(true);
    expect(GanzhiOverrideSchema.safeParse({ monthBranch: '申' }).success).toBe(true);
    expect(GanzhiOverrideSchema.safeParse({ monthBranch: '寅', monthGanZhi: '丙寅' }).success).toBe(true);

    const fields = ['yearGanZhi', 'monthGanZhi', 'dayGanZhi', 'hourGanZhi'] as const;
    for (const field of fields) {
      for (const bad of ['甲丑', '乙午', '丙', '甲辰年']) {
        expect(
          GanzhiOverrideSchema.safeParse({ [field]: bad }).success,
          `${field}=${bad}`
        ).toBe(false);
      }
    }

    expect(GanzhiOverrideSchema.safeParse({ monthBranch: '申', monthGanZhi: '丙寅' }).success).toBe(false);
    expect(GanzhiOverrideSchema.safeParse({}).success).toBe(false);
    expect(GanzhiOverrideSchema.safeParse({ year: '甲辰' }).success).toBe(false);

    expect(CreateReadingRequestSchema.safeParse({
      mode: 'liuyao',
      method: 'manual',
      lines: [7, 8, 9, 7, 6, 8],
      ganzhiOverride: { monthBranch: '寅', monthGanZhi: '丙寅' }
    }).success).toBe(true);
    expect(CreateReadingRequestSchema.safeParse({
      mode: 'liuyao',
      method: 'manual',
      lines: [7, 8, 9, 7, 6, 8],
      ganzhiOverride: { yearGanZhi: '甲丑' }
    }).success).toBe(false);
    expect(CreateReadingRequestSchema.safeParse({
      mode: 'liuyao',
      method: 'manual',
      lines: [7, 8, 9, 7, 6, 8],
      ganzhiOverride: { monthBranch: '申', monthGanZhi: '丙寅' }
    }).success).toBe(false);
  });

  it('P1-28：10 词禁词集合对 meihua 准则与 structureEmphasis 写入端拒收，并放行 liuyao/all', () => {
    expect(MEIHUA_FORBIDDEN_TERMS).toEqual([
      '纳甲', '世应', '六亲', '六神', '用神', '忌神', '三合', '伏神', '旬空', '月破'
    ]);
    for (const term of FORBIDDEN_TERMS) {
      expect(MEIHUA_FORBIDDEN_TERM_PATTERN.test(`核对${term}关系`), term).toBe(true);

      expect(CustomGuidelineSchema.safeParse({
        id: 'x',
        scope: 'meihua',
        rule: `下断前须核对主${term}旺衰`,
        evidenceChartIds: []
      }).success, `meihua guideline ${term}`).toBe(false);

      const guidelineConfig = structuredClone(DEFAULT_STRATEGY_CONFIG);
      guidelineConfig.aiReadingStyle.customGuidelines = [
        { id: 'x', scope: 'meihua', rule: `下断前须核对主${term}旺衰`, evidenceChartIds: [] }
      ];
      expect(StrategyConfigSchema.safeParse(guidelineConfig).success, `config guideline ${term}`).toBe(false);

      const emphasisConfig = structuredClone(DEFAULT_STRATEGY_CONFIG);
      emphasisConfig.aiReadingStyle.structureEmphasis = [`重点${term}核验`];
      expect(StrategyConfigSchema.safeParse(emphasisConfig).success, `config emphasis ${term}`).toBe(false);
    }

    const allScopeRule = '下断前须核对主用神旺衰与忌神生克';
    expect(CustomGuidelineSchema.safeParse({
      id: 'all',
      scope: 'all',
      rule: allScopeRule,
      evidenceChartIds: []
    }).success).toBe(true);
    const allScopeConfig = structuredClone(DEFAULT_STRATEGY_CONFIG);
    allScopeConfig.aiReadingStyle.customGuidelines = [
      { id: 'all', scope: 'all', rule: allScopeRule, evidenceChartIds: [] }
    ];
    expect(StrategyConfigSchema.safeParse(allScopeConfig).success).toBe(true);

    const liuyaoRule = '久病占断优先核验用神月破与日墓';
    expect(CustomGuidelineSchema.safeParse({
      id: 'ly',
      scope: 'liuyao',
      rule: liuyaoRule,
      evidenceChartIds: []
    }).success).toBe(true);
    const liuyaoConfig = structuredClone(DEFAULT_STRATEGY_CONFIG);
    liuyaoConfig.aiReadingStyle.customGuidelines = [
      { id: 'ly', scope: 'liuyao', rule: liuyaoRule, evidenceChartIds: [] }
    ];
    expect(StrategyConfigSchema.safeParse(liuyaoConfig).success).toBe(true);

    expect(CustomGuidelineSchema.safeParse({
      id: 'bad',
      scope: 'meihua',
      rule: '梅花解卦时混入六亲和六神综合判断',
      evidenceChartIds: []
    }).success).toBe(false);
  });
});
