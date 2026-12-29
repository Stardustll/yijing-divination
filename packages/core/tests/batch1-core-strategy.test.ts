import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  CreateReadingRequestSchema,
  GanzhiOverrideSchema
} from '../../contracts/src/readings.js';
import {
  CustomGuidelineSchema,
  MEIHUA_FORBIDDEN_TERMS as CONTRACT_FORBIDDEN_TERMS,
  MEIHUA_FORBIDDEN_TERM_PATTERN,
  StrategyConfigSchema
} from '../../contracts/src/strategies.js';
import { buildCalendarInfo } from '../src/calendar';
import { castMeihuaText, getCharStrokeCount } from '../src/casting';
import { divine } from '../src/divine';
import { analyzeMeihua } from '../src/meihua';
import {
  DEFAULT_STRATEGY_CONFIG,
  MEIHUA_FORBIDDEN_TERM_RE,
  MEIHUA_FORBIDDEN_TERMS,
  validateAndClampStrategyPatch
} from '../src/strategy';
import type { StrategyConfig } from '../src/types';

const HERE = dirname(fileURLToPath(import.meta.url));
const CORE_ROOT = join(HERE, '..');
const FORBIDDEN_TERMS = [...MEIHUA_FORBIDDEN_TERMS];

/**
 * 构造含存量跨派污染准则/结构重点的旧策略配置（模拟旧版本写入数据库的历史数据）。
 *
 * @returns 存量污染策略配置
 */
function buildLegacyPollutedStrategy(): StrategyConfig {
  const config = structuredClone(DEFAULT_STRATEGY_CONFIG);
  config.aiReadingStyle.customGuidelines = [
    { id: 'legacy-all', scope: 'all', rule: '重点参考世应关系与用神旺衰、忌神生克', evidenceChartIds: [] },
    { id: 'legacy-meihua', scope: 'meihua', rule: '下断结合六亲与旬空月破', evidenceChartIds: [] },
    { id: 'legacy-liuyao', scope: 'liuyao', rule: '久病占断优先核验用神月破与日墓', evidenceChartIds: [] },
    { id: 'safe-all', scope: 'all', rule: '结合四季卦气与体用旺衰', evidenceChartIds: [] }
  ];
  config.aiReadingStyle.structureEmphasis = ['旬空真假与月破折损核验', '体用旺衰', '六神辅参'];
  return config;
}

/**
 * 断言文本不含任一梅花/古筮 10 禁词。
 *
 * @param text 待检查文本
 * @param label 断言上下文
 */
function expectNoForbiddenTerms(text: string, label: string): void {
  for (const term of FORBIDDEN_TERMS) {
    expect(text.includes(term), `${label} 含禁用词「${term}」`).toBe(false);
  }
}

