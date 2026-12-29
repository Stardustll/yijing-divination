// @vitest-environment node
import type {
  SyncInterpretationPayload,
  SyncReadingPayload,
  SyncVerificationPayload
} from '@yijing/contracts';
import { MemoryLocalRepository } from '@yijing/sync';
import { describe, expect, it, vi } from 'vitest';
import { createWebHost } from '../src/host/webHost';

function chartIdOf(index: number): string {
  return `chart-${String(index).padStart(2, '0')}`;
}

function isoAt(seconds: number, dayOffset = 0): string {
  const date = new Date(Date.UTC(2026, 0, 1 + dayOffset, 0, 0, seconds));
  return date.toISOString();
}

function makeReading(index: number): SyncReadingPayload {
  const sec = index % 60;
  const mode = index % 2 === 0 ? 'liuyao' : 'meihua';
  const categoryId = index % 3 === 0 ? 'health' : 'general';
  return {
    chartId: chartIdOf(index),
    createdAt: isoAt(sec),
    updatedAt: isoAt(sec),
    deletedAt: null,
    mode,
    method: mode === 'liuyao' ? 'coins' : 'numbers',
    question: `案例 ${index}${index % 4 === 0 ? ' 专有标记' : ''}`,
    categoryId,
    categoryName: categoryId,
    benName: '乾为天',
    bianName: '',
    ruleSummary: `摘要 ${index}`,
    strategyVersion: 1,
    chart: { chartId: chartIdOf(index) }
  };
}

function makeVerification(index: number): SyncVerificationPayload {
  const sec = index % 60;
  return {
    chartId: chartIdOf(index),
    outcome: index % 10 === 0 ? 'accurate' : 'partial',
    accuracyScore: 4,
    timingMatch: 'exact',
    actualEvent: `事件 ${index}`,
    feedbackTags: [],
    userNotes: '',
    createdAt: isoAt(sec),
    updatedAt: isoAt(sec, 1),
    deletedAt: null
  };
}

function makeInterpretation(
  chartId: string,
  role: 'user' | 'assistant',
  suffix: string
): SyncInterpretationPayload {
  return {
    clientUid: `${chartId}-${suffix}`,
    chartId,
    role,
    content: `正文 ${role} ${suffix}`,
    providerName: 'test',
    model: 'test-model',
    strategyVersion: 1,
    promptSnapshot: `prompt-${suffix}`,
    usage: null,
    createdAt: isoAt(Number(suffix.slice(-1)) || 0)
  };
}

async function seedRepo(repo: MemoryLocalRepository, count: number): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    const reading = makeReading(i);
    await repo.upsertReading(reading, { markDirty: false });
    if (i % 5 === 0) {
      await repo.upsertVerification(makeVerification(i), { markDirty: false });
    }
    if (i % 3 === 1) {
      await repo.upsertInterpretation(makeInterpretation(reading.chartId, 'assistant', `a${i % 10}`), {
        markDirty: false
      });
    } else if (i % 3 === 2) {
      await repo.upsertInterpretation(makeInterpretation(reading.chartId, 'user', `u${i % 10}`), {
        markDirty: false
      });
      await repo.upsertInterpretation(makeInterpretation(reading.chartId, 'assistant', `a${i % 10}`), {
        markDirty: false
      });
    }
  }
}

