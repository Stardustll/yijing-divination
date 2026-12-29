import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildCalendarInfo } from '../src/calendar';
import {
  castCoins,
  castDayan,
  castManual,
  castMeihuaNumbers,
  castMeihuaText,
  castMeihuaTime,
  castSingleStep
} from '../src/casting';
import { sha256Bytes } from '../src/crypto';

describe('@yijing/core casting & isomorphic crypto', () => {
  it('纯 TypeScript FIPS 180-4 SHA-256 与 node:crypto 逐字节一致', () => {
    const vectors = [
      '',
      'abc',
      'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq',
      'dayan-seed-check:0',
      '易经排盘·梅花易数·京房纳甲:2024',
      'x'.repeat(1000)
    ];
    const digests = vectors.map((input) => ({
      input,
      actual: Buffer.from(sha256Bytes(input)).toString('hex'),
      expected: createHash('sha256').update(input, 'utf8').digest('hex')
    }));
    for (const { input, actual, expected } of digests) {
      expect(actual, `sha256(${input.slice(0, 24)})`).toBe(expected);
    }
  });

  it('门禁2.1：大衍筮法 100,000 次蒙特卡洛频率严格收敛于 6:6.25% 7:31.25% 8:43.75% 9:18.75% (±0.6%)', () => {
    const counts: Record<number, number> = { 6: 0, 7: 0, 8: 0, 9: 0 };
    const sampleHexagrams = 17000;
    let totalLines = 0;
    let badLengthCount = 0;

    // 十万次量级蒙特卡洛：循环内只做纯计数，任何 expect 都会把耗时放大 50 倍以上（CD-12），
    // 异常样本计数改为循环外统一断言，非法爻值直接抛错即时失败。
    for (let i = 0; i < sampleHexagrams; i++) {
      const res = castDayan();
      if (res.lines.length !== 6) badLengthCount++;
      for (const v of res.lines) {
        if (v !== 6 && v !== 7 && v !== 8 && v !== 9) {
          throw new Error(`大衍起卦产出非法爻值: ${String(v)}`);
        }
        counts[v]++;
        totalLines++;
      }
    }

    expect(badLengthCount, '大衍起卦爻数非 6 的样本数').toBe(0);
    expect(totalLines).toBeGreaterThanOrEqual(100000);
    const expected: Record<number, number> = { 6: 0.0625, 7: 0.3125, 8: 0.4375, 9: 0.1875 };
    for (const k of [6, 7, 8, 9]) {
      const freq = counts[k] / totalLines;
      expect(Math.abs(freq - expected[k])).toBeLessThanOrEqual(0.006);
    }

    const single = castDayan('dayan-seed-check');
    const singleAgain = castDayan('dayan-seed-check');
    expect(single.lines).toEqual(singleAgain.lines);
    for (const step of single.steps) {
      expect(step.changes).toHaveLength(3);
      const [c1, c2, c3] = step.changes;
      expect([5, 9]).toContain(c1.removed);
      expect([4, 8]).toContain(c2.removed);
      expect([4, 8]).toContain(c3.removed);
      expect(49 - c1.removed - c2.removed - c3.removed).toBe(step.remainingStalks);
      expect(step.remainingStalks / 4).toBe(step.value);
    }
  });

  it('门禁2.2：金钱卦 100,000 次蒙特卡洛频率严格收敛于 6:12.5% 7:37.5% 8:37.5% 9:12.5% (±0.6%)', () => {
    const counts: Record<number, number> = { 6: 0, 7: 0, 8: 0, 9: 0 };
    const sampleHexagrams = 17000;
    let totalLines = 0;
    let badLengthCount = 0;

    for (let i = 0; i < sampleHexagrams; i++) {
      const res = castCoins();
      if (res.lines.length !== 6) badLengthCount++;
      for (const v of res.lines) {
        if (v !== 6 && v !== 7 && v !== 8 && v !== 9) {
          throw new Error(`金钱卦产出非法爻值: ${String(v)}`);
        }
        counts[v]++;
        totalLines++;
      }
    }

    expect(badLengthCount, '金钱卦爻数非 6 的样本数').toBe(0);
    expect(totalLines).toBeGreaterThanOrEqual(100000);
    const expected: Record<number, number> = { 6: 0.125, 7: 0.375, 8: 0.375, 9: 0.125 };
    for (const k of [6, 7, 8, 9]) {
      const freq = counts[k] / totalLines;
      expect(Math.abs(freq - expected[k])).toBeLessThanOrEqual(0.006);
    }

    const stepCoin = castSingleStep('coins', 1);
    expect([6, 7, 8, 9]).toContain(stepCoin.value);
    const sum = stepCoin.coins.reduce((acc, c) => acc + (c === '背' ? 3 : 2), 0);
    expect(sum).toBe(stepCoin.value);
  });

  it('门禁2.3：梅花时间起卦、报数起卦（余0取8/动爻余0取6）、汉字起卦与手动录爻边界校验', () => {
    const cal = buildCalendarInfo({ datetime: '2024-02-10T12:00:00+08:00', useTrueSolarTime: false });
    const timeCast = castMeihuaTime(cal);
    expect(timeCast.lines).toHaveLength(6);
    expect(timeCast.lines.filter((v) => v === 6 || v === 9)).toHaveLength(1);

    const numEdge = castMeihuaNumbers([8, 16, 6]);
    expect(numEdge.lines).toHaveLength(6);
    const benBitsEdge = numEdge.lines.map((v) => (v === 7 || v === 9 ? '1' : '0')).join('');
    expect(benBitsEdge).toBe('000000');
    expect([6, 9]).toContain(numEdge.lines[5]);

    const numTwo = castMeihuaNumbers([1, 2]);
    expect(numTwo.lines).toHaveLength(6);
    expect(numTwo.lines.filter((v) => v === 6 || v === 9)).toHaveLength(1);

    const textCast = castMeihuaText('梅花易数');
    expect(textCast.lines).toHaveLength(6);
    expect(textCast.lines.filter((v) => v === 6 || v === 9)).toHaveLength(1);

    const manual = castManual([8, 6, 7, 7, 7, 7]);
    expect(manual.lines).toEqual([8, 6, 7, 7, 7, 7]);
    expect(() => castManual([7, 7, 7])).toThrow();
    expect(() => castManual([5, 7, 7, 7, 7, 7])).toThrow();
  });
});
