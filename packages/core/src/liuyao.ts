import { LINE_META } from './casting';
import ganzhiRulesData from './data/ganzhi-rules.json';
import hexagramsData from './data/hexagrams.json';
import trigramsData from './data/trigrams.json';
import categoriesData from './data/yongshen-categories.json';
import type {
  BranchMeta,
  CalendarInfo,
  ChangedLineInfo,
  ClassicalCitation,
  CustomYongshen,
  EarthlyBranch,
  ElementAction,
  EvidenceItem,
  FiveElement,
  GanzhiRulesData,
  HexagramData,
  IllnessDuration,
  LineBit,
  LineChangeRelations,
  LineValue,
  Liuqin,
  LiuyaoAnalysis,
  LiuyaoDiagnosis,
  LiuyaoExtraOptions,
  LiuyaoLine,
  LiuyaoPatterns,
  LiuyaoWeightsConfig,
  SanheFormation,
  SeasonalStage,
  ShenshaHit,
  ShenshaRule,
  StaticNajiaLine,
  StrategyConfig,
  SubjectRole,
  TrigramData,
  YingqiCandidate,
  YongshenCategory
} from './types';

const TRIGRAMS = trigramsData as unknown as TrigramData[];
const HEXAGRAMS = hexagramsData as unknown as HexagramData[];
const GANZHI = ganzhiRulesData as unknown as GanzhiRulesData;
const CATEGORIES = categoriesData as unknown as YongshenCategory[];

const TRIGRAM_BY_NAME = new Map<string, TrigramData>(TRIGRAMS.map((t) => [t.name, t]));
const HEX_BY_BINARY = new Map<string, HexagramData>(HEXAGRAMS.map((h) => [h.binary, h]));
const PURE_HEX_BY_PALACE = new Map<string, HexagramData>(
  HEXAGRAMS.filter((h) => h.palaceRank === '本宫').map((h) => [h.palace, h])
);
const BRANCH_MAP = new Map<string, BranchMeta>(GANZHI.earthlyBranches.map((b) => [b.name, b]));
const CATEGORY_MAP = new Map<string, YongshenCategory>(CATEGORIES.map((c) => [c.id, c]));

const ALL_LIUQIN: readonly Liuqin[] = ['父母', '兄弟', '官鬼', '妻财', '子孙'];
const SEASON_RESIDUAL_ELEMENT: Partial<Record<EarthlyBranch, FiveElement>> = { 辰: '木', 未: '火', 戌: '金', 丑: '水' };
const GENERATES = GANZHI.wuxing.generates;
const CONTROLS = GANZHI.wuxing.controls;
const LIUCHONG_MAP = GANZHI.branchRelations.liuchong.map;
const LIUHE_MAP = GANZHI.branchRelations.liuhe.map;
const CHANGSHENG_MAP = GANZHI.twelveChangsheng.branchToStage;
const JINSHEN_MAP = GANZHI.jintuiShen.jinShen;
const TUISHEN_MAP = GANZHI.jintuiShen.tuiShen;

const RULE_GLOSSARY: Record<string, string> = {
  yuepo: '《增删卜易·月破章》：与月建相冲为月破，目前受克无力，须待出月、实破或合破方有用。',
  andong: '《增删卜易·日辰章》：旺相静爻逢日辰相冲为暗动，力量等同明动，且有隐秘迅速发动之象。',
  ripo: '《增删卜易·日辰章》：休囚无气之静爻逢日辰相冲为日破，冲散无用。',
  dong_bu_san: '《增删卜易·元神忌神衰旺章》：神兆机于动，动爻逢日冲不言散，旺相者冲之愈速。',
  xunkong_fake: '《增删卜易·旬空章》：旺相、发动、得生扶或动化空者皆非真空，待出空、冲空填实即应。',
  xunkong_true: '《增删卜易·旬空章》：春土夏金秋木冬火，静而休囚死绝又无生扶兼空者为真空，到底无用。',
  huitousheng: '《增删卜易·动变章》：动爻变出之爻回头生助本位动爻，如春木得雨，吉力倍增。',
  huitouke: '《增删卜易·动变章》：动爻变出之爻回头克制本位动爻，乃自身化祸，最凶之象。',
  huajin: '《增删卜易·进神退神章》：亥化子、寅化卯、巳化午、申化酉、丑辰未戌顺进为化进神，用神化进如春木日荣。',
  huatui: '《增删卜易·进神退神章》：子化亥、卯化寅、午化巳、酉化申、辰丑戌未逆退为化退神，用神化退渐消渐减。',
  huahe: '《增删卜易·六合章》：动爻与本位变爻六合，贪合忘生、贪合忘克，须待日辰冲开变爻方效。',
  huachong: '《增删卜易·反伏章》：动爻化出相冲地支为爻变反吟，主事体反复波折。',
  huakong: '《增删卜易·旬空章》：动爻变出旬空地支，目下暂未应验，须待变爻出空填实之日方验。',
  huapo: '《增删卜易·月破章》：动爻变出月破地支，变爻力量大减，待实破或出月方起效。',
  huamu: '《增删卜易·生旺墓绝章》：动爻化入自身五行墓库（木未火戌金丑水土辰），主收敛受困，待冲墓而出。',
  huajue: '《增删卜易·生旺墓绝章》：动爻化入绝地（金寅木申火亥水土巳），衰绝为凶；若土化巳有气则论生不论绝。',
  fuyin: '《增删卜易·反伏章》：动爻变出同支为伏吟，主忧郁迟滞、久拖难进。',
  fushen: '《卜筮正宗》《增删卜易·飞伏神章》：用神不上卦时从本宫八纯卦同位借取伏神，须察飞伏生克与冲飞提伏条件。',
  liuchong_hex: '《增删卜易·六冲章》：六冲卦主急、散、变动；近病逢冲即愈，久病逢冲则危，婚姻忌冲。',
  liuhe_hex: '《增删卜易·六合章》：六合卦主和合、持久、缓滞；婚姻合作大吉，官司久病忌合。',
  sanhe: '《增删卜易·六合章》：申子辰水、亥卯未木、寅午戌火、巳酉丑金成三合局，合用神原神大吉，合忌神大凶。'
};

/**
 * 计算两五行之间的生克关系（以 target 为受作用方，actor 为施作用方）。
 *
 * @param actor 施加作用五行
 * @param target 承受作用五行
 * @returns 五行作用动词
 */
function elementAction(actor: FiveElement, target: FiveElement): ElementAction {
  if (actor === target) return '扶';
  if (GENERATES[actor] === target) return '生';
  if (CONTROLS[actor] === target) return '克';
  if (GENERATES[target] === actor) return '泄';
  return '耗';
}

/**
 * 装配任意重卦的静态京房纳甲六爻骨架（自初爻 index 0 至上爻 index 5）。
 * 变卦装六亲时可通过 palaceElementOverride 强制按本卦本宫五行装配。
 *
 * @param hexagram hexagrams.json 中的卦对象
 * @param palaceElementOverride 可选指定本宫五行（变卦必传本卦本宫五行）
 * @returns 长度为 6 的纳甲爻数组（index 0 = 初爻）
 */
export function buildStaticNajia(hexagram: HexagramData, palaceElementOverride?: FiveElement): StaticNajiaLine[] {
  const lowerTri = TRIGRAM_BY_NAME.get(hexagram.lowerTrigram)!;
  const upperTri = TRIGRAM_BY_NAME.get(hexagram.upperTrigram)!;
  const palaceElement = palaceElementOverride || hexagram.palaceElement;
  const matrix = GANZHI.wuxing.matrix[palaceElement];

  const rows: StaticNajiaLine[] = [];
  for (let i = 0; i < 6; i++) {
    const isInner = i < 3;
    const stem = isInner ? lowerTri.najia.innerStem : upperTri.najia.outerStem;
    const branch = isInner ? lowerTri.najia.innerBranches[i] : upperTri.najia.outerBranches[i - 3];
    const element = BRANCH_MAP.get(branch)!.element;
    const liuqin = matrix[element].liuqin;
    const lineText = hexagram.lines[i];
    rows.push({
      position: i + 1,
      label: lineText.label,
      yinYang: hexagram.binary[i] === '1' ? '阳' : '阴',
      bit: hexagram.binary[i] as LineBit,
      stem,
      branch,
      ganzhi: `${stem}${branch}`,
      element,
      liuqin,
      isShi: hexagram.shiLine === i + 1,
      isYing: hexagram.yingLine === i + 1,
      yaoci: lineText.yaoci,
      xiaoxiang: lineText.xiaoxiang
    });
  }
  return rows;
}

/**
 * 检测本卦动变与月日共同构成的三合局（覆盖三动成局、初三/四六配变爻成局、两动+月日/虚一待用）。
 *
 * @param lines 已装卦的六爻明细数组
 * @param calendarInfo 历法对象
 * @param palaceElement 本卦本宫五行
 * @param shiElement 世爻五行
 * @returns 检测到的三合局数组
 */
function detectSanhe(
  lines: LiuyaoLine[],
  calendarInfo: CalendarInfo,
  palaceElement: FiveElement,
  shiElement: FiveElement
): SanheFormation[] {
  const activeLines = lines.filter((l) => l.isMoving || l.isAndong);
  const results: SanheFormation[] = [];

  for (const group of GANZHI.branchRelations.sanhe) {
    const needed = group.branches;
    const liuqin = GANZHI.wuxing.matrix[palaceElement][group.resultElement].liuqin;
    const shiAct = elementAction(group.resultElement, shiElement);
    const feedsShi = shiAct === '生' || shiAct === '扶';
    const hurtsShi = shiAct === '克';

    const activeHits = needed
      .map((br) => activeLines.find((l) => l.branch === br))
      .filter((l): l is LiuyaoLine => Boolean(l));
    if (activeHits.length === 3) {
      results.push({
        type: '三动成局',
        complete: true,
        branches: needed,
        element: group.resultElement,
        liuqin,
        positions: activeHits.map((l) => l.position),
        feedsShi,
        hurtsShi,
        note: `第${activeHits.map((l) => l.position).join('、')}爻（${activeHits.map((l) => l.branch).join('')}）同动成${needed.join('')}三合${group.resultElement}局（${liuqin}局）`
      });
      continue;
    }

    for (const [p1, p2, scope] of [[1, 3, '内卦初三'], [4, 6, '外卦四六']] as const) {
      const l1 = lines[p1 - 1];
      const l2 = lines[p2 - 1];
      if (l1.isMoving && l2.isMoving && l1.changed && l2.changed) {
        const pool = [l1.branch, l2.branch, l1.changed.branch, l2.changed.branch];
        if (needed.every((br) => pool.includes(br))) {
          results.push({
            type: `${scope}动变成局`,
            complete: true,
            branches: needed,
            element: group.resultElement,
            liuqin,
            positions: [p1, p2],
            feedsShi,
            hurtsShi,
            note: `${scope}两爻同动连同变爻凑齐${needed.join('')}三合${group.resultElement}局（${liuqin}局）`
          });
          break;
        }
      }
    }
    if (results.some((r) => r.branches === needed)) continue;

    if (activeHits.length === 2) {
      const missingBranch = needed.find((br) => !activeHits.some((l) => l.branch === br))!;
      const matchedDayOrMonth: string[] = [];
      if (calendarInfo.monthBranch === missingBranch) matchedDayOrMonth.push(`月建${missingBranch}`);
      if (calendarInfo.dayBranch === missingBranch) matchedDayOrMonth.push(`日辰${missingBranch}`);
      const staticLine = lines.find((l) => !l.isMoving && !l.isAndong && l.branch === missingBranch);

      if (matchedDayOrMonth.length > 0) {
        results.push({
          type: '两动合日月成局',
          complete: true,
          branches: needed,
          element: group.resultElement,
          liuqin,
          positions: activeHits.map((l) => l.position),
          feedsShi,
          hurtsShi,
          note: `第${activeHits.map((l) => l.position).join('、')}爻发动，得${matchedDayOrMonth.join('与')}补足${missingBranch}，成${needed.join('')}三合${group.resultElement}局（${liuqin}局）`
        });
      } else if (staticLine) {
        results.push({
          type: '虚一待用',
          complete: false,
          branches: needed,
          element: group.resultElement,
          liuqin,
          positions: [...activeHits.map((l) => l.position), staticLine.position],
          missingBranch,
          feedsShi,
          hurtsShi,
          note: `第${activeHits.map((l) => l.position).join('、')}爻动而第${staticLine.position}爻${missingBranch}静，虚一待用，待冲起或值${missingBranch}之时成${group.resultElement}局（${liuqin}局）`
        });
      }
    }
  }
  return results;
}

