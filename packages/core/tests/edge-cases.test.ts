import { describe, expect, it } from 'vitest';
import { buildCalendarInfo } from '../src/calendar';
import { castMeihuaNumbers } from '../src/casting';
import { randomHex, randomInt } from '../src/crypto';
import { DEFAULT_STRATEGY_CONFIG, validateAndClampStrategyPatch } from '../src/strategy';

describe('@yijing/core edge-case hardening regressions', () => {
  it('历法：显式时区下的非法公历日期/时间会被拒绝，而非静默滚月', () => {
    expect(() => buildCalendarInfo({ datetime: '2024-02-30T12:00:00+08:00', useTrueSolarTime: false })).toThrow(/无效公历日期/);
    expect(() => buildCalendarInfo({ datetime: '2024-04-31T12:00:00Z', useTrueSolarTime: false })).toThrow(/无效公历日期/);
    expect(() => buildCalendarInfo({ datetime: '2024-01-01T25:00:00+08:00', useTrueSolarTime: false })).toThrow(/无效日期或时间越界/);
    expect(() => buildCalendarInfo({ datetime: '2024-01-01T12:00:00+99:00', useTrueSolarTime: false })).toThrow();
    expect(() => buildCalendarInfo({ datetime: new Date(Number.NaN), useTrueSolarTime: false })).toThrow(/无效时间格式/);
    // 合法闰日仍正常换算
    const leap = buildCalendarInfo({ datetime: '2024-02-29T12:00:00+08:00', useTrueSolarTime: false });
    expect(leap.civilTime.formatted).toBe('2024-02-29 12:00:00');
  });

  it('历法：经度/时区偏移越界或 NaN 会被拒绝', () => {
    for (const longitude of [500, -181, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => buildCalendarInfo({
        datetime: '2024-01-01T12:00:00+08:00',
        longitude,
        useTrueSolarTime: true
      })).toThrow(/无效经度/);
    }
    for (const utcOffsetMinutes of [900, -800, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => buildCalendarInfo({
        datetime: '2024-01-01T12:00:00Z',
        utcOffsetMinutes,
        useTrueSolarTime: false
      })).toThrow(/无效时区偏移/);
    }
    const edge = buildCalendarInfo({ datetime: '2024-01-01T12:00:00+08:00', longitude: 180, useTrueSolarTime: true });
    expect(edge.trueSolar.longitude).toBe(180);
  });

  it('历法：古例干支覆盖会校验天干合法性', () => {
    expect(() => buildCalendarInfo({ ganzhiOverride: { yearGanZhi: 'X辰' } })).toThrow(/无效的年干/);
    expect(() => buildCalendarInfo({ ganzhiOverride: { hourGanZhi: 'X子' } })).toThrow(/无效的时干/);
    expect(() => buildCalendarInfo({ ganzhiOverride: { monthGanZhi: 'X寅' } })).toThrow(/无效的月干/);
    const valid = buildCalendarInfo({ ganzhiOverride: { yearGanZhi: '甲辰', monthGanZhi: '丙寅', hourGanZhi: '甲子' } });
    expect(valid.pillars.year.ganzhi).toBe('甲辰');
  });

  it('梅花数字起卦：超过 3 个数字必须拒绝而非静默丢弃多余项', () => {
    expect(() => castMeihuaNumbers([1, 2, 3, 4])).toThrow(/1~3 个正整数/);
    expect(() => castMeihuaNumbers('1 2 3 4')).toThrow(/1~3 个正整数/);
    expect(() => castMeihuaNumbers([1, 2, 0])).toThrow(/1~3 个正整数/);
    expect(castMeihuaNumbers([1, 2, 3]).lines).toHaveLength(6);
  });

  it('同构随机：非法区间/长度快速抛错，不会陷入死循环', () => {
    expect(() => randomInt(0, 0)).toThrow(RangeError);
    expect(() => randomInt(5, 5)).toThrow(RangeError);
    expect(() => randomInt(10, 5)).toThrow(RangeError);
    expect(() => randomInt(0.5, 2)).toThrow(RangeError);
    expect(() => randomInt(0, 0x100000001)).toThrow(RangeError);
    expect(randomInt(0, 1)).toBe(0);
    expect(randomHex(0)).toBe('');
    expect(randomHex(4)).toMatch(/^[a-f0-9]{8}$/);
    expect(() => randomHex(-1)).toThrow(RangeError);
    expect(() => randomHex(1.5)).toThrow(RangeError);
  });

  it('策略补丁：原型链字段键不会崩溃/污染，非数值类型不会被强转成边界值', () => {
    const protoPatch = JSON.parse('{"castingStrategy":{"defaultMethodByMode":{"__proto__":"coins"}}}');
    const protoRes = validateAndClampStrategyPatch(DEFAULT_STRATEGY_CONFIG, protoPatch);
    expect(protoRes.config.castingStrategy.defaultMethodByMode).toEqual({
      liuyao: 'coins',
      meihua: 'time',
      zhouyi: 'dayan'
    });
    expect(protoRes.warnings.length).toBeGreaterThan(0);

    const protoScalar = JSON.parse('{"liuyaoWeights":{"__proto__":{"monthWeight":0.5}}}');
    const scalarRes = validateAndClampStrategyPatch(DEFAULT_STRATEGY_CONFIG, protoScalar);
    expect(scalarRes.config.liuyaoWeights.monthWeight).toBe(1.0);
    expect(scalarRes.warnings.length).toBeGreaterThan(0);

    for (const invalid of [null, '', '   ', true, false, [], {}, Number.NaN, Number.POSITIVE_INFINITY]) {
      const res = validateAndClampStrategyPatch(DEFAULT_STRATEGY_CONFIG, {
        liuyaoWeights: { monthWeight: invalid }
      });
      expect(res.config.liuyaoWeights.monthWeight, `invalid=${String(invalid)}`).toBe(1.0);
      expect(res.clampedFields.some((f) => f.path === 'liuyaoWeights.monthWeight')).toBe(true);
    }

    const numericString = validateAndClampStrategyPatch(DEFAULT_STRATEGY_CONFIG, {
      liuyaoWeights: { monthWeight: '1.35' }
    });
    expect(numericString.config.liuyaoWeights.monthWeight).toBe(1.35);

    const guidelineRes = validateAndClampStrategyPatch(DEFAULT_STRATEGY_CONFIG, {
      aiReadingStyle: { customGuidelines: [{ id: '   ', scope: 'all', rule: '保持冷静' }] }
    });
    expect(guidelineRes.config.aiReadingStyle.customGuidelines[0]?.id).toBe('guide-1');
  });
});
