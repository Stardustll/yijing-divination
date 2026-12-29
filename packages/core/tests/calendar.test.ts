import { describe, expect, it } from 'vitest';
import {
  buildCalendarInfo,
  buildTimingCalendarAnchors,
  matchYingqiToAnchors
} from '../src/calendar';
import { divine } from '../src/divine';

describe('@yijing/core calendar', () => {
  it('门禁1.1：2024立春交节前后1分钟精确换年柱与月建', () => {
    const before = buildCalendarInfo({ datetime: '2024-02-04T16:26:00+08:00', useTrueSolarTime: false });
    const after = buildCalendarInfo({ datetime: '2024-02-04T16:28:30+08:00', useTrueSolarTime: false });

    expect(before.pillars.year.ganzhi).toBe('癸卯');
    expect(before.pillars.month.ganzhi).toBe('乙丑');
    expect(after.pillars.year.ganzhi).toBe('甲辰');
    expect(after.pillars.month.ganzhi).toBe('丙寅');
  });

  it('门禁1.2：2025/2026 多个节气边界（立春/惊蛰/清明/大雪/冬至/小寒）精确换月建校验', () => {
    const boundaries = [
      { label: '2025立春前', dt: '2025-02-03T22:08:00+08:00', year: '甲辰', month: '丁丑' },
      { label: '2025立春后', dt: '2025-02-03T22:12:00+08:00', year: '乙巳', month: '戊寅' },
      { label: '2025惊蛰前', dt: '2025-03-05T16:05:00+08:00', year: '乙巳', month: '戊寅' },
      { label: '2025惊蛰后', dt: '2025-03-05T16:09:00+08:00', year: '乙巳', month: '己卯' },
      { label: '2025清明前', dt: '2025-04-04T20:47:00+08:00', year: '乙巳', month: '己卯' },
      { label: '2025清明后', dt: '2025-04-04T20:51:00+08:00', year: '乙巳', month: '庚辰' },
      { label: '2025大雪前', dt: '2025-12-07T05:02:00+08:00', year: '乙巳', month: '丁亥' },
      { label: '2025大雪后', dt: '2025-12-07T05:06:00+08:00', year: '乙巳', month: '戊子' },
      { label: '2025冬至前(中气不换月)', dt: '2025-12-21T22:55:00+08:00', year: '乙巳', month: '戊子' },
      { label: '2025冬至后(中气不换月)', dt: '2025-12-21T23:08:00+08:00', year: '乙巳', month: '戊子' },
      { label: '2026小寒前', dt: '2026-01-05T16:20:00+08:00', year: '乙巳', month: '戊子' },
      { label: '2026小寒后', dt: '2026-01-05T16:26:00+08:00', year: '乙巳', month: '己丑' },
      { label: '2026立春前', dt: '2026-02-04T03:59:00+08:00', year: '乙巳', month: '己丑' },
      { label: '2026立春后', dt: '2026-02-04T04:05:00+08:00', year: '丙午', month: '庚寅' },
      { label: '2026惊蛰前', dt: '2026-03-05T21:56:00+08:00', year: '丙午', month: '庚寅' },
      { label: '2026惊蛰后', dt: '2026-03-05T22:02:00+08:00', year: '丙午', month: '辛卯' },
      { label: '2026清明前', dt: '2026-04-05T02:37:00+08:00', year: '丙午', month: '辛卯' },
      { label: '2026清明后', dt: '2026-04-05T02:43:00+08:00', year: '丙午', month: '壬辰' }
    ];

    for (const item of boundaries) {
      const res = buildCalendarInfo({ datetime: item.dt, useTrueSolarTime: false });
      expect(res.pillars.year.ganzhi, `${item.label} 年柱`).toBe(item.year);
      expect(res.pillars.month.ganzhi, `${item.label} 月柱`).toBe(item.month);
    }
  });

  it('门禁1.3：日干支儒略日金标校验（1900/2000/2024/2025）', () => {
    const goldDays = [
      { dt: '1900-01-01T12:00:00+08:00', day: '甲戌', xunkong: '申酉' },
      { dt: '2000-01-01T12:00:00+08:00', day: '戊午', xunkong: '子丑' },
      { dt: '2024-01-01T12:00:00+08:00', day: '甲子', xunkong: '戌亥' },
      { dt: '2025-01-01T12:00:00+08:00', day: '庚午', xunkong: '戌亥' }
    ];

    for (const g of goldDays) {
      const res = buildCalendarInfo({ datetime: g.dt, useTrueSolarTime: false });
      expect(res.pillars.day.ganzhi).toBe(g.day);
      expect(res.xunkong.join('')).toBe(g.xunkong);
    }
  });

  it('门禁1.4：晚子时 23:30 在 zi_23 与 midnight_00 下日柱与时柱差异', () => {
    const zi23 = buildCalendarInfo({ datetime: '2024-01-01T23:30:00+08:00', useTrueSolarTime: false, dayBoundary: 'zi_23' });
    const mid00 = buildCalendarInfo({ datetime: '2024-01-01T23:30:00+08:00', useTrueSolarTime: false, dayBoundary: 'midnight_00' });

    expect(zi23.pillars.day.ganzhi).toBe('乙丑');
    expect(zi23.pillars.hour.ganzhi).toBe('丙子');
    expect(zi23.isLateZiHour).toBe(true);
    expect(mid00.pillars.day.ganzhi).toBe('甲子');
    expect(mid00.pillars.hour.ganzhi).toBe('丙子');
    expect(mid00.isLateZiHour).toBe(true);
    expect(zi23.pillars.day.ganzhi).not.toBe(mid00.pillars.day.ganzhi);
  });

  it('门禁1.5：真太阳时经度时差（成都/乌鲁木齐）与均时差 EoT 极值方向校验', () => {
    const feb12 = buildCalendarInfo({ datetime: '2024-02-12T12:00:00+08:00', longitude: 120, useTrueSolarTime: true });
    const nov03 = buildCalendarInfo({ datetime: '2024-11-03T12:00:00+08:00', longitude: 120, useTrueSolarTime: true });
    const chengdu = buildCalendarInfo({ datetime: '2024-04-15T11:30:00+08:00', longitude: 104.07, useTrueSolarTime: true });
    const urumqi = buildCalendarInfo({ datetime: '2024-04-15T12:00:00+08:00', longitude: 87.6, useTrueSolarTime: true });

    expect(feb12.trueSolar.equationOfTimeMinutes).toBeGreaterThan(-15.5);
    expect(feb12.trueSolar.equationOfTimeMinutes).toBeLessThan(-13.0);
    expect(nov03.trueSolar.equationOfTimeMinutes).toBeGreaterThan(15.0);
    expect(nov03.trueSolar.equationOfTimeMinutes).toBeLessThan(17.5);

    expect(chengdu.trueSolar.longitudeOffsetMinutes).toBeLessThan(-60);
    expect(chengdu.trueSolar.longitudeOffsetMinutes).toBeGreaterThan(-66);
    expect(chengdu.pillars.hour.branch).toBe('巳');

    expect(urumqi.trueSolar.longitudeOffsetMinutes).toBeLessThan(-125);
    expect(urumqi.trueSolar.longitudeOffsetMinutes).toBeGreaterThan(-134);
    expect(urumqi.pillars.hour.branch).toBe('巳');
  });

  it('门禁1.6：农历公历转换抽检（含 2023 闰二月、2025 闰六月与春节）', () => {
    const cases = [
      { dt: '2023-02-20T12:00:00+08:00', year: 2023, month: 2, day: 1, isLeap: false },
      { dt: '2023-03-22T12:00:00+08:00', year: 2023, month: 2, day: 1, isLeap: true },
      { dt: '2023-04-19T12:00:00+08:00', year: 2023, month: 2, day: 29, isLeap: true },
      { dt: '2024-02-10T12:00:00+08:00', year: 2024, month: 1, day: 1, isLeap: false },
      { dt: '2025-01-29T12:00:00+08:00', year: 2025, month: 1, day: 1, isLeap: false },
      { dt: '2025-06-25T12:00:00+08:00', year: 2025, month: 6, day: 1, isLeap: false },
      { dt: '2025-07-25T12:00:00+08:00', year: 2025, month: 6, day: 1, isLeap: true },
      { dt: '2025-08-22T12:00:00+08:00', year: 2025, month: 6, day: 29, isLeap: true }
    ];

    for (const c of cases) {
      const res = buildCalendarInfo({ datetime: c.dt, useTrueSolarTime: false });
      expect(res.lunar.year).toBe(c.year);
      expect(res.lunar.month).toBe(c.month);
      expect(res.lunar.day).toBe(c.day);
      expect(res.lunar.isLeap).toBe(c.isLeap);
    }
  });

  it('门禁1.7：Z 结尾时间显式 utcOffsetMinutes 保持本地时柱/日柱/农历/梅花时间卦一致（含分钟与午夜边界）', () => {
    const explicit = buildCalendarInfo({ datetime: '2024-05-10T10:00:00+08:00', useTrueSolarTime: false });
    const fromZ = buildCalendarInfo({ datetime: '2024-05-10T02:00:00.000Z', utcOffsetMinutes: 480, useTrueSolarTime: false });
    const fromDate = buildCalendarInfo({ datetime: new Date('2024-05-10T02:00:00.000Z'), utcOffsetMinutes: 480, useTrueSolarTime: false });
    expect(fromZ.utcOffsetMinutes).toBe(480);
    expect(fromZ.civilTime.formatted).toBe('2024-05-10 10:00:00');
    expect(fromZ.pillars.hour.ganzhi).toBe('己巳');
    expect(fromZ.pillars.day.ganzhi).toBe('甲戌');
    expect(fromZ.lunar.display).toBe('2024年四月初三');
    expect(fromZ.pillars).toEqual(explicit.pillars);
    expect(fromZ.lunar.display).toBe(explicit.lunar.display);
    expect(fromDate.pillars).toEqual(explicit.pillars);

    // 未显式传入 utcOffsetMinutes 时保持 Z 原契约（UTC 民用时钟）
    const zDefault = buildCalendarInfo({ datetime: '2024-05-10T02:00:00.000Z', useTrueSolarTime: false });
    expect(zDefault.utcOffsetMinutes).toBe(0);
    expect(zDefault.pillars.hour.ganzhi).toBe('乙丑');

    // 北京时间凌晨 02:30（UTC 前一天 18:30）日柱与农历日均不得回退到前一天
    const midnightExplicit = buildCalendarInfo({ datetime: '2024-01-02T02:30:00+08:00', useTrueSolarTime: false });
    const midnightZ = buildCalendarInfo({ datetime: '2024-01-01T18:30:00.000Z', utcOffsetMinutes: 480, useTrueSolarTime: false });
    expect(midnightZ.pillars.day.ganzhi).toBe('乙丑');
    expect(midnightZ.pillars.hour.ganzhi).toBe('丁丑');
    expect(midnightZ.lunar.display).toBe('2023年冬月廿一');
    expect(midnightZ.pillars).toEqual(midnightExplicit.pillars);
    expect(midnightZ.lunar.display).toBe(midnightExplicit.lunar.display);

    // 分钟级时辰边界：10:59:59 仍属巳时，11:00:00 交午时
    const minuteBefore = buildCalendarInfo({ datetime: '2024-05-10T10:59:59+08:00', useTrueSolarTime: false });
    const minuteAfter = buildCalendarInfo({ datetime: '2024-05-10T11:00:00+08:00', useTrueSolarTime: false });
    const zBefore = buildCalendarInfo({ datetime: '2024-05-10T02:59:59.000Z', utcOffsetMinutes: 480, useTrueSolarTime: false });
    const zAfter = buildCalendarInfo({ datetime: '2024-05-10T03:00:00.000Z', utcOffsetMinutes: 480, useTrueSolarTime: false });
    expect(minuteBefore.pillars.hour.branch).toBe('巳');
    expect(minuteAfter.pillars.hour.branch).toBe('午');
    expect(zBefore.pillars.hour.ganzhi).toBe(minuteBefore.pillars.hour.ganzhi);
    expect(zAfter.pillars.hour.ganzhi).toBe(minuteAfter.pillars.hour.ganzhi);

    // 梅花时间卦同样不受 Z 瞬时序列化影响
    const mhExplicit = divine({ mode: 'meihua', method: 'time', datetime: '2024-05-10T10:00:00+08:00' });
    const mhFromZ = divine({ mode: 'meihua', method: 'time', datetime: '2024-05-10T02:00:00.000Z', utcOffsetMinutes: 480 });
    expect(mhFromZ.hexagrams.ben.fullName).toBe('雷泽归妹');
    expect(mhFromZ.hexagrams.ben.fullName).toBe(mhExplicit.hexagrams.ben.fullName);
    expect(mhFromZ.casting.lines).toEqual(mhExplicit.casting.lines);

    const mhMidnightExplicit = divine({ mode: 'meihua', method: 'time', datetime: '2024-01-02T02:30:00+08:00' });
    const mhMidnightZ = divine({ mode: 'meihua', method: 'time', datetime: '2024-01-01T18:30:00.000Z', utcOffsetMinutes: 480 });
    expect(mhMidnightZ.hexagrams.ben.fullName).toBe('雷水解');
    expect(mhMidnightZ.hexagrams.ben.fullName).toBe(mhMidnightExplicit.hexagrams.ben.fullName);
    expect(mhMidnightZ.casting.lines).toEqual(mhMidnightExplicit.casting.lines);
  });

  it('应期锚点表与地支匹配（含古例覆盖返回 null）', () => {
    const cal = buildCalendarInfo({ datetime: '2024-01-01T12:00:00+08:00', useTrueSolarTime: false });
    const anchors = buildTimingCalendarAnchors(cal);
    expect(anchors).not.toBeNull();
    expect(anchors!.upcomingDays).toHaveLength(12);
    expect(anchors!.upcomingMonths).toHaveLength(12);
    expect(anchors!.upcomingDays[0]).toMatchObject({ date: '2024-01-01', ganzhi: '甲子', branch: '子' });

    const matched = matchYingqiToAnchors('午', anchors);
    expect(matched?.nextDay?.branch).toBe('午');
    expect(matched?.nextMonth?.branch).toBe('午');

    const overrideCal = buildCalendarInfo({ ganzhiOverride: { monthBranch: '申', dayGanZhi: '戊午' } });
    expect(buildTimingCalendarAnchors(overrideCal)).toBeNull();
  });
});
