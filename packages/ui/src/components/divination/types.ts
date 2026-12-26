import type { BadgeTone } from '../primitives/Badge';

/** 三大易学派别标识，组件内严格隔离渲染规则。 */
export type DivinationSchool = 'liuyao' | 'meihua' | 'zhouyi';

/** 传统四象爻值：6老阴、7少阳、8少阴、9老阳。 */
export type YaoValue = 6 | 7 | 8 | 9;

/** 自下而上爻位编号：1为初爻，6为上爻。 */
export type LinePosition = 1 | 2 | 3 | 4 | 5 | 6;

/** 起卦方式标识。 */
export type CastingMode = 'coins' | 'dayan' | 'manual';

/** 工作台标准面板标识。 */
export type WorkbenchPaneId = 'chart' | 'classics' | 'ai';

/** 单卦摘要视图模型（可直接映射自 @yijing/core 卦象输出）。 */
export interface HexagramSummary {
  fullName: string;
  name?: string;
  unicode?: string;
  binary: string;
  palace?: string;
  palaceElement?: string;
  palaceRank?: string;
  upperTrigram?: string;
  lowerTrigram?: string;
  isLiuchong?: boolean;
  isLiuhe?: boolean;
}

/** 单爻规则标注徽章。 */
export interface LineBadge {
  code: string;
  label: string;
  tone?: BadgeTone;
  classicNote?: string;
}

/** 六爻伏神标注。 */
export interface FushenAnnotation {
  liuqin: string;
  ganzhi: string;
  branch: string;
  element: string;
  relationToFei?: string;
  usable?: boolean;
}

/** 变爻映射标注。 */
export interface ChangedLineAnnotation {
  bit: '0' | '1';
  liuqin?: string;
  ganzhi?: string;
  branch?: string;
  element?: string;
}

/**
 * 单爻视图模型（数组严格按自下而上排列：index 0 = 初爻，index 5 = 上爻）。
 * 派别专属字段仅在对应 school 下渲染，保证派别间零串台。
 */
export interface LineAnnotation {
  position: LinePosition;
  label: string;
  bit: '0' | '1';
  value?: YaoValue;
  isMoving?: boolean;
  changed?: ChangedLineAnnotation | null;

  /* 六爻专属字段（仅 school === 'liuyao' 渲染） */
  liushen?: string;
  liuqin?: string;
  ganzhi?: string;
  branch?: string;
  element?: string;
  monthStrength?: string;
  dayChangsheng?: string;
  isShi?: boolean;
  isYing?: boolean;
  isXunkong?: boolean;
  xunkongType?: string;
  isYuepo?: boolean;
  isAndong?: boolean;
  isRipo?: boolean;
  fushen?: FushenAnnotation | null;
  badges?: LineBadge[];

  /* 周易古筮专属字段（仅 school === 'zhouyi' 渲染） */
  yaoci?: string;
  xiaoxiang?: string;
  dangwei?: boolean;
  dezhong?: boolean;
  zhengying?: boolean;
  partnerPosition?: LinePosition;
  chengCheng?: string;
  isPrimaryFocus?: boolean;
}

/** 六爻三合局视图模型。 */
export interface SanheGroup {
  type: string;
  complete: boolean;
  branches: string[];
  element: string;
  liuqin?: string;
  positions: LinePosition[];
  note?: string;
}

/** 梅花单经卦视图摘要。 */
export interface TrigramSummary {
  name: string;
  symbol?: string;
  element: string;
  nature?: string;
  strength?: string;
  directionHoutian?: string;
}

/** 梅花体用生克阶段关系。 */
export interface MeihuaStageRelation {
  relation: string;
  level: string;
  tone?: BadgeTone;
}

/** 梅花易数专属视图数据。 */
export interface MeihuaViewData {
  tiPosition: 'upper' | 'lower';
  movingLine: LinePosition | null;
  tiTrigram: TrigramSummary;
  benYongTrigram: TrigramSummary;
  bianYongTrigram?: TrigramSummary;
  huLowerTrigram?: TrigramSummary;
  huUpperTrigram?: TrigramSummary;
  huFromChanged?: boolean;
  stages?: {
    start?: MeihuaStageRelation;
    processLower?: MeihuaStageRelation;
    processUpper?: MeihuaStageRelation;
    outcome?: MeihuaStageRelation;
  };
}

/** 经文或规则联动引用载荷。 */
export interface TextRef {
  kind: 'guaci' | 'yaoci' | 'yong' | 'rule' | 'sanhe' | 'fushen' | 'tiyong';
  id: string;
  label: string;
  position?: LinePosition;
  hexagramName?: string;
}

/** 周易古筮主辅经文条目。 */
export interface ZhouyiTextItem {
  id: string;
  role: string;
  label: string;
  text: string;
  sourceType?: 'guaci' | 'yaoci' | 'yong';
  position?: LinePosition | null;
  hexagramName?: string;
}

/** 周易古筮专属视图数据。 */
export interface ZhouyiViewData {
  ruleName: string;
  ruleQuote?: string;
  focusPositions?: LinePosition[];
  primaryTexts?: ZhouyiTextItem[];
  secondaryTexts?: ZhouyiTextItem[];
}

/** HexagramSvgChart 视图组件完整属性。 */
export interface HexagramChartViewProps {
  school: DivinationSchool;
  ben: HexagramSummary;
  bian?: HexagramSummary | null;
  hu?: HexagramSummary | null;
  lines: LineAnnotation[];
  sanhe?: SanheGroup[];
  meihua?: MeihuaViewData;
  zhouyi?: ZhouyiViewData;
  selectedLine?: LinePosition | null;
  activeTextRefId?: string | null;
  onLineSelect?: (position: LinePosition) => void;
  onTextRefSelect?: (ref: TextRef) => void;
  className?: string;
}
