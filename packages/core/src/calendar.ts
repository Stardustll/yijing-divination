import ganzhiRulesData from './data/ganzhi-rules.json';
import type {
  BranchMeta,
  CalendarInfo,
  CalendarOptions,
  DayBoundary,
  EarthlyBranch,
  FormattedDateParts,
  GanzhiRulesData,
  MatchedYingqiAnchor,
  LunarDateInfo,
  SexagenaryCycleItem,
  SolarTermEntry,
  TimingAnchorDay,
  TimingAnchorMonth,
  TimingCalendarAnchors
} from './types';

const GANZHI_RULES = ganzhiRulesData as unknown as GanzhiRulesData;

const STEMS = GANZHI_RULES.heavenlyStems.map((item) => item.name);
const BRANCHES = GANZHI_RULES.earthlyBranches.map((item) => item.name);
const BRANCH_MAP = new Map<string, BranchMeta>(GANZHI_RULES.earthlyBranches.map((item) => [item.name, item]));
const CYCLE_MAP = new Map<string, SexagenaryCycleItem>(GANZHI_RULES.sexagenaryCycle.map((item) => [item.ganzhi, item]));

/**
 * 十二地支合法字符集合（由 ganzhi-rules.json 单一数据源派生）。
 */
export const EARTHLY_BRANCH_SET: ReadonlySet<string> = new Set(BRANCH_MAP.keys());

/**
 * 六十甲子合法干支集合（单一事实源：由 ganzhi-rules.json 派生，供 core 历法与 contracts 校验共用）。
 */
export const SEXAGENARY_CYCLE_SET: ReadonlySet<string> = new Set(CYCLE_MAP.keys());
const SOLAR_TERMS_META = GANZHI_RULES.solarTerms;
const LUNAR_MONTH_NAMES = ['正', '二', '三', '四', '五', '六', '七', '八', '九', '十', '冬', '腊'];
const LUNAR_DAY_NAMES = [
  '初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十',
  '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十',
  '廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十'
];

const DEG2RAD = Math.PI / 180;
const MS_PER_DAY = 86400000;
const J2000_JD = 2451545.0;
const UNIX_EPOCH_JD = 2440587.5;

interface SuiMonthEntry {
  startJdn: number;
  endJdn: number;
  days: number;
  lunarYear: number;
  lunarMonth: number;
  isLeap: boolean;
}

const YEAR_TERMS_CACHE = new Map<number, SolarTermEntry[]>();
const LUNAR_YEAR_CACHE = new Map<number, SuiMonthEntry[]>();
const MAX_CALENDAR_CACHE = 128;

/**
 * 写入有界历法缓存（超出上限时淘汰最早条目，防止长期运行内存无限增长）。
 *
 * @param cache 目标 Map
 * @param key 缓存键
 * @param value 缓存值
 */
