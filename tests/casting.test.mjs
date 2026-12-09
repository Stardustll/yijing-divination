import test from 'node:test';
import assert from 'node:assert/strict';
import * as castingMod from '../src/core/casting.mjs';
import * as calendarMod from '../src/core/calendar.mjs';

test('门禁2.1：大衍筮法 100,000 次蒙特卡洛频率严格收敛于 6:6.25% 7:31.25% 8:43.75% 9:18.75% (±0.6%)', () => {
  const counts = { 6: 0, 7: 0, 8: 0, 9: 0 };
  const sampleHexagrams = 17000;
  let totalLines = 0;

  for (let i = 0; i < sampleHexagrams; i++) {
    const res = castingMod.castDayan();
    assert.equal(res.lines.length, 6);
    for (const v of res.lines) {
      assert.ok(v === 6 || v === 7 || v === 8 || v === 9);
      counts[v]++;
      totalLines++;
    }
  }

  assert.ok(totalLines >= 100000, `总采样爻数应 >= 100,000，实得 ${totalLines}`);
  const expected = { 6: 0.0625, 7: 0.3125, 8: 0.4375, 9: 0.1875 };
  for (const k of [6, 7, 8, 9]) {
    const freq = counts[k] / totalLines;
    const diff = Math.abs(freq - expected[k]);
    assert.ok(diff <= 0.006, `大衍筮法爻值 ${k} 频率 ${(freq * 100).toFixed(3)}% 偏离理论 ${(expected[k] * 100).toFixed(2)}% 超过 ±0.6%`);
  }

  const single = castingMod.castDayan('dayan-seed-check');
  const singleAgain = castingMod.castDayan('dayan-seed-check');
  assert.deepEqual(single.lines, singleAgain.lines, '相同 seed 的大衍起卦结果必须完全可复现');
  for (const step of single.steps) {
    assert.equal(step.changes.length, 3, '每爻必经三变');
    const [c1, c2, c3] = step.changes;
    assert.ok(c1.removed === 5 || c1.removed === 9, '第一变归奇必为 5 或 9');
    assert.ok(c2.removed === 4 || c2.removed === 8, '第二变归奇必为 4 或 8');
    assert.ok(c3.removed === 4 || c3.removed === 8, '第三变归奇必为 4 或 8');
    assert.equal(49 - c1.removed - c2.removed - c3.removed, step.remainingStalks);
    assert.equal(step.remainingStalks / 4, step.value);
  }
});

test('门禁2.2：金钱卦 100,000 次蒙特卡洛频率严格收敛于 6:12.5% 7:37.5% 8:37.5% 9:12.5% (±0.6%)', () => {
  const counts = { 6: 0, 7: 0, 8: 0, 9: 0 };
  const sampleHexagrams = 17000;
  let totalLines = 0;

  for (let i = 0; i < sampleHexagrams; i++) {
    const res = castingMod.castCoins();
    assert.equal(res.lines.length, 6);
    for (const v of res.lines) {
      assert.ok(v === 6 || v === 7 || v === 8 || v === 9);
      counts[v]++;
      totalLines++;
    }
  }

  assert.ok(totalLines >= 100000, `总采样爻数应 >= 100,000，实得 ${totalLines}`);
  const expected = { 6: 0.125, 7: 0.375, 8: 0.375, 9: 0.125 };
  for (const k of [6, 7, 8, 9]) {
    const freq = counts[k] / totalLines;
    const diff = Math.abs(freq - expected[k]);
    assert.ok(diff <= 0.006, `金钱卦爻值 ${k} 频率 ${(freq * 100).toFixed(3)}% 偏离理论 ${(expected[k] * 100).toFixed(2)}% 超过 ±0.6%`);
  }

  const stepCoin = castingMod.castSingleStep('coins', 1);
  assert.ok([6, 7, 8, 9].includes(stepCoin.value), '单爻摇卦结果必须为 6/7/8/9');
  if (Array.isArray(stepCoin.coins)) {
    const sum = stepCoin.coins.reduce((acc, c) => acc + (c === '背' || c === 3 ? 3 : 2), 0);
    assert.equal(sum, stepCoin.value, '古法三钱背=3字=2之和必须等于爻值');
  }
});

test('门禁2.3：梅花时间起卦、报数起卦（余0取8/动爻余0取6）、汉字起卦与手动录爻边界校验', () => {
  const cal = calendarMod.buildCalendarInfo({ datetime: '2024-02-10T12:00:00+08:00', useTrueSolarTime: false });
  const timeCast = castingMod.castMeihuaTime(cal);
  assert.equal(timeCast.lines.length, 6, '梅花时间起卦必须生成 6 爻');
  const timeMoving = timeCast.lines.filter((v) => v === 6 || v === 9);
  assert.equal(timeMoving.length, 1, '梅花时间起卦必须恒定只有 1 个动爻');

  const numEdge = castingMod.castMeihuaNumbers([8, 16, 6]);
  assert.equal(numEdge.lines.length, 6);
  const benBitsEdge = numEdge.lines.map((v) => (v === 7 || v === 9 ? '1' : '0')).join('');
  assert.equal(benBitsEdge, '000000', '报数 [8,16,6] 上下皆余0取8(坤)，本卦必须为纯坤 000000');
  assert.ok(numEdge.lines[5] === 6 || numEdge.lines[5] === 9, '动爻数余0必须取6（上爻，索引5）');

  const numTwo = castingMod.castMeihuaNumbers([1, 2]);
  assert.equal(numTwo.lines.length, 6);
  assert.equal(numTwo.lines.filter((v) => v === 6 || v === 9).length, 1, '双数起卦必须只有 1 个动爻');

  const textCast = castingMod.castMeihuaText('梅花易数');
  assert.equal(textCast.lines.length, 6);
  assert.equal(textCast.lines.filter((v) => v === 6 || v === 9).length, 1, '汉字起卦必须只有 1 个动爻');

  const manual = castingMod.castManual([8, 6, 7, 7, 7, 7]);
  assert.deepEqual(manual.lines, [8, 6, 7, 7, 7, 7], '手动录爻必须严格保持自下而上位序');
  assert.throws(() => castingMod.castManual([7, 7, 7]), '手动录爻长度不为 6 必须抛错');
  assert.throws(() => castingMod.castManual([5, 7, 7, 7, 7, 7]), '手动录爻含非法爻值必须抛错');
});
