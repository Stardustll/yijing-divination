import type { ChartResult } from '@yijing/core';
import type {
  BadgeTone,
  HexagramChartViewProps,
  HexagramSummary,
  LineAnnotation,
  LinePosition,
  MeihuaViewData,
  SanheGroup,
  ZhouyiViewData
} from '@yijing/ui';

const VALID_TONES = new Set<BadgeTone>([
  'neutral',
  'accent',
  'info',
  'good',
  'warn',
  'danger',
  'outline'
]);

function normalizeTone(tone?: string): BadgeTone {
  if (tone && VALID_TONES.has(tone as BadgeTone)) return tone as BadgeTone;
  return 'neutral';
}

function toHexSummary(
  hex: ChartResult['hexagrams']['ben'],
  includeLiuyaoFields: boolean
): HexagramSummary {
  const base: HexagramSummary = {
    fullName: hex.fullName,
    name: hex.name,
    unicode: hex.unicode,
    binary: hex.binary,
    upperTrigram: hex.upperTrigram,
    lowerTrigram: hex.lowerTrigram
  };
  if (includeLiuyaoFields) {
    base.palace = hex.palace;
    base.palaceElement = hex.palaceElement;
    base.palaceRank = hex.palaceRank;
    base.isLiuchong = hex.isLiuchong;
    base.isLiuhe = hex.isLiuhe;
  }
  return base;
}

/**
 * 将 `@yijing/core` 排盘输出 `ChartResult` 严格按派别隔离映射为 `@yijing/ui` 的 `HexagramChartViewProps`。
 * 梅花与周易模式绝不注入六亲、六神、世应、纳甲或三合字段。
 *
 * @param chart `@yijing/core` 的 `divine()` 排盘结果
 * @returns 供 `<HexagramSvgChart />` 消费的派别隔离属性对象
 */
export function coreChartToSvgProps(
  chart: ChartResult
): Omit<
  HexagramChartViewProps,
  'selectedLine' | 'activeTextRefId' | 'onLineSelect' | 'onTextRefSelect' | 'className'
