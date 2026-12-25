import {
  buildCalendarInfo,
  buildTimingCalendarAnchors,
  getEquationOfTime,
  getSolarTermsOfYear,
  matchYingqiToAnchors,
  solarToLunar
} from './calendar';
import {
  LINE_META,
  castCoins,
  castDayan,
  castManual,
  castMeihuaNumbers,
  castMeihuaText,
  castMeihuaTime,
  castSingleStep
} from './casting';
import { randomHex, sha256Bytes } from './crypto';
import hexagramsData from './data/hexagrams.json';
import trigramsData from './data/trigrams.json';
import categoriesData from './data/yongshen-categories.json';
import { analyzeLiuyao, buildStaticNajia } from './liuyao';
import { analyzeMeihua } from './meihua';
import {
  CUSTOM_YONGSHEN_OPTIONS,
  DEFAULT_STRATEGY_CONFIG,
  FEEDBACK_TAG_GUIDE,
  FEEDBACK_TAGS,
  FEEDBACK_TAGS_BY_MODE,
  validateAndClampStrategyPatch
} from './strategy';
import type {
  CastingMethod,
  CastingResult,
  ChartResult,
  ClassicBibliographyItem,
  DivinationMode,
  DivinationModeMeta,
  DivineOptions,
  ExportChartExtra,
  HexagramBrief,
  HexagramData,
  HexagramDetail,
  QuestionClarityReport,
  QuestionClassification,
  SelfCheckItem,
  SelfCheckReport,
  StrategyConfig,
  StrategyProfileInput,
  SystemMeta,
  TrigramData,
  YongshenCategory
} from './types';
import { analyzeZhouyi } from './zhouyi';

const TRIGRAMS = trigramsData as unknown as TrigramData[];
const HEXAGRAMS = hexagramsData as unknown as HexagramData[];
const CATEGORIES = categoriesData as unknown as YongshenCategory[];

const HEX_BY_NUMBER = new Map<number, HexagramData>(HEXAGRAMS.map((h) => [h.number, h]));
const HEX_BY_BINARY = new Map<string, HexagramData>(HEXAGRAMS.map((h) => [h.binary, h]));
const CATEGORY_MAP = new Map<string, YongshenCategory>(CATEGORIES.map((c) => [c.id, c]));

const CLASSICS_BIBLIOGRAPHY: ClassicBibliographyItem[] = [
  { title: '《周易》本经与《十翼》', author: '西周至春秋战国', tradition: '周易古筮', role: '六十四卦卦辞、三百八十四爻辞、彖传、大小象与乾用九/坤用六唯一权威原文底座' },
  { title: '《周易本义》与《易学启蒙》', author: '南宋·朱熹、蔡元定（1186年）', tradition: '周易古筮', role: '大衍筮法五十策三变仪轨与 0~6 爻变占七法核心规范' },
  { title: '《京氏易传》', author: '西汉·京房', tradition: '京房纳甲六爻', role: '八宫六十四卦、世应、纳甲干支与游魂归魂体系奠基' },
  { title: '《火珠林》', author: '唐末宋初民间易学', tradition: '京房纳甲六爻', role: '三枚古钱摇卦法（背阳3字阴2）与六亲六神独立装卦雏形' },
  { title: '《黄金策》（含总断千金赋）', author: '明初·刘基等', tradition: '京房纳甲六爻', role: '分类占断总纲与诸门类用神古诀' },
  { title: '《增删卜易》', author: '清·野鹤老人遗稿、李文辉定稿（1690年）', tradition: '京房纳甲六爻', role: '六爻实战理性化高峰：水土共长生于申、动爻不言散、真空假空、化进化退、三合与应期基准' },
  { title: '《卜筮正宗》', author: '清·王洪绪（1709年）', tradition: '京房纳甲六爻', role: '本宫八纯卦寻飞伏神定例与十八问答辨谬' },
  { title: '《梅花易数》', author: '宋明·邵雍先天象数一脉', tradition: '梅花易数', role: '先天八卦数时间/数字/字占起卦、乾坤无互互其变卦、体用生克、四季卦气与万物类象' },
  { title: '《钦定协纪辨方书》', author: '清·允禄、梅瑴成等（1741年）', tradition: '天文历法', role: '官方干支历法、五虎遁、五鼠遁与节气口径裁定' },
  { title: '《Astronomical Algorithms》/ VSOP87 & GB/T 33661', author: 'Jean Meeus / 紫金山天文台', tradition: '天文历法', role: '二十四节气精确交节时刻、天文定朔农历与真太阳时均时差计算基准' }
];

const MODES_META: DivinationModeMeta[] = [
  {
    id: 'liuyao',
    name: '京房纳甲六爻（文王卦）',
    defaultMethod: 'coins',
    supportedMethods: ['coins', 'dayan', 'manual'],
    classics: ['《增删卜易》', '《卜筮正宗》', '《黄金策》', '《火珠林》'],
    description: '以三钱摇卦或大衍起卦，装八宫世应、纳甲干支、六亲、六神、飞伏神，结合节气月建与日辰生克冲合空破精断具体人事吉凶与应期。'
  },
  {
    id: 'meihua',
    name: '梅花易数（先天象数）',
    defaultMethod: 'time',
    supportedMethods: ['time', 'numbers', 'text', 'manual'],
    classics: ['《梅花易数》', '《皇极经世》'],
    description: '以先天八卦数由时间、报数或汉字笔画起卦，严守体用生克、乾坤无互互其变卦、本互变三段演变、四季卦气旺衰与万物类象（绝不混入六亲六神）。'
  },
  {
    id: 'zhouyi',
    name: '周易古筮（大衍经传占）',
    defaultMethod: 'dayan',
    supportedMethods: ['dayan', 'coins', 'manual'],
    classics: ['《周易》本经与十翼', '《易学启蒙》', '《周易本义》', '《高岛易断》'],
    description: '以五十策大衍筮法成卦，严格遵循朱熹《易学启蒙》0~6 爻变占七法（含三爻变前十/后十卦、乾用九坤用六），以本经卦爻辞与大小象研判时势与行止。'
  }
];

/**
 * 转义 HTML 特殊字符，防止导出古典卷宗 HTML 时发生标签注入或格式错乱。
 *
 * @param str 原始字符串
 * @returns HTML 安全转义字符串
 */
function escapeHtml(str: unknown): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 生成对齐的终端/聊天 Unicode 排盘文本（textChart），严格区分六爻/梅花/周易三派格式。
 *
 * @param chart divine() 构建的完整盘面结果
 * @returns 可直接展示于 CLI 或聊天界面的纯文本卦盘
 */