function setBoundedCache<K, V>(cache: Map<K, V>, key: K, value: V): void {
  if (!cache.has(key) && cache.size >= MAX_CALENDAR_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
}

/**
 * 将角度规范化至 [0, 360) 区间。
 *
 * @param deg 角度值
 * @returns 规范化角度
 */
function normalizeDeg(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

/**
 * 依据 Espenak & Meeus 分段多项式估算地球力学时差 ΔT（TT − UT，单位：秒）。
 *
 * @param year 公历年份
 * @returns 力学时差（秒）
 */
function deltaTSeconds(year: number): number {
  if (year >= 2005 && year < 2050) {
    const t = year - 2000;
    return 62.92 + 0.32217 * t + 0.005589 * t * t - (year >= 2018 && year <= 2030 ? 4.2 : 0);
  }
  if (year >= 2050 && year <= 2150) {
    const u = (year - 1820) / 100;
    return -20 + 32 * u * u - 0.5628 * (2150 - year);
  }
  if (year >= 1986 && year < 2005) {
    const t = year - 2000;
    return 63.86 + 0.3345 * t - 0.060374 * t * t + 0.0017275 * t ** 3 + 0.000651814 * t ** 4 + 0.00002373599 * t ** 5;
  }
  if (year >= 1961 && year < 1986) {
    const t = year - 1975;
    return 45.45 + 1.067 * t - (t * t) / 260 - (t ** 3) / 718;
  }
  if (year >= 1941 && year < 1961) {
    const t = year - 1950;
    return 29.07 + 0.407 * t - (t * t) / 233 + (t ** 3) / 2547;
  }
  if (year >= 1920 && year < 1941) {
    const t = year - 1920;
    return 21.20 + 0.84493 * t - 0.076100 * t * t + 0.0020936 * t ** 3;
  }
  const t = year - 1900;
  return -2.79 + 1.494119 * t - 0.0598939 * t * t + 0.0061966 * t ** 3 - 0.000197 * t ** 4;
}

/**
 * 将力学时儒略日 JDE 转换为 Unix UTC 毫秒时间戳。
 *
 * @param jde 力学时儒略日
 * @param approxYear 近似公历年份（用于 ΔT 估算）
 * @returns Unix UTC 毫秒时间戳
 */
function jdeToUtcMs(jde: number, approxYear: number): number {
  const jdUt = jde - deltaTSeconds(approxYear) / 86400;
  return Math.round((jdUt - UNIX_EPOCH_JD) * MS_PER_DAY);
}

/**
 * 按指定分钟偏移将 UTC 毫秒时间戳拆解并格式化为当地日期时间对象。
 *
 * @param utcMs Unix UTC 毫秒时间戳
 * @param offsetMinutes 时区偏移分钟数（如东八区为 480）
 * @returns 年月日时分秒与格式化字符串
 */
function formatOffsetDate(utcMs: number, offsetMinutes: number): FormattedDateParts {
  const shifted = new Date(utcMs + offsetMinutes * 60000);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const hour = shifted.getUTCHours();
  const minute = shifted.getUTCMinutes();
  const second = shifted.getUTCSeconds();
  const pad = (n: number): string => String(n).padStart(2, '0');
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    formatted: `${year}-${pad(month)}-${pad(day)} ${pad(hour)}:${pad(minute)}:${pad(second)}`
  };
}

/**
 * 计算格里高利历公历日期对应的正午整型儒略日数（JDN）。
 *
 * @param year 公历年
 * @param month 公历月（1-12）
 * @param day 公历日（1-31）
 * @returns 整型儒略日数 JDN
 */
export function gregorianToJdn(year: number, month: number, day: number): number {
  const a = Math.floor((14 - month) / 12);
  const y = year + 4800 - a;
  const m = month + 12 * a - 3;
  return day
    + Math.floor((153 * m + 2) / 5)
    + 365 * y
    + Math.floor(y / 4)
    - Math.floor(y / 100)
    + Math.floor(y / 400)
    - 32045;
}

const VSOP87_L0: readonly [number, number, number][] = [
  [175347046, 0, 0],
  [3341656, 4.6692568, 6283.07585],
  [34894, 4.6261, 12566.1517],
  [3497, 2.7441, 5753.3849],
  [3418, 2.8289, 3.5231],
  [3136, 3.6277, 77713.7715],
  [2676, 4.4181, 7860.4194],
  [2343, 6.1352, 3930.2097],
  [1324, 0.7425, 11506.7698],
  [1273, 2.0371, 529.691],
  [1199, 1.1096, 1577.3435],
  [990, 5.233, 5884.927],
  [902, 2.045, 26.298],
  [857, 3.508, 398.149],
  [780, 1.179, 5223.694],
  [753, 2.533, 5507.553],
  [505, 4.583, 18849.228],
  [492, 4.205, 775.523],
  [357, 2.920, 0.067],
  [317, 5.849, 11790.629],
  [284, 1.899, 796.298],
  [271, 0.315, 10977.079],
  [243, 0.345, 5486.778],
  [206, 4.806, 2544.314],
  [205, 1.869, 5573.143],
  [202, 2.458, 6069.777]
];

const VSOP87_L1: readonly [number, number, number][] = [
  [628331966747, 0, 0],
  [206059, 2.678235, 6283.07585],
  [4303, 2.6351, 12566.1517],
  [425, 1.590, 3.523],
  [119, 5.796, 26.298],
  [109, 2.966, 1577.344],
  [93, 2.59, 18849.23],
  [72, 1.14, 529.69],
  [68, 1.87, 398.15]
];

const VSOP87_L2: readonly [number, number, number][] = [
  [52919, 0, 0],
  [8720, 1.0721, 6283.07585]
];

/**
 * 基于 Jean Meeus《Astronomical Algorithms》第 25 章与附录 III 截断 VSOP87D 地球黄经级数，
 * 计算力学时儒略日 JDE 对应的太阳视黄经（单位：度，范围 [0, 360)）。
 *
 * @param jde 力学时儒略日 JDE
 * @returns 太阳视黄经（度）
 */
export function getSolarLongitude(jde: number): number {
  const tau = (jde - J2000_JD) / 365250.0;
  let l0 = 0;
  for (const [a, b, c] of VSOP87_L0) l0 += a * Math.cos(b + c * tau);
  let l1 = 0;
  for (const [a, b, c] of VSOP87_L1) l1 += a * Math.cos(b + c * tau);
  let l2 = 0;
  for (const [a, b, c] of VSOP87_L2) l2 += a * Math.cos(b + c * tau);

  const lRad = (l0 + l1 * tau + l2 * tau * tau) * 1e-8;
  const sunGeo = normalizeDeg((lRad * 180) / Math.PI + 180);

  const T = tau * 10;
  const fk5 = -0.09033 / 3600;
  const omega = normalizeDeg(125.04452 - 1934.136261 * T) * DEG2RAD;
  const meanSun = normalizeDeg(280.4665 + 36000.7698 * T) * DEG2RAD;
  const meanMoon = normalizeDeg(218.3165 + 481267.8813 * T) * DEG2RAD;
  const nutation = (
    -17.20 * Math.sin(omega)
    - 1.32 * Math.sin(2 * meanSun)
    - 0.23 * Math.sin(2 * meanMoon)
    + 0.21 * Math.sin(2 * omega)
  ) / 3600;
  const meanAnomaly = normalizeDeg(357.52911 + 35999.05029 * T) * DEG2RAD;
  const radiusAu = 1.00014 - 0.01671 * Math.cos(meanAnomaly) - 0.00014 * Math.cos(2 * meanAnomaly);
  const aberration = (-20.4898 / radiusAu) / 3600;

  return normalizeDeg(sunGeo + fk5 + nutation + aberration);
}

/**
 * 使用牛顿迭代精确求解指定年份内某目标太阳视黄经对应的交节时刻 JDE。
 *
 * @param year 公历年份
 * @param targetLon 目标太阳视黄经（度）
 * @returns 交节力学时儒略日 JDE
 */
function solveSolarTermJde(year: number, targetLon: number): number {
  const springEquinoxJd = gregorianToJdn(year, 3, 20) + 0.25;
  const offsetDeg = targetLon >= 280 ? targetLon - 360 : targetLon;
  let jde = springEquinoxJd + (offsetDeg / 360) * 365.2422;

  for (let i = 0; i < 8; i++) {
    const lon = getSolarLongitude(jde);
    let diff = targetLon - lon;
    if (diff > 180) diff -= 360;
    if (diff < -180) diff += 360;
    const step = diff / 0.98564736;
    jde += step;
    if (Math.abs(step) < 1e-8) break;
  }
  return jde;
}

/**
 * 精确求解指定公历年份的全部 24 个节气交节时刻（按自然时间序：小寒→冬至）。
 *
 * @param year 公历年份（如 2024）
 * @returns 24 节气数组，含 UTC 毫秒、东八区精确时间与月建元数据
 */
export function getSolarTermsOfYear(year: number): SolarTermEntry[] {
  const cached = YEAR_TERMS_CACHE.get(year);
  if (cached) return cached;

  const orderedMeta = [...SOLAR_TERMS_META.slice(22), ...SOLAR_TERMS_META.slice(0, 22)];
  const result: SolarTermEntry[] = orderedMeta.map((meta) => {
    const jde = solveSolarTermJde(year, meta.eclipticLongitude);
    const utcMs = jdeToUtcMs(jde, year);
    const cst = formatOffsetDate(utcMs, 480);
    return {
      ...meta,
      year,
      jde,
      utcMs,
      isoUtc: new Date(utcMs).toISOString(),
      cstString: cst.formatted,
      cstJdn: gregorianToJdn(cst.year, cst.month, cst.day)
    };
  });

  setBoundedCache(YEAR_TERMS_CACHE, year, result);
  return result;
}

/**
 * 基于 Jean Meeus《Astronomical Algorithms》第 49 章计算第 k 次合朔（新月）精确时刻 JDE。
 *
 * @param k 相对于 2000 年初新月的整数朔序
 * @returns 合朔力学时儒略日 JDE
 */
function getNewMoonJde(k: number): number {
  const T = k / 1236.85;
  const T2 = T * T;
  const T3 = T2 * T;
  const T4 = T3 * T;

  let jde = 2451550.09766
    + 29.530588861 * k
    + 0.00015437 * T2
    - 0.000000150 * T3
    + 0.00000000073 * T4;

  const E = 1 - 0.002516 * T - 0.0000074 * T2;
  const M = normalizeDeg(2.5534 + 29.10535670 * k - 0.0000014 * T2 - 0.00000011 * T3) * DEG2RAD;
  const Mp = normalizeDeg(201.5643 + 385.81693528 * k + 0.0107582 * T2 + 0.00001238 * T3 - 0.000000058 * T4) * DEG2RAD;
  const F = normalizeDeg(160.7108 + 390.67050284 * k - 0.0016118 * T2 - 0.00000227 * T3 + 0.000000011 * T4) * DEG2RAD;
  const O = normalizeDeg(124.7746 - 1.56375588 * k + 0.0020672 * T2 + 0.00000215 * T3) * DEG2RAD;

  jde += -0.40720 * Math.sin(Mp)
    + 0.17241 * E * Math.sin(M)
    + 0.01608 * Math.sin(2 * Mp)
    + 0.01039 * Math.sin(2 * F)
    + 0.00739 * E * Math.sin(Mp - M)
    - 0.00514 * E * Math.sin(Mp + M)
    + 0.00208 * E * E * Math.sin(2 * M)
    - 0.00111 * Math.sin(Mp - 2 * F)
    - 0.00057 * Math.sin(Mp + 2 * F)
    + 0.00056 * E * Math.sin(2 * Mp + M)
    - 0.00042 * Math.sin(3 * Mp)
    + 0.00042 * E * Math.sin(M + 2 * F)
    + 0.00038 * E * Math.sin(M - 2 * F)
    - 0.00024 * E * Math.sin(2 * Mp - M)
    - 0.00017 * Math.sin(O)
    - 0.00007 * Math.sin(Mp + 2 * M)
    + 0.00004 * Math.sin(2 * Mp - 2 * F)
    + 0.00004 * Math.sin(3 * M)
    + 0.00003 * Math.sin(Mp + M - 2 * F)
    + 0.00003 * Math.sin(2 * Mp + 2 * F)
    - 0.00003 * Math.sin(Mp + M + 2 * F)
    + 0.00003 * Math.sin(Mp - M + 2 * F)
    - 0.00002 * Math.sin(Mp - M - 2 * F)
    - 0.00002 * Math.sin(3 * Mp + M)
    + 0.00002 * Math.sin(4 * Mp);

  const A1 = normalizeDeg(299.77 + 0.107408 * k - 0.009173 * T2) * DEG2RAD;
  const A2 = normalizeDeg(251.88 + 0.016321 * k) * DEG2RAD;
  const A3 = normalizeDeg(251.83 + 26.651886 * k) * DEG2RAD;
  const A4 = normalizeDeg(349.42 + 36.412478 * k) * DEG2RAD;
  const A5 = normalizeDeg(84.66 + 18.206239 * k) * DEG2RAD;
  const A6 = normalizeDeg(141.74 + 53.303771 * k) * DEG2RAD;
  const A7 = normalizeDeg(207.14 + 2.453732 * k) * DEG2RAD;
  const A8 = normalizeDeg(154.84 + 7.306860 * k) * DEG2RAD;
  const A9 = normalizeDeg(34.52 + 27.261239 * k) * DEG2RAD;
  const A10 = normalizeDeg(207.19 + 0.121824 * k) * DEG2RAD;
  const A11 = normalizeDeg(291.34 + 1.844379 * k) * DEG2RAD;
  const A12 = normalizeDeg(161.72 + 24.198154 * k) * DEG2RAD;
  const A13 = normalizeDeg(239.56 + 25.513099 * k) * DEG2RAD;
  const A14 = normalizeDeg(331.55 + 3.592518 * k) * DEG2RAD;

  jde += 0.000325 * Math.sin(A1)
    + 0.000165 * Math.sin(A2)
    + 0.000164 * Math.sin(A3)
    + 0.000126 * Math.sin(A4)
    + 0.000110 * Math.sin(A5)
    + 0.000062 * Math.sin(A6)
    + 0.000060 * Math.sin(A7)
    + 0.000056 * Math.sin(A8)
    + 0.000047 * Math.sin(A9)
    + 0.000042 * Math.sin(A10)
    + 0.000040 * Math.sin(A11)
    + 0.000037 * Math.sin(A12)
    + 0.000035 * Math.sin(A13)
    + 0.000023 * Math.sin(A14);

  return jde;
}

/**
 * 按国家标准 GB/T 33661-2017（东八区冬至定子月、两冬至间首个无中气月置闰）
 * 生成从指定年份冬至月到次年冬至月前一个月之间的全部农历月界表。
 *
 * @param winterSolsticeYear 起始冬至所在公历年
 * @returns 农历月界列表
 */
function getSuiMonths(winterSolsticeYear: number): SuiMonthEntry[] {
  const cached = LUNAR_YEAR_CACHE.get(winterSolsticeYear);
  if (cached) return cached;

  const terms0 = getSolarTermsOfYear(winterSolsticeYear);
  const terms1 = getSolarTermsOfYear(winterSolsticeYear + 1);
  const ws0 = terms0[23];
  const ws1 = terms1[23];

  const majorTermJdns: number[] = [];
  for (const term of terms1) {
    if (term.type === '气' && term.eclipticLongitude !== 270) {
      majorTermJdns.push(term.cstJdn);
    }
  }

  let k = Math.floor((winterSolsticeYear + 0.97 - 2000) * 12.3685) - 2;
  const newMoonJdn = (idx: number): number => {
    const jde = getNewMoonJde(idx);
    const utcMs = jdeToUtcMs(jde, winterSolsticeYear + (idx > k + 1 ? 1 : 0));
    const cst = formatOffsetDate(utcMs, 480);
    return gregorianToJdn(cst.year, cst.month, cst.day);
  };

  while (newMoonJdn(k + 1) <= ws0.cstJdn) k++;
  while (newMoonJdn(k) > ws0.cstJdn) k--;

  const monthStarts: number[] = [];
  let curK = k;
  while (true) {
    const jdn = newMoonJdn(curK);
    monthStarts.push(jdn);
    if (jdn > ws1.cstJdn) break;
    curK++;
  }

  let ws1MonthIdx = monthStarts.length - 1;
  while (ws1MonthIdx > 0 && monthStarts[ws1MonthIdx] > ws1.cstJdn) ws1MonthIdx--;
  const totalMonths = ws1MonthIdx;
  const hasLeap = totalMonths === 13;

  let leapIndex = -1;
  if (hasLeap) {
    for (let i = 1; i < totalMonths; i++) {
      const start = monthStarts[i];
      const end = monthStarts[i + 1];
      const hasMajorTerm = majorTermJdns.some((jdn) => jdn >= start && jdn < end);
      if (!hasMajorTerm) {
        leapIndex = i;
        break;
      }
    }
  }

  const months: SuiMonthEntry[] = [];
  let lunarYear = winterSolsticeYear;
  let monthNum = 11;
  for (let i = 0; i < totalMonths; i++) {
    const isLeap = i === leapIndex;
    const assignedMonth = isLeap ? (monthNum === 1 ? 12 : monthNum - 1) : monthNum;
    const assignedYear = isLeap && assignedMonth === 12 ? lunarYear - 1 : lunarYear;
    months.push({
      startJdn: monthStarts[i],
      endJdn: monthStarts[i + 1],
      days: monthStarts[i + 1] - monthStarts[i],
      lunarYear: assignedYear,
      lunarMonth: assignedMonth,
      isLeap
    });
    if (!isLeap) {
      monthNum++;
      if (monthNum > 12) {
        monthNum = 1;
        lunarYear++;
      }
    }
  }

  setBoundedCache(LUNAR_YEAR_CACHE, winterSolsticeYear, months);
  return months;
}

/**
 * 依据国家标准 GB/T 33661-2017（天文定朔 + 中气置闰，与紫金山天文台一致），
 * 将公历日期转换为农历日期。
 *
 * @param year 公历年
 * @param month 公历月（1-12）
 * @param day 公历日（1-31）
 * @returns 农历日期对象（含闰月标识与中文显示）
 */
export function solarToLunar(year: number, month: number, day: number): LunarDateInfo {
  const jdn = gregorianToJdn(year, month, day);
  for (const baseYear of [year - 1, year, year + 1]) {
    const months = getSuiMonths(baseYear);
    const hit = months.find((m) => jdn >= m.startJdn && jdn < m.endJdn);
    if (hit) {
      const lunarDay = jdn - hit.startJdn + 1;
      const monthName = `${hit.isLeap ? '闰' : ''}${LUNAR_MONTH_NAMES[hit.lunarMonth - 1]}月`;
      const dayName = LUNAR_DAY_NAMES[lunarDay - 1];
      const stemIdx = ((hit.lunarYear - 4) % 10 + 10) % 10;
      const branchIdx = ((hit.lunarYear - 4) % 12 + 12) % 12;
      return {
        year: hit.lunarYear,
        month: hit.lunarMonth,
        day: lunarDay,
        isLeap: hit.isLeap,
        monthDays: hit.days,
        monthName,
        dayName,
        yearGanZhi: `${STEMS[stemIdx]}${BRANCHES[branchIdx]}`,
        yearBranch: BRANCHES[branchIdx],
        yearBranchNumber: branchIdx + 1,
        display: `${hit.lunarYear}年${monthName}${dayName}`
      };
    }
  }
  throw new Error(`无法换算农历日期: ${year}-${month}-${day}`);
}

/**
 * 使用 Spencer (1971) 傅里叶级数计算指定日期的均时差 EoT（真太阳时 − 平太阳时，单位：分钟）。
 * 2月中旬约为 -14.2 分钟，11月初约为 +16.4 分钟。
 *
 * @param year 公历年
 * @param month 公历月（1-12）
 * @param day 公历日（1-31）
 * @returns 均时差（分钟，保留 2 位小数）
 */
export function getEquationOfTime(year: number, month: number, day: number): number {
  const dayOfYear = gregorianToJdn(year, month, day) - gregorianToJdn(year, 1, 1) + 1;
  const gamma = (2 * Math.PI * (dayOfYear - 1)) / 365;
  const eot = 229.18 * (
    0.000075
    + 0.001868 * Math.cos(gamma)
    - 0.032077 * Math.sin(gamma)
    - 0.014615 * Math.cos(2 * gamma)
    - 0.040849 * Math.sin(2 * gamma)
  );
  return Math.round(eot * 100) / 100;
}

/**
 * 校验公历日期时间的各字段构成真实存在的日历时刻（含闰年与每月天数上限）。
 *
 * @param year 公历年
 * @param month 公历月（1-12）
 * @param day 公历日（1-31）
 * @param hour 时（0-23）
 * @param minute 分（0-59）
 * @param second 秒（0-59）
 * @param original 原始输入（用于错误信息）
 */
function validateCivilDateTimeParts(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  original: unknown
): void {
  if (
    month < 1 || month > 12 || day < 1 || day > 31
    || hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59
  ) {
    throw new Error(`无效日期或时间越界: ${String(original)}`);
  }
  const probe = new Date(0);
  probe.setUTCFullYear(year, month - 1, day);
  probe.setUTCHours(hour, minute, second, 0);
  if (
    probe.getUTCFullYear() !== year
    || probe.getUTCMonth() !== month - 1
    || probe.getUTCDate() !== day
    || probe.getUTCHours() !== hour
    || probe.getUTCMinutes() !== minute
    || probe.getUTCSeconds() !== second
  ) {
    throw new Error(`无效公历日期（不存在该月日数）: ${String(original)}`);
  }
}

/**
 * 解析输入日期时间字符串或 Date 对象为 UTC 毫秒与时区偏移分钟。
 *
 * @param datetime 输入时间
 * @param defaultOffsetMinutes 无时区信息时的默认时区偏移分钟
 * @param explicitOffsetMinutes 调用方显式指定的时区偏移分钟（仅用于 `Z` 结尾瞬时字符串的民用时钟展开）
 * @returns 解析结果
 */
function parseInputDatetime(
  datetime: string | Date | undefined,
  defaultOffsetMinutes = 480,
  explicitOffsetMinutes?: number
): { utcMs: number; offsetMinutes: number } {
  if (!datetime) {
    return { utcMs: Date.now(), offsetMinutes: defaultOffsetMinutes };
  }
  if (datetime instanceof Date) {
    const utcMs = datetime.getTime();
    if (!Number.isFinite(utcMs)) throw new Error('无效时间格式: Invalid Date');
    return { utcMs, offsetMinutes: defaultOffsetMinutes };
  }
  const str = String(datetime).trim();
  const tzMatch = str.match(/([Zz]|[+-]\d{2}:?\d{2})$/);
  if (tzMatch) {
    const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{1,2})(?::(\d{1,2})(?:\.\d{1,9})?)?)?(?:[Zz]|[+-]\d{2}:?\d{2})$/.exec(str);
    if (!isoMatch) throw new Error(`无效时间格式: ${datetime}`);
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    const hour = Number(isoMatch[4] ?? 0);
    const minute = Number(isoMatch[5] ?? 0);
    const second = Number(isoMatch[6] ?? 0);
    validateCivilDateTimeParts(year, month, day, hour, minute, second, datetime);
    const utcMs = Date.parse(str.replace(' ', 'T'));
    if (Number.isNaN(utcMs)) throw new Error(`无效时间格式: ${datetime}`);
    const tzToken = tzMatch[1];
    let offsetMinutes = 0;
    if (tzToken === 'Z' || tzToken === 'z') {
      // `Z` 仅确定绝对瞬时；调用方显式指定 utcOffsetMinutes 时按其民用时区排盘，未指定保持 UTC 原契约。
      offsetMinutes = explicitOffsetMinutes ?? 0;
    } else {
      const sign = tzToken[0] === '-' ? -1 : 1;
      const clean = tzToken.slice(1).replace(':', '');
      offsetMinutes = sign * (Number(clean.slice(0, 2)) * 60 + Number(clean.slice(2, 4)));
    }
    if (Math.abs(offsetMinutes) > 840 || offsetMinutes < -720) {
      throw new Error(`无效时区偏移: ${tzToken}`);
    }
    return { utcMs, offsetMinutes };
  }
  const normalized = str.replace(' ', 'T');
  const m = normalized.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:T(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/);
  if (!m) throw new Error(`无效时间格式: ${datetime}`);
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4] ?? 12);
  const minute = Number(m[5] ?? 0);
  const second = Number(m[6] ?? 0);
  validateCivilDateTimeParts(year, month, day, hour, minute, second, datetime);
  const local = new Date(0);
  local.setUTCFullYear(year, month - 1, day);
  local.setUTCHours(hour, minute, second, 0);
  const utcAsLocal = local.getTime();
  return { utcMs: utcAsLocal - defaultOffsetMinutes * 60000, offsetMinutes: defaultOffsetMinutes };
}

