import test from 'node:test';
import assert from 'node:assert/strict';
import * as calendarMod from '../src/core/calendar.mjs';

/**
 * 统一调用历法引擎，兼容导出函数命名并标准化返回结构校验。
 * @param {object} options 历法计算参数
 * @returns {object} 历法四柱与农历结果
 */
function calcCalendar(options) {
  return calendarMod.buildCalendarInfo(options);
}

test('门禁1.1：2024立春交节前后1分钟精确换年柱与月建', () => {
  const before = calcCalendar({ datetime: '2024-02-04T16:26:00+08:00', useTrueSolarTime: false });
  const after = calcCalendar({ datetime: '2024-02-04T16:28:30+08:00', useTrueSolarTime: false });

  assert.equal(before.pillars.year.ganzhi, '癸卯', '2024立春前1分钟年柱必须为癸卯');
  assert.equal(before.pillars.month.ganzhi, '乙丑', '2024立春前1分钟月柱必须为乙丑');
  assert.equal(after.pillars.year.ganzhi, '甲辰', '2024立春后1分钟年柱必须为甲辰');
  assert.equal(after.pillars.month.ganzhi, '丙寅', '2024立春后1分钟月柱必须为丙寅');
});

test('门禁1.2：2025/2026 多个节气边界（立春/惊蛰/清明/大雪/冬至/小寒）精确换月建校验', () => {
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
    const res = calcCalendar({ datetime: item.dt, useTrueSolarTime: false });
    assert.equal(res.pillars.year.ganzhi, item.year, `${item.label} 年柱应为 ${item.year}`);
    assert.equal(res.pillars.month.ganzhi, item.month, `${item.label} 月柱应为 ${item.month}`);
  }
});

test('门禁1.3：日干支儒略日金标校验（1900/2000/2024/2025）', () => {
  const goldDays = [
    { dt: '1900-01-01T12:00:00+08:00', day: '甲戌', xunkong: '申酉' },
    { dt: '2000-01-01T12:00:00+08:00', day: '戊午', xunkong: '子丑' },
    { dt: '2024-01-01T12:00:00+08:00', day: '甲子', xunkong: '戌亥' },
    { dt: '2025-01-01T12:00:00+08:00', day: '庚午', xunkong: '戌亥' }
  ];

  for (const g of goldDays) {
    const res = calcCalendar({ datetime: g.dt, useTrueSolarTime: false });
    assert.equal(res.pillars.day.ganzhi, g.day, `${g.dt} 日柱应为 ${g.day}`);
    const xk = Array.isArray(res.xunkong) ? res.xunkong.join('') : String(res.xunkong);
    assert.equal(xk, g.xunkong, `${g.day}日旬空应为 ${g.xunkong}`);
  }
});

test('门禁1.4：晚子时 23:30 在 zi_23 与 midnight_00 下日柱与时柱差异', () => {
  const zi23 = calcCalendar({ datetime: '2024-01-01T23:30:00+08:00', useTrueSolarTime: false, dayBoundary: 'zi_23' });
  const mid00 = calcCalendar({ datetime: '2024-01-01T23:30:00+08:00', useTrueSolarTime: false, dayBoundary: 'midnight_00' });

  assert.equal(zi23.pillars.day.ganzhi, '乙丑', 'zi_23 下 2024-01-01 23:30 切换次日乙丑日');
  assert.equal(zi23.pillars.hour.ganzhi, '丙子', 'zi_23 下乙丑日子时依五鼠遁应为丙子');
  assert.equal(zi23.isLateZiHour, true);
  assert.equal(mid00.pillars.day.ganzhi, '甲子', 'midnight_00 下 2024-01-01 23:30 日柱仍为当日甲子');
  assert.equal(mid00.pillars.hour.ganzhi, '丙子', 'midnight_00 晚子时时干按次日乙干五鼠遁应为丙子');
  assert.equal(mid00.isLateZiHour, true);
  assert.notEqual(zi23.pillars.day.ganzhi, mid00.pillars.day.ganzhi, '两种子时换日口径在 23:30 必须产生明确日柱差异');
});

test('门禁1.5：真太阳时经度时差（成都/乌鲁木齐）与均时差 EoT 极值方向校验', () => {
  const feb12 = calcCalendar({ datetime: '2024-02-12T12:00:00+08:00', longitude: 120, useTrueSolarTime: true });
  const nov03 = calcCalendar({ datetime: '2024-11-03T12:00:00+08:00', longitude: 120, useTrueSolarTime: true });
  const chengdu = calcCalendar({ datetime: '2024-04-15T11:30:00+08:00', longitude: 104.07, useTrueSolarTime: true });
  const urumqi = calcCalendar({ datetime: '2024-04-15T12:00:00+08:00', longitude: 87.6, useTrueSolarTime: true });

  const eotFeb = feb12.trueSolar.equationOfTimeMinutes;
  const eotNov = nov03.trueSolar.equationOfTimeMinutes;
  assert.ok(eotFeb > -15.5 && eotFeb < -13.0, `2月12日均时差应约为 -14.2 min，实得 ${eotFeb}`);
  assert.ok(eotNov > 15.0 && eotNov < 17.5, `11月3日均时差应约为 +16.4 min，实得 ${eotNov}`);

  assert.ok(chengdu.trueSolar.longitudeOffsetMinutes < -60 && chengdu.trueSolar.longitudeOffsetMinutes > -66, '成都经度差约 -63.7 min');
  assert.equal(chengdu.pillars.hour.branch, '巳', '成都 11:30 真太阳时约 10:26，应落在巳时而非午时');

  assert.ok(urumqi.trueSolar.longitudeOffsetMinutes < -125 && urumqi.trueSolar.longitudeOffsetMinutes > -134, '乌鲁木齐经度差约 -129.6 min');
  assert.equal(urumqi.pillars.hour.branch, '巳', '乌鲁木齐 12:00 真太阳时约 09:50，应落在巳时');
});

test('门禁1.6：农历公历转换抽检（含 2023 闰二月、2025 闰六月与春节）', () => {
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
    const res = calcCalendar({ datetime: c.dt, useTrueSolarTime: false });
    assert.equal(res.lunar.year, c.year, `${c.dt} 农历年应为 ${c.year}`);
    assert.equal(res.lunar.month, c.month, `${c.dt} 农历月应为 ${c.month}`);
    assert.equal(res.lunar.day, c.day, `${c.dt} 农历日应为 ${c.day}`);
    assert.equal(Boolean(res.lunar.isLeap), c.isLeap, `${c.dt} 闰月标记应为 ${c.isLeap}`);
  }
});
