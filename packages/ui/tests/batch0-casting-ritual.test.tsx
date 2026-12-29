import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CastingRitual, castDayanLine } from '../src/components/divination/CastingRitual';

const RITUAL_SOURCE = readFileSync(
  resolve(process.cwd(), 'src/components/divination/CastingRitual.tsx'),
  'utf8'
);
const UI_PACKAGE_JSON = JSON.parse(
  readFileSync(resolve(process.cwd(), 'package.json'), 'utf8')
) as { dependencies?: Record<string, string>; peerDependencies?: Record<string, string> };

/**
 * 确定性 32 位伪随机源（测试统计分布用，固定种子可复现）。
 *
 * @param seed 32 位整数种子
 * @returns 返回 [0, 1) 均匀随机数的函数
 */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('CastingRitual batch0 CSPRNG & dayan probability', () => {
  it('源码不含 Math.random 且 @yijing/ui 不依赖 @yijing/core', () => {
    expect(RITUAL_SOURCE.includes('Math.random')).toBe(false);
    expect(UI_PACKAGE_JSON.dependencies?.['@yijing/core']).toBeUndefined();
    expect(UI_PACKAGE_JSON.peerDependencies?.['@yijing/core']).toBeUndefined();
  });

  it('未注入随机源时默认使用 CSPRNG（Web Crypto getRandomValues）', async () => {
    const user = userEvent.setup({ delay: null });
    const onComplete = vi.fn();
    const spy = vi.spyOn(globalThis.crypto, 'getRandomValues');
    render(
      <CastingRitual
        defaultMode="coins"
        defaultAnimated={false}
        onComplete={onComplete}
      />
    );

    await user.click(screen.getByRole('button', { name: '即刻成六爻' }));
    expect(spy).toHaveBeenCalled();
    expect(onComplete).toHaveBeenCalledTimes(1);
    const [lines] = onComplete.mock.calls[0];
    expect(lines).toHaveLength(6);
    for (const val of lines) expect([6, 7, 8, 9]).toContain(val);
  });

  it('castDayanLine 四万爻分布收敛到 1/16:5/16:7/16:3/16', () => {
    const rng = mulberry32(1);
    const sampleLines = 40000;
    const counts: Record<number, number> = { 6: 0, 7: 0, 8: 0, 9: 0 };
    const invalidTraces: string[] = [];
    for (let i = 0; i < sampleLines; i += 1) {
      const trace = castDayanLine(rng);
      counts[trace.yaoValue] += 1;
      const [c1, c2, c3] = trace.changes;
      if (![5, 9].includes(c1) || ![4, 8].includes(c2) || ![4, 8].includes(c3) || trace.remaining !== trace.yaoValue * 4) {
        invalidTraces.push(JSON.stringify(trace));
      }
    }
    const expected: Record<number, number> = { 6: 1 / 16, 7: 5 / 16, 8: 7 / 16, 9: 3 / 16 };
    expect(invalidTraces).toEqual([]);
    for (const value of [6, 7, 8, 9]) {
      expect(Math.abs(counts[value] / sampleLines - expected[value])).toBeLessThan(0.006);
    }
  });

  it('castDayanLine 分二区间严格为 4 的倍数（与 core 一致）', () => {
    const seen: number[] = [];
    for (const r of [0, 0.999999, 0.5, 0.25]) {
      const trace = castDayanLine(() => r);
      expect([6, 7, 8, 9]).toContain(trace.yaoValue);
      seen.push(trace.remaining);
    }
    expect(seen.every((v) => v % 4 === 0)).toBe(true);
    expect(castDayanLine(() => 0.5).yaoValue).toBe(6);
  });
});
