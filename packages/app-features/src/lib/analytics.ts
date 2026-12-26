import type {
  AnalyticsBucket,
  CategoryId,
  DivinationMode,
  ReadingRecord,
  StrategyProfileRecord,
  VerificationAnalytics,
  VerificationRecord
} from '@yijing/contracts';

interface MutableBucket {
  total: number;
  verified: number;
  accurate: number;
  partial: number;
  inaccurate: number;
  scoreSum: number;
  scoreCount: number;
}

function createBucket(): MutableBucket {
  return { total: 0, verified: 0, accurate: 0, partial: 0, inaccurate: 0, scoreSum: 0, scoreCount: 0 };
}

function addSample(bucket: MutableBucket, ver?: VerificationRecord | null): void {
  bucket.total += 1;
  if (!ver || ver.outcome === 'pending') return;
  bucket.verified += 1;
  if (ver.outcome === 'accurate') bucket.accurate += 1;
  else if (ver.outcome === 'partial') bucket.partial += 1;
  else if (ver.outcome === 'inaccurate') bucket.inaccurate += 1;
  if (typeof ver.accuracyScore === 'number') {
    bucket.scoreSum += ver.accuracyScore;
    bucket.scoreCount += 1;
  }
}

function finalizeBucket(b: MutableBucket): AnalyticsBucket {
  const accuracyRate = b.verified > 0 ? Math.round(((b.accurate + b.partial * 0.5) / b.verified) * 1000) / 1000 : 0;
  const averageScore = b.scoreCount > 0 ? Math.round((b.scoreSum / b.scoreCount) * 100) / 100 : null;
  return {
    total: b.total,
    verified: b.verified,
    accurate: b.accurate,
    partial: b.partial,
    inaccurate: b.inaccurate,
    accuracyRate,
    averageScore
  };
}

/**
 * 在纯本地离线模式下根据卦录、验卦记录与策略版本计算与服务端口径一致的 `VerificationAnalytics`。
 *
 * @param readings 有效卦录列表
 * @param verificationsByChartId 按 chartId 映射的验卦表
 * @param strategies 策略版本历史列表
 * @returns 标准化的验卦准确率统计报表
 */
export function computeVerificationAnalytics(
  readings: ReadingRecord[],
  verificationsByChartId: Map<string, VerificationRecord>,
  strategies: StrategyProfileRecord[]
): VerificationAnalytics {
  const activeReadings = readings.filter((r) => !r.deletedAt);
  const overall = createBucket();
  const outcomeDistribution = { accurate: 0, partial: 0, inaccurate: 0, pending: 0 };
  const timingDistribution = { early: 0, exact: 0, late: 0, missed: 0, na: 0 };

  const modeBuckets = new Map<DivinationMode, MutableBucket>([
    ['liuyao', createBucket()],
    ['meihua', createBucket()],
    ['zhouyi', createBucket()]
  ]);
  const categoryBuckets = new Map<
    CategoryId,
    { name: string; bucket: MutableBucket; byMode: Map<DivinationMode, MutableBucket> }
  >();
  const strategyBuckets = new Map<string, { id: number | null; version: number | null; name: string; bucket: MutableBucket }>();
  const strategyLookup = new Map<number, StrategyProfileRecord>(strategies.map((s) => [s.id, s]));
  const tagCounts = new Map<string, number>();

  for (const reading of activeReadings) {
    const ver = verificationsByChartId.get(reading.chartId) ?? reading.verification ?? null;
    addSample(overall, ver);
    addSample(modeBuckets.get(reading.mode)!, ver);

    if (!ver || ver.outcome === 'pending') {
      outcomeDistribution.pending += 1;
      timingDistribution.na += 1;
    } else {
      outcomeDistribution[ver.outcome] += 1;
      timingDistribution[ver.timingMatch] += 1;
      for (const tag of ver.feedbackTags) {
        tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
      }
    }

    let catEntry = categoryBuckets.get(reading.categoryId);
    if (!catEntry) {
      catEntry = {
        name: reading.categoryName,
        bucket: createBucket(),
        byMode: new Map<DivinationMode, MutableBucket>([
          ['liuyao', createBucket()],
          ['meihua', createBucket()],
          ['zhouyi', createBucket()]
        ])
      };
      categoryBuckets.set(reading.categoryId, catEntry);
    }
    addSample(catEntry.bucket, ver);
    addSample(catEntry.byMode.get(reading.mode)!, ver);

    const strat = reading.strategyVersionId ? strategyLookup.get(reading.strategyVersionId) : undefined;
    const stratKey = String(reading.strategyVersionId ?? 'default');
    let stratEntry = strategyBuckets.get(stratKey);
    if (!stratEntry) {
      stratEntry = {
        id: strat?.id ?? reading.strategyVersionId ?? null,
        version: strat?.version ?? reading.strategyVersion ?? 1,
        name: strat?.name ?? reading.strategyName ?? '正统基线策略 v1',
        bucket: createBucket()
      };
      strategyBuckets.set(stratKey, stratEntry);
    }
    addSample(stratEntry.bucket, ver);
  }

  const finalizedOverall = finalizeBucket(overall);
  const strictAccuracyRate =
    overall.verified > 0 ? Math.round((overall.accurate / overall.verified) * 1000) / 1000 : 0;

  return {
    totalReadings: activeReadings.length,
    verifiedCount: overall.verified,
    pendingCount: outcomeDistribution.pending,
    accuracyRate: finalizedOverall.accuracyRate,
    strictAccuracyRate,
    averageScore: finalizedOverall.averageScore,
    outcomeDistribution,
    timingDistribution,
    byMode: (['liuyao', 'meihua', 'zhouyi'] as DivinationMode[]).map((mode) => ({
      mode,
      ...finalizeBucket(modeBuckets.get(mode)!)
    })),
    byCategory: [...categoryBuckets.entries()].map(([categoryId, entry]) => ({
      categoryId,
      categoryName: entry.name,
      ...finalizeBucket(entry.bucket),
      byMode: {
        liuyao: finalizeBucket(entry.byMode.get('liuyao')!),
        meihua: finalizeBucket(entry.byMode.get('meihua')!),
        zhouyi: finalizeBucket(entry.byMode.get('zhouyi')!)
      }
    })),
    byStrategyVersion: [...strategyBuckets.values()].map((entry) => ({
      strategyVersionId: entry.id,
      version: entry.version,
      name: entry.name,
      ...finalizeBucket(entry.bucket)
    })),
    feedbackTagCounts: [...tagCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([tag, count]) => ({ tag, count })),
    suggestOptimize: overall.verified >= 5 && finalizedOverall.accuracyRate < 0.72
  };
}
