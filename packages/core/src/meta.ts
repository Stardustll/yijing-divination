/**
 * 轻量元数据入口：流派说明、典籍书目、占问类别、64 卦摘要索引与反馈标签。
 * 不依赖 divine/liuyao/meihua/zhouyi/calendar/casting 引擎，供前端首屏与命令面板按需加载（BCP-04）。
 */
import categoriesData from './data/yongshen-categories.json';
import hexagramSummaryData from './data/hexagram-summary.json';
import trigramsData from './data/trigrams.json';
import {
  CUSTOM_YONGSHEN_OPTIONS,
  FEEDBACK_TAG_GUIDE,
  FEEDBACK_TAGS,
  FEEDBACK_TAGS_BY_MODE
} from './strategy';
import type {
  ClassicBibliographyItem,
  CustomYongshenOption,
  DivinationModeMeta,
  HexagramSummary,
  SystemMeta,
  TrigramData,
  YongshenCategory
} from './types';

const TRIGRAMS = trigramsData as unknown as TrigramData[];
const CATEGORIES = categoriesData as unknown as YongshenCategory[];
const HEXAGRAM_SUMMARIES = hexagramSummaryData as unknown as HexagramSummary[];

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
    description: '以先天八卦数由时间、报数或汉字笔画起卦，严守体用生克、乾坤无互互其变卦、本互变三段演变、四季卦气旺衰与万物类象。'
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
 * 返回前端与 Skill 所需的系统元数据（占问类别、八卦全表、64 卦摘要、典籍书目与三派说明）。
 *
 * @returns 系统元数据集合
 */
export function getMeta(): SystemMeta {
  return {
    categories: CATEGORIES,
    trigrams: TRIGRAMS,
    hexagramsSummary: HEXAGRAM_SUMMARIES,
    classics: CLASSICS_BIBLIOGRAPHY,
    modes: MODES_META,
    feedbackTags: FEEDBACK_TAGS,
    feedbackTagsByMode: FEEDBACK_TAGS_BY_MODE,
    feedbackTagGuide: FEEDBACK_TAG_GUIDE,
    customYongshenOptions: CUSTOM_YONGSHEN_OPTIONS
  };
}

/**
 * 起卦视图所需的最小元数据子集（流派说明、占问类别与自定义用神选项），不加载 64 卦摘要与八卦全表。
 *
 * @returns 起卦视图轻量元数据
 */
export function getCastMeta(): Pick<SystemMeta, 'modes' | 'categories' | 'customYongshenOptions'> {
  return {
    modes: MODES_META,
    categories: CATEGORIES,
    customYongshenOptions: CUSTOM_YONGSHEN_OPTIONS as CustomYongshenOption[]
  };
}

export { MODES_META, CLASSICS_BIBLIOGRAPHY };
