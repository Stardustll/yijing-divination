import { buildTimingCalendarAnchors, matchYingqiToAnchors } from '../core/calendar.mjs';
import { callAiCompletion, PROVIDER_PRESETS, resolveActiveAiConfig, streamAiCompletion } from './provider.mjs';
import { DEFAULT_STRATEGY_CONFIG } from './strategy-schema.mjs';

const DIRECTNESS_GUIDE = {
  decisive: '断语必须旗帜鲜明、先亮明核心定性结论与成败关键条件，杜绝模棱两可与“既有挑战又有机遇”式套话。',
  balanced: '断语须客观中正、主线鲜明，兼顾有利契机与阻力条件，结论清晰可操作。',
  cautious: '断语须审慎稳健，充分提示不利爻象、空破耗克与临界风险，严忌过度乐观与盲目许吉。'
};

const CITATION_DEPTH_GUIDE = {
  concise: '典籍引证精炼点题，每段紧扣 1 条最关键的古籍依据即可。',
  standard: '关键断语须指明具体爻位/卦象事实与对应经典理法出处。',
  deep: '须逐层深入引证《周易》经传原文与对应流派正统典籍原诀，完整展开理法链条。'
};

const YINGQI_BIAS_GUIDE = {
  near_term: '应期推演优先留意旺相发动、暗动及近期值临/冲合地支窗口，兼注后续节点。',
  balanced: '应期推演按用神旺衰、冲空填实、实破合破与事体自然周期均衡界定窗口。',
  conservative: '应期推演审慎延展，重点评估出空、出月实破、逢冲解合及中后期兑现节点，慎断即日速应。'
};

const CLASSIC_PRIORITY_GUIDE = {
  zengshan: '六爻理法以《增删卜易》为第一准绳（水土共长生于申、动爻不言散、首重用神与动变旺衰），兼参《卜筮正宗》。',
  bushi: '六爻理法以《卜筮正宗》与《增删卜易》并重，特别重视本宫飞伏神显隐、冲飞提伏与十八问答辨谬。',
  balanced: '六爻理法综合《增删卜易》《卜筮正宗》《黄金策》均衡立论。'
};

/**
 * 提取供大模型零幻觉推演使用的精简无损排盘事实 JSON，保留动变、伏神、位象、体党、神煞及公历应期对照表。
 *
 * @param {object} chart 完整排盘结果对象
 * @param {object|null} [strategyConfig=null] 当前激活策略配置
 * @returns {object} 结构化排盘核心事实对象
 */
function buildCompactChartFacts(chart, strategyConfig = null) {
  const ben = chart.hexagrams?.ben;
  const bian = chart.hexagrams?.bian;
  const hu = chart.hexagrams?.hu;
  const cuo = chart.hexagrams?.cuo;
  const zong = chart.hexagrams?.zong;
  const timingAnchors = buildTimingCalendarAnchors(chart.calendar);

  const baseFacts = {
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
      ben: ben ? {
        number: ben.number,
        fullName: ben.fullName,
        unicode: ben.unicode,
        guaci: ben.guaci,
        tuanzhuan: ben.tuanzhuan,
        daxiang: ben.daxiang,
        guaciPlain: ben.guaciPlain
      } : null,
      bian: bian ? {
        number: bian.number,
        fullName: bian.fullName,
        unicode: bian.unicode,
        guaci: bian.guaci,
        tuanzhuan: bian.tuanzhuan,
        daxiang: bian.daxiang,
        guaciPlain: bian.guaciPlain
      } : null,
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
        yaoci: (l.isMoving || l.isAndong || keyPositions.has(l.position)) ? l.yaoci : undefined,
        changed: l.changed ? { liuqin: l.changed.liuqin, ganzhi: l.changed.ganzhi, element: l.changed.element } : null,
        relations: l.relations || null,
        fushen: l.fushen ? {
          liuqin: l.fushen.liuqin,
          ganzhi: l.fushen.ganzhi,
          element: l.fushen.element,
          monthStrength: l.fushen.monthStrength,
          relationToFei: l.fushen.relationToFei,
          usable: l.fushen.usable,
          conditions: l.fushen.conditions,
          blockers: l.fushen.blockers,
          emergenceTrigger: l.fushen.emergenceTrigger
        } : null,
        badges: l.badges.map((b) => b.label)
      })),
      shensha: lw.includeShenshaInPrompt
        ? (chart.liuyao.shensha || []).filter((s) => s.hitPositions?.length > 0).map((s) => ({
          name: s.name,
          hitPositions: s.hitPositions,
          meaning: s.meaning
        }))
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
    };
  }

  return baseFacts;
}