function buildTextChart(chart: ChartResult): string {
  const { calendar, hexagrams, casting, mode } = chart;
  const { pillars, lunar, solarTerm } = calendar;
  const header = [
    `══════════════════════════════════════════════════════════════`,
    `【易学正统排盘】${MODES_META.find((m) => m.id === mode)!.name}  |  原盘编号：${chart.chartId}`,
    `占问：${chart.question || '（未填具体占问，作卦理示范）'}  |  类别：${chart.category.name}`,
    `起卦：${casting.methodName}  |  策略：v${chart.strategy?.version ?? 1}（${chart.strategy?.name || '正统基线策略 v1'}）`,
    calendar.isOverride
      ? `干支（古例指定）：${pillars.month.ganzhi}  ${pillars.day.ganzhi}日  （月破：${calendar.yuepo} ｜ 旬空：${calendar.xunkong.join('、')}）`
      : `公历：${calendar.civilTime.formatted}${calendar.trueSolar.enabled ? `  → 真太阳时：${calendar.trueSolar.formatted}（经度${calendar.trueSolar.longitude}°）` : ''}`,
    calendar.isOverride
      ? ''
      : `农历：${lunar.display}  |  节气：${solarTerm.current}（月建节：${solarTerm.jieOfMonth}）`,
    calendar.isOverride
      ? ''
      : mode === 'liuyao'
        ? `四柱：${pillars.year.ganzhi}年  ${pillars.month.ganzhi}月  ${pillars.day.ganzhi}日  ${pillars.hour.ganzhi}时  （月破：${calendar.yuepo} ｜ 旬空：${calendar.xunkong.join('、')} ｜ 子时口径：${calendar.dayBoundary === 'zi_23' ? '23:00换日' : '00:00换日'}）`
        : `四柱：${pillars.year.ganzhi}年  ${pillars.month.ganzhi}月  ${pillars.day.ganzhi}日  ${pillars.hour.ganzhi}时  （节气旺令：${calendar.seasonalStrength.season}·${calendar.seasonalStrength.旺}旺 ｜ 子时口径：${calendar.dayBoundary === 'zi_23' ? '23:00换日' : '00:00换日'}）`,
    `──────────────────────────────────────────────────────────────`
  ].filter(Boolean);

  if (mode === 'liuyao' && chart.liuyao) {
    const ly = chart.liuyao;
    const hexHeader = `本卦：${hexagrams.ben.unicode} ${hexagrams.ben.fullName}（${ly.palace}宫·${ly.palaceElement}·${ly.palaceRank}${hexagrams.ben.isLiuchong ? '·六冲' : ''}${hexagrams.ben.isLiuhe ? '·六合' : ''}）`
      + (hexagrams.bian
        ? `   之   变卦：${hexagrams.bian.unicode} ${hexagrams.bian.fullName}（${hexagrams.bian.palace}宫${hexagrams.bian.isLiuchong ? '·六冲' : ''}${hexagrams.bian.isLiuhe ? '·六合' : ''}）`
        : '   （六静卦）');
    const rows = [hexHeader, `互卦：${hexagrams.hu.unicode} ${hexagrams.hu.fullName} ｜ 错卦：${hexagrams.cuo.unicode} ${hexagrams.cuo.fullName} ｜ 综卦：${hexagrams.zong.unicode} ${hexagrams.zong.fullName}`, ''];
    rows.push('六神  伏神            本卦纳甲          世应  卦画        动变与变爻纳甲            旺衰/规则事实');
    for (let i = 5; i >= 0; i--) {
      const l = ly.lines[i];
      const fuStr = l.fushen ? `${l.fushen.liuqin}${l.fushen.ganzhi}${l.fushen.element}` : '—';
      const benStr = `${l.liuqin}${l.ganzhi}${l.element}`;
      const sy = l.isShi ? '世' : (l.isYing ? '应' : '  ');
      const bar = l.bit === '1' ? '━━━━━━' : '━━  ━━';
      const mv = l.isMoving ? (l.bit === '1' ? ' ○→ ' : ' ×→ ') : '    ';
      const chStr = l.changed ? `${l.changed.liuqin}${l.changed.ganzhi}${l.changed.element}` : '';
      const dayCsLabel = l.dayChangsheng === '绝' && l.element === '土' && calendar.dayBranch === '巳'
        ? '日生(论生不绝)'
        : (l.dayChangsheng === '长生' || l.dayChangsheng === '帝旺' || l.dayChangsheng === '墓' || l.dayChangsheng === '绝' ? `日${l.dayChangsheng}` : '');
      const flags = [
        `${l.monthStrength}`,
        dayCsLabel,
        ...l.badges.map((b) => b.label)
      ].filter(Boolean).join('·');
      rows.push(`${l.liushen}  ${fuStr.padEnd(10, ' ')}  ${benStr}  ${sy}   ${bar}${mv}${chStr.padEnd(12, ' ')}  ${flags}`);
    }
    if (ly.sanhe.length > 0) {
      rows.push('', `三合局：${ly.sanhe.map((s) => s.note).join('；')}`);
    }
    rows.push(
      '',
      `【主线研判】${ly.diagnosis.trend}`,
      ly.diagnosis.summary,
      `【应期线索】${ly.diagnosis.yingqiCandidates.map((y) => `${y.branch}（${y.timingRule}）`).join(' / ') || '依事体自然周期结合用神值冲合推演'}`
    );
    return [...header, ...rows, `══════════════════════════════════════════════════════════════`].join('\n');
  }

  if (mode === 'meihua' && chart.meihua) {
    const mh = chart.meihua;
    const formula = 'formula' in casting ? casting.formula : null;
    const rows = [
      `本卦：${hexagrams.ben.unicode} ${hexagrams.ben.fullName}   →   互卦：${hexagrams.hu.unicode} ${hexagrams.hu.fullName}${mh.huFromChanged ? '（乾坤无互，互其变卦）' : ''}   →   变卦：${hexagrams.bian ? `${hexagrams.bian.unicode} ${hexagrams.bian.fullName}` : '无（静卦）'}`,
      `错卦：${hexagrams.cuo.unicode} ${hexagrams.cuo.fullName} ｜ 综卦：${hexagrams.zong.unicode} ${hexagrams.zong.fullName}`,
      formula ? `起卦式：${formula.upperExpr} ｜ ${formula.lowerExpr} ｜ ${formula.movingExpr}` : '',
      '',
      `体用确立：${mh.tiPosition === 'upper' ? '上体下用' : '下体上用'}（第${mh.movingLine ?? '无'}爻动）`,
      `  体卦（主体）：${mh.tiTrigram.name}${mh.tiTrigram.symbol}（${mh.tiTrigram.element}·${mh.seasonalQi.tiStrength}，${mh.tiTrigram.directionHoutian}方）`,
      `  本用（起始）：${mh.benYongTrigram.name}${mh.benYongTrigram.symbol}（${mh.benYongTrigram.element}） → ${mh.stages.start.relation}【${mh.stages.start.level}】`,
      `  互卦（过程）：下互${mh.huLowerTrigram.name}(${mh.huLowerTrigram.element})[${mh.stages.processLower.relation}] / 上互${mh.huUpperTrigram.name}(${mh.huUpperTrigram.element})[${mh.stages.processUpper.relation}]`,
      `  变用（结局）：${mh.bianYongTrigram.name}${mh.bianYongTrigram.symbol}（${mh.bianYongTrigram.element}） → ${mh.stages.outcome.relation}【${mh.stages.outcome.level}】`,
      '',
      `【四季卦气】${mh.seasonalQi.note}`,
      `【主线研判】${mh.diagnosis.trend}`,
      mh.diagnosis.summary,
      `【克应数理】先天基准数=${mh.yingqi.baseXiantianSum}（急减半${mh.yingqi.paceAdjustments.fast.value} / 常态${mh.yingqi.paceAdjustments.normal.value} / 静加倍${mh.yingqi.paceAdjustments.slow.value}）；${mh.yingqi.elementTiming}`
    ].filter(Boolean);
    return [...header, ...rows, `══════════════════════════════════════════════════════════════`].join('\n');
  }

  const zy = chart.zhouyi!;
  const rows = [
    `本卦：${hexagrams.ben.unicode} ${hexagrams.ben.fullName}   ${hexagrams.bian ? `之   ${hexagrams.bian.unicode} ${hexagrams.bian.fullName}` : '（六爻皆静）'}   （动爻：${zy.movingPositions.length ? zy.movingPositions.map((p) => `第${p}爻`).join('、') : '无'}）`,
    `互卦：${hexagrams.hu.unicode} ${hexagrams.hu.fullName} ｜ 错卦：${hexagrams.cuo.unicode} ${hexagrams.cuo.fullName} ｜ 综卦：${hexagrams.zong.unicode} ${hexagrams.zong.fullName}`,
    '',
    `【朱熹《易学启蒙》变占法】${zy.ruleName}`,
    `  法则原文：${zy.ruleQuote}`,
    '',
    ...zy.primaryTexts.map((t) => `【${t.role}】${t.label}\n  经文：${t.text}\n  传象：${t.xiaoxiang || t.daxiang || ''}`),
    ...zy.secondaryTexts.map((t) => `【${t.role}】${t.label}：${t.text}`),
    '',
    `【古筮要旨】${zy.diagnosis.summary}`
  ];
  return [...header, ...rows, `══════════════════════════════════════════════════════════════`].join('\n');
}

/**
 * 将外部传入的 strategy（完整数据库策略档或裸配置对象）归一化为标准策略档与校验后配置。
 *
 * @param strategyInput 可选策略档（{ id, version, name, config }）或策略配置对象
 * @returns 归一化后的策略档
 */
function resolveStrategyProfile(
  strategyInput?: StrategyProfileInput | StrategyConfig
): { id: number | null; version: number; name: string; config: StrategyConfig } {
  if (!strategyInput || typeof strategyInput !== 'object') {
    return {
      id: 1,
      version: 1,
      name: '正统基线策略 v1',
      config: DEFAULT_STRATEGY_CONFIG
    };
  }
  const input = strategyInput as StrategyProfileInput;
  if (input.config && typeof input.config === 'object') {
    const { config } = validateAndClampStrategyPatch(DEFAULT_STRATEGY_CONFIG, input.config);
    return {
      id: input.id ?? 1,
      version: input.version ?? 1,
      name: input.name || `策略 v${input.version ?? 1}`,
      config
    };
  }
  const { config } = validateAndClampStrategyPatch(DEFAULT_STRATEGY_CONFIG, strategyInput);
  return {
    id: null,
    version: 1,
    name: '自定义策略配置',
    config
  };
}

/**
 * 构建“零幻觉结构化 AI 深度解卦提示词”，注入当前生效策略版本、解卦风格与本地验卦经验准则。
 *
 * @param chart divine() 构建的完整盘面结果
 * @param strategyConfig 当前生效策略配置
 * @returns 结构化深度解卦提示词文本
 */
