/**
 * Zero-hallucination prompt builder enforcing strict school isolation (Liuyao / Meihua / Zhouyi),
 * dynamic context-window history & related-case budgets, and offline classical rule interpretation.
 */
import {
  buildTimingCalendarAnchors,
  matchYingqiToAnchors
} from '@yijing/core/calendar';
import {
  DEFAULT_STRATEGY_CONFIG,
  MEIHUA_FORBIDDEN_TERM_RE
} from '@yijing/core/strategy';
import type {
  ChartResult,
  CustomGuideline,
  StrategyConfig
} from '@yijing/core/types';
import type { AiChatMessage } from './adapter.js';
import { computeContextBudget } from './presets.js';

export interface StrategyProfileLike {
  id?: number | null;
  version?: number;
  name?: string;
  config?: StrategyConfig | null;
}

export interface RelatedVerifiedCase {
  chartId: string;
  mode: string;
  categoryId?: string;
  categoryName: string;
  benName: string;
  bianName?: string;
  outcome: string;
  timingMatch?: string;
  feedbackTags?: string[];
  actualEvent?: string;
  userNotes?: string;
  diagnosisSummary?: string;
}

export interface ReadingHistoryTurn {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export interface DirectReadingMessagesResult {
  systemPrompt: string;
  messages: AiChatMessage[];
  appliedGuidelines: CustomGuideline[];
}

/**
 * Filter legacy/contaminated guidelines so non-liuyao schools never receive Liuyao-only terms.
 *
 * @param mode Target chart mode.
 * @param guidelines Guidelines already filtered by scope.
 * @returns Guidelines safe for the target school.
 */
function filterSchoolSafeGuidelines(mode: string, guidelines: CustomGuideline[]): CustomGuideline[] {
  if (mode === 'liuyao') return guidelines;
  return guidelines.filter((g) => g && !MEIHUA_FORBIDDEN_TERM_RE.test(g.rule));
}

/**
 * Filter structure emphasis items so legacy Liuyao-only entries never reach non-liuyao prompts.
 *
 * @param mode Target chart mode.
 * @param emphasis Raw structure emphasis list.
 * @returns Cleaned emphasis list for the target school.
 */
function filterSchoolSafeEmphasis(mode: string, emphasis: string[] | undefined): string[] {
  if (!Array.isArray(emphasis)) return [];
  const nonEmpty = emphasis.filter((item) => Boolean(item && item.trim()));
  if (mode === 'liuyao') return nonEmpty;
  return nonEmpty.filter((item) => !MEIHUA_FORBIDDEN_TERM_RE.test(item));
}

const DIRECTNESS_GUIDE: Record<string, string> = {
  decisive: '断语必须旗帜鲜明、先亮明核心定性结论与成败关键条件，杜绝模棱两可与“既有挑战又有机遇”式套话。',
  balanced: '断语须客观中正、主线鲜明，兼顾有利契机与阻力条件，结论清晰可操作。',
  cautious: '断语须审慎稳健，充分提示不利爻象、空破耗克与临界风险，严忌过度乐观与盲目许吉。'
};

const CITATION_DEPTH_GUIDE: Record<string, string> = {
  concise: '典籍引证精炼点题，每段紧扣 1 条最关键的古籍依据即可。',
  standard: '关键断语须指明具体爻位/卦象事实与对应经典理法出处。',
  deep: '须逐层深入引证《周易》经传原文与对应流派正统典籍原诀，完整展开理法链条。'
};

const YINGQI_BIAS_GUIDE: Record<string, string> = {
  near_term: '应期推演优先留意旺相发动、暗动及近期值临/冲合地支窗口，兼注后续节点。',
  balanced: '应期推演按用神旺衰、冲空填实、实破合破与事体自然周期均衡界定窗口。',
  conservative: '应期推演审慎延展，重点评估出空、出月实破、逢冲解合及中后期兑现节点，慎断即日速应。'
};

const CLASSIC_PRIORITY_GUIDE: Record<string, string> = {
  zengshan: '六爻理法以《增删卜易》为第一准绳（水土共长生于申、动爻不言散、首重用神与动变旺衰），兼参《卜筮正宗》。',
  bushi: '六爻理法以《卜筮正宗》与《增删卜易》并重，特别重视本宫飞伏神显隐、冲飞提伏与十八问答辨谬。',
  balanced: '六爻理法综合《增删卜易》《卜筮正宗》《黄金策》均衡立论。'
};

/**
 * Extract lossless, strictly school-isolated chart facts JSON for zero-hallucination LLM grounding.
 * Guarantees Meihua/Zhouyi payloads never receive Liuyao terms (`xunkong`, `yuepo`, `liuyao`).
 *
 * @param chart Complete deterministic chart computed by `@yijing/core`.
 * @param strategyConfig Optional active strategy config controlling optional Shensha inclusion.
 * @returns Compact structured facts object.
 */
export function buildCompactChartFacts(
  chart: ChartResult,
  strategyConfig: StrategyConfig | null = null
): Record<string, unknown> {
  const ben = chart.hexagrams?.ben;
  const bian = chart.hexagrams?.bian;
  const hu = chart.hexagrams?.hu;
  const cuo = chart.hexagrams?.cuo;
  const zong = chart.hexagrams?.zong;
  const timingAnchors = buildTimingCalendarAnchors(chart.calendar);

  const baseFacts: Record<string, unknown> = {
    chartId: chart.chartId,
    mode: chart.mode,
    method: chart.method,
    question: chart.question || '',
    category: chart.category,
    calendar: {
      civilTime: chart.calendar?.civilTime?.formatted,
      trueSolar: chart.calendar?.trueSolar?.enabled ? chart.calendar.trueSolar.formatted : null,
      lunar: chart.calendar?.lunar?.display,
      solarTerm: chart.calendar?.solarTerm?.current,
      jieOfMonth: chart.calendar?.solarTerm?.jieOfMonth,
      pillars: {
        year: chart.calendar?.pillars?.year?.ganzhi,
        month: chart.calendar?.pillars?.month?.ganzhi,
        day: chart.calendar?.pillars?.day?.ganzhi,
        hour: chart.calendar?.pillars?.hour?.ganzhi
      },
      xunkong: chart.mode === 'liuyao' ? chart.calendar?.xunkong : undefined,
      yuepo: chart.mode === 'liuyao' ? chart.calendar?.yuepo : undefined,
      seasonalStrength: chart.calendar?.seasonalStrength,
      timingAnchors: timingAnchors || undefined
    },
    hexagrams: {
      ben: ben
        ? {
            number: ben.number,
            fullName: ben.fullName,
            unicode: ben.unicode,
            guaci: ben.guaci,
            tuanzhuan: ben.tuanzhuan,
            daxiang: ben.daxiang,
            guaciPlain: ben.guaciPlain
          }
        : null,
      bian: bian
        ? {
            number: bian.number,
            fullName: bian.fullName,
            unicode: bian.unicode,
            guaci: bian.guaci,
            tuanzhuan: bian.tuanzhuan,
            daxiang: bian.daxiang,
            guaciPlain: bian.guaciPlain
          }
        : null,
      hu: hu ? { number: hu.number, fullName: hu.fullName, unicode: hu.unicode } : null,
      cuo: cuo ? { number: cuo.number, fullName: cuo.fullName, unicode: cuo.unicode } : null,
      zong: zong ? { number: zong.number, fullName: zong.fullName, unicode: zong.unicode } : null,
      huNote: chart.hexagrams?.huNote
    }
  };

  if (chart.mode === 'liuyao' && chart.liuyao) {
    const lw = strategyConfig?.liuyaoWeights || DEFAULT_STRATEGY_CONFIG.liuyaoWeights;
    const keyPositions = new Set([
      chart.liuyao.shiLine,
      ...(chart.liuyao.diagnosis?.yongshen?.candidatePositions || [])
    ]);
    baseFacts.liuyao = {
      palace: chart.liuyao.palace,
      palaceElement: chart.liuyao.palaceElement,
      palaceRank: chart.liuyao.palaceRank,
      shiLine: chart.liuyao.shiLine,
      yingLine: chart.liuyao.yingLine,
      missingLiuqin: chart.liuyao.missingLiuqin,
      patterns: chart.liuyao.patterns,
      sanhe: chart.liuyao.sanhe,
      lines: chart.liuyao.lines.map((l) => ({
        position: l.position,
        label: l.label,
        liushen: l.liushen,
        liuqin: l.liuqin,
        ganzhi: l.ganzhi,
        element: l.element,
        isShi: l.isShi,
        isYing: l.isYing,
        isMoving: l.isMoving,
        monthStrength: l.monthStrength,
        monthRelation: l.monthRelation,
        dayRelation: l.dayRelation,
        dayChangsheng: l.dayChangsheng,
        isLinYue: l.isLinYue,
        isLinRi: l.isLinRi,
        isYuehe: l.isYuehe,
        isRihe: l.isRihe,
        isRichong: l.isRichong,
        dayChongNote: l.dayChongNote || undefined,
        isStrong: l.isStrong,
        isXunkong: l.isXunkong,
        xunkongType: l.xunkongType,
        isYuepo: l.isYuepo,
        isAndong: l.isAndong,
        isRipo: l.isRipo,
        yaoci: l.isMoving || l.isAndong || keyPositions.has(l.position) ? l.yaoci : undefined,
        changed: l.changed ? { liuqin: l.changed.liuqin, ganzhi: l.changed.ganzhi, element: l.changed.element } : null,
        relations: l.relations || null,
        fushen: l.fushen
          ? {
              liuqin: l.fushen.liuqin,
              ganzhi: l.fushen.ganzhi,
              element: l.fushen.element,
              monthStrength: l.fushen.monthStrength,
              relationToFei: l.fushen.relationToFei,
              usable: l.fushen.usable,
              conditions: l.fushen.conditions,
              blockers: l.fushen.blockers,
              emergenceTrigger: l.fushen.emergenceTrigger
            }
          : null,
        badges: l.badges.map((b) => b.label)
      })),
      shensha: lw.includeShenshaInPrompt
        ? (chart.liuyao.shensha || [])
            .filter((s) => s.hitPositions?.length > 0)
            .map((s) => ({ name: s.name, hitPositions: s.hitPositions, meaning: s.meaning }))
        : undefined,
      diagnosis: chart.liuyao.diagnosis
    };
  } else if (chart.mode === 'meihua' && chart.meihua) {
    baseFacts.meihua = {
      tiPosition: chart.meihua.tiPosition,
      movingLine: chart.meihua.movingLine,
      tiTrigram: chart.meihua.tiTrigram,
      benYongTrigram: chart.meihua.benYongTrigram,
      huLowerTrigram: chart.meihua.huLowerTrigram,
      huUpperTrigram: chart.meihua.huUpperTrigram,
      bianYongTrigram: chart.meihua.bianYongTrigram,
      stages: chart.meihua.stages,
      seasonalQi: chart.meihua.seasonalQi,
      partyBalance: chart.meihua.partyBalance,
      yingqi: chart.meihua.yingqi,
      externalOmen: chart.meihua.externalOmen,
      diagnosis: chart.meihua.diagnosis
        ? {
            ...chart.meihua.diagnosis,
            appliedGuidelines: filterSchoolSafeGuidelines(
              chart.mode,
              chart.meihua.diagnosis.appliedGuidelines || []
            )
          }
        : chart.meihua.diagnosis
    };
  } else if (chart.mode === 'zhouyi' && chart.zhouyi) {
    baseFacts.zhouyi = {
      ruleName: chart.zhouyi.ruleName,
      ruleQuote: chart.zhouyi.ruleQuote,
      ruleExplanation: chart.zhouyi.ruleExplanation,
      movingPositions: chart.zhouyi.movingPositions,
      primaryTexts: chart.zhouyi.primaryTexts,
      secondaryTexts: chart.zhouyi.secondaryTexts,
      positionAnalysis: chart.zhouyi.positionAnalysis,
      diagnosis: chart.zhouyi.diagnosis
        ? {
            ...chart.zhouyi.diagnosis,
            appliedGuidelines: filterSchoolSafeGuidelines(
              chart.mode,
              chart.zhouyi.diagnosis.appliedGuidelines || []
            )
          }
        : chart.zhouyi.diagnosis
    };
  }

  return baseFacts;
}

/**
 * Assemble system prompt and multi-turn messages for zero-hallucination AI reading and locked-chartId follow-ups.
 * Scales history turn window and related verified cases dynamically across 32K~1M context windows.
 *
 * @param chart Deterministic chart computed by `@yijing/core`.
 * @param strategyProfile Active versioned strategy profile (or null for baseline).
 * @param options Follow-up question, prior turns, related verified cases, and model context window.
 * @returns System prompt, chat messages array, and school-matched empirical guidelines.
 */
export function buildDirectReadingMessages(
  chart: ChartResult,
  strategyProfile: StrategyProfileLike | null | undefined,
  options: {
    history?: ReadingHistoryTurn[];
    followUpQuestion?: string;
    relatedCases?: RelatedVerifiedCase[];
    contextWindow?: number;
  } = {}
): DirectReadingMessagesResult {
  const { history = [], followUpQuestion = '', relatedCases = [], contextWindow = 131072 } = options;
  const cfg = strategyProfile?.config || DEFAULT_STRATEGY_CONFIG;
  const style = cfg.aiReadingStyle || DEFAULT_STRATEGY_CONFIG.aiReadingStyle;
  const appliedGuidelines = filterSchoolSafeGuidelines(
    chart.mode,
    (style.customGuidelines || []).filter(
      (g) => g && (g.scope === 'all' || g.scope === chart.mode)
    )
  );
  const budget = computeContextBudget(contextWindow);

  const modeRules: string[] = [];
  if (chart.mode === 'liuyao') {
    const w = cfg.liuyaoWeights || DEFAULT_STRATEGY_CONFIG.liuyaoWeights;
    const semanticFocus: string[] = [];
    if (w.xunkongPenalty >= 1.15) semanticFocus.push(`须重点逐一核验真空/假空与出空填实条件（旬空警示=${w.xunkongPenalty}）`);
    if (w.yuepoPenalty >= 1.15) semanticFocus.push(`须严格审验月破受损与是否得日合挽救（月破折损=${w.yuepoPenalty}）`);
    if (w.movingLineWeight >= 1.35) semanticFocus.push(`须优先深挖动爻、化进退、回头生克与通关（动变=${w.movingLineWeight}）`);
    if (w.shiYingWeight >= 1.15) semanticFocus.push(`须重点校核主用神与世应主客生合冲克（世应=${w.shiYingWeight}）`);
    if (w.andongBonus >= 1.15) semanticFocus.push(`须紧盯暗动之爻隐秘速应信号（暗动=${w.andongBonus}）`);
    if (w.monthWeight >= 1.15 || w.dayWeight >= 1.15) {
      semanticFocus.push(`重权核查月日根基旺衰（月建=${w.monthWeight} / 日辰=${w.dayWeight}）`);
    }
    const focusClause = semanticFocus.length > 0
      ? `核查优先级：${semanticFocus.join('；')}。`
      : `当前权重侧重：月建 ${w.monthWeight} / 日辰 ${w.dayWeight} / 动变 ${w.movingLineWeight} / 旬空警示 ${w.xunkongPenalty} / 月破折损 ${w.yuepoPenalty} / 暗动 ${w.andongBonus} / 世应 ${w.shiYingWeight}。`;
    modeRules.push(
      '1. 严格遵循京房纳甲六爻体系，严禁混入梅花体用打分或八字紫微术语。',
      '2. 严禁重新计算干支、纳甲、六亲、伏神、旬空或篡改任何已排定事实；变爻六亲已按本卦本宫五行精确排定。',
      `3. ${CLASSIC_PRIORITY_GUIDE[w.strictClassicPriority] || CLASSIC_PRIORITY_GUIDE.zengshan}`,
      `4. ${YINGQI_BIAS_GUIDE[w.yingqiBias] || YINGQI_BIAS_GUIDE.balanced}`,
      `5. ${focusClause}`,
      w.includeShenshaInPrompt
        ? '6. 可结合盘面神煞（详见 liuyao.shensha）作为辅助取象参考，但绝不可凌驾于用神旺衰生克之上。'
        : '6. 遵《增删卜易》精简原则，聚焦用神生克冲合空破，不以神煞干扰主断。'
    );
  } else if (chart.mode === 'meihua') {
    const w = cfg.meihuaWeights || DEFAULT_STRATEGY_CONFIG.meihuaWeights;
    modeRules.push(
      '1. 严格遵循《梅花易数》先天体用、本/互/变三段生克、四季月令卦气与八卦万物类象立论。',
      '2. 【流派纯粹】全程只使用梅花易数体用、生克、卦气与万物类象语言立论，不借用其他任何流派的术语与分析框架。',
      `3. 当前权衡侧重：变卦结局权重 ${w.outcomeWeight}（最高）、互卦过程权重 ${w.processWeight}、四季卦气权重 ${w.seasonalQiWeight}。`,
      w.useExternalOmen
        ? '4. 若盘面已录入真实外应，须纳入十应互参；若未提供现场外应，绝不可凭空杜撰外应。'
        : '4. 本次聚焦纯卦象体用与四季卦气推演，不主动引入外应臆测。',
      w.includeCuoZong
        ? '5. 适当借错卦、综卦补充对立视角与换位启发。'
        : '5. 聚焦本/互/变主线推演，不必过度发散错综旁通。'
    );
  } else {
    const z = cfg.zhouyiStrategy || DEFAULT_STRATEGY_CONFIG.zhouyiStrategy;
    modeRules.push(
      '1. 严格遵循《周易》本经与十翼、朱熹《易学启蒙》变占七法及《周易本义》义理象数立论。',
      '2. 严禁编造或改动已提供的原典卦辞、爻辞、彖传与大小象原文；仅以本经义理、象传与变占法度立论。',
      z.emphasizeXiangzhuan ? '3. 重点阐发本卦《大象》与主占爻《小象》的君子行止准则。' : '3. 以主占经文辞义为核心，简明附参象传。',
      z.includeMutualAndOpposite ? '4. 结合互卦、错卦、综卦展开局势演进与反面警示。' : '4. 紧扣本卦与变卦主占辞句展开，不作多余旁通。',
      z.gaodaoModernContext ? '5. 参照《高岛易断》切事古筮风格，将古典象辞精准落到具体人事进退策略。' : '5. 保持古典义理研读风格，侧重时位与修德之辨。'
    );
  }

  const systemLines: string[] = [
    '你是一位精通中国传统易学文献、严谨务实的易学解卦宗师与研究者。你必须完全基于用户提供的【确定性天文与排盘引擎算定事实】作答，杜绝一切幻觉与胡编。',
    '',
    `【当前生效策略】v${strategyProfile?.version ?? 1} · ${strategyProfile?.name || '正统基线策略 v1'}`,
    '【不可篡改铁律与流派隔离红线】',
    ...modeRules,
    `• 严守古礼「一事不二占」：所有首轮解卦与后续追问一律紧扣原盘编号 ${chart.chartId}，绝不另起新卦。`,
    '• 禁止虚构未出现在盘面中的爻位、动变、经文原句或现场外应；禁止机械百分比打分。',
    '• 末尾须保留文化研习与理性决策边界提示（涉及医疗、法律、高风险金融须审慎提醒）。',
    '',
    '【当前策略解卦风格】',
    `• 断语风格：${DIRECTNESS_GUIDE[style.directness] || DIRECTNESS_GUIDE.balanced}`,
    `• 引证深度：${CITATION_DEPTH_GUIDE[style.classicalCitationDepth] || CITATION_DEPTH_GUIDE.standard}`
  ];

  const safeEmphasis = filterSchoolSafeEmphasis(chart.mode, style.structureEmphasis);
  if (safeEmphasis.length > 0) {
    systemLines.push(`• 本策略重点核查维度：${safeEmphasis.join('、')}（请在推演中单独点明并逐项核验）。`);
  }
  if (appliedGuidelines.length > 0) {
    systemLines.push('', '【本地验卦复盘沉淀的经验准则（本次解卦务必贯彻）】');
    appliedGuidelines.forEach((g, idx) => {
      const refs = g.evidenceChartIds?.length ? `（来源验卦：${g.evidenceChartIds.join(', ')}）` : '';
      systemLines.push(`${idx + 1}. ${g.rule}${refs}`);
    });
  }
  const systemHistory = history
    .filter((item) => item.role === 'system')
    .slice(-(budget.maxHistoryRounds))
    .map((item) => String(item.content || '').trim())
    .filter((text) => Boolean(text) && (chart.mode === 'liuyao' || !MEIHUA_FORBIDDEN_TERM_RE.test(text)));
  if (systemHistory.length > 0) {
    systemLines.push('', '【历史系统上下文】', ...systemHistory);
  }

  const compactFacts = buildCompactChartFacts(chart, cfg);
  const initialUserParts: string[] = [
    `请基于以下确定性排盘事实，为原盘编号 **${chart.chartId}** 提供深度解卦报告。`,
    '',
    '【标准排盘文本】',
    chart.textChart || '（见下方结构化排盘事实）',
    '',
    '【结构化排盘事实 JSON】',
    '```json',
    JSON.stringify(compactFacts, null, 2),
    '```'
  ];

  const anchors = (compactFacts.calendar as Record<string, unknown>).timingAnchors as ReturnType<typeof buildTimingCalendarAnchors>;
  if (anchors) {
    const anchorParts: string[] = [
      '',
      '【确定性公历—干支应期对照表（禁止自行心算推算公历日期，须严格查表引用）】',
      `- 未来 12 日干支对照：${anchors.upcomingDays.map((d) => `${d.date}=${d.ganzhi}`).join(' ｜ ')}`,
      `- 未来 12 节气月窗口：${anchors.upcomingMonths.map((m) => `${m.monthGanZhi}月(${m.jieName} ${m.startDate}~${m.endDate})`).join(' ｜ ')}`
    ];
    if (chart.mode === 'liuyao' && chart.liuyao?.diagnosis?.yingqiCandidates?.length) {
      const candidateDates = chart.liuyao.diagnosis.yingqiCandidates.slice(0, 6).map((y) => {
        const hit = matchYingqiToAnchors(y.branch, anchors);
        return `${y.branch}[${y.timingRule}] → 最近日:${hit?.nextDay ? `${hit.nextDay.date}(${hit.nextDay.ganzhi})` : '—'} / 最近月:${hit?.nextMonth ? `${hit.nextMonth.monthGanZhi}(${hit.nextMonth.startDate}~${hit.nextMonth.endDate})` : '—'}`;
      });
      anchorParts.push(`- 本盘候选应期地支速查：${candidateDates.join('；')}`);
    }
    initialUserParts.push(...anchorParts);
  }

  const sameSchoolCases = relatedCases
    .filter((c) => c.mode === chart.mode)
    .slice(0, budget.maxRelatedCases);
  if (sameSchoolCases.length > 0) {
    const caseLines = sameSchoolCases.map((c) => {
      const badge = c.outcome === 'accurate'
        ? '✅ 应验参考'
        : (c.outcome === 'inaccurate' ? '⚠️ 偏差警示（避免重犯）' : '📌 复盘参考');
      const tagStr = c.feedbackTags?.length ? `标签：[${c.feedbackTags.join('、')}]` : '';
      const timingStr = c.timingMatch && c.timingMatch !== 'na' ? `应期：${c.timingMatch}` : '';
      const detailParts = [c.actualEvent, c.userNotes].filter(Boolean) as string[];
      const mergedNote = detailParts.length > 1 && detailParts[0] !== detailParts[1]
        ? `${detailParts[0]}（${detailParts[1]}）`
        : (detailParts[0] || '');
      const noteStr = mergedNote ? `复盘：${mergedNote.slice(0, budget.caseNoteLimit)}` : '';
      const diagHint = c.diagnosisSummary ? `盘面要旨：${String(c.diagnosisSummary).slice(0, 120)}` : '';
      return `- [${badge}] ${c.chartId}（${c.mode}/${c.categoryName}，${c.benName}${c.bianName ? '之' + c.bianName : ''}）：${timingStr} ${tagStr} ${noteStr} ${diagHint}`.trim();
    });
    initialUserParts.push(
      '',
      '【本地历史同类验卦校准参考（仅供方法论提醒，切勿套用他卦结论）】',
      ...caseLines
    );
  }

  initialUserParts.push(
    '',
    '请使用清晰 Markdown 按以下五部分输出：',
    '### 一、卦象总览与定性主线',
    '### 二、逐层理法推演（附盘面证据与典籍出处）',
    '### 三、关键风险点与破局抓手',
    '### 四、应期时间窗口与现实观察信号',
    '### 五、理性行动建议与文化边界'
  );

  const messages: AiChatMessage[] = [{ role: 'user', content: initialUserParts.join('\n') }];
  const recentHistory = history
    .filter((item): item is { role: 'user' | 'assistant'; content: string } => item.role === 'user' || item.role === 'assistant')
    .slice(-(budget.maxHistoryRounds * 2));

  const appendTurn = (role: 'user' | 'assistant', content: string): void => {
    const text = String(content || '');
    const prev = messages[messages.length - 1];
    if (prev && prev.role === role) {
      prev.content = `${prev.content}\n\n${text}`;
    } else {
      messages.push({ role, content: text });
    }
  };

  for (const item of recentHistory) {
    appendTurn(item.role, item.content);
  }

  const trimmedFollowUp = String(followUpQuestion || '').trim();
  if (trimmedFollowUp) {
    appendTurn('user', `【针对同一原盘 ${chart.chartId} 的同盘追问（严守一事不二占，不另起新卦）】\n${trimmedFollowUp}`);
  } else if (messages[messages.length - 1]?.role === 'assistant') {
    appendTurn('user', `请基于同一原盘 ${chart.chartId} 与当前激活策略（v${strategyProfile?.version ?? 1}）重新梳理并输出完整深度解卦。`);
  }

  return {
    systemPrompt: systemLines.join('\n'),
    messages,
    appliedGuidelines
  };
}

/**
 * Generate a deterministic offline Markdown interpretation grounded strictly in the chart's school rules
 * and active strategy weights (supports both initial readings and locked-chartId follow-ups).
 *
 * @param chart Complete chart from `@yijing/core`.
 * @param strategyProfile Active strategy profile (or null for baseline).
 * @param options Optional follow-up question and school-filtered empirical guidelines.
 * @returns Structured Markdown reading report.
 */
export function buildLocalRuleInterpretation(
  chart: ChartResult,
  strategyProfile: StrategyProfileLike | null | undefined,
  options: { followUpQuestion?: string; appliedGuidelines?: CustomGuideline[] } = {}
): string {
  const { followUpQuestion = '', appliedGuidelines = [] } = options;
  const safeGuidelines = filterSchoolSafeGuidelines(chart.mode, appliedGuidelines);
  const cfg = strategyProfile?.config || DEFAULT_STRATEGY_CONFIG;
  const style = cfg.aiReadingStyle || DEFAULT_STRATEGY_CONFIG.aiReadingStyle;
  const diag = chart[chart.mode]?.diagnosis || {
    trend: '依正统古法研判',
    summary: '',
    evidenceChain: [],
    classicalCitations: [],
    decisionBoundary: ''
  };
  const ben = chart.hexagrams.ben;
  const bian = chart.hexagrams.bian;
  const trimmedQ = String(followUpQuestion || '').trim();

  if (trimmedQ) {
    const topEv = (diag.evidenceChain || []).slice(0, 3).map((e, i) => `${i + 1}. **${e.title}**：${e.detail}（${e.source}）`);
    return [
      `### 同盘追问回应（原盘锁定：\`${chart.chartId}\` · 策略 v${strategyProfile?.version ?? 1}）`,
      '',
      `> **追问事项**：${trimmedQ}`,
      '',
      `严守古礼「一事不二占」，仍紧扣本原盘 **《${ben.fullName}》${bian ? `之《${bian.fullName}》` : '（静卦）'}** 的既有理法主线回应：`,
      '',
      `- **定性基准**：${diag.trend}。${diag.summary}`,
      '- **紧扣原盘的核心证据**：',
      ...topEv.map((line) => `  ${line}`),
      safeGuidelines.length ? `- **策略经验核查**：${safeGuidelines.map((g) => g.rule).join('；')}` : '',
      '',
      '**建议落地方向**：围绕上述主线顺势而为；若需进一步结合现实微调细节，可接入外部大模型以获得更细腻的语境化推演。',
      '',
      `> ${diag.decisionBoundary || '本推演仅供传统文化研习与辅助思考参考，不构成医疗、法律或投资专业意见。'}`
    ].filter(Boolean).join('\n');
  }

  const lines: string[] = [
    '### 一、卦象总览与定性主线',
    '',
    `- **原盘编号**：\`${chart.chartId}\` ｜ **策略版本**：\`v${strategyProfile?.version ?? 1} · ${strategyProfile?.name || '正统基线策略 v1'}\`（本地正统规则引擎）`,
    `- **卦象格局**：本卦 **${ben.unicode}《${ben.fullName}》**${bian ? ` 之 变卦 **${bian.unicode}《${bian.fullName}》**` : '（静卦）'}`,
    `- **核心定性**：**${diag.trend}**`,
    `- **断语口径**：${DIRECTNESS_GUIDE[style.directness] || DIRECTNESS_GUIDE.balanced}`,
    '',
    diag.summary,
    '',
    '### 二、逐层理法推演（附盘面证据与典籍出处）',
    ''
  ];

  for (const [idx, ev] of (diag.evidenceChain || []).entries()) {
    lines.push(`${idx + 1}. **${ev.title}**：${ev.detail} *（出处：${ev.source}）*`);
  }

  if (chart.mode === 'liuyao' && chart.liuyao) {
    const w = cfg.liuyaoWeights || DEFAULT_STRATEGY_CONFIG.liuyaoWeights;
    const riskBadges = chart.liuyao.lines
      .filter((l) => l.isXunkong || l.isYuepo || l.relations?.huitouke || l.relations?.huatui)
      .map((l) => `第${l.position}爻（${l.liuqin}${l.ganzhi}）：${l.badges.map((b) => b.label).join('、')}`);
    const yingqiList = chart.liuyao.diagnosis.yingqiCandidates || [];
    lines.push(
      '',
      '### 三、关键风险点与破局抓手',
      '',
      riskBadges.length
        ? `- **空破与动变风险核验**（旬空权重 ${w.xunkongPenalty} / 月破权重 ${w.yuepoPenalty} / 动变权重 ${w.movingLineWeight}）：\n  - ${riskBadges.join('\n  - ')}`
        : '- 盘面未见剧烈月破或回头克冲煞，整体以稳中推进、顺应月日旺衰为主。',
      '',
      '### 四、应期时间窗口与现实观察信号',
      '',
      `- **当前应期偏好**：${YINGQI_BIAS_GUIDE[w.yingqiBias] || YINGQI_BIAS_GUIDE.balanced}`,
      yingqiList.length
        ? `- **候选应期地支**：${yingqiList.map((y) => `**${y.branch}**（${y.timingRule}：${y.explanation}）`).join('；')}`
        : '- 宜结合用神值临、冲空填实或合破出月之节点同步观察现实进展。'
    );
  } else if (chart.mode === 'meihua' && chart.meihua) {
    const mh = chart.meihua;
    const w = cfg.meihuaWeights || DEFAULT_STRATEGY_CONFIG.meihuaWeights;
    lines.push(
      '',
      '### 三、关键风险点与破局抓手',
      '',
      `- **体用与四季卦气校准**（结局权重 ${w.outcomeWeight} / 过程权重 ${w.processWeight} / 卦气权重 ${w.seasonalQiWeight}）：${mh.seasonalQi.note}`,
      `- **体卦类象提醒**：体卦 **${mh.tiTrigram.name}${mh.tiTrigram.symbol}**（${mh.tiTrigram.element}，${mh.tiTrigram.directionHoutian}方），过程互卦见「${mh.stages.processLower.relation}/${mh.stages.processUpper.relation}」，结局变卦见「${mh.stages.outcome.relation}」。`,
      '',
      '### 四、应期时间窗口与现实观察信号',
      '',
      `- **先天数理参考**：基准数 ${mh.yingqi.baseXiantianSum}（急 ${mh.yingqi.paceAdjustments.fast.value} / 常 ${mh.yingqi.paceAdjustments.normal.value} / 缓 ${mh.yingqi.paceAdjustments.slow.value}）；${mh.yingqi.elementTiming}`
    );
  } else {
    const zy = chart.zhouyi;
    lines.push(
      '',
      '### 三、关键风险点与破局抓手',
      '',
      `- **《大象》行止准绳**：${ben.daxiang}`,
      `- **古注精义**：${ben.guaciPlain}`,
      '',
      '### 四、应期时间窗口与现实观察信号',
      '',
      `- 周易古筮重「时位与进退」，宜紧扣主占「${zy?.primaryTexts?.[0]?.label || ben.fullName}」所指阶段信号审时而动，不作机械日期臆断。`
    );
  }

  if (safeGuidelines.length > 0) {
    lines.push(
      '',
      '### 策略演进特别核查条目',
      '',
      ...safeGuidelines.map((g, i) => `${i + 1}. ${g.rule}${g.evidenceChartIds?.length ? ` *（依据：${g.evidenceChartIds.join(', ')}）*` : ''}`)
    );
  }

  lines.push(
    '',
    '### 五、理性行动建议与文化边界',
    '',
    '- 结合卦象主线与客观现实资源制定可执行方案，重大决策以事实核验与专业意见为先。',
    `- ${diag.decisionBoundary || '【文化研习与理性边界】本解读供易学研究与视角启发，不构成医疗、法律或投资专业建议。'}`
  );

  return lines.join('\n');
}