/**
 * 组装零幻觉 AI 直接解卦与同盘追问所需的系统提示词与多轮消息数组。
 * 强制注入流派隔离铁律、当前激活策略权重、解卦风格与本地验卦沉淀准则。
 *
 * @param {object} chart 完整排盘结果对象
 * @param {object|null} strategyProfile 当前激活的策略版本对象
 * @param {object} [options] 追问与上下文选项
 * @param {Array<object>} [options.history=[]] 已有同盘对话记录
 * @param {string} [options.followUpQuestion=''] 本轮追问文本
 * @param {Array<object>} [options.relatedCases=[]] 本地数据库同类历史已验卦摘要
 * @param {number} [options.contextWindow=131072] 当前模型上下文窗口大小（tokens），用于动态控制多轮历史与关联验卦注入预算
 * @returns {{ systemPrompt: string, messages: Array<{ role: string, content: string }>, appliedGuidelines: Array<object> }} 完整对话请求载荷
 */
export function buildDirectReadingMessages(chart, strategyProfile, {
  history = [],
  followUpQuestion = '',
  relatedCases = [],
  contextWindow = 131072
} = {}) {
  const cfg = strategyProfile?.config || DEFAULT_STRATEGY_CONFIG;
  const style = cfg.aiReadingStyle || DEFAULT_STRATEGY_CONFIG.aiReadingStyle;
  const appliedGuidelines = (style.customGuidelines || []).filter(
    (g) => g && (g.scope === 'all' || g.scope === chart.mode)
  );
  const maxHistoryRounds = contextWindow >= 262144 ? 24 : (contextWindow >= 131072 ? 12 : 6);
  const maxRelatedCases = contextWindow >= 262144 ? 8 : (contextWindow >= 131072 ? 5 : 3);
  const caseNoteLimit = contextWindow >= 262144 ? 300 : (contextWindow >= 131072 ? 160 : 80);

  const modeRules = [];
  if (chart.mode === 'liuyao') {
    const w = cfg.liuyaoWeights || DEFAULT_STRATEGY_CONFIG.liuyaoWeights;
    const semanticFocus = [];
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
      '2. 【绝对红线】严禁在梅花解卦中出现六亲、六神、世应、纳甲地支、旬空、月破等六爻术语！',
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
      '2. 严禁编造或改动已提供的原典卦辞、爻辞、彖传与大小象原文；严禁强行混入纳甲六亲或梅花体用。',
      z.emphasizeXiangzhuan ? '3. 重点阐发本卦《大象》与主占爻《小象》的君子行止准则。' : '3. 以主占经文辞义为核心，简明附参象传。',
      z.includeMutualAndOpposite ? '4. 结合互卦、错卦、综卦展开局势演进与反面警示。' : '4. 紧扣本卦与变卦主占辞句展开，不作多余旁通。',
      z.gaodaoModernContext ? '5. 参照《高岛易断》切事古筮风格，将古典象辞精准落到具体人事进退策略。' : '5. 保持古典义理研读风格，侧重时位与修德之辨。'
    );
  }

  const systemLines = [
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

  if (Array.isArray(style.structureEmphasis) && style.structureEmphasis.length > 0) {
    systemLines.push(`• 本策略重点核查维度：${style.structureEmphasis.join('、')}（请在推演中单独点明并逐项核验）。`);
  }

  if (appliedGuidelines.length > 0) {
    systemLines.push('', '【本地验卦复盘沉淀的经验准则（本次解卦务必贯彻）】');
    appliedGuidelines.forEach((g, idx) => {
      const refs = g.evidenceChartIds?.length ? `（来源验卦：${g.evidenceChartIds.join(', ')}）` : '';
      systemLines.push(`${idx + 1}. ${g.rule}${refs}`);
    });
  }

  const compactFacts = buildCompactChartFacts(chart, cfg);
  const initialUserParts = [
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

  const anchors = compactFacts.calendar.timingAnchors;
  if (anchors) {
    const anchorParts = [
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

  if (relatedCases.length > 0) {
    const caseLines = relatedCases.slice(0, maxRelatedCases).map((c) => {
      const badge = c.outcome === 'accurate'
        ? '✅ 应验参考'
        : (c.outcome === 'inaccurate' ? '⚠️ 偏差警示（避免重犯）' : '📌 复盘参考');
      const tagStr = c.feedbackTags?.length ? `标签：[${c.feedbackTags.join('、')}]` : '';
      const timingStr = c.timingMatch && c.timingMatch !== 'na' ? `应期：${c.timingMatch}` : '';
      const detailParts = [c.actualEvent, c.userNotes].filter(Boolean);
      const mergedNote = detailParts.length > 1 && detailParts[0] !== detailParts[1]
        ? `${detailParts[0]}（${detailParts[1]}）`
        : (detailParts[0] || '');
      const noteStr = mergedNote ? `复盘：${mergedNote.slice(0, caseNoteLimit)}` : '';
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

  const messages = [{ role: 'user', content: initialUserParts.join('\n') }];
  const recentHistory = history
    .filter((item) => item.role === 'user' || item.role === 'assistant')
    .slice(-(maxHistoryRounds * 2));

  const appendTurn = (role, content) => {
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
  } else if (messages[messages.length - 1].role === 'assistant') {
    appendTurn('user', `请基于同一原盘 ${chart.chartId} 与当前激活策略（v${strategyProfile?.version ?? 1}）重新梳理并输出完整深度解卦。`);
  }

  return {
    systemPrompt: systemLines.join('\n'),
    messages,
    appliedGuidelines
  };
}

/**
 * 离线/本地规则引擎深度解卦生成器：严格依据当前排盘事实、激活策略权重与已习得准则生成结构化 Markdown 解读。
 *
 * @param {object} chart 完整排盘结果对象
 * @param {object} strategyProfile 当前激活策略版本对象
 * @param {object} options 选项
 * @param {string} [options.followUpQuestion] 同盘追问文本
 * @param {Array<object>} [options.appliedGuidelines] 命中当前流派的经验准则
 * @returns {string} 结构化 Markdown 解卦文本
 */
function buildLocalRuleInterpretation(chart, strategyProfile, { followUpQuestion = '', appliedGuidelines = [] } = {}) {
  const cfg = strategyProfile?.config || DEFAULT_STRATEGY_CONFIG;
  const style = cfg.aiReadingStyle || DEFAULT_STRATEGY_CONFIG.aiReadingStyle;
  const diag = chart[chart.mode]?.diagnosis || { trend: '依正统古法研判', summary: '', evidenceChain: [], classicalCitations: [] };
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
      appliedGuidelines.length
        ? `- **策略经验核查**：${appliedGuidelines.map((g) => g.rule).join('；')}`
        : '',
      '',
      `**建议落地方向**：围绕上述主线顺势而为；若需进一步结合现实微调细节，可接入外部大模型以获得更细腻的语境化推演。`,
      '',
      `> ${diag.decisionBoundary || '本推演仅供传统文化研习与辅助思考参考，不构成医疗、法律或投资专业意见。'}`
    ].filter(Boolean).join('\n');
  }

  const lines = [
    `### 一、卦象总览与定性主线`,
    '',
    `- **原盘编号**：\`${chart.chartId}\` ｜ **策略版本**：\`v${strategyProfile?.version ?? 1} · ${strategyProfile?.name || '正统基线策略 v1'}\`（本地正统规则引擎）`,
    `- **卦象格局**：本卦 **${ben.unicode}《${ben.fullName}》**${bian ? ` 之 变卦 **${bian.unicode}《${bian.fullName}》**` : '（六爻静卦）'}`,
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
      diag.yingqiCandidates?.length
        ? `- **候选应期地支**：${diag.yingqiCandidates.map((y) => `**${y.branch}**（${y.timingRule}：${y.explanation}）`).join('；')}`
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

  if (appliedGuidelines.length > 0) {
    lines.push(
      '',
      '### 策略演进特别核查条目',
      '',
      ...appliedGuidelines.map((g, i) => `${i + 1}. ${g.rule}${g.evidenceChartIds?.length ? ` *（依据：${g.evidenceChartIds.join(', ')}）*` : ''}`)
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

/**
 * 执行 AI 直接深度解卦或同一原盘的多轮追问，并自动持久化至 SQLite ai_interpretations 表。
 *
 * @param {object} db createDatabase() 返回的数据库实例
 * @param {object} options 解卦参数
 * @param {string} [options.chartId] 目标原盘编号
 * @param {object} [options.chart] 可选完整排盘对象（若尚未入库将自动入库）
 * @param {string} [options.followUpQuestion=''] 可选同盘追问问题
 * @param {object|number|string} [options.aiConfigOverride] 可选指定 AI 配置或配置 ID
 * @param {boolean} [options.allowLocalFallback=false] 无外部 AI 配置时是否允许回退至本地正统规则深度推演
 * @param {boolean} [options.stream=false] 是否启用流式输出
 * @param {(delta: string) => void} [options.onDelta] 流式增量文本回调
 * @param {AbortSignal} [options.signal] 外部中止信号（用于实时停止流式生成）
 * @returns {Promise<object>} 完整解卦结果、所用模型/上下文参数/策略/耗时及更新后的同盘历史对话
 */
export async function interpretReading(db, {
  chartId,
  chart,
  followUpQuestion = '',
  aiConfigOverride,
  allowLocalFallback = false,
  stream = false,
  onDelta,
  signal
} = {}) {
  const startedAt = Date.now();
  const targetId = chartId || chart?.chartId;
  let record = targetId ? db.getReading(targetId) : null;

  if (!record) {
    if (!chart || !chart.chartId) {
      throw new Error('未找到对应卦盘记录，且未提供可入库的排盘数据');
    }
    db.saveReading(chart);
    record = db.getReading(chart.chartId);
  }

  const activeChart = record.chart;
  const activeStrategy = db.getActiveStrategy();
  const history = record.interpretations || [];
  const aiConfig = resolveActiveAiConfig(db, aiConfigOverride);
  const useLocal = aiConfig?.provider === 'local-rule' || (!aiConfig && allowLocalFallback);

  if (!aiConfig && !allowLocalFallback) {
    throw new Error('尚未配置并激活外部 AI 服务；请先在右上角 AI 快捷抽屉或「策略演进」中配置 AI 服务，或点击使用本地策略规则推演');
  }

  if (!useLocal) {
    const preset = PROVIDER_PRESETS[aiConfig.provider] || PROVIDER_PRESETS.custom;
    if (preset.requiresApiKey && !aiConfig.apiKey) {
      throw new Error(`当前激活的 AI 服务（${aiConfig.name}）尚未填写 API Key`);
    }
  }

  const contextWindow = useLocal ? 1048576 : (aiConfig.contextWindow || 1048576);
  const reasoningEffort = useLocal ? 'off' : (aiConfig.reasoningEffort || 'auto');
  const maxRelatedCases = contextWindow >= 262144 ? 8 : (contextWindow >= 131072 ? 5 : 3);

  const analytics = db.getVerificationAnalytics();
  const activeTokens = [];
  if (activeChart.mode === 'liuyao' && activeChart.liuyao) {
    if (activeChart.liuyao.patterns?.isLiuchong) activeTokens.push('六冲');
    if (activeChart.liuyao.patterns?.isLiuhe) activeTokens.push('六合');
    if (activeChart.liuyao.patterns?.isStaticHexagram) activeTokens.push('静卦');
    if (activeChart.liuyao.sanhe?.length > 0) activeTokens.push('三合');
    if (activeChart.liuyao.diagnosis?.yongshen?.fromFushen) activeTokens.push('伏神');
    if (activeChart.liuyao.lines.some((l) => l.isXunkong)) activeTokens.push('空');
    if (activeChart.liuyao.lines.some((l) => l.isYuepo)) activeTokens.push('破');
  }
  const relatedCases = analytics.recentVerifiedCases
    .filter((c) => c.chartId !== activeChart.chartId
      && (c.outcome !== 'pending' || Boolean(c.actualEvent) || Boolean(c.userNotes) || (c.feedbackTags?.length > 0))
      && (c.categoryId === activeChart.category?.id || c.mode === activeChart.mode))
    .sort((a, b) => {
      const featureHits = (c) => {
        const hay = `${c.ruleSummary || ''} ${c.diagnosisSummary || ''} ${c.userNotes || ''} ${(c.feedbackTags || []).join(' ')}`;
        return activeTokens.reduce((acc, tok) => acc + (hay.includes(tok) ? 1 : 0), 0);
      };
      const score = (c) => (c.categoryId === activeChart.category?.id ? 3 : 0)
        + (c.mode === activeChart.mode ? 2 : 0)
        + featureHits(c)
        + (c.actualEvent ? 1 : 0);
      return score(b) - score(a);
    })
    .slice(0, maxRelatedCases);

  const { systemPrompt, messages, appliedGuidelines } = buildDirectReadingMessages(
    activeChart,
    activeStrategy,
    { history, followUpQuestion, relatedCases, contextWindow }
  );

  let replyText = '';
  let usage = null;
  let provider = 'local-rule';
  let model = 'classical-rule-engine';
  let usedFallback = false;

  if (useLocal) {
    usedFallback = true;
    replyText = buildLocalRuleInterpretation(activeChart, activeStrategy, { followUpQuestion, appliedGuidelines });
    if (stream && onDelta) {
      const chunkSize = 48;
      for (let i = 0; i < replyText.length; i += chunkSize) {
        if (signal?.aborted) {
          throw new DOMException('AI 流式生成已中止', 'AbortError');
        }
        onDelta(replyText.slice(i, i + chunkSize));
      }
    }
  } else {
    const res = stream
      ? await streamAiCompletion(aiConfig, {
        systemPrompt,
        messages,
        reasoningEffort,
        onDelta,
        signal
      })
      : await callAiCompletion(aiConfig, {
        systemPrompt,
        messages,
        reasoningEffort,
        signal
      });
    replyText = res.text;
    usage = res.usage;
    provider = res.provider || aiConfig.provider;
    model = res.model || aiConfig.model;
  }

  if (signal?.aborted) {
    throw new DOMException('AI 流式生成已中止', 'AbortError');
  }

  const trimmedQuestion = String(followUpQuestion || '').trim();
  if (trimmedQuestion) {
    db.saveInterpretation({
      chartId: activeChart.chartId,
      role: 'user',
      content: trimmedQuestion,
      providerName: provider,
      model,
      strategyVersionId: activeStrategy?.id ?? null
    });
  }

  const savedAssistant = db.saveInterpretation({
    chartId: activeChart.chartId,
    role: 'assistant',
    content: replyText,
    providerName: provider,
    model,
    strategyVersionId: activeStrategy?.id ?? null,
    promptSnapshot: JSON.stringify({
      systemPrompt,
      messageCount: messages.length,
      relatedCaseCount: relatedCases.length,
      contextWindow,
      reasoningEffort,
      appliedGuidelineIds: appliedGuidelines.map((g) => g.id)
    }),
    usage
  });

  return {
    chartId: activeChart.chartId,
    interpretation: savedAssistant,
    provider,
    model,
    contextWindow,
    reasoningEffort,
    latencyMs: Date.now() - startedAt,
    strategyVersion: activeStrategy
      ? { id: activeStrategy.id, version: activeStrategy.version, name: activeStrategy.name }
      : null,
    usedFallback,
    history: db.listInterpretations(activeChart.chartId)
  };
}