/**
 * 收集与整理本卦常见辅助神煞（标明辅参，不覆盖五行生克主线）。
 *
 * @param calendarInfo 历法信息
 * @param lines 六爻数组
 * @returns 神煞映射列表
 */
function computeShensha(calendarInfo: CalendarInfo, lines: LiuyaoLine[]): ShenshaHit[] {
  const list: ShenshaHit[] = [];
  for (const [key, rawCfg] of Object.entries(GANZHI.shensha)) {
    if (key === 'note' || typeof rawCfg === 'string') continue;
    const cfg = rawCfg as ShenshaRule;
    const basisVal = cfg.basis === 'dayStem'
      ? calendarInfo.dayStem
      : cfg.basis === 'monthBranch'
        ? calendarInfo.monthBranch
        : calendarInfo.dayBranch;
    const raw = cfg.table[basisVal];
    const branches = Array.isArray(raw) ? raw : [raw];
    const hitPositions = lines.filter((l) => branches.includes(l.branch)).map((l) => l.position);
    list.push({
      id: key,
      name: cfg.name,
      branches,
      hitPositions,
      meaning: cfg.meaning
    });
  }
  return list;
}

const DEFAULT_LIUYAO_WEIGHTS: LiuyaoWeightsConfig = {
  monthWeight: 1.0,
  dayWeight: 1.0,
  movingLineWeight: 1.2,
  xunkongPenalty: 1.0,
  yuepoPenalty: 1.0,
  andongBonus: 1.0,
  shiYingWeight: 1.0,
  includeShenshaInPrompt: false,
  strictClassicPriority: 'zengshan',
  yingqiBias: 'balanced'
};

const PROXY_LIUQIN_MAP: Partial<Record<SubjectRole, Liuqin>> = {
  parent: '父母',
  spouse_wife: '妻财',
  spouse_husband: '官鬼',
  child: '子孙',
  sibling: '兄弟'
};

const VALID_CUSTOM_YONGSHEN = new Set<string>(['世爻', '应爻', '父母', '兄弟', '官鬼', '妻财', '子孙']);
const VALID_SUBJECT_ROLES = new Set<string>(['self', 'parent', 'spouse_wife', 'spouse_husband', 'child', 'sibling', 'other']);

/**
 * 解析六爻占问的代占身份（self/parent/spouse_wife/spouse_husband/child/sibling/other）与占病近久标记。
 *
 * @param categoryId 占问分类 ID
 * @param extraOptions 附加选项（question, subjectRole, illnessDuration）
 * @returns 解析结果
 */
function resolveSubjectContext(
  categoryId: string,
  extraOptions: LiuyaoExtraOptions = {}
): { subjectRole: SubjectRole; autoDetectedProxy: boolean; illnessDuration: IllnessDuration | null } {
  const question = String(extraOptions.question || '').trim();
  const explicitRole = String(extraOptions.subjectRole || '').trim();
  let subjectRole: SubjectRole | '' = VALID_SUBJECT_ROLES.has(explicitRole) ? (explicitRole as SubjectRole) : '';
  let autoDetectedProxy = false;

  const isEscapedServant = /逃仆/.test(question);
  const isExplicitSelf = /(自占|我自己|自己|本人)/.test(question);
  const hasExplicitProxyCue = /(替|帮|为|给|代).{0,3}(父|母|爸爸|妈妈|老爸|老妈|父母|爷爷|奶奶|外公|外婆|长辈|儿子|女儿|孩子|小孩|宝宝|娃|丈夫|老公|妻子|老婆|哥哥|弟弟|姐姐|妹妹|朋友|同事)|占(父|母|子|女|夫|妻|兄|弟|姐|妹)/.test(question);
  const isImplicitProxyCategory = categoryId === 'health' || categoryId === 'missing';

  if (!subjectRole && !isEscapedServant && !isExplicitSelf && question && (isImplicitProxyCategory || hasExplicitProxyCue)) {
    if (/(占父|占母|父亲|母亲|爸爸|妈妈|老爸|老妈|父母|爷爷|奶奶|外公|外婆|长辈)/.test(question)) subjectRole = 'parent';
    else if (/(占子|占女|儿子|女儿|孩子|小孩|宝宝|娃)/.test(question)) subjectRole = 'child';
    else if (/(占夫|丈夫|老公|男友|男朋友)/.test(question)) subjectRole = 'spouse_husband';
    else if (/(占妻|妻子|老婆|女友|女朋友)/.test(question)) subjectRole = 'spouse_wife';
    else if (/(占兄|占弟|占姐|占妹|哥哥|弟弟|姐姐|妹妹|朋友|同事)/.test(question)) subjectRole = 'sibling';
    if (subjectRole) autoDetectedProxy = true;
  }

  let illnessDuration: IllnessDuration | null = null;
  if (categoryId === 'health') {
    const explicitIllness = String(extraOptions.illnessDuration || '').trim();
    if (explicitIllness === 'acute' || explicitIllness === 'chronic') {
      illnessDuration = explicitIllness;
    } else if (/(近病|新病|突发|刚得|感冒|发烧|急性)/.test(question)) {
      illnessDuration = 'acute';
    } else if (/(久病|慢性|多年|长年|顽疾|重病|晚期|旧疾)/.test(question)) {
      illnessDuration = 'chronic';
    }
  }

  return { subjectRole: subjectRole || 'self', autoDetectedProxy, illnessDuration };
}

interface LiuyaoDiagnosisContext {
  lines: LiuyaoLine[];
  calendarInfo: CalendarInfo;
  benHex: HexagramData;
  bianHex: HexagramData | null;
  categoryId: string;
  sanhe: SanheFormation[];
  hexPatterns: LiuyaoPatterns;
  shensha?: ShenshaHit[];
  strategyConfig?: Partial<StrategyConfig> | null;
  extraOptions?: LiuyaoExtraOptions;
}

/**
 * 依据《增删卜易》原则定位主用神、原神、忌神、仇神，并结合 strategyConfig 生成结构化可审计断卦结论与应期候选。
 * 严禁使用机械百分比打分，每条断语附带盘面事实与古籍出处。
 *
 * @param ctx 排盘上下文
 * @returns 分类用神定位与诊断结论对象
 */
