import { createHash, randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';

const TRIGRAMS = JSON.parse(
  readFileSync(new URL('../data/trigrams.json', import.meta.url), 'utf8')
);
const TRIGRAM_BY_XIANTIAN = new Map(TRIGRAMS.map((t) => [t.xiantianNumber, t]));
const STROKE_COLLATOR = new Intl.Collator('zh-Hans-CN-u-co-stroke');
const STROKE_BOUNDS = [
  '一', '丁', '万', '不', '丗', '丞', '丣', '並', '临', '丵',
  '乾', '亁', '亂', '僎', '僵', '亸', '償', '儭', '儳', '儶',
  '儷', '亹', '儽', '儾', '厵'
];

export const LINE_META = {
  6: { value: 6, name: '老阴', ancientName: '交', symbol: '×', bar: '--', yinYang: '阴', bit: '0', changedBit: '1', isMoving: true },
  7: { value: 7, name: '少阳', ancientName: '单', symbol: '—', bar: '—', yinYang: '阳', bit: '1', changedBit: '1', isMoving: false },
  8: { value: 8, name: '少阴', ancientName: '拆', symbol: '--', bar: '--', yinYang: '阴', bit: '0', changedBit: '0', isMoving: false },
  9: { value: 9, name: '老阳', ancientName: '重', symbol: '○', bar: '—', yinYang: '阳', bit: '1', changedBit: '0', isMoving: true }
};

/**
 * 创建密码学安全或可复现（带种子）整数随机生成器。
 *
 * @param {string|number|undefined} seed 可选随机种子；省略时使用 CSPRNG
 * @returns {(min: number, maxExclusive: number) => number} 生成 [min, maxExclusive) 均匀整数的函数
 */
function createIntRng(seed) {
  if (seed === undefined || seed === null || seed === '') {
    return (min, maxExclusive) => randomInt(min, maxExclusive);
  }
  let counter = 0;
  const seedStr = String(seed);
  return (min, maxExclusive) => {
    const span = maxExclusive - min;
    const limit = Math.floor(0x100000000 / span) * span;
    while (true) {
      const digest = createHash('sha256').update(`${seedStr}:${counter++}`).digest();
      const val = digest.readUInt32BE(0);
      if (val < limit) return min + (val % span);
    }
  };
}

/**
 * 按先天数（余 0 取 mod）将正整数映射至 1..mod。
 *
 * @param {number} n 正整数
 * @param {number} mod 模数（8 或 6）
 * @returns {number} 范围 [1, mod] 的整数
 */
function modOneBased(n, mod) {
  return (((n - 1) % mod) + mod) % mod + 1;
}

/**
 * 根据梅花起卦得出的上下先天经卦与动爻位，组装 6 爻数组（索引 0 为初爻，索引 5 为上爻）。
 *
 * @param {number} upperNum 上卦先天数（1-8）
 * @param {number} lowerNum 下卦先天数（1-8）
 * @param {number} movingLine 动爻位（1-6）
 * @returns {{ lines: number[], upperTrigram: object, lowerTrigram: object }} 六爻数值与上下经卦对象
 */
function buildMeihuaLines(upperNum, lowerNum, movingLine) {
  const upperTrigram = TRIGRAM_BY_XIANTIAN.get(upperNum);
  const lowerTrigram = TRIGRAM_BY_XIANTIAN.get(lowerNum);
  const fullBinary = `${lowerTrigram.binary}${upperTrigram.binary}`;
  const lines = [];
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
 * @param {(min: number, maxExclusive: number) => number} nextInt 均匀整数随机函数
 * @param {number} position 爻位（1-6，自初爻至上爻）
 * @returns {object} 该爻三变完整明细
 */
function simulateDayanLine(nextInt, position) {
  let stalks = 49;
  const changes = [];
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
  const value = stalks / 4;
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
 * @param {(min: number, maxExclusive: number) => number} nextInt 均匀整数随机函数
 * @param {number} position 爻位（1-6，自初爻至上爻）
 * @returns {object} 该爻三枚铜钱投掷明细
 */
function simulateCoinLine(nextInt, position) {
  const coins = [];
  const coinValues = [];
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
    ...LINE_META[sum],
    coins,
    coinValues,
    backCount,
    frontCount: 3 - backCount
  };
}

/**
 * 使用朱熹《周易本义·筮仪》大衍筮法（十八变成卦）生成六爻。
 *
 * @param {string|number} [seed] 可选随机种子，用于复现实验
 * @returns {object} 大衍起卦完整结果（含 6 爻数值与 18 变记录）
 */
export function castDayan(seed) {
  const nextInt = createIntRng(seed);
  const steps = [];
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
 * @param {string|number} [seed] 可选随机种子，用于复现实验
 * @returns {object} 金钱卦完整结果（含每爻三钱正反明细）
 */
export function castCoins(seed) {
  const nextInt = createIntRng(seed);
  const steps = [];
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
 * @param {'coins'|'dayan'} method 起卦方式
 * @param {number} linePosition 爻位（1=初爻 .. 6=上爻）
 * @param {string|number} [seed] 可选随机种子
 * @returns {object} 单爻投掷或三变明细
 */
export function castSingleStep(method, linePosition, seed) {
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
 * @param {object} calendarInfo buildCalendarInfo() 返回的历法对象
 * @returns {object} 梅花时间起卦结果与计算式
 */
export function castMeihuaTime(calendarInfo) {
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
 * @param {number[]|string} numbers 正整数数组或逗号/空格分隔的数字字符串
 * @param {object} [calendarInfo] 可选历法信息（用于双数或单数加时辰支数）
 * @returns {object} 梅花报数起卦结果与计算式
 */
export function castMeihuaNumbers(numbers, calendarInfo) {
  const rawList = Array.isArray(numbers)
    ? numbers.map((n) => Number(n))
    : String(numbers).trim().split(/[\s,，、;；]+/).filter(Boolean).map((n) => Number(n));

  if (rawList.length === 0 || rawList.some((n) => !Number.isInteger(n) || n <= 0)) {
    throw new Error(`数字起卦需要 1~3 个正整数，当前收到: ${JSON.stringify(numbers)}`);
  }

  const hNum = calendarInfo?.pillars?.hour?.branchNumber ?? 0;
  let nUpper;
  let nLower;
  let movingSum;
  let modeLabel;
  let movingExpr;

  if (rawList.length === 1) {
    const str = String(rawList[0]);
    if (str.length >= 2) {
      // 《梅花易数》单数拆分：偶数位均分，奇数位前少后多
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
 * 使用 Node.js 原生 ICU CLDR 汉字笔画排序规则计算单个字符的规范笔画数。
 * 非汉字字符回退为其稳定字符数值（英文按字母序号 1..26，数字按数值，其余按码点模 12 + 1）。
 *
 * @param {string} ch 单个字符
 * @returns {number} 规范笔画数或字符数理值
 */
export function getCharStrokeCount(ch) {
  const cp = ch.codePointAt(0);
  if (cp >= 0x4E00 && cp <= 0x9FA5) {
    let lo = 0;
    let hi = STROKE_BOUNDS.length - 1;
    let strokes = 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (STROKE_COLLATOR.compare(ch, STROKE_BOUNDS[mid]) >= 0) {
        strokes = mid + 1;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return strokes;
  }
  if (cp >= 0x30 && cp <= 0x39) return Number(ch) || 10;
  if (cp >= 0x41 && cp <= 0x5A) return cp - 0x40;
  if (cp >= 0x61 && cp <= 0x7A) return cp - 0x60;
  return (cp % 12) + 1;
}

/**
 * 梅花易数汉字/笔画起卦法（《梅花易数·字占》：多字前少后多平分总笔画，单字总笔画配时辰）。
 *
 * @param {string} text 占问词句或单字
 * @param {object} [calendarInfo] 可选历法对象（用于单字配时辰或动爻合参）
 * @returns {object} 梅花字占起卦结果与逐字笔画明细
 */
export function castMeihuaText(text, calendarInfo) {
  const chars = [...String(text || '').replace(/[\s\p{P}\p{S}]/gu, '')];
  if (chars.length === 0) {
    throw new Error('汉字起卦需要至少 1 个有效汉字或字符');
  }

  const charDetails = chars.map((ch) => ({ char: ch, strokes: getCharStrokeCount(ch) }));
  const hNum = calendarInfo?.pillars?.hour?.branchNumber ?? 0;
  let upperChars;
  let lowerChars;
  let upperStrokes;
  let lowerStrokes;

  if (charDetails.length === 1) {
    upperChars = charDetails;
    lowerChars = [];
    upperStrokes = charDetails[0].strokes;
    lowerStrokes = hNum || charDetails[0].strokes;
  } else {
    // 前少后多（天轻地重）平分字数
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
    strokeStandard: '现行规范汉字笔画（Unicode CLDR stroke）',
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
 * @param {number[]|string} lines 长度 6 的数组或逗号分隔字符串（索引 0 = 初爻，索引 5 = 上爻）
 * @returns {object} 手动录爻确认回显对象
 */
export function castManual(lines) {
  const parsed = Array.isArray(lines)
    ? lines.map((v) => Number(v))
    : String(lines).trim().split(/[\s,，、]+/).filter(Boolean).map((v) => Number(v));

  if (parsed.length !== 6 || parsed.some((v) => !LINE_META[v])) {
    throw new Error(`手动录爻必须提供 6 个自下而上的有效爻值（6/7/8/9），当前收到: ${JSON.stringify(lines)}`);
  }

  const steps = parsed.map((v, idx) => ({ position: idx + 1, ...LINE_META[v] }));
  return {
    method: 'manual',
    methodName: '手动录爻（自初爻至上爻）',
    lines: parsed,
    confirmationEcho: steps.map((s) => `第${s.position}爻:${s.value}(${s.name}${s.symbol})`).join(' | '),
    steps
  };
}
