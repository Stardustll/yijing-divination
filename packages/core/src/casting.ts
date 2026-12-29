import { randomInt, sha256Bytes } from './crypto';
import hanziStrokesData from './data/hanzi-strokes.json';
import trigramsData from './data/trigrams.json';
import type {
  CalendarInfo,
  CoinsCastingResult,
  CoinStep,
  DayanCastingResult,
  DayanChangeRound,
  DayanStep,
  LineMetaItem,
  LineValue,
  ManualCastingResult,
  MeihuaNumbersCastingResult,
  MeihuaTextCastingResult,
  MeihuaTimeCastingResult,
  TrigramData
} from './types';

const TRIGRAMS = trigramsData as unknown as TrigramData[];
const TRIGRAM_BY_XIANTIAN = new Map<number, TrigramData>(TRIGRAMS.map((t) => [t.xiantianNumber, t]));
const HANZI_STROKE_DATA = hanziStrokesData as unknown as {
  baseCodePoint: number;
  strokeCharOffset: number;
  strokes: string;
};
const HANZI_STROKE_BASE = HANZI_STROKE_DATA.baseCodePoint;
const HANZI_STROKE_SPAN = HANZI_STROKE_DATA.strokes.length;
const HANZI_STROKE_OFFSET = HANZI_STROKE_DATA.strokeCharOffset;
const HANZI_STROKE_TABLE = HANZI_STROKE_DATA.strokes;

export const LINE_META: Record<LineValue, LineMetaItem> = {
  6: { value: 6, name: '老阴', ancientName: '交', symbol: '×', bar: '--', yinYang: '阴', bit: '0', changedBit: '1', isMoving: true },
  7: { value: 7, name: '少阳', ancientName: '单', symbol: '—', bar: '—', yinYang: '阳', bit: '1', changedBit: '1', isMoving: false },
  8: { value: 8, name: '少阴', ancientName: '拆', symbol: '--', bar: '--', yinYang: '阴', bit: '0', changedBit: '0', isMoving: false },
  9: { value: 9, name: '老阳', ancientName: '重', symbol: '○', bar: '—', yinYang: '阳', bit: '1', changedBit: '0', isMoving: true }
};

type IntRng = (min: number, maxExclusive: number) => number;

/**
 * 创建密码学安全或可复现（带种子）整数随机生成器。
 *
 * @param seed 可选随机种子；省略时使用同构 CSPRNG
 * @returns 生成 [min, maxExclusive) 均匀整数的函数
 */
function createIntRng(seed?: string | number): IntRng {
  if (seed === undefined || seed === null || seed === '') {
    return (min, maxExclusive) => randomInt(min, maxExclusive);
  }
  let counter = 0;
  const seedStr = String(seed);
  return (min, maxExclusive) => {
    const span = maxExclusive - min;
    const limit = Math.floor(0x100000000 / span) * span;
    while (true) {
      const digest = sha256Bytes(`${seedStr}:${counter++}`);
      const val = ((digest[0] << 24) | (digest[1] << 16) | (digest[2] << 8) | digest[3]) >>> 0;
      if (val < limit) return min + (val % span);
    }
  };
}

/**
 * 按先天数（余 0 取 mod）将正整数映射至 1..mod。
 *
 * @param n 正整数
 * @param mod 模数（8 或 6）
 * @returns 范围 [1, mod] 的整数
 */
function modOneBased(n: number, mod: number): number {
  return (((n - 1) % mod) + mod) % mod + 1;
}

/**
 * 根据梅花起卦得出的上下先天经卦与动爻位，组装 6 爻数组（索引 0 为初爻，索引 5 为上爻）。
 *
 * @param upperNum 上卦先天数（1-8）
 * @param lowerNum 下卦先天数（1-8）
 * @param movingLine 动爻位（1-6）
 * @returns 六爻数值与上下经卦对象
 */
function buildMeihuaLines(
  upperNum: number,
  lowerNum: number,
  movingLine: number
): { lines: LineValue[]; upperTrigram: TrigramData; lowerTrigram: TrigramData } {
  const upperTrigram = TRIGRAM_BY_XIANTIAN.get(upperNum)!;
  const lowerTrigram = TRIGRAM_BY_XIANTIAN.get(lowerNum)!;
  const fullBinary = `${lowerTrigram.binary}${upperTrigram.binary}`;
  const lines: LineValue[] = [];
  for (let i = 0; i < 6; i++) {
    const isYang = fullBinary[i] === '1';
    const isMoving = i + 1 === movingLine;
    lines.push(isYang ? (isMoving ? 9 : 7) : (isMoving ? 6 : 8));
  }
  return { lines, upperTrigram, lowerTrigram };
}