function buildLiuyaoDiagnosis(ctx: LiuyaoDiagnosisContext): LiuyaoDiagnosis {
  const {
    lines,
    calendarInfo,
    benHex,
    bianHex,
    categoryId,
    sanhe,
    hexPatterns,
    shensha = [],
    strategyConfig = null,
    extraOptions = {}
  } = ctx;
  const lw: LiuyaoWeightsConfig = { ...DEFAULT_LIUYAO_WEIGHTS, ...(strategyConfig?.liuyaoWeights || {}) };
  const aiStyle = strategyConfig?.aiReadingStyle;
  const directness = aiStyle?.directness || 'balanced';
  const appliedGuidelines = (aiStyle?.customGuidelines || [])
    .filter((g) => g && g.rule && (!g.scope || g.scope === 'all' || g.scope === 'liuyao'));

  const cat = CATEGORY_MAP.get(categoryId) || null;
  const shiLineObj = lines[benHex.shiLine - 1];
  const yingLineObj = lines[benHex.yingLine - 1];
  const { subjectRole, autoDetectedProxy, illnessDuration } = resolveSubjectContext(categoryId, extraOptions);
  const rawCustomYongshen = String(extraOptions.customPrimaryYongshen || '').trim();
  const customPrimaryYongshen: CustomYongshen | null = VALID_CUSTOM_YONGSHEN.has(rawCustomYongshen)
    ? (rawCustomYongshen as CustomYongshen)
    : null;
  const rawCustomName = String(extraOptions.customCategoryName || '').trim().slice(0, 24);

  const proxyLiuqin = customPrimaryYongshen ? null : PROXY_LIUQIN_MAP[subjectRole];
  const useYingAsPrimary = Boolean(
    !proxyLiuqin && (
      customPrimaryYongshen === '应爻'
      || (!customPrimaryYongshen && (subjectRole === 'other' || cat?.primaryYongshen === '应爻'))
    )
  );
  const useShiAsPrimary = Boolean(
    !proxyLiuqin && !useYingAsPrimary && (
      customPrimaryYongshen === '世爻'
      || (!customPrimaryYongshen && (!cat || cat.primaryYongshen === '世爻'))
    )
  );
  const primaryLiuqin: Liuqin = useYingAsPrimary
    ? yingLineObj.liuqin
    : (useShiAsPrimary
      ? shiLineObj.liuqin
      : ((customPrimaryYongshen || proxyLiuqin || cat!.primaryYongshen) as Liuqin));

  let yongshenLines: LiuyaoLine[] = [];
  let yongshenFromFushen = false;
  if (useYingAsPrimary) {
    yongshenLines = [yingLineObj];
  } else if (useShiAsPrimary) {
    yongshenLines = [shiLineObj];
  } else {
    const onHex = lines.filter((l) => l.liuqin === primaryLiuqin);
    if (onHex.length > 0) {
      yongshenLines = [...onHex].sort((a, b) => {
        const rank = (l: LiuyaoLine): number => (
          (l.isMoving ? 14 * lw.movingLineWeight : 0)
          + (l.isAndong ? 14 * lw.andongBonus : 0)
          + (l.isLinYue ? 8 * lw.monthWeight : 0)
          + (l.isLinRi ? 8 * lw.dayWeight : 0)
          + (l.isShi ? 4 * lw.shiYingWeight : 0)
          + (l.isStrong ? 2 * ((lw.monthWeight + lw.dayWeight) / 2) : 0)
          - (l.isYuepo ? 3 * lw.yuepoPenalty : 0)
          - (l.isRipo ? 3 * lw.dayWeight : 0)
          - (l.isXunkong && lw.xunkongPenalty > 1.0 ? (l.xunkongType === '真空' ? 2.5 : 1.0) * (lw.xunkongPenalty - 1.0) : 0)
        );
        return rank(b) - rank(a);
      });
    } else {
      const fuHost = lines.find((l) => l.fushen && l.fushen.liuqin === primaryLiuqin);
      if (fuHost) {
        yongshenFromFushen = true;
        yongshenLines = [fuHost];
      }
    }
  }

  const primaryLine = yongshenLines[0] || shiLineObj;
  const primaryElement = yongshenFromFushen ? primaryLine.fushen!.element : primaryLine.element;

  const yuanshenEl = GANZHI.wuxing.generatedBy[primaryElement];
  const jishenEl = GANZHI.wuxing.controlledBy[primaryElement];
  const choushenEl = GANZHI.wuxing.generatedBy[jishenEl];
  const matrix = GANZHI.wuxing.matrix[benHex.palaceElement];
  const yuanshenLiuqin = matrix[yuanshenEl].liuqin;
  const jishenLiuqin = matrix[jishenEl].liuqin;
  const choushenLiuqin = matrix[choushenEl].liuqin;

  const yuanshenLines = lines.filter((l) => l.liuqin === yuanshenLiuqin);
  const jishenLines = lines.filter((l) => l.liuqin === jishenLiuqin);
  const choushenLines = lines.filter((l) => l.liuqin === choushenLiuqin);

  const evidenceEntries: Array<{ item: EvidenceItem; priority: number; order: number }> = [];
  const favorableEntries: Array<{ text: string; priority: number; order: number }> = [];
  const riskEntries: Array<{ text: string; priority: number; order: number }> = [];
  const yingqiRaw: Array<YingqiCandidate & { order: number }> = [];
  const yingqiSeen = new Set<string>();

  const pushEvidence = (item: EvidenceItem, priority = 500): void => {
    evidenceEntries.push({ item, priority, order: evidenceEntries.length });
  };
  const pushFavorable = (text: string, priority = 500): void => {
    favorableEntries.push({ text, priority, order: favorableEntries.length });
  };
  const pushRisk = (text: string, priority = 500): void => {
    riskEntries.push({ text, priority, order: riskEntries.length });
  };
  const addYingqi = (
    branch: EarthlyBranch,
    timingRule: string,
    explanation: string,
    source: string,
    pace: 'immediate' | 'delayed' = 'delayed'
  ): void => {
    const key = `${branch}:${timingRule}`;
    if (yingqiSeen.has(key)) return;
    yingqiSeen.add(key);
    yingqiRaw.push({ branch, timingRule, explanation, source, pace, order: yingqiRaw.length });
  };

  let posSignals = 0;
  let negSignals = 0;
  const moveScale = lw.movingLineWeight / 1.2;
  const rootScale = (lw.monthWeight + lw.dayWeight) / 2;

  if (yongshenFromFushen) {
    const fu = primaryLine.fushen!;
    const fuScale = lw.strictClassicPriority === 'bushi' ? 1.2 : 1.0;
    const fuSource = lw.strictClassicPriority === 'bushi'
      ? '《卜筮正宗·飞伏神十八问答》《增删卜易·飞伏神章》'
      : '《卜筮正宗》《增删卜易·飞伏神章》';
    pushEvidence({
      title: `用神${primaryLiuqin}不上卦，伏藏于第${primaryLine.position}爻下`,
      detail: `取本宫纯卦同位伏神「${fu.liuqin}${fu.ganzhi}${fu.element}」伏于飞神「${primaryLine.liuqin}${primaryLine.ganzhi}${primaryLine.element}」之下，关系为【${fu.relationToFei}】。${fu.usable ? '具备出伏引拔条件：' + fu.conditions.join('、') : '目下伏藏受阻：' + fu.blockers.join('、')}。`,
      source: fuSource,
      impact: fu.usable ? 'neutral' : 'negative',
      highlightLines: [primaryLine.position]
    }, 1000);
    if (fu.usable) posSignals += 1 * fuScale;
    else {
      negSignals += 2 * fuScale;
      pushRisk(`用神${primaryLiuqin}${fu.branch}${fu.element}伏藏未透（${fu.relationToFei}），须待冲克飞神或值日提挈`, Math.round(780 * fuScale));
    }
    const chongFei = LIUCHONG_MAP[primaryLine.branch];
    addYingqi(chongFei, '冲飞提伏', `逢${chongFei}（冲开飞神${primaryLine.branch}，提挈伏神${fu.branch}出伏）`, '《增删卜易·飞伏神章》', 'immediate');
    addYingqi(fu.branch, '伏神值日', `逢${fu.branch}（伏神当值现身之期）`, '《增删卜易·飞伏神章》', 'delayed');
  } else {
    const p = primaryLine;
    const strengthDesc = `${calendarInfo.monthBranch}月${p.monthStrength}（${p.monthRelation}），${calendarInfo.dayGanZhi}日${p.dayRelation}`;
    const isGoodRoot = p.isStrong && !p.isYuepo && !p.isRipo && p.xunkongType !== '真空';
    if (isGoodRoot) {
      posSignals += 2 * rootScale;
      pushFavorable(`主用神第${p.position}爻${p.liuqin}${p.ganzhi}${p.element}得时有气（${strengthDesc}）`, Math.round(740 * rootScale));
    } else {
      negSignals += 1 * rootScale;
      pushRisk(`主用神第${p.position}爻${p.liuqin}${p.ganzhi}${p.element}根基偏弱或受损（${strengthDesc}）`, Math.round(700 * rootScale));
    }
    pushEvidence({
      title: `主用神定位：第${p.position}爻 ${p.liuqin}${p.ganzhi}${p.element}${p.isShi ? '（持世）' : ''}`,
      detail: `${strengthDesc}，日建十二长生临「${p.dayChangsheng}」${p.isXunkong ? `，值旬空（${p.xunkongType}）` : ''}${p.isYuepo ? '，临月破' : ''}${p.isAndong ? '，日冲暗动' : ''}${p.isRipo ? '，休囚日破' : ''}。`,
      source: '《增删卜易·用神章》',
      impact: isGoodRoot ? 'positive' : 'negative',
      highlightLines: [p.position]
    }, 1000);

    if (p.isXunkong) {
      if (p.xunkongType === '真空') {
        negSignals += 2 * lw.xunkongPenalty;
        pushRisk(`用神${p.branch}值真空（休囚死绝且无生扶），恐难落实`, Math.round(820 * lw.xunkongPenalty));
      } else {
        if (illnessDuration !== 'acute' && lw.xunkongPenalty > 1.0) {
          negSignals += 0.6 * (lw.xunkongPenalty - 1.0);
        }
        if (illnessDuration === 'acute') {
          posSignals += 0.5;
          pushFavorable(`近病用神${p.branch}逢假空（${p.xunkongType}），依古法「近病逢空即愈」待出空/冲空见好`, Math.round(740 * lw.xunkongPenalty));
        } else {
          pushRisk(`用神${p.branch}旬空（${p.xunkongType}），目下未实，须待出空或冲空`, Math.round(720 * lw.xunkongPenalty));
        }
        addYingqi(p.branch, '出空填实', `逢${p.branch}（用神出空填实之期）`, '《增删卜易·旬空章》', 'delayed');
        addYingqi(LIUCHONG_MAP[p.branch], '冲空则实', `逢${LIUCHONG_MAP[p.branch]}（冲起旬空用神${p.branch}）`, '《增删卜易·旬空章》', 'immediate');
      }
      if (lw.xunkongPenalty >= 1.15) {
        pushEvidence({
          title: `旬空专项警示（策略加权 ${lw.xunkongPenalty.toFixed(2)}）：第${p.position}爻${p.branch}${p.xunkongType}`,
          detail: `当前策略对旬空风险提高敏感度，第${p.position}爻${p.liuqin}${p.branch}落空，未出空填实前不宜轻言成局。`,
          source: '《增删卜易·旬空章》',
          impact: p.xunkongType === '真空' ? 'negative' : 'timing',
          highlightLines: [p.position]
        }, Math.round(790 * lw.xunkongPenalty));
      }
    }
    if (p.isYuepo) {
      if (p.isRihe) {
        negSignals += 1.2 * lw.yuepoPenalty;
        pushRisk(`用神${p.branch}虽遭月破但得日辰${calendarInfo.dayBranch}六合（破而逢合有救），暂缓待合实`, Math.round(770 * lw.yuepoPenalty));
        pushEvidence({
          title: `月破逢日合：第${p.position}爻${p.branch}破而逢合`,
          detail: `第${p.position}爻${p.branch}临月破，然得日辰${calendarInfo.dayBranch}六合相挽，减凶待补，出月或填实日可挽回。`,
          source: '《增删卜易·月破章》',
          impact: 'timing',
          highlightLines: [p.position]
        }, Math.round(785 * lw.yuepoPenalty));
      } else {
        const yuepoMult = illnessDuration === 'chronic' ? 2.6 : 2.0;
        negSignals += yuepoMult * lw.yuepoPenalty;
        pushRisk(`用神${p.branch}遭月建${calendarInfo.monthBranch}冲破${illnessDuration === 'chronic' ? '（久病逢月破尤忌）' : ''}，目下受损无力`, Math.round(810 * lw.yuepoPenalty));
      }
      if (lw.yuepoPenalty >= 1.15) {
        pushEvidence({
          title: `月破专项警示（策略加权 ${lw.yuepoPenalty.toFixed(2)}）：第${p.position}爻${p.branch}月破`,
          detail: `当前策略强化月破核验，第${p.position}爻${p.branch}遭月建${calendarInfo.monthBranch}冲破，须待出月或实破合破方能起用。`,
          source: '《增删卜易·月破章》',
          impact: 'negative',
          highlightLines: [p.position]
        }, Math.round(790 * lw.yuepoPenalty));
      }
      addYingqi(p.branch, '实破出月', `逢${p.branch}或出${calendarInfo.monthBranch}月（填实月破）`, '《增删卜易·月破章》', 'delayed');
      addYingqi(LIUHE_MAP[p.branch], '合破补救', `逢${LIUHE_MAP[p.branch]}（六合补破）`, '《增删卜易·月破章》', 'delayed');
    }
    if (p.dayChangsheng === '墓') {
      pushEvidence({
        title: `用神入日墓：第${p.position}爻${p.branch}${p.element}墓于${calendarInfo.dayBranch}日`,
        detail: `用神于日建十二长生临「墓」，主当前受困、蔽塞或暂难施展，待冲开日墓或用神旺相之期而出。`,
        source: '《增删卜易·生旺墓绝章》',
        impact: 'timing',
        highlightLines: [p.position]
      }, Math.round(725 * lw.dayWeight));
      addYingqi(LIUCHONG_MAP[calendarInfo.dayBranch], '冲开日墓', `逢${LIUCHONG_MAP[calendarInfo.dayBranch]}（冲开日辰墓库${calendarInfo.dayBranch}，提用神出墓）`, '《增删卜易·生旺墓绝章》', 'immediate');
    } else if (!p.isStrong && p.dayChangsheng === '绝' && !(p.element === '土' && calendarInfo.dayBranch === '巳')) {
      negSignals += 1.0 * lw.dayWeight;
      pushRisk(`用神${p.branch}${p.element}休囚无气兼临日绝（${calendarInfo.dayBranch}日），根基枯竭`, Math.round(750 * lw.dayWeight));
      pushEvidence({
        title: `用神休囚临日绝：第${p.position}爻${p.branch}绝于${calendarInfo.dayBranch}日`,
        detail: `休囚无扶之用神兼在日建十二长生落「绝」位，力微难振，须得强力生扶或旺月救起。`,
        source: '《增删卜易·生旺墓绝章》',
        impact: 'negative',
        highlightLines: [p.position]
      }, Math.round(745 * lw.dayWeight));
    }
    if (p.isMoving && p.relations && p.changed) {
      const r = p.relations;
      const cb = p.changed.branch;
      if (p.isRihe || p.isYuehe) {
        pushEvidence({
          title: `用神动而逢${p.isRihe ? '日合' : '月合'}：第${p.position}爻${p.branch}`,
          detail: `用神发动却与${p.isRihe ? `日辰${calendarInfo.dayBranch}` : `月建${calendarInfo.monthBranch}`}六合，暂呈绊住之象，须待冲开合绊之期方能畅行发力。`,
          source: '《增删卜易·六合章》',
          impact: 'timing',
          highlightLines: [p.position]
        }, Math.round(730 * moveScale));
        addYingqi(LIUCHONG_MAP[p.branch], '冲开合绊', `逢${LIUCHONG_MAP[p.branch]}（冲去日月合神，解开用神${p.branch}动合羁绊）`, '《增删卜易·六合章》', 'immediate');
      }
      if (r.huitousheng || r.huajin) {
        posSignals += 2 * moveScale;
        const tag = [r.huitousheng && '回头生', r.huajin && '化进神'].filter(Boolean).join('、');
        pushFavorable(`用神第${p.position}爻发动化出${p.changed.liuqin}${p.changed.ganzhi}（${tag}），势头向好`, Math.round(780 * moveScale));
        pushEvidence({
          title: `用神动变大利：${tag}`,
          detail: `第${p.position}爻${p.branch}动化${cb}（${p.changed.liuqin}${p.changed.element}），${r.huitousheng ? '变爻回头相生' : ''}${r.huajin ? '顺化进神日进无疆' : ''}。`,
          source: '《增删卜易·进神退神章》',
          impact: 'positive',
          highlightLines: [p.position]
        }, Math.round(760 * moveScale));
      }
      const effectiveHuajue = r.huajue && !(p.element === '土' && cb === '巳');
      if (r.huitouke || r.huatui || effectiveHuajue || r.huamu) {
        negSignals += (r.huitouke ? 3 : 2) * moveScale;
        const tag = [r.huitouke && '回头克', r.huatui && '化退神', effectiveHuajue && '化绝', r.huamu && '化墓'].filter(Boolean).join('、');
        pushRisk(`用神第${p.position}爻动化${p.changed.liuqin}${p.changed.ganzhi}（${tag}），构成关键阻力或反噬`, Math.round((r.huitouke ? 860 : 790) * moveScale));
        pushEvidence({
          title: `用神动变受制：${tag}`,
          detail: `第${p.position}爻${p.branch}动化${cb}（${p.changed.liuqin}${p.changed.element}），${r.huitouke ? '变爻回头克制本爻，须高度防范' : ''}${r.huatui ? '化退神主势头减退、后劲不足' : ''}${r.huamu ? '化入墓库暂受困滞' : ''}${effectiveHuajue ? '化入绝地后力枯竭' : ''}。`,
          source: '《增删卜易·动变章》',
          impact: 'negative',
          highlightLines: [p.position]
        }, Math.round((r.huitouke ? 840 : 770) * moveScale));
        if (r.huitouke) {
          addYingqi(cb, '克神当令（凶应）', `逢${cb}（回头克神${cb}临值当令，防不利应验）`, '《增删卜易·日辰章》', 'immediate');
        }
        if (r.huamu) {
          addYingqi(LIUCHONG_MAP[cb], '冲墓而出', `逢${LIUCHONG_MAP[cb]}（冲开墓库${cb}）`, '《增删卜易·生旺墓绝章》', 'delayed');
        }
      }
      if (r.huahe) {
        addYingqi(LIUCHONG_MAP[cb], '冲开动合', `逢${LIUCHONG_MAP[cb]}（冲开动爻与变爻${cb}之六合羁绊）`, '《增删卜易·六合章》', 'immediate');
      }
      if (r.huakong) {
        addYingqi(cb, '变爻出空', `逢${cb}（变爻${cb}出空填实方应）`, '《增删卜易·旬空章》', 'delayed');
      }
      if (!r.huitouke && !r.huakong && !r.huahe) {
        addYingqi(p.branch, '动逢值日', `逢${p.branch}（用神当值）`, '《增删卜易·应期总纲》', 'immediate');
        addYingqi(LIUHE_MAP[p.branch], '动逢合住', `逢${LIUHE_MAP[p.branch]}（动待合而定局）`, '《增删卜易·应期总纲》', 'delayed');
      }
    } else if (!p.isXunkong && !p.isYuepo) {
      addYingqi(p.branch, '静逢值日', `逢${p.branch}（静爻当值）`, '《增删卜易·应期总纲》', 'delayed');
      addYingqi(LIUCHONG_MAP[p.branch], '静待冲起', `逢${LIUCHONG_MAP[p.branch]}（冲起静爻）`, '《增删卜易·应期总纲》', 'immediate');
    }
  }

  if (!useShiAsPrimary && !yongshenFromFushen && primaryLine.position !== shiLineObj.position) {
    if (!useYingAsPrimary) {
      const yongToShi = elementAction(primaryElement, shiLineObj.element);
      const yongHeShi = LIUHE_MAP[primaryLine.branch] === shiLineObj.branch;
      const yongChongShi = LIUCHONG_MAP[primaryLine.branch] === shiLineObj.branch;
      if (yongToShi === '生' || yongHeShi) {
        posSignals += 1.2 * lw.shiYingWeight;
        pushFavorable(`用神${primaryLiuqin}${primaryLine.branch}${yongToShi === '生' ? '生世' : ''}${yongHeShi ? '合世' : ''}，事来就我、易于得手`, Math.round(735 * lw.shiYingWeight));
        pushEvidence({
          title: `用神生合世爻：第${primaryLine.position}爻就世第${shiLineObj.position}爻`,
          detail: `主用神${primaryLiuqin}${primaryLine.branch}${primaryElement}对世爻${shiLineObj.liuqin}${shiLineObj.branch}${shiLineObj.element}呈${yongToShi === '生' ? '相生' : ''}${yongHeShi ? '六合' : ''}，主所求之事倾向就我。`,
          source: '《增删卜易·世应章》',
          impact: 'positive',
          highlightLines: [primaryLine.position, shiLineObj.position]
        }, Math.round(725 * lw.shiYingWeight));
      } else if (yongToShi === '克' || yongChongShi) {
        if (categoryId === 'missing') {
          posSignals += 1.0 * lw.shiYingWeight;
          pushFavorable(`用神克冲世爻（${primaryLiuqin}${primaryLine.branch}克/冲世），《行人章》主其人/物必归`, Math.round(735 * lw.shiYingWeight));
          pushEvidence({
            title: '用爻克世主必归（行人/失物特例）',
            detail: `《增删卜易·行人章》云「世克用兮人未动，用爻克世必然归」，第${primaryLine.position}爻用神${yongToShi === '克' ? '克' : '冲'}世爻为归回吉兆。`,
            source: '《增删卜易·行人章》',
            impact: 'positive',
            highlightLines: [primaryLine.position, shiLineObj.position]
          }, Math.round(730 * lw.shiYingWeight));
        } else {
          negSignals += 1.0 * lw.shiYingWeight;
          pushRisk(`用神${primaryLiuqin}${primaryLine.branch}${yongToShi === '克' ? '克' : '冲'}世爻，恐难为我用或因之受累`, Math.round(735 * lw.shiYingWeight));
          pushEvidence({
            title: `用神克冲世爻：第${primaryLine.position}爻制世第${shiLineObj.position}爻`,
            detail: `主用神反${yongToShi === '克' ? '克制' : '相冲'}世爻，主物虽存而难合己意，或得之反招压力羁绊。`,
            source: '《增删卜易·用神章》',
            impact: 'negative',
            highlightLines: [primaryLine.position, shiLineObj.position]
          }, Math.round(720 * lw.shiYingWeight));
        }
      }
    }
    if (shiLineObj.isYuepo || shiLineObj.isRipo || shiLineObj.xunkongType === '真空' || (!shiLineObj.isStrong && shiLineObj.isXunkong)) {
      negSignals += 1.0 * lw.shiYingWeight;
      pushRisk(`世爻第${shiLineObj.position}爻${shiLineObj.liuqin}${shiLineObj.branch}衰弱或空破，恐难承受主用神`, Math.round(745 * lw.shiYingWeight));
      pushEvidence({
        title: `世衰难胜用神：世爻第${shiLineObj.position}爻${shiLineObj.branch}失基`,
        detail: `世爻代表求谋者自身，今逢${shiLineObj.isYuepo ? '月破' : shiLineObj.isRipo ? '日破' : '衰空'}，纵用神得时亦恐自身条件受限而难承接。`,
        source: '《增删卜易·总论》',
        impact: 'negative',
        highlightLines: [shiLineObj.position]
      }, Math.round(735 * lw.shiYingWeight));
    }
  }

  const activeLines = lines.filter((l) => l.isMoving || l.isAndong);
  const effectiveActiveYuanshen = activeLines.filter((l) => {
    if (l.position === primaryLine.position && !yongshenFromFushen) return false;
    if (elementAction(l.element, primaryElement) !== '生') return false;
    if (l.isYuepo) return false;
    if (l.isMoving && l.relations && (l.relations.huahe || l.relations.huitouke || l.relations.huatui || l.relations.huapo)) return false;
    return true;
  });

  for (const act of activeLines) {
    if (act.position === primaryLine.position && !yongshenFromFushen) continue;
    const actToYong = elementAction(act.element, primaryElement);
    const actToShi = elementAction(act.element, shiLineObj.element);
    const changedIsYong = Boolean(act.isMoving && act.changed && act.changed.liuqin === primaryLiuqin);
    const actMode = act.isMoving ? '发动' : '暗动';
    const actScale = act.isMoving ? moveScale : lw.andongBonus;

    if (act.isMoving && act.relations?.huakong && act.changed && (actToShi === '生' || changedIsYong)) {
      posSignals += 1 * actScale;
      pushFavorable(`第${act.position}爻${act.liuqin}${act.ganzhi}发动生世或化出${act.changed.liuqin}${act.changed.branch}（旬空），待出空填实见效`, Math.round(700 * actScale));
      pushEvidence({
        title: `动爻生世/化用逢空：第${act.position}爻${act.branch}化${act.changed.branch}空`,
        detail: `第${act.position}爻${act.liuqin}${act.ganzhi}发动（${act.relations.huitousheng ? '兼得变爻回头生' : ''}），变出${act.changed.liuqin}${act.changed.branch}值旬空，目下暂未显应，待${act.changed.branch}出空即应。`,
        source: '《增删卜易·元神忌神衰旺章》',
        impact: 'timing',
        highlightLines: [act.position, shiLineObj.position]
      }, Math.round(710 * Math.max(actScale, lw.xunkongPenalty)));
      addYingqi(act.changed.branch, '变爻出空', `逢${act.changed.branch}（变爻${act.changed.liuqin}${act.changed.branch}出空填实方应）`, '《增删卜易·元神忌神衰旺章》', 'delayed');
    }
    if (actToYong === '生') {
      const isBound = Boolean(act.isMoving && act.relations?.huahe);
      const isHurt = Boolean(act.isMoving && act.relations && (act.relations.huitouke || act.relations.huakong || act.relations.huatui));
      if (isBound && act.changed) {
        pushRisk(`原神第${act.position}爻${act.liuqin}${act.branch}${actMode}化${act.changed.branch}贪合忘生，暂难生助用神`, Math.round(720 * actScale));
        pushEvidence({
          title: `原神贪合忘生：第${act.position}爻${act.branch}化${act.changed.branch}`,
          detail: `第${act.position}爻${act.liuqin}${act.ganzhi}本欲生助用神，但动化${act.changed.branch}六合绊住，须待冲开${act.changed.branch}之期方施生扶。`,
          source: '《增删卜易·用神元神忌神仇神章》',
          impact: 'timing',
          highlightLines: [act.position, primaryLine.position]
        }, Math.round(720 * actScale));
        addYingqi(LIUCHONG_MAP[act.changed.branch], '冲开合神', `逢${LIUCHONG_MAP[act.changed.branch]}（冲去${act.changed.branch}解开原神${act.branch}之合绊，原神得以生用）`, '《增删卜易·用神元神忌神仇神章》', 'immediate');
      } else if (act.isMoving && act.relations?.huakong && act.changed) {
        posSignals += 1 * actScale;
        pushEvidence({
          title: `原神发动化空：第${act.position}爻${act.branch}化${act.changed.branch}空`,
          detail: `第${act.position}爻${act.liuqin}${act.ganzhi}发动生用神（或生世），因化出旬空${act.changed.branch}，目下暂未到手，待${act.changed.branch}出空即应。`,
          source: '《增删卜易·元神忌神衰旺章》',
          impact: 'timing',
          highlightLines: [act.position, primaryLine.position]
        }, Math.round(700 * Math.max(actScale, lw.xunkongPenalty)));
        addYingqi(act.changed.branch, '变爻出空', `逢${act.changed.branch}（变爻出空填实，原神发力生用）`, '《增删卜易·元神忌神衰旺章》', 'delayed');
      } else if (!isHurt) {
        posSignals += 2 * actScale;
        pushFavorable(`原神第${act.position}爻${act.liuqin}${act.ganzhi}${actMode}生扶用神，来源有力`, Math.round(760 * actScale));
        pushEvidence({
          title: `原神有力相生：第${act.position}爻${act.liuqin}${act.ganzhi}${actMode}`,
          detail: `${act.liuqin}${act.branch}${act.element}${actMode}生助主用神${primaryElement}，为成事之核心助力。`,
          source: '《增删卜易·元神忌神衰旺章》',
          impact: 'positive',
          highlightLines: [act.position, primaryLine.position]
        }, Math.round(750 * actScale));
        if (act.isXunkong) {
          addYingqi(act.branch, '原神出空', `逢${act.branch}（动空原神出空生用）`, '《增删卜易·旬空章》', 'delayed');
        }
      }
    } else if (actToYong === '克') {
      const isRetreating = Boolean(act.isMoving && act.relations && (act.relations.huatui || act.relations.huitouke));
      const isBound = Boolean(act.isMoving && act.relations?.huahe);
      const isWeakened = act.isYuepo || act.isRipo || Boolean(act.isMoving && act.relations && act.changed && (
        act.relations.huakong
        || act.relations.huapo
        || act.relations.huamu
        || (act.relations.huajue && !(act.element === '土' && act.changed.branch === '巳'))
      ));
      const bridgeYuanshen = effectiveActiveYuanshen.find((y) => GENERATES[act.element] === y.element);

      if (bridgeYuanshen && !isRetreating && !act.isYuepo) {
        posSignals += 1.5 * actScale;
        pushFavorable(`忌神第${act.position}爻${act.liuqin}${act.branch}${actMode}与原神第${bridgeYuanshen.position}爻${bridgeYuanshen.liuqin}${bridgeYuanshen.branch}连续相生，贪生忘克成通关之吉`, Math.round(805 * actScale));
        pushEvidence({
          title: `贪生忘克（通关）：第${act.position}爻${act.element}生第${bridgeYuanshen.position}爻${bridgeYuanshen.element}转生用神`,
          detail: `本为克用之忌神第${act.position}爻与原神第${bridgeYuanshen.position}爻同动，形成「${act.liuqin}(${act.element}) → ${bridgeYuanshen.liuqin}(${bridgeYuanshen.element}) → 用神(${primaryElement})」连续相生通关，忌神贪生忘克，反助用神源远流长。`,
          source: '《增删卜易·用神元神忌神仇神章》',
          impact: 'positive',
          highlightLines: [act.position, bridgeYuanshen.position, primaryLine.position]
        }, Math.round(805 * actScale));
      } else if (isRetreating && act.relations && act.changed) {
        posSignals += 1 * actScale;
        pushFavorable(`忌神第${act.position}爻${act.liuqin}${act.ganzhi}虽动，但${act.relations.huatui ? '化退神' : '化回头克'}，自顾不暇`, Math.round(720 * actScale));
        pushEvidence({
          title: `忌神自弱：第${act.position}爻${act.liuqin}${act.branch}${act.relations.huatui ? '化退神' : '化回头克'}`,
          detail: `忌神发动但变爻${act.changed.branch}使其退气受制，克害之力大减。`,
          source: '《增删卜易·进神退神章》',
          impact: 'positive',
          highlightLines: [act.position, primaryLine.position]
        }, Math.round(720 * actScale));
      } else if (isBound && act.changed) {
        negSignals += 0.5 * actScale;
        pushRisk(`忌神第${act.position}爻${act.liuqin}${act.branch}动化${act.changed.branch}六合羁绊（贪合忘克），暂缓凶威，防冲开之期复克`, Math.round(740 * actScale));
        pushEvidence({
          title: `忌神贪合忘克：第${act.position}爻${act.branch}化${act.changed.branch}合绊`,
          detail: `忌神虽动，因与变爻${act.changed.branch}六合牵制而暂忘克用；但日后逢${LIUCHONG_MAP[act.changed.branch]}冲开合绊时仍须留心。`,
          source: '《增删卜易·六合章》',
          impact: 'timing',
          highlightLines: [act.position, primaryLine.position]
        }, Math.round(740 * actScale));
        addYingqi(LIUCHONG_MAP[act.changed.branch], '防冲开忌神合绊', `逢${LIUCHONG_MAP[act.changed.branch]}（冲去${act.changed.branch}解开忌神合绊，谨防阻滞显应）`, '《增删卜易·六合章》', 'immediate');
      } else if (isWeakened) {
        negSignals += 0.8 * actScale;
        const weakReasons = [
          act.isYuepo && '自身月破',
          act.isRipo && '自身日破',
          act.relations?.huakong && act.changed && `变爻${act.changed.branch}旬空`,
          act.relations?.huapo && '变爻月破',
          act.relations?.huamu && '动化入墓',
          act.relations?.huajue && act.changed && !(act.element === '土' && act.changed.branch === '巳') && '动化绝地'
        ].filter(Boolean).join('、');
        pushRisk(`忌神第${act.position}爻${act.liuqin}${act.ganzhi}${actMode}因${weakReasons}而克害大减`, Math.round(730 * actScale));
        pushEvidence({
          title: `失效减力忌神：第${act.position}爻${act.liuqin}${act.branch}（${weakReasons}）`,
          detail: `忌神虽动欲克用神，但因${weakReasons}而目下无力伤用，构不成强力直接凶害。`,
          source: '《增删卜易·元神忌神衰旺章》',
          impact: 'neutral',
          highlightLines: [act.position, primaryLine.position]
        }, Math.round(730 * actScale));
        if (act.isMoving && act.relations?.huakong && act.changed) {
          addYingqi(act.changed.branch, '防忌神变爻出空', `逢${act.changed.branch}（忌神变爻出空填实之期，宜提前防范）`, '《增删卜易·旬空章》', 'delayed');
        }
      } else {
        const strongJishen = Boolean(act.isMoving && act.relations && (act.relations.huajin || act.relations.huitousheng));
        negSignals += (strongJishen ? 2.5 : 2.0) * actScale;
        const jTag = strongJishen && act.relations
          ? `（${[act.relations.huajin && '化进神', act.relations.huitousheng && '回头生'].filter(Boolean).join('、')}，克害尤重）`
          : '';
        pushRisk(`忌神第${act.position}爻${act.liuqin}${act.ganzhi}${actMode}直克用神${jTag}`, Math.round((strongJishen ? 830 : 800) * actScale));
        pushEvidence({
          title: `忌神发动克用：第${act.position}爻${act.liuqin}${act.ganzhi}${actMode}${strongJishen ? '·助克' : ''}`,
          detail: `${act.liuqin}${act.branch}${act.element}${actMode}${jTag}克伤用神${primaryElement}，构成直接阻滞或损耗。`,
          source: '《增删卜易·用神元神忌神仇神章》',
          impact: 'negative',
          highlightLines: [act.position, primaryLine.position]
        }, Math.round((strongJishen ? 820 : 780) * actScale));
      }
    }
  }

  for (const sh of sanhe) {
    const shToYong = elementAction(sh.element, primaryElement);
    const isGoodSh = shToYong === '生' || shToYong === '扶' || sh.feedsShi;
    const shWeight = (sh.complete === false ? 1.0 : 2.0) * moveScale;
    if (isGoodSh) {
      posSignals += shWeight;
      pushFavorable(`${sh.note}，${sh.complete === false ? '待补齐后汇成生扶之势' : '汇成生扶大势'}`, Math.round((sh.complete === false ? 710 : 770) * moveScale));
    } else if (shToYong === '克' || sh.hurtsShi) {
      negSignals += shWeight;
      pushRisk(`${sh.note}，${sh.complete === false ? '慎防补齐后成克制之局' : '汇成克制之局'}`, Math.round((sh.complete === false ? 710 : 770) * moveScale));
    }
    pushEvidence({
      title: `三合局象${sh.complete === false ? '（虚一待用）' : ''}：${sh.branches.join('')}合${sh.element}局（${sh.liuqin}局）`,
      detail: `${sh.note}${sh.feedsShi ? '，且生扶世爻' : sh.hurtsShi ? '，且克制世爻' : ''}。`,
      source: '《增删卜易·六合章》',
      impact: sh.complete === false ? 'timing' : (isGoodSh ? 'positive' : (shToYong === '克' || sh.hurtsShi ? 'negative' : 'neutral')),
      highlightLines: sh.positions
    }, Math.round((sh.complete === false ? 700 : 740) * moveScale));
    if (sh.complete === false && sh.missingBranch) {
      addYingqi(sh.missingBranch, '三合虚一待用', `逢${sh.missingBranch}（补足${sh.branches.join('')}三合${sh.element}局所缺之支）`, '《增删卜易·六合章》', 'delayed');
    }
  }

  const yingToShi = elementAction(yingLineObj.element, shiLineObj.element);
  const shiYingChong = LIUCHONG_MAP[shiLineObj.branch] === yingLineObj.branch;
  const shiYingHe = LIUHE_MAP[shiLineObj.branch] === yingLineObj.branch;
  const shiYingText = `世爻第${shiLineObj.position}爻（${shiLineObj.liuqin}${shiLineObj.ganzhi}${shiLineObj.element}）与应爻第${yingLineObj.position}爻（${yingLineObj.liuqin}${yingLineObj.ganzhi}${yingLineObj.element}）：应${yingToShi}世${shiYingHe ? '且世应六合' : ''}${shiYingChong ? '且世应六冲' : ''}`;
  if (shiYingHe || yingToShi === '生') posSignals += 1 * lw.shiYingWeight;
  if (shiYingChong || yingToShi === '克') negSignals += 1 * lw.shiYingWeight;
  if (useYingAsPrimary) {
    if (shiYingHe || yingToShi === '生') {
      pushFavorable(`主用神应爻${yingLineObj.branch}${yingToShi === '生' ? '生世' : ''}${shiYingHe ? '合世' : ''}，对方就我、主客相投`, Math.round(720 * lw.shiYingWeight));
    } else if (shiYingChong || yingToShi === '克') {
      pushRisk(`主用神应爻${yingLineObj.branch}${yingToShi === '克' ? '克' : '冲'}世爻，对方抵牾或难以合拍`, Math.round(720 * lw.shiYingWeight));
    }
  }
  pushEvidence({
    title: '世应主客关系',
    detail: `${shiYingText}。`,
    source: '《黄金策·总断千金赋》',
    impact: (shiYingHe || yingToShi === '生') ? 'positive' : (shiYingChong || yingToShi === '克') ? 'negative' : 'neutral',
    highlightLines: [shiLineObj.position, yingLineObj.position]
  }, Math.round(620 * lw.shiYingWeight));

  if (hexPatterns.chongHeTransition || benHex.isLiuchong || benHex.isLiuhe) {
    const patternTitle = hexPatterns.chongHeTransition
      || (benHex.isLiuchong ? '本卦六冲' : '本卦六合');
    const isHealth = categoryId === 'health';
    if (isHealth && benHex.isLiuchong && illnessDuration === 'acute') {
      posSignals += 1.0;
      pushFavorable('近病逢六冲卦，《增删卜易》主急散速愈之兆', 760);
    } else if (isHealth && benHex.isLiuchong && illnessDuration === 'chronic') {
      negSignals += 1.2;
      pushRisk('久病逢六冲卦，《增删卜易》主正气难聚、病情易有急变或反复', 780);
    }
    pushEvidence({
      title: `卦体格局：${patternTitle}`,
      detail: benHex.isLiuchong
        ? (isHealth ? '六冲卦占病须严辨近久：近病逢冲易速愈，久病逢冲防危重。' : '六冲卦主变动迅速、易于离散或节奏急促，谋合作婚姻不利长久，解纠纷则易了断。')
        : '六合卦主契合稳固、节奏缓和，利于婚姻合作守成；若占疾病官司则防缠绵迁延。',
      source: '《增删卜易·六冲六合章》',
      impact: isHealth && benHex.isLiuchong && illnessDuration === 'acute'
        ? 'positive'
        : (isHealth && benHex.isLiuchong && illnessDuration === 'chronic' ? 'negative' : 'neutral'),
      highlightLines: [1, 2, 3, 4, 5, 6]
    }, 610);
  }

  if (hexPatterns.isGuaFanyin) {
    negSignals += 1.0 * moveScale;
    pushRisk('全卦六爻反吟：主事体反复迁延、进退两难或去了又回', Math.round(770 * moveScale));
    pushEvidence({
      title: '全卦格局：卦变反吟（六爻皆冲）',
      detail: '本卦与变卦六爻地支两两相冲，主事多反复、变动频仍；若非占行人归来或去旧迎新，须防功亏一篑。',
      source: '《增删卜易·反伏章》',
      impact: 'negative',
      highlightLines: [1, 2, 3, 4, 5, 6]
    }, Math.round(765 * moveScale));
  }
  if (hexPatterns.isGuaFuyin) {
    negSignals += 1.0 * moveScale;
    pushRisk('全卦伏吟：主忧郁停滞、迟疑不决或久拖难展，宜待冲破伏吟之期', Math.round(760 * moveScale));
    pushEvidence({
      title: '全卦格局：卦变伏吟（六爻地支同）',
      detail: '本卦与变卦纳支伏吟不动，主当前局面沉滞难进、心事重重，须待日辰或流月相冲引拔方有转机。',
      source: '《增删卜易·反伏章》',
      impact: 'timing',
      highlightLines: [1, 2, 3, 4, 5, 6]
    }, Math.round(755 * moveScale));
  }
  if (hexPatterns.isDuFa && hexPatterns.duFaPosition) {
    const dfLine = lines[hexPatterns.duFaPosition - 1];
    pushEvidence({
      title: `独发机锋：唯第${dfLine.position}爻（${dfLine.liuqin}${dfLine.ganzhi}）独动`,
      detail: `全卦一爻独发，「神兆机于动」，全盘成败应期重心高度集中于第${dfLine.position}爻动变。`,
      source: '《黄金策》《增删卜易》',
      impact: 'neutral',
      highlightLines: [dfLine.position]
    }, 630);
  } else if (hexPatterns.isDuJing && hexPatterns.duJingPosition) {
    const djLine = lines[hexPatterns.duJingPosition - 1];
    pushEvidence({
      title: `独静机锋：五爻乱动，唯第${djLine.position}爻（${djLine.liuqin}${djLine.ganzhi}）独静`,
      detail: `「众动取静」，第${djLine.position}爻在五动之中独静不移，往往指示关键定海神针或不变底线。`,
      source: '《黄金策·总断千金赋》',
      impact: 'neutral',
      highlightLines: [djLine.position]
    }, 630);
  }
  if (benHex.palaceRank === '游魂' || benHex.palaceRank === '归魂') {
    const isWander = benHex.palaceRank === '游魂';
    pushEvidence({
      title: `宫位卦象：${benHex.palace}宫${benHex.palaceRank}卦`,
      detail: isWander
        ? '游魂卦主精神不定、流离迁徙、心思游移或身在外地未归（占出行难归、占婚防心不定、占家宅防迁动）。'
        : '归魂卦主回归归宿、心有所系、约束难远（占行人主归来、占出行反不易远行、占失物多在近处未散）。',
      source: '《京氏易传》《黄金策》',
      impact: 'neutral',
      highlightLines: [shiLineObj.position]
    }, 560);
  }

  if (lw.includeShenshaInPrompt) {
    const hitShensha = shensha.filter((s) => s.hitPositions.length > 0);
    if (hitShensha.length > 0) {
      pushEvidence({
        title: '神煞辅参（绝不凌驾五行生克）',
        detail: hitShensha.map((s) => `${s.name}临第${s.hitPositions.join('、')}爻（${s.meaning}）`).join('；') + '。',
        source: lw.strictClassicPriority === 'bushi' ? '《卜筮正宗·神煞辅参》' : '《黄金策》《卜筮正宗》',
        impact: 'neutral',
        highlightLines: [...new Set(hitShensha.flatMap((s) => s.hitPositions))]
      }, lw.strictClassicPriority === 'bushi' ? 540 : 480);
    }
  }

  const weightsCustomized = lw.monthWeight !== 1.0 || lw.dayWeight !== 1.0 || lw.movingLineWeight !== 1.2
    || lw.xunkongPenalty !== 1.0 || lw.yuepoPenalty !== 1.0 || lw.andongBonus !== 1.0 || lw.shiYingWeight !== 1.0;
  const sortStable = <T extends { priority: number; order: number }>(arr: T[]): T[] => (
    weightsCustomized
      ? [...arr].sort((a, b) => (b.priority - a.priority) || (a.order - b.order))
      : arr
  );

  const evidenceChain = sortStable(evidenceEntries).map((e) => e.item);
  const favorableFactors = sortStable(favorableEntries).map((e) => e.text);
  const riskFactors = sortStable(riskEntries).map((e) => e.text);

  let orderedYingqi = yingqiRaw;
  let yingqiBiasNote = '按《增删卜易》远事应年月、近事应日时均衡口径排布应期。';
  if (lw.yingqiBias === 'near_term') {
    orderedYingqi = [...yingqiRaw].sort((a, b) => ((a.pace === 'immediate' ? 0 : 1) - (b.pace === 'immediate' ? 0 : 1)) || (a.order - b.order));
    yingqiBiasNote = '当前策略偏向近期快应（near_term）：优先观察日辰冲起、值日触发之短期节点。';
  } else if (lw.yingqiBias === 'conservative') {
    orderedYingqi = [...yingqiRaw].sort((a, b) => ((a.pace === 'delayed' ? 0 : 1) - (b.pace === 'delayed' ? 0 : 1)) || (a.order - b.order));
    yingqiBiasNote = '当前策略偏向保守远期（conservative）：优先以出空填实、出月实破、冲墓定局等完整周期为验期，谨防过早定断。';
  }
  const yingqiCandidates: YingqiCandidate[] = orderedYingqi.map(({ branch, timingRule, explanation, source, pace }) => ({
    branch,
    timingRule,
    explanation,
    source,
    pace
  }));

  const delta = posSignals - negSignals;
  const highPos = directness === 'cautious' ? 3.4 : directness === 'decisive' ? 2.4 : 3.0;
  const lowPos = directness === 'cautious' ? 1.4 : directness === 'decisive' ? 0.5 : 1.0;
  const lowNeg = directness === 'cautious' ? -0.6 : directness === 'decisive' ? -0.5 : -1.0;
  const highNeg = directness === 'cautious' ? -2.6 : directness === 'decisive' ? -2.4 : -3.0;
  let trend: string;
  if (delta >= highPos) trend = '顺势偏吉·有力可成';
  else if (delta >= lowPos) trend = '偏吉有辅·待时推进';
  else if (delta <= highNeg) trend = '克阻偏重·宜守慎防';
  else if (delta <= lowNeg) trend = '阻滞较多·先化解症结';
  else trend = '吉凶交织·成败系于关键节点';

  const resolvedCategory = cat
    ? { id: cat.id, name: cat.name }
    : (categoryId === 'custom'
      ? { id: 'custom', name: rawCustomName ? `自定义：${rawCustomName}` : '其他/自定义', ...(rawCustomName ? { customName: rawCustomName } : {}) }
      : { id: 'general', name: '综合占问' });
  const catLabel = resolvedCategory.name;
  const primaryRoleLabel = customPrimaryYongshen === '应爻' || (!customPrimaryYongshen && (subjectRole === 'other' || cat?.primaryYongshen === '应爻'))
    ? `应爻(${primaryLiuqin})`
    : (customPrimaryYongshen === '世爻' || useShiAsPrimary ? `世爻(${primaryLiuqin})` : primaryLiuqin);
  const summaryParts = [
    `【${catLabel}】本卦《${benHex.fullName}》${bianHex ? `之《${bianHex.fullName}》` : '（六静卦）'}，属${benHex.palace}宫（${benHex.palaceElement}·${benHex.palaceRank}），主用神取「${primaryRoleLabel}」${yongshenFromFushen ? `（伏藏于第${primaryLine.position}爻下）` : `（第${primaryLine.position}爻${primaryLine.ganzhi}${primaryLine.element}）`}。`,
    favorableFactors[0] ? `主要有利处：${favorableFactors[0]}。` : '盘面显性生扶助力有限，宜借时运与稳健蓄势。',
    riskFactors[0] ? `关键症结在：${riskFactors[0]}。` : '全卦无明显回头克破与强忌直冲，格局相对平稳。',
    yingqiCandidates[0] ? `核心应期线索可优先留意「${yingqiCandidates[0].branch}」对应之年月日时（${yingqiCandidates[0].timingRule}${lw.yingqiBias !== 'balanced' ? `；${lw.yingqiBias === 'near_term' ? '近期快应口径' : '保守周期口径'}` : ''}）。` : ''
  ].filter(Boolean);

  let classicalCitations: ClassicalCitation[];
  if (cat) {
    classicalCitations = cat.classicalMaxims.slice(0, 3);
    if (lw.strictClassicPriority === 'bushi') {
      classicalCitations = [
        { text: '用神不上卦，必向本宫纯卦寻伏神；详察飞伏生克与提挈之机。', source: '《卜筮正宗·十八问答》' },
        ...classicalCitations.slice(0, 2)
      ];
    }
  } else if (lw.strictClassicPriority === 'bushi') {
    classicalCitations = [
      { text: '卦无用神，当求伏神；察飞伏生克、参神煞象意而不夺五行主权。', source: '《卜筮正宗·十八问答》' },
      { text: '动静阴阳，反复迁变。虽万象之纷纭，须一理而融贯。', source: '《黄金策·总断千金赋》' }
    ];
  } else if (lw.strictClassicPriority === 'balanced') {
    classicalCitations = [
      { text: '吉凶神煞之多端，何如生克制化之一理。', source: '《增删卜易·序》' },
      { text: '卦无用神，当求伏神；审飞伏之生克以定隐显。', source: '《卜筮正宗》' },
      { text: '动静阴阳，反复迁变。虽万象之纷纭，须一理而融贯。', source: '《黄金策·总断千金赋》' }
    ];
  } else {
    classicalCitations = [
      { text: '吉凶神煞之多端，何如生克制化之一理。', source: '《增删卜易·序》' },
      { text: '动静阴阳，反复迁变。虽万象之纷纭，须一理而融贯。', source: '《黄金策·总断千金赋》' }
    ];
  }

  const boundaryExtra = categoryId === 'health'
    ? '【重要医学提醒】易学象数仅反映传统符号推演视角，绝不替代正规临床诊断与医嘱，身体不适请及时就医。'
    : categoryId === 'lawsuit'
      ? '【重要法律提醒】法律纠纷请以事实证据与执业律师专业意见为准，卦象仅作策略复盘参考。'
      : categoryId === 'wealth'
        ? '【重要财务提醒】投资与经营涉及真实资金风险，请基于财务数据与风控独立决策，切勿依卦象进行高杠杆投机。'
        : '【文化研习与理性边界】本断卦严格按《增删卜易》《卜筮正宗》逻辑推导，仅供传统易学研习与多视角思考，重大现实决策请结合客观事实独立判断。';

  return {
    category: resolvedCategory,
    yongshen: {
      primaryRole: primaryLiuqin,
      fromFushen: yongshenFromFushen,
      primaryPosition: primaryLine.position,
      candidatePositions: yongshenLines.map((l) => l.position),
      subjectRole,
      autoDetectedProxy,
      illnessDuration,
      customPrimaryYongshen,
      yuanshen: { liuqin: yuanshenLiuqin, positions: yuanshenLines.map((l) => l.position) },
      jishen: { liuqin: jishenLiuqin, positions: jishenLines.map((l) => l.position) },
      choushen: { liuqin: choushenLiuqin, positions: choushenLines.map((l) => l.position) },
      shiYingText
    },
    trend,
    summary: summaryParts.join(''),
    evidenceChain,
    favorableFactors,
    riskFactors,
    yingqiCandidates,
    yingqiBias: lw.yingqiBias,
    yingqiBiasNote,
    strictClassicPriority: lw.strictClassicPriority,
    appliedWeights: lw,
    appliedGuidelines,
    classicalCitations,
    keyCheckpoints: cat ? cat.keyCheckpoints : [],
    decisionBoundary: boundaryExtra
  };
}

