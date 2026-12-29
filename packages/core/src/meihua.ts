import { LINE_META } from './casting';
import ganzhiRulesData from './data/ganzhi-rules.json';
import hexagramsData from './data/hexagrams.json';
import trigramsData from './data/trigrams.json';
import { MEIHUA_FORBIDDEN_TERM_RE } from './strategy';
import type {
  CalendarInfo,
  EvidenceItem,
  FiveElement,
  GanzhiRulesData,
  HexagramData,
  LineValue,
  MeihuaAnalysis,
  MeihuaOptions,
  MeihuaWeightsConfig,
  SeasonalStage,
  TiYongJudgment,
  TiYongRelationName,
  TrigramData,
  TrigramImagery
} from './types';

const TRIGRAMS = trigramsData as unknown as TrigramData[];
const HEXAGRAMS = hexagramsData as unknown as HexagramData[];
const GANZHI = ganzhiRulesData as unknown as GanzhiRulesData;

const TRIGRAM_BY_BINARY = new Map<string, TrigramData>(TRIGRAMS.map((t) => [t.binary, t]));
const HEX_BY_BINARY = new Map<string, HexagramData>(HEXAGRAMS.map((h) => [h.binary, h]));
const GENERATES = GANZHI.wuxing.generates;
const CONTROLS = GANZHI.wuxing.controls;

const ELEMENT_MONTHS: Record<FiveElement, string> = {
  木: '春（寅、卯月日）',
  火: '夏（巳、午月日）',
  土: '四季末（辰、戌、丑、未月日）',
  金: '秋（申、酉月日）',
  水: '冬（亥、子月日）'
};

/**
 * 评定体卦五行与作用卦（本用/互卦/变用）五行之间的梅花体用生克层级。
 *
 * @param tiElement 体卦五行
 * @param otherElement 作用卦五行
 * @returns 生克关系、吉凶层级与传统断义
 */
function judgeTiYong(tiElement: FiveElement, otherElement: FiveElement): TiYongJudgment {
  if (GENERATES[otherElement] === tiElement) {
    return { relation: '用生体', level: '大吉', tone: 'good', meaning: '进益之喜、得人相助、事半功倍' };
  }
  if (otherElement === tiElement) {
    return { relation: '体用比和', level: '次吉', tone: 'good', meaning: '百事顺遂、契合平稳、志同道合' };
  }
  if (CONTROLS[tiElement] === otherElement) {
    return { relation: '体克用', level: '小吉（可成）', tone: 'neutral', meaning: '诸事可成，但须主动投入精力、节奏略缓' };
  }
  if (GENERATES[tiElement] === otherElement) {
    return { relation: '体生用', level: '小凶（耗泄）', tone: 'warn', meaning: '耗失泄气之患、劳心破费、付出多回报迟' };
  }
  return { relation: '用克体', level: '大凶', tone: 'danger', meaning: '诸事受阻、外部压制或灾患相侵、宜避不宜强进' };
}

/**
 * 提取单经卦的精炼万物类象摘要（源自 trigrams.json / 《梅花易数·八卦万物属类》）。
 *
 * @param trigram trigrams.json 中的经卦对象
 * @param role 经卦在梅花盘中的角色（体卦/本用/下互/上互/变用）
 * @returns 类象卡片对象
 */
function pickTrigramImagery(trigram: TrigramData, role: string): TrigramImagery {
  return {
    role,
    name: trigram.name,
    symbol: trigram.symbol,
    nature: trigram.nature,
    element: trigram.element,
    xiantianNumber: trigram.xiantianNumber,
    houtianNumber: trigram.houtianNumber,
    directionHoutian: trigram.directionHoutian,
    directionXiantian: trigram.directionXiantian,
    family: trigram.family,
    body: trigram.body,
    colors: trigram.colors,
    animals: trigram.animals,
    objects: trigram.objects,
    personality: trigram.personality
  };
}

const DEFAULT_MEIHUA_WEIGHTS: MeihuaWeightsConfig = {
  outcomeWeight: 1.6,
  processWeight: 1.0,
  seasonalQiWeight: 1.2,
  useExternalOmen: true,
  includeCuoZong: true
};