function buildAiPrompt(chart: ChartResult, strategyConfig: StrategyConfig = DEFAULT_STRATEGY_CONFIG): string {
  const modeStrictRules: Record<DivinationMode, string[]> = {
    liuyao: [
      '1. 严格以《增删卜易》《卜筮正宗》《黄金策》京房纳甲六爻立论，严禁混入梅花体用打分或八字紫微术语。',
      '2. 严禁重新计算干支、纳甲、六亲、伏神或改动任何已知事实；变爻六亲已按本卦本宫五行精确排定。',
      '3. 围绕「主用神 → 原神/忌神/仇神 → 月建日辰旺衰 → 动变/暗动/空破/飞伏/三合 → 世应关系」展开推演，结论旗帜鲜明，禁止机械百分比打分和“既有挑战又有机遇”式鸡汤。',
      '4. 每条关键断语必须指明具体爻位、盘面事实与古籍理法出处，并在末尾给出基于现实事体周期的应期窗口与理性行动建议。'
    ],
    meihua: [
      '1. 严格以《梅花易数》先天体用、本/互/变三段生克、四季月令卦气与八卦万物类象立论。',
      '2. 【绝对红线】严禁在梅花解卦中混入六爻的六亲、六神、世应、纳甲地支或旬空术语！',
      '3. 紧扣体卦主体状态与结局变卦权重最高原则，结合四季卦气旺衰修正与类象推演具体人事画面，禁止机械打分与空洞鸡汤。',
      '4. 依据先天基准数与动静迟速修正说明应期，未提供现场外应时绝不虚构外应。'
    ],
    zhouyi: [
      '1. 严格遵循《周易》本经与十翼、朱熹《周易本义》《易学启蒙》变占法则及《高岛易断》切事古筮范式。',
      '2. 严禁编造或篡改下方已提供的原典卦辞、爻辞、彖传与大小象原文；严禁强行套入纳甲六亲或梅花体用。',
      '3. 紧扣下方已锁定的主占/辅占辞句，结合本卦大象与互/错/综卦象演化，剖析当前局势、进退时机与修德应对之策。'
    ]
  };

  const activeEngine = chart.mode === 'liuyao'
    ? chart.liuyao!
    : chart.mode === 'meihua'
      ? chart.meihua!
      : chart.zhouyi!;
  const diagnosis = activeEngine.diagnosis;
  const aiStyle = strategyConfig.aiReadingStyle || DEFAULT_STRATEGY_CONFIG.aiReadingStyle;
  const directnessGuide = aiStyle.directness === 'decisive'
    ? '断语风格（decisive）：结论须旗帜鲜明、直击主线与核心成败，严禁含糊两头堵。'
    : aiStyle.directness === 'cautious'
      ? '断语风格（cautious）：审慎研判、风险前置，充分揭示空破、克泄与反噬隐患，严防盲目乐观。'
      : '断语风格（balanced）：顺逆并陈、主次分明，有理有据呈现机会与阻力。';
  const citationGuide = aiStyle.classicalCitationDepth === 'deep'
    ? '引证深度（deep）：详尽比照古籍原典与理法辨析展开论述。'
    : aiStyle.classicalCitationDepth === 'concise'
      ? '引证深度（concise）：凝练点明最核心的 1-2 条古籍法理，语言精悍直白。'
      : '引证深度（standard）：每条关键断语附带盘面事实与典籍出处双锚点。';

  const strategyDirectives = [
    `当前策略：v${chart.strategy.version} · ${chart.strategy.name}`,
    directnessGuide,
    citationGuide
  ];
  if (chart.mode === 'liuyao' && chart.liuyao) {
    const lw = strategyConfig.liuyaoWeights || DEFAULT_STRATEGY_CONFIG.liuyaoWeights;
    const classicLabel = lw.strictClassicPriority === 'bushi'
      ? '侧重《卜筮正宗》飞伏神与十八问答辨析'
      : lw.strictClassicPriority === 'balanced'
        ? '兼采《增删卜易》《卜筮正宗》《黄金策》'
        : '以《增删卜易》生克制化为主轴';
    strategyDirectives.push(`六爻古籍口径：${classicLabel}；${chart.liuyao.diagnosis.yingqiBiasNote}`);
    if (lw.includeShenshaInPrompt) {
      const hits = chart.liuyao.shensha.filter((s) => s.hitPositions.length > 0);
      if (hits.length > 0) {
        strategyDirectives.push(`神煞辅参（绝不凌驾五行生克）：${hits.map((s) => `${s.name}(第${s.hitPositions.join('、')}爻)`).join('；')}`);
      }
    }
  } else if (chart.mode === 'meihua') {
    const mw = strategyConfig.meihuaWeights || DEFAULT_STRATEGY_CONFIG.meihuaWeights;
    strategyDirectives.push(`梅花三段权重：结局变卦 ${mw.outcomeWeight} / 互卦过程 ${mw.processWeight} / 四季卦气 ${mw.seasonalQiWeight}；外应参验=${mw.useExternalOmen ? '开启' : '关闭'}；错综旁通=${mw.includeCuoZong ? '开启' : '关闭'}`);
  } else if (chart.mode === 'zhouyi') {
    const zs = strategyConfig.zhouyiStrategy || DEFAULT_STRATEGY_CONFIG.zhouyiStrategy;
    strategyDirectives.push(`周易古筮侧重：互错综旁通=${zs.includeMutualAndOpposite ? '开启' : '关闭'}；强化象传=${zs.emphasizeXiangzhuan ? '开启' : '关闭'}；高岛切事语境=${zs.gaodaoModernContext ? '开启' : '关闭'}`);
  }
  if (aiStyle.structureEmphasis?.length > 0) {
    strategyDirectives.push(`重点剖析维度：${aiStyle.structureEmphasis.join('、')}`);
  }

  const guidelinesBlock = diagnosis.appliedGuidelines?.length > 0
    ? [
        '',
        '【基于本地验卦反馈沉淀的专项策略准则（务必遵循）】',
        ...diagnosis.appliedGuidelines.map((g, idx) => (
          `  ${idx + 1}. [${g.scope}] ${g.rule}${g.evidenceChartIds?.length ? `（验卦依据：${g.evidenceChartIds.join(', ')}）` : ''}`
        ))
      ]
    : [];

  const evidenceText = diagnosis.evidenceChain
    .map((e, i) => `  ${i + 1}. ${e.title}：${e.detail}（出处：${e.source}）`)
    .join('\n');

  const anchors = buildTimingCalendarAnchors(chart.calendar);
  const anchorLines: string[] = [];
  if (anchors) {
    anchorLines.push(
      '',
      '【确定性公历—干支应期对照表（禁止自行推算公历日期）】',
      `- 未来 12 日干支：${anchors.upcomingDays.map((d) => `${d.date}=${d.ganzhi}`).join(' ｜ ')}`,
      `- 未来节气月建：${anchors.upcomingMonths.slice(0, 6).map((m) => `${m.monthGanZhi}月(${m.jieName}:${m.startDate}~${m.endDate})`).join(' ｜ ')}`
    );
    if (chart.mode === 'liuyao' && chart.liuyao?.diagnosis.yingqiCandidates?.length) {
      const mapped = chart.liuyao.diagnosis.yingqiCandidates.slice(0, 5).map((y) => {
        const hit = matchYingqiToAnchors(y.branch, anchors);
        return `${y.branch}（${y.timingRule}）→ 最近日:${hit?.nextDay ? `${hit.nextDay.date}[${hit.nextDay.ganzhi}]` : '后延'} / 对应月:${hit?.nextMonth ? `${hit.nextMonth.monthGanZhi}(${hit.nextMonth.startDate}~${hit.nextMonth.endDate})` : '待定'}`;
      });
      anchorLines.push(`- 候选应期地支直查：${mapped.join('；')}`);
    }
  }

  return [
    '你是一位精通中国传统易学文献的严谨易学研究者，请基于下方【已由确定性天文与排盘引擎精确算定、不可更改】的真实卦盘事实，为用户做深度、坦诚、有据可查的解卦分析。',
    '',
    '【硬性纪律（严守零幻觉）】',
    ...modeStrictRules[chart.mode],
    '5. 严守古礼“一事不二占”，本轮及后续追问一律基于此原盘编号（' + chart.chartId + '）推演，绝不另起新卦。',
    '6. 末尾须保持文化研习与理性决策边界，对医疗、法律、金融高风险事项作审慎提醒。',
    '',
    '【当前生效策略与推演偏好】',
    ...strategyDirectives.map((line) => `- ${line}`),
    ...guidelinesBlock,
    '',
    '【确定性排盘事实】',
    chart.textChart,
    '',
    '【引擎展开之核心证据链】',
    evidenceText,
    ...anchorLines,
    '',
    '【相关《周易》原典核验】',
    `本卦《${chart.hexagrams.ben.fullName}》卦辞：${chart.hexagrams.ben.guaci}`,
    `${chart.hexagrams.ben.daxiang}`,
    `白话古注：${chart.hexagrams.ben.guaciPlain}`,
    chart.hexagrams.bian ? `变卦《${chart.hexagrams.bian.fullName}》卦辞：${chart.hexagrams.bian.guaci}\n${chart.hexagrams.bian.daxiang}` : '',
    '',
    '请按以下五段输出完整解读：① 卦象总览与定性主线；② 逐层理法推演（附盘面证据与古籍依据）；③ 风险点与破局抓手；④ 应期时间窗口与观察信号；⑤ 现实理性建议与边界提示。'
  ].join('\n');
}

interface CategoryScoringRule {
  id: string;
  primary: RegExp[];
  secondary?: RegExp[];
  exclude?: RegExp[];
}

