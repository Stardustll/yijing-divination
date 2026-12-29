/**
 * Core domain types for `@yijing/core`.
 */

export type FiveElement = '木' | '火' | '土' | '金' | '水';
export type YinYang = '阳' | '阴';
export type HeavenlyStem = '甲' | '乙' | '丙' | '丁' | '戊' | '己' | '庚' | '辛' | '壬' | '癸';
export type EarthlyBranch = '子' | '丑' | '寅' | '卯' | '辰' | '巳' | '午' | '未' | '申' | '酉' | '戌' | '亥';
export type Liuqin = '父母' | '兄弟' | '官鬼' | '妻财' | '子孙';
export type Liushen = '青龙' | '朱雀' | '勾陈' | '腾蛇' | '白虎' | '玄武';
export type SeasonalStage = '旺' | '相' | '休' | '囚' | '死';
export type ChangshengStage = '长生' | '沐浴' | '冠带' | '临官' | '帝旺' | '衰' | '病' | '死' | '墓' | '绝' | '胎' | '养';
export type ElementAction = '生' | '克' | '扶' | '泄' | '耗';
export type LineValue = 6 | 7 | 8 | 9;
export type LineBit = '0' | '1';
export type DivinationMode = 'liuyao' | 'meihua' | 'zhouyi';
export type CastingMethod = 'coins' | 'dayan' | 'time' | 'numbers' | 'text' | 'manual';
export type DayBoundary = 'zi_23' | 'midnight_00';
export type SubjectRole = 'self' | 'parent' | 'spouse_wife' | 'spouse_husband' | 'child' | 'sibling' | 'other';
export type IllnessDuration = 'acute' | 'chronic';
export type CustomYongshen = '世爻' | '应爻' | Liuqin;
export type DirectnessStyle = 'decisive' | 'balanced' | 'cautious';
export type CitationDepth = 'concise' | 'standard' | 'deep';
export type ClassicPriority = 'zengshan' | 'bushi' | 'balanced';
export type YingqiBias = 'near_term' | 'balanced' | 'conservative';
export type GuidelineScope = 'all' | DivinationMode;

/* -------------------------------------------------------------------------- */
/* Static Data Table Types                                                    */
/* -------------------------------------------------------------------------- */

export interface TrigramNajia {
  innerStem: HeavenlyStem;
  outerStem: HeavenlyStem;
  innerBranches: [EarthlyBranch, EarthlyBranch, EarthlyBranch];
  outerBranches: [EarthlyBranch, EarthlyBranch, EarthlyBranch];
}

export interface TrigramData {
  binary: string;
  name: string;
  symbol: string;
  nature: string;
  element: FiveElement;
  xiantianNumber: number;
  houtianNumber: number;
  directionXiantian: string;
  directionHoutian: string;
  family: string;
  body: string[];
  colors: string[];
  animals: string[];
  objects: string[];
  personality: string[];
  seasons: string[];
  najia: TrigramNajia;
}

export interface HexagramLineText {
  position: number;
  label: string;
  yaoci: string;
  xiaoxiang: string;
}

export interface HexagramYongLine {
  label: string;
  yaoci: string;
  xiaoxiang: string;
}

export interface HexagramData {
  number: number;
  name: string;
  fullName: string;
  pinyin: string;
  unicode: string;
  binary: string;
  lowerTrigram: string;
  upperTrigram: string;
  palace: string;
  palaceElement: FiveElement;
  palaceRank: string;
  shiLine: number;
  yingLine: number;
  isLiuchong: boolean;
  isLiuhe: boolean;
  guaci: string;
  tuanzhuan: string;
  daxiang: string;
  lines: HexagramLineText[];
  yongLine?: HexagramYongLine;
  guaciPlain: string;
}

export interface HexagramBrief {
  number: number;
  name: string;
  fullName: string;
  unicode: string;
  binary: string;
}

export interface HexagramSummary extends HexagramBrief {
  pinyin: string;
  lowerTrigram: string;
  upperTrigram: string;
  palace: string;
  palaceElement: FiveElement;
  palaceRank: string;
  shiLine: number;
  yingLine: number;
  isLiuchong: boolean;
  isLiuhe: boolean;
  guaci: string;
}