/**
 * 执行一爻的大衍筮法三变（五十策去一用四十九，分二、挂一、揲四、归奇）。
 * 分二区间长度严格为 4 的整数倍，使三变概率精确满足 6:1/16, 7:5/16, 8:7/16, 9:3/16。
 *
 * @param nextInt 均匀整数随机函数
 * @param position 爻位（1-6，自初爻至上爻）
 * @returns 该爻三变完整明细
 */
function simulateDayanLine(nextInt: IntRng, position: number): DayanStep {
  let stalks = 49;
  const changes: DayanChangeRound[] = [];
  for (let round = 1; round <= 3; round++) {
    const minLeft = 4;
    const span = Math.floor((stalks - 8) / 4) * 4;
    const left = minLeft + nextInt(0, span);
    const right = stalks - left;
    const rightAfterHang = right - 1;
    const remLeft = ((left - 1) % 4) + 1;
    const remRight = ((rightAfterHang - 1) % 4) + 1;
    const removed = 1 + remLeft + remRight;
    const remaining = stalks - removed;
    changes.push({
      round,
      startStalks: stalks,
      left,
      right,
      hang: 1,
      remLeft,
      remRight,
      removed,
      remaining
    });
    stalks = remaining;
  }
  const value = (stalks / 4) as LineValue;
  return {
    position,
    ...LINE_META[value],
    remainingStalks: stalks,
    changes
  };
}

/**
 * 执行一爻的三枚古铜钱投掷（正统古法：背为阳赋 3、字为阴赋 2，求和得 6/7/8/9）。
 *
 * @param nextInt 均匀整数随机函数
 * @param position 爻位（1-6，自初爻至上爻）
 * @returns 该爻三枚铜钱投掷明细
 */
function simulateCoinLine(nextInt: IntRng, position: number): CoinStep {
  const coins: Array<'背' | '字'> = [];
  const coinValues: Array<2 | 3> = [];
  let sum = 0;
  for (let i = 0; i < 3; i++) {
    const isBack = nextInt(0, 2) === 1;
    coins.push(isBack ? '背' : '字');
    coinValues.push(isBack ? 3 : 2);
    sum += isBack ? 3 : 2;
  }
  const backCount = coinValues.filter((v) => v === 3).length;
  return {
    position,
    ...LINE_META[sum as LineValue],
    coins,
    coinValues,
    backCount,
    frontCount: 3 - backCount
  };
}

/**
 * 使用朱熹《周易本义·筮仪》大衍筮法（十八变成卦）生成六爻。
 *
 * @param seed 可选随机种子，用于复现实验
 * @returns 大衍起卦完整结果（含 6 爻数值与 18 变记录）
 */
export function castDayan(seed?: string | number): DayanCastingResult {
  const nextInt = createIntRng(seed);
  const steps: DayanStep[] = [];
  for (let pos = 1; pos <= 6; pos++) {
    steps.push(simulateDayanLine(nextInt, pos));
  }
  return {
    method: 'dayan',
    methodName: '大衍筮法（五十策十八变）',
    seed: seed ?? null,
    probabilityNote: '严格遵循朱熹《筮仪》三变皆挂一：老阴(6)=1/16，少阳(7)=5/16，少阴(8)=7/16，老阳(9)=3/16',
    lines: steps.map((s) => s.value),
    steps
  };
}

/**
 * 使用正统三枚古钱金钱卦（《火珠林》《增删卜易》背阳3字阴2）掷六次成卦。
 *
 * @param seed 可选随机种子，用于复现实验
 * @returns 金钱卦完整结果（含每爻三钱正反明细）
 */
export function castCoins(seed?: string | number): CoinsCastingResult {
  const nextInt = createIntRng(seed);
  const steps: CoinStep[] = [];
  for (let pos = 1; pos <= 6; pos++) {
    steps.push(simulateCoinLine(nextInt, pos));
  }
  return {
    method: 'coins',
    methodName: '三钱摇卦（古法背阳3字阴2）',
    seed: seed ?? null,
    probabilityNote: '正统三钱赋分求和（一背单7、两背拆8、三背重9、三字交6）：6=1/8，7=3/8，8=3/8，9=1/8',
    lines: steps.map((s) => s.value),
    steps
  };
}

