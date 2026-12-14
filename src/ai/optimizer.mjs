import { callAiCompletion, PROVIDER_PRESETS, resolveActiveAiConfig } from './provider.mjs';
import {
  computeStrategyDiff,
  DEFAULT_STRATEGY_CONFIG,
  IMMUTABLE_LAWS,
  STRATEGY_BOUNDS,
  validateAndClampStrategyPatch
} from './strategy-schema.mjs';

const MODE_NAMES = {
  liuyao: '京房纳甲六爻',
  meihua: '梅花易数',
  zhouyi: '周易古筮'
};

/**
 * 从 AI 返回文本中提取并解析 JSON 对象（兼容 Markdown 代码块包裹）。
 *
 * @param {string} rawText 模型原始输出文本
 * @returns {object|null} 解析成功返回对象，否则返回 null
 */
function parseAiJsonObject(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return null;

  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;

  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * 纯确定性统计策略优化器（离线/无 API Key 可独立运行，并可作为 AI 优化参照）。
 * 依据本地验卦准确率、应期偏差分布、高频用户反馈标签与分占类流派胜率生成安全策略补丁。
 *
 * @param {object} currentStrategy 当前激活策略版本对象（含 config）
 * @param {object} analytics db.getVerificationAnalytics() 输出的统计对象
 * @param {Array<object>} verifiedCases 具备验卦或反馈信息的历史案例列表
 * @returns {object} 包含 proposedPatch、proposedConfig、diff、warnings、clampedFields、diagnosisMarkdown、changeSummary、rationale、targetedIssues、evidenceChartIds 的完整提案
 */
export function computeStatisticalProposal(currentStrategy, analytics, verifiedCases = []) {
  const currentConfig = currentStrategy?.config || DEFAULT_STRATEGY_CONFIG;
  const curLy = currentConfig.liuyaoWeights || DEFAULT_STRATEGY_CONFIG.liuyaoWeights;
  const curMh = currentConfig.meihuaWeights || DEFAULT_STRATEGY_CONFIG.meihuaWeights;
  const curStyle = currentConfig.aiReadingStyle || DEFAULT_STRATEGY_CONFIG.aiReadingStyle;

  const patch = {
    castingStrategy: { categoryPreferredMode: {} },
    liuyaoWeights: {},
    meihuaWeights: {},
    zhouyiStrategy: {},
    aiReadingStyle: {}
  };

  const emphasisSet = new Set(curStyle.structureEmphasis || []);
  const guidelineMap = new Map(
    (curStyle.customGuidelines || []).map((g) => [g.id || g.rule, { ...g }])
  );
  const targetedIssues = [];
  const rationaleParts = [];
  const allEvidenceIds = new Set();

  const addEvidence = (ids) => {
    for (const id of ids) allEvidenceIds.add(id);
  };
  const upsertGuideline = (id, scope, rule, evidenceChartIds) => {
    addEvidence(evidenceChartIds);
    guidelineMap.set(id, { id, scope, rule, evidenceChartIds: [...new Set(evidenceChartIds)] });
  };
  const round2 = (n) => Math.round(n * 100) / 100;

  // 按反馈维度去重统计命中的 chartId
  const collectBy = (pred) => [...new Set(verifiedCases.filter(pred).map((c) => c.chartId))];
  const lateCharts = collectBy((c) => c.timingMatch === 'late' || c.feedbackTags?.includes('应期偏晚'));
  const earlyCharts = collectBy((c) => c.timingMatch === 'early' || c.feedbackTags?.includes('应期偏早'));
  const kongpoCharts = collectBy((c) => c.feedbackTags?.includes('忽视空破'));
  const jintuiCharts = collectBy((c) => c.feedbackTags?.includes('忽视进退神'));
  const feifuCharts = collectBy((c) => c.feedbackTags?.includes('忽视飞伏'));
  const yongshenCharts = collectBy((c) => c.feedbackTags?.includes('用神偏差'));
  const vagueCharts = collectBy((c) => c.feedbackTags?.includes('断语含糊'));
  const optimisticCharts = collectBy((c) => c.feedbackTags?.includes('过于乐观'));
  const pessimisticCharts = collectBy((c) => c.feedbackTags?.includes('过于悲观'));
  const mismatchCharts = collectBy((c) => c.feedbackTags?.includes('流派不合'));
  const meihuaQiCharts = collectBy((c) => c.feedbackTags?.includes('忽视旺衰'));
  const meihuaPartyCharts = collectBy((c) => c.feedbackTags?.includes('忽视体党用党'));
  const zhouyiPosCharts = collectBy((c) => c.feedbackTags?.includes('忽视当位承乘'));

  const totalCases = verifiedCases.length;
  const isSignificant = (arr) => (arr.length >= 2 && (totalCases === 0 || arr.length / totalCases >= 0.2))
    || (totalCases <= 2 && arr.length >= 1 && (arr.length === totalCases || verifiedCases.some((c) => arr.includes(c.chartId) && c.outcome === 'inaccurate')));
  const adaptStep = (arr, lowStep, highStep) => {
    const ratio = totalCases > 0 ? arr.length / totalCases : 0;
    if (arr.length < 2) return round2(lowStep * 0.5);
    return ratio >= 0.5 ? highStep : lowStep;
  };

  // 1. 应期偏早 / 偏晚校准
  if (lateCharts.length > earlyCharts.length && isSignificant(lateCharts)) {
    patch.liuyaoWeights.yingqiBias = 'conservative';
    emphasisSet.add('应期延迟与出空实破周期校准');
    upsertGuideline(
      'stat-yingqi-late',
      'all',
      '历史多例验卦应期偏晚：须优先评估用神出空填实、出月实破、逢冲解合等中后期节点，慎断即日速应。',
      lateCharts
    );
    targetedIssues.push(`应期偏晚集中出现（${lateCharts.length} 例），调整应期窗口为保守延展口径`);
    rationaleParts.push(`应期偏晚 ${lateCharts.length} 例明显多于偏早 ${earlyCharts.length} 例，下调激进速断倾向并设为 conservative 应期偏好`);
  } else if (earlyCharts.length > lateCharts.length && isSignificant(earlyCharts)) {
    patch.liuyaoWeights.yingqiBias = 'near_term';
    emphasisSet.add('近期应期与暗动速应信号');
    upsertGuideline(
      'stat-yingqi-early',
      'all',
      '历史多例验卦应期偏早：凡用神旺相发动、暗动或日辰直扶，须优先提示近期应期窗口。',
      earlyCharts
    );
    targetedIssues.push(`应期偏早集中出现（${earlyCharts.length} 例），调整应期窗口为近期优先口径`);
    rationaleParts.push(`应期偏早 ${earlyCharts.length} 例多于偏晚 ${lateCharts.length} 例，调整 yingqiBias 为 near_term`);
  }

  // 2. 忽视空破校准
  if (isSignificant(kongpoCharts)) {
    const kStep = adaptStep(kongpoCharts, 0.16, 0.25);
    const pStep = adaptStep(kongpoCharts, 0.14, 0.2);
    patch.liuyaoWeights.xunkongPenalty = Math.min(2.0, round2(curLy.xunkongPenalty + kStep));
    patch.liuyaoWeights.yuepoPenalty = Math.min(2.0, round2(curLy.yuepoPenalty + pStep));
    emphasisSet.add('旬空真假与月破折损核验');
    upsertGuideline(
      'stat-kongpo',
      'liuyao',
      '解卦首须逐一核验主用神、世爻及变爻是否逢旬空（严辨真空假空）与月破，空破未解前绝不可轻许速成。',
      kongpoCharts
    );
    targetedIssues.push(`高频反馈「忽视空破」（${kongpoCharts.length} 例），上调旬空与月破警示权重`);
    rationaleParts.push(`针对 ${kongpoCharts.length} 例「忽视空破」反馈，提升 xunkongPenalty 至 ${patch.liuyaoWeights.xunkongPenalty}、yuepoPenalty 至 ${patch.liuyaoWeights.yuepoPenalty}`);
  }

  // 3. 忽视进退神校准
  if (isSignificant(jintuiCharts)) {
    const mStep = adaptStep(jintuiCharts, 0.15, 0.2);
    patch.liuyaoWeights.movingLineWeight = Math.min(2.2, round2(curLy.movingLineWeight + mStep));
    emphasisSet.add('化进神/化退神与回头生克辨析');
    upsertGuideline(
      'stat-jintui',
      'liuyao',
      '凡动爻见化进神、化退神或回头生克，须作为定性成败与后劲增减的核心依据单独展开。',
      jintuiCharts
    );
    targetedIssues.push(`高频反馈「忽视进退神」（${jintuiCharts.length} 例），上调动变权重`);
    rationaleParts.push(`针对 ${jintuiCharts.length} 例「忽视进退神」反馈，提升 movingLineWeight 至 ${patch.liuyaoWeights.movingLineWeight}`);
  }

  // 4. 忽视飞伏校准
  if (isSignificant(feifuCharts)) {
    patch.liuyaoWeights.strictClassicPriority = curLy.strictClassicPriority === 'zengshan' ? 'bushi' : 'balanced';
    emphasisSet.add('本宫飞伏神与冲飞提伏核查');
    upsertGuideline(
      'stat-feifu',
      'liuyao',
      '主用神不上卦时，必须严格查核本宫伏神旺衰、飞神生克与日月冲飞提伏条件，不可略过伏神。',
      feifuCharts
    );
    targetedIssues.push(`高频反馈「忽视飞伏」（${feifuCharts.length} 例），加强《卜筮正宗》飞伏口径`);
    rationaleParts.push(`针对 ${feifuCharts.length} 例「忽视飞伏」反馈，强化飞伏神审查准则`);
  }

  // 5. 用神偏差校准
  if (isSignificant(yongshenCharts)) {
    const sStep = adaptStep(yongshenCharts, 0.15, 0.2);
    patch.liuyaoWeights.shiYingWeight = Math.min(2.0, round2(curLy.shiYingWeight + sStep));
    patch.castingStrategy.requireQuestionClarification = true;
    emphasisSet.add('主用神与世应双重核验');
    upsertGuideline(
      'stat-yongshen',
      'liuyao',
      '下断前须二次确认自占/代占主用神与世应对应，并串联原神/忌神生克，防止误取用神导致主线失准。',
      yongshenCharts
    );
    targetedIssues.push(`高频反馈「用神偏差」（${yongshenCharts.length} 例），强化世应权重与问事澄清`);
    rationaleParts.push(`针对 ${yongshenCharts.length} 例「用神偏差」反馈，提升 shiYingWeight 至 ${patch.liuyaoWeights.shiYingWeight}`);
  }

  // 6. 断语含糊 / 过于乐观 / 过于悲观（互相对冲仲裁）
  if (isSignificant(vagueCharts)) {
    patch.aiReadingStyle.directness = 'decisive';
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
    if (!patch.aiReadingStyle.directness) {
      patch.aiReadingStyle.directness = 'cautious';
    }
    emphasisSet.add('显性不利阻力与风险临界点');
    upsertGuideline(
      'stat-risk-guard',
      'all',
      '存在忌神发动、空破、用克体或凶爻辞时，必须单独详述风险与阻碍条件，避免过度乐观许吉。',
      optimisticCharts
    );
    targetedIssues.push(`高频反馈「过于乐观」（${optimisticCharts.length} 例），强化风险揭示约束`);
    rationaleParts.push(`针对 ${optimisticCharts.length} 例「过于乐观」反馈，强化不利爻象风险提示`);
  } else if (pessimisticCharts.length > optimisticCharts.length && isSignificant(pessimisticCharts)) {
    if (!patch.aiReadingStyle.directness) {
      patch.aiReadingStyle.directness = 'balanced';
    }
    upsertGuideline(
      'stat-rescue-check',
      'all',
      '断凶前须完整核查贪生忘克、日辰生扶、通关化解与出空填实等救应条件，避免片面悲观。',
      pessimisticCharts
    );
    targetedIssues.push(`高频反馈「过于悲观」（${pessimisticCharts.length} 例），补充救应通关核查`);
    rationaleParts.push(`针对 ${pessimisticCharts.length} 例「过于悲观」反馈，增加救应条件审查`);
  }

  // 7. 分占类跨流派胜率比较 → categoryPreferredMode
  for (const cat of analytics.byCategory || []) {
    if (!cat.categoryId || cat.categoryId === 'custom') continue;
    const modeEntries = Object.entries(cat.byMode || {})
      .map(([mode, stat]) => ({ mode, ...stat }))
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
        patch.castingStrategy.categoryPreferredMode[cat.categoryId] = best.mode;
        const catEvidence = collectBy((c) => c.categoryId === cat.categoryId);
        addEvidence(catEvidence);
        targetedIssues.push(
          `占类「${cat.categoryName}」下 ${MODE_NAMES[best.mode] || best.mode}（准确率 ${Math.round(best.accuracyRate * 100)}%，n=${best.verified}）显著优于 ${MODE_NAMES[worse.mode] || worse.mode}（${Math.round(worse.accuracyRate * 100)}%，n=${worse.verified}）`
        );
        rationaleParts.push(
          `占类「${cat.categoryName}」经验验卦中 ${best.mode} 胜率领先，推荐该分类优先采用 ${best.mode}`
        );
      }
    }
  }

  // 8. 梅花/周易单流派表现欠佳、专属标签或「流派不合」微调
  const meihuaStat = (analytics.byMode || []).find((m) => m.mode === 'meihua');
  if (meihuaStat && meihuaStat.verified >= 2 && meihuaStat.accuracyRate < 0.6) {
    patch.meihuaWeights.outcomeWeight = Math.min(2.5, round2(curMh.outcomeWeight + 0.15));
    patch.meihuaWeights.seasonalQiWeight = Math.min(2.0, round2(curMh.seasonalQiWeight + 0.15));
    const mhIds = collectBy((c) => c.mode === 'meihua' && c.outcome !== 'accurate');
    upsertGuideline(
      'stat-meihua-qi',
      'meihua',
      '梅花断卦须严守变卦结局为最高权重，并结合月令四季卦气旺衰校验体卦承克能力。',
      mhIds
    );
    targetedIssues.push(`梅花易数近期准确率偏低（${Math.round(meihuaStat.accuracyRate * 100)}%），提升结局与四季卦气权重`);
  }
  if (isSignificant(meihuaQiCharts)) {
    const step = adaptStep(meihuaQiCharts, 0.15, 0.25);
    patch.meihuaWeights.seasonalQiWeight = Math.min(2.0, round2((patch.meihuaWeights.seasonalQiWeight ?? curMh.seasonalQiWeight) + step));
    emphasisSet.add('梅花体卦与变用四季卦气校验');
    upsertGuideline(
      'stat-meihua-seasonal',
      'meihua',
      '梅花断卦须逐一核查当前节气月令下体卦与变用之旺相休囚（体旺用衰可抗克，体衰用旺忌克泄）。',
      meihuaQiCharts
    );
    targetedIssues.push(`高频反馈「忽视旺衰」（${meihuaQiCharts.length} 例），上调梅花四季卦气权重至 ${patch.meihuaWeights.seasonalQiWeight}`);
  }
  if (isSignificant(meihuaPartyCharts)) {
    const step = adaptStep(meihuaPartyCharts, 0.15, 0.25);
    patch.meihuaWeights.processWeight = Math.min(2.0, round2(curMh.processWeight + step));
    emphasisSet.add('梅花体党/用党众寡合力核验');
    upsertGuideline(
      'stat-meihua-party',
      'meihua',
      '梅花定断须综合本用、上下互卦与变用四象之体党/用党众寡，避免孤看变卦忽略多数党势。',
      meihuaPartyCharts
    );
    targetedIssues.push(`高频反馈「忽视体党用党」（${meihuaPartyCharts.length} 例），上调互卦过程权重至 ${patch.meihuaWeights.processWeight}`);
  }
  if (isSignificant(zhouyiPosCharts)) {
    patch.zhouyiStrategy.emphasizeXiangzhuan = true;
    patch.zhouyiStrategy.includeMutualAndOpposite = true;
    emphasisSet.add('周易主占爻当位得中与正应承乘');
    upsertGuideline(
      'stat-zhouyi-position',
      'zhouyi',
      '周易古筮解主占爻辞时，必须紧扣该爻是否当位、得中、与对应位正应敌应及柔乘刚风险。',
      zhouyiPosCharts
    );
    targetedIssues.push(`高频反馈「忽视当位承乘」（${zhouyiPosCharts.length} 例），强化周易象传与互错综位象核查`);
  }

  if (isSignificant(mismatchCharts)) {
    patch.castingStrategy.requireQuestionClarification = true;
    upsertGuideline(
      'stat-school-fit',
      'all',
      '若问题与当前流派适配度不足，应在解卦末段客观说明流派边界，提示具体人事可优先六爻、速占象数宜用梅花、宏大决策宜用周易古筮。',
      mismatchCharts
    );
    targetedIssues.push(`出现「流派不合」反馈（${mismatchCharts.length} 例），强化起卦前流派适配提示`);
  }

  // 9. 高准确率下的偏离权重温和回正（防多轮迭代单向锁定天花板）
  if ((analytics.verifiedCount || 0) >= 4 && (analytics.accuracyRate || 0) >= 0.75) {
    const revertChecks = [
      ['liuyaoWeights', curLy, 'xunkongPenalty', 1.25, 1.0, kongpoCharts.length === 0, '旬空警示权重'],
      ['liuyaoWeights', curLy, 'yuepoPenalty', 1.25, 1.0, kongpoCharts.length === 0, '月破折损权重'],
      ['liuyaoWeights', curLy, 'movingLineWeight', 1.5, 1.2, jintuiCharts.length === 0, '动变权重'],
      ['liuyaoWeights', curLy, 'shiYingWeight', 1.25, 1.0, yongshenCharts.length === 0, '世应权重'],
      ['meihuaWeights', curMh, 'outcomeWeight', 1.85, 1.6, !(meihuaStat && meihuaStat.accuracyRate < 0.6), '梅花变卦结局权重'],
      ['meihuaWeights', curMh, 'seasonalQiWeight', 1.45, 1.2, meihuaQiCharts.length === 0, '梅花四季卦气权重'],
      ['meihuaWeights', curMh, 'processWeight', 1.25, 1.0, meihuaPartyCharts.length === 0, '梅花互卦过程权重']
    ];
    for (const [section, curObj, key, thresh, floorVal, noNegFeed, label] of revertChecks) {
      if (noNegFeed && Number(curObj[key]) > thresh && patch[section][key] === undefined) {
        const nextVal = Math.max(floorVal, round2(Number(curObj[key]) - 0.1));
        patch[section][key] = nextVal;
        targetedIssues.push(`近期准确率 ${Math.round((analytics.accuracyRate || 0) * 100)}% 且无对应偏差反馈，温和回调「${label}」至 ${nextVal}`);
        rationaleParts.push(`高准确率下对偏高权重 ${section}.${key} 做防漂移回正（${curObj[key]} → ${nextVal}）`);
      }
    }
  }

  // 若仅有偏差案例但无上述特定标签，仍给出深度引证与复盘校准建议
  const problemCharts = collectBy((c) => c.outcome === 'inaccurate' || c.outcome === 'partial');
  if (targetedIssues.length === 0 && problemCharts.length > 0) {
    patch.aiReadingStyle.classicalCitationDepth = 'deep';
    upsertGuideline(
      'stat-general-calibration',
      'all',
      '结合历史偏差案例复盘，推演须逐项对照原典理法与盘面不利细节，显式给出可能失准的前提假设。',
      problemCharts
    );
    targetedIssues.push(`存在 ${problemCharts.length} 例偏差/部分应验记录，提升古籍引证深度至 deep 并强化前提假设核验`);
    rationaleParts.push('样本中存在部分应验或偏差案例，提升推演严谨度与典籍佐证深度');
  }

  // 组装最终补丁（仅保留发生实际设置的子段）
  const cleanPatch = {};
  if (Object.keys(patch.castingStrategy.categoryPreferredMode).length === 0) {
    delete patch.castingStrategy.categoryPreferredMode;
  }
  if (Object.keys(patch.castingStrategy).length > 0) cleanPatch.castingStrategy = patch.castingStrategy;
  if (Object.keys(patch.liuyaoWeights).length > 0) cleanPatch.liuyaoWeights = patch.liuyaoWeights;
  if (Object.keys(patch.meihuaWeights).length > 0) cleanPatch.meihuaWeights = patch.meihuaWeights;
  if (Object.keys(patch.zhouyiStrategy).length > 0) cleanPatch.zhouyiStrategy = patch.zhouyiStrategy;

  const nextEmphasis = [...emphasisSet];
  if (JSON.stringify(nextEmphasis) !== JSON.stringify(curStyle.structureEmphasis || [])) {
    patch.aiReadingStyle.structureEmphasis = nextEmphasis;
  }
  const nextGuidelines = [...guidelineMap.values()];
  if (JSON.stringify(nextGuidelines) !== JSON.stringify(curStyle.customGuidelines || [])) {
    patch.aiReadingStyle.customGuidelines = nextGuidelines;
  }
  if (Object.keys(patch.aiReadingStyle).length > 0) cleanPatch.aiReadingStyle = patch.aiReadingStyle;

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