/**
 * 京房纳甲六爻全链路排盘与规则事实引擎。
 * 严格遵循：index 0 = 初爻，变爻六亲依本卦本宫五行，水土共长生于申，动爻不言散。
 *
 * @param lineValues 长度为 6 的自下而上爻值数组（6/7/8/9）
 * @param calendarInfo buildCalendarInfo() 输出的历法对象
 * @param categoryId 占问类别 ID（对应 yongshen-categories.json）
 * @param strategyConfig 可选策略配置对象（调控解卦权重、应期倾向与历史准则）
 * @param extraOptions 可选占问语境（question, subjectRole, illnessDuration）
 * @returns 完整六爻纳甲盘面、规则事实、神煞与分类诊断报告
 */
export function analyzeLiuyao(
  lineValues: LineValue[],
  calendarInfo: CalendarInfo,
  categoryId = 'general',
  strategyConfig: Partial<StrategyConfig> | null = null,
  extraOptions: LiuyaoExtraOptions = {}
): LiuyaoAnalysis {
  const benBinary = lineValues.map((v) => LINE_META[v].bit).join('');
  const bianBinary = lineValues.map((v) => LINE_META[v].changedBit).join('');
  const movingPositions: number[] = [];
  for (let i = 0; i < 6; i++) {
    if (LINE_META[lineValues[i]].isMoving) movingPositions.push(i + 1);
  }

  const benHex = HEX_BY_BINARY.get(benBinary)!;
  const bianHex = movingPositions.length > 0 ? HEX_BY_BINARY.get(bianBinary)! : null;
  const purePalaceHex = PURE_HEX_BY_PALACE.get(benHex.palace)!;

  const benStatic = buildStaticNajia(benHex);
  const pureStatic = buildStaticNajia(purePalaceHex);
  const bianStatic = bianHex ? buildStaticNajia(bianHex, benHex.palaceElement) : null;
  const liushenList = GANZHI.liushen.linesByDayStem[calendarInfo.dayStem];

  const presentLiuqin = new Set(benStatic.map((r) => r.liuqin));
  const missingLiuqin = ALL_LIUQIN.filter((q) => !presentLiuqin.has(q));
  const fushenByPos = new Map<number, StaticNajiaLine>();
  for (const missing of missingLiuqin) {
    const hit = pureStatic.find((r) => r.liuqin === missing);
    if (hit) fushenByPos.set(hit.position, hit);
  }

  const seasonalByElement = {} as Record<FiveElement, SeasonalStage>;
  for (const stage of ['旺', '相', '休', '囚', '死'] as const) {
    seasonalByElement[calendarInfo.seasonalStrength[stage]] = stage;
  }
  const residualEl = SEASON_RESIDUAL_ELEMENT[calendarInfo.monthBranch] || null;
  const xunkongSet = new Set(calendarInfo.xunkong);

  const lines: LiuyaoLine[] = benStatic.map((row, idx) => {
    const val = lineValues[idx];
    const meta = LINE_META[val];
    const isMoving = meta.isMoving;
    const monthStrength = seasonalByElement[row.element];
    const hasResidualQi = residualEl === row.element;
    const isLinYue = row.branch === calendarInfo.monthBranch;
    const isYuepo = row.branch === calendarInfo.yuepo;
    const isYuehe = LIUHE_MAP[calendarInfo.monthBranch] === row.branch;
    const monthRelation = isLinYue ? '临月建' : `月${elementAction(calendarInfo.monthElement, row.element)}`;

    const isLinRi = row.branch === calendarInfo.dayBranch;
    const isRichong = LIUCHONG_MAP[calendarInfo.dayBranch] === row.branch;
    const isRihe = LIUHE_MAP[calendarInfo.dayBranch] === row.branch;
    const dayRelation = isLinRi ? '临日建' : `日${elementAction(calendarInfo.pillars.day.element, row.element)}`;

    const monthChangsheng = CHANGSHENG_MAP[row.element][calendarInfo.monthBranch];
    const dayChangsheng = CHANGSHENG_MAP[row.element][calendarInfo.dayBranch];
    const isXunkong = xunkongSet.has(row.branch);

    let changed: ChangedLineInfo | null = null;
    let relations: LineChangeRelations | null = null;
    if (isMoving && bianStatic) {
      const cRow = bianStatic[idx];
      const backAct = elementAction(cRow.element, row.element);
      const changedChangsheng = CHANGSHENG_MAP[row.element][cRow.branch];
      changed = {
        position: cRow.position,
        yinYang: cRow.yinYang,
        bit: cRow.bit,
        stem: cRow.stem,
        branch: cRow.branch,
        ganzhi: cRow.ganzhi,
        element: cRow.element,
        liuqin: cRow.liuqin
      };
      relations = {
        huitousheng: backAct === '生',
        huitouke: backAct === '克',
        huajin: JINSHEN_MAP[row.branch] === cRow.branch,
        huatui: TUISHEN_MAP[row.branch] === cRow.branch,
        huachong: LIUCHONG_MAP[row.branch] === cRow.branch,
        huahe: LIUHE_MAP[row.branch] === cRow.branch,
        huamu: changedChangsheng === '墓',
        huajue: changedChangsheng === '绝',
        huakong: xunkongSet.has(cRow.branch),
        huapo: cRow.branch === calendarInfo.yuepo,
        fuyin: cRow.branch === row.branch
      };
    }

    return {
      ...row,
      value: val,
      valueName: meta.name,
      ancientName: meta.ancientName,
      symbol: meta.symbol,
      isMoving,
      liushen: liushenList[idx],
      liushenMeaning: GANZHI.liushen.meanings[liushenList[idx]].imagery,
      monthStrength,
      hasResidualQi,
      isLinYue,
      isYuepo,
      isYuehe,
      monthRelation,
      isLinRi,
      isRichong,
      isRihe,
      dayRelation,
      monthChangsheng,
      dayChangsheng,
      isXunkong,
      xunkongType: null,
      isAndong: false,
      isRipo: false,
      dayChongNote: null,
      isStrong: false,
      fushen: null,
      changed,
      relations,
      badges: []
    };
  });

  const isEffectiveMover = (l: LiuyaoLine): boolean => (
    l.isMoving
    && !l.isYuepo
    && !l.relations?.huitouke
    && !l.relations?.huatui
    && !l.relations?.huapo
  );

  for (const line of lines) {
    const otherEffectiveMovingSupport = lines.some(
      (other) => other.position !== line.position
        && isEffectiveMover(other)
        && (other.element === line.element || GENERATES[other.element] === line.element)
    );
    const supportedByMonth = line.isLinYue || line.monthStrength === '旺' || line.monthStrength === '相' || line.hasResidualQi;

    if (line.isRichong) {
      if (line.isMoving) {
        line.dayChongNote = '日冲动爻（动爻不言散，旺相冲之愈速）';
      } else if (supportedByMonth || otherEffectiveMovingSupport) {
        line.isAndong = true;
        line.dayChongNote = line.isXunkong ? '冲空则实·暗动' : '旺相日冲·暗动';
      } else {
        line.isRipo = true;
        line.isStrong = false;
        line.dayChongNote = line.isXunkong ? '休囚空遭冲·日破冲散' : '休囚日冲·日破';
      }
    }
  }

  for (const line of lines) {
    const supportedByMoving = lines.some(
      (other) => other.position !== line.position
        && (isEffectiveMover(other) || other.isAndong)
        && (other.element === line.element || GENERATES[other.element] === line.element)
    );
    const supportedByDay = line.isLinRi || line.dayRelation === '日生' || line.dayRelation === '日扶';
    const supportedByMonth = line.isLinYue || line.monthStrength === '旺' || line.monthStrength === '相' || line.hasResidualQi;

    line.isStrong = (supportedByMonth || supportedByDay || supportedByMoving) && !line.isYuepo && !line.isRipo;

    if (line.isXunkong) {
      if (line.isMoving) {
        line.xunkongType = '动空（假空）';
      } else if (line.isAndong) {
        line.xunkongType = '冲空则实（假空）';
      } else if ((supportedByMonth || supportedByDay || supportedByMoving) && !line.isYuepo && !line.isRipo) {
        line.xunkongType = '旺空/得扶（假空）';
      } else {
        line.xunkongType = '真空';
      }
    }

    const fu = fushenByPos.get(line.position);
    if (fu) {
      const feiToFu = elementAction(line.element, fu.element);
      const relationMap: Record<ElementAction, string> = {
        生: '飞生伏(长生)',
        泄: '伏生飞(泄气)',
        克: '飞克伏(伤身)',
        耗: '伏克飞(出暴)',
        扶: '飞伏比和'
      };
      const fuStrength = seasonalByElement[fu.element];
      const fuDayAct = elementAction(calendarInfo.pillars.day.element, fu.element);
      const fuMonthGood = fuStrength === '旺' || fuStrength === '相' || fu.branch === calendarInfo.monthBranch || residualEl === fu.element;
      const fuDayGood = fu.branch === calendarInfo.dayBranch || fuDayAct === '生' || fuDayAct === '扶';
      const fuDayHurts = fuDayAct === '克' || LIUCHONG_MAP[calendarInfo.dayBranch] === fu.branch;
      const fuXunkong = xunkongSet.has(fu.branch);
      const fuYuepo = fu.branch === calendarInfo.yuepo;

      const conditions: string[] = [];
      const blockers: string[] = [];
      if (fuMonthGood) conditions.push('伏神月令旺相有气');
      if (fuDayGood) conditions.push('伏神得日辰生扶');
      if (feiToFu === '生') conditions.push('飞来生伏得长生');
      if (feiToFu === '耗' && (fuMonthGood || fuDayGood)) conditions.push('伏克飞神旺相出暴');
      if (line.isXunkong || line.isYuepo || line.isRipo || line.dayChangsheng === '墓') {
        conditions.push('飞神空破衰墓无力压伏');
      }
      if (line.isRichong) conditions.push('日辰冲克飞神提挈伏神');

      if (!fuMonthGood && !fuDayGood) blockers.push('伏神休囚无气');
      if (feiToFu === '克' && line.isStrong) blockers.push('飞神旺相克伏');
      if (feiToFu === '泄') blockers.push('伏去生飞为泄气');
      if (fuDayHurts) blockers.push('伏神遭日辰冲克');
      if (fuXunkong) blockers.push('伏神旬空');
      if (fuYuepo) blockers.push('伏神月破');

      const usable = conditions.length > 0 && !fuYuepo && !(feiToFu === '克' && line.isStrong && !fuMonthGood);
      line.fushen = {
        liuqin: fu.liuqin,
        stem: fu.stem,
        branch: fu.branch,
        ganzhi: fu.ganzhi,
        element: fu.element,
        monthStrength: fuStrength,
        relationToFei: relationMap[feiToFu],
        usable,
        conditions,
        blockers,
        emergenceTrigger: `冲克飞神「${line.branch}」之「${LIUCHONG_MAP[line.branch]}」或伏神「${fu.branch}」值日`
      };
    }

    const addBadge = (code: string, label: string, tone: string): void => {
      line.badges.push({ code, label, tone, classicNote: RULE_GLOSSARY[code] });
    };
    if (line.isYuepo) addBadge('yuepo', '月破', 'danger');
    if (line.isAndong) addBadge('andong', '暗动', 'accent');
    if (line.isRipo) addBadge('ripo', '日破', 'danger');
    if (line.isRichong && line.isMoving) addBadge('dong_bu_san', '日冲不散', 'info');
    if (line.isXunkong) {
      addBadge(
        line.xunkongType === '真空' ? 'xunkong_true' : 'xunkong_fake',
        line.xunkongType === '真空' ? '真空' : '旬空',
        line.xunkongType === '真空' ? 'danger' : 'warn'
      );
    }
    if (line.relations && line.changed) {
      const r = line.relations;
      if (r.huitousheng) addBadge('huitousheng', '回头生', 'good');
      if (r.huitouke) addBadge('huitouke', '回头克', 'danger');
      if (r.huajin) addBadge('huajin', '化进神', 'good');
      if (r.huatui) addBadge('huatui', '化退神', 'warn');
      if (r.huahe) addBadge('huahe', '化合绊', 'warn');
      if (r.huachong) addBadge('huachong', '化反吟', 'danger');
      if (r.huakong) addBadge('huakong', '化空', 'warn');
      if (r.huapo) addBadge('huapo', '化破', 'danger');
      if (r.huamu) addBadge('huamu', '化墓', 'warn');
      if (r.huajue) {
        if (line.element === '土' && line.changed.branch === '巳') {
          addBadge('huajue', '土化巳(论生不绝)', 'info');
        } else {
          addBadge('huajue', '化绝', 'danger');
        }
      }
      if (r.fuyin) addBadge('fuyin', '伏吟', 'warn');
    }
    if (line.fushen) addBadge('fushen', `伏${line.fushen.liuqin}${line.fushen.branch}`, 'info');
  }

  let chongHeTransition: string | null = null;
  if (bianHex) {
    if (benHex.isLiuchong && bianHex.isLiuchong) chongHeTransition = '六冲变六冲';
    else if (benHex.isLiuchong && bianHex.isLiuhe) chongHeTransition = '六冲变六合';
    else if (benHex.isLiuhe && bianHex.isLiuchong) chongHeTransition = '六合变六冲';
    else if (benHex.isLiuhe && bianHex.isLiuhe) chongHeTransition = '六合变六合';
  }
  const isGuaFanyin = Boolean(bianStatic) && lines.every((l, i) => LIUCHONG_MAP[l.branch] === bianStatic![i].branch);
  const isGuaFuyin = Boolean(bianStatic) && lines.every((l, i) => l.branch === bianStatic![i].branch);

  const hexPatterns: LiuyaoPatterns = {
    isLiuchong: benHex.isLiuchong,
    isLiuhe: benHex.isLiuhe,
    changedIsLiuchong: bianHex ? bianHex.isLiuchong : false,
    changedIsLiuhe: bianHex ? bianHex.isLiuhe : false,
    chongHeTransition,
    isGuaFanyin,
    isGuaFuyin,
    movingCount: movingPositions.length,
    movingPositions,
    isStaticHexagram: movingPositions.length === 0,
    isDuFa: movingPositions.length === 1,
    duFaPosition: movingPositions.length === 1 ? movingPositions[0] : null,
    isDuJing: movingPositions.length === 5,
    duJingPosition: movingPositions.length === 5
      ? lines.find((l) => !l.isMoving)!.position
      : null
  };

  const shiLineObj = lines[benHex.shiLine - 1];
  const sanhe = detectSanhe(lines, calendarInfo, benHex.palaceElement, shiLineObj.element);
  const shensha = computeShensha(calendarInfo, lines);
  const diagnosis = buildLiuyaoDiagnosis({
    lines,
    calendarInfo,
    benHex,
    bianHex,
    categoryId,
    sanhe,
    hexPatterns,
    shensha,
    strategyConfig,
    extraOptions
  });

  return {
    palace: benHex.palace,
    palaceElement: benHex.palaceElement,
    palaceRank: benHex.palaceRank,
    shiLine: benHex.shiLine,
    yingLine: benHex.yingLine,
    changshengRule: '水土共长生于申（《增删卜易》六爻正统）',
    missingLiuqin,
    lines,
    patterns: hexPatterns,
    sanhe,
    shenshaNote: GANZHI.shensha.note,
    shensha,
    diagnosis,
    glossary: RULE_GLOSSARY
  };
}