/**
 * 单爻起卦接口，供交互式逐爻亲摇（三钱）或逐爻分策（大衍）实时调用。
 *
 * @param method 起卦方式（coins 或 dayan）
 * @param linePosition 爻位（1=初爻 .. 6=上爻）
 * @param seed 可选随机种子
 * @returns 单爻投掷或三变明细
 */
export function castSingleStep(method: 'dayan', linePosition: number, seed?: string | number): DayanStep;
export function castSingleStep(method: 'coins', linePosition: number, seed?: string | number): CoinStep;
export function castSingleStep(method: 'coins' | 'dayan' | string, linePosition: number, seed?: string | number): DayanStep | CoinStep;
export function castSingleStep(method: string, linePosition: number, seed?: string | number): DayanStep | CoinStep {
  const pos = Number(linePosition);
  if (!Number.isInteger(pos) || pos < 1 || pos > 6) {
    throw new Error(`爻位必须为 1 到 6 的整数，当前收到: ${linePosition}`);
  }
  const nextInt = createIntRng(seed);
  if (method === 'dayan') return simulateDayanLine(nextInt, pos);
  if (method === 'coins') return simulateCoinLine(nextInt, pos);
  throw new Error(`单爻起卦仅支持 coins 或 dayan，当前收到: ${method}`);
}

/**
 * 梅花易数时间起卦法（《梅花易数·年月日时起例》）。
 * 上卦 = (年支数 + 农历月 + 农历日) mod 8；下卦 = (年支数 + 农历月 + 农历日 + 时支数) mod 8；动爻 = 下卦总数 mod 6。
 *
 * @param calendarInfo buildCalendarInfo() 返回的历法对象
 * @returns 梅花时间起卦结果与计算式
 */
export function castMeihuaTime(calendarInfo: CalendarInfo): MeihuaTimeCastingResult {
  const yNum = calendarInfo.pillars.year.branchNumber;
  const mNum = calendarInfo.lunar.month;
  const dNum = calendarInfo.lunar.day;
  const hNum = calendarInfo.pillars.hour.branchNumber;

  const upperSum = yNum + mNum + dNum;
  const lowerSum = upperSum + hNum;
  const upperNum = modOneBased(upperSum, 8);
  const lowerNum = modOneBased(lowerSum, 8);
  const movingLine = modOneBased(lowerSum, 6);
  const { lines, upperTrigram, lowerTrigram } = buildMeihuaLines(upperNum, lowerNum, movingLine);

  const leapNote = calendarInfo.lunar.isLeap
    ? `当前为农历${calendarInfo.lunar.monthName}，依实历月数 ${mNum} 计入（闰月起卦亦存按十五日分前后月之变例，兹注明口径）。`
    : null;

  return {
    method: 'time',
    methodName: '梅花时间起卦',
    lines,
    upperNumber: upperNum,
    lowerNumber: lowerNum,
    movingLine,
    formula: {
      yearBranch: `${calendarInfo.pillars.year.branch}(${yNum})`,
      lunarMonth: `${calendarInfo.lunar.monthName}(${mNum})`,
      lunarDay: `${calendarInfo.lunar.dayName}(${dNum})`,
      hourBranch: `${calendarInfo.pillars.hour.branch}时(${hNum})`,
      upperExpr: `(${yNum} + ${mNum} + ${dNum}) = ${upperSum} → mod 8 = ${upperNum}（${upperTrigram.name}${upperTrigram.symbol}）`,
      lowerExpr: `(${upperSum} + ${hNum}) = ${lowerSum} → mod 8 = ${lowerNum}（${lowerTrigram.name}${lowerTrigram.symbol}）`,
      movingExpr: `${lowerSum} → mod 6 = 第${movingLine}爻动`
    },
    leapNote,
    steps: lines.map((v, i) => ({ position: i + 1, ...LINE_META[v] }))
  };
}

/**
 * 梅花易数数字起卦法（支持 1 数拆分、2 数+时辰、3 数直起）。
 *
 * @param numbers 正整数数组或逗号/空格分隔的数字字符串
 * @param calendarInfo 可选历法信息（用于双数或单数加时辰支数）
 * @returns 梅花报数起卦结果与计算式
 */