const VALID_ADMIN_TARGET_SCOPES = new Set(['global_default', 'selected_users', 'all_users']);

/**
 * 规范化传入的 ID 列表（支持数组或逗号分隔字符串，自动去重与去空白）。
 *
 * @param {string[]|string|undefined} value 原始 ID 列表
 * @returns {string[]} 清洗后的唯一 ID 数组
 */
function normalizeIdArray(value) {
  const raw = Array.isArray(value) ? value : (typeof value === 'string' ? value.split(',') : []);
  return [...new Set(raw.map((item) => String(item || '').trim()).filter(Boolean))];
}

/**
 * 运行统计优化器 + 外部 AI 双引擎诊断并执行不可篡改安全边界裁剪。
 *
 * @param {object|null} aiConfig 解析后的 AI 服务配置（不可用时自动走离线统计引擎）
 * @param {object} currentStrategy 基线策略对象
 * @param {object} analytics 统计指标对象
 * @param {Array<object>} verifiedCases 已验卦或含反馈样本列表
 * @param {object} [options] 附加参数
 * @param {string} [options.focusNote=''] 针对性优化诉求
 * @param {object|null} [options.cohortSummary=null] 可选管理员群体样本摘要
 * @returns {Promise<{ finalProposal: object, analyzerMode: 'ai'|'statistical', aiFallbackReason: string|null }>} 最终安全提案与执行模式
 */