const CATEGORY_SCORING_RULES: CategoryScoringRule[] = [
  {
    id: 'lawsuit',
    primary: [/(官司|诉讼|词讼|起诉|仲裁|法院|判决|法律纠纷|官非|开庭)/g],
    secondary: [/(律师|维权|赔偿|被告|原告|纠纷)/g]
  },
  {
    id: 'document',
    primary: [/(签合同|合同|协议|签证|护照|审批|批复|办证|证件|执照|论文|版权|著作权)/g],
    secondary: [/(文书|申请材料|盖章|备案|资质申报)/g],
    exclude: [/(不问合同|不算签约)/]
  },
  {
    id: 'competition',
    primary: [/(比赛|竞赛|竞标|招投标|投标|评比|选拔|竞技|决赛|夺冠)/g],
    secondary: [/(胜负|名次|对手|胜算|中标|竞争名额)/g]
  },
  {
    id: 'fertility',
    primary: [/(求子|备孕|怀孕|孕产|产检|生娃|胎象|宠物|小猫|小狗|猫狗)/g],
    secondary: [/(孩子成长|宝宝|生育|养宠)/g],
    exclude: [/(考试|高考|中考|考研|生病|看病|住院|发烧|病情|走失|丢了)/]
  },
  {
    id: 'missing',
    primary: [/(失物|丢了|丢失|遗失|找回|寻人|走失|逃仆|行人归期|失窃|被盗|下落)/g],
    secondary: [/(找不到|归来|什么时候回来|偷了|丢掉)/g]
  },
  {
    id: 'health',
    primary: [/(占病|看病|生病|健康|疾病|住院|手术|康复|吃药|医药|体检|近病|久病|发烧|病情)/g],
    secondary: [/(身体状况|症状|医院|检查结果|恢复|治疗)/g],
    exclude: [/(不问健康|不算病)/]
  },
  {
    id: 'exam',
    primary: [/(考试|高考|中考|考研|考公|公务员|笔试|面试|复试|考核|考证|录取|金榜)/g],
    secondary: [/(成绩|分数|学业|升学|职称|评审|上岸)/g]
  },
  {
    id: 'house',
    primary: [/(买房|置业|租房|房产|房屋|家宅|搬家|迁居|装修|阳宅|看房|卖房)/g],
    secondary: [/(房子|住房|房东|小区|风水|入宅)/g]
  },
  {
    id: 'travel',
    primary: [/(出行|出差|旅游|出国|远行|自驾|航班|高铁|航程|交通平安)/g],
    secondary: [/(出发|路途|旅途|途中)/g]
  },
  {
    id: 'wealth',
    primary: [/(求财|财运|赚钱|发财|收益|盈利|生意|投资|理财|股票|基金|经商|借贷|欠款|回款|涨薪|加薪)/g],
    secondary: [/(资金|报酬|收入|赚钱吗|合作求财)/g],
    exclude: [/(不问求财|不为赚钱|不谈钱|不问财运)/]
  },
  {
    id: 'cooperation',
    primary: [/(合伙|商务合作|合作洽谈|签约合作|团队协作|人际关系|谈判|贵人相助)/g],
    secondary: [/(伙伴|搭档|对接|客户|共事|人脉)/g]
  },
  {
    id: 'career',
    primary: [/(事业|仕途|求职|找工作|升职|升迁|跳槽|辞职|官运|调岗|工作变动|提拔|入职)/g],
    secondary: [/(工作|职场|领导|晋升|前程|发展)/g],
    exclude: [/(不问工作|不问事业)/]
  },
  {
    id: 'marriage_male',
    primary: [/(男占.*(婚|恋|缘|复合|桃花|感情|分手|挽回|相亲|脱单)|娶妻|找女友|(?:女朋友|老婆|妻子).*(感情|婚姻|复合|分手|挽回|吵架|冷战|结婚|离婚)|(感情|婚姻|复合|分手|挽回|吵架|冷战|结婚|离婚).*(?:女朋友|老婆|妻子))/g],
    secondary: [/(女方家|媳妇)/g]
  },
  {
    id: 'marriage_female',
    primary: [/(女占.*(婚|恋|缘|复合|桃花|感情|分手|挽回|相亲|脱单)|嫁人|找男友|(?:男朋友|老公|丈夫).*(感情|婚姻|复合|分手|挽回|吵架|冷战|结婚|离婚)|(感情|婚姻|复合|分手|挽回|吵架|冷战|结婚|离婚).*(?:男朋友|老公|丈夫))/g],
    secondary: [/(男方家|婆家)/g]
  },
  {
    id: 'relationship',
    primary: [/(感情走势|恋爱|脱单|相亲|复合|分手|挽回|暗恋|暧昧|姻缘|婚姻|桃花)/g],
    secondary: [/(双方感情|对方心意|亲密关系)/g]
  }
];

/**
 * 基于多关键词加权与否定语境扣分对自然语言占问进行确定性分类，输出推荐分类、置信度与候选项。
 *
 * @param question 占问描述文本
 * @returns 分类诊断结果
 */
export function classifyQuestion(question?: string | null): QuestionClassification {
  const q = String(question || '').trim();
  if (!q) {
    return { categoryId: 'general', categoryName: '综合占问', confidence: 'low', score: 0, candidates: [] };
  }

  const scored: Array<{ id: string; name: string; score: number }> = [];
  for (const rule of CATEGORY_SCORING_RULES) {
    let score = 0;
    for (const re of rule.primary) {
      const hits = q.match(re);
      if (hits) score += Math.min(3, new Set(hits).size) * 3;
    }
    for (const re of rule.secondary || []) {
      const hits = q.match(re);
      if (hits) score += Math.min(2, new Set(hits).size) * 1.5;
    }
    for (const re of rule.exclude || []) {
      if (re.test(q)) score -= 3;
    }
    if (score > 0) {
      const catMeta = CATEGORY_MAP.get(rule.id);
      scored.push({
        id: rule.id,
        name: catMeta ? catMeta.name : rule.id,
        score: Math.round(score * 10) / 10
      });
    }
  }

  const hasGenderedMarriage = scored.some((s) => s.id === 'marriage_male' || s.id === 'marriage_female');
  const filtered = hasGenderedMarriage ? scored.filter((s) => s.id !== 'relationship') : scored;
  filtered.sort((a, b) => b.score - a.score);
  const best = filtered[0];
  if (!best || best.score < 2) {
    return { categoryId: 'general', categoryName: '综合占问', confidence: 'low', score: best?.score || 0, candidates: filtered.slice(0, 3) };
  }
  const secondScore = filtered[1]?.score || 0;
  const confidence = best.score >= 3 && (best.score - secondScore >= 1.5 || secondScore === 0) ? 'high' : 'medium';
  return {
    categoryId: best.id,
    categoryName: best.name,
    confidence,
    score: best.score,
    candidates: filtered.slice(0, 3)
  };
}

/**
 * 依据古礼「一事一问、不义不占」原则检查占问文本是否过短模糊或夹杂多个独立事项。
 *
 * @param question 占问描述文本
 * @returns 清晰度诊断结果
 */
export function inspectQuestionClarity(question?: string | null): QuestionClarityReport {
  const q = String(question || '').trim();
  const reasons: string[] = [];
  const isTooVague = !q || q.length < 4 || /^(算一?卦|测一?下|测运势|看运势|算命|帮我算一卦|最近运气|综合运势)$/.test(q);
  if (isTooVague) {
    reasons.push('问事偏宽泛，建议补明具体事项、主体（自占/代占）与大致时间窗口（如“本月”“今年秋季”）。');
  }

  const multiConnector = /(顺便|另外再|还有一件事|同时问|再帮我看看)/.test(q);
  const { candidates } = classifyQuestion(q);
  const hasCompetingTopic = candidates.length >= 2
    && candidates[1].score >= 3
    && candidates[0].score < candidates[1].score * 2;
  const hasMultipleTopics = multiConnector || hasCompetingTopic;
  if (multiConnector) {
    reasons.push('检测到问句疑似包含多件独立事项，依古礼「一事不二占」，建议拆分为一问一卦以保取用专一。');
  } else if (hasCompetingTopic) {
    reasons.push(`问句同时涉及「${candidates[0].name}」与「${candidates[1].name}」，请确认最核心主诉以便精准取用神。`);
  }

  return { needsClarification: reasons.length > 0, isTooVague, hasMultipleTopics, reasons };
}

/**
 * 在用户未显式指定占问分类时，从自然语言占问文本中辅助识别精确分类 ID（未匹配或低置信度则保持 general）。
 *
 * @param question 占问描述文本
 * @returns 推断出的分类 ID
 */
export function inferCategoryFromQuestion(question?: string | null): string {
  const res = classifyQuestion(question);
  return res.confidence === 'high' || res.confidence === 'medium' ? res.categoryId : 'general';
}

/**
 * 统一占卜起卦、历法计算、排盘与解卦总入口，支持按 strategy 调控默认口径、三派权重与 AI 解卦准则。
 *
 * @param options 统一入参对象
 * @returns 跨 Web / Desktop / Mobile / Skill 同源的完整不可变排盘结果对象
 */
