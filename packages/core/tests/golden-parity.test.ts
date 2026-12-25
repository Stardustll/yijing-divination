import { describe, expect, it } from 'vitest';
// @ts-expect-error legacy v1.4.3 ESM modules have no TypeScript declarations
import * as legacyCalendar from '../../../src/core/calendar.mjs';
// @ts-expect-error legacy v1.4.3 ESM modules have no TypeScript declarations
import * as legacyCasting from '../../../src/core/casting.mjs';
// @ts-expect-error legacy v1.4.3 ESM modules have no TypeScript declarations
import * as legacyDivine from '../../../src/core/divine.mjs';
// @ts-expect-error legacy v1.4.3 ESM modules have no TypeScript declarations
import * as legacyStrategy from '../../../src/ai/strategy-schema.mjs';
import * as v2Core from '../src/index';
// @ts-expect-error verify compiled dist bundle parity directly
import * as v2Dist from '../dist/index.js';

describe('@yijing/core golden parity vs legacy v1.4.3', () => {
  it('历法：节气边界、真太阳时经度、早晚子时、农历闰月与应期锚点 100% 一致', () => {
    const calendarCases = [
      { datetime: '2024-02-04T16:26:00+08:00', useTrueSolarTime: false },
      { datetime: '2024-02-04T16:28:30+08:00', useTrueSolarTime: false },
      { datetime: '2024-01-01T23:30:00+08:00', useTrueSolarTime: false, dayBoundary: 'zi_23' },
      { datetime: '2024-01-01T23:30:00+08:00', useTrueSolarTime: false, dayBoundary: 'midnight_00' },
      { datetime: '2024-04-15T11:30:00+08:00', longitude: 104.07, useTrueSolarTime: true },
      { datetime: '2024-04-15T12:00:00+08:00', longitude: 87.6, useTrueSolarTime: true },
      { datetime: '2024-11-03T12:00:00+08:00', longitude: 116.4, useTrueSolarTime: true },
      { datetime: '2023-03-22T12:00:00+08:00', useTrueSolarTime: false },
      { datetime: '2025-07-25T12:00:00+08:00', useTrueSolarTime: false },
      { datetime: '2024-08-15T12:00:00+08:00', ganzhiOverride: { monthBranch: '申', dayGanZhi: '戊午' } },
      { datetime: '2024-08-15T12:00:00+08:00', ganzhiOverride: { yearGanZhi: '甲辰', monthGanZhi: '丙寅', dayGanZhi: '甲子', hourGanZhi: '甲子' } }
    ];

    for (const opts of calendarCases) {
      const legacy = legacyCalendar.buildCalendarInfo(opts);
      const srcRes = v2Core.buildCalendarInfo(opts);
      const distRes = v2Dist.buildCalendarInfo(opts);
      expect(srcRes).toEqual(legacy);
      expect(distRes).toEqual(legacy);

      const legacyAnchors = legacyCalendar.buildTimingCalendarAnchors(legacy);
      const srcAnchors = v2Core.buildTimingCalendarAnchors(srcRes);
      expect(srcAnchors).toEqual(legacyAnchors);
      expect(v2Core.matchYingqiToAnchors('午', srcAnchors)).toEqual(
        legacyCalendar.matchYingqiToAnchors('午', legacyAnchors)
      );
    }

    for (const year of [2023, 2024, 2025, 2026]) {
      expect(v2Core.getSolarTermsOfYear(year)).toEqual(legacyCalendar.getSolarTermsOfYear(year));
    }
  });

  it('起卦：固定 seed 大衍/三钱、梅花时间/数字/汉字与手动录爻 100% 一致', () => {
    for (const seed of ['golden-seed-1', 'yijing-v2-parity', 20250204, '汉字种子-测试']) {
      expect(v2Core.castDayan(seed)).toEqual(legacyCasting.castDayan(seed));
      expect(v2Core.castCoins(seed)).toEqual(legacyCasting.castCoins(seed));
      expect(v2Dist.castDayan(seed)).toEqual(legacyCasting.castDayan(seed));
      expect(v2Dist.castCoins(seed)).toEqual(legacyCasting.castCoins(seed));
      for (let pos = 1; pos <= 6; pos++) {
        expect(v2Core.castSingleStep('dayan', pos, seed)).toEqual(legacyCasting.castSingleStep('dayan', pos, seed));
        expect(v2Core.castSingleStep('coins', pos, seed)).toEqual(legacyCasting.castSingleStep('coins', pos, seed));
      }
    }

    const cal1 = v2Core.buildCalendarInfo({ datetime: '2024-02-10T12:00:00+08:00', useTrueSolarTime: false });
    const calLeap = v2Core.buildCalendarInfo({ datetime: '2025-07-25T15:30:00+08:00', useTrueSolarTime: false });
    expect(v2Core.castMeihuaTime(cal1)).toEqual(legacyCasting.castMeihuaTime(cal1));
    expect(v2Core.castMeihuaTime(calLeap)).toEqual(legacyCasting.castMeihuaTime(calLeap));

    for (const nums of [[7], [38], [527], [1, 2], [8, 16, 6], '9, 12, 5']) {
      expect(v2Core.castMeihuaNumbers(nums, cal1)).toEqual(legacyCasting.castMeihuaNumbers(nums, cal1));
    }

    for (const txt of ['易', '梅花', '梅花易数', 'ABC123']) {
      expect(v2Core.castMeihuaText(txt, cal1)).toEqual(legacyCasting.castMeihuaText(txt, cal1));
    }

    expect(v2Core.castManual([8, 6, 7, 7, 7, 7])).toEqual(legacyCasting.castManual([8, 6, 7, 7, 7, 7]));
    expect(v2Core.castManual('9,8,7,6,7,8')).toEqual(legacyCasting.castManual('9,8,7,6,7,8'));
  });

  it('六爻全部 6 个古籍经典卦例与固定 seed 起卦全盘（含 chartId/textChart/aiPrompt/HTML）100% 一致', () => {
    const cases: Array<Record<string, unknown>> = [
      { mode: 'liuyao', method: 'manual', lines: [8, 6, 7, 7, 7, 7], question: '自占病', category: 'health', datetime: '2024-08-15T12:00:00+08:00', ganzhiOverride: { monthBranch: '申', dayGanZhi: '戊午' }, seed: 'case-1' },
      { mode: 'liuyao', method: 'manual', lines: [7, 7, 7, 9, 7, 7], question: '占父近病', category: 'health', datetime: '2024-04-15T12:00:00+08:00', ganzhiOverride: { monthBranch: '辰', dayGanZhi: '戊申' }, seed: 'case-2' },
      { mode: 'liuyao', method: 'manual', lines: [9, 7, 8, 7, 9, 8], question: '占谒贵求财', category: 'wealth', datetime: '2024-09-15T12:00:00+08:00', ganzhiOverride: { monthBranch: '酉', dayGanZhi: '辛亥' }, seed: 'case-3' },
      { mode: 'liuyao', method: 'manual', lines: [6, 8, 9, 8, 6, 7], question: '占会试功名', category: 'exam', datetime: '2024-03-15T12:00:00+08:00', ganzhiOverride: { monthBranch: '卯', dayGanZhi: '甲申' }, seed: 'case-4' },
      { mode: 'liuyao', method: 'manual', lines: [8, 7, 7, 7, 8, 6], question: '自占婚', category: 'marriage_male', datetime: '2024-12-15T12:00:00+08:00', ganzhiOverride: { monthBranch: '子', dayGanZhi: '癸酉' }, seed: 'case-5' },
      { mode: 'liuyao', method: 'manual', lines: [8, 8, 7, 8, 7, 8], question: '占逃仆', category: 'missing', datetime: '2024-04-15T12:00:00+08:00', ganzhiOverride: { monthBranch: '辰', dayGanZhi: '丁巳' }, seed: 'case-6' },
      { mode: 'liuyao', method: 'coins', seed: 'liuyao-coins-2024', datetime: '2024-02-04T16:28:30+08:00', longitude: 104.07, useTrueSolarTime: true, question: '今年跳槽事业发展如何' },
      { mode: 'liuyao', method: 'dayan', seed: 'liuyao-dayan-late-zi', datetime: '2024-01-01T23:30:00+08:00', dayBoundary: 'midnight_00', question: '合作签约能否顺利', category: 'custom', customCategoryName: '专项合作', customPrimaryYongshen: '应爻' }
    ];

    for (const opts of cases) {
      const legacy = legacyDivine.divine(opts);
      const srcRes = v2Core.divine(opts);
      const distRes = v2Dist.divine(opts);
      expect(srcRes).toEqual(legacy);
      expect(distRes).toEqual(legacy);
      expect(v2Core.exportChartHtml(srcRes)).toBe(legacyDivine.exportChartHtml(legacy));
    }
  });

  it('梅花易数（时间/数字/字占、纯乾/纯坤 huFromChanged、外应、策略配置）100% 一致', () => {
    const cases: Array<Record<string, unknown>> = [
      { mode: 'meihua', method: 'time', datetime: '2024-05-10T10:00:00+08:00', seed: 'mh-time-1', question: '梅花时间起卦测试' },
      { mode: 'meihua', method: 'time', datetime: '2025-07-25T15:30:00+08:00', seed: 'mh-leap', question: '闰六月时间起卦' },
      { mode: 'meihua', method: 'numbers', numbers: [8, 16, 6], datetime: '2024-05-10T10:00:00+08:00', seed: 'mh-num-kun', question: '纯坤报数测试' },
      { mode: 'meihua', method: 'numbers', numbers: [3, 9], datetime: '2024-05-10T10:00:00+08:00', seed: 'mh-num-2', question: '双数报数测试' },
      { mode: 'meihua', method: 'text', text: '观梅占例', datetime: '2024-05-10T10:00:00+08:00', seed: 'mh-text-1', externalOmen: '窗外喜鹊鸣叫' },
      { mode: 'meihua', method: 'manual', lines: [7, 7, 9, 7, 7, 7], datetime: '2024-05-10T10:00:00+08:00', seed: 'mh-qian-hu', ganzhiOverride: { monthBranch: '申', dayGanZhi: '甲子' } },
      { mode: 'meihua', method: 'manual', lines: [8, 8, 8, 6, 8, 8], datetime: '2024-05-10T10:00:00+08:00', seed: 'mh-kun-hu', ganzhiOverride: { monthBranch: '寅', dayGanZhi: '甲子' } }
    ];

    for (const opts of cases) {
      const legacy = legacyDivine.divine(opts);
      const srcRes = v2Core.divine(opts);
      const distRes = v2Dist.divine(opts);
      expect(srcRes).toEqual(legacy);
      expect(distRes).toEqual(legacy);
      expect(v2Core.exportChartHtml(srcRes)).toBe(legacyDivine.exportChartHtml(legacy));
    }
  });

  it('周易古筮（大衍固定 seed + 0~6 爻变全部 10 种分支）100% 一致', () => {
    const cases: Array<Record<string, unknown>> = [
      { mode: 'zhouyi', method: 'dayan', seed: 'zy-dayan-1', datetime: '2024-06-21T12:00:00+08:00', question: '大衍古筮测试1' },
      { mode: 'zhouyi', method: 'dayan', seed: 'zy-dayan-2', datetime: '2024-12-21T12:00:00+08:00', question: '大衍古筮测试2' },
      { mode: 'zhouyi', method: 'manual', lines: [7, 7, 7, 7, 7, 7], datetime: '2024-06-21T12:00:00+08:00', seed: 'zy-0' },
      { mode: 'zhouyi', method: 'manual', lines: [9, 7, 7, 7, 7, 7], datetime: '2024-06-21T12:00:00+08:00', seed: 'zy-1' },
      { mode: 'zhouyi', method: 'manual', lines: [9, 7, 7, 7, 9, 7], datetime: '2024-06-21T12:00:00+08:00', seed: 'zy-2' },
      { mode: 'zhouyi', method: 'manual', lines: [7, 7, 7, 9, 9, 9], datetime: '2024-06-21T12:00:00+08:00', seed: 'zy-3a' },
      { mode: 'zhouyi', method: 'manual', lines: [9, 9, 9, 7, 7, 7], datetime: '2024-06-21T12:00:00+08:00', seed: 'zy-3b' },
      { mode: 'zhouyi', method: 'manual', lines: [9, 7, 9, 9, 7, 9], datetime: '2024-06-21T12:00:00+08:00', seed: 'zy-4' },
      { mode: 'zhouyi', method: 'manual', lines: [9, 9, 7, 9, 9, 9], datetime: '2024-06-21T12:00:00+08:00', seed: 'zy-5' },
      { mode: 'zhouyi', method: 'manual', lines: [9, 9, 9, 9, 9, 9], datetime: '2024-06-21T12:00:00+08:00', seed: 'zy-6-qian' },
      { mode: 'zhouyi', method: 'manual', lines: [6, 6, 6, 6, 6, 6], datetime: '2024-06-21T12:00:00+08:00', seed: 'zy-6-kun' },
      { mode: 'zhouyi', method: 'manual', lines: [6, 9, 6, 6, 9, 6], datetime: '2024-06-21T12:00:00+08:00', seed: 'zy-6-kan' }
    ];

    for (const opts of cases) {
      const legacy = legacyDivine.divine(opts);
      const srcRes = v2Core.divine(opts);
      const distRes = v2Dist.divine(opts);
      expect(srcRes).toEqual(legacy);
      expect(distRes).toEqual(legacy);
      expect(v2Core.exportChartHtml(srcRes)).toBe(legacyDivine.exportChartHtml(legacy));
    }
  });

  it('策略补丁校验/Diff、问事分类/清晰度、元数据与全 64 卦详情 100% 一致', () => {
    const customPatch = {
      castingStrategy: { defaultMode: 'meihua', defaultUseTrueSolarTime: true, categoryPreferredMode: { exam: 'liuyao' } },
      liuyaoWeights: {
        monthWeight: 1.4,
        xunkongPenalty: 1.5,
        yuepoPenalty: 99,
        includeShenshaInPrompt: true,
        strictClassicPriority: 'bushi',
        yingqiBias: 'conservative'
      },
      meihuaWeights: { outcomeWeight: 2.0, processWeight: 1.5, seasonalQiWeight: 1.6 },
      zhouyiStrategy: { emphasizeXiangzhuan: false, includeMutualAndOpposite: false },
      aiReadingStyle: {
        directness: 'cautious',
        classicalCitationDepth: 'deep',
        structureEmphasis: ['空破警示', '应期锚点'],
        customGuidelines: [
          { id: 'g1', scope: 'liuyao', rule: '久病占断优先核验用神月破与日墓', evidenceChartIds: ['YJ-20240101-AAAAAA'] },
          { id: 'g-bad', scope: 'meihua', rule: '梅花混入六亲六神' }
        ]
      }
    };

    const legacyPatchRes = legacyStrategy.validateAndClampStrategyPatch(legacyStrategy.DEFAULT_STRATEGY_CONFIG, customPatch);
    const v2PatchRes = v2Core.validateAndClampStrategyPatch(v2Core.DEFAULT_STRATEGY_CONFIG, customPatch);
    expect(v2PatchRes).toEqual(legacyPatchRes);
    expect(v2Core.computeStrategyDiff(v2Core.DEFAULT_STRATEGY_CONFIG, v2PatchRes.config)).toEqual(
      legacyStrategy.computeStrategyDiff(legacyStrategy.DEFAULT_STRATEGY_CONFIG, legacyPatchRes.config)
    );

    const strategyOpts = {
      mode: 'liuyao' as const,
      method: 'manual' as const,
      lines: [9, 7, 8, 7, 9, 8],
      datetime: '2024-09-15T12:00:00+08:00',
      seed: 'strategy-parity',
      question: '投资理财收益如何',
      strategy: { id: 2, version: 3, name: '保守审慎策略 v3', config: v2PatchRes.config }
    };
    expect(v2Core.divine(strategyOpts)).toEqual(legacyDivine.divine(strategyOpts));

    const questions = [
      '',
      '算一卦',
      '今年考研能不能上岸',
      '男占感情复合顺便问买房',
      '最近生病住院什么时候能康复'
    ];
    for (const q of questions) {
      expect(v2Core.classifyQuestion(q)).toEqual(legacyDivine.classifyQuestion(q));
      expect(v2Core.inspectQuestionClarity(q)).toEqual(legacyDivine.inspectQuestionClarity(q));
      expect(v2Core.inferCategoryFromQuestion(q)).toBe(legacyDivine.inferCategoryFromQuestion(q));
    }
    // 否定语境（v1 exclude 正则带 /g 连续二次调用会污染 lastIndex，单次语义完全一致且 v2 修复幂等性）
    expect(v2Core.classifyQuestion('签合同不问财运')).toEqual(legacyDivine.classifyQuestion('签合同不问财运'));
    expect(v2Core.inspectQuestionClarity('办证不问健康')).toEqual(legacyDivine.inspectQuestionClarity('办证不问健康'));
    expect(v2Core.classifyQuestion('签合同不问财运')).toEqual(v2Core.classifyQuestion('签合同不问财运'));

    expect(v2Core.getMeta()).toEqual(legacyDivine.getMeta());
    for (let num = 1; num <= 64; num++) {
      expect(v2Core.getHexagramDetail(num)).toEqual(legacyDivine.getHexagramDetail(num));
    }
  });
});