export function castMeihuaNumbers(
  numbers: number[] | string,
  calendarInfo?: CalendarInfo
): MeihuaNumbersCastingResult {
  const rawList = Array.isArray(numbers)
    ? numbers.map((n) => Number(n))
    : String(numbers).trim().split(/[\s,，、;；]+/).filter(Boolean).map((n) => Number(n));

  if (rawList.length === 0 || rawList.length > 3 || rawList.some((n) => !Number.isSafeInteger(n) || n <= 0)) {
    throw new Error(`数字起卦需要 1~3 个正整数，当前收到: ${JSON.stringify(numbers)}`);
  }

  const hNum = calendarInfo?.pillars?.hour?.branchNumber ?? 0;
  let nUpper: number;
  let nLower: number;
  let movingSum: number;
  let modeLabel: string;
  let movingExpr: string;

  if (rawList.length === 1) {
    const str = String(rawList[0]);
    if (str.length >= 2) {
      const mid = Math.floor(str.length / 2);
      nUpper = Number(str.slice(0, mid)) || 8;
      nLower = Number(str.slice(mid)) || 8;
      movingSum = nUpper + nLower + hNum;
      modeLabel = '单数前少后多拆分起卦';
      movingExpr = hNum
        ? `(${nUpper} + ${nLower} + 时数${hNum}) = ${movingSum} → mod 6`
        : `(${nUpper} + ${nLower}) = ${movingSum} → mod 6`;
    } else {
      nUpper = rawList[0];
      nLower = hNum || rawList[0];
      movingSum = nUpper + nLower;
      modeLabel = '单数配时辰起卦';
      movingExpr = `(${nUpper} + ${nLower}) = ${movingSum} → mod 6`;
    }
  } else if (rawList.length === 2) {
    [nUpper, nLower] = rawList;
    movingSum = nUpper + nLower + hNum;
    modeLabel = hNum ? '双数加时辰起卦' : '双数直起';
    movingExpr = hNum
      ? `(${nUpper} + ${nLower} + 时数${hNum}) = ${movingSum} → mod 6`
      : `(${nUpper} + ${nLower}) = ${movingSum} → mod 6`;
  } else {
    [nUpper, nLower, movingSum] = rawList;
    modeLabel = '三数直起（上/下/动）';
    movingExpr = `第三数 ${movingSum} → mod 6`;
  }

  const upperNum = modOneBased(nUpper, 8);
  const lowerNum = modOneBased(nLower, 8);
  const movingLine = modOneBased(movingSum, 6);
  const { lines, upperTrigram, lowerTrigram } = buildMeihuaLines(upperNum, lowerNum, movingLine);

  return {
    method: 'numbers',
    methodName: `梅花数字起卦（${modeLabel}）`,
    inputNumbers: rawList,
    lines,
    upperNumber: upperNum,
    lowerNumber: lowerNum,
    movingLine,
    formula: {
      upperExpr: `${nUpper} → mod 8 = ${upperNum}（${upperTrigram.name}${upperTrigram.symbol}）`,
      lowerExpr: `${nLower} → mod 8 = ${lowerNum}（${lowerTrigram.name}${lowerTrigram.symbol}）`,
      movingExpr: `${movingExpr} = 第${movingLine}爻动`
    },
    steps: lines.map((v, i) => ({ position: i + 1, ...LINE_META[v] }))
  };
}

/**
 * 按静态现行规范简体字笔画表查询单个汉字的规范笔画数（不依赖运行时 ICU/Intl，跨端结果恒定）。
 * 表外汉字（生僻字、扩展区与兼容汉字）显式抛错；非汉字字符回退为稳定字符数值
 * （英文按字母序号 1..26，数字按数值，其余按码点模 12 + 1）。
 *
 * @param ch 单个字符
 * @returns 规范笔画数或字符数理值
 */
export function getCharStrokeCount(ch: string): number {
  const cp = ch.codePointAt(0) ?? 0;
  if (cp >= HANZI_STROKE_BASE && cp < HANZI_STROKE_BASE + HANZI_STROKE_SPAN) {
    const strokes = HANZI_STROKE_TABLE.charCodeAt(cp - HANZI_STROKE_BASE) - HANZI_STROKE_OFFSET;
    if (strokes > 0) return strokes;
  }
  if (
    (cp >= 0x3400 && cp <= 0x4DBF)
    || (cp >= 0x4E00 && cp <= 0x9FFF)
    || (cp >= 0xF900 && cp <= 0xFAFF)
    || (cp >= 0x20000 && cp <= 0x323AF)
  ) {
    throw new Error(`汉字「${ch}」不在静态规范简体笔画表中，无法计算笔画`);
  }
  if (cp >= 0x30 && cp <= 0x39) return Number(ch) || 10;
  if (cp >= 0x41 && cp <= 0x5A) return cp - 0x40;
  if (cp >= 0x61 && cp <= 0x7A) return cp - 0x60;
  return (cp % 12) + 1;
}