export function divine(options: DivineOptions = {}): ChartResult {
  const strategyProfile = resolveStrategyProfile(options.strategy);
  const strategyConfig = strategyProfile.config;
  const castStrat = strategyConfig.castingStrategy;

  const explicitCategory = typeof options.category === 'string' ? options.category.trim() : '';
  const customCategoryName = String(options.customCategoryName || '').trim().slice(0, 24);
  const customPrimaryYongshen = String(options.customPrimaryYongshen || '').trim();
  const inferredCategory = !explicitCategory ? inferCategoryFromQuestion(options.question) : 'general';
  const categoryId = explicitCategory === 'custom'
    ? 'custom'
    : (explicitCategory
      ? (CATEGORY_MAP.has(explicitCategory) ? explicitCategory : 'general')
      : inferredCategory);
  const autoInferred = !explicitCategory && categoryId !== 'general';
  const categoryObj: ChartResult['category'] = CATEGORY_MAP.has(categoryId)
    ? { id: categoryId, name: CATEGORY_MAP.get(categoryId)!.name, ...(autoInferred ? { autoInferred: true } : {}) }
    : (categoryId === 'custom'
      ? {
          id: 'custom',
          name: customCategoryName ? `自定义：${customCategoryName}` : '其他/自定义',
          ...(customCategoryName ? { customName: customCategoryName } : {})
        }
      : { id: 'general', name: '综合占问' });

  const validModes: readonly DivinationMode[] = ['liuyao', 'meihua', 'zhouyi'];
  const preferredCatMode = castStrat.categoryPreferredMode?.[categoryId];
  const mode: DivinationMode = options.mode && validModes.includes(options.mode)
    ? options.mode
    : (preferredCatMode && validModes.includes(preferredCatMode)
      ? preferredCatMode
      : (validModes.includes(castStrat.defaultMode) ? castStrat.defaultMode : 'liuyao'));

  const defaultMethod: CastingMethod = castStrat.defaultMethodByMode?.[mode]
    || (mode === 'meihua' ? 'time' : mode === 'zhouyi' ? 'dayan' : 'coins');

  let method: CastingMethod | string | undefined = options.method;
  if (!method) {
    if (options.lines) method = 'manual';
    else if (options.numbers) method = 'numbers';
    else if (options.text) method = 'text';
    else method = defaultMethod;
  }

  const calendar = buildCalendarInfo({
    datetime: options.datetime,
    longitude: options.longitude,
    utcOffsetMinutes: options.utcOffsetMinutes,
    useTrueSolarTime: options.useTrueSolarTime !== undefined
      ? options.useTrueSolarTime
      : castStrat.defaultUseTrueSolarTime,
    dayBoundary: options.dayBoundary || castStrat.defaultDayBoundary || 'zi_23',
    ganzhiOverride: options.ganzhiOverride
  });

  let casting: CastingResult;
  if (method === 'manual') casting = castManual(options.lines!);
  else if (method === 'dayan') casting = castDayan(options.seed);
  else if (method === 'coins') casting = castCoins(options.seed);
  else if (method === 'time') casting = castMeihuaTime(calendar);
  else if (method === 'numbers') casting = castMeihuaNumbers(options.numbers!, calendar);
  else if (method === 'text') casting = castMeihuaText(options.text!, calendar);
  else throw new Error(`不支持的起卦方式: ${method}`);

  const lineValues = casting.lines;
  const benBinary = lineValues.map((v) => LINE_META[v].bit).join('');
  const bianBinary = lineValues.map((v) => LINE_META[v].changedBit).join('');
  const hasMoving = lineValues.some((v) => LINE_META[v].isMoving);

  const benHex = HEX_BY_BINARY.get(benBinary)!;
  const bianHex = hasMoving ? HEX_BY_BINARY.get(bianBinary)! : null;
  const cuoHex = HEX_BY_BINARY.get([...benBinary].map((b) => (b === '1' ? '0' : '1')).join(''))!;
  const zongHex = HEX_BY_BINARY.get([...benBinary].reverse().join(''))!;

  const liuyao = mode === 'liuyao'
    ? analyzeLiuyao(lineValues, calendar, categoryId, strategyConfig, {
      question: options.question,
      subjectRole: options.subjectRole,
      illnessDuration: options.illnessDuration,
      customCategoryName,
      customPrimaryYongshen
    })
    : null;
  const meihua = mode === 'meihua' ? analyzeMeihua(lineValues, calendar, { externalOmen: options.externalOmen, strategyConfig }) : null;
  const zhouyi = mode === 'zhouyi' ? analyzeZhouyi(lineValues, strategyConfig) : null;

  const huFromChanged = Boolean(meihua?.huFromChanged);
  const huBinary = huFromChanged
    ? `${bianBinary.slice(1, 4)}${bianBinary.slice(2, 5)}`
    : `${benBinary.slice(1, 4)}${benBinary.slice(2, 5)}`;
  const huHex = HEX_BY_BINARY.get(huBinary)!;
  const huNote = meihua
    ? meihua.huNote
    : `取本卦二三四爻为下互、三四五爻为上互，得互卦《${huHex.fullName}》。`;

  const dateTag = `${calendar.civilTime.year}${String(calendar.civilTime.month).padStart(2, '0')}${String(calendar.civilTime.day).padStart(2, '0')}`;
  let entropy: string;
  if (options.seed !== undefined && options.seed !== null && options.seed !== '') {
    const digest = sha256Bytes(`${mode}:${method}:${options.seed}:${benBinary}:${lineValues.join('')}`);
    entropy = `${digest[0].toString(16).padStart(2, '0')}${digest[1].toString(16).padStart(2, '0')}${digest[2].toString(16).padStart(2, '0')}`.toUpperCase();
  } else {
    entropy = randomHex(6).toUpperCase();
  }
  const chartId = `YJ-${dateTag}-${entropy}`;

  const activeDiagnosis = (liuyao || meihua || zhouyi)!.diagnosis;
  const appliedRulesCount = (activeDiagnosis.appliedGuidelines?.length || 0)
    + (strategyConfig.aiReadingStyle?.structureEmphasis?.length || 0);

  const chart: ChartResult = {
    chartId,
    createdAt: new Date(calendar.utcMs).toISOString(),
    mode,
    method: method as CastingMethod,
    question: options.question ? String(options.question).trim() : '',
    category: categoryObj,
    strategy: {
      id: strategyProfile.id,
      version: strategyProfile.version,
      name: strategyProfile.name,
      appliedRulesCount
    },
    calendar,
    casting,
    hexagrams: {
      ben: benHex,
      bian: bianHex,
      hu: huHex,
      huFromChanged,
      huNote,
      cuo: cuoHex,
      zong: zongHex
    },
    liuyao,
    meihua,
    zhouyi,
    textChart: '',
    aiPrompt: ''
  };

  chart.textChart = buildTextChart(chart);
  chart.aiPrompt = buildAiPrompt(chart, strategyConfig);
  return chart;
}

/**
 * 返回前端与 Skill 所需的系统元数据（占问类别、八卦全表、64 卦摘要、典籍书目与三派说明）。
 *
 * @returns 系统元数据集合
 */
export function getMeta(): SystemMeta {
  return {
    categories: CATEGORIES,
    trigrams: TRIGRAMS,
    hexagramsSummary: HEXAGRAMS.map((h) => ({
      number: h.number,
      name: h.name,
      fullName: h.fullName,
      pinyin: h.pinyin,
      unicode: h.unicode,
      binary: h.binary,
      lowerTrigram: h.lowerTrigram,
      upperTrigram: h.upperTrigram,
      palace: h.palace,
      palaceElement: h.palaceElement,
      palaceRank: h.palaceRank,
      shiLine: h.shiLine,
      yingLine: h.yingLine,
      isLiuchong: h.isLiuchong,
      isLiuhe: h.isLiuhe,
      guaci: h.guaci
    })),
    classics: CLASSICS_BIBLIOGRAPHY,
    modes: MODES_META,
    feedbackTags: FEEDBACK_TAGS,
    feedbackTagsByMode: FEEDBACK_TAGS_BY_MODE,
    feedbackTagGuide: FEEDBACK_TAG_GUIDE,
    customYongshenOptions: CUSTOM_YONGSHEN_OPTIONS
  };
}

/**
 * 查询指定文王序号（1..64）或卦名的完整《周易》经传原文、静态纳甲六爻盘及互/错/综卦摘要。
 *
 * @param identifier 卦序（1-64）或卦名/全名
 * @returns 单卦完整详情对象
 */
export function getHexagramDetail(identifier: number | string): HexagramDetail {
  const num = Number(identifier);
  let hex = Number.isInteger(num) ? HEX_BY_NUMBER.get(num) : undefined;
  if (!hex) {
    const key = String(identifier || '').trim();
    hex = HEXAGRAMS.find((h) => h.name === key || h.fullName === key || h.binary === key);
  }
  if (!hex) {
    throw new Error(`未找到对应卦象: ${identifier}`);
  }

  const huHex = HEX_BY_BINARY.get(`${hex.binary.slice(1, 4)}${hex.binary.slice(2, 5)}`)!;
  const cuoHex = HEX_BY_BINARY.get([...hex.binary].map((b) => (b === '1' ? '0' : '1')).join(''))!;
  const zongHex = HEX_BY_BINARY.get([...hex.binary].reverse().join(''))!;
  const toBrief = (h: HexagramData): HexagramBrief => ({
    number: h.number,
    name: h.name,
    fullName: h.fullName,
    unicode: h.unicode,
    binary: h.binary
  });

  return {
    ...hex,
    staticNajia: buildStaticNajia(hex),
    relations: {
      hu: toBrief(huHex),
      cuo: toBrief(cuoHex),
      zong: toBrief(zongHex)
    }
  };
}

/**
 * 为指定六位二进制卦象（自初爻 index 0 至上爻 index 5）生成宣纸卷宗风格内联 SVG 卦画。
 *
 * @param binary 6 位二进制串（index 0 = 初爻）
 * @param movingPositions 1-based 动爻位置列表
 * @returns 内联 SVG 字符串
 */
function renderHexagramSvg(binary: string, movingPositions: number[] = []): string {
  const movingSet = new Set(movingPositions);
  const bars: string[] = [];
  for (let i = 5; i >= 0; i--) {
    const row = 5 - i;
    const y = 10 + row * 18;
    const pos = i + 1;
    const isMoving = movingSet.has(pos);
    const fill = isMoving ? '#A93226' : '#1F1E1C';
    if (binary[i] === '1') {
      bars.push(`<rect x="12" y="${y}" width="88" height="9" rx="1.5" fill="${fill}" />`);
    } else {
      bars.push(`<rect x="12" y="${y}" width="37" height="9" rx="1.5" fill="${fill}" />`);
      bars.push(`<rect x="63" y="${y}" width="37" height="9" rx="1.5" fill="${fill}" />`);
    }
    if (isMoving) {
      const mark = binary[i] === '1' ? '○' : '×';
      bars.push(`<text x="108" y="${y + 8}" font-size="11" fill="#A93226" font-weight="bold">${mark}</text>`);
    }
  }
  return `<svg viewBox="0 0 124 124" width="124" height="124" xmlns="http://www.w3.org/2000/svg">${bars.join('')}</svg>`;
}

/**
 * 将排盘结果（或起卦入参）导出为可离线保存与打印的宣纸松烟古籍卷宗风格完整 HTML5 文档，支持内嵌策略版本、AI 解卦与验卦记录。
 *
 * @param chartOrOptions divine() 输出对象或起卦入参对象
 * @param extra 可选扩展展示数据（aiReading, interpretations, verification）
 * @returns 完整自包含 HTML 字符串
 */