export interface StemMeta {
  index: number;
  name: HeavenlyStem;
  element: FiveElement;
  yinYang: YinYang;
  direction: string;
  wuhuDunStartMonthStem: HeavenlyStem;
  wushuDunStartHourStem: HeavenlyStem;
}

export interface BranchMeta {
  index: number;
  name: EarthlyBranch;
  element: FiveElement;
  yinYang: YinYang;
  zodiac: string;
  monthOrder: number;
  monthLabel: string;
  monthSolarTerm: string;
  hourRange: string;
  direction: string;
  season: string;
}

export interface SexagenaryCycleItem {
  index: number;
  ganzhi: string;
  stem: HeavenlyStem;
  branch: EarthlyBranch;
  nayin: string;
  nayinElement: FiveElement;
  xun: string;
  xunkong: [EarthlyBranch, EarthlyBranch];
}

export interface SolarTermMeta {
  index: number;
  name: string;
  eclipticLongitude: number;
  type: '节' | '气';
  monthBranch: EarthlyBranch;
  monthOrder: number;
  isMonthBoundary: boolean;
  isYearBoundary: boolean;
}

export interface SanheGroupRule {
  branches: [EarthlyBranch, EarthlyBranch, EarthlyBranch];
  resultElement: FiveElement;
  changsheng: EarthlyBranch;
  diwang: EarthlyBranch;
  mu: EarthlyBranch;
}

export interface ShenshaRule {
  name: string;
  basis: 'dayStem' | 'dayBranch' | 'monthBranch';
  formula: string;
  meaning: string;
  table: Record<string, EarthlyBranch | EarthlyBranch[]>;
}

export interface GanzhiRulesData {
  heavenlyStems: StemMeta[];
  earthlyBranches: BranchMeta[];
  sexagenaryCycle: SexagenaryCycleItem[];
  xunkongTable: Array<{
    xun: string;
    startGanzhi: string;
    endGanzhi: string;
    members: string[];
    voidBranches: [EarthlyBranch, EarthlyBranch];
  }>;
  wuxing: {
    elements: FiveElement[];
    generates: Record<FiveElement, FiveElement>;
    generatedBy: Record<FiveElement, FiveElement>;
    controls: Record<FiveElement, FiveElement>;
    controlledBy: Record<FiveElement, FiveElement>;
    matrix: Record<FiveElement, Record<FiveElement, { relation: string; liuqin: Liuqin }>>;
    seasonalStrength: Record<FiveElement, Record<SeasonalStage, FiveElement> & { months: EarthlyBranch[] }>;
  };
  branchRelations: {
    liuchong: { pairs: Array<[EarthlyBranch, EarthlyBranch]>; map: Record<EarthlyBranch, EarthlyBranch> };
    liuhe: {
      pairs: Array<{ branches: [EarthlyBranch, EarthlyBranch]; resultElement: FiveElement }>;
      map: Record<EarthlyBranch, EarthlyBranch>;
    };
    sanhe: SanheGroupRule[];
    sanxing: Array<{ name: string; type: string; branches: EarthlyBranch[] }>;
    liuhai: { pairs: Array<[EarthlyBranch, EarthlyBranch]>; map: Record<EarthlyBranch, EarthlyBranch> };
    xiangpo: { pairs: Array<[EarthlyBranch, EarthlyBranch]>; map: Record<EarthlyBranch, EarthlyBranch> };
  };
  twelveChangsheng: {
    ruleNote: string;
    stages: ChangshengStage[];
    byElement: Record<FiveElement, Record<ChangshengStage, EarthlyBranch>>;
    branchToStage: Record<FiveElement, Record<EarthlyBranch, ChangshengStage>>;
  };
  jintuiShen: {
    jinShen: Partial<Record<EarthlyBranch, EarthlyBranch>>;
    tuiShen: Partial<Record<EarthlyBranch, EarthlyBranch>>;
    note: string;
  };
  liushen: {
    order: Liushen[];
    meanings: Record<Liushen, { element: FiveElement; nature: string; imagery: string }>;
    startByDayStem: Record<HeavenlyStem, Liushen>;
    linesByDayStem: Record<HeavenlyStem, [Liushen, Liushen, Liushen, Liushen, Liushen, Liushen]>;
  };
  solarTerms: SolarTermMeta[];
  monthBoundaryJie: Array<{ jie: string; eclipticLongitude: number; monthBranch: EarthlyBranch; monthOrder: number }>;
  shensha: { note: string } & Record<string, ShenshaRule | string>;
}