/**
 * 解析古例干支覆盖值为六十甲子合法条目；非两字或不在六十甲子中直接抛错，绝不静默跳过。
 *
 * @param label 柱位名称（年/月/日/时）
 * @param value 覆盖干支字符串
 * @returns 六十甲子条目
 */
function resolveGanzhiOverride(label: string, value: string): SexagenaryCycleItem {
  const entry = CYCLE_MAP.get(value);
  if (!entry || value.length !== 2) {
    throw new Error(`无效的${label}干支（须为六十甲子合法组合）: ${value}`);
  }
  return entry;
}

/**
 * 构建完整排盘历法与四柱干支信息（含 24 节气交节、真太阳时校正、早晚子时口径、
 * 农历、六甲旬空、月破、四季五行旺衰，以及古例干支覆盖）。
 *
 * @param options 历法配置选项
 * @returns 完整天文历法与干支四柱对象
 */
export function buildCalendarInfo(options: CalendarOptions = {}): CalendarInfo {
  const defaultOffset = Number(options.utcOffsetMinutes ?? 480);
  if (!Number.isFinite(defaultOffset) || defaultOffset < -720 || defaultOffset > 840) {
    throw new Error(`无效时区偏移（分钟，应在 -720 至 840 之间）: ${String(options.utcOffsetMinutes)}`);
  }
  const explicitOffset = options.utcOffsetMinutes !== undefined && options.utcOffsetMinutes !== null
    ? defaultOffset
    : undefined;
  const { utcMs, offsetMinutes } = parseInputDatetime(options.datetime, defaultOffset, explicitOffset);
  const standardLongitude = (offsetMinutes / 60) * 15;
  let longitude: number;
  if (options.longitude !== undefined && options.longitude !== null) {
    longitude = Number(options.longitude);
    if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
      throw new Error(`无效经度（应在 -180 至 180 之间）: ${String(options.longitude)}`);
    }
  } else {
    longitude = standardLongitude;
  }
  const useTrueSolarTime = options.useTrueSolarTime !== undefined
    ? Boolean(options.useTrueSolarTime)
    : longitude !== standardLongitude;
  const dayBoundary: DayBoundary = options.dayBoundary === 'midnight_00' ? 'midnight_00' : 'zi_23';

  const civilTime = formatOffsetDate(utcMs, offsetMinutes);
  const longitudeOffsetMinutes = Math.round((longitude - standardLongitude) * 4 * 100) / 100;
  const equationOfTimeMinutes = getEquationOfTime(civilTime.year, civilTime.month, civilTime.day);
  const totalOffsetMinutes = Math.round((longitudeOffsetMinutes + equationOfTimeMinutes) * 100) / 100;
  const trueSolarMs = utcMs + Math.round(totalOffsetMinutes * 60000);
  const trueSolarParts = formatOffsetDate(trueSolarMs, offsetMinutes);
  const effectiveTime = useTrueSolarTime ? trueSolarParts : civilTime;

  const termsPrev = getSolarTermsOfYear(civilTime.year - 1);
  const termsCurr = getSolarTermsOfYear(civilTime.year);
  const termsNext = getSolarTermsOfYear(civilTime.year + 1);
  const allTerms = [...termsPrev, ...termsCurr, ...termsNext];

  let currTermIdx = 0;
  for (let i = 0; i < allTerms.length; i++) {
    if (allTerms[i].utcMs <= utcMs) currTermIdx = i;
    else break;
  }
  const currentTerm = allTerms[currTermIdx];
  const nextTerm = allTerms[currTermIdx + 1];

  let currentJie = currentTerm;
  for (let i = currTermIdx; i >= 0; i--) {
    if (allTerms[i].isMonthBoundary) {
      currentJie = allTerms[i];
      break;
    }
  }

  const lichunCurr = termsCurr.find((t) => t.name === '立春')!;
  const gzYear = utcMs < lichunCurr.utcMs ? civilTime.year - 1 : civilTime.year;
  const yearStemIdx = ((gzYear - 4) % 10 + 10) % 10;
  const yearBranchIdx = ((gzYear - 4) % 12 + 12) % 12;

  const monthOffset = currentJie.monthOrder - 1;
  const yinMonthStemIdx = ((yearStemIdx % 5) * 2 + 2) % 10;
  const monthStemIdx = (yinMonthStemIdx + monthOffset) % 10;
  const monthBranchIdx = (2 + monthOffset) % 12;

  const baseJdn = gregorianToJdn(effectiveTime.year, effectiveTime.month, effectiveTime.day);
  const isLateZiHour = effectiveTime.hour === 23;
  const dayJdn = isLateZiHour && dayBoundary === 'zi_23' ? baseJdn + 1 : baseJdn;
  const dayIdx = ((dayJdn + 49) % 60 + 60) % 60;
  const dayCycle = GANZHI_RULES.sexagenaryCycle[dayIdx];
  const dayStemIdx = dayIdx % 10;

  const hourBranchIdx = Math.floor(((effectiveTime.hour + 1) % 24) / 2);
  const hourDayStemIdx = isLateZiHour && dayBoundary === 'midnight_00'
    ? (dayStemIdx + 1) % 10
    : dayStemIdx;
  const ziHourStemIdx = ((hourDayStemIdx % 5) * 2) % 10;
  const hourStemIdx = (ziHourStemIdx + hourBranchIdx) % 10;

  const lunar = solarToLunar(effectiveTime.year, effectiveTime.month, effectiveTime.day);
  const currentJde = utcMs / MS_PER_DAY + UNIX_EPOCH_JD + deltaTSeconds(civilTime.year) / 86400;
  const sunLongitudeDeg = Math.round(getSolarLongitude(currentJde) * 10000) / 10000;

  const pillars: CalendarInfo['pillars'] = {
    year: {
      ganzhi: `${STEMS[yearStemIdx]}${BRANCHES[yearBranchIdx]}`,
      stem: STEMS[yearStemIdx],
      branch: BRANCHES[yearBranchIdx],
      element: BRANCH_MAP.get(BRANCHES[yearBranchIdx])!.element,
      branchNumber: yearBranchIdx + 1
    },
    month: {
      ganzhi: `${STEMS[monthStemIdx]}${BRANCHES[monthBranchIdx]}`,
      stem: STEMS[monthStemIdx],
      branch: BRANCHES[monthBranchIdx],
      element: BRANCH_MAP.get(BRANCHES[monthBranchIdx])!.element,
      monthOrder: currentJie.monthOrder
    },
    day: {
      ganzhi: dayCycle.ganzhi,
      stem: dayCycle.stem,
      branch: dayCycle.branch,
      element: BRANCH_MAP.get(dayCycle.branch)!.element,
      jdn: dayJdn,
      sexagenaryIndex: dayIdx,
      nayin: dayCycle.nayin
    },
    hour: {
      ganzhi: `${STEMS[hourStemIdx]}${BRANCHES[hourBranchIdx]}`,
      stem: STEMS[hourStemIdx],
      branch: BRANCHES[hourBranchIdx],
      element: BRANCH_MAP.get(BRANCHES[hourBranchIdx])!.element,
      branchNumber: hourBranchIdx + 1
    }
  };

  let xun = dayCycle.xun;
  let xunkong: EarthlyBranch[] = [...dayCycle.xunkong];
  let isOverride = false;

  if (options.ganzhiOverride) {
    const ov = options.ganzhiOverride;
    if (!ov.yearGanZhi && !ov.monthBranch && !ov.monthGanZhi && !ov.dayGanZhi && !ov.hourGanZhi) {
      throw new Error('干支覆盖至少需提供年、月、日、时其中一项');
    }
    isOverride = true;
    if (ov.yearGanZhi) {
      const yCycle = resolveGanzhiOverride('年', ov.yearGanZhi);
      pillars.year = {
        ganzhi: yCycle.ganzhi,
        stem: yCycle.stem,
        branch: yCycle.branch,
        element: BRANCH_MAP.get(yCycle.branch)!.element,
        branchNumber: BRANCHES.indexOf(yCycle.branch) + 1
      };
    }
    if (ov.monthBranch && !BRANCH_MAP.has(ov.monthBranch)) {
      throw new Error(`无效的月建地支: ${ov.monthBranch}`);
    }
    const monthCycle = ov.monthGanZhi ? resolveGanzhiOverride('月', ov.monthGanZhi) : null;
    if (monthCycle && ov.monthBranch && monthCycle.branch !== ov.monthBranch) {
      throw new Error(`月建 ${ov.monthBranch} 与月干支 ${ov.monthGanZhi} 的地支不一致`);
    }
    const ovMonthBranch = (monthCycle?.branch ?? ov.monthBranch) as EarthlyBranch | undefined;
    if (ovMonthBranch) {
      const mMeta = BRANCH_MAP.get(ovMonthBranch)!;
      pillars.month = {
        ganzhi: monthCycle ? monthCycle.ganzhi : `${ovMonthBranch}月`,
        stem: monthCycle ? monthCycle.stem : '',
        branch: ovMonthBranch,
        element: mMeta.element,
        monthOrder: mMeta.monthOrder
      };
    }
    if (ov.dayGanZhi) {
      const dCycle = resolveGanzhiOverride('日', ov.dayGanZhi);
      pillars.day = {
        ganzhi: dCycle.ganzhi,
        stem: dCycle.stem,
        branch: dCycle.branch,
        element: BRANCH_MAP.get(dCycle.branch)!.element,
        jdn: null,
        sexagenaryIndex: dCycle.index,
        nayin: dCycle.nayin
      };
      xun = dCycle.xun;
      xunkong = [...dCycle.xunkong];
    }
    if (ov.hourGanZhi) {
      const hCycle = resolveGanzhiOverride('时', ov.hourGanZhi);
      pillars.hour = {
        ganzhi: hCycle.ganzhi,
        stem: hCycle.stem,
        branch: hCycle.branch,
        element: BRANCH_MAP.get(hCycle.branch)!.element,
        branchNumber: BRANCHES.indexOf(hCycle.branch) + 1
      };
    }
  }

  const monthBranch = pillars.month.branch;
  const monthMeta = BRANCH_MAP.get(monthBranch)!;
  const yuepo = GANZHI_RULES.branchRelations.liuchong.map[monthBranch];
  const seasonal = GANZHI_RULES.wuxing.seasonalStrength[monthMeta.element];

  return {
    inputDatetime: options.datetime ? String(options.datetime) : new Date(utcMs).toISOString(),
    utcMs,
    utcOffsetMinutes: offsetMinutes,
    civilTime,
    trueSolar: {
      enabled: useTrueSolarTime,
      longitude,
      standardLongitude,
      longitudeOffsetMinutes,
      equationOfTimeMinutes,
      totalOffsetMinutes,
      ...trueSolarParts
    },
    effectiveTime,
    dayBoundary,
    isLateZiHour,
    lunar,
    solarTerm: {
      current: currentTerm.name,
      currentTimeCst: currentTerm.cstString,
      next: nextTerm.name,
      nextTimeCst: nextTerm.cstString,
      jieOfMonth: currentJie.name,
      jieTimeCst: currentJie.cstString,
      sunLongitudeDeg
    },
    pillars,
    monthBranch,
    monthElement: monthMeta.element,
    dayGanZhi: pillars.day.ganzhi,
    dayStem: pillars.day.stem,
    dayBranch: pillars.day.branch,
    xun,
    xunkong,
    yuepo,
    seasonalStrength: {
      旺: seasonal['旺'],
      相: seasonal['相'],
      休: seasonal['休'],
      囚: seasonal['囚'],
      死: seasonal['死'],
      season: monthMeta.season
    },
    isOverride
  };
}