export function exportChartHtml(chartOrOptions: ChartResult | DivineOptions = {}, extra: ExportChartExtra = {}): string {
  const isChart = Boolean(
    chartOrOptions
    && 'chartId' in chartOrOptions
    && chartOrOptions.chartId
    && 'hexagrams' in chartOrOptions
    && chartOrOptions.hexagrams
  );
  const chart = isChart ? (chartOrOptions as ChartResult) : divine(chartOrOptions as DivineOptions);

  const { calendar, hexagrams, mode } = chart;
  const modeMeta = MODES_META.find((m) => m.id === mode)!;
  const diag = (mode === 'liuyao' ? chart.liuyao! : mode === 'meihua' ? chart.meihua! : chart.zhouyi!).diagnosis;
  const movingPos = chart.casting.steps.filter((s) => s.isMoving).map((s) => s.position);
  const strategyLabel = chart.strategy
    ? `v${chart.strategy.version} · ${chart.strategy.name}`
    : 'v1 · 正统基线策略 v1';

  const interpretations = Array.isArray(extra.interpretations) && extra.interpretations.length > 0
    ? extra.interpretations
    : (Array.isArray(chart.interpretations) && chart.interpretations.length > 0
      ? chart.interpretations
      : ((extra.aiReading || chart.aiReading)
        ? [{ role: 'assistant', content: String(extra.aiReading || chart.aiReading), providerName: 'AI', model: '' }]
        : []));
  const verification = extra.verification || chart.verification || null;

  let detailSection = '';
  if (mode === 'liuyao' && chart.liuyao) {
    const ly = chart.liuyao;
    const rowsHtml = [...ly.lines].reverse().map((l) => {
      const fu = l.fushen ? `${l.fushen.liuqin}${l.fushen.ganzhi}${l.fushen.element}（${l.fushen.relationToFei}）` : '—';
      const ch = l.changed ? `${l.changed.liuqin}${l.changed.ganzhi}${l.changed.element}` : '—';
      const badges = l.badges.map((b) => `<span class="badge ${escapeHtml(b.tone)}">${escapeHtml(b.label)}</span>`).join(' ');
      return `<tr class="${l.isMoving ? 'moving-row' : ''}">
        <td>${escapeHtml(l.liushen)}</td>
        <td>${escapeHtml(fu)}</td>
        <td><strong>${escapeHtml(l.liuqin)}${escapeHtml(l.ganzhi)}${escapeHtml(l.element)}</strong> ${l.isShi ? '<span class="sy shi">世</span>' : ''}${l.isYing ? '<span class="sy ying">应</span>' : ''}</td>
        <td class="mono">${l.bit === '1' ? '━━━' : '━ ━'} ${l.isMoving ? `<span class="red">${escapeHtml(l.symbol)}</span>` : ''}</td>
        <td>${escapeHtml(ch)}</td>
        <td>${escapeHtml(l.monthStrength)} / 日${escapeHtml(l.dayChangsheng)} ${badges}</td>
      </tr>`;
    }).join('');
    detailSection = `<section class="card"><h2>京房纳甲排盘表（${escapeHtml(ly.palace)}宫·${escapeHtml(ly.palaceElement)}·${escapeHtml(ly.palaceRank)}）</h2>
      <table><thead><tr><th>六神</th><th>伏神</th><th>本卦纳甲</th><th>爻象</th><th>变爻纳甲（本宫六亲）</th><th>月日旺衰与规则事实</th></tr></thead><tbody>${rowsHtml}</tbody></table>
      ${ly.sanhe.length ? `<p class="note"><strong>三合局：</strong>${escapeHtml(ly.sanhe.map((s) => s.note).join('；'))}</p>` : ''}
      <p class="note"><strong>应期候选：</strong>${escapeHtml(ly.diagnosis.yingqiCandidates.map((y) => `${y.branch}（${y.timingRule}：${y.explanation}）`).join('； ') || '依用神旺衰值冲合推演')}</p>
    </section>`;
  } else if (mode === 'meihua' && chart.meihua) {
    const mh = chart.meihua;
    detailSection = `<section class="card"><h2>梅花体用生克与三段演变</h2>
      <p><strong>体用确立：</strong>${mh.tiPosition === 'upper' ? '上体下用' : '下体上用'} ｜ 体卦：${escapeHtml(mh.tiTrigram.name)}${escapeHtml(mh.tiTrigram.symbol)}（${escapeHtml(mh.tiTrigram.element)}·${escapeHtml(mh.seasonalQi.tiStrength)}）</p>
      <table><thead><tr><th>阶段</th><th>卦名</th><th>作用经卦</th><th>体用关系</th><th>层级与断义</th></tr></thead><tbody>
        <tr><td>本卦（起始）</td><td>${escapeHtml(mh.stages.start.hexagram)}</td><td>${escapeHtml(mh.stages.start.targetTrigram)}（${escapeHtml(mh.stages.start.targetElement)}）</td><td>${escapeHtml(mh.stages.start.relation)}</td><td>${escapeHtml(mh.stages.start.level)} — ${escapeHtml(mh.stages.start.meaning)}</td></tr>
        <tr><td>下互（前段）</td><td>${escapeHtml(mh.stages.processLower.hexagram)}</td><td>${escapeHtml(mh.stages.processLower.targetTrigram)}（${escapeHtml(mh.stages.processLower.targetElement)}）</td><td>${escapeHtml(mh.stages.processLower.relation)}</td><td>${escapeHtml(mh.stages.processLower.level)} — ${escapeHtml(mh.stages.processLower.meaning)}</td></tr>
        <tr><td>上互（后段）</td><td>${escapeHtml(mh.stages.processUpper.hexagram)}</td><td>${escapeHtml(mh.stages.processUpper.targetTrigram)}（${escapeHtml(mh.stages.processUpper.targetElement)}）</td><td>${escapeHtml(mh.stages.processUpper.relation)}</td><td>${escapeHtml(mh.stages.processUpper.level)} — ${escapeHtml(mh.stages.processUpper.meaning)}</td></tr>
        <tr><td>变卦（结局）</td><td>${escapeHtml(mh.stages.outcome.hexagram)}</td><td>${escapeHtml(mh.stages.outcome.targetTrigram)}（${escapeHtml(mh.stages.outcome.targetElement)}）</td><td><strong>${escapeHtml(mh.stages.outcome.relation)}</strong></td><td><strong>${escapeHtml(mh.stages.outcome.level)}</strong> — ${escapeHtml(mh.stages.outcome.meaning)}</td></tr>
      </tbody></table>
      <p class="note">${escapeHtml(mh.huNote)}</p>
      <p class="note"><strong>四季卦气：</strong>${escapeHtml(mh.seasonalQi.note)}</p>
      <p class="note"><strong>克应数理：</strong>基准先天数 ${escapeHtml(mh.yingqi.baseXiantianSum)}（急 ${escapeHtml(mh.yingqi.paceAdjustments.fast.value)} / 常 ${escapeHtml(mh.yingqi.paceAdjustments.normal.value)} / 缓 ${escapeHtml(mh.yingqi.paceAdjustments.slow.value)}）；${escapeHtml(mh.yingqi.elementTiming)}</p>
    </section>`;
  } else if (chart.zhouyi) {
    const zy = chart.zhouyi;
    const textsHtml = [...zy.primaryTexts, ...zy.secondaryTexts].map((t) => `<div class="classic-box">
      <div class="classic-title">${escapeHtml(t.role)} · ${escapeHtml(t.label)}</div>
      <p class="classic-quote">${escapeHtml(t.text)}</p>
      <p class="classic-sub">${escapeHtml(t.xiaoxiang || t.tuanzhuan || '')} ${escapeHtml(t.daxiang || '')}</p>
      <p class="note">${escapeHtml(t.plain)}</p>
    </div>`).join('');
    detailSection = `<section class="card"><h2>朱熹《易学启蒙》变占法：${escapeHtml(zy.ruleName)}</h2>
      <p class="note">原典法则：「${escapeHtml(zy.ruleQuote)}」</p>
      ${textsHtml}
    </section>`;
  }

  const evidenceHtml = diag.evidenceChain.map((e) => `<li><strong>${escapeHtml(e.title)}</strong>：${escapeHtml(e.detail)} <span class="source">（${escapeHtml(e.source)}）</span></li>`).join('');
  const citesHtml = diag.classicalCitations.map((c) => `<blockquote>「${escapeHtml(c.text)}」<cite>—— ${escapeHtml(c.source)}</cite></blockquote>`).join('');

  const aiSectionHtml = interpretations.length > 0
    ? `<section class="card"><h2>AI 深度解卦与同盘追问实录</h2>${interpretations.map((item) => {
      const roleLabel = item.role === 'user' ? '同盘追问' : `AI 解卦${item.model ? `（${item.providerName || ''} ${item.model}）` : ''}`;
      const bodyHtml = escapeHtml(item.content || '').replace(/\r?\n/g, '<br />');
      return `<div class="classic-box"><div class="classic-title">${escapeHtml(roleLabel)}</div><div class="ai-body">${bodyHtml}</div></div>`;
    }).join('')}</section>`
    : '';

  const outcomeLabels: Record<string, string> = { accurate: '准确应验', partial: '部分应验', inaccurate: '存在偏差', pending: '待验证' };
  const timingLabels: Record<string, string> = { early: '偏早', exact: '吻合', on_time: '吻合', late: '偏晚', missed: '未应验', na: '不适用' };
  const verificationHtml = verification
    ? `<section class="card"><h2>本地验卦复盘记录</h2>
      <p><strong>应验结论：</strong>${escapeHtml((verification.outcome && outcomeLabels[verification.outcome]) || verification.outcome || '待验证')}${verification.accuracyScore ? ` ｜ <strong>准确度：</strong>${escapeHtml(verification.accuracyScore)} / 5` : ''}${verification.timingMatch ? ` ｜ <strong>应期对照：</strong>${escapeHtml(timingLabels[verification.timingMatch] || verification.timingMatch)}` : ''}</p>
      ${Array.isArray(verification.feedbackTags) && verification.feedbackTags.length > 0 ? `<p><strong>反馈标签：</strong>${verification.feedbackTags.map((tag) => `<span class="badge accent">${escapeHtml(tag)}</span>`).join(' ')}</p>` : ''}
      ${verification.actualEvent ? `<p><strong>实际发生：</strong>${escapeHtml(verification.actualEvent)}</p>` : ''}
      ${verification.userNotes ? `<p class="note"><strong>用户复盘：</strong>${escapeHtml(verification.userNotes)}</p>` : ''}
    </section>`
    : '';

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'" />
<title>易学排盘卷宗 · ${escapeHtml(hexagrams.ben.fullName)} · ${escapeHtml(chart.chartId)}</title>
<style>
  body { margin: 0; padding: 28px 16px; background: #F6F1E7; color: #1F1E1C; font-family: "Noto Serif SC", "Songti SC", "STSong", "SimSun", serif; line-height: 1.75; }
  .scroll { max-width: 920px; margin: 0 auto; background: #FBF8F1; border: 1px solid #D8CCB8; box-shadow: 0 8px 28px rgba(31,30,28,.07); padding: 32px 36px; }
  header { border-bottom: 2px solid #A93226; padding-bottom: 16px; margin-bottom: 20px; display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; flex-wrap: wrap; }
  h1 { margin: 0; font-size: 24px; letter-spacing: 2px; }
  .seal { border: 2px solid #A93226; color: #A93226; padding: 2px 8px; font-size: 13px; font-weight: bold; letter-spacing: 1px; }
  .meta { font-size: 14px; color: #4A443C; margin: 8px 0 0; }
  .hex-grid { display: flex; gap: 20px; flex-wrap: wrap; margin: 18px 0; }
  .hex-card { flex: 1; min-width: 170px; background: #F6F1E7; border: 1px solid #DFD4C2; padding: 14px; text-align: center; }
  .hex-card h3 { margin: 4px 0 8px; font-size: 16px; }
  .card { border: 1px solid #DFD4C2; background: #FFFDF8; padding: 18px 20px; margin: 18px 0; }
  h2 { margin: 0 0 12px; font-size: 17px; color: #2E5266; border-left: 3px solid #A93226; padding-left: 10px; }
  table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
  th, td { border: 1px solid #E2D8C6; padding: 7px 9px; text-align: left; }
  th { background: #F1E9DA; color: #3B352D; }
  .moving-row { background: #FDF3F0; }
  .mono { font-family: ui-monospace, "Cascadia Mono", Consolas, monospace; }
  .red { color: #A93226; font-weight: bold; }
  .sy { display: inline-block; padding: 0 5px; font-size: 12px; border-radius: 2px; margin-left: 4px; color: #fff; }
  .shi { background: #A93226; }
  .ying { background: #2E5266; }
  .badge { display: inline-block; font-size: 12px; padding: 1px 6px; border-radius: 2px; border: 1px solid #CBBFA8; margin: 1px; }
  .badge.good { background: #E9F3EC; color: #1E6B3A; border-color: #B4D4BE; }
  .badge.danger { background: #FCECEB; color: #A93226; border-color: #E2B4AF; }
  .badge.warn { background: #FDF4E3; color: #9A6316; border-color: #E6CE9E; }
  .badge.accent { background: #E8F0F4; color: #2E5266; border-color: #B7CEDB; }
  .trend { font-size: 18px; color: #A93226; font-weight: bold; margin-bottom: 8px; }
  .source { color: #6E655A; font-size: 12.5px; }
  .note { font-size: 13.5px; color: #4A443C; margin: 10px 0 0; }
  blockquote { margin: 8px 0; padding: 8px 14px; border-left: 3px solid #CBBFA8; background: #F6F1E7; font-size: 13.5px; }
  blockquote cite { display: block; text-align: right; font-style: normal; color: #6E655A; font-size: 12.5px; }
  .classic-box { border: 1px dashed #D8CCB8; padding: 10px 14px; margin: 10px 0; }
  .classic-title { font-weight: bold; color: #2E5266; }
  .classic-quote { font-size: 15px; margin: 6px 0; }
  .classic-sub { font-size: 13px; color: #5B5348; margin: 4px 0; }
  .ai-body { font-size: 14px; color: #2B2723; margin-top: 6px; }
  footer { margin-top: 24px; padding-top: 12px; border-top: 1px solid #DFD4C2; font-size: 12.5px; color: #6E655A; }
  @media print { body { background: #fff; padding: 0; } .scroll { box-shadow: none; border: none; } }
</style>
</head>
<body>
<article class="scroll">
  <header>
    <div>
      <h1>易学排盘解卦卷宗 · ${escapeHtml(modeMeta.name)}</h1>
      <p class="meta">占问：<strong>${escapeHtml(chart.question || '（常规挂盘研习）')}</strong> ｜ 分类：${escapeHtml(chart.category.name)} ｜ 起卦：${escapeHtml(chart.casting.methodName)} ｜ 策略：${escapeHtml(strategyLabel)}</p>
      <p class="meta">干支：${escapeHtml(calendar.pillars.year.ganzhi)}年 ${escapeHtml(calendar.pillars.month.ganzhi)}月 ${escapeHtml(calendar.pillars.day.ganzhi)}日 ${escapeHtml(calendar.pillars.hour.ganzhi)}时 ｜ ${mode === 'liuyao' ? `旬空：${escapeHtml(calendar.xunkong.join('、'))} ｜ 月破：${escapeHtml(calendar.yuepo)}` : `节气旺令：${escapeHtml(calendar.seasonalStrength.season)}·${escapeHtml(calendar.seasonalStrength.旺)}旺`} ｜ 节气：${escapeHtml(calendar.solarTerm.current)}（农历${escapeHtml(calendar.lunar.display)}）</p>
    </div>
    <div class="seal">${escapeHtml(chart.chartId)}</div>
  </header>

  <section class="hex-grid">
    <div class="hex-card">
      <div>本卦</div>
      <h3>${escapeHtml(hexagrams.ben.unicode)} ${escapeHtml(hexagrams.ben.fullName)}</h3>
      ${renderHexagramSvg(hexagrams.ben.binary, movingPos)}
    </div>
    <div class="hex-card">
      <div>互卦${hexagrams.huFromChanged ? '（乾坤互变）' : ''}</div>
      <h3>${escapeHtml(hexagrams.hu.unicode)} ${escapeHtml(hexagrams.hu.fullName)}</h3>
      ${renderHexagramSvg(hexagrams.hu.binary)}
    </div>
    <div class="hex-card">
      <div>变卦（之卦）</div>
      <h3>${hexagrams.bian ? `${escapeHtml(hexagrams.bian.unicode)} ${escapeHtml(hexagrams.bian.fullName)}` : '六静无变'}</h3>
      ${renderHexagramSvg(hexagrams.bian ? hexagrams.bian.binary : hexagrams.ben.binary)}
    </div>
  </section>

  ${detailSection}

  <section class="card">
    <h2>正统理法断语与证据链</h2>
    <div class="trend">${escapeHtml(diag.trend)}</div>
    <p>${escapeHtml(diag.summary)}</p>
    <ul>${evidenceHtml}</ul>
    ${citesHtml}
  </section>

  ${aiSectionHtml}
  ${verificationHtml}

  <section class="card">
    <h2>《周易》本经原文核对</h2>
    <p><strong>《${escapeHtml(hexagrams.ben.fullName)}》卦辞：</strong>${escapeHtml(hexagrams.ben.guaci)}</p>
    <p><strong>彖传：</strong>${escapeHtml(hexagrams.ben.tuanzhuan)}</p>
    <p><strong>大象：</strong>${escapeHtml(hexagrams.ben.daxiang)}</p>
    <p class="note"><strong>古注白话精解：</strong>${escapeHtml(hexagrams.ben.guaciPlain)}</p>
  </section>

  <footer>${escapeHtml(diag.decisionBoundary)} ｜ 离线卷宗生成时间：${escapeHtml(chart.createdAt)}</footer>
</article>
</body>
</html>`;
}

export const exportScrollHtml = exportChartHtml;

/**
 * 执行内置历法、起卦概率、64 卦装卦、6 大《增删卜易》/《卜筮正宗》古例、梅花与周易七法全链路快速自检。
 *
 * @returns 自检报告
 */
export function runSelfCheck(): SelfCheckReport {
  const checks: SelfCheckItem[] = [];
  const check = (name: string, cond: unknown, detail: string): void => {
    checks.push({ name, ok: Boolean(cond), detail: String(detail) });
  };

  const lc2024 = getSolarTermsOfYear(2024).find((t) => t.name === '立春')!;
  const beforeLc = buildCalendarInfo({ datetime: new Date(lc2024.utcMs - 60000).toISOString() });
  const afterLc = buildCalendarInfo({ datetime: new Date(lc2024.utcMs + 60000).toISOString() });
  check(
    '2024立春交节前后1分钟换年换月',
    beforeLc.pillars.year.ganzhi === '癸卯' && beforeLc.pillars.month.ganzhi === '乙丑'
      && afterLc.pillars.year.ganzhi === '甲辰' && afterLc.pillars.month.ganzhi === '丙寅',
    `立春=${lc2024.cstString}; 前1分=${beforeLc.pillars.year.ganzhi}${beforeLc.pillars.month.ganzhi}; 后1分=${afterLc.pillars.year.ganzhi}${afterLc.pillars.month.ganzhi}`
  );

  const d2000 = buildCalendarInfo({ datetime: '2000-01-01 12:00:00' });
  const d2024 = buildCalendarInfo({ datetime: '2024-01-01 12:00:00' });
  check('日干支金标(2000戊午/2024甲子)', d2000.dayGanZhi === '戊午' && d2024.dayGanZhi === '甲子', `${d2000.dayGanZhi} / ${d2024.dayGanZhi}`);

  const zi23 = buildCalendarInfo({ datetime: '2024-01-01 23:30:00', useTrueSolarTime: false, dayBoundary: 'zi_23' });
  const mid00 = buildCalendarInfo({ datetime: '2024-01-01 23:30:00', useTrueSolarTime: false, dayBoundary: 'midnight_00' });
  check('晚子时23:30换日口径切换', zi23.dayGanZhi === '乙丑' && mid00.dayGanZhi === '甲子' && zi23.pillars.hour.ganzhi === '丙子' && mid00.pillars.hour.ganzhi === '丙子', `zi_23=${zi23.dayGanZhi}/${zi23.pillars.hour.ganzhi}, midnight_00=${mid00.dayGanZhi}/${mid00.pillars.hour.ganzhi}`);

  const eotFeb = getEquationOfTime(2024, 2, 12);
  const eotNov = getEquationOfTime(2024, 11, 3);
  const cdSolar = buildCalendarInfo({ datetime: '2024-06-01 12:00:00', longitude: 104.07, useTrueSolarTime: true });
  check('真太阳时均时差与成都经度差', eotFeb < -13.5 && eotFeb > -15 && eotNov > 15.5 && eotNov < 17 && cdSolar.trueSolar.longitudeOffsetMinutes < -63, `Feb12=${eotFeb}m, Nov3=${eotNov}m, 成都经度差=${cdSolar.trueSolar.longitudeOffsetMinutes}m`);

  const leap2023 = solarToLunar(2023, 3, 22);
  const leap2025 = solarToLunar(2025, 7, 25);
  check('紫金山标准闰月农历(2023闰二/2025闰六)', leap2023.isLeap && leap2023.month === 2 && leap2025.isLeap && leap2025.month === 6, `${leap2023.display} / ${leap2025.display}`);

  const sampleN = 20000;
  const dCnt: Record<number, number> = { 6: 0, 7: 0, 8: 0, 9: 0 };
  const cCnt: Record<number, number> = { 6: 0, 7: 0, 8: 0, 9: 0 };
  for (let i = 0; i < sampleN; i++) {
    dCnt[castSingleStep('dayan', 1).value]++;
    cCnt[castSingleStep('coins', 1).value]++;
  }
  const dOk = Math.abs(dCnt[6] / sampleN - 1 / 16) < 0.012
    && Math.abs(dCnt[7] / sampleN - 5 / 16) < 0.015
    && Math.abs(dCnt[8] / sampleN - 7 / 16) < 0.015
    && Math.abs(dCnt[9] / sampleN - 3 / 16) < 0.015;
  const cOk = Math.abs(cCnt[6] / sampleN - 1 / 8) < 0.015
    && Math.abs(cCnt[7] / sampleN - 3 / 8) < 0.015
    && Math.abs(cCnt[8] / sampleN - 3 / 8) < 0.015
    && Math.abs(cCnt[9] / sampleN - 1 / 8) < 0.015;
  check('大衍筮法概率收敛(1/16,5/16,7/16,3/16)', dOk, Object.entries(dCnt).map(([k, v]) => `${k}:${((v / sampleN) * 100).toFixed(2)}%`).join(' '));
  check('三钱金钱卦概率收敛(1/8,3/8,3/8,1/8)', cOk, Object.entries(cCnt).map(([k, v]) => `${k}:${((v / sampleN) * 100).toFixed(2)}%`).join(' '));

  const c1 = divine({ mode: 'liuyao', method: 'manual', lines: [8, 6, 7, 7, 7, 7], category: 'health', ganzhiOverride: { monthBranch: '申', dayGanZhi: '戊午' } });
  check('古例1 遁之姤(回头克/乾宫金生亥水子孙)', c1.liuyao!.palace === '乾' && c1.liuyao!.shiLine === 2 && c1.liuyao!.lines[0].liushen === '勾陈' && c1.liuyao!.lines[1].changed?.liuqin === '子孙' && c1.liuyao!.lines[1].relations?.huitouke, `L2->${c1.liuyao!.lines[1].changed?.liuqin}${c1.liuyao!.lines[1].changed?.ganzhi}`);

  const c2 = divine({ mode: 'liuyao', method: 'manual', lines: [7, 7, 7, 9, 7, 7], category: 'house', ganzhiOverride: { monthBranch: '辰', dayGanZhi: '戊申' } });
  check('古例2 乾之小畜(变爻本宫父母/暗动/化合/月破)', c2.liuyao!.patterns.isLiuchong && c2.liuyao!.lines[5].isYuepo && c2.liuyao!.lines[3].changed?.liuqin === '父母' && c2.liuyao!.lines[3].relations?.huahe && c2.liuyao!.lines[1].isAndong, `L4->${c2.liuyao!.lines[3].changed?.liuqin}${c2.liuyao!.lines[3].changed?.ganzhi}, L2暗动=${c2.liuyao!.lines[1].isAndong}`);

  const c3 = divine({ mode: 'liuyao', method: 'manual', lines: [9, 7, 8, 7, 9, 8], category: 'wealth', ganzhiOverride: { monthBranch: '酉', dayGanZhi: '辛亥' } });
  check('古例3 兑之解(化退/化空/回头生/动不言散)', c3.liuyao!.lines[0].liushen === '白虎' && c3.liuyao!.lines[4].relations?.huatui && c3.liuyao!.lines[0].relations?.huakong && c3.liuyao!.lines[0].relations?.huitousheng && !c3.liuyao!.lines[0].isRipo, `L5化退=${c3.liuyao!.lines[4].relations?.huatui}, L1化空=${c3.liuyao!.lines[0].relations?.huakong}`);

  const c4 = divine({ mode: 'liuyao', method: 'manual', lines: [6, 8, 9, 8, 6, 7], category: 'exam', ganzhiOverride: { monthBranch: '卯', dayGanZhi: '甲申' } });
  const sh4 = c4.liuyao!.sanhe.find((s) => s.element === '水' && s.complete);
  check('古例4 艮之益(三合水财局生世/上爻暗动)', c4.liuyao!.lines[0].liushen === '青龙' && c4.liuyao!.lines[5].isAndong && Boolean(sh4) && sh4!.liuqin === '妻财' && sh4!.feedsShi, sh4 ? sh4.note : '未检出');

  const c5 = divine({ mode: 'liuyao', method: 'manual', lines: [8, 7, 7, 7, 8, 6], category: 'marriage_male', ganzhiOverride: { monthBranch: '子', dayGanZhi: '癸酉' } });
  check('古例5 恒之鼎(癸日玄武/上爻动空回头生)', c5.liuyao!.palace === '震' && c5.liuyao!.shiLine === 3 && c5.liuyao!.lines[0].liushen === '玄武' && c5.liuyao!.lines[5].relations?.huitousheng && c5.liuyao!.lines[5].isXunkong, `初爻=${c5.liuyao!.lines[0].liushen}, L6回头生=${c5.liuyao!.lines[5].relations?.huitousheng}`);

  const c6 = divine({ mode: 'liuyao', method: 'manual', lines: [8, 8, 7, 8, 7, 8], category: 'missing', ganzhiOverride: { monthBranch: '辰', dayGanZhi: '丁巳' } });
  const fu6 = c6.liuyao!.lines[1].fushen;
  check('古例6 水山蹇(兑宫本宫伏神妻财丁卯/伏生飞)', c6.liuyao!.palace === '兑' && c6.liuyao!.shiLine === 4 && c6.liuyao!.lines[0].liushen === '朱雀' && fu6?.liuqin === '妻财' && fu6?.ganzhi === '丁卯' && fu6?.relationToFei === '伏生飞(泄气)', fu6 ? `${fu6.liuqin}${fu6.ganzhi} ${fu6.relationToFei}` : '无伏神');

  const mhQian = divine({ mode: 'meihua', method: 'manual', lines: [7, 9, 7, 7, 7, 7], datetime: '2024-05-10 10:00:00' });
  const mhKeys = JSON.stringify(mhQian.meihua);
  const mhPure = mhQian.liuyao === null && !mhKeys.includes('"liuqin"') && !mhKeys.includes('"liushen"') && !mhKeys.includes('"shiLine"');
  check('梅花易数乾坤无互互其变卦与严不混派', mhQian.meihua!.huFromChanged && mhQian.hexagrams.hu.fullName === '天风姤' && mhPure, `huFromChanged=${mhQian.meihua!.huFromChanged}, hu=${mhQian.hexagrams.hu.fullName} (常规互=${mhQian.meihua!.standardHuHexagram.fullName})`);

  const zy3a = divine({ mode: 'zhouyi', method: 'manual', lines: [7, 7, 7, 9, 9, 9] });
  const zy3b = divine({ mode: 'zhouyi', method: 'manual', lines: [9, 9, 9, 7, 7, 7] });
  const zy6q = divine({ mode: 'zhouyi', method: 'manual', lines: [9, 9, 9, 9, 9, 9] });
  const zy6k = divine({ mode: 'zhouyi', method: 'manual', lines: [6, 6, 6, 6, 6, 6] });
  check(
    '周易古筮朱熹变占(三爻前十/后十 + 乾用九/坤用六)',
    zy3a.zhouyi!.isFirstTen === true && zy3b.zhouyi!.isFirstTen === false
      && zy6q.zhouyi!.primaryTexts[0].sourceType === 'yong' && zy6q.zhouyi!.primaryTexts[0].label.includes('用九')
      && zy6k.zhouyi!.primaryTexts[0].sourceType === 'yong' && zy6k.zhouyi!.primaryTexts[0].label.includes('用六'),
    `3a=${zy3a.zhouyi!.ruleName}; 3b=${zy3b.zhouyi!.ruleName}; 6q=${zy6q.zhouyi!.primaryTexts[0].label}`
  );

  const passed = checks.filter((c) => c.ok).length;
  const failed = checks.length - passed;
  return { passed, failed, total: checks.length, ok: failed === 0, checks };
}