export interface ClassicalCitation {
  text: string;
  source: string;
}

export interface YongshenCategory {
  id: string;
  name: string;
  aliases: string[];
  primaryYongshen: string;
  auxiliaryYongshen: string[];
  yuanshen: string;
  jishen: string;
  choushen: string;
  classicalMaxims: ClassicalCitation[];
  keyCheckpoints: string[];
}

/* -------------------------------------------------------------------------- */
/* Calendar Types                                                             */
/* -------------------------------------------------------------------------- */

export interface FormattedDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  formatted: string;
}

export interface SolarTermEntry extends SolarTermMeta {
  year: number;
  jde: number;
  utcMs: number;
  isoUtc: string;
  cstString: string;
  cstJdn: number;
}

export interface LunarDateInfo {
  year: number;
  month: number;
  day: number;
  isLeap: boolean;
  monthDays: number;
  monthName: string;
  dayName: string;
  yearGanZhi: string;
  yearBranch: EarthlyBranch;
  yearBranchNumber: number;
  display: string;
}

export interface GanzhiOverride {
  yearGanZhi?: string;
  monthBranch?: string;
  monthGanZhi?: string;
  dayGanZhi?: string;
  hourGanZhi?: string;
}

export interface CalendarOptions {
  datetime?: string | Date;
  longitude?: number | null;
  utcOffsetMinutes?: number;
  useTrueSolarTime?: boolean;
  dayBoundary?: DayBoundary | string;
  ganzhiOverride?: GanzhiOverride;
}

export interface PillarBase {
  ganzhi: string;
  stem: string;
  branch: EarthlyBranch;
  element: FiveElement;
}

export interface YearPillar extends PillarBase {
  branchNumber: number;
}

export interface MonthPillar extends PillarBase {
  monthOrder: number;
}

export interface DayPillar extends PillarBase {
  stem: HeavenlyStem;
  jdn: number | null;
  sexagenaryIndex: number;
  nayin: string;
}

export interface HourPillar extends PillarBase {
  branchNumber: number;
}

export interface CalendarInfo {
  inputDatetime: string;
  utcMs: number;
  utcOffsetMinutes: number;
  civilTime: FormattedDateParts;
  trueSolar: FormattedDateParts & {
    enabled: boolean;
    longitude: number;
    standardLongitude: number;
    longitudeOffsetMinutes: number;
    equationOfTimeMinutes: number;
    totalOffsetMinutes: number;
  };
  effectiveTime: FormattedDateParts;
  dayBoundary: DayBoundary;
  isLateZiHour: boolean;
  lunar: LunarDateInfo;
  solarTerm: {
    current: string;
    currentTimeCst: string;
    next: string;
    nextTimeCst: string;
    jieOfMonth: string;
    jieTimeCst: string;
    sunLongitudeDeg: number;
  };
  pillars: {
    year: YearPillar;
    month: MonthPillar;
    day: DayPillar;
    hour: HourPillar;
  };
  monthBranch: EarthlyBranch;
  monthElement: FiveElement;
  dayGanZhi: string;
  dayStem: HeavenlyStem;
  dayBranch: EarthlyBranch;
  xun: string;
  xunkong: EarthlyBranch[];
  yuepo: EarthlyBranch;
  seasonalStrength: Record<SeasonalStage, FiveElement> & { season: string };
  isOverride: boolean;
}

export interface TimingAnchorDay {
  offsetDays: number;
  date: string;
  ganzhi: string;
  branch: EarthlyBranch;
}

export interface TimingAnchorMonth {
  offsetMonths: number;
  jieName: string;
  monthGanZhi: string;
  branch: EarthlyBranch;
  startDate: string;
  endDate: string;
}

export interface TimingCalendarAnchors {
  baseDate: string;
  upcomingDays: TimingAnchorDay[];
  upcomingMonths: TimingAnchorMonth[];
}

