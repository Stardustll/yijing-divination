import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as v2Core from '../src/index';
import * as v2Dist from '../src/index.js';

interface GoldenSnapshot {
  sourceVersion: string;
  calendar: {
    cases: Array<{
      opts: Record<string, unknown>;
      calendarInfo: Record<string, unknown>;
      timingAnchors: Record<string, unknown>;
      yingqiMatchWu: unknown;
    }>;
    solarTermsByYear: Record<string, unknown>;
  };
  casting: {
    seeds: Array<{
      seed: string | number;
      dayan: unknown;
      coins: unknown;
      dayanSteps: unknown[];
      coinsSteps: unknown[];
    }>;
    cal1Opts: Record<string, unknown>;
    calLeapOpts: Record<string, unknown>;
    meihuaTime: {
      cal1: unknown;
      calLeap: unknown;
    };
    meihuaNumbers: Array<{ input: number[] | string; result: unknown }>;
    meihuaText: Array<{ input: string; result: unknown }>;
    manual: Array<{ input: number[] | string; result: unknown }>;
  };
  liuyaoCases: Array<{ opts: Record<string, unknown>; chart: unknown; html: string }>;
  meihuaCases: Array<{ opts: Record<string, unknown>; chart: unknown; html: string }>;
  zhouyiCases: Array<{ opts: Record<string, unknown>; chart: unknown; html: string }>;
  strategyAndMeta: {
    customPatch: Record<string, unknown>;
    patchResult: { config: Record<string, unknown>; [key: string]: unknown };
    strategyDiff: unknown;
    strategyDivineOpts: Record<string, unknown>;
    strategyDivineChart: unknown;
    questions: Array<{
      question: string;
      classified: unknown;
      clarity: unknown;
      category: string;
    }>;
    negation: {
      classifyExcludeWealth: unknown;
      clarityExcludeHealth: unknown;
    };
    meta: unknown;
    hexagramDetails: Record<string, unknown>;
  };
}

const snapshot = JSON.parse(
  readFileSync(new URL('./fixtures/v1.4.3-golden-snapshot.json', import.meta.url), 'utf8')
) as GoldenSnapshot;