const RELATION_VALENCE: Record<TiYongRelationName, number> = {
  用生体: 2.0,
  体用比和: 1.5,
  体克用: 0.6,
  体生用: -1.0,
  用克体: -2.0
};

/**
 * 梅花易数独立排盘与解卦引擎（严格遵循《梅花易数》先天体用、互变、四季卦气与万物类象体系）。
 * 完整支持：体用确立、乾坤无互互其变卦、本互变三段生克、四季月令卦气旺衰、万物类象与先天数应期。
 *
 * @param lineValues 长度为 6 的自下而上爻值数组（6/7/8/9）
 * @param calendarInfo buildCalendarInfo() 输出的历法对象
 * @param options 附加选项（externalOmen, strategyConfig）
 * @returns 梅花易数完整独立排盘与解卦对象
 */
export function analyzeMeihua(
  lineValues: LineValue[],
  calendarInfo: CalendarInfo,
  options: MeihuaOptions = {}
): MeihuaAnalysis {
  const mw: MeihuaWeightsConfig = { ...DEFAULT_MEIHUA_WEIGHTS, ...(options.strategyConfig?.meihuaWeights || {}) };
  const aiStyle = options.strategyConfig?.aiReadingStyle;
  const directness = aiStyle?.directness || 'balanced';
  const appliedGuidelines = (aiStyle?.customGuidelines || [])
    .filter((g) => g && g.rule && (!g.scope || g.scope === 'all' || g.scope === 'meihua')
      && !MEIHUA_FORBIDDEN_TERM_RE.test(g.rule));
  const benBinary = lineValues.map((v) => LINE_META[v].bit).join('');
  const bianBinary = lineValues.map((v) => LINE_META[v].changedBit).join('');
  const movingPositions: number[] = [];
  for (let i = 0; i < 6; i++) {
    if (LINE_META[lineValues[i]].isMoving) movingPositions.push(i + 1);
  }

  const benHex = HEX_BY_BINARY.get(benBinary)!;
  const bianHex = movingPositions.length > 0 ? HEX_BY_BINARY.get(bianBinary)! : null;
  const primaryMovingLine = movingPositions[0] ?? null;

  const movingInLower = primaryMovingLine !== null && primaryMovingLine <= 3;
  const tiPosition: 'upper' | 'lower' = primaryMovingLine === null ? 'lower' : (movingInLower ? 'upper' : 'lower');
  const yongPosition: 'upper' | 'lower' = tiPosition === 'upper' ? 'lower' : 'upper';

  const benLowerTri = TRIGRAM_BY_BINARY.get(benBinary.slice(0, 3))!;
  const benUpperTri = TRIGRAM_BY_BINARY.get(benBinary.slice(3, 6))!;
  const tiTrigram = tiPosition === 'upper' ? benUpperTri : benLowerTri;
  const benYongTrigram = yongPosition === 'upper' ? benUpperTri : benLowerTri;

  const bianLowerTri = bianHex ? TRIGRAM_BY_BINARY.get(bianBinary.slice(0, 3))! : benLowerTri;
  const bianUpperTri = bianHex ? TRIGRAM_BY_BINARY.get(bianBinary.slice(3, 6))! : benUpperTri;
  const bianYongTrigram = yongPosition === 'upper' ? bianUpperTri : bianLowerTri;

  const isQianOrKun = benBinary === '111111' || benBinary === '000000';
  const huFromChanged = isQianOrKun && Boolean(bianHex);
  const huSourceBinary = huFromChanged ? bianBinary : benBinary;
  const huLowerTri = TRIGRAM_BY_BINARY.get(huSourceBinary.slice(1, 4))!;
  const huUpperTri = TRIGRAM_BY_BINARY.get(huSourceBinary.slice(2, 5))!;
  const huHex = HEX_BY_BINARY.get(`${huLowerTri.binary}${huUpperTri.binary}`)!;
  const standardHuHex = HEX_BY_BINARY.get(`${benBinary.slice(1, 4)}${benBinary.slice(2, 5)}`)!;
  const huNote = huFromChanged
    ? `依《梅花易数》“乾坤无互，互其变卦”古法，本卦《${benHex.fullName}》纯乾/纯坤，故改取变卦《${bianHex!.fullName}》之二三四爻为下互（${huLowerTri.name}）、三四五爻为上互（${huUpperTri.name}），得互卦《${huHex.fullName}》。`
    : `取本卦二三四爻为下互（${huLowerTri.name}${huLowerTri.symbol}）、三四五爻为上互（${huUpperTri.name}${huUpperTri.symbol}），得互卦《${huHex.fullName}》。`;

  const cuoBinary = [...benBinary].map((b) => (b === '1' ? '0' : '1')).join('');
  const zongBinary = [...benBinary].reverse().join('');
  const cuoHex = HEX_BY_BINARY.get(cuoBinary)!;
  const zongHex = HEX_BY_BINARY.get(zongBinary)!;

  const benRel = judgeTiYong(tiTrigram.element, benYongTrigram.element);
  const huLowerRel = judgeTiYong(tiTrigram.element, huLowerTri.element);
  const huUpperRel = judgeTiYong(tiTrigram.element, huUpperTri.element);
  const bianRel = judgeTiYong(tiTrigram.element, bianYongTrigram.element);

  const seasonalByElement = {} as Record<FiveElement, SeasonalStage>;
  for (const stage of ['旺', '相', '休', '囚', '死'] as const) {
    seasonalByElement[calendarInfo.seasonalStrength[stage]] = stage;
  }
  const tiStrength = seasonalByElement[tiTrigram.element];
  const benYongStrength = seasonalByElement[benYongTrigram.element];
  const bianYongStrength = seasonalByElement[bianYongTrigram.element];
  const tiIsProsperous = tiStrength === '旺' || tiStrength === '相';
  const bianYongIsProsperous = bianYongStrength === '旺' || bianYongStrength === '相';

  const stageRelations = [benRel, huLowerRel, huUpperRel, bianRel];
  let tiPartyCount = 0;
  let yongPartyCount = 0;
  let controlCount = 0;
  for (const rel of stageRelations) {
    if (rel.relation === '用生体' || rel.relation === '体用比和') tiPartyCount += 1;
    else if (rel.relation === '用克体' || rel.relation === '体生用') yongPartyCount += 1;
    else controlCount += 1;
  }
  const partyVerdict = tiPartyCount > yongPartyCount
    ? '体党占优'
    : (yongPartyCount > tiPartyCount ? '用党偏重' : '体用均衡');
  const partyBalance = {
    tiPartyCount,
    yongPartyCount,
    controlCount,
    verdict: partyVerdict,
    note: `本用/下互/上互/变用四象中：助体（生比）${tiPartyCount} 象，耗克体（泄克）${yongPartyCount} 象，体克用 ${controlCount} 象 → ${partyVerdict}。`
  };

  let seasonalModifierNote: string;
  if (tiIsProsperous && bianRel.relation === '用克体') {
    seasonalModifierNote = bianYongIsProsperous
      ? `体卦${tiTrigram.name}（${tiTrigram.element}）当${calendarInfo.monthBranch}月处「${tiStrength}」位得令有力，变用${bianYongTrigram.name}（${bianYongTrigram.element}）亦处「${bianYongStrength}」位当令不弱，体用俱旺、势均力敌，虽变用克体亦难轻取，须防正面交锋之拉锯。`
      : `体卦${tiTrigram.name}（${tiTrigram.element}）当${calendarInfo.monthBranch}月处「${tiStrength}」位得令有力，而变用${bianYongTrigram.name}（${bianYongTrigram.element}）处「${bianYongStrength}」失令偏弱，正合“体旺用衰，虽克无妨”。`;
  } else if (!tiIsProsperous && (bianRel.relation === '用克体' || bianRel.relation === '体生用')) {
    seasonalModifierNote = bianYongIsProsperous && bianRel.relation === '用克体'
      ? `体卦${tiTrigram.name}（${tiTrigram.element}）处「${tiStrength}」位失令，而变用${bianYongTrigram.name}（${bianYongTrigram.element}）处「${bianYongStrength}」当令克体，“体衰用旺”凶势尤重，务必避锋退守。`
      : `体卦${tiTrigram.name}（${tiTrigram.element}）当${calendarInfo.monthBranch}月处「${tiStrength}」位失令偏弱，兼逢结局${bianRel.relation}，“体衰忌克泄”，宜守不宜强攻。`;
  } else if (tiIsProsperous && (bianRel.relation === '用生体' || bianRel.relation === '体用比和')) {
    seasonalModifierNote = !bianYongIsProsperous && bianRel.relation === '用生体'
      ? `体卦${tiTrigram.name}（${tiTrigram.element}）值${calendarInfo.monthBranch}月「${tiStrength}」气得令，惜变用${bianYongTrigram.name}（${bianYongStrength}）暂弱生扶略缓，待「${bianYongTrigram.element}」旺相之期得助更显。`
      : `体卦${tiTrigram.name}（${tiTrigram.element}）值${calendarInfo.monthBranch}月「${tiStrength}」气，又得结局${bianRel.relation}，卦气充盈、顺势乘旺。`;
  } else {
    seasonalModifierNote = `当前节气月令为${calendarInfo.monthBranch}月（${calendarInfo.seasonalStrength.season}令），体卦${tiTrigram.name}（${tiTrigram.element}）处「${tiStrength}」，本用${benYongTrigram.name}（${benYongTrigram.element}）处「${benYongStrength}」，变用${bianYongTrigram.name}（${bianYongTrigram.element}）处「${bianYongStrength}」。`;
  }

  const baseNumber = benUpperTri.xiantianNumber + benLowerTri.xiantianNumber;
  const fullNumber = baseNumber
    + huUpperTri.xiantianNumber + huLowerTri.xiantianNumber
    + bianUpperTri.xiantianNumber + bianLowerTri.xiantianNumber;
  const outcomeGood = bianRel.relation === '用生体' || bianRel.relation === '体用比和' || bianRel.relation === '体克用';
  const yingqiElement = outcomeGood
    ? (bianRel.relation === '体克用' ? tiTrigram.element : bianYongTrigram.element)
    : bianYongTrigram.element;

  const yingqi = {
    elementTiming: outcomeGood
      ? `吉应优先留意「${yingqiElement}」当旺或生体之期（${ELEMENT_MONTHS[yingqiElement]}，或对应地支日时）`
      : `阻滞/压力显象多在「${yingqiElement}」当旺之期（${ELEMENT_MONTHS[yingqiElement]}），宜避其锋芒，待生体之「${GANZHI.wuxing.generatedBy[tiTrigram.element]}」旺期化解`,
    baseXiantianSum: baseNumber,
    fullXiantianSum: fullNumber,
    paceAdjustments: {
      fast: { label: '行/动急（数减半）', value: Math.max(1, Math.round((baseNumber / 2) * 10) / 10), note: '问占时在行走、行动中或事态紧迫，按基准数折半计期' },
      normal: { label: '坐/常态（按本数）', value: baseNumber, note: '问占时处于常态坐立，按本卦上下先天数之和计期' },
      slow: { label: '卧/静滞（数加倍）', value: baseNumber * 2, note: '问占时处于静卧、停滞或见艮坤重土，按基准数加倍计期' }
    },
    unitNote: '具体时间单位（时/日/月/年）依事体自然周期判定：急事论时日，缓事论年月。'
  };

  const processAvg = (RELATION_VALENCE[huLowerRel.relation] + RELATION_VALENCE[huUpperRel.relation]) / 2;
  const seasonalDelta = (tiIsProsperous ? 0.8 : ((tiStrength === '死' || tiStrength === '囚') ? -0.8 : 0)) * mw.seasonalQiWeight;
  const bianModifier = bianRel.relation === '用克体' && !bianYongIsProsperous
    ? 0.45 * mw.seasonalQiWeight
    : (bianRel.relation === '用克体' && !tiIsProsperous && bianYongIsProsperous ? -0.45 * mw.seasonalQiWeight : 0);
  const partyDelta = (tiPartyCount - yongPartyCount) * 0.35;
  const stageBalance = RELATION_VALENCE[benRel.relation] * 0.8
    + processAvg * mw.processWeight
    + RELATION_VALENCE[bianRel.relation] * mw.outcomeWeight
    + seasonalDelta
    + bianModifier
    + partyDelta;

  let trend: string;
  if (bianRel.relation === '用生体' || bianRel.relation === '体用比和') {
    if (processAvg < -1.0 && mw.processWeight >= 1.4) {
      trend = '中段多阻·终局仍得相助';
    } else if (benRel.relation === '用克体' || benRel.relation === '体生用') {
      trend = '先难后易·终局得助';
    } else {
      trend = '顺遂偏吉·归宿圆满';
    }
  } else if (bianRel.relation === '体克用') {
    if (processAvg < -1.0 && mw.processWeight >= 1.4) {
      trend = '中段波折·主动克阻方成';
    } else if (directness === 'cautious' && stageBalance < 0.5) {
      trend = '费力可成·须慎防中段耗阻';
    } else {
      trend = tiIsProsperous ? '主动可成·劳有所获' : '费力可成·须蓄势而为';
    }
  } else if (bianRel.relation === '体生用') {
    trend = benRel.relation === '用生体' || benRel.relation === '体用比和'
      ? '先顺后耗·慎防虎头蛇尾'
      : '耗泄偏多·宜控成本止损';
  } else if (tiIsProsperous && mw.seasonalQiWeight >= 1.5 && stageBalance > -1.0) {
    trend = '体旺抗克·尚可周旋化解';
  } else {
    trend = tiIsProsperous ? '结局遇阻·体旺尚可周旋' : '外压克体·宜避锋守成';
  }

  const evidenceEntries: Array<{ priority: number; order: number; item: EvidenceItem }> = [
    {
      priority: 1000,
      order: 0,
      item: {
        title: `体用确立：${tiPosition === 'upper' ? '上体下用' : '下体上用'}（第${primaryMovingLine ?? '无'}爻动）`,
        detail: `体卦为「${tiTrigram.name}${tiTrigram.symbol}·${tiTrigram.element}」（代表问占主体），用卦为「${benYongTrigram.name}${benYongTrigram.symbol}·${benYongTrigram.element}」（代表所测之事与客体）。${movingPositions.length > 1 ? `注：本盘有 ${movingPositions.length} 个动爻，梅花体用依首动爻第${primaryMovingLine}爻定体用。` : ''}`,
        source: '《梅花易数·体用总诀》',
        impact: 'neutral',
        highlightLines: primaryMovingLine ? [primaryMovingLine] : [1, 2, 3, 4, 5, 6]
      }
    },
    {
      priority: 720,
      order: 1,
      item: {
        title: `本卦（起始当下）：${benRel.relation} · ${benRel.level}`,
        detail: `本卦《${benHex.fullName}》，体${tiTrigram.element}对本用${benYongTrigram.element}呈「${benRel.relation}」——${benRel.meaning}。`,
        source: '《梅花易数·体用生克篇》',
        impact: benRel.tone === 'good' ? 'positive' : benRel.tone === 'danger' || benRel.tone === 'warn' ? 'negative' : 'neutral',
        highlightLines: yongPosition === 'lower' ? [1, 2, 3] : [4, 5, 6]
      }
    },
    {
      priority: Math.round(700 * mw.processWeight),
      order: 2,
      item: {
        title: `互卦（中段演变）：《${huHex.fullName}》${huFromChanged ? '（乾坤互变）' : ''}`,
        detail: `${huNote} 下互${huLowerTri.name}（${huLowerTri.element}）对体「${huLowerRel.relation}（${huLowerRel.level}）」，上互${huUpperTri.name}（${huUpperTri.element}）对体「${huUpperRel.relation}（${huUpperRel.level}）」。`,
        source: '《梅花易数·互卦起例》',
        impact: (huLowerRel.tone === 'good' && huUpperRel.tone !== 'danger') || (huUpperRel.tone === 'good' && huLowerRel.tone !== 'danger')
          ? 'positive'
          : (huLowerRel.tone === 'danger' || huUpperRel.tone === 'danger') ? 'negative' : 'neutral',
        highlightLines: [2, 3, 4, 5]
      }
    },
    {
      priority: Math.round(560 * mw.outcomeWeight),
      order: 3,
      item: {
        title: `变卦（最终结局，权重最高）：${bianRel.relation} · ${bianRel.level}`,
        detail: `${bianHex ? `变卦《${bianHex.fullName}》，变用为「${bianYongTrigram.name}${bianYongTrigram.symbol}·${bianYongTrigram.element}」` : '静卦无变，仍观本用'}，与体卦${tiTrigram.element}呈「${bianRel.relation}」——${bianRel.meaning}。`,
        source: '《梅花易数·体用总诀》',
        impact: bianRel.tone === 'good' ? 'positive' : bianRel.tone === 'danger' || bianRel.tone === 'warn' ? 'negative' : 'neutral',
        highlightLines: primaryMovingLine ? [primaryMovingLine] : [1, 2, 3, 4, 5, 6]
      }
    },
    {
      priority: Math.round(620 * mw.seasonalQiWeight),
      order: 4,
      item: {
        title: `四季卦气修正（${calendarInfo.monthBranch}月${calendarInfo.seasonalStrength.season}令）`,
        detail: seasonalModifierNote,
        source: '《梅花易数·卦气旺衰》',
        impact: tiIsProsperous ? 'positive' : 'warn',
        highlightLines: tiPosition === 'lower' ? [1, 2, 3] : [4, 5, 6]
      }
    }
  ];

  const externalOmen = options.externalOmen ? String(options.externalOmen).trim() : '';
  let externalOmenNote: string;
  if (!mw.useExternalOmen) {
    externalOmenNote = '当前策略未启用外应辅参，本推演纯依本/互/变卦象与四季卦气研判。';
  } else if (externalOmen) {
    externalOmenNote = `用户实录外应：「${externalOmen}」——可结合十应法（声色、方位、动静人物）与体卦五行生克互参印证。`;
    evidenceEntries.push({
      priority: 640,
      order: evidenceEntries.length,
      item: {
        title: '现场外应参验（十应法）',
        detail: externalOmenNote,
        source: '《梅花易数·三要灵应篇》',
        impact: 'neutral',
        highlightLines: [1, 2, 3, 4, 5, 6]
      }
    });
  } else {
    externalOmenNote = '未录入现场外应，本推演纯依本/互/变卦象与四季卦气而断，绝不凭空杜撰外应。';
  }

  if (mw.includeCuoZong) {
    evidenceEntries.push({
      priority: 520,
      order: evidenceEntries.length,
      item: {
        title: `错综旁通：错《${cuoHex.fullName}》 / 综《${zongHex.fullName}》`,
        detail: `反面警示观错卦《${cuoHex.fullName}》，换位体察观综卦《${zongHex.fullName}》${zongHex.number === benHex.number ? '（覆卦仍为本卦，首尾对称）' : ''}。`,
        source: '《梅花易数·观梅占例》',
        impact: 'neutral',
        highlightLines: [1, 2, 3, 4, 5, 6]
      }
    });
  }

  evidenceEntries.push({
    priority: 660,
    order: evidenceEntries.length,
    item: {
      title: `体党/用党众寡：${partyVerdict}（助体 ${tiPartyCount} : 耗克 ${yongPartyCount}）`,
      detail: partyBalance.note,
      source: '《梅花易数·体用总诀》',
      impact: tiPartyCount > yongPartyCount ? 'positive' : (yongPartyCount > tiPartyCount ? 'negative' : 'neutral'),
      highlightLines: [1, 2, 3, 4, 5, 6]
    }
  });

  const weightsCustomized = mw.outcomeWeight !== 1.6 || mw.processWeight !== 1.0 || mw.seasonalQiWeight !== 1.2;
  const evidenceChain = (weightsCustomized
    ? [...evidenceEntries].sort((a, b) => (b.priority - a.priority) || (a.order - b.order))
    : evidenceEntries
  ).map((e) => e.item);

  const summary = `本卦《${benHex.fullName}》${bianHex ? `变《${bianHex.fullName}》` : '（静卦）'}，以${tiTrigram.name}（${tiTrigram.element}）为体、${benYongTrigram.name}（${benYongTrigram.element}）为用。起始「${benRel.relation}（${benRel.level}）」，中段互卦《${huHex.fullName}》见「${huLowerRel.relation}/${huUpperRel.relation}」，归宿变卦「${bianRel.relation}（${bianRel.level}）」。${seasonalModifierNote}`;

  return {
    ruleIsolationNote: '遵循《梅花易数》先天体用体系（本/互/变 + 四季卦气 + 万物类象）。',
    movingLine: primaryMovingLine,
    movingPositions,
    tiPosition,
    yongPosition,
    tiTrigram: pickTrigramImagery(tiTrigram, '体卦（主体）'),
    benYongTrigram: pickTrigramImagery(benYongTrigram, '本用（起始）'),
    huLowerTrigram: pickTrigramImagery(huLowerTri, '下互（过程前段）'),
    huUpperTrigram: pickTrigramImagery(huUpperTri, '上互（过程后段）'),
    bianYongTrigram: pickTrigramImagery(bianYongTrigram, '变用（最终结局）'),
    huFromChanged,
    huNote,
    huHexagram: { number: huHex.number, name: huHex.name, fullName: huHex.fullName, unicode: huHex.unicode, binary: huHex.binary },
    standardHuHexagram: { number: standardHuHex.number, name: standardHuHex.name, fullName: standardHuHex.fullName, unicode: standardHuHex.unicode, binary: standardHuHex.binary },
    cuoHexagram: { number: cuoHex.number, name: cuoHex.name, fullName: cuoHex.fullName, unicode: cuoHex.unicode, binary: cuoHex.binary },
    zongHexagram: { number: zongHex.number, name: zongHex.name, fullName: zongHex.fullName, unicode: zongHex.unicode, binary: zongHex.binary },
    stages: {
      start: { label: '本卦（起始当下）', hexagram: benHex.fullName, targetTrigram: benYongTrigram.name, targetElement: benYongTrigram.element, ...benRel },
      processLower: { label: '下互（演变前段）', hexagram: huHex.fullName, targetTrigram: huLowerTri.name, targetElement: huLowerTri.element, ...huLowerRel },
      processUpper: { label: '上互（演变后段）', hexagram: huHex.fullName, targetTrigram: huUpperTri.name, targetElement: huUpperTri.element, ...huUpperRel },
      outcome: { label: '变卦（最终结局）', hexagram: bianHex ? bianHex.fullName : benHex.fullName, targetTrigram: bianYongTrigram.name, targetElement: bianYongTrigram.element, ...bianRel }
    },
    seasonalQi: {
      monthBranch: calendarInfo.monthBranch,
      season: calendarInfo.seasonalStrength.season,
      tiStrength,
      benYongStrength,
      bianYongStrength,
      tiIsProsperous,
      bianYongIsProsperous,
      note: seasonalModifierNote
    },
    partyBalance,
    yingqi,
    externalOmen: externalOmen || null,
    externalOmenNote,
    diagnosis: {
      trend,
      summary,
      evidenceChain,
      appliedWeights: mw,
      appliedGuidelines,
      classicalCitations: [
        { text: '体用之诀，以静卦为体，动卦为用；用生体、比和则吉，体生用、用克体则凶。', source: '《梅花易数·体用总诀》' },
        { text: '乾坤无互，互其变卦。', source: '《梅花易数·互卦起例》' },
        { text: '体卦宜旺不宜衰，体旺则克亦无妨，体衰则克之必凶。', source: '《梅花易数·卦气旺衰》' }
      ],
      decisionBoundary: '【文化研习与理性边界】梅花易数重在以象数启发视角与把握进退节奏，不构成宿命定论或专业医疗、法律、投资建议；请结合客观现实理性判断。'
    }
  };
}