export interface MatchedYingqiAnchor {
  branch: string;
  nextDay: TimingAnchorDay | null;
  nextMonth: TimingAnchorMonth | null;
}

/* -------------------------------------------------------------------------- */
/* Casting Types                                                              */
/* -------------------------------------------------------------------------- */

export interface LineMetaItem {
  value: LineValue;
  name: '老阴' | '少阳' | '少阴' | '老阳';
  ancientName: '交' | '单' | '拆' | '重';
  symbol: '×' | '—' | '--' | '○';
  bar: '--' | '—';
  yinYang: YinYang;
  bit: LineBit;
  changedBit: LineBit;
  isMoving: boolean;
}

export interface CastingStepBase extends LineMetaItem {
  position: number;
}

export interface DayanChangeRound {
  round: number;
  startStalks: number;
  left: number;
  right: number;
  hang: 1;
  remLeft: number;
  remRight: number;
  removed: number;
  remaining: number;
}

export interface DayanStep extends CastingStepBase {
  remainingStalks: number;
  changes: DayanChangeRound[];
}

export interface CoinStep extends CastingStepBase {
  coins: Array<'背' | '字'>;
  coinValues: Array<2 | 3>;
  backCount: number;
  frontCount: number;
}

export interface DayanCastingResult {
  method: 'dayan';
  methodName: string;
  seed: string | number | null;
  probabilityNote: string;
  lines: LineValue[];
  steps: DayanStep[];
}

export interface CoinsCastingResult {
  method: 'coins';
  methodName: string;
  seed: string | number | null;
  probabilityNote: string;
  lines: LineValue[];
  steps: CoinStep[];
}

export interface MeihuaTimeCastingResult {
  method: 'time';
  methodName: string;
  lines: LineValue[];
  upperNumber: number;
  lowerNumber: number;
  movingLine: number;
  formula: {
    yearBranch: string;
    lunarMonth: string;
    lunarDay: string;
    hourBranch: string;
    upperExpr: string;
    lowerExpr: string;
    movingExpr: string;
  };
  leapNote: string | null;
  steps: CastingStepBase[];
}

export interface MeihuaNumbersCastingResult {
  method: 'numbers';
  methodName: string;
  inputNumbers: number[];
  lines: LineValue[];
  upperNumber: number;
  lowerNumber: number;
  movingLine: number;
  formula: {
    upperExpr: string;
    lowerExpr: string;
    movingExpr: string;
  };
  steps: CastingStepBase[];
}

export interface MeihuaTextCastingResult {
  method: 'text';
  methodName: string;
  inputText: string;
  strokeStandard: string;
  charDetails: Array<{ char: string; strokes: number }>;
  lines: LineValue[];
  upperNumber: number;
  lowerNumber: number;
  movingLine: number;
  formula: {
    upperGroup: string;
    lowerGroup: string;
    upperExpr: string;
    lowerExpr: string;
    movingExpr: string;
  };
  steps: CastingStepBase[];
}

export interface ManualCastingResult {
  method: 'manual';
  methodName: string;
  lines: LineValue[];
  confirmationEcho: string;
  steps: CastingStepBase[];
}

export type CastingResult =
  | DayanCastingResult
  | CoinsCastingResult
  | MeihuaTimeCastingResult
  | MeihuaNumbersCastingResult
  | MeihuaTextCastingResult
  | ManualCastingResult;

/* -------------------------------------------------------------------------- */
/* Strategy Types                                                             */
/* -------------------------------------------------------------------------- */

export interface CustomGuideline {
  id: string;
  scope: GuidelineScope;
  rule: string;
  evidenceChartIds: string[];
}

export interface CastingStrategyConfig {
  defaultMode: DivinationMode;
  defaultMethodByMode: {
    liuyao: 'coins' | 'dayan';
    meihua: 'time' | 'numbers' | 'text';
    zhouyi: 'dayan' | 'coins';
  };
  categoryPreferredMode: Record<string, DivinationMode>;
  defaultDayBoundary: DayBoundary;
  defaultUseTrueSolarTime: boolean;
  requireQuestionClarification: boolean;
}

