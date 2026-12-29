import { LINE_META } from './casting';
import hexagramsData from './data/hexagrams.json';
import trigramsData from './data/trigrams.json';
import { MEIHUA_FORBIDDEN_TERM_RE } from './strategy';
import type {
  ClassicalCitation,
  EvidenceItem,
  HexagramData,
  LineValue,
  StrategyConfig,
  TrigramData,
  ZhouyiAnalysis,
  ZhouyiPositionAnalysis,
  ZhouyiStrategyConfig,
  ZhouyiTextEntry
} from './types';

const HEXAGRAMS = hexagramsData as unknown as HexagramData[];
const TRIGRAMS = trigramsData as unknown as TrigramData[];

const HEX_BY_BINARY = new Map<string, HexagramData>(HEXAGRAMS.map((h) => [h.binary, h]));
const TRIGRAM_BY_NAME = new Map<string, TrigramData>(TRIGRAMS.map((t) => [t.name, t]));

const DEFAULT_ZHOUYI_STRATEGY: ZhouyiStrategyConfig = {
  includeMutualAndOpposite: true,
  emphasizeXiangzhuan: true,
  gaodaoModernContext: true
};

/**
 * Compute per-line positional analysis (当位/得中/正应/承乘) for any 6-line hexagram.
 *
 * @param hex Target hexagram data.
 * @returns Six positional analysis entries ordered from line 1 (初爻) to line 6 (上爻).
 */
function computePositionAnalysis(hex: HexagramData): ZhouyiPositionAnalysis[] {
  return [...hex.binary].map((bit, idx) => {
    const pos = idx + 1;
    const isYang = bit === '1';
    const dangwei = (pos % 2 === 1) === isYang;
    const dezhong = pos === 2 || pos === 5;
    const partnerPos = pos <= 3 ? pos + 3 : pos - 3;
    const zhengying = hex.binary[partnerPos - 1] !== bit;
    let chengCheng = '比和';
    if (!isYang && idx > 0 && hex.binary[idx - 1] === '1') chengCheng = '柔乘刚';
    else if (!isYang && idx < 5 && hex.binary[idx + 1] === '1') chengCheng = '阴承阳';
    else if (isYang && idx < 5 && hex.binary[idx + 1] === '0') chengCheng = '阳临阴';
    return {
      position: pos,
      label: hex.lines[idx].label,
      yinYang: isYang ? '阳' : '阴',
      dangwei,
      dezhong,
      zhengying,
      partnerPosition: partnerPos,
      chengCheng
    };
  });
}

/**
 * 依据南宋朱熹《易学启蒙·考变占第四》0~6 爻变占七法，精准路由主占与辅占经传原文并结合策略配置生成古典解卦。
 *
 * @param lineValues 长度为 6 的自下而上爻值数组（6/7/8/9）
 * @param strategyConfig 可选策略配置（调控互错综展开、象传侧重与高岛切事指引）
 * @returns 周易古筮变占规则、主辅经传原文、五卦脉络与结构化古典解卦
 */