describe('web host batch2 listReadings pushdown and analytics completeness', () => {
  it('pushes mode/category/search filters to the repository and only loads turns for the page', async () => {
    const repo = new MemoryLocalRepository({ ownerId: 'local' });
    await repo.init();
    await seedRepo(repo, 60);
    const host = createWebHost({ repository: repo });

    const listReadingsSpy = vi.spyOn(repo, 'listReadings');
    const listInterpsSpy = vi.spyOn(repo, 'listInterpretations');
    const res = await host.storage.listReadings({
      mode: 'liuyao',
      category: 'general',
      search: '专有标记',
      limit: 3,
      offset: 1
    });

    expect(listReadingsSpy).toHaveBeenCalledWith({
      includeDeleted: false,
      mode: 'liuyao',
      categoryId: 'general',
      search: '专有标记'
    });
    expect(listInterpsSpy).toHaveBeenCalledTimes(3);
    expect(listInterpsSpy.mock.calls.every((call) => typeof call[0] === 'string')).toBe(true);

    expect(res.total).toBe(10);
    expect(res.limit).toBe(3);
    expect(res.offset).toBe(1);
    expect(res.items.map((item) => item.chartId)).toEqual(['chart-52', 'chart-44', 'chart-40']);
    expect(res.items[0]).toMatchObject({
      interpretationCount: 1,
      hasAiInterpretation: true,
      followUpCount: 0,
      verification: null
    });
    expect(res.items[1]).toMatchObject({
      interpretationCount: 2,
      hasAiInterpretation: true,
      followUpCount: 1
    });
    expect(res.items[2]?.verification?.outcome).toBe('accurate');

    const boundary = await host.storage.listReadings({ search: 'chart-04 案例' });
    expect(boundary.total).toBe(1);
    expect(boundary.items[0]?.chartId).toBe('chart-04');
  });

  it('keeps outcome/followUp/sort semantics and totals exact while filtering turns in linear time', async () => {
    const repo = new MemoryLocalRepository({ ownerId: 'local' });
    await repo.init();
    await seedRepo(repo, 60);
    const host = createWebHost({ repository: repo });

    const listInterpsSpy = vi.spyOn(repo, 'listInterpretations');
    const withAi = await host.storage.listReadings({ followUp: 'with_ai', limit: 5, offset: 0 });
    expect(withAi.total).toBe(40);
    expect(withAi.items.map((item) => item.chartId)).toEqual([
      'chart-59',
      'chart-58',
      'chart-56',
      'chart-55',
      'chart-53'
    ]);
    expect(listInterpsSpy).toHaveBeenCalledTimes(1);
    expect(listInterpsSpy.mock.calls[0]?.[0]).toBeUndefined();

    const withoutAi = await host.storage.listReadings({ followUp: 'without_ai', limit: 200 });
    expect(withoutAi.total).toBe(20);
    expect(withoutAi.items.every((item) => !item.hasAiInterpretation)).toBe(true);

    const withFollowup = await host.storage.listReadings({ followUp: 'with_followup', limit: 200 });
    expect(withFollowup.total).toBe(20);
    expect(withFollowup.items.every((item) => (item.followUpCount ?? 0) > 0)).toBe(true);

    const needsVerification = await host.storage.listReadings({ followUp: 'needs_verification' });
    expect(needsVerification.total).toBe(48);
    expect(needsVerification.items.every((item) => !item.verification || item.verification.outcome === 'pending')).toBe(true);

    const accurate = await host.storage.listReadings({ outcome: 'accurate' });
    expect(accurate.total).toBe(6);
    expect(accurate.items.every((item) => item.verification?.outcome === 'accurate')).toBe(true);

    const asc = await host.storage.listReadings({ sort: 'created_asc', limit: 2 });
    expect(asc.items.map((item) => item.chartId)).toEqual(['chart-00', 'chart-01']);

    const verifiedDesc = await host.storage.listReadings({ sort: 'verified_desc', limit: 2 });
    expect(verifiedDesc.items.map((item) => item.chartId)).toEqual(['chart-55', 'chart-50']);
  });

  it('computes analytics over every reading instead of a capped list window', async () => {
    const repo = new MemoryLocalRepository({ ownerId: 'local' });
    await repo.init();
    for (let i = 0; i < 220; i += 1) {
      await repo.upsertReading(makeReading(i), { markDirty: false });
      if (i % 2 === 0) {
        await repo.upsertVerification(makeVerification(i), { markDirty: false });
      }
    }
    const host = createWebHost({ repository: repo });
    const analytics = await host.storage.getAnalytics();
    expect(analytics.totalReadings).toBe(220);
    expect(analytics.verifiedCount).toBe(110);
  });
});