async function buildDualEngineProposal(aiConfig, currentStrategy, analytics, verifiedCases, {
  focusNote = '',
  cohortSummary = null
} = {}) {
  const statProposal = computeStatisticalProposal(currentStrategy, analytics, verifiedCases);
  if (cohortSummary) {
    const scopeLine = `> **定向样本范围**：覆盖 ${cohortSummary.matchedUserCount} 位用户、共 ${cohortSummary.totalReadings} 卦（纳入有效反馈样本 ${cohortSummary.sampleCount} 条），基线策略 v${cohortSummary.baseStrategyVersion}。\n\n`;
    statProposal.diagnosisMarkdown = `${scopeLine}${statProposal.diagnosisMarkdown}`;
  }

  let finalProposal = statProposal;
  let analyzerMode = 'statistical';
  let aiFallbackReason = null;

  const preset = aiConfig ? (PROVIDER_PRESETS[aiConfig.provider] || PROVIDER_PRESETS.custom) : null;
  const canUseAi = Boolean(
    aiConfig
    && aiConfig.provider !== 'local-rule'
    && (!preset?.requiresApiKey || Boolean(aiConfig.apiKey))
  );

  if (canUseAi) {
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

    const caseBudget = (aiConfig.contextWindow || 0) >= 262144 ? 25 : 12;
    const userPayload = {
      currentStrategyVersion: currentStrategy.version,
      currentStrategyConfig: currentStrategy.config,
      allowedBounds: STRATEGY_BOUNDS,
      cohortScope: cohortSummary,
      analyticsSummary: {
        totalReadings: analytics.totalReadings,
        verifiedCount: analytics.verifiedCount,
        accuracyRate: analytics.accuracyRate,
        averageScore: analytics.averageScore,
        outcomeDistribution: analytics.outcomeDistribution,
        timingDistribution: analytics.timingDistribution,
        feedbackTagCounts: analytics.feedbackTagCounts,
        byMode: analytics.byMode,
        byCategory: analytics.byCategory,
        byStrategyVersion: analytics.byStrategyVersion
      },
      verifiedCases: verifiedCases.slice(0, caseBudget).map((c) => ({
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
        reasoningEffort: aiConfig.reasoningEffort,
        responseFormatJson: true
      });
      const parsed = parseAiJsonObject(aiRes.text);
      if (parsed && parsed.proposedPatch && typeof parsed.proposedPatch === 'object') {
        const aiPatch = { ...parsed.proposedPatch };
        if (Array.isArray(aiPatch.aiReadingStyle?.customGuidelines) && currentStrategy.config.aiReadingStyle?.customGuidelines?.length) {
          const merged = new Map(
            currentStrategy.config.aiReadingStyle.customGuidelines.map((g) => [g.id || g.rule, g])
          );
          for (const g of aiPatch.aiReadingStyle.customGuidelines) {
            if (g && typeof g === 'object' && g.rule) {
              merged.set(g.id || g.rule, g);
            }
          }
          aiPatch.aiReadingStyle = { ...aiPatch.aiReadingStyle, customGuidelines: [...merged.values()] };
        }

        const validated = validateAndClampStrategyPatch(currentStrategy.config, aiPatch);
        const diff = computeStrategyDiff(currentStrategy.config, validated.config);

        if (diff.length > 0 || validated.warnings.length > 0) {
          let diagnosisMarkdown = String(parsed.diagnosisMarkdown || '').trim()
            || `## AI 策略诊断报告（基线：v${currentStrategy.version}）\n\n${parsed.rationale || ''}`;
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
      aiFallbackReason = `AI 优化调用失败（${err.message}），已自动回退至确定性统计优化器`;
    }
  }

  return { finalProposal, analyzerMode, aiFallbackReason };
}

/**
 * 运行基于本地验卦结果与用户反馈的策略自优化（支持外部 AI 深度诊断与离线统计优化器双引擎，全程经安全边界裁剪）。
 *
 * @param {object} db createDatabase() 返回的数据库实例
 * @param {object} [options] 优化参数
 * @param {string} [options.triggerType='manual'] 触发来源（manual / auto / cli）
 * @param {boolean} [options.apply=false] 是否直接采纳并激活新版本策略
 * @param {boolean} [options.preferAi=true] 当外部 AI 可用时是否优先使用 AI 诊断
 * @param {string} [options.focusNote=''] 用户可选补充的针对性优化诉求
 * @param {object|number|string} [options.aiConfigOverride] 可选指定 AI 服务配置或 ID
 * @returns {Promise<object>} 优化运行结果（含 run、appliedStrategy、warnings、clampedFields、analyzerMode）
 */
export async function runStrategyOptimization(db, {
  triggerType = 'manual',
  apply = false,
  preferAi = true,
  focusNote = '',
  aiConfigOverride
} = {}) {
  const currentStrategy = db.getActiveStrategy();
  const analytics = db.getVerificationAnalytics();
  const verifiedCases = analytics.recentVerifiedCases || [];

  if (verifiedCases.length === 0) {
    return {
      ok: false,
      needsFeedback: true,
      message: '尚无已验卦或用户反馈记录，请先在「卦簿与验卦」中至少补充 1 条验卦结果或反馈标签后再运行策略优化。',
      run: null,
      appliedStrategy: null,
      warnings: [],
      clampedFields: []
    };
  }

  const aiConfig = preferAi !== false ? resolveActiveAiConfig(db, aiConfigOverride) : null;
  const { finalProposal, analyzerMode, aiFallbackReason } = await buildDualEngineProposal(
    aiConfig,
    currentStrategy,
    analytics,
    verifiedCases,
    { focusNote }
  );

  const runMetrics = {
    totalReadings: analytics.totalReadings,
    verifiedCount: analytics.verifiedCount,
    accuracyRate: analytics.accuracyRate,
    timingDistribution: analytics.timingDistribution,
    feedbackTagCounts: analytics.feedbackTagCounts.slice(0, 10),
    targetedIssues: finalProposal.targetedIssues,
    warnings: finalProposal.warnings,
    clampedFields: finalProposal.clampedFields,
    changeSummary: finalProposal.changeSummary,
    focusNote: String(focusNote || '').trim() || null,
    aiFallbackReason
  };

  const createdRun = db.createOptimizationRun({
    triggerType,
    analyzerMode,
    scopeType: 'self',
    sampleCount: verifiedCases.length,
    metrics: runMetrics,
    diagnosisMarkdown: finalProposal.diagnosisMarkdown,
    proposedConfig: finalProposal.proposedConfig,
    diff: finalProposal.diff,
    rationale: finalProposal.rationale,
    evidenceChartIds: finalProposal.evidenceChartIds,
    appliedStrategyId: null,
    status: 'proposed'
  });

  if (apply && finalProposal.diff.length > 0) {
    const applied = applyOptimizationProposal(db, createdRun.id);
    return {
      ok: true,
      run: applied.run,
      appliedStrategy: applied.appliedStrategy,
      warnings: finalProposal.warnings,
      clampedFields: finalProposal.clampedFields,
      analyzerMode
    };
  }

  return {
    ok: true,
    run: createdRun,
    appliedStrategy: null,
    warnings: finalProposal.warnings,
    clampedFields: finalProposal.clampedFields,
    analyzerMode
  };
}

/**
 * 采纳并生效指定优化提案：二次执行安全边界校验后创建新版本策略并设为激活，同时更新提案状态为 applied。
 *
 * @param {object} db createDatabase() 返回的数据库实例
 * @param {number} runId optimization_runs 表主键 ID
 * @returns {{ run: object, appliedStrategy: object }} 更新后的提案与新激活的策略版本
 */
export function applyOptimizationProposal(db, runId) {
  const run = db.getOptimizationRun(runId);
  if (!run || run.scopeType !== 'self') {
    throw new Error(`未找到优化提案 ID: ${runId}`);
  }
  if (run.status === 'rolled_back') {
    throw new Error('该优化提案已撤回，请重新生成提案');
  }
  if (run.status === 'applied' && run.appliedStrategyId) {
    return { run, appliedStrategy: db.getStrategyById(run.appliedStrategyId) };
  }
  if (run.status === 'rejected') {
    throw new Error('该优化提案已被驳回，无法采纳生效');
  }

  const currentActive = db.getActiveStrategy();
  const validated = validateAndClampStrategyPatch(DEFAULT_STRATEGY_CONFIG, run.proposedConfig);
  const nextVersionNum = Math.max(...db.listStrategies().map((s) => s.version), 0) + 1;
  const customName = String(run.metrics?.customName || '').trim();
  const modeFallbackTag = run.analyzerMode === 'manual'
    ? '手动策略微调'
    : (run.analyzerMode === 'ai' ? 'AI验卦优化' : '统计验卦优化');
  const briefTag = run.metrics?.changeSummary
    ? run.metrics.changeSummary.slice(0, 28)
    : modeFallbackTag;
  const createdBy = run.analyzerMode === 'manual'
    ? 'user-manual'
    : (run.analyzerMode === 'ai' ? 'ai-optimizer' : 'stat-optimizer');

  const appliedStrategy = db.createStrategyVersion({
    name: customName || `策略 v${nextVersionNum} · ${briefTag}`,
    config: validated.config,
    changeSummary: run.metrics?.changeSummary || `采纳优化提案 #${run.id}（变更 ${run.diff.length} 项）`,
    rationale: run.rationale,
    evidenceChartIds: run.evidenceChartIds,
    createdBy,
    parentVersionId: currentActive?.id ?? null,
    activate: true
  });

  const updatedRun = db.updateOptimizationRun(run.id, {
    status: 'applied',
    appliedStrategyId: appliedStrategy.id,
    resolvedAt: new Date().toISOString()
  });

  return { run: updatedRun, appliedStrategy };
}

/**
 * 驳回指定待审阅的优化提案，保留历史审阅记录但不变更当前生效策略。
 *
 * @param {object} db createDatabase() 返回的数据库实例
 * @param {number} runId optimization_runs 表主键 ID
 * @returns {{ run: object }} 更新后的已驳回提案记录
 */
export function rejectOptimizationProposal(db, runId) {
  const run = db.getOptimizationRun(runId);
  if (!run || run.scopeType !== 'self') {
    throw new Error(`未找到优化提案 ID: ${runId}`);
  }
  if (run.status === 'rolled_back') {
    throw new Error('该优化提案已撤回，无法再驳回');
  }
  if (run.status === 'applied') {
    throw new Error('该优化提案已采纳生效，如需撤销请点击撤回或使用策略版本回滚');
  }

  const updatedRun = db.updateOptimizationRun(run.id, {
    status: 'rejected',
    resolvedAt: new Date().toISOString()
  });
  return { run: updatedRun };
}

/**
 * 撤回已采纳生效的个人策略优化提案：原子恢复至采纳前的父策略版本并将提案标记为 rolled_back。
 *
 * @param {object} db createDatabase() 返回的数据库实例或租户句柄
 * @param {number} runId optimization_runs 表主键 ID
 * @returns {{ run: object, changed: boolean, activeStrategy: object, versions: Array<object> }} 撤回结果与当前策略清单
 */
export function rollbackOptimizationProposal(db, runId) {
  const restored = db.rollbackOptimizationRun(runId);
  return {
    ...restored,
    versions: db.listStrategies()
  };
}

/**
 * 个人手动策略微调（无需验卦结果）：基于当前激活策略校验裁剪手工补丁，生成可审阅/可撤回的手动提案或直接生效。
 *
 * @param {object} db createDatabase() 返回的数据库实例或租户句柄
 * @param {object} [options] 手动微调选项
 * @param {object} [options.patch] 待合并的策略补丁或完整配置对象
 * @param {object} [options.config] patch 的同义字段
 * @param {string} [options.name=''] 可选自定义策略版本名
 * @param {string} [options.changeSummary=''] 可选变更摘要
 * @param {string} [options.rationale=''] 可选手动调整理由
 * @param {boolean} [options.apply=false] 是否立即采纳生效（false 表示先生成待审阅提案）
 * @returns {object} 手动微调提案与生效结果
 */
export function createManualStrategyProposal(db, {
  patch,
  config,
  name = '',
  changeSummary = '',
  rationale = '',
  apply = false
} = {}) {
  const currentStrategy = db.getActiveStrategy();
  const patchObj = patch || config || {};
  const validated = validateAndClampStrategyPatch(currentStrategy.config, patchObj);
  const diff = computeStrategyDiff(currentStrategy.config, validated.config);

  if (diff.length === 0) {
    return {
      ok: false,
      unchanged: true,
      message: '所调整参数与当前生效策略一致，未产生实质变更。',
      run: null,
      appliedStrategy: null,
      diff: [],
      warnings: validated.warnings,
      clampedFields: validated.clampedFields,
      analyzerMode: 'manual'
    };
  }

  const customName = String(name || '').trim().slice(0, 80);
  const summaryText = String(changeSummary || '').trim() || `手动微调 ${diff.length} 项策略参数（${diff.slice(0, 2).map((d) => d.label).join('、')}）`;
  const rationaleText = String(rationale || '').trim() || '用户自主手动微调排盘与解卦策略参数（无需等待验卦样本）。';
  const diagnosisMarkdown = [
    `## 个人手动策略微调提案（基线：v${currentStrategy.version}）`,
    '',
    `- **调整方式**：用户手动微调（独立于验卦结果，全程经古法铁律护栏校验）`,
    `- **变更项数**：共 ${diff.length} 项参数`,
    `- **调整说明**：${rationaleText}`,
    ...(validated.warnings.length ? ['', '### 安全边界护栏提醒', ...validated.warnings.map((w) => `- ${w}`)] : [])
  ].join('\n');

  const createdRun = db.createOptimizationRun({
    triggerType: 'manual_tune',
    analyzerMode: 'manual',
    scopeType: 'self',
    sampleCount: 0,
    metrics: {
      changeSummary: summaryText,
      customName: customName || null,
      warnings: validated.warnings,
      clampedFields: validated.clampedFields,
      baseStrategyVersion: currentStrategy.version
    },
    diagnosisMarkdown,
    proposedConfig: validated.config,
    diff,
    rationale: rationaleText,
    evidenceChartIds: [],
    appliedStrategyId: null,
    status: 'proposed'
  });

  if (apply) {
    const applied = applyOptimizationProposal(db, createdRun.id);
    return {
      ok: true,
      unchanged: false,
      run: applied.run,
      appliedStrategy: applied.appliedStrategy,
      diff,
      warnings: validated.warnings,
      clampedFields: validated.clampedFields,
      analyzerMode: 'manual'
    };
  }

  return {
    ok: true,
    unchanged: false,
    run: createdRun,
    appliedStrategy: null,
    diff,
    warnings: validated.warnings,
    clampedFields: validated.clampedFields,
    analyzerMode: 'manual'
  };
}

/**
 * 管理员定向群体决策优化：仅基于选定的用户与/或卦录验卦样本执行偏差分析与安全边界策略调优，
 * 支持生成待审阅提案或立即按 targetScope（global_default / selected_users / all_users）下发生效。
 *
 * @param {object} db createDatabase() 返回的根数据库实例
 * @param {object} [options] 定向优化参数
 * @param {string} [options.adminUserId] 发起操作的管理员用户 ID
 * @param {string[]|string} [options.userIds=[]] 选定用户 ID 列表
 * @param {string[]|string} [options.chartIds=[]] 选定卦盘 chartId 列表
 * @param {'global_default'|'selected_users'|'all_users'} [options.targetScope='global_default'] 策略下发范围
 * @param {boolean} [options.apply=false] 是否立即下发生效
 * @param {boolean} [options.preferAi=true] 当外部 AI 可用时是否优先启用 AI 诊断
 * @param {string} [options.focusNote=''] 管理员补充的定向校准指令
 * @param {object|number|string} [options.aiConfigOverride] 可选指定 AI 配置
 * @returns {Promise<object>} 定向优化结果（含 ok、run、appliedResult、warnings、clampedFields、analyzerMode、cohortSummary）
 */
export async function runAdminTargetedOptimization(db, {
  adminUserId,
  userIds = [],
  chartIds = [],
  targetScope = 'global_default',
  apply = false,
  preferAi = true,
  focusNote = '',
  aiConfigOverride
} = {}) {
  const cleanScope = targetScope || 'global_default';
  if (!VALID_ADMIN_TARGET_SCOPES.has(cleanScope)) {
    throw new Error(`无效的下发范围 targetScope: ${cleanScope}`);
  }

  const cleanUserIds = normalizeIdArray(userIds);
  const cleanChartIds = normalizeIdArray(chartIds);
  const analytics = db.getCohortAnalytics({ userIds: cleanUserIds, chartIds: cleanChartIds });
  const verifiedCases = analytics.verifiedCases || [];

  const effectiveTargetUserIds = cleanUserIds.length > 0
    ? cleanUserIds
    : (analytics.distinctUserIds || []).filter((uid) => uid !== 'local');

  const singleSelectedUser = cleanScope === 'selected_users' && effectiveTargetUserIds.length === 1
    ? effectiveTargetUserIds[0]
    : null;
  const baseStrategy = singleSelectedUser
    ? db.getActiveStrategy(singleSelectedUser)
    : db.getGlobalDefaultStrategy();

  const cohortSummary = {
    selectedUserIds: cleanUserIds,
    selectedChartIds: cleanChartIds,
    matchedUserIds: analytics.distinctUserIds || [],
    matchedUserCount: (analytics.distinctUserIds || []).length,
    totalReadings: analytics.totalReadings,
    verifiedCount: analytics.verifiedCount,
    sampleCount: verifiedCases.length,
    accuracyRate: analytics.accuracyRate,
    averageScore: analytics.averageScore,
    baseStrategyVersion: baseStrategy?.version ?? 1,
    baseStrategyName: baseStrategy?.name ?? '全局默认策略 v1',
    targetScope: cleanScope
  };

  if (verifiedCases.length === 0) {
    return {
      ok: false,
      needsFeedback: true,
      message: '所选用户/记录中暂无已验卦反馈样本，请先筛选含验卦记录的用户或补充验卦反馈。',
      run: null,
      appliedResult: null,
      warnings: [],
      clampedFields: [],
      analyzerMode: null,
      cohortSummary
    };
  }

  let aiConfig = null;
  if (preferAi !== false) {
    const adminScopedDb = adminUserId && typeof db.forOwner === 'function' ? db.forOwner(adminUserId) : db;
    aiConfig = resolveActiveAiConfig(adminScopedDb, aiConfigOverride);
    const preset = aiConfig ? (PROVIDER_PRESETS[aiConfig.provider] || PROVIDER_PRESETS.custom) : null;
    const isUsableExternal = Boolean(
      aiConfig && aiConfig.provider !== 'local-rule' && (!preset?.requiresApiKey || Boolean(aiConfig.apiKey))
    );
    if (!isUsableExternal && !aiConfigOverride && adminUserId && adminUserId !== 'local' && typeof db.forOwner === 'function') {
      aiConfig = resolveActiveAiConfig(db.forOwner('local'));
    }
  }

  const { finalProposal, analyzerMode, aiFallbackReason } = await buildDualEngineProposal(
    aiConfig,
    baseStrategy,
    analytics,
    verifiedCases,
    { focusNote, cohortSummary }
  );

  const runMetrics = {
    totalReadings: analytics.totalReadings,
    verifiedCount: analytics.verifiedCount,
    accuracyRate: analytics.accuracyRate,
    averageScore: analytics.averageScore,
    timingDistribution: analytics.timingDistribution,
    feedbackTagCounts: analytics.feedbackTagCounts.slice(0, 10),
    targetedIssues: finalProposal.targetedIssues,
    warnings: finalProposal.warnings,
    clampedFields: finalProposal.clampedFields,
    changeSummary: finalProposal.changeSummary,
    focusNote: String(focusNote || '').trim() || null,
    aiFallbackReason,
    cohortSummary
  };

  const storedSelectedUsers = cleanScope === 'selected_users' && cleanUserIds.length === 0
    ? effectiveTargetUserIds
    : cleanUserIds;

  const createdRun = db.createOptimizationRun({
    ownerId: adminUserId || 'local',
    triggerType: 'admin',
    analyzerMode,
    scopeType: 'admin_cohort',
    targetScope: cleanScope,
    selectedUserIds: storedSelectedUsers,
    selectedChartIds: cleanChartIds,
    sampleCount: verifiedCases.length,
    metrics: runMetrics,
    diagnosisMarkdown: finalProposal.diagnosisMarkdown,
    proposedConfig: finalProposal.proposedConfig,
    diff: finalProposal.diff,
    rationale: finalProposal.rationale,
    evidenceChartIds: finalProposal.evidenceChartIds,
    appliedStrategyId: null,
    status: 'proposed'
  });

  if (apply && finalProposal.diff.length > 0) {
    const applied = applyAdminOptimizationProposal(db, createdRun.id, {
      targetScope: cleanScope,
      userIds: effectiveTargetUserIds
    });
    return {
      ok: true,
      run: applied.run,
      appliedResult: applied.appliedResult,
      warnings: finalProposal.warnings,
      clampedFields: finalProposal.clampedFields,
      analyzerMode,
      cohortSummary
    };
  }

  return {
    ok: true,
    run: createdRun,
    appliedResult: null,
    warnings: finalProposal.warnings,
    clampedFields: finalProposal.clampedFields,
    analyzerMode,
    cohortSummary
  };
}

/**
 * 采纳并下发指定的管理员定向优化提案，经安全边界二次校验后写入目标范围策略并记录审计结果。
 *
 * @param {object} db createDatabase() 返回的根数据库实例
 * @param {number} runId optimization_runs 表主键 ID
 * @param {object} [options] 下发覆盖选项
 * @param {'global_default'|'selected_users'|'all_users'} [options.targetScope] 可选覆盖下发范围
 * @param {string[]|string} [options.userIds] 可选覆盖目标用户 ID 列表（targetScope 为 selected_users 时生效）
 * @returns {{ run: object, appliedResult: object }} 更新后的优化提案与下发生效结果
 */
export function applyAdminOptimizationProposal(db, runId, { targetScope, userIds } = {}) {
  const run = db.getOptimizationRun(runId);
  if (!run) {
    throw new Error(`未找到优化提案 ID: ${runId}`);
  }
  if (run.scopeType !== 'admin_cohort') {
    throw new Error(`优化提案 #${runId} 不属于管理员定向优化提案`);
  }
  if (run.status === 'rolled_back') throw new Error('该提案已回退，请重新生成提案');
  if (run.status === 'applied') {
    return { run, appliedResult: run.metrics?.appliedResult || null };
  }
  if (run.status === 'rejected') {
    throw new Error('该优化提案已被驳回，无法采纳生效');
  }

  const finalScope = targetScope || run.targetScope || 'global_default';
  if (!VALID_ADMIN_TARGET_SCOPES.has(finalScope)) {
    throw new Error(`无效的下发范围 targetScope: ${finalScope}`);
  }

  const incomingUserIds = normalizeIdArray(userIds);
  const fallbackUserIds = run.selectedUserIds?.length
    ? run.selectedUserIds
    : (run.metrics?.cohortSummary?.matchedUserIds || []).filter((uid) => uid !== 'local');
  const finalUserIds = incomingUserIds.length > 0 ? incomingUserIds : fallbackUserIds;

  const validated = validateAndClampStrategyPatch(DEFAULT_STRATEGY_CONFIG, run.proposedConfig);
  const customName = String(run.metrics?.customName || '').trim();
  const isManual = run.analyzerMode === 'manual';
  const briefTag = run.metrics?.changeSummary
    ? run.metrics.changeSummary.slice(0, 28)
    : (isManual ? '手动定向策略微调' : `${run.analyzerMode === 'ai' ? 'AI' : '统计'}定向决策优化`);
  const createdBy = isManual
    ? 'admin-manual'
    : (run.analyzerMode === 'ai' ? 'admin-ai-optimizer' : 'admin-stat-optimizer');

  return db.runInTransaction(() => {
    const appliedResult = db.applyStrategyToTargetScope({
      config: validated.config,
      name: customName || `定向决策 #${run.id} · ${briefTag}`,
      changeSummary: run.metrics?.changeSummary || `管理员定向策略优化 #${run.id}（变更 ${run.diff.length} 项）`,
      rationale: run.rationale,
      evidenceChartIds: run.evidenceChartIds,
      targetScope: finalScope,
      userIds: finalUserIds,
      createdBy
    });

    const primaryStrategyId = appliedResult.globalStrategy?.id
      ?? appliedResult.appliedStrategies?.[0]?.strategyId
      ?? null;

    const updatedRun = db.updateOptimizationRun(run.id, {
      status: 'applied',
      targetScope: finalScope,
      selectedUserIds: finalScope === 'selected_users' ? appliedResult.affectedUserIds : run.selectedUserIds,
      appliedStrategyId: primaryStrategyId,
      metrics: {
        ...(run.metrics || {}),
        appliedResult
      },
      resolvedAt: new Date().toISOString()
    });

    return { run: updatedRun, appliedResult };
  });
}

/**
 * 驳回指定的管理员定向优化提案，保留历史审阅审计记录。
 *
 * @param {object} db createDatabase() 返回的根数据库实例
 * @param {number} runId optimization_runs 表主键 ID
 * @returns {{ run: object }} 更新后的已驳回提案记录
 */
export function rejectAdminOptimizationProposal(db, runId) {
  const run = db.getOptimizationRun(runId);
  if (!run) {
    throw new Error(`未找到优化提案 ID: ${runId}`);
  }
  if (run.scopeType !== 'admin_cohort') {
    throw new Error(`优化提案 #${runId} 不属于管理员定向优化提案`);
  }
  if (run.status === 'rolled_back') throw new Error('该提案已回退，请重新生成提案');
  if (run.status === 'applied') {
    throw new Error('该优化提案已采纳下发，无法驳回');
  }

  const updatedRun = db.updateOptimizationRun(run.id, {
    status: 'rejected',
    resolvedAt: new Date().toISOString()
  });
  return { run: updatedRun };
}

/**
 * 管理员手动定向策略微调（无需验卦样本）：经安全边界护栏校验后生成可审阅、可检索、可原子回退的管理员定向提案，支持直接下发。
 *
 * @param {object} db createDatabase() 返回的根数据库实例
 * @param {object} [options] 手动定向微调参数
 * @param {string} [options.adminUserId] 发起操作的管理员用户 ID
 * @param {string[]|string} [options.userIds=[]] 目标用户 ID 列表（targetScope 为 selected_users 时必填）
 * @param {'global_default'|'selected_users'|'all_users'} [options.targetScope='global_default'] 下发范围
 * @param {object} [options.patch] 待应用的策略参数补丁或完整配置对象
 * @param {object} [options.config] patch 的同义字段
 * @param {string} [options.name=''] 可选自定义策略名称
 * @param {string} [options.changeSummary=''] 可选变更摘要
 * @param {string} [options.rationale=''] 可选手动调参理由
 * @param {boolean} [options.apply=false] 是否立即按目标范围下发生效
 * @returns {object} 手动定向决策结果（含 ok、run、appliedResult、diff、warnings、clampedFields、analyzerMode）
 */
export function runAdminManualStrategyDecision(db, {
  adminUserId,
  userIds = [],
  targetScope = 'global_default',
  patch,
  config,
  name = '',
  changeSummary = '',
  rationale = '',
  apply = false
} = {}) {
  const cleanScope = targetScope || 'global_default';
  if (!VALID_ADMIN_TARGET_SCOPES.has(cleanScope)) {
    throw new Error(`无效的下发范围 targetScope: ${cleanScope}`);
  }
  const cleanUserIds = normalizeIdArray(userIds);
  if (cleanScope === 'selected_users' && cleanUserIds.length === 0) {
    throw new Error('下发范围为「推送至所选用户」时，请至少选定 1 位目标用户');
  }

  const singleSelectedUser = cleanScope === 'selected_users' && cleanUserIds.length === 1 ? cleanUserIds[0] : null;
  const baseStrategy = singleSelectedUser
    ? db.getActiveStrategy(singleSelectedUser)
    : db.getGlobalDefaultStrategy();
  const patchObj = patch || config || {};
  const validated = validateAndClampStrategyPatch(baseStrategy.config, patchObj);
  const diff = computeStrategyDiff(baseStrategy.config, validated.config);

  if (diff.length === 0) {
    return {
      ok: false,
      unchanged: true,
      message: '所调整策略参数与基线一致，未产生实质变更。',
      run: null,
      appliedResult: null,
      diff: [],
      warnings: validated.warnings,
      clampedFields: validated.clampedFields,
      analyzerMode: 'manual'
    };
  }

  const customName = String(name || '').trim().slice(0, 80);
  const summaryText = String(changeSummary || '').trim()
    || `管理员手动微调 ${diff.length} 项策略参数（${diff.slice(0, 2).map((d) => d.label).join('、')}）`;
  const rationaleText = String(rationale || '').trim()
    || '管理员基于业务运维判断手动微调策略参数（免验卦样本，受古法铁律护栏约束）。';
  const scopeLabelMap = {
    global_default: '全局默认模板',
    selected_users: `指定用户（${cleanUserIds.length} 位）`,
    all_users: '全站用户'
  };
  const diagnosisMarkdown = [
    `## 管理员手动定向策略微调（基线：v${baseStrategy?.version ?? 1} · ${baseStrategy?.name || '全局默认策略'}）`,
    '',
    `- **调整方式**：管理员手动参数微调（无需验卦反馈样本）`,
    `- **目标下发范围**：${scopeLabelMap[cleanScope] || cleanScope}`,
    `- **参数变更数**：共 ${diff.length} 项`,
    `- **调参说明**：${rationaleText}`,
    ...(validated.warnings.length ? ['', '### 安全边界护栏自动校验记录', ...validated.warnings.map((w) => `- ${w}`)] : [])
  ].join('\n');

  const createdRun = db.createOptimizationRun({
    ownerId: adminUserId || 'local',
    triggerType: 'admin_manual',
    analyzerMode: 'manual',
    scopeType: 'admin_cohort',
    targetScope: cleanScope,
    selectedUserIds: cleanUserIds,
    selectedChartIds: [],
    sampleCount: 0,
    metrics: {
      changeSummary: summaryText,
      customName: customName || null,
      warnings: validated.warnings,
      clampedFields: validated.clampedFields,
      cohortSummary: {
        selectedUserIds: cleanUserIds,
        selectedChartIds: [],
        matchedUserIds: cleanUserIds,
        matchedUserCount: cleanUserIds.length,
        totalReadings: 0,
        verifiedCount: 0,
        sampleCount: 0,
        accuracyRate: null,
        averageScore: null,
        baseStrategyVersion: baseStrategy?.version ?? 1,
        baseStrategyName: baseStrategy?.name ?? '全局默认策略 v1',
        targetScope: cleanScope
      }
    },
    diagnosisMarkdown,
    proposedConfig: validated.config,
    diff,
    rationale: rationaleText,
    evidenceChartIds: [],
    appliedStrategyId: null,
    status: 'proposed'
  });

  if (apply) {
    const applied = applyAdminOptimizationProposal(db, createdRun.id, {
      targetScope: cleanScope,
      userIds: cleanUserIds
    });
    return {
      ok: true,
      unchanged: false,
      run: applied.run,
      appliedResult: applied.appliedResult,
      diff,
      warnings: validated.warnings,
      clampedFields: validated.clampedFields,
      analyzerMode: 'manual'
    };
  }

  return {
    ok: true,
    unchanged: false,
    run: createdRun,
    appliedResult: null,
    diff,
    warnings: validated.warnings,
    clampedFields: validated.clampedFields,
    analyzerMode: 'manual'
  };
}