export function analyzeZhouyi(
  lineValues: LineValue[],
  strategyConfig: Partial<StrategyConfig> | null = null
): ZhouyiAnalysis {
  const zs: ZhouyiStrategyConfig = { ...DEFAULT_ZHOUYI_STRATEGY, ...(strategyConfig?.zhouyiStrategy || {}) };
  const aiStyle = strategyConfig?.aiReadingStyle;
  const appliedGuidelines = (aiStyle?.customGuidelines || [])
    .filter((g) => g?.rule && (!g.scope || g.scope === 'all' || g.scope === 'zhouyi')
      && !MEIHUA_FORBIDDEN_TERM_RE.test(g.rule));
  const benBinary = lineValues.map((v) => LINE_META[v].bit).join('');
  const bianBinary = lineValues.map((v) => LINE_META[v].changedBit).join('');
  const movingPositions: number[] = [];
  const staticPositions: number[] = [];
  for (let i = 0; i < 6; i++) {
    if (LINE_META[lineValues[i]].isMoving) movingPositions.push(i + 1);
    else staticPositions.push(i + 1);
  }

  const benHex = HEX_BY_BINARY.get(benBinary)!;
  const bianHex = movingPositions.length > 0 ? HEX_BY_BINARY.get(bianBinary)! : null;
  const huHex = HEX_BY_BINARY.get(`${benBinary.slice(1, 4)}${benBinary.slice(2, 5)}`)!;
  const cuoHex = HEX_BY_BINARY.get([...benBinary].map((b) => (b === '1' ? '0' : '1')).join(''))!;
  const zongHex = HEX_BY_BINARY.get([...benBinary].reverse().join(''))!;

  const movingCount = movingPositions.length;
  let ruleName: string;
  let ruleQuote: string;
  let ruleExplanation: string;
  let isFirstTen: boolean | null = null;
  const primaryTexts: ZhouyiTextEntry[] = [];
  const secondaryTexts: ZhouyiTextEntry[] = [];
  const focusPositions: number[] = [];

  const makeGuaciEntry = (hex: HexagramData, role: string): ZhouyiTextEntry => ({
    role,
    sourceType: 'guaci',
    hexagramNumber: hex.number,
    hexagramName: hex.fullName,
    unicode: hex.unicode,
    position: null,
    label: `${hex.fullName}·卦辞`,
    text: hex.guaci,
    tuanzhuan: hex.tuanzhuan,
    daxiang: hex.daxiang,
    plain: hex.guaciPlain
  });

  const makeYaociEntry = (hex: HexagramData, pos: number, role: string): ZhouyiTextEntry => {
    const lineObj = hex.lines[pos - 1];
    return {
      role,
      sourceType: 'yaoci',
      hexagramNumber: hex.number,
      hexagramName: hex.fullName,
      unicode: hex.unicode,
      position: pos,
      label: `${hex.fullName}·${lineObj.label}`,
      text: lineObj.yaoci,
      xiaoxiang: lineObj.xiaoxiang,
      plain: `${hex.fullName}第${pos}爻（${lineObj.label}）：「${lineObj.yaoci}」 ${lineObj.xiaoxiang}`
    };
  };

  if (movingCount === 0) {
    ruleName = '六爻皆不变（占本卦卦辞）';
    ruleQuote = '凡卦六爻皆不变，则占本卦彖辞，而以内卦为贞，外卦为悔。';
    ruleExplanation = `本卦《${benHex.fullName}》六爻安静，以内卦「${benHex.lowerTrigram}」为贞（己/始），外卦「${benHex.upperTrigram}」为悔（彼/终），直以本卦卦辞为主断，兼参彖传与大象传。`;
    primaryTexts.push(makeGuaciEntry(benHex, '主占·本卦卦辞'));
    focusPositions.push(1, 2, 3, 4, 5, 6);
  } else if (movingCount === 1) {
    const pos = movingPositions[0];
    ruleName = `一爻变（占本卦第${pos}爻爻辞）`;
    ruleQuote = '一爻变，则以本卦变爻辞占。';
    ruleExplanation = `本卦《${benHex.fullName}》唯第${pos}爻（${benHex.lines[pos - 1].label}）发动，专以此变爻爻辞与小象为主断，兼参本卦大旨与之卦《${bianHex!.fullName}》趋势。`;
    primaryTexts.push(makeYaociEntry(benHex, pos, '主占·本卦变爻'));
    secondaryTexts.push(makeGuaciEntry(benHex, '辅参·本卦卦辞'));
    secondaryTexts.push(makeGuaciEntry(bianHex!, '辅参·之卦大势'));
    focusPositions.push(pos);
  } else if (movingCount === 2) {
    const [lowPos, highPos] = movingPositions;
    ruleName = `二爻变（占本卦二变爻，以上爻第${highPos}爻为主）`;
    ruleQuote = '二爻变，则以本卦二变爻辞占，仍以上爻为主。';
    ruleExplanation = `本卦《${benHex.fullName}》第${lowPos}、${highPos}两爻并动，依朱熹定法以位较高之第${highPos}爻（${benHex.lines[highPos - 1].label}）为主占，第${lowPos}爻（${benHex.lines[lowPos - 1].label}）为辅占。`;
    primaryTexts.push(makeYaociEntry(benHex, highPos, '主占·上位变爻'));
    secondaryTexts.push(makeYaociEntry(benHex, lowPos, '辅占·下位变爻'));
    focusPositions.push(highPos, lowPos);
  } else if (movingCount === 3) {
    isFirstTen = !movingPositions.includes(1);
    ruleName = isFirstTen
      ? '三爻变·前十卦（初爻不变，主贞·本卦为主）'
      : '三爻变·后十卦（初爻变动，主悔·之卦为主）';
    ruleQuote = '三爻变，则占本卦及之卦之彖辞，而以本卦为贞，之卦为悔；前十卦主贞，后十卦主悔。';
    ruleExplanation = isFirstTen
      ? `本卦第${movingPositions.join('、')}爻变，初爻安静未变，属二十变卦中「前十卦」，故以本卦《${benHex.fullName}》（贞）卦辞为主，之卦《${bianHex!.fullName}》（悔）卦辞为辅。`
      : `本卦第${movingPositions.join('、')}爻变，初爻已发动，属二十变卦中「后十卦」，故以之卦《${bianHex!.fullName}》（悔）卦辞为主，本卦《${benHex.fullName}》（贞）卦辞为辅。`;
    if (isFirstTen) {
      primaryTexts.push(makeGuaciEntry(benHex, '主占·本卦（贞）'));
      secondaryTexts.push(makeGuaciEntry(bianHex!, '辅占·之卦（悔）'));
    } else {
      primaryTexts.push(makeGuaciEntry(bianHex!, '主占·之卦（悔）'));
      secondaryTexts.push(makeGuaciEntry(benHex, '辅占·本卦（贞）'));
    }
    focusPositions.push(...movingPositions);
  } else if (movingCount === 4) {
    const [lowStatic, highStatic] = staticPositions;
    ruleName = `四爻变（占之卦二不变爻，以下爻第${lowStatic}爻为主）`;
    ruleQuote = '四爻变，则以之卦二不变爻占，仍以下爻为主。';
    ruleExplanation = `本卦四爻皆变，变势已成，依古法改看之卦《${bianHex!.fullName}》中两个不变爻（第${lowStatic}、${highStatic}爻），且以位较低之第${lowStatic}爻（${bianHex!.lines[lowStatic - 1].label}）为主占。`;
    primaryTexts.push(makeYaociEntry(bianHex!, lowStatic, '主占·之卦下位不变爻'));
    secondaryTexts.push(makeYaociEntry(bianHex!, highStatic, '辅占·之卦上位不变爻'));
    focusPositions.push(lowStatic, highStatic);
  } else if (movingCount === 5) {
    const onlyStatic = staticPositions[0];
    ruleName = `五爻变（占之卦唯一不变爻第${onlyStatic}爻）`;
    ruleQuote = '五爻变，则以之卦不变爻占。';
    ruleExplanation = `本卦五爻齐动，唯第${onlyStatic}爻未变，故以之卦《${bianHex!.fullName}》第${onlyStatic}爻（${bianHex!.lines[onlyStatic - 1].label}）爻辞为主断。`;
    primaryTexts.push(makeYaociEntry(bianHex!, onlyStatic, '主占·之卦唯一不变爻'));
    secondaryTexts.push(makeGuaciEntry(bianHex!, '辅参·之卦卦辞'));
    focusPositions.push(onlyStatic);
  } else {
    ruleQuote = '六爻皆变，则乾、坤占二用，余卦占之卦彖辞。';
    if ((benHex.number === 1 || benHex.number === 2) && benHex.yongLine) {
      const yong = benHex.yongLine;
      ruleName = `六爻皆变（${benHex.name}卦占${yong.label}）`;
      ruleExplanation = `纯${benHex.name}六爻全变，依《周易》特例专占本卦「${yong.label}」辞，兼参之卦《${bianHex!.fullName}》大旨。`;
      primaryTexts.push({
        role: `主占·${benHex.name}卦${yong.label}`,
        sourceType: 'yong',
        hexagramNumber: benHex.number,
        hexagramName: benHex.fullName,
        unicode: benHex.unicode,
        position: null,
        label: `${benHex.fullName}·${yong.label}`,
        text: yong.yaoci,
        xiaoxiang: yong.xiaoxiang,
        plain: `${benHex.fullName}${yong.label}：「${yong.yaoci}」 ${yong.xiaoxiang}`
      });
      secondaryTexts.push(makeGuaciEntry(bianHex!, '辅参·之卦卦辞'));
    } else {
      ruleName = `六爻皆变（占之卦《${bianHex!.fullName}》卦辞）`;
      ruleExplanation = `本卦《${benHex.fullName}》六爻全变而化为《${bianHex!.fullName}》（非乾坤二卦），依古法直占之卦《${bianHex!.fullName}》卦辞与彖传。`;
      primaryTexts.push(makeGuaciEntry(bianHex!, '主占·之卦卦辞'));
      secondaryTexts.push(makeGuaciEntry(benHex, '辅参·本卦原象'));
    }
    focusPositions.push(1, 2, 3, 4, 5, 6);
  }

  const lowerTri = TRIGRAM_BY_NAME.get(benHex.lowerTrigram)!;
  const upperTri = TRIGRAM_BY_NAME.get(benHex.upperTrigram)!;
  const mainItem = primaryTexts[0];

  const positionAnalysis = computePositionAnalysis(benHex);
  const bianPositionAnalysis = bianHex ? computePositionAnalysis(bianHex) : undefined;
  const usesBianPositions = Boolean(bianPositionAnalysis && (movingCount === 4 || movingCount === 5));
  const focusPositionAnalysis = usesBianPositions ? bianPositionAnalysis! : positionAnalysis;

  const uniqueFocus = [...new Set(focusPositions)];
  const posSummaryLines = uniqueFocus.slice(0, 3).map((pos) => {
    const pInfo = focusPositionAnalysis[pos - 1];
    return `${usesBianPositions ? '之卦' : ''}${pInfo.label}（${pInfo.yinYang}爻，${pInfo.dangwei ? '当位' : '不当位'}${pInfo.dezhong ? '·得中' : ''}，与第${pInfo.partnerPosition}爻${pInfo.zhengying ? '正应' : '敌应'}，${pInfo.chengCheng}）`;
  });

  const evidenceChain: EvidenceItem[] = [
    {
      title: `朱熹《易学启蒙》占法路由：${ruleName}`,
      detail: `${ruleExplanation} 原典依据：「${ruleQuote}」`,
      source: '《易学启蒙·考变占第四》',
      impact: 'neutral',
      highlightLines: focusPositions
    },
    {
      title: usesBianPositions ? '主占之卦爻位格局（当位/得中/正应/承乘）' : '主占爻位格局（当位/得中/正应/承乘）',
      detail: `${posSummaryLines.join('；')}。`,
      source: '《周易·彖传》《周易本义》',
      impact: 'neutral',
      highlightLines: uniqueFocus
    },
    {
      title: `主占经文：${mainItem.label}`,
      detail: zs.emphasizeXiangzhuan
        ? `原文：「${mainItem.text}」 ${mainItem.xiaoxiang || mainItem.daxiang || ''}${mainItem.tuanzhuan ? ` ${mainItem.tuanzhuan}` : ''}`
        : `原文：「${mainItem.text}」`,
      source: `《周易·${mainItem.hexagramName}》`,
      impact: 'positive',
      highlightLines: mainItem.position ? [mainItem.position] : [1, 2, 3, 4, 5, 6]
    },
    {
      title: `本卦象义：${upperTri.nature}（${upperTri.name}）上 ${lowerTri.nature}（${lowerTri.name}）下`,
      detail: zs.emphasizeXiangzhuan
        ? `${benHex.daxiang} ${benHex.tuanzhuan} 古注精解：${benHex.guaciPlain}`
        : `本卦卦辞：「${benHex.guaci}」 古注精解：${benHex.guaciPlain}`,
      source: `《周易·${benHex.fullName}》`,
      impact: 'neutral',
      highlightLines: [1, 2, 3, 4, 5, 6]
    }
  ];

  if (zs.includeMutualAndOpposite) {
    evidenceChain.push({
      title: '互、错、综旁通视野',
      detail: `中段过程观互卦《${huHex.fullName}》（${huHex.guaci}）；反向对立观错卦《${cuoHex.fullName}》；换位审视观综卦《${zongHex.fullName}》${zongHex.number === benHex.number ? '（倒置仍为本卦，乃对称覆卦）' : ''}。`,
      source: '《周易尚氏学》/《周易本义》',
      impact: 'neutral',
      highlightLines: [2, 3, 4, 5]
    });
  }

  if (zs.gaodaoModernContext) {
    evidenceChain.push({
      title: '《高岛易断》切事推演视角',
      detail: `紧扣「${mainItem.label}」所处时位进退：先审当前局势是否得时当位，再对照${bianHex ? `之卦《${bianHex.fullName}》演化趋向` : '本卦守贞之道'}落实至现实决策节奏与风控边界。`,
      source: '《高岛易断》古筮切事范式',
      impact: 'neutral',
      highlightLines: focusPositions
    });
  }

  const summary = `本卦《${benHex.fullName}》${bianHex ? `之《${bianHex.fullName}》` : '（六爻皆静）'}，共 ${movingCount} 爻变动，依朱熹《易学启蒙》行「${ruleName}」。主占「${mainItem.label}」：「${mainItem.text}」。宜紧扣主占经传象辞、审时度势，并以《${benHex.fullName}》大象「${benHex.daxiang.replace(/^象曰：/, '')}」为行止准绳。`;

  const classicalCitations: ClassicalCitation[] = [
    { text: ruleQuote, source: '《易学启蒙·考变占第四》' },
    { text: mainItem.text, source: `《周易·${mainItem.label}》` }
  ];
  if (zs.emphasizeXiangzhuan) {
    classicalCitations.push({ text: benHex.daxiang, source: `《周易·${benHex.fullName}大象》` });
  }

  return {
    ruleName,
    ruleQuote,
    ruleExplanation,
    movingCount,
    movingPositions,
    staticPositions,
    isFirstTen,
    primaryTexts,
    secondaryTexts,
    positionAnalysis,
    ...(bianPositionAnalysis ? { bianPositionAnalysis } : {}),
    guaRelations: {
      ben: { number: benHex.number, fullName: benHex.fullName, unicode: benHex.unicode, guaci: benHex.guaci, daxiang: benHex.daxiang },
      bian: bianHex ? { number: bianHex.number, fullName: bianHex.fullName, unicode: bianHex.unicode, guaci: bianHex.guaci, daxiang: bianHex.daxiang } : null,
      hu: { number: huHex.number, fullName: huHex.fullName, unicode: huHex.unicode, guaci: huHex.guaci, daxiang: huHex.daxiang },
      cuo: { number: cuoHex.number, fullName: cuoHex.fullName, unicode: cuoHex.unicode, guaci: cuoHex.guaci, daxiang: cuoHex.daxiang },
      zong: { number: zongHex.number, fullName: zongHex.fullName, unicode: zongHex.unicode, guaci: zongHex.guaci, daxiang: zongHex.daxiang }
    },
    diagnosis: {
      trend: `古筮象辞主断 · ${mainItem.label}`,
      summary,
      evidenceChain,
      appliedStrategy: zs,
      appliedGuidelines,
      classicalCitations,
      decisionBoundary: '【文化研习与理性边界】周易古筮贵在“观象玩辞、趋吉避凶、修德应时”，以古典义理启发理性思考，不构成宿命定论或医疗、法律、投资决策依据。'
    }
  };
}