> {
  const isLiuyao = chart.mode === 'liuyao';
  const ben = toHexSummary(chart.hexagrams.ben, isLiuyao);
  const bian = chart.hexagrams.bian ? toHexSummary(chart.hexagrams.bian, isLiuyao) : null;
  const hu = toHexSummary(chart.hexagrams.hu, false);

  if (chart.mode === 'liuyao' && chart.liuyao) {
    const lines: LineAnnotation[] = chart.liuyao.lines.map((line) => ({
      position: line.position as LinePosition,
      label: line.label,
      bit: line.bit,
      value: line.value,
      isMoving: line.isMoving,
      liushen: line.liushen,
      liuqin: line.liuqin,
      ganzhi: line.ganzhi,
      branch: line.branch,
      element: line.element,
      monthStrength: line.monthStrength,
      dayChangsheng: line.dayChangsheng,
      isShi: line.isShi,
      isYing: line.isYing,
      isXunkong: line.isXunkong,
      xunkongType: line.xunkongType ?? undefined,
      isYuepo: line.isYuepo,
      isAndong: line.isAndong,
      isRipo: line.isRipo,
      fushen: line.fushen
        ? {
            liuqin: line.fushen.liuqin,
            ganzhi: line.fushen.ganzhi,
            branch: line.fushen.branch,
            element: line.fushen.element,
            relationToFei: line.fushen.relationToFei,
            usable: line.fushen.usable
          }
        : null,
      changed: line.changed
        ? {
            bit: line.changed.bit,
            liuqin: line.changed.liuqin,
            ganzhi: line.changed.ganzhi,
            branch: line.changed.branch,
            element: line.changed.element
          }
        : null,
      badges: line.badges.map((badge) => ({
        code: badge.code,
        label: badge.label,
        tone: normalizeTone(badge.tone),
        classicNote: badge.classicNote
      }))
    }));

    const sanhe: SanheGroup[] = chart.liuyao.sanhe.map((group) => ({
      type: group.type,
      complete: group.complete,
      branches: [...group.branches],
      element: group.element,
      liuqin: group.liuqin,
      positions: group.positions as LinePosition[],
      note: group.note
    }));

    return { school: 'liuyao', ben, bian, hu, lines, sanhe };
  }

  if (chart.mode === 'meihua' && chart.meihua) {
    const mh = chart.meihua;
    const lines: LineAnnotation[] = chart.casting.steps.map((step, idx) => ({
      position: step.position as LinePosition,
      label: chart.hexagrams.ben.lines[idx]?.label ?? `第${step.position}爻`,
      bit: step.bit,
      value: step.value,
      isMoving: step.isMoving,
      changed: step.isMoving ? { bit: step.changedBit } : null
    }));

    const meihua: MeihuaViewData = {
      tiPosition: mh.tiPosition,
      movingLine: (mh.movingLine as LinePosition | null) ?? null,
      tiTrigram: {
        name: mh.tiTrigram.name,
        symbol: mh.tiTrigram.symbol,
        element: mh.tiTrigram.element,
        nature: mh.tiTrigram.nature,
        strength: mh.seasonalQi.tiStrength,
        directionHoutian: mh.tiTrigram.directionHoutian
      },
      benYongTrigram: {
        name: mh.benYongTrigram.name,
        symbol: mh.benYongTrigram.symbol,
        element: mh.benYongTrigram.element,
        nature: mh.benYongTrigram.nature,
        strength: mh.seasonalQi.benYongStrength,
        directionHoutian: mh.benYongTrigram.directionHoutian
      },
      bianYongTrigram: {
        name: mh.bianYongTrigram.name,
        symbol: mh.bianYongTrigram.symbol,
        element: mh.bianYongTrigram.element,
        nature: mh.bianYongTrigram.nature,
        strength: mh.seasonalQi.bianYongStrength,
        directionHoutian: mh.bianYongTrigram.directionHoutian
      },
      huLowerTrigram: {
        name: mh.huLowerTrigram.name,
        symbol: mh.huLowerTrigram.symbol,
        element: mh.huLowerTrigram.element
      },
      huUpperTrigram: {
        name: mh.huUpperTrigram.name,
        symbol: mh.huUpperTrigram.symbol,
        element: mh.huUpperTrigram.element
      },
      huFromChanged: mh.huFromChanged,
      stages: {
        start: {
          relation: mh.stages.start.relation,
          level: mh.stages.start.level,
          tone: normalizeTone(mh.stages.start.tone)
        },
        processLower: {
          relation: mh.stages.processLower.relation,
          level: mh.stages.processLower.level,
          tone: normalizeTone(mh.stages.processLower.tone)
        },
        processUpper: {
          relation: mh.stages.processUpper.relation,
          level: mh.stages.processUpper.level,
          tone: normalizeTone(mh.stages.processUpper.tone)
        },
        outcome: {
          relation: mh.stages.outcome.relation,
          level: mh.stages.outcome.level,
          tone: normalizeTone(mh.stages.outcome.tone)
        }
      }
    };

    return { school: 'meihua', ben, bian, hu, lines, meihua };
  }

  const zy = chart.zhouyi;
  const focusPositions = (zy?.primaryTexts ?? [])
    .map((entry) => entry.position)
    .filter((pos): pos is number => typeof pos === 'number' && pos >= 1 && pos <= 6) as LinePosition[];
  const focusSet = new Set<number>(focusPositions);

  const lines: LineAnnotation[] = chart.casting.steps.map((step, idx) => {
    const posAnalysis = zy?.positionAnalysis.find((p) => p.position === step.position);
    const hexLine = chart.hexagrams.ben.lines[idx];
    return {
      position: step.position as LinePosition,
      label: hexLine?.label ?? `第${step.position}爻`,
      bit: step.bit,
      value: step.value,
      isMoving: step.isMoving,
      changed: step.isMoving ? { bit: step.changedBit } : null,
      yaoci: hexLine?.yaoci,
      xiaoxiang: hexLine?.xiaoxiang,
      dangwei: posAnalysis?.dangwei,
      dezhong: posAnalysis?.dezhong,
      zhengying: posAnalysis?.zhengying,
      partnerPosition: posAnalysis?.partnerPosition as LinePosition | undefined,
      chengCheng: posAnalysis?.chengCheng,
      isPrimaryFocus: focusSet.has(step.position)
    };
  });

  const zhouyi: ZhouyiViewData | undefined = zy
    ? {
        ruleName: zy.ruleName,
        ruleQuote: zy.ruleQuote,
        focusPositions,
        primaryTexts: zy.primaryTexts.map((item, idx) => ({
          id: `zy-primary-${idx}`,
          role: item.role,
          label: item.label,
          text: item.text,
          sourceType: item.sourceType,
          position: (item.position as LinePosition | null) ?? null,
          hexagramName: item.hexagramName
        })),
        secondaryTexts: zy.secondaryTexts.map((item, idx) => ({
          id: `zy-secondary-${idx}`,
          role: item.role,
          label: item.label,
          text: item.text,
          sourceType: item.sourceType,
          position: (item.position as LinePosition | null) ?? null,
          hexagramName: item.hexagramName
        }))
      }
    : undefined;

  return { school: 'zhouyi', ben, bian, hu, lines, zhouyi };
}
