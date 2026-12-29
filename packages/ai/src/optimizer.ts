/**
 * Statistical + AI dual-engine strategy optimizer with strict immutable-law guardrails and safe clamping.
 */
import {
  computeStrategyDiff,
  DEFAULT_STRATEGY_CONFIG,
  IMMUTABLE_LAWS,
  STRATEGY_BOUNDS,
  validateAndClampStrategyPatch
} from '@yijing/core/strategy';
import type {
  ClampedFieldReport,
  CustomGuideline,
  DivinationMode,
  StrategyConfig,
  StrategyDiffItem
} from '@yijing/core/types';
import type { AiUsageTokens, VerificationAnalytics } from '@yijing/contracts';
import { callAiCompletion } from './adapter.js';
import { computeContextBudget, PROVIDER_PRESETS, sanitizeSecretText, type AiRuntimeConfigInput } from './presets.js';
import type { HttpTransport } from './transport.js';

export {
  computeStrategyDiff,
  DEFAULT_STRATEGY_CONFIG,
  IMMUTABLE_LAWS,
  STRATEGY_BOUNDS,
  validateAndClampStrategyPatch
};

export interface VerifiedCaseSummary {
  chartId: string;
  ownerId?: string;
  ownerUsername?: string;
  mode: DivinationMode;
  categoryId: string;
  categoryName: string;
  question: string;
  benName: string;
  bianName?: string;
  outcome: string;
  accuracyScore: number | null;
  timingMatch: string;
  feedbackTags?: string[];
  actualEvent?: string;
  userNotes?: string;
  diagnosisSummary?: string;
  lastAiReadingExcerpt?: string;
}

export interface StrategyProposal {
  proposedPatch: Record<string, unknown>;
  proposedConfig: StrategyConfig;
  diff: StrategyDiffItem[];
  warnings: string[];
  clampedFields: ClampedFieldReport[];
  diagnosisMarkdown: string;
  changeSummary: string;
  rationale: string;
  targetedIssues: string[];
  evidenceChartIds: string[];
}

export interface CohortSummary {
  matchedUserCount: number;
  totalReadings: number;
  sampleCount: number;
  baseStrategyVersion: number;
}

export interface DualEngineProposalResult {
  finalProposal: StrategyProposal;
  analyzerMode: 'ai' | 'statistical';
  aiFallbackReason: string | null;
  usage?: AiUsageTokens | null;
}

const MODE_NAMES: Record<string, string> = {
  liuyao: '京房纳甲六爻',
  meihua: '梅花易数',
  zhouyi: '周易古筮'
};