/**
 * 梅花易数汉字/笔画起卦法（《梅花易数·字占》：多字前少后多平分总笔画，单字总笔画配时辰）。
 *
 * @param text 占问词句或单字
 * @param calendarInfo 可选历法对象（用于单字配时辰或动爻合参）
 * @returns 梅花字占起卦结果与逐字笔画明细
 */
export function castMeihuaText(text: string, calendarInfo?: CalendarInfo): MeihuaTextCastingResult {
  const chars = [...String(text || '').replace(/[\s\p{P}\p{S}]/gu, '')];
  if (chars.length === 0) {
    throw new Error('汉字起卦需要至少 1 个有效汉字或字符');
  }

  const charDetails = chars.map((ch) => ({ char: ch, strokes: getCharStrokeCount(ch) }));
  const hNum = calendarInfo?.pillars?.hour?.branchNumber ?? 0;
  let upperChars: Array<{ char: string; strokes: number }>;
  let lowerChars: Array<{ char: string; strokes: number }>;
  let upperStrokes: number;
  let lowerStrokes: number;

  if (charDetails.length === 1) {
    upperChars = charDetails;
    lowerChars = [];
    upperStrokes = charDetails[0].strokes;
    lowerStrokes = hNum || charDetails[0].strokes;
  } else {
    const mid = Math.floor(charDetails.length / 2);
    upperChars = charDetails.slice(0, mid);
    lowerChars = charDetails.slice(mid);
    upperStrokes = upperChars.reduce((sum, item) => sum + item.strokes, 0);
    lowerStrokes = lowerChars.reduce((sum, item) => sum + item.strokes, 0);
  }

  const totalStrokes = upperStrokes + lowerStrokes;
  const upperNum = modOneBased(upperStrokes, 8);
  const lowerNum = modOneBased(lowerStrokes, 8);
  const movingLine = modOneBased(totalStrokes, 6);
  const { lines, upperTrigram, lowerTrigram } = buildMeihuaLines(upperNum, lowerNum, movingLine);

  return {
    method: 'text',
    methodName: '梅花汉字笔画起卦（规范汉字笔画）',
    inputText: text,
    strokeStandard: '现行规范简体字笔画（静态规范笔画表）',
    charDetails,
    lines,
    upperNumber: upperNum,
    lowerNumber: lowerNum,
    movingLine,
    formula: {
      upperGroup: upperChars.map((c) => `${c.char}(${c.strokes})`).join('+'),
      lowerGroup: lowerChars.length
        ? lowerChars.map((c) => `${c.char}(${c.strokes})`).join('+')
        : `时辰支数(${lowerStrokes})`,
      upperExpr: `上段笔画 ${upperStrokes} → mod 8 = ${upperNum}（${upperTrigram.name}${upperTrigram.symbol}）`,
      lowerExpr: `下段笔画 ${lowerStrokes} → mod 8 = ${lowerNum}（${lowerTrigram.name}${lowerTrigram.symbol}）`,
      movingExpr: `总计 ${totalStrokes} → mod 6 = 第${movingLine}爻动`
    },
    steps: lines.map((v, i) => ({ position: i + 1, ...LINE_META[v] }))
  };
}

/**
 * 手动录爻确认（接收自下而上初爻至上爻的 6 爻数组 [6|7|8|9]）。
 *
 * @param lines 长度 6 的数组或逗号分隔字符串（索引 0 = 初爻，索引 5 = 上爻）
 * @returns 手动录爻确认回显对象
 */
export function castManual(lines: number[] | string): ManualCastingResult {
  const parsed = Array.isArray(lines)
    ? lines.map((v) => Number(v))
    : String(lines).trim().split(/[\s,，、]+/).filter(Boolean).map((v) => Number(v));

  if (parsed.length !== 6 || parsed.some((v) => !(v in LINE_META))) {
    throw new Error(`手动录爻必须提供 6 个自下而上的有效爻值（6/7/8/9），当前收到: ${JSON.stringify(lines)}`);
  }

  const validLines = parsed as LineValue[];
  const steps = validLines.map((v, idx) => ({ position: idx + 1, ...LINE_META[v] }));
  return {
    method: 'manual',
    methodName: '手动录爻（自初爻至上爻）',
    lines: validLines,
    confirmationEcho: steps.map((s) => `第${s.position}爻:${s.value}(${s.name}${s.symbol})`).join(' | '),
    steps
  };
}