/**
 * 基于起卦排盘历法对象生成确定性的「未来公历日—日干支」与「未来节气月—月建干支」应期对照表，
 * 供解卦与 AI 推演直接查表定位应期公历日期，严防大模型自行心算公历干支日期产生幻觉。
 *
 * @param calendarInfo buildCalendarInfo() 输出的历法对象
 * @param options 生成窗口参数（days 默认 12，months 默认 12）
 * @returns 应期对照锚点表（古例覆盖无公历时返回 null）
 */
export function buildTimingCalendarAnchors(
  calendarInfo: CalendarInfo | null | undefined,
  { days = 12, months = 12 }: { days?: number; months?: number } = {}
): TimingCalendarAnchors | null {
  if (!calendarInfo || calendarInfo.isOverride || !Number.isFinite(calendarInfo.utcMs)) {
    return null;
  }
  const eff = calendarInfo.effectiveTime || calendarInfo.civilTime;
  const dayJdn = calendarInfo.pillars?.day?.jdn;
  if (!eff || !Number.isInteger(dayJdn)) return null;

  const pad = (n: number): string => String(n).padStart(2, '0');
  const fmtYmd = (parts: { year: number; month: number; day: number }): string => `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
  const effJdn = gregorianToJdn(eff.year, eff.month, eff.day);
  const startDayUtcMs = Date.UTC(eff.year, eff.month - 1, eff.day) + ((dayJdn as number) - effJdn) * MS_PER_DAY;

  const dayCount = Math.max(1, Math.min(60, Number(days) || 12));
  const upcomingDays: TimingAnchorDay[] = [];
  for (let offset = 0; offset < dayCount; offset++) {
    const dt = new Date(startDayUtcMs + offset * MS_PER_DAY);
    const date = `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
    const cycle = GANZHI_RULES.sexagenaryCycle[(((dayJdn as number) + offset + 49) % 60 + 60) % 60];
    upcomingDays.push({
      offsetDays: offset,
      date,
      ganzhi: cycle.ganzhi,
      branch: cycle.branch
    });
  }

  const offsetMinutes = Number.isFinite(calendarInfo.utcOffsetMinutes) ? calendarInfo.utcOffsetMinutes : 480;
  const baseYear = calendarInfo.civilTime?.year ?? eff.year;
  const monthBounds: SolarTermEntry[] = [];
  for (const y of [baseYear - 1, baseYear, baseYear + 1, baseYear + 2]) {
    for (const t of getSolarTermsOfYear(y)) {
      if (t.isMonthBoundary) monthBounds.push(t);
    }
  }

  let currIdx = 0;
  for (let i = 0; i < monthBounds.length; i++) {
    if (monthBounds[i].utcMs <= calendarInfo.utcMs) currIdx = i;
    else break;
  }

  const monthCount = Math.max(1, Math.min(24, Number(months) || 12));
  const upcomingMonths: TimingAnchorMonth[] = [];
  for (let m = 0; m < monthCount && currIdx + m < monthBounds.length; m++) {
    const jie = monthBounds[currIdx + m];
    const nextJie = monthBounds[currIdx + m + 1];
    const startParts = formatOffsetDate(jie.utcMs, offsetMinutes);
    const endParts = nextJie ? formatOffsetDate(nextJie.utcMs - MS_PER_DAY, offsetMinutes) : null;
    const yearTerms = getSolarTermsOfYear(startParts.year);
    const lichun = yearTerms.find((t) => t.name === '立春');
    const gzYear = lichun && jie.utcMs < lichun.utcMs ? startParts.year - 1 : startParts.year;
    const yearStemIdx = ((gzYear - 4) % 10 + 10) % 10;
    const monthOffset = jie.monthOrder - 1;
    const monthStemIdx = ((((yearStemIdx % 5) * 2 + 2) % 10) + monthOffset) % 10;
    const monthBranchIdx = (2 + monthOffset) % 12;

    upcomingMonths.push({
      offsetMonths: m,
      jieName: jie.name,
      monthGanZhi: `${STEMS[monthStemIdx]}${BRANCHES[monthBranchIdx]}`,
      branch: BRANCHES[monthBranchIdx],
      startDate: fmtYmd(startParts),
      endDate: endParts ? fmtYmd(endParts) : ''
    });
  }

  return {
    baseDate: upcomingDays[0]?.date || fmtYmd(eff),
    upcomingDays,
    upcomingMonths
  };
}

/**
 * 将候选应期地支匹配到确定性公历—干支应期锚点表，返回最近的对应日与节气月窗口。
 *
 * @param branch 地支（子~亥）
 * @param anchors buildTimingCalendarAnchors() 返回的锚点对象
 * @returns 匹配结果
 */
export function matchYingqiToAnchors(
  branch: string | null | undefined,
  anchors: TimingCalendarAnchors | null | undefined
): MatchedYingqiAnchor | null {
  if (!branch || !anchors) return null;
  const nextDay = anchors.upcomingDays?.find((d) => d.branch === branch) || null;
  const nextMonth = anchors.upcomingMonths?.find((m) => m.branch === branch) || null;
  return { branch, nextDay, nextMonth };
}