describe('@yijing/core Batch 1 core-strategy regressions', () => {
  it('P1-30：静态规范简体字笔画表覆盖常用字与报告样本字', () => {
    const expected: Record<string, number> = {
      花: 7, 陈: 7, 苏: 7, 邹: 7, 陆: 7, 邱: 7, 邵: 7, 范: 8,
      郑: 8, 草: 9, 离: 10, 菊: 11, 黄: 11, 董: 12, 蒋: 12,
      萧: 11, 蔡: 14, 薛: 16, 魏: 17, 与: 3, 之: 3, 长: 4,
      辽: 5, 边: 5, 礼: 5, 邓: 4, 梅: 11, 易: 8, 数: 13,
      观: 6, 占: 5, 例: 8, 一: 1, 人: 2, 大: 3, 天: 4, 正: 5,
      年: 6, 我: 7, 你: 7, 的: 8, 春: 9, 夏: 10, 秋: 9, 冬: 5,
      张: 7, 阝: 2, 辶: 3, 艹: 3
    };
    for (const [ch, strokes] of Object.entries(expected)) {
      expect(getCharStrokeCount(ch), `「${ch}」笔画`).toBe(strokes);
    }

    // 非汉字字符保留稳定数理回退口径
    expect(getCharStrokeCount('A')).toBe(1);
    expect(getCharStrokeCount('Z')).toBe(26);
    expect(getCharStrokeCount('a')).toBe(1);
    expect(getCharStrokeCount('z')).toBe(26);
    expect(getCharStrokeCount('1')).toBe(1);
    expect(getCharStrokeCount('9')).toBe(9);
    expect(getCharStrokeCount('0')).toBe(10);
  });

  it('P1-30：「梅花」字占为火山旅上爻动，且不依赖运行时 Intl.Collator', () => {
    const textCast = castMeihuaText('梅花');
    expect(textCast.charDetails).toEqual([
      { char: '梅', strokes: 11 },
      { char: '花', strokes: 7 }
    ]);
    expect(textCast.upperNumber).toBe(3);
    expect(textCast.lowerNumber).toBe(7);
    expect(textCast.movingLine).toBe(6);

    const chart = divine({
      mode: 'meihua',
      method: 'text',
      text: '梅花',
      datetime: '2024-05-10T10:00:00+08:00'
    });
    expect(chart.hexagrams.ben.fullName).toBe('火山旅');
    expect(chart.meihua!.movingLine).toBe(6);
    expect(chart.casting.movingLine).toBe(6);

    const castingSource = readFileSync(join(CORE_ROOT, 'src/casting.ts'), 'utf8');
    expect(castingSource.includes('Intl.Collator')).toBe(false);
    expect(castingSource.includes('zh-Hans-CN-u-co-stroke')).toBe(false);
    expect(castingSource.includes('STROKE_BOUNDS')).toBe(false);

    const originalIntl = globalThis.Intl;
    try {
      vi.stubGlobal('Intl', {
        ...originalIntl,
        Collator: class {
          constructor() {
            throw new Error('Intl.Collator 不可用');
          }
        }
      });
      expect(getCharStrokeCount('花')).toBe(7);
      const isolated = castMeihuaText('梅花');
      expect(isolated.upperNumber).toBe(3);
      expect(isolated.lowerNumber).toBe(7);
      expect(isolated.movingLine).toBe(6);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('P1-30：表外汉字显式抛清晰错误，非汉字混合输入仍可起卦', () => {
    expect(() => getCharStrokeCount('龘')).toThrow(/不在静态规范简体笔画表/);
    expect(() => getCharStrokeCount('㐀')).toThrow(/不在静态规范简体笔画表/);
    expect(() => getCharStrokeCount('𠀀')).toThrow(/不在静态规范简体笔画表/);
    expect(() => castMeihuaText('龘')).toThrow(/不在静态规范简体笔画表/);

    const mixed = castMeihuaText('ABC123');
    expect(mixed.charDetails.map((item) => item.strokes)).toEqual([1, 2, 3, 1, 2, 3]);
    expect(mixed.lines).toHaveLength(6);
  });

  it('P1-35 / CD-08：core 干支覆盖统一校验六十甲子与月建一致', () => {
    const valid = buildCalendarInfo({
      datetime: '2024-01-01T12:00:00+08:00',
      ganzhiOverride: {
        yearGanZhi: '甲辰',
        monthBranch: '寅',
        monthGanZhi: '丙寅',
        dayGanZhi: '甲子',
        hourGanZhi: '甲子'
      }
    });
    expect(valid.isOverride).toBe(true);
    expect(valid.pillars.year.ganzhi).toBe('甲辰');
    expect(valid.pillars.month.ganzhi).toBe('丙寅');
    expect(valid.pillars.month.stem).toBe('丙');
    expect(valid.pillars.month.branch).toBe('寅');
    expect(valid.pillars.day.ganzhi).toBe('甲子');
    expect(valid.xunkong).toEqual(['戌', '亥']);
    expect(valid.pillars.hour.ganzhi).toBe('甲子');

    const monthBranchOnly = buildCalendarInfo({ ganzhiOverride: { monthBranch: '申' } });
    expect(monthBranchOnly.isOverride).toBe(true);
    expect(monthBranchOnly.pillars.month.ganzhi).toBe('申月');
    expect(monthBranchOnly.pillars.month.branch).toBe('申');
    expect(monthBranchOnly.pillars.month.monthOrder).toBe(7);

    const fields = ['yearGanZhi', 'monthGanZhi', 'dayGanZhi', 'hourGanZhi'] as const;
    for (const field of fields) {
      for (const bad of ['甲丑', '乙午', '丙', '甲辰年']) {
        expect(
          () => buildCalendarInfo({ ganzhiOverride: { [field]: bad } }),
          `${field}=${bad}`
        ).toThrow(/无效的.*干支/);
      }
    }

    expect(() => buildCalendarInfo({
      ganzhiOverride: { monthBranch: '申', monthGanZhi: '丙寅' }
    })).toThrow(/月建 申 与月干支 丙寅 的地支不一致/);
    expect(() => buildCalendarInfo({ ganzhiOverride: {} })).toThrow(/至少需提供/);
    expect(() => buildCalendarInfo({ ganzhiOverride: { monthBranch: 'X' } })).toThrow(/无效的月建地支/);
  });

  it('P1-28：core 写入端 scope/结构重点护栏与 liuyao 合法放行', () => {
    for (const term of FORBIDDEN_TERMS) {
      const res = validateAndClampStrategyPatch(DEFAULT_STRATEGY_CONFIG, {
        aiReadingStyle: {
          customGuidelines: [
            { id: `bad-${term}`, scope: 'meihua', rule: `下断前须核对主${term}旺衰`, evidenceChartIds: [] }
          ],
          structureEmphasis: [`重点${term}核验`, '应期锚点']
        }
      });
      expect(res.config.aiReadingStyle.customGuidelines, term).toHaveLength(0);
      expect(res.config.aiReadingStyle.structureEmphasis, term).toEqual(['应期锚点']);
      expect(res.warnings.length, term).toBeGreaterThanOrEqual(2);
      expect(res.clampedFields.some((f) => f.path === 'aiReadingStyle.customGuidelines[0]')).toBe(true);
      expect(res.clampedFields.some((f) => f.path === 'aiReadingStyle.structureEmphasis[0]')).toBe(true);
    }

    const scopeAll = validateAndClampStrategyPatch(DEFAULT_STRATEGY_CONFIG, {
      aiReadingStyle: {
        customGuidelines: [
          { id: 'all-1', scope: 'all', rule: '下断前须核对主用神旺衰与忌神生克', evidenceChartIds: [] }
        ]
      }
    });
    expect(scopeAll.config.aiReadingStyle.customGuidelines).toHaveLength(1);
    expect(scopeAll.warnings).toEqual([]);

    const scopeLiuyao = validateAndClampStrategyPatch(DEFAULT_STRATEGY_CONFIG, {
      aiReadingStyle: {
        customGuidelines: [
          { id: 'ly-1', scope: 'liuyao', rule: '久病占断优先核验用神月破与日墓', evidenceChartIds: [] }
        ]
      }
    });
    expect(scopeLiuyao.config.aiReadingStyle.customGuidelines[0]?.rule).toBe('久病占断优先核验用神月破与日墓');
    expect(scopeLiuyao.warnings).toEqual([]);
  });

  it('P1-28：梅花/古筮消费端过滤 scope:all 与存量污染准则及结构重点', () => {
    const polluted = buildLegacyPollutedStrategy();
    const cal = buildCalendarInfo({ datetime: '2024-05-10T10:00:00+08:00', useTrueSolarTime: false });
    const directMeihua = analyzeMeihua([7, 7, 9, 7, 7, 7], cal, { strategyConfig: polluted });
    expect(directMeihua.diagnosis.appliedGuidelines.map((g) => g.id)).toEqual(['safe-all']);
    expectNoForbiddenTerms(JSON.stringify(directMeihua), 'analyzeMeihua(存量污染)');

    const meihua = divine({
      mode: 'meihua',
      method: 'manual',
      lines: [7, 7, 9, 7, 7, 7],
      datetime: '2024-05-10T10:00:00+08:00',
      strategy: polluted
    });
    expect(meihua.meihua!.diagnosis.appliedGuidelines.map((g) => g.id)).toEqual(['safe-all']);
    // 存量污染结构重点仅「体用旺衰」计入生效规则（CD-13 后 aiPrompt 不再生成，改验 appliedRulesCount）。
    expect(meihua.strategy.appliedRulesCount).toBe(2);
    expectNoForbiddenTerms(meihua.textChart, 'meihua.textChart');
    expectNoForbiddenTerms(JSON.stringify({ ...meihua, question: '' }), 'meihua.chart');
    expectNoForbiddenTerms(JSON.stringify(meihua.meihua), 'meihua.meihua');

    const zhouyi = divine({
      mode: 'zhouyi',
      method: 'manual',
      lines: [7, 7, 7, 7, 7, 7],
      datetime: '2024-05-10T10:00:00+08:00',
      strategy: polluted
    });
    expect(zhouyi.zhouyi!.diagnosis.appliedGuidelines.map((g) => g.id)).toEqual(['safe-all']);
    expect(zhouyi.strategy.appliedRulesCount).toBe(2);
    expectNoForbiddenTerms(zhouyi.textChart, 'zhouyi.textChart');
    expectNoForbiddenTerms(JSON.stringify({ ...zhouyi, question: '' }), 'zhouyi.chart');
    expectNoForbiddenTerms(JSON.stringify(zhouyi.zhouyi), 'zhouyi.zhouyi');

    const liuyao = divine({
      mode: 'liuyao',
      method: 'manual',
      lines: [7, 7, 9, 7, 7, 7],
      datetime: '2024-05-10T10:00:00+08:00',
      strategy: {
        ...structuredClone(DEFAULT_STRATEGY_CONFIG),
        aiReadingStyle: {
          directness: 'balanced',
          classicalCitationDepth: 'standard',
          structureEmphasis: ['应期锚点'],
          customGuidelines: [
            { id: 'ly-1', scope: 'liuyao', rule: '久病占断优先核验用神月破与日墓', evidenceChartIds: [] }
          ]
        }
      }
    });
    expect(liuyao.liuyao!.diagnosis.appliedGuidelines.map((g) => g.id)).toEqual(['ly-1']);
    // 六爻口径下准则与结构重点均计入生效规则（不过滤）。
    expect(liuyao.strategy.appliedRulesCount).toBe(2);
    expect(liuyao.liuyao!.diagnosis.appliedGuidelines[0].rule).toContain('久病占断优先核验用神月破与日墓');
  });

  it('梅花季节旺衰：体旺兼变用克体时按变用旺衰二分判语', () => {
    const weakeningCal = buildCalendarInfo({ datetime: '2024-05-10T10:00:00+08:00', useTrueSolarTime: false, ganzhiOverride: { monthBranch: '酉', dayGanZhi: '甲子' } });
    const weakening = analyzeMeihua([7, 9, 7, 7, 7, 7], weakeningCal);
    expect(weakening.seasonalQi.tiIsProsperous).toBe(true);
    expect(weakening.seasonalQi.bianYongIsProsperous).toBe(false);
    expect(weakening.stages.outcome.relation).toBe('用克体');
    expect(weakening.seasonalQi.note).toContain('体旺用衰，虽克无妨');
    expect(weakening.seasonalQi.note).not.toContain('体用俱旺');
    expectNoForbiddenTerms(weakening.seasonalQi.note, '体旺用衰判语');

    // 真实五行旺相中克体之变用不与体同旺；此处合成旺相映射直接锁定二分分支的语义不回归。
    const bothProsperousCal = structuredClone(weakeningCal);
    bothProsperousCal.seasonalStrength = { 旺: '金', 相: '火', 休: '水', 囚: '木', 死: '土', season: '秋' };
    const bothProsperous = analyzeMeihua([7, 9, 7, 7, 7, 7], bothProsperousCal);
    expect(bothProsperous.seasonalQi.tiIsProsperous).toBe(true);
    expect(bothProsperous.seasonalQi.bianYongIsProsperous).toBe(true);
    expect(bothProsperous.stages.outcome.relation).toBe('用克体');
    expect(bothProsperous.seasonalQi.note).toContain('体用俱旺、势均力敌');
    expect(bothProsperous.seasonalQi.note).not.toContain('失令偏弱');
    expectNoForbiddenTerms(bothProsperous.seasonalQi.note, '体用俱旺判语');
    expectNoForbiddenTerms(bothProsperous.diagnosis.summary, '体用俱旺综述');
  });

  it('P1-28：golden 梅花/古筮案例 10 禁词 0 命中', () => {
    const snapshot = JSON.parse(
      readFileSync(join(HERE, 'fixtures/v1.4.3-golden-snapshot.json'), 'utf8')
    ) as {
      meihuaCases: Array<{ chart: unknown; textChart?: string }>;
      zhouyiCases: Array<{ chart: unknown; textChart?: string }>;
    };
    for (const item of snapshot.meihuaCases) {
      const chart = item.chart as { textChart: string; meihua: unknown };
      expectNoForbiddenTerms(chart.textChart, 'golden meihua.textChart');
      expectNoForbiddenTerms(JSON.stringify(item.chart), 'golden meihua.chart');
      expectNoForbiddenTerms(JSON.stringify(chart.meihua), 'golden meihua.meihua');
    }
    for (const item of snapshot.zhouyiCases) {
      const chart = item.chart as { textChart: string; zhouyi: unknown };
      expectNoForbiddenTerms(chart.textChart, 'golden zhouyi.textChart');
      expectNoForbiddenTerms(JSON.stringify(item.chart), 'golden zhouyi.chart');
      expectNoForbiddenTerms(JSON.stringify(chart.zhouyi), 'golden zhouyi.zhouyi');
    }
  });

  it('P1-28 / P1-35：core 与 contracts 禁用词集合和判定行为一致', () => {
    expect(CONTRACT_FORBIDDEN_TERMS).toEqual(MEIHUA_FORBIDDEN_TERMS);
    for (const term of FORBIDDEN_TERMS) {
      expect(MEIHUA_FORBIDDEN_TERM_RE.test(`核对${term}关系`), term).toBe(true);
      expect(MEIHUA_FORBIDDEN_TERM_PATTERN.test(`核对${term}关系`), term).toBe(true);
    }

    for (const term of FORBIDDEN_TERMS) {
      const meihuaRule = `下断前须核对主${term}旺衰`;
      const corePatch = validateAndClampStrategyPatch(DEFAULT_STRATEGY_CONFIG, {
        aiReadingStyle: {
          customGuidelines: [{ id: 'x', scope: 'meihua', rule: meihuaRule, evidenceChartIds: [] }],
          structureEmphasis: [`重点${term}核验`]
        }
      });
      expect(corePatch.config.aiReadingStyle.customGuidelines).toHaveLength(0);
      expect(corePatch.config.aiReadingStyle.structureEmphasis).toHaveLength(0);
      expect(corePatch.warnings.length).toBeGreaterThanOrEqual(2);

      expect(CustomGuidelineSchema.safeParse({
        id: 'x', scope: 'meihua', rule: meihuaRule, evidenceChartIds: []
      }).success).toBe(false);

      const contractConfig = structuredClone(DEFAULT_STRATEGY_CONFIG);
      contractConfig.aiReadingStyle.customGuidelines = [
        { id: 'x', scope: 'meihua', rule: meihuaRule, evidenceChartIds: [] }
      ];
      expect(StrategyConfigSchema.safeParse(contractConfig).success).toBe(false);

      const contractEmphasis = structuredClone(DEFAULT_STRATEGY_CONFIG);
      contractEmphasis.aiReadingStyle.structureEmphasis = [`重点${term}核验`];
      expect(StrategyConfigSchema.safeParse(contractEmphasis).success).toBe(false);
    }

    const scopeAllRule = '下断前须核对主用神旺衰与忌神生克';
    const coreAll = validateAndClampStrategyPatch(DEFAULT_STRATEGY_CONFIG, {
      aiReadingStyle: {
        customGuidelines: [{ id: 'all', scope: 'all', rule: scopeAllRule, evidenceChartIds: [] }]
      }
    });
    expect(coreAll.config.aiReadingStyle.customGuidelines).toHaveLength(1);
    expect(coreAll.warnings).toEqual([]);
    expect(CustomGuidelineSchema.safeParse({
      id: 'all', scope: 'all', rule: scopeAllRule, evidenceChartIds: []
    }).success).toBe(true);

    const liuyaoRule = '久病占断优先核验用神月破与日墓';
    const coreLiuyao = validateAndClampStrategyPatch(DEFAULT_STRATEGY_CONFIG, {
      aiReadingStyle: {
        customGuidelines: [{ id: 'ly', scope: 'liuyao', rule: liuyaoRule, evidenceChartIds: [] }]
      }
    });
    expect(coreLiuyao.config.aiReadingStyle.customGuidelines).toHaveLength(1);
    expect(coreLiuyao.warnings).toEqual([]);
    expect(CustomGuidelineSchema.safeParse({
      id: 'ly', scope: 'liuyao', rule: liuyaoRule, evidenceChartIds: []
    }).success).toBe(true);
  });

  it('P1-35 / XP-11：contracts 与 core 拒收一致的伪干支、冲突月建并放行合法覆写', () => {
    const cases: Array<{ label: string; override: Record<string, string>; valid: boolean }> = [
      { label: '合法四柱', override: { yearGanZhi: '甲辰', monthBranch: '寅', monthGanZhi: '丙寅', dayGanZhi: '戊午', hourGanZhi: '甲子' }, valid: true },
      { label: '仅月建', override: { monthBranch: '申' }, valid: true },
      { label: '月建与月干支一致', override: { monthBranch: '寅', monthGanZhi: '丙寅' }, valid: true },
      { label: '年干支伪干支甲丑', override: { yearGanZhi: '甲丑' }, valid: false },
      { label: '年干乙午', override: { yearGanZhi: '乙午' }, valid: false },
      { label: '月干支伪干支甲丑', override: { monthGanZhi: '甲丑' }, valid: false },
      { label: '日干支伪干支甲丑', override: { dayGanZhi: '甲丑' }, valid: false },
      { label: '时干支伪干支乙午', override: { hourGanZhi: '乙午' }, valid: false },
      { label: '长度 1 丙', override: { yearGanZhi: '丙' }, valid: false },
      { label: '长度 3 甲辰年', override: { yearGanZhi: '甲辰年' }, valid: false },
      { label: '月建冲突', override: { monthBranch: '申', monthGanZhi: '丙寅' }, valid: false },
      { label: '空覆盖', override: {}, valid: false }
    ];
    for (const item of cases) {
      const contractOk = GanzhiOverrideSchema.safeParse(item.override).success;
      expect(contractOk, `contracts ${item.label}`).toBe(item.valid);
      const coreCall = () => buildCalendarInfo({ ganzhiOverride: item.override });
      if (item.valid) {
        expect(coreCall, `core ${item.label}`).not.toThrow();
      } else {
        expect(coreCall, `core ${item.label}`).toThrow();
      }
    }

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
});