export interface LiuyaoWeightsConfig {
  monthWeight: number;
  dayWeight: number;
  movingLineWeight: number;
  xunkongPenalty: number;
  yuepoPenalty: number;
  andongBonus: number;
  shiYingWeight: number;
  includeShenshaInPrompt: boolean;
  strictClassicPriority: ClassicPriority;
  yingqiBias: YingqiBias;
}

export interface MeihuaWeightsConfig {
  outcomeWeight: number;
  processWeight: number;
  seasonalQiWeight: number;
  useExternalOmen: boolean;
  includeCuoZong: boolean;
}

export interface ZhouyiStrategyConfig {
  includeMutualAndOpposite: boolean;
  emphasizeXiangzhuan: boolean;
  gaodaoModernContext: boolean;
}

export interface AiReadingStyleConfig {
  directness: DirectnessStyle;
  classicalCitationDepth: CitationDepth;
  structureEmphasis: string[];
  customGuidelines: CustomGuideline[];
}

export interface StrategyConfig {
  castingStrategy: CastingStrategyConfig;
  liuyaoWeights: LiuyaoWeightsConfig;
  meihuaWeights: MeihuaWeightsConfig;
  zhouyiStrategy: ZhouyiStrategyConfig;
  aiReadingStyle: AiReadingStyleConfig;
}