function parseAiJsonObject(rawText: string): Record<string, unknown> | null {
  const text = String(rawText || '').trim();
  if (!text) return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Deterministic statistical strategy optimizer operating offline without LLM calls.
 * Analyzes verification accuracy, timing bias, feedback tags, category win rates, and high-accuracy drift reversion,
 * clamping every proposed parameter via `validateAndClampStrategyPatch`.
 *
 * @param currentStrategy Current active strategy profile (version + config).
 * @param analytics Verification analytics aggregate.
 * @param verifiedCases Verified or feedback-annotated reading cases.
 * @returns Complete clamped `StrategyProposal` with diff and Markdown report.
 */
export function computeStatisticalProposal(
  currentStrategy: { version?: number; config?: StrategyConfig } | null | undefined,
  analytics: VerificationAnalytics,
  verifiedCases: VerifiedCaseSummary[] = []
): StrategyProposal {
  const currentConfig = currentStrategy?.config || DEFAULT_STRATEGY_CONFIG;
  const curLy = currentConfig.liuyaoWeights || DEFAULT_STRATEGY_CONFIG.liuyaoWeights;
  const curMh = currentConfig.meihuaWeights || DEFAULT_STRATEGY_CONFIG.meihuaWeights;
  const curStyle = currentConfig.aiReadingStyle || DEFAULT_STRATEGY_CONFIG.aiReadingStyle;

  const castingPatch: Record<string, unknown> & { categoryPreferredMode: Record<string, DivinationMode> } = {
    categoryPreferredMode: {}
  };
  const liuyaoPatch: Record<string, unknown> = {};
  const meihuaPatch: Record<string, unknown> = {};
  const zhouyiPatch: Record<string, unknown> = {};
  const aiStylePatch: Record<string, unknown> = {};

  const emphasisSet = new Set<string>(curStyle.structureEmphasis || []);
  const guidelineMap = new Map<string, CustomGuideline>(
    (curStyle.customGuidelines || []).map((g) => [g.id || g.rule, { ...g, evidenceChartIds: [...g.evidenceChartIds] }])
  );
  const targetedIssues: string[] = [];
  const rationaleParts: string[] = [];
  const allEvidenceIds = new Set<string>();

  const addEvidence = (ids: string[]) => {
    for (const id of ids) allEvidenceIds.add(id);
  };
  const upsertGuideline = (id: string, scope: CustomGuideline['scope'], rule: string, evidenceChartIds: string[]) => {
    addEvidence(evidenceChartIds);
    guidelineMap.set(id, { id, scope, rule, evidenceChartIds: [...new Set(evidenceChartIds)] });
  };
  const round2 = (n: number) => Math.round(n * 100) / 100;

  const collectBy = (pred: (c: VerifiedCaseSummary) => boolean): string[] => [
    ...new Set(verifiedCases.filter(pred).map((c) => c.chartId))
  ];
  const lateCharts = collectBy((c) => c.mode === 'liuyao' && (c.timingMatch === 'late' || Boolean(c.feedbackTags?.includes('应期偏晚'))));
  const earlyCharts = collectBy((c) => c.mode === 'liuyao' && (c.timingMatch === 'early' || Boolean(c.feedbackTags?.includes('应期偏早'))));
  const kongpoCharts = collectBy((c) => c.mode === 'liuyao' && Boolean(c.feedbackTags?.includes('忽视空破')));
  const jintuiCharts = collectBy((c) => c.mode === 'liuyao' && Boolean(c.feedbackTags?.includes('忽视进退神')));
  const feifuCharts = collectBy((c) => c.mode === 'liuyao' && Boolean(c.feedbackTags?.includes('忽视飞伏')));
  const yongshenCharts = collectBy((c) => c.mode === 'liuyao' && Boolean(c.feedbackTags?.includes('用神偏差')));
  const vagueCharts = collectBy((c) => Boolean(c.feedbackTags?.includes('断语含糊')));
  const optimisticCharts = collectBy((c) => Boolean(c.feedbackTags?.includes('过于乐观')));
  const pessimisticCharts = collectBy((c) => Boolean(c.feedbackTags?.includes('过于悲观')));
  const mismatchCharts = collectBy((c) => Boolean(c.feedbackTags?.includes('流派不合')));
  const meihuaQiCharts = collectBy((c) => c.mode === 'meihua' && Boolean(c.feedbackTags?.includes('忽视旺衰')));
  const meihuaPartyCharts = collectBy((c) => c.mode === 'meihua' && Boolean(c.feedbackTags?.includes('忽视体党用党')));
  const zhouyiPosCharts = collectBy((c) => c.mode === 'zhouyi' && Boolean(c.feedbackTags?.includes('忽视当位承乘')));

  const totalCases = verifiedCases.length;
  const isSignificant = (arr: string[]) =>
    (arr.length >= 2 && (totalCases === 0 || arr.length / totalCases >= 0.2))
    || (totalCases <= 2
      && arr.length >= 1
      && (arr.length === totalCases || verifiedCases.some((c) => arr.includes(c.chartId) && c.outcome === 'inaccurate')));
  const adaptStep = (arr: string[], lowStep: number, highStep: number) => {
    const ratio = totalCases > 0 ? arr.length / totalCases : 0;
    if (arr.length < 2) return round2(lowStep * 0.5);
    return ratio >= 0.5 ? highStep : lowStep;
  };

  // 1. Timing bias calibration
  if (lateCharts.length > earlyCharts.length && isSignificant(lateCharts)) {
    liuyaoPatch.yingqiBias = 'conservative';
    upsertGuideline(
      'stat-yingqi-late',
      'liuyao',
      '历史多例验卦应期偏晚：须优先评估用神出空填实、出月实破、逢冲解合等中后期节点，慎断即日速应。',
      lateCharts
    );
    targetedIssues.push(`应期偏晚集中出现（${lateCharts.length} 例），调整应期窗口为保守延展口径`);
    rationaleParts.push(`应期偏晚 ${lateCharts.length} 例明显多于偏早 ${earlyCharts.length} 例，下调激进速断倾向并设为 conservative 应期偏好`);
  } else if (earlyCharts.length > lateCharts.length && isSignificant(earlyCharts)) {
    liuyaoPatch.yingqiBias = 'near_term';
    upsertGuideline(
      'stat-yingqi-early',
      'liuyao',
      '历史多例验卦应期偏早：凡用神旺相发动、暗动或日辰直扶，须优先提示近期应期窗口。',
      earlyCharts
    );
    targetedIssues.push(`应期偏早集中出现（${earlyCharts.length} 例），调整应期窗口为近期优先口径`);
    rationaleParts.push(`应期偏早 ${earlyCharts.length} 例多于偏晚 ${lateCharts.length} 例，调整 yingqiBias 为 near_term`);
  }

  // 2. Xunkong / Yuepo
  if (isSignificant(kongpoCharts)) {
    const kStep = adaptStep(kongpoCharts, 0.16, 0.25);
    const pStep = adaptStep(kongpoCharts, 0.14, 0.2);
    liuyaoPatch.xunkongPenalty = Math.min(2.0, round2(curLy.xunkongPenalty + kStep));
    liuyaoPatch.yuepoPenalty = Math.min(2.0, round2(curLy.yuepoPenalty + pStep));
    upsertGuideline(
      'stat-kongpo',
      'liuyao',
      '解卦首须逐一核验主用神、世爻及变爻是否逢旬空（严辨真空假空）与月破，空破未解前绝不可轻许速成。',
      kongpoCharts
    );
    targetedIssues.push(`高频反馈「忽视空破」（${kongpoCharts.length} 例），上调旬空与月破警示权重`);
    rationaleParts.push(`针对 ${kongpoCharts.length} 例「忽视空破」反馈，提升 xunkongPenalty 至 ${liuyaoPatch.xunkongPenalty}、yuepoPenalty 至 ${liuyaoPatch.yuepoPenalty}`);
  }

  // 3. Moving lines / Jin-Tui Shen
  if (isSignificant(jintuiCharts)) {
    const mStep = adaptStep(jintuiCharts, 0.15, 0.2);
    liuyaoPatch.movingLineWeight = Math.min(2.2, round2(curLy.movingLineWeight + mStep));
    upsertGuideline(
      'stat-jintui',
      'liuyao',
      '凡动爻见化进神、化退神或回头生克，须作为定性成败与后劲增减的核心依据单独展开。',
      jintuiCharts
    );
    targetedIssues.push(`高频反馈「忽视进退神」（${jintuiCharts.length} 例），上调动变权重`);
    rationaleParts.push(`针对 ${jintuiCharts.length} 例「忽视进退神」反馈，提升 movingLineWeight 至 ${liuyaoPatch.movingLineWeight}`);
  }

  // 4. Fei-Fu Shen
  if (isSignificant(feifuCharts)) {
    liuyaoPatch.strictClassicPriority = curLy.strictClassicPriority === 'zengshan' ? 'bushi' : 'balanced';
    upsertGuideline(
      'stat-feifu',
      'liuyao',
      '主用神不上卦时，必须严格查核本宫伏神旺衰、飞神生克与日月冲飞提伏条件，不可略过伏神。',
      feifuCharts
    );
    targetedIssues.push(`高频反馈「忽视飞伏」（${feifuCharts.length} 例），加强《卜筮正宗》飞伏口径`);
    rationaleParts.push(`针对 ${feifuCharts.length} 例「忽视飞伏」反馈，强化飞伏神审查准则`);
  }

  // 5. Yongshen bias
  if (isSignificant(yongshenCharts)) {
    const sStep = adaptStep(yongshenCharts, 0.15, 0.2);
    liuyaoPatch.shiYingWeight = Math.min(2.0, round2(curLy.shiYingWeight + sStep));
    castingPatch.requireQuestionClarification = true;
    upsertGuideline(
      'stat-yongshen',
      'liuyao',
      '下断前须二次确认自占/代占主用神与世应对应，并串联原神/忌神生克，防止误取用神导致主线失准。',
      yongshenCharts
    );
    targetedIssues.push(`高频反馈「用神偏差」（${yongshenCharts.length} 例），强化世应权重与问事澄清`);
    rationaleParts.push(`针对 ${yongshenCharts.length} 例「用神偏差」反馈，提升 shiYingWeight 至 ${liuyaoPatch.shiYingWeight}`);
  }

  // 6. Directness / Optimism / Pessimism arbitration
  if (isSignificant(vagueCharts)) {
    aiStylePatch.directness = 'decisive';
    emphasisSet.add('首段明确定性结论与边界条件');
    upsertGuideline(
      'stat-decisive',
      'all',
      '开篇先给清晰定性主线与成败临界条件，禁止两头讨好、模棱两可的鸡汤式表述。',
      vagueCharts
    );
    targetedIssues.push(`高频反馈「断语含糊」（${vagueCharts.length} 例），切换断语风格为 decisive`);
    rationaleParts.push(`针对 ${vagueCharts.length} 例「断语含糊」反馈，设定 aiReadingStyle.directness = decisive`);
  }
  if (optimisticCharts.length > pessimisticCharts.length && isSignificant(optimisticCharts)) {
    if (!aiStylePatch.directness) aiStylePatch.directness = 'cautious';
    emphasisSet.add('显性不利阻力与风险临界点');
    upsertGuideline(
      'stat-risk-guard',
      'all',
      '存在明显克泄阻力、不利动变或凶象时，必须单独详述风险与阻碍条件，避免过度乐观许吉。',
      optimisticCharts
    );
    targetedIssues.push(`高频反馈「过于乐观」（${optimisticCharts.length} 例），强化风险揭示约束`);
    rationaleParts.push(`针对 ${optimisticCharts.length} 例「过于乐观」反馈，强化不利爻象风险提示`);
  } else if (pessimisticCharts.length > optimisticCharts.length && isSignificant(pessimisticCharts)) {
    if (!aiStylePatch.directness) aiStylePatch.directness = 'balanced';
    upsertGuideline(
      'stat-rescue-check',
      'all',
      '断凶前须完整核查克泄之间是否存在救应、通关化解与转机条件，避免片面悲观。',
      pessimisticCharts
    );
    targetedIssues.push(`高频反馈「过于悲观」（${pessimisticCharts.length} 例），补充救应通关核查`);
    rationaleParts.push(`针对 ${pessimisticCharts.length} 例「过于悲观」反馈，增加救应条件审查`);
  }

  // 7. Category cross-school win rate comparison
  for (const cat of analytics.byCategory || []) {
    if (!cat.categoryId || cat.categoryId === 'custom') continue;
    const modeEntries = Object.entries(cat.byMode || {})
      .map(([mode, stat]) => ({ mode: mode as DivinationMode, ...stat }))
      .filter((m) => m.verified > 0);
    const qualified = modeEntries
      .filter((m) => m.verified >= 2)
      .sort((a, b) => b.accuracyRate - a.accuracyRate || b.verified - a.verified);

    if (qualified.length > 0) {
      const best = qualified[0];
      const worse = modeEntries.find(
        (m) => m.mode !== best.mode && m.verified >= 1 && (best.accuracyRate - m.accuracyRate) >= 0.2
      );
      if (worse && best.accuracyRate >= 0.65) {
        castingPatch.categoryPreferredMode[cat.categoryId] = best.mode;
        addEvidence(collectBy((c) => c.categoryId === cat.categoryId));
        targetedIssues.push(
          `占类「${cat.categoryName}」下 ${MODE_NAMES[best.mode] || best.mode}（准确率 ${Math.round(best.accuracyRate * 100)}%，n=${best.verified}）显著优于 ${MODE_NAMES[worse.mode] || worse.mode}（${Math.round(worse.accuracyRate * 100)}%，n=${worse.verified}）`
        );
        rationaleParts.push(`占类「${cat.categoryName}」经验验卦中 ${best.mode} 胜率领先，推荐该分类优先采用 ${best.mode}`);
      }
    }
  }

  // 8. Meihua / Zhouyi specific adjustments & school mismatch
  const meihuaStat = (analytics.byMode || []).find((m) => m.mode === 'meihua');
  if (meihuaStat && meihuaStat.verified >= 2 && meihuaStat.accuracyRate < 0.6) {
    meihuaPatch.outcomeWeight = Math.min(2.5, round2(curMh.outcomeWeight + 0.15));
    meihuaPatch.seasonalQiWeight = Math.min(2.0, round2(curMh.seasonalQiWeight + 0.15));
    upsertGuideline(
      'stat-meihua-qi',
      'meihua',
      '梅花断卦须严守变卦结局为最高权重，并结合月令四季卦气旺衰校验体卦承克能力。',
      collectBy((c) => c.mode === 'meihua' && c.outcome !== 'accurate')
    );
    targetedIssues.push(`梅花易数近期准确率偏低（${Math.round(meihuaStat.accuracyRate * 100)}%），提升结局与四季卦气权重`);
  }
  if (isSignificant(meihuaQiCharts)) {
    const step = adaptStep(meihuaQiCharts, 0.15, 0.25);
    const baseVal = Number(meihuaPatch.seasonalQiWeight ?? curMh.seasonalQiWeight);
    meihuaPatch.seasonalQiWeight = Math.min(2.0, round2(baseVal + step));
    upsertGuideline(
      'stat-meihua-seasonal',
      'meihua',
      '梅花断卦须逐一核查当前节气月令下体卦与变用之旺相休囚（体旺用衰可抗克，体衰用旺忌克泄）。',
      meihuaQiCharts
    );
    targetedIssues.push(`高频反馈「忽视旺衰」（${meihuaQiCharts.length} 例），上调梅花四季卦气权重至 ${meihuaPatch.seasonalQiWeight}`);
  }
  if (isSignificant(meihuaPartyCharts)) {
    const step = adaptStep(meihuaPartyCharts, 0.15, 0.25);
    meihuaPatch.processWeight = Math.min(2.0, round2(curMh.processWeight + step));
    upsertGuideline(
      'stat-meihua-party',
      'meihua',
      '梅花定断须综合本用、上下互卦与变用四象之体党/用党众寡，避免孤看变卦忽略多数党势。',
      meihuaPartyCharts
    );
    targetedIssues.push(`高频反馈「忽视体党用党」（${meihuaPartyCharts.length} 例），上调互卦过程权重至 ${meihuaPatch.processWeight}`);
  }
  if (isSignificant(zhouyiPosCharts)) {
    zhouyiPatch.emphasizeXiangzhuan = true;
    zhouyiPatch.includeMutualAndOpposite = true;
    upsertGuideline(
      'stat-zhouyi-position',
      'zhouyi',
      '周易古筮解主占爻辞时，必须紧扣该爻是否当位、得中、与对应位正应敌应及柔乘刚风险。',
      zhouyiPosCharts
    );
    targetedIssues.push(`高频反馈「忽视当位承乘」（${zhouyiPosCharts.length} 例），强化周易象传与互错综位象核查`);
  }
  if (isSignificant(mismatchCharts)) {
    castingPatch.requireQuestionClarification = true;
    upsertGuideline(
      'stat-school-fit',
      'all',
      '若问题与当前流派适配度不足，应在解卦末段客观说明流派边界，提示具体人事可优先六爻、速占象数宜用梅花、宏大决策宜用周易古筮。',
      mismatchCharts
    );
    targetedIssues.push(`出现「流派不合」反馈（${mismatchCharts.length} 例），强化起卦前流派适配提示`);
  }

  // 9. Gentle reversion toward baseline under high accuracy to prevent monotonic drift
  if ((analytics.verifiedCount || 0) >= 4 && (analytics.accuracyRate || 0) >= 0.75) {
    const revertChecks: Array<[Record<string, unknown>, string, Record<string, unknown>, string, number, number, boolean, string]> = [
      [liuyaoPatch, 'liuyaoWeights', curLy as unknown as Record<string, unknown>, 'xunkongPenalty', 1.25, 1.0, kongpoCharts.length === 0, '旬空警示权重'],
      [liuyaoPatch, 'liuyaoWeights', curLy as unknown as Record<string, unknown>, 'yuepoPenalty', 1.25, 1.0, kongpoCharts.length === 0, '月破折损权重'],
      [liuyaoPatch, 'liuyaoWeights', curLy as unknown as Record<string, unknown>, 'movingLineWeight', 1.5, 1.2, jintuiCharts.length === 0, '动变权重'],
      [liuyaoPatch, 'liuyaoWeights', curLy as unknown as Record<string, unknown>, 'shiYingWeight', 1.25, 1.0, yongshenCharts.length === 0, '世应权重'],
      [meihuaPatch, 'meihuaWeights', curMh as unknown as Record<string, unknown>, 'outcomeWeight', 1.85, 1.6, !(meihuaStat && meihuaStat.accuracyRate < 0.6), '梅花变卦结局权重'],
      [meihuaPatch, 'meihuaWeights', curMh as unknown as Record<string, unknown>, 'seasonalQiWeight', 1.45, 1.2, meihuaQiCharts.length === 0, '梅花四季卦气权重'],
      [meihuaPatch, 'meihuaWeights', curMh as unknown as Record<string, unknown>, 'processWeight', 1.25, 1.0, meihuaPartyCharts.length === 0, '梅花互卦过程权重']
    ];
    for (const [secPatch, secName, curObj, key, thresh, floorVal, noNegFeed, label] of revertChecks) {
      if (noNegFeed && Number(curObj[key]) > thresh && secPatch[key] === undefined) {
        const nextVal = Math.max(floorVal, round2(Number(curObj[key]) - 0.1));
        secPatch[key] = nextVal;
        targetedIssues.push(`近期准确率 ${Math.round((analytics.accuracyRate || 0) * 100)}% 且无对应偏差反馈，温和回调「${label}」至 ${nextVal}`);
        rationaleParts.push(`高准确率下对偏高权重 ${secName}.${key} 做防漂移回正（${curObj[key]} → ${nextVal}）`);
      }
    }
  }

  const problemCharts = collectBy((c) => c.outcome === 'inaccurate' || c.outcome === 'partial');
  if (targetedIssues.length === 0 && problemCharts.length > 0) {
    aiStylePatch.classicalCitationDepth = 'deep';
    upsertGuideline(
      'stat-general-calibration',
      'all',
      '结合历史偏差案例复盘，推演须逐项对照原典理法与盘面不利细节，显式给出可能失准的前提假设。',
      problemCharts
    );
    targetedIssues.push(`存在 ${problemCharts.length} 例偏差/部分应验记录，提升古籍引证深度至 deep 并强化前提假设核验`);
    rationaleParts.push('样本中存在部分应验或偏差案例，提升推演严谨度与典籍佐证深度');
  }

  const cleanPatch: Record<string, unknown> = {};
  const castingOut: Record<string, unknown> = { ...castingPatch };
  if (Object.keys(castingPatch.categoryPreferredMode).length === 0) {
    delete castingOut.categoryPreferredMode;
  }
  if (Object.keys(castingOut).length > 0) cleanPatch.castingStrategy = castingOut;
  if (Object.keys(liuyaoPatch).length > 0) cleanPatch.liuyaoWeights = liuyaoPatch;
  if (Object.keys(meihuaPatch).length > 0) cleanPatch.meihuaWeights = meihuaPatch;
  if (Object.keys(zhouyiPatch).length > 0) cleanPatch.zhouyiStrategy = zhouyiPatch;

  const nextEmphasis = [...emphasisSet];
  if (JSON.stringify(nextEmphasis) !== JSON.stringify(curStyle.structureEmphasis || [])) {
    aiStylePatch.structureEmphasis = nextEmphasis;
  }
  const nextGuidelines = [...guidelineMap.values()];
  if (JSON.stringify(nextGuidelines) !== JSON.stringify(curStyle.customGuidelines || [])) {
    aiStylePatch.customGuidelines = nextGuidelines;
  }
  if (Object.keys(aiStylePatch).length > 0) cleanPatch.aiReadingStyle = aiStylePatch;

  const validated = validateAndClampStrategyPatch(currentConfig, cleanPatch);
  const diff = computeStrategyDiff(currentConfig, validated.config);
  const evidenceChartIds = allEvidenceIds.size > 0
    ? [...allEvidenceIds]
    : verifiedCases.slice(0, 10).map((c) => c.chartId);

  const changeSummary = diff.length > 0
    ? `统计校准 ${diff.length} 项策略参数（${targetedIssues.slice(0, 2).join('；') || '基于本地验卦优化'}）`
    : '当前策略与本地验卦表现基本吻合，暂无需大幅变更';
  const rationale = rationaleParts.join('；') || '基于本地验卦统计指标与反馈标签进行针对性校准。';

  const diagnosisMarkdown = [
    `## 本地验卦统计诊断报告（基线：v${currentStrategy?.version ?? 1}）`,
    '',
    `- **纳入样本**：累计入库 ${analytics.totalReadings} 卦，已验 ${analytics.verifiedCount} 卦（含反馈记录 ${verifiedCases.length} 条），综合准确率 **${Math.round((analytics.accuracyRate || 0) * 100)}%**`,
    `- **应期分布**：偏早 ${analytics.timingDistribution.early} / 吻合 ${analytics.timingDistribution.exact} / 偏晚 ${analytics.timingDistribution.late} / 未应验 ${analytics.timingDistribution.missed}`,
    analytics.feedbackTagCounts.length
      ? `- **高频反馈标签**：${analytics.feedbackTagCounts.slice(0, 6).map((t) => `${t.tag}(${t.count})`).join('、')}`
      : '- **高频反馈标签**：暂无细分标签',
    '',
    '### 识别到的核心优化点',
    ...(targetedIssues.length ? targetedIssues.map((it, i) => `${i + 1}. ${it}`) : ['1. 现有验卦表现整体平稳，未发现显著系统性偏差。']),
    '',
    '### 古法不可篡改边界声明',
    '- 本次优化仅针对起卦推荐、解卦权重、应期窗口偏好与 AI 经验准则进行安全范围内微调，严守 64 卦经文、京房纳甲、概率分布、天文节气与流派隔离红线。'
  ].join('\n');

  return {
    proposedPatch: cleanPatch,
    proposedConfig: validated.config,
    diff,
    warnings: validated.warnings,
    clampedFields: validated.clampedFields,
    diagnosisMarkdown,
    changeSummary,
    rationale,
    targetedIssues,
    evidenceChartIds
  };
}

/**
 * Dual-engine strategy optimizer: runs the deterministic statistical engine first, optionally enriches
 * with an external LLM diagnosis via `HttpTransport`, and always clamps the output against immutable laws.
 *
 * @param aiConfig Optional active external AI runtime config (null forces offline statistical mode).
 * @param currentStrategy Baseline strategy profile.
 * @param analytics Verification analytics aggregate.
 * @param verifiedCases Verified or feedback-annotated cases.
 * @param options Optional focus note, cohort summary, transport, signal, and URL validator.
 * @returns Clamped final proposal, analyzer mode (`ai` | `statistical`), and fallback reason if any.
 */
export async function buildDualEngineProposal(
  aiConfig: AiRuntimeConfigInput | null | undefined,
  currentStrategy: { version: number; config: StrategyConfig },
  analytics: VerificationAnalytics,
  verifiedCases: VerifiedCaseSummary[],
  options: {
    focusNote?: string;
    cohortSummary?: CohortSummary | null;
    transport?: HttpTransport;
    signal?: AbortSignal;
    validateUrl?: (url: string) => Promise<void> | void;
  } = {}
): Promise<DualEngineProposalResult> {
  const { focusNote = '', cohortSummary = null } = options;
  const statProposal = computeStatisticalProposal(currentStrategy, analytics, verifiedCases);
  if (cohortSummary) {
    const scopeLine = `> **定向样本范围**：覆盖 ${cohortSummary.matchedUserCount} 位用户、共 ${cohortSummary.totalReadings} 卦（纳入有效反馈样本 ${cohortSummary.sampleCount} 条），基线策略 v${cohortSummary.baseStrategyVersion}。\n\n`;
    statProposal.diagnosisMarkdown = `${scopeLine}${statProposal.diagnosisMarkdown}`;
  }

  let finalProposal = statProposal;
  let analyzerMode: 'ai' | 'statistical' = 'statistical';
  let aiFallbackReason: string | null = null;
  let usage: AiUsageTokens | null | undefined;

  const providerKey = aiConfig?.provider as keyof typeof PROVIDER_PRESETS | undefined;
  const preset = providerKey && PROVIDER_PRESETS[providerKey] ? PROVIDER_PRESETS[providerKey] : PROVIDER_PRESETS.custom;
  const canUseAi = Boolean(
    aiConfig
    && aiConfig.provider !== 'local-rule'
    && (!preset.requiresApiKey || Boolean(aiConfig.apiKey))
  );

  if (canUseAi && aiConfig) {
    const systemPrompt = [
      '你是严谨的易学排盘与解卦系统策略优化架构师。请依据真实历史验卦统计、每个案例的排盘诊断摘要（diagnosisSummary）、当时 AI 原断语摘录（lastAiReadingExcerpt）与实际应验反馈，归纳偏差根因并提出温和可解释的策略参数调优方案。',
      '',
      '【绝对不可篡改铁律（严禁在 proposedPatch 中触碰）】',
      ...IMMUTABLE_LAWS.map((law, i) => `${i + 1}. ${law}`),
      '',
      '【输出格式要求（严格单 JSON 对象，禁止输出多余解释）】',
      '{',
      '  "diagnosisMarkdown": "Markdown 格式中文深度诊断报告（指出具体偏差模式、对照原断语与实际反馈，引用真实 chartId）",',
      '  "proposedPatch": { "castingStrategy?": {}, "liuyaoWeights?": {}, "meihuaWeights?": {}, "zhouyiStrategy?": {}, "aiReadingStyle?": {} },',
      '  "changeSummary": "一句话概括本次优化核心改动",',
      '  "rationale": "核心数据与古籍理法依据",',
      '  "targetedIssues": ["问题1", "问题2"],',
      '  "evidenceChartIds": ["YJ-..."]',
      '}'
    ].join('\n');

    const budget = computeContextBudget(Number(aiConfig.contextWindow) || 131072);
    const userPayload = {
      currentStrategyVersion: currentStrategy.version,
      currentStrategyConfig: currentStrategy.config,
      allowedBounds: STRATEGY_BOUNDS,
      cohortScope: cohortSummary,
      analyticsSummary: analytics,
      verifiedCases: verifiedCases.slice(0, budget.optimizerCaseBudget).map((c) => ({
        chartId: c.chartId,
        ownerUsername: c.ownerUsername || undefined,
        mode: c.mode,
        categoryId: c.categoryId,
        categoryName: c.categoryName,
        question: c.question,
        hexagram: c.bianName ? `${c.benName} 之 ${c.bianName}` : c.benName,
        outcome: c.outcome,
        accuracyScore: c.accuracyScore,
        timingMatch: c.timingMatch,
        feedbackTags: c.feedbackTags,
        actualEvent: c.actualEvent,
        userNotes: c.userNotes,
        diagnosisSummary: c.diagnosisSummary || undefined,
        lastAiReadingExcerpt: c.lastAiReadingExcerpt || undefined
      })),
      statisticalSignalsReference: statProposal.targetedIssues,
      userFocusNote: String(focusNote || '').trim() || null
    };

    try {
      const aiRes = await callAiCompletion(aiConfig, {
        systemPrompt,
        messages: [{ role: 'user', content: JSON.stringify(userPayload, null, 2) }],
        reasoningEffort: aiConfig.reasoningEffort as 'auto' | 'off' | 'low' | 'medium' | 'high' | 'max' | undefined,
        responseFormatJson: true,
        transport: options.transport,
        signal: options.signal,
        validateUrl: options.validateUrl
      });
      usage = aiRes.usage;
      const parsed = parseAiJsonObject(aiRes.text);
      if (parsed && parsed.proposedPatch && typeof parsed.proposedPatch === 'object') {
        const aiPatch = { ...(parsed.proposedPatch as Record<string, unknown>) };
        const stylePatch = aiPatch.aiReadingStyle as Record<string, unknown> | undefined;
        if (Array.isArray(stylePatch?.customGuidelines) && currentStrategy.config.aiReadingStyle?.customGuidelines?.length) {
          const merged = new Map<string, unknown>(
            currentStrategy.config.aiReadingStyle.customGuidelines.map((g) => [g.id || g.rule, g])
          );
          for (const g of stylePatch.customGuidelines) {
            if (g && typeof g === 'object' && (g as Record<string, unknown>).rule) {
              const entry = g as Record<string, unknown>;
              merged.set(String(entry.id || entry.rule), g);
            }
          }
          aiPatch.aiReadingStyle = { ...stylePatch, customGuidelines: [...merged.values()] };
        }

        const validated = validateAndClampStrategyPatch(currentStrategy.config, aiPatch);
        const diff = computeStrategyDiff(currentStrategy.config, validated.config);

        if (diff.length > 0) {
          let diagnosisMarkdown = String(parsed.diagnosisMarkdown || '').trim()
            || `## AI 策略诊断报告（基线：v${currentStrategy.version}）\n\n${String(parsed.rationale || '')}`;
          if (validated.warnings.length > 0) {
            diagnosisMarkdown += `\n\n### 安全边界护栏自动校验记录\n${validated.warnings.map((w) => `- ${w}`).join('\n')}`;
          }
          const evidenceChartIds = Array.isArray(parsed.evidenceChartIds) && parsed.evidenceChartIds.length
            ? [...new Set(parsed.evidenceChartIds.map((x) => String(x || '').trim()).filter(Boolean))]
            : verifiedCases.slice(0, 10).map((c) => c.chartId);

          finalProposal = {
            proposedPatch: aiPatch,
            proposedConfig: validated.config,
            diff,
            warnings: validated.warnings,
            clampedFields: validated.clampedFields,
            diagnosisMarkdown,
            changeSummary: String(parsed.changeSummary || '').trim() || `AI 针对性校准 ${diff.length} 项策略参数`,
            rationale: String(parsed.rationale || '').trim() || 'AI 基于验卦统计与用户反馈生成的针对性优化建议。',
            targetedIssues: Array.isArray(parsed.targetedIssues) ? parsed.targetedIssues.map(String) : [],
            evidenceChartIds
          };
          analyzerMode = 'ai';
        } else {
          aiFallbackReason = 'AI 提案未产生有效参数变更，已自动回退至确定性统计优化器';
        }
      } else {
        aiFallbackReason = 'AI 输出未包含合法 JSON 策略补丁，已自动回退至确定性统计优化器';
      }
    } catch (err) {
      if (options.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
        throw err;
      }
      const msg = sanitizeSecretText(err instanceof Error ? err.message : String(err)).slice(0, 300);
      aiFallbackReason = `AI 优化调用失败（${msg}），已自动回退至确定性统计优化器`;
    }
  }

  return { finalProposal, analyzerMode, aiFallbackReason, ...(usage !== undefined ? { usage } : {}) };
}