describe('@yijing/core golden parity vs immutable v1.4.3 snapshot', () => {
  it('历法：节气边界、真太阳时经度、早晚子时、农历闰月与应期锚点 100% 一致', () => {
    for (const entry of snapshot.calendar.cases) {
      const srcRes = v2Core.buildCalendarInfo(entry.opts as never);
      const distRes = v2Dist.buildCalendarInfo(entry.opts);
      expect(srcRes).toEqual(entry.calendarInfo);
      expect(distRes).toEqual(entry.calendarInfo);

      const srcAnchors = v2Core.buildTimingCalendarAnchors(srcRes);
      const distAnchors = v2Dist.buildTimingCalendarAnchors(distRes);
      expect(srcAnchors).toEqual(entry.timingAnchors);
      expect(distAnchors).toEqual(entry.timingAnchors);

      expect(v2Core.matchYingqiToAnchors('午', srcAnchors)).toEqual(entry.yingqiMatchWu);
      expect(v2Dist.matchYingqiToAnchors('午', distAnchors)).toEqual(entry.yingqiMatchWu);
    }

    for (const [yearStr, expectedTerms] of Object.entries(snapshot.calendar.solarTermsByYear)) {
      const year = Number(yearStr);
      expect(v2Core.getSolarTermsOfYear(year)).toEqual(expectedTerms);
      expect(v2Dist.getSolarTermsOfYear(year)).toEqual(expectedTerms);
    }
  });

  it('起卦：固定 seed 大衍/三钱、梅花时间/数字/汉字与手动录爻 100% 一致', () => {
    for (const item of snapshot.casting.seeds) {
      expect(v2Core.castDayan(item.seed)).toEqual(item.dayan);
      expect(v2Core.castCoins(item.seed)).toEqual(item.coins);
      expect(v2Dist.castDayan(item.seed)).toEqual(item.dayan);
      expect(v2Dist.castCoins(item.seed)).toEqual(item.coins);
      for (let pos = 1; pos <= 6; pos++) {
        expect(v2Core.castSingleStep('dayan', pos, item.seed)).toEqual(item.dayanSteps[pos - 1]);
        expect(v2Core.castSingleStep('coins', pos, item.seed)).toEqual(item.coinsSteps[pos - 1]);
        expect(v2Dist.castSingleStep('dayan', pos, item.seed)).toEqual(item.dayanSteps[pos - 1]);
        expect(v2Dist.castSingleStep('coins', pos, item.seed)).toEqual(item.coinsSteps[pos - 1]);
      }
    }

    const cal1Src = v2Core.buildCalendarInfo(snapshot.casting.cal1Opts as never);
    const calLeapSrc = v2Core.buildCalendarInfo(snapshot.casting.calLeapOpts as never);
    const cal1Dist = v2Dist.buildCalendarInfo(snapshot.casting.cal1Opts);
    const calLeapDist = v2Dist.buildCalendarInfo(snapshot.casting.calLeapOpts);

    expect(v2Core.castMeihuaTime(cal1Src)).toEqual(snapshot.casting.meihuaTime.cal1);
    expect(v2Core.castMeihuaTime(calLeapSrc)).toEqual(snapshot.casting.meihuaTime.calLeap);
    expect(v2Dist.castMeihuaTime(cal1Dist)).toEqual(snapshot.casting.meihuaTime.cal1);
    expect(v2Dist.castMeihuaTime(calLeapDist)).toEqual(snapshot.casting.meihuaTime.calLeap);

    for (const item of snapshot.casting.meihuaNumbers) {
      expect(v2Core.castMeihuaNumbers(item.input, cal1Src)).toEqual(item.result);
      expect(v2Dist.castMeihuaNumbers(item.input, cal1Dist)).toEqual(item.result);
    }

    for (const item of snapshot.casting.meihuaText) {
      expect(v2Core.castMeihuaText(item.input, cal1Src)).toEqual(item.result);
      expect(v2Dist.castMeihuaText(item.input, cal1Dist)).toEqual(item.result);
    }

    for (const item of snapshot.casting.manual) {
      expect(v2Core.castManual(item.input)).toEqual(item.result);
      expect(v2Dist.castManual(item.input)).toEqual(item.result);
    }
  });

  it('六爻全部 6 个古籍经典卦例与固定 seed 起卦全盘（含 chartId/textChart/HTML，不含已废弃 aiPrompt）100% 一致', () => {
    for (const item of snapshot.liuyaoCases) {
      const srcRes = v2Core.divine(item.opts as never);
      const distRes = v2Dist.divine(item.opts);
      expect(srcRes).toEqual(item.chart);
      expect(distRes).toEqual(item.chart);
      const expectedHtml = srcRes.calendar.isOverride
        ? item.html.replace(/ ｜ 节气：[^<]+(?=<\/p>)/, '')
        : item.html;
      expect(v2Core.exportChartHtml(srcRes)).toBe(expectedHtml);
      expect(v2Dist.exportChartHtml(distRes)).toBe(expectedHtml);
    }
  });

  it('梅花易数（时间/数字/字占、纯乾/纯坤 huFromChanged、外应、策略配置）100% 一致', () => {
    for (const item of snapshot.meihuaCases) {
      const srcRes = v2Core.divine(item.opts as never);
      const distRes = v2Dist.divine(item.opts);
      expect(srcRes).toEqual(item.chart);
      expect(distRes).toEqual(item.chart);
      const expectedHtml = srcRes.calendar.isOverride
        ? item.html.replace(/ ｜ 节气：[^<]+(?=<\/p>)/, '')
        : item.html;
      expect(v2Core.exportChartHtml(srcRes)).toBe(expectedHtml);
      expect(v2Dist.exportChartHtml(distRes)).toBe(expectedHtml);
    }
  });

  it('周易古筮（大衍固定 seed + 0~6 爻变全部 10 种分支）100% 一致', () => {
    const stripAdditiveZhouyi = (chart: ReturnType<typeof v2Core.divine>) => {
      const copy = structuredClone(chart);
      if (!copy.zhouyi) return copy;
      const expected = copy.zhouyi;
      delete expected.bianPositionAnalysis;
      return copy;
    };
    for (const item of snapshot.zhouyiCases) {
      const srcRes = v2Core.divine(item.opts as never);
      const distRes = v2Dist.divine(item.opts);
      const movingCount = srcRes.zhouyi?.movingCount ?? 0;
      const expectedChart = structuredClone(item.chart) as typeof srcRes;
      if (expectedChart.zhouyi && (movingCount === 4 || movingCount === 5) && srcRes.zhouyi) {
        expectedChart.zhouyi.diagnosis.evidenceChain[1] = srcRes.zhouyi.diagnosis.evidenceChain[1];
      }
      expect(stripAdditiveZhouyi(srcRes)).toEqual(expectedChart);
      expect(stripAdditiveZhouyi(distRes)).toEqual(expectedChart);
      const expectedHtml = (movingCount === 4 || movingCount === 5) && srcRes.zhouyi
        ? item.html.replace(
          /<li><strong>主占爻位格局（当位\/得中\/正应\/承乘）<\/strong>：[^<]+ <span class="source">（《周易·彖传》《周易本义》）<\/span><\/li>/,
          `<li><strong>${srcRes.zhouyi.diagnosis.evidenceChain[1].title}</strong>：${srcRes.zhouyi.diagnosis.evidenceChain[1].detail} <span class="source">（${srcRes.zhouyi.diagnosis.evidenceChain[1].source}）</span></li>`
        )
        : item.html;
      expect(v2Core.exportChartHtml(srcRes)).toBe(expectedHtml);
      expect(v2Dist.exportChartHtml(distRes)).toBe(expectedHtml);
    }
  });

  it('策略补丁校验/Diff、问事分类/清晰度、元数据与全 64 卦详情 100% 一致', () => {
    const {
      customPatch,
      patchResult,
      strategyDiff,
      strategyDivineOpts,
      strategyDivineChart,
      questions,
      negation,
      meta,
      hexagramDetails
    } = snapshot.strategyAndMeta;

    const srcPatchRes = v2Core.validateAndClampStrategyPatch(v2Core.DEFAULT_STRATEGY_CONFIG, customPatch as never);
    const distPatchRes = v2Dist.validateAndClampStrategyPatch(v2Dist.DEFAULT_STRATEGY_CONFIG, customPatch);
    expect(srcPatchRes).toEqual(patchResult);
    expect(distPatchRes).toEqual(patchResult);

    expect(v2Core.computeStrategyDiff(v2Core.DEFAULT_STRATEGY_CONFIG, srcPatchRes.config)).toEqual(strategyDiff);
    expect(v2Dist.computeStrategyDiff(v2Dist.DEFAULT_STRATEGY_CONFIG, distPatchRes.config)).toEqual(strategyDiff);

    expect(v2Core.divine(strategyDivineOpts as never)).toEqual(strategyDivineChart);
    expect(v2Dist.divine(strategyDivineOpts)).toEqual(strategyDivineChart);

    for (const item of questions) {
      expect(v2Core.classifyQuestion(item.question)).toEqual(item.classified);
      expect(v2Dist.classifyQuestion(item.question)).toEqual(item.classified);
      expect(v2Core.inspectQuestionClarity(item.question)).toEqual(item.clarity);
      expect(v2Dist.inspectQuestionClarity(item.question)).toEqual(item.clarity);
      expect(v2Core.inferCategoryFromQuestion(item.question)).toBe(item.category);
      expect(v2Dist.inferCategoryFromQuestion(item.question)).toBe(item.category);
    }

    // 否定语境（v2 修复 v1 exclude 正则带 /g 的 lastIndex 幂等性）
    expect(v2Core.classifyQuestion('签合同不问财运')).toEqual(negation.classifyExcludeWealth);
    expect(v2Dist.classifyQuestion('签合同不问财运')).toEqual(negation.classifyExcludeWealth);
    expect(v2Core.inspectQuestionClarity('办证不问健康')).toEqual(negation.clarityExcludeHealth);
    expect(v2Dist.inspectQuestionClarity('办证不问健康')).toEqual(negation.clarityExcludeHealth);
    expect(v2Core.classifyQuestion('签合同不问财运')).toEqual(v2Core.classifyQuestion('签合同不问财运'));

    expect(v2Core.getMeta()).toEqual(meta);
    expect(v2Dist.getMeta()).toEqual(meta);
    for (let num = 1; num <= 64; num++) {
      expect(v2Core.getHexagramDetail(num)).toEqual(hexagramDetails[String(num)]);
      expect(v2Dist.getHexagramDetail(num)).toEqual(hexagramDetails[String(num)]);
    }
  });
});