export interface StrategyProfileInput {
  id?: number | null;
  version?: number;
  name?: string;
  config?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface ClampedFieldReport {
  path: string;
  attempted: unknown;
  applied: unknown;
  reason: string;
}

export interface StrategyValidationResult {
  config: StrategyConfig;
  warnings: string[];
  clampedFields: ClampedFieldReport[];
}

export interface StrategyDiffItem {
  path: string;
  label: string;
  before: unknown;
  after: unknown;
}

export interface CustomYongshenOption {
  id: CustomYongshen;
  label: string;
  desc: string;
}

/* -------------------------------------------------------------------------- */
/* Shared Evidence / Diagnosis Types                                          */
/* -------------------------------------------------------------------------- */

export interface EvidenceItem {
  title: string;
  detail: string;
  source: string;
  impact: 'positive' | 'negative' | 'neutral' | 'timing' | 'warn';
  highlightLines: number[];
}

/* -------------------------------------------------------------------------- */
/* Liuyao Types                                                               */
/* -------------------------------------------------------------------------- */

export interface StaticNajiaLine {
  position: number;
  label: string;
  yinYang: YinYang;
  bit: LineBit;
  stem: HeavenlyStem;
  branch: EarthlyBranch;
  ganzhi: string;
  element: FiveElement;
  liuqin: Liuqin;
  isShi: boolean;
  isYing: boolean;
  yaoci: string;
  xiaoxiang: string;
}

export interface ChangedLineInfo {
  position: number;
  yinYang: YinYang;
  bit: LineBit;
  stem: HeavenlyStem;
  branch: EarthlyBranch;
  ganzhi: string;
  element: FiveElement;
  liuqin: Liuqin;
}

export interface LineChangeRelations {
  huitousheng: boolean;
  huitouke: boolean;
  huajin: boolean;
  huatui: boolean;
  huachong: boolean;
  huahe: boolean;
  huamu: boolean;
  huajue: boolean;
  huakong: boolean;
  huapo: boolean;
  fuyin: boolean;
}

export interface FushenInfo {
  liuqin: Liuqin;
  stem: HeavenlyStem;
  branch: EarthlyBranch;
  ganzhi: string;
  element: FiveElement;
  monthStrength: SeasonalStage;
  relationToFei: string;
  usable: boolean;
  conditions: string[];
  blockers: string[];
  emergenceTrigger: string;
}

export interface LineBadge {
  code: string;
  label: string;
  tone: 'good' | 'danger' | 'warn' | 'accent' | 'info' | string;
  classicNote?: string;
}

export interface LiuyaoLine extends StaticNajiaLine {
  value: LineValue;
  valueName: LineMetaItem['name'];
  ancientName: LineMetaItem['ancientName'];
  symbol: string;
  isMoving: boolean;
  liushen: Liushen;
  liushenMeaning: string;
  monthStrength: SeasonalStage;
  hasResidualQi: boolean;
  isLinYue: boolean;
  isYuepo: boolean;
  isYuehe: boolean;
  monthRelation: string;
  isLinRi: boolean;
  isRichong: boolean;
  isRihe: boolean;
  dayRelation: string;
  monthChangsheng: ChangshengStage;
  dayChangsheng: ChangshengStage;
  isXunkong: boolean;
  xunkongType: string | null;
  isAndong: boolean;
  isRipo: boolean;
  dayChongNote: string | null;
  isStrong: boolean;
  fushen: FushenInfo | null;
  changed: ChangedLineInfo | null;
  relations: LineChangeRelations | null;
  badges: LineBadge[];
}

export interface SanheFormation {
  type: string;
  complete: boolean;
  branches: [EarthlyBranch, EarthlyBranch, EarthlyBranch];
  element: FiveElement;
  liuqin: Liuqin;
  positions: number[];
  missingBranch?: EarthlyBranch;
  feedsShi: boolean;
  hurtsShi: boolean;
  note: string;
}

export interface ShenshaHit {
  id: string;
  name: string;
  branches: EarthlyBranch[];
  hitPositions: number[];
  meaning: string;
}

export interface LiuyaoPatterns {
  isLiuchong: boolean;
  isLiuhe: boolean;
  changedIsLiuchong: boolean;
  changedIsLiuhe: boolean;
  chongHeTransition: string | null;
  isGuaFanyin: boolean;
  isGuaFuyin: boolean;
  movingCount: number;
  movingPositions: number[];
  isStaticHexagram: boolean;
  isDuFa: boolean;
  duFaPosition: number | null;
  isDuJing: boolean;
  duJingPosition: number | null;
}

export interface YingqiCandidate {
  branch: EarthlyBranch;
  timingRule: string;
  explanation: string;
  source: string;
  pace: 'immediate' | 'delayed';
}

export interface LiuyaoDiagnosis {
  category: { id: string; name: string; customName?: string };
  yongshen: {
    primaryRole: Liuqin;
    fromFushen: boolean;
    primaryPosition: number;
    candidatePositions: number[];
    subjectRole: SubjectRole;
    autoDetectedProxy: boolean;
    illnessDuration: IllnessDuration | null;
    customPrimaryYongshen: CustomYongshen | null;
    yuanshen: { liuqin: Liuqin; positions: number[] };
    jishen: { liuqin: Liuqin; positions: number[] };
    choushen: { liuqin: Liuqin; positions: number[] };
    shiYingText: string;
  };
  trend: string;
  summary: string;
  evidenceChain: EvidenceItem[];
  favorableFactors: string[];
  riskFactors: string[];
  yingqiCandidates: YingqiCandidate[];
  yingqiBias: YingqiBias;
  yingqiBiasNote: string;
  strictClassicPriority: ClassicPriority;
  appliedWeights: LiuyaoWeightsConfig;
  appliedGuidelines: CustomGuideline[];
  classicalCitations: ClassicalCitation[];
  keyCheckpoints: string[];
  decisionBoundary: string;
}

export interface LiuyaoExtraOptions {
  question?: string;
  subjectRole?: string;
  illnessDuration?: string;
  customCategoryName?: string;
  customPrimaryYongshen?: string;
}

export interface LiuyaoAnalysis {
  palace: string;
  palaceElement: FiveElement;
  palaceRank: string;
  shiLine: number;
  yingLine: number;
  changshengRule: string;
  missingLiuqin: Liuqin[];
  lines: LiuyaoLine[];
  patterns: LiuyaoPatterns;
  sanhe: SanheFormation[];
  shenshaNote: string;
  shensha: ShenshaHit[];
  diagnosis: LiuyaoDiagnosis;
  glossary: Record<string, string>;
}

/* -------------------------------------------------------------------------- */
/* Meihua Types                                                               */
/* -------------------------------------------------------------------------- */

export type TiYongRelationName = '用生体' | '体用比和' | '体克用' | '体生用' | '用克体';

export interface TiYongJudgment {
  relation: TiYongRelationName;
  level: string;
  tone: 'good' | 'neutral' | 'warn' | 'danger';
  meaning: string;
}

export interface TrigramImagery {
  role: string;
  name: string;
  symbol: string;
  nature: string;
  element: FiveElement;
  xiantianNumber: number;
  houtianNumber: number;
  directionHoutian: string;
  directionXiantian: string;
  family: string;
  body: string[];
  colors: string[];
  animals: string[];
  objects: string[];
  personality: string[];
}

export interface MeihuaStageInfo extends TiYongJudgment {
  label: string;
  hexagram: string;
  targetTrigram: string;
  targetElement: FiveElement;
}

export interface MeihuaOptions {
  externalOmen?: string;
  strategyConfig?: Partial<StrategyConfig> | null;
}

export interface MeihuaAnalysis {
  ruleIsolationNote: string;
  movingLine: number | null;
  movingPositions: number[];
  tiPosition: 'upper' | 'lower';
  yongPosition: 'upper' | 'lower';
  tiTrigram: TrigramImagery;
  benYongTrigram: TrigramImagery;
  huLowerTrigram: TrigramImagery;
  huUpperTrigram: TrigramImagery;
  bianYongTrigram: TrigramImagery;
  huFromChanged: boolean;
  huNote: string;
  huHexagram: HexagramBrief;
  standardHuHexagram: HexagramBrief;
  cuoHexagram: HexagramBrief;
  zongHexagram: HexagramBrief;
  stages: {
    start: MeihuaStageInfo;
    processLower: MeihuaStageInfo;
    processUpper: MeihuaStageInfo;
    outcome: MeihuaStageInfo;
  };
  seasonalQi: {
    monthBranch: EarthlyBranch;
    season: string;
    tiStrength: SeasonalStage;
    benYongStrength: SeasonalStage;
    bianYongStrength: SeasonalStage;
    tiIsProsperous: boolean;
    bianYongIsProsperous: boolean;
    note: string;
  };
  partyBalance: {
    tiPartyCount: number;
    yongPartyCount: number;
    controlCount: number;
    verdict: string;
    note: string;
  };
  yingqi: {
    elementTiming: string;
    baseXiantianSum: number;
    fullXiantianSum: number;
    paceAdjustments: {
      fast: { label: string; value: number; note: string };
      normal: { label: string; value: number; note: string };
      slow: { label: string; value: number; note: string };
    };
    unitNote: string;
  };
  externalOmen: string | null;
  externalOmenNote: string;
  diagnosis: {
    trend: string;
    summary: string;
    evidenceChain: EvidenceItem[];
    appliedWeights: MeihuaWeightsConfig;
    appliedGuidelines: CustomGuideline[];
    classicalCitations: ClassicalCitation[];
    decisionBoundary: string;
  };
}

/* -------------------------------------------------------------------------- */
/* Zhouyi Types                                                               */
/* -------------------------------------------------------------------------- */

export interface ZhouyiTextEntry {
  role: string;
  sourceType: 'guaci' | 'yaoci' | 'yong';
  hexagramNumber: number;
  hexagramName: string;
  unicode: string;
  position: number | null;
  label: string;
  text: string;
  tuanzhuan?: string;
  daxiang?: string;
  xiaoxiang?: string;
  plain: string;
}

export interface ZhouyiPositionAnalysis {
  position: number;
  label: string;
  yinYang: YinYang;
  dangwei: boolean;
  dezhong: boolean;
  zhengying: boolean;
  partnerPosition: number;
  chengCheng: string;
}

export interface ZhouyiGuaBrief {
  number: number;
  fullName: string;
  unicode: string;
  guaci: string;
  daxiang: string;
}

export interface ZhouyiAnalysis {
  ruleName: string;
  ruleQuote: string;
  ruleExplanation: string;
  movingCount: number;
  movingPositions: number[];
  staticPositions: number[];
  isFirstTen: boolean | null;
  primaryTexts: ZhouyiTextEntry[];
  secondaryTexts: ZhouyiTextEntry[];
  positionAnalysis: ZhouyiPositionAnalysis[];
  bianPositionAnalysis?: ZhouyiPositionAnalysis[];
  guaRelations: {
    ben: ZhouyiGuaBrief;
    bian: ZhouyiGuaBrief | null;
    hu: ZhouyiGuaBrief;
    cuo: ZhouyiGuaBrief;
    zong: ZhouyiGuaBrief;
  };
  diagnosis: {
    trend: string;
    summary: string;
    evidenceChain: EvidenceItem[];
    appliedStrategy: ZhouyiStrategyConfig;
    appliedGuidelines: CustomGuideline[];
    classicalCitations: ClassicalCitation[];
    decisionBoundary: string;
  };
}

/* -------------------------------------------------------------------------- */
/* Divine / Entry / Meta / Export / Self-Check Types                          */
/* -------------------------------------------------------------------------- */

export interface QuestionClassification {
  categoryId: string;
  categoryName: string;
  confidence: 'high' | 'medium' | 'low';
  score: number;
  candidates: Array<{ id: string; name: string; score: number }>;
}

export interface QuestionClarityReport {
  needsClarification: boolean;
  isTooVague: boolean;
  hasMultipleTopics: boolean;
  reasons: string[];
}

export interface DivineOptions extends CalendarOptions {
  mode?: DivinationMode;
  method?: CastingMethod;
  question?: string;
  category?: string;
  customCategoryName?: string;
  customPrimaryYongshen?: string;
  subjectRole?: string;
  illnessDuration?: string;
  /** 显式六爻值（6/7/8/9，自初爻至上爻）；传入时优先采用并按 manual 录爻起卦，不再按 method 重摇。 */
  lines?: number[] | string;
  numbers?: number[] | string;
  text?: string;
  externalOmen?: string;
  seed?: string | number;
  strategy?: StrategyProfileInput | StrategyConfig;
}

export interface ChartResult {
  chartId: string;
  createdAt: string;
  mode: DivinationMode;
  method: CastingMethod;
  question: string;
  category: {
    id: string;
    name: string;
    autoInferred?: boolean;
    customName?: string;
  };
  strategy: {
    id: number | null;
    version: number;
    name: string;
    appliedRulesCount: number;
  };
  calendar: CalendarInfo;
  casting: CastingResult;
  hexagrams: {
    ben: HexagramData;
    bian: HexagramData | null;
    hu: HexagramData;
    huFromChanged: boolean;
    huNote: string;
    cuo: HexagramData;
    zong: HexagramData;
  };
  liuyao: LiuyaoAnalysis | null;
  meihua: MeihuaAnalysis | null;
  zhouyi: ZhouyiAnalysis | null;
  textChart: string;
  interpretations?: ExportInterpretationItem[];
  aiReading?: string;
  verification?: ExportVerificationRecord | null;
}

export interface ExportInterpretationItem {
  role: string;
  content: string;
  providerName?: string;
  model?: string;
}

export interface ExportVerificationRecord {
  outcome?: string;
  accuracyScore?: number;
  timingMatch?: string;
  feedbackTags?: string[];
  actualEvent?: string;
  userNotes?: string;
}

export interface ExportChartExtra {
  aiReading?: string;
  interpretations?: ExportInterpretationItem[];
  verification?: ExportVerificationRecord | null;
}

export interface ClassicBibliographyItem {
  title: string;
  author: string;
  tradition: string;
  role: string;
}

export interface DivinationModeMeta {
  id: DivinationMode;
  name: string;
  defaultMethod: CastingMethod;
  supportedMethods: CastingMethod[];
  classics: string[];
  description: string;
}

export interface SystemMeta {
  categories: YongshenCategory[];
  trigrams: TrigramData[];
  hexagramsSummary: HexagramSummary[];
  classics: ClassicBibliographyItem[];
  modes: DivinationModeMeta[];
  feedbackTags: string[];
  feedbackTagsByMode: Record<DivinationMode, string[]>;
  feedbackTagGuide: Record<string, string>;
  customYongshenOptions: CustomYongshenOption[];
}

export interface HexagramDetail extends HexagramData {
  staticNajia: StaticNajiaLine[];
  relations: {
    hu: HexagramBrief;
    cuo: HexagramBrief;
    zong: HexagramBrief;
  };
}

export interface SelfCheckItem {
  name: string;
  ok: boolean;
  detail: string;
}

export interface SelfCheckReport {
  passed: number;
  failed: number;
  total: number;
  ok: boolean;
  checks: SelfCheckItem[];
}
